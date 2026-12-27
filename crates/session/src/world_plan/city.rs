//! Compiles a detached planning document. No live map, mutable library or file paths.
//! The map, mesh, MCP and independent blueprint share this single solution.
use super::{CANCELLED, Compiled, LandscapeColumn, LandscapeKind, ORIGIN, SIDE, Stop};
use owf_world::{
    block::BlockState,
    roads::corridors,
    site_analysis::{self, Bounds, Column, Dependencies, Point, Snapshot},
    terrain::Surface,
    tools::Budget,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

mod bridge;
mod joint;
pub(super) use joint::local;
mod landmarks;
mod lots;
pub(super) use lots::FitCache;
pub(crate) use lots::parse as street_state;
mod network;
mod profile;
/// Existing town templates, relative to the front threshold facing +Z.
/// Keep this private to the editor. No block list is supplied by the caller.
pub(crate) fn street_template(index: usize) -> Result<Vec<(Pos, BlockState)>, &'static str> {
    let a = landmarks::templates()
        .into_iter()
        .nth(index)
        .ok_or("商铺模板无效")?;
    let [u, v, w] = a.entrance.local;
    a.blocks
        .iter()
        .map(|&[x, y, z, i]| {
            let state = BlockState::new(&a.palette[i]).map_err(|_| "商铺材质无效")?;
            Ok(([x as i32 - u, y as i32 - v, z as i32 - w], state))
        })
        .collect()
}
#[cfg(test)]
mod tests;

