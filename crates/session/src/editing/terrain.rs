//! Non-destructive terrain objects, ordered layers, and transaction planning inside `Editor`.
use super::{Effect, MAX_CELLS, Result, tools};
use owf_formats::Volume;
use owf_world::{
    block::BlockState,
    terrain::{
        Surface,
        layers::{
            Blend, Falloff, LayerNode, LayerOp, SmoothBrush, Stroke, StrokeSpace, TerrainObject,
            Trail, changed_xz_regions, resolve_ops, sample_ops,
        },
    },
    tools::{Box3i, Budget, ToolError},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
mod areas;
mod trees;
pub use trees::{Sapling, TreeAsset};
mod guards;
mod support;
pub use areas::Area;
pub(super) use support::uphill_stair;

const MAX_OBJECTS: usize = 128;
const MAX_LAYERS: usize = 256;
const MAX_NAME_LEN: usize = 96;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum TerrainBlend {
    Set {
        target: f64,
    },
    RaiseTo {
        target: f64,
    },
    LowerTo {
        target: f64,
    },
    Offset {
        amount: f64,
    },
    Smooth {
        kernel_radius: usize,
        iterations: usize,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TerrainFalloff {
    Linear,
    Smooth,
}

impl From<TerrainFalloff> for Falloff {
    fn from(value: TerrainFalloff) -> Self {
        match value {
            TerrainFalloff::Linear => Self::Linear,
            TerrainFalloff::Smooth => Self::Smooth,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerrainSpace {
    World,
    Object { object_id: u64 },
}

impl From<TerrainSpace> for StrokeSpace {
    fn from(value: TerrainSpace) -> Self {
        match value {
            TerrainSpace::World => Self::World,
            TerrainSpace::Object { object_id } => Self::Object(object_id),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerrainObjectState {
    pub id: u64,
    pub name: String,
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub radius: f64,
    pub strength: f64,
    pub falloff: TerrainFalloff,
    pub blend: TerrainBlend,
    pub enabled: bool,
    pub hidden: bool,
    pub locked: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerrainLayerState {
    pub id: u64,
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub samples: Vec<[f64; 2]>,
    pub start: [f64; 2],
    pub end: [f64; 2],
    pub radius: f64,
    pub strength: f64,
    pub falloff: TerrainFalloff,
    pub blend: TerrainBlend,
    pub space: TerrainSpace,
    pub enabled: bool,
    pub hidden: bool,
    pub locked: bool,
}

fn default_schema() -> u32 {
    1
}
fn default_next_id() -> u64 {
    1
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerrainDocument {
    #[serde(default = "default_schema")]
    pub schema: u32,
    #[serde(default = "default_next_id")]
    pub next_id: u64,
    #[serde(default)]
    pub objects: Vec<TerrainObjectState>,
    #[serde(default)]
    pub layers: Vec<TerrainLayerState>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub areas: Vec<Area>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pins: Vec<[i32; 2]>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub saplings: Vec<Sapling>,
}

impl Default for TerrainDocument {
    fn default() -> Self {
        Self {
            schema: 1,
            next_id: 1,
            objects: Vec::new(),
            layers: Vec::new(),
            areas: Vec::new(),
            pins: Vec::new(),
            saplings: Vec::new(),
        }
    }
}

impl TerrainDocument {
    pub fn is_empty(&self) -> bool {
        self.objects.is_empty()
            && self.layers.is_empty()
            && self.areas.is_empty()
            && self.pins.is_empty()
    }

    pub fn validate(&self) -> Result<()> {
        if self.schema != 1 {
            return Err("不支持的地形图层版本");
        }
        if self.objects.len() > MAX_OBJECTS || self.layers.len() > MAX_LAYERS {
            return Err("地形对象或图层数量超出上限");
        }
        areas::validate(self)?;
        self.resolve_ops().map(|_| ())
    }

    fn resolve_ops(&self) -> Result<Vec<LayerOp<'_>>> {
        let mut world_objects = Vec::with_capacity(self.objects.len());
        for obj in &self.objects {
            validate_name(&obj.name)?;
            let blend = match obj.blend {
                TerrainBlend::Set { target } => Blend::Set(target),
                TerrainBlend::RaiseTo { target } => Blend::RaiseTo(target),
                TerrainBlend::LowerTo { target } => Blend::LowerTo(target),
                TerrainBlend::Offset { amount } => Blend::Offset(amount),
                TerrainBlend::Smooth { .. } => {
                    return Err("地形对象不支持平滑滤镜，请使用地形笔触图层");
                }
            };
            let stroke = Stroke::new_f64(
                obj.start,
                obj.end,
                obj.radius,
                obj.strength,
                obj.falloff.into(),
                blend,
            )
            .map_err(|_| "地形对象参数无效")?;
            world_objects.push(TerrainObject {
                id: obj.id,
                stroke,
                enabled: obj.enabled && !obj.hidden,
            });
        }

        let mut world_layers = Vec::with_capacity(self.layers.len());
        for layer in &self.layers {
            validate_name(&layer.name)?;
            let op = match layer.blend {
                TerrainBlend::Set { target } => LayerOp::Stroke(
                    Stroke::new_f64(
                        layer.start,
                        layer.end,
                        layer.radius,
                        layer.strength,
                        layer.falloff.into(),
                        Blend::Set(target),
                    )
                    .map_err(|_| "地形笔触参数无效")?,
                ),
                TerrainBlend::RaiseTo { target } => LayerOp::Stroke(
                    Stroke::new_f64(
                        layer.start,
                        layer.end,
                        layer.radius,
                        layer.strength,
                        layer.falloff.into(),
                        Blend::RaiseTo(target),
                    )
                    .map_err(|_| "地形笔触参数无效")?,
                ),
                TerrainBlend::LowerTo { target } => LayerOp::Stroke(
                    Stroke::new_f64(
                        layer.start,
                        layer.end,
                        layer.radius,
                        layer.strength,
                        layer.falloff.into(),
                        Blend::LowerTo(target),
                    )
                    .map_err(|_| "地形笔触参数无效")?,
                ),
                TerrainBlend::Offset { amount } => LayerOp::Stroke(
                    Stroke::new_f64(
                        layer.start,
                        layer.end,
                        layer.radius,
                        layer.strength,
                        layer.falloff.into(),
                        Blend::Offset(amount),
                    )
                    .map_err(|_| "地形笔触参数无效")?,
                ),
                TerrainBlend::Smooth {
                    kernel_radius,
                    iterations,
                } => LayerOp::Smooth(
                    SmoothBrush::new(
                        layer.start,
                        layer.end,
                        layer.radius,
                        layer.strength,
                        layer.falloff.into(),
                        kernel_radius,
                        iterations,
                    )
                    .map_err(|_| "平滑笔触参数无效")?,
                ),
            };
            let op = if layer.samples.is_empty() {
                op
            } else {
                if layer.samples.first() != Some(&layer.start)
                    || layer.samples.last() != Some(&layer.end)
                {
                    return Err("地形路径首尾与采样不一致");
                }
                LayerOp::Trail(
                    Trail::new(op, &layer.samples).map_err(|_| "地形路径坐标无效或超过 4096 点")?,
                )
            };
            world_layers.push(LayerNode {
                op,
                space: layer.space.into(),
                enabled: layer.enabled && !layer.hidden,
            });
        }

        resolve_ops(&world_objects, &world_layers).map_err(|_| "对象空间笔触引用的地形对象不存在")
    }
}

fn validate_name(name: &str) -> Result<()> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_NAME_LEN {
        return Err("名称须为 1–96 个字符");
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerrainTarget {
    Object { id: u64 },
    Layer { id: u64 },
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum TerrainAction {
    Supports {
        from: [i32; 2],
        to: [i32; 2],
    },
    PutArea {
        area: Area,
    },
    DeleteArea {
        id: u64,
    },
    Tree {
        at: [i32; 2],
        remove: bool,
        tree: Option<TreeAsset>,
    },
    RetainTree {
        at: [i32; 2],
    },
    MoveTree {
        at: [i32; 2],
        to: [i32; 2],
    },
    ForestBrush {
        area: Area,
        samples: Vec<[f64; 2]>,
        radius: f64,
        erase: bool,
    },
    Brush {
        name: String,
        samples: Vec<[f64; 2]>,
        radius: f64,
        strength: f64,
        falloff: TerrainFalloff,
        blend: TerrainBlend,
        space: TerrainSpace,
    },
    AddObject {
        name: String,
        start: [f64; 2],
        end: [f64; 2],
        radius: f64,
        strength: f64,
        falloff: TerrainFalloff,
        blend: TerrainBlend,
    },
    MoveObject {
        id: u64,
        delta: [f64; 2],
    },
    UpdateObject {
        id: u64,
        name: Option<String>,
        start: Option<[f64; 2]>,
        end: Option<[f64; 2]>,
        radius: Option<f64>,
        strength: Option<f64>,
        falloff: Option<TerrainFalloff>,
        blend: Option<TerrainBlend>,
        enabled: Option<bool>,
        hidden: Option<bool>,
    },
    DeleteObject {
        id: u64,
        detach_to_world: bool,
    },
    AddStroke {
        name: String,
        start: [f64; 2],
        end: [f64; 2],
        radius: f64,
        strength: f64,
        falloff: TerrainFalloff,
        blend: TerrainBlend,
        space: TerrainSpace,
    },
    UpdateStroke {
        id: u64,
        name: Option<String>,
        start: Option<[f64; 2]>,
        end: Option<[f64; 2]>,
        radius: Option<f64>,
        strength: Option<f64>,
        falloff: Option<TerrainFalloff>,
        blend: Option<TerrainBlend>,
        space: Option<TerrainSpace>,
        enabled: Option<bool>,
        hidden: Option<bool>,
    },
    ReorderStroke {
        id: u64,
        to_index: usize,
    },
    DeleteStroke {
        id: u64,
    },
    SetLock {
        target: TerrainTarget,
        locked: bool,
    },
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TerrainStep {
    pub(super) terrain_doc: TerrainDocument,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) patch: Option<tools::Patch>,
}

impl TerrainStep {
    pub(super) fn size(&self) -> Result<usize> {
        self.terrain_doc.validate()?;
        match &self.patch {
            Some(patch) => patch.size(),
            None => Ok(0),
        }
    }

    pub(super) fn apply(&self, world: &mut Volume) -> Result<Effect> {
        match &self.patch {
            Some(patch) => {
                let mut eff = patch.apply(world)?;
                eff.is_terrain = true;
                Ok(eff)
            }
            None => Ok(Effect {
                is_terrain: true,
                ..Effect::default()
            }),
        }
    }
}

pub(super) enum TerrainPlanResult {
    Conflict(String),
    StreetContact([i32; 2], String),
    Joint(Box<super::district::Event>, String),
    MetadataOnly(TerrainDocument),
    Preview {
        doc: TerrainDocument,
        patch: tools::Patch,
        destination: [[i32; 3]; 2],
        impact: Option<String>,
    },
}

fn is_foliage_or_non_ground(id: &str) -> bool {
    id.ends_with("_leaves")
        || matches!(
            id,
            "minecraft:short_grass"
                | "minecraft:leaves"
                | "minecraft:leaves2"
                | "minecraft:reeds"
                | "minecraft:sugar_cane"
                | "minecraft:tallgrass"
                | "minecraft:tall_grass"
                | "minecraft:fern"
                | "minecraft:large_fern"
                | "minecraft:dandelion"
                | "minecraft:poppy"
                | "minecraft:snow"
        )
}

fn is_water(id: &str) -> bool {
    matches!(id, "minecraft:water" | "minecraft:flowing_water")
}

fn is_natural_subsoil(id: &str) -> bool {
    matches!(
        id,
        "minecraft:dirt"
            | "minecraft:coarse_dirt"
            | "minecraft:rooted_dirt"
            | "minecraft:podzol"
            | "minecraft:mud"
            | "minecraft:sand"
            | "minecraft:red_sand"
            | "minecraft:gravel"
            | "minecraft:clay"
            | "minecraft:terracotta"
            | "minecraft:sandstone"
            | "minecraft:red_sandstone"
    )
}

struct ColumnInfo {
    surface: Surface,
    top_state: BlockState,
    sub_state: BlockState,
}

fn world_xz_bounds(base: &Volume) -> Option<[i32; 4]> {
    if base.source == "demo" {
        Some([-64, -64, 63, 63])
    } else if base.min[0] <= base.max[0] && base.min[2] <= base.max[2] {
        Some([base.min[0], base.min[2], base.max[0], base.max[2]])
    } else {
        None
    }
}

fn world_y_bounds(base: &Volume) -> [i32; 2] {
    if base.min[1] <= base.max[1] {
        [base.min[1], base.max[1]]
    } else if base.source == "demo" {
        [0, 127]
    } else {
        [0, 0]
    }
}

pub(super) fn surface_at(base: &Volume, p: [i32; 2]) -> Option<Surface> {
    let [lo, hi] = world_y_bounds(base);
    if lo.abs_diff(hi) > 4096 {
        return None;
    }
    inspect_base_column(base, p).map(|c| c.surface)
}
pub(super) fn natural_surface(block: &str) -> bool {
    guards::natural(block)
}

pub(super) fn recover_forest(
    base: &Volume,
    world: &mut Volume,
    doc: &TerrainDocument,
    old: &BTreeSet<[i32; 2]>,
    manual: &BTreeSet<[i32; 3]>,
    touched: &mut BTreeSet<[i32; 3]>,
) -> Result<()> {
    if old.is_empty() || doc.areas.is_empty() {
        return Ok(());
    }
    let model =
        areas::Field::build(doc, &doc.resolve_ops()?, base).map_err(|_| "请先加载原路段林区")?;
    for (root, members) in model.crowns {
        if doc.pins.contains(&root) || !members.iter().any(|p| old.contains(&[p[0], p[2]])) {
            continue;
        }
        if members.iter().any(|&p| {
            manual.contains(&p)
                || !world.in_view(owf_world::grid::split(p).0)
                || tools::read(world, p).is_none_or(|s| {
                    !s.is_air()
                        && Some(&s) != model.trees.get(&[p[0], p[2]]).and_then(|t| t.get(&p[1]))
                })
        }) {
            continue;
        }
        for p @ [x, y, z] in members {
            let state = model.trees[&[x, z]][&y].clone();
            let id = world.register(state)?;
            super::write_cell(world, p, id)?;
            touched.insert(p);
        }
    }
    Ok(())
}

/// Only intact, procedurally owned trees can make way for a new street.
/// Preserve every cell shared with a pinned, protected or edited tree.
pub(super) fn removable_trees(
    base: &Volume,
    current: &Volume,
    doc: &TerrainDocument,
    manual: &BTreeSet<[i32; 3]>,
    protected: Option<[[i32; 3]; 2]>,
) -> Result<Vec<Vec<[i32; 3]>>> {
    if doc.areas.is_empty() {
        return Ok(Vec::new());
    }
    let model = areas::Field::build(doc, &doc.resolve_ops()?, base)
        .map_err(|_| "请先加载林区并检查手种树")?;
    let mut kept = BTreeSet::new();
    let mut auto = Vec::new();
    for (root, cells) in model.crowns {
        if doc.pins.contains(&root)
            || cells.iter().any(|&at| {
                let [x, y, z] = at;
                manual.contains(&at)
                    || protected
                        .is_some_and(|[a, b]| (0..3).all(|i| (a[i]..=b[i]).contains(&at[i])))
                    || tools::read(current, at).as_ref()
                        != model.trees.get(&[x, z]).and_then(|t| t.get(&y))
            })
        {
            kept.extend(cells);
        } else {
            auto.push(cells);
        }
    }
    Ok(auto
        .into_iter()
        .map(|set| set.difference(&kept).copied().collect())
        .collect())
}
fn inspect_base_column(base: &Volume, [x, z]: [i32; 2]) -> Option<ColumnInfo> {
    let [y_min, y_max] = world_y_bounds(base);
    let mut water_top: Option<i32> = None;
    let mut ground_y: Option<i32> = None;
    let mut top_state: Option<BlockState> = None;
    let mut sub_state: Option<BlockState> = None;

    for y in (y_min..=y_max).rev() {
        let Some(id) = tools::known(base, [x, y, z]) else {
            continue;
        };
        if id == 0 {
            continue;
        }
        let state = &base.states[id as usize];
        if state.is_air() || is_foliage_or_non_ground(state.id()) {
            continue;
        }
        if is_water(state.id()) {
            if ground_y.is_none() && water_top.is_none() {
                water_top = Some(y);
            }
            continue;
        }
        if ground_y.is_none() {
            ground_y = Some(y);
            top_state = Some(state.clone());
        } else if sub_state.is_none() {
            if is_natural_subsoil(state.id()) {
                sub_state = Some(state.clone());
            }
            break;
        }
    }

    let g = ground_y?;
    let surface = Surface::new(g, water_top.filter(|&w| w > g)).ok()?;
    let top = top_state.unwrap_or_else(|| BlockState::new("minecraft:grass_block").unwrap());
    let sub = sub_state.unwrap_or_else(|| {
        if top.id() == "minecraft:grass_block" {
            BlockState::new("minecraft:dirt").unwrap()
        } else {
            BlockState::new("minecraft:stone").unwrap()
        }
    });
    Some(ColumnInfo {
        surface,
        top_state: top,
        sub_state: sub,
    })
}

fn apply_action_to_doc(
    current: &TerrainDocument,
    action: TerrainAction,
) -> Result<(TerrainDocument, bool)> {
    let mut next = current.clone();
    match action {
        TerrainAction::Supports { .. } => return Err("请使用当前工程预览配套建设"),
        TerrainAction::PutArea { mut area } => {
            if area.id == 0 {
                area.id = next.next_id;
                next.next_id = next.next_id.checked_add(1).ok_or("地形编号已达上限")?;
                next.areas.push(area);
            } else {
                let slot = next
                    .areas
                    .iter_mut()
                    .find(|a| a.id == area.id)
                    .ok_or("区域已移除，请重新选择")?;
                *slot = area;
            }
        }
        TerrainAction::DeleteArea { id } => {
            let index = next
                .areas
                .iter()
                .position(|a| a.id == id)
                .ok_or("区域已移除，请重新选择")?;
            next.areas.remove(index);
        }
        TerrainAction::RetainTree { .. } => return Err("尚未找到要保留的树"),
        TerrainAction::MoveTree { at, to } => {
            if next.pins.contains(&to) {
                return Err("目标已有手种树");
            }
            let p = next
                .pins
                .iter_mut()
                .find(|p| **p == at)
                .ok_or("手种树不存在")?;
            *p = to;
            if let Some(tree) = next.saplings.iter_mut().find(|s| s.at == at) {
                tree.at = to;
            }
        }
        TerrainAction::ForestBrush {
            mut area,
            samples,
            radius,
            erase,
        } => {
            area.paint(&samples, radius, erase)?;
            return apply_action_to_doc(current, TerrainAction::PutArea { area });
        }
        TerrainAction::Tree { at, remove, tree } => {
            if remove {
                let index = next
                    .pins
                    .iter()
                    .position(|p| *p == at)
                    .ok_or("未找到手种树")?;
                next.pins.remove(index);
                next.saplings.retain(|s| s.at != at);
            } else {
                if next.pins.contains(&at) {
                    return Err("此处已有手种树");
                }
                next.pins.push(at);
                if let Some(tree) = tree {
                    next.saplings.push(Sapling { at, tree });
                }
            }
        }
        TerrainAction::Brush {
            name,
            samples,
            radius,
            strength,
            falloff,
            blend,
            space,
        } => {
            if !(1..=4096).contains(&samples.len()) || !(0.5..=32.0).contains(&radius) {
                return Err("地形笔刷须为 1 至 4096 点，半径 0.5 至 32");
            }
            if let TerrainSpace::Object { object_id } = space
                && !next.objects.iter().any(|o| o.id == object_id && !o.locked)
            {
                return Err("山脊不存在或已锁定，请重新选择笔触空间");
            }
            let (mut doc, _) = apply_action_to_doc(
                current,
                TerrainAction::AddStroke {
                    name,
                    start: samples[0],
                    end: samples[samples.len() - 1],
                    radius,
                    strength,
                    falloff,
                    blend,
                    space,
                },
            )?;
            doc.layers.last_mut().ok_or("未创建笔触")?.samples = samples;
            doc.validate()?;
            return Ok((doc, false));
        }
        TerrainAction::SetLock { target, locked } => {
            match target {
                TerrainTarget::Object { id } => {
                    let obj = next
                        .objects
                        .iter_mut()
                        .find(|o| o.id == id)
                        .ok_or("未找到目标地形对象")?;
                    obj.locked = locked;
                }
                TerrainTarget::Layer { id } => {
                    let layer = next
                        .layers
                        .iter_mut()
                        .find(|l| l.id == id)
                        .ok_or("未找到目标地形笔触")?;
                    layer.locked = locked;
                }
            }
            return Ok((next, true));
        }
        TerrainAction::AddObject {
            name,
            start,
            end,
            radius,
            strength,
            falloff,
            blend,
        } => {
            if next.objects.len() >= MAX_OBJECTS {
                return Err("地形对象数量超出上限");
            }
            let id = next.next_id;
            next.next_id = next.next_id.checked_add(1).ok_or("地形编号已达上限")?;
            next.objects.push(TerrainObjectState {
                id,
                name: name.trim().to_string(),
                start,
                end,
                radius,
                strength,
                falloff,
                blend,
                enabled: true,
                hidden: false,
                locked: false,
            });
        }
        TerrainAction::MoveObject { id, delta } => {
            if !delta.into_iter().all(f64::is_finite) {
                return Err("移动增量必须为有限数值");
            }
            let obj = next
                .objects
                .iter_mut()
                .find(|o| o.id == id)
                .ok_or("未找到目标地形对象")?;
            if obj.locked {
                return Err("地形对象已锁定，请先解锁再移动");
            }
            obj.start = [obj.start[0] + delta[0], obj.start[1] + delta[1]];
            obj.end = [obj.end[0] + delta[0], obj.end[1] + delta[1]];
        }
        TerrainAction::UpdateObject {
            id,
            name,
            start,
            end,
            radius,
            strength,
            falloff,
            blend,
            enabled,
            hidden,
        } => {
            let obj = next
                .objects
                .iter_mut()
                .find(|o| o.id == id)
                .ok_or("未找到目标地形对象")?;
            if obj.locked {
                return Err("地形对象已锁定，请先解锁再编辑");
            }
            if let Some(n) = name {
                obj.name = n.trim().to_string();
            }
            if let Some(s) = start {
                obj.start = s;
            }
            if let Some(e) = end {
                obj.end = e;
            }
            if let Some(r) = radius {
                obj.radius = r;
            }
            if let Some(st) = strength {
                obj.strength = st;
            }
            if let Some(f) = falloff {
                obj.falloff = f;
            }
            if let Some(b) = blend {
                obj.blend = b;
            }
            if let Some(en) = enabled {
                obj.enabled = en;
            }
            if let Some(hi) = hidden {
                obj.hidden = hi;
            }
        }
        TerrainAction::DeleteObject {
            id,
            detach_to_world,
        } => {
            let idx = next
                .objects
                .iter()
                .position(|o| o.id == id)
                .ok_or("未找到目标地形对象")?;
            if next.objects[idx].locked {
                return Err("地形对象已锁定，请先解锁再删除");
            }
            if next
                .layers
                .iter()
                .any(|l| l.locked && l.space == (TerrainSpace::Object { object_id: id }))
            {
                return Err("仍有锁定的附着笔触，请先解锁");
            }
            let anchor = next.objects[idx].start;
            next.objects.remove(idx);
            if detach_to_world {
                for layer in &mut next.layers {
                    if layer.space == (TerrainSpace::Object { object_id: id }) {
                        layer.space = TerrainSpace::World;
                        layer.start = [layer.start[0] + anchor[0], layer.start[1] + anchor[1]];
                        layer.end = [layer.end[0] + anchor[0], layer.end[1] + anchor[1]];
                        for point in &mut layer.samples {
                            point[0] += anchor[0];
                            point[1] += anchor[1];
                        }
                    }
                }
            } else {
                next.layers
                    .retain(|l| l.space != (TerrainSpace::Object { object_id: id }));
            }
        }
        TerrainAction::AddStroke {
            name,
            start,
            end,
            radius,
            strength,
            falloff,
            blend,
            space,
        } => {
            if next.layers.len() >= MAX_LAYERS {
                return Err("地形笔触数量超出上限");
            }
            let id = next.next_id;
            next.next_id = next.next_id.checked_add(1).ok_or("地形编号已达上限")?;
            next.layers.push(TerrainLayerState {
                id,
                samples: vec![],
                name: name.trim().to_string(),
                start,
                end,
                radius,
                strength,
                falloff,
                blend,
                space,
                enabled: true,
                hidden: false,
                locked: false,
            });
        }
        TerrainAction::UpdateStroke {
            id,
            name,
            start,
            end,
            radius,
            strength,
            falloff,
            blend,
            space,
            enabled,
            hidden,
        } => {
            let layer = next
                .layers
                .iter_mut()
                .find(|l| l.id == id)
                .ok_or("未找到目标地形笔触")?;
            if layer.locked {
                return Err("地形笔触已锁定，请先解锁再编辑");
            }
            if let Some(n) = name {
                layer.name = n.trim().to_string();
            }
            if let (Some(s), Some(e)) = (start, end) {
                let delta = [s[0] - layer.start[0], s[1] - layer.start[1]];
                if (0..2).all(|i| (layer.end[i] + delta[i] - e[i]).abs() < 1e-7) {
                    for p in &mut layer.samples {
                        p[0] += delta[0];
                        p[1] += delta[1];
                    }
                }
            }
            if let Some(s) = start {
                layer.start = s;
            }
            if let Some(e) = end {
                layer.end = e;
            }
            if !layer.samples.is_empty() {
                if layer.samples.len() == 1 && layer.start != layer.end {
                    layer.samples.push(layer.end);
                }
                layer.samples[0] = layer.start;
                *layer.samples.last_mut().unwrap() = layer.end;
            }
            if let Some(r) = radius {
                layer.radius = r;
            }
            if let Some(st) = strength {
                layer.strength = st;
            }
            if let Some(f) = falloff {
                layer.falloff = f;
            }
            if let Some(b) = blend {
                layer.blend = b;
            }
            if let Some(sp) = space {
                layer.space = sp;
            }
            if let Some(en) = enabled {
                layer.enabled = en;
            }
            if let Some(hi) = hidden {
                layer.hidden = hi;
            }
        }
        TerrainAction::ReorderStroke { id, to_index } => {
            let from = next
                .layers
                .iter()
                .position(|l| l.id == id)
                .ok_or("未找到目标地形笔触")?;
            if next.layers[from].locked {
                return Err("地形笔触已锁定，请先解锁再排序");
            }
            let target = to_index.min(next.layers.len().saturating_sub(1));
            let item = next.layers.remove(from);
            next.layers.insert(target, item);
        }
        TerrainAction::DeleteStroke { id } => {
            let idx = next
                .layers
                .iter()
                .position(|l| l.id == id)
                .ok_or("未找到目标地形笔触")?;
            if next.layers[idx].locked {
                return Err("地形笔触已锁定，请先解锁再删除");
            }
            next.layers.remove(idx);
        }
    }
    next.validate()?;
    Ok((next, false))
}

pub(super) struct Guards<'a> {
    pub joint: bool,
    pub manual: &'a BTreeSet<[i32; 3]>,
    pub streets: BTreeSet<[i32; 2]>,
    pub protected: Option<[[i32; 3]; 2]>,
    pub streaming: bool,
}

#[derive(Serialize, Default)]
pub struct Feedback {
    /// World-space [x,z,old_ground,new_ground], sampled only for display.
    pub columns: Vec<[i32; 4]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

impl super::Editor {
    pub(super) fn street_columns(&self) -> BTreeSet<[i32; 2]> {
        let mut latest = BTreeSet::new();
        let mut columns = BTreeSet::new();
        for step in self.history.steps[..self.history.cursor].iter().rev() {
            if let super::Step::District(event) = step
                && let (Some(state), Some(summary)) = (&event.street, &event.report.street)
                && latest.insert(summary.id)
            {
                columns.extend(state.occupied.iter().copied());
            }
        }
        columns
    }
    pub(super) fn terrain_manual_cells(&self) -> BTreeSet<[i32; 3]> {
        let mut manual = BTreeSet::new();
        for (step, eff) in self.history.steps[..self.history.cursor]
            .iter()
            .zip(&self.effects)
        {
            if !eff.is_terrain
                && !matches!(step,super::Step::District(e) if e.street.as_ref().is_some_and(|s|!s.occupied.is_empty()))
            {
                manual.extend(eff.cells.iter().copied());
            }
        }
        manual.extend(self.live_entities.keys().copied());
        manual
    }
    pub fn terrain_feedback(
        &mut self,
        token: u64,
        op: TerrainAction,
    ) -> std::result::Result<Feedback, String> {
        if self.token != token || self.pending.is_some() {
            return Err("会话已变化或已有待应用候选".into());
        }
        if !matches!(
            op,
            TerrainAction::Brush { .. }
                | TerrainAction::ForestBrush { .. }
                | TerrainAction::AddObject { .. }
                | TerrainAction::MoveObject { .. }
                | TerrainAction::UpdateObject { .. }
                | TerrainAction::PutArea { .. }
        ) {
            return Err("当前操作不支持拖动预览".into());
        }
        let mut feedback = Feedback::default();
        let previous = self.instance_conflict.take();
        let result = self.terrain_preview(op, Some(&mut feedback));
        self.instance_conflict = previous;
        feedback.warning = match result {
            Ok(
                TerrainPlanResult::Conflict(message) | TerrainPlanResult::StreetContact(_, message),
            ) => Some(message),
            Err(message) => Some(message.to_string()),
            _ => None,
        };
        if feedback.warning.is_some() {
            feedback.columns.clear();
        }
        // Do not send a giant IPC packet to draw every column of a long trail.
        let stride = feedback.columns.len().div_ceil(4096);
        if stride > 1 {
            feedback.columns = feedback.columns.into_iter().step_by(stride).collect();
        }
        Ok(feedback)
    }
    pub(super) fn terrain_preview(
        &mut self,
        op: TerrainAction,
        mut feedback: Option<&mut Feedback>,
    ) -> Result<TerrainPlanResult> {
        let manual = self.terrain_manual_cells();
        let guards = Guards {
            joint: false,
            manual: &manual,
            streets: self.street_columns(),
            protected: self.history.protected,
            streaming: self.stream.is_some(),
        };
        let candidate = if !guards.streets.is_empty()
            && (matches!(
                &op,
                TerrainAction::AddObject { .. }
                    | TerrainAction::MoveObject { .. }
                    | TerrainAction::UpdateObject { .. }
            ) || matches!(&op,TerrainAction::PutArea{area} if area.is_hill()))
        {
            Some(op.clone())
        } else {
            None
        };
        let result = plan(
            &self.base,
            &self.current,
            &self.history.terrain,
            op,
            guards,
            [self.low, self.high],
            feedback.as_deref_mut(),
        )?;
        if let TerrainPlanResult::StreetContact(at, reason) = result {
            if let Some(action) = candidate {
                match self.landmass_street(at, action) {
                    Ok(event) => {
                        if let Some(view) = feedback {
                            view.columns.clear();
                            event.feedback(view);
                        }
                        let message = event.joint_description();
                        return Ok(TerrainPlanResult::Joint(Box::new(event), message));
                    }
                    Err(error) => {
                        let spot = self
                            .instance_conflict
                            .map(|p| format!(" {p:?}"))
                            .unwrap_or_default();
                        return Ok(TerrainPlanResult::Conflict(format!(
                            "X {} Z {} · 地形与街道联动受阻{spot} · {error}。整笔未应用",
                            at[0], at[1]
                        )));
                    }
                }
            }
            return Ok(TerrainPlanResult::Conflict(reason));
        }
        Ok(result)
    }
}

pub(super) fn plan_terrain(
    base: &Volume,
    current: &Volume,
    current_doc: &TerrainDocument,
    action: TerrainAction,
    guards: Guards<'_>,
    low: i32,
    high: i32,
) -> Result<TerrainPlanResult> {
    plan(
        base,
        current,
        current_doc,
        action,
        guards,
        [low, high],
        None,
    )
}

fn plan(
    base: &Volume,
    current: &Volume,
    current_doc: &TerrainDocument,
    action: TerrainAction,
    guards: Guards<'_>,
    [low, high]: [i32; 2],
    mut feedback: Option<&mut Feedback>,
) -> Result<TerrainPlanResult> {
    let brush = matches!(&action, TerrainAction::Brush { .. });
    if let TerrainAction::Supports { from, to } = action {
        return support::preview(current, current_doc, guards, from, to, [low, high]);
    }
    let action = if let TerrainAction::RetainTree { at } = action {
        let field = areas::Field::build(current_doc, &current_doc.resolve_ops()?, base)
            .map_err(|_| "当前林区待核对")?;
        let root = field
            .crowns
            .iter()
            .filter(|(p, members)| {
                !current_doc.pins.contains(p)
                    && members.len() > 1
                    && members.iter().any(|q| q[0] == at[0] && q[2] == at[1])
                    && members.iter().all(|&q| {
                        tools::read(current, q).as_ref()
                            == field
                                .trees
                                .get(&[q[0], q[2]])
                                .and_then(|cells| cells.get(&q[1]))
                    })
            })
            .min_by_key(|(p, _)| p[0].abs_diff(at[0]) + p[1].abs_diff(at[1]))
            .map(|(p, _)| *p)
            .ok_or("此处没有林区生成树，请点选树干或树冠")?;
        let tree = field
            .sources
            .get(&root)
            .and_then(|&i| current_doc.areas.get(i))
            .and_then(|a| a.tree.clone());
        TerrainAction::Tree {
            at: root,
            remove: false,
            tree,
        }
    } else {
        action
    };
    let mut action = action;
    if let TerrainAction::PutArea { area } = &mut action {
        area.protect(current_doc, &guards, base)?;
    }
    let manual_cells = guards.manual;
    let (next_doc, metadata_only) = apply_action_to_doc(current_doc, action)?;
    if metadata_only {
        return Ok(TerrainPlanResult::MetadataOnly(next_doc));
    }

    let ops_before = current_doc.resolve_ops()?;
    let ops_after = next_doc.resolve_ops()?;
    let mut regions = changed_xz_regions(&ops_before, &ops_after);
    let with_areas = areas::needed(current_doc, &next_doc, &regions)?;
    let strict = brush
        || guards.joint
        || !guards.streets.is_empty()
        || with_areas
        || guards.streaming
        || ops_before
            .iter()
            .chain(&ops_after)
            .any(|op| matches!(op, LayerOp::Trail(_)));

    let mut before = areas::Field::default();
    let mut after = areas::Field::default();
    if with_areas {
        if let Err(reason) = areas::window::changes(current_doc, &next_doc, base) {
            return Ok(TerrainPlanResult::Conflict(reason));
        }
        before = match areas::Field::build(current_doc, &ops_before, base) {
            Ok(field) => field,
            Err(reason) => return Ok(TerrainPlanResult::Conflict(reason)),
        };
        after = match areas::Field::build(&next_doc, &ops_after, base) {
            Ok(field) => field,
            Err(reason) => return Ok(TerrainPlanResult::Conflict(reason)),
        };
        before.exclude_streets(&guards.streets, &current_doc.pins);
        after.exclude_streets(&guards.streets, &next_doc.pins);
        for &p in &current_doc.pins {
            if next_doc.pins.contains(&p) && before.surfaces.get(&p) != after.surfaces.get(&p) {
                return Ok(TerrainPlanResult::Conflict(format!(
                    "手种树 X {} Z {} 的树基受影响，请绕开或先移除",
                    p[0], p[1]
                )));
            }
        }
        regions.extend(before.bounds);
        if before.bounds != after.bounds {
            regions.extend(after.bounds);
        }
    }
    if regions.is_empty() {
        return Ok(TerrainPlanResult::MetadataOnly(next_doc));
    }
    let Some([wx0, wz0, wx1, wz1]) = world_xz_bounds(base) else {
        return Err("当前场景没有可雕刻的地形范围");
    };
    if guards.streaming || (strict && base.source == "java") {
        // Distant unchanged layers are not dependencies of a local stroke.
        let (first, suffix) = owf_world::terrain::layers::unchanged_ends(&ops_before, &ops_after);
        for op in ops_before[first..ops_before.len() - suffix]
            .iter()
            .chain(&ops_after[first..ops_after.len() - suffix])
        {
            let scope = op
                .dependencies(Budget::new(1_048_576, MAX_CELLS))
                .map_err(|_| "地形依赖范围过大，请分笔操作")?;
            for [x, z] in scope {
                if !(wx0..=wx1).contains(&x)
                    || !(wz0..=wz1).contains(&z)
                    || inspect_base_column(base, [x, z]).is_none()
                {
                    return Ok(TerrainPlanResult::Conflict(format!(
                        "X {x} Z {z}（页 {} / {}）缺少可验证的地表，请补读附近区块。整笔未应用",
                        x.div_euclid(16),
                        z.div_euclid(16)
                    )));
                }
            }
        }
    }

    let mut clipped_regions = Vec::new();
    for raw in regions {
        let min_x = raw[0].max(wx0);
        let min_z = raw[1].max(wz0);
        let max_x = raw[2].min(wx1);
        let max_z = raw[3].min(wz1);
        if min_x <= max_x && min_z <= max_z {
            clipped_regions.push([min_x, min_z, max_x, max_z]);
        }
    }
    if clipped_regions.is_empty() {
        return Err("地形作用范围完全位于当前场景边界之外");
    }

    let smooth_pad_before: usize = ops_before.iter().map(LayerOp::apron_padding).sum();
    let smooth_pad_after: usize = ops_after.iter().map(LayerOp::apron_padding).sum();
    let [base_y_min, base_y_max] = world_y_bounds(base);
    let bedrock = matches!(base.source, "bedrock" | "project_bedrock");
    let water_state = if with_areas || bedrock {
        areas::material(base, "minecraft:water")?
    } else {
        BlockState::new("minecraft:water")
            .unwrap()
            .with_property("level", 0)
            .unwrap()
    };
    let stone_state = if bedrock {
        areas::material(base, "minecraft:stone")?
    } else {
        BlockState::new("minecraft:stone").unwrap()
    };
    let air_state = BlockState::air();

    let mut writes: Vec<(
        [i32; 3],
        BlockState,
        Option<owf_formats::structure::BedrockPaletteEntry>,
    )> = Vec::new();
    let mut visited_xz: BTreeSet<[i32; 2]> = BTreeSet::new();
    let mut vegetation = 0;
    let mut dest_min = [i32::MAX; 3];
    let mut dest_max = [i32::MIN; 3];

    for [min_x, min_z, max_x, max_z] in clipped_regions {
        let width = usize::try_from(max_x.abs_diff(min_x) + 1).map_err(|_| "地形宽度溢出")?;
        let depth = usize::try_from(max_z.abs_diff(min_z) + 1).map_err(|_| "地形深度溢出")?;
        let budget_for = |pad: usize| {
            let scanned = (width + 2 * (1 + pad)) * (depth + 2 * (1 + pad));
            Budget::new(scanned.clamp(4096, 1_048_576), MAX_CELLS)
        };
        let map_sample_err = |err: ToolError| match err {
            ToolError::ScanBudgetExceeded { .. } | ToolError::OutputBudgetExceeded { .. } => {
                "地形影响范围超出单次 65,536 格预算"
            }
            _ => "地形高度采样失败",
        };

        let tile_before = if ops_before.is_empty() {
            None
        } else {
            Some(
                sample_ops(
                    [min_x, min_z],
                    [width, depth],
                    budget_for(smooth_pad_before),
                    &ops_before,
                    |at| Ok(inspect_base_column(base, at).map(|c| c.surface)),
                    || false,
                )
                .map_err(map_sample_err)?,
            )
        };
        let tile_after = sample_ops(
            [min_x, min_z],
            [width, depth],
            budget_for(smooth_pad_after),
            &ops_after,
            |at| Ok(inspect_base_column(base, at).map(|c| c.surface)),
            || false,
        )
        .map_err(map_sample_err)?;

        for ([x, z], after_cell) in tile_after.page_order() {
            if !visited_xz.insert([x, z]) {
                continue;
            }
            let Some(new_surf) = after.surfaces.get(&[x, z]).copied().or(after_cell.surface) else {
                continue;
            };
            let Some(base_col) = inspect_base_column(base, [x, z]) else {
                continue;
            };
            let old_surf = before
                .surfaces
                .get(&[x, z])
                .copied()
                .or_else(|| {
                    tile_before
                        .as_ref()
                        .and_then(|t| t.get([x, z]))
                        .and_then(|c| c.surface)
                })
                .unwrap_or(base_col.surface);

            // Columns whose target surface did not change (e.g., corners, gaps, read-only halos)
            // must never be rewritten or checked for manual-block conflicts.
            let old_tree = before.trees.get(&[x, z]);
            let new_tree = after.trees.get(&[x, z]);
            if old_surf == new_surf && old_tree == new_tree {
                continue;
            }

            let base_g = base_col.surface.ground();
            let base_w = base_col.surface.water();
            let old_g = old_surf.ground();
            let old_w = old_surf.water();
            let new_g = new_surf.ground();
            let new_w = new_surf.water();
            if let Some(report) = &mut feedback
                && new_g != old_g
            {
                report.columns.push([x, z, old_g, new_g]);
            }
            if let Some(report) = &mut feedback
                && old_tree != new_tree
            {
                let mut levels = BTreeSet::new();
                for t in [old_tree, new_tree].into_iter().flatten() {
                    levels.extend(t.keys().copied());
                }
                for y in levels {
                    let before = old_tree.and_then(|tree| tree.get(&y));
                    let after = new_tree.and_then(|tree| tree.get(&y));
                    if before != after {
                        let floor = y.saturating_sub(1);
                        report.columns.push(if after.is_some() {
                            [x, z, floor, y]
                        } else {
                            [x, z, y, floor]
                        });
                    }
                }
            }

            if !matches!(base.source, "demo" | "java")
                && (new_g < base_y_min
                    || new_g > base_y_max
                    || new_w.is_some_and(|w| w > base_y_max))
            {
                return Err("地形高度超出当前结构或蓝图垂直范围");
            }

            let base_top = base_w.map_or(base_g, |w| w.max(base_g));
            let old_top = old_w.map_or(old_g, |w| w.max(old_g));
            let new_top = new_w.map_or(new_g, |w| w.max(new_g));
            let y_lo = base_g.min(old_g).min(new_g);
            let surface_top = base_top.max(old_top).max(new_top);
            let y_hi = [old_tree, new_tree]
                .into_iter()
                .flatten()
                .filter_map(|t| t.keys().next_back().copied())
                .fold(surface_top, i32::max);

            if y_lo < low || y_hi > high {
                return Err("选区超出可见高度");
            }
            if base.min[1].min(y_lo).abs_diff(base.max[1].max(y_hi)) >= 512 {
                return Err("地形修改超出 512 格垂直预览跨度");
            }

            if strict
                && let Some(issue) = guards.check_column(base, [x, z], old_g, new_g, &base_col)
            {
                if guards.streets.contains(&[x, z])
                    && let TerrainPlanResult::Conflict(text) = issue
                {
                    return Ok(TerrainPlanResult::StreetContact([x, z], text));
                }
                return Ok(issue);
            }
            let restored_to_base = new_g == base_g && new_w == base_w;
            let is_grass_top = base_col.top_state.id() == "minecraft:grass_block";
            for y in y_lo..=y_hi {
                let was_tree = old_tree.and_then(|t| t.get(&y));
                let tree = new_tree.and_then(|t| t.get(&y));
                if (old_surf == new_surf || y > surface_top) && was_tree == tree {
                    continue;
                }
                let base_id = base.grid.get([x, y, z]).copied().unwrap_or(0);
                let base_state = &base.states[base_id as usize];
                let desired = if let Some(tree) = tree {
                    tree
                } else if restored_to_base || y > surface_top {
                    base_state
                } else if new_g > base_g {
                    if y < base_g {
                        base_state
                    } else if y == base_g {
                        if is_grass_top {
                            if new_g - y <= 2 {
                                &base_col.sub_state
                            } else {
                                &stone_state
                            }
                        } else {
                            base_state
                        }
                    } else if y <= new_g {
                        if y == new_g {
                            &base_col.top_state
                        } else if new_g - y <= 2 && is_grass_top {
                            &base_col.sub_state
                        } else {
                            &stone_state
                        }
                    } else if new_w.is_some_and(|w| y <= w) {
                        &water_state
                    } else {
                        base_state
                    }
                } else if y < new_g {
                    base_state
                } else if y == new_g {
                    if base_state.id() == "minecraft:bedrock" {
                        base_state
                    } else {
                        &base_col.top_state
                    }
                } else if y <= base_g {
                    if new_w.is_some_and(|w| y <= w) {
                        &water_state
                    } else {
                        &air_state
                    }
                } else if new_w.is_some_and(|w| y <= w) {
                    &water_state
                } else if was_tree.is_some() || base_w.is_some_and(|w| y <= w) {
                    &air_state
                } else {
                    base_state
                };

                let existing_id = current.grid.get([x, y, z]).copied().unwrap_or(0);
                let existing_state = &current.states[existing_id as usize];
                if existing_state == desired {
                    continue;
                }
                if strict
                    && (tools::known(base, [x, y, z]).is_none()
                        || manual_cells.contains(&[x, y, z])
                        || guards.protected.is_some_and(|[a, b]| {
                            (0..3).all(|i| (a[i]..=b[i]).contains(&[x, y, z][i]))
                        }))
                {
                    return Ok(TerrainPlanResult::Conflict(format!(
                        "X {x} Y {y} Z {z} 涉及保护、手改、实体或未载入格，操作未应用"
                    )));
                }
                if manual_cells.contains(&[x, y, z]) || base.entity_cells.contains(&[x, y, z]) {
                    return Err("地形修改涉及手工建筑或实体格，已保留手工地物");
                }
                for (axis, v) in [x, y, z].into_iter().enumerate() {
                    dest_min[axis] = dest_min[axis].min(v);
                    dest_max[axis] = dest_max[axis].max(v);
                }
                if was_tree.is_some() || tree.is_some() {
                    vegetation += 1;
                }
                writes.push(([x, y, z], desired.clone(), None));
                if writes.len() > MAX_CELLS {
                    return Err("地形单次修改超过 65,536 格，请缩小范围");
                }
            }
        }
    }

    if writes.is_empty() {
        if brush {
            return Ok(TerrainPlanResult::Conflict(
                "本次笔触没有改变方块，请检查笔刷强度与地表高度".into(),
            ));
        }
        return Ok(TerrainPlanResult::MetadataOnly(next_doc));
    }

    Box3i::new(dest_min, dest_max).map_err(|_| "地形影响范围无效")?;
    let impact = with_areas.then(|| {
        format!(
            "圈地预览 · 地表与水体 {} 格 · 植被 {} 格 · 道路、建筑等非自然地表避让 {} 列",
            writes.len() - vegetation,
            vegetation,
            after.avoided
        )
    });
    let patch = tools::Patch::from_bridge(writes, Vec::new())?;
    Ok(TerrainPlanResult::Preview {
        doc: next_doc,
        patch,
        destination: [dest_min, dest_max],
        impact,
    })
}
