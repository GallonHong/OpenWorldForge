use super::*;

#[derive(Clone, Debug, Default)]
pub(super) struct Proof {
    pub floors: BTreeMap<Pos, Tag>,
    pub endpoints: BTreeMap<String, (Pos, Pos)>,
    pub inside: BTreeMap<String, Vec<Pos>>,
    pub walkable: BTreeSet<Pos>,
    pub plazas: BTreeMap<String, BTreeSet<Pos>>,
    pub checks: Vec<owf_world::site_solver::Plan>,
}
pub(super) fn sample(at: Pos, cells: &[LandscapeColumn], report: &Report) -> Voxel {
    if let Some(block) = report.writes.get(&at) {
        return if block.is_air() {
            Voxel::Air
        } else {
            Voxel::Floor
        };
    }
    let Some(c) = index(xz(at)).and_then(|i| cells.get(i)) else {
        return Voxel::Unknown;
    };
    let Some(surface) = c.surface else {
        return Voxel::Unknown;
    };
    if at[1] <= surface.ground() {
        return Voxel::Floor;
    }
    if surface.water().is_some_and(|h| h >= at[1]) {
        return Voxel::Blocked;
    }
    Voxel::Air
}
pub(super) fn network(
    proof: &Proof,
    voxel: impl Fn(Pos) -> Voxel,
    stop: &Stop,
) -> Result<Network, String> {
    let mut graph = Network::default();
    for (&p, &tag) in &proof.floors {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        if let Err(e) = graph.inspect(p, tag, &voxel)
            && proof.walkable.contains(&p)
        {
            return Err(format!("{} · {:?}", e.reason, e.at));
        }
    }
    Ok(graph)
}
fn permit(p: Purpose) -> u8 {
    match p {
        Purpose::Public => walk::PUBLIC,
        Purpose::Customer => walk::CUSTOMER,
        Purpose::Resident => walk::RESIDENT,
        Purpose::Freight => walk::FREIGHT,
    }
}
pub(super) fn door_user(d: &Door) -> Traveller {
    Traveller {
        height: d.height,
        width: d.width,
        purpose: permit(d.purpose),
        policy: Policy::Open,
    }
}
pub(super) fn freight_door<'a>(review: &'a Review, r: &Route) -> Result<&'a Door, String> {
    review
        .objects
        .iter()
        .find(|o| o.id == r.from)
        .and_then(|o| {
            o.doors.iter().find(|d| {
                d.purpose == Purpose::Freight
                    && r.path.first() == Some(&d.at)
                    && r.path[1..].starts_with(&d.path)
            })
        })
        .ok_or_else(|| format!("{} 的卸货门已失效", r.from))
}
fn check_path(graph: &Network, path: &[Pos], user: Traveller) -> Result<(), String> {
    if path.is_empty() {
        return Err("路线没有落脚点".into());
    }
    let fail = |e: walk::Error| format!("{} · {:?}", e.reason, e.at);
    graph.accessible(path[0], user).map_err(fail)?;
    for section in path.windows(2) {
        graph
            .allowed_step(section[0], section[1], user)
            .map_err(fail)?;
    }
    Ok(())
}
pub(super) fn verify(
    review: &mut Review,
    graph: &Network,
    budget: &mut usize,
    stop: &Stop,
) -> Result<(), String> {
    for (i, o) in review.objects.iter().enumerate() {
        let group = (i + 1) as u32;
        for door in &o.doors {
            if door.reserved || o.state == State::Removed {
                continue;
            }
            let line: Vec<_> = std::iter::once(door.at)
                .chain(door.path.iter().copied())
                .collect();
            if line.len() < 2 || door.street_id.is_empty() {
                return Err(format!("{} 的入口 {} 没有接到指定街道", o.id, door.id));
            }
            let direction = DIRS[face(door.face).ok_or("门朝向无效")?];
            if plus(xz(door.at), direction) != xz(line[1]) {
                return Err(format!("{} 的入口朝向和引道相反", o.id));
            }
            check_path(graph, &line, door_user(door))?;
        }
        let Some(&(a, b)) = review.proof.endpoints.get(&o.id) else {
            continue;
        };
        if let Some(inside) = review.proof.inside.get(&o.id)
            && o.state == State::Open
        {
            if inside.first() != Some(&a) || inside.last() != Some(&b) {
                return Err("穿楼路线移动了街道端点".into());
            }
            check_path(graph, inside, Traveller::default())?;
            review
                .routes
                .push(route(&o.id, "indoor", inside.clone(), 0));
        }
        for (kind, policy) in [
            ("outdoor", Policy::Closed(group)),
            ("removed", Policy::Removed(group)),
        ] {
            let solution = graph
                .path(
                    a,
                    b,
                    Traveller {
                        policy,
                        ..Traveller::default()
                    },
                    budget,
                    || stop.stopped(),
                )
                .map_err(|e| format!("{} 缺少独立室外通道 · {:?} {}", o.id, e.at, e.reason))?;
            review.routes.push(route(&o.id, kind, solution.cells, 0));
        }
    }
    Ok(())
}
pub(super) fn route(id: &str, kind: &'static str, path: Vec<Pos>, demand: u32) -> Route {
    let climb = path.windows(2).filter(|s| s[1][1] > s[0][1]).count() as u32;
    Route {
        id: format!("{id}-{kind}"),
        from: format!("{id}-lower"),
        to: format!("{id}-upper"),
        kind,
        door_id: None,
        path,
        climb,
        demand,
    }
}
pub(super) fn recheck(
    review: &Review,
    volume: &owf_formats::Volume,
    stop: &Stop,
) -> Result<(), String> {
    let graph = network(
        &review.proof,
        |p| {
            if volume.grid.get(p).is_some_and(|&n| n != 0) {
                Voxel::Floor
            } else {
                Voxel::Air
            }
        },
        stop,
    )?;
    for o in &review.objects {
        if o.state == State::Removed {
            continue;
        }
        for door in &o.doors {
            if door.reserved {
                continue;
            }
            let path = std::iter::once(door.at)
                .chain(door.path.iter().copied())
                .collect::<Vec<_>>();
            check_path(&graph, &path, door_user(door))?;
        }
    }
    for r in &review.routes {
        let owner = review
            .objects
            .iter()
            .position(|o| r.from == format!("{}-lower", o.id))
            .map(|i| i as u32 + 1);
        let policy = match (r.kind, owner) {
            ("outdoor", Some(id)) => Policy::Closed(id),
            ("removed", Some(id)) => Policy::Removed(id),
            _ => Policy::Open,
        };
        if r.kind == "freight" {
            let door = freight_door(review, r)?;
            for pair in r.path.windows(2) {
                graph
                    .allowed_step_where(pair[0], pair[1], door_user(door), |q| {
                        !review
                            .proof
                            .plazas
                            .values()
                            .any(|points| points.contains(&q))
                    })
                    .map_err(|e| format!("{} · {:?}", e.reason, e.at))?;
            }
        } else {
            check_path(
                &graph,
                &r.path,
                Traveller {
                    policy,
                    ..Traveller::default()
                },
            )?;
        }
    }
    Ok(())
}
