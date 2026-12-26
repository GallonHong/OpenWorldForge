use owf_world::{
    instances::AssetRef,
    site_analysis::{Bounds, Column, Dependencies, Snapshot, Weights, sample},
    site_solver::*,
    terrain::{Surface, river_valley},
    tools::{Box3i, Budget, Mirror, RotationY, Selection, Transform},
};
use std::collections::BTreeSet;

type P = [i32; 3];
const DEP: Dependencies = Dependencies {
    terrain: 9,
    protection: 8,
    roads: 12,
};
const ROAD: P = [-14, 63, -4];
fn warehouse() -> Warehouse {
    let footprint: Vec<_> = (0..5).flat_map(|x| (0..5).map(move |z| [x, z])).collect();
    let mut solid: Vec<_> = footprint.iter().map(|&[x, z]| [x, 0, z]).collect();
    for &[x, z] in &footprint {
        if (x == 0 || x == 4 || z == 0 || z == 4) && !(x == 2 && (z == 0 || z == 4)) {
            solid.extend([[x, 1, z], [x, 2, z]]);
        }
        solid.push([x, 3, z]);
    }
    Warehouse {
        source: AssetRef {
            asset_id: "wh-single".into(),
            version: 1,
        },
        size: [5, 4, 5],
        footprint,
        solid,
        entrances: vec![Entrance {
            at: [2, 0, 0],
            out: [0, -1],
        }],
    }
}
fn pose(id: &str, x: i32) -> Pose {
    Pose {
        id: id.into(),
        anchor: [x, 64, 0],
        rotation: RotationY::Deg0,
        mirror: Mirror::None,
    }
}
fn request() -> Request {
    Request {
        source: warehouse().source,
        dependencies: DEP,
        poses: vec![pose("A", -16)],
        road_anchors: vec![ROAD],
        weights: Weights {
            distance: 3,
            earthwork: 2,
        },
        search_budget: 4096,
    }
}
fn known(y: i32) -> Column {
    Column {
        surface: Some(Surface::new(y, None).unwrap()),
        protected: false,
    }
}
fn facts(read: impl FnMut([i32; 2]) -> Column) -> Snapshot {
    let area = Bounds {
        min: [-24, -10],
        max: [10, 12],
    };
    sample(area, area, DEP, read, || false).unwrap()
}
fn allowed() -> Selection {
    Selection::from_box(
        Box3i::new([-24, 56, -10], [10, 80, 12]).unwrap(),
        Budget::new(65536, 65536),
    )
    .unwrap()
}
fn natural(snapshot: &Snapshot, [x, y, z]: P) -> Cell {
    let Some(s) = snapshot.get([x, z]).and_then(|f| f.surface) else {
        return Cell::Unknown;
    };
    if y <= s.ground() {
        Cell::Terrain
    } else if s.water().is_some_and(|w| y <= w) {
        Cell::Water
    } else {
        Cell::Air
    }
}
fn flat(p: P) -> Cell {
    if p == ROAD {
        Cell::Road
    } else if p[1] <= 63 {
        Cell::Terrain
    } else {
        Cell::Air
    }
}

#[test]
fn real_cut_fill_footprint_and_endpoint_do_not_rewrite_deep_cells() {
    let s = facts(|p| match p {
        [-16, 0] => known(65),
        [-15, 0] => known(62),
        _ => known(63),
    });
    let master = warehouse();
    let copy = master.clone();
    let report = solve(
        &s,
        &master,
        &request(),
        &allowed(),
        |p| {
            assert!(p[1] >= 62, "deep strata must not be accessed");
            if p == ROAD {
                Cell::Road
            } else {
                natural(&s, p)
            }
        },
        || false,
    )
    .unwrap();
    let plan = &report.alternatives[0];
    assert_eq!(master, copy);
    assert_eq!(plan.cut, [[-16, 64, 0], [-16, 65, 0]]);
    assert_eq!(plan.fill, [[-15, 63, 0]]);
    assert_eq!(
        plan.path,
        [[-14, 63, -1], [-14, 63, -2], [-14, 63, -3], ROAD]
    );
    assert_eq!(plan.pave, plan.path[..3]);
    assert_eq!(plan.score, 3 * 3 + 2 * 3);
    assert!(!plan.writes.contains(&ROAD));
    assert!(plan.reads.contains(&ROAD));
    assert_eq!(plan.writes.len(), master.solid.len() + 1 + 3);
    assert_eq!(
        plan.writes.iter().collect::<BTreeSet<_>>().len(),
        plan.writes.len()
    );
    assert!(plan.writes.iter().all(|p| plan.reads.contains(p)));
}

