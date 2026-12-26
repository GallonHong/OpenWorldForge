use super::*;

pub(super) fn inspect(
    w: &Warehouse,
    p: &Prepared,
    ctx: &mut Context<'_>,
    weights: Weights,
) -> Result<Plan> {
    ctx.check()?;
    let mut probe = Probe {
        ctx,
        cells: BTreeMap::new(),
        reserved: BTreeSet::new(),
        solid: BTreeSet::new(),
        footprint: p.site.footprint.iter().copied().collect(),
    };
    for &local in &w.solid {
        let cell = p
            .transform
            .apply_to_world(p.target, local)
            .map_err(|_| Failure::at("coordinate_overflow", p.target))?;
        probe.writable(cell)?;
        probe.solid.insert(cell);
    }
    let mut cut = BTreeSet::new();
    let mut fill = Vec::new();
    let base = p.site.anchor[1];
    // Only the vertical difference from each measured surface is modified.
    // In particular the support underneath the lowest affected cell must exist.
    for &column in &p.site.footprint {
        let surface = site_analysis::admission(probe.ctx.facts, column)
            .map_err(|e| Failure::at(e.reason, at(column, base)))?;
        let ground = surface.ground();
        let support = at(column, ground.min(base));
        if probe.ctx.roads.contains_key(&column) {
            return Err(Failure::at("road_locked", support));
        }
        probe.require(support, Cell::Terrain)?;
        probe.reserved.insert(support);
        if ground.abs_diff(base) as usize > LIMIT.max_output - cut.len() - fill.len() {
            return Err(Failure::at("earthwork_limit", support));
        }
        if ground != base {
            for y in ground.min(base) + 1..=ground.max(base) {
                let cell = at(column, y);
                probe.writable(cell)?;
                if y > ground {
                    probe.require(cell, Cell::Air)?;
                    fill.push(cell)
                } else {
                    probe.require(cell, Cell::Terrain)?;
                    cut.insert(cell);
                }
            }
        }
        // Inspect the actual interior above the footprint, including intentional
        // air cells. A hole between disjoint parts is not part of the footprint.
        for dy in 0..w.size[1] {
            let cell = up(at(column, p.pose.anchor[1]), dy)?;
            if !cut.contains(&cell) {
                probe.require(cell, Cell::Air)?
            }
            probe.reserved.insert(cell);
        }
    }
    // Overhangs can project outside the foundation but must still be free.
    for cell in probe.solid.iter().copied().collect::<Vec<_>>() {
        if !cut.contains(&cell) {
            probe.require(cell, Cell::Air)?
        }
    }
    let path = routing::route(&mut probe, &p.doors, &cut)?;
    let pave = path[..path.len() - 1].to_vec();
    let mut writes = Selection::empty();
    for &cell in cut.iter().chain(&fill).chain(&pave).chain(&probe.solid) {
        writes
            .insert_checked(cell, LIMIT.max_output)
            .map_err(|_| Failure::at(EXHAUSTED, cell))?;
    }
    // Reuse the same integer scoring as the broad phase, now with real paving
    // length, including detours, and independently counted cut/fill.
    let measurement = Candidate {
        id: p.pose.id.clone(),
        anchor: p.site.anchor,
        distance: pave.len() as u32,
        earthwork: (cut.len() + fill.len()) as u32,
        conflict: None,
    };
    let score = site_analysis::rank(&[measurement], weights)
        .map_err(|_| Failure::new("invalid_request"))?[0]
        .total
        .ok_or(Failure::new("invalid_request"))?;
    Ok(Plan {
        pose: p.pose.clone(),
        asset_target: p.target,
        asset_cells: probe.solid.into_iter().collect(),
        entrances: p.doors.iter().map(|d| d.at).collect(),
        path,
        cut: cut.into_iter().collect(),
        fill,
        pave,
        reads: probe.cells.into_keys().collect(),
        writes: writes.iter().collect(),
        reserved: probe.reserved.into_iter().collect(),
        score,
    })
}
