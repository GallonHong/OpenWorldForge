//! Irregular clipboard copy/paste and snapshot-based overlap-safe moves.

use std::collections::BTreeMap;

use crate::block::BlockState;
use crate::tools::{
    Box3i, Budget, Intent, IntentBatch, Selection, ToolError, build_batch, transform_block_state,
};

/// Clockwise rotation around the +Y axis (when looking down from +Y toward -Y).
///
/// Mapping: `north -> east -> south -> west -> north`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum RotationY {
    #[default]
    Deg0,
    Deg90,
    Deg180,
    Deg270,
}

impl RotationY {
    /// Returns the inverse rotation (`Deg90 <-> Deg270`, `Deg0`/`Deg180` self-inverse).
    pub const fn inverse(self) -> Self {
        match self {
            Self::Deg0 => Self::Deg0,
            Self::Deg90 => Self::Deg270,
            Self::Deg180 => Self::Deg180,
            Self::Deg270 => Self::Deg90,
        }
    }

    /// Composes two Y-axis rotations.
    pub const fn compose(self, other: Self) -> Self {
        let a = self as u8;
        let b = other as u8;
        match (a + b) % 4 {
            0 => Self::Deg0,
            1 => Self::Deg90,
            2 => Self::Deg180,
            _ => Self::Deg270,
        }
    }

    /// Rotates a relative integer vector around +Y using checked arithmetic.
    pub fn apply(self, v: [i32; 3]) -> Result<[i32; 3], ToolError> {
        let neg = |n: i32| {
            n.checked_neg().ok_or(ToolError::CoordinateOverflow {
                operation: "RotationY::apply",
                at: v,
            })
        };
        match self {
            Self::Deg0 => Ok(v),
            Self::Deg90 => Ok([neg(v[2])?, v[1], v[0]]),
            Self::Deg180 => Ok([neg(v[0])?, v[1], neg(v[2])?]),
            Self::Deg270 => Ok([v[2], v[1], neg(v[0])?]),
        }
    }
}

/// Mirror reflection across the X or Z axis.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum Mirror {
    #[default]
    None,
    /// Mirrors across the YZ plane (`x -> -x`).
    X,
    /// Mirrors across the XY plane (`z -> -z`).
    Z,
}

impl Mirror {
    /// Reflects a relative integer vector using checked arithmetic.
    pub fn apply(self, v: [i32; 3]) -> Result<[i32; 3], ToolError> {
        match self {
            Self::None => Ok(v),
            Self::X => Ok([
                v[0].checked_neg().ok_or(ToolError::CoordinateOverflow {
                    operation: "Mirror::X",
                    at: v,
                })?,
                v[1],
                v[2],
            ]),
            Self::Z => Ok([
                v[0],
                v[1],
                v[2].checked_neg().ok_or(ToolError::CoordinateOverflow {
                    operation: "Mirror::Z",
                    at: v,
                })?,
            ]),
        }
    }
}

/// Linear coordinate transform: apply `mirror`, then `rotation`, then `offset`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Transform {
    pub rotation: RotationY,
    pub mirror: Mirror,
    pub offset: [i32; 3],
}

impl Transform {
    /// Creates an identity transform.
    pub const fn identity() -> Self {
        Self {
            rotation: RotationY::Deg0,
            mirror: Mirror::None,
            offset: [0, 0, 0],
        }
    }

    /// Applies `mirror`, then `rotation` to a relative offset vector.
    pub fn apply_relative(self, rel: [i32; 3]) -> Result<[i32; 3], ToolError> {
        let mirrored = self.mirror.apply(rel)?;
        self.rotation.apply(mirrored)
    }

    /// Applies the exact inverse linear part (`rotation.inverse()`, then `mirror`).
    pub fn apply_inverse_relative(self, rel: [i32; 3]) -> Result<[i32; 3], ToolError> {
        let unrotated = self.rotation.inverse().apply(rel)?;
        self.mirror.apply(unrotated)
    }

