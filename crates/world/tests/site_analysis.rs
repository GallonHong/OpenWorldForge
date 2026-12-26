use owf_world::site_analysis::*;
use owf_world::terrain::{
    Surface,
    layers::{self, Blend, Falloff, LayerOp, Stroke},
    river_valley,
};
use owf_world::tools::Budget;
use std::collections::{BTreeMap, BTreeSet};

const DEP: Dependencies = Dependencies {
    terrain: 7,
    protection: 5,
    roads: 9,
};
fn bounds(min: Point, max: Point) -> Bounds {
    Bounds { min, max }
}
fn column(y: i32) -> Column {
    Column {
        surface: Some(Surface::new(y, None).unwrap()),
        protected: false,
    }
}
fn weights(distance: u32) -> Weights {
    Weights {
        distance,
        earthwork: 2,
    }
}
fn site(id: &str, at: Point) -> Site {
    Site {
        id: id.into(),
        anchor: [at[0], 64, at[1]],
        entrance: at,
        footprint: vec![at],
    }
}
fn hand() -> Vec<Candidate> {
    vec![
        Candidate {
            id: "A".into(),
            anchor: [-10, 64, -4],
            distance: 4,
            earthwork: 0,
            conflict: None,
        },
        Candidate {
            id: "B".into(),
            anchor: [-4, 65, -2],
            distance: 2,
            earthwork: 6,
            conflict: None,
        },
        Candidate {
            id: "C".into(),
            anchor: [-17, 64, -1],
            distance: 1,
            earthwork: 0,
            conflict: Some(Conflict {
                at: [-17, -1],
                reason: "protected_conflict",
            }),
        },
    ]
}

#[test]
fn d02_hand_inputs_stay_separate_from_spatial_measurements() {
    let mut candidates = hand();
    for (weight, a, b, winner) in [(3, 12, 18, "A"), (8, 32, 28, "B"), (6, 24, 24, "A")] {
        let scored = rank(&candidates, weights(weight)).unwrap();
        assert_eq!(scored[0].candidate.id, winner);
        let scores: BTreeMap<_, _> = scored
            .iter()
            .map(|s| (s.candidate.id.as_str(), s.total))
            .collect();
        assert_eq!(
            (scores["A"], scores["B"], scores["C"]),
            (Some(a), Some(b), None)
        );
        assert_eq!(
            scored.last().unwrap().candidate.conflict.unwrap().at,
            [-17, -1]
        );
        for _ in 0..3 {
            candidates.rotate_left(1);
            assert_eq!(rank(&candidates, weights(weight)).unwrap(), scored);
            candidates.reverse();
            assert_eq!(rank(&candidates, weights(weight)).unwrap(), scored);
            candidates.reverse();
        }
    }
    let zero = rank(
        &candidates,
        Weights {
            distance: 0,
            earthwork: 0,
        },
    )
    .unwrap();
    assert_eq!(zero[0].candidate.id, "A");
    assert_eq!(zero[2].total, None);
    assert!(rank(&candidates, weights(101)).is_err());
    candidates[1].id = "A".into();
    assert!(rank(&candidates, weights(3)).is_err());
    let mut invalid = hand();
    invalid[0].distance = u32::MAX;
    assert!(rank(&invalid, weights(0)).is_err());
}

#[test]
fn d01_clipped_apron_unknown_neighbours_and_explicit_water_distance() {
    let core = bounds([-2, -1], [2, 1]);
    let outer = bounds([-3, -2], [3, 2]);
    let mut reads = BTreeSet::new();
    let s = sample(
        core,
        outer,
        DEP,
        |at| {
            assert!(outer.contains(at) && reads.insert(at));
            let mut c = column(64);
            match at {
                [0, 0] => c = column(61),
                [1, 1] => c = column(71),
                [3, 0] => c.surface = Some(Surface::new(60, Some(62)).unwrap()),
                [-3, 0] => c.surface = None,
                [1, -1] => c.protected = true,
                _ => {}
            }
            c
        },
        || false,
    )
    .unwrap();
    assert_eq!(reads.len(), 35);
    assert_eq!(s.cells.len(), 15);
    assert_eq!(s.dependencies, DEP);
    assert_eq!(s.cells[0].at, [-2, -1]);
    assert_eq!(s.cells[1].at, [-1, -1]);
    assert_eq!(s.get([0, 0]).unwrap().slope, Some(3));
    assert_eq!(s.get([0, 0]).unwrap().relief, Some(10));
    assert_eq!(s.get([0, 0]).unwrap().distance_to_water, Some(3));
    assert_eq!(s.get([2, 0]).unwrap().distance_to_water, Some(1));
    let left = s.get([-2, 0]).unwrap();
    assert_eq!(
        (left.slope, left.relief, left.distance_to_water),
        (None, None, None)
    );
    assert_eq!(
        admission(&s, [1, -1]).unwrap_err().reason,
        "protected_conflict"
    );
    assert_eq!(admission(&s, [3, 0]).unwrap_err().reason, "outside_range");
    let clipped = sample(core, core, DEP, |_| column(64), || false).unwrap();
    assert_eq!(clipped.get([-2, 0]).unwrap().slope, None);
    assert_eq!(clipped.get([0, 0]).unwrap().relief, Some(0));
    assert_eq!(clipped.get([0, 0]).unwrap().distance_to_water, None);
}

