//! Two timber-framed loading sheds sharing a single street connection.
use super::*;
use owf_world::{
    instances::AssetRef,
    site_analysis::{self as analysis, Bounds, Column, Dependencies},
    site_solver::{self as solver, Cell, Entrance, Plan, Pose, Warehouse},
    terrain::Surface,
    tools::{Box3i, Mirror, RotationY, Selection},
};

fn design(name: &str, wall: &str) -> (Warehouse, BTreeMap<Point, BlockState>) {
    let mut blocks = BTreeMap::new();
    let mut footprint = vec![];
    for x in 0..8 {
        for z in 0i32..9 {
            footprint.push([x, z]);
            blocks.insert(
                [x, 0, z],
                block(if x == 7 {
                    "smooth_stone"
                } else {
                    "spruce_planks"
                }),
            );
            let edge = z.min(8 - z);
            let roof = 4 + edge / 2;
            let roof_state = if z == 4 {
                block("dark_oak_planks")
            } else if edge % 2 == 0 {
                properties(
                    "dark_oak_stairs",
                    &[
                        ("facing", if z < 4 { "south" } else { "north" }),
                        ("half", "bottom"),
                        ("shape", "straight"),
                        ("waterlogged", "false"),
                    ],
                )
            } else {
                block("dark_oak_planks")
            };
            blocks.insert([x, roof, z], roof_state);
            if x != 0 && x != 7 && z != 0 && z != 8 {
                continue;
            }
            for y in 1..roof {
                if x == 7 && (3..=5).contains(&z) && y <= 3 {
                    continue;
                }
                let post = (matches!(z, 0 | 8) && matches!(x, 0 | 4 | 7))
                    || (x == 7 && matches!(z, 2 | 6));
                let window = (matches!(z, 0 | 8) && matches!(x, 1 | 2 | 5 | 6) && y == 2)
                    || (x == 0 && matches!(z, 2 | 3 | 5 | 6) && y == 2)
                    || (x == 7 && y == 5 && z == 4);
                let material = if post {
                    properties("stripped_spruce_log", &[("axis", "y")])
                } else if window {
                    block("light_blue_stained_glass")
                } else if y == 1 {
                    block("stone_bricks")
                } else if y == 3 || (y == 4 && x == 7) {
                    block("spruce_planks")
                } else {
                    block(wall)
                };
                blocks.insert([x, y, z], material);
            }
        }
    }
    blocks.insert([6, 3, 4], properties("lantern", &[("hanging", "true")]));
    for h in 4..=5 {
        blocks.insert([6, h, 4], block("chain"));
    }
    blocks.insert([1, 1, 1], block("hay_block"));
    blocks.insert([2, 1, 1], block("hay_block"));
    blocks.insert([1, 2, 1], block("hay_block"));
    let asset = Warehouse {
        source: AssetRef {
            asset_id: name.into(),
            version: 1,
        },
        size: [8, 7, 9],
        footprint,
        solid: blocks.keys().copied().collect(),
        entrances: vec![Entrance {
            at: [7, 0, 4],
            out: [1, 0],
        }],
    };
    (asset, blocks)
}

fn facade(layout: &mut Layout<'_>, width: u16) -> Outcome<()> {
    let bays = graph::centered_facade(width).map_err(|i| {
        Problem::new(
            PlotSiting,
            i.code,
            "保留两端角柱和五格居中门洞时，立面模数无法闭合",
        )
        .at([-36, 69, 32])
    })?;
    for bay in bays {
        for k in 0..bay.width {
            let z = 18 + i32::from(bay.start + k);
            for h in 1..=5 {
                let point = [-36, 68 + h, z];
                if bay.kind == "door" && h <= 4 {
                    if !layout.require(PlotSiting, point)?.is_air() {
                        return Err(Problem::new(
                            PlotSiting,
                            "shared_access_conflict",
                            "院门净空被现有构件占用",
                        )
                        .at(point));
                    }
                    continue;
                }
                let state = if h == 5 {
                    block("dark_oak_planks")
                } else if bay.kind == "corner" || k == 0 {
                    block("stone_bricks")
                } else if bay.kind == "window" && (2..=3).contains(&h) {
                    block("glass")
                } else {
                    block("bricks")
                };
                layout.place_air(PlotSiting, point, "riverbend:west-court", state)?;
            }
        }
    }
    Ok(())
}

