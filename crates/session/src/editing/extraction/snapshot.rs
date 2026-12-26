//! Revalidate cropped entity metadata at the native write boundary. Every
//! index from the UI is X-fast. Bedrock block_position_data is Z-fast.
use super::{BedrockCopy, Point, bridge, entity};
use entity::migration::{self, Mode};
use owf_formats::structure::{BedrockPaletteEntry, NbtValue as N, read_le_root};
use owf_world::block::{BlockState, PropertyValue as P};
use serde::{Deserialize, Deserializer, de::Error};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(crate) struct SnapshotExtras {
    pub native: BTreeMap<BlockState, BedrockPaletteEntry>,
    pub positions: Vec<(String, N)>,
    pub marker: Option<N>,
}

pub(super) fn payloads<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<usize, Vec<u8>>, D::Error> {
    let rows = Vec::<(usize, String)>::deserialize(deserializer)?;
    if rows.len() > 8192 {
        return Err(D::Error::custom("实体数量超限"));
    }
    let mut bytes = 0;
    let mut out = BTreeMap::new();
    for (index, encoded) in rows {
        if encoded.len() > entity::MAX_ENTITY_BYTES.div_ceil(3) * 4 {
            return Err(D::Error::custom("实体过大"));
        }
        let raw = entity::b64_decode(&encoded).map_err(D::Error::custom)?;
        bytes += raw.len();
        if raw.is_empty()
            || raw.len() > entity::MAX_ENTITY_BYTES
            || bytes > entity::MAX_TOTAL_ENTITY_BYTES
            || entity::b64_encode(&raw) != encoded
            || out.insert(index, raw).is_some()
        {
            return Err(D::Error::custom("实体重复、超限或编码无效"));
        }
    }
    Ok(out)
}

fn modern(state: &BlockState) -> bool {
    let has = |k: &str| state.property(k);
    let len = state.properties().len();
    match state.id().trim_start_matches("minecraft:") {
        "smoker" | "lit_smoker" | "furnace" | "lit_furnace" | "blast_furnace"
        | "lit_blast_furnace" | "chest" | "trapped_chest" => {
            len == 1
                && matches!(has("minecraft:cardinal_direction"),Some(P::String(s)) if matches!(s.as_str(),"north"|"west"|"south"|"east"))
        }
        "frame" | "glow_frame" => {
            len == 3
                && matches!(has("facing_direction"), Some(P::Int(0..=5)))
                && matches!(has("item_frame_photo_bit"), Some(P::Bool(_)))
                && matches!(has("item_frame_map_bit"), Some(P::Bool(_)))
        }
        s if s.ends_with("_shulker_box") => {
            len == 0
                && matches!(
                    s.trim_end_matches("_shulker_box"),
                    "white"
                        | "orange"
                        | "magenta"
                        | "light_blue"
                        | "yellow"
                        | "lime"
                        | "pink"
                        | "gray"
                        | "light_gray"
                        | "cyan"
                        | "purple"
                        | "blue"
                        | "brown"
                        | "green"
                        | "red"
                        | "black"
                        | "undyed"
                )
        }
        _ => false,
    }
}

fn native(state: &BlockState, version: Option<i32>) -> Option<BedrockPaletteEntry> {
    let tables = bridge::tables();
    for &i in tables.bedrock_rows.get(state.id()).into_iter().flatten() {
        let (name, fields) = &tables.bedrock_palette[i];
        let entry = BedrockPaletteEntry::new(
            name,
            fields.clone(),
            version.unwrap_or_else(bridge::default_bedrock_version),
        )
        .ok()?;
        if entry.to_world_block_state().as_ref() == Some(state) {
            return Some(entry);
        }
    }
    if !modern(state) {
        return None;
    }
    let fields = state
        .properties()
        .iter()
        .map(|(k, v)| {
            (
                k.clone(),
                match v {
                    P::Bool(b) => N::Byte(i8::from(*b)),
                    P::Int(i) => N::Int(*i),
                    P::String(s) => N::String(s.clone()),
                },
            )
        })
        .collect();
    BedrockPaletteEntry::new(state.id(), fields, version?).ok()
}

