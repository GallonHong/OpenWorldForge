//! Read-only, absolute world XZ facts. No column in the sampling apron is
//! admitted as a placement target. A recommendation never authorizes a write.
use crate::terrain::{HeightTile, MAX_SIDE, Surface};
use crate::tools::{Budget, ToolError};
use std::collections::BTreeSet;

pub type Point = [i32; 2];
pub const COORDINATE_SPACE: &str = "world_xz";
pub const DISTANCE_UNIT: &str = "blocks";
pub const SLOPE_UNIT: &str = "blocks/block";
pub const MAX_CORE_SIDE: usize = 256;
pub const MAX_CANDIDATES: usize = 65_536;
pub const MAX_FOOTPRINT_CELLS: usize = 1_048_576;
pub const MAX_DISTANCE: u32 = 65_536;
pub const MAX_EARTHWORK: u32 = 1_048_576;
pub const MAX_WEIGHT: u32 = 100;
const CANCELLED: &str = "地形分析已取消";
const INF: u32 = u32::MAX;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bounds {
    pub min: Point,
    pub max: Point,
}
impl Bounds {
    pub fn contains(&self, at: Point) -> bool {
        (0..2).all(|i| self.min[i] <= at[i] && at[i] <= self.max[i])
    }
    fn size(&self, limit: usize) -> Result<[usize; 2], &'static str> {
        if !self.contains(self.min) {
            return Err("地形分析范围倒置");
        }
        let spans = [
            self.max[0].abs_diff(self.min[0]),
            self.max[1].abs_diff(self.min[1]),
        ];
        if spans.iter().any(|&n| n as usize >= limit) {
            return Err("地形分析核心或采样外圈超过尺寸预算");
        }
        Ok(spans.map(|n| n as usize + 1))
    }
    fn index(&self, [x, z]: Point) -> Option<usize> {
        if !self.contains([x, z]) {
            return None;
        }
        let width = self.max[0].abs_diff(self.min[0]) as usize;
        width
            .checked_add(1)?
            .checked_mul(z.abs_diff(self.min[1]) as usize)?
            .checked_add(x.abs_diff(self.min[0]) as usize)
    }
    fn points(&self) -> impl Iterator<Item = Point> + '_ {
        (self.min[1]..=self.max[1]).flat_map(|z| (self.min[0]..=self.max[0]).map(move |x| [x, z]))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Column {
    pub surface: Option<Surface>,
    pub protected: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Dependencies {
    pub terrain: u64,
    pub protection: u64,
    pub roads: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fact {
    pub at: Point,
    pub surface: Option<Surface>,
    pub protected: bool,
    /// Greatest cardinal ground step, in blocks per block.
    pub slope: Option<u32>,
    /// Max minus min ground height over a complete 3×3 neighbourhood.
    pub relief: Option<u32>,
    /// Manhattan distance within the declared read bounds. None if no known
    /// water was sampled, or an unknown column could conceal closer water.
    pub distance_to_water: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub valid_range: Bounds,
    pub read_bounds: Bounds,
    pub dependencies: Dependencies,
    /// World X varies fastest, then Z. Unknown columns retain their coordinates.
    pub cells: Vec<Fact>,
}

impl Snapshot {
    pub fn get(&self, at: Point) -> Option<&Fact> {
        self.cells
            .get(self.valid_range.index(at)?)
            .filter(|f| f.at == at)
    }
}

// Exact L1 distance transform for a rectangular lattice, not pathfinding.
// The same two passes handle water, unknown columns and existing road cells.
fn transform(
    distances: &mut [u32],
    width: usize,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<(), &'static str> {
    for i in 0..distances.len() {
        if i % width == 0 && cancelled() {
            return Err(CANCELLED);
        }
        if i % width != 0 {
            distances[i] = distances[i].min(distances[i - 1].saturating_add(1))
        }
        if i >= width {
            distances[i] = distances[i].min(distances[i - width].saturating_add(1))
        }
    }
    for i in (0..distances.len()).rev() {
        if i % width == 0 && cancelled() {
            return Err(CANCELLED);
        }
        if (i + 1) % width != 0 {
            distances[i] = distances[i].min(distances[i + 1].saturating_add(1))
        }
        if i + width < distances.len() {
            distances[i] = distances[i].min(distances[i + width].saturating_add(1))
        }
    }
    Ok(())
}

fn relief([x, z]: Point, read: impl Fn(Point) -> Option<Surface>) -> Option<u32> {
    let mut min = i32::MAX;
    let mut max = i32::MIN;
    for dz in -1..=1 {
        for dx in -1..=1 {
            let h = read([x.checked_add(dx)?, z.checked_add(dz)?])?.ground();
            min = min.min(h);
            max = max.max(h);
        }
    }
    Some(max.abs_diff(min))
}

/// Sample each source column once. For tiled computation, keep read_bounds
/// and dependencies fixed while varying the core. Missing neighbours remain
/// unknown even at a clipped edge. Only the core is returned.
pub fn sample(
    core: Bounds,
    read_bounds: Bounds,
    dependencies: Dependencies,
    mut read: impl FnMut(Point) -> Column,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Snapshot, &'static str> {
    let size = core.size(MAX_CORE_SIDE)?;
    let [width, depth] = read_bounds.size(MAX_SIDE)?;
    if !read_bounds.contains(core.min) || !read_bounds.contains(core.max) {
        return Err("采样范围须覆盖核心");
    }
    if core.min.contains(&i32::MIN) || core.max.contains(&i32::MAX) {
        return Err("地形分析相邻坐标溢出");
    }
    let count = width * depth;
    let mut source = Vec::with_capacity(count);
    let mut water = Vec::with_capacity(count);
    let mut unknown = Vec::with_capacity(count);
    for at in read_bounds.points() {
        if cancelled() {
            return Err(CANCELLED);
        }
        let column = read(at);
        water.push(if column.surface.and_then(Surface::water).is_some() {
            0
        } else {
            INF
        });
        unknown.push(if column.surface.is_none() { 0 } else { INF });
        source.push(column);
    }
    transform(&mut water, width, &mut cancelled)?;
    transform(&mut unknown, width, &mut cancelled)?;
    let surface = |p| source[read_bounds.index(p)?].surface;
    let tile = HeightTile::sample(
        core.min,
        size,
        Budget::new((size[0] + 2) * (size[1] + 2), size[0] * size[1]),
        |p| Ok(surface(p)),
        &mut cancelled,
    )
    .map_err(|err| match err {
        ToolError::Cancelled { .. } => CANCELLED,
        _ => "地形采样坐标或预算无效",
    })?;
    let mut cells = Vec::with_capacity(tile.cells().len());
    for (at, c) in core.points().zip(tile.cells()) {
        if cancelled() {
            return Err(CANCELLED);
        }
        let idx = read_bounds.index(at).ok_or("采样范围不完整")?;
        let d = water[idx];
        cells.push(Fact {
            at,
            surface: c.surface,
            protected: source[idx].protected,
            slope: c.max_step,
            relief: relief(at, surface),
            distance_to_water: (d != INF && d <= unknown[idx] && c.surface.is_some()).then_some(d),
        });
    }
    Ok(Snapshot {
        valid_range: core,
        read_bounds,
        dependencies,
        cells,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Weights {
    pub distance: u32,
    pub earthwork: u32,
}
impl Weights {
    fn validate(self) -> Result<(), &'static str> {
        if self.distance > MAX_WEIGHT || self.earthwork > MAX_WEIGHT {
            return Err("规则权重必须在 0..=100 内");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Conflict {
    pub at: Point,
    pub reason: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Site {
    pub id: String,
    /// World X, target foundation top Y (inclusive), world Z.
    pub anchor: [i32; 3],
    /// Exact absolute footprint. Gaps in this set do not contribute earthwork.
    pub footprint: Vec<Point>,
    pub entrance: Point,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub id: String,
    pub anchor: [i32; 3],
    pub distance: u32,
    pub earthwork: u32,
    pub conflict: Option<Conflict>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Score {
    pub candidate: Candidate,
    pub distance_cost: u64,
    pub earthwork_cost: u64,
    /// Excluded candidates have no total and cannot win, even with zero weights.
    pub total: Option<u64>,
}

pub fn admission(snapshot: &Snapshot, at: Point) -> Result<Surface, Conflict> {
    let reject = |reason| Conflict { at, reason };
    let fact = snapshot.get(at).ok_or(reject("outside_range"))?;
    if fact.protected {
        return Err(reject("protected_conflict"));
    }
    let surface = fact.surface.ok_or(reject("unknown_column"))?;
    if surface.water().is_some() {
        return Err(reject("water"));
    }
    Ok(surface)
}

fn validate_id(id: &str) -> Result<(), &'static str> {
    if id.is_empty() || id.len() > 128 || id.trim() != id || id.chars().any(char::is_control) {
        return Err("候选 ID 为空、过长或含无效字符");
    }
    Ok(())
}

/// Score supplied measurements. These inputs are evidence for comparison only,
/// never a client-supplied permission to place the candidate.
pub fn rank(candidates: &[Candidate], weights: Weights) -> Result<Vec<Score>, &'static str> {
    weights.validate()?;
    if candidates.len() > MAX_CANDIDATES {
        return Err("候选数量超过预算");
    }
    let mut ids = BTreeSet::new();
    let mut result = Vec::with_capacity(candidates.len());
    for c in candidates {
        validate_id(&c.id)?;
        if !ids.insert(&c.id) {
            return Err("候选 ID 重复");
        }
        if c.distance > MAX_DISTANCE || c.earthwork > MAX_EARTHWORK {
            return Err("候选距离或挖填量超过预算");
        }
        let distance_cost = u64::from(c.distance) * u64::from(weights.distance);
        let earthwork_cost = u64::from(c.earthwork) * u64::from(weights.earthwork);
        result.push(Score {
            candidate: c.clone(),
            distance_cost,
            earthwork_cost,
            total: c
                .conflict
                .is_none()
                .then_some(distance_cost + earthwork_cost),
        });
    }
    result.sort_unstable_by(|a, b| {
        a.total
            .unwrap_or(u64::MAX)
            .cmp(&b.total.unwrap_or(u64::MAX))
            .then_with(|| a.candidate.id.cmp(&b.candidate.id))
    });
    Ok(result)
}

/// Measure a warehouse against a pre-construction snapshot. D is the L1 lower
/// bound to the supplied existing road cells, counting the entrance but not the
/// already paved road endpoint. It is not a routed path or a feasibility proof.
/// F counts removed and added blocks at each unique footprint column.
pub fn evaluate(
    snapshot: &Snapshot,
    sites: &[Site],
    road: &[Point],
    weights: Weights,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Vec<Score>, &'static str> {
    if cancelled() {
        return Err(CANCELLED);
    }
    weights.validate()?;
    let [width, depth] = snapshot.valid_range.size(MAX_CORE_SIDE)?;
    if snapshot.cells.len() != width * depth {
        return Err("地形快照不完整");
    }
    if sites.len() > MAX_CANDIDATES || road.len() > MAX_CANDIDATES {
        return Err("候选或道路线数量超过预算");
    }
    if road.is_empty() {
        return Err("缺少现有道路线");
    }
    let mut remaining = MAX_FOOTPRINT_CELLS;
    for site in sites {
        if cancelled() {
            return Err(CANCELLED);
        }
        validate_id(&site.id)?;
        if site.footprint.is_empty() {
            return Err("候选缺少占地轮廓");
        }
        remaining = remaining
            .checked_sub(site.footprint.len())
            .ok_or("总占地计算超过预算")?;
    }
    let mut distances = vec![INF; width * depth];
    for &at in road {
        if cancelled() {
            return Err(CANCELLED);
        }
        let i = snapshot.valid_range.index(at).ok_or("道路线超出有效范围")?;
        if snapshot.get(at).and_then(|c| c.surface).is_none() {
            return Err("道路线包含未知列");
        }
        distances[i] = 0;
    }
    transform(&mut distances, width, &mut cancelled)?;
    let mut candidates = Vec::with_capacity(sites.len());
    for site in sites {
        if cancelled() {
            return Err(CANCELLED);
        }
        let mut points = BTreeSet::new();
        for &at in &site.footprint {
            if cancelled() {
                return Err(CANCELLED);
            }
            points.insert(at);
        }
        let mut earthwork = 0;
        let mut conflict = None;
        for at in points {
            if cancelled() {
                return Err(CANCELLED);
            }
            let ground = match admission(snapshot, at) {
                Ok(s) => s.ground(),
                Err(error) => {
                    conflict = Some(error);
                    break;
                }
            };
            let step = ground.abs_diff(site.anchor[1]);
            if step > MAX_EARTHWORK - earthwork {
                conflict = Some(Conflict {
                    at,
                    reason: "earthwork_limit",
                });
                break;
            }
            earthwork += step;
        }
        // Never publish a partial sum for an excluded footprint.
        if conflict.is_some() {
            earthwork = 0
        } else {
            conflict = admission(snapshot, site.entrance).err();
        }
        let distance = snapshot
            .valid_range
            .index(site.entrance)
            .map_or(0, |i| distances[i]);
        candidates.push(Candidate {
            id: site.id.clone(),
            anchor: site.anchor,
            distance,
            earthwork,
            conflict,
        });
    }
    if cancelled() {
        return Err(CANCELLED);
    }
    let result = rank(&candidates, weights)?;
    if cancelled() {
        return Err(CANCELLED);
    }
    Ok(result)
}
