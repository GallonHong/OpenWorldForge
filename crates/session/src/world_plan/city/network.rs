use super::*;
use owf_world::{
    roads::{
        Section,
        corridors::{Corridor, District, connect, join_corridors},
    },
    tools::line,
};
use std::{cmp::Reverse, collections::BinaryHeap};
#[path = "organic.rs"]
mod organic;

fn square([x, z]: Point, width: u8) -> impl Iterator<Item = Point> {
    let r = i32::from(width / 2);
    (-r..=r).flat_map(move |dx| (-r..=r).map(move |dz| [x + dx, z + dz]))
}

// Maximal dry rectangle of an irregular district, excluding islands and protected
// objects. Histograms give an O(columns) seed with deterministic coordinate ties.
fn seed_rect(owners: &BTreeMap<Point, &Zone>, id: u32, facts: &Snapshot) -> Option<[Point; 2]> {
    let mut heights = [0i32; SIDE];
    let mut best = None;
    for z in -64..64 {
        let mut stack: Vec<(i32, i32)> = Vec::new();
        for x in -64..=64 {
            let mut h = 0;
            if x < 64 {
                let p = [x, z];
                let col = &mut heights[(x + 64) as usize];
                *col = if owners.get(&p).is_some_and(|owner| owner.region_id == id)
                    && site_analysis::admission(facts, p).is_ok()
                {
                    *col + 1
                } else {
                    0
                };
                h = *col;
            }
            let mut start = x;
            while let Some(&(left, n)) = stack.last() {
                if n <= h {
                    break;
                }
                stack.pop();
                start = left;
                let width = x - left;
                let candidate = (
                    n * width,
                    n.min(width),
                    Reverse([[left, z + 1 - n], [x - 1, z]]),
                );
                best = Some(best.map_or(candidate, |b| candidate.max(b)));
            }
            if h > 0 && stack.last().is_none_or(|&(_, v)| v < h) {
                stack.push((start, h));
            }
        }
    }
    best.map(|(_, _, p)| p.0)
}

// lines in the brush API are sets. Order by distance down the segment, and
// bridge diagonal contacts so a one-wide sidewalk remains four-connected.
fn manual(points: &[Point]) -> Result<Vec<Point>, String> {
    let mut trace = vec![points[0]];
    for seg in points.windows(2) {
        let [a, b] = [seg[0], seg[1]];
        let mut cells: Vec<_> = line(xyz(a, 0), xyz(b, 0), MAX_OPS)
            .map_err(|e| e.to_string())?
            .iter()
            .map(xz)
            .collect();
        cells.sort_by_key(|p| p[0].abs_diff(a[0]) + p[1].abs_diff(a[1]));
        for p in cells {
            let last = *trace.last().unwrap();
            if last == p {
                continue;
            }
            if last[0] != p[0] && last[1] != p[1] {
                trace.push([last[0], p[1]].min([p[0], last[1]]));
            }
            trace.push(p);
        }
    }
    Ok(trace)
}

struct Lines<'a, 'r> {
    facts: &'a Snapshot,
    owners: &'a BTreeMap<Point, &'r Zone>,
    districts: &'a [District<'r>],
    stop: &'a Stop,
    report: &'a mut Report,
    scans: usize,
}

impl Lines<'_, '_> {
    fn submit(
        &mut self,
        id: String,
        width: u8,
        manual: bool,
        path: Vec<Point>,
    ) -> Result<(), String> {
        if self.report.streets.len() >= 256 {
            return Err("规划道路超过 256 条，请增大道路间距".into());
        }
        let mut reserve = BTreeSet::new();
        let mut points = Vec::new();
        for p in path {
            if self.stop.stopped() {
                return Err(CANCELLED.into());
            }
            for q in square(p, width) {
                self.scans += 1;
                if self.scans > MAX_OPS.max_scanned {
                    return Err("道路检查超出预算，请缩短路线或减少路宽".into());
                }
                if !self.owners.contains_key(&q) || site_analysis::admission(self.facts, q).is_err()
                {
                    self.report.block(
                        "road_blocked",
                        Some(if index(q).is_some() { q } else { p }),
                        format!(
                            "道路 {id} 在 {q:?} 超出分区、遇到水域或保护范围，请移动路线或减小宽度"
                        ),
                    );
                    return Ok(());
                }
                reserve.insert(q);
            }
            points.push(xyz(p, self.facts.get(p).unwrap().surface.unwrap().ground()));
        }
        self.report.road_cells.append(&mut reserve);
        self.report.streets.push(Street {
            id,
            manual,
            width,
            points,
            bridge: false,
            tier: None,
            grade: None,
        });
        Ok(())
    }

