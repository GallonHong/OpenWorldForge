//! Conservative lower-storey attribution for aligned, enclosed bays.
//! Vertical position alone never establishes private ownership.
use super::*;
use audit::slot;
use std::collections::BTreeSet;

fn shaft(g: &Grid, s: usize) -> bool {
    g.solid(s) && matches!(g.name(s), "ladder" | "scaffolding")
}

fn rise(g: &Grid, s: usize) -> Option<(i32, i32)> {
    if !g.solid(s) || !g.name(s).ends_with("_stairs") {
        return None;
    }
    let (_, body) = g.states[g.slots[s]].split_once('[')?;
    let parts = body.strip_suffix(']')?;
    let prop = |key: &str| {
        parts
            .split(',')
            .filter_map(|v| v.split_once('='))
            .find_map(|(k, v)| (k == key).then_some(v))
    };
    // Follow the high face, never just the bounding box of a stair block.
    // Bedrock direction values match the native cabin exporter.
    let dir = match (prop("half"), prop("upside_down_bit")) {
        (Some("bottom"), None) if prop("shape").is_none_or(|v| v == "straight") => prop("facing")?,
        (None, Some("false" | "0")) => prop("weirdo_direction")?,
        _ => return None,
    };
    match dir {
        "east" | "0" => Some((1, 0)),
        "west" | "1" => Some((-1, 0)),
        "south" | "2" => Some((0, 1)),
        "north" | "3" => Some((0, -1)),
        _ => None,
    }
}

/// Consecutive treads can touch along an edge without sharing a voxel face.
/// Join only a directed step, never generic diagonally adjacent solids.
pub(super) fn next_treads(g: &Grid, s: usize, mut visit: impl FnMut(usize)) {
    let Some((dx, dz)) = rise(g, s) else { return };
    let [x, y, z] = g.point(s);
    if let Some(next) = g.slot([x + dx, y + 1, z + dz])
        && rise(g, next).is_some()
    {
        visit(next);
    }
    for (u, v) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
        if let Some(prev) = g.slot([x - u, y - 1, z - v])
            && rise(g, prev) == Some((u, v))
        {
            visit(prev)
        }
    }
}

/// Validate each actual tread, both landings and clearance over the run.
/// The direction may change. A broken run cannot explain a hole in a slab.
fn flight(
    g: &Grid,
    room: Bounds,
    start: usize,
    work: &mut Work,
) -> Result<Option<Vec<usize>>, String> {
    let inside =
        |[x, _, z]: Point| room.lo[0] < x && x < room.hi[0] && room.lo[2] < z && z < room.hi[2];
    let landing = |p: Point| {
        inside(p)
            && g.slot(p).is_some_and(|s| {
                enclosure::footing(g, s)
                    && (1..=2).all(|h| g.slots.get(s + h * g.plane) == Some(&0))
            })
    };
    let mut run = vec![];
    let mut s = start;
    loop {
        work.tick()?;
        let Some((dx, dz)) = rise(g, s) else {
            return Ok(None);
        };
        let p @ [x, y, z] = g.point(s);
        if !inside(p)
            || (run.is_empty() && !landing([x - dx, y - 1, z - dz]))
            || !(1..=2).all(|h| g.slots.get(s + h * g.plane) == Some(&0))
        {
            return Ok(None);
        }
        run.push(s);
        if y == room.hi[1] {
            return Ok(landing([x + dx, y, z + dz]).then_some(run));
        }
        let Some(next) = g.slot([x + dx, y + 1, z + dz]) else {
            return Ok(None);
        };
        s = next;
    }
}

