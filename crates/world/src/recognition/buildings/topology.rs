//! Find bounded walkable spaces before reasoning about solid ownership.
//! Coordinates below are source slots. No projected column ever owns all Y.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const DIRS: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
type Cells = BTreeSet<usize>;
type Portals<'a> = BTreeMap<usize, &'a enclosure::storefront::Gate>;

fn shift(g: &Grid, s: usize, dx: i32, dz: i32) -> Option<usize> {
    let [x, y, z] = g.point(s);
    g.slot([x + dx, y, z + dz])
}
fn clear(g: &Grid, s: usize) -> bool {
    (1..=2).all(|h| g.slots.get(s + h * g.plane) == Some(&0))
}
fn entry(g: &Grid, s: usize) -> bool {
    let a = s + g.plane;
    let b = a + g.plane;
    clear(g, s)
        || g.solid(a) && g.solid(b) && g.name(a).ends_with("_door") && g.name(a) == g.name(b)
}
fn jamb(g: &Grid, s: usize) -> bool {
    (1..=2).all(|h| g.solid(s + h * g.plane) && !g.name(s + h * g.plane).ends_with("_door"))
}

// A two-high aperture with two jambs and an actual lintel can be a portal.
// Do not close open aisles merely because they pass under a roof.
fn throat(g: &Grid, s: usize) -> bool {
    [(1, 0), (0, 1)].into_iter().any(|(x, z)| {
        [-1, 1]
            .into_iter()
            .all(|n| shift(g, s, n * x, n * z).is_some_and(|p| jamb(g, p)))
            && [-1, 1]
                .into_iter()
                .all(|n| shift(g, s, n * z, n * x).is_some_and(|p| clear(g, p)))
    })
}

#[derive(Debug)]
struct Room {
    floor: i32,
    cap: i32,
    inner: Cells,
    shell: Cells,
    entrances: Cells,
    pin: usize,
    levels: usize,
    certain: bool,
    incomplete: bool,
}

fn rooms(
    g: &Grid,
    active: &[bool],
    mass: &Candidate,
    gates: &[enclosure::storefront::Gate],
    work: &mut Work,
) -> Result<Vec<Room>, String> {
    let mut portals = Portals::new();
    for gate in gates {
        for &i in &gate.slots {
            if portals.insert(i, gate).is_some() {
                return Ok(vec![]);
            }
        }
    }
    let mut walk = BTreeMap::new();
    for &s in &mass.cells {
        work.tick()?;
        if !enclosure::footing(g, s) || !clear(g, s) || portals.contains_key(&s) {
            continue;
        }
        let y = g.point(s)[1];
        // The first observed solid above the head must belong to this mass.
        // Stop at missing cells: a higher roof cannot bridge missing data.
        for h in 3..=(g.size[1] - 1 - y).min(24) {
            work.tick()?;
            let k = s + (h as usize) * g.plane;
            if g.slots[k] == 0 {
                continue;
            }
            if active[k] && !enclosure::post(g.name(k)) && (h != 3 || !throat(g, s)) {
                walk.insert(s, y + h);
            }
            break;
        }
    }
    let mut out = Vec::new();
    while let Some((start, top)) = walk.pop_first() {
        let mut zone = BTreeMap::from([(start, top)]);
        let mut queue = VecDeque::from([start]);
        while let Some(s) = queue.pop_front() {
            work.tick()?;
            for (x, z) in DIRS {
                if let Some(n) = shift(g, s, x, z)
                    && let Some(cap) = walk.remove(&n)
                {
                    zone.insert(n, cap);
                    queue.push_back(n);
                }
            }
        }
        // A corridor or gap under a bridge is not evidence of a building.
        if zone.len() < 6
            || !zone.keys().any(|&s| {
                [(1, 0), (0, 1), (1, 1)]
                    .into_iter()
                    .all(|(x, z)| shift(g, s, x, z).is_some_and(|k| zone.contains_key(&k)))
            })
        {
            continue;
        }
        if let Some(r) = envelope(g, active, &zone, &portals, work)? {
            out.push(r);
            if out.len() > MAX_GROUPS {
                return Ok(vec![]);
            }
        }
    }
    Ok(out)
}

