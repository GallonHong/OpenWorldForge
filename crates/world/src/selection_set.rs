//! Compose a bounded ordered recipe without ever allocating the enclosing cuboid.
use crate::tools::{Box3i, Budget, Selection, ToolError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Replace,
    Add,
    Subtract,
}

#[derive(Debug, Clone, Copy)]
pub struct Area {
    pub bounds: Box3i,
    pub mode: Mode,
    pub non_air_only: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Resolved {
    pub cells: Selection,
    pub non_air: Selection,
    pub scanned: usize,
}

/// Each input box is charged even when entirely redundant. Every intermediate set
/// is bounded. Validate explicit air only after subtraction, so a hole never needs
/// a world read. A filtered box needs occupancy information at evaluation time.
pub fn resolve(
    recipe: &[Area],
    budget: Budget,
    occupied: impl Fn([i32; 3]) -> Option<bool>,
    cancelled: impl Fn() -> bool,
) -> Result<Resolved, ToolError> {
    if recipe.is_empty() || recipe.len() > 64 {
        return Err(ToolError::InvalidParameter {
            message: "expected 1..=64 areas".into(),
        });
    }
    let requested: u128 = recipe.iter().map(|area| area.bounds.volume()).sum();
    if requested > budget.max_scanned as u128 {
        return Err(ToolError::ScanBudgetExceeded {
            limit: budget.max_scanned,
            requested,
        });
    }
    let mut cells = Selection::empty();
    let mut scanned = 0;
    for area in recipe {
        if area.mode == Mode::Replace {
            cells = Selection::empty();
        }
        for at in area.bounds.iter_canonical() {
            if cancelled() {
                return Err(ToolError::Cancelled { scanned });
            }
            scanned += 1;
            if area.non_air_only && !occupied(at).ok_or(ToolError::UnknownBlock { at })? {
                continue;
            }
            match area.mode {
                Mode::Subtract => {
                    cells.remove(at);
                }
                Mode::Add | Mode::Replace => {
                    cells.insert_checked(at, budget.max_output)?;
                }
            }
        }
    }
    let mut non_air = Selection::empty();
    // This pass costs at most max_output, independent of the distance between pages.
    for at in cells.iter() {
        if cancelled() {
            return Err(ToolError::Cancelled { scanned });
        }
        if occupied(at).ok_or(ToolError::UnknownBlock { at })? {
            non_air.insert(at);
        }
    }
    Ok(Resolved {
        cells,
        non_air,
        scanned,
    })
}
