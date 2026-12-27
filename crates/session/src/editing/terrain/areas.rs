//! World-space planning over the editor's immutable source plus sculpt layers.
//! Both states are evaluated, so moving a contour also restores its old site.
use super::*;
use crate::{block_eligibility::default_material, landscape_mesh};
use owf_world::{
    landscape::{self, LandscapeKind, LandscapeLayer, LandscapeSample},
    regions::{Boundary, Region, RegionSample},
};
use std::collections::BTreeMap;

type Xz = [i32; 2];
pub(super) mod window;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Recipe {
    Forest { density: u8 },
    Mountain { height: u8 },
    Wooded { height: u8, density: u8 },
    Lake { level: i32, depth: u8 },
    Reserve,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Area {
    #[serde(default)]
    understory: u8,
    #[serde(default)]
    reeds: u8,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    setbacks: Vec<Xz>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) tree: Option<TreeAsset>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    painted: Vec<[i32; 3]>,
    #[serde(default)]
    pub id: u64,
    name: String,
    outline: Vec<Xz>,
    seed: u32,
    feather: u8,
    recipe: Recipe,
}

#[derive(Clone)]
struct Mask {
    polygon: Option<Region>,
    painted: BTreeMap<Xz, bool>,
}
impl Mask {
    fn sample(&self, p: Xz) -> RegionSample {
        match self.painted.get(&p) {
            Some(true) => RegionSample {
                inside: true,
                weight: 1.,
                distance: 1.,
            },
            Some(false) => RegionSample::default(),
            None => self
                .polygon
                .as_ref()
                .map(|r| r.sample(p))
                .unwrap_or_default(),
        }
    }
}

