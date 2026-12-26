//! Supplement uncertain street components with local floor-to-roof volumes.
//! A common podium is evidence of support, never of shared ownership.
use super::*;
use std::collections::{BTreeMap, BTreeSet};
type Set = BTreeSet<usize>;
const SIDES: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
struct Level {
    floor: usize,
    cap: usize,
    core: Set,
    footprint: Set,
}

fn offset(g: &Grid, s: usize, dx: i32, dz: i32) -> Option<usize> {
    let [x, _, z] = g.point(s);
    g.slot([x + dx, 0, z + dz])
}

// Compute the first observed head cover in a single top-down sweep. An
// unknown cell resets the column, rather than allowing a higher ceiling.
fn levels(g: &Grid, work: &mut Work) -> Result<Vec<Level>, String> {
    let mut lid = vec![None; g.plane];
    let mut found = vec![];
    for y in (0..g.size[1] as usize).rev() {
        let mut walk = BTreeMap::new();
        for (col, upper) in lid.iter_mut().enumerate() {
            work.tick()?;
            let s = col + y * g.plane;
            if g.slots[s] == UNKNOWN {
                *upper = None;
                continue;
            }
            if !g.solid(s) {
                continue;
            }
            if let Some(h) = *upper
                && (3..=24).contains(&(h - y))
                && enclosure::footing(g, s)
                && !foliage(g.name(s))
                && !enclosure::post(g.name(s))
            {
                walk.insert(col, h);
            }
            *upper = (!foliage(g.name(s)) && !fluid(g.name(s)) && !enclosure::post(g.name(s)))
                .then_some(y);
        }
        while let Some((start, cap)) = walk.pop_first() {
            let mut queue = vec![start];
            let mut heights = BTreeMap::from([(cap, 1usize)]);
            let mut head = 0;
            let mut outside = false;
            while head < queue.len() {
                work.tick()?;
                let p = queue[head];
                head += 1;
                for (dx, dz) in SIDES {
                    let Some(j) = offset(g, p, dx, dz) else {
                        outside = true;
                        continue;
                    };
                    if let Some(h) = walk.remove(&j) {
                        *heights.entry(h).or_default() += 1;
                        queue.push(j);
                    }
                }
            }
            if outside || queue.len() < 12 {
                continue;
            }
            let (&cap, &strength) = heights.iter().max_by_key(|&(h, n)| (*n, *h)).unwrap();
            if strength * 5 < queue.len() * 2 {
                continue;
            }
            let core: Set = queue.into_iter().collect();
            let Some(footprint) = outline(g, y, cap, &core, work)? else {
                continue;
            };
            found.push(Level {
                floor: y,
                cap,
                core,
                footprint,
            });
            // Supplemental hypotheses must not displace the primary scan in
            // an overloaded district. Individual crops can still be analysed.
            if found.len() > MAX_GROUPS * 2 {
                return Ok(vec![]);
            }
        }
    }
    found.reverse();
    Ok(found)
}

