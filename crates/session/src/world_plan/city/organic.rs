//! Solve long streets on the admissible surface, not on the district bounding box.
//! Work in both sweep directions. The cost of changing heading prevents jitter
//! on one-block elevation noise. Lateral links and wharves use the same mask.
use super::*;
#[path = "approach.rs"]
mod approach;

#[derive(Clone, Copy)]
struct Site {
    y: i32,
    water: i32,
    rough: i32,
    cut_fill: i32,
}

fn local([a, b]: Point, axis: usize) -> Point {
    if axis == 0 { [a, b] } else { [b, a] }
}

fn belongs(lines: &Lines<'_, '_>, z: &Zone, p: Point) -> bool {
    lines
        .owners
        .get(&p)
        .is_some_and(|v| v.region_id == z.region_id)
}

fn sites(lines: &Lines<'_, '_>, z: &Zone, width: u8) -> Result<BTreeMap<Point, Site>, String> {
    let mut out = BTreeMap::new();
    for (&p, zone) in lines.owners {
        if zone.region_id != z.region_id {
            continue;
        }
        if lines.stop.stopped() {
            return Err(CANCELLED.into());
        }
        let mut lo = i32::MAX;
        let mut hi = i32::MIN;
        let mut delta = 0;
        let Some(center) = lines
            .facts
            .get(p)
            .and_then(|f| f.surface)
            .map(|s| s.ground())
        else {
            continue;
        };
        if !square(p, width).all(|q| {
            if !belongs(lines, z, q) || lines.report.deck.contains_key(&q) {
                return false;
            }
            let Ok(s) = site_analysis::admission(lines.facts, q) else {
                return false;
            };
            lo = lo.min(s.ground());
            hi = hi.max(s.ground());
            delta += (s.ground() - center).abs();
            hi - lo <= 5
        }) {
            continue;
        }
        let f = lines.facts.get(p).unwrap();
        out.insert(
            p,
            Site {
                y: f.surface.unwrap().ground(),
                water: f.distance_to_water.unwrap_or(256).min(256) as i32,
                rough: hi - lo,
                cut_fill: delta * 8 / i32::from(width).pow(2),
            },
        );
    }
    Ok(out)
}

#[derive(Clone, Copy)]
struct Step {
    p: Point,
    parent: Option<usize>,
    cost: i64,
    heading: i32,
    y: i32,
}

