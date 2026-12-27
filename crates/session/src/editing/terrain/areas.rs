//! World-space planning over the editor's immutable source plus sculpt layers.
//! Both states are evaluated, so moving a contour also restores its old site.
use super::*;
use crate::{block_eligibility::default_material, landscape_mesh};
use owf_world::{
    landscape::{self, LandscapeKind, LandscapeLayer, LandscapeSample},
    regions::{Boundary, Region},
};
use std::collections::BTreeMap;

type Xz = [i32; 2];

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
    pub id: u64,
    name: String,
    outline: Vec<Xz>,
    seed: u32,
    feather: u8,
    recipe: Recipe,
}

impl Area {
    fn region(&self) -> Result<Region> {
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
        .map_err(|_| "圈地轮廓无效，请避开回折或交叉")
    }
}

pub(super) fn validate(doc: &TerrainDocument) -> Result<()> {
    if doc.areas.is_empty() && doc.pins.is_empty() {
        return Ok(());
    }
    if doc.areas.len() > 12 || doc.pins.len() > 128 {
        return Err("地形区域最多 12 层，手种树最多 128 棵");
    }
    let mut ids = BTreeSet::new();
    let mut layers = 0;
    for a in &doc.areas {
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
    scope(doc)?;
    Ok(())
}

fn scope(doc: &TerrainDocument) -> Result<Option<[i32; 4]>> {
    let mut bounds = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
    for p in doc
        .areas
        .iter()
        .flat_map(|a| a.outline.iter())
        .chain(&doc.pins)
    {
        for i in 0..2 {
            if p[i].unsigned_abs() > 30_000_001 {
                return Err("圈地超出世界坐标范围");
            }
            bounds[i] = bounds[i].min(p[i] - 1);
            bounds[i + 2] = bounds[i + 2].max(p[i] + 1);
        }
    }
    if bounds[0] > bounds[2] {
        return Ok(None);
    }
    // Include the crown of boundary trees, but not the empty column beyond
    // the right/bottom polygon edge unless a pin actually uses that column.
    for i in 0..2 {
        if !doc.pins.iter().any(|p| p[i] + 1 == bounds[i + 2]) {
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
    if old.areas != new.areas || old.pins != new.pins {
        return Ok(true);
    }
    let Some([l, t, r, b]) = scope(old)? else {
        return Ok(false);
    };
    Ok(regions
        .iter()
        .any(|[x, z, u, v]| *x <= r + 1 && *z <= b + 1 && *u >= l - 1 && *v >= t - 1))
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
        let name = if id == "minecraft:oak_leaves" {
            "minecraft:leaves"
        } else {
            id
        };
        let mut m = default_material("bedrock", name).ok_or("基岩方块目录不支持该地形材质")?;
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
    pub(super) fn build(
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
            let mut add = |kind| {
                layers.push(LandscapeLayer {
                    kind,
                    seed: u64::from(a.seed),
                });
                masks.push(region.clone());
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
                LandscapeSample {
                    inside: m.inside,
                    weight: m.weight,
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
            return Ok(out);
        }
        let log = material(base, "minecraft:oak_log")?;
        let leaf = material(base, "minecraft:oak_leaves")?;
        let free = |[x, z]: Xz, y: i32| tools::known(base, [x, y, z]) == Some(0);
        let mut planted = vec![];
        for (p, pinned, g) in roots {
            let top = landscape_mesh::tree_top(p, g)
                .filter(|v| *v < i32::MAX)
                .ok_or("树干高度越界")?;
            if !(g + 1..=top + 1).all(|y| free(p, y)) {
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
        Ok(out)
    }
}