// The prototype's site starts on the elevated grass platform. Survey actual
// columns (including headroom) rather than treating the plot as empty space.
fn survey(layout: &Layout<'_>, bounds: Bounds) -> Outcome<analysis::Snapshot> {
    let v = u64::from(layout.editor.history.revision);
    let dependencies = Dependencies {
        terrain: v,
        protection: v,
        roads: v,
    };
    analysis::sample(
        bounds,
        bounds,
        dependencies,
        |[x, z]| {
            let mut water = None;
            let mut surface = None;
            for y in (66..=77).rev() {
                let Some(s) = layout.staged(PlotSiting, [x, y, z]) else {
                    break;
                };
                match s.id() {
                    "minecraft:air" => continue,
                    "minecraft:water" | "minecraft:flowing_water" => {
                        water.get_or_insert(y);
                    }
                    _ => {
                        surface = Surface::new(y, water).ok();
                        break;
                    }
                }
            }
            Column {
                surface,
                protected: false,
            }
        },
        layout.cancelled,
    )
    .map_err(|msg| {
        Problem::new(
            PlotSiting,
            if (layout.cancelled)() {
                "cancelled"
            } else {
                "missing_inputs"
            },
            msg,
        )
    })
}

fn solve(
    layout: &Layout<'_>,
    snapshot: &analysis::Snapshot,
    asset: &Warehouse,
    poses: Vec<Pose>,
    road: Point,
    allowed: &Selection,
) -> Outcome<Vec<Plan>> {
    let req = solver::Request {
        source: asset.source.clone(),
        dependencies: snapshot.dependencies,
        poses,
        road_anchors: vec![road],
        weights: analysis::Weights {
            distance: 3,
            earthwork: 2,
        },
        search_budget: 8192,
    };
    let report = solver::solve(
        snapshot,
        asset,
        &req,
        allowed,
        |p| {
            let Some(state) = layout.staged(PlotSiting, p) else {
                return Cell::Unknown;
            };
            if p == road {
                return Cell::Road;
            }
            match state.id() {
                "minecraft:air" => Cell::Air,
                "minecraft:grass_block" | "minecraft:dirt" | "minecraft:stone" => Cell::Terrain,
                "minecraft:water" | "minecraft:flowing_water" => Cell::Water,
                _ => Cell::Blocked,
            }
        },
        layout.cancelled,
    )
    .map_err(|e| {
        let mut problem = Problem::new(
            PlotSiting,
            e.code,
            "仓库落点或入口连接无法通过实际地表与净空检查",
        );
        problem.at = e.at;
        problem
    })?;
    Ok(report.alternatives)
}

fn stage_warehouse(
    layout: &mut Layout<'_>,
    owner: &str,
    plan: &Plan,
    blocks: &BTreeMap<Point, BlockState>,
) -> Outcome<()> {
    let occupied: BTreeSet<_> = plan.asset_cells.iter().copied().collect();
    for &p in &plan.cut {
        if !occupied.contains(&p) {
            layout.emit(PlotSiting, p, owner, BlockState::air())?
        }
    }
    for &p in &plan.fill {
        layout.emit(PlotSiting, p, owner, block("cobblestone"))?
    }
    for (&local, state) in blocks {
        let p = Transform::identity()
            .apply_to_world(plan.asset_target, local)
            .map_err(|_| Problem::new(PlotSiting, "write_out_of_bounds", "仓库超出坐标范围"))?;
        if !occupied.contains(&p) {
            return Err(Problem::new(PlotSiting, "invalid_graph", "仓库与已复核姿态不一致").at(p));
        }
        if !plan.cut.contains(&p) {
            layout.place_air(PlotSiting, p, owner, state.clone())?
        } else {
            layout.emit(PlotSiting, p, owner, state.clone())?
        }
    }
    for &p in &plan.pave {
        layout.emit(
            PlotSiting,
            p,
            "riverbend:shared-access",
            block("polished_andesite"),
        )?;
    }
    Ok(())
}