// Erode the walkable floor inwards. A maximum of the distance-to-boundary
// field supplies a stable interior pin even for an L-shaped or narrow room.
fn central_pin(g: &Grid, core: &Cells, work: &mut Work) -> Result<usize, String> {
    let mut layer = VecDeque::new();
    let mut seen = Cells::new();
    for &i in core {
        work.tick()?;
        if DIRS
            .iter()
            .any(|&(x, z)| shift(g, i, x, z).is_none_or(|n| !core.contains(&n)))
        {
            layer.push_back(i);
            seen.insert(i);
        }
    }
    let mut pin = *core.first().unwrap();
    while let Some(i) = layer.pop_front() {
        work.tick()?;
        pin = i;
        for (x, z) in DIRS {
            if let Some(n) = shift(g, i, x, z)
                && core.contains(&n)
                && seen.insert(n)
            {
                layer.push_back(n);
            }
        }
    }
    Ok(pin)
}

fn envelope(
    g: &Grid,
    active: &[bool],
    zone: &BTreeMap<usize, i32>,
    portals: &Portals<'_>,
    work: &mut Work,
) -> Result<Option<Room>, String> {
    let inner: Cells = zone.keys().copied().collect();
    let floor = g.point(*inner.first().unwrap())[1];
    let mut rim = BTreeMap::<usize, Vec<(i32, i32)>>::new();
    let mut corners = Cells::new();
    let mut lids = BTreeMap::<i32, usize>::new();
    let mut incomplete = false;
    for (&s, &height) in zone {
        work.tick()?;
        *lids.entry(height).or_default() += 1;
        for (x, z) in DIRS {
            let Some(n) = shift(g, s, x, z) else {
                return Ok(None);
            };
            if !inner.contains(&n) {
                rim.entry(n).or_default().push((x, z));
            }
        }
        for x in [-1, 1] {
            for z in [-1, 1] {
                if let Some(n) = shift(g, s, x, z)
                    && !inner.contains(&n)
                {
                    corners.insert(n);
                }
            }
        }
    }
    let (&cap, &strength) = lids.iter().max_by_key(|(_, n)| *n).unwrap();
    if strength * 2 < inner.len() {
        return Ok(None);
    }
    let rise = (cap - floor) as usize;
    let mut certain = strength == inner.len();
    let mut entrances = Cells::new();
    let mut leaks = 0;
    let mut shell = Cells::new();
    for &s in &inner {
        shell.insert(s);
        shell.insert(s + ((zone[&s] - floor) as usize) * g.plane);
    }
    for s in corners {
        let face = rim.get(&s);
        let gate = portals.get(&s).filter(|p| {
            let (x, z) = p.inside;
            p.height <= rise
                && p.slots
                    .iter()
                    .all(|&k| shift(g, k, x, z).is_some_and(|j| inner.contains(&j)))
        });
        let mut portal = gate.is_some();
        if let Some(gate) = gate {
            entrances.insert(gate.slots[0]);
        }
        let mut sealed = true;
        let mut any = false;
        for h in 0..=rise {
            work.tick()?;
            let k = s + h * g.plane;
            incomplete |= g.slots[k] == UNKNOWN;
            if active[k] {
                shell.insert(k);
                any = true;
            }
            if h == 0 || h >= gate.map_or(3, |p| p.height) {
                sealed &= active[k];
            }
        }
        if face.is_none() {
            // Corners close the masonry ring. At reentrant notches a
            // diagonal-only cell can be empty, but cannot prove closure.
            certain &= any && sealed && jamb(g, s);
            continue;
        }
        if !portal
            && let Some(&[(dx, dz)]) = face.map(Vec::as_slice)
            && entry(g, s)
            && active[s]
            && active[s + 3 * g.plane]
            && let Some(out) = shift(g, s, dx, dz)
            && clear(g, out)
            && [-1, 1]
                .into_iter()
                .all(|t| shift(g, s, dz * t, dx * t).is_some_and(|p| jamb(g, p)))
        {
            // A door into a second covered space is an internal connection.
            // Do not certify two separate buildings on its two sides.
            let exterior = (3..=rise).all(|h| g.slots[out + h * g.plane] == 0);
            if exterior {
                entrances.insert(s);
                portal = true;
            } else {
                certain = false;
            }
        }
        if !sealed || !portal && !jamb(g, s) {
            leaks += 1;
            certain = false;
        }
        let p = g.point(s);
        incomplete |= [0, 2].iter().any(|&a| p[a] == 0 || p[a] + 1 == g.size[a]);
    }
    if rim.len() < 8 || leaks * 4 > rim.len() {
        return Ok(None);
    }
    incomplete |= cap + 1 >= g.size[1];
    let pin = central_pin(g, &inner, work)?;
    Ok(Some(Room {
        floor,
        cap,
        inner,
        shell,
        entrances,
        pin,
        levels: 1,
        certain,
        incomplete,
    }))
}