    /// Applies the full transform (`apply_relative(rel) + offset`) to a relative vector.
    pub fn apply_to_world(self, anchor: [i32; 3], rel: [i32; 3]) -> Result<[i32; 3], ToolError> {
        let transformed = self.apply_relative(rel)?;
        let mut out = [0i32; 3];
        for axis in 0..3 {
            out[axis] = anchor[axis]
                .checked_add(transformed[axis])
                .and_then(|v| v.checked_add(self.offset[axis]))
                .ok_or(ToolError::CoordinateOverflow {
                    operation: "Transform::apply_to_world",
                    at: anchor,
                })?;
        }
        Ok(out)
    }
}

/// A single copied block relative to the clipboard anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipboardEntry {
    pub offset: [i32; 3],
    pub state: BlockState,
}

/// Immutable snapshot of an irregular selection relative to an anchor.
///
/// Explicit `BlockState::air()` entries are preserved; unselected holes are omitted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Clipboard {
    pub entries: Vec<ClipboardEntry>,
}

/// Options controlling clipboard paste and move operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasteOptions {
    /// If `false`, explicit air entries in the clipboard are skipped.
    pub include_air: bool,
    /// If `true`, entries only overwrite destination cells that are currently explicit air.
    pub only_into_air: bool,
    /// Rotation, mirror, and additional translation applied on paste.
    pub transform: Transform,
    /// Optional closed bounding box; any destination outside aborts the whole batch.
    pub bounds: Option<Box3i>,
}

impl Default for PasteOptions {
    fn default() -> Self {
        Self {
            include_air: true,
            only_into_air: false,
            transform: Transform::identity(),
            bounds: None,
        }
    }
}

impl Clipboard {
    /// Copies every voxel in `selection` relative to `anchor` using a read-only callback.
    ///
    /// Preserves explicit air, omits unselected holes, and rejects `None` (`UnknownBlock`).
    pub fn copy<F>(
        selection: &Selection,
        anchor: [i32; 3],
        budget: Budget,
        mut read: F,
    ) -> Result<Self, ToolError>
    where
        F: FnMut([i32; 3]) -> Option<BlockState>,
    {
        if selection.len() > budget.max_scanned {
            return Err(ToolError::ScanBudgetExceeded {
                limit: budget.max_scanned,
                requested: selection.len() as u128,
            });
        }
        if selection.len() > budget.max_output {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: selection.len() as u128,
            });
        }

        let mut entries = Vec::with_capacity(selection.len());
        for at in selection.iter() {
            let Some(state) = read(at) else {
                return Err(ToolError::UnknownBlock { at });
            };
            let offset = [
                at[0]
                    .checked_sub(anchor[0])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Clipboard::copy",
                        at,
                    })?,
                at[1]
                    .checked_sub(anchor[1])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Clipboard::copy",
                        at,
                    })?,
                at[2]
                    .checked_sub(anchor[2])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Clipboard::copy",
                        at,
                    })?,
            ];
            entries.push(ClipboardEntry { offset, state });
        }

        Ok(Self { entries })
    }

    /// Generates candidate intents for pasting this clipboard at `target_anchor`.
    pub fn paste<F>(
        &self,
        target_anchor: [i32; 3],
        options: PasteOptions,
        budget: Budget,
        mut read: F,
    ) -> Result<IntentBatch, ToolError>
    where
        F: FnMut([i32; 3]) -> Option<BlockState>,
    {
        if self.entries.len() > budget.max_scanned {
            return Err(ToolError::ScanBudgetExceeded {
                limit: budget.max_scanned,
                requested: self.entries.len() as u128,
            });
        }

        let mut intents = Vec::new();
        let mut warnings = Vec::new();
        let mut scanned = 0usize;
        let mut matched = 0usize;
        let mut unchanged = 0usize;

        for entry in &self.entries {
            if !options.include_air && entry.state.is_air() {
                continue;
            }
            scanned += 1;
            let dst = options
                .transform
                .apply_to_world(target_anchor, entry.offset)?;
            if let Some(bounds) = options.bounds
                && !bounds.contains(dst)
            {
                return Err(ToolError::OutOfBounds { at: dst, bounds });
            }
            let Some(current) = read(dst) else {
                return Err(ToolError::UnknownBlock { at: dst });
            };
            if options.only_into_air && !current.is_air() {
                continue;
            }

            let (transformed_state, mut entry_warnings) = transform_block_state(
                &entry.state,
                options.transform.rotation,
                options.transform.mirror,
                dst,
            );
            warnings.append(&mut entry_warnings);

            matched += 1;
            if current == transformed_state {
                unchanged += 1;
                continue;
            }
            if intents.len() >= budget.max_output {
                return Err(ToolError::OutputBudgetExceeded {
                    limit: budget.max_output,
                    requested: (intents.len() as u128) + 1,
                });
            }
            intents.push(Intent {
                at: dst,
                state: transformed_state,
            });
        }

        Ok(build_batch(intents, scanned, matched, unchanged, warnings))
    }
}

