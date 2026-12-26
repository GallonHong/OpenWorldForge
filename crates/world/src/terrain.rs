//! Read-only XZ surface tiles. Samples use absolute block coordinates. A one-cell
//! apron is read from the same source, never emitted as part of the core.
use crate::tools::{Box3i, Budget, ToolError, ops::splitmix64};

pub mod layers;
pub mod sweep;

pub const MAX_SIDE: usize = 512;

/// A known column. The solid top and optional water surface are inclusive.
/// Unknown source columns are represented by `None`, never by height zero.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Surface {
    ground: i32,
    water: Option<i32>,
}

impl Surface {
    pub fn new(ground: i32, water: Option<i32>) -> Result<Self, ToolError> {
        if water.is_some_and(|y| y <= ground) {
            return Err(ToolError::InvalidParameter {
                message: "water must lie above solid ground".into(),
            });
        }
        Ok(Self { ground, water })
    }
    pub fn ground(self) -> i32 {
        self.ground
    }
    pub fn water(self) -> Option<i32> {
        self.water
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerrainCell {
    pub surface: Option<Surface>,
    /// Greatest absolute ground step to a cardinal neighbour (blocks).
    /// Missing centre or neighbour means the step is unknown.
    pub max_step: Option<u32>,
}

#[derive(Debug)]
pub struct HeightTile {
    bounds: Box3i,
    width: usize,
    cells: Vec<TerrainCell>,
}

impl HeightTile {
    /// Read the core plus one border. Budget counts columns, including all
    /// border reads, while output counts only the core (including unknowns).
    pub fn sample(
        origin: [i32; 2],
        size: [usize; 2],
        budget: Budget,
        mut read: impl FnMut([i32; 2]) -> Result<Option<Surface>, ToolError>,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<Self, ToolError> {
        let [width, depth] = size;
        if !size.into_iter().all(|n| (1..=MAX_SIDE).contains(&n)) {
            return Err(ToolError::InvalidParameter {
                message: "terrain dimensions must be 1..=512".into(),
            });
        }
        let [x, z] = origin;
        let min = [x, 0, z];
        let max = Box3i::single(min)
            .translate([width as i32 - 1, 0, depth as i32 - 1])?
            .max();
        let bounds = Box3i::new(min, max)?;
        let outer = bounds.expand([1, 0, 1])?;
        let count = outer.check_scan_budget(budget.max_scanned)?;
        if bounds.volume() > budget.max_output as u128 {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: bounds.volume(),
            });
        }
        let mut samples = Vec::with_capacity(count);
        for wz in outer.min()[2]..=outer.max()[2] {
            for wx in outer.min()[0]..=outer.max()[0] {
                if cancelled() {
                    return Err(ToolError::Cancelled {
                        scanned: samples.len(),
                    });
                }
                samples.push(read([wx, wz])?);
            }
        }
        let pitch = width + 2;
        let mut cells = Vec::with_capacity(width * depth);
        for dz in 1..=depth {
            if cancelled() {
                return Err(ToolError::Cancelled { scanned: count });
            }
            for dx in 1..=width {
                let i = dx + dz * pitch;
                let surface = samples[i];
                let max_step = surface.and_then(|s| {
                    [i - 1, i + 1, i - pitch, i + pitch]
                        .into_iter()
                        .try_fold(0, |step, j| {
                            Some(step.max(s.ground.abs_diff(samples[j]?.ground)))
                        })
                });
                cells.push(TerrainCell { surface, max_step });
            }
        }
        Ok(Self {
            bounds,
            width,
            cells,
        })
    }

    /// Core in exchange order: X varies fastest, then Z.
    pub fn cells(&self) -> &[TerrainCell] {
        &self.cells
    }

    /// Out-of-tile is distinct from an in-tile unknown cell.
    pub fn get(&self, [x, z]: [i32; 2]) -> Option<&TerrainCell> {
        if !self.bounds.contains([x, 0, z]) {
            return None;
        }
        let [x0, _, z0] = self.bounds.min();
        self.cells
            .get((x - x0) as usize + self.width * (z - z0) as usize)
    }

    /// Absolute XZ, grouped by the existing 16-block world pages.
    pub fn page_order(&self) -> impl Iterator<Item = ([i32; 2], &TerrainCell)> {
        self.bounds
            .iter_canonical()
            .map(|[x, _, z]| ([x, z], self.get([x, z]).expect("core bounds")))
    }
}

// A small deterministic example source, independent of any tile size.
// Integer lattice points are hashed using the same mixer as weighted brushes.
pub(crate) fn field(seed: u64, x: i32, z: i32, period: i32) -> f64 {
    let px = x.div_euclid(period);
    let pz = z.div_euclid(period);
    let fade = |n: i32| {
        let t = f64::from(n.rem_euclid(period)) / f64::from(period);
        t * t * (3.0 - 2.0 * t)
    };
    let point = |a: i32, b: i32| {
        let key = ((a as u32 as u64) << 32) | b as u32 as u64;
        (splitmix64(seed ^ key) >> 11) as f64 / (1u64 << 52) as f64 - 1.0
    };
    let row = |v| point(px, v) * (1.0 - fade(x)) + point(px + 1, v) * fade(x);
    row(pz) * (1.0 - fade(z)) + row(pz + 1) * fade(z)
}

/// Demonstration source in block units with a level river at Y=62.
/// Only world coordinates and the full 64-bit seed affect the result.
pub fn river_valley(seed: u64, [x, z]: [i32; 2]) -> Surface {
    let noise = |layer, period| field(splitmix64(seed ^ layer), x, z, period);
    let axis = field(splitmix64(seed), 0, z, 38) * 17.0 + field(seed, 0, z, 14) * 3.0;
    let width = 5.0 + field(splitmix64(seed ^ 1), 0, z, 22) * 1.6;
    let bank = (f64::from(x) - axis).abs() - width;
    let ground = if bank < 0.0 {
        61.0 + 0.75 * bank
    } else {
        let rise = (bank / 52.0).clamp(0.0, 1.0);
        let ridge = 1.0 - noise(2, 27).abs();
        let hills =
            11.0 + ridge * 16.0 + noise(3, 44) * 10.0 + noise(4, 11) * 5.0 + noise(5, 5) * 2.0;
        62.0 + rise * rise * (3.0 - 2.0 * rise) * hills.max(4.0) + (bank * 0.4).min(2.0)
    }
    .round() as i32;
    Surface {
        ground,
        water: (ground < 62).then_some(62),
    }
}