impl Area {
    pub(super) fn is_hill(&self) -> bool {
        matches!(self.recipe, Recipe::Mountain { .. } | Recipe::Wooded { .. })
    }
    /// Fix the clearance at creation. New manual changes still go through the
    /// transaction guard when an old area moves: they never become terrain.
    pub(super) fn protect(
        &mut self,
        doc: &TerrainDocument,
        guards: &Guards,
        base: &Volume,
    ) -> Result<()> {
        self.setbacks.clear();
        if !matches!(self.recipe, Recipe::Mountain { .. } | Recipe::Wooded { .. }) {
            return Ok(());
        }
        if let Some(previous) = doc.areas.iter().find(|a| a.id == self.id) {
            self.setbacks.clone_from(&previous.setbacks);
            return Ok(());
        }
        self.region()?;
        let mut bounds = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        for p in &self.outline {
            for i in 0..2 {
                if p[i].unsigned_abs() > 30_000_001 {
                    return Err("山地区域越界");
                }
                bounds[i] = bounds[i].min(p[i] - 2);
                bounds[i + 2] = bounds[i + 2].max(p[i] + 2);
            }
        }
        let [l, t, r, b] = bounds;
        if l.abs_diff(r) > 130 || t.abs_diff(b) > 130 {
            return Err("山地区域过大，请缩小范围");
        }
        let mut columns = BTreeSet::new();
        for &[x, _, z] in guards.manual {
            if (l..=r).contains(&x) && (t..=b).contains(&z) {
                columns.insert([x, z]);
            }
        }
        if let Some([a, c]) = guards.protected {
            for x in l.max(a[0])..=r.min(c[0]) {
                for z in t.max(a[2])..=b.min(c[2]) {
                    columns.insert([x, z]);
                }
            }
        }
        for p in &doc.pins {
            if (l..=r).contains(&p[0]) && (t..=b).contains(&p[1]) {
                columns.insert(*p);
            }
        }
        // The imported shell may include doors, road paving and buried work.
        // Protection is measured against the immutable source, never against
        // a surface already raised by this region.
        for x in l..=r {
            for z in t..=b {
                if let Some(c) = inspect_base_column(base, [x, z])
                    && guards
                        .check_column(base, [x, z], c.surface.ground(), c.surface.ground(), &c)
                        .is_some()
                {
                    columns.insert([x, z]);
                }
            }
        }
        self.setbacks = columns.into_iter().collect();
        Ok(())
    }
    pub(super) fn paint(&mut self, samples: &[[f64; 2]], radius: f64, erase: bool) -> Result<()> {
        if !matches!(self.recipe, Recipe::Forest { .. })
            || !(0.5..=16.).contains(&radius)
            || self.painted.len() > 16384
        {
            return Err("林区笔刷半径为 0.5 至 16 格");
        }
        let stroke = Stroke::new(
            [0, 0],
            [0, 0],
            radius,
            1.,
            Falloff::Linear,
            Blend::Offset(1.),
        )
        .map_err(|_| "林区笔刷参数无效")?;
        let mask = Trail::new(LayerOp::Stroke(stroke), samples)
            .map_err(|_| "林区路径需要 1 至 4096 个点")?;
        let cells = LayerOp::Trail(mask)
            .dependencies(Budget::new(65_536, 16_384))
            .map_err(|_| "林区笔刷超出预算，请缩小范围")?;
        let mut map: BTreeMap<_, _> = self
            .painted
            .iter()
            .map(|&[x, z, on]| ([x, z], on))
            .collect();
        for p in cells {
            map.insert(p, i32::from(!erase));
        }
        self.painted = map.into_iter().map(|([x, z], on)| [x, z, on]).collect();
        Ok(())
    }
    fn region(&self) -> Result<Mask> {
        if self.painted.len() > 16384
            || (!self.painted.is_empty() && !matches!(self.recipe, Recipe::Forest { .. }))
        {
            return Err("笔刷蒙版仅用于林区，最多 16,384 列");
        }
        let mut painted = BTreeMap::new();
        for &[x, z, on] in &self.painted {
            if !matches!(on, 0 | 1) || painted.insert([x, z], on == 1).is_some() {
                return Err("林区笔刷蒙版无效");
            }
        }
        if self.outline.is_empty() && !painted.is_empty() {
            return Ok(Mask {
                polygon: None,
                painted,
            });
        }
        if !(3..=256).contains(&self.outline.len()) || self.feather > 24 {
            return Err("区域需要 3 到 256 个拐点，过渡宽度不超过 24 格");
        }
        Region::new(
            self.outline.clone(),
            vec![],
            Boundary::Exact,
            0,
            self.feather,
            u64::from(self.seed),
        )
        .map(|polygon| Mask {
            polygon: Some(polygon),
            painted,
        })
        .map_err(|_| "圈地轮廓无效，请避开回折或交叉")
    }
}

