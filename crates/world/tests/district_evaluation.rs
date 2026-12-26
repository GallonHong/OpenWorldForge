use owf_world::{
    block::BlockState,
    bridges::{Cell as BridgeCell, Span},
    district::{CurrentCell, Proposal, Revision},
    district_evaluation::{Node::*, *},
    instances::AssetRef,
    roads::{Alignment, Field, Section, Source, Transition},
    site_analysis::{Bounds, Column, Dependencies, Weights, sample},
    site_solver::{self, Cell, Entrance, Pose, Warehouse},
    terrain::Surface,
    tools::{Box3i, Budget, Mirror, RotationY, Selection, Transform},
};
use std::collections::{BTreeMap, BTreeSet};
type Point = [i32; 3];
const REV: Revision = Revision {
    project: 9,
    dependencies: 2,
};
const LIMIT: Budget = Budget::new(8192, 2048);
fn state(id: &str) -> BlockState {
    BlockState::new(format!("minecraft:{id}")).unwrap()
}
fn proposal(at: Point, owner: &str, after: &str) -> Proposal {
    Proposal {
        at,
        owner: owner.into(),
        before: state("stone"),
        after: state(after),
    }
}
fn fragment(node: Node, changes: Vec<Proposal>) -> Fragment {
    Fragment {
        node,
        reads: vec![],
        changes,
    }
}
fn request(fragments: Vec<Fragment>) -> Request {
    Request {
        revision: REV,
        generation: 14,
        seed: 1898,
        graph_version: 1,
        rule_version: 1,
        versions: [1; 6],
        fragments,
        budget: LIMIT,
    }
}
fn cell(id: &str) -> CurrentCell {
    CurrentCell {
        state: state(id),
        protected: false,
    }
}
fn allow(points: impl IntoIterator<Item = Point>) -> Selection {
    Selection::from_coords(points, Budget::new(65536, 65536)).unwrap()
}
fn run(req: &Request, cache: Option<&Cache>) -> Result<Evaluation, Issue> {
    let allowed = allow(
        req.fragments
            .iter()
            .flat_map(|f| f.changes.iter().map(|p| p.at)),
    );
    evaluate(
        req,
        REV,
        14,
        &Ownership::new(),
        cache,
        &allowed,
        |_| Some(cell("stone")),
        || false,
    )
}

#[test]
fn d05_uses_approved_approaches_locked_lamp_water_and_two_continuous_walks() {
    let road = Section {
        left: 2,
        carriageway: 9,
        right: 2,
    };
    let approved = Transition::fit(road, 11, 7, 8, [8, 8]).unwrap();
    let alignment = Alignment {
        sockets: [[0, 68, -8], [0, 68, 8]],
        ends: [[0, 68, -16], [0, 68, 16]],
    };
    let span = Span {
        center: [0, 68, 0],
        transform: Transform::identity(),
        width: 11,
        half_length: 8,
        water_y: 60,
        min_air: 7,
    };
    let read = |p: Point| {
        Some(if p[1] == 60 {
            BridgeCell::Water
        } else {
            BridgeCell::Air
        })
    };
    let lamp = Field {
        locked: Some("gas"),
        instance: None,
        road: Some("modern"),
        district: None,
        world: None,
        variant: None,
        master: "plain",
    };
    assert_eq!(lamp.resolve(), (Source::Lock, &"gas"));
    let plan = approve_bridge(
        approved,
        alignment,
        span,
        LIMIT,
        read,
        |p| p != [-5, 68, 0],
        || false,
    )
    .unwrap();
    assert_eq!(plan.deck.len(), 187);
    assert!(plan.deck.iter().all(|p| p.at[1] == 68));
    assert!(plan.reads.contains(&[0, 60, 0]));
    assert_eq!(plan.rows.len(), 33);
    assert_eq!(
        [0, 16, 32].map(|i| plan.rows[i].section.width()),
        [13, 11, 13]
    );
    assert!(
        plan.rows
            .iter()
            .all(|r| (r.section.left, r.section.right) == (2, 2))
    );
    assert!(Transition::fit(road, 11, 7, 8, [7, 8]).is_err());
    let blocked = approve_bridge(
        approved,
        alignment,
        span,
        LIMIT,
        read,
        |p| p[2] != 0,
        || false,
    )
    .unwrap_err();
    assert_eq!(blocked.code, "infeasible_bridge_approach");
    let bad = approve_bridge(
        approved,
        alignment,
        span,
        LIMIT,
        |p| {
            if p == [1, 64, 0] {
                Some(BridgeCell::Solid)
            } else {
                read(p)
            }
        },
        |_| true,
        || false,
    )
    .unwrap_err();
    assert_eq!(bad.at, Some([1, 64, 0]));
    let mismatch = Alignment {
        sockets: [[1, 68, -8], [0, 68, 8]],
        ..alignment
    };
    assert!(approve_bridge(approved, mismatch, span, LIMIT, read, |_| true, || false).is_err());
    assert_eq!(
        approve_bridge(approved, alignment, span, LIMIT, read, |_| true, || true)
            .unwrap_err()
            .code,
        "cancelled"
    );
}

