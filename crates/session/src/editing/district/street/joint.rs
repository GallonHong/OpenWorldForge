//! Rebuild one existing procedural street on the proposed Landmass surface.
//! All writes stay on the disposable source until district reconciliation.
use super::*;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Counts {
    terrain_writes: usize,
    regraded: usize,
    rerouted: usize,
}
pub(super) fn counts(h: &History, id: usize, path: &[Point], terrain_writes: usize) -> Counts {
    let mut former = BTreeMap::new();
    if let Some((_, event)) = latest(h, Some(id))
        && let Some(s) = &event.report.street
    {
        former.extend(s.path.iter().map(|&[x, y, z]| ([x, z], y)));
    }
    let mut c = Counts {
        terrain_writes,
        regraded: 0,
        rerouted: 0,
    };
    let mut seen = BTreeSet::new();
    for &[x, y, z] in path {
        if !seen.insert([x, z]) {
            continue;
        }
        match former.get(&[x, z]) {
            Some(&old) if old != y => c.regraded += 1,
            None => c.rerouted += 1,
            _ => {}
        }
    }
    c
}

impl Editor {
    pub(in crate::editing) fn landmass_street(
        &mut self,
        at: Xz,
        mountain: terrain::TerrainAction,
    ) -> std::result::Result<Event, String> {
        let mut seen = BTreeSet::new();
        let mut found = None;
        for step in self.history.steps[..self.history.cursor].iter().rev() {
            if let Step::District(event) = step
                && let (Some(state), Some(s)) = (&event.street, &event.report.street)
                && seen.insert(s.id)
                && state.occupied.contains(&at)
            {
                if found.is_some() {
                    return Err("多条街道在此重叠，请缩小范围".into());
                }
                found = Some((event, s));
            }
        }
        let (event, s) = found.ok_or("未找到可独立调整的程序街道")?;
        let request = super::super::Request {
            project: self.history.revision,
            dependencies: u64::from(self.history.revision) + 1,
            preset: event.report.preset,
            order: Order::Forward,
            trigger: Trigger::ManualUi,
            budget: 8192,
            road: None,
            street: Some(Request {
                id: Some(s.id),
                zone: s.zone.clone(),
                width: s.width,
                style: s.style,
                path: if s.zone.is_some() {
                    vec![]
                } else {
                    s.anchors.clone()
                },
                preserve_trees: s.preserve_trees,
                entrances: s.entrances,
                bridge: s.span.is_some(),
                lamp_spacing: s.lamp_spacing,
                refit: true,
                shops: s.shops.iter().map(|s| s.kind).collect(),
                locked: s
                    .shops
                    .iter()
                    .filter(|s| s.locked)
                    .map(|s| s.group)
                    .collect(),
                templates: vec![],
            }),
        };
        let mut issue = None;
        let next = self
            .plan_district_with_terrain(
                request,
                Some(Follow {
                    op: mountain,
                    issue: &mut issue,
                }),
            )
            .map_err(|reason| issue.unwrap_or_else(|| reason.to_string()))?;
        next.size()?;
        Ok(next)
    }
}

pub(super) fn reshape(
    e: &mut Editor,
    request: &Request,
    src: &mut Source,
    follow: Follow<'_>,
) -> Result<(terrain::TerrainDocument, Vec<Point>)> {
    let id = request.id.ok_or("联动缺少原街道")?;
    let mut streets = BTreeSet::new();
    let mut seen = BTreeSet::new();
    for step in e.history.steps[..e.history.cursor].iter().rev() {
        if let Step::District(ev) = step
            && let (Some(state), Some(s)) = (&ev.street, &ev.report.street)
            && seen.insert(s.id)
        {
            if s.id != id {
                streets.extend(state.occupied.iter().copied());
            } else {
                streets.extend(state.underpass.iter().copied());
                for (shop, cells) in s.shops.iter().zip(&state.members) {
                    if shop.locked {
                        streets.extend(cells.iter().map(|p| [p[0], p[2]]));
                        let [x, _, z] = shop.door;
                        let [dx, dz] = shop.toward;
                        streets.insert([x.saturating_add(dx), z.saturating_add(dz)]);
                    }
                }
            }
        }
    }
    let mut manual = src.manual.clone();
    manual.extend(e.live_entities.keys().copied());
    let plan = terrain::plan_terrain(
        &e.base,
        &src.ground,
        &e.history.terrain,
        follow.op,
        terrain::Guards {
            joint: true,
            manual: &manual,
            streets,
            protected: e.history.protected,
            streaming: e.stream.is_some(),
        },
        e.low,
        e.high,
    )?;
    match plan {
        terrain::TerrainPlanResult::Preview { doc, patch, .. } => {
            if patch.writes.len() > 8192 {
                return Err("地形与道路联动超过 8192 格，请缩小范围");
            }
            let coordinates = patch
                .writes
                .iter()
                .map(|&[x, y, z, _]| [x, y, z])
                .collect::<Vec<_>>();
            patch.apply(&mut src.ground)?;
            src.touched.extend(coordinates.iter().copied());
            Ok((doc, coordinates))
        }
        terrain::TerrainPlanResult::StreetContact([x, z], _) => {
            e.instance_conflict = Some([
                x,
                terrain::surface_at(&src.ground, [x, z]).map_or(0, |s| s.ground()),
                z,
            ]);
            Err("涉及另一条街道、锁定店铺或桥下净空，请保留通道并缩小改坡范围")
        }
        terrain::TerrainPlanResult::Conflict(message) => {
            *follow.issue = Some(message);
            Err("地形触及保护内容或未加载区域，请先核对手改、地基与地下通道")
        }
        _ => Err("没有可应用的联合地形变化"),
    }
}