// Merge only an unambiguous, well-supported stack. If one upper dwelling
// spans two shop footprints keep that dwelling on the common parent.
fn stacks(g: &Grid, rooms: Vec<Room>, work: &mut Work) -> Result<Vec<Room>, String> {
    let mut bodies: Vec<Room> = vec![];
    for upper in rooms {
        let mut overlap = vec![];
        for (i, lower) in bodies.iter().enumerate() {
            work.tick()?;
            if lower.cap != upper.floor {
                continue;
            }
            let mut matched = 0;
            for &s in &upper.inner {
                work.tick()?;
                matched += usize::from(
                    lower
                        .inner
                        .contains(&(s % g.plane + lower.floor as usize * g.plane)),
                );
            }
            if matched > 0 {
                overlap.push((i, matched));
            }
        }
        if let [(i, count)] = overlap.as_slice()
            && count * 5 >= upper.inner.len() * 4
            && count * 5 >= bodies[*i].inner.len() * 4
            && upper.entrances.is_empty()
        {
            let base = &mut bodies[*i];
            base.cap = upper.cap;
            base.levels += 1;
            base.shell.extend(upper.shell);
            base.incomplete |= upper.incomplete;
            base.certain &= upper.certain;
        } else if overlap.is_empty() && !upper.entrances.is_empty() {
            bodies.push(upper);
        } else if overlap.len() > 1 {
            return Ok(vec![]);
        }
    }
    Ok(bodies)
}

// A suspended path can connect two different buildings. Ground paving and
// arbitrary unassigned fragments do not acquire ownership from proximity.
struct Residual {
    touching: BTreeSet<usize>,
    slots: Cells,
    lowest: i32,
    highest: i32,
}

fn residuals(
    g: &Grid,
    mass: &Candidate,
    owners: &BTreeMap<usize, Vec<usize>>,
    work: &mut Work,
) -> Result<Vec<Residual>, String> {
    let mut left: Cells = mass
        .cells
        .iter()
        .copied()
        .filter(|s| !owners.contains_key(s))
        .collect();
    let mut result = vec![];
    while let Some(seed) = left.pop_first() {
        let mut r = Residual {
            touching: Cells::new(),
            slots: Cells::new(),
            lowest: i32::MAX,
            highest: i32::MIN,
        };
        let mut queue = VecDeque::from([seed]);
        while let Some(s) = queue.pop_front() {
            work.tick()?;
            r.slots.insert(s);
            let y = g.point(s)[1];
            r.lowest = r.lowest.min(y);
            r.highest = r.highest.max(y);
            g.neighbors(s, |j| {
                if let Some(ids) = owners.get(&j) {
                    r.touching.extend(ids);
                } else if left.remove(&j) {
                    queue.push_back(j)
                }
            });
        }
        result.push(r);
    }
    Ok(result)
}