// Each station advances once. Keep alternative headings because an apparently
// cheaper zigzag at one station can cost more to straighten on the next.
fn trace(
    sites: &BTreeMap<Point, Site>,
    axis: usize,
    stop: &Stop,
    price: impl Fn(Point, Site) -> Option<i32>,
) -> Result<(i64, Vec<Point>), String> {
    let mut steps: Vec<Step> = vec![];
    let mut prev = vec![[None::<usize>; 3]; SIDE];
    let mut best = None::<usize>;
    for t in ORIGIN[axis]..ORIGIN[axis] + SIDE as i32 {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        let mut now = vec![[None; 3]; SIDE];
        for (i, row) in now.iter_mut().enumerate() {
            let u = i as i32 + ORIGIN[1 - axis];
            let p = local([t, u], axis);
            let Some(&s) = sites.get(&p) else { continue };
            let Some(cost) = price(p, s) else { continue };
            let base = i64::from(cost + 4 * s.rough + 2 * s.cut_fill - 145);
            for d in -1..=1 {
                let j = (i as i32 - d) as usize;
                let Some(options) = prev.get(j) else { continue };
                let elbow = local([t, u - d], axis);
                if d != 0 && !sites.contains_key(&elbow) {
                    continue;
                }
                let mut choice = (0, None);
                for &k in options.iter().flatten() {
                    let last = steps[k];
                    let climb = last.y.abs_diff(s.y);
                    if climb > 2 {
                        continue;
                    }
                    // An eight-station check catches long staircases even when
                    // each individual move is only one block. A crest costs
                    // both climbing and descending, even at equal endpoints.
                    let mut ancestor = last;
                    let mut travel = 1 + d.abs();
                    let mut relief = 0;
                    for _ in 0..7 {
                        relief = relief.max((s.y - ancestor.y).abs() * 4 - travel);
                        let Some(parent) = ancestor.parent else { break };
                        travel += 1 + ancestor.heading.abs();
                        ancestor = steps[parent];
                    }
                    let bend_cost = if d != 0 {
                        (sites[&elbow].y - s.y).abs() + (sites[&elbow].y - last.y).abs()
                            - climb as i32
                    } else {
                        0
                    };
                    let score = last.cost
                        + 17 * i64::from(climb)
                        + i64::from(4 * relief + 8 * bend_cost)
                        + 5 * i64::from(d.abs())
                        + 14 * i64::from((last.heading - d).abs());
                    if score < choice.0 {
                        choice = (score, Some(k));
                    }
                }
                if choice.1.is_none() && d != 0 {
                    continue;
                }
                let k = steps.len();
                steps.push(Step {
                    p,
                    parent: choice.1,
                    cost: choice.0 + base,
                    heading: d,
                    y: s.y,
                });
                row[(d + 1) as usize] = Some(k);
                if best.is_none_or(|b| steps[b].cost > steps[k].cost) {
                    best = Some(k);
                }
            }
        }
        prev = now;
    }
    let score = best.map_or(0, |i| steps[i].cost);
    let mut path = Vec::new();
    while let Some(i) = best {
        path.push(steps[i].p);
        best = steps[i].parent;
    }
    path.reverse();
    Ok((score, path))
}

fn joined(path: &[Point], axis: usize) -> Vec<Point> {
    let mut out = Vec::new();
    for &p in path {
        if let Some(&last) = out.last()
            && local(last, axis)[1] != local(p, axis)[1]
        {
            out.push(local([local(p, axis)[0], local(last, axis)[1]], axis));
        }
        out.push(p);
    }
    out
}

fn add(
    lines: &mut Lines<'_, '_>,
    z: &Zone,
    id: &str,
    width: u8,
    tier: &'static str,
    path: Vec<Point>,
) -> Result<bool, String> {
    if path.len() < 2
        || path.iter().any(|&p| {
            square(p, width).any(|q| {
                !belongs(lines, z, q)
                    || site_analysis::admission(lines.facts, q).is_err()
                    || lines.report.deck.get(&q).is_some_and(|d| d.water.is_some())
            })
        })
    {
        return Ok(false);
    }
    lines.submit(format!("zone-{}-{id}", z.region_id), width, false, path)?;
    if let Some(street) = lines.report.streets.last_mut() {
        street.tier = Some(tier);
    }
    Ok(true)
}

