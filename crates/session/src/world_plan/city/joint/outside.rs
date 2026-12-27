//! Connect thresholds to the existing street and build an independent
//! open-air stair and terrace for upper-floor public access.
use super::*;
use building::{Shape, add, step};
use site::{Site, arcs};
#[derive(Default)]
pub(super) struct Yard {
    pub pavement: BTreeMap<Point, i32>,
    pub doors: Vec<Door>,
    pub endpoints: Option<(Pos, Pos)>,
    pub stairs: Vec<Vec<Pos>>,
    pub plaza: BTreeSet<Pos>,
    pub upper_lane: Vec<Pos>,
}
impl Yard {
    fn pave(&mut self, at: Pos) -> Result<(), String> {
        if self
            .pavement
            .insert(xz(at), at[1])
            .is_some_and(|old| old != at[1])
        {
            return Err(format!("两条引道在 {at:?} 的标高不一致"));
        }
        Ok(())
    }
    fn landing(&mut self, mark: &Mark, path: &[Pos]) -> Result<(), String> {
        let [dx, dz] = DIRS[face(&mark.face).unwrap()];
        let width = i32::from(mark.width);
        for &p in path {
            for l in -((width - 1) / 2)..=width / 2 {
                self.pave(add(p, [-dz * l, 0, dx * l]))?;
            }
        }
        Ok(())
    }
}
pub(super) fn make(
    site: Site,
    shape: &Shape,
    name: &str,
    fronts: &delivery::Frontages<'_>,
) -> Result<Yard, String> {
    let mut yard = Yard::default();
    let y = site.road[1];
    let ring = site.rim(site.margin);
    let a = step(xz(site.road), DIRS[site.facing], -1);
    let upper = shape.upper();
    if let Some(top) = upper {
        let target = add(site.origin, top.local);
        let dir = DIRS[face(&top.face).unwrap()];
        let b = step(xz(target), dir, 2);
        let upper_y = target[1] + 2;
        let rise = upper_y - y;
        let paths = arcs(&ring, a, b)?;
        if paths[0].len() < rise as usize + 1 {
            return Err(format!("在 {target:?} 前需要更长的室外梯道"));
        }
        for path in paths {
            let length = path.len() - 1;
            let flat = ((length - rise as usize) / 2).min(4);
            let run = (length - 2 * flat).max(1);
            let mut stairs = vec![];
            for (i, p) in path.into_iter().enumerate() {
                // Shared landings remain level. Only the stair itself has a
                // 1:1 maximum step, never the surrounding arterial.
                let dy = (i.saturating_sub(flat).min(run) * rise as usize / run) as i32;
                let at = xyz(p, y + dy);
                if dy == rise {
                    yard.upper_lane.push(at);
                }
                if dy == 0 {
                    yard.plaza.insert(at);
                }
                yard.pave(at)?;
                stairs.push(at);
            }
            yard.stairs.push(stairs);
        }
        let mut lane = yard.stairs[0]
            .iter()
            .rev()
            .take_while(|p| p[1] == upper_y)
            .copied()
            .collect::<Vec<_>>();
        lane.reverse();
        lane.extend(
            yard.stairs[1]
                .iter()
                .rev()
                .skip(1)
                .take_while(|p| p[1] == upper_y)
                .copied(),
        );
        yard.upper_lane = lane;
        yard.endpoints = Some((site.road, xyz(b, upper_y)));
    }
    // A normal street-front site reserves its perimeter so a later rotation
    // needs only the approach around this same foundation.
    for (i, m) in shape.marks.iter().enumerate() {
        let f = face(&m.face).unwrap();
        let at = add(site.origin, m.local);
        let mut path = Vec::new();
        let is_upper = upper.is_some_and(|u| u.id == m.id);
        let street_id = if is_upper {
            "upper-street"
        } else {
            "lower-street"
        };
        if let Some(street) = &m.street_id
            && street != street_id
            && street != &format!("{name}-{street_id}")
        {
            return Err(format!("入口 {} 指定的街段 {} 与现场不一致", m.id, street));
        }
        if is_upper {
            path.push(xyz(step(xz(at), DIRS[f], 1), at[1] + 1));
            path.push(yard.endpoints.unwrap().1);
            yard.landing(m, &path)?;
        } else {
            if at[1].abs_diff(y) > site.margin as u32 {
                return Err(format!("门槛 {at:?} 与街道的高差无法在室外消化"));
            }
            for n in 1..=site.margin {
                let surface = y + (at[1] - y).signum() * ((at[1] - y).abs() - n).max(0);
                path.push(xyz(step(xz(at), DIRS[f], n), surface));
            }
            yard.landing(m, &path)?;
            let last = xz(*path.last().unwrap());
            let bypass = m.purpose == Purpose::Freight
                && fronts.connect(site, name, m, &mut yard, &mut path);
            if !bypass && last != a {
                // Try both directions. Neither one may silently overwrite
                // a terrace, stairs or a delivery lane at a different level.
                let side = arcs(&ring, last, a)?
                    .into_iter()
                    .find(|arc| {
                        arc.iter()
                            .all(|p| yard.pavement.get(p).is_none_or(|&h| h == y))
                    })
                    .ok_or_else(|| format!("入口 {} 与室外台地相冲突", m.id))?;
                for &p in side.iter().skip(1) {
                    let q = xyz(p, y);
                    yard.pave(q)?;
                    path.push(q);
                }
            }
            if !bypass {
                path.push(site.road);
            }
            if i == 0 {
                let [dx, dz] = DIRS[site.facing];
                for n in -1..=1 {
                    let p = xyz(plus(a, [-dz * n, dx * n]), y);
                    if yard.pavement.get(&xz(p)).is_none_or(|&h| h == y) {
                        yard.pave(p)?;
                        yard.plaza.insert(p);
                    }
                }
            }
        }
        yard.doors.push(Door {
            id: m.id.clone(),
            at,
            face: FACES[f],
            purpose: m.purpose,
            width: m.width,
            height: m.height,
            street_id: format!("{name}-{street_id}"),
            reserved: shape.level == "L1",
            path,
        });
    }
    if yard
        .pavement
        .keys()
        .any(|&p| site.contains(p) || !site.area(site.margin).any(|q| q == p))
    {
        return Err("平台越出所属地块，或入口没有对外".into());
    }
    Ok(yard)
}
