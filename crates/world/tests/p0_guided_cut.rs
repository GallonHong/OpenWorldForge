//! The recognizer receives the window and pins only. Expected masks are
//! constructed independently from physical bay limits or voxel coordinates.
use owf_world::recognition::{
    Candidate, Scene, guided_cut_cancellable, guided_incomplete_cancellable,
};

type P = [i32; 3];
fn slot(size: P, p: P) -> usize {
    (p[0] + size[0] * (p[2] + size[2] * p[1])) as usize
}
fn scene(size: P, material: impl Fn(P) -> usize) -> Scene {
    let mut cells = vec![];
    for y in 0..size[1] {
        for z in 0..size[2] {
            for x in 0..size[0] {
                let p = [x, y, z];
                cells.push((slot(size, p), material(p)));
            }
        }
    }
    Scene {
        size,
        min: [-2033, -48, 509],
        palette: ["air", "stone", "oak_planks", "potted_fern"]
            .map(|s| format!("minecraft:{s}"))
            .into(),
        cells,
    }
}
fn cut(g: &Scene, yes: &[P], no: &[P], shared: &[P]) -> Candidate {
    let pins = |p: &[P]| p.iter().map(|&q| slot(g.size, q)).collect::<Vec<_>>();
    let (a, b, c) = (pins(yes), pins(no), pins(shared));
    let result = guided_cut_cancellable(g, &a, &b, &c, || false).unwrap();
    for i in a.iter().chain(&c) {
        assert!(result.cells.contains(i));
    }
    for i in b {
        assert!(!result.cells.contains(&i));
    }
    assert!(result.cells.windows(2).all(|w| w[0] < w[1]));
    assert!(result.parent.is_none());
    result
}
fn street() -> Scene {
    scene([33, 9, 11], |[x, y, z]| {
        usize::from(
            (1..=31).contains(&x)
                && (1..=9).contains(&z)
                && (1..=6).contains(&y)
                && (y == 1 || y == 6 || z == 9 || x % 5 == 1 || (z == 1 && !(x % 5 == 3 && y < 4))),
        )
    })
}

#[test]
fn several_views_one_target_six_same_material_stores_and_an_explicit_shared_wall() {
    let mut g = street();
    let first = cut(&g, &[[3, 1, 4]], &[], &[]);
    let expected: Vec<_> = g
        .cells
        .iter()
        .filter_map(|&(i, id)| (id > 0 && i % 33 <= 6).then_some(i))
        .collect();
    assert_eq!(expected.len(), 210);
    assert_eq!(first.kind, "unit");
    assert_eq!(first.cells, expected);
    assert!(first.reasons.is_empty() && !first.incomplete);
    let yes = [[3, 1, 4], [2, 6, 6], [1, 4, 5]];
    let no = [[8, 1, 4], [11, 4, 7], [16, 5, 5]];
    let shared = [[6, 3, 5], [6, 6, 3]];
    let result = cut(&g, &yes, &no, &shared);
    assert_eq!(result.cells, expected);
    assert!(result.reasons.is_empty() && !result.incomplete);
    let right = cut(&g, &[[8, 1, 4]], &[[3, 1, 4]], &shared);
    assert_eq!(
        right
            .cells
            .iter()
            .filter(|s| result.cells.contains(s))
            .count(),
        54
    );
    g.cells.reverse();
    let mut y = yes;
    let mut n = no;
    let mut s = shared;
    y.reverse();
    n.reverse();
    s.reverse();
    assert_eq!(cut(&g, &y, &n, &s), result);
}

