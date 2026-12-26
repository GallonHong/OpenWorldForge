//! Read-only proposals between fixed junctions. Coordinates are world X,Z.
//! A whole surface corridor must fit, including both sidewalks. A bridge or a
//! tunnel is a separate candidate and must never turn into a surface shortcut.
use super::Section;
use crate::{
    regions::Region,
    site_analysis::{Dependencies, Point, Snapshot, admission},
    tools::Budget,
};
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, VecDeque};

const DIRECTIONS: [Point; 4] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Pattern {
    Grid { origin: Point, spacing: u16 },
    Waterfront { setback: u16 },
    Hillside,
    OldTown,
}

#[derive(Clone, Copy)]
pub struct District<'a> {
    pub boundary: &'a Region,
    pub pattern: Pattern,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Corridor {
    pub dependencies: Dependencies,
    pub center: Vec<[i32; 3]>,
    /// Conservative square dilation, including the outer corners at bends.
    pub reserve: BTreeSet<Point>,
    pub cost: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    InvalidInput,
    Stale,
    InvalidEndpoint(Point),
    OverlappingDistricts(Point),
    NoRoute,
    BudgetExceeded,
    Cancelled,
}

/// Connectivity is keyed by XYZ, never by projected columns. A bridge deck
/// crossing a street therefore has no shared vertex with the street below it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Network {
    pub dependencies: Dependencies,
    pub neighbours: BTreeMap<[i32; 3], BTreeSet<[i32; 3]>>,
}

impl Network {
    /// Canonical socket order for fitting one junction module per meeting.
    pub fn junctions(&self) -> impl Iterator<Item = ([i32; 3], &BTreeSet<[i32; 3]>)> {
        self.neighbours
            .iter()
            .filter(|(_, arms)| arms.len() >= 3)
            .map(|(&at, arms)| (at, arms))
    }
}

/// Preserve all individual edges, including mid-line T connections. Both
/// districts may submit the same shared segment, even in opposite directions.
pub fn join_corridors(
    dependencies: Dependencies,
    paths: &[&Corridor],
    budget: Budget,
    stop: impl FnMut() -> bool,
) -> Result<Network, Failure> {
    let mut work = Work {
        remaining: budget.max_scanned,
        stop,
    };
    let mut graph = Network {
        dependencies,
        neighbours: BTreeMap::new(),
    };
    for path in paths {
        work.visit()?;
        if path.dependencies != dependencies {
            return Err(Failure::Stale);
        }
        if path.center.len() < 2 {
            return Err(Failure::InvalidInput);
        }
        for edge in path.center.windows(2) {
            work.visit()?;
            let (a, b) = (edge[0], edge[1]);
            let horizontal = u64::from(a[0].abs_diff(b[0])) + u64::from(a[2].abs_diff(b[2]));
            if horizontal != 1 || a[1].abs_diff(b[1]) > 1 {
                return Err(Failure::InvalidInput);
            }
            graph.neighbours.entry(a).or_default().insert(b);
            graph.neighbours.entry(b).or_default().insert(a);
            if graph.neighbours.len() > budget.max_output {
                return Err(Failure::BudgetExceeded);
            }
        }
    }
    Ok(graph)
}

struct Work<F> {
    remaining: usize,
    stop: F,
}
impl<F: FnMut() -> bool> Work<F> {
    fn visit(&mut self) -> Result<(), Failure> {
        if (self.stop)() {
            return Err(Failure::Cancelled);
        }
        self.remaining = self
            .remaining
            .checked_sub(1)
            .ok_or(Failure::BudgetExceeded)?;
        Ok(())
    }
}

fn step([x, z]: Point, [dx, dz]: Point) -> Option<Point> {
    Some([x.checked_add(dx)?, z.checked_add(dz)?])
}

fn footprint(p: Point, r: i32) -> impl Iterator<Item = Option<Point>> {
    (-r..=r).flat_map(move |dx| (-r..=r).map(move |dz| step(p, [dx, dz])))
}

#[derive(Clone, Copy)]
struct Station {
    ground: i32,
    pattern: Pattern,
    water: Option<u32>,
    relief: u32,
}