fn sites(poses: Vec<(&str, i32, i32)>) -> Vec<site_solver::Plan> {
    let range = Bounds {
        min: [-10, -8],
        max: [5, 6],
    };
    let dependencies = Dependencies {
        terrain: 1,
        protection: 1,
        roads: 1,
    };
    let snapshot = sample(
        range,
        range,
        dependencies,
        |_| Column {
            surface: Some(Surface::new(63, None).unwrap()),
            protected: false,
        },
        || false,
    )
    .unwrap();
    let allowed =
        Selection::from_box(Box3i::new([-10, 63, -8], [5, 66, 6]).unwrap(), LIMIT).unwrap();
    let source = AssetRef {
        asset_id: "unit".into(),
        version: 1,
    };
    let asset = Warehouse {
        source: source.clone(),
        size: [1, 1, 1],
        footprint: vec![[0, 0]],
        solid: vec![[0, 0, 0]],
        entrances: vec![Entrance {
            at: [0, 0, 0],
            out: [0, -1],
        }],
    };
    let req = site_solver::Request {
        source,
        dependencies,
        poses: poses
            .into_iter()
            .map(|(id, x, z)| Pose {
                id: id.into(),
                anchor: [x, 64, z],
                rotation: RotationY::Deg0,
                mirror: Mirror::None,
            })
            .collect(),
        road_anchors: vec![[0, 63, -4]],
        weights: Weights {
            distance: 3,
            earthwork: 2,
        },
        search_budget: 2048,
    };
    site_solver::solve(
        &snapshot,
        &asset,
        &req,
        &allowed,
        |p| if p[1] <= 63 { Cell::Terrain } else { Cell::Air },
        || false,
    )
    .unwrap()
    .alternatives
}

#[test]
fn d06_joint_search_backtracks_without_moving_locks_or_recentering_the_door() {
    let mut a = sites(vec![("near", 0, 0), ("west", -6, 0)]);
    let b = sites(vec![("single", 0, 3)]);
    assert_eq!(a[0].pose.id, "near");
    assert!(b[0].reserved.contains(&[0, 64, 0]));
    assert_eq!(choose_pair(&a, &b, [None, None], 2).unwrap(), [1, 0]);
    assert_eq!(
        choose_pair(&a, &b, [Some("near"), None], 2)
            .unwrap_err()
            .code,
        "shared_access_conflict"
    );
    assert_eq!(
        choose_pair(&a, &b, [None, None], 1).unwrap_err().code,
        "search_budget_exceeded"
    );
    a.reverse();
    assert_eq!(choose_pair(&a, &b, [None, None], 2).unwrap(), [0, 0]);
    let bays = centered_facade(29).unwrap();
    assert_eq!(
        bays.iter().map(|b| b.width).collect::<Vec<_>>(),
        [2, 4, 3, 3, 5, 3, 3, 4, 2]
    );
    let door = bays.iter().find(|b| b.kind == "door").unwrap();
    assert_eq!((door.start, door.start + door.width - 1), (12, 16));
    assert_eq!(
        bays.iter()
            .flat_map(|b| b.start..b.start + b.width)
            .collect::<Vec<_>>(),
        (0..29).collect::<Vec<_>>()
    );
    assert_eq!(
        centered_facade(30).unwrap_err().code,
        "even_facade_center_conflict"
    );
}

