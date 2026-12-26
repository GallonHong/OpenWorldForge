use owf_world::{
    regions::{Boundary, Region},
    roads::{
        Section,
        corridors::{District, Failure, Pattern, connect, enclosed_blocks},
    },
    site_analysis::{self, Bounds, Column, Dependencies, Point, Snapshot},
    terrain::Surface,
    tools::Budget,
};
use std::collections::BTreeSet;

const LIMIT: Budget = Budget::new(500_000, 20_000);
const ROAD: Section = Section {
    left: 1,
    carriageway: 1,
    right: 1,
};
const ENDS: [Point; 2] = [[-10, 0], [10, 0]];

fn map(read: impl FnMut(Point) -> Column) -> Snapshot {
    let bounds = Bounds {
        min: [-14, -10],
        max: [14, 10],
    };
    site_analysis::sample(
        bounds,
        bounds,
        Dependencies {
            terrain: 2,
            protection: 5,
            roads: 3,
        },
        read,
        || false,
    )
    .unwrap()
}
fn ground(y: i32) -> Column {
    Column {
        surface: Some(Surface::new(y, None).unwrap()),
        protected: false,
    }
}
fn zone(lo: i32, hi: i32) -> Region {
    Region::new(
        vec![[lo, -10], [hi, -10], [hi, 11], [lo, 11]],
        vec![],
        Boundary::Exact,
        0,
        0,
        42,
    )
    .unwrap()
}

#[test]
fn shared_outlet_respects_both_sidewalks_and_zone_order() {
    let terrain = map(|p| match p {
        [0, 1] => Column {
            protected: true,
            ..ground(0)
        },
        [-5, 0] => Column {
            surface: None,
            protected: false,
        },
        [5, 0] => Column {
            surface: Some(Surface::new(-2, Some(0)).unwrap()),
            protected: false,
        },
        _ => ground(0),
    });
    let west = zone(-14, 0);
    let east = zone(0, 15);
    let a = District {
        boundary: &west,
        pattern: Pattern::Grid {
            origin: [0, 0],
            spacing: 4,
        },
    };
    let b = District {
        boundary: &east,
        pattern: Pattern::OldTown,
    };
    let run = |ds: &[District<'_>]| connect(&terrain, ds, ENDS, ROAD, LIMIT, || false).unwrap();
    let c = run(&[a, b]);
    assert_eq!(c, run(&[b, a]));
    assert_eq!(c.dependencies, terrain.dependencies);
    assert_eq!(c.center.first().unwrap(), &[-10, 0, 0]);
    assert_eq!(c.center.last().unwrap(), &[10, 0, 0]);
    assert!(
        c.reserve
            .is_disjoint(&BTreeSet::from([[0, 1], [-5, 0], [5, 0]]))
    );
    assert!(
        c.center
            .windows(2)
            .all(|w| w[0][0].abs_diff(w[1][0]) + w[0][2].abs_diff(w[1][2]) == 1)
    );
}

#[test]
fn one_junction_for_two_districts_even_with_reversed_shared_edges_and_a_bridge() {
    use owf_world::roads::corridors::join_corridors;
    let terrain = map(|_| ground(0));
    let area = zone(-14, 15);
    let streets = [District {
        boundary: &area,
        pattern: Pattern::OldTown,
    }];
    let run = |ends| connect(&terrain, &streets, ends, ROAD, LIMIT, || false).unwrap();
    let trunk = run(ENDS);
    let side = run([[0, -8], [0, 0]]);
    let reverse = run([[0, 0], [0, -8]]);
    let mut bridge = run([[7, -8], [7, 8]]);
    for p in &mut bridge.center {
        p[1] = 6
    }
    let join = |paths: &[&owf_world::roads::corridors::Corridor]| {
        join_corridors(terrain.dependencies, paths, LIMIT, || false)
    };
    let graph = join(&[&trunk, &side, &reverse, &bridge]).unwrap();
    assert_eq!(graph, join(&[&bridge, &side, &trunk]).unwrap());
    assert_eq!(
        graph
            .junctions()
            .map(|(p, arms)| (p, arms.len()))
            .collect::<Vec<_>>(),
        vec![([0, 0, 0], 3)]
    );
    assert_eq!(graph.neighbours[&[7, 0, 0]].len(), 2);
    assert_eq!(graph.neighbours[&[7, 6, 0]].len(), 2);
    let cross = run([[0, 0], [0, 8]]);
    assert_eq!(
        join(&[&trunk, &side, &cross]).unwrap().neighbours[&[0, 0, 0]].len(),
        4
    );
    bridge.dependencies.terrain += 1;
    assert_eq!(join(&[&trunk, &bridge]), Err(Failure::Stale));
}

#[test]
fn different_plans_choose_the_bank_or_the_direct_street() {
    let terrain = map(|p| {
        if p[1] == 6 {
            Column {
                surface: Some(Surface::new(-1, Some(0)).unwrap()),
                protected: false,
            }
        } else {
            ground(0)
        }
    });
    let area = zone(-14, 15);
    let run = |pattern| {
        connect(
            &terrain,
            &[District {
                boundary: &area,
                pattern,
            }],
            ENDS,
            ROAD,
            LIMIT,
            || false,
        )
        .unwrap()
    };
    assert!(
        run(Pattern::Grid {
            origin: [0, 0],
            spacing: 6
        })
        .center
        .iter()
        .all(|p| p[2] == 0)
    );
    let coast = run(Pattern::Waterfront { setback: 2 });
    assert!(coast.center.contains(&[0, 0, 4]));
    assert!(!coast.reserve.iter().any(|p| p[1] >= 6));
}

#[test]
fn the_contour_avoids_a_rise_when_the_old_town_would_take_it() {
    let terrain = map(|[x, z]| ground(i32::from(x.abs() <= 2 && z.abs() <= 2)));
    let area = zone(-14, 15);
    let run = |pattern| {
        connect(
            &terrain,
            &[District {
                boundary: &area,
                pattern,
            }],
            ENDS,
            ROAD,
            LIMIT,
            || false,
        )
        .unwrap()
    };
    assert!(run(Pattern::OldTown).center.iter().any(|p| p[1] == 1));
    assert!(run(Pattern::Hillside).center.iter().all(|p| p[1] == 0));
}

#[test]
fn no_partial_result_for_ambiguous_blocked_expired_or_oversized_search() {
    let terrain = map(|[x, _]| ground(if x == 1 { 10 } else { 0 }));
    let area = zone(-14, 15);
    let a = District {
        boundary: &area,
        pattern: Pattern::OldTown,
    };
    let run = |ds: &[District<'_>], limit, cancel| {
        connect(&terrain, ds, ENDS, ROAD, limit, || cancel).unwrap_err()
    };
    assert_eq!(
        run(&[a, a], LIMIT, false),
        Failure::OverlappingDistricts(ENDS[0])
    );
    assert_eq!(run(&[a], LIMIT, false), Failure::NoRoute);
    assert_eq!(run(&[a], LIMIT, true), Failure::Cancelled);
    assert_eq!(
        run(&[a], Budget::new(1, 100), false),
        Failure::BudgetExceeded
    );
    assert_eq!(
        connect(&terrain, &[a], [[0, 0], [5, 0]], ROAD, LIMIT, || false),
        Err(Failure::InvalidEndpoint([0, 0]))
    );
    let flat = map(|_| ground(0));
    assert_eq!(
        connect(&flat, &[a], ENDS, ROAD, Budget::new(500_000, 4), || false),
        Err(Failure::BudgetExceeded)
    );
}

#[test]
fn an_open_street_or_a_protected_cell_does_not_close_a_block() {
    let terrain = map(|p| Column {
        protected: p == [0, 0] || p == [0, -3],
        ..ground(0)
    });
    let ring = (-3..=3).flat_map(|i| [[i, -3], [i, 3], [3, i], [-3, i]]);
    let mut roads = BTreeSet::from_iter(ring);
    let blocks = enclosed_blocks(&terrain, &roads, LIMIT, || false).unwrap();
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0].footprint.len(), 25);
    assert_eq!(blocks[0].buildable.len(), 24);
    assert_eq!(blocks[0].frontage.len(), 16);
    assert!(!blocks[0].buildable.contains(&[0, 0]));
    roads.remove(&[0, -3]);
    assert!(
        enclosed_blocks(&terrain, &roads, LIMIT, || false)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        enclosed_blocks(&terrain, &roads, LIMIT, || true),
        Err(Failure::Cancelled)
    );
}

