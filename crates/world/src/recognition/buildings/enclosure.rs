//! A second, local proof for masses joined to streets. Seek a closed section
//! at lintel height, not a nearly full slab spanning the entire source window.
//! All sets below contain original snapshot slots, never synthesized blocks.
use super::*;
#[path = "doors.rs"]
mod doors;
pub(super) mod storefront;
use std::collections::{BTreeSet, HashSet};

fn offset(g: &Grid, i: usize, dx: i32, dz: i32) -> Option<usize> {
    let [x, y, z] = g.point(i);
    g.slot([x + dx, y, z + dz])
}

fn thin(name: &str) -> bool {
    name.ends_with("_fence")
        || name.ends_with("_wall")
        || matches!(name, "fence" | "iron_bars" | "chain" | "cobblestone_wall")
}

pub(super) fn post(name: &str) -> bool {
    thin(name)
        || matches!(
            name,
            "lantern" | "soul_lantern" | "glowstone" | "sea_lantern" | "redstone_lamp"
        )
}

pub(super) fn footing(g: &Grid, s: usize) -> bool {
    g.solid(s)
        && !thin(g.name(s))
        && !matches!(
            g.name(s),
            "water" | "lava" | "flowing_water" | "flowing_lava" | "ladder" | "scaffolding"
        )
        && !g.name(s).ends_with("_trapdoor")
        && !g.name(s).ends_with("_stairs")
}

const SIDES: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];

/// Fill the known air section above the two-block door opening. A side
/// leading out of the sample is not a wall. Unknown never joins the fill.
fn chamber(
    g: &Grid,
    seed: usize,
    seen: &mut [bool],
    work: &mut Work,
) -> Result<BTreeSet<usize>, String> {
    let mut open = false;
    let mut room = BTreeSet::new();
    let mut queue = VecDeque::from([seed]);
    seen[seed] = true;
    while let Some(i) = queue.pop_front() {
        work.tick()?;
        room.insert(i);
        for (dx, dz) in SIDES {
            let Some(j) = offset(g, i, dx, dz) else {
                open = true;
                continue;
            };
            if !seen[j] && g.slots[j + 3 * g.plane] == 0 {
                seen[j] = true;
                queue.push_back(j);
            }
        }
    }
    if open {
        room.clear();
    }
    Ok(room)
}

/// A low, one-column-wide return wall or a freestanding post may abut the
/// outside of an intact wall. Do not cut bridges, wide annexes or tall walls.
fn weak(g: &Grid, out: usize, h: usize, dx: i32, dz: i32) -> bool {
    let s = out + h * g.plane;
    let narrow = |i| {
        [-1, 1]
            .into_iter()
            .all(|sign| offset(g, i, dz * sign, dx * sign).is_some_and(|v| g.slots[v] == 0))
    };
    if !narrow(s) {
        return false;
    }
    if thin(g.name(s)) {
        return true;
    }
    // A same-material garden wall must continue perpendicularly, no
    // wider than one cell and below the lintel on both columns.
    h <= 2
        && g.slots[out + 3 * g.plane] == 0
        && offset(g, out, dx, dz).is_some_and(|v| {
            g.solid(v + h * g.plane) && narrow(v + h * g.plane) && g.slots[v + 3 * g.plane] == 0
        })
}

struct Shell {
    floor: i32,
    room: BTreeSet<usize>,
    footprint: BTreeSet<usize>,
    weak_contacts: usize,
    gate: Option<storefront::Gate>,
    fittings: BTreeSet<usize>,
    missing_floor: usize,
}