pub(super) fn prepare(
    copy: &BedrockCopy,
    palette: &[BlockState],
) -> Result<SnapshotExtras, String> {
    let mut out = SnapshotExtras::default();
    let [sx, sy, sz] = copy.size;
    let coords = |i: usize| -> Point {
        let i = i as i32;
        [
            copy.min[0] + i % sx,
            copy.min[1] + i / (sx * sz),
            copy.min[2] + i / sx % sz,
        ]
    };
    let mut kinds = BTreeMap::new();
    let mut versions = BTreeMap::new();
    let mut missing = BTreeSet::new();
    if let Some(&(i, _)) = copy.restricted.first() {
        return Err(if i < (sx * sy * sz) as usize {
            format!("副本包含不可迁移的方块 {:?}", coords(i))
        } else {
            "受阻格坐标越界".into()
        });
    }
    for (i, id) in &copy.entity_types {
        if id.len() > 96 || kinds.insert(*i, id).is_some() {
            return Err("实体类型重复或过长".into());
        }
    }
    for &(i, v) in &copy.entity_versions {
        if v <= 0 || versions.insert(i, v).is_some() {
            return Err("实体版本重复或无效".into());
        }
    }
    for &(i, _) in &copy.stripped {
        if copy.mode == Mode::Lossless || !missing.insert(i) {
            return Err("无损副本不能有缺失，或缺失坐标重复".into());
        }
    }
    if copy.mode == Mode::Training && !copy.entities.is_empty() {
        return Err("训练几何不接受实体载荷".into());
    }
    super::proof::verify(copy, palette, &versions, &mut out)?;
    let mut pairs = BTreeMap::new();
    let mut seen_entities = 0;
    let mut marker_rows = vec![];
    for &(i, id) in &copy.cells {
        let state = &palette[id];
        let at = coords(i);
        let raw = copy.entities.get(&i);
        seen_entities += usize::from(raw.is_some());
        let Some(record) = migration::prepare(copy.mode, state, at, raw.map(Vec::as_slice))
            .map_err(|s| format!("{s} {at:?}"))?
        else {
            continue;
        };
        let kind = kinds.remove(&i);
        if kind.is_some_and(|k| {
            *k != record.kind
                && !(copy.mode == Mode::Training && record.kind == "TrappedChest" && k == "Chest")
        }) || (copy.mode != Mode::Lossless && (kind.is_none() || !missing.remove(&i)))
        {
            return Err(format!("实体类型或缺失标记不一致 {at:?}"));
        }
        if let Some(peer) = record.partner {
            pairs.insert(at, (peer, state.id()));
        }
        let version = versions.remove(&i);
        if let Some(prior) = out.native.get(state) {
            if prior.version() != Some(version.unwrap_or_else(bridge::default_bedrock_version)) {
                return Err(format!("同一方块的实体版本不一致 {at:?}"));
            }
        } else {
            let row = native(state, version)
                .ok_or_else(|| format!("无法原样写出实体方块状态 {} {at:?}", state.id()))?;
            out.native.insert(state.clone(), row);
        }
        let [x, y, z] = std::array::from_fn(|j| at[j] - copy.min[j]);
        let bedrock_index = (x * sy + y) * sz + z;
        if record.stripped.is_some() {
            marker_rows.push(N::Compound(vec![
                ("index".into(), N::Int(bedrock_index)),
                ("id".into(), N::String(record.kind)),
            ]));
        }
        if let Some(data) = record.raw {
            let root =
                read_le_root(&data, entity::entity_limits()).map_err(|_| "实体编码验证失败")?;
            out.positions.push((
                bedrock_index.to_string(),
                N::Compound(vec![(
                    "block_entity_data".into(),
                    N::Compound(root.entries),
                )]),
            ));
        }
    }
    if !missing.is_empty()
        || !versions.is_empty()
        || !kinds.is_empty()
        || seen_entities != copy.entities.len()
    {
        return Err("实体或迁移记录指向孔洞、无关方块或选区外".into());
    }
    for (&at, &(peer, id)) in &pairs {
        if pairs.get(&peer) != Some(&(at, id)) {
            return Err(format!("请完整选择床或双箱两半 {at:?} 与 {peer:?}"));
        }
    }
    if copy.mode != Mode::Lossless {
        let mode = if copy.mode == Mode::Training {
            "training"
        } else {
            "building"
        };
        out.marker = Some(N::Compound(vec![
            ("mode".into(), N::String(mode.into())),
            (
                "stripped".into(),
                N::List {
                    elem_type: 10,
                    items: marker_rows,
                },
            ),
        ]));
    }
    Ok(out)
}