fn outline(
    g: &Grid,
    y: usize,
    cap: usize,
    core: &Set,
    work: &mut Work,
) -> Result<Option<Set>, String> {
    let b = Bounds::of(g, &core.iter().copied().collect::<Vec<_>>());
    if b.span(0).min(b.span(2)) < 3 {
        return Ok(None);
    }
    let mut footprint = core.clone();
    let mut wall = [0usize; 4];
    let mut supports = Set::new();
    let mut rim = [0usize; 4];
    for &p in core {
        for (k, (dx, dz)) in SIDES.into_iter().enumerate() {
            work.tick()?;
            let Some(i) = offset(g, p, dx, dz) else {
                return Ok(None);
            };
            if core.contains(&i) {
                continue;
            }
            rim[k] += 1;
            let upright = (y + 1..cap)
                .filter(|h| {
                    let s = i + *h * g.plane;
                    g.solid(s) && !foliage(g.name(s)) && !fluid(g.name(s))
                })
                .take(2)
                .count();
            if upright >= 2 {
                wall[k] += 1;
                if g.solid(i + y * g.plane)
                    && g.solid(i + (y + 1) * g.plane)
                    && g.solid(i + (y + 2) * g.plane)
                {
                    supports.insert(i);
                }
            }
            if upright > 0 || g.solid(i + cap * g.plane) {
                footprint.insert(i);
            }
        }
    }
    // Reject canopies, arcades and streets beneath a bridge. A wall on only
    // two sides does not locate the ends of a building.
    if supports.len() < 3
        || wall.iter().sum::<usize>() * 5 < rim.iter().sum::<usize>() * 2
        || (0..4)
            .filter(|&k| wall[k] * 4 >= rim[k] && wall[k] >= 2)
            .count()
            < 3
    {
        return Ok(None);
    }
    let boundary = footprint.clone();
    for &p in core {
        for dx in [-1, 1] {
            for dz in [-1, 1] {
                if let Some(q) = offset(g, p, dx, dz)
                    && offset(g, p, dx, 0).is_some_and(|s| boundary.contains(&s))
                    && offset(g, p, 0, dz).is_some_and(|s| boundary.contains(&s))
                    && (g.solid(q + cap * g.plane) || g.solid(q + (y + 1) * g.plane))
                {
                    footprint.insert(q);
                }
            }
        }
    }
    Ok(Some(footprint))
}

// A double slab may have a one- or two-block service layer. Demand an
// actual chain of solids in the overlap. Avoid grouping two distinct towers
// merely because the roof of a shopping centre lies below them.
fn stacks(g: &Grid, levels: &[Level], work: &mut Work) -> Result<Vec<Vec<usize>>, String> {
    let mut up = vec![vec![]; levels.len()];
    let mut down = vec![vec![]; levels.len()];
    for (i, a) in levels.iter().enumerate() {
        for (j, b) in levels.iter().enumerate().skip(i + 1) {
            work.tick()?;
            if b.floor > a.cap + 2 {
                break;
            }
            if b.floor < a.cap {
                continue;
            }
            let (small, big) = if a.core.len() <= b.core.len() {
                (&a.core, &b.core)
            } else {
                (&b.core, &a.core)
            };
            let mut n = 0;
            for &p in small {
                work.tick()?;
                if big.contains(&p) && (a.cap..=b.floor).all(|h| g.solid(p + h * g.plane)) {
                    n += 1;
                }
            }
            if n * 2 >= small.len() && n * 4 >= big.len() {
                up[i].push(j);
                down[j].push(i);
            }
        }
    }
    let mut groups = vec![];
    let mut used = vec![false; levels.len()];
    for i in 0..levels.len() {
        if used[i] {
            continue;
        }
        let mut group = vec![i];
        let mut k = i;
        while let [j] = up[k].as_slice() {
            if down[*j].len() != 1 || used[*j] {
                break;
            }
            used[*j] = true;
            group.push(*j);
            k = *j;
        }
        groups.push(group);
    }
    Ok(groups)
}

// A stopped floor projection is not a roof boundary. Trace a raised skin
// independently so a clipped overhang cannot become a "complete" crop.
fn cut_roof(g: &Grid, top: &Level, members: &Set, work: &mut Work) -> Result<bool, String> {
    let lower = top.cap.saturating_sub(1) * g.plane;
    let mut queue: Vec<_> = members.range(lower..).copied().collect();
    let mut seen: Set = queue.iter().copied().collect();
    let mut i = 0;
    while i < queue.len() {
        work.tick()?;
        let s = queue[i];
        i += 1;
        let p = g.point(s);
        if p[1] + 1 == g.size[1]
            || [0, 2]
                .into_iter()
                .any(|k| p[k] == 0 || p[k] + 1 == g.size[k])
        {
            return Ok(true);
        }
        g.neighbors(s, |j| {
            if j >= lower
                && g.solid(j)
                && !foliage(g.name(j))
                && !fluid(g.name(j))
                && seen.insert(j)
            {
                queue.push(j);
            }
        });
    }
    Ok(false)
}

