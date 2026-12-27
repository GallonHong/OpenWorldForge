//! Single-user working copy. Each mutation is validated and meshed before it replaces the live state.
mod asset;
pub use asset::{AssetMeta, PlacementStats};
pub(crate) mod bridge;
pub mod building;
pub mod construction;
pub mod crossing;
pub mod district;
pub(crate) mod entity;
pub mod extraction;
pub mod generation;
pub mod groups;
pub mod linked;
pub mod materials;
pub mod planning;
use crate::block_eligibility::Material;
use crate::project_origin::{self, ProjectCreateIntent};
pub mod road;
pub use entity::{EntitySummary, ItemSummary};
mod schematic;
pub mod selection;
pub use schematic::{SchematicDelta, SchematicEntityWrite};
pub mod streaming;
mod structure;
pub mod terrain;
#[cfg(test)]
mod tool_tests;
pub(crate) mod tools;
pub mod world_export;
use crate::voxels::{self, Preview};
use owf_formats::Volume;
use owf_world::tools::{BatchOp, BlockFilter, Box3i, Budget, Selection, apply_operation};
use std::collections::BTreeSet;
use tools::{Patch, Snapshot, Step};
pub use tools::{Region, Tool};
type PageSet = BTreeSet<[i32; 3]>;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Pattern {
    #[default]
    Fill,
    Shell,
    Walls,
    Outline,
    Line,
}

#[derive(Default, Clone)]
struct Effect {
    changed: usize,
    invalidate: PageSet,
    cells: Vec<[i32; 3]>,
    bedrock_records: Vec<([i32; 3], owf_formats::structure::BedrockPaletteEntry)>,
    secondary_water: Vec<([i32; 3], bool)>,
    entity_writes: Vec<([i32; 3], Option<entity::EntityPayload>)>,
    is_terrain: bool,
}
fn affected(cells: impl Iterator<Item = [i32; 3]>, mut pages: PageSet) -> PageSet {
    for at in cells {
        let (page, _) = split(at);
        pages.insert(page);
        for axis in 0..3 {
            let delta = match at[axis].rem_euclid(16) {
                0 => -1,
                15 => 1,
                _ => continue,
            };
            let mut adjacent = page;
            adjacent[axis] += delta;
            pages.insert(adjacent);
        }
    }
    pages
}
use owf_world::{
    block::{BlockState, PropertyValue},
    grid::split,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
};