#[test]
fn best_blocked_pose_falls_back_then_every_door_is_blocked() {
    let s = facts(|_| known(63));
    let mut req = request();
    req.poses.push(pose("B", -8));
    let normal = solve(&s, &warehouse(), &req, &allowed(), flat, || false).unwrap();
    assert_eq!(normal.alternatives[0].pose.id, "A");
    let obstruction = |p| {
        if p == [-14, 64, -1] {
            Cell::Blocked
        } else {
            flat(p)
        }
    };
    let report = solve(&s, &warehouse(), &req, &allowed(), obstruction, || false).unwrap();
    assert_eq!(report.alternatives[0].pose.id, "B");
    assert_eq!(report.rejected[0].at, Some([-14, 64, -1]));
    assert_eq!(report.rejected[0].id.as_deref(), Some("A"));
    req.poses.reverse();
    assert_eq!(
        solve(&s, &warehouse(), &req, &allowed(), obstruction, || false).unwrap(),
        report
    );
    let err = solve(
        &s,
        &warehouse(),
        &req,
        &allowed(),
        |p| {
            if p == [-6, 64, -1] {
                Cell::Blocked
            } else {
                obstruction(p)
            }
        },
        || false,
    )
    .unwrap_err();
    assert_eq!(err.code, "all_entrances_blocked");
    assert!(err.at.is_some());
}

#[test]
fn detours_are_rescored_and_known_missing_and_budget_failures_are_distinct() {
    let s = facts(|_| known(63));
    let mut req = request();
    let detour = solve(
        &s,
        &warehouse(),
        &req,
        &allowed(),
        |p| {
            if p == [-14, 63, -2] {
                Cell::Manual
            } else {
                flat(p)
            }
        },
        || false,
    )
    .unwrap();
    let p = &detour.alternatives[0];
    assert_eq!(p.pave.len(), 5);
    assert_eq!(p.score, 15);
    assert!(!p.writes.contains(&[-14, 63, -2]));
    let barrier = |p: P| if p[2] == -2 { Cell::Blocked } else { flat(p) };
    let closed = solve(&s, &warehouse(), &req, &allowed(), barrier, || false).unwrap_err();
    assert_eq!(closed.code, "all_entrances_blocked");
    let missing = solve(
        &s,
        &warehouse(),
        &req,
        &allowed(),
        |p| {
            if p == [-14, 63, -2] {
                Cell::Unknown
            } else {
                barrier(p)
            }
        },
        || false,
    )
    .unwrap_err();
    assert_eq!(missing.code, "missing_data");
    assert_eq!(missing.at, Some([-14, 63, -2]));
    req.search_budget = 1;
    let budget = solve(&s, &warehouse(), &req, &allowed(), flat, || false).unwrap_err();
    assert_eq!(budget.code, "search_budget_exceeded");
    assert_eq!(budget.checked_nodes, 1);
}