fn volume(
    g: &Grid,
    group: &[usize],
    levels: &[Level],
    work: &mut Work,
) -> Result<Option<Candidate>, String> {
    let mut members = Set::new();
    let mut pins = vec![];
    let mut unknown = false;
    let mut contact = 0;
    for (i, &k) in group.iter().enumerate() {
        let level = &levels[k];
        let limit = group.get(i + 1).map_or(level.cap, |&j| levels[j].floor);
        let mut best = None;
        let mut center = [0usize; 2];
        for &p in &level.core {
            let [x, _, z] = g.point(p);
            center[0] += x as usize;
            center[1] += z as usize;
        }
        for &p in &level.footprint {
            for h in level.floor..=limit {
                work.tick()?;
                let s = p + h * g.plane;
                unknown |= g.slots[s] == UNKNOWN;
                if !g.solid(s) || foliage(g.name(s)) || fluid(g.name(s)) {
                    continue;
                }
                members.insert(s);
                if h == level.floor {
                    if level.core.contains(&p) {
                        let depth = SIDES
                            .iter()
                            .filter(|&&(dx, dz)| {
                                offset(g, p, dx, dz).is_some_and(|q| level.core.contains(&q))
                            })
                            .count();
                        let [x, _, z] = g.point(p);
                        let distance = (x as usize * level.core.len()).abs_diff(center[0])
                            + (z as usize * level.core.len()).abs_diff(center[1]);
                        best = best.max(Some((depth, std::cmp::Reverse(distance), s)));
                    }
                    contact += SIDES
                        .iter()
                        .filter(|&&(dx, dz)| {
                            offset(g, p, dx, dz).is_some_and(|q| {
                                !level.footprint.contains(&q) && g.solid(q + h * g.plane)
                            })
                        })
                        .count();
                }
            }
        }
        if let Some((_, _, s)) = best {
            pins.push(s);
        }
    }
    let top = &levels[*group.last().unwrap()];
    // Include an attached parapet or second roof skin, but never follow the
    // top layer laterally onto a neighbouring roof.
    for &p in &top.footprint {
        for h in top.cap + 1..=(top.cap + 3).min(g.size[1] as usize - 1) {
            work.tick()?;
            let s = p + h * g.plane;
            if !members.contains(&(s - g.plane))
                || !g.solid(s)
                || foliage(g.name(s))
                || fluid(g.name(s))
            {
                break;
            }
            members.insert(s);
        }
    }
    if members.len() < 48 || pins.is_empty() {
        return Ok(None);
    }
    if let Some(&p) = pins.last() {
        let high = p % g.plane + top.cap * g.plane;
        if members.contains(&high) {
            pins.push(high);
        }
    }
    let clipped = cut_roof(g, top, &members, work)?;
    let cells: Vec<_> = members.into_iter().collect();
    let mut item = candidate(
        "building",
        "分层围护".into(),
        cells,
        format!(
            "{} 层相互支撑的室内净空，按各层围护收回地板，外侧 {} 处水平连接未沿街面扩张",
            group.len(),
            contact
        ),
    );
    item.floors = Some(group.len());
    item.incomplete = unknown || clipped || guided::incomplete(g, &item.cells, work)?;
    item.reasons
        .push("分层推断，请核对外墙、挑檐和公共底座的归属".into());
    if item.incomplete {
        item.reasons.push("围护触边或含未知格，需要补读".into());
    }
    pins.truncate(16);
    item.suggested = Some(SuggestedPins {
        positive: pins,
        negative: vec![],
        shared: vec![],
    });
    Ok(Some(item))
}

