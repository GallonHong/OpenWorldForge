//! Optional, independent walking connections. A mandatory fire-safe outdoor
//! alternative is verified separately; a shortcut can never excuse its loss.
use super::*;
use building::material;
use layout::Context;

fn benefit(use_: Use, base: u32, proposed: u32, footprint: u32, trees: u32) -> i64 {
    let burden = proposed.saturating_add(30);
    i64::from(base.saturating_sub(burden)) * i64::from(trips::demand(use_))
        - i64::from(footprint) * 105
        - i64::from(trees) * 300
}
struct Proposal {
    net: i64,
    id: String,
    path: Vec<Pos>,
    cells: Vec<Pos>,
    saving: u32,
}
pub(super) fn evaluate(
    ctx: &Context<'_>,
    report: &mut Report,
    review: &mut Review,
    cells: &mut [LandscapeColumn],
    metrics: &mut Metrics,
    budget: &mut usize,
) -> Result<(), String> {
    if ctx.cfg.mode == Mode::Manual {
        return Ok(());
    }
    let mut outside = Network::default();
    let mut trial = Network::default();
    let mut keep = BTreeSet::new();
    for o in &review.objects {
        let [a, b] = o.bounds;
        let gap = if review.proof.endpoints.contains_key(&o.id) {
            2
        } else {
            1
        };
        for x in a[0] - gap..=b[0] + gap {
            for z in a[2] - gap..=b[2] + gap {
                keep.insert([x, z]);
            }
        }
    }
    for lot in &report.lots {
        if ctx.cfg.omit.contains(&lot.id) || ctx.cfg.pins.iter().any(|v| v.lot_id == lot.id) {
            keep.extend(&lot.cells);
        }
    }
    let sample = |p| movement::sample(p, cells, report);
    for (&p, &tag) in &review.proof.floors {
        if tag.owner != 0 || keep.contains(&xz(p)) {
            continue;
        }
        if outside.inspect(p, tag, sample).is_ok() {
            let _ = trial.inspect(p, tag, sample);
        }
    }
    let mut vacant = BTreeSet::new();
    for &p in ctx.regions.values().flatten() {
        if ctx.stop.stopped() {
            return Err(CANCELLED.into());
        }
        let c = cells[index(p).unwrap()];
        if c.protected || c.road || keep.contains(&p) || report.road_cells.contains(&p) {
            continue;
        }
        if let Some(y) = elevation(cells, p) {
            let at = xyz(p, y);
            if trial.inspect(at, Tag::default(), sample).is_ok() {
                vacant.insert(at);
            }
        }
    }
    let mut best: Option<Proposal> = None;
    for obj in &review.objects {
        // This connection belongs to the street, not the current tenant.
        // Closing the hall must not tear down a public right of way.
        if obj.level == "L1" || trips::demand(obj.role) == 0 {
            continue;
        }
        let Some(a) = trips::gateway(report, obj.region_id) else {
            continue;
        };
        let Some(&b) = obj.doors.first().and_then(|d| d.path.last()) else {
            continue;
        };
        // Shortcuts use at most 20% of the remaining budget. The original
        // itinerary must remain provable even if no proposal wins.
        let mut allowance = (*budget / 5).min(24000);
        let initial = allowance;
        let old = outside.path(a, b, Traveller::default(), &mut allowance, || {
            ctx.stop.stopped()
        });
        let new = trial.path(a, b, Traveller::default(), &mut allowance, || {
            ctx.stop.stopped()
        });
        *budget -= initial - allowance;
        let (Ok(original), Ok(through)) = (old, new) else {
            continue;
        };
        let new_cells = through
            .cells
            .iter()
            .copied()
            .filter(|p| vacant.contains(p))
            .collect::<Vec<_>>();
        if new_cells.is_empty() || new_cells.len() > 40 {
            continue;
        }
        let trees = new_cells
            .iter()
            .filter(|p| cells[index(xz(**p)).unwrap()].tree)
            .count() as u32;
        let net = benefit(
            obj.role,
            original.cost,
            through.cost,
            new_cells.len() as u32,
            trees,
        );
        if net > 0 && best.as_ref().is_none_or(|prior| prior.net < net) {
            best = Some(Proposal {
                net,
                id: obj.id.clone(),
                path: through.cells,
                cells: new_cells,
                saving: original.cost.saturating_sub(through.cost),
            });
        }
    }
    let Some(proposal) = best else { return Ok(()) };
    for p in &proposal.cells {
        let q = xz(*p);
        if keep.contains(&q) || ctx.stop.stopped() {
            return Err(if ctx.stop.stopped() {
                CANCELLED
            } else {
                "捷径接触了保留区域"
            }
            .into());
        }
        let c = &mut cells[index(q).unwrap()];
        c.road = true;
        c.tree = false;
        c.detail = None;
        c.material = None;
        c.protected = true;
        report.writes.insert(*p, material("cobblestone"));
        report.road_cells.insert(q);
        review.proof.floors.insert(*p, Tag::default());
        review.proof.walkable.insert(*p);
    }
    for lot in &mut report.lots {
        lot.cells.retain(|p| !report.road_cells.contains(p));
        lot.frontage.retain(|p| !report.road_cells.contains(p));
    }
    report
        .lots
        .retain(|lot| !lot.cells.is_empty() && !lot.frontage.is_empty());
    let id = proposal.id;
    let mut path = movement::route(&id, "shortcut", proposal.path.clone(), 0);
    path.from = "street-gateway".into();
    path.to = id.clone();
    review.routes.push(path);
    metrics.shortcuts += 1;
    let idx = proposal
        .path
        .iter()
        .position(|p| vacant.contains(p))
        .unwrap()
        .saturating_sub(1);
    let end = (proposal
        .path
        .iter()
        .rposition(|p| vacant.contains(p))
        .unwrap()
        + 2)
    .min(proposal.path.len());
    report.streets.push(Street {
        id: format!("{id}-shortcut"),
        width: 1,
        manual: false,
        bridge: false,
        tier: Some("path"),
        grade: None,
        points: proposal.path[idx..end].to_vec(),
    });
    report.issues.push(Issue {
        code: "walking_shortcut",
        at: Some(xz(proposal.cells[0])),
        message: format!(
            "通往 {id} 的步道新增 {} 格，每次预计节省相当于 {} 格平路的步行量",
            proposal.cells.len(),
            proposal.saving / 10
        ),
    });
    Ok(())
}
#[test]
fn school_benefits_when_a_viewpoint_would_not() {
    assert!(benefit(Use::School, 740, 590, 14, 1) > 0);
    assert!(benefit(Use::Lookout, 740, 590, 14, 1) < 0);
    assert!(benefit(Use::School, 620, 600, 1, 0) < 0);
}
