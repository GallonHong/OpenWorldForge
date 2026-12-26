//! Deliberately independent geometric oracles. No supplied masks, known
//! material classes, heights, instance counts or predefined thresholds enter OWF.
use owf_world::recognition::{Scene, guided_cut_cancellable, recognize};
use std::collections::BTreeSet;

const SIZE: [i32; 3] = [32, 18, 24];
fn slot(x: i32, y: i32, z: i32) -> usize {
    (x + SIZE[0] * (z + y * SIZE[2])) as usize
}
fn scene(m: impl Fn(i32, i32, i32) -> usize) -> Scene {
    let mut cells = vec![];
    for y in 0..18 {
        for z in 0..24 {
            for x in 0..32 {
                cells.push((slot(x, y, z), m(x, y, z)))
            }
        }
    }
    Scene {
        min: [-521, 42, 513],
        size: SIZE,
        cells,
        palette: [
            "air",
            "stone",
            "oak_wall_sign",
            "stone_slab",
            "glass",
            "oak_stairs",
            "water",
        ]
        .map(|s| format!("minecraft:{s}"))
        .into(),
    }
}
fn stall(width: i32, height: i32, rotated: bool) -> (Scene, BTreeSet<usize>) {
    let shape =
        |x: i32, z: i32| (4..=18).contains(&x) && (6..=18).contains(&z) && (x <= 12 || z <= 12);
    let real = |x: i32, y: i32, z: i32| {
        let (x, z) = if rotated { (z, x) } else { (x, z) };
        let wall = shape(x, z)
            && [(1, 0), (-1, 0), (0, 1), (0, -1)]
                .iter()
                .any(|(i, k)| !shape(x + i, z + k));
        let roof = (-1..=1).any(|i| (-1..=1).any(|k| shape(x + i, z + k)));
        let slope = 13 - (x - 10).abs() / 2;
        if roof && (slope - 1..=slope).contains(&y)
            || (y == 2 && shape(x, z))
            || (wall
                && (3..slope).contains(&y)
                && !(z == 6 && x >= 7 && x < 7 + width && y <= 2 + height))
        {
            1
        } else if (8..=11).contains(&x) && z == 10 && y == 3 {
            4
        } else if x == 5 && z == 5 && y == 4 {
            2
        } else if (5..=16).contains(&x) && z == 5 && y == 3 + height {
            3
        } else {
            0
        }
    };
    let expected = scene(real)
        .cells
        .into_iter()
        .filter_map(|(i, k)| (k > 0).then_some(i))
        .collect();
    let g = scene(|x, y, z| {
        let ground = if rotated { x } else { z };
        if y == 2 && ground <= 19 || y == 1 && (2..=13).contains(&ground) {
            1
        } else {
            real(x, y, z)
        }
    });
    (g, expected)
}
#[test]
fn open_irregular_shop_keeps_stepped_roof_counter_awning_and_sign_but_not_road() {
    for (width, height) in [(3, 2), (5, 3), (6, 4), (4, 5)] {
        for rotate in [false, true] {
            let (mut g, expected) = stall(width, height, rotate);
            let out = recognize(&g, None).unwrap();
            let good: Vec<_> = out
                .iter()
                .filter(|c| c.reasons.is_empty() && !c.incomplete)
                .collect();
            assert_eq!(
                good.len(),
                1,
                "{width} {height} {rotate} {:?}",
                out.iter().map(|r| &r.reasons).collect::<Vec<_>>()
            );
            let mask = good[0].cells.iter().copied().collect::<BTreeSet<_>>();
            assert_eq!(
                expected
                    .symmetric_difference(&mask)
                    .take(15)
                    .collect::<Vec<_>>(),
                Vec::<&usize>::new()
            );
            assert!(good[0].evidence.iter().any(|s| s.contains("敞开店面")));
            // An already correct shop should not lose its other wing, sign
            // or counter when a user distributes more pins in 3-D.
            let at = |x, y, z| if rotate { slot(z, y, x) } else { slot(x, y, z) };
            let include = [
                at(10, 13, 8),
                at(6, 2, 16),
                at(17, 4, 12),
                at(5, 4, 5),
                at(9, 3, 10),
                at(12, 6, 15),
                at(14, 2, 9),
                at(8, 2, 6),
            ];
            let exclude = [at(10, 2, 3), at(15, 2, 15), at(6, 1, 5), at(1, 2, 16)];
            for (yes, no) in [(1, 0), (3, 1), (5, 3), (8, 4)] {
                let part =
                    guided_cut_cancellable(&g, &include[..yes], &exclude[..no], &[], || false)
                        .unwrap();
                assert_eq!(part.cells, good[0].cells);
            }
            g.cells.reverse();
            assert_eq!(out, recognize(&g, None).unwrap());
        }
    }
}