pub(super) fn generate(
    layout: &mut Layout<'_>,
    settings: &Settings,
    east: i32,
) -> Outcome<(Vec<String>, Vec<serde_json::Value>)> {
    facade(layout, settings.facade_width)?;
    let side = east - i32::from(settings.road_width) / 2;
    let road = [side, 68, 33];
    if !layout
        .staged(PlotSiting, road)
        .is_some_and(|s| s.id() == "minecraft:smooth_sandstone")
    {
        return Err(
            Problem::new(PlotSiting, "missing_road_anchor", "未找到已批准的接路点").at(road),
        );
    }
    let area = Bounds {
        min: [side - 26, 28],
        max: [side, 47],
    };
    let snapshot = survey(layout, area)?;
    let bounds = Box3i::from_corners(
        [area.min[0], 66, area.min[1]],
        [area.max[0], 77, area.max[1]],
    );
    let allowed = Selection::from_box(bounds, Budget::new(8192, 8192))
        .map_err(|_| Problem::new(PlotSiting, "search_budget_exceeded", "街区选址范围超过预算"))?;
    let (a, model_a) = design("riverbend:warehouse-a", "bricks");
    let (b, model_b) = design("riverbend:warehouse-b", "white_terracotta");
    let pose = |id: &str, x, z| Pose {
        id: id.into(),
        anchor: [x, 69, z],
        rotation: RotationY::Deg0,
        mirror: Mirror::None,
    };
    let left = solve(
        layout,
        &snapshot,
        &a,
        vec![
            pose("A-near", side - 11, 29),
            pose("A-south", side - 11, 38),
        ],
        road,
        &allowed,
    )?;
    let right = solve(
        layout,
        &snapshot,
        &b,
        vec![pose("B-west", side - 24, 29)],
        road,
        &allowed,
    )?;
    let [i, j] = graph::choose_pair(
        &left,
        &right,
        [settings.locked.then_some("A-near"), None],
        32,
    )
    .map_err(|e| {
        Problem::new(
            PlotSiting,
            e.code,
            "临街仓库封闭共享通道，请解除近侧落点锁定或调整地块",
        )
        .at([side - 11, 69, 33])
    })?;
    let mut backtracks = vec![];
    let mut candidates = vec![];
    for (name, plans, selected) in [("A", &left, i), ("B", &right, j)] {
        for (index, plan) in plans.iter().enumerate() {
            candidates.push(format!(
                "{} · {} 格接路 · 代价 {}{}",
                plan.pose.id,
                plan.pave.len(),
                plan.score,
                if index == selected { " · 选中" } else { "" }
            ));
        }
        if selected != 0 {
            backtracks.push(serde_json::json!({"plotId":name,"rejectedCandidateId":plans[0].pose.id,
                "reason":"近侧仓库会挡住另一地块的接路通道","fallbackCandidateId":plans[selected].pose.id}));
        }
    }
    stage_warehouse(layout, &a.source.asset_id, &left[i], &model_a)?;
    stage_warehouse(layout, &b.source.asset_id, &right[j], &model_b)?;
    for plan in [&left[i], &right[j]] {
        for &[x, y, z] in plan.path.iter().chain(&plan.entrances) {
            for h in 1..=2 {
                let p = [x, y + h, z];
                if !layout.staged(PlotSiting, p).is_some_and(|s| s.is_air()) {
                    return Err(Problem::new(
                        PlotSiting,
                        "shared_access_conflict",
                        "最终组合遮挡入口或通道",
                    )
                    .at(p));
                }
            }
        }
    }
    Ok((candidates, backtracks))
}
