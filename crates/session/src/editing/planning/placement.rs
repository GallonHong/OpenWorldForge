use super::*;
use crate::block_eligibility::{self, default_material};
use owf_world::{
    instances::AssetRef,
    tools::{Mirror, RotationY, compare_coords},
};
use solver::{Failure, Plan, Pose, Warehouse};
use std::hash::{DefaultHasher, Hash, Hasher};

fn failure(code: &'static str, at: Option<Point>) -> Failure {
    Failure {
        code,
        at,
        id: None,
        checked_nodes: 0,
    }
}
fn diagnostic(e: &Failure) -> Report {
    json!({"id":e.id.as_deref().unwrap_or("—"),"code":e.code,"at":e.at,"checkedNodes":e.checked_nodes})
}
fn degrees(r: RotationY) -> u16 {
    match r {
        RotationY::Deg0 => 0,
        RotationY::Deg90 => 90,
        RotationY::Deg180 => 180,
        RotationY::Deg270 => 270,
    }
}
fn source(settings: &Settings) -> AssetRef {
    AssetRef {
        asset_id: settings.asset_id.to_string(),
        version: u64::from(settings.version),
    }
}

fn warehouse(editor: &Editor, s: &Settings) -> Result<Warehouse> {
    let record = editor
        .assets
        .get(&s.asset_id)
        .ok_or("仓库素材已移除，请重新选择")?;
    if s.version != record.meta.version {
        return Err("素材版本已变化，请重新计算");
    }
    let mut solid = vec![];
    let mut footprint = BTreeSet::new();
    let mut accept = |p: Point, state: &BlockState| -> Result<()> {
        if state.is_air() {
            return Ok(());
        }
        if !block_eligibility::evaluate_legacy(state, &record.meta.platform).place {
            return Err("仓库含未验证、危险或多格方块，请先检查素材");
        }
        if p[1] == 0 {
            footprint.insert(xz(p));
        }
        solid.push(p);
        Ok(())
    };
    match &record.data {
        asset::AssetData::Java {
            entries,
            entities,
            opaque_entities,
            ..
        } => {
            if !entities.is_empty() || !opaque_entities.is_empty() {
                return Err("智能放置暂不处理带实体的仓库");
            }
            for (p, state) in entries {
                accept(*p, state)?;
            }
        }
        asset::AssetData::Bedrock(cells) => {
            for cell in cells {
                if cell.secondary.is_some() || cell.entity.is_some() || cell.entity_reason.is_some()
                {
                    return Err("智能放置暂不处理附加层、实体或不透明数据");
                }
                accept(
                    cell.offset,
                    &cell
                        .entry
                        .to_world_block_state()
                        .ok_or("无法按原类型读取仓库状态")?,
                )?;
            }
        }
    }
    Ok(Warehouse {
        source: source(s),
        size: record.meta.size,
        solid,
        footprint: footprint.into_iter().collect(),
        entrances: s
            .entrance
            .map(|at| solver::Entrance { at, out: s.out })
            .into_iter()
            .collect(),
    })
}

/// Deterministic bounded shortlist. A grade is the median measured top under
/// the real floor, which minimizes absolute cut + fill before route checks.
fn poses(asset: &Warehouse, scope: Scope, facts: &analysis::Snapshot) -> Vec<Pose> {
    let mut poses = Vec::new();
    let mut used = BTreeSet::new();
    for rotation in [
        RotationY::Deg0,
        RotationY::Deg90,
        RotationY::Deg180,
        RotationY::Deg270,
    ] {
        let [w, h, d] = asset.size;
        let (sx, sz) = if matches!(rotation, RotationY::Deg90 | RotationY::Deg270) {
            (d, w)
        } else {
            (w, d)
        };
        let nx = i64::from(scope.max[0]) - i64::from(scope.min[0]) + 1 - i64::from(sx);
        let nz = i64::from(scope.max[2]) - i64::from(scope.min[2]) + 1 - i64::from(sz);
        if nx < 0 || nz < 0 {
            continue;
        }
        let transform = owf_world::tools::Transform {
            rotation,
            ..Default::default()
        };
        let [dx, _, dz] = transform
            .apply_relative([w - 1, 0, d - 1])
            .expect("bounded local dimensions");
        for (ix, iz) in [(2, 2), (1, 1), (1, 3), (3, 1), (3, 3)] {
            let x = scope.min[0] + (nx * ix / 4) as i32;
            let z = scope.min[2] + (nz * iz / 4) as i32;
            if !used.insert((x, z, degrees(rotation))) {
                continue;
            }
            let mut heights: Vec<_> = asset
                .footprint
                .iter()
                .filter_map(|&[u, v]| {
                    let [a, _, b] = transform.apply_relative([u, 0, v]).ok()?;
                    facts
                        .get([x + (a - dx.min(0)), z + (b - dz.min(0))])?
                        .surface
                        .map(|s| s.ground())
                })
                .collect();
            let Some(grade) = (!heights.is_empty()).then(|| {
                let mid = heights.len() / 2;
                *heights.select_nth_unstable(mid).1
            }) else {
                continue;
            };
            let Some(y) = grade.checked_add(1) else {
                continue;
            };
            if grade < scope.min[1] || y.checked_add(h - 1).is_none_or(|top| top > scope.max[1]) {
                continue;
            }
            poses.push(Pose {
                id: format!(
                    "{}-v{}-r{}-{x}-{y}-{z}",
                    asset.source.asset_id,
                    asset.source.version,
                    degrees(rotation)
                ),
                anchor: [x, y, z],
                rotation,
                mirror: Mirror::None,
            });
        }
    }
    poses
}