pub(super) fn supplement(
    g: &Grid,
    result: &mut Vec<Candidate>,
    work: &mut Work,
) -> Result<(), String> {
    let levels = levels(g, work)?;
    let groups = stacks(g, &levels, work)?;
    let mut additions: Vec<Candidate> = vec![];
    for group in groups {
        let Some(next) = volume(g, &group, &levels, work)? else {
            continue;
        };
        let mut disputed = false;
        let mut skip = false;
        for old in result.iter().chain(&additions) {
            if old.kind != "building" {
                continue;
            }
            let mut n = 0;
            let (small, big) = if old.cells.len() < next.cells.len() {
                (&old.cells, &next.cells)
            } else {
                (&next.cells, &old.cells)
            };
            for s in small {
                work.tick()?;
                if big.binary_search(s).is_ok() {
                    n += 1;
                }
            }
            if n * 2 < small.len() {
                continue;
            }
            if old.reasons.is_empty() && !old.incomplete
                || old.floors.is_some()
                || n * 10 >= big.len() * 9 && !old.incomplete && group.len() == 1
            {
                skip = true;
                break;
            }
            disputed |=
                old.incomplete || group.len() > 1 || old.cells.len() > next.cells.len() * 3 / 2;
        }
        if !skip && disputed {
            additions.push(next);
            if additions.len() >= 16 || result.len() + additions.len() >= MAX_GROUPS {
                break;
            }
        }
    }
    // Supply other distinct footprints as negative evidence. Interior floor
    // pins are never taken from an overlap or from unobserved columns.
    for i in 0..additions.len() {
        let other: Vec<_> = additions
            .iter()
            .enumerate()
            .filter(|(j, _)| *j != i)
            .filter_map(|(_, c)| c.suggested.as_ref()?.positive.first().copied())
            .filter(|s| additions[i].cells.binary_search(s).is_err())
            .take(8)
            .collect();
        let item = &mut additions[i];
        item.name = format!("分层围护 {} · {} 层", i + 1, item.floors.unwrap());
        item.suggested.as_mut().unwrap().negative = other;
    }
    if !additions.is_empty() {
        separate_street(g, &mut additions, work)?;
    }
    additions.truncate(MAX_GROUPS - result.len());
    result.extend(additions);
    Ok(())
}

// Trace exposed paving horizontally from the edge. The floor below a
// doorway may be walkable from the street but is still part of the house.
// Only cells outside all supported floor footprints can be public paving.
fn separate_street(g: &Grid, items: &mut Vec<Candidate>, work: &mut Work) -> Result<(), String> {
    let mut exterior = guided::paving(g, work)?;
    let mut floor_owner: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let mut floor_heights = Set::new();
    for (i, c) in items.iter().enumerate() {
        let floor = c.cells[0] / g.plane;
        floor_heights.insert(floor);
        for &s in &c.cells {
            work.tick()?;
            exterior[s] = false;
            if s / g.plane == floor {
                floor_owner.entry(s).or_default().push(i);
            }
        }
    }
    let mut shared = vec![];
    for h in floor_heights {
        for start in h * g.plane..(h + 1) * g.plane {
            work.tick()?;
            if !exterior[start] {
                continue;
            }
            exterior[start] = false;
            let mut area = vec![start];
            let mut edge = false;
            let mut contacts: BTreeMap<usize, Set> = BTreeMap::new();
            let mut cursor = 0;
            while cursor < area.len() {
                work.tick()?;
                let s = area[cursor];
                cursor += 1;
                for (dx, dz) in SIDES {
                    let Some(col) = offset(g, s, dx, dz) else {
                        edge = true;
                        continue;
                    };
                    let j = col + h * g.plane;
                    if exterior[j] {
                        area.push(j);
                        exterior[j] = false;
                    } else if let Some(owners) = floor_owner.get(&j) {
                        for &i in owners {
                            contacts.entry(i).or_default().insert(s);
                        }
                    }
                }
            }
            if !edge || area.len() < 12 {
                continue;
            }
            contacts.retain(|_, v| v.len() >= 3);
            for (&i, touch) in &contacts {
                let c = &mut items[i];
                let negative = &mut c.suggested.as_mut().unwrap().negative;
                let mid = *touch.iter().nth(touch.len() / 2).unwrap();
                if negative.len() < 12 && !negative.contains(&mid) {
                    negative.push(mid);
                }
            }
            if contacts.len() >= 2 {
                let mut apron = candidate(
                    "space",
                    "公共铺面".into(),
                    area,
                    format!("同高铺面与 {} 个分层主体相接，单独保留", contacts.len()),
                );
                apron.incomplete = guided::incomplete(g, &apron.cells, work)?;
                apron
                    .reasons
                    .push("外部路面或共用平台，不能归给某一栋建筑".into());
                shared.push(apron);
            }
        }
    }
    items.extend(shared);
    Ok(())
}
