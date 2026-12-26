//! Locate an actual opening in a wall, then temporarily close ONLY its
//! observed walkable cross-section during the interior flood. The barrier
//! is never a voxel in the candidate and never reaches a saved structure.
use super::*;

#[derive(Clone)]
pub(in crate::recognition::buildings) struct Gate {
    pub(in crate::recognition::buildings) slots: Vec<usize>,
    pub(in crate::recognition::buildings) height: usize,
    pub(in crate::recognition::buildings) inside: (i32, i32),
}
pub(super) fn sign(name: &str) -> bool {
    name.ends_with("_wall_sign")
        || name.ends_with("_hanging_sign")
        || matches!(name, "wall_sign" | "wall_banner" | "wall_torch")
}
pub(super) fn trim(name: &str) -> bool {
    sign(name)
        || name.ends_with("_slab")
        || name.ends_with("_stairs")
        || name.ends_with("_trapdoor")
        || name.ends_with("_carpet")
}
fn wall(g: &Grid, k: usize) -> bool {
    footing(g, k)
        && !post(g.name(k))
        && !fluid(g.name(k))
        && !sign(g.name(k))
        && !g.name(k).ends_with("_door")
}
fn opening(
    g: &Grid,
    active: &[bool],
    left: usize,
    axis: (i32, i32),
    work: &mut Work,
) -> Result<Option<Gate>, String> {
    let p = g.plane;
    let max_h = (g.size[1] - g.point(left)[1] - 1).min(6);
    if max_h < 3
        || !wall(g, left)
        || !(1..=3).all(|h| active[left + h * p] && wall(g, left + h * p))
    {
        return Ok(None);
    }
    let (u, v) = axis;
    let mut slots = vec![];
    for width in 1..=13 {
        work.tick()?;
        let Some(k) = offset(g, left, u * width, v * width) else {
            return Ok(None);
        };
        if !active[k] || !wall(g, k) {
            return Ok(None);
        }
        if (1..=2).all(|h| g.slots[k + h * p] == 0) {
            slots.push(k);
            continue;
        }
        if slots.len() < 2 {
            return Ok(None);
        }
        for height in 3..=max_h as usize {
            work.tick()?;
            if !(1..=height).all(|h| {
                active[k + h * p]
                    && wall(g, k + h * p)
                    && active[left + h * p]
                    && wall(g, left + h * p)
            }) {
                return Ok(None);
            }
            if slots.iter().all(|&i| {
                active[i + height * p]
                    && wall(g, i + height * p)
                    && (1..height).all(|h| g.slots[i + h * p] == 0)
            }) {
                return Ok(Some(Gate {
                    slots,
                    height,
                    inside: (0, 0),
                }));
            }
        }
        break;
    }
    Ok(None)
}

// Require a known approach outside and a supported landing inside. A
// covered passage between two rooms does not qualify as a street entrance.
fn approach(g: &Grid, gate: &Gate, dx: i32, dz: i32) -> bool {
    let plane = g.plane;
    gate.slots.iter().all(|&s| {
        let Some(inside) = offset(g, s, dx, dz) else {
            return false;
        };
        if !footing(g, inside) || !(1..=2).all(|h| g.slots[inside + h * plane] == 0) {
            return false;
        }
        for d in 1..=3 {
            let Some(out) = offset(g, s, -dx * d, -dz * d) else {
                return false;
            };
            if !(1..=2).all(|h| g.slots[out + h * plane] == 0) {
                return false;
            }
            if d == 1
                && !(footing(g, out)
                    || out >= plane && g.slots[out] == 0 && footing(g, out - plane))
            {
                return false;
            }
            // An awning can span up to two columns. The first unroofed
            // exterior column is enough even if a second façade is nearby.
            if (out + 3 * plane..g.slots.len())
                .step_by(plane)
                .all(|i| g.slots[i] == 0)
            {
                return true;
            }
        }
        false
    })
}

fn interior(
    g: &Grid,
    active: &[bool],
    gate: &Gate,
    dx: i32,
    dz: i32,
    work: &mut Work,
) -> Result<Option<BTreeSet<usize>>, String> {
    let start = offset(g, gate.slots[0], dx, dz).unwrap();
    let mut queue = VecDeque::from([start]);
    let mut room = BTreeSet::from([start]);
    let p = g.plane;
    let mut uncovered = 0;
    while let Some(s) = queue.pop_front() {
        work.tick()?;
        if room.len() > 8192 || (g.slots[s] != 0 && (!active[s] || !footing(g, s))) {
            return Ok(None);
        }
        let mut covered = false;
        for h in 3..=(g.size[1] - 1 - g.point(s)[1]).min(24) as usize {
            work.tick()?;
            let i = s + h * p;
            if g.slots[i] == UNKNOWN {
                return Ok(None);
            }
            if active[i] && !post(g.name(i)) && !sign(g.name(i)) && !fluid(g.name(i)) {
                covered = true;
                break;
            }
        }
        // Bound expensive rejected floods on streets with a long arcade.
        if !covered {
            uncovered += 1;
            if uncovered > 16 {
                return Ok(None);
            }
        }
        for (u, v) in SIDES {
            let Some(n) = offset(g, s, u, v) else {
                return Ok(None);
            };
            if gate.slots.contains(&n) {
                continue;
            }
            let eye = n + 2 * p;
            if g.slots[eye] == UNKNOWN {
                return Ok(None);
            }
            if g.slots[eye] == 0 && room.insert(n) {
                queue.push_back(n);
            }
        }
    }
    // An open sky patch is never silently replaced with a ceiling.
    if room.len() < 8 || uncovered * 5 > room.len() {
        return Ok(None);
    }
    Ok(Some(room))
}

pub(in crate::recognition::buildings) fn gates(
    g: &Grid,
    active: &[bool],
    root: &Candidate,
    work: &mut Work,
) -> Result<Vec<Gate>, String> {
    let mut out = vec![];
    for &s in &root.cells {
        work.tick()?;
        for axis in [(1, 0), (0, 1)] {
            let Some(mut gate) = opening(g, active, s, axis, work)? else {
                continue;
            };
            let (dx, dz) = (axis.1, axis.0);
            let front = approach(g, &gate, dx, dz);
            let back = approach(g, &gate, -dx, -dz);
            if front != back {
                gate.inside = if front { (dx, dz) } else { (-dx, -dz) };
                out.push(gate);
                if out.len() > 256 {
                    return Err("敞开店面线索过多，请缩小街区".into());
                }
            }
        }
    }
    Ok(out)
}

pub(super) fn recover(g: &Grid, active: &[bool], gates: &[Gate], work: &mut Work) -> Proposals {
    let mut claims = HashSet::new();
    let mut found = vec![];
    for gate in gates {
        let (dx, dz) = gate.inside;
        let Some(room) = interior(g, active, gate, dx, dz, work)? else {
            continue;
        };
        if let Some(shell) = Shell::at(g, active, room, Some(gate.clone()), work)?
            && let Some(c) = shell.verify(g, active, work)?
            && c.cells.iter().all(|i| !claims.contains(i))
        {
            claims.extend(c.cells.iter().copied());
            found.push(c);
            if found.len() > MAX_GROUPS {
                return Err("局部候选超过预算".into());
            }
        }
    }
    Ok(found)
}
