//! Block filters, batch intent operations, and deterministic weighted brushes.

use std::collections::BTreeMap;

use crate::block::{BlockState, PropertyValue};
use crate::tools::{Budget, Intent, IntentBatch, Selection, ToolError, build_batch};

/// Predicate evaluated against a known [`BlockState`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlockFilter {
    /// Matches every known block state (including explicit air).
    Any,
    /// Matches only `minecraft:air`.
    Air,
    /// Matches every known block state other than `minecraft:air`.
    NonAir,
    /// Matches by full namespaced block ID, ignoring properties.
    Id(String),
    /// Matches an exact [`BlockState`] (ID + typed properties).
    Exact(BlockState),
    /// Matches any state containing all specified typed key/value pairs.
    Properties(BTreeMap<String, PropertyValue>),
    /// Matches if every sub-filter matches.
    And(Vec<BlockFilter>),
    /// Matches if at least one sub-filter matches.
    Or(Vec<BlockFilter>),
    /// Inverts a sub-filter.
    Not(Box<BlockFilter>),
}

impl BlockFilter {
    /// Evaluates this filter against a known `state`.
    pub fn matches(&self, state: &BlockState) -> bool {
        match self {
            Self::Any => true,
            Self::Air => state.is_air(),
            Self::NonAir => !state.is_air(),
            Self::Id(id) => state.id() == id,
            Self::Exact(expected) => state == expected,
            Self::Properties(required) => {
                required.iter().all(|(k, v)| state.property(k) == Some(v))
            }
            Self::And(filters) => filters.iter().all(|f| f.matches(state)),
            Self::Or(filters) => filters.iter().any(|f| f.matches(state)),
            Self::Not(inner) => !inner.matches(state),
        }
    }
}

/// A single weighted entry inside a [`WeightedPalette`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WeightedEntry {
    pub state: BlockState,
    pub weight: u32,
}

/// Canonical, deterministic weighted palette driven purely by coordinate and seed.
///
/// Entries are sorted by [`BlockState`] on construction so identical multisets
/// supplied in different orders yield identical pick results.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WeightedPalette {
    entries: Vec<WeightedEntry>,
    cumulative: Vec<u64>,
    total_weight: u64,
}

pub(crate) fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

impl WeightedPalette {
    /// Strictly constructs a weighted palette, rejecting empty inputs, zero
    /// weights, and `u64` total weight overflow.
    pub fn new(mut entries: Vec<WeightedEntry>) -> Result<Self, ToolError> {
        if entries.is_empty() {
            return Err(ToolError::InvalidParameter {
                message: String::from("weighted palette must not be empty"),
            });
        }
        entries.sort_by(|a, b| a.state.cmp(&b.state).then_with(|| a.weight.cmp(&b.weight)));

        let mut total = 0u64;
        let mut cumulative = Vec::with_capacity(entries.len());
        for entry in &entries {
            if entry.weight == 0 {
                return Err(ToolError::InvalidParameter {
                    message: format!("weight for state '{}' must be > 0", entry.state),
                });
            }
            total = total.checked_add(u64::from(entry.weight)).ok_or_else(|| {
                ToolError::InvalidParameter {
                    message: String::from("weighted palette total weight overflowed u64"),
                }
            })?;
            cumulative.push(total);
        }

        Ok(Self {
            entries,
            cumulative,
            total_weight: total,
        })
    }

    /// Deterministically picks a state for world coordinate `at` and `seed`.
    pub fn pick(&self, at: [i32; 3], seed: u64) -> &BlockState {
        let mut h = splitmix64(seed);
        h = splitmix64(h ^ (at[0] as u32 as u64));
        h = splitmix64(h ^ ((at[1] as u32 as u64).rotate_left(21)));
        h = splitmix64(h ^ ((at[2] as u32 as u64).rotate_left(42)));
        let ticket = h % self.total_weight;
        let idx = self.cumulative.partition_point(|&cum| cum <= ticket);
        &self.entries[idx].state
    }

    /// Returns the total positive weight across all entries.
    pub const fn total_weight(&self) -> u64 {
        self.total_weight
    }
}

/// High-level batch editing operation evaluated over a [`Selection`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BatchOp {
    /// Sets every selected known voxel to the given state.
    Set(BlockState),
    /// Fills only explicit air (`minecraft:air`) voxels with the given state.
    FillAirOnly(BlockState),
    /// Replaces voxels matching `filter` with `target`.
    Replace {
        filter: BlockFilter,
        target: BlockState,
    },
    /// Updates the specified properties on matching voxels while preserving all other properties.
    UpdateProperties {
        filter: BlockFilter,
        updates: BTreeMap<String, PropertyValue>,
    },
    /// Replaces matching voxels using a deterministic coordinate-hashed weighted palette.
    Brush {
        filter: BlockFilter,
        palette: WeightedPalette,
        seed: u64,
    },
}

/// Applies `op` over `selection` using a read-only world callback.
///
/// Rejects unknown voxels (`None`), enforces `budget`, suppresses no-op intents
/// where target equals the current state, and returns a canonically ordered
/// [`IntentBatch`].
pub fn apply_operation<F>(
    selection: &Selection,
    op: &BatchOp,
    budget: Budget,
    read: F,
) -> Result<IntentBatch, ToolError>
where
    F: FnMut([i32; 3]) -> Option<BlockState>,
{
    apply_operation_cancellable(selection, op, budget, read, || false)
}

/// Cancel before the next read. No partial batch escapes on cancellation.
pub fn apply_operation_cancellable<F>(
    selection: &Selection,
    op: &BatchOp,
    budget: Budget,
    mut read: F,
    mut is_cancelled: impl FnMut() -> bool,
) -> Result<IntentBatch, ToolError>
where
    F: FnMut([i32; 3]) -> Option<BlockState>,
{
    if selection.len() > budget.max_scanned {
        return Err(ToolError::ScanBudgetExceeded {
            limit: budget.max_scanned,
            requested: selection.len() as u128,
        });
    }

    let mut intents = Vec::new();
    let mut scanned = 0usize;
    let mut matched = 0usize;
    let mut unchanged = 0usize;

    for at in selection.iter() {
        if is_cancelled() {
            return Err(ToolError::Cancelled { scanned });
        }
        scanned += 1;
        let Some(current) = read(at) else {
            return Err(ToolError::UnknownBlock { at });
        };

        let candidate = match op {
            BatchOp::Set(target) => Some(target.clone()),
            BatchOp::FillAirOnly(target) => current.is_air().then(|| target.clone()),
            BatchOp::Replace { filter, target } => filter.matches(&current).then(|| target.clone()),
            BatchOp::UpdateProperties { filter, updates } => {
                if !filter.matches(&current) {
                    None
                } else {
                    let mut next = current.clone();
                    for (k, v) in updates {
                        next.set_property(k.clone(), v.clone()).map_err(|e| {
                            ToolError::InvalidParameter {
                                message: e.to_string(),
                            }
                        })?;
                    }
                    Some(next)
                }
            }
            BatchOp::Brush {
                filter,
                palette,
                seed,
            } => filter
                .matches(&current)
                .then(|| palette.pick(at, *seed).clone()),
        };

        let Some(target) = candidate else {
            continue;
        };
        matched += 1;

        if target == current {
            unchanged += 1;
            continue;
        }
        if intents.len() >= budget.max_output {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: (intents.len() as u128) + 1,
            });
        }
        intents.push(Intent { at, state: target });
    }

    Ok(build_batch(
        intents,
        scanned,
        matched,
        unchanged,
        Vec::new(),
    ))
}
