use super::*;
use building::{Shape, add, material};
use outside::Yard;
use owf_world::{
    site_solver::{Plan, Pose},
    tools::{Mirror, RotationY},
};
use site::Site;

pub(super) struct Context<'a> {
    pub cfg: &'a City,
    pub spec: &'a Spec,
    pub guide: &'a Guidance,
    pub regions: &'a BTreeMap<u32, Vec<Point>>,
    pub approvals: &'a [Approval],
    pub water: &'a [u16],
    pub stop: &'a Stop,
}

impl Review {
    pub(in crate::world_plan::city) fn awaiting_approval(&self) -> bool {
        !self.approvals.is_empty()
    }
}
struct Instance<'a> {
    r: &'a Request,
    site: Site,
    shape: &'a Shape,
    yard: Yard,
    owner: u32,
}
fn rotation(n: u16) -> RotationY {
    [
        RotationY::Deg0,
        RotationY::Deg90,
        RotationY::Deg180,
        RotationY::Deg270,
    ][usize::from(n / 90)]
}
fn record_change(
    review: &mut Review,
    r: &Request,
    at: Pos,
    old: Option<&BlockState>,
    next: Option<&BlockState>,
) {
    if old == next {
        return;
    }
    let string = |b: Option<&BlockState>| {
        b.map(ToString::to_string)
            .unwrap_or_else(|| "minecraft:air".into())
    };
    review.changes.push(Change {
        at,
        before: string(old),
        after: string(next),
        owner: r.id.clone(),
    });
}