#[test]
fn changing_floors_facades_and_roofs_keeps_each_of_six_bays_separate() {
    let g = street();
    for bay in 0..6 {
        let left = 1 + bay * 5;
        let (wall, neighbour) = if bay < 5 {
            (left + 5, left + 7)
        } else {
            (left, left - 2)
        };
        let expected = g
            .cells
            .iter()
            .filter_map(|&(i, m)| {
                (m != 0 && (left..=left + 5).contains(&((i % 33) as i32))).then_some(i)
            })
            .collect::<Vec<_>>();
        for i in 0..12 {
            let roof = [left + 1 + i % 4, 6, 2 + (3 * i) % 7];
            let facade = [left + 1 + (i + 1) % 4, 2 + i % 4, 9];
            let floor = [left + 1 + (i + 2) % 4, 1, 2 + (5 * i) % 7];
            let mut yes = [roof, facade, floor];
            yes.rotate_left((i % 3) as usize);
            let result = cut(
                &g,
                &yes,
                &[[neighbour, 6, 3]],
                &[[wall, 1 + i % 6, 1 + i % 9]],
            );
            assert_eq!(result.cells, expected, "bay {bay}, variation {i}");
        }
    }
}

#[test]
fn vertical_split_does_not_collapse_identical_xz_coordinates() {
    let g = scene([11, 17, 10], |[x, y, z]| {
        usize::from((2..=8).contains(&x) && (1..=15).contains(&y) && (2..=7).contains(&z))
    });
    let result = cut(
        &g,
        &[[3, 2, 3], [7, 2, 6]],
        &[[3, 14, 3], [7, 14, 6]],
        &[[5, 8, 4]],
    );
    let plane = 110;
    assert!(result.cells.iter().all(|s| s / plane <= 8));
    assert!((1..=7).all(|y| result.cells.iter().filter(|s| **s / plane == y).count() == 42));
    assert!(!result.incomplete && !result.reasons.is_empty());
}

#[test]
fn hard_pins_apply_to_disconnected_islands_and_tiny_foreground() {
    let g = scene([19, 9, 10], |[x, y, z]| {
        usize::from((1..=17).contains(&x) && y == 4 && z == 5 && x != 8 && x != 12)
    });
    let result = cut(
        &g,
        &[[2, 4, 5], [14, 4, 5]],
        &[[6, 4, 5], [15, 4, 5]],
        &[[10, 4, 5]],
    );
    assert!(!result.cells.contains(&slot(g.size, [9, 4, 5])));
    assert!(!result.cells.contains(&slot(g.size, [11, 4, 5])));
    assert!(!result.incomplete && !result.reasons.is_empty());
    let local = cut(&g, &[[3, 4, 5]], &[], &[]);
    assert_eq!(local.cells.len(), 7);
    assert!(!local.reasons.is_empty());
}

#[test]
fn unknown_interiors_and_true_edges_are_hard_blocked_even_after_manual_changes() {
    let mut g = street();
    let i = slot(g.size, [4, 2, 4]);
    g.cells.retain(|(s, _)| *s != i);
    let item = cut(&g, &[[3, 1, 4]], &[[8, 1, 4]], &[]);
    assert!(item.incomplete && !item.reasons.is_empty());
    let high = slot(g.size, [4, 6, 4]);
    let low = slot(g.size, [4, 1, 4]);
    assert!(guided_incomplete_cancellable(&g, &[high, low], || false).unwrap());
    assert!(guided_incomplete_cancellable(&g, &[i], || false).is_err());
    assert!(guided_incomplete_cancellable(&g, &[high, high], || false).is_err());
    assert!(!guided_incomplete_cancellable(&g, &[high], || false).unwrap());
    let side = slot(g.size, [0, 3, 4]);
    g.cells.iter_mut().find(|(i, _)| *i == side).unwrap().1 = 1;
    assert!(guided_incomplete_cancellable(&g, &[side], || false).unwrap());
    let edge = cut(&g, &[[0, 3, 4]], &[[8, 1, 4]], &[]);
    assert!(edge.incomplete);
    let flat = scene([9, 6, 9], |[_, y, _]| usize::from(y == 0));
    assert!(
        !guided_incomplete_cancellable(&flat, &[slot(flat.size, [4, 0, 4])], || false).unwrap()
    );
}