fn ornament(name: &str) -> bool {
    enclosure::post(name)
        || name.ends_with("_sign")
        || name.ends_with("_banner")
        || name.ends_with("_trapdoor")
        || name.ends_with("_slab")
        || name.ends_with("_stairs")
        || matches!(
            name,
            "wall_sign" | "flower_pot" | "frame" | "ladder" | "torch" | "wall_torch"
        )
}

pub(super) fn recover(
    g: &Grid,
    active: &[bool],
    old: &[Candidate],
    parent: usize,
    ordinal: usize,
    gates: &[enclosure::storefront::Gate],
    work: &mut Work,
) -> Result<Option<Vec<Candidate>>, String> {
    let mass = &old[0];
    if mass.cells.len() < 64 {
        return Ok(None);
    }
    let rooms = rooms(g, active, mass, gates, work)?;
    let bodies = stacks(g, rooms, work)?;
    if bodies.len() < 2 {
        return Ok(None);
    }
    let mut owners: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (k, room) in bodies.iter().enumerate() {
        for &s in &room.shell {
            work.tick()?;
            owners.entry(s).or_default().push(k);
        }
    }
    // Shared caps and stacked façades are separate pieces of evidence.
    // Preserve the existing independently verified straight-frontage split.
    let equal = bodies
        .iter()
        .all(|b| b.floor == bodies[0].floor && b.cap == bodies[0].cap);
    let share = owners.values().any(|ids| ids.len() > 1);
    let stacked = bodies.iter().all(|b| b.levels >= 2);
    let units = share && equal && !stacked;
    let legacy_complete = old[1..]
        .iter()
        .all(|c| !c.incomplete && c.reasons.is_empty());
    if old.len() > 1
        && (units && legacy_complete
            || !legacy_complete
                && (old[1..].iter().any(|c| c.incomplete)
                    || bodies
                        .iter()
                        .any(|b| !b.certain || b.entrances.len() != 1 || b.incomplete)))
    {
        return Ok(None);
    }
    // Do not let a portal into a second room, or a partial lower storey,
    // convert a previously pending shop into a verified building.
    if old.len() > 1 && bodies.len() != old.len() - 1 {
        return Ok(None);
    }
    let mut residual = vec![];
    let mut disputed = vec![false; bodies.len()];
    let mut frontier = vec![Cells::new(); bodies.len()];
    let mut spaces = vec![];
    for rem in residuals(g, mass, &owners, work)? {
        let ids: Vec<_> = rem.touching.iter().copied().collect();
        if let [i] = ids.as_slice()
            && rem.slots.len() <= 128
            && rem.lowest > bodies[*i].floor
            && rem.highest <= bodies[*i].cap + 1
            && rem.slots.iter().all(|&s| ornament(g.name(s)))
        {
            frontier[*i].extend(rem.slots);
            continue;
        }
        let high = ids.iter().all(|&i| rem.lowest >= bodies[i].floor + 2);
        if ids.len() >= 2 && high && rem.slots.len() >= 2 && rem.highest - rem.lowest <= 3 {
            let b = Bounds::of(g, &rem.slots.iter().copied().collect::<Vec<_>>());
            if b.span(0).min(b.span(2)) <= 4 && b.span(0).max(b.span(2)) >= 2 {
                let mut c = candidate(
                    "space",
                    format!("架空连接 {}", spaces.len() + 1),
                    rem.slots.into_iter().collect(),
                    format!("独立入口之间的狭窄高架连接，接触 {} 个主体", ids.len()),
                );
                c.incomplete = guided::incomplete(g, &c.cells, work)?;
                c.reasons.push("请核对连廊、跨界挑檐和支撑的归属".into());
                spaces.push(c);
                continue;
            }
        }
        // Pavement is allowed to continue outside; vertical or upper
        // unexplained matter must not be silently discarded.
        for &i in &ids {
            if rem.highest > bodies[i].floor || rem.lowest < bodies[i].floor {
                disputed[i] = true;
            }
        }
        if ids.is_empty() || ids.iter().any(|&i| disputed[i]) {
            residual.extend(rem.slots)
        }
    }

    let mut found = vec![];
    for (i, b) in bodies.iter().enumerate() {
        if owners[&b.pin].len() != 1 {
            return Ok(None);
        }
        let shared = b.shell.iter().filter(|s| owners[s].len() > 1).count();
        let extra = guided::attach(g, &b.shell, &frontier[i], &owners, work)?;
        let mut cells: Vec<_> = b.shell.iter().copied().collect();
        if extra.len() != frontier[i].len() {
            disputed[i] = true;
            residual.extend(frontier[i].iter().filter(|s| !extra.contains(s)).copied());
        }
        cells.extend(extra);
        let mut c = candidate(
            if units { "unit" } else { "building" },
            if units {
                format!("沿街单元 {}", i + 1)
            } else {
                format!("建筑 {}", ordinal + i)
            },
            cells,
            format!(
                "室内净空连通，{} 处沿街入口、{} 层独立围护，{} 格共用边界",
                b.entrances.len(),
                b.levels,
                shared
            ),
        );
        c.evidence.push(format!(
            "按楼板净空距离自动定位主体，排除另外 {} 个主体，在 {} 格附件边界做最小割",
            bodies.len() - 1,
            frontier[i].len()
        ));
        c.incomplete = b.incomplete || guided::incomplete(g, &c.cells, work)?;
        if c.incomplete {
            c.reasons
                .push("室内空间邻接未知格或取样边缘，请扩大选区".into())
        }
        if !b.certain || disputed[i] || b.entrances.len() != 1 {
            c.reasons
                .push("请核对局部围护、出入口和未分配的连接".into())
        }
        let mut positive = vec![b.pin];
        let high = b.pin % g.plane + b.cap as usize * g.plane;
        if owners.get(&high).is_some_and(|ids| ids.as_slice() == [i]) {
            positive.push(high);
        }
        let mut border = BTreeMap::<usize, Vec<usize>>::new();
        for s in &b.shell {
            for &j in &owners[s] {
                if j != i && !positive.contains(s) {
                    border.entry(j).or_default().push(*s)
                }
            }
        }
        let mut near = bodies
            .iter()
            .enumerate()
            .filter(|(j, n)| *j != i && !b.shell.contains(&n.pin))
            .collect::<Vec<_>>();
        let center = g.point(b.pin);
        near.sort_by_key(|(j, n)| {
            let q = g.point(n.pin);
            (
                !border.contains_key(j),
                (0..3).map(|a| (center[a] - q[a]).pow(2)).sum::<i32>(),
            )
        });
        // Use one real mid-wall slot per party wall. Never mark the whole
        // perpendicular column or invent a shared slot between detached roofs.
        let negative = near.iter().take(16).map(|(_, n)| n.pin).collect();
        let shared = near
            .iter()
            .take(16)
            .filter_map(|(j, _)| border.get(j).map(|v| v[v.len() / 2]))
            .collect::<Cells>()
            .into_iter()
            .collect();
        c.suggested = Some(SuggestedPins {
            positive,
            negative,
            shared,
        });
        found.push(c);
    }
    if units {
        let mut root = mass.clone();
        for unit in &mut found {
            unit.parent = Some(parent);
        }
        root.evidence
            .push("同层连续屋面按共同主体保留，沿真实室内边界分列单元".into());
        if !residual.is_empty() || found.iter().any(|c| !c.reasons.is_empty()) {
            root.reasons.push("部分单元或连接待复核".into());
        }
        found.insert(0, root);
    } else if !residual.is_empty() {
        let mut rest = candidate(
            "space",
            "未分配结构".into(),
            residual,
            "仅保留其他主体尚未解释的实心格".into(),
        );
        rest.incomplete = mass.incomplete;
        rest.reasons
            .push("可能包含残余建筑、铺装或连接，请复核".into());
        spaces.push(rest);
    }
    found.extend(spaces);
    Ok(Some(found))
}
