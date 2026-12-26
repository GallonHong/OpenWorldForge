//! Explicit paired doors provide another independent way to close a room.
//! Useful for stepped façades whose lintel does not describe the whole floor.
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashSet};

pub(super) fn paired(g: &Grid, i: usize) -> bool {
    let lower = i + g.plane;
    let upper = lower + g.plane;
    g.solid(lower)
        && g.solid(upper)
        && g.name(lower).ends_with("_door")
        && g.name(lower) == g.name(upper)
}

fn clear(g: &Grid, s: usize) -> bool {
    g.slots[s + g.plane] == 0 && g.slots[s + 2 * g.plane] == 0
}

/// Fill headroom with explicit doors closed. This pass must not constrain
/// the room by a desired footprint: a breach should reach real exterior air.
fn chamber(
    g: &Grid,
    start: usize,
    seen: &mut HashSet<usize>,
    work: &mut Work,
) -> Result<BTreeSet<usize>, String> {
    let mut q = VecDeque::from([start]);
    let mut room = BTreeSet::from([start]);
    let mut clipped = false;
    while let Some(s) = q.pop_front() {
        work.tick()?;
        for (dx, dz) in SIDES {
            let Some(t) = offset(g, s, dx, dz) else {
                clipped = true;
                continue;
            };
            if clear(g, t) && seen.insert(t) {
                room.insert(t);
                q.push_back(t);
            }
        }
    }
    if clipped {
        room.clear();
    }
    Ok(room)
}

