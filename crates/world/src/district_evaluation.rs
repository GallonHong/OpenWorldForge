//! Fixed, read-only district graph. The host provides complete generated fragments
//! for one district, and commits ownership and the validated batch together.
//! No generator, client or cached result may publish an independent write.
mod planning;
pub use planning::{Bay, BridgePlan, approve_bridge, centered_facade, choose_pair};

use crate::{
    block::BlockState,
    district::{self, CurrentCell, Partition, Proposal, Revision},
    tools::{Budget, IntentBatch, Selection, ToolError, ops::splitmix64},
};
use std::collections::{BTreeMap, BTreeSet};
type Point = [i32; 3];
type Result<T> = std::result::Result<T, Issue>;
const BUDGET: &str = "search_budget_exceeded";
const STALE: &str = "stale_generation";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(usize)]
pub enum Node {
    TerrainSnapshot,
    RoadCorridor,
    BridgeTransition,
    PlotSiting,
    PavingStyle,
    VegetationScatter,
}
use Node::*;
impl Node {
    pub const ALL: [Node; 6] = [
        TerrainSnapshot,
        RoadCorridor,
        BridgeTransition,
        PlotSiting,
        PavingStyle,
        VegetationScatter,
    ];
    pub fn id(self) -> &'static str {
        match self {
            TerrainSnapshot => "terrain_snapshot",
            RoadCorridor => "road_corridor",
            BridgeTransition => "bridge_transition",
            PlotSiting => "plot_siting",
            PavingStyle => "paving_style",
            VegetationScatter => "vegetation_scatter",
        }
    }
    pub fn dependencies(self) -> &'static [Node] {
        match self {
            TerrainSnapshot => &[],
            RoadCorridor => &[TerrainSnapshot],
            BridgeTransition | PavingStyle => &[RoadCorridor],
            PlotSiting => &[RoadCorridor, BridgeTransition],
            VegetationScatter => &[TerrainSnapshot, RoadCorridor, PlotSiting],
        }
    }
    /// Stable across partition order, request generation and cache eviction.
    pub fn seed(self, world_seed: u64, object: &str) -> u64 {
        self.id()
            .bytes()
            .chain([0])
            .chain(object.bytes())
            .fold(world_seed, |state, b| splitmix64(state ^ u64::from(b)))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Issue {
    pub node: Node,
    pub code: &'static str,
    pub at: Option<Point>,
}
impl Issue {
    fn new(node: Node, code: &'static str) -> Self {
        Self {
            node,
            code,
            at: None,
        }
    }
    fn at(node: Node, code: &'static str, at: Point) -> Self {
        Self {
            node,
            code,
            at: Some(at),
        }
    }
}

/// Accept only the registered port graph. This catches missing nodes, extra
/// dependencies and back edges before evaluating any spatial input.
pub fn validate_graph(edges: &[(Node, Vec<Node>)], versions: [u64; 6]) -> Result<()> {
    if edges.len() != 6 {
        return Err(Issue::new(TerrainSnapshot, "invalid_graph"));
    }
    for n in Node::ALL {
        if versions[n as usize] == 0 {
            return Err(Issue::new(n, "missing_inputs"));
        }
        let Some((_, deps)) = edges.iter().find(|(node, _)| *node == n) else {
            return Err(Issue::new(n, "invalid_graph"));
        };
        if deps.len() != n.dependencies().len()
            || !n.dependencies().iter().all(|d| deps.contains(d))
        {
            return Err(Issue::new(n, "invalid_graph"));
        }
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owned {
    pub node: Node,
    pub owner: String,
    /// Actual pre-generation state, never the latest generated value.
    pub base: BlockState,
    pub generated: BlockState,
}
pub type Ownership = BTreeMap<Point, Owned>;
#[derive(Clone, Debug)]
pub struct Fragment {
    pub node: Node,
    pub reads: Vec<Point>,
    /// before = first underlying state, or the last accepted generated state.
    pub changes: Vec<Proposal>,
}
#[derive(Clone, Debug)]
pub struct Request {
    pub revision: Revision,
    pub generation: u64,
    pub seed: u64,
    pub graph_version: u64,
    pub rule_version: u64,
    /// Node-local asset, parameter and sampling revisions, in Node::ALL order.
    pub versions: [u64; 6],
    pub fragments: Vec<Fragment>,
    pub budget: Budget,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Trace {
    pub node: Node,
    pub reads: Vec<Point>,
    pub writes: Vec<Point>,
    pub cache_hit: bool,
    pub seed: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub at: Point,
    pub node: Node,
    pub owner: String,
    pub base: BlockState,
    pub current: BlockState,
    pub next: BlockState,
    pub action: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Evaluation {
    pub batch: IntentBatch,
    pub ownership: Ownership,
    pub nodes: Vec<Trace>,
    pub changes: Vec<Change>,
    pub restored: usize,
    pub preserved: Vec<Point>,
    pub cache: Cache,
}

// Cache full typed inputs, not only a hash. A hit reuses the merge decisions;
// the district transaction gate below still checks the current cells.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Cache(BTreeMap<Node, (Inputs, Decisions)>);
type Upstream = (Node, u64, Vec<(Point, String, BlockState)>);

impl Cache {
    /// A committed node can reuse its accepted ownership with zero new writes.
    /// Validate the actual post-commit image and guards, including upstream
    /// reads. A branch, manual override or ownership mismatch forces a re-merge.
    fn lookup(&self, node: Node, input: &Inputs) -> Option<Decisions> {
        let (old, decision) = self.0.get(&node)?;
        if old == input {
            return Some(decision.clone());
        }
        if old.source != input.source
            || old.graph != input.graph
            || old.rule != input.rule
            || old.seed != input.seed
            || old.version != input.version
            || old.upstream != input.upstream
            || old.reads.len() != input.reads.len()
            || input.previous != decision.ownership
            || old.proposed.len() != input.proposed.len()
            || input.proposed.len() != input.previous.len()
        {
            return None;
        }
        for (at, p) in &input.proposed {
            let expected = input.previous.get(at)?;
            let prior = old.proposed.get(at)?;
            if expected.node != node
                || p.owner != expected.owner
                || p.after != expected.generated
                || p.owner != prior.owner
                || p.after != prior.after
                || (p.before != expected.base && p.before != expected.generated)
            {
                return None;
            }
        }
        for (at, (state, locked, allowed)) in &input.reads {
            let (before, was_locked, was_allowed) = old.reads.get(at)?;
            if locked != was_locked || allowed != was_allowed {
                return None;
            }
            let expected = self
                .0
                .values()
                .find_map(|(_, d)| d.ownership.get(at))
                .map_or(before, |o| &o.generated);
            if state != expected {
                return None;
            }
        }
        Some(Decisions {
            ownership: decision.ownership.clone(),
            changes: Vec::new(),
        })
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Inputs {
    source: u64,
    graph: u64,
    rule: u64,
    seed: u64,
    version: u64,
    reads: BTreeMap<Point, (BlockState, bool, bool)>,
    previous: Ownership,
    proposed: BTreeMap<Point, Proposal>,
    upstream: Vec<Upstream>,
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Decisions {
    ownership: Ownership,
    changes: Vec<Change>,
}
fn merge(node: Node, input: &Inputs, cancelled: &mut impl FnMut() -> bool) -> Result<Decisions> {
    let mut result = Decisions::default();
    let points: BTreeSet<_> = input
        .previous
        .keys()
        .chain(input.proposed.keys())
        .copied()
        .collect();
    for at in points {
        if cancelled() {
            return Err(Issue::new(node, "cancelled"));
        }
        let old = input.previous.get(&at);
        let proposed = input.proposed.get(&at);
        let (current, protected, allowed) = &input.reads[&at];
        let fail = |code| Issue::at(node, code, at);
        let (owner, base, generated) = match (old, proposed) {
            (Some(o), Some(p)) => {
                if p.before != o.base && p.before != o.generated {
                    return Err(fail("stale_generation"));
                }
                (&p.owner, &o.base, &p.after)
            }
            (Some(o), None) => (&o.owner, &o.base, &o.base),
            (None, Some(p)) => (&p.owner, &p.before, &p.after),
            (None, None) => unreachable!(),
        };
        let expected = old.map_or(base, |o| &o.generated);
        let transfer =
            old.is_some_and(|o| o.node != node || o.owner != *owner) && proposed.is_some();
        let mut next = generated;
        let action = if current != expected {
            // An independently edited, abandoned cell stays manual. An unchanged
            // generator retains its old baseline so future edits cannot claim it.
            if proposed.is_none() || current == generated || (!transfer && generated == expected) {
                if proposed.is_some()
                    && generated == expected
                    && !transfer
                    && let Some(o) = old
                {
                    result.ownership.insert(at, o.clone());
                }
                next = current;
                "preserve"
            } else {
                return Err(fail("manual_conflict"));
            }
        } else {
            let changed = current != generated;
            if changed || transfer {
                if !allowed {
                    return Err(fail("write_out_of_bounds"));
                }
                if *protected {
                    return Err(fail("protected_conflict"));
                }
            }
            // A matching pre-existing block is not automatically generator-owned.
            if proposed.is_some() && (changed || old.is_some()) {
                result.ownership.insert(
                    at,
                    Owned {
                        node,
                        owner: owner.clone(),
                        base: base.clone(),
                        generated: generated.clone(),
                    },
                );
            }
            if transfer {
                "transfer"
            } else if !changed {
                continue;
            } else if proposed.is_none() {
                "restore"
            } else if old.is_some() {
                "update"
            } else {
                "create"
            }
        };
        result.changes.push(Change {
            at,
            node,
            owner: owner.clone(),
            base: base.clone(),
            current: current.clone(),
            next: next.clone(),
            action,
        });
    }
    Ok(result)
}

/// All fragments are complete for this district; omitted previous coordinates
/// request restoration. Caller must scope previous ownership to this district.
/// The read callback must identify player locks even on newly occupied terrain.
#[allow(clippy::too_many_arguments)]
pub fn evaluate(
    request: &Request,
    current: Revision,
    generation: u64,
    previous: &Ownership,
    cache: Option<&Cache>,
    allowed: &Selection,
    mut read: impl FnMut(Point) -> Option<CurrentCell>,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Evaluation> {
    if request.revision != current || generation != request.generation {
        return Err(Issue::new(TerrainSnapshot, STALE));
    }
    if request.graph_version == 0 || request.rule_version == 0 {
        return Err(Issue::new(TerrainSnapshot, "missing_inputs"));
    }
    for n in Node::ALL {
        if request.versions[n as usize] == 0 {
            return Err(Issue::new(n, "missing_inputs"));
        }
    }
    if cancelled() {
        return Err(Issue::new(TerrainSnapshot, "cancelled"));
    }
    let limit = request.budget.max_scanned.min(2_097_152);
    let budget = Budget::new(limit, request.budget.max_output.min(65_536));
    if previous.len() > limit || previous.len() > 65_536 || request.fragments.len() > 65_536 {
        return Err(Issue::new(TerrainSnapshot, BUDGET));
    }
    let mut remaining = limit - previous.len();
    let mut inputs: BTreeMap<_, _> = Node::ALL
        .into_iter()
        .map(|n| {
            (
                n,
                Inputs {
                    source: current.dependencies,
                    graph: request.graph_version,
                    rule: request.rule_version,
                    seed: n.seed(request.seed, ""),
                    version: request.versions[n as usize],
                    reads: BTreeMap::new(),
                    previous: Ownership::new(),
                    proposed: BTreeMap::new(),
                    upstream: vec![],
                },
            )
        })
        .collect();
    let mut dependencies: BTreeSet<(Node, Point)> = BTreeSet::new();
    let mut proposals = Vec::new();
    for fragment in &request.fragments {
        let n = fragment.node;
        if cancelled() {
            return Err(Issue::new(n, "cancelled"));
        }
        remaining = remaining
            .checked_sub(fragment.reads.len())
            .and_then(|i| i.checked_sub(fragment.changes.len()))
            .ok_or(Issue::new(n, BUDGET))?;
        for &p in &fragment.reads {
            if cancelled() {
                return Err(Issue::new(n, "cancelled"));
            }
            dependencies.insert((n, p));
        }
        for p in &fragment.changes {
            if p.owner.len() > 256 || p.owner.trim().is_empty() {
                return Err(Issue::at(n, "missing_inputs", p.at));
            }
            proposals.push((n, p));
        }
    }
    // Canonicalize before choosing the first conflict. Duplicate partitions
    // referring to the identical asset/state are one ownership claim.
    proposals.sort_unstable_by_key(|(n, p)| (p.at, *n));
    let mut claimed = BTreeMap::new();
    for (n, p) in proposals {
        if cancelled() {
            return Err(Issue::new(n, "cancelled"));
        }
        if let Some(old) = claimed.insert(p.at, n) {
            if old != n || inputs[&n].proposed.get(&p.at) != Some(p) {
                return Err(Issue::at(n, "owner_conflict", p.at));
            }
            continue;
        }
        if claimed.len() > 65_536 {
            return Err(Issue::at(n, BUDGET, p.at));
        }
        dependencies.insert((n, p.at));
        inputs.get_mut(&n).unwrap().proposed.insert(p.at, p.clone());
    }
    for (&p, old) in previous {
        if old.owner.trim().is_empty() || old.owner.len() > 256 {
            return Err(Issue::at(old.node, "missing_inputs", p));
        }
        let n = claimed.get(&p).copied().unwrap_or(old.node);
        inputs.get_mut(&n).unwrap().previous.insert(p, old.clone());
        dependencies.insert((n, p));
    }
    let mut live = BTreeMap::<Point, CurrentCell>::new();
    for (n, p) in dependencies {
        if cancelled() {
            return Err(Issue::new(n, "cancelled"));
        }
        let c = match live.entry(p) {
            std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::btree_map::Entry::Vacant(e) => {
                e.insert(read(p).ok_or(Issue::at(n, "missing_inputs", p))?)
            }
        };
        inputs
            .get_mut(&n)
            .unwrap()
            .reads
            .insert(p, (c.state.clone(), c.protected, allowed.contains(p)));
    }
    let mut next_cache = Cache::default();
    let mut nodes = Vec::new();
    let mut ownership = Ownership::new();
    let mut changes = Vec::new();
    let mut partitions = Vec::new();
    let mut preserved = Vec::new();
    let mut restored = 0;
    for n in Node::ALL {
        if cancelled() {
            return Err(Issue::new(n, "cancelled"));
        }
        let mut input = inputs.remove(&n).unwrap();
        for dependency in n.dependencies() {
            let upstream = &next_cache.0[dependency].0;
            // Localized invalidation: include upstream outputs actually read.
            let mut observed = Vec::new();
            for at in input.reads.keys() {
                if let Some(p) = upstream.proposed.get(at) {
                    observed.push((*at, p.owner.clone(), p.after.clone()));
                }
            }
            input
                .upstream
                .push((*dependency, upstream.version, observed));
        }
        let hit = cache.and_then(|c| c.lookup(n, &input));
        let cache_hit = hit.is_some();
        let decisions = match hit {
            Some(d) => d,
            None => merge(n, &input, &mut cancelled)?,
        };
        let mut part = Partition {
            revision: current,
            changes: vec![],
        };
        for change in &decisions.changes {
            if cancelled() {
                return Err(Issue::new(n, "cancelled"));
            }
            if change.action == "preserve" {
                preserved.push(change.at)
            }
            if change.action == "restore" {
                restored += 1
            }
            if change.current != change.next {
                part.changes.push(Proposal {
                    at: change.at,
                    owner: change.owner.clone(),
                    before: change.current.clone(),
                    after: change.next.clone(),
                });
            }
        }
        nodes.push(Trace {
            node: n,
            reads: input.reads.keys().copied().collect(),
            writes: part.changes.iter().map(|p| p.at).collect(),
            cache_hit,
            seed: input.seed,
        });
        partitions.push(part);
        ownership.extend(decisions.ownership.clone());
        changes.extend(decisions.changes.iter().cloned());
        next_cache.0.insert(n, (input, decisions));
    }
    // P1-20 remains the sole batch compiler and canonical ordering authority.
    let preview = district::preview(
        current,
        &partitions,
        budget,
        |p| {
            live.get(&p).map(|c| CurrentCell {
                state: c.state.clone(),
                protected: c.protected,
            })
        },
        &mut cancelled,
    )
    .map_err(|e| {
        let (at, reason) = match e {
            district::Conflict::Protected(p) => (Some(p), "protected_conflict"),
            district::Conflict::ManualEdit(p) => (Some(p), "manual_conflict"),
            district::Conflict::Stale => (None, STALE),
            district::Conflict::Tools(ToolError::Cancelled { .. }) => (None, "cancelled"),
            district::Conflict::Tools(ToolError::UnknownBlock { at }) => {
                (Some(at), "missing_inputs")
            }
            district::Conflict::Tools(_) => (None, BUDGET),
            district::Conflict::InvalidOwner(p)
            | district::Conflict::DifferentOwners(p)
            | district::Conflict::DifferentValues(p) => (Some(p), "owner_conflict"),
        };
        let node = at
            .and_then(|p| {
                claimed
                    .get(&p)
                    .copied()
                    .or_else(|| previous.get(&p).map(|o| o.node))
            })
            .unwrap_or(TerrainSnapshot);
        Issue {
            node,
            code: reason,
            at,
        }
    })?;
    if cancelled() {
        return Err(Issue::new(TerrainSnapshot, "cancelled"));
    }
    Ok(Evaluation {
        batch: preview.batch,
        ownership,
        nodes,
        changes,
        restored,
        preserved,
        cache: next_cache,
    })
}
