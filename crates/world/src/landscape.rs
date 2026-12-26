//! Read-only planning preview. Geography is sampled in absolute XZ, including
//! a one-column apron for slopes, lake edges and tree spacing.
use crate::{
    materials::Detail,
    terrain::{HeightTile, Surface, field},
    tools::{Budget, ToolError, ops::splitmix64},
};

pub const MAX_SIDE: usize = 128;
pub const MAX_LAYERS: usize = 12;

/// Stable world-space draw for a one-cell-wide strip of water-edge plants.
/// The caller verifies the final shoreline and substrate before placement.
pub fn reed_density(seed: u32, [x, z]: [i32; 2], density: u8) -> bool {
    let key = (u64::from(x as u32) << 32) | u64::from(z as u32);
    splitmix64(splitmix64(u64::from(seed) ^ 0x72656564) ^ key) % 100 < u64::from(density)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LandscapeKind {
    Mountain {
        height: u8,
    },
    Lake {
        level: i32,
        depth: u8,
    },
    Forest {
        density: u8,
    },
    Reserve,
    /// Planning constraint only. Roads do not flatten terrain or lay paving.
    Road,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LandscapeLayer {
    pub kind: LandscapeKind,
    pub seed: u64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LandscapeSample {
    pub inside: bool,
    pub weight: f64,
    /// Inward distance from the effective boundary in blocks.
    pub distance: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LandscapeColumn {
    pub surface: Option<Surface>,
    pub tree: bool,
    pub reserved: bool,
    /// Conflicting lake levels, or a lake edge with a low or unknown neighbour.
    /// This is a local warning, not a simulation of fluid propagation.
    pub leak: bool,
    pub protected: bool,
    pub road: bool,
    pub forest: bool,
    /// Maximum final ground step, including the one-column apron.
    pub step: Option<u32>,
    /// Optional ground-only override selected from the registered material graph.
    pub material: Option<&'static str>,
    /// Optional attachment to the painted surface, subject to canopy clearance.
    pub detail: Option<Detail>,
}

#[derive(Clone, Copy, Default)]
struct Plan {
    column: LandscapeColumn,
    lake: Option<i32>,
    // Rank first, then thin by density so lowering density never moves a tree.
    tree_candidate: Option<(u64, bool)>,
}

fn invalid(message: &str) -> ToolError {
    ToolError::InvalidParameter {
        message: message.into(),
    }
}

fn validate(size: [usize; 2], layers: &[LandscapeLayer]) -> Result<(), ToolError> {
    if !size.into_iter().all(|n| (1..=MAX_SIDE).contains(&n)) || layers.len() > MAX_LAYERS {
        return Err(invalid(
            "landscape requires a 1..=128 window and at most 12 layers",
        ));
    }
    for layer in layers {
        match layer.kind {
            LandscapeKind::Mountain { height: 1..=80 }
            | LandscapeKind::Lake {
                level: 40..=120,
                depth: 1..=32,
            }
            | LandscapeKind::Forest { density: 0..=100 }
            | LandscapeKind::Reserve
            | LandscapeKind::Road => {}
            _ => return Err(invalid("landscape layer parameter outside range")),
        }
    }
    Ok(())
}

fn plan(
    at: [i32; 2],
    (surface, protected): (Option<Surface>, bool),
    layers: &[LandscapeLayer],
    sample: &mut impl FnMut(usize, [i32; 2]) -> LandscapeSample,
) -> Result<Plan, ToolError> {
    let mut result = Plan {
        column: LandscapeColumn {
            surface,
            protected,
            ..Default::default()
        },
        ..Default::default()
    };
    let Some(base) = surface.filter(|_| !protected) else {
        return Ok(result);
    };
    let [x, z] = at;
    let mut rise = 0.0;
    let mut bank_weight: f64 = 0.0;
    let mut excavation: f64 = 0.0;
    for (index, layer) in layers.iter().enumerate() {
        let LandscapeSample {
            inside,
            weight,
            distance,
        } = sample(index, at);
        if !inside {
            continue;
        }
        if !(0.0..=1.0).contains(&weight) || !distance.is_finite() || distance < 0.0 {
            return Err(invalid("invalid landscape mask weight or distance"));
        }
        let seed = splitmix64(layer.seed);
        match layer.kind {
            LandscapeKind::Mountain { height } => {
                let ridge = 1.0 - field(seed, x, z, 19).abs();
                let detail = field(splitmix64(seed), x, z, 7);
                rise += f64::from(height) * weight * (0.48 + 0.44 * ridge + 0.08 * detail);
            }
            LandscapeKind::Lake { level, depth } => {
                // Same-level masks share the strongest bank influence and
                // deepest bed. Resolve the cut once the mountain height is known.
                if result.lake.is_some_and(|other| level != other) {
                    result.column.leak = true;
                }
                result.lake = Some(level);
                bank_weight = bank_weight.max(weight);
                let shore = (distance / 6.0).min(1.0) * weight;
                excavation = excavation.max(f64::from(depth - 1) * shore);
            }
            LandscapeKind::Forest { density } if density > 0 && weight > 0.0 => {
                result.column.forest = true;
                let key = (u64::from(x as u32) << 32) | u64::from(z as u32);
                let rank = splitmix64(seed ^ key);
                let draw = (splitmix64(rank) >> 11) as f64 / (1u64 << 53) as f64;
                let keep = draw * 100.0 < f64::from(density) * weight;
                result.tree_candidate = Some(
                    result
                        .tree_candidate
                        .map_or((rank, keep), |(old, kept)| (rank.max(old), keep || kept)),
                );
            }
            LandscapeKind::Forest { .. } => {}
            LandscapeKind::Reserve => result.column.reserved = true,
            LandscapeKind::Road => result.column.road = true,
        }
    }
    // Finalize in dependency order even if the UI lists a forest before a lake.
    let ground = base
        .ground()
        .checked_add(rise.round() as i32)
        .ok_or_else(|| invalid("landscape ground outside i32"))?;
    if result.column.leak {
        // Two incompatible water planes. Keep the pre-lake ground for review.
        result.lake = None;
    }
    let mut bed = ground;
    if let Some(level) = result.lake {
        // Feather the entire cut, not just the depth below the water line.
        // The outer bank stays dry until its rounded top falls below the plane.
        // Low banks keep their original leak paths: excavation can never fill.
        bed = if ground > level && bank_weight < 1.0 {
            let drop = f64::from(ground - level + 1) * bank_weight + excavation;
            ground - drop.round() as i32
        } else {
            ground.min(level - 1 - excavation.round() as i32)
        };
        if bed >= level {
            result.lake = None;
        }
    }
    let water = result.lake.or_else(|| base.water().filter(|&y| y > bed));
    let final_surface = Surface::new(bed, water)?;
    if final_surface.water().is_some() || result.column.leak {
        result.tree_candidate = None;
    }
    result.column.surface = Some(final_surface);
    Ok(result)
}

/// Read each base column once, including one extra row/column on every side.
/// The bool returned by `read` means protected. Unknown and protected columns
/// pass through unchanged. Only the core is emitted, X fastest, then Z.
pub fn evaluate(
    origin: [i32; 2],
    size: [usize; 2],
    layers: &[LandscapeLayer],
    mut read: impl FnMut([i32; 2]) -> Result<(Option<Surface>, bool), ToolError>,
    mut sample: impl FnMut(usize, [i32; 2]) -> LandscapeSample,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Vec<LandscapeColumn>, ToolError> {
    validate(size, layers)?;
    let [width, depth] = size;
    let pitch = width + 2;
    let mut plans = vec![Plan::default(); pitch * (depth + 2)];
    let tile = HeightTile::sample(
        origin,
        size,
        Budget::new(plans.len(), width * depth),
        |at| {
            let p = plan(at, read(at)?, layers, &mut sample)?;
            let x = (at[0] - origin[0] + 1) as usize;
            let z = (at[1] - origin[1] + 1) as usize;
            plans[x + z * pitch] = p;
            Ok(p.column.surface)
        },
        &mut cancelled,
    )?;
    let mut columns = Vec::with_capacity(width * depth);
    for (n, cell) in tile.cells().iter().enumerate() {
        if n % width == 0 && cancelled() {
            return Err(ToolError::Cancelled {
                scanned: plans.len(),
            });
        }
        let i = n % width + 1 + (n / width + 1) * pitch;
        let Plan {
            mut column,
            lake,
            tree_candidate,
        } = plans[i];
        column.step = cell.max_step;
        if let Some(level) = lake {
            column.leak = [i - 1, i + 1, i - pitch, i + pitch].into_iter().any(|j| {
                let neighbour = plans[j];
                neighbour.lake != Some(level)
                    && neighbour.column.surface.is_none_or(|s| s.ground() < level)
            });
        }
        if let Some((rank, true)) = tree_candidate {
            // One stable winner per local neighbourhood, even across tile seams.
            // Reserve masks only hide winners without relocating nearby trees.
            column.tree = !column.reserved
                && !column.road
                && cell.max_step.is_some_and(|step| step <= 1)
                && [i - pitch, i, i + pitch].into_iter().all(|row| {
                    (row - 1..=row + 1).all(|j| {
                        plans[j]
                            .tree_candidate
                            .is_none_or(|(other, _)| (rank, i) >= (other, j))
                    })
                });
        }
        columns.push(column);
    }
    Ok(columns)
}