pub(super) fn assign(
    g: &Grid,
    active: &[bool],
    b: Bounds,
    p: &Profile,
    root: &Candidate,
    units: &mut Vec<Candidate>,
    work: &mut Work,
) -> Result<(), String> {
    if units.is_empty() || units.len() + 1 != p.cuts.len() {
        for unit in units {
            unit.reasons.push("下层与沿街分区不对应，归属待核".into());
        }
        return Ok(());
    }
    let parent = units[0].parent;
    let a = p.axis;
    let d = 2 - a;
    let mut cuts = audit::planes(g, active, b, a, work)?;
    // Even when a side wall is breached, keep the observed lower solids
    // visible as a pending proposal. Never infer missing volume as air.
    if cuts.first() != Some(&b.lo[a]) {
        cuts.insert(0, b.lo[a]);
    }
    if cuts.last() != Some(&b.hi[a]) {
        cuts.push(b.hi[a]);
    }
    for (k, w) in cuts.windows(2).enumerate() {
        let mut cells = Vec::new();
        for &s in &root.cells {
            work.tick()?;
            let q = g.point(s);
            if q[1] >= b.lo[1] && q[1] < b.hi[1] && (w[0]..=w[1]).contains(&q[a]) {
                cells.push(s);
            }
        }
        if cells.is_empty() {
            continue;
        }
        let related: Vec<_> = p
            .cuts
            .windows(2)
            .enumerate()
            .filter_map(|(i, r)| (w[0] < r[1] && w[1] > r[0]).then_some(i))
            .collect();
        let mut clear =
            w[1] - w[0] >= 3 && b.span(d) >= 4 && p.cuts.contains(&w[0]) && p.cuts.contains(&w[1]);
        let mut links = vec![false; p.cuts.len() - 1];
        let mut treads = BTreeSet::new();
        let mut gaps = BTreeSet::new();
        for &s in &cells {
            if g.point(s)[1] != b.lo[1] + 1 || rise(g, s).is_none() {
                continue;
            }
            if let Some(run) = flight(g, b.strip(a, w), s, work)? {
                let exit = g.point(*run.last().unwrap())[a];
                if let Some(i) = p.cuts.windows(2).position(|r| r[0] < exit && exit < r[1]) {
                    // Do not infer access across a dividing wall on the street floor.
                    if run.iter().any(|&s| {
                        let q = g.point(s);
                        q[1] + 2 >= b.hi[1] && !(p.cuts[i] < q[a] && q[a] < p.cuts[i + 1])
                    }) {
                        continue;
                    }
                    for t in run {
                        treads.insert(t);
                        if (1..=2).contains(&(b.hi[1] - g.point(t)[1])) {
                            gaps.insert(t % g.plane + b.hi[1] as usize * g.plane);
                        }
                    }
                    links[i] = true;
                }
            }
        }
        let mut unknown = false;
        for u in w[0]..=w[1] {
            for v in b.lo[d]..=b.hi[d] {
                let at = |y| slot(g, a, u, y, v);
                let rim = u == w[0] || u == w[1] || v == b.lo[d] || v == b.hi[d];
                let mut access = !rim;
                for y in b.lo[1]..=b.hi[1] {
                    work.tick()?;
                    let s = at(y);
                    unknown |= g.slots[s] == UNKNOWN;
                    clear &= active[s] == g.solid(s);
                    if rim || y == b.lo[1] {
                        clear &= active[s] && !walkable(g, s);
                    } else {
                        access &= shaft(g, s);
                        // Continuous two-block headroom over the whole lower
                        // core proves horizontal connectivity across the bays.
                        if y <= b.lo[1] + 2 {
                            clear &= g.slots[s] == 0 || shaft(g, s) || treads.contains(&s);
                        }
                    }
                }
                let top = at(b.hi[1]);
                if gaps.contains(&top) && g.slots[top] == 0 {
                    continue;
                }
                if !active[top] || shaft(g, top) || g.name(top).ends_with("_trapdoor") {
                    let bay = p.cuts.windows(2).position(|r| r[0] < u && u < r[1]);
                    if let Some(i) = bay
                        && access
                        && (1..=2).all(|h| walkable(g, at(b.hi[1] + h)))
                    {
                        links[i] = true;
                    } else {
                        clear = false;
                    }
                }
            }
        }
        let verified = clear && !unknown && links.iter().filter(|&&v| v).count() == related.len();
        if verified && !treads.is_empty() {
            for &i in &related {
                units[i].evidence.push(format!(
                    "已核对方向连续的楼梯、两端落点和净空，共 {} 级",
                    treads.len()
                ));
            }
        }
        if let [i] = related.as_slice()
            && verified
        {
            let unit = &mut units[*i];
            unit.evidence.push(format!(
                "独用下层有连续垂直通道及封闭隔墙，随店保留 {} 格",
                cells.len()
            ));
            unit.cells.extend(cells);
            unit.cells.sort_unstable();
            continue;
        }
        let mut space = candidate(
            "space",
            format!(
                "{} {}",
                if verified {
                    "共用下层"
                } else {
                    "下层待核"
                },
                k + 1
            ),
            cells,
            format!(
                "下层跨 {} 个沿街分区，核实 {} 处独立通道",
                related.len(),
                links.iter().filter(|&&v| v).count()
            ),
        );
        space.parent = parent;
        space.incomplete = root.incomplete || unknown;
        if space.incomplete {
            space.reasons.push("下层观测不完整，请补充取样".into());
        }
        if !verified {
            space
                .reasons
                .push("下层围护、净空或通道不明确，未自动分配".into());
        }
        for i in related {
            if verified {
                units[i]
                    .evidence
                    .push("贯通下层已单列为共用空间，不随单店重复提取".into());
            } else {
                units[i].reasons.push("下层归属待核，暂未随店提取".into());
                units[i].incomplete |= unknown;
            }
        }
        units.push(space);
    }
    Ok(())
}