#[test]
fn protected_hand_work_water_nonrectangular_selection_and_caves_are_preserved() {
    let req = request();
    for position in [[-13, 64, 3], [-15, 65, 1], [-14, 66, 0]] {
        for class in [Cell::Manual, Cell::Protected, Cell::Road, Cell::Water] {
            let err = solve(
                &facts(|_| known(63)),
                &warehouse(),
                &req,
                &allowed(),
                |p| if p == position { class } else { flat(p) },
                || false,
            )
            .unwrap_err();
            assert_eq!(err.at, Some(position));
        }
    }
    let mut selection = allowed();
    selection.remove([-16, 64, 0]);
    let err = solve(
        &facts(|_| known(63)),
        &warehouse(),
        &req,
        &selection,
        flat,
        || false,
    )
    .unwrap_err();
    assert_eq!(err.at, Some([-16, 64, 0]));
    let s = facts(|p| if p == [-16, 0] { known(65) } else { known(63) });
    let err = solve(
        &s,
        &warehouse(),
        &req,
        &allowed(),
        |p| {
            if p == [-16, 63, 0] {
                Cell::Air
            } else {
                natural(&s, p)
            }
        },
        || false,
    )
    .unwrap_err();
    assert_eq!(err.at, Some([-16, 63, 0]));
    let wet = facts(|p| {
        if p == [-14, -2] {
            Column {
                surface: Some(Surface::new(61, Some(63)).unwrap()),
                protected: false,
            }
        } else {
            known(63)
        }
    });
    let r = solve(
        &wet,
        &warehouse(),
        &req,
        &allowed(),
        |p| natural(&wet, p),
        || false,
    )
    .unwrap();
    assert!(
        r.alternatives[0]
            .writes
            .iter()
            .all(|p| p[0] != -14 || p[2] != -2)
    );
}

#[test]
fn mirrored_quarter_turn_matches_native_asset_transform_and_all_doors_require_headroom() {
    let mut w = warehouse();
    w.entrances.push(Entrance {
        at: [2, 0, 4],
        out: [0, 1],
    });
    let mut req = request();
    req.poses[0].rotation = RotationY::Deg90;
    req.poses[0].mirror = Mirror::X;
    req.road_anchors = vec![[-8, 63, 2]];
    let s = facts(|_| known(63));
    let result = solve(&s, &w, &req, &allowed(), flat, || false).unwrap();
    let p = &result.alternatives[0];
    assert_eq!(p.asset_target, [-12, 64, 4]);
    assert_eq!(p.entrances, [[-16, 64, 2], [-12, 64, 2]]);
    assert_eq!(p.path[0], [-11, 63, 2]);
    let transform = Transform {
        rotation: RotationY::Deg90,
        mirror: Mirror::X,
        offset: [0; 3],
    };
    for local in &w.solid {
        assert!(
            p.asset_cells
                .contains(&transform.apply_to_world(p.asset_target, *local).unwrap())
        );
    }
    let err = solve(
        &s,
        &w,
        &req,
        &allowed(),
        |at| {
            if at == [-17, 65, 2] {
                Cell::Blocked
            } else {
                flat(at)
            }
        },
        || false,
    )
    .unwrap_err();
    assert_eq!(err.at, Some([-17, 65, 2]));
}

#[test]
fn stale_versions_invalid_markers_cancellation_and_overflow_publish_no_candidates() {
    let s = facts(|_| known(63));
    let test = |w: &Warehouse, req: &Request| {
        solve(
            &s,
            w,
            req,
            &allowed(),
            |_| panic!("must fail before reads"),
            || false,
        )
        .unwrap_err()
        .code
    };
    let mut w = warehouse();
    let mut req = request();
    req.dependencies.roads += 1;
    assert_eq!(test(&w, &req), "stale_request");
    req = request();
    req.source.version += 1;
    assert_eq!(test(&w, &req), "stale_request");
    req = request();
    w.entrances.clear();
    assert_eq!(test(&w, &req), "missing_entrance_marker");
    w = warehouse();
    w.entrances[0].out = [0, 1];
    assert_eq!(test(&w, &req), "invalid_entrance_marker");
    w = warehouse();
    req.poses[0].anchor[0] = i32::MAX;
    assert_eq!(test(&w, &req), "coordinate_overflow");
    let reads = std::cell::Cell::new(0);
    let err = solve(
        &s,
        &w,
        &request(),
        &allowed(),
        |p| {
            reads.set(reads.get() + 1);
            flat(p)
        },
        || reads.get() >= 10,
    )
    .unwrap_err();
    assert_eq!(err.code, "cancelled");
}