pub(super) fn validate(doc: &TerrainDocument) -> Result<()> {
    if doc.areas.is_empty() && doc.pins.is_empty() && doc.saplings.is_empty() {
        return Ok(());
    }
    if doc.areas.len() > 12 || doc.pins.len() > 128 {
        return Err("地形区域最多 12 层，手种树最多 128 棵");
    }
    let mut ids = BTreeSet::new();
    let mut layers = 0;
    for a in &doc.areas {
        if a.understory > 100
            || a.reeds > 100
            || (a.understory != 0
                && !matches!(a.recipe, Recipe::Forest { .. } | Recipe::Wooded { .. }))
            || (a.reeds != 0 && !matches!(a.recipe, Recipe::Lake { .. }))
        {
            return Err("林下或岸线植被需要匹配区域，密度范围为 0 到 100");
        }
        if a.setbacks.len() > 17_161
            || a.setbacks
                .iter()
                .flatten()
                .any(|p| p.unsigned_abs() > 30_000_005)
        {
            return Err("山脚退让范围过大");
        }
        validate_name(&a.name)?;
        if a.id == 0 || a.id >= doc.next_id || !ids.insert(a.id) {
            return Err("圈地编号无效或重复");
        }
        match a.recipe {
            Recipe::Mountain { height: 1..=80 }
            | Recipe::Lake {
                level: -4096..=4096,
                depth: 1..=32,
            }
            | Recipe::Forest { density: 0..=100 }
            | Recipe::Reserve => layers += 1,
            Recipe::Wooded {
                height: 1..=80,
                density: 0..=100,
            } => layers += 2,
            _ => return Err("地形生成参数无效"),
        }
        if let Some(tree) = &a.tree {
            if !matches!(a.recipe, Recipe::Forest { .. } | Recipe::Wooded { .. }) {
                return Err("该区域不支持树木素材");
            }
            tree.shape()?;
        }
        a.region()?;
    }
    if layers > 12 {
        return Err("地形区域最多 12 层，山地林带占两层");
    }
    let mut pinned = BTreeSet::new();
    for &p in &doc.pins {
        if !pinned.insert(p) {
            return Err("手种树位置重复");
        }
    }
    if doc.saplings.len() > doc.pins.len() {
        return Err("手种树素材与树位不一致");
    }
    for saved in &doc.saplings {
        if !pinned.remove(&saved.at) {
            return Err("手种树素材引用重复或树位缺失");
        }
        saved.tree.shape()?;
    }
    window::valid(doc)
}

fn scope(doc: &TerrainDocument) -> Result<Option<[i32; 4]>> {
    scope_of(&doc.areas, &doc.pins, &doc.saplings)
}
fn scope_of(areas: &[Area], pins: &[Xz], saplings: &[Sapling]) -> Result<Option<[i32; 4]>> {
    let mut pad = 1;
    for tree in areas
        .iter()
        .filter_map(|a| a.tree.as_ref())
        .chain(saplings.iter().map(|a| &a.tree))
    {
        pad = pad.max(tree.shape()?.radius);
    }
    let mut bounds = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
    for p in areas
        .iter()
        .flat_map(|a| {
            a.outline
                .iter()
                .copied()
                .chain(a.painted.iter().map(|p| [p[0], p[1]]))
        })
        .chain(pins.iter().copied())
    {
        for i in 0..2 {
            if p[i].unsigned_abs() > 30_000_001 {
                return Err("圈地超出世界坐标范围");
            }
            bounds[i] = bounds[i].min(p[i] - pad);
            bounds[i + 2] = bounds[i + 2].max(p[i] + pad);
        }
    }
    if bounds[0] > bounds[2] {
        return Ok(None);
    }
    // Include the crown of boundary trees, but not the empty column beyond
    // the right/bottom polygon edge unless a pin actually uses that column.
    for i in 0..2 {
        if !pins.iter().any(|p| p[i] + pad == bounds[i + 2])
            && !areas
                .iter()
                .any(|a| a.painted.iter().any(|p| p[i] + pad == bounds[i + 2]))
        {
            bounds[i + 2] -= 1;
        }
        if bounds[i].abs_diff(bounds[i + 2]) >= 128 {
            return Err("圈地与手种树的整体范围超过 126×126 格");
        }
    }
    Ok(Some(bounds))
}

#[derive(Default)]
pub(super) struct Field {
    pub sources: BTreeMap<Xz, usize>,
    pub bounds: Option<[i32; 4]>,
    pub avoided: usize,
    pub surfaces: BTreeMap<Xz, Surface>,
    pub trees: BTreeMap<Xz, BTreeMap<i32, BlockState>>,
    pub crowns: Vec<(Xz, BTreeSet<[i32; 3]>)>,
}

pub(super) fn needed(
    old: &TerrainDocument,
    new: &TerrainDocument,
    regions: &[[i32; 4]],
) -> Result<bool> {
    if old.areas != new.areas || old.pins != new.pins || old.saplings != new.saplings {
        return Ok(true);
    }
    window::relevant(old, regions)
}