/// Snapshot-based overlap-safe move of `selection` from `anchor` to `target_anchor`.
///
/// Snapshots the source region first, schedules vacated source coordinates as
/// `BlockState::air()`, then overlays transformed destination states so every
/// overlapping coordinate emits at most **one** final intent. Out-of-bounds or
/// unknown coordinates reject the entire batch.
pub fn move_selection<F>(
    selection: &Selection,
    anchor: [i32; 3],
    target_anchor: [i32; 3],
    options: PasteOptions,
    budget: Budget,
    mut read: F,
) -> Result<IntentBatch, ToolError>
where
    F: FnMut([i32; 3]) -> Option<BlockState>,
{
    let clipboard = Clipboard::copy(selection, anchor, budget, &mut read)?;
    let air = BlockState::air();

    let mut target_states: BTreeMap<[i32; 3], BlockState> = BTreeMap::new();
    let mut original_states: BTreeMap<[i32; 3], BlockState> = BTreeMap::new();

    // 1. Mark all source cells to be cleared to air (recording originals from snapshot).
    for (at, entry) in selection.iter().zip(clipboard.entries.iter()) {
        original_states.insert(at, entry.state.clone());
        target_states.insert(at, air.clone());
    }

    // 2. Overlay transformed destination states.
    let mut warnings = Vec::new();
    let mut scanned = clipboard.entries.len();
    for entry in &clipboard.entries {
        if !options.include_air && entry.state.is_air() {
            continue;
        }
        let dst = options
            .transform
            .apply_to_world(target_anchor, entry.offset)?;
        if let Some(bounds) = options.bounds
            && !bounds.contains(dst)
        {
            return Err(ToolError::OutOfBounds { at: dst, bounds });
        }
        let current = if let Some(existing) = original_states.get(&dst) {
            existing.clone()
        } else {
            scanned += 1;
            if scanned > budget.max_scanned {
                return Err(ToolError::ScanBudgetExceeded {
                    limit: budget.max_scanned,
                    requested: scanned as u128,
                });
            }
            let Some(loaded) = read(dst) else {
                return Err(ToolError::UnknownBlock { at: dst });
            };
            original_states.insert(dst, loaded.clone());
            loaded
        };
        if options.only_into_air && !current.is_air() {
            continue;
        }
        let (transformed_state, mut entry_warnings) = transform_block_state(
            &entry.state,
            options.transform.rotation,
            options.transform.mirror,
            dst,
        );
        warnings.append(&mut entry_warnings);
        target_states.insert(dst, transformed_state);
    }

    let mut intents = Vec::new();
    let mut matched = 0usize;
    let mut unchanged = 0usize;
    for (at, next_state) in target_states {
        matched += 1;
        let orig = original_states
            .get(&at)
            .expect("all target coordinates have recorded originals");
        if *orig == next_state {
            unchanged += 1;
            continue;
        }
        if intents.len() >= budget.max_output {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: (intents.len() as u128) + 1,
            });
        }
        intents.push(Intent {
            at,
            state: next_state,
        });
    }

    Ok(build_batch(intents, scanned, matched, unchanged, warnings))
}
