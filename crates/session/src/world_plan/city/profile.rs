//! Integer vertical alignment. Horizontal route choice and roadbed elevations
//! are separate: sample the unmodified ground, then fit every crossing once.
use super::*;
use std::{cmp::Reverse, collections::BinaryHeap};

const SCALE: i32 = 12;
const MISSING: i32 = i32::MAX;
const LIMIT: i32 = 4 * SCALE;
type Heights = BTreeMap<Point, i32>;
type Deck = BTreeMap<Point, bridge::Deck>;

#[derive(Default, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Grade {
    relief: i32,
    ascent: i32,
    descent: i32,
    max_step: i32,
    max_run_rise: i32,
    max_cut: i32,
    max_fill: i32,
    switchbacks: usize,
}

#[derive(Clone, Copy, Default)]
struct Target {
    ground: i32,
    preferred: i32,
    rank: i32,
    distance: i32,
    pinned: bool,
    crossing: bool,
    extra: i32,
}

fn tier(s: &Street) -> i32 {
    match s.tier {
        Some("main") => 3,
        Some("lane") => 2,
        Some("path") => 1,
        _ if s.width >= 5 => 3,
        _ if s.width >= 3 => 2,
        _ => 1,
    }
}

fn cross(p: Point, width: u8) -> impl Iterator<Item = Point> {
    let r = i32::from(width / 2);
    (-r..=r).flat_map(move |x| (-r..=r).map(move |z| plus(p, [x, z])))
}

// A single ramp edge has a cost measured in twelfths of a block. A major
// street cannot inherit a footpath's steeper allowance at a T-junction.
fn allowance(a: Target, b: Target) -> i32 {
    let base = if a.crossing && b.crossing {
        0
    } else {
        match a.rank.max(b.rank) {
            3 => 3,
            2 => 6,
            _ => 12,
        }
    };
    (base + a.extra.max(b.extra)).min(SCALE)
}

fn neighbours(i: usize) -> impl Iterator<Item = usize> {
    let col = i % SIDE;
    [
        (col > 0).then(|| i - 1),
        (col + 1 < SIDE).then_some(i + 1),
        (i >= SIDE).then(|| i - SIDE),
        (i + SIDE < SIDE * SIDE).then_some(i + SIDE),
    ]
    .into_iter()
    .flatten()
}

// Tightest upper bounds under y[next] <= y[current] + cost. Negating the
// sources produces the corresponding lower bounds. Runs on the connected
// road surface, so a river or a hole never creates a shortcut.
fn envelope(
    targets: &[Target],
    slots: &[usize],
    source: impl Fn(Target) -> i32,
    stop: &Stop,
) -> Result<Vec<i32>, String> {
    let mut values = vec![MISSING; targets.len()];
    let mut open = BinaryHeap::new();
    for &i in slots {
        let n = source(targets[i]);
        values[i] = n;
        open.push(Reverse((n, i)));
    }
    while let Some(Reverse((v, i))) = open.pop() {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        if v != values[i] {
            continue;
        }
        for j in neighbours(i) {
            if values[j] == MISSING {
                continue;
            }
            let next = v + allowance(targets[i], targets[j]);
            if next < values[j] {
                values[j] = next;
                open.push(Reverse((next, j)));
            }
        }
    }
    Ok(values)
}