// Keep pose tie-breaking independent of UI preferences, but bind the review
// identifier to the inputs actually shown. This is a stale-selection check;
// commit authority still comes from server recomputation and the editor token.
fn review_id(plan: &Plan, scope: Scope, settings: &Settings, revision: u32) -> String {
    let mut hasher = DefaultHasher::new();
    (
        scope.min,
        scope.max,
        revision,
        settings.asset_id,
        settings.version,
        settings.entrance,
        settings.out,
        settings.road,
        settings.search_budget,
        settings.weights.distance_weight,
        settings.weights.earthwork_weight,
    )
        .hash(&mut hasher);
    format!("{}-{:016x}", plan.pose.id, hasher.finish())
}

struct Review {
    alternatives: Vec<(Plan, Patch)>,
    rejected: Vec<Report>,
    checked: usize,
}

impl Editor {
    fn warehouse_review(&self, scope: Scope, settings: &Settings) -> Result<Review> {
        let b = scope.bounds(self)?;
        let allowed = Selection::from_box(b, Budget::new(MAX_CELLS, MAX_CELLS))
            .map_err(|_| "仓库选区超过 65,536 格")?;
        let weights = settings.weights.checked()?;
        let asset = warehouse(self, settings)?;
        let rejected = |code, at| {
            Ok(Review {
                alternatives: vec![],
                rejected: vec![diagnostic(&failure(code, at))],
                checked: 0,
            })
        };
        if asset.entrances.is_empty() {
            return rejected("missing_entrance_marker", None);
        }
        let mut scene = Scene::new(self, scope)?;
        if let Some(p) = settings.road {
            if !b.contains(p) {
                return rejected("outside_range", Some(p));
            }
            let Some(state) = tools::read(&self.current, p) else {
                return rejected("missing_data", Some(p));
            };
            if !road::paving(state.id()) {
                return rejected("unsupported_ground", Some(p));
            }
            // An explicitly designated paved endpoint is read-only even if
            // hand-placed. The remainder of that road is never implicitly editable.
            scene.manual.remove(&p);
            scene.roads.insert(p);
        }
        let facts = scene.facts(scope)?;
        let road_anchors = if let Some(p) = settings.road {
            vec![p]
        } else {
            scene
                .roads
                .iter()
                .copied()
                .filter(|p| {
                    facts
                        .get(xz(*p))
                        .and_then(|f| f.surface)
                        .is_some_and(|s| s.ground() == p[1])
                })
                .collect()
        };
        if road_anchors.is_empty() {
            return rejected("missing_road_anchor", None);
        }
        let candidates = poses(&asset, scope, &facts);
        if candidates.is_empty() {
            let unknown = facts.cells.iter().find(|c| c.surface.is_none());
            return rejected(
                if unknown.is_some() {
                    "missing_data"
                } else {
                    "no_solution"
                },
                unknown.map(|c| [c.at[0], scope.min[1], c.at[1]]),
            );
        }
        let req = solver::Request {
            source: source(settings),
            dependencies: facts.dependencies,
            poses: candidates,
            road_anchors,
            weights,
            search_budget: settings.search_budget,
        };
        let result = solver::solve(&facts, &asset, &req, &allowed, |p| scene.cell(p), || false);
        let report = match result {
            Ok(report) => report,
            Err(e) => {
                return Ok(Review {
                    alternatives: vec![],
                    rejected: vec![diagnostic(&e)],
                    checked: e.checked_nodes,
                });
            }
        };
        let mut rejected: Vec<_> = report.rejected.iter().map(diagnostic).collect();
        let mut alternatives = vec![];
        for plan in report.alternatives {
            match self.warehouse_patch(settings,&plan,&allowed){
                Ok(patch)=>alternatives.push((plan,patch)),
                Err(reason)=>rejected.push(json!({"id":plan.pose.id,"code":"invalid_request","at":plan.pose.anchor,"message":reason,"checkedNodes":report.checked_nodes})),
            }
        }
        Ok(Review {
            alternatives,
            rejected,
            checked: report.checked_nodes,
        })
    }