fn shift(s: Surface, dy: i32) -> std::result::Result<Surface, ToolError> {
    let add = |v: i32| {
        v.checked_add(dy)
            .ok_or_else(|| ToolError::InvalidParameter {
                message: "区域高度越界".into(),
            })
    };
    Surface::new(add(s.ground())?, s.water().map(add).transpose()?)
}

pub(super) fn material(base: &Volume, id: &str) -> Result<BlockState> {
    if matches!(base.source, "bedrock" | "project_bedrock") {
        // In the bundled native Bedrock palette oak foliage uses the older
        // leaves+old_leaf_type entry. The first oak_log row points along X.
        let name = match id {
            "minecraft:oak_leaves" => "minecraft:leaves",
            "minecraft:sugar_cane" => "minecraft:reeds",
            "minecraft:fern" => "minecraft:tallgrass",
            _ => id,
        };
        let mut m = default_material("bedrock", name).ok_or("基岩方块目录不支持该地形材质")?;
        if id == "minecraft:fern" {
            m.properties.insert("tall_grass_type".into(), "fern".into());
        }
        if id == "minecraft:oak_log" {
            m.properties.insert("pillar_axis".into(), "y".into());
        }
        if id == "minecraft:oak_leaves" {
            m.properties.insert("persistent_bit".into(), true.into());
            m.properties.insert("old_leaf_type".into(), "oak".into());
            m.properties.insert("update_bit".into(), false.into());
        }
        m.state()
    } else {
        landscape_mesh::java_material(id)
    }
}

