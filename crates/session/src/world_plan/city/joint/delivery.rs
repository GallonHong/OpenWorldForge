//! Connect marked loading bays to a real street edge outside the public
//! square. Re-use the same cross-section and width rules as final traversal.
use super::*;
use building::step;
use outside::Yard;
use site::{Site, arcs, road_height};

pub(super) struct Frontages<'a> {
    pub report: &'a Report,
    pub cells: &'a [LandscapeColumn],
    pub spec: &'a Spec,
}
pub(super) fn on_side(plaza: &BTreeSet<Pos>, path: &[Pos], side: &str) -> bool {
    let Some(dir) = face(side).map(|f| DIRS[f]) else {
        return false;
    };
    let dot = |p: &Pos| p[0] * dir[0] + p[2] * dir[1];
    plaza
        .iter()
        .map(dot)
        .max()
        .is_some_and(|edge| path.iter().rev().nth(1).is_some_and(|p| dot(p) > edge))
}

impl Frontages<'_> {
    // The platform occupies a bounded private apron, so every possible
    // connection to a real curb is one step from the rim. Test clockwise
    // and counter-clockwise paths without cutting diagonally across corners.
    pub fn connect(
        &self,
        site: Site,
        owner: &str,
        mark: &Mark,
        yard: &mut Yard,
        path: &mut Vec<Pos>,
    ) -> bool {
        let Some(&last) = path.last() else {
            return false;
        };
        let ring = site.rim(site.margin);
        let sides = self
            .spec
            .relations
            .iter()
            .filter(|r| {
                r.kind == RelationKind::FreightOutside
                    && r.object_id == owner
                    && r.entrance_id.as_ref().is_none_or(|s| s == &mark.id)
            })
            .filter_map(|r| r.side.as_ref().map(|s| (r.required, s)))
            .collect::<Vec<_>>();
        let mut options = Vec::new();
        for &p in &ring {
            for direction in DIRS {
                let road = step(p, direction, 1);
                if !self.report.road_cells.contains(&road) {
                    continue;
                }
                let Some(h) = road_height(self.report, self.cells, road) else {
                    continue;
                };
                if h.abs_diff(last[1]) > 1 {
                    continue;
                }
                let Ok(arcs) = arcs(&ring, xz(last), p) else {
                    continue;
                };
                for arc in arcs {
                    let mut next = path.clone();
                    next.extend(arc.into_iter().skip(1).map(|pt| xyz(pt, last[1])));
                    next.push(xyz(road, h));
                    let mut missed = 0;
                    for &(required, side) in &sides {
                        if !on_side(&yard.plaza, &next, side) {
                            missed += if required { 100 } else { 1 };
                        }
                    }
                    // Prefer the requested side, then fewer corners and a shorter
                    // walk. Coordinate order resolves equivalent connections.
                    let turns = next
                        .windows(3)
                        .filter(|t| t[0][0] != t[2][0] && t[0][2] != t[2][2])
                        .count();
                    options.push((missed, next.len() + 2 * turns, next));
                }
            }
        }
        options.sort_unstable();
        let [lo, hi] = site.bounds();
        for (_, _, candidate) in options {
            let mut paving = BTreeSet::new();
            let valid = candidate.windows(2).all(|w| {
                walk::crossing(w[0], w[1], mark.width, |q, _| {
                    let at = xz(q);
                    let on_road = self.report.road_cells.contains(&at);
                    let reject = || walk::Error {
                        at: q,
                        reason: "卸货通道越界或进入公共平台",
                    };
                    if yard.plaza.contains(&q) {
                        return Err(reject());
                    }
                    if on_road {
                        return if road_height(self.report, self.cells, at) == Some(q[1]) {
                            Ok(())
                        } else {
                            Err(reject())
                        };
                    }
                    if site.contains(at)
                        || [0, 2]
                            .into_iter()
                            .any(|i| q[i] < lo[i] - site.margin || q[i] > hi[i] + site.margin)
                        || yard.pavement.get(&at).is_some_and(|&y| y != q[1])
                    {
                        return Err(reject());
                    }
                    paving.insert(q);
                    Ok(())
                })
                .is_ok()
            });
            if valid {
                for p in paving {
                    yard.pavement.insert(xz(p), p[1]);
                }
                *path = candidate;
                return true;
            }
        }
        false
    }
}