impl Shell {
    fn at(
        g: &Grid,
        active: &[bool],
        room: BTreeSet<usize>,
        gate: Option<storefront::Gate>,
        work: &mut Work,
    ) -> Result<Option<Self>, String> {
        if room.len() < 6 {
            return Ok(None);
        }
        let mut footprint = room.clone();
        let mut floor = 0;
        for &i in &room {
            work.tick()?;
            let [x, y, z] = g.point(i);
            floor = y;
            if y == 0 || x < 2 || z < 2 || x + 2 >= g.size[0] || z + 2 >= g.size[2] {
                return Ok(None);
            }
            for dx in -1..=1 {
                for dz in -1..=1 {
                    let s = offset(g, i, dx, dz).unwrap();
                    // A re-entrant corner may have open air diagonally
                    // across the wall. Never round an L-shaped floor out.
                    if dx == 0 || dz == 0 || g.slots[s + 3 * g.plane] != 0 {
                        footprint.insert(s);
                    }
                }
            }
        }
        let mut entrance = None;
        let mut fittings = BTreeSet::new();
        let mut free = HashSet::new();
        let mut doors = vec![];
        let mut weak_contacts = 0;
        let mut missing_floor = 0;
        for &i in &footprint {
            work.tick()?;
            if gate.is_some() && room.contains(&i) && g.slots[i] == 0 {
                // An observed hole is evidence, not a request to cap a stairwell.
                // Require surrounding floor support. Never use unknown cells.
                if !SIDES.iter().all(|&(dx, dz)| {
                    offset(g, i, dx, dz).is_some_and(|j| active[j] && footing(g, j))
                }) {
                    return Ok(None);
                }
                missing_floor += 1;
                if missing_floor * 10 > room.len() {
                    return Ok(None);
                }
                continue;
            }
            if !active[i] || !footing(g, i) {
                return Ok(None);
            }
            let passable = (1..=2).all(|h| walkable(g, i + h * g.plane));
            if (1..=2)
                .any(|h| g.solid(i + h * g.plane) && g.name(i + h * g.plane).ends_with("_door"))
                && !doors::paired(g, i)
            {
                return Ok(None);
            }
            if room.contains(&i) {
                if passable {
                    free.insert(i);
                }
                continue;
            }
            // An unobserved side, a thin fence enclosure, or an open window
            // cannot establish the wall required for this independent path.
            let lintel = gate
                .as_ref()
                .filter(|p| p.slots.contains(&i))
                .map_or(3, |p| p.height);
            if !active[i + lintel * g.plane] || !footing(g, i + lintel * g.plane) {
                return Ok(None);
            }
            if !passable && !(1..=2).all(|h| active[i + h * g.plane] && footing(g, i + h * g.plane))
            {
                return Ok(None);
            }
            let mut door = false;
            for (dx, dz) in SIDES {
                let out = offset(g, i, dx, dz).unwrap();
                if footprint.contains(&out) {
                    continue;
                }
                let inner = offset(g, i, -dx, -dz).unwrap();
                if passable && room.contains(&inner) {
                    if !(1..=2).all(|h| g.slots[out + h * g.plane] == 0)
                        || !(footing(g, out)
                            || floor > 0 && g.slots[out] == 0 && footing(g, out - g.plane))
                    {
                        return Ok(None);
                    }
                    doors.push(i);
                    door = true;
                    entrance = Some(inner);
                }
                for h in 1..=3 {
                    let s = out + h * g.plane;
                    if g.slots[s] == UNKNOWN {
                        return Ok(None);
                    }
                    if g.solid(s) {
                        if gate.is_some() && h == 3 && active[s] && storefront::trim(g.name(s)) {
                            // Include attached awnings during the roof walk.
                            continue;
                        }
                        if gate.is_some()
                            && !passable
                            && active[s]
                            && storefront::sign(g.name(s))
                            && offset(g, s, dx, dz).is_some_and(|k| g.slots[k] == 0)
                        {
                            fittings.insert(s);
                            continue;
                        }
                        if !weak(g, out, h, dx, dz) {
                            return Ok(None);
                        }
                        weak_contacts += 1;
                    }
                }
            }
            if passable && !door {
                return Ok(None);
            }
        }
        let Some(start) = entrance.filter(|s| free.remove(s)) else {
            return Ok(None);
        };
        if let Some(p) = &gate {
            if doors.len() != p.slots.len() || doors.iter().any(|i| !p.slots.contains(i)) {
                return Ok(None);
            }
        } else if doors.len() > 2
            || (doors.len() == 2
                && !SIDES
                    .iter()
                    .any(|&(dx, dz)| offset(g, doors[0], dx, dz) == Some(doors[1])))
        {
            return Ok(None);
        }
        let mut queue = VecDeque::from([start]);
        let mut reached = vec![];
        while let Some(i) = queue.pop_front() {
            work.tick()?;
            reached.push(i);
            g.neighbors(i, |j| {
                if free.remove(&j) {
                    queue.push_back(j);
                }
            });
        }
        let extent = Bounds::of(g, &reached);
        if !free.is_empty() || reached.len() < 6 || extent.span(0).min(extent.span(2)) < 2 {
            return Ok(None);
        }
        Ok(Some(Self {
            floor,
            room,
            footprint,
            weak_contacts,
            gate,
            fittings,
            missing_floor,
        }))
    }