pub(super) fn generate(lines: &mut Lines<'_, '_>, z: &Zone, width: u8) -> Result<(), String> {
    let seats = sites(lines, z, width)?;
    if seats.len() < 8 {
        lines.report.block(
            "narrow_zone",
            None,
            "没有连续可用的道路用地，请减小主街宽度或扩大分区",
        );
        return Ok(());
    }
    let wet =
        z.style == Style::Waterfront && seats.values().any(|s| s.water <= i32::from(width) + 6);
    let mut ys: Vec<_> = seats.values().map(|s| s.y).collect();
    ys.sort();
    let terrace = ys[ys.len() / 3];
    let phase = ((lines.facts.dependencies.terrain + u64::from(z.region_id) * 17) % 101) as f64;
    let mut best = None;
    for axis in 0..2 {
        let mut coords = seats.keys().map(|&p| local(p, axis)[1]).collect::<Vec<_>>();
        coords.sort();
        let target = coords[coords.len() * 2 / 5];
        let (score, path) = trace(&seats, axis, lines.stop, |p, s| {
            let [t, u] = local(p, axis);
            let wave = ((f64::from(t) / 13.0 + phase).sin() * 5.0
                + (f64::from(t) / 23.0 + phase * 0.71).cos() * 3.0)
                .round() as i32;
            let shift = (u - target - wave).abs();
            let price = if wet {
                6 * (s.water - i32::from(width / 2) - 5 - wave / 3).abs() + shift / 3
            } else if z.style == Style::Oldtown {
                3 * shift + 2 * (s.y - terrace).abs()
            } else {
                9 * (s.y - terrace).abs() + shift
            };
            let access = lines
                .report
                .guidance
                .as_ref()
                .map_or(0, |guidance| guidance.cost(z.region_id, p, width));
            Some((price + access).clamp(0, 150))
        })?;
        if best.as_ref().is_none_or(|(n, _, _)| score < *n) {
            best = Some((score, path, axis));
        }
    }
    let (_, main, axis) = best.unwrap();
    if main.len() < 8 || !add(lines, z, "main", width, "main", joined(&main, axis))? {
        lines.report.block(
            "no_land",
            main.first().copied(),
            "未找到连续主街，请检查坡度、路宽和分区边界",
        );
        return Ok(());
    }
    let narrow = sites(lines, z, 3)?;
    let street: BTreeMap<_, _> = main
        .iter()
        .map(|&p| {
            let [t, u] = local(p, axis);
            (t, u)
        })
        .collect();
    let spacing = i32::from(z.spacing);
    let mut links = 0;
    for side in [-1, 1] {
        let (_, lane) = trace(&narrow, axis, lines.stop, |p, s| {
            let [t, u] = local(p, axis);
            let center = *street.get(&t)?;
            let gap = side * (u - center);
            if gap < (i32::from(width) + 7).max(spacing / 2) || gap > spacing * 2 {
                return None;
            }
            let wave = ((f64::from(t) / 10.0 + phase + f64::from(side)).cos() * 5.).round() as i32;
            let near = seats[&local([t, center], axis)];
            Some(3 * (gap - spacing + 3 - wave).abs() + 2 * (s.y - near.y).abs() + s.rough * 3)
        })?;
        if lane.len() < 14 {
            continue;
        }
        let trim = (lane.len() / 9).min(8);
        let lane = &lane[trim..lane.len() - trim / 2];
        let mut i = 2;
        let mut connectors = vec![];
        while i < lane.len() {
            let dest = lane[i];
            let [t, u] = local(dest, axis);
            let delta = if links % 2 == 0 { 6 } else { -5 };
            let from = (t + delta).clamp(
                *street.first_key_value().unwrap().0,
                *street.last_key_value().unwrap().0,
            );
            let start = street[&from];
            let mid = local([(t + from) / 2 + side * 3, (start + u) / 2], axis);
            let w = if links % 3 == 1 { 1 } else { 3 };
            if let Some(path) =
                approach::choose(lines, z, w, [local([from, start], axis), mid, dest], axis)?
            {
                connectors.push((links, w, path));
                links += 1;
            }
            i += (spacing - 4 + (i as i32 * 7 + side).rem_euclid(11)).max(10) as usize;
        }
        if connectors.is_empty() {
            continue;
        }
        add(
            lines,
            z,
            &format!("lane-{side}"),
            3,
            "lane",
            joined(lane, axis),
        )?;
        for (n, w, path) in connectors {
            add(
                lines,
                z,
                &format!("branch-{n}"),
                w,
                if w == 1 { "path" } else { "lane" },
                path,
            )?;
        }
    }
    // Short pedestrian branches reach overlooks or a quay. Leave irregular
    // setbacks and dead ends where a district does not support another block.
    let gap = (spacing as usize).max(16);
    for (k, i) in (gap / 2..main.len()).step_by(gap).enumerate() {
        let [t, u] = local(main[i], axis);
        // A parallel alley one or two blocks from a branch cuts the same
        // frontage twice. Preserve space for a terrace or a landing instead.
        let close = lines.report.streets.iter().any(|s| {
            matches!(s.tier, Some("path" | "lane"))
                && s.points.first().is_some_and(|p| {
                    p[0].abs_diff(main[i][0]) + p[2].abs_diff(main[i][1]) < u32::from(z.lot_width)
                })
        });
        if close {
            continue;
        }
        for side in if k % 2 == 0 { [-1, 1] } else { [1, -1] } {
            let d = spacing.clamp(12, 22);
            let end = local([t + side * 5, u + side * d], axis);
            let elbow = local([t - side * 2, u + side * (d / 2)], axis);
            let Some(path) = approach::choose(lines, z, 1, [main[i], elbow, end], axis)? else {
                continue;
            };
            if path
                .iter()
                .filter(|p| lines.report.road_cells.contains(*p))
                .count()
                > path.len() / 3
            {
                continue;
            }
            if add(lines, z, &format!("walk-{k}"), 1, "path", path)? {
                break;
            }
        }
    }
    if wet && z.landmarks {
        pier(lines, z, &main, axis)?;
    }
    Ok(())
}

