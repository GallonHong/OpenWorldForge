//! Read-only warehouse planning. The caller supplies a single immutable snapshot,
//! exact instance/version, permitted selection and a classified voxel reader.
//! Commit must recheck the revision, all guards and the combined asset patch.
mod foundation;
mod routing;
pub mod walk;

use crate::{
    instances::AssetRef,
    site_analysis::{self, Candidate, Dependencies, Site, Snapshot, Weights},
    tools::{Box3i, Budget, Mirror, RotationY, Selection, Transform},
};
use std::collections::{BTreeMap, BTreeSet};
type Point = [i32; 3];
type Xz = [i32; 2];
type Result<T> = std::result::Result<T, Failure>;
const LIMIT: Budget = Budget::new(2_097_152, 65_536);
const MAX_POSES: usize = 64;
const EXHAUSTED: &str = "search_budget_exceeded";
const MISSING: &str = "missing_data";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cell {
    Air,
    Terrain,
    Manual,
    Protected,
    Water,
    Unknown,
    Road,
    Blocked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entrance {
    /// Local floor voxel below the doorway, not its first air voxel.
    pub at: Point,
    pub out: Xz,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Warehouse {
    pub source: AssetRef,
    pub size: Point,
    pub footprint: Vec<Xz>,
    pub solid: Vec<Point>,
    pub entrances: Vec<Entrance>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pose {
    pub id: String,
    /// Minimum corner of the transformed asset. Foundation top is one below.
    pub anchor: Point,
    pub rotation: RotationY,
    pub mirror: Mirror,
}
#[derive(Clone, Debug)]
pub struct Request {
    pub source: AssetRef,
    pub dependencies: Dependencies,
    pub poses: Vec<Pose>,
    /// Existing road surface cells, including height. Never modified.
    pub road_anchors: Vec<Point>,
    pub weights: Weights,
    pub search_budget: usize,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: &'static str,
    pub at: Option<Point>,
    pub id: Option<String>,
    pub checked_nodes: usize,
}
impl Failure {
    fn new(code: &'static str) -> Self {
        Self {
            code,
            at: None,
            id: None,
            checked_nodes: 0,
        }
    }
    fn at(code: &'static str, at: Point) -> Self {
        Self {
            at: Some(at),
            ..Self::new(code)
        }
    }
    fn fatal(&self) -> bool {
        matches!(self.code, EXHAUSTED | "cancelled" | "coordinate_overflow")
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub alternatives: Vec<Plan>,
    pub rejected: Vec<Failure>,
    pub checked_nodes: usize,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub pose: Pose,
    /// Host placement target when the local anchor is [0,0,0].
    pub asset_target: Point,
    pub asset_cells: Vec<Point>,
    pub entrances: Vec<Point>,
    /// Exterior landing through the existing road, inclusive.
    pub path: Vec<Point>,
    /// Gross excavation. Where a solid asset cell overlaps, apply the asset last.
    pub cut: Vec<Point>,
    pub fill: Vec<Point>,
    pub pave: Vec<Point>,
    pub reads: Vec<Point>,
    /// Unique proposed write coordinates. Final states remain host-owned.
    pub writes: Vec<Point>,
    /// Doorways, supports and walkable volumes needed by this plan.
    pub reserved: Vec<Point>,
    pub score: u64,
}

impl Plan {
    /// Determine whether two independently valid placements can coexist.
    /// A common tread can be shared if the caller assigns identical paving.
    pub fn compatible_with(&self, other: &Self) -> bool {
        fn clear(a: &Plan, b: &Plan) -> bool {
            let paving: BTreeSet<_> = a.pave.iter().copied().collect();
            let common: BTreeSet<_> = b
                .pave
                .iter()
                .filter(|p| paving.contains(*p))
                .copied()
                .collect();
            let occupied: BTreeSet<_> = b.writes.iter().chain(&b.reserved).copied().collect();
            a.writes
                .iter()
                .all(|p| !occupied.contains(p) || common.contains(p))
        }
        clear(self, other) && clear(other, self)
    }
}

fn xz(p: Point) -> Xz {
    [p[0], p[2]]
}
fn at([x, z]: Xz, y: i32) -> Point {
    [x, y, z]
}
fn offset(p: Point, delta: Point) -> Result<Point> {
    Transform::identity()
        .apply_to_world(p, delta)
        .map_err(|_| Failure::at("coordinate_overflow", p))
}
fn up(p: Point, n: i32) -> Result<Point> {
    offset(p, [0, n, 0])
}

fn validate_asset(w: &Warehouse) -> Result<()> {
    if w.entrances.is_empty() {
        return Err(Failure::new("missing_entrance_marker"));
    }
    if w.source.asset_id.trim().is_empty()
        || w.source.version == 0
        || w.size.iter().any(|&n| !(1..=512).contains(&n))
        || w.footprint.is_empty()
        || w.solid.is_empty()
        || w.solid.len() > LIMIT.max_output
        || w.footprint.len() > LIMIT.max_output
        || w.entrances.len() > 64
    {
        return Err(Failure::new("invalid_request"));
    }
    let bounds =
        Box3i::new([0; 3], w.size.map(|n| n - 1)).map_err(|_| Failure::new("invalid_request"))?;
    bounds
        .check_scan_budget(LIMIT.max_output)
        .map_err(|_| Failure::new(EXHAUSTED))?;
    let footprint: BTreeSet<_> = w.footprint.iter().copied().collect();
    let solid: BTreeSet<_> = w.solid.iter().copied().collect();
    if footprint.len() != w.footprint.len()
        || solid.len() != w.solid.len()
        || footprint.iter().any(|p| !bounds.contains(at(*p, 0)))
        || solid.iter().any(|p| !bounds.contains(*p))
        || solid
            .iter()
            .any(|&p| p[1] == 0 && !footprint.contains(&xz(p)))
    {
        return Err(Failure::new("invalid_request"));
    }
    for door in &w.entrances {
        if !matches!(door.out, [1 | -1, 0] | [0, 1 | -1])
            || !solid.contains(&door.at)
            || !footprint.contains(&xz(door.at))
            || footprint.contains(&xz(offset(door.at, at(door.out, 0))?))
            || solid.contains(&up(door.at, 1)?)
            || solid.contains(&up(door.at, 2)?)
        {
            return Err(Failure::at("invalid_entrance_marker", door.at));
        }
    }
    Ok(())
}

struct Prepared {
    pose: Pose,
    target: Point,
    transform: Transform,
    doors: Vec<Entrance>,
    site: Site,
}
fn prepare(w: &Warehouse, pose: &Pose) -> Result<Prepared> {
    let transform = Transform {
        rotation: pose.rotation,
        mirror: pose.mirror,
        offset: [0; 3],
    };
    let rotated = transform
        .apply_relative(w.size.map(|n| n - 1))
        .map_err(|_| Failure::new("coordinate_overflow"))?;
    let target = offset(pose.anchor, rotated.map(|v| -v.min(0)))?;
    let place = |p| {
        transform
            .apply_to_world(target, p)
            .map_err(|_| Failure::at("coordinate_overflow", pose.anchor))
    };
    let mut doors = Vec::new();
    for d in &w.entrances {
        let dir = transform
            .apply_relative(at(d.out, 0))
            .map_err(|_| Failure::new("coordinate_overflow"))?;
        doors.push(Entrance {
            at: place(d.at)?,
            out: xz(dir),
        });
    }
    doors.sort_by_key(|d| (d.at, d.out));
    let footprint = w
        .footprint
        .iter()
        .map(|&p| place(at(p, 0)).map(xz))
        .collect::<Result<Vec<_>>>()?;
    let site = Site {
        id: pose.id.clone(),
        anchor: up(pose.anchor, -1)?,
        footprint,
        entrance: xz(doors[0].at),
    };
    Ok(Prepared {
        pose: pose.clone(),
        target,
        transform,
        doors,
        site,
    })
}

struct Context<'a> {
    facts: &'a Snapshot,
    allowed: &'a Selection,
    roads: BTreeMap<Xz, Point>,
    read: &'a mut dyn FnMut(Point) -> Cell,
    cancelled: &'a mut dyn FnMut() -> bool,
    remaining: usize,
    checked: usize,
    max_nodes: usize,
}
impl Context<'_> {
    fn check(&mut self) -> Result<()> {
        if (self.cancelled)() {
            Err(Failure::new("cancelled"))
        } else {
            Ok(())
        }
    }
}
struct Probe<'a, 'b> {
    ctx: &'a mut Context<'b>,
    cells: BTreeMap<Point, Cell>,
    reserved: BTreeSet<Point>,
    solid: BTreeSet<Point>,
    footprint: BTreeSet<Xz>,
}
impl Probe<'_, '_> {
    fn get(&mut self, p: Point) -> Result<Cell> {
        if let Some(c) = self.cells.get(&p) {
            return Ok(*c);
        }
        self.ctx.check()?;
        self.ctx.remaining = self
            .ctx
            .remaining
            .checked_sub(1)
            .ok_or(Failure::at(EXHAUSTED, p))?;
        let c = (self.ctx.read)(p);
        self.cells.insert(p, c);
        Ok(c)
    }
    fn require(&mut self, p: Point, expected: Cell) -> Result<()> {
        let got = self.get(p)?;
        if got == expected {
            return Ok(());
        }
        let code = match got {
            Cell::Unknown => MISSING,
            Cell::Manual => "manual_conflict",
            Cell::Protected => "protected_conflict",
            Cell::Road => "road_locked",
            Cell::Water => "water",
            Cell::Air => "unsupported_ground",
            _ => "clearance_blocked",
        };
        Err(Failure::at(code, p))
    }
    fn writable(&self, p: Point) -> Result<()> {
        if !self.ctx.allowed.contains(p) {
            return Err(Failure::at("outside_selection", p));
        }
        if self.ctx.roads.contains_key(&xz(p)) {
            return Err(Failure::at("road_locked", p));
        }
        Ok(())
    }
}

/// Solve against one frozen read set. The host verifies project revision before
/// calling. Report only complete alternatives; a partial search cannot commit.
pub fn solve(
    snapshot: &Snapshot,
    warehouse: &Warehouse,
    request: &Request,
    selection: &Selection,
    mut read: impl FnMut(Point) -> Cell,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Report> {
    if cancelled() {
        return Err(Failure::new("cancelled"));
    }
    if request.source != warehouse.source || request.dependencies != snapshot.dependencies {
        return Err(Failure::new("stale_request"));
    }
    validate_asset(warehouse)?;
    if request.poses.is_empty() || request.road_anchors.is_empty() {
        return Err(Failure::new(if request.road_anchors.is_empty() {
            "missing_road_anchor"
        } else {
            "invalid_request"
        }));
    }
    if request.poses.len() > MAX_POSES
        || request.road_anchors.len() > LIMIT.max_output
        || !(1..=LIMIT.max_output).contains(&request.search_budget)
        || warehouse.footprint.len() * request.poses.len() > site_analysis::MAX_FOOTPRINT_CELLS
    {
        return Err(Failure::new(EXHAUSTED));
    }
    let mut roads = BTreeMap::new();
    for &p in &request.road_anchors {
        if cancelled() {
            return Err(Failure::new("cancelled"));
        }
        let Some(ground) = snapshot.get(xz(p)).and_then(|f| f.surface) else {
            return Err(Failure::at(MISSING, p));
        };
        if ground.ground() != p[1] || roads.insert(xz(p), p).is_some() {
            return Err(Failure::at("invalid_request", p));
        }
    }
    let mut prepared = BTreeMap::new();
    for pose in &request.poses {
        if cancelled() {
            return Err(Failure::new("cancelled"));
        }
        if pose.id.len() > 128
            || prepared
                .insert(pose.id.clone(), prepare(warehouse, pose)?)
                .is_some()
        {
            return Err(Failure::new("invalid_request"));
        }
    }
    let sites: Vec<_> = prepared.values().map(|p| p.site.clone()).collect();
    let anchors: Vec<_> = roads.keys().copied().collect();
    let ordered =
        site_analysis::evaluate(snapshot, &sites, &anchors, request.weights, &mut cancelled)
            .map_err(|reason| {
                Failure::new(if reason == "地形分析已取消" {
                    "cancelled"
                } else {
                    "invalid_request"
                })
            })?;
    let mut ctx = Context {
        facts: snapshot,
        allowed: selection,
        roads,
        read: &mut read,
        cancelled: &mut cancelled,
        remaining: LIMIT.max_scanned,
        checked: 0,
        max_nodes: request.search_budget,
    };
    let mut report = Report {
        alternatives: vec![],
        rejected: vec![],
        checked_nodes: 0,
    };
    for score in ordered {
        let c = score.candidate;
        let p = &prepared[&c.id];
        let result = if let Some(conflict) = c.conflict {
            let reason = if conflict.reason == "unknown_column" {
                MISSING
            } else {
                conflict.reason
            };
            Err(Failure::at(reason, at(conflict.at, c.anchor[1])))
        } else {
            foundation::inspect(warehouse, p, &mut ctx, request.weights)
        };
        match result {
            Ok(plan) => {
                report.alternatives.push(plan);
                report
                    .alternatives
                    .sort_by(|a, b| (a.score, &a.pose.id).cmp(&(b.score, &b.pose.id)));
                report.alternatives.truncate(3);
            }
            Err(mut error) => {
                error.id = Some(c.id);
                error.checked_nodes = ctx.checked;
                if error.fatal() {
                    return Err(error);
                }
                report.rejected.push(error);
            }
        }
    }
    ctx.check().map_err(|e| Failure {
        checked_nodes: ctx.checked,
        ..e
    })?;
    report.checked_nodes = ctx.checked;
    if report.alternatives.is_empty() {
        let mut failure = report
            .rejected
            .iter()
            .find(|e| e.code == MISSING)
            .unwrap_or(&report.rejected[0])
            .clone();
        if failure.code != MISSING {
            failure.code = if report
                .rejected
                .iter()
                .all(|e| matches!(e.code, "no_path" | "all_entrances_blocked" | "slope_limit"))
            {
                "all_entrances_blocked"
            } else {
                "no_solution"
            };
        }
        failure.checked_nodes = ctx.checked;
        return Err(failure);
    }
    Ok(report)
}
