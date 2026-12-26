//! Independent floor geometry. No candidate seed, count or material hint is
//! supplied to the recognizer. The street joins both buildings at floor level.
use owf_world::recognition::{Scene, recognize, recognize_cancellable};
use std::collections::BTreeSet;

const SIZE: [i32; 3] = [38, 23, 22];
fn slot(x: i32, y: i32, z: i32) -> usize {
    (x + 38 * (z + y * 22)) as usize
}
fn street() -> (Scene, Vec<BTreeSet<usize>>) {
    let mut cells = Vec::new();
    let mut truth = vec![BTreeSet::new(), BTreeSet::new()];
    for y in 0..SIZE[1] {
        for z in 0..SIZE[2] {
            for x in 0..SIZE[0] {
                let s = slot(x, y, z);
                let mut material = usize::from(y == 2 && (2..=19).contains(&z));
                for (i, (lo, hi)) in [(4, 12), (21, 30)].into_iter().enumerate() {
                    if (lo..=hi).contains(&x)
                        && (5..=15).contains(&z)
                        && (2..=19).contains(&y)
                        && (matches!(y, 2 | 7 | 8 | 13 | 14 | 19)
                            || x == lo
                            || x == hi
                            || z == 5
                            || z == 15)
                    {
                        truth[i].insert(s);
                        material = 1;
                    }
                }
                cells.push((s, material));
            }
        }
    }
    (
        Scene {
            size: SIZE,
            min: [-975, -4, 807],
            palette: vec!["minecraft:air".into(), "minecraft:stone".into()],
            cells,
        },
        truth,
    )
}
#[test]
fn two_shared_street_towers_keep_their_own_three_storeys_and_double_slabs() {
    let (mut g, truth) = street();
    let rows = recognize(&g, None).unwrap();
    let towers: Vec<_> = rows.iter().filter(|c| c.floors == Some(3)).collect();
    assert_eq!(
        towers.len(),
        2,
        "{:?}",
        rows.iter()
            .map(|c| (&c.name, c.cells.len()))
            .collect::<Vec<_>>()
    );
    for expected in &truth {
        let c = towers
            .iter()
            .find(|c| c.cells.iter().copied().collect::<BTreeSet<_>>() == *expected)
            .unwrap();
        assert!(!c.incomplete && !c.reasons.is_empty());
        let pins = c.suggested.as_ref().unwrap();
        assert!(pins.positive.len() >= 3 && pins.negative.len() >= 2);
        assert!(pins.positive.iter().all(|p| expected.contains(p)));
        assert!(pins.negative.iter().all(|p| !expected.contains(p)));
    }
    let road = rows
        .iter()
        .find(|c| c.kind == "space" && c.cells.contains(&slot(16, 2, 12)))
        .unwrap();
    assert!(road.incomplete && !road.reasons.is_empty());
    assert!(
        road.cells
            .iter()
            .all(|s| truth.iter().all(|target| !target.contains(s)))
    );
    g.cells.reverse();
    assert_eq!(rows, recognize(&g, None).unwrap());
}

#[test]
fn missing_observations_and_open_air_break_support_and_cancellation_is_atomic() {
    let (mut g, _) = street();
    let mut gap = g.clone();
    gap.cells.retain(|(i, _)| *i != slot(8, 8, 10));
    assert!(
        !recognize(&gap, None)
            .unwrap()
            .iter()
            .any(|c| c.floors == Some(3))
    );
    for x in 4..=12 {
        for z in 5..=15 {
            g.cells[slot(x, 8, z)].1 = 0;
        }
    }
    assert!(
        !recognize(&g, None)
            .unwrap()
            .iter()
            .any(|c| c.floors == Some(3) && c.cells.contains(&slot(8, 2, 10)))
    );
    let mut n = 0;
    recognize_cancellable(&g, None, || {
        n += 1;
        false
    })
    .unwrap();
    let mut calls = 0;
    assert!(
        recognize_cancellable(&g, None, || {
            calls += 1;
            calls >= n - 2
        })
        .is_err()
    );
}
