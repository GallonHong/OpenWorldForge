//! Isolated seed-based draft. The request carries no workspace handle or write operation.
use crate::editing::generation::Stop;
use owf_world::{
    landscape::{self, LandscapeColumn, LandscapeKind, LandscapeLayer, LandscapeSample},
    materials::{Detail, MaterialGraph},
    regions::{Boundary, Region},
    terrain::river_valley,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, sync::Arc};

mod city;
pub(crate) use city::{street_state, street_template};
mod graph;
mod nature;
use graph::Graph;
#[cfg(test)]
mod graph_tests;
mod pages;
pub use pages::PlanCache;

pub const SIDE: usize = 128;
pub const ORIGIN: [i32; 2] = [-64; 2];
const CANCELLED: &str = "世界规划请求已取消";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Document {
    version: u8,
    seed: u32,
    regions: Vec<Area>,
    city: Option<city::City>,
    nature: Option<nature::Nature>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Mountain,
    Lake,
    Forest,
    Reserve,
    Road,
    Material,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Shape {
    Exact,
    Bounded,
    Natural,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Area {
    id: u32,
    name: String,
    kind: Kind,
    enabled: bool,
    outer: Vec<[i32; 2]>,
    holes: Vec<Vec<[i32; 2]>>,
    boundary: Shape,
    deviation: u8,
    feather: u8,
    seed: u32,
    height: u8,
    level: i32,
    depth: u8,
    density: u8,
    graph: Option<Graph>,
}

#[derive(Clone, Eq, PartialEq)]
struct Compiled {
    id: u32,
    region: Arc<Region>,
    terrain: Option<LandscapeLayer>,
    graph: Option<Arc<MaterialGraph>>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    recomputed_pages: usize,
    reused_pages: usize,
    painted: usize,
    trees: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    plants: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    decorations: Option<usize>,
}

#[derive(Serialize)]
pub struct Map {
    #[serde(skip_serializing_if = "Option::is_none")]
    city: Option<city::Report>,
    #[serde(skip_serializing_if = "Option::is_none")]
    nature: Option<nature::Report>,
    columns: Vec<Column>,
    materials: Vec<Option<&'static str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Vec<Option<&'static str>>>,
    roads: Vec<bool>,
    diagnostics: Vec<String>,
    stats: Stats,
}

#[derive(Serialize)]
struct Column(i32, Option<i32>, bool, bool, bool);

impl Area {
    fn compile(self, world: u32) -> Result<Compiled, String> {
        if self.name.trim().is_empty()
            || self.name.chars().count() > 48
            || self.name.chars().any(char::is_control)
        {
            return Err("区域名需为 1 至 48 个可显示字符".into());
        }
        if self.deviation > 12
            || self.feather > 32
            || !(1..=80).contains(&self.height)
            || !(40..=120).contains(&self.level)
            || !(1..=32).contains(&self.depth)
            || self.density > 100
        {
            return Err(format!("「{}」的地貌或边界参数超出范围", self.name));
        }
        if self.holes.len() > 16
            || self.outer.len() + self.holes.iter().map(Vec::len).sum::<usize>() > 256
            || self
                .outer
                .iter()
                .chain(self.holes.iter().flatten())
                .flatten()
                .any(|n| !(-64..=64).contains(n))
        {
            return Err(format!(
                "「{}」轮廓超出窗口，或超过 256 个顶点、16 个孔洞",
                self.name
            ));
        }
        let kind = match self.kind {
            Kind::Mountain => Some(LandscapeKind::Mountain {
                height: self.height,
            }),
            Kind::Lake => Some(LandscapeKind::Lake {
                level: self.level,
                depth: self.depth,
            }),
            Kind::Forest => Some(LandscapeKind::Forest {
                density: self.density,
            }),
            Kind::Reserve => Some(LandscapeKind::Reserve),
            Kind::Road => Some(LandscapeKind::Road),
            Kind::Material => None,
        };
        let boundary = match self.boundary {
            Shape::Exact => Boundary::Exact,
            Shape::Bounded => Boundary::Bounded,
            Shape::Natural => Boundary::Natural,
        };
        let seed = (u64::from(world) << 32) | u64::from(self.seed);
        let region = Region::new(
            self.outer,
            self.holes,
            boundary,
            self.deviation,
            self.feather,
            seed,
        )
        .map_err(|_| {
            format!(
                "请检查「{}」的边线交叉、重复点和孔洞是否完全位于内部",
                self.name
            )
        })?;
        let graph = self
            .graph
            .map(|g| g.compile(world))
            .transpose()
            .map_err(|e| format!("「{}」{e}", self.name))?
            .flatten();
        Ok(Compiled {
            id: self.id,
            region: Arc::new(region),
            terrain: kind.map(|kind| LandscapeLayer { kind, seed }),
            graph,
        })
    }
}

fn compile(doc: Document, stop: &Stop) -> Result<(Vec<Compiled>, Vec<String>), String> {
    if doc.version != 1 || doc.regions.len() > landscape::MAX_LAYERS {
        return Err("仅支持版本 1 的规划草稿，最多 12 个区域".into());
    }
    let mut ids = BTreeSet::new();
    let mut areas = Vec::new();
    let mut diagnostics = Vec::new();
    for area in doc.regions {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        if !ids.insert(area.id) {
            return Err("规划区域编号重复".into());
        }
        let enabled = area.enabled;
        let name = area.name.clone();
        let compiled = area.compile(doc.seed)?;
        if enabled {
            if compiled.graph.as_ref().is_some_and(|g| g.is_empty()) {
                diagnostics.push(format!("「{name}」材质池为空或总权重为零，保留原地表"));
            }
            areas.push(compiled);
        }
    }
    Ok((areas, diagnostics))
}

pub fn map(doc: Document, stop: &Stop) -> Result<Map, String> {
    PlanCache::default().map(doc, stop)
}

pub fn mesh(doc: Document, stop: &Stop) -> Result<crate::voxels::Preview, String> {
    PlanCache::default().mesh(doc, stop)
}

pub fn blueprint(doc: Document, stop: &Stop) -> Result<Blueprint, String> {
    PlanCache::default().blueprint(doc, stop)
}

struct Solution {
    city: Option<city::Report>,
    nature: Option<nature::Report>,
    cells: Vec<LandscapeColumn>,
    diagnostics: Vec<String>,
    stats: Stats,
}

impl PlanCache {
    pub fn map(&self, doc: Document, stop: &Stop) -> Result<Map, String> {
        let Solution {
            city,
            nature,
            cells,
            diagnostics,
            stats,
        } = self.solve(doc, stop)?;
        let materials = cells.iter().map(|c| c.material).collect();
        let details = (stats.plants.unwrap_or(0) + stats.decorations.unwrap_or(0) > 0).then(|| {
            cells
                .iter()
                .map(|c| {
                    c.detail.map(|kind| match kind {
                        Detail::Plant => "plant",
                        Detail::Decoration => "decoration",
                    })
                })
                .collect()
        });
        let roads = cells.iter().map(|c| c.road).collect();
        let columns = cells
            .into_iter()
            .map(|c| {
                let surface = c.surface.ok_or("河谷地表数据不完整")?;
                Ok::<_, String>(Column(
                    surface.ground(),
                    surface.water(),
                    c.tree,
                    c.reserved,
                    c.leak,
                ))
            })
            .collect::<Result<_, _>>()?;
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        Ok(Map {
            city,
            nature,
            columns,
            materials,
            details,
            roads,
            diagnostics,
            stats,
        })
    }

    pub fn mesh(&self, doc: Document, stop: &Stop) -> Result<crate::voxels::Preview, String> {
        let solution = self.solve(doc, stop)?;
        if solution.nature.is_none() && solution.city.is_none() {
            return crate::landscape_mesh::preview(&solution.cells, || stop.stopped())
                .map_err(str::to_string);
        }
        let volume = solution.volume(stop)?;
        let preview = crate::voxels::render_cached(
            volume,
            i32::MIN,
            i32::MAX,
            &[],
            &Default::default(),
            false,
        )?;
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        Ok(preview)
    }

    pub fn blueprint(&self, doc: Document, stop: &Stop) -> Result<Blueprint, String> {
        let solution = self.solve(doc, stop)?;
        transfer(&solution, stop)
    }
}

impl Solution {
    fn volume(&self, stop: &Stop) -> Result<owf_formats::Volume, String> {
        let mut volume = nature::volume(&self.cells, self.nature.as_ref(), stop)?;
        if let Some(city) = &self.city {
            city.construct(&mut volume, stop)?;
        }
        Ok(volume)
    }
}

/// A compact, read-only transfer to the existing Archivox Sponge encoder.
/// Runs are local (x, z, y start, length, palette index), with air implicit.
#[derive(Serialize)]
pub struct Blueprint {
    offset: [i32; 3],
    height: usize,
    palette: Vec<String>,
    runs: Vec<[u16; 5]>,
}

fn transfer(solution: &Solution, stop: &Stop) -> Result<Blueprint, String> {
    if solution.cells.iter().any(|col| col.leak) {
        return Err("湖岸有外泄风险或水位冲突，请调整水位或范围再创建副本".into());
    }
    let source = solution.volume(stop)?;
    let height = (source.max[1] - source.min[1] + 1) as usize;
    if height * SIDE * SIDE > 1_000_000 {
        return Err(format!(
            "地形高度为 {height} 格。128 × 128 蓝图最多容纳 61 层，请降低峰高或减小湖深"
        ));
    }
    let mut runs = Vec::new();
    for z in 0..SIDE {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        for x in 0..SIDE {
            let mut start = 0;
            let mut state = 0;
            for y in 0..=height {
                let next = source
                    .grid
                    .get([
                        source.min[0] + x as i32,
                        source.min[1] + y as i32,
                        source.min[2] + z as i32,
                    ])
                    .copied()
                    .unwrap_or(0);
                if next != state {
                    if state != 0 {
                        runs.push([x as u16, z as u16, start as u16, (y - start) as u16, state]);
                    }
                    state = next;
                    start = y;
                }
            }
        }
    }
    if stop.stopped() {
        return Err(CANCELLED.into());
    }
    Ok(Blueprint {
        height,
        offset: source.min,
        palette: source.states.iter().map(ToString::to_string).collect(),
        runs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../contracts/world-plan.example.json")).unwrap()
    }
    fn render(doc: Value) -> Result<Map, String> {
        map(serde_json::from_value(doc).unwrap(), &Stop::default())
    }
    #[test]
    fn presets_overlap_without_overwriting_a_reserved_site() {
        let example = fixture();
        let result = render(example.clone()).unwrap();
        assert_eq!(result.columns.len(), SIDE * SIDE);
        let base = render(json!({"version":1,"seed":1898,"regions":[]})).unwrap();
        let mut trees = 0;
        let mut mountains = 0;
        let mut shore = 0;
        let mut reserve = 0;
        for (i, Column(g, w, tree, reserved, _)) in result.columns.iter().enumerate() {
            let original = &base.columns[i];
            if *tree {
                assert!(!reserved && w.is_none());
                trees += 1;
            }
            if *reserved {
                reserve += 1;
                assert_eq!((*g, *w), (original.0, original.1));
            }
            if *g > original.0 {
                mountains += 1;
            }
            if *w == Some(80) {
                shore += 1;
            }
        }
        assert!(trees >= 80 && mountains > 0 && shore >= 100);
        assert_eq!(reserve, 25 * 15);
        let mut renamed = example;
        renamed["regions"][0]["name"] = json!("另一座山");
        assert_eq!(
            serde_json::to_value(render(renamed).unwrap()).unwrap(),
            serde_json::to_value(result).unwrap()
        );
    }
    fn deep_lake_fixture() -> Value {
        // Keep the first deep lake as a terrain regression. The gallery
        // preset instead sits farther west, closer to the plateau height.
        let mut doc = fixture();
        doc["regions"][1]["level"] = json!(63);
        doc["regions"][1]["outer"] = json!([
            [-55, 1],
            [-45, -7],
            [-30, -9],
            [-23, -1],
            [-26, 10],
            [-36, 17],
            [-50, 14]
        ]);
        doc["regions"][2]["density"] = json!(40);
        doc
    }
    #[test]
    fn low_lake_below_the_plateau_has_both_dry_slopes_and_open_water() {
        let map = render(deep_lake_fixture()).unwrap();
        assert!(map.columns.iter().any(|c| c.1 == Some(63)));
        assert!(map.columns.iter().all(|c| !c.4));
        let row = &map.columns[64 * 128..65 * 128];
        assert!(
            row[9..18]
                .iter()
                .any(|c| c.0 > 63 && c.0 < 85 && c.1.is_none())
        );
    }
    #[test]
    fn invalid_or_stale_drafts_cannot_publish() {
        let invalid =
            serde_json::from_str(include_str!("../../../contracts/world-plan.invalid.json"))
                .unwrap();
        assert!(map(invalid, &Stop::default()).is_err());
        let mut doc = fixture();
        doc["regions"][0]["id"] = json!(2);
        assert!(render(doc).is_err());
        let mut doc = fixture();
        doc["regions"][1]["outer"][0][0] = json!(-65);
        assert!(render(doc).is_err());
        let mut doc = fixture();
        doc["regions"][2]["holes"] = json!([[[10, 10], [10, 20], [20, 10]]]);
        assert!(render(doc).is_err());
        let mut doc = fixture();
        doc["regions"][0]["height"] = json!(81);
        assert!(render(doc).is_err());
        let mut doc = fixture();
        doc["write"] = json!(true);
        assert!(serde_json::from_value::<Document>(doc).is_err());
        let stop = Stop::default();
        stop.cancel();
        assert!(map(serde_json::from_value(fixture()).unwrap(), &stop).is_err());
    }
    #[test]
    fn disabled_mountain_restores_the_original_surface() {
        let mut doc = fixture();
        doc["regions"].as_array_mut().unwrap().truncate(1);
        doc["regions"][0]["enabled"] = json!(false);
        let scene = render(doc).unwrap();
        for (i, col) in scene.columns.iter().enumerate() {
            let base = river_valley(1898, [(i % SIDE) as i32 - 64, (i / SIDE) as i32 - 64]);
            assert_eq!((col.0, col.1), (base.ground(), base.water()));
        }
    }
    #[test]
    fn three_d_and_blueprint_are_built_from_the_same_draft() {
        let doc = || serde_json::from_value(fixture()).unwrap();
        let stop = Stop::default();
        let view = serde_json::to_value(mesh(doc(), &stop).unwrap()).unwrap();
        let transfer = blueprint(doc(), &stop).unwrap();
        assert_eq!(view["min"], json!(transfer.offset));
        let mut counts = vec![0usize; transfer.palette.len()];
        for [x, z, y, length, idx] in transfer.runs {
            assert!(x < 128 && z < 128 && (y + length) as usize <= transfer.height && idx > 0);
            counts[idx as usize] += usize::from(length);
        }
        for (i, n) in counts.into_iter().enumerate().skip(1) {
            assert_eq!(view["palette"][i]["count"], json!(n));
        }
        assert!(view.get("edit").is_none());
        // Original 32-block peak spans 62 layers and exceeds the Sponge cell cap.
        let mut tall = deep_lake_fixture();
        tall["regions"][0]["height"] = json!(32);
        assert!(
            blueprint(serde_json::from_value(tall).unwrap(), &stop)
                .is_err_and(|message| message.contains("61 层"))
        );
        let mut unsafe_lake = fixture();
        unsafe_lake["regions"][1]["level"] = json!(120);
        assert!(blueprint(serde_json::from_value(unsafe_lake).unwrap(), &stop).is_err());
    }
}
