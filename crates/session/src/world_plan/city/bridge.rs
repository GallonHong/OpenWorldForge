//! Explicit, two-socket crossing. Work in a local longitudinal frame so the
//! shared road profile can be used in either direction along X or Z.
use super::*;
use owf_world::roads::{Alignment, Section, Strip, Transition};

#[derive(Clone)]
pub(super) struct Deck {
    pub y: i32,
    pub walk: bool,
    pub water: Option<i32>,
    pub timber: bool,
}

const OUTER: Section = Section {
    left: 2,
    carriageway: 9,
    right: 2,
};
const RUN: i32 = 8;

pub(super) fn span(
    stroke: &Stroke,
    facts: &Snapshot,
    owners: &BTreeMap<Point, &Zone>,
    report: &mut Report,
) -> Result<(), (Point, &'static str)> {
    let a = stroke.points[0];
    let b = stroke.points[1];
    if stroke.width != 13 || stroke.points.len() != 2 || (a[0] != b[0] && a[1] != b[1]) {
        return Err((a, "桥梁需要两个沿 X 或 Z 排列的端点，路宽 13 格"));
    }
    let dir = [(b[0] - a[0]).signum(), (b[1] - a[1]).signum()];
    let len = (b[0] - a[0]).abs() + (b[1] - a[1]).abs();
    let point = |t: i32, side: i32| {
        [
            a[0] + t * dir[0] - side * dir[1],
            a[1] + t * dir[1] + side * dir[0],
        ]
    };
    let surface = |p| facts.get(p).and_then(|c| c.surface);
    let mut first = len;
    let mut last = 0;
    let mut level = None;
    let mut crosses = false;
    for t in 0..=len {
        for side in -6..=6 {
            if let Some(y) = surface(point(t, side)).and_then(Surface::water) {
                first = first.min(t);
                last = last.max(t);
                crosses |= side == 0;
                level = Some(level.map_or(y, |h: i32| h.max(y)));
            }
        }
    }
    if !crosses {
        return Err((a, "桥梁中心线未跨越水面，请改用普通道路或移动端点"));
    }
    if first == last {
        last += 1;
    }
    let run = [first, len - last];
    if run.iter().any(|&n| n < RUN) {
        return Err((
            if first < RUN { a } else { b },
            "桥头两端均需在完整路宽上保留至少 8 格陆地，请延长引道",
        ));
    }
    let tr = Transition::fit(OUTER, 11, 7, RUN as u16, run.map(|n| n as u16))
        .map_err(|_| (a, "桥头无法保留两侧各 2 格步道"))?;
    let deck = level.unwrap() + 3;
    let bank = |t| {
        surface(point(t, 0))
            .map(|s| s.ground())
            .ok_or((point(t, 0), "桥头地面未知"))
    };
    let frame = Alignment {
        sockets: [[0, deck, first], [0, deck, last]],
        ends: [
            [0, bank(first - RUN)?, first - RUN],
            [0, bank(last + RUN)?, last + RUN],
        ],
    };
    let rows = frame
        .sample(tr, 4096)
        .map_err(|_| (a, "桥头地面高差超过引道长度，请调整桥位"))?;
    let mut y = vec![deck; (len + 1) as usize];
    for row in rows {
        y[row.center[2] as usize] = row.center[1];
    }
    for t in (0..first - RUN).rev().chain(last + RUN + 1..=len) {
        let adj = y[if t < first {
            (t + 1) as usize
        } else {
            (t - 1) as usize
        }];
        y[t as usize] = bank(t)?.clamp(adj - 1, adj + 1);
    }
    let mut points = Vec::new();
    let mut columns = BTreeMap::new();
    for t in 0..=len {
        let height = y[t as usize];
        let section = tr.at(t.abs_diff(t.clamp(first, last)) as u16);
        let center = point(t, 0);
        points.push(xyz(center, height));
        for col in 0..section.width() {
            let p = point(t, col as i32 - (section.width() / 2) as i32);
            let here = if index(p).is_some() { p } else { center };
            if !owners.contains_key(&p) || facts.get(p).is_none_or(|c| c.protected) {
                return Err((here, "桥梁超出分区或碰到保护范围，请检查桥面与步道"));
            }
            let land = surface(p).ok_or((here, "桥下地形未知"))?;
            if report.deck.contains_key(&p) {
                return Err((here, "两座桥的施工范围重叠，请移动端点"));
            }
            columns.insert(
                p,
                Deck {
                    timber: false,
                    y: height,
                    walk: section.strip(col) != Some(Strip::Road),
                    water: land.water(),
                },
            );
        }
    }
    report.road_cells.extend(columns.keys().copied());
    report.deck.append(&mut columns);
    report.streets.push(Street {
        id: format!("manual-{}", stroke.id),
        manual: true,
        bridge: true,
        tier: None,
        grade: None,
        width: stroke.width,
        points,
    });
    Ok(())
}