fn pier(lines: &mut Lines<'_, '_>, z: &Zone, main: &[Point], axis: usize) -> Result<(), String> {
    let mut best = None;
    for (i, &p) in main.iter().enumerate() {
        if i < 5 || i + 5 >= main.len() {
            continue;
        }
        let [t, u] = local(p, axis);
        for side in [-1, 1] {
            let mut wet = 0;
            let mut deck = BTreeMap::new();
            let mut centers = Vec::new();
            let mut level = None;
            for d in 0..=18 {
                let q = local([t, u + side * d], axis);
                let Some(s) = lines.facts.get(q).and_then(|f| f.surface) else {
                    break;
                };
                if let Some(y) = s.water() {
                    if level.is_some_and(|l| l != y) {
                        break;
                    }
                    level = Some(y);
                    wet += 1;
                } else if wet > 0 {
                    break;
                }
                let radius = if wet >= 4 { 2 } else { 1 };
                let mut ok = true;
                for offset in -radius..=radius {
                    let r = local([t + offset, u + side * d], axis);
                    let Some(f) = lines.facts.get(r) else {
                        ok = false;
                        break;
                    };
                    let Some(h) = f.surface else {
                        ok = false;
                        break;
                    };
                    if !belongs(lines, z, r)
                        || f.protected
                        || lines.report.deck.contains_key(&r)
                        || h.water().is_some_and(|y| level.is_some_and(|l| l != y))
                        || (wet >= 3 && h.water().is_none())
                    {
                        ok = false;
                        break;
                    }
                    deck.insert(r, h);
                }
                if !ok {
                    break;
                }
                centers.push(q);
                if wet < 4 {
                    continue;
                }
                let y = level.unwrap() + 1;
                if deck.values().any(|s| {
                    s.water()
                        .map_or_else(|| s.ground().abs_diff(y) > 2, |w| w != y - 1)
                }) {
                    break;
                }
                let score = i.abs_diff(main.len() / 2) + d as usize * 2;
                if best.as_ref().is_none_or(|(cost, _, _, _)| score < *cost) {
                    best = Some((score, deck, centers, y));
                }
                break;
            }
        }
    }
    if let Some((_, deck, centers, y)) = best {
        for (p, s) in deck {
            lines.report.road_cells.insert(p);
            lines.report.deck.insert(
                p,
                bridge::Deck {
                    y,
                    walk: false,
                    water: s.water(),
                    timber: true,
                },
            );
        }
        lines.report.places.push(Place {
            kind: "pier",
            region_id: z.region_id,
            at: xyz(centers[0], y),
            lot_id: None,
        });
        lines.report.streets.push(Street {
            id: format!("zone-{}-pier", z.region_id),
            width: 3,
            manual: false,
            points: centers.into_iter().map(|p| xyz(p, y)).collect(),
            bridge: false,
            tier: Some("pier"),
            grade: None,
        });
    }
    Ok(())
}