#[test]
fn split_frontage_before_choosing_assets_and_leave_a_courtyard_behind_obstructions() {
    use owf_world::roads::corridors::street_lots;
    let terrain = map(|p| Column {
        protected: p == [0, 0],
        ..ground(0)
    });
    let ring = (-4..=4).flat_map(|i| [[i, -4], [i, 4], [4, i], [-4, i]]);
    let roads = BTreeSet::from_iter(ring);
    let blocks = enclosed_blocks(&terrain, &roads, LIMIT, || false).unwrap();
    for toward in [[0, -1], [1, 0], [0, 1], [-1, 0]] {
        let div = street_lots(&blocks[0], toward, 3, 7, LIMIT, || false).unwrap();
        assert_eq!(div.lots.len(), 2);
        assert_eq!(div.lots[0].frontage.len(), 3);
        assert_eq!(div.lots[1].frontage.len(), 4);
        assert!(div.lots[0].footprint.is_disjoint(&div.lots[1].footprint));
        assert_eq!(div.remainder.len(), 3);
        assert!(div.remainder.contains(&toward.map(|n| -n)));
        let all: BTreeSet<_> = div
            .lots
            .iter()
            .flat_map(|l| l.footprint.clone())
            .chain(div.remainder)
            .collect();
        assert_eq!(all, blocks[0].buildable);
    }
    assert_eq!(
        street_lots(&blocks[0], [1, 1], 3, 7, LIMIT, || false),
        Err(Failure::InvalidInput)
    );
    assert_eq!(
        street_lots(&blocks[0], [0, 1], 3, 7, LIMIT, || true),
        Err(Failure::Cancelled)
    );
}