#[test]
fn one_pin_can_start_with_a_desk_decoration_or_avoid_connected_street_paving() {
    let g = scene([21, 10, 11], |[x, y, z]| {
        if y == 1 && z <= 8 {
            return 1;
        }
        if y == 4 && z == 5 && x == 5 {
            return 3;
        }
        usize::from(
            ((x == 5 || x == 16) && z == 5 && (2..=3).contains(&y))
                || (y == 3 && (4..=6).contains(&x) && (4..=6).contains(&z)),
        )
    });
    let prop = cut(&g, &[[5, 4, 5]], &[], &[]);
    assert_eq!(prop.cells, vec![slot(g.size, [5, 4, 5])]);
    let desk = cut(&g, &[[4, 3, 5]], &[], &[]);
    assert!(!desk.cells.contains(&slot(g.size, [16, 3, 5])));
    assert!(desk.cells.len() < 24);
}

#[test]
fn rejects_conflicts_invalid_observations_excess_and_mid_flow_cancellation() {
    let g = scene([32, 16, 32], |_| 1);
    let run = |a: &[usize], b: &[usize], c: &[usize]| guided_cut_cancellable(&g, a, b, c, || false);
    for result in [
        run(&[], &[2], &[]),
        run(&[1, 1], &[], &[]),
        run(&[1], &[1], &[]),
        run(&[1], &[2], &[1]),
        run(&[1], &[2], &[2]),
        run(&[usize::MAX], &[], &[]),
        run(&(0..65).collect::<Vec<_>>(), &[], &[]),
    ] {
        assert!(result.is_err());
    }
    let street = street();
    assert!(guided_cut_cancellable(&street, &[0], &[], &[], || false).is_err());
    let mut polls = 0;
    let detect = guided_cut_cancellable(&g, &[0], &[16383], &[], || {
        polls += 1;
        false
    })
    .unwrap();
    assert!(polls > 500);
    let mut now = 0;
    let err = guided_cut_cancellable(&g, &[0], &[16383], &[], || {
        now += 1;
        now >= polls - 4
    })
    .unwrap_err();
    assert!(err.contains("取消"));
    assert_eq!(run(&[0], &[16383], &[]).unwrap(), detect);
}

#[test]
fn full_budget_window_is_bounded_and_uses_exactly_64_pins() {
    let g = scene([64, 16, 64], |_| 1);
    let positive = (0..32)
        .map(|z| slot(g.size, [1, 4, z * 2]))
        .collect::<Vec<_>>();
    let negative = (0..32)
        .map(|z| slot(g.size, [62, 4, z * 2]))
        .collect::<Vec<_>>();
    let start = std::time::Instant::now();
    let part = guided_cut_cancellable(&g, &positive, &negative, &[], || false).unwrap();
    eprintln!("65,536 known slots and 64 pins: {:?}", start.elapsed());
    assert_eq!(part.cells.len(), 32768);
    assert!(part.cells.iter().all(|s| s % 64 < 32));
    assert!(part.incomplete);
}

#[test]
fn a_disputed_shop_or_a_shared_wall_does_not_default_to_the_full_parent() {
    let mut g = street();
    let wall = cut(&g, &[[6, 3, 5]], &[], &[]);
    assert!(!wall.reasons.is_empty() && !wall.incomplete);
    assert!(wall.cells.iter().all(|s| s % 33 == 6));
    let chosen = cut(&g, &[[6, 3, 5]], &[[8, 1, 4]], &[]);
    assert_eq!(chosen.cells.len(), 210);
    assert!(chosen.cells.iter().all(|s| s % 33 <= 6));
    for y in [2, 3] {
        g.cells[slot(g.size, [13, y, 1])].1 = 1;
    }
    let disputed = cut(&g, &[[13, 1, 4]], &[], &[]);
    assert_eq!(disputed.kind, "unit");
    assert!(disputed.cells.iter().all(|s| (11..=16).contains(&(s % 33))));
    assert!(!disputed.reasons.is_empty() && !disputed.incomplete);
}
