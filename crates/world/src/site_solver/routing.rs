use super::*;
use std::collections::VecDeque;

fn clear(probe: &mut Probe<'_, '_>, cell: Point, cut: &BTreeSet<Point>) -> Result<()> {
    if probe.solid.contains(&cell) {
        return Err(Failure::at("clearance_blocked", cell));
    }
    if !cut.contains(&cell) {
        probe.require(cell, Cell::Air)?
    }
    Ok(())
}

fn tread(
    probe: &mut Probe<'_, '_>,
    column: Xz,
    from: Point,
    cut: &BTreeSet<Point>,
) -> Result<Point> {
    let hint = at(column, from[1]);
    if probe.footprint.contains(&column) {
        return Err(Failure::at("clearance_blocked", hint));
    }
    let surface = site_analysis::admission(probe.ctx.facts, column).map_err(|e| {
        Failure::at(
            if e.reason == "unknown_column" {
                MISSING
            } else {
                e.reason
            },
            hint,
        )
    })?;
    let cell = at(column, surface.ground());
    if probe.solid.contains(&cell) {
        return Err(Failure::at("clearance_blocked", cell));
    }
    if cell[1].abs_diff(from[1]) > 1 {
        return Err(Failure::at("slope_limit", cell));
    }
    let goal = probe.ctx.roads.get(&column) == Some(&cell);
    if !goal {
        probe.writable(cell)?;
    }
    if !goal || probe.get(cell)? != Cell::Road {
        probe.require(cell, Cell::Terrain)?
    }
    for h in 1..=2 {
        clear(probe, up(cell, h)?, cut)?
    }
    // Stepping up or down also needs headroom over the lower tread.
    if cell[1] != from[1] {
        let low = if cell[1] < from[1] { cell } else { from };
        clear(probe, up(low, 3)?, cut)?;
    }
    Ok(cell)
}

fn reserve(probe: &mut Probe<'_, '_>, tread: Point) -> Result<()> {
    for dy in 0..=2 {
        probe.reserved.insert(up(tread, dy)?);
    }
    Ok(())
}
fn reserve_step(probe: &mut Probe<'_, '_>, a: Point, b: Point) -> Result<()> {
    if a[1] != b[1] {
        probe
            .reserved
            .insert(up(if a[1] < b[1] { a } else { b }, 3)?);
    }
    Ok(())
}

/// Multi-source breadth-first search. Every entrance must be open at its
/// threshold, even if another door supplies the shortest connection.
pub(super) fn route(
    probe: &mut Probe<'_, '_>,
    doors: &[Entrance],
    cut: &BTreeSet<Point>,
) -> Result<Vec<Point>> {
    let mut pending = VecDeque::new();
    let mut parent = BTreeMap::<Xz, Option<Point>>::new();
    for d in doors {
        for dy in 1..=2 {
            clear(probe, up(d.at, dy)?, cut)?
        }
        let landing = offset(d.at, at(d.out, 0))?;
        let start = tread(probe, xz(landing), d.at, cut).map_err(|mut e| {
            if matches!(
                e.code,
                "clearance_blocked" | "unsupported_ground" | "outside_range" | "outside_selection"
            ) {
                e.code = "all_entrances_blocked"
            }
            e
        })?;
        reserve(probe, d.at)?;
        reserve(probe, start)?;
        reserve_step(probe, d.at, start)?;
        if parent.insert(xz(start), None).is_none() {
            pending.push_back(start);
        }
    }
    let mut unknown = None;
    let mut blocked = None;
    while let Some(p) = pending.pop_front() {
        probe.ctx.check()?;
        if probe.ctx.checked >= probe.ctx.max_nodes {
            return Err(Failure::at(EXHAUSTED, p));
        }
        probe.ctx.checked += 1;
        if probe.ctx.roads.get(&xz(p)) == Some(&p) {
            let mut path = vec![p];
            let mut cur = p;
            while let Some(prev) = parent[&xz(cur)] {
                reserve_step(probe, prev, cur)?;
                path.push(prev);
                cur = prev;
            }
            path.reverse();
            for &cell in &path {
                reserve(probe, cell)?
            }
            return Ok(path);
        }
        for delta in [[-1, 0, 0], [0, 0, -1], [0, 0, 1], [1, 0, 0]] {
            let column = xz(offset(p, delta)?);
            if parent.contains_key(&column)
                || probe.footprint.contains(&column)
                || !probe.ctx.facts.valid_range.contains(column)
            {
                continue;
            }
            match tread(probe, column, p, cut) {
                Ok(next) => {
                    parent.insert(column, Some(p));
                    pending.push_back(next);
                }
                Err(e) if e.fatal() => return Err(e),
                Err(e) if e.code == MISSING => {
                    unknown.get_or_insert(e);
                }
                Err(e) => {
                    blocked.get_or_insert(e);
                }
            }
        }
    }
    if let Some(e) = unknown {
        return Err(e);
    }
    Err(Failure::at(
        "no_path",
        blocked.and_then(|e| e.at).unwrap_or(doors[0].at),
    ))
}
