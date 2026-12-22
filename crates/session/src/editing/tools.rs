//! Desktop commands are high-level requests. Only the session may create concrete history patches.
use super::*;
use owf_world::tools::IntentBatch;
use owf_world::tools::{
    ArrayOverlapPolicy, Clipboard, Connectivity, FloodConfig, Mirror, PasteOptions, RotationY,
    ToolError, Transform, compare_coords, flood_fill, linear_array, move_selection,
};
type Point = [i32; 3];
const TOOL_BUDGET: Budget = Budget::new(MAX_CELLS, MAX_CELLS);
const BYTES: usize = 16 * 1024 * 1024;

fn explain(error: ToolError) -> &'static str {
    match error {
        ToolError::UnknownBlock { .. } => {
            "选区或目标包含未载入的格子或受保护的方块实体，整笔修改已拒绝"
        }
        ToolError::CoordinateOverflow { .. } => "目标坐标超出整数范围",
        ToolError::ConflictingIntent { .. } => "阵列发生写入冲突，请增大步距",
        ToolError::OutOfBounds { .. } => "填充已触及选区边界，请扩大选区或关闭边界检查",
        ToolError::ScanBudgetExceeded { .. } | ToolError::OutputBudgetExceeded { .. } => {
            "操作超过 65,536 格，请缩小选区或减少副本数"
        }
        _ => "无效的工具参数",
    }
}

pub(super) fn known(world: &Volume, at: Point) -> Option<u16> {
    if world.entity_cells.contains(&at) {
        return None;
    }
    let existing = world.grid.get(at).copied();
    let [x, y, z] = at;
    let loaded = match world.source {
        "demo" => (-64..64).contains(&x) && (-64..64).contains(&z) && (0..128).contains(&y),
        "java" => world.known_pages.contains(&split(at).0),
        _ => existing.is_some(),
    };
    loaded.then_some(existing.unwrap_or(0))
}
fn read(world: &Volume, at: Point) -> Option<BlockState> {
    known(world, at).map(|id| world.states[id as usize].clone())
}
pub(super) fn brush(state: &BlockState) -> Brush {
    Brush {
        id: state.id().into(),
        properties: state
            .properties()
            .iter()
            .map(|(key, v)| {
                (
                    key.clone(),
                    match v {
                        PropertyValue::Bool(b) => Value::Bool(*b),
                        PropertyValue::Int(i) => Value::Int(*i),
                        PropertyValue::String(s) => Value::Text(s.clone()),
                    },
                )
            })
            .collect(),
    }
}
fn cost(b: &Brush) -> Result<usize> {
    Ok(serde_json::to_vec(b).map_err(|_| "方块属性无效")?.len() + b.properties.len() * 80)
}

#[derive(Deserialize)]
pub struct Region {
    min: Point,
    max: Point,
}
impl Region {
    fn bounds(&self, low: i32, high: i32) -> Result<Box3i> {
        let b = Box3i::new(self.min, self.max).map_err(|_| "选区坐标倒置")?;
        b.check_scan_budget(MAX_CELLS).map_err(explain)?;
        visible(b, low, high)?;
        Ok(b)
    }
}
fn visible(b: Box3i, low: i32, high: i32) -> Result<()> {
    if b.min()[1] < low || b.max()[1] > high {
        return Err("选区或目标超出可见高度");
    }
    Ok(())
}

