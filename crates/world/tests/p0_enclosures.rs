//! Local enclosure checks are performed in snapshot coordinates. No footprint,
//! set of examples, floor height or intended ownership reaches the recognizer.
use owf_world::recognition::{Scene, recognize, recognize_cancellable};

const SIZE: [i32; 3] = [26, 19, 20];
fn index([x, y, z]: [i32; 3]) -> usize {
    (x + SIZE[0] * (z + SIZE[2] * y)) as usize
}

fn house(x: i32, z: i32) -> bool {
    (4..=15).contains(&x) && (4..=14).contains(&z) && (x <= 10 || z <= 9)
}

fn street() -> (Scene, Vec<usize>) {
    let mut cells = vec![];
    let mut expected = vec![];
    for y in 0..SIZE[1] {
        for z in 0..SIZE[2] {
            for x in 0..SIZE[0] {
                let on = house(x, z);
                let wall = on
                    && [(1, 0), (-1, 0), (0, 1), (0, -1)]
                        .iter()
                        .any(|(u, v)| !house(x + u, z + v));
                let cover = (-1..=1).any(|u| (-1..=1).any(|v| house(x + u, z + v)));
                let slope = 14 - (x - 10).abs() / 2;
                let roof = cover && (slope - 1..=slope).contains(&y);
                let opening = x == 7 && z == 4 && matches!(y, 3 | 4);
                let shell = on && (y == 2 || y == 7 || (wall && y >= 3 && y < slope && !opening));
                let i = index([x, y, z]);
                let id = if shell || roof {
                    expected.push(i);
                    1
                } else if (y == 2 && (1..=15).contains(&z))
                    || (y == 1 && (3..=13).contains(&z))
                    || (matches!(y, 3 | 4) && x > 15 && z == 7)
                {
                    1 // non-uniform paving plus a long low return wall
                } else if x == 3 && z == 8 && (3..=7).contains(&y) {
                    2
                } else if x == 3 && z == 8 && y == 8 {
                    3
                } else {
                    0
                };
                cells.push((i, id));
            }
        }
    }
    (
        Scene {
            min: [-303, 27, -861],
            size: SIZE,
            palette: ["air", "stone", "oak_fence", "sea_lantern"]
                .map(|n| format!("minecraft:{n}"))
                .into(),
            cells,
        },
        expected,
    )
}

#[test]
fn two_storey_l_footprint_and_stepped_eaves_exclude_observed_street_wall_and_lamp() {
    let (mut g, expected) = street();
    let found = recognize(&g, None).unwrap();
    assert_eq!(found.len(), 1);
    let c = &found[0];
    assert!(c.reasons.is_empty() && !c.incomplete, "{:?}", c.reasons);
    assert_eq!(c.cells, expected);
    assert!(c.cells.contains(&index([3, 11, 6])));
    assert!(!c.cells.contains(&index([13, 2, 12])));
    g.cells.reverse();
    assert_eq!(recognize(&g, None).unwrap(), found);
}

#[test]
fn broken_or_unobserved_cores_never_pass_an_automatic_recheck() {
    for (at, id) in [
        ([7, 3, 4], Some(1)), // blocked entrance
        ([7, 2, 3], None),    // unobserved outside landing
        ([8, 2, 6], Some(0)), // hole through the floor
        ([8, 3, 6], None),    // e.g. an omitted block entity
        ([7, 5, 4], Some(0)), // missing lintel
        ([6, 12, 6], None),   // incomplete roof
        ([3, 6, 8], Some(1)), // uncertain attachment
    ] {
        let (mut g, _) = street();
        if let Some(v) = id {
            g.cells[index(at)].1 = v;
        } else {
            g.cells.retain(|(i, _)| *i != index(at));
        }
        let r = recognize(&g, None).unwrap();
        assert!(r.iter().all(|c| !c.reasons.is_empty()), "{at:?}");
    }
}

#[test]
fn overhang_continuing_into_the_next_window_cannot_be_silently_cut() {
    let (mut g, _) = street();
    for x in 16..SIZE[0] {
        g.cells[index([x, 11, 6])].1 = 1;
    }
    let r = recognize(&g, None).unwrap();
    assert!(r.iter().all(|c| c.incomplete && !c.reasons.is_empty()));
    let mut steps = 0;
    assert!(
        recognize_cancellable(&g, None, || {
            steps += 1;
            steps > 100
        })
        .is_err()
    );
}

fn courtyard() -> Scene {
    let mut g = street().0;
    g.palette.extend(
        [
            "oak_door[half=lower]",
            "oak_door[half=upper]",
            "stone_stairs",
        ]
        .map(|n| format!("minecraft:{n}")),
    );
    for (i, id) in &mut g.cells {
        let [w, _, d] = SIZE;
        let s = *i as i32;
        let [x, y, z] = [s % w, s / (w * d), (s / w) % d];
        let wall = (5..=13).contains(&x)
            && (4..=11).contains(&z)
            && (x == 5 || x == 13 || z == 4 || z == 11);
        *id = if (y == 2 && (1..=15).contains(&z))
            || ((3..=14).contains(&x) && (3..=12).contains(&z) && (y == 7 || y == 11))
        {
            1
        } else if wall && (3..=10).contains(&y) {
            if z == 4 && matches!(x, 7 | 10) && matches!(y, 3 | 4) {
                (y + 1) as usize
            } else {
                1
            }
        } else if x == 3 && y == 3 && z == 9 {
            6
        } else if x >= 19 && z == 7 && (3..=9).contains(&y) {
            1
        } else {
            0
        };
    }
    g
}

#[test]
fn paired_entrances_verify_one_whole_and_do_not_hide_a_clipped_neighbour() {
    let g = courtyard();
    let proposals = recognize(&g, None).unwrap();
    let ready: Vec<_> = proposals.iter().filter(|c| c.reasons.is_empty()).collect();
    assert_eq!(ready.len(), 1);
    let c = ready[0];
    assert_eq!(c.kind, "building");
    assert!(c.parent.is_none());
    assert!(c.evidence.iter().any(|s| s.contains("门扇")));
    for at in [[7, 3, 4], [10, 4, 4], [3, 11, 7], [8, 2, 6], [13, 9, 11]] {
        assert!(c.cells.contains(&index(at)));
    }
    for at in [[3, 3, 9], [3, 2, 9], [20, 7, 7]] {
        assert!(!c.cells.contains(&index(at)));
    }
    assert!(proposals.iter().any(|other| other.incomplete
        && !other.reasons.is_empty()
        && other.cells.contains(&index([20, 7, 7]))));
}

#[test]
fn projecting_an_upper_slab_does_not_approve_broken_doors_or_punched_roofs() {
    for at in [[7, 4, 4], [8, 11, 7], [10, 3, 11], [10, 2, 8]] {
        let mut g = courtyard();
        g.cells[index(at)].1 = 0;
        let proposals = recognize(&g, None).unwrap();
        assert!(proposals.iter().all(|c| !c.reasons.is_empty()), "{at:?}");
    }
}