#[test]
fn river_valley_1898_uses_real_surface_and_shared_corridors_check_final_clearance() {
    let s = facts(|at| Column {
        surface: Some(river_valley(1898, at)),
        protected: false,
    });
    let mut req = request();
    let h = |at| s.get(at).unwrap().surface.unwrap().ground();
    req.poses[0].anchor[1] = h([-14, -1]) + 1;
    req.road_anchors = vec![[-14, h([-14, -4]), -4]];
    let r = solve(
        &s,
        &warehouse(),
        &req,
        &allowed(),
        |p| natural(&s, p),
        || false,
    )
    .unwrap();
    let p = &r.alternatives[0];
    assert!(!p.cut.is_empty() || !p.fill.is_empty());
    assert!(p.path.windows(2).all(|w| w[0][1].abs_diff(w[1][1]) <= 1));
    assert!(!p.compatible_with(p));
    let flat_s = facts(|_| known(63));
    let mut req = request();
    req.poses.push(pose("B", -8));
    let plans = solve(&flat_s, &warehouse(), &req, &allowed(), flat, || false)
        .unwrap()
        .alternatives;
    assert!(plans[0].compatible_with(&plans[1]));
    let mut crossing = plans[1].clone();
    crossing.writes.push([-14, 65, -1]);
    assert!(!plans[0].compatible_with(&crossing));
}

#[test]
fn steep_landings_and_low_step_ceilings_reject_only_the_affected_pose() {
    let mut req = request();
    req.poses.push(pose("B", -8));
    let slope = facts(|at| known(if at == [-14, -1] { 61 } else { 63 }));
    let result = solve(
        &slope,
        &warehouse(),
        &req,
        &allowed(),
        |p| natural(&slope, p),
        || false,
    )
    .unwrap();
    assert_eq!(result.alternatives[0].pose.id, "B");
    assert_eq!(result.rejected[0].code, "slope_limit");
    assert_eq!(result.rejected[0].at, Some([-14, 61, -1]));
    // At the lower tread y=63, the normal two clearance voxels are free.
    // The third is needed for the step to the elevated doorway at y=64.
    let blocked = solve(
        &facts(|_| known(63)),
        &warehouse(),
        &req,
        &allowed(),
        |p| {
            if p == [-14, 66, -1] {
                Cell::Blocked
            } else {
                flat(p)
            }
        },
        || false,
    )
    .unwrap();
    assert_eq!(blocked.alternatives[0].pose.id, "B");
    assert_eq!(blocked.rejected[0].at, Some([-14, 66, -1]));
}

#[test]
fn overlapping_approaches_only_share_matching_paving_and_locked_roads_are_never_modified() {
    let s = facts(|_| known(63));
    let mut req = request();
    req.poses.push(pose("B", -8));
    // Both buildings join the same one-cell-wide approach through a gap.
    let barrier = |[x, y, z]: P| {
        if z == -2 && x != -14 {
            Cell::Blocked
        } else {
            flat([x, y, z])
        }
    };
    let result = solve(&s, &warehouse(), &req, &allowed(), barrier, || false).unwrap();
    let [a, b] = result.alternatives.as_slice() else {
        panic!("expected two valid placements")
    };
    assert!(a.pave.iter().any(|p| b.pave.contains(p)));
    assert!(a.compatible_with(b) && b.compatible_with(a));
    let mut shadow = b.clone();
    shadow.pave.clear();
    assert!(!a.compatible_with(&shadow));
    assert!(
        result
            .alternatives
            .iter()
            .all(|p| p.path.last() == Some(&ROAD) && !p.writes.contains(&ROAD))
    );
    let mut req = request();
    req.road_anchors.push([-14, 63, 1]);
    let locked = solve(&s, &warehouse(), &req, &allowed(), flat, || false).unwrap_err();
    assert_eq!(locked.code, "no_solution");
}