fn upright(
    g: &Grid,
    active: &[bool],
    room: &BTreeSet<usize>,
    work: &mut Work,
) -> Result<Option<Candidate>, String> {
    let p = g.plane;
    let at = *room.first().unwrap();
    let floor = g.point(at)[1] as usize;
    let start = (floor + 4) * p;
    let end = g.size[1] as usize;
    let bounds = Bounds::of(g, &room.iter().copied().collect::<Vec<_>>());
    if floor == 0 || bounds.span(0).min(bounds.span(2)) < 3 {
        return Ok(None);
    }
    let Some(seed) = (4..end - floor).map(|h| at + h * p).find(|&s| active[s]) else {
        return Ok(None);
    };
    // The elevated mass must be wholly bounded even if attached by
    // lower paving, fencing or a yard gate to another building.
    let mut cells = BTreeSet::from([seed]);
    let mut tops = BTreeMap::<usize, usize>::new();
    let mut queue = VecDeque::from([seed]);
    while let Some(i) = queue.pop_front() {
        work.tick()?;
        let q = g.point(i);
        if [0, 2]
            .into_iter()
            .any(|k| q[k] == 0 || q[k] + 1 == g.size[k])
            || q[1] + 1 == g.size[1]
        {
            return Ok(None);
        }
        let s = i % p + floor * p;
        let top = tops.entry(s).or_default();
        *top = (*top).max(i / p);
        let mut unknown = false;
        g.neighbors(i, |j| {
            unknown |= g.slots[j] == UNKNOWN;
            if j >= start && active[j] && cells.insert(j) {
                queue.push_back(j);
            }
        });
        if unknown {
            return Ok(None);
        }
    }
    let mut exits = HashSet::new();
    let mut exterior = HashSet::new();
    let mut supported = BTreeSet::new();
    let mut drained = HashSet::new();
    let mut edge = VecDeque::new();
    for &s in room {
        work.tick()?;
        if !tops.contains_key(&s) {
            return Ok(None);
        }
        supported.insert(s);
        for (dx, dz) in SIDES {
            let t = offset(g, s, dx, dz).unwrap();
            if room.contains(&t) {
                continue;
            }
            // A complete barrier at walking height, or both halves of the
            // same native door. An adjacent unknown is not a substitute.
            if !tops.contains_key(&t)
                || !active[t + p]
                || thin(g.name(t + p))
                || g.slots[t + 2 * p] == UNKNOWN
            {
                return Ok(None);
            }
            supported.insert(t);
            if g.name(t + p).ends_with("_door") {
                if !paired(g, t) || !active[t + 3 * p] {
                    return Ok(None);
                }
                let u = offset(g, t, dx, dz).unwrap();
                if clear(g, u) && footing(g, u) {
                    exits.insert(t);
                    exterior.insert(u);
                }
            }
        }
    }
    if exits.is_empty() {
        return Ok(None);
    }
    let mut contacts = HashSet::new();
    for (&s, &top) in &tops {
        work.tick()?;
        // A cover that includes a second building, a broad bridge or a
        // hidden independent wing cannot certify this seed's ownership.
        let near = (-2..=2)
            .any(|x| (-2..=2).any(|z| offset(g, s, x, z).is_some_and(|j| supported.contains(&j))));
        if !near {
            return Ok(None);
        }
        for y in floor..end {
            work.tick()?;
            let i = s % p + y * p;
            if g.slots[i] == UNKNOWN || (y >= floor + 4 && g.solid(i) != cells.contains(&i)) {
                return Ok(None);
            }
        }
        if !active[s] || !footing(g, s) {
            return Ok(None);
        }
        let mut any = false;
        for h in 1..=3 {
            let i = s + h * p;
            if g.solid(i) != active[i] {
                return Ok(None);
            }
            if active[i] {
                any = true;
                if g.name(i).ends_with("_door") && !paired(g, s) {
                    return Ok(None);
                }
                cells.insert(i);
            }
        }
        // A roof-only projection is an eave, not an instruction to keep
        // the displaced pavement below it.
        if any || room.contains(&s) {
            cells.insert(s);
        }
        let mut gap = false;
        for h in 1..=floor {
            work.tick()?;
            let i = s - h * p;
            if g.slots[i] == UNKNOWN || (g.solid(i) && (gap || !footing(g, i))) {
                return Ok(None);
            }
            gap |= g.slots[i] == 0;
        }
        if !footing(g, s % p + top * p) && !g.name(s % p + top * p).ends_with("_stairs") {
            return Ok(None);
        }
        for (dx, dz) in SIDES {
            let t = offset(g, s, dx, dz).unwrap();
            if tops.contains_key(&t) {
                continue;
            }
            if drained.insert(s) {
                edge.push_back(s);
            }
            // An extra full-height face at the perimeter is not severed.
            // A lone trim/post below the upper slab has no roof of its own.
            if (0..=4).any(|h| g.slots[t + h * p] == UNKNOWN) || g.solid(t + 4 * p) {
                return Ok(None);
            }
            if g.solid(t + 3 * p) {
                contacts.insert(t);
            }
        }
    }
    if contacts.iter().any(|&t| {
        SIDES
            .iter()
            .any(|&(x, z)| offset(g, t, x, z).is_some_and(|i| contacts.contains(&i)))
    }) {
        return Ok(None);
    }
    // An exposed step or pitched roof drains to the outside. A punched
    // hole exposing a floor deep inside a taller roof does not.
    while let Some(s) = edge.pop_front() {
        work.tick()?;
        for (dx, dz) in SIDES {
            let j = offset(g, s, dx, dz).unwrap();
            if tops.get(&j).is_some_and(|&y| y >= tops[&s]) && drained.insert(j) {
                edge.push_back(j);
            }
        }
    }
    if !room.iter().all(|s| drained.contains(s)) {
        return Ok(None);
    }
    // At least one doorway must actually lead to a known uncovered
    // landing rather than an internal closet or a neighbouring room.
    let mut q: VecDeque<_> = exterior.iter().copied().collect();
    let mut street = false;
    while let Some(s) = q.pop_front() {
        work.tick()?;
        if !tops.contains_key(&s) {
            if (1..end - floor).all(|h| g.slots[s + h * p] == 0) {
                street = true;
                break;
            }
            continue;
        }
        for (dx, dz) in SIDES {
            let t = offset(g, s, dx, dz).unwrap();
            if clear(g, t) && footing(g, t) && exterior.insert(t) {
                q.push_back(t);
            }
        }
    }
    if !street {
        return Ok(None);
    }
    let mut connected = HashSet::from([seed]);
    let mut q = VecDeque::from([seed]);
    while let Some(s) = q.pop_front() {
        work.tick()?;
        g.neighbors(s, |j| {
            if cells.contains(&j) && connected.insert(j) {
                q.push_back(j);
            }
        });
    }
    // A pavement step may stand beneath an eave without touching the
    // structure at all. Keep the component attached to the elevated mass
    // only if it contains every wall, threshold, indoor floor and roof.
    let excluded = cells.len() - connected.len();
    if excluded > 0 {
        for &i in cells.iter().filter(|s| !connected.contains(s)) {
            work.tick()?;
            let col = i % p + floor * p;
            if i / p > floor + 1
                || supported.contains(&col)
                || exterior.contains(&col)
                || SIDES
                    .iter()
                    .any(|&(dx, dz)| offset(g, col, dx, dz).is_some_and(|s| exits.contains(&s)))
            {
                return Ok(None);
            }
        }
        cells.retain(|s| connected.contains(s));
    }
    let mut c = candidate(
        "building",
        String::new(),
        cells.into_iter().collect(),
        format!("通过成对门扇核对 {} 格封闭室内净空和室外落脚点", room.len()),
    );
    if excluded > 0 {
        c.evidence.push(format!(
            "檐下另有 {excluded} 格低矮铺装或构件，位于室外且不与主体相连，未随楼提取"
        ));
    }
    c.evidence.push(format!(
        "高处主体独立，逐列核对 {} 列顶盖与支撑，外侧低连接不随建筑提取",
        tops.len()
    ));
    Ok(Some(c))
}

pub(super) fn recover(
    g: &Grid,
    active: &[bool],
    members: &[usize],
    claimed: &mut HashSet<usize>,
    work: &mut Work,
) -> Proposals {
    let mut seen = HashSet::new();
    let mut found = vec![];
    for &s in members {
        work.tick()?;
        if claimed.contains(&s) || g.point(s)[1] + 5 >= g.size[1] || !paired(g, s) {
            continue;
        }
        for (x, z) in SIDES {
            if let Some(i) = offset(g, s, x, z)
                && clear(g, i)
                && seen.insert(i)
            {
                let room = chamber(g, i, &mut seen, work)?;
                if room.len() >= 9
                    && let Some(c) = upright(g, active, &room, work)?
                    && c.cells.iter().all(|s| !claimed.contains(s))
                {
                    claimed.extend(c.cells.iter().copied());
                    found.push(c);
                    if found.len() > MAX_GROUPS {
                        return Err("局部建筑超过候选预算".into());
                    }
                }
            }
        }
    }
    Ok(found)
}