pub(super) struct Snapshot {
    clip: Clipboard,
    pub size: Point,
}
fn source(world: &Volume, b: Box3i, repeats: usize) -> Result<Selection> {
    if b.volume() * repeats as u128 > MAX_CELLS as u128 {
        return Err("副本总量超过 65,536 格");
    }
    let sel = Selection::from_box(b, TOOL_BUDGET).map_err(explain)?;
    let mut costs = BTreeMap::new();
    let mut bytes = 0usize;
    for at in sel.iter() {
        let id = known(world, at).ok_or("选区包含未载入的格子或受保护的方块实体")?;
        if let std::collections::btree_map::Entry::Vacant(entry) = costs.entry(id) {
            entry.insert(cost(&brush(&world.states[id as usize]))?);
        }
        bytes = bytes.saturating_add(costs[&id].saturating_mul(repeats));
        if bytes > BYTES {
            return Err("方块属性数据过大，请缩小选区");
        }
    }
    Ok(sel)
}
impl Snapshot {
    fn capture(world: &Volume, b: Box3i, repeats: usize) -> Result<Self> {
        let sel = source(world, b, repeats)?;
        let clip =
            Clipboard::copy(&sel, b.min(), TOOL_BUDGET, |at| read(world, at)).map_err(explain)?;
        Ok(Self {
            clip,
            size: b.size().map(|n| n as i32),
        })
    }
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Orientation {
    rotation: u16,
    mirror: String,
    include_air: bool,
}
impl Orientation {
    pub(super) fn rotation_y(&self) -> Result<RotationY> {
        match self.rotation {
            0 => Ok(RotationY::Deg0),
            90 => Ok(RotationY::Deg90),
            180 => Ok(RotationY::Deg180),
            270 => Ok(RotationY::Deg270),
            _ => Err("仅支持 90° 的整数倍旋转"),
        }
    }
    pub(super) fn mirror_axis(&self) -> Result<Mirror> {
        match self.mirror.as_str() {
            "" | "none" => Ok(Mirror::None),
            "x" => Ok(Mirror::X),
            "z" => Ok(Mirror::Z),
            _ => Err("不支持的镜像轴"),
        }
    }
    pub(super) fn include_air(&self) -> bool {
        self.include_air
    }
    // Anchor at the minimum corner of the transformed footprint, including for mirrors.
    fn placement(&self, size: Point, target: Point, empty: bool) -> Result<(PasteOptions, Box3i)> {
        let mut transform = Transform {
            rotation: self.rotation_y()?,
            mirror: self.mirror_axis()?,
            offset: [0; 3],
        };
        let opposite = transform
            .apply_relative(size.map(|n| n - 1))
            .map_err(explain)?;
        transform.offset = opposite.map(|v| (-v).max(0));
        let footprint = Box3i::from_corners([0; 3], opposite.map(i32::abs))
            .translate(target)
            .map_err(explain)?;
        Ok((
            PasteOptions {
                transform,
                only_into_air: empty,
                include_air: self.include_air,
                bounds: None,
            },
            footprint,
        ))
    }
}
#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum Tool {
    Paste {
        target: Point,
        orientation: Orientation,
        empty: bool,
    },
    Move {
        source: Region,
        delta: Point,
        orientation: Orientation,
    },
    Array {
        source: Region,
        step: Point,
        copies: usize,
        include_air: bool,
        empty: bool,
    },
    Flood {
        source: Region,
        seed: Point,
        brush: Brush,
        diagonal: bool,
        strict: bool,
    },
    Place {
        asset_id: u64,
        asset_version: u32,
        target: Point,
        anchor: Point,
        orientation: Orientation,
        empty: bool,
        #[serde(default)]
        allow_partial: bool,
    },
}
pub(super) struct Plan {
    pub batch: IntentBatch,
    pub destination: Box3i,
}
impl Editor {
    pub(super) fn capture(&self, sel: Region) -> Result<Snapshot> {
        Snapshot::capture(&self.current, sel.bounds(self.low, self.high)?, 1)
    }
    pub(super) fn plan(&self, tool: Tool) -> Result<Plan> {
        let world = &self.current;
        let get = |at| read(world, at);
        let (low, high) = (self.low, self.high);
        let (batch, destination) = match tool {
            Tool::Paste {
                target,
                orientation,
                empty,
            } => {
                let snap = self.clipboard.as_ref().ok_or("请先复制选区")?;
                let (options, dest) = orientation.placement(snap.size, target, empty)?;
                visible(dest, low, high)?;
                (
                    snap.clip
                        .paste(target, options, TOOL_BUDGET, get)
                        .map_err(explain)?,
                    dest,
                )
            }
            Tool::Move {
                source: region,
                delta,
                orientation,
            } => {
                let b = region.bounds(low, high)?;
                let dest = b.translate(delta).map_err(explain)?.min();
                let (options, footprint) =
                    orientation.placement(b.size().map(|n| n as i32), dest, false)?;
                visible(footprint, low, high)?;
                let sel = source(world, b, 1)?;
                // Read both source and destination, but limit the final union of writes.
                let batch = move_selection(
                    &sel,
                    b.min(),
                    dest,
                    options,
                    Budget::new(2 * MAX_CELLS, MAX_CELLS),
                    get,
                )
                .map_err(explain)?;
                (batch, footprint)
            }
            Tool::Array {
                source: region,
                step,
                copies,
                include_air,
                empty,
            } => {
                if !(1..=256).contains(&copies) {
                    return Err("新增副本数量必须在 1 至 256 之间");
                }
                let b = region.bounds(low, high)?;
                let first = b.translate(step).map_err(explain)?;
                if b.intersects(first) {
                    return Err("阵列与原选区重叠，请增大步距");
                }
                let mut last = first;
                for _ in 1..copies {
                    last = last.translate(step).map_err(explain)?;
                }
                let dest = first.union(last);
                visible(dest, low, high)?;
                let snap = Snapshot::capture(world, b, copies)?;
                let opt = PasteOptions {
                    include_air,
                    only_into_air: empty,
                    ..Default::default()
                };
                (
                    linear_array(
                        &snap.clip,
                        first.min(),
                        copies,
                        step,
                        opt,
                        ArrayOverlapPolicy::Reject,
                        TOOL_BUDGET,
                        get,
                    )
                    .map_err(explain)?,
                    dest,
                )
            }
            Tool::Flood {
                source,
                seed,
                brush,
                diagonal,
                strict,
            } => {
                let bounds = source.bounds(low, high)?;
                if !bounds.contains(seed) {
                    return Err("洪水填充的起点必须在选区内");
                }
                if cost(&brush)?.saturating_mul(bounds.volume() as usize) > BYTES {
                    return Err("填充属性过大，请缩小选区");
                }
                let start = get(seed).ok_or("起点未载入")?;
                let config = FloodConfig {
                    bounds,
                    connectivity: if diagonal {
                        Connectivity::Full26
                    } else {
                        Connectivity::Face6
                    },
                    budget: TOOL_BUDGET,
                    filter: BlockFilter::Exact(start),
                    stop_on_bounds_leak: strict,
                };
                (
                    flood_fill(seed, brush.state()?, &config, get, || false).map_err(explain)?,
                    bounds,
                )
            }
            Tool::Place { .. } => {
                return Err("内部错误：Place 应由 plan_place 处理");
            }
        };
        if batch.is_empty() {
            return Err("没有匹配的变化，请检查目标坐标、材质或覆盖设置");
        }
        Ok(Plan { batch, destination })
    }
}