    fn verify(
        &self,
        g: &Grid,
        active: &[bool],
        work: &mut Work,
    ) -> Result<Option<Candidate>, String> {
        let mut cells = self.fittings.clone();
        let mut roof = VecDeque::new();
        let mut tops = std::collections::BTreeMap::new();
        let mut band = HashSet::new();
        let p = g.plane;
        let eaves_start = if self.gate.is_some() { 3 } else { 4 };
        let mut missing_roof = 0;
        for &col in &self.footprint {
            // A suspended floor with further observed geometry beneath is
            // not evidence for a separate ground-level shop.
            let mut void = false;
            for h in 1..=self.floor as usize {
                work.tick()?;
                let s = col - h * p;
                if g.slots[s] == UNKNOWN || (g.solid(s) && (void || !footing(g, s))) {
                    return Ok(None);
                }
                void |= g.slots[s] == 0;
            }
            let mut top = 0;
            for h in 0..(g.size[1] - self.floor) as usize {
                work.tick()?;
                let s = col + h * p;
                if g.slots[s] == UNKNOWN || g.solid(s) != active[s] {
                    return Ok(None);
                }
                if active[s] {
                    cells.insert(s);
                    top = h;
                    if h >= eaves_start {
                        roof.push_back(s);
                    }
                }
            }
            if top < 4 && self.gate.is_some() && self.room.contains(&col) {
                missing_roof += 1;
                if missing_roof * 5 > self.room.len() {
                    return Ok(None);
                }
            } else if top < 4 || self.floor + top as i32 == g.size[1] - 1 {
                return Ok(None);
            }
            tops.insert(col, top);
            for dx in -2..=2 {
                for dz in -2..=2 {
                    if let Some(s) = offset(g, col, dx, dz) {
                        band.insert(s % p);
                    }
                }
            }
        }
        for &s in &self.room {
            work.tick()?;
            let top = tops[&s];
            if top < 4 {
                continue;
            }
            if !footing(g, s + top * p) && !g.name(s + top * p).ends_with("_stairs") {
                return Ok(None);
            }
            if SIDES.iter().any(|&(x, z)| {
                let neighbor = tops[&offset(g, s, x, z).unwrap()];
                neighbor >= 4 && top.abs_diff(neighbor) > 1
            }) {
                return Ok(None);
            }
        }
        // Grow the eaves on actual connected members, with a two-column
        // bound. An attachment continuing beyond this band is not clipped.
        let body = cells.len();
        let first = (self.floor as usize + eaves_start) * p;
        while let Some(i) = roof.pop_front() {
            work.tick()?;
            let q = g.point(i);
            if [0, 2]
                .into_iter()
                .any(|k| q[k] == 0 || q[k] == g.size[k] - 1)
                || q[1] == g.size[1] - 1
            {
                return Ok(None);
            }
            let mut joined = false;
            g.neighbors(i, |j| {
                if g.slots[j] == UNKNOWN {
                    joined = true;
                    return;
                }
                if !active[j] || cells.contains(&j) {
                    return;
                }
                // A post rising through an upper wall's outside face is
                // still external if its column is a continuous thin stem.
                let base = (self.floor as usize + 1) * p + j % p;
                if j >= first
                    && !self.footprint.contains(&(base - p))
                    && (0..3).all(|k| g.solid(base + k * p) && thin(g.name(base + k * p)))
                    && (thin(g.name(j))
                        || matches!(
                            g.name(j),
                            "lantern"
                                | "soul_lantern"
                                | "glowstone"
                                | "sea_lantern"
                                | "redstone_lamp"
                        ))
                {
                    return;
                }
                if j < first || !band.contains(&(j % p)) {
                    joined = true;
                    return;
                }
                cells.insert(j);
                roof.push_back(j);
            });
            if joined {
                return Ok(None);
            }
        }
        // Missing or unrelated floating roofs cannot be joined by projection.
        let mut seen = HashSet::from([*cells.first().unwrap()]);
        let mut queue = VecDeque::from([*cells.first().unwrap()]);
        while let Some(i) = queue.pop_front() {
            work.tick()?;
            g.neighbors(i, |j| {
                if cells.contains(&j) && seen.insert(j) {
                    queue.push_back(j);
                }
            });
        }
        if seen.len() != cells.len() {
            return Ok(None);
        }
        let extra = cells.len() - body;
        let mut c = candidate(
            "building",
            String::new(),
            cells.into_iter().collect(),
            format!(
                "独立围护复核通过，入口连通 {} 格室内净空，{} 列有支撑和顶盖",
                self.room.len(),
                self.footprint.len()
            ),
        );
        c.evidence.push(format!(
            "按墙线扣除室外铺装和 {} 处细柱接触，保留 {} 格出檐",
            self.weak_contacts, extra
        ));
        if let Some(gate) = &self.gate {
            if self.missing_floor + missing_roof > 0 {
                c.evidence[0] = "按已观测的门柱与外墙保留实际成员，未修补缺口".into();
                c.reasons.push(format!(
                    "底板有 {} 处缺口、屋顶有 {} 列敞开，请复核天井或楼梯归属",
                    self.missing_floor, missing_roof
                ));
            }
            if let Some(&pin) = self.room.iter().find(|&&i| active[i] && tops[&i] >= 4) {
                c.suggested = Some(SuggestedPins {
                    positive: vec![pin, pin + tops[&pin] * p],
                    negative: vec![],
                    shared: vec![],
                });
            }
            c.evidence.push(format!(
                "敞开店面宽 {} 格、净高 {} 格，门柱、连续过梁与外侧落脚处均已核对",
                gate.slots.len(),
                gate.height - 1
            ));
        }
        Ok(Some(c))
    }
}