#[test]
fn d07_road_east_ridge_west_restore_exact_underlying_state_without_gap_or_tree_writes() {
    let road = [-1, 64, 0];
    let shifted = [11, 64, 0];
    let ridge = [0, 72, 0];
    let west = [-32, 72, 0];
    let porch = [-17, 64, -1];
    let tree = [18, 65, -18];
    let soil = state("dirt").with_property("variant", "coarse").unwrap();
    let previous = Ownership::from([
        (
            road,
            Owned {
                node: RoadCorridor,
                owner: "road".into(),
                base: soil.clone(),
                generated: state("gravel"),
            },
        ),
        (
            ridge,
            Owned {
                node: TerrainSnapshot,
                owner: "ridge".into(),
                base: state("air"),
                generated: state("stone"),
            },
        ),
    ]);
    let mut terrain = fragment(TerrainSnapshot, vec![proposal(west, "ridge", "andesite")]);
    terrain.reads = vec![porch, tree];
    let req = request(vec![
        terrain,
        fragment(RoadCorridor, vec![proposal(shifted, "road", "gravel")]),
    ]);
    let mut seen = BTreeSet::new();
    let e = evaluate(
        &req,
        REV,
        14,
        &previous,
        None,
        &allow([road, ridge, shifted, west]),
        |p| {
            assert!(seen.insert(p));
            Some(if p == tree || p == porch {
                CurrentCell {
                    state: state("oak_log"),
                    protected: true,
                }
            } else if p == road {
                cell("gravel")
            } else {
                cell("stone")
            })
        },
        || false,
    )
    .unwrap();
    assert_eq!(seen.len(), 6);
    assert_eq!(e.restored, 2);
    assert_eq!(e.ownership.len(), 2);
    assert_eq!(e.batch.len(), 4);
    let writes: BTreeMap<_, _> = e.batch.iter().map(|i| (i.at, i.state.clone())).collect();
    assert_eq!(writes[&road], soil);
    assert_eq!(writes[&ridge], state("air"));
    assert_eq!(writes[&west], state("andesite"));
    assert_eq!(writes[&shifted], state("gravel"));
    assert!(!writes.contains_key(&porch) && !writes.contains_key(&tree));
}

#[test]
fn unchanged_generated_cells_preserve_manual_edits_and_divergence_or_loss_of_permission_rejects() {
    let p = [-1, 64, 0];
    let old = Owned {
        node: PavingStyle,
        owner: "street".into(),
        base: state("dirt"),
        generated: state("stone"),
    };
    let prior = Ownership::from([(p, old.clone())]);
    let evaluate_one = |after: Option<&str>, current: &str, locked: bool, allowed: bool| {
        let proposals = after
            .map(|id| vec![proposal(p, "street", id)])
            .unwrap_or_default();
        let r = request(vec![fragment(PavingStyle, proposals)]);
        evaluate(
            &r,
            REV,
            14,
            &prior,
            None,
            &allow([p].into_iter().filter(|_| allowed)),
            |_| {
                Some(CurrentCell {
                    state: state(current),
                    protected: locked,
                })
            },
            || false,
        )
    };
    let e = evaluate_one(Some("stone"), "gold_block", false, true).unwrap();
    assert!(e.batch.is_empty());
    assert_eq!(e.ownership[&p], old);
    assert_eq!(e.preserved, [p]);
    let removed = evaluate_one(None, "gold_block", true, false).unwrap();
    assert!(removed.batch.is_empty() && removed.ownership.is_empty());
    assert_eq!(
        evaluate_one(Some("glass"), "gold_block", false, true)
            .unwrap_err()
            .code,
        "manual_conflict"
    );
    assert_eq!(
        evaluate_one(None, "stone", true, true).unwrap_err().code,
        "protected_conflict"
    );
    assert_eq!(
        evaluate_one(None, "stone", false, false).unwrap_err().code,
        "write_out_of_bounds"
    );
    let mut claimed = proposal(p, "changed-owner", "stone");
    claimed.before = state("dirt");
    let transferred = evaluate(
        &request(vec![fragment(RoadCorridor, vec![claimed])]),
        REV,
        14,
        &prior,
        None,
        &allow([p]),
        |_| Some(cell("stone")),
        || false,
    )
    .unwrap();
    assert!(transferred.batch.is_empty());
    assert_eq!(transferred.ownership[&p].base, state("dirt"));
    assert_eq!(transferred.ownership[&p].owner, "changed-owner");
    assert_eq!(transferred.changes[0].action, "transfer");
}

