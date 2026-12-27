//! Joint site selection. Only the cheap, immutable mask is used to rank
//! fronts. Full-width supports, permissions and actual headroom are checked
//! later, on the chosen candidate as well as on the final compiled volume.
use super::*;
use building::{Shape, step};

#[derive(Clone, Copy, Debug)]
pub(super) struct Site {
    pub origin: Pos,
    pub size: Pos,
    pub road: Pos,
    pub facing: usize,
    pub margin: i32,
}
impl Site {
    pub fn contains(&self, p: Point) -> bool {
        (self.origin[0]..self.origin[0] + self.size[0]).contains(&p[0])
            && (self.origin[2]..self.origin[2] + self.size[2]).contains(&p[1])
    }
    pub fn bounds(&self) -> [Pos; 2] {
        [
            self.origin,
            std::array::from_fn(|i| self.origin[i] + self.size[i] - 1),
        ]
    }
    pub fn area(self, extra: i32) -> impl Iterator<Item = Point> {
        let [min, max] = self.bounds();
        (min[0] - extra..=max[0] + extra)
            .flat_map(move |x| (min[2] - extra..=max[2] + extra).map(move |z| [x, z]))
    }
    /// Clockwise circuit, each corner appears once. One-step paths may use
    /// either side without cutting diagonally through a wall.
    pub fn rim(&self, r: i32) -> Vec<Point> {
        let [a, b] = self.bounds();
        let (x, z, u, v) = (a[0] - r, a[2] - r, b[0] + r, b[2] + r);
        (x..u)
            .map(|t| [t, z])
            .chain((z..v).map(|t| [u, t]))
            .chain((x + 1..=u).rev().map(|t| [t, v]))
            .chain((z + 1..=v).rev().map(|t| [x, t]))
            .collect()
    }
}
pub(super) fn arcs(ring: &[Point], a: Point, b: Point) -> Result<[Vec<Point>; 2], String> {
    let i = ring
        .iter()
        .position(|&p| p == a)
        .ok_or("入口未落在建筑外沿")?;
    let j = ring
        .iter()
        .position(|&p| p == b)
        .ok_or("街道接合点不在平台边界")?;
    let n = ring.len();
    let left = (0..=(j + n - i) % n)
        .map(|k| ring[(i + k) % n])
        .collect::<Vec<_>>();
    let right = (0..=(i + n - j) % n)
        .map(|k| ring[(i + n - k) % n])
        .collect::<Vec<_>>();
    Ok(if left.len() <= right.len() {
        [left, right]
    } else {
        [right, left]
    })
}
pub(super) fn road_height(report: &Report, cells: &[LandscapeColumn], p: Point) -> Option<i32> {
    report
        .deck
        .get(&p)
        .map(|d| d.y)
        .or_else(|| elevation(cells, p))
}
pub(super) fn choose(
    ctx: &layout::Context<'_>,
    r: &Request,
    shapes: &[Shape],
    report: &Report,
    cells: &[LandscapeColumn],
    occupied: &BTreeSet<Point>,
) -> Result<Site, String> {
    let mut available = vec![false; cells.len()];
    for &p in &ctx.regions[&r.region_id] {
        let i = index(p).unwrap();
        available[i] =
            !occupied.contains(&p) && !report.road_cells.contains(&p) && !cells[i].protected;
    }
    let free = |p: Point| index(p).is_some_and(|i| available[i]);
    let goal = ctx.guide.sites[&r.id].2;
    let pier = report
        .places
        .iter()
        .find(|o| o.region_id == r.region_id && o.kind == "pier")
        .map(|o| xz(o.at));
    let market = matches!(r.role, Use::Market);
    let mut rough = Vec::new();
    for &q in &report.road_cells {
        if ctx.stop.stopped() {
            return Err(CANCELLED.into());
        }
        if report.deck.contains_key(&q) {
            continue;
        }
        let Some(y) = elevation(cells, q) else {
            continue;
        };
        for (f, shape) in shapes.iter().enumerate() {
            let dir = DIRS[f];
            if !free(step(q, dir, -1)) {
                continue;
            }
            let door = shape.primary();
            let margin = if shape.upper().is_some() { 2 } else { 1 };
            let front = step(q, dir, -(margin + 1));
            let origin = [
                front[0] - door.local[0],
                y - door.local[1],
                front[1] - door.local[2],
            ];
            if r.anchor.is_some_and(|a| a != xz(origin)) {
                continue;
            }
            if shape.upper().is_some() && r.facing.as_ref().is_some_and(|s| s != FACES[f]) {
                continue;
            }
            let site = Site {
                origin,
                size: shape.size,
                road: xyz(q, y),
                facing: f,
                margin,
            };
            let end = site.bounds()[1];
            if ![
                xz(origin),
                xz(end),
                [origin[0], end[2]],
                [end[0], origin[2]],
            ]
            .into_iter()
            .all(free)
            {
                continue;
            }
            let center = [origin[0] + shape.size[0] / 2, origin[2] + shape.size[2] / 2];
            let mut score = distance(center, goal) * 6;
            if market && let Some(p) = pier {
                score += distance(q, p)
                    * match ctx.guide.strategy {
                        Strategy::Terrace => 1,
                        Strategy::Split => 6,
                        Strategy::Realign => 4,
                    };
            }
            if matches!(r.role, Use::Market | Use::Tavern) {
                score += i32::from(ctx.water[index(q).unwrap()].min(40)) * 2;
            }
            if r.role == Use::Lookout {
                score -= y * 3;
            }
            if ctx.guide.strategy == Strategy::Terrace {
                score -= (y - 64) * 4;
            }
            // Ties are resolved geometrically, independently of collection order.
            rough.push((score, site));
        }
    }
    rough.sort_unstable_by_key(|(cost, s)| (*cost, s.origin, s.facing, s.road));
    let mut best = None;
    let mut failure = None;
    let mut accepted = 0;
    for (price, site) in rough {
        if ctx.stop.stopped() {
            return Err(CANCELLED.into());
        }
        let mut effort = 0;
        let mut climbs = 0;
        let mut feasible = true;
        for p in site.area(site.margin) {
            if !free(p) {
                failure.get_or_insert(p);
                feasible = false;
                break;
            }
            let h = elevation(cells, p).ok_or("地块高程未知")?;
            let base = site.origin[1] - 1;
            let cut = h - base;
            if site.contains(p) && cut.abs() > 4 || !site.contains(p) && cut.abs() > 5 {
                failure.get_or_insert(p);
                feasible = false;
                break;
            }
            effort += cut.abs();
            if cut > 0 {
                climbs += cut;
            }
        }
        if !feasible {
            continue;
        }
        if let Some(f) = r.facing.as_deref().and_then(face)
            && shapes[f].size != site.size
        {
            continue;
        }
        let mut cost = price + effort * 16 / (site.size[0] * site.size[2])
            - if ctx.guide.strategy == Strategy::Terrace {
                climbs / 3
            } else {
                0
            };
        let selected = r.facing.as_deref().and_then(face).unwrap_or(site.facing);
        let shape = &shapes[selected];
        if shape.marks.iter().any(|d| d.purpose == Purpose::Freight) {
            let fronts = delivery::Frontages {
                report,
                cells,
                spec: ctx.spec,
            };
            let Ok(yard) = outside::make(site, shape, &r.id, &fronts) else {
                continue;
            };
            for need in ctx
                .spec
                .relations
                .iter()
                .filter(|s| s.kind == RelationKind::FreightOutside && s.object_id == r.id)
            {
                let serves = yard.doors.iter().any(|d| {
                    d.purpose == Purpose::Freight
                        && need.entrance_id.as_ref().is_none_or(|s| s == &d.id)
                        && d.path.iter().all(|p| !yard.plaza.contains(p))
                        && need
                            .side
                            .as_ref()
                            .is_none_or(|s| delivery::on_side(&yard.plaza, &d.path, s))
                });
                if !serves {
                    cost += if need.required { 5000 } else { 54 };
                }
            }
        }
        if best.as_ref().is_none_or(|(old, _)| cost < *old) {
            best = Some((cost, site));
        }
        accepted += 1;
        if accepted >= 16 {
            break;
        }
    }
    best.map(|(_, s)| s).ok_or_else(|| {
        if let Some(p) = r.anchor {
            format!("{} 在固定位置 {p:?} 没有可保留的入口、支撑或接路空间", r.id)
        } else if let Some(p) = failure {
            format!(
                "{} 在 {p:?} 附近被道路、保护范围或地基高差阻挡，请调整地块",
                r.id
            )
        } else {
            format!("{} 缺少兼容的临街地块，请增大分区或改变道路间距", r.id)
        }
    })
}
