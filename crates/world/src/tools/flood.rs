//! Bounded, non-recursive 3D flood fill with cancellation and leak detection.

use std::collections::VecDeque;

use crate::block::BlockState;
use crate::tools::{
    BlockFilter, Box3i, Budget, Intent, IntentBatch, Selection, ToolError, build_batch,
};

/// Neighborhood connectivity used during flood fill traversal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Connectivity {
    /// 6 face-adjacent neighbors (`±X, ±Y, ±Z`).
    Face6,
    /// All 26 face-, edge-, and corner-adjacent neighbors.
    Full26,
}

/// Configuration for [`flood_fill`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FloodConfig {
    /// Allowed world bounding box (inclusive).
    pub bounds: Box3i,
    /// 6-way or 26-way connectivity.
    pub connectivity: Connectivity,
    /// Scan and output limits.
    pub budget: Budget,
    /// Filter selecting fillable voxels.
    pub filter: BlockFilter,
    /// If `true`, reaching any edge neighbor outside `bounds` aborts with [`ToolError::OutOfBounds`].
    pub stop_on_bounds_leak: bool,
}

const OFFSETS_6: [[i32; 3]; 6] = [
    [-1, 0, 0],
    [1, 0, 0],
    [0, -1, 0],
    [0, 1, 0],
    [0, 0, -1],
    [0, 0, 1],
];

pub(crate) fn for_each_neighbor(
    at: [i32; 3],
    conn: Connectivity,
    mut f: impl FnMut([i32; 3]) -> Result<(), ToolError>,
) -> Result<(), ToolError> {
    match conn {
        Connectivity::Face6 => {
            for o in OFFSETS_6 {
                let next = [
                    at[0]
                        .checked_add(o[0])
                        .ok_or(ToolError::CoordinateOverflow {
                            operation: "flood_fill",
                            at,
                        })?,
                    at[1]
                        .checked_add(o[1])
                        .ok_or(ToolError::CoordinateOverflow {
                            operation: "flood_fill",
                            at,
                        })?,
                    at[2]
                        .checked_add(o[2])
                        .ok_or(ToolError::CoordinateOverflow {
                            operation: "flood_fill",
                            at,
                        })?,
                ];
                f(next)?;
            }
        }
        Connectivity::Full26 => {
            for dx in -1..=1 {
                for dy in -1..=1 {
                    for dz in -1..=1 {
                        if dx == 0 && dy == 0 && dz == 0 {
                            continue;
                        }
                        let next = [
                            at[0].checked_add(dx).ok_or(ToolError::CoordinateOverflow {
                                operation: "flood_fill",
                                at,
                            })?,
                            at[1].checked_add(dy).ok_or(ToolError::CoordinateOverflow {
                                operation: "flood_fill",
                                at,
                            })?,
                            at[2].checked_add(dz).ok_or(ToolError::CoordinateOverflow {
                                operation: "flood_fill",
                                at,
                            })?,
                        ];
                        f(next)?;
                    }
                }
            }
        }
    }
    Ok(())
}

/// Performs an iterative BFS flood fill starting at `seed` and proposing `target`
/// for every connected voxel matching `config.filter`.
///
/// Never recurses and never returns partial intents on error. Distinguishes
/// [`ToolError::OutOfBounds`], [`ToolError::UnknownBlock`],
/// [`ToolError::ScanBudgetExceeded`], [`ToolError::OutputBudgetExceeded`], and
/// [`ToolError::Cancelled`].
pub fn flood_fill<F, C>(
    seed: [i32; 3],
    target: BlockState,
    config: &FloodConfig,
    mut read: F,
    mut is_cancelled: C,
) -> Result<IntentBatch, ToolError>
where
    F: FnMut([i32; 3]) -> Option<BlockState>,
    C: FnMut() -> bool,
{
    if !config.bounds.contains(seed) {
        return Err(ToolError::OutOfBounds {
            at: seed,
            bounds: config.bounds,
        });
    }

    let mut visited = Selection::empty();
    let mut queue = VecDeque::new();
    visited.insert(seed);
    queue.push_back(seed);

    let mut intents = Vec::new();
    let mut scanned = 0usize;
    let mut matched = 0usize;
    let mut unchanged = 0usize;

    while let Some(at) = queue.pop_front() {
        if is_cancelled() {
            return Err(ToolError::Cancelled { scanned });
        }
        scanned += 1;
        if scanned > config.budget.max_scanned {
            return Err(ToolError::ScanBudgetExceeded {
                limit: config.budget.max_scanned,
                requested: scanned as u128,
            });
        }

        let Some(current) = read(at) else {
            return Err(ToolError::UnknownBlock { at });
        };
        if !config.filter.matches(&current) {
            continue;
        }

        matched += 1;
        if current == target {
            unchanged += 1;
        } else {
            if intents.len() >= config.budget.max_output {
                return Err(ToolError::OutputBudgetExceeded {
                    limit: config.budget.max_output,
                    requested: (intents.len() as u128) + 1,
                });
            }
            intents.push(Intent {
                at,
                state: target.clone(),
            });
        }

        for_each_neighbor(at, config.connectivity, |next| {
            if !config.bounds.contains(next) {
                if config.stop_on_bounds_leak {
                    return Err(ToolError::OutOfBounds {
                        at: next,
                        bounds: config.bounds,
                    });
                }
                return Ok(());
            }
            if visited.insert(next) {
                queue.push_back(next);
            }
            Ok(())
        })?;
    }

    Ok(build_batch(
        intents,
        scanned,
        matched,
        unchanged,
        Vec::new(),
    ))
}