#[test]
fn no_synthetic_door_floor_or_roof_for_unseen_or_open_faces() {
    let (g, _) = stall(5, 3, false);
    for (i, to) in [
        (slot(10, 6, 6), Some(0)),
        (slot(10, 2, 9), Some(0)),
        (slot(7, 2, 5), None),
        (slot(10, 10, 9), None),
        (slot(9, 6, 9), Some(6)),
        (slot(15, 4, 6), Some(0)),
    ] {
        let mut broken = g.clone();
        if let Some(t) = to {
            broken.cells[i].1 = t
        } else {
            broken.cells.retain(|(s, _)| *s != i)
        }
        let results = recognize(&broken, None).unwrap();
        assert!(
            results.iter().all(|c| !c.reasons.is_empty()),
            "bad input at {i}"
        );
    }
}

#[test]
fn offset_open_shop_bays_keep_rim_of_common_wall_without_manual_seeds() {
    let g = scene(|x, y, z| {
        let bay = |a, b, front| {
            (a..=b).contains(&x)
                && (front..=18).contains(&z)
                && (2..=10).contains(&y)
                && (x == a
                    || x == b
                    || z == 18
                    || y == 2
                    || y == 10
                    || z == front && !(x > a + 1 && x < a + 6 && y < 6))
        };
        usize::from(bay(3, 13, 5) || bay(13, 25, 8) || y == 2 && z <= 10)
    });
    let out = recognize(&g, None).unwrap();
    let shops: Vec<_> = out.iter().filter(|c| c.kind == "unit").collect();
    assert_eq!(
        shops.len(),
        2,
        "{:?}",
        out.iter().map(|c| &c.reasons).collect::<Vec<_>>()
    );
    for item in shops {
        assert!(
            !item.incomplete && item.reasons.is_empty(),
            "{:?}",
            item.reasons
        );
        assert!(item.cells.contains(&slot(13, 4, 10)));
        assert!(!item.cells.contains(&slot(8, 3, 5)));
        assert!(!item.cells.contains(&slot(10, 2, 3)));
        assert_eq!(item.suggested.as_ref().unwrap().shared.len(), 1);
    }

    // Label the left bay from its blueprint, independently of the scan.
    let mut truth = BTreeSet::new();
    for x in 3..=13 {
        for y in 2..=10 {
            for z in 5..=18 {
                if x == 3
                    || x == 13
                    || y == 2
                    || y == 10
                    || z == 18
                    || z == 5 && (!(5..=8).contains(&x) || y >= 6)
                {
                    truth.insert(slot(x, y, z));
                }
            }
        }
    }
    assert_eq!(truth.len(), 618);
    let pos = [
        slot(13, 5, 12),
        slot(3, 7, 15),
        slot(7, 10, 8),
        slot(10, 2, 8),
        slot(4, 6, 5),
    ];
    let neg = [slot(20, 2, 12), slot(19, 10, 8)];
    let shared = [slot(13, 4, 10)];
    for (p, n, w) in [(1, 0, 0), (1, 1, 0), (2, 1, 1), (5, 2, 1)] {
        let part =
            guided_cut_cancellable(&g, &pos[..p], &neg[..n], &shared[..w], || false).unwrap();
        let actual: BTreeSet<_> = part.cells.into_iter().collect();
        let fp = actual.difference(&truth).count();
        let missed = truth.difference(&actual).count();
        eprintln!(
            "{} pins: {} selected, {fp} extra, {missed} missed",
            p + n + w,
            actual.len()
        );
        assert_eq!(fp, 0);
        if n == 0 {
            assert_eq!(actual.len(), 99);
        } else {
            assert_eq!(missed, 0);
        }
    }
}

#[test]
fn confirmed_air_gaps_stay_empty_and_require_review_while_missing_observations_are_not_labels() {
    let (mut g, mut expected) = stall(5, 3, false);
    let hole = slot(10, 2, 9);
    for i in [hole, slot(10, 12, 9), slot(10, 13, 9)] {
        assert!(expected.remove(&i));
        g.cells[i].1 = 0;
    }
    let out = recognize(&g, None).unwrap();
    let c = out
        .iter()
        .find(|c| c.reasons.iter().any(|r| r.contains("天井")))
        .expect("a review-only storefront");
    assert!(c.suggested.is_some());
    assert_eq!(c.cells.iter().copied().collect::<BTreeSet<_>>(), expected);
    g.cells.retain(|(s, _)| *s != hole);
    let unknown = recognize(&g, None).unwrap();
    assert!(
        unknown
            .iter()
            .all(|c| c.incomplete || !c.reasons.is_empty())
    );
    assert!(unknown.iter().all(|c| !c.cells.contains(&hole)));
}