#[test]
fn d08_g01_s07_whole_shuffled_and_cleared_cache_agree_across_four_negative_pages() {
    let mut pieces = vec![];
    let area = |lo: i32, hi: i32, z0: i32, z1: i32| {
        fragment(
            BridgeTransition,
            (lo..=hi)
                .flat_map(|x| {
                    (z0..=z1).map(move |z| {
                        proposal(
                            [x, 68, z],
                            if x == 0 { "seam" } else { "deck" },
                            "stone_bricks",
                        )
                    })
                })
                .collect(),
        )
    };
    for (l, h) in [(-5, 0), (0, 5)] {
        for (a, b) in [(-8, 0), (0, 8)] {
            pieces.push(area(l, h, a, b))
        }
    }
    let whole = run(&request(vec![area(-5, 5, -8, 8)]), None).unwrap();
    let first = run(&request(pieces.clone()), None).unwrap();
    assert_eq!(whole, first);
    pieces.reverse();
    for p in &mut pieces {
        p.changes.reverse()
    }
    let req = request(pieces);
    let hot = run(&req, Some(&first.cache)).unwrap();
    assert!(hot.nodes.iter().all(|n| n.cache_hit));
    assert_eq!(hot.batch, first.batch);
    assert_eq!(hot.ownership, first.ownership);
    assert_eq!(hot.batch.len(), 187);
    assert_eq!(hot.batch.touched_pages.len(), 4);
    assert_eq!(hot.nodes[2].writes.len(), 187);
    assert_eq!(run(&req, Some(&Cache::default())).unwrap(), whole);
    let mut invalid = req.clone();
    invalid.fragments[0]
        .changes
        .iter_mut()
        .find(|p| p.at == [0, 68, 0])
        .unwrap()
        .owner = "other".into();
    let conflict = run(&invalid, None).unwrap_err();
    invalid.fragments.reverse();
    assert_eq!(conflict, run(&invalid, None).unwrap_err());
    assert_eq!(conflict.code, "owner_conflict");
}

#[test]
fn g02_local_cache_keys_bind_inputs_without_replanning_for_a_paving_only_edit() {
    let road = [-2, 64, 0];
    let surface = [-2, 65, 0];
    let plot = [3, 65, 0];
    let tree = [18, 65, -18];
    let mut req = request(vec![
        fragment(RoadCorridor, vec![proposal(road, "road", "gravel")]),
        Fragment {
            node: PlotSiting,
            reads: vec![road],
            changes: vec![proposal(plot, "warehouse", "oak_planks")],
        },
        fragment(
            PavingStyle,
            vec![proposal(surface, "paving", "stone_bricks")],
        ),
        Fragment {
            node: VegetationScatter,
            reads: vec![tree],
            changes: vec![],
        },
    ]);
    let first = run(&req, None).unwrap();
    req.fragments[2].changes[0].after = state("andesite");
    req.versions[PavingStyle as usize] += 1;
    let paved = run(&req, Some(&first.cache)).unwrap();
    assert_eq!(
        paved
            .nodes
            .iter()
            .filter(|n| !n.cache_hit)
            .map(|n| n.node)
            .collect::<Vec<_>>(),
        [PavingStyle]
    );
    assert_eq!(paved.nodes[3].seed, first.nodes[3].seed);
    assert_eq!(paved.ownership[&plot], first.ownership[&plot]);
    req.fragments[0].changes[0].after = state("cobblestone");
    let moved = run(&req, Some(&paved.cache)).unwrap();
    assert!(!moved.nodes[PlotSiting as usize].cache_hit);
    assert!(moved.nodes[VegetationScatter as usize].cache_hit);
    let read = |at: Point| {
        Some(CurrentCell {
            state: state("stone"),
            protected: at == road,
        })
    };
    let err = evaluate(
        &req,
        REV,
        14,
        &Ownership::new(),
        Some(&moved.cache),
        &allow([road, surface, plot]),
        read,
        || false,
    )
    .unwrap_err();
    assert_eq!((err.code, err.at), ("protected_conflict", Some(road)));
    let mut fresh = req.clone();
    fresh.revision.dependencies += 1;
    let other = evaluate(
        &fresh,
        fresh.revision,
        14,
        &Ownership::new(),
        Some(&moved.cache),
        &allow([road, surface, plot]),
        |_| Some(cell("stone")),
        || false,
    )
    .unwrap();
    assert!(other.nodes.iter().all(|n| !n.cache_hit));
    assert_ne!(PlotSiting.seed(1898, "A"), PlotSiting.seed(1898, "B"));
}

