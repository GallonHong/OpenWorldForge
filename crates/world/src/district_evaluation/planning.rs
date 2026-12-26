use super::*;
use crate::{
    bridges::{self, BridgeError, DeckCell, Socket, Span},
    roads::{Alignment, Slice, Transition},
    site_solver::Plan,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bay {
    pub start: u16,
    pub width: u16,
    pub kind: &'static str,
}

/// Symmetric facade kit: 2-wide corners, 4-wide windows, 3-wide walls,
/// and a fixed 5-wide centered door. No resizing or half-block displacement.
pub fn centered_facade(width: u16) -> Result<Vec<Bay>> {
    if width.is_multiple_of(2) {
        return Err(Issue::new(PlotSiting, "even_facade_center_conflict"));
    }
    if width > 512 {
        return Err(Issue::new(PlotSiting, BUDGET));
    }
    let remainder = width
        .checked_sub(2 * (2 + 4) + 5)
        .ok_or(Issue::new(PlotSiting, "facade_does_not_fit"))?;
    if !remainder.is_multiple_of(6) {
        return Err(Issue::new(PlotSiting, "facade_does_not_fit"));
    }
    let mut result = vec![];
    let mut x = 0;
    let mut append = |width, kind| {
        result.push(Bay {
            start: x,
            width,
            kind,
        });
        x += width;
    };
    append(2, "corner");
    append(4, "window");
    for _ in 0..remainder / 6 {
        append(3, "wall")
    }
    append(5, "door");
    for _ in 0..remainder / 6 {
        append(3, "wall")
    }
    append(4, "window");
    append(2, "corner");
    Ok(result)
}

/// Joint minimization over already validated warehouse plans. Locks name exact
/// pose IDs. Exhaustion is not proof of infeasibility or of a global optimum.
pub fn choose_pair(
    left: &[Plan],
    right: &[Plan],
    locked: [Option<&str>; 2],
    budget: usize,
) -> Result<[usize; 2]> {
    let mut best = None;
    let mut checks = 0;
    let mut work = 2_097_152usize;
    for plans in [left, right] {
        if plans.len() > 64 {
            return Err(Issue::new(PlotSiting, BUDGET));
        }
        let mut ids = BTreeSet::new();
        for p in plans {
            if p.pose.id.trim().is_empty() || !ids.insert(&p.pose.id) {
                return Err(Issue::new(PlotSiting, "invalid_candidate"));
            }
        }
    }
    for (i, a) in left.iter().enumerate() {
        if locked[0].is_some_and(|id| id != a.pose.id) {
            continue;
        }
        for (j, b) in right.iter().enumerate() {
            if locked[1].is_some_and(|id| id != b.pose.id) {
                continue;
            }
            if checks >= budget {
                return Err(Issue::new(PlotSiting, BUDGET));
            }
            checks += 1;
            for plan in [a, b] {
                for n in [plan.writes.len(), plan.reserved.len(), plan.pave.len()] {
                    work = work.checked_sub(n).ok_or(Issue::new(PlotSiting, BUDGET))?;
                }
            }
            if !a.compatible_with(b) {
                continue;
            }
            let candidate = (
                u128::from(a.score) + u128::from(b.score),
                &a.pose.id,
                &b.pose.id,
                [i, j],
            );
            if best.as_ref().is_none_or(|old| candidate < *old) {
                best = Some(candidate)
            }
        }
    }
    best.map(|(_, _, _, indices)| indices)
        .ok_or(Issue::new(PlotSiting, "shared_access_conflict"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BridgePlan {
    /// Only station != 0 is an approach where roadbed changes are possible.
    pub rows: Vec<Slice>,
    pub deck: Vec<DeckCell>,
    pub reads: Vec<Point>,
}

fn bridge_issue(error: BridgeError) -> Issue {
    let code = "infeasible_bridge_approach";
    match error {
        BridgeError::Protected(p) => Issue::at(BridgeTransition, "protected_conflict", p),
        BridgeError::NoMatch(p)
        | BridgeError::Ambiguous(p)
        | BridgeError::Obstructed(p)
        | BridgeError::ExpectedWater(p)
        | BridgeError::InsufficientClearance(p) => Issue::at(BridgeTransition, code, p),
        BridgeError::Tools(ToolError::UnknownBlock { at }) => {
            Issue::at(BridgeTransition, "missing_inputs", at)
        }
        BridgeError::Tools(ToolError::Cancelled { .. }) => {
            Issue::new(BridgeTransition, "cancelled")
        }
        BridgeError::Tools(_) => Issue::new(BridgeTransition, BUDGET),
        BridgeError::InvalidDimensions => Issue::new(BridgeTransition, code),
    }
}

/// Consumes only an already-fitted P1-18 transition. The road adapter owns
/// Transition::fit and must supply its actual approach lengths. The host reads
/// final pedestrian clearance through free(), including immutable overlays.
pub fn approve_bridge(
    transition: Transition,
    alignment: Alignment,
    span: Span,
    budget: Budget,
    mut read: impl FnMut(Point) -> Option<bridges::Cell>,
    mut free: impl FnMut(Point) -> bool,
    mut cancelled: impl FnMut() -> bool,
) -> Result<BridgePlan> {
    let invalid = || Issue::new(BridgeTransition, "infeasible_bridge_approach");
    let aborted = || Issue::new(BridgeTransition, "cancelled");
    if cancelled() {
        return Err(aborted());
    }
    let sockets = span.sockets().map_err(bridge_issue)?;
    let width = u16::try_from(transition.at(0).width()).map_err(|_| invalid())?;
    let roads = [
        Socket {
            at: alignment.sockets[0],
            outward: [0, 0, 1],
            width,
        },
        Socket {
            at: alignment.sockets[1],
            outward: [0, 0, -1],
            width,
        },
    ];
    for socket in sockets {
        socket.match_road(&roads).map_err(bridge_issue)?;
    }
    let limits = Budget::new(
        budget.max_scanned.min(2_097_152),
        budget.max_output.min(65_536),
    );
    let rows = alignment
        .sample(transition, limits.max_output)
        .map_err(|_| invalid())?;
    for edge in [rows.first(), rows.last()] {
        if edge.is_none_or(|r| r.section != transition.at(u16::MAX)) {
            return Err(invalid());
        }
    }
    let mut reads = BTreeSet::new();
    let deck = span
        .inspect(
            limits,
            |p| {
                reads.insert(p);
                read(p)
            },
            &mut cancelled,
        )
        .map_err(bridge_issue)?;
    let walks = rows
        .iter()
        .map(|r| usize::from(r.section.left) + usize::from(r.section.right))
        .sum::<usize>();
    if reads.len() + walks > limits.max_scanned {
        return Err(Issue::new(BridgeTransition, BUDGET));
    }
    let mut stopped = false;
    let passable = bridges::continuous_walks(&rows, |p| {
        if stopped || cancelled() {
            stopped = true;
            return false;
        }
        reads.insert(p);
        free(p)
    });
    if stopped || cancelled() {
        return Err(aborted());
    }
    passable.map_err(bridge_issue)?;
    Ok(BridgePlan {
        rows,
        deck,
        reads: reads.into_iter().collect(),
    })
}
