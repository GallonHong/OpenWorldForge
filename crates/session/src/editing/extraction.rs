//! Read an exact editor selection without creating a preview or changing history.
use super::*;
use owf_world::boundaries::{Point, partition};
pub(crate) mod proof;
mod snapshot;
pub(crate) use snapshot::SnapshotExtras;

/// Keep explicitly lossy copies identifiable when saved outside the workbench.
/// This name is advisory only. The geometry marker lives in the file itself.
pub fn bedrock_copy_prefix(bytes: &[u8]) -> &'static str {
    use owf_formats::structure::{BedrockStructure, NbtValue};
    let Ok(structure) = BedrockStructure::from_bytes(bytes, Default::default()) else {
        return "extraction";
    };
    match structure
        .root_field("owf_migration")
        .and_then(|data| data.field("mode"))
    {
        Some(NbtValue::String(s)) if s == "training" => "training-geometry",
        Some(NbtValue::String(s)) if s == "building" => "building",
        _ => "extraction",
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub min: Point,
    pub size: Point,
    pub palette: Vec<Brush>,
    pub cells: Vec<(usize, usize)>,
    pub holes: Vec<usize>,
    pub entities: Vec<(usize, String)>,
    pub platform: &'static str,
    pub data_version: i32,
}

impl Editor {
    pub fn extract_building(
        &self,
        token: u64,
        revision: u32,
        selection: &selection::Spec,
    ) -> std::result::Result<Snapshot, String> {
        if self.token != token || self.history.revision != revision || self.pending.is_some() {
            return Err("工程或预览已变化，请重新选择".into());
        }
        let resolved = self
            .resolve_selection(selection)
            .map_err(|(e, p)| match p {
                Some(at) => format!("{e} {at:?}"),
                None => e.to_string(),
            })?;
        let bounds = resolved.cells.bounds().ok_or("请先选择建筑")?;
        if bounds.size().iter().any(|&n| n > 512) || bounds.volume() > 1_000_000 {
            return Err("提取外框超过 512 格或 100 万格体积上限".into());
        }
        if resolved.non_air.is_empty() {
            return Err("选区没有可提取的方块".into());
        }
        let platform = asset::platform_of(self.current.source);
        if platform == "bedrock"
            && (self.current.secondary != 0
                || self.effects.iter().any(|e| !e.secondary_water.is_empty()))
        {
            return Err("当前结构含附加层，不能无损提取。请保留源结构".into());
        }
        let min = bounds.min();
        let size = bounds.size().map(|s| s as i32);
        let mut palette = vec![tools::brush(&BlockState::air())];
        let mut indexed = BTreeMap::from([(0u16, 0usize)]);
        let mut selected = vec![false; bounds.volume() as usize];
        let mut cells = Vec::new();
        let mut entities = Vec::new();
        let mut total_bytes = 0usize;
        for at in resolved.cells.iter() {
            let [x, y, z] = std::array::from_fn(|i| at[i] - min[i]);
            let i = (x + size[0] * (z + size[2] * y)) as usize;
            let id = tools::known_allowing_managed(&self.current, &self.live_entities, at)
                .ok_or("存在未加载格，不能以空气替代")?;
            let entry = *indexed.entry(id).or_insert_with(|| {
                palette.push(tools::brush(&self.current.states[id as usize]));
                palette.len() - 1
            });
            selected[i] = true;
            cells.push((i, entry));
            if let Some(payload) = self.live_entities.get(&at) {
                let entity::EntityPayload::Java(raw) = payload else {
                    return Err(format!("基岩方块实体尚不能无损提取 {at:?}"));
                };
                total_bytes += raw.len();
                if raw.len() > entity::MAX_ENTITY_BYTES
                    || total_bytes > entity::MAX_TOTAL_ENTITY_BYTES
                {
                    return Err("提取实体数据超过限制".into());
                }
                entities.push((i, entity::b64_encode(raw)));
            }
        }
        let holes = selected
            .iter()
            .enumerate()
            .filter_map(|(i, &on)| (!on).then_some(i))
            .collect();
        cells.sort_unstable();
        Ok(Snapshot {
            min,
            size,
            palette,
            cells,
            holes,
            entities,
            platform,
            data_version: self.data_version,
        })
    }
}

