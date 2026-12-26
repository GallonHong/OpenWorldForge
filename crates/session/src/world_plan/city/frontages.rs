//! Frontage parcels can border an open lane or one bank of a winding river.
//! Fit land first. Building choice never moves a road or resizes its neighbours.
use super::*;
use std::cmp::Reverse;

pub(super) fn divide(
    owners: &BTreeMap<Point, &Zone>,
    facts: &Snapshot,
    report: &mut Report,
    stop: &Stop,
) -> Result<(), String> {
    let mut choices = Vec::new();
    let mut used: BTreeSet<Point> = report
        .lots
        .iter()
        .flat_map(|l| l.cells.iter().copied())
        .collect();
    let mut budget = 0;
    for &r in &report.road_cells {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        let Some(zone) = owners.get(&r) else { continue };
        if zone.style == Style::Grid
            || facts
                .get(r)
                .and_then(|f| f.surface)
                .is_none_or(|s| s.water().is_some())
        {
            continue;
        }
        for d in DIRS {
            let front = [r[0] - d[0], r[1] - d[1]];
            if report.road_cells.contains(&front) {
                continue;
            }
            let point = |s: i32, n: i32| {
                [
                    front[0] - d[0] * n + d[1] * s,
                    front[1] - d[1] * n - d[0] * s,
                ]
            };
            let available = |p: &Point| {
                owners.get(p).is_some_and(|z| z.region_id == zone.region_id)
                    && !report.road_cells.contains(p)
                    && site_analysis::admission(facts, *p).is_ok()
            };
            if !available(&front) {
                continue;
            }
            let w = i32::from(zone.lot_width);
            let depth = i32::from(zone.depth);
            let mut frontage = Vec::new();
            let mut cells = Vec::new();
            let mut low = i32::MAX;
            let mut high = i32::MIN;
            // Keep an unbroken central terrace, but let its front and rear
            // follow the shoulder of the bend. One clipped rear corner must
            // not discard a parcel with an intact, accessible core.
            let mut usable_rows = 0;
            for n in 0..depth {
                let mut row = Vec::new();
                for s in -(w / 2)..w - w / 2 {
                    budget += 1;
                    if budget > MAX_OPS.max_scanned {
                        return Err("临街地块采样超过预算".into());
                    }
                    let p = point(s, n);
                    if available(&p) {
                        row.push((s, p));
                    }
                }
                if n > 0 && !(-2..=2).all(|s| row.iter().any(|q| q.0 == s)) {
                    break;
                }
                if n > 0 {
                    usable_rows += 1;
                }
                for (s, p) in row {
                    // Do not leave unconnected slivers beyond a protection line.
                    let dir = s.signum();
                    if s != 0 && !(0..s.abs()).all(|k| available(&point(dir * k, n))) {
                        continue;
                    }
                    let y = facts.get(p).unwrap().surface.unwrap().ground();
                    low = low.min(y);
                    high = high.max(y);
                    cells.push(p);
                    if n == 0 && report.road_cells.contains(&plus(p, d)) {
                        frontage.push(p);
                    }
                }
            }
            if frontage.len() < 3 || usable_rows < 5.min(depth - 1) || high - low > 8 {
                continue;
            }
            let ramp = facts
                .get(front)
                .unwrap()
                .surface
                .unwrap()
                .ground()
                .abs_diff(facts.get(r).unwrap().surface.unwrap().ground());
            let score = 8 * frontage.len() as i32 + cells.len() as i32
                - (high - low) * 6
                - 12 * ramp.saturating_sub(1) as i32;
            cells.sort();
            choices.push((Reverse(score), front, d, zone.region_id, cells, frontage));
        }
    }
    choices.sort_unstable();
    for (_, front, d, region_id, cells, frontage) in choices {
        if cells.iter().any(|p| used.contains(p)) {
            continue;
        }
        used.extend(cells.iter().copied());
        report.lots.push(Lot {
            id: format!("r{}-{}-{}-{}-{}", region_id, front[0], front[1], d[0], d[1]),
            region_id,
            cells,
            frontage,
            towards: d,
            terraced: true,
            reason: String::new(),
        });
        if report.lots.len() > 512 {
            return Err("地块超过 512 块，请增大临街面宽".into());
        }
    }
    Ok(())
}

pub(super) fn role(id: &str) -> Option<&'static str> {
    match id {
        "owf-fish-market" => Some("fishMarket"),
        "owf-tavern" => Some("tavern"),
        "owf-lookout" => Some("lookout"),
        _ => None,
    }
}

fn distance(a: Point, b: Point) -> i32 {
    (a[0] - b[0]).abs() + (a[1] - b[1]).abs()
}

pub(super) fn allocate(
    cfg: &City,
    shops: &[Shop],
    facts: &Snapshot,
    report: &Report,
    stop: &Stop,
) -> Result<BTreeMap<String, &'static str>, String> {
    let mut uses = BTreeMap::new();
    for zone in cfg.zones.iter().filter(|z| z.landmarks) {
        let z = zone.region_id;
        let quay = report
            .places
            .iter()
            .find(|p| p.kind == "pier" && p.region_id == z)
            .map(|p| xz(p.at));
        let lots: Vec<_> = report.lots.iter().filter(|l| l.region_id == z).collect();
        let range = lots
            .iter()
            .map(|l| facts.get(l.frontage[0]).unwrap().surface.unwrap().ground())
            .fold((i32::MAX, i32::MIN), |(lo, hi), n| (lo.min(n), hi.max(n)));
        let mut market = quay;
        for kind in ["fishMarket", "tavern", "lookout"] {
            if lots.is_empty()
                || (kind == "fishMarket" && quay.is_none())
                || (kind == "lookout"
                    && (range.1 - range.0 < 3 || zone.style == Style::Waterfront && quay.is_some()))
            {
                continue;
            }
            let Some(shop) = shops
                .iter()
                .find(|s| role(&s.shape.source.asset_id) == Some(kind))
            else {
                continue;
            };
            let mut available = Vec::new();
            for &lot in &lots {
                if uses.contains_key(&lot.id) {
                    continue;
                }
                let pin = cfg.pins.iter().find(|p| p.lot_id == lot.id);
                if pin.is_some_and(|p| p.asset_id != shop.shape.source.asset_id) {
                    continue;
                }
                let at = lot.frontage[lot.frontage.len() / 2];
                let h = facts.get(at).unwrap().surface.unwrap().ground();
                let cross = report
                    .junctions
                    .iter()
                    .map(|p| distance(at, xz(*p)))
                    .min()
                    .unwrap_or(64);
                let score = match kind {
                    "fishMarket" => distance(at, quay.unwrap()) * 4 + cross.min(10),
                    "tavern" => cross * 2 + market.map_or(0, |p| distance(at, p)),
                    _ => -h * 12 + cross.min(16),
                };
                if kind == "fishMarket" && distance(at, quay.unwrap()) > 24 {
                    continue;
                }
                available.push(((pin.is_none(), score, &lot.id), lot, at, pin));
            }
            available.sort_by_key(|v| v.0);
            for (_, lot, at, pin) in available.into_iter().take(16) {
                if stop.stopped() {
                    return Err(CANCELLED.into());
                }
                if fit(shop, lot, facts, &report.road_cells, pin, stop).is_ok() {
                    // Omitted landmarks reserve their original lot. Retrying a
                    // vacant site cannot move a shop in a distant neighbourhood.
                    uses.insert(lot.id.clone(), kind);
                    if kind == "fishMarket" {
                        market = Some(at);
                    }
                    break;
                }
            }
        }
    }
    Ok(uses)
}
