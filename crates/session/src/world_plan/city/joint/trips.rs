//! Relative daily trips. Use the same source/destination demand for each
//! proposal. Never count a blank reservation as a functioning business.
use super::*;
mod flows;

pub(super) fn demand(role: Use) -> u32 {
    match role {
        Use::School => 72,
        Use::Market => 54,
        Use::Station => 96,
        Use::House => 16,
        Use::Tavern => 24,
        Use::Shop => 32,
        Use::Lookout => 4,
        Use::Unknown => 0,
    }
}
fn exertion(path: &[Pos]) -> u64 {
    let mut grade = 0;
    let mut cost = 0;
    for w in path.windows(2) {
        let up = w[1][1] > w[0][1];
        grade = if up { grade + 1 } else { 0 };
        cost +=
            10 + u64::from(up) * 8 + u64::from(grade > 3) * 5 + u64::from(w[1][1] < w[0][1]) * 3;
    }
    cost
}
fn utility(path: &[Pos], fronts: usize, via_plaza: bool) -> i64 {
    let cost = exertion(path) as i64;
    // Keep the reward bounded. Visiting a storefront repeatedly never
    // makes an arbitrarily long detour attractive.
    let appeal = (fronts as i64 * 32 + if fronts > 0 && via_plaza { 22 } else { 0 }).min(cost / 4);
    appeal - cost
}
fn plaza_for<'a>(review: &'a Review, id: &str) -> Option<&'a BTreeSet<Pos>> {
    review.proof.plazas.get(id)
}
fn faces_plaza(review: &Review, o: &Object) -> bool {
    o.state == State::Open
        && o.doors.iter().any(|d| {
            !d.reserved
                && matches!(d.purpose, Purpose::Customer | Purpose::Public)
                && d.path
                    .iter()
                    .take(2)
                    .any(|p| plaza_for(review, &o.id).is_some_and(|area| area.contains(p)))
        })
}
fn frontage(review: &Review, path: &[Pos]) -> usize {
    let visited = path.iter().copied().collect::<BTreeSet<_>>();
    review
        .objects
        .iter()
        .filter(|o| {
            matches!(o.role, Use::Tavern | Use::Market | Use::Shop)
                && faces_plaza(review, o)
                && plaza_for(review, &o.id).is_some_and(|area| !area.is_disjoint(&visited))
        })
        .count()
}
fn pier(report: &Report, region: u32) -> Option<Pos> {
    report
        .streets
        .iter()
        .find(|s| s.tier == Some("pier") && s.id == format!("zone-{region}-pier"))
        .and_then(|s| s.points.last().copied())
}
pub(super) fn gateway(report: &Report, region: u32) -> Option<Pos> {
    pier(report, region).or_else(|| {
        report
            .streets
            .iter()
            .find(|s| s.manual || s.tier == Some("main"))
            .or_else(|| report.streets.first())
            .and_then(|s| s.points.first().copied())
    })
}
fn link(id: &str, from: &str, to: &str, kind: &'static str, path: Vec<Pos>, demand: u32) -> Route {
    let mut r = movement::route(id, kind, path, demand);
    r.from = from.into();
    r.to = to.into();
    r
}
struct Trips<'a> {
    report: &'a Report,
    graph: &'a Network,
    budget: &'a mut usize,
    stop: &'a Stop,
}
impl Trips<'_> {
    fn path(&mut self, a: Pos, b: Pos) -> Option<Vec<Pos>> {
        self.graph
            .path(a, b, Traveller::default(), self.budget, || {
                self.stop.stopped()
            })
            .ok()
            .map(|r| r.cells)
    }
    fn via(&mut self, a: Pos, p: Pos, b: Pos) -> Option<Vec<Pos>> {
        let mut one = self.path(a, p)?;
        let prev = one
            .iter()
            .copied()
            .filter(|&q| q != p)
            .collect::<BTreeSet<_>>();
        let two = self
            .graph
            .path_where(
                p,
                b,
                Traveller::default(),
                self.budget,
                || self.stop.stopped(),
                |q| !prev.contains(&q),
            )
            .ok()?;
        one.extend(two.cells.into_iter().skip(1));
        Some(one)
    }
    fn customer(&mut self, o: &Object, door: &Door, review: &Review) -> Option<flows::Access> {
        let start = gateway(self.report, o.region_id)?;
        let goal = *door.path.first()?;
        let direct = self.path(start, goal)?;
        let shortest = direct.len();
        let count = frontage(review, &direct);
        let mut best = (utility(&direct, count, count > 0), direct, count);
        for other in &review.objects {
            if other.region_id != o.region_id || other.id == o.id || !faces_plaza(review, other) {
                continue;
            }
            let Some(plaza) = plaza_for(review, &other.id)
                .and_then(|s| {
                    s.iter()
                        .min_by_key(|&&q| distance(xz(q), xz(start)) + distance(xz(q), xz(goal)))
                })
                .copied()
            else {
                continue;
            };
            if best.1.contains(&plaza)
                || distance(xz(start), xz(plaza)) + distance(xz(plaza), xz(goal))
                    > best.1.len() as i32 * 4 / 3 + 3
            {
                continue;
            }
            let Some(via) = self.via(start, plaza, goal) else {
                continue;
            };
            let fronts = frontage(review, &via);
            let score = utility(&via, fronts, true);
            if score > best.0 {
                best = (score, via, fronts);
            }
        }
        let kind = if best.2 > 0 { "plaza" } else { "direct" };
        let extra = best.1.len().saturating_sub(shortest);
        let weight = (u64::from(door.width) * 100_000 / (1 + exertion(&best.1))).max(1);
        let mut route = link(
            &format!("{}-{}-{}", o.id, door.id.len(), door.id),
            &format!("r{}-gateway", o.region_id),
            &o.id,
            kind,
            best.1,
            0,
        );
        route.door_id = Some(door.id.clone());
        Some(flows::Access {
            route,
            fronts: best.2 as u32,
            extra,
            weight,
        })
    }
    fn freight(&mut self, r: &Relation, o: &Object, review: &Review) -> Option<Route> {
        let gate = gateway(self.report, o.region_id)?;
        let allowed = |p: Pos| {
            !review.proof.plazas.values().any(|s| s.contains(&p))
                && review
                    .proof
                    .floors
                    .get(&p)
                    .is_some_and(|tag| tag.owner == 0)
        };
        let mut best: Option<Vec<Pos>> = None;
        for d in o.doors.iter().filter(|d| {
            d.purpose == Purpose::Freight
                && !d.reserved
                && r.entrance_id.as_ref().is_none_or(|s| s == &d.id)
        }) {
            if let Some(side) = r.side.as_deref()
                && !delivery::on_side(plaza_for(review, &o.id)?, &d.path, side)
            {
                continue;
            }
            let user = movement::door_user(d);
            let mut path = vec![d.at];
            path.extend_from_slice(&d.path);
            if path.windows(2).any(|w| {
                self.graph
                    .allowed_step_where(w[0], w[1], user, |p| {
                        p[1] == d.at[1]
                            && review
                                .proof
                                .floors
                                .get(&p)
                                .is_some_and(|t| t.owner != 0 && t.allowed & walk::FREIGHT != 0)
                            || allowed(p)
                    })
                    .is_err()
            }) {
                continue;
            }
            // Trace from the annotated threshold outwards. This keeps the
            // declared side of even-width doors stable along the approach.
            let Ok(exit) = self.graph.path_where(
                *path.last()?,
                gate,
                user,
                self.budget,
                || self.stop.stopped(),
                allowed,
            ) else {
                continue;
            };
            path.extend(exit.cells.into_iter().skip(1));
            if best.as_ref().is_none_or(|b| exertion(&path) < exertion(b)) {
                best = Some(path);
            }
        }
        let mut route = link(
            &format!("delivery-{}", r.id),
            &o.id,
            "delivery-gate",
            "freight",
            best?,
            0,
        );
        route.door_id = o
            .doors
            .iter()
            .find(|d| route.path.first() == Some(&d.at))
            .map(|d| d.id.clone());
        Some(route)
    }
}
#[allow(clippy::too_many_arguments)]
pub(super) fn assess(
    spec: &Spec,
    review: &mut Review,
    graph: &Network,
    report: &Report,
    metrics: &mut Metrics,
    budget: &mut usize,
    stop: &Stop,
) -> Result<(i64, Vec<String>), String> {
    let mut trips = Trips {
        graph,
        report,
        budget,
        stop,
    };
    flows::through(review, metrics);
    let mut reachable_shops = 0;
    for o in &review.objects {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        let amount = flows::daily(o);
        if amount == 0 {
            metrics.unknown += 1;
            continue;
        }
        if o.state != State::Open {
            metrics.unreachable += amount;
            continue;
        }
        let choices = o
            .doors
            .iter()
            .filter(|d| {
                !d.reserved
                    && match o.role {
                        Use::House => matches!(d.purpose, Purpose::Resident | Purpose::Public),
                        _ => matches!(d.purpose, Purpose::Customer | Purpose::Public),
                    }
            })
            .filter_map(|d| trips.customer(o, d, review))
            .collect::<Vec<_>>();
        if choices.is_empty() {
            metrics.unreachable += amount;
            continue;
        }
        metrics.reachable += amount;
        if matches!(o.role, Use::Market | Use::Tavern | Use::Shop) {
            reachable_shops += 1;
        }
        review
            .routes
            .extend(flows::assign(choices, amount, metrics));
    }
    let mut notes = vec![];
    let mut preference = 0;
    let mut fulfilled = 0;
    for r in &spec.relations {
        let o = review
            .objects
            .iter()
            .find(|o| o.id == r.object_id)
            .ok_or("找不到要求对应的建筑")?;
        let lower = &o.doors[0];
        let mut at = Some(lower.at);
        let mut status = "conflict";
        let text = match r.kind {
            RelationKind::Outdoor => {
                if review.proof.endpoints.contains_key(&o.id)
                    && ["outdoor", "removed"].iter().all(|k| {
                        review
                            .routes
                            .iter()
                            .any(|p| p.id == format!("{}-{k}", o.id))
                    })
                {
                    status = "met";
                    "关闭和拆除建筑后仍可往返上下街"
                } else {
                    "缺少独立的室外通道"
                }
            }
            RelationKind::UpperStreet => {
                if let Some(&(_, b)) = review.proof.endpoints.get(&o.id)
                    && o.doors.iter().any(|d| {
                        d.purpose == Purpose::Public && d.path.last() == Some(&b) && !d.reserved
                    })
                {
                    at = Some(b);
                    status = "met";
                    if o.state == State::Removed {
                        "建筑已拆除，保留原上街接点"
                    } else {
                        "上层入口已接入上街"
                    }
                } else {
                    "没有已验证的上门与上街接点"
                }
            }
            RelationKind::LowerPier => {
                if let Some(p) = pier(report, o.region_id) {
                    if !lower.reserved
                        && o.state == State::Open
                        && trips.path(p, lower.path[0]).is_some()
                    {
                        status = "met";
                        "码头沿下街可抵达市场入口"
                    } else {
                        "从码头到下门缺少通路"
                    }
                } else {
                    status = "unknown";
                    "没有可用码头，请核对水岸和分区"
                }
            }
            RelationKind::FacePlaza => {
                if faces_plaza(review, o) {
                    status = "met";
                    "入口直接朝向公共平台"
                } else {
                    "入口未朝向公共平台，请转向或调整地块"
                }
            }
            RelationKind::FreightOutside => {
                if !o.doors.iter().any(|d| {
                    d.purpose == Purpose::Freight
                        && r.entrance_id.as_ref().is_none_or(|s| s == &d.id)
                }) {
                    status = "unknown";
                    "素材尚未标注指定的卸货门"
                } else if o.state == State::Open
                    && let Some(trip) = trips.freight(r, o, review)
                {
                    at = trip.path.first().copied();
                    review.routes.push(trip);
                    status = "met";
                    "有独立送货路线绕开公共平台"
                } else {
                    "卸货门无法在指定方向避开公共空间"
                }
            }
        };
        review.relations.push(RelationCheck {
            id: r.id.clone(),
            status,
            at,
            message: text.into(),
        });
        if status == "met" {
            fulfilled += 1;
            if !r.required {
                preference += 1;
            }
        } else if r.required {
            return Err(format!(
                "{} · {} · {:?}，{}",
                o.id,
                r.id,
                at.unwrap_or(lower.at),
                text
            ));
        } else {
            notes.push(text.into());
        }
    }
    // Register an observed delivery route even when the author did not
    // explicitly mark it as required. An unmarked bay is never invented.
    for o in &review.objects {
        if o.state != State::Open
            || !o
                .doors
                .iter()
                .any(|d| !d.reserved && d.purpose == Purpose::Freight)
            || spec
                .relations
                .iter()
                .any(|r| r.object_id == o.id && r.kind == RelationKind::FreightOutside)
        {
            continue;
        }
        let silent = Relation {
            id: format!("auto:{}", o.id),
            object_id: o.id.clone(),
            kind: RelationKind::FreightOutside,
            required: false,
            entrance_id: None,
            side: None,
        };
        if let Some(r) = trips.freight(&silent, o, review) {
            review.routes.push(r);
        }
    }
    flows::deliveries(review, metrics);
    if stop.stopped() {
        return Err(CANCELLED.into());
    }
    if *trips.budget == 0 {
        return Err("通行检查达到搜索上限，未验证部分保留原稿".into());
    }
    let mut freight = BTreeSet::new();
    for r in review.routes.iter().filter(|r| r.kind == "freight") {
        let door = movement::freight_door(review, r)?;
        for pair in r.path.windows(2) {
            walk::crossing(pair[0], pair[1], door.width, |p, _| {
                freight.insert(p);
                Ok(())
            })
            .map_err(|e| format!("{} · {:?}", e.reason, e.at))?;
        }
    }
    let visitors = review
        .routes
        .iter()
        .filter(|r| matches!(r.kind, "plaza" | "direct"))
        .flat_map(|r| r.path.iter().copied())
        .collect::<BTreeSet<_>>();
    metrics.freight_crossings = freight.intersection(&visitors).count() as u32;
    let score = i64::from(metrics.reachable) * 140
        + i64::from(metrics.frontages) * 30
        + i64::from(metrics.plaza_trips) * 8
        + preference * 250
        - i64::from(metrics.freight_crossings) * 14
        - i64::from(metrics.freight_unserved) * 24
        - (metrics.steep_steps as i64) / 3
        - (metrics.walk as i64 + metrics.climb as i64 * 2) / 6
        - i64::from(metrics.earthwork) * 2;
    notes.insert(
        0,
        format!(
            "全天预计可达 {} 人次，未接通 {} 人次。{} 处商业入口可达，经公共平台 {} 人次。",
            metrics.reachable, metrics.unreachable, reachable_shops, metrics.plaza_trips
        ),
    );
    notes.insert(
        1,
        format!(
            "满足 {fulfilled}/{} 项要求，累计步行 {} 格、上行 {} 格，路面与地基挖填 {} 格。",
            spec.relations.len(),
            metrics.walk,
            metrics.climb,
            metrics.earthwork
        ),
    );
    Ok((score, notes))
}
#[test]
fn living_street_beats_a_small_detour_only_for_real_fronts() {
    let path = |n: i32| (0..=n).map(|x| [x, 64, 0]).collect::<Vec<_>>();
    let direct = utility(&path(64), 0, false);
    assert!(utility(&path(72), 3, true) > direct);
    assert!(utility(&path(72), 0, true) < direct);
    assert!(utility(&path(108), 20, true) < direct);
}
