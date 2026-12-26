//! Binary segmentation on real X-fast solid slots. All positive pins represent
//! one target. A shared pin belongs to that target without voting for its side.
use super::*;
use std::{
    cmp::Reverse,
    collections::{BTreeSet, BinaryHeap, VecDeque},
};
mod flow;
use flow::{Graph, SINK, SOURCE};

fn distances(g: &Grid, pins: &[usize], stop: &[bool], work: &mut Work) -> Result<Vec<u32>, String> {
    let mut d = vec![u32::MAX; g.slots.len()];
    let mut queue = BinaryHeap::new();
    for &s in pins {
        d[s] = 0;
        queue.push(Reverse((0u32, s)));
    }
    while let Some(Reverse((cost, i))) = queue.pop() {
        work.tick()?;
        if d[i] != cost {
            continue;
        }
        g.neighbors(i, |j| {
            if !g.solid(j) || (!stop.is_empty() && stop[j]) {
                return;
            }
            let next = cost + g.travel_cost(i, j);
            if next < d[j] {
                d[j] = next;
                queue.push(Reverse((next, j)));
            }
        });
    }
    Ok(d)
}

/// Without negative pins or a certified prior, stop at exposed horizontal
/// paving connected to the edge. Never use unobserved neighbours as air.
pub(super) fn paving(g: &Grid, work: &mut Work) -> Result<Vec<bool>, String> {
    let mut stop = vec![false; g.slots.len()];
    let mut queue = VecDeque::new();
    let mut available = vec![false; g.slots.len()];
    for &s in &g.solids {
        work.tick()?;
        let q = g.point(s);
        if q[1] + 2 >= g.size[1] || g.slots[s + g.plane] != 0 || g.slots[s + 2 * g.plane] != 0 {
            continue;
        }
        let mut axes = [false; 2];
        g.neighbors(s, |j| {
            if g.solid(j) && s / g.plane == j / g.plane {
                axes[usize::from(s.abs_diff(j) != 1)] = true;
            }
        });
        if axes == [true, true] {
            available[s] = true;
            if [0, 2]
                .into_iter()
                .any(|k| q[k] == 0 || q[k] + 1 == g.size[k])
            {
                stop[s] = true;
                queue.push_back(s);
            }
        }
    }
    while let Some(i) = queue.pop_front() {
        work.tick()?;
        g.neighbors(i, |j| {
            if i / g.plane == j / g.plane && available[j] && !stop[j] {
                stop[j] = true;
                queue.push_back(j);
            }
        });
    }
    Ok(stop)
}

fn contains(c: &Candidate, i: usize) -> bool {
    c.cells.binary_search(&i).is_ok()
}

fn proposal(
    g: &Grid,
    positive: &[usize],
    negative: &[usize],
    shared: &[usize],
    work: &mut Work,
) -> Result<(Option<Candidate>, bool), String> {
    let mut structures = buildings::discover(g, work)?;
    let relevant = |c: &Candidate| {
        positive.iter().all(|&s| contains(c, s)) && negative.iter().all(|&s| !contains(c, s))
    };
    let building = structures
        .iter()
        .any(|c| c.kind == "building" && positive.iter().any(|&s| contains(c, s)));
    let focus = positive[0];
    let prop = matches!(
        g.name(focus),
        "flower_pot"
            | "decorated_pot"
            | "lantern"
            | "soul_lantern"
            | "torch"
            | "candle"
            | "flowerpot"
    ) || g.name(focus).starts_with("potted_")
        || g.name(focus).ends_with("_candle");
    if prop
        || !structures
            .iter()
            .any(|c| relevant(c) && (c.parent.is_some() || c.reasons.is_empty() && !c.incomplete))
    {
        let interior = interiors::discover(g, focus, work)?;
        if let Some(item) = interior.into_iter().find(|c| {
            relevant(c) && (prop || (!c.incomplete && c.reasons.is_empty() && c.cells.len() <= 256))
        }) {
            return Ok((Some(item), building));
        }
    }
    // A sprawling unverified connected mass is not a segmentation prior.
    structures
        .retain(|c| relevant(c) && (c.kind != "building" || c.reasons.is_empty() && !c.incomplete));
    // One disputed room must not silently turn into the whole building.
    // Only choose the parent when the positive points actually span rooms.
    if structures.iter().any(|c| c.parent.is_some()) {
        structures.retain(|c| c.parent.is_some());
    }
    let key = |c: &Candidate| {
        (
            shared.iter().filter(|&&s| !contains(c, s)).count(),
            c.cells.len(),
        )
    };
    structures.sort_by_key(key);
    if let Some(first) = structures.first()
        && structures.iter().skip(1).any(|other| {
            other.parent == first.parent
                && other.kind == first.kind
                && other.cells != first.cells
                && key(first).0 == key(other).0
        })
    {
        // Preserve a common-wall-only prompt as an unresolved overlap,
        // not as an arbitrary choice of either owner or an entire street.
        let common = first
            .cells
            .iter()
            .copied()
            .filter(|&s| structures.iter().all(|c| contains(c, s)))
            .collect();
        let mut uncertain = candidate(
            "object",
            "共享边界".into(),
            common,
            "正点落在多个可选对象的交集".into(),
        );
        uncertain
            .reasons
            .push("仅凭共享边界无法确认归属，请补一个目标内部正点或另一侧排除点".into());
        return Ok((Some(uncertain), building));
    }
    Ok((structures.into_iter().next(), building))
}