pub(super) fn fit(
    report: &mut Report,
    cells: &[LandscapeColumn],
    grades: &mut Heights,
    stop: &Stop,
) -> Result<(), String> {
    let mut targets = vec![Target::default(); cells.len()];
    let mut slots = Vec::with_capacity(grades.len());
    for (&p, &height) in grades.iter() {
        let i = index(p).unwrap();
        let deck = report.deck.get(&p);
        let natural = cells[i].surface.unwrap().ground();
        let y = deck.map_or(natural, |d| d.y) * SCALE;
        targets[i] = Target {
            ground: y,
            preferred: height * SCALE,
            pinned: deck.is_some(),
            ..Default::default()
        };
        slots.push(i);
    }
    for s in &report.streets {
        if s.bridge || s.tier == Some("pier") {
            continue;
        }
        let rank = tier(s);
        let radius = match rank {
            3 => 4,
            2 => 2,
            _ => 0,
        };
        let mut prefix = vec![0_i64];
        for p in &s.points {
            if stop.stopped() {
                return Err(CANCELLED.into());
            }
            // Measure the entire right-of-way, not only the centre column.
            let mut levels: Vec<_> = cross(xz(*p), s.width)
                .map(|q| targets[index(q).unwrap()].ground)
                .collect();
            let n = levels.len();
            let median = *levels.select_nth_unstable(n / 2).1;
            prefix.push(prefix.last().unwrap() + i64::from(median));
        }
        for (k, &point) in s.points.iter().enumerate() {
            let p = xz(point);
            let a = k.saturating_sub(radius);
            let b = (k + radius + 1).min(s.points.len());
            let preferred = ((prefix[b] - prefix[a]) / (b - a) as i64) as i32;
            for q in cross(p, s.width) {
                let t = &mut targets[index(q).unwrap()];
                let distance = (q[0] - p[0]).abs() + (q[1] - p[1]).abs();
                if t.pinned || rank < t.rank || rank == t.rank && distance >= t.distance {
                    continue;
                }
                t.rank = rank;
                t.distance = distance;
                t.preferred = preferred;
            }
        }
    }
    for j in &report.junctions {
        let at = xz(*j);
        let y = targets[index(at).unwrap()].preferred;
        for p in cross(at, 3) {
            if let Some(i) = index(p)
                && grades.contains_key(&p)
                && !targets[i].pinned
            {
                targets[i].preferred = y;
                targets[i].crossing = true;
            }
        }
    }
    // Prefer 1:4 on through streets, 1:2 on local streets, full steps on paths.
    // Try tighter grades first. Pinned bridge decks and the cut/fill envelope
    // are hard constraints at every attempt. Never publish a partial road.
    let mut blocked = None;
    for relax in [1, 2, 3, 5, 7, 9, 12, 12, 12, 12, 12, 12] {
        let upper = envelope(
            &targets,
            &slots,
            |t| t.ground + if t.pinned { 0 } else { LIMIT },
            stop,
        )?;
        let lower = envelope(
            &targets,
            &slots,
            |t| -t.ground + if t.pinned { 0 } else { LIMIT },
            stop,
        )?;
        let mut conflict = false;
        for &i in &slots {
            if -lower[i] > upper[i] {
                // Loosen only the infeasible band. A remote cliff must not
                // make every unrelated road steeper or move its buildings.
                targets[i].extra = relax;
                blocked = Some(coord(i));
                conflict = true;
            }
        }
        if conflict {
            continue;
        }
        let top = envelope(&targets, &slots, |t| t.preferred, stop)?;
        let bottom = envelope(&targets, &slots, |t| -t.preferred, stop)?;
        for &i in &slots {
            let y = (top[i] - bottom[i])
                .div_euclid(2)
                .clamp(-lower[i], upper[i]);
            grades.insert(coord(i), (y + SCALE / 2).div_euclid(SCALE));
        }
        return Ok(());
    }
    report.block(
        "earthwork",
        blocked,
        "路面纵坡无法在四格挖填范围内接通，请绕过陡坡、延长引道或改用步道",
    );
    Ok(())
}

pub(super) fn measure(
    s: &Street,
    cells: &[LandscapeColumn],
    grades: &Heights,
    deck: &Deck,
) -> Grade {
    let mut stats = Grade::default();
    let (mut lo, mut hi) = (i32::MAX, i32::MIN);
    let mut last_turn = None;
    for (i, &p) in s.points.iter().enumerate() {
        lo = lo.min(p[1]);
        hi = hi.max(p[1]);
        if i > 0 {
            let d = p[1] - s.points[i - 1][1];
            stats.ascent += d.max(0);
            stats.descent += (-d).max(0);
            stats.max_step = stats.max_step.max(d.abs());
        }
        let prior = &s.points[i.saturating_sub(8)..=i];
        for &a in prior {
            stats.max_run_rise = stats.max_run_rise.max((p[1] - a[1]).abs());
        }
        if i >= 6 && i + 6 < s.points.len() && last_turn.is_none_or(|n| i > n + 8) {
            let u = s.points[i - 6];
            let v = s.points[i + 6];
            let a = [p[0] - u[0], p[2] - u[2]];
            let b = [v[0] - p[0], v[2] - p[2]];
            let dot = a[0] * b[0] + a[1] * b[1];
            let norm = |d: Point| d[0] * d[0] + d[1] * d[1];
            if dot < 0 && 4 * dot * dot >= norm(a) * norm(b) && u[1] != v[1] {
                stats.switchbacks += 1;
                last_turn = Some(i);
            }
        }
        if s.bridge || s.tier == Some("pier") {
            continue;
        }
        for q in cross(xz(p), s.width) {
            if deck.get(&q).is_some_and(|d| d.water.is_some()) {
                continue;
            }
            let d = grades[&q] - cells[index(q).unwrap()].surface.unwrap().ground();
            stats.max_cut = stats.max_cut.max(-d);
            stats.max_fill = stats.max_fill.max(d);
        }
    }
    if s.bridge || s.tier == Some("pier") {
        let centers: BTreeSet<_> = s.points.iter().copied().map(xz).collect();
        let axis = usize::from(s.points.first().unwrap()[0] == s.points.last().unwrap()[0]);
        for (&q, d) in deck {
            if d.water.is_some() || d.timber == s.bridge {
                continue;
            }
            let mut mid = xz(s.points[0]);
            mid[axis] = q[axis];
            if !centers.contains(&mid)
                || (q[1 - axis] - mid[1 - axis]).abs() > i32::from(s.width / 2).max(2)
            {
                continue;
            }
            let diff = d.y - cells[index(q).unwrap()].surface.unwrap().ground();
            stats.max_cut = stats.max_cut.max(-diff);
            stats.max_fill = stats.max_fill.max(diff);
        }
    }
    stats.relief = if s.points.is_empty() { 0 } else { hi - lo };
    stats
}
