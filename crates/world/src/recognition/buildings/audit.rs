//! Independent geometry check. Never use the number, widths or masks of the
//! original scan as a reference. Distance ties are neither necessary nor
//! sufficient evidence of a party wall.
use super::*;
use std::collections::HashSet;

impl Bounds {
    pub(super) fn strip(mut self, a: usize, ends: &[i32]) -> Self {
        self.lo[a] = ends[0];
        self.hi[a] = ends[1];
        self
    }
}

pub(super) fn slot(g: &Grid, a: usize, u: i32, y: i32, v: i32) -> usize {
    g.slot(if a == 0 { [u, y, v] } else { [v, y, u] }).unwrap()
}

/// A complete separating plane must have actual members at both joints,
/// throughout its depth and above and below the occupied height.
pub(super) fn planes(
    g: &Grid,
    active: &[bool],
    b: Bounds,
    a: usize,
    work: &mut Work,
) -> Result<Vec<i32>, String> {
    let d = 2 - a;
    let mut walls = vec![];
    'plane: for u in b.lo[a]..=b.hi[a] {
        for v in b.lo[d]..=b.hi[d] {
            for y in b.lo[1]..=b.hi[1] {
                work.tick()?;
                let s = slot(g, a, u, y, v);
                if !active[s] || walkable(g, s) {
                    continue 'plane;
                }
            }
        }
        walls.push(u);
    }
    Ok(walls)
}

/// Reachability within the actual chamber. Keep furniture, but do not
/// certify a wall behind a false door, a hidden room, or a solid bay.
fn accessible(
    g: &Grid,
    b: Bounds,
    mut free: HashSet<usize>,
    entrance: Option<usize>,
    work: &mut Work,
) -> Result<bool, String> {
    let Some(start) = entrance.filter(|s| free.remove(s)) else {
        return Ok(false);
    };
    let mut queue = VecDeque::from([start]);
    let mut reach = Bounds::of(g, &[start]);
    while let Some(s) = queue.pop_front() {
        work.tick()?;
        let q = g.point(s);
        for k in [0, 2] {
            reach.lo[k] = reach.lo[k].min(q[k]);
            reach.hi[k] = reach.hi[k].max(q[k]);
        }
        // Only interior floor slots are in free. Walls and exterior air
        // never participate, even when the scene contains an open door.
        g.neighbors(s, |adj| {
            if free.remove(&adj) {
                queue.push_back(adj);
            }
        });
    }
    Ok(free.is_empty() && [0, 2].into_iter().all(|k| reach.span(k) == b.span(k) - 2))
}

/// Inspect a single proposed bay in the original observations. The conservative
/// automatic path only certifies simple enclosed rooms with a clear interior.
/// A gap in the floor requires a separate lower-storey access check.
pub(super) fn inspect(
    g: &Grid,
    active: &[bool],
    b: Bounds,
    a: usize,
    below: bool,
    part: &mut Candidate,
    work: &mut Work,
) -> Result<(), String> {
    let d = 2 - a;
    let mut closed = b.span(a) >= 4 && b.span(d) >= 4 && b.span(1) >= 4;
    let mut free = HashSet::new();
    let mut entrance = None;
    let mut unknown = false;
    let mut openings = 0;
    let mut previous = [false; 2];
    for u in b.lo[a]..=b.hi[a] {
        let edge = u == b.lo[a] || u == b.hi[a];
        for v in b.lo[d]..=b.hi[d] {
            let at = |y| slot(g, a, u, y, v);
            let rim = v == b.lo[d] || v == b.hi[d];
            let passable = !edge && (1..=2).all(|h| walkable(g, at(b.lo[1] + h)));
            let aperture = rim && passable;
            if passable && !rim {
                free.insert(at(b.lo[1]));
            }
            if aperture {
                let inner = if v == b.lo[d] { v + 1 } else { v - 1 };
                entrance = Some(slot(g, a, u, b.lo[1], inner));
            }
            if rim {
                let k = usize::from(v == b.hi[d]);
                openings += usize::from(aperture && !previous[k]);
                previous[k] = aperture;
            }
            for y in b.lo[1]..=b.hi[1] {
                work.tick()?;
                let s = at(y);
                unknown |= g.slots[s] == UNKNOWN;
                // A masked-out or disconnected solid cannot count as wall,
                // interior air, or an intentionally omitted furnishing.
                closed &= g.solid(s) == active[s];
                if edge
                    || y == b.hi[1]
                    || (y == b.lo[1] && (!below || rim))
                    || (rim && !(aperture && y <= b.lo[1] + 2))
                {
                    closed &= active[s] && !walkable(g, s);
                }
            }
        }
    }
    if unknown {
        part.incomplete = true;
        part.reasons.push("分区内有未观测格，请补齐源数据".into());
    }
    if !closed || openings != 1 || !accessible(g, b, free, entrance, work)? {
        part.reasons.push(format!(
            "结构复核未通过，需核对连续墙板、两格净空及独立入口（{openings} 处）"
        ));
    } else if !unknown {
        part.evidence
            .push("结构复核通过，连续墙板、两格净空和独立入口相符".into());
    }
    Ok(())
}

pub(in crate::recognition) fn verify_split(
    g: &Grid,
    member: &[bool],
    members: &[usize],
    seeds: &[usize],
    groups: &mut [Candidate],
    work: &mut Work,
) -> Result<(), String> {
    let b = Bounds::of(g, members);
    if b.span(1) >= 4 {
        for a in [0, 2] {
            let cuts = planes(g, member, b, a, work)?;
            if cuts.len() != seeds.len() + 1
                || cuts.first() != Some(&b.lo[a])
                || cuts.last() != Some(&b.hi[a])
                || cuts.windows(2).any(|w| w[1] - w[0] < 3)
            {
                continue;
            }
            // Each seed must identify exactly one room. Outer corners are
            // valid; a seed on an interior shared wall has no unique owner.
            let mut by_room = vec![None; seeds.len()];
            for (side, &s) in seeds.iter().enumerate() {
                let u = g.point(s)[a];
                if cuts[1..cuts.len() - 1].contains(&u) {
                    break;
                }
                let k = cuts[1..].partition_point(|&x| x < u);
                if by_room[k].replace(side).is_some() {
                    break;
                }
            }
            if by_room.iter().any(Option::is_none) {
                continue;
            }
            // A second pass over actual source references restores shared
            // walls for both neighbours. Never synthesize unobserved slots.
            for (k, w) in cuts.windows(2).enumerate() {
                let part = &mut groups[by_room[k].unwrap()];
                let mut replacement = Vec::new();
                let mut common = 0;
                for &s in members {
                    work.tick()?;
                    let u = g.point(s)[a];
                    if (w[0]..=w[1]).contains(&u) {
                        replacement.push(s);
                        common +=
                            usize::from((u == w[0] && k > 0) || (u == w[1] && k + 1 < seeds.len()));
                    }
                }
                replacement.sort_unstable();
                let label = if replacement != part.cells {
                    "已按贯通实墙纠正距离分界"
                } else {
                    "距离分界与贯通实墙一致"
                };
                part.evidence.push(format!("{label}，共享 {common} 格"));
                part.cells = replacement;
                part.reasons.clear();
                inspect(g, member, b.strip(a, w), a, false, part, work)?;
            }
            return Ok(());
        }
    }
    for part in groups {
        part.reasons
            .push("缺少可独立验证的贯通隔墙，或主体点与分区无法一一对应".into());
    }
    Ok(())
}