// Persist the actual changed cells, independent of later clipboard contents.
// Palette indices are private to this step, never indices into the visible mesh.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Patch {
    palette: Vec<Brush>,
    writes: Vec<[i32; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) bedrock_palette: Option<Vec<Option<Vec<u8>>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) secondary_writes: Option<Vec<[i32; 4]>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) entity_writes: Vec<([i32; 3], Option<entity::EntityPayload>)>,
}
impl Patch {
    pub(super) fn from_batch(batch: IntentBatch) -> Self {
        let mut palette = Vec::new();
        let mut ids = BTreeMap::new();
        let mut writes = Vec::with_capacity(batch.len());
        for i in batch.intents {
            let [x, y, z] = i.at;
            let idx = *ids.entry(i.state).or_insert_with_key(|state| {
                palette.push(brush(state));
                palette.len() as i32 - 1
            });
            writes.push([x, y, z, idx]);
        }
        Self {
            palette,
            writes,
            bedrock_palette: None,
            secondary_writes: None,
            entity_writes: Vec::new(),
        }
    }
    #[allow(dead_code)]
    pub(super) fn from_bridge(
        primary: Vec<(
            [i32; 3],
            BlockState,
            Option<owf_formats::structure::BedrockPaletteEntry>,
        )>,
        secondary_water: Vec<([i32; 3], bool)>,
    ) -> Result<Self> {
        Self::from_bridge_with_entities(primary, secondary_water, Vec::new())
    }
    pub(super) fn from_bridge_with_entities(
        primary: Vec<(
            [i32; 3],
            BlockState,
            Option<owf_formats::structure::BedrockPaletteEntry>,
        )>,
        secondary_water: Vec<([i32; 3], bool)>,
        mut entity_writes: Vec<([i32; 3], Option<entity::EntityPayload>)>,
    ) -> Result<Self> {
        let mut palette = Vec::new();
        let mut bedrock_palette = Vec::new();
        let mut has_bedrock = false;
        let mut ids: BTreeMap<(BlockState, Option<Vec<u8>>), i32> = BTreeMap::new();
        let mut writes = Vec::with_capacity(primary.len());
        let mut sorted = primary;
        sorted.sort_by(|a, b| compare_coords(a.0, b.0));
        for ([x, y, z], state, brec) in sorted {
            let raw_rec = if let Some(entry) = brec {
                has_bedrock = true;
                let root = owf_formats::structure::NbtRoot {
                    name: String::new(),
                    entries: entry.raw_fields().to_vec(),
                };
                Some(
                    owf_formats::structure::write_le_root(&root)
                        .map_err(|_| "无法序列化基岩调色板记录")?,
                )
            } else {
                None
            };
            let key = (state.clone(), raw_rec.clone());
            let idx = *ids.entry(key).or_insert_with(|| {
                palette.push(brush(&state));
                bedrock_palette.push(raw_rec);
                palette.len() as i32 - 1
            });
            writes.push([x, y, z, idx]);
        }
        let sec = if secondary_water.is_empty() {
            None
        } else {
            let mut s = secondary_water;
            s.sort_by(|a, b| compare_coords(a.0, b.0));
            Some(
                s.into_iter()
                    .map(|([x, y, z], wet)| [x, y, z, i32::from(wet)])
                    .collect(),
            )
        };
        entity_writes.sort_by(|a, b| compare_coords(a.0, b.0));
        Ok(Self {
            palette,
            writes,
            bedrock_palette: has_bedrock.then_some(bedrock_palette),
            secondary_writes: sec,
            entity_writes,
        })
    }
    pub(super) fn size(&self) -> Result<usize> {
        let sec_len = self.secondary_writes.as_ref().map_or(0, Vec::len);
        let ent_len = self.entity_writes.len();
        let total = self
            .writes
            .len()
            .saturating_add(sec_len)
            .saturating_add(ent_len);
        if self.palette.len() > 8192
            || total == 0
            || total > MAX_CELLS
            || (!self.writes.is_empty() && self.palette.is_empty())
        {
            return Err("工程的批量修改数量无效");
        }
        Ok(total)
    }
    pub(super) fn apply(&self, world: &mut Volume) -> Result<Effect> {
        self.size()?;
        let ids = self
            .palette
            .iter()
            .map(|b| world.register(b.state()?))
            .collect::<Result<Vec<_>>>()?;
        let mut ent_coords = BTreeSet::new();
        for (at, payload) in &self.entity_writes {
            if !ent_coords.insert(*at) {
                return Err("工程方块实体坐标重复");
            }
            if let Some(p) = payload {
                match p {
                    entity::EntityPayload::Bedrock(_) => {
                        p.decode_bedrock()?;
                    }
                    entity::EntityPayload::Java(_) => {
                        p.decode_java()?;
                    }
                }
            }
        }
        let mut cells = Vec::with_capacity(self.writes.len());
        let mut bedrock_records = Vec::new();
        for &[x, y, z, index] in &self.writes {
            let at = [x, y, z];
            let id = *ids.get(index as usize).ok_or("工程的批量修改索引无效")?;
            if cells
                .last()
                .is_some_and(|prev| !compare_coords(*prev, at).is_lt())
            {
                return Err("工程修改坐标重复或乱序");
            }
            let old = if ent_coords.contains(&at) {
                world.grid.get(at).copied().unwrap_or(0)
            } else {
                known(world, at).ok_or("工程修改超出已载入范围")?
            };
            if old == id && !ent_coords.contains(&at) {
                return Err("工程批量修改与原始数据不一致");
            }
            write_cell(world, at, id)?;
            if let Some(bpal) = &self.bedrock_palette
                && let Some(Some(raw)) = bpal.get(index as usize)
            {
                let root = owf_formats::structure::read_le_root(
                    raw,
                    owf_formats::structure::StructureLimits::default(),
                )
                .map_err(|_| "工程中的基岩调色板记录损坏")?;
                let entry =
                    owf_formats::structure::BedrockPaletteEntry::from_raw_compound(root.entries)
                        .map_err(|_| "工程中的基岩调色板记录无效")?;
                bedrock_records.push((at, entry));
            }
            cells.push(at);
        }
        let mut secondary_water = Vec::new();
        if let Some(sec_writes) = &self.secondary_writes {
            for &[x, y, z, flag] in sec_writes {
                let at = [x, y, z];
                secondary_water.push((at, flag != 0));
                if !cells.contains(&at) {
                    cells.push(at);
                }
            }
        }
        for (at, payload) in &self.entity_writes {
            match payload {
                Some(_) => {
                    world.entity_cells.insert(*at);
                }
                None => {
                    world.entity_cells.remove(at);
                }
            }
            if !cells.contains(at) {
                cells.push(*at);
            }
        }
        let changed = self.writes.len() + secondary_water.len() + self.entity_writes.len();
        Ok(Effect {
            changed,
            invalidate: affected(cells.iter().copied(), PageSet::new()),
            cells,
            bedrock_records,
            secondary_water,
            entity_writes: self.entity_writes.clone(),
        })
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(untagged)]
pub(super) enum Step {
    Brush(Stroke),
    Patch(Patch),
}
impl Step {
    pub(super) fn size(&self) -> Result<usize> {
        match self {
            Self::Brush(s) => s.size(),
            Self::Patch(p) => p.size(),
        }
    }
    pub(super) fn apply(&self, world: &mut Volume) -> Result<Effect> {
        match self {
            Self::Brush(s) => s.apply(world),
            Self::Patch(p) => p.apply(world),
        }
    }
}