#[test]
fn river_valley_1898_stitches_across_negative_pages_in_arbitrary_order() {
    let outer = bounds([-32, -12], [30, 12]);
    let tile = |a, b| {
        sample(
            bounds([a, -8], [b, 7]),
            outer,
            DEP,
            |at| Column {
                surface: Some(river_valley(1898, at)),
                protected: at == [-17, -1],
            },
            || false,
        )
        .unwrap()
    };
    let full = tile(-20, 19);
    let mut grouped = BTreeMap::new();
    for (lo, hi) in [(16, 19), (0, 15), (-20, -17), (-16, -1)] {
        for cell in tile(lo, hi).cells {
            assert!(grouped.insert(cell.at, cell).is_none())
        }
    }
    let water: Vec<_> = (-32..=30)
        .flat_map(|x| (-12..=12).map(move |z| [x, z]))
        .filter(|at| river_valley(1898, *at).water().is_some())
        .collect();
    assert!(!water.is_empty());
    for f in &full.cells {
        assert_eq!(grouped[&f.at], *f);
        assert_eq!(f.surface, Some(river_valley(1898, f.at)));
        let expected = water
            .iter()
            .map(|p| p[0].abs_diff(f.at[0]) + p[1].abs_diff(f.at[1]))
            .min();
        assert_eq!(f.distance_to_water, expected);
    }
    let wet = full
        .cells
        .iter()
        .find(|f| f.distance_to_water == Some(0))
        .unwrap()
        .at;
    assert_eq!(admission(&full, wet).unwrap_err().reason, "water");
    let dry = full
        .cells
        .iter()
        .find(|f| admission(&full, f.at).is_ok())
        .unwrap();
    let row = evaluate(
        &full,
        &[site("valley", dry.at)],
        &[dry.at],
        weights(3),
        || false,
    )
    .unwrap();
    assert_eq!(
        row[0].candidate.earthwork,
        dry.surface.unwrap().ground().abs_diff(64)
    );
}

#[test]
fn exact_footprints_count_cut_and_fill_once_and_never_admit_unknown_or_protected_columns() {
    let core = bounds([-8, -4], [3, 3]);
    let s = sample(
        core,
        core,
        DEP,
        |at| {
            let mut c = column(64);
            match at {
                [-2, 1] => c = column(62),
                [-2, 3] => c = column(68),
                [-2, 2] | [-1, -1] => c.protected = true,
                [-4, -1] => c.surface = None,
                [-1, 0] => c.surface = Some(Surface::new(63, Some(64)).unwrap()),
                _ => {}
            }
            c
        },
        || false,
    )
    .unwrap();
    let mut b = site("B", [-2, 1]);
    b.footprint = vec![[-2, 3], [-2, 1], [-2, 3]];
    let mut c = site("C", [-1, 1]);
    c.footprint.push([-1, -1]);
    let mut entrance = site("door", [-3, -1]);
    entrance.entrance = [-1, -1];
    let mut sites = vec![
        site("A", [-4, 1]),
        b,
        c,
        site("gap", [-4, -1]),
        site("wet", [-1, 0]),
        entrance,
        site("outside", [-9, 0]),
    ];
    let road = [[0, -1], [0, 0], [0, 1], [0, 2]];
    for (wd, winner) in [(3, "A"), (8, "B"), (6, "A"), (100, "B")] {
        let result = evaluate(&s, &sites, &road, weights(wd), || false).unwrap();
        assert_eq!(result[0].candidate.id, winner);
        let b = result.iter().find(|s| s.candidate.id == "B").unwrap();
        assert_eq!(
            (
                b.candidate.distance,
                b.candidate.earthwork,
                b.earthwork_cost
            ),
            (2, 6, 12)
        );
        assert!(result[2..].iter().all(|s| s.total.is_none()));
        assert_eq!(
            result[2].candidate.conflict.unwrap(),
            Conflict {
                at: [-1, -1],
                reason: "protected_conflict"
            }
        );
        sites.reverse();
        assert_eq!(
            evaluate(&s, &sites, &road, weights(wd), || false).unwrap(),
            result
        );
    }
}