#[derive(Serialize)]
pub struct Separation {
    /// Owner bits follow the caller's order. Cut edges reference the same array.
    owners: Vec<u8>,
    distances: Vec<[Option<u32>; 2]>,
    edges: Vec<[usize; 2]>,
}
pub fn separate(points: Vec<Point>, seeds: [Point; 2]) -> std::result::Result<Separation, String> {
    let p = partition(
        &points,
        seeds,
        Budget::new(4 * MAX_CELLS, MAX_CELLS),
        || false,
    )
    .map_err(|e| e.to_string())?;
    let index: BTreeMap<Point, usize> = points.iter().enumerate().map(|(i, &at)| (at, i)).collect();
    Ok(Separation {
        owners: points.iter().map(|at| p.owners[at]).collect(),
        distances: points.iter().map(|at| p.distances[at]).collect(),
        edges: p
            .edges
            .into_iter()
            .map(|[l, r]| [index[&l], index[&r]])
            .collect(),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BedrockCopy {
    #[serde(default)]
    native_proof: Option<u64>,
    min: Point,
    size: Point,
    palette: Vec<Brush>,
    cells: Vec<(usize, usize)>,
    holes: Vec<usize>,
    #[serde(default)]
    mode: entity::migration::Mode,
    #[serde(default, deserialize_with = "snapshot::payloads")]
    entities: BTreeMap<usize, Vec<u8>>,
    #[serde(default)]
    entity_types: Vec<(usize, String)>,
    #[serde(default)]
    entity_versions: Vec<(usize, i32)>,
    #[serde(default)]
    restricted: Vec<(usize, String)>,
    #[serde(default)]
    stripped: Vec<(usize, String)>,
}
/// Sparse cells use -1 (no placement), never an inferred air block.
pub fn bedrock_copy(copy: BedrockCopy) -> std::result::Result<Vec<u8>, String> {
    let [x, y, z] = copy.size;
    if !(1..=64).contains(&x)
        || !(1..=384).contains(&y)
        || !(1..=64).contains(&z)
        || x * y * z > 1_000_000
        || copy.palette.len() > 8192
        || copy.cells.len() > MAX_CELLS
        || copy.cells.len() + copy.holes.len() != (x * y * z) as usize
    {
        return Err("基岩提取范围或成员数量无效".into());
    }
    let max = [0, 1, 2].map(|i| copy.min[i].checked_add(copy.size[i] - 1));
    let [Some(x1), Some(y1), Some(z1)] = max else {
        return Err("坐标越界".into());
    };
    let bounds = Box3i::new(copy.min, [x1, y1, z1]).map_err(|e| e.to_string())?;
    let mut grid = vec![None; (x * y * z) as usize];
    let mut seen = BTreeSet::new();
    let palette = copy
        .palette
        .iter()
        .map(Brush::state)
        .collect::<Result<Vec<_>>>()?;
    if !palette.first().is_some_and(BlockState::is_air) {
        return Err("基岩调色板首项必须为空气".into());
    }
    for &(i, id) in &copy.cells {
        if !seen.insert(i) || id >= palette.len() {
            return Err("重复的格子或未知状态".into());
        }
        *grid.get_mut(i).ok_or("副本坐标超出范围")? = Some(id);
    }
    if copy
        .holes
        .iter()
        .copied()
        .any(|i| i >= grid.len() || !seen.insert(i))
    {
        return Err("孔洞与成员不一致".into());
    }
    let extras = snapshot::prepare(&copy, &palette)?;
    crate::build_strokes::export_sparse_bedrock(
        bounds,
        &extras,
        |at| {
            let [dx, dy, dz] = std::array::from_fn(|i| at[i] - copy.min[i]);
            Ok(grid[(dx + x * (dz + z * dy)) as usize].map(|id| palette[id].clone()))
        },
        || false,
    )
    .map_err(|e| format!("{} {:?}", e.reason, e.at))
}