impl Instance<'_> {
    fn dependency(&self) -> Result<Plan, String> {
        let site = self.site;
        let asset_cells = self
            .shape
            .blocks
            .keys()
            .map(|p| add(site.origin, *p))
            .collect::<Vec<_>>();
        let mut touched = asset_cells.clone();
        let pave = self
            .yard
            .pavement
            .iter()
            .map(|(&p, &y)| xyz(p, y))
            .collect::<Vec<_>>();
        touched.extend(&pave);
        let mut reserved = BTreeSet::new();
        for d in &self.yard.doors {
            let mut prev = d.at;
            for &next in &d.path {
                walk::crossing(prev, next, d.width, |p, _| {
                    for n in -1..=i32::from(d.height) {
                        reserved.insert(add(p, [0, n, 0]));
                    }
                    Ok(())
                })
                .map_err(|e| format!("{} · {:?}", e.reason, e.at))?;
                prev = next;
            }
        }
        let mut reads = touched.clone();
        reads.extend(&reserved);
        Ok(Plan {
            pose: Pose {
                id: self.r.id.clone(),
                anchor: site.origin,
                rotation: rotation(self.shape.rotation),
                mirror: Mirror::None,
            },
            asset_target: site.origin,
            asset_cells,
            entrances: self.yard.doors.iter().map(|d| d.at).collect(),
            path: self.yard.doors[0].path.clone(),
            cut: vec![],
            fill: vec![],
            pave,
            reads,
            writes: touched,
            reserved: reserved.into_iter().collect(),
            score: 0,
        })
    }
    fn review_changes(
        &self,
        before: &Shape,
        ctx: &Context<'_>,
        fronts: &delivery::Frontages<'_>,
        review: &mut Review,
    ) -> Result<(), String> {
        let r = self.r;
        let shape = self.shape;
        let site = self.site;
        let mut removed = Vec::new();
        for (&local, old) in &shape.obstructed {
            let at = add(site.origin, local);
            record_change(review, r, at, Some(old), None);
            removed.push(at);
        }
        if !removed.is_empty() {
            let digest = signature(&(
                &review.digest,
                &r.id,
                site.origin,
                shape.rotation,
                &shape.asset,
                &self.yard.doors,
                &removed,
            ))?;
            match ctx.approvals.iter().find(|a| a.id == r.id) {
                Some(a) if a.digest != digest => {
                    return Err(format!("{} 的入口或依赖发生变化，请重新确认", r.id));
                }
                None => review.approvals.push(Requirement {
                    id: r.id.clone(),
                    digest,
                    reason: "门口有实墙。打通以下方块后才能通行，只修改本次放置副本".into(),
                    cells: removed,
                }),
                _ => {}
            }
        } else if ctx.approvals.iter().any(|a| a.id == r.id) {
            return Err(format!("{} 已没有同一批室内变化，旧确认不再有效", r.id));
        }
        let direct = r.facing.is_some()
            || r.anchor.is_some() && !r.locked
            || r.asset_id.is_some()
            || r.state != State::Open;
        let effect = if r.locked {
            "protected"
        } else if direct {
            "direct"
        } else {
            "review"
        };
        review.affected.push(Affected {
            id: r.id.clone(),
            effect,
            bounds: site.bounds(),
        });
        if r.state == State::Removed || shape.rotation != before.rotation {
            let footprint: BTreeSet<_> = before
                .blocks
                .keys()
                .chain(shape.blocks.keys())
                .copied()
                .collect();
            for p in footprint {
                let after = if r.state == State::Removed {
                    None
                } else {
                    shape.blocks.get(&p)
                };
                record_change(review, r, add(site.origin, p), before.blocks.get(&p), after);
            }
            if shape.rotation != before.rotation {
                let old = outside::make(site, before, &r.id, fronts)?;
                let keys = old
                    .pavement
                    .keys()
                    .chain(self.yard.pavement.keys())
                    .copied()
                    .collect::<BTreeSet<_>>();
                let paving = material("smooth_stone");
                let mut linked = false;
                for p in keys {
                    let a = old.pavement.get(&p);
                    let b = self.yard.pavement.get(&p);
                    if a == b {
                        continue;
                    }
                    linked = true;
                    if let Some(&h) = a {
                        record_change(review, r, xyz(p, h), Some(&paving), None);
                    }
                    if let Some(&h) = b {
                        record_change(review, r, xyz(p, h), None, Some(&paving));
                    }
                }
                if linked {
                    let [a, b] = site.bounds();
                    let m = site.margin;
                    review.affected.push(Affected {
                        id: format!("{}-approach", r.id),
                        effect: "linked",
                        bounds: [add(a, [-m, 0, -m]), add(b, [m, 0, m])],
                    });
                }
            }
        }
        if review.changes.len() > 65536 {
            return Err("局部改动超过 65,536 格，请分次调整".into());
        }
        Ok(())
    }
    fn connect(
        &self,
        review: &mut Review,
        report: &Report,
        cells: &[LandscapeColumn],
        stop: &Stop,
    ) -> Result<(), String> {
        let proof = &mut review.proof;
        let yard = &self.yard;
        if let Some(pair) = yard.endpoints {
            proof.endpoints.insert(self.r.id.clone(), pair);
        }
        if self.r.state == State::Removed || self.shape.level == "L1" {
            return Ok(());
        }
        let owner = self.owner;
        let mut local = Proof::default();
        let public = yard.endpoints.is_some();
        for &rel in self.shape.blocks.keys() {
            let at = add(self.site.origin, rel);
            let mark = yard.doors.iter().find(|d| d.at == at);
            let mut allowed = if public {
                walk::PUBLIC | walk::CUSTOMER
            } else {
                0
            };
            if let Some(door) = mark {
                allowed |= match door.purpose {
                    Purpose::Customer => walk::CUSTOMER,
                    Purpose::Resident => walk::RESIDENT,
                    Purpose::Public => walk::PUBLIC,
                    Purpose::Freight => walk::FREIGHT,
                };
            }
            // For marked wide doors each threshold lane shares permissions.
            for d in yard
                .doors
                .iter()
                .filter(|d| d.width > 1 && at[1] == d.at[1])
            {
                let [dx, dz] = DIRS[face(d.face).unwrap()];
                let w = i32::from(d.width);
                if (-((w - 1) / 2)..=w / 2).any(|i| add(d.at, [-dz * i, 0, dx * i]) == at) {
                    allowed |= match d.purpose {
                        Purpose::Customer => walk::CUSTOMER,
                        Purpose::Resident => walk::RESIDENT,
                        Purpose::Public => walk::PUBLIC,
                        Purpose::Freight => walk::FREIGHT,
                    };
                }
            }
            if allowed == 0 {
                continue;
            }
            let below = add(at, [0, -1, 0]);
            let supported = rel[1] == 0 || self.shape.blocks.contains_key(&add(rel, [0, -1, 0]));
            let tag = Tag {
                owner,
                interior: true,
                allowed,
                support: supported.then_some(below),
            };
            if mark.is_some() {
                proof.walkable.insert(at);
            }
            if self.r.state == State::Open || mark.is_some() {
                proof.floors.insert(at, tag);
            }
            local.floors.insert(at, tag);
        }
        if self.r.state == State::Open
            && let Some((a, b)) = yard.endpoints
        {
            let lower = &yard.doors[0];
            let upper = yard
                .doors
                .iter()
                .find(|d| d.path.last() == Some(&b))
                .ok_or("上门没有接到上街")?;
            let graph = movement::network(&local, |p| movement::sample(p, cells, report), stop)?;
            let inside = graph
                .path(lower.at, upper.at, Traveller::default(), &mut 65536, || {
                    stop.stopped()
                })
                .map_err(|e| format!("{} 楼内楼梯不通，{:?} · {}", self.r.id, e.at, e.reason))?;
            if lower.path.last() != Some(&a) {
                return Err("下门没有接到下街".into());
            }
            let path = lower
                .path
                .iter()
                .rev()
                .copied()
                .chain(inside.cells)
                .chain(upper.path.iter().copied())
                .collect();
            proof.inside.insert(self.r.id.clone(), path);
        }
        Ok(())
    }
}
fn grade(
    c: &mut LandscapeColumn,
    target: i32,
    road: bool,
    metrics: &mut Metrics,
) -> Result<(), String> {
    let old = c.surface.ok_or("地表信息不全")?;
    if c.protected || old.water().is_some() || old.ground().abs_diff(target) > 4 {
        return Err("不能在保护区域、水面或超过四格挖填的地面上建造".into());
    }
    metrics.earthwork += old.ground().abs_diff(target);
    c.surface = Some(Surface::new(target, None).map_err(|e| e.to_string())?);
    c.tree = false;
    c.detail = None;
    c.material = None;
    c.protected = true;
    c.road = road;
    Ok(())
}
impl Instance<'_> {
    fn build(
        self,
        report: &mut Report,
        review: &mut Review,
        cells: &mut [LandscapeColumn],
        metrics: &mut Metrics,
        stop: &Stop,
    ) -> Result<(), String> {
        let r = self.r;
        let shape = self.shape;
        let site = self.site;
        let yard = &self.yard;
        let lot_id = format!("j-{}", &signature(&r.id)?[..18]);
        let entrance = &yard.doors[0];
        let mut support = vec![];
        let mut approach = vec![];
        let mut changes = BTreeMap::new();
        let gone = r.state == State::Removed;
        let footprint = site.area(0).collect::<Vec<_>>();
        // The graded parcel is terrain shared with the surrounding street.
        // Removing a tenant takes its building, not the bank under the lane.
        for &p in &footprint {
            let ground = site.origin[1] - 1;
            grade(&mut cells[index(p).unwrap()], ground, false, metrics)?;
            if !gone {
                support.push(xyz(p, ground));
            }
        }
        if !gone {
            for (&p, b) in &shape.blocks {
                changes.insert(add(site.origin, p), b.clone());
            }
        }
        for (&p, &y) in &yard.pavement {
            let c = &mut cells[index(p).ok_or("引道超出草稿")?];
            let ground = c.surface.ok_or("引道所在列未知")?.ground();
            // Independent trestles underneath the elevated lane. Do not
            // disguise a large earthwork operation as land grading.
            let bed = ground.min(y - 1);
            grade(c, bed, true, metrics)?;
            for h in bed + 1..y {
                let at = xyz(p, h);
                support.push(at);
                changes.insert(at, material("stone_bricks"));
            }
            let at = xyz(p, y);
            changes.insert(
                at,
                material(if yard.plaza.contains(&at) {
                    "smooth_stone"
                } else {
                    "andesite"
                }),
            );
            review.proof.floors.insert(
                at,
                Tag {
                    support: Some(xyz(p, y - 1)),
                    ..Tag::default()
                },
            );
            review.proof.walkable.insert(at);
            approach.push(at);
        }
        if report.writes.len() + changes.len() > 262144 {
            return Err("街区超过 262,144 格，请缩小选区或减少建筑".into());
        }
        if let Some(p) = changes.keys().find(|p| report.writes.contains_key(*p)) {
            return Err(format!("覆盖已有道路或建筑 {p:?}"));
        }
        report.writes.append(&mut changes);
        self.connect(review, report, cells, stop)?;
        review.proof.plazas.insert(r.id.clone(), yard.plaza.clone());
        let mut street = |id: String, tier: &'static str, points: Vec<Pos>| {
            if points.len() < 2 {
                return;
            }
            report.streets.push(Street {
                id,
                manual: false,
                width: 1,
                points,
                tier: Some(tier),
                grade: None,
                bridge: false,
            });
        };
        let mut lower = entrance.path.clone();
        lower.reverse();
        street(entrance.street_id.clone(), "path", lower);
        for d in yard.doors.iter().filter(|d| d.purpose == Purpose::Freight) {
            street(
                format!("{}-delivery-{}", r.id, d.id),
                "path",
                d.path.clone(),
            );
        }
        street(
            format!("{}-upper-street", r.id),
            "lane",
            yard.upper_lane.clone(),
        );
        for (i, path) in yard.stairs.iter().enumerate() {
            street(format!("{}-stair-{i}", r.id), "path", path.clone());
        }
        let frontage = footprint
            .iter()
            .copied()
            .filter(|p| {
                p[0] == entrance.at[0] && DIRS[face(entrance.face).unwrap()][0] != 0
                    || p[1] == entrance.at[2] && DIRS[face(entrance.face).unwrap()][1] != 0
            })
            .collect();
        let lot = Lot {
            id: lot_id.clone(),
            region_id: r.region_id,
            cells: footprint,
            frontage,
            reason: if gone {
                "已拆除，保留室外通道"
            } else if shape.level == "L1" {
                "白模预留门位，尚未验证室内通行"
            } else {
                ""
            }
            .into(),
            towards: DIRS[face(entrance.face).unwrap()],
            terraced: yard.endpoints.is_some(),
        };
        report.lots.push(lot);
        if !gone {
            if !entrance.reserved {
                let (asset_id, version) = shape
                    .asset
                    .clone()
                    .unwrap_or_else(|| ("owf-volume-l2".into(), 1));
                report.buildings.push(Building {
                    lot_id: lot_id.clone(),
                    asset_id,
                    version,
                    origin: site.origin,
                    size: shape.size,
                    rotation: shape.rotation,
                    entrance: entrance.at,
                    path: entrance.path.clone(),
                });
            }
            let kind = match r.role {
                Use::Tavern => Some("tavern"),
                Use::Lookout => Some("lookout"),
                Use::Market => Some("fishMarket"),
                _ => None,
            };
            if let Some(kind) = kind {
                report.places.push(Place {
                    kind,
                    region_id: r.region_id,
                    at: entrance.at,
                    lot_id: Some(lot_id.clone()),
                });
            }
        }
        review.objects.push(Object {
            id: r.id.clone(),
            region_id: r.region_id,
            role: r.role,
            level: shape.level,
            lot_id,
            origin: site.origin,
            bounds: site.bounds(),
            rotation: shape.rotation,
            locked: r.locked,
            state: r.state,
            asset_id: shape.asset.as_ref().map(|(s, _)| s.clone()),
            version: shape.asset.as_ref().map(|(_, v)| *v),
            doors: self.yard.doors,
            support,
            approach,
        });
        Ok(())
    }
}
pub(super) fn arrange(
    ctx: &Context<'_>,
    report: &mut Report,
    review: &mut Review,
    cells: &mut [LandscapeColumn],
    metrics: &mut Metrics,
) -> Result<(), String> {
    let mut occupied = BTreeSet::new();
    let mut claimed = BTreeSet::new();
    for p in report.road_cells.iter().copied() {
        let y = site::road_height(report, cells, p).ok_or("道路高程缺失")?;
        review.proof.floors.insert(xyz(p, y), Tag::default());
    }
    for lot in &mut report.lots {
        let keep = ctx.cfg.pins.iter().any(|v| v.lot_id == lot.id);
        if ctx.cfg.omit.contains(&lot.id) {
            lot.reason = "玩家指定留空".into();
        }
        if keep || ctx.cfg.omit.contains(&lot.id) {
            occupied.extend(lot.cells.iter().copied());
        }
    }
    occupied.extend(report.writes.keys().map(|&p| xz(p)));
    let mut programs = ctx.spec.program.iter().collect::<Vec<_>>();
    programs.sort_by_key(|r| {
        (
            match r.role {
                Use::Market | Use::School | Use::Station => 0,
                Use::Tavern => 1,
                Use::House => 3,
                _ => 2,
            },
            &r.id,
        )
    });
    let mut plans: Vec<Plan> = Vec::new();
    for r in programs {
        if ctx.stop.stopped() {
            return Err(CANCELLED.into());
        }
        let base = building::prepare(ctx.cfg, ctx.spec, r)?;
        let shapes = (0..4)
            .map(|f| base.rotate(f))
            .collect::<Result<Vec<_>, _>>()?;
        let site = site::choose(ctx, r, &shapes, report, cells, &occupied)?;
        let before = &shapes[site.facing];
        let selected = r.facing.as_deref().and_then(face).unwrap_or(site.facing);
        let shape = &shapes[selected];
        let fronts = delivery::Frontages {
            report,
            cells,
            spec: ctx.spec,
        };
        let instance = Instance {
            r,
            site,
            shape,
            yard: outside::make(site, shape, &r.id, &fronts)?,
            owner: review.objects.len() as u32 + 1,
        };
        let dep = instance.dependency()?;
        if let Some(p) = plans.iter().find(|prior| !dep.compatible_with(prior)) {
            return Err(format!("{} 的门前平台或净空与 {} 冲突", r.id, p.pose.id));
        }
        plans.push(dep);
        instance.review_changes(before, ctx, &fronts, review)?;
        occupied.extend(site.area(site.margin));
        claimed.extend(site.area(site.margin));
        instance.build(report, review, cells, metrics, ctx.stop)?;
    }
    review.proof.checks = plans;
    for lot in &mut report.lots {
        if lot.id.starts_with("j-") {
            continue;
        }
        lot.cells.retain(|p| !claimed.contains(p));
        lot.frontage.retain(|p| !claimed.contains(p));
        if lot.reason.is_empty() && !ctx.cfg.pins.iter().any(|b| b.lot_id == lot.id) {
            lot.reason = "可继续规划".into();
        }
    }
    report
        .lots
        .retain(|l| !l.cells.is_empty() && !l.frontage.is_empty());
    if !report.lots.is_empty() {
        report.issues.retain(|issue| issue.code != "no_lots");
    }
    for object in &review.objects {
        for &at in &object.approach {
            let p = xz(at);
            // The landscape column stays at the foundation. The pedestrian
            // surface is the top of the independent stair or elevated deck.
            if !report.road_cells.insert(p) || report.deck.contains_key(&p) {
                return Err(format!("{} 的过道与既有路面重叠，位置 {at:?}", object.id));
            }
            report.deck.insert(
                p,
                bridge::Deck {
                    y: at[1],
                    walk: true,
                    water: None,
                    timber: false,
                },
            );
        }
    }
    Ok(())
}