    fn automatic(&mut self, z: &Zone, width: u8) -> Result<(), String> {
        if z.style != Style::Grid {
            return organic::generate(self, z, width);
        }
        let Some([[x0, z0], [x1, z1]]) = seed_rect(self.owners, z.region_id, self.facts) else {
            self.report.block(
                "no_land",
                None,
                format!("分区 {} 没有可筑路的连续陆地", z.region_id),
            );
            return Ok(());
        };
        let radius = i32::from(width / 2);
        let (x0, z0, x1, z1) = (x0 + radius, z0 + radius, x1 - radius, z1 - radius);
        if (x1 - x0).min(z1 - z0) <= i32::from(width) {
            self.report.block(
                "narrow_zone",
                Some([x0 - radius, z0 - radius]),
                format!(
                    "分区 {} 太窄，无法容纳两侧道路，请减小路宽或扩大分区",
                    z.region_id
                ),
            );
            return Ok(());
        }
        let corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
        let prefix = format!("zone-{}", z.region_id);
        self.submit(format!("{prefix}-ring"), width, false, manual(&corners)?)?;
        let minor = width.saturating_sub(2).max(1);
        for (axis, lo, hi, from, to) in [(0, x0, x1, z0, z1), (1, z0, z1, x0, x1)] {
            let spacing = i32::from(z.spacing);
            let divisions = ((hi - lo + spacing / 2) / spacing).max(1);
            for part in 1..divisions {
                let mid = lo + (hi - lo) * part / divisions;
                let path = (from..=to)
                    .map(|t| if axis == 0 { [mid, t] } else { [t, mid] })
                    .collect();
                self.submit(format!("{prefix}-{axis}-{part}"), minor, false, path)?;
            }
        }
        Ok(())
    }

    // Add one approach at a time. Rebuild the connectivity after each merge so
    // a crossing in the middle of a polyline is equivalent to an explicit socket.
    fn stitch(&mut self) -> Result<(), String> {
        for pass in 0..self.report.streets.len() {
            let paths: Vec<_> = self
                .report
                .streets
                .iter()
                .map(|s| Corridor {
                    dependencies: self.facts.dependencies,
                    center: s.points.iter().map(|p| [p[0], 0, p[2]]).collect(),
                    reserve: BTreeSet::new(),
                    cost: 0,
                })
                .collect();
            let refs = paths.iter().collect::<Vec<_>>();
            let network = join_corridors(self.facts.dependencies, &refs, MAX_OPS, || {
                self.stop.stopped()
            })
            .map_err(|_| "道路接点无效或已取消")?;
            let Some(&start) = network.neighbours.keys().next() else {
                return Ok(());
            };
            let mut connected = BTreeSet::from([start]);
            let mut stack = vec![start];
            while let Some(p) = stack.pop() {
                for &q in &network.neighbours[&p] {
                    if connected.insert(q) {
                        stack.push(q)
                    }
                }
            }
            if connected.len() == network.neighbours.len() {
                self.report.junctions = network.junctions().map(|(p, _)| p).collect();
                return Ok(());
            }
            // Multi-source flood chooses the nearest reachable pair of sockets.
            let mut pending: std::collections::VecDeque<_> =
                connected.iter().map(|&p| (xz(p), xz(p))).collect();
            let mut seen: BTreeSet<_> = connected.iter().copied().map(xz).collect();
            let mut pair = None;
            while let Some((p, origin)) = pending.pop_front() {
                if self.stop.stopped() {
                    return Err(CANCELLED.into());
                }
                if !connected.contains(&xyz(p, 0)) && network.neighbours.contains_key(&xyz(p, 0)) {
                    pair = Some([origin, p]);
                    break;
                }
                for d in DIRS {
                    let q = plus(p, d);
                    if self.owners.contains_key(&q)
                        && seen.insert(q)
                        && site_analysis::admission(self.facts, q).is_ok()
                    {
                        pending.push_back((q, origin))
                    }
                }
            }
            let Some(ends) = pair else {
                self.report.block(
                    "disconnected",
                    Some(xz(start)),
                    "分区之间缺少连续可用陆地，请调整边界、保留区或提供桥位",
                );
                return Ok(());
            };
            // Check real grade and full width in the shared routing solver.
            let mut link = None;
            for width in [3, 1] {
                let section = Section {
                    left: 0,
                    carriageway: width,
                    right: 0,
                };
                match connect(self.facts, self.districts, ends, section, MAX_OPS, || {
                    self.stop.stopped()
                }) {
                    Ok(path) => {
                        link = Some((width as u8, path.center.into_iter().map(xz).collect()));
                        break;
                    }
                    Err(corridors::Failure::Cancelled) => return Err(CANCELLED.into()),
                    Err(corridors::Failure::BudgetExceeded) => {
                        return Err("连接道路搜索超过预算".into());
                    }
                    _ => {}
                }
            }
            let Some((width, path)) = link else {
                self.report.block(
                    "no_link",
                    Some(ends[1]),
                    "分区之间无法在允许的坡度内接路，请移动接点",
                );
                return Ok(());
            };
            self.submit(format!("link-{pass}"), width, false, path)?;
            if !self.report.valid {
                return Ok(());
            }
        }
        Err("道路连接未收敛".into())
    }
}