pub(super) fn cut(
    g: &Grid,
    positive: &[usize],
    negative: &[usize],
    shared: &[usize],
    work: &mut Work,
) -> Result<Candidate, String> {
    let mut used = BTreeSet::new();
    for &s in positive.iter().chain(negative).chain(shared) {
        if !g.solid(s) {
            return Err("引导点必须位于已观测的实心格".into());
        }
        if !used.insert(s) {
            return Err("正点、排除点和共享点不能重复或冲突".into());
        }
    }
    let mut seeds = positive.to_vec();
    seeds.sort_unstable();
    let (prior, building) = proposal(g, &seeds, negative, shared, work)?;
    let stop = if negative.is_empty() && prior.is_none() {
        paving(g, work)?
    } else {
        vec![]
    };
    let fields = if prior.is_none() {
        Some((
            distances(g, &seeds, &stop, work)?,
            distances(g, negative, &[], work)?,
        ))
    } else {
        None
    };
    let mut nodes = vec![usize::MAX; g.slots.len()];
    // Contract pins into their terminals. No finite capacity or ambiguous
    // distance tie can override a user constraint.
    for &i in positive.iter().chain(shared) {
        nodes[i] = SOURCE;
    }
    for &i in negative {
        nodes[i] = SINK;
    }
    let mut n = 2;
    for &s in &g.solids {
        if nodes[s] == usize::MAX {
            nodes[s] = n;
            n += 1;
        }
    }
    let mut graph = Graph::new(n);
    for &s in &g.solids {
        work.tick()?;
        let node = nodes[s];
        if node >= 2 {
            let (label, cost) = if let Some(c) = &prior {
                // Strong, independently checked masks must not lose eaves or
                // shared walls to the shorter boundary of a distance field.
                (
                    contains(c, s),
                    if c.reasons.is_empty() && !c.incomplete {
                        48
                    } else {
                        20
                    },
                )
            } else {
                let (yes, no) = fields.as_ref().expect("no geometric prior");
                match (yes[s], no[s]) {
                    (u32::MAX, _) => (false, 48),
                    (_, u32::MAX) => (true, 48),
                    (a, b) => (a < b, (a.abs_diff(b) / 2).min(20)),
                }
            };
            if cost > 0 {
                if label {
                    graph.pair(SOURCE, node, cost, 0);
                } else {
                    graph.pair(node, SINK, cost, 0);
                }
            }
        }
        g.neighbors(s, |j| {
            if j <= s || !g.solid(j) {
                return;
            }
            // Keep similar adjacent material together; vertical transitions
            // and exposed pavement are less expensive than plain walls.
            let cap = if !stop.is_empty() && stop[s] != stop[j] {
                1
            } else {
                bond(g, s, j)
            };
            graph.pair(node, nodes[j], cap, cap);
        });
    }
    let side = graph.solve(work)?;
    let members: Vec<_> = g
        .solids
        .iter()
        .copied()
        .filter(|&s| side[nodes[s]])
        .collect();
    let clipped = incomplete(g, &members, work)?;
    let mut part = if let Some(c) = prior.filter(|c| c.cells == members) {
        c
    } else {
        let mut lo = g.point(members[0]);
        let mut hi = lo;
        for &s in &members {
            work.tick()?;
            let q = g.point(s);
            for k in 0..3 {
                lo[k] = lo[k].min(q[k]);
                hi[k] = hi[k].max(q[k]);
            }
        }
        // Match the minimum dimensions used by building discovery. A
        // hand-cut beam inside a building does not become a new building.
        let mass = building && hi[1] - lo[1] >= 3 && [0, 2].iter().all(|&k| hi[k] - lo[k] >= 2);
        let mut c = candidate(
            if mass { "building" } else { "object" },
            "多点选区".into(),
            members,
            "按已知实心格的三维六面邻接分割，材质与跨层连接参与边界判定".into(),
        );
        c.reasons
            .push("分界尚无独立结构证明，请核对成员、共享与支撑关系".into());
        c
    };
    part.parent = None;
    if clipped && !part.incomplete {
        part.incomplete = true;
        part.reasons
            .push("目标触及观测边界或相邻未知格，请补齐取样".into());
    }
    part.evidence.push(format!(
        "三维最小割保留 {} 个正点、{} 个共享点，排除 {} 个负点",
        positive.len(),
        shared.len(),
        negative.len()
    ));
    Ok(part)
}

