//! Read-only planning masks. Vertices lie on XZ block edges, samples at column
//! centres. Membership grants no permission to edit protected or unknown cells.
use crate::{terrain::field, tools::ToolError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Boundary {
    Exact,
    /// A restrained single-scale displacement of the drawn contour.
    Bounded,
    /// Stronger irregularities at two scales. This is a seeded proposal,
    /// independent of terrain until a terrain snapshot is supplied upstream.
    Natural,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RegionSample {
    pub inside: bool,
    /// Linear inward falloff, or binary membership if feather is zero.
    pub weight: f64,
    /// Nearest effective outer or hole edge, in blocks. Zero outside.
    pub distance: f64,
}

// Fixed-point vertices make edge contacts and centre ties exact even near
// opposite i32 limits. Products of coordinate differences fit comfortably in i128.
const UNIT: i64 = 4096;
const MAX_VERTICES: usize = 256;
type Point = [i64; 2];
type Ring = Vec<Point>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Region {
    outer: Ring,
    holes: Vec<Ring>,
    feather: u8,
    min: Point,
    max: Point,
}

fn invalid(message: &str) -> ToolError {
    ToolError::InvalidParameter {
        message: message.into(),
    }
}

fn edges(ring: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    ring.iter()
        .copied()
        .zip(ring.iter().copied().cycle().skip(1))
}

fn cross(a: Point, b: Point, p: Point) -> i128 {
    i128::from(b[0] - a[0]) * i128::from(p[1] - a[1])
        - i128::from(b[1] - a[1]) * i128::from(p[0] - a[0])
}

fn intersects((a, b): (Point, Point), (c, d): (Point, Point)) -> bool {
    for i in 0..2 {
        if a[i].max(b[i]) < c[i].min(d[i]) || c[i].max(d[i]) < a[i].min(b[i]) {
            return false;
        }
    }
    cross(a, b, c).signum() * cross(a, b, d).signum() <= 0
        && cross(c, d, a).signum() * cross(c, d, b).signum() <= 0
}

fn simple(ring: &[Point]) -> bool {
    let n = ring.len();
    for (i, (a, b)) in edges(ring).enumerate() {
        let c = ring[(i + 2) % n];
        // Adjacent edges may share an endpoint but cannot double back.
        if a == b
            || (cross(a, b, c) == 0
                && (0..2).any(|k| (a[k] - b[k]).signum() * (c[k] - b[k]).signum() > 0))
        {
            return false;
        }
        for j in i + 2..n {
            if i == 0 && j == n - 1 {
                continue;
            }
            if intersects((a, b), (ring[j], ring[(j + 1) % n])) {
                return false;
            }
        }
    }
    true
}

// Half-open ray test. A centre exactly on a diagonal belongs to just one
// of two polygons sharing that edge, independently of their winding.
fn contains(ring: &[Point], p: Point) -> bool {
    let mut inside = false;
    for (a, b) in edges(ring) {
        if (a[1] > p[1]) != (b[1] > p[1]) {
            let side = cross(a, b, p);
            if (b[1] > a[1] && side > 0) || (b[1] < a[1] && side < 0) {
                inside = !inside;
            }
        }
    }
    inside
}

fn separate(a: &[Point], b: &[Point]) -> bool {
    !edges(a).any(|ab| edges(b).any(|cd| intersects(ab, cd)))
}

fn encloses(outer: &[Point], holes: &[Ring]) -> bool {
    holes
        .iter()
        .all(|hole| contains(outer, hole[0]) && separate(outer, hole))
}

fn distance_sq(ring: &[Point], p: Point) -> f64 {
    let mut best = f64::INFINITY;
    for (a, b) in edges(ring) {
        let dx = (b[0] - a[0]) as f64;
        let dz = (b[1] - a[1]) as f64;
        let x = (p[0] - a[0]) as f64;
        let z = (p[1] - a[1]) as f64;
        let dot = dx * x + dz * z;
        let length_sq = dx * dx + dz * dz;
        let d = if dot <= 0.0 {
            x * x + z * z
        } else if dot >= length_sq {
            (x - dx) * (x - dx) + (z - dz) * (z - dz)
        } else {
            let area = cross(a, b, p) as f64;
            area * area / length_sq
        };
        best = best.min(d);
    }
    best
}

impl Region {
    /// Accept a simple outer ring and strictly interior, disjoint holes in
    /// either winding. Up to 256 vertices total, excluding optional closing
    /// duplicates. Deviation is a radial cap in blocks. Feather is inward only.
    pub fn new(
        outer: Vec<[i32; 2]>,
        holes: Vec<Vec<[i32; 2]>>,
        boundary: Boundary,
        deviation: u8,
        feather: u8,
        seed: u64,
    ) -> Result<Self, ToolError> {
        Self::with_locked_edges(outer, holes, boundary, deviation, feather, seed, &[])
    }

    /// Edge i runs from `outer[i]` to `outer[(i+1) % n]`. Both endpoints of a
    /// locked edge remain fixed, including on the adjoining unlocked edges.
    pub fn with_locked_edges(
        mut outer: Vec<[i32; 2]>,
        mut holes: Vec<Vec<[i32; 2]>>,
        boundary: Boundary,
        deviation: u8,
        feather: u8,
        seed: u64,
        locked: &[usize],
    ) -> Result<Self, ToolError> {
        if holes.len() > MAX_VERTICES / 3 || locked.len() > MAX_VERTICES {
            return Err(invalid("too many region holes or edge locks"));
        }
        let mut count = 0;
        for ring in std::iter::once(&mut outer).chain(&mut holes) {
            if ring.first() == ring.last() {
                ring.pop();
            }
            if ring.len() < 3 {
                return Err(invalid("each region ring needs at least three vertices"));
            }
            count += ring.len();
            if count > MAX_VERTICES {
                return Err(ToolError::ScanBudgetExceeded {
                    limit: MAX_VERTICES,
                    requested: count as u128,
                });
            }
        }
        let mut locks = vec![false; outer.len()];
        for &index in locked {
            let Some(lock) = locks.get_mut(index) else {
                return Err(invalid("invalid region edge lock"));
            };
            *lock = true;
        }
        let checked = |points: Vec<[i32; 2]>| -> Result<Ring, ToolError> {
            let ring: Ring = points
                .into_iter()
                .map(|p| p.map(|v| i64::from(v) * UNIT))
                .collect();
            if !simple(&ring) {
                return Err(invalid("region ring is degenerate or self-intersecting"));
            }
            Ok(ring)
        };
        let outer = checked(outer)?;
        let holes = holes
            .into_iter()
            .map(checked)
            .collect::<Result<Vec<_>, _>>()?;
        if !encloses(&outer, &holes) {
            return Err(invalid(
                "region holes must be strictly inside the outer ring",
            ));
        }
        for (i, hole) in holes.iter().enumerate() {
            for other in &holes[..i] {
                if contains(hole, other[0]) || contains(other, hole[0]) || !separate(hole, other) {
                    return Err(invalid("region holes cannot overlap, nest or touch"));
                }
            }
        }
        let outer = if boundary == Boundary::Exact || deviation == 0 {
            outer
        } else {
            deform(outer, &holes, boundary, deviation, seed, &locks)
        };
        let mut min = outer[0];
        let mut max = outer[0];
        for p in &outer {
            for k in 0..2 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
        Ok(Self {
            outer,
            holes,
            feather,
            min,
            max,
        })
    }

    /// Conservative page dependency test against the actual displaced outline.
    /// Bounds are inclusive column coordinates, sampled at each column's centre.
    pub fn intersects_columns(&self, min: [i32; 2], max: [i32; 2]) -> bool {
        (0..2).all(|i| {
            i64::from(min[i]) * UNIT + UNIT / 2 <= self.max[i]
                && i64::from(max[i]) * UNIT + UNIT / 2 >= self.min[i]
        })
    }

    /// Explicit clearings also exclude crowns from overlapping forest layers.
    pub fn contains_hole(&self, at: [i32; 2]) -> bool {
        let p = at.map(|v| i64::from(v) * UNIT + UNIT / 2);
        self.holes
            .iter()
            .any(|hole| contains(hole, p) || distance_sq(hole, p) == 0.0)
    }

    /// Query any world column without allocating or depending on tile order.
    pub fn sample(&self, at: [i32; 2]) -> RegionSample {
        let p = at.map(|v| i64::from(v) * UNIT + UNIT / 2);
        if (0..2).any(|k| p[k] < self.min[k] || p[k] > self.max[k]) || !contains(&self.outer, p) {
            return RegionSample::default();
        }
        let mut d = distance_sq(&self.outer, p);
        for hole in &self.holes {
            let h = distance_sq(hole, p);
            if h == 0.0 || contains(hole, p) {
                return RegionSample::default();
            }
            d = d.min(h);
        }
        let distance = d.sqrt() / UNIT as f64;
        let weight = inward_weight(distance, self.feather);
        RegionSample {
            inside: true,
            weight,
            distance,
        }
    }
}

fn inward_weight(distance: f64, feather: u8) -> f64 {
    if feather == 0 {
        1.0
    } else {
        (distance / f64::from(feather)).min(1.0)
    }
}

// Interpolate displaced anchors once at construction, then measure true distance
// to this polyline. Each displaced segment lies in its original edge's convex
// deviation capsule. No extra displacement arises from feathering.
fn deform(
    outer: Ring,
    holes: &[Ring],
    mode: Boundary,
    deviation: u8,
    seed: u64,
    locks: &[bool],
) -> Ring {
    let span = |(a, b): (Point, Point)| (a[0] - b[0]).abs().max((a[1] - b[1]).abs()) / UNIT;
    let perimeter: i64 = edges(&outer).map(span).sum();
    // Power-of-two subdivisions preserve the exact original line in fixed
    // point. The adaptive pitch bounds work even for an i32-wide polygon.
    let pitch = (perimeter / 256 + 1).max(4);
    let mut anchors = Vec::new();
    for (i, (a, b)) in edges(&outer).enumerate() {
        let n = if locks[i] {
            1
        } else {
            ((span((a, b)) + pitch - 1) as u64 / pitch as u64).next_power_of_two() as i64
        };
        for j in 0..n {
            let p = [0, 1].map(|k| a[k] + (b[k] - a[k]) / n * j);
            let fixed = locks[i] || (j == 0 && locks[(i + locks.len() - 1) % locks.len()]);
            let delta = if fixed {
                [0, 0]
            } else {
                displacement(p, mode, deviation, seed)
            };
            anchors.push((p, delta));
        }
    }
    // Narrow peninsulas or a hole close to an edge can make a full-amplitude
    // proposal invalid. Back off as a unit, ultimately keeping the input ring.
    let area = |ring: &[Point]| edges(ring).map(|(a, b)| cross([0, 0], a, b)).sum::<i128>();
    let winding = area(&outer).signum();
    for divisor in [1, 2, 4, 8, 16, 32] {
        let candidate: Ring = anchors
            .iter()
            .map(|(p, d)| [0, 1].map(|k| p[k] + d[k] / divisor))
            .collect();
        if area(&candidate).signum() == winding && simple(&candidate) && encloses(&candidate, holes)
        {
            return candidate;
        }
    }
    outer
}

fn displacement(p: Point, mode: Boundary, deviation: u8, seed: u64) -> Point {
    let [x, z] = p.map(|v| (v as f64 / UNIT as f64).round() as i32);
    let noise = |s| match mode {
        Boundary::Exact => 0.0,
        Boundary::Bounded => 0.75 * field(s, x, z, 16),
        Boundary::Natural => field(s, x, z, 24) + 0.5 * field(!s, x, z, 9),
    };
    let v = [noise(seed), noise(seed ^ 0xD1B5_4A32_D192_ED03)];
    let scale = f64::from(deviation) * UNIT as f64 / v[0].hypot(v[1]).max(1.0);
    v.map(|a| (a * scale) as i64)
}

#[cfg(test)]
mod tests {
    use super::inward_weight;

    #[test]
    fn eight_block_linear_transition_in_continuous_distance() {
        // Block centres on an axis-aligned integer contour have half-integer
        // distances. Test the continuous G07 checkpoints before rasterization.
        assert_eq!(
            [0., 4., 8., 12.].map(|d| inward_weight(d, 8)),
            [0., 0.5, 1., 1.]
        );
        assert_eq!(inward_weight(0., 0), 1.);
    }
}