pub(super) fn generate(
    cfg: &City,
    districts: &[District<'_>],
    owners: &BTreeMap<Point, &Zone>,
    facts: &Snapshot,
    report: &mut Report,
    stop: &Stop,
) -> Result<(), String> {
    if !matches!(cfg.mode, Mode::Auto) && cfg.streets.is_empty() {
        report.block("missing_mainline", None, "请先绘制主线或切换到全自动模式");
        return Ok(());
    }
    let mut lines = Lines {
        facts,
        owners,
        districts,
        report,
        stop,
        scans: 0,
    };
    for s in &cfg.streets {
        if s.bridge {
            if let Err((at, reason)) = bridge::span(s, facts, owners, lines.report) {
                lines.report.block("bridge_blocked", Some(at), reason);
                return Ok(());
            }
            continue;
        }
        lines.submit(
            format!("manual-{}", s.id),
            s.width,
            true,
            manual(&s.points)?,
        )?;
    }
    if !lines.report.valid {
        return Ok(());
    }
    if cfg.mode != Mode::Manual {
        for z in &cfg.zones {
            lines.automatic(z, cfg.width)?;
            if !lines.report.valid {
                return Ok(());
            }
        }
        lines.stitch()?;
    } else {
        let paths = lines
            .report
            .streets
            .iter()
            .map(|s| Corridor {
                dependencies: facts.dependencies,
                center: s.points.iter().map(|p| xyz(xz(*p), 0)).collect(),
                reserve: BTreeSet::new(),
                cost: 0,
            })
            .collect::<Vec<_>>();
        let graph = join_corridors(
            facts.dependencies,
            &paths.iter().collect::<Vec<_>>(),
            MAX_OPS,
            || stop.stopped(),
        )
        .map_err(|_| "手绘路线无效")?;
        lines.report.junctions = graph.junctions().map(|(p, _)| p).collect();
        // A manual route must never gain an unrequested automatic connector.
        // Check actual paving so touching sidewalks also count as walkable.
        if let Some(&start) = lines.report.road_cells.first() {
            let mut remaining = lines.report.road_cells.clone();
            let mut stack = vec![start];
            while let Some(p) = stack.pop() {
                if remaining.remove(&p) {
                    stack.extend(DIRS.map(|d| plus(p, d)));
                }
            }
            if let Some(&q) = remaining.first() {
                lines.report.block(
                    "disconnected",
                    Some(q),
                    "手绘道路没有连通，请补画连接段或切换到半自动接路",
                );
            }
        }
    }
    Ok(())
}

fn envelope(
    cells: &[LandscapeColumn],
    report: &Report,
    sign: i32,
    fixed_only: bool,
    stop: &Stop,
) -> Result<BTreeMap<Point, i32>, String> {
    let mut heap = BinaryHeap::new();
    let mut grades = BTreeMap::new();
    for &p in &report.road_cells {
        let y = match report.deck.get(&p) {
            Some(deck) => sign * deck.y,
            None if fixed_only => {
                grades.insert(p, i32::MAX);
                continue;
            }
            None => sign * cells[index(p).unwrap()].surface.unwrap().ground(),
        };
        grades.insert(p, y);
        heap.push(Reverse((y, p)));
    }
    while let Some(Reverse((y, p))) = heap.pop() {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        if grades[&p] != y {
            continue;
        }
        for d in DIRS {
            let n = plus(p, d);
            if let Some(v) = grades.get_mut(&n)
                && *v > y + 1
            {
                *v = y + 1;
                heap.push(Reverse((*v, n)));
            }
        }
    }
    Ok(grades)
}

// Both the cut-only and fill-only envelopes are 1-Lipschitz on every
// traversable edge. Their rounded midpoint shares excavation between sides
// without introducing a two-block step at a crosswalk or intersection.
pub(super) fn surface(
    owners: &BTreeMap<Point, &Zone>,
    cells: &mut [LandscapeColumn],
    report: &mut Report,
    stop: &Stop,
) -> Result<(), String> {
    let mut grades = envelope(cells, report, 1, false, stop)?;
    let upper = envelope(cells, report, -1, false, stop)?;
    for (p, y) in &mut grades {
        *y = (*y - upper[p]).div_euclid(2);
    }
    if !report.deck.is_empty() {
        // Propagate the exact deck elevations across intersecting approaches.
        // Both envelopes are 1-Lipschitz. Clamping preserves the step limit.
        let ceiling = envelope(cells, report, 1, true, stop)?;
        let floor = envelope(cells, report, -1, true, stop)?;
        for (&p, y) in &mut grades {
            if -floor[&p] > ceiling[&p] {
                report.block(
                    "bridge_grade",
                    Some(p),
                    "桥面之间高差太大，请加长引道或移动桥位",
                );
                return Ok(());
            }
            *y = (*y).clamp(-floor[&p], ceiling[&p]);
        }
    }
    if report.streets.iter().any(|s| s.tier == Some("main")) {
        profile::fit(report, cells, &mut grades, stop)?;
        if !report.valid {
            return Ok(());
        }
    }
    let mut interior = BTreeSet::new();
    let mut rank = BTreeMap::<Point, u8>::new();
    let mut stripe = BTreeSet::new();
    for s in &mut report.streets {
        if s.tier == Some("pier") {
            continue;
        }
        let tier = match s.tier {
            Some("path") => 1,
            Some("lane") => 2,
            _ if s.width == 1 => 1,
            _ if s.width <= 3 => 2,
            _ => 3,
        };
        for (station, at) in s.points.iter_mut().enumerate() {
            let p = xz(*at);
            at[1] = grades[&p];
            if tier == 3
                && station % 10 < 3
                && !report
                    .junctions
                    .iter()
                    .any(|j| p[0].abs_diff(j[0]) + p[1].abs_diff(j[2]) < 4)
            {
                stripe.insert(p);
            }
            if !s.bridge {
                let walks = if s.width >= 9 { 4 } else { 2 };
                interior.extend(square(p, s.width.saturating_sub(walks).max(1)));
                for q in square(p, s.width) {
                    let r = rank.entry(q).or_default();
                    *r = (*r).max(tier);
                }
            }
        }
    }
    for p in &mut report.junctions {
        p[1] = grades[&xz(*p)]
    }
    for s in &mut report.streets {
        s.grade = Some(profile::measure(s, cells, &grades, &report.deck));
    }
    for (&p, &y) in &grades {
        let c = &mut cells[index(p).unwrap()];
        let deck = report.deck.get(&p);
        let over_water = deck.is_some_and(|d| d.water.is_some());
        if !over_water && c.surface.unwrap().ground().abs_diff(y) > 4 {
            report.block(
                "earthwork",
                Some(p),
                "道路开挖超过 4 格，请调整走向或先整地",
            );
            return Ok(());
        }
        if !over_water {
            c.surface = Some(Surface::new(y, None).map_err(|e| e.to_string())?);
        }
        c.road = true;
        c.tree = false;
        c.detail = None;
        c.material = None;
        let material = if deck.is_some_and(|d| d.timber) {
            "minecraft:oak_planks"
        } else if matches!(owners[&p].paving, Paving::Town) {
            match (rank.get(&p), deck) {
                (_, Some(d)) if d.walk => "minecraft:smooth_stone",
                (_, Some(_)) => "minecraft:gray_concrete",
                (Some(1), _) => "minecraft:coarse_dirt",
                (Some(2), _) if !interior.contains(&p) => "minecraft:andesite",
                (Some(2), _) => "minecraft:stone_bricks",
                _ if stripe.contains(&p) => "minecraft:yellow_concrete",
                _ if !interior.contains(&p) => "minecraft:smooth_stone",
                _ => "minecraft:gray_concrete",
            }
        } else if deck.map_or_else(|| !interior.contains(&p), |d| d.walk) {
            "minecraft:smooth_stone"
        } else {
            match owners[&p].paving {
                Paving::Stone => "minecraft:stone_bricks",
                Paving::Town => unreachable!("graded above"),
                Paving::Brick => "minecraft:bricks",
                Paving::Gravel if over_water => "minecraft:stone_bricks",
                Paving::Gravel => "minecraft:gravel",
            }
        };
        report.writes.insert(
            xyz(p, y),
            BlockState::new(material).map_err(|e| e.to_string())?,
        );
    }
    Ok(())
}