fn station(
    snapshot: &Snapshot,
    districts: &[District<'_>],
    p: Point,
    r: i32,
    work: &mut Work<impl FnMut() -> bool>,
) -> Result<Option<Station>, Failure> {
    let Ok(surface) = admission(snapshot, p) else {
        return Ok(None);
    };
    let mut pattern = None;
    for d in districts {
        work.visit()?;
        if d.boundary.sample(p).inside && pattern.replace(d.pattern).is_some() {
            return Err(Failure::OverlappingDistricts(p));
        }
    }
    let Some(pattern) = pattern else {
        return Ok(None);
    };
    let ground = surface.ground();
    let mut relief = 0;
    for point in footprint(p, r) {
        work.visit()?;
        let Some(at) = point else { return Ok(None) };
        let Ok(side) = admission(snapshot, at) else {
            return Ok(None);
        };
        // No part of the right of way may spill outside the planning area or into a hole.
        if !districts.iter().any(|d| d.boundary.sample(at).inside) {
            return Ok(None);
        }
        relief = relief.max(ground.abs_diff(side.ground()));
        if relief > 1 {
            return Ok(None);
        }
    }
    Ok(Some(Station {
        ground,
        pattern,
        water: snapshot.get(p).and_then(|f| f.distance_to_water),
        relief,
    }))
}

fn cost(p: Point, station: Station, rise: u32, dir: usize, turn: bool) -> u64 {
    let turn = u64::from(turn);
    let rise = u64::from(rise);
    let base = 10 + rise * 8 + u64::from(station.relief) * 2;
    base + match station.pattern {
        Pattern::Grid { origin, spacing } => {
            let normal = 1 - dir % 2;
            let spacing = u32::from(spacing);
            let phase = p[normal].abs_diff(origin[normal]) % spacing;
            u64::from(phase.min(spacing - phase).min(10)) * 5 + turn * 14
        }
        Pattern::Waterfront { setback } => {
            // Unknown shoreline distance is never a zero-cost substitute for a known bank.
            let deviation = station
                .water
                .map_or(12, |n| n.abs_diff(u32::from(setback)).min(12));
            u64::from(deviation) * 4 + turn * 3
        }
        Pattern::Hillside => rise * 55 + turn * 4,
        Pattern::OldTown => turn * 2,
    }
}

type State = (Point, usize);
fn estimate(p: Point, goal: Point) -> u64 {
    (u64::from(p[0].abs_diff(goal[0])) + u64::from(p[1].abs_diff(goal[1]))) * 10
}

/// A* keeps the incoming direction in the state so turn penalties are optimal.
/// Ties use coordinates and heading, never district iteration or thread order.
pub fn connect(
    snapshot: &Snapshot,
    districts: &[District<'_>],
    ends: [Point; 2],
    section: Section,
    budget: Budget,
    stop: impl FnMut() -> bool,
) -> Result<Corridor, Failure> {
    let [start, goal] = ends;
    let width = section.width();
    if start == goal
        || districts.is_empty()
        || districts.len() > 64
        || section.carriageway == 0
        || section.left != section.right
        || width > 31
        || width.is_multiple_of(2)
        || districts
            .iter()
            .any(|d| matches!(d.pattern, Pattern::Grid { spacing: 0, .. }))
    {
        return Err(Failure::InvalidInput);
    }
    let radius = (width / 2) as i32;
    let mut work = Work {
        remaining: budget.max_scanned,
        stop,
    };
    let mut cache = BTreeMap::new();
    for at in ends {
        let valid = station(snapshot, districts, at, radius, &mut work)?
            .ok_or(Failure::InvalidEndpoint(at))?;
        cache.insert(at, Some(valid));
    }
    let first = (start, DIRECTIONS.len());
    let mut open = BinaryHeap::from([Reverse((estimate(start, goal), 0u64, first))]);
    let mut best = BTreeMap::from([(first, 0u64)]);
    let mut previous: BTreeMap<State, State> = BTreeMap::new();
    while let Some(Reverse((_, g, state @ (p, heading)))) = open.pop() {
        work.visit()?;
        if best.get(&state) != Some(&g) {
            continue;
        }
        let Some(current) = cache[&p] else {
            return Err(Failure::InvalidInput);
        };
        if p == goal {
            let mut center = vec![];
            let mut reserve = BTreeSet::new();
            let mut cursor = state;
            loop {
                let at = cursor.0;
                let y = cache[&at].ok_or(Failure::InvalidInput)?.ground;
                center.push([at[0], y, at[1]]);
                for q in footprint(at, radius) {
                    work.visit()?;
                    reserve.insert(q.ok_or(Failure::InvalidInput)?);
                    if reserve.len() > budget.max_output {
                        return Err(Failure::BudgetExceeded);
                    }
                }
                if cursor == first {
                    break;
                }
                cursor = previous[&cursor];
            }
            center.reverse();
            return Ok(Corridor {
                dependencies: snapshot.dependencies,
                center,
                reserve,
                cost: g,
            });
        }
        for (dir, offset) in DIRECTIONS.iter().enumerate() {
            let Some(q) = step(p, *offset) else { continue };
            if let std::collections::btree_map::Entry::Vacant(slot) = cache.entry(q) {
                slot.insert(station(snapshot, districts, q, radius, &mut work)?);
            }
            let Some(next) = cache[&q] else { continue };
            let rise = current.ground.abs_diff(next.ground);
            if rise > 1 {
                continue;
            }
            let new_g = g + cost(q, next, rise, dir, heading != first.1 && heading != dir);
            let to = (q, dir);
            if best.get(&to).is_some_and(|old| *old <= new_g) {
                continue;
            }
            best.insert(to, new_g);
            previous.insert(to, state);
            open.push(Reverse((new_g + estimate(q, goal), new_g, to)));
        }
    }
    Err(Failure::NoRoute)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreetBlock {
    /// Enclosed non-road columns including courtyards. A hole cannot create frontage.
    pub footprint: BTreeSet<Point>,
    pub buildable: BTreeSet<Point>,
    pub frontage: BTreeSet<Point>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lot {
    /// First local street contact in world coordinates. Remains stable if the asset pool changes.
    pub frontage: Vec<Point>,
    pub footprint: BTreeSet<Point>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Division {
    pub lots: Vec<Lot>,
    /// Unallocated buildable area. Never stretch a prefab to consume it.
    pub remainder: BTreeSet<Point>,
}

/// Subdivide along a chosen street face. The caller chooses a cardinal direction
/// towards the road. Only uninterrupted frontage runs may be split. A ray moving
/// inwards stops at the first reserved cell; it cannot claim a disconnected yard.
pub fn street_lots(
    block: &StreetBlock,
    toward: Point,
    min_width: u16,
    depth: u16,
    budget: Budget,
    stop: impl FnMut() -> bool,
) -> Result<Division, Failure> {
    if !DIRECTIONS.contains(&toward) || min_width == 0 || depth == 0 {
        return Err(Failure::InvalidInput);
    }
    let mut work = Work {
        remaining: budget.max_scanned,
        stop,
    };
    if block.buildable.len() > budget.max_output {
        return Err(Failure::BudgetExceeded);
    }
    let axis = usize::from(toward[1] != 0);
    let mut runs: BTreeMap<i32, Vec<i32>> = BTreeMap::new();
    for &p in &block.frontage {
        work.visit()?;
        if step(p, toward).is_some_and(|road| !block.footprint.contains(&road))
            && block.buildable.contains(&p)
        {
            runs.entry(p[axis]).or_default().push(p[1 - axis]);
        }
    }
    let mut remainder = BTreeSet::new();
    for &p in &block.buildable {
        work.visit()?;
        remainder.insert(p);
    }
    let mut lots = vec![];
    for (line, positions) in runs {
        for run in positions.chunk_by(|a, b| a.checked_add(1) == Some(*b)) {
            let count = run.len() / usize::from(min_width);
            for i in 0..count {
                let mut lot = Lot {
                    frontage: Vec::new(),
                    footprint: BTreeSet::new(),
                };
                // Spread leftover frontage across the lots instead of a one-block sliver.
                for &pos in &run[i * run.len() / count..(i + 1) * run.len() / count] {
                    let mut p = if axis == 0 { [line, pos] } else { [pos, line] };
                    lot.frontage.push(p);
                    for _ in 0..depth {
                        work.visit()?;
                        if !remainder.remove(&p) {
                            break;
                        }
                        lot.footprint.insert(p);
                        let Some(next) = step(p, toward.map(|n| -n)) else {
                            break;
                        };
                        p = next;
                    }
                }
                lots.push(lot);
            }
        }
    }
    Ok(Division { lots, remainder })
}

/// Extract closed same-level street blocks from a rasterized surface road reservation.
/// Flood before applying exclusions: a cliff, parcel boundary or unloaded page cannot
/// act as a fourth street. Do not pass grade-separated deck projections here.
pub fn enclosed_blocks(
    snapshot: &Snapshot,
    roads: &BTreeSet<Point>,
    budget: Budget,
    stop: impl FnMut() -> bool,
) -> Result<Vec<StreetBlock>, Failure> {
    let mut work = Work {
        remaining: budget.max_scanned,
        stop,
    };
    let bounds = snapshot.valid_range;
    let mut seen = BTreeSet::new();
    let mut out = vec![];
    let mut count = 0;
    for fact in &snapshot.cells {
        work.visit()?;
        if roads.contains(&fact.at) || !seen.insert(fact.at) {
            continue;
        }
        let mut pending = VecDeque::from([fact.at]);
        let mut closed = true;
        let mut block = StreetBlock {
            footprint: BTreeSet::new(),
            buildable: BTreeSet::new(),
            frontage: BTreeSet::new(),
        };
        while let Some(p) = pending.pop_front() {
            work.visit()?;
            block.footprint.insert(p);
            let allowed = admission(snapshot, p).is_ok();
            if allowed {
                block.buildable.insert(p);
            }
            for d in DIRECTIONS {
                let Some(q) = step(p, d).filter(|at| bounds.contains(*at)) else {
                    closed = false;
                    continue;
                };
                if roads.contains(&q) {
                    if allowed {
                        block.frontage.insert(p);
                    }
                } else if snapshot.get(q).is_none() {
                    closed = false;
                } else if seen.insert(q) {
                    pending.push_back(q);
                }
            }
        }
        if closed && !block.frontage.is_empty() {
            count += block.footprint.len();
            if count > budget.max_output {
                return Err(Failure::BudgetExceeded);
            }
            out.push(block)
        }
    }
    Ok(out)
}
