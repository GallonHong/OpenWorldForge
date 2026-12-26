//! New structures, not patches against imported bytes. Only complete rectangular
//! snapshots are accepted. No unspecified primary cells or inferred extra layers.
use super::{BuildError, Point};
use crate::block_eligibility::{Material, bedrock_entry, evaluate, snapshot_entry};
use crate::editing::extraction::SnapshotExtras;
use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellValue, NbtRoot, NbtValue, SUPPORTED_FORMAT_VERSION,
    StructureLimits, write_le_root,
};
use owf_world::{block::BlockState, tools::Box3i};
use std::collections::BTreeMap;

// Align with the single-structure envelope in Archivox bedrock.ts and
// the editor's re-import limit. Larger selections need a separate workflow.
const MAX_SIZE: [u64; 3] = [64, 384, 64];
const MAX_VOLUME: usize = 1_000_000;

fn list(elem_type: u8, items: Vec<NbtValue>) -> NbtValue {
    NbtValue::List { elem_type, items }
}
fn ints(values: impl IntoIterator<Item = i32>) -> NbtValue {
    list(3, values.into_iter().map(NbtValue::Int).collect())
}

fn encode(
    bounds: Box3i,
    palette: &[BedrockPaletteEntry],
    indices: &[i32],
    extras: &SnapshotExtras,
) -> Result<Vec<u8>, BuildError> {
    use NbtValue::{Compound, Int};
    let default = Compound(vec![
        (
            "block_palette".into(),
            list(
                10,
                palette
                    .iter()
                    .map(|p| Compound(p.raw_fields().to_vec()))
                    .collect(),
            ),
        ),
        (
            "block_position_data".into(),
            Compound(extras.positions.clone()),
        ),
    ]);
    let structure = Compound(vec![
        (
            "block_indices".into(),
            list(
                9,
                vec![
                    ints(indices.iter().copied()),
                    list(3, vec![Int(-1); indices.len()]),
                ],
            ),
        ),
        ("entities".into(), list(10, vec![])),
        (
            "palette".into(),
            Compound(vec![("default".into(), default)]),
        ),
    ]);
    let mut root = NbtRoot {
        name: String::new(),
        entries: vec![
            ("format_version".into(), Int(SUPPORTED_FORMAT_VERSION)),
            ("size".into(), ints(bounds.size().map(|n| n as i32))),
            ("structure_world_origin".into(), ints(bounds.min())),
            ("structure".into(), structure),
        ],
    };
    if let Some(marker) = &extras.marker {
        root.entries.push(("owf_migration".into(), marker.clone()));
    }
    write_le_root(&root).map_err(|_| BuildError::new("基岩结构编码失败"))
}

fn positions(bounds: Box3i) -> impl Iterator<Item = Point> {
    let [x0, y0, z0] = bounds.min();
    let [x1, y1, z1] = bounds.max();
    // Bedrock order is X, Y, Z (Z fastest), not page order.
    (x0..=x1).flat_map(move |x| (y0..=y1).flat_map(move |y| (z0..=z1).map(move |z| [x, y, z])))
}