#[test]
fn g03_g04_reject_bad_edges_missing_versions_stale_generations_unknown_cells_and_cancellation() {
    let mut edges = Node::ALL.map(|n| (n, n.dependencies().to_vec()));
    validate_graph(&edges, [1; 6]).unwrap();
    edges[0].1.push(PlotSiting);
    assert_eq!(
        validate_graph(&edges, [1; 6]).unwrap_err().node,
        TerrainSnapshot
    );
    edges[0].1.clear();
    edges[3].1[0] = VegetationScatter;
    assert_eq!(validate_graph(&edges, [1; 6]).unwrap_err().node, PlotSiting);
    let mut req = request(vec![fragment(
        RoadCorridor,
        vec![proposal([1, 64, 0], "road", "gravel")],
    )]);
    let empty = Ownership::new();
    let allowed = allow([[1, 64, 0]]);
    let stale = evaluate(
        &req,
        REV,
        15,
        &empty,
        None,
        &allowed,
        |_| panic!(),
        || false,
    )
    .unwrap_err();
    assert_eq!(stale.code, "stale_generation");
    req.versions[2] = 0;
    assert_eq!(run(&req, None).unwrap_err().node, BridgeTransition);
    req.versions[2] = 1;
    assert_eq!(
        evaluate(&req, REV, 14, &empty, None, &allowed, |_| None, || false)
            .unwrap_err()
            .code,
        "missing_inputs"
    );
    let calls = std::cell::Cell::new(0);
    let stopped = evaluate(
        &req,
        REV,
        14,
        &empty,
        None,
        &allowed,
        |_| {
            calls.set(1);
            Some(cell("stone"))
        },
        || calls.get() > 0,
    )
    .unwrap_err();
    assert_eq!(stopped.code, "cancelled");
    req.budget = Budget::new(1, 0);
    assert_eq!(run(&req, None).unwrap_err().code, "search_budget_exceeded");
    req.budget = Budget::new(1, 1);
    req.fragments.push(req.fragments[0].clone());
    assert_eq!(run(&req, None).unwrap_err().code, "search_budget_exceeded");
}

#[test]
fn accepted_image_reuses_unchanged_plot_ownership_but_rechecks_current_world() {
    let road = [-4, 64, 1];
    let plot = [-3, 65, 1];
    let paving = [-4, 65, 1];
    let mut req = request(vec![
        fragment(RoadCorridor, vec![proposal(road, "main", "gravel")]),
        Fragment {
            node: PlotSiting,
            reads: vec![road],
            changes: vec![proposal(plot, "warehouse", "bricks")],
        },
        fragment(PavingStyle, vec![proposal(paving, "surface", "andesite")]),
    ]);
    let first = run(&req, None).unwrap();
    req.revision.project += 1;
    req.versions[PavingStyle as usize] += 1;
    req.fragments[2].changes[0].after = state("stone_bricks");
    let eval = |cache: Option<&Cache>, manual: bool| {
        evaluate(
            &req,
            req.revision,
            14,
            &first.ownership,
            cache,
            &allow([road, plot, paving]),
            |p| {
                Some(CurrentCell {
                    state: if manual && p == plot {
                        state("gold_block")
                    } else {
                        first.ownership[&p].generated.clone()
                    },
                    protected: false,
                })
            },
            || false,
        )
        .unwrap()
    };
    let hot = eval(Some(&first.cache), false);
    let cold = eval(None, false);
    assert_eq!(hot.batch, cold.batch);
    assert_eq!(hot.changes, cold.changes);
    assert_eq!(hot.ownership, cold.ownership);
    assert!(hot.nodes[PlotSiting as usize].cache_hit);
    assert!(!hot.nodes[PavingStyle as usize].cache_hit);
    assert_eq!(hot.batch.len(), 1);
    assert_eq!(hot.batch.intents[0].at, paving);
    let changed = eval(Some(&first.cache), true);
    assert!(!changed.nodes[PlotSiting as usize].cache_hit);
    assert_eq!(changed.preserved, [plot]);
}
