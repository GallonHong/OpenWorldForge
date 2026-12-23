//! Immutable library references and three-way updates for a fixed footprint.
//! This planner never mutates the editor. The host must recheck its revision,
//! selection and protected cells before accepting the metadata and patch together.
use crate::{
    block::BlockState,
    tools::{Budget, Intent, IntentBatch, ToolError, build_batch},
};
use std::collections::BTreeMap;
type Point = [i32; 3];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetRef {
    pub asset_id: String,
    pub version: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartCell {
    pub part_id: String,
    pub state: BlockState,
}
/// Absolute cells after the normal placement transform. Untracked terrain is never owned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Instance {
    pub instance_id: String,
    pub source: AssetRef,
    pub baseline: BTreeMap<Point, PartCell>,
}
#[derive(Debug)]
pub struct Upgrade {
    pub next: Instance,
    pub changes: IntentBatch,
    pub preserved: Vec<Point>,
}
#[derive(Debug, PartialEq, Eq)]
pub enum UpgradeError {
    InvalidReference,
    FootprintChanged,
    PartChanged(Point),
    Diverged(Point),
    Tools(ToolError),
}

/// Compare the pinned result, the current world and the selected version.
/// Identical manual and upstream edits converge. When a lock or an override
/// wins we retain the previous baseline so a later update can still see it.
pub fn plan_upgrade(
    instance: &Instance,
    target: &AssetRef,
    replacement: &BTreeMap<Point, PartCell>,
    budget: Budget,
    mut read: impl FnMut(Point) -> Option<BlockState>,
    mut locked: impl FnMut(Point) -> bool,
) -> Result<Upgrade, UpgradeError> {
    let id = &target.asset_id;
    if instance.instance_id.trim().is_empty()
        || !(1..=128).contains(&id.len())
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        || id != &instance.source.asset_id
        || instance.source.version == 0
        || target.version <= instance.source.version
        || target.version > 9_007_199_254_740_991
    {
        return Err(UpgradeError::InvalidReference);
    }
    let n = instance.baseline.len();
    if n == 0 || n != replacement.len() {
        return Err(UpgradeError::FootprintChanged);
    }
    if n > budget.max_scanned {
        return Err(UpgradeError::Tools(ToolError::ScanBudgetExceeded {
            limit: budget.max_scanned,
            requested: n as u128,
        }));
    }
    let mut intents = Vec::new();
    let mut preserved = Vec::new();
    let mut next = instance.clone();
    next.source = target.clone();
    for (&at, old) in &instance.baseline {
        let new = replacement.get(&at).ok_or(UpgradeError::FootprintChanged)?;
        if old.part_id.trim().is_empty() || old.part_id != new.part_id {
            return Err(UpgradeError::PartChanged(at));
        }
        let current = read(at).ok_or(UpgradeError::Tools(ToolError::UnknownBlock { at }))?;
        if locked(at) {
            preserved.push(at);
            continue;
        }
        if current != old.state && current != new.state {
            if old.state != new.state {
                return Err(UpgradeError::Diverged(at));
            }
            preserved.push(at);
            continue;
        }
        if current != new.state {
            if intents.len() >= budget.max_output {
                return Err(UpgradeError::Tools(ToolError::OutputBudgetExceeded {
                    limit: budget.max_output,
                    requested: intents.len() as u128 + 1,
                }));
            }
            intents.push(Intent {
                at,
                state: new.state.clone(),
            });
        }
        next.baseline.insert(at, new.clone());
    }
    let unchanged = n - intents.len();
    Ok(Upgrade {
        next,
        changes: build_batch(intents, n, n, unchanged, vec![]),
        preserved,
    })
}