fn verify(
    bytes: &[u8],
    bounds: Box3i,
    palette: &[BedrockPaletteEntry],
    indices: &[i32],
    extras: &SnapshotExtras,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<(), BuildError> {
    let output = BedrockStructure::from_bytes(bytes, StructureLimits::default())
        .map_err(|_| BuildError::new("基岩结构回读失败"))?;
    if output.bounds() != bounds
        || output.layer_count() != 2
        || output.palette() != palette
        || output.volume() != indices.len()
    {
        return Err(BuildError::new("基岩结构范围、层数或原生调色板回读不一致"));
    }
    if !matches!(output.structure_field("entities"),Some(NbtValue::List{elem_type:10,items}) if items.is_empty())
        || !matches!(output.structure_field("palette").and_then(|p|p.field("default")).and_then(|d|d.field("block_position_data")),Some(NbtValue::Compound(fields)) if fields==&extras.positions)
        || output.root_field("owf_migration") != extras.marker.as_ref()
    {
        return Err(BuildError::new("基岩结构回读含意外的实体数据"));
    }
    for (at, &index) in positions(bounds).zip(indices) {
        if cancelled() {
            return Err(BuildError::cancelled());
        }
        let cell = output
            .get_cell(at)
            .map_err(|_| BuildError::at(at, "基岩结构坐标回读失败"))?;
        let expected = if index == -1 {
            CellValue::Unspecified
        } else {
            CellValue::Palette(index as usize)
        };
        if cell.primary != expected || cell.secondary != Some(CellValue::Unspecified) {
            return Err(BuildError::at(at, "基岩结构主层或附加层回读不一致"));
        }
    }
    Ok(())
}

/// The callback must return exact native states, including explicit air, or
/// reject unknown cells, selection holes, entities and non-empty extra layers.
/// The minimum corner is the structure's world origin. No file is written.
pub fn export_bedrock(
    bounds: Box3i,
    mut read: impl FnMut(Point) -> Result<BlockState, &'static str>,
    cancelled: impl FnMut() -> bool,
) -> Result<Vec<u8>, BuildError> {
    encode_cells(
        bounds,
        |at| read(at).map(Some),
        cancelled,
        bedrock_entry,
        &SnapshotExtras::default(),
    )
}

/// Only explicit holes in a validated extraction map to unspecified cells (-1).
pub(crate) fn export_sparse_bedrock(
    bounds: Box3i,
    extras: &SnapshotExtras,
    read: impl FnMut(Point) -> Result<Option<BlockState>, &'static str>,
    cancelled: impl FnMut() -> bool,
) -> Result<Vec<u8>, BuildError> {
    encode_cells(bounds, read, cancelled, snapshot_entry, extras)
}

fn encode_cells(
    bounds: Box3i,
    mut read: impl FnMut(Point) -> Result<Option<BlockState>, &'static str>,
    mut cancelled: impl FnMut() -> bool,
    lookup: fn(&Material) -> Option<BedrockPaletteEntry>,
    extras: &SnapshotExtras,
) -> Result<Vec<u8>, BuildError> {
    if cancelled() {
        return Err(BuildError::cancelled());
    }
    if bounds
        .size()
        .into_iter()
        .zip(MAX_SIZE)
        .any(|(length, max)| length > max)
    {
        return Err(BuildError::new("基岩单结构尺寸不得超过 64×384×64 格"));
    }
    let cells = bounds
        .check_scan_budget(MAX_VOLUME)
        .map_err(|_| BuildError::new("基岩结构体积超过 1,000,000 格"))?;
    let mut indices = Vec::with_capacity(cells);
    let mut palette = Vec::new();
    let mut ids = BTreeMap::new();
    for at in positions(bounds) {
        if cancelled() {
            return Err(BuildError::cancelled());
        }
        let Some(state) = read(at).map_err(|reason| BuildError::at(at, reason))? else {
            indices.push(-1);
            continue;
        };
        let index = if let Some(&id) = ids.get(&state) {
            id
        } else {
            let material = Material::from_state("bedrock", &state);
            let entry = extras
                .native
                .get(&state)
                .cloned()
                .or_else(|| lookup(&material))
                .ok_or_else(|| {
                    BuildError::at(
                        at,
                        evaluate(&material)
                            .reason
                            .unwrap_or("缺少可精确写出的基岩版原生状态"),
                    )
                })?;
            if entry.to_world_block_state().as_ref() != Some(&state) {
                return Err(BuildError::at(at, "调色板状态与原始方块不一致"));
            }
            let id = palette.len() as i32;
            ids.insert(state, id);
            palette.push(entry);
            id
        };
        indices.push(index);
    }
    if cancelled() {
        return Err(BuildError::cancelled());
    }
    let bytes = encode(bounds, &palette, &indices, extras)?;
    if cancelled() {
        return Err(BuildError::cancelled());
    }
    verify(&bytes, bounds, &palette, &indices, extras, &mut cancelled)?;
    Ok(bytes)
}
