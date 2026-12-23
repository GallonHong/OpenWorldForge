//! Combine overlapping partition proposals without changing the working copy.
//! A revision pair belongs to a single host-bound engineering session.
use crate::{
    block::BlockState,
    tools::{Budget, Intent, IntentBatch, ToolError, build_batch},
};
use std::collections::{BTreeMap, btree_map::Entry};
type Point = [i32; 3];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Revision {
    pub project: u32,
    pub dependencies: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proposal {
    pub owner: String,
    pub at: Point,
    pub before: BlockState,
    pub after: BlockState,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Partition {
    pub revision: Revision,
    pub changes: Vec<Proposal>,
}
pub struct CurrentCell {
    pub state: BlockState,
    pub protected: bool,
}
#[derive(Debug, PartialEq, Eq)]
pub enum Conflict {
    Stale,
    InvalidOwner(Point),
    DifferentOwners(Point),
    DifferentValues(Point),
    Protected(Point),
    ManualEdit(Point),
    Tools(ToolError),
}
#[derive(Debug, PartialEq, Eq)]
pub struct DistrictPreview {
    pub revision: Revision,
    pub batch: IntentBatch,
    pub owners: BTreeMap<Point, String>,
}
/// Budget counts every input, including overlaps. Reads and writes are unique.
/// Output and ownership must be accepted together after rechecking the revision.
pub fn preview(
    revision: Revision,
    parts: &[Partition],
    budget: Budget,
    mut read: impl FnMut(Point) -> Option<CurrentCell>,
    mut cancelled: impl FnMut() -> bool,
) -> Result<DistrictPreview, Conflict> {
    let mut unique = BTreeMap::new();
    let mut scanned = 0;
    for part in parts {
        if part.revision != revision {
            return Err(Conflict::Stale);
        }
        if cancelled() {
            return Err(Conflict::Tools(ToolError::Cancelled { scanned }));
        }
        for change in &part.changes {
            if scanned >= budget.max_scanned {
                return Err(Conflict::Tools(ToolError::ScanBudgetExceeded {
                    limit: budget.max_scanned,
                    requested: scanned as u128 + 1,
                }));
            }
            if cancelled() {
                return Err(Conflict::Tools(ToolError::Cancelled { scanned }));
            }
            scanned += 1;
            let at = change.at;
            if change.owner.trim().is_empty() {
                return Err(Conflict::InvalidOwner(at));
            }
            match unique.entry(at) {
                Entry::Vacant(v) => {
                    v.insert(change);
                }
                Entry::Occupied(o) => {
                    if o.get().owner != change.owner {
                        return Err(Conflict::DifferentOwners(at));
                    }
                    if *o.get() != change {
                        return Err(Conflict::DifferentValues(at));
                    }
                }
            }
        }
    }
    let mut owners = BTreeMap::new();
    let mut intents = Vec::new();
    let count = unique.len();
    for (at, change) in unique {
        if cancelled() {
            return Err(Conflict::Tools(ToolError::Cancelled { scanned }));
        }
        let cell = read(at).ok_or(Conflict::Tools(ToolError::UnknownBlock { at }))?;
        if cell.protected {
            return Err(Conflict::Protected(at));
        }
        if cell.state != change.before {
            return Err(Conflict::ManualEdit(at));
        }
        if cell.state == change.after {
            continue;
        }
        if intents.len() >= budget.max_output {
            return Err(Conflict::Tools(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: intents.len() as u128 + 1,
            }));
        }
        owners.insert(at, change.owner.clone());
        intents.push(Intent {
            at,
            state: change.after.clone(),
        });
    }
    let unchanged = count - intents.len();
    Ok(DistrictPreview {
        revision,
        batch: build_batch(intents, scanned, count, unchanged, vec![]),
        owners,
    })
}