    fn warehouse_patch(
        &self,
        settings: &Settings,
        plan: &Plan,
        allowed: &Selection,
    ) -> Result<Patch> {
        // Ask the normal asset planner for all transformed non-air cells,
        // including those already equal to the target before excavation.
        let orientation = serde_json::from_value(
            json!({"rotation":degrees(plan.pose.rotation),"mirror":"none","include_air":false}),
        )
        .map_err(|_| "仓库朝向无效")?;
        let (mut patch, _, warnings, _, _) = self.plan_place(
            settings.asset_id,
            settings.version,
            plan.asset_target,
            [0; 3],
            orientation,
            false,
            false,
            true,
        )?;
        if !warnings.is_empty() {
            return Err("旋转后的方向属性无法确认，请更换朝向");
        }
        if !patch.entity_writes.is_empty() || patch.secondary_writes.is_some() {
            return Err("仓库包含不可合并的附加层或实体");
        }
        let occupied: BTreeSet<_> = plan.asset_cells.iter().copied().collect();
        let actual: BTreeSet<_> = patch.writes.iter().map(|&[x, y, z, _]| [x, y, z]).collect();
        if occupied != actual || actual.len() != patch.writes.len() {
            return Err("资产变换与已检查的占地不一致");
        }
        let ids = patch
            .palette
            .iter()
            .map(Brush::state)
            .collect::<Result<Vec<_>>>()?;
        patch.writes.retain(|&[x, y, z, index]| {
            tools::read(&self.current, [x, y, z]).as_ref() != ids.get(index as usize)
        });
        let mut extra = vec![];
        for (coords, id) in [
            (&plan.cut, "minecraft:air"),
            (&plan.fill, "minecraft:cobblestone"),
            (
                &plan.pave,
                if self.platform() == "bedrock" {
                    "minecraft:stonebrick"
                } else {
                    "minecraft:stone_bricks"
                },
            ),
        ] {
            if coords.is_empty() {
                continue;
            }
            let m = default_material(self.platform(), id)
                .ok_or("指定地基或路面材料不在当前平台目录")?;
            self.capability(&m).require()?;
            let state = m.state()?;
            for &p in coords {
                if occupied.contains(&p) {
                    continue;
                }
                let old = tools::read(&self.current, p).ok_or("地基或道路出现未知格")?;
                if old != state {
                    extra.push((p, state.clone(), None));
                }
            }
        }
        if !extra.is_empty() {
            let other = Patch::from_bridge(extra, vec![])?;
            let offset = patch.palette.len() as i32;
            patch.palette.extend(other.palette);
            if let Some(palette) = &mut patch.bedrock_palette {
                palette.resize(patch.palette.len(), None)
            }
            patch.writes.extend(
                other
                    .writes
                    .into_iter()
                    .map(|[x, y, z, i]| [x, y, z, i + offset]),
            );
        }
        patch
            .writes
            .sort_by(|a, b| compare_coords([a[0], a[1], a[2]], [b[0], b[1], b[2]]));
        let guarded = self.guarded_materials();
        if patch
            .writes
            .iter()
            .any(|&[x, y, z, _]| !allowed.contains([x, y, z]) || guarded.contains([x, y, z]))
        {
            return Err("候选超出选区或涉及受保护数据");
        }
        patch.size()?;
        patch.apply(&mut self.current.clone())?;
        Ok(patch)
    }

    pub fn placement_report(
        &self,
        token: u64,
        revision: u32,
        scope: Scope,
        settings: &Settings,
    ) -> Result<Report> {
        self.check_planning(token, revision)?;
        let review = self.warehouse_review(scope, settings)?;
        let alternatives:Vec<_>=review.alternatives.iter().map(|(p,patch)|json!({
            "id":review_id(p,scope,settings,revision),"anchor":p.pose.anchor,"rotation":degrees(p.pose.rotation),"mirrored":false,
            "score":p.score,"entrances":p.entrances,"path":p.path,"cut":p.cut.len(),"fill":p.fill.len(),
            "pave":p.pave.len(),"reads":p.reads.len(),"writes":patch.writes.len(),
            "reason":format!("接路 {} 格，地基挖填 {} 格",p.pave.len(),p.cut.len()+p.fill.len())
        })).collect();
        Ok(
            json!({"alternatives":alternatives,"rejected":review.rejected,"checkedNodes":review.checked,
            "message":"比较选区内中心与四角附近的四向候选，按实际接路和挖填代价排序。"}),
        )
    }

    #[allow(clippy::type_complexity)]
    pub(in crate::editing) fn plan_warehouse_preview(
        &self,
        request: &PreviewRequest,
    ) -> Result<(Patch, [Point; 2], (u64, u32))> {
        self.check_planning(self.token, request.revision)?;
        let review = self.warehouse_review(request.scope, &request.settings)?;
        let (_, patch) = review
            .alternatives
            .into_iter()
            .find(|(p, _)| {
                review_id(p, request.scope, &request.settings, request.revision)
                    == request.candidate_id
            })
            .ok_or("方案已过期或不再可行，请重新计算")?;
        let mut bounds =
            Box3i::single([patch.writes[0][0], patch.writes[0][1], patch.writes[0][2]]);
        for &[x, y, z, _] in &patch.writes {
            bounds = bounds.union(Box3i::single([x, y, z]))
        }
        Ok((
            patch,
            [bounds.min(), bounds.max()],
            (request.settings.asset_id, request.settings.version),
        ))
    }
}