type Result<T> = std::result::Result<T, &'static str>;
/// Platform-owned atomic writer. It only receives a fully validated OWE1
/// snapshot of the first world revision, never a tentative preview.
pub type FirstWrite<'a> = dyn FnMut(u32, &[u8]) -> Result<()> + 'a;
const MAGIC: &[u8; 4] = b"OWE1";
const MAX_STEPS: usize = 256;
const MAX_CELLS: usize = 65536;
const MAX_WORK: usize = 2_097_152;
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum Value {
    Bool(bool),
    Int(i32),
    Text(String),
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Brush {
    id: String,
    #[serde(default)]
    properties: BTreeMap<String, Value>,
}
impl Brush {
    fn state(&self) -> Result<BlockState> {
        if self.id.len() > 256 || self.properties.len() > 64 {
            return Err("方块状态过大");
        }
        BlockState::with_properties(
            &self.id,
            self.properties.iter().map(|(k, v)| {
                (
                    k.clone(),
                    match v {
                        Value::Bool(b) => PropertyValue::Bool(*b),
                        Value::Int(i) => PropertyValue::Int(*i),
                        Value::Text(t) => PropertyValue::String(t.clone()),
                    },
                )
            }),
        )
        .map_err(|_| "请使用有效方块 ID，例如 minecraft:stone")
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Stroke {
    min: [i32; 3],
    max: [i32; 3],
    brush: Brush,
    #[serde(default)]
    pattern: Pattern,
    #[serde(default)]
    filter: Option<Brush>,
    #[serde(default)]
    empty_only: bool,
}
impl Stroke {
    fn size(&self) -> Result<usize> {
        let mut n = 1;
        for a in 0..3 {
            if self.min[a] > self.max[a] {
                return Err("选区坐标倒置");
            }
            let len = self.max[a].abs_diff(self.min[a]) as u64 + 1;
            n *= len;
            if n > MAX_CELLS as u64 {
                return Err("单次选区最多 65,536 格");
            }
        }
        Ok(n as usize)
    }
    fn batch(
        &self,
        world: &Volume,
        selection: &Selection,
    ) -> Result<owf_world::tools::IntentBatch> {
        let budget = Budget::new(MAX_CELLS, MAX_CELLS);
        let size = selection.len();
        if serde_json::to_vec(&self.brush)
            .map_err(|_| "无效笔刷")?
            .len()
            .saturating_mul(size)
            > 16 * 1024 * 1024
        {
            return Err("笔刷数据过大，请缩小选区");
        }
        let state = self.brush.state()?;
        let op = if let Some(filter) = &self.filter {
            BatchOp::Replace {
                filter: BlockFilter::Exact(filter.state()?),
                target: state,
            }
        } else {
            BatchOp::Set(state)
        };
        let batch = apply_operation(selection, &op, budget, |at| {
            tools::known(world, at).map(|id| world.states[id as usize].clone())
        })
        .map_err(|_| "选区包含未载入的格子或受保护的方块实体，整笔修改已拒绝")?;
        if self.empty_only
            && selection
                .iter()
                .any(|at| world.grid.get(at).is_some_and(|id| *id != 0))
        {
            return Err("目标位置已有方块");
        }
        Ok(batch)
    }
    fn apply(&self, world: &mut Volume) -> Result<Effect> {
        self.size()?;
        let bounds = Box3i::new(self.min, self.max).map_err(|_| "无效选区")?;
        let budget = Budget::new(MAX_CELLS, MAX_CELLS);
        let selection = match self.pattern {
            Pattern::Fill => Selection::from_box(bounds, budget),
            Pattern::Shell => Selection::box_shell(bounds, 1, budget),
            Pattern::Walls => Selection::box_walls(bounds, 1, budget),
            Pattern::Outline => Selection::box_outline(bounds, 1, budget),
            Pattern::Line => owf_world::tools::line(self.min, self.max, budget),
        }
        .map_err(|_| "选区无法生成或超出预算")?;
        let batch = self.batch(world, &selection)?;
        let effect = Effect {
            changed: batch.stats.emitted,
            invalidate: affected(
                batch.intents.iter().map(|i| i.at),
                batch.touched_pages.iter().copied().collect(),
            ),
            cells: batch.intents.iter().map(|i| i.at).collect(),
            bedrock_records: Vec::new(),
            secondary_water: Vec::new(),
            entity_writes: Vec::new(),
            is_terrain: false,
        };
        for intent in batch.intents {
            let at = intent.at;
            let target = world.register(intent.state)?;
            write_cell(world, at, target)?;
        }
        Ok(effect)
    }
}
fn write_cell(world: &mut Volume, at: [i32; 3], target: u16) -> Result<()> {
    if world.render_center.is_some()
        && (!world.known_pages.contains(&split(at).0) || world.extraction_losses.get(at).is_some())
    {
        return Err("这处方块尚未加载或包含不能无损修改的数据");
    }
    if project_origin::is_project(world) && !project_origin::contains(world, at) {
        return Err("超出新建工程可写范围");
    }
    if target == 0 {
        if let Some(old) = world.grid.insert(at, 0).filter(|&v| v != 0)
            && world.in_view(split(at).0)
        {
            world.counts[old as usize] -= 1;
        }
    } else {
        world.put(at, target)?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct History {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    memberships: Vec<groups::Delta>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hotbar: materials::Slots,
    #[serde(default)]
    protected: Option<[[i32; 3]; 2]>,
    #[serde(default)]
    terrain: terrain::TerrainDocument,
    steps: Vec<Step>,
    cursor: usize,
    revision: u32,
}
impl History {
    fn validate(&self) -> Result<()> {
        if let Some([a, b]) = self.protected {
            Box3i::new(a, b).map_err(|_| "保护区无效")?;
        }
        materials::validate_slots(&self.hotbar)?;
        self.terrain.validate()?;
        linked::validate_history(self)?;
        groups::validate(self)?;
        if self.steps.len() > MAX_STEPS || self.cursor > self.steps.len() {
            return Err("工程历史无效或超过 256 步");
        }
        let mut work = 0;
        for s in &self.steps {
            work += s.size()?;
            if work > MAX_WORK {
                return Err("累计编辑量超过工程上限");
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct Status {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<groups::Info>,
    #[serde(rename = "activeGroup", skip_serializing_if = "Option::is_none")]
    pub active_group: Option<usize>,
    #[serde(rename = "worldProject", skip_serializing_if = "Option::is_none")]
    pub world_project: Option<streaming::Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectCreateIntent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub built: Option<usize>,
    #[serde(rename = "graphSettings", skip_serializing_if = "Option::is_none")]
    pub graph_settings: Option<generation::Settings>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hotbar: materials::Slots,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub district: Option<district::Report>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub road: Option<road::Report>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub instances: Vec<linked::Info>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_preview: Option<linked::Summary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clipboard: Option<[i32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clipboard_cells: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<[[i32; 3]; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    /// A rejected terrain action never puts a candidate on the undo stack.
    #[serde(rename = "terrainConflict", skip_serializing_if = "Option::is_none")]
    pub terrain_conflict: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placement: Option<PlacementStats>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub assets: Vec<AssetMeta>,
    pub protected: Option<[[i32; 3]; 2]>,
    #[serde(skip_serializing_if = "terrain::TerrainDocument::is_empty")]
    pub terrain: terrain::TerrainDocument,
    pub token: u64,
    pub revision: u32,
    /// Disambiguates a recordable edit from a change of tool or view.
    pub cursor: usize,
    pub undo: bool,
    pub redo: bool,
    pub pending: usize,
    pub dirty: bool,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    Group {
        op: groups::Operation,
    },
    // Only the Rust validator may construct this patch. IPC cannot deserialize it.
    #[serde(skip)]
    Building(Box<building::Prepared>),
    Build {
        stroke: Box<crate::build_strokes::StrokeRequest>,
    },
    Hotbar {
        index: usize,
        record: Option<Material>,
    },
    Copy {
        source: Region,
    },
    Tool {
        tool: Tool,
    },
    Protect {
        min: [i32; 3],
        max: [i32; 3],
    },
    Unlock,
    Repair {
        stroke: Stroke,
    },
    Preview {
        stroke: Stroke,
    },
    Masked {
        selection: selection::Spec,
        stroke: Stroke,
    },
    #[serde(rename = "graph_preview")]
    GraphPreview {
        #[serde(flatten)]
        request: Box<generation::PreviewRequest>,
    },
    #[serde(rename = "placement_preview")]
    PlacementPreview {
        #[serde(flatten)]
        request: Box<planning::PreviewRequest>,
    },
    District {
        op: Box<district::Request>,
    },
    CableRepair {
        line: [[i32; 3]; 2],
    },
    Road {
        op: Box<road::Request>,
    },
    Instance {
        op: linked::Action,
    },
    Terrain {
        op: terrain::TerrainAction,
    },
    Commit,
    Cancel,
    Undo,
    Redo,
    Slice {
        low: i32,
        high: i32,
    },
}
pub struct Editor {
    active_group: Option<usize>,
    pending_group: groups::Intent,
    stream: Option<streaming::Document>,
    graph: generation::Runtime,
    project: Option<ProjectCreateIntent>,
    source: Vec<u8>,
    material_origin: materials::Origin,
    pending_paint: bool,
    data_version: i32,
    base: Volume,
    current: Volume,
    base_entities: BTreeMap<[i32; 3], entity::EntityPayload>,
    live_entities: BTreeMap<[i32; 3], entity::EntityPayload>,
    effects: Vec<Effect>,
    cache: Vec<voxels::Page>,
    preview_effect: Effect,
    history: History,
    pending: Option<Step>,
    pending_asset: Option<(u64, u32)>,
    instance_conflict: Option<[i32; 3]>,
    assets: BTreeMap<u64, asset::AssetRecord>,
    next_asset_id: u64,
    clipboard: Option<Snapshot>,
    token: u64,
    low: i32,
    high: i32,
    saved: u32,
}
impl Editor {
    pub fn project(&self) -> Option<&ProjectCreateIntent> {
        self.project.as_ref()
    }
    pub fn create_project(intent: ProjectCreateIntent) -> Result<(Self, Preview)> {
        Self::open(project_origin::encode_source(&intent)?, i32::MIN, i32::MAX)
    }
    pub fn token(&self) -> u64 {
        self.token
    }
    pub fn open(input: Vec<u8>, low: i32, high: i32) -> Result<(Self, Preview)> {
        let (blueprint, input, data_version, java_entities) = schematic::unpack(input)?;
        let new_project = project_origin::is_source(&input);
        let (source, history) = if input.starts_with(MAGIC) {
            let header = input.get(4..8).ok_or("工程头不完整")?;
            let size = u32::from_le_bytes(header.try_into().unwrap()) as usize;
            let (bytes, metadata) = input[8..]
                .split_at_checked(size)
                .ok_or("工程源数据不完整")?;
            if metadata.len() > 2_097_152 {
                return Err("工程记录过大");
            }
            let h: History = serde_json::from_slice(metadata).map_err(|_| "无法解析工程记录")?;
            h.validate()?;
            (bytes.to_vec(), h)
        } else {
            (input, History::default())
        };
        let project = project_origin::is_source(&source)
            .then(|| project_origin::decode_source(&source))
            .transpose()?;
        let stream = streaming::Document::decode(&source)?;
        let data_version = if let Some(stream) = &stream {
            stream.source.data_version
        } else if project.as_ref().is_some_and(|p| p.platform == "java") {
            3465
        } else {
            data_version
        };
        let base = if let Some(stream) = &stream {
            if blueprint.is_some() {
                return Err("存档工程不能包含额外的蓝图数据");
            }
            stream.restore()?
        } else if let Some(view) = blueprint {
            let valid = match view.source {
                "nbt" => {
                    source.starts_with(b"OWJ1N")
                        && (source.get(5) == Some(&10) || source[5..].starts_with(&[31, 139, 8]))
                }
                "litematic" => source.starts_with(b"OWJ1L\x1f\x8b\x08"),
                _ => source.starts_with(&[31, 139, 8]),
            };
            if !valid || source.len() > owf_formats::LIMIT {
                return Err("无效的 Java 蓝图源文件");
            }
            view
        } else if let Some(ref p) = project {
            project_origin::build_volume(p, || false)?
        } else if source == [0] {
            voxels::demo()?
        } else {
            owf_formats::decode(&source)?
        };
        let mut material_origin = materials::Origin::default();
        let base_entities = if let Some(_stream) = &stream {
            material_origin = materials::Origin::from_window(&base);
            BTreeMap::new()
        } else if base.source == "bedrock" {
            if let Ok(input) =
                owf_formats::structure::BedrockStructure::from_bytes(&source, Default::default())
            {
                material_origin = materials::Origin::from_bedrock(&input);
                structure::extract_bedrock_entities(&input)
            } else {
                BTreeMap::new()
            }
        } else {
            java_entities
        };
        let mut base = base;
        for &at in base_entities.keys() {
            base.entity_cells.insert(at);
        }
        let mut editor = Self::empty(base, history, low, high);
        editor.source = if stream.is_some() { Vec::new() } else { source };
        editor.stream = stream;
        editor.project = project;
        editor.data_version = data_version;
        editor.material_origin = material_origin;
        editor.base_entities = base_entities;
        if new_project {
            editor.saved = u32::MAX;
        }
        Self::from_source(editor)
    }
    fn empty(base: Volume, history: History, low: i32, high: i32) -> Self {
        Self {
            active_group: None,
            pending_group: groups::Intent::Ordinary,
            source: vec![],
            stream: None,
            project: None,
            data_version: 0,
            material_origin: materials::Origin::default(),
            base,
            base_entities: BTreeMap::new(),
            graph: generation::Runtime::default(),
            saved: history.revision,
            history,
            current: Volume::new("demo"),
            live_entities: BTreeMap::new(),
            effects: vec![],
            cache: vec![],
            preview_effect: Effect::default(),
            pending: None,
            pending_paint: false,
            pending_asset: None,
            instance_conflict: None,
            assets: BTreeMap::new(),
            next_asset_id: 1,
            clipboard: None,
            token: 0,
            low,
            high,
        }
    }
    fn from_source(mut editor: Self) -> Result<(Self, Preview)> {
        let Self {
            ref base,
            ref history,
            ref base_entities,
            low,
            high,
            ..
        } = editor;
        let mut live_entities = base_entities.clone();
        let mut current = base.clone();
        let mut effects = Vec::new();
        for stroke in &history.steps[..history.cursor] {
            let eff = stroke.apply(&mut current)?;
            for (at, payload) in &eff.entity_writes {
                match payload {
                    Some(p) => {
                        live_entities.insert(*at, p.clone());
                    }
                    None => {
                        live_entities.remove(at);
                    }
                }
            }
            effects.push(eff);
        }
        editor.current = current;
        editor.live_entities = live_entities;
        editor.effects = effects;
        let view = editor.run(0, Action::Slice { low, high })?;
        Ok((editor, view))
    }
    /// Diagnostic for the most recent rejected instance edit. Never part of the project.
    pub fn instance_conflict(&self) -> Option<[i32; 3]> {
        self.instance_conflict
    }
    pub fn run(&mut self, token: u64, action: Action) -> Result<Preview> {
        self.run_checked(token, action, None, false, None)
    }
    pub fn run_interactive(
        &mut self,
        token: u64,
        action: Action,
        material: Option<Material>,
    ) -> Result<Preview> {
        self.run_checked(token, action, material, true, None)
    }
    fn run_checked(
        &mut self,
        token: u64,
        action: Action,
        material: Option<Material>,
        interactive: bool,
        first_write: Option<&mut FirstWrite<'_>>,
    ) -> Result<Preview> {
        self.instance_conflict = None;
        if token != self.token {
            return Err("工作区已变化，请重新选择");
        }
        let mut next = self.history.clone();
        let (mut low, mut high) = (self.low, self.high);
        let mut pending = None;
        let mut copied = None;
        let mut destination = None;
        let mut warning = None;
        let mut terrain_conflict = None;
        let mut placement = None;
        let mut next_pending_asset = self.pending_asset;
        let mut active_group = self.active_group;
        let mut group_intent = match &action {
            Action::Commit => self.pending_group.clone(),
            Action::Tool {
                tool: Tool::Place { .. },
            }
            | Action::PlacementPreview { .. } => groups::Intent::Place,
            Action::Build { .. }
            | Action::Repair { .. }
            | Action::Preview { .. }
            | Action::Masked { .. }
            | Action::Tool {
                tool: Tool::Flood { .. },
            } => groups::Intent::Paint,
            _ => groups::Intent::Ordinary,
        };
        let mut commit = false;
        let mut world = self.current.clone();
        let mut effect = Effect::default();
        let mut rebuild_all = false;
        if self.pending.is_some() && !matches!(action, Action::Cancel | Action::Commit) {
            return Err("请先应用或取消当前预览");
        }
        let cancel = matches!(action, Action::Cancel);
        let brush = match &action {
            Action::Preview { stroke }
            | Action::Repair { stroke }
            | Action::Masked { stroke, .. } => Some(&stroke.brush),
            Action::Tool {
                tool: Tool::Flood { brush, .. },
            } => Some(brush),
            _ => None,
        };
        if let Some(brush) = brush {
            self.authorize_brush(brush, material.as_ref())?;
        } else if material.is_some() {
            return Err("选材只能用于笔刷或填充操作");
        }
        let building = matches!(action, Action::Build { .. });
        let repair = matches!(action, Action::Repair { .. });
        let guard_paint = building
            || repair
            || (brush.is_some() && interactive)
            || (self.pending_paint && matches!(action, Action::Commit));
        match action {
            Action::Group {
                op: groups::Operation::Start { cells },
            } => {
                self.exact_solids(&cells)?;
                active_group = Some(next.cursor + 1);
                pending = Some(Step::GroupStart {
                    group_size: cells.len(),
                });
                group_intent = groups::Intent::Transform {
                    owner: None,
                    dest: cells,
                };
                commit = true;
            }
            Action::Group {
                op: op @ (groups::Operation::Add { .. } | groups::Operation::Remove { .. }),
            } => {
                let (step, intent) = self.member_edit(op)?;
                pending = Some(step);
                group_intent = intent;
                commit = true;
            }
            Action::Group { op } => {
                if let Some((patch, dest, intent)) = self.prepare_group(op, &mut active_group)? {
                    pending = Some(Step::Patch(patch));
                    destination = Some(dest);
                    group_intent = intent;
                }
            }
            Action::Hotbar { index, record } => {
                if index >= 9 {
                    return Err("快捷栏槽位必须在 1 至 9 之间");
                }
                if let Some(m) = &record {
                    self.capability(m).require()?;
                }
                if next.hotbar.is_empty() {
                    next.hotbar.resize(9, None);
                }
                next.hotbar[index] = record;
                if next.hotbar.iter().all(Option::is_none) {
                    next.hotbar.clear();
                }
                materials::validate_slots(&next.hotbar)?;
            }
            Action::Build { stroke } => {
                pending = Some(Step::Patch(self.build_patch(&stroke)?));
                // One mouse release, one revision. The common path below still
                // checks the entire history, the patch and the mesh before publishing.
                commit = true;
            }
            Action::GraphPreview { request } => {
                let event = self.graph_step(*request)?;
                warning = Some(format!(
                    "街区生成 · {} 格 · 手工格与桥下空间保留",
                    event.size()?
                ));
                destination = Some(event.bounds());
                pending = Some(Step::Generation(Box::new(event)));
            }
            Action::PlacementPreview { request } => {
                let (patch, bounds, key) = self.plan_warehouse_preview(&request)?;
                destination = Some(bounds);
                next_pending_asset = Some(key);
                pending = Some(Step::Patch(patch));
            }
            Action::Building(prepared) => {
                pending = Some(Step::Patch(prepared.0));
            }
            Action::Copy { source } => {
                copied = Some(self.capture(source)?);
            }
            Action::Tool { tool } => {
                match tool {
                    Tool::Place {
                        asset_id,
                        asset_version,
                        target,
                        anchor,
                        orientation,
                        empty,
                        allow_partial,
                    } => {
                        let (patch, dest, warnings, stats, key) = self.plan_place(
                            asset_id,
                            asset_version,
                            target,
                            anchor,
                            orientation,
                            empty,
                            allow_partial,
                            false,
                        )?;
                        destination = Some([dest.min(), dest.max()]);
                        placement = Some(stats);
                        next_pending_asset = Some(key);
                        if let Some(first) = warnings.first() {
                            let [x, y, z] = first.at.unwrap_or(dest.min());
                            warning = Some(format!(
                                "有 {} 项方向属性保留原值，请核对 {}（{x}, {y}, {z}）",
                                warnings.len(),
                                first.property.as_deref().unwrap_or("未知属性")
                            ));
                        }
                        pending = Some(Step::Patch(patch));
                    }
                    other => {
                        let plan = self.plan(other)?;
                        destination = Some([plan.destination.min(), plan.destination.max()]);
                        placement = None;
                        next_pending_asset = None;
                        if let Some(first) = plan.batch.warnings.first() {
                            let [x, y, z] = first.at.unwrap_or(plan.destination.min());
                            warning = Some(format!(
                                "有 {} 项方向属性保留原值，请核对 {}（{x}, {y}, {z}）",
                                plan.batch.warnings.len(),
                                first.property.as_deref().unwrap_or("未知属性")
                            ));
                        }
                        let patch = if plan.entity_writes.is_empty() {
                            Patch::from_batch(plan.batch)
                        } else {
                            let primary = plan
                                .batch
                                .intents
                                .into_iter()
                                .map(|i| (i.at, i.state, None))
                                .collect();
                            Patch::from_bridge_with_entities(
                                primary,
                                Vec::new(),
                                plan.entity_writes,
                            )?
                        };
                        pending = Some(Step::Patch(patch));
                    }
                };
            }
            Action::Protect { min, max } => {
                if self.project.is_some()
                    && (!project_origin::contains(&world, min)
                        || !project_origin::contains(&world, max))
                {
                    return Err("保护区超出新建工程可写范围");
                }
                if next.protected.is_some() {
                    return Err("请先解除已有保护区");
                }
                Box3i::new(min, max).map_err(|_| "保护区范围无效")?;
                next.protected = Some([min, max]);
            }
            Action::Unlock => {
                next.protected = None;
            }
            Action::Masked { stroke, selection } => {
                pending = Some(Step::Patch(self.mask_patch(&selection, &stroke)?));
            }
            Action::Preview { stroke } | Action::Repair { stroke } => {
                let size = stroke.size()?;
                if repair {
                    if size != 1 || stroke.brush.state()?.is_air() {
                        return Err("原地替换仅支持一个非空气方块");
                    }
                    if tools::known(&self.current, stroke.min).is_none_or(|id| id == 0) {
                        self.instance_conflict = Some(stroke.min);
                        return Err("原地替换只适用于已载入、可安全替换的实心方块");
                    }
                    commit = true;
                }
                if stroke.min[1] < low || stroke.max[1] > high {
                    return Err("选区超出可见高度");
                }
                pending = Some(Step::Brush(stroke));
            }
            Action::District { op } => {
                let e = self.plan_district(*op)?;
                warning = Some(format!(
                    "街区 · {} 格 · {} 页 · 去重 {} 格",
                    e.district_patch.writes.len(),
                    e.report.pages.len(),
                    e.report.duplicates
                ));
                destination = Some(e.report.bounds);
                pending = Some(Step::District(Box::new(e)));
            }
            Action::CableRepair { line } => {
                let plan = self.cable_repairs(line)?;
                warning = Some(format!("仅补空缺索段 · {} 格", plan.writes.len()));
                pending = Some(Step::Patch(plan));
            }
            Action::Road { op } => {
                let plan = self.plan_road(*op)?;
                destination = Some(plan.report.bounds);
                warning = Some(format!(
                    "道路 · {} 格 · {} 页 · 保留 {} 格",
                    plan.report.changed, plan.report.pages, plan.report.preserved
                ));
                pending = Some(Step::Road(Box::new(plan)));
            }
            Action::Instance { op } => {
                let moving = matches!(op, linked::Action::Move { .. });
                let plan = self.plan_link(op)?;
                next_pending_asset = plan.asset;
                commit = plan.asset.is_none() && !moving;
                if !commit {
                    destination = plan.event.info.as_ref().map(|i| i.bounds);
                }
                if let Some(summary) = &plan.event.summary {
                    warning = Some(format!(
                        "{} #{} · v{} → v{} · 保留 {} 格",
                        if moving { "移动实例" } else { "实例" },
                        plan.event.linked_id,
                        summary.previous,
                        summary.version,
                        summary.preserved.len()
                    ));
                }
                pending = Some(Step::Linked(Box::new(plan.event)));
            }
            Action::Terrain { op } => {
                let support = matches!(&op, terrain::TerrainAction::Supports { .. });
                let auto = matches!(
                    &op,
                    terrain::TerrainAction::Brush { .. }
                        | terrain::TerrainAction::ForestBrush { .. }
                );
                match self.terrain_preview(op, None)? {
                    terrain::TerrainPlanResult::Conflict(message)
                    | terrain::TerrainPlanResult::StreetContact(_, message) => {
                        terrain_conflict = Some(true);
                        warning = Some(message);
                    }
                    terrain::TerrainPlanResult::Joint(event, message) => {
                        destination = Some(event.report.bounds);
                        warning = Some(message);
                        pending = Some(Step::District(event));
                    }
                    terrain::TerrainPlanResult::MetadataOnly(doc) => {
                        if doc != self.history.terrain {
                            let step = Step::Terrain(terrain::TerrainStep {
                                terrain_doc: doc.clone(),
                                patch: None,
                            });
                            next.steps.truncate(next.cursor);
                            next.steps.push(step);
                            next.cursor += 1;
                            next.terrain = doc;
                            next.validate()?;
                            if serde_json::to_vec(&next)
                                .map_err(|_| "工程序列化失败")?
                                .len()
                                > 2_097_152 - 128
                            {
                                return Err("工程记录过大，无法保存本次操作");
                            }
                            effect.is_terrain = true;
                        }
                    }
                    terrain::TerrainPlanResult::Preview {
                        doc,
                        patch,
                        destination: dest,
                        impact,
                    } => {
                        if auto {
                            next.terrain = doc.clone();
                            commit = true;
                        } else {
                            destination = Some(dest);
                            warning = impact;
                        }
                        pending = Some(if support {
                            Step::Patch(patch)
                        } else {
                            Step::Terrain(terrain::TerrainStep {
                                terrain_doc: doc,
                                patch: Some(patch),
                            })
                        });
                    }
                }
            }
            Action::Commit => {
                if let Some((aid, aver)) = self.pending_asset
                    && !self
                        .assets
                        .get(&aid)
                        .is_some_and(|r| r.meta.version == aver)
                {
                    return Err("素材已被移除或更新，无法提交过期预览");
                }
                let committed = self.pending.clone().ok_or("没有可应用的预览")?;
                if let Some(doc) = committed.terrain_doc() {
                    next.terrain = doc.clone();
                }
                pending = Some(committed);
                next_pending_asset = None;
                commit = true;
            }
            Action::Undo => {
                if next.cursor == 0 {
                    return Err("没有可撤销的操作");
                }
                next.cursor -= 1;
                effect = self.effects[next.cursor].clone();
                world = self.base.clone();
                for s in &next.steps[..next.cursor] {
                    s.apply(&mut world)?;
                }
                next.terrain = next.steps[..next.cursor]
                    .iter()
                    .rev()
                    .find_map(Step::terrain_doc)
                    .cloned()
                    .unwrap_or_default();
            }
            Action::Redo => {
                if next.cursor >= next.steps.len() {
                    return Err("没有可重做的操作");
                }
                effect = next.steps[next.cursor].apply(&mut world)?;
                next.cursor += 1;
                next.terrain = next.steps[..next.cursor]
                    .iter()
                    .rev()
                    .find_map(Step::terrain_doc)
                    .cloned()
                    .unwrap_or_default();
            }
            Action::Slice { low: a, high: b } => {
                rebuild_all = true;
                low = a;
                high = b;
            }
            Action::Cancel => {
                effect = self.preview_effect.clone();
                next_pending_asset = None;
            }
        }
        if let Some(stroke) = &pending {
            next.steps.truncate(next.cursor);
            next.steps.push(stroke.clone());
            next.cursor += 1;
            effect = stroke.apply(&mut world)?;
            groups::record(&mut next, &group_intent, active_group, &effect, &world)?;
            next.validate()?;
            if serde_json::to_vec(&next)
                .map_err(|_| "工程序列化失败")?
                .len()
                > 2_097_152 - 128
            {
                return Err("工程记录过大，无法保存本次操作");
            }
        }
        if guard_paint {
            self.guard_material_cells(&effect.cells)?;
        }
        let changed = effect.changed;
        if pending.is_some()
            && changed == 0
            && !matches!(
                &pending,
                Some(Step::Linked(_) | Step::GroupStart { .. } | Step::MemberEdit { .. })
            )
        {
            return Err("没有匹配的变化");
        }
        if commit {
            pending = None;
        }
        if pending.is_some() {
            next = self.history.clone();
        }
        if !cancel && let Some([min, max]) = next.protected {
            let guard = Box3i::new(min, max).map_err(|_| "保护区无效")?;
            if let Some(at) = effect.cells.iter().find(|at| guard.contains(**at)) {
                self.instance_conflict = Some(*at);
                return Err("修改涉及受保护方块，整笔操作已取消");
            }
        }
        if next.cursor != self.history.cursor
            || next.hotbar != self.history.hotbar
            || next.protected != self.history.protected
            || next.terrain != self.history.terrain
        {
            next.revision = next.revision.checked_add(1).ok_or("修订号已达上限")?;
        }
        let mut result = voxels::render_cached(
            world.clone(),
            low,
            high,
            if rebuild_all { &[] } else { &self.cache },
            &effect.invalidate,
            !rebuild_all
                || ((self.project.is_some() || self.stream.is_some())
                    && world.max[1] >= low
                    && world.min[1] <= high)
                || (matches!(world.source, "bedrock" | "schem" | "nbt" | "litematic")
                    && world.pages.is_empty()
                    && world.max[1] >= low
                    && world.min[1] <= high),
        )?;
        // Validate all fallible projections before changing backups, the mesh
        // cache or the redo branch. A failed group move must remain retryable.
        let groups = groups::summaries(&next)?;
        let entities = if next.cursor != self.history.cursor {
            let mut rebuilt = self.base_entities.clone();
            let keep = next.cursor.min(self.history.cursor);
            let append = (next.cursor > self.history.cursor).then_some(&effect);
            for eff in self.effects[..keep].iter().chain(append) {
                for (at, payload) in &eff.entity_writes {
                    match payload {
                        Some(p) => {
                            rebuilt.insert(*at, p.clone());
                        }
                        None => {
                            rebuilt.remove(at);
                        }
                    }
                }
            }
            let total_bytes: usize = rebuilt.values().map(entity::EntityPayload::byte_len).sum();
            if total_bytes > entity::MAX_TOTAL_ENTITY_BYTES {
                return Err("方块实体累计数据超过 8 MiB 预算");
            }
            Some(rebuilt)
        } else {
            None
        };
        if next.revision != self.history.revision
            && let Some(doc) = &self.stream
        {
            if self.history.revision == 0
                && let Some(write) = first_write
            {
                let mut staged = doc.clone();
                staged.backup(&self.base, &effect.cells)?;
                let bytes = self.serialize_history(&next, Some(&staged))?;
                write(next.revision, &bytes)?;
                self.stream = Some(staged);
            } else if let Some(doc) = self.stream.as_mut() {
                doc.backup(&self.base, &effect.cells)?;
            }
        }
        self.cache = result.pages.clone();
        if pending.is_some() {
            self.preview_effect = effect;
        } else {
            if next.cursor > self.history.cursor {
                self.effects.truncate(self.history.cursor);
                self.effects.push(effect);
            }
            if let Some(entities) = entities {
                self.live_entities = entities;
            }
            self.current = world;
        }
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        if let Some(snapshot) = copied {
            self.clipboard = Some(snapshot);
        }
        active_group = active_group.filter(|id| groups.iter().any(|g| g.id == *id));
        result.edit = Some(Status {
            groups,
            active_group,
            world_project: self
                .stream
                .as_ref()
                .map(|doc| doc.status(&self.current, &self.effects[..next.cursor])),
            project: self.project.clone(),
            built: building.then_some(changed),
            graph_settings: generation::settings(&next),
            hotbar: next.hotbar.clone(),
            clipboard: self.clipboard.as_ref().map(|c| c.size),
            clipboard_cells: self.clipboard.as_ref().map(Snapshot::len),
            destination,
            warning,
            terrain_conflict,
            placement,
            assets: self.list_assets(),
            instances: linked::summaries(&next),
            road: road::report(&next, pending.as_ref()),
            district: district::report(&next, pending.as_ref()),
            instance_preview: match &pending {
                Some(Step::Linked(e)) => e.summary.clone(),
                _ => None,
            },
            protected: next.protected,
            terrain: pending
                .as_ref()
                .and_then(Step::terrain_doc)
                .cloned()
                .unwrap_or_else(|| next.terrain.clone()),
            token,
            revision: next.revision,
            cursor: next.cursor,
            undo: next.cursor > 0,
            redo: next.cursor < next.steps.len(),
            pending: if pending.is_some() { changed.max(1) } else { 0 },
            dirty: next.revision != self.saved,
        });
        self.history = next;
        self.active_group = active_group;
        self.pending_group = if pending.is_some() {
            group_intent
        } else {
            groups::Intent::Ordinary
        };
        self.pending_paint = guard_paint && pending.is_some();
        self.pending = pending;
        self.pending_asset = next_pending_asset;
        self.token = token;
        self.low = low;
        self.high = high;
        Ok(result)
    }
    // Source palette IDs remain stable as the edit session only appends new states.
    fn net_changes(&self, limit: usize) -> Result<BTreeSet<[i32; 3]>> {
        let mut changed = BTreeSet::new();
        for effect in &self.effects[..self.history.cursor] {
            for &at in &effect.cells {
                let block_diff = self.current.grid.get(at) != self.base.grid.get(at);
                let entity_diff = self.live_entities.get(&at) != self.base_entities.get(&at);
                if block_diff || entity_diff {
                    changed.insert(at);
                    if changed.len() > limit {
                        return Err("单次结构导出最多包含 65,536 格净修改，请先另存工程");
                    }
                }
            }
        }
        Ok(changed)
    }
    pub fn export(&self, token: u64) -> Result<Vec<u8>> {
        if token != self.token || self.pending.is_some() {
            return Err("请先应用或取消当前预览");
        }
        self.serialize_project()
    }
    /// Autosave must be able to finish even if another preview has started.
    /// The committed source and history contain no pending tool state.
    pub fn committed_draft(&self, token: u64, revision: u32) -> Result<Vec<u8>> {
        if token != self.token || revision != self.history.revision {
            return Err("工作区已变化，草稿请求已过期");
        }
        if revision == 0 && (self.project.is_none() || self.saved != u32::MAX) {
            return Err("工程没有需要暂存的修改");
        }
        self.serialize_project()
    }
    fn serialize_project(&self) -> Result<Vec<u8>> {
        self.serialize_history(&self.history, self.stream.as_ref())
    }
    fn serialize_history(
        &self,
        history: &History,
        stream: Option<&streaming::Document>,
    ) -> Result<Vec<u8>> {
        let metadata = serde_json::to_vec(history).map_err(|_| "工程序列化失败")?;
        if metadata.len() > 2_097_152 {
            return Err("工程记录过大");
        }
        let mut output = MAGIC.to_vec();
        let saved_source;
        let source = if let Some(doc) = stream {
            saved_source = doc.encode(&self.base)?;
            saved_source.as_slice()
        } else {
            &self.source
        };
        output.extend_from_slice(&(source.len() as u32).to_le_bytes());
        output.extend_from_slice(source);
        output.extend(metadata);
        Ok(output)
    }
    pub fn mark_saved(&mut self) {
        self.saved = self.history.revision;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn example() -> Action {
        serde_json::from_str(include_str!("../../../contracts/edit.example.json")).unwrap()
    }
    fn demo() -> Editor {
        Editor::open(vec![0], i32::MIN, i32::MAX).unwrap().0
    }
    fn surface(mut preview: Preview) -> serde_json::Value {
        preview.edit = None;
        serde_json::to_value(preview).unwrap()
    }
    #[test]
    fn preview_cancel_and_replay_across_negative_seams() {
        let mut e = demo();
        let original = e.export(e.token).unwrap();
        let before = e.token;
        let p = e.run(before, example()).unwrap();
        assert_eq!(p.edit.as_ref().unwrap().pending, 5);
        assert_eq!(e.history.revision, 0);
        assert!(e.export(e.token).is_err());
        assert!(e.run(before, Action::Commit).is_err());
        let cancel = e.run(e.token, Action::Cancel).unwrap();
        assert_eq!(surface(cancel), surface(voxels::preview(&[0]).unwrap()));
        assert_eq!(original, e.export(e.token).unwrap());
        e.run(e.token, example()).unwrap();
        let commit = e.run(e.token, Action::Commit).unwrap();
        assert_eq!(surface(p), surface(commit));
        let dirty = &e.effects[0].invalidate;
        assert!(dirty.contains(&[-1, 4, 0]) && dirty.contains(&[0, 4, -1]));
        let undo = e.run(e.token, Action::Undo).unwrap();
        assert_eq!(surface(undo), surface(voxels::preview(&[0]).unwrap()));
        let bytes = e.export(e.token).unwrap();
        let (mut reopened, view) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
        assert!(view.edit.unwrap().redo);
        let redo = reopened.run(reopened.token, Action::Redo).unwrap();
        let expected = voxels::render_cached(
            reopened.current.clone(),
            i32::MIN,
            i32::MAX,
            &[],
            &PageSet::new(),
            false,
        )
        .unwrap();
        assert_eq!(surface(redo), surface(expected));
        assert!(reopened.run(reopened.token, example()).is_err());
    }
    #[test]
    fn protected_cell_rejects_entire_stroke_and_undo() {
        let mut e = demo();
        let lock = || Action::Protect {
            min: [-1, 71, 0],
            max: [0, 71, 0],
        };
        e.run(e.token, lock()).unwrap();
        let bytes = e.export(e.token).unwrap();
        assert!(e.run(e.token, example()).is_err());
        assert_eq!(bytes, e.export(e.token).unwrap());
        e.run(e.token, Action::Unlock).unwrap();
        e.run(e.token, example()).unwrap();
        e.run(e.token, Action::Commit).unwrap();
        e.run(e.token, lock()).unwrap();
        assert!(e.run(e.token, Action::Undo).is_err());
        let (mut copy, _) = Editor::open(e.export(e.token).unwrap(), 0, 127).unwrap();
        assert!(copy.run(copy.token, Action::Undo).is_err());
        copy.run(copy.token, Action::Unlock).unwrap();
        copy.run(copy.token, Action::Undo).unwrap();
    }
    #[test]
    fn deleting_the_last_visible_cells_keeps_commit_and_undo_available() {
        let (mut e, _) = Editor::open(vec![0], 71, 71).unwrap();
        let Action::Preview { mut stroke } = example() else {
            unreachable!()
        };
        stroke.brush.id = "minecraft:air".into();
        stroke.brush.properties.clear();
        assert!(
            e.run(e.token, Action::Preview { stroke })
                .unwrap()
                .pages
                .is_empty()
        );
        assert!(e.run(e.token, Action::Commit).unwrap().pages.is_empty());
        assert!(!e.run(e.token, Action::Undo).unwrap().pages.is_empty());
    }
    #[test]
    fn unknown_and_over_budget_never_publish() {
        let mut e = demo();
        let token = e.token;
        for max in [64, i32::MAX] {
            let Action::Preview { mut stroke } = example() else {
                unreachable!()
            };
            stroke.max[0] = max;
            assert!(e.run(token, Action::Preview { stroke }).is_err());
            assert_eq!(e.token, token);
            assert!(e.pending.is_none());
        }
        let Action::Preview { stroke } = example() else {
            unreachable!()
        };
        let mut world = e.current.clone();
        let mut one = stroke.clone();
        one.min = [-1, 65, 1];
        one.max = one.min;
        let changes = one.apply(&mut world).unwrap();
        assert_eq!(changes.invalidate, PageSet::from([[-1, 4, 0], [0, 4, 0]]));
    }
}
