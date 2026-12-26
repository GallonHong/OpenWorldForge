//! Read-only terrain analysis and warehouse proposals. The only mutation path
//! is Editor::run_checked -> Step::Patch, rebuilt from an immutable asset.
mod placement;
mod suitability;
use super::*;
use owf_world::{site_analysis as analysis, site_solver as solver, terrain::river_valley};
use serde_json::json;
pub type Report = serde_json::Value;
type Point = [i32; 3];
type Xz = [i32; 2];

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    pub min: Point,
    pub max: Point,
}
impl Scope {
    fn area(self) -> analysis::Bounds {
        analysis::Bounds {
            min: [self.min[0], self.min[2]],
            max: [self.max[0], self.max[2]],
        }
    }
    fn bounds(self, editor: &Editor) -> Result<Box3i> {
        let b = Box3i::new(self.min, self.max).map_err(|_| "选区边界倒置")?;
        if self.min[1] < editor.low || self.max[1] > editor.high {
            return Err("选区超出可见高度");
        }
        if b.size()[0] > 256 || b.size()[2] > 256 {
            return Err("地形分析范围最多 256×256 列");
        }
        Ok(b)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Weights {
    id: String,
    label: String,
    distance_weight: u32,
    earthwork_weight: u32,
}
impl Weights {
    fn checked(&self) -> Result<analysis::Weights> {
        if self.label.len() > 256
            || !matches!(self.id.as_str(), "warehouse" | "residence" | "custom")
            || self.distance_weight > 100
            || self.earthwork_weight > 100
        {
            return Err("偏好须使用已知预设和 0 到 100 的整数权重");
        }
        Ok(analysis::Weights {
            distance: self.distance_weight,
            earthwork: self.earthwork_weight,
        })
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    asset_id: u64,
    version: u32,
    entrance: Option<Point>,
    out: Xz,
    road: Option<Point>,
    search_budget: usize,
    weights: Weights,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    revision: u32,
    scope: Scope,
    settings: Settings,
    candidate_id: String,
}

struct Scene<'a> {
    editor: &'a Editor,
    manual: BTreeSet<Point>,
    guarded: Selection,
    protected: Option<Box3i>,
    roads: BTreeSet<Point>,
}

fn xz([x, _, z]: Point) -> Xz {
    [x, z]
}
fn natural(id: &str) -> bool {
    matches!(
        id,
        "minecraft:stone"
            | "minecraft:dirt"
            | "minecraft:grass_block"
            | "minecraft:grass"
            | "minecraft:coarse_dirt"
            | "minecraft:podzol"
            | "minecraft:clay"
            | "minecraft:gravel"
            | "minecraft:sand"
            | "minecraft:red_sand"
            | "minecraft:sandstone"
            | "minecraft:andesite"
            | "minecraft:diorite"
            | "minecraft:granite"
            | "minecraft:mud"
    )
}
impl Editor {
    fn check_planning(&self, token: u64, revision: u32) -> Result<()> {
        if token != self.token || revision != self.history.revision {
            return Err("工程修订已变化，请重新规划");
        }
        if self.pending.is_some() {
            return Err("请先应用或取消当前预览");
        }
        Ok(())
    }
}

impl<'a> Scene<'a> {
    fn new(editor: &'a Editor, scope: Scope) -> Result<Self> {
        let b = scope.bounds(editor)?;
        let guarded = editor.guarded_materials();
        let protected = editor
            .history
            .protected
            .map(|[a, b]| Box3i::from_corners(a, b));
        let mut manual = BTreeSet::new();
        let mut roads = BTreeSet::new();
        // A later manual edit to a former road must not inherit that road's label.
        for (step, eff) in editor.history.steps[..editor.history.cursor]
            .iter()
            .zip(&editor.effects)
        {
            if eff.is_terrain {
                continue;
            }
            let generated_road = matches!(step, Step::Road(_) | Step::District(_));
            for &p in &eff.cells {
                if !b.contains(p) {
                    continue;
                }
                if generated_road {
                    manual.remove(&p);
                } else {
                    manual.insert(p);
                }
            }
        }
        if let Some(report) = road::report(&editor.history, None) {
            for [x, y, z, _, l, c, r] in report.slices {
                let width = i64::from(l) + i64::from(c) + i64::from(r);
                if !(1..=65536).contains(&width) || z < scope.min[2] || z > scope.max[2] {
                    continue;
                }
                let start = i64::from(x) - width / 2;
                for wx in
                    start.max(scope.min[0].into())..=(start + width - 1).min(scope.max[0].into())
                {
                    let p = [wx as i32, y, z];
                    if b.contains(p)
                        && !manual.contains(&p)
                        && tools::read(&editor.current, p).is_some_and(|s| road::paving(s.id()))
                    {
                        roads.insert(p);
                    }
                }
            }
        }
        Ok(Self {
            editor,
            guarded,
            manual,
            protected,
            roads,
        })
    }

    fn facts(&self, scope: Scope) -> Result<analysis::Snapshot> {
        let area = scope.area();
        let read_bounds = analysis::Bounds {
            min: area.min.map(|v| v.saturating_sub(1)),
            max: area.max.map(|v| v.saturating_add(1)),
        };
        let world = &self.editor.current;
        let height = u64::from(world.max[1].abs_diff(world.min[1])) + 1;
        let reads = read_bounds.max[0].abs_diff(read_bounds.min[0]) + 1;
        let depth = read_bounds.max[1].abs_diff(read_bounds.min[1]) + 1;
        if height * u64::from(reads) * u64::from(depth) > 16_777_216 {
            return Err("扫描列数与高度超过预算，请缩小分析范围");
        }
        let version = u64::from(self.editor.history.revision);
        let deps = analysis::Dependencies {
            terrain: version,
            protection: version,
            roads: version,
        };
        analysis::sample(
            area,
            read_bounds,
            deps,
            |p| {
                let protected = self.protected.is_some_and(|b| {
                    b.min()[1] <= scope.max[1]
                        && b.max()[1] >= scope.min[1]
                        && b.contains([p[0], b.min()[1], p[1]])
                });
                let surface = terrain::surface_at(world, p);
                let blocked = surface.is_some_and(|s| {
                    let at = [p[0], s.ground(), p[1]];
                    self.guarded.contains(at) || self.manual.contains(&at)
                });
                analysis::Column {
                    surface,
                    protected: protected || blocked,
                }
            },
            || false,
        )
    }
    fn cell(&self, p: Point) -> solver::Cell {
        use solver::Cell;
        if self.protected.is_some_and(|b| b.contains(p)) || self.guarded.contains(p) {
            return Cell::Protected;
        }
        if self.manual.contains(&p) {
            return Cell::Manual;
        }
        let world = &self.editor.current;
        let Some(i) = tools::known(world, p) else {
            return Cell::Unknown;
        };
        let state = &world.states[i as usize];
        if state.is_air() {
            return Cell::Air;
        }
        if self.roads.contains(&p) {
            return Cell::Road;
        }
        match state.id() {
            "minecraft:water" | "minecraft:flowing_water" => Cell::Water,
            id if natural(id) => Cell::Terrain,
            _ => Cell::Blocked,
        }
    }
}