impl Field {
    fn ground_cover(
        &mut self,
        base: &Volume,
        doc: &TerrainDocument,
        columns: &[landscape::LandscapeColumn],
    ) -> Result<()> {
        let Some([x0, z0, x1, _]) = self.bounds else {
            return Ok(());
        };
        let width = (x1 - x0 + 1) as usize;
        let mut plans = vec![];
        for area in &doc.areas {
            if area.understory > 0 || area.reeds > 0 {
                plans.push((area, area.region()?));
            }
        }
        if plans.is_empty() {
            return Ok(());
        }
        let mut count = 0;
        for (&p @ [x, z], s) in &self.surfaces {
            let i = (z - z0) as usize * width + (x - x0) as usize;
            let c = columns[i];
            let Some(y) = s.ground().checked_add(1) else {
                return Err("植被高度越界");
            };
            if c.protected
                || c.reserved
                || c.road
                || c.step.is_none()
                || s.water().is_some()
                || self.trees.contains_key(&p)
                || tools::known(base, [x, y, z]) != Some(0)
            {
                continue;
            }
            let Some(ground) = inspect_base_column(base, p) else {
                continue;
            };
            let soil = ground.top_state.id();
            let supports =
                owf_world::materials::Detail::Plant.supports(soil) || soil == "minecraft:grass";
            let mut species = None;
            for (a, mask) in &plans {
                if supports
                    && a.understory > 0
                    && mask.sample(p).inside
                    && landscape::reed_density(a.seed ^ 0x57544d50, p, a.understory)
                {
                    species = Some("minecraft:fern");
                }
                if (supports || soil == "minecraft:sand")
                    && a.reeds > 0
                    && landscape::reed_density(a.seed, p, a.reeds)
                    && [[x + 1, z], [x - 1, z], [x, z - 1], [x, z + 1]]
                        .into_iter()
                        .any(|q| {
                            mask.sample(q).inside
                                && self.surfaces.get(&q).and_then(|n| n.water()) == Some(s.ground())
                        })
                {
                    species = Some("minecraft:sugar_cane");
                    break;
                }
            }
            if let Some(id) = species {
                count += 1;
                if count > 12_000 {
                    return Err("地表植被超过 12,000 格，请调低密度");
                }
                self.trees
                    .entry(p)
                    .or_default()
                    .insert(y, material(base, id)?);
                self.crowns.push((p, BTreeSet::from([[x, y, z]])));
            }
        }
        Ok(())
    }
    pub(super) fn exclude_streets(&mut self, streets: &BTreeSet<Xz>, pins: &[Xz]) {
        if streets.is_empty() {
            return;
        }
        let mut keep = BTreeSet::new();
        let mut remove = BTreeSet::new();
        for (root, members) in &self.crowns {
            if !pins.contains(root) && members.iter().any(|p| streets.contains(&[p[0], p[2]])) {
                remove.extend(members);
            } else {
                keep.extend(members);
            }
        }
        for &&[x, y, z] in remove.difference(&keep) {
            if let Some(column) = self.trees.get_mut(&[x, z]) {
                column.remove(&y);
                if column.is_empty() {
                    self.trees.remove(&[x, z]);
                }
            }
        }
    }
    pub(super) fn build(
        doc: &TerrainDocument,
        ops: &[LayerOp],
        base: &Volume,
    ) -> std::result::Result<Self, String> {
        window::build(doc, ops, base)
    }
    fn sample(
        doc: &TerrainDocument,
        ops: &[LayerOp],
        base: &Volume,
    ) -> std::result::Result<Self, String> {
        let Some(bounds @ [x0, z0, x1, z1]) = scope(doc)? else {
            return Ok(Self::default());
        };
        let mut out = Self {
            bounds: Some(bounds),
            ..Self::default()
        };
        let w = (x1 - x0 + 1) as usize;
        let d = (z1 - z0 + 1) as usize;
        let at = |i: usize| [x0 + (i % w) as i32, z0 + (i / w) as i32];
        let tile = sample_ops(
            [x0 - 1, z0 - 1],
            [w + 2, d + 2],
            Budget::new(1_048_576, MAX_CELLS),
            ops,
            |p| Ok(surface_at(base, p)),
            || false,
        )
        .map_err(|_| "圈地地表采样超出预算，请缩小范围")?;
        let mut layers = vec![];
        let mut masks = vec![];
        let mut limits = Vec::new();
        // Landscape previews accept water levels 40..120. This vertical
        // translation leaves horizontal noise, relative heights and slopes intact.
        let dy = doc
            .areas
            .iter()
            .filter_map(|a| match a.recipe {
                Recipe::Lake { level, .. } => Some(level),
                _ => None,
            })
            .min()
            .map_or(0, |v| 40 - v);
        for a in &doc.areas {
            let region = a.region()?;
            let mut margins = BTreeMap::new();
            for &[x, z] in &a.setbacks {
                for dx in -3i32..=3 {
                    for dz in -3i32..=3 {
                        let d = dx.abs().max(dz.abs());
                        let value = margins.entry([x + dx, z + dz]).or_insert(4);
                        *value = d.min(*value);
                    }
                }
            }
            let mut add = |kind| {
                layers.push(LandscapeLayer {
                    kind,
                    seed: u64::from(a.seed),
                });
                masks.push(region.clone());
                limits.push(margins.clone());
            };
            match a.recipe {
                Recipe::Mountain { height } => add(LandscapeKind::Mountain { height }),
                Recipe::Forest { density } => add(LandscapeKind::Forest { density }),
                Recipe::Wooded { height, density } => {
                    add(LandscapeKind::Mountain { height });
                    add(LandscapeKind::Forest { density });
                }
                Recipe::Lake { level, depth } => {
                    if level + dy > 120 {
                        return Err("同一规划内湖面高差不能超过 80 格".into());
                    }
                    add(LandscapeKind::Lake {
                        level: level + dy,
                        depth,
                    });
                }
                Recipe::Reserve => add(LandscapeKind::Reserve),
            }
        }
        let mut columns = landscape::evaluate(
            [x0, z0],
            [w, d],
            &layers,
            |p| {
                let s = tile
                    .get(p)
                    .and_then(|c| c.surface)
                    .map(|s| shift(s, dy))
                    .transpose()?;
                let built = inspect_base_column(base, p)
                    .is_some_and(|c| !guards::natural(c.top_state.id()));
                Ok((s, built))
            },
            |i, p| {
                let m = masks[i].sample(p);
                let cap = match (limits[i].get(&p), layers[i].kind) {
                    (Some(0 | 1), _) => 0.,
                    (Some(d), LandscapeKind::Mountain { height }) => {
                        f64::from(*d - 1) / f64::from(height)
                    }
                    _ => 1.,
                };
                LandscapeSample {
                    inside: m.inside && cap > 0.,
                    weight: m.weight.min(cap),
                    distance: m.distance,
                }
            },
            || false,
        )
        .map_err(|_| "地形规则求值失败")?;
        let pins: BTreeSet<_> = doc.pins.iter().copied().collect();
        let mut roots = Vec::new();
        let [left, top, right, bottom] = world_xz_bounds(base).ok_or("当前世界没有可编辑范围")?;
        for (i, c) in columns.iter_mut().enumerate() {
            let p = at(i);
            let pinned = pins.contains(&p);
            let outside = !(left..=right).contains(&p[0]) || !(top..=bottom).contains(&p[1]);
            if outside || c.protected || c.surface.is_none() {
                let touched = pinned || masks.iter().any(|m| m.sample(p).inside);
                if touched && (outside || c.surface.is_none()) {
                    return Err(format!(
                        "圈地 X {} Z {}（页 {} / {}）缺少地表，请补读此处后重试",
                        p[0],
                        p[1],
                        p[0].div_euclid(16),
                        p[1].div_euclid(16)
                    ));
                }
                if touched && c.protected {
                    out.avoided += 1;
                }
                if outside {
                    continue;
                }
            }
            let Some(s) = c.surface else {
                continue;
            };
            let s = shift(s, -dy).map_err(|_| "区域高度越界")?;
            c.surface = Some(s);
            if c.leak {
                return Err(format!(
                    "湖岸 X {} Z {} 有低口、未知邻格或水位冲突，请降低水面或补齐岸线",
                    p[0], p[1]
                ));
            }
            if pinned && (c.protected || s.water().is_some() || c.step.is_none_or(|h| h > 1)) {
                return Err(format!(
                    "手种树 X {} Z {} 需要完整、干燥的缓坡，请保留树基",
                    p[0], p[1]
                ));
            }
            out.surfaces.insert(p, s);
            if pinned
                || (c.tree
                    && !pins
                        .iter()
                        .any(|q| q[0].abs_diff(p[0]) <= 1 && q[1].abs_diff(p[1]) <= 1))
            {
                roots.push((p, pinned, s.ground()));
            }
        }
        if roots.is_empty() {
            out.ground_cover(base, doc, &columns)?;
            return Ok(out);
        }
        let local = doc
            .areas
            .iter()
            .map(|a| {
                Ok((
                    a.region()?,
                    a.tree.as_ref().map(TreeAsset::shape).transpose()?,
                ))
            })
            .collect::<Result<Vec<_>>>()?;
        if matches!(base.source, "bedrock" | "project_bedrock")
            && (!doc.saplings.is_empty() || local.iter().any(|(_, t)| t.is_some()))
        {
            return Err("本地树木蓝图目前只支持 Java 工程".into());
        }
        let log = material(base, "minecraft:oak_log")?;
        let leaf = material(base, "minecraft:oak_leaves")?;
        let free = |[x, z]: Xz, y: i32| tools::known(base, [x, y, z]) == Some(0);
        let mut planted = vec![];
        roots.sort_by_key(|(p, pinned, _)| (!*pinned, *p));
        let mut cost = 0usize;
        let mut bases = BTreeSet::new();
        for (p, pinned, g) in roots {
            let single = doc
                .saplings
                .iter()
                .find(|s| s.at == p)
                .map(|s| s.tree.shape())
                .transpose()?;
            let selected = if pinned {
                None
            } else {
                local
                    .iter()
                    .enumerate()
                    .rev()
                    .find(|(_, (mask, tree))| tree.is_some() && mask.sample(p).inside)
            };
            let shape = single
                .as_ref()
                .or_else(|| selected.and_then(|(_, (_, tree))| tree.as_ref()));
            if let Some(model) = shape {
                cost += model.cells.len();
                if cost > 1_048_576 {
                    return Err("林区树冠复核超过预算，请降低密度".into());
                }
                let mut members = BTreeSet::new();
                let mut conflict = None;
                for &[dx, h, dz] in model.cells.keys() {
                    let y = g.checked_add(1 + h).ok_or("树冠高度越界")?;
                    let q = [p[0] + dx, p[1] + dz];
                    let pos = [q[0], y, q[1]];
                    let Some(s) = out.surfaces.get(&q) else {
                        conflict = Some(pos);
                        break;
                    };
                    let c = columns[(q[0] - x0) as usize + (q[1] - z0) as usize * w];
                    if c.protected
                        || s.water().is_some()
                        || s.ground() >= y
                        || (!pinned && (!c.forest || c.reserved))
                        || !free(q, y)
                        || out.trees.get(&q).is_some_and(|t| t.contains_key(&y))
                        || bases.contains(&q)
                    {
                        conflict = Some(pos);
                        break;
                    }
                    members.insert(pos);
                }
                if let Some(pos) = conflict {
                    if pinned {
                        return Err(format!("树冠在 {pos:?} 缺少净空，保留原树或换一个落点"));
                    }
                    continue;
                }
                for (&[dx, h, dz], state) in &model.cells {
                    out.trees
                        .entry([p[0] + dx, p[1] + dz])
                        .or_default()
                        .insert(g + 1 + h, state.clone());
                }
                out.crowns.push((p, members));
                bases.insert(p);
                if let Some((index, _)) = selected {
                    out.sources.insert(p, index);
                }
                continue;
            }
            let top = landscape_mesh::tree_top(p, g)
                .filter(|v| *v < i32::MAX)
                .ok_or("树干高度越界")?;
            if !(g + 1..=top + 1)
                .all(|y| free(p, y) && !out.trees.get(&p).is_some_and(|t| t.contains_key(&y)))
            {
                if pinned {
                    return Err(format!("手种树 X {} Z {} 上方被占用或未载入", p[0], p[1]));
                }
                continue;
            }
            let tree = out.trees.entry(p).or_default();
            for y in g + 1..=top {
                tree.insert(y, log.clone());
            }
            tree.insert(top + 1, leaf.clone());
            planted.push((p, pinned, top, g));
            bases.insert(p);
        }
        for ([x, z], pinned, top, g) in planted {
            let mut members = (g + 1..=top + 1)
                .map(|y| [x, y, z])
                .collect::<BTreeSet<_>>();
            landscape_mesh::branches(top, |dx, dz, y| {
                let q = [x + dx as i32, z + dz as i32];
                let Some(s) = out.surfaces.get(&q) else {
                    return Ok(false);
                };
                let c = columns[(q[0] - x0) as usize + (q[1] - z0) as usize * w];
                if s.water().is_some()
                    || s.ground() >= y
                    || c.protected
                    || (!pinned && (!c.forest || c.reserved))
                    || !free(q, y)
                {
                    return Ok(false);
                }
                let leaf_at = out
                    .trees
                    .entry(q)
                    .or_default()
                    .entry(y)
                    .or_insert_with(|| leaf.clone())
                    == &leaf;
                if leaf_at {
                    members.insert([q[0], y, q[1]]);
                }
                Ok(leaf_at)
            })?;
            out.crowns.push(([x, z], members));
        }
        out.ground_cover(base, doc, &columns)?;
        Ok(out)
    }
}