#[test]
fn d04_moving_ridge_keeps_disjoint_changes_and_the_protected_porch() {
    let east = LayerOp::Stroke(
        Stroke::new(
            [-8, -2],
            [8, 2],
            3.0,
            1.0,
            Falloff::Smooth,
            Blend::Offset(8.0),
        )
        .unwrap(),
    );
    let west = east.translate([-32.0, 0.0]).unwrap();
    let changed = layers::changed_xz_regions(&[east], &[west]);
    assert_eq!(changed.len(), 2);
    let core = bounds([-48, -8], [16, 8]);
    let outer = bounds([-49, -9], [17, 9]);
    let facts = |op, terrain| {
        let tile = layers::sample_ops(
            outer.min,
            [67, 19],
            Budget::new(4096, 2048),
            &[op],
            |at| Ok(Some(river_valley(1898, at))),
            || false,
        )
        .unwrap();
        sample(
            core,
            outer,
            Dependencies { terrain, ..DEP },
            |at| Column {
                surface: tile.get(at).unwrap().surface,
                protected: at == [-17, -1],
            },
            || false,
        )
        .unwrap()
    };
    let before = facts(east, 1);
    let after = facts(west, 2);
    assert_ne!(before.dependencies, after.dependencies);
    assert_ne!(
        before.get([0, 0]).unwrap().surface,
        after.get([0, 0]).unwrap().surface
    );
    assert_ne!(
        before.get([-32, 0]).unwrap().surface,
        after.get([-32, 0]).unwrap().surface
    );
    for x in -20..=-14 {
        for z in -2..=2 {
            assert_eq!(
                before.get([x, z]).unwrap().surface,
                after.get([x, z]).unwrap().surface
            );
            assert!(
                !changed
                    .iter()
                    .any(|&[a, b, c, d]| (a..=c).contains(&x) && (b..=d).contains(&z))
            );
        }
    }
    for s in [&before, &after] {
        assert_eq!(
            admission(s, [-17, -1]).unwrap_err().reason,
            "protected_conflict"
        )
    }
}

#[test]
fn budgets_extreme_heights_cancellation_and_impossible_inputs_fail_closed() {
    let core = bounds([0, 0], [2, 2]);
    for bad in [
        bounds([3, 0], [2, 0]),
        bounds([0, 0], [256, 0]),
        bounds([i32::MIN, 0], [i32::MAX, 0]),
        bounds([i32::MAX, 0], [i32::MAX, 0]),
    ] {
        assert!(sample(bad, bad, DEP, |_| panic!(), || false).is_err());
    }
    assert!(sample(core, bounds([0, 0], [512, 0]), DEP, |_| panic!(), || false).is_err());
    let mut calls = 0;
    assert!(
        sample(
            core,
            core,
            DEP,
            |_| column(1),
            || {
                calls += 1;
                calls >= 4
            }
        )
        .is_err()
    );
    let s = sample(
        core,
        core,
        DEP,
        |at| column(if at == [1, 1] { i32::MAX } else { i32::MIN }),
        || false,
    )
    .unwrap();
    assert_eq!(s.get([1, 1]).unwrap().relief, Some(u32::MAX));
    let mut impossible = site("huge", [1, 1]);
    impossible.anchor[1] = i32::MIN;
    let result = evaluate(&s, &[impossible], &[[0, 0]], weights(0), || false).unwrap();
    assert_eq!(
        result[0].candidate.conflict.unwrap().reason,
        "earthwork_limit"
    );
    assert_eq!(result[0].total, None);
    assert!(evaluate(&s, &[], &[[0, 0]], weights(3), || true).is_err());
    assert!(evaluate(&s, &[], &[], weights(3), || false).is_err());
    assert!(evaluate(&s, &[], &vec![[0, 0]; 65_537], weights(3), || false).is_err());
    let mut over = site("too_many", [0, 0]);
    over.footprint = vec![[0, 0]; MAX_FOOTPRINT_CELLS + 1];
    assert!(evaluate(&s, &[over], &[[0, 0]], weights(3), || false).is_err());
}
