//! Compare a direct connection, bent approaches, traverses and a routed
//! detour. Width, existing streets and the grade profile all affect cost.
use super::*;

fn cost(lines: &Lines<'_, '_>, z: &Zone, path: &[Point], width: u8) -> Option<i64> {
    let mut seen = BTreeSet::new();
    let mut score = 0_i64;
    let mut levels = Vec::<i32>::new();
    let mut previous: Option<i32> = None;
    for (i, &p) in path.iter().enumerate() {
        if !seen.insert(p) {
            return None;
        }
        let h = lines.facts.get(p)?.surface?.ground();
        let mut earth = 0;
        let mut min = h;
        let mut max = h;
        for q in square(p, width) {
            if !belongs(lines, z, q) || lines.report.deck.contains_key(&q) {
                return None;
            }
            let ground = site_analysis::admission(lines.facts, q).ok()?.ground();
            earth += (ground - h).abs();
            min = min.min(ground);
            max = max.max(ground);
        }
        if max - min > 5 {
            return None;
        }
        if lines.report.road_cells.contains(&p) && i >= 4 && i + 4 < path.len() {
            score += 42;
        }
        if i > 0 {
            let diff = h - levels[i - 1];
            if diff.abs() > 4 {
                return None;
            }
            score += i64::from(9 * diff.abs() + 21 * (diff.abs() - 1).max(0).pow(2));
            if let Some(prev) = previous {
                score += i64::from((diff - prev).abs() * 2);
            }
            previous = Some(diff);
        }
        levels.push(h);
        // Price a steep run much more heavily than an isolated stair at a
        // terrace edge. Footpaths accept steeper grades than local roads.
        let run = i.min(8);
        if run >= 4 {
            let gain = (h - levels[i - run]).abs();
            let penalty = (gain
                - (if width == 1 {
                    run as i32 * 2 / 3
                } else {
                    run as i32 / 3
                }))
            .max(0);
            score += i64::from(penalty.pow(2) * 8);
        }
        score += i64::from(6 + earth * 5 / i32::from(width).pow(2) + (max - min) * 2);
    }
    Some(score)
}

pub(super) fn choose(
    lines: &mut Lines<'_, '_>,
    z: &Zone,
    width: u8,
    [a, b, c]: [Point; 3],
    axis: usize,
) -> Result<Option<Vec<Point>>, String> {
    let h = |p| {
        lines
            .facts
            .get(p)
            .and_then(|f| f.surface)
            .map(|s| s.ground())
    };
    let (Some(y0), Some(y1)) = (h(a), h(c)) else {
        return Ok(None);
    };
    let rise = (y1 - y0).abs();
    let [t0, u0] = local(a, axis);
    let [t1, u1] = local(c, axis);
    let span = (t1 - t0).abs() + (u1 - u0).abs();
    let mut paths = vec![manual(&[a, b, c])?, manual(&[a, c])?];
    // Keep the two legs several blocks apart. A hairpin whose roadbed
    // overlaps itself does not gain any usable climbing distance.
    if rise >= 3 && (u1 - u0).abs() >= 10 {
        let run = (rise * 3 - span).max(0) / 2;
        for dir in [-1, 1] {
            for extra in [5, 11, 18] {
                let t = (t0 + t1) / 2 + dir * (extra + run.min(10));
                let mid = (u0 + u1) / 2;
                let half = (u1 - u0).signum() * 2;
                let a1 = local([t, mid - half], axis);
                let a2 = local([t, mid + half], axis);
                if index(a1).is_some() && index(a2).is_some() {
                    paths.push(manual(&[a, a1, a2, c])?);
                }
            }
        }
    }
    if rise >= 3 || cost(lines, z, &paths[0], width).is_none() {
        // The established direction-aware A* also finds offset passes, e.g.
        // when both the straight chord and a switchback hit a protected ridge.
        let district = lines.districts.iter().find(|d| d.boundary.sample(a).inside);
        if let Some(d) = district {
            let sec = Section {
                left: 0,
                carriageway: u16::from(width),
                right: 0,
            };
            let hill = District {
                boundary: d.boundary,
                pattern: corridors::Pattern::Hillside,
            };
            match connect(
                lines.facts,
                &[hill],
                [a, c],
                sec,
                Budget::new(65_536, 4096),
                || lines.stop.stopped(),
            ) {
                Ok(path) => paths.push(path.center.into_iter().map(xz).collect()),
                Err(corridors::Failure::Cancelled) => return Err(CANCELLED.into()),
                _ => {}
            }
        }
    }
    let mut best = None;
    for path in paths {
        if lines.stop.stopped() {
            return Err(CANCELLED.into());
        }
        lines.scans += path.len() * usize::from(width).pow(2);
        if lines.scans > MAX_OPS.max_scanned {
            return Err("支路选线超过预算，请减少分区或增大街距".into());
        }
        if let Some(score) = cost(lines, z, &path, width)
            && best.as_ref().is_none_or(|(n, _)| score < *n)
        {
            best = Some((score, path));
        }
    }
    Ok(best.map(|(_, path)| path))
}