type Pos = [i32; 3];
const MAX_OPS: Budget = Budget::new(4_194_304, 65_536);
const DIRS: [Point; 4] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct City {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    joint: Option<joint::Spec>,
    #[serde(skip)]
    guidance: Option<joint::Guidance>,
    mode: Mode,
    zones: Vec<Zone>,
    streets: Vec<Stroke>,
    assets: Vec<lots::Asset>,
    #[serde(default)]
    omit: Vec<String>,
    #[serde(default)]
    pins: Vec<Pin>,
    width: u8,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pin {
    lot_id: String,
    asset_id: String,
    version: u64,
    rotation: u16,
    origin: Pos,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Auto,
    Semi,
    Manual,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Zone {
    region_id: u32,
    style: Style,
    spacing: u16,
    lot_width: u16,
    depth: u16,
    paving: Paving,
    #[serde(default)]
    landmarks: bool,
}
#[derive(Serialize, Deserialize, Copy, Clone, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Style {
    Grid,
    Waterfront,
    Hillside,
    Oldtown,
}
#[derive(Serialize, Deserialize, Copy, Clone)]
#[serde(rename_all = "lowercase")]
enum Paving {
    Town,
    Stone,
    Brick,
    Gravel,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stroke {
    id: u32,
    points: Vec<Point>,
    width: u8,
    #[serde(default)]
    bridge: bool,
}
#[derive(Clone, Serialize)]
struct Street {
    id: String,
    manual: bool,
    width: u8,
    points: Vec<Pos>,
    #[serde(skip)]
    bridge: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    tier: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    grade: Option<profile::Grade>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Place {
    kind: &'static str,
    region_id: u32,
    at: Pos,
    #[serde(skip_serializing_if = "Option::is_none")]
    lot_id: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Lot {
    id: String,
    region_id: u32,
    cells: Vec<Point>,
    frontage: Vec<Point>,
    reason: String,
    #[serde(skip)]
    towards: Point,
    #[serde(skip)]
    terraced: bool,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Building {
    lot_id: String,
    asset_id: String,
    version: u64,
    origin: Pos,
    size: Pos,
    rotation: u16,
    entrance: Pos,
    path: Vec<Pos>,
}
#[derive(Clone, Serialize)]
struct Issue {
    code: &'static str,
    message: String,
    at: Option<Point>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Report {
    #[serde(skip)]
    guidance: Option<joint::Guidance>,
    #[serde(skip_serializing_if = "Option::is_none")]
    joint: Option<joint::Review>,
    streets: Vec<Street>,
    road_cells: BTreeSet<Point>,
    junctions: Vec<Pos>,
    lots: Vec<Lot>,
    buildings: Vec<Building>,
    issues: Vec<Issue>,
    pub(super) valid: bool,
    #[serde(skip)]
    writes: BTreeMap<Pos, BlockState>,
    #[serde(skip)]
    deck: BTreeMap<Point, bridge::Deck>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    places: Vec<Place>,
}

impl City {
    pub(super) fn is_joint(&self) -> bool {
        self.joint.is_some()
    }
}

fn index([x, z]: Point) -> Option<usize> {
    if (ORIGIN[0]..ORIGIN[0] + SIDE as i32).contains(&x)
        && (ORIGIN[1]..ORIGIN[1] + SIDE as i32).contains(&z)
    {
        Some(((z - ORIGIN[1]) as usize) * SIDE + (x - ORIGIN[0]) as usize)
    } else {
        None
    }
}
fn coord(i: usize) -> Point {
    [ORIGIN[0] + (i % SIDE) as i32, ORIGIN[1] + (i / SIDE) as i32]
}
fn xz(p: Pos) -> Point {
    [p[0], p[2]]
}
fn xyz([x, z]: Point, y: i32) -> Pos {
    [x, y, z]
}
fn plus([x, z]: Point, [a, b]: Point) -> Point {
    [x + a, z + b]
}

impl Report {
    fn block(&mut self, code: &'static str, at: Option<Point>, message: impl Into<String>) {
        self.valid = false;
        self.issues.push(Issue {
            code,
            message: message.into(),
            at,
        });
    }
    pub(super) fn construct(
        &self,
        volume: &mut owf_formats::Volume,
        stop: &Stop,
    ) -> Result<(), String> {
        if !self.valid {
            return Err(self
                .issues
                .last()
                .map(|i| i.message.clone())
                .unwrap_or("街区有未解决的冲突".into()));
        }
        if self.joint.as_ref().is_some_and(|j| j.awaiting_approval()) {
            return Err("部分入口需要改动建筑内部，请先核对方块差异。原草稿保持不变。".into());
        }
        for (&at, state) in &self.writes {
            if stop.stopped() {
                return Err(CANCELLED.into());
            }
            let id = volume.register(state.clone())?;
            volume.put(at, id)?;
        }
        if let Some(review) = &self.joint {
            joint::verify_final(review, volume, stop)?;
        }
        // Check the final voxel result, not merely a route in the 2D projection.
        for (&at, row) in &self.deck {
            if volume.grid.get(xyz(at, row.y)).is_none()
                || (1..=2).any(|dy| volume.grid.get(xyz(at, row.y + dy)).is_some())
                || row.water.is_some_and(|y| {
                    volume.grid.get(xyz(at, y)).is_none()
                        || (y + 1..row.y).any(|h| volume.grid.get(xyz(at, h)).is_some())
                })
            {
                return Err(format!("桥面或桥下净空有冲突，位置 {at:?}"));
            }
        }
        for b in &self.buildings {
            let mut last = b.entrance;
            if !b
                .path
                .last()
                .is_some_and(|p| self.road_cells.contains(&xz(*p)))
            {
                return Err(format!(
                    "地块 {} 的入口没有接到道路，位置 {:?}",
                    b.lot_id, last
                ));
            }
            for (i, &p) in std::iter::once(&b.entrance).chain(&b.path).enumerate() {
                if i > 0 && p[0].abs_diff(last[0]) + p[2].abs_diff(last[2]) != 1 {
                    return Err(format!("地块 {} 的入口路径中断，位置 {p:?}", b.lot_id));
                }
                if p[1].abs_diff(last[1]) > 1
                    || volume.grid.get(p).is_none()
                    || (1..=2).any(|dy| volume.grid.get([p[0], p[1] + dy, p[2]]).is_some())
                {
                    return Err(format!("地块 {} 的入口净空不足，位置 {p:?}", b.lot_id));
                }
                last = p;
            }
        }
        Ok(())
    }
}
fn snapshot(
    seed: u32,
    cells: &[LandscapeColumn],
    protect: &impl Fn(Point) -> bool,
    stop: &Stop,
) -> Result<Snapshot, String> {
    let bounds = Bounds {
        min: ORIGIN,
        max: coord(SIDE * SIDE - 1),
    };
    site_analysis::sample(
        bounds,
        bounds,
        Dependencies {
            terrain: seed.into(),
            protection: 0,
            roads: 0,
        },
        |p| {
            let c = cells[index(p).expect("bounded site sample")];
            Column {
                surface: c.surface,
                protected: c.protected || c.leak || protect(p),
            }
        },
        || stop.stopped(),
    )
    .map_err(str::to_string)
}

fn width_ok(w: u8) -> bool {
    (1..=13).contains(&w) && w % 2 == 1
}

pub(super) fn plan(
    mut cfg: City,
    seed: u32,
    areas: &[Compiled],
    cells: &mut [LandscapeColumn],
    protect: impl Fn(Point) -> bool,
    cache: &mut FitCache,
    stop: &Stop,
) -> Result<Report, String> {
    if let Some(spec) = cfg.joint.take() {
        return joint::solve(cfg, spec, seed, areas, cells, &protect, cache, stop);
    }
    plan_base(cfg, seed, areas, cells, &protect, cache, stop)
}

fn plan_base(
    mut cfg: City,
    seed: u32,
    areas: &[Compiled],
    cells: &mut [LandscapeColumn],
    protect: &dyn Fn(Point) -> bool,
    cache: &mut FitCache,
    stop: &Stop,
) -> Result<Report, String> {
    if cfg.zones.is_empty()
        || cfg.zones.len() > 12
        || cfg.streets.len() > 32
        || cfg.assets.len() > 8
        || cfg.pins.len() > 512
        || cfg.omit.len() > 512
        || cfg
            .omit
            .iter()
            .any(|id| id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_graphic()))
        || !width_ok(cfg.width)
        || cfg.width < 3
    {
        return Err("城市参数超出范围，请检查分区、道路宽度与素材数量".into());
    }
    cfg.zones.sort_by_key(|z| z.region_id);
    cfg.streets.sort_by_key(|s| s.id);
    cfg.pins.sort_by(|a, b| a.lot_id.cmp(&b.lot_id));
    if cfg.pins.windows(2).any(|ab| ab[0].lot_id == ab[1].lot_id)
        || cfg.pins.iter().any(|p| {
            p.lot_id.len() > 64
                || p.lot_id.is_empty()
                || !p.lot_id.bytes().all(|c| c.is_ascii_graphic())
                || p.asset_id.len() > 128
                || p.asset_id.is_empty()
                || p.version == 0
                || !matches!(p.rotation, 0 | 90 | 180 | 270)
                || index(xz(p.origin)).is_none()
                || !(-2048..=2048).contains(&p.origin[1])
        })
    {
        return Err("保留建筑的地块、方向、版本或位置无效".into());
    }
    if cfg
        .zones
        .windows(2)
        .any(|w| w[0].region_id == w[1].region_id)
        || cfg.streets.windows(2).any(|w| w[0].id == w[1].id)
    {
        return Err("分区或手绘路线编号重复".into());
    }
    if cfg.streets.iter().any(|s| {
        !width_ok(s.width)
            || !(2..=64).contains(&s.points.len())
            || s.points.iter().any(|&p| index(p).is_none())
            || s.points.windows(2).any(|ab| ab[0] == ab[1])
    }) {
        return Err("手绘路线需有 2 至 64 个有效点，连续点不能重复".into());
    }
    let mut report = Report {
        guidance: cfg.guidance.clone(),
        valid: true,
        ..Default::default()
    };
    let mut owners = BTreeMap::new();
    let mut districts = Vec::new();
    for zone in &cfg.zones {
        if !(12..=64).contains(&zone.spacing)
            || !(5..=48).contains(&zone.lot_width)
            || !(5..=48).contains(&zone.depth)
        {
            return Err("道路间距、面宽或进深超出范围".into());
        }
        let area = areas
            .iter()
            .find(|a| {
                a.id == zone.region_id
                    && matches!(a.terrain.map(|t| t.kind), Some(LandscapeKind::Reserve))
            })
            .ok_or("城市分区必须绑定已启用的城镇预留区")?;
        for i in 0..cells.len() {
            if i % SIDE == 0 && stop.stopped() {
                return Err(CANCELLED.into());
            }
            let p = coord(i);
            if area.region.sample(p).inside && owners.insert(p, zone).is_some() {
                report.block(
                    "overlap",
                    Some(p),
                    "城市分区重叠。请移动区域边界或在其中一个区域扣洞。",
                );
                return Ok(report);
            }
        }
        districts.push(corridors::District {
            boundary: &area.region,
            pattern: match zone.style {
                Style::Grid => corridors::Pattern::Grid {
                    origin: ORIGIN,
                    spacing: zone.spacing,
                },
                Style::Hillside => corridors::Pattern::Hillside,
                Style::Waterfront => corridors::Pattern::Waterfront {
                    setback: u16::from(cfg.width) + 2,
                },
                Style::Oldtown => corridors::Pattern::OldTown,
            },
        });
    }
    let extras = landmarks::templates();
    if cfg
        .assets
        .iter()
        .any(|a| extras.iter().any(|t| a.id == t.id))
    {
        return Err("绑定素材与城镇内置设施的编号冲突".into());
    }
    if cfg.zones.iter().any(|z| z.landmarks) {
        cfg.assets.extend(extras);
    }
    let shops = lots::prepare(&cfg.assets)?;
    let facts = snapshot(seed, cells, &protect, stop)?;
    network::generate(&cfg, &districts, &owners, &facts, &mut report, stop)?;
    if !report.valid {
        return Ok(report);
    }
    let mut next = cells.to_vec();
    network::surface(&owners, &mut next, &mut report, stop)?;
    if !report.valid {
        return Ok(report);
    }
    let ground = snapshot(seed, &next, &protect, stop)?;
    lots::divide(&owners, &ground, &mut report, stop)?;
    if cfg.guidance.is_none() || !cfg.pins.is_empty() {
        lots::populate(&cfg, shops, &ground, &mut next, &mut report, cache, stop)?;
    }
    for pin in &cfg.pins {
        if !report.buildings.iter().any(|b| {
            b.lot_id == pin.lot_id
                && b.origin == pin.origin
                && b.rotation == pin.rotation
                && b.asset_id == pin.asset_id
                && b.version == pin.version
        }) {
            report.block(
                "pinned_building",
                Some(xz(pin.origin)),
                format!("地块 {} 的保留建筑无法留在原位。请恢复对应路网、地块和素材版本，或明确解除保留。", pin.lot_id),
            );
        }
    }
    if stop.stopped() {
        return Err(CANCELLED.into());
    }
    if report.valid {
        cells.copy_from_slice(&next)
    }
    Ok(report)
}