/// A mask can span separated components. Unknown between *different* columns
/// is not presumed interior. Within one wall or floor/roof column, a missing
/// observation is never filled in, even when not immediately next to a solid.
pub(super) fn incomplete(g: &Grid, members: &[usize], work: &mut Work) -> Result<bool, String> {
    if members.is_empty() || members.len() > g.solids.len() {
        return Err("候选为空或引用数量超过预算".into());
    }
    let mut seen = vec![false; g.slots.len()];
    let mut spans = std::collections::BTreeMap::new();
    let mut clipped = false;
    let mut bottom = false;
    for &i in members {
        work.tick()?;
        if !g.solid(i) || seen[i] {
            return Err("候选含重复、空气或未观测格".into());
        }
        seen[i] = true;
        let q = g.point(i);
        bottom |= q[1] == 0;
        clipped |= q[1] + 1 == g.size[1]
            || [0, 2]
                .into_iter()
                .any(|k| q[k] == 0 || q[k] + 1 == g.size[k]);
        g.neighbors(i, |j| clipped |= g.slots[j] == UNKNOWN);
        let (lo, hi) = spans.entry(i % g.plane).or_insert((i, i));
        *lo = (*lo).min(i);
        *hi = (*hi).max(i);
    }
    if bottom {
        // Only a fully observed continuous paved base supports contact with
        // the bottom of the window. An unknown page underneath is not air.
        clipped |=
            g.size[1] < 4 || g.solids.iter().take_while(|&&s| s < g.plane).count() != g.plane;
    }
    for (_, (lo, hi)) in spans {
        for i in (lo..hi).step_by(g.plane) {
            work.tick()?;
            clipped |= g.slots[i] == UNKNOWN;
        }
    }
    Ok(clipped)
}

fn bond(g: &Grid, i: usize, j: usize) -> u32 {
    if g.name(i) != g.name(j) {
        2
    } else if i.abs_diff(j) == g.plane {
        5
    } else {
        7
    }
}

// Contract each proved room interior and its masonry to the source. Other
// interiors are sink pins, a common wall is pinned on both independent cuts.
// Only undecided attachments need graph nodes. This path cannot call proposal:
// it is itself part of building discovery.
pub(super) fn attach(
    g: &Grid,
    shell: &BTreeSet<usize>,
    frontier: &BTreeSet<usize>,
    owners: &std::collections::BTreeMap<usize, Vec<usize>>,
    work: &mut Work,
) -> Result<Vec<usize>, String> {
    let nodes: std::collections::BTreeMap<_, _> = frontier
        .iter()
        .enumerate()
        .map(|(k, &i)| (i, k + 2))
        .collect();
    let mut graph = Graph::new(nodes.len() + 2);
    for (&s, &n) in &nodes {
        work.tick()?;
        let mut inside = 0;
        let mut against = 0;
        g.neighbors(s, |j| {
            if !g.solid(j) {
                return;
            }
            if shell.contains(&j) {
                inside += bond(g, s, j);
            } else if let Some(&m) = nodes.get(&j) {
                if n < m {
                    let cost = bond(g, s, j);
                    graph.pair(n, m, cost, cost);
                }
            } else if owners.contains_key(&j) {
                against += 12;
            } else {
                against += bond(g, s, j);
            }
        });
        // Detached ornaments require actual physical contact. A tie is left out.
        graph.pair(SOURCE, n, inside, 0);
        graph.pair(n, SINK, against + 1, 0);
    }
    let side = graph.solve(work)?;
    Ok(nodes
        .into_iter()
        .filter_map(|(s, n)| side[n].then_some(s))
        .collect())
}