pub(super) fn recover(
    g: &Grid,
    active: &[bool],
    root: &Candidate,
    seen: &mut [bool],
    gates: &[storefront::Gate],
    work: &mut Work,
) -> Proposals {
    let mut found = Vec::new();
    let mut claimed = HashSet::new();
    for &i in &root.cells {
        work.tick()?;
        if seen[i]
            || g.point(i)[1] + 5 >= g.size[1]
            || !(1..=3).all(|h| g.slots[i + h * g.plane] == 0)
        {
            continue;
        }
        let room = chamber(g, i, seen, work)?;
        if let Some(shell) = Shell::at(g, active, room, None, work)?
            && let Some(c) = shell.verify(g, active, work)?
            && c.cells.iter().all(|s| !claimed.contains(s))
        {
            claimed.extend(c.cells.iter().copied());
            found.push(c);
            if found.len() > MAX_GROUPS {
                return Err("局部建筑超过候选预算".into());
            }
        }
    }
    found.extend(doors::recover(g, active, &root.cells, &mut claimed, work)?);
    // A framed but open entrance can be wider or higher than a door.
    // Preserve stronger, previously verified enclosures unchanged.
    if found.is_empty() {
        found = storefront::recover(g, active, gates, work)?;
    }
    Ok(found)
}
