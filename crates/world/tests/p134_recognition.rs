//! All coordinates are local to fixed X-fastest snapshots. The recognizer
//! receives neither expected labels, fixture names nor the number of shops.
use owf_world::recognition::{
    Candidate, Scene, recognize, recognize_cancellable, split, split_cancellable,
};
use std::collections::BTreeSet;

type P = [i32; 3];
fn index([w, _, d]: P, [x, y, z]: P) -> usize {
    (x + w * (z + d * y)) as usize
}
fn scene(size: P, material: impl Fn(P) -> Option<usize>) -> Scene {
    let [w, h, d] = size;
    let mut cells = vec![];
    for y in 0..h {
        for z in 0..d {
            for x in 0..w {
                let p = [x, y, z];
                if let Some(id) = material(p) {
                    cells.push((index(size, p), id));
                }
            }
        }
    }
    Scene {
        min: [-17, 64, -4],
        size,
        palette: [
            "air",
            "oak_planks",
            "stone_bricks",
            "glass",
            "potted_fern",
            "bookshelf",
            "bricks",
        ]
        .map(|s| format!("minecraft:{s}"))
        .into(),
        cells,
    }
}

fn row(cuts: &[i32], doors: &[i32], rotated: bool, upper: bool, hide_interior: bool) -> Scene {
    let end = *cuts.last().unwrap();
    let height = if upper { 12 } else { 9 };
    scene(
        if rotated {
            [11, height, end + 2]
        } else {
            [end + 2, height, 11]
        },
        |[x, y, z]| {
            let (x, z) = if rotated { (z, x) } else { (x, z) };
            if x < 1 || x > end || y < 1 || y > if upper { 10 } else { 6 } || !(1..=9).contains(&z)
            {
                return Some(0);
            }
            if y == 1 || y == 6 || y == 10 || x == 1 || x == end || z == 9 {
                return Some(2);
            }
            if z == 1 {
                if doors.contains(&x) && y < 4 {
                    return Some(0);
                }
                if y == 3 && doors.iter().any(|u| x.abs_diff(*u) == 1) {
                    return Some(3);
                }
                return Some(2);
            }
            if hide_interior {
                return None;
            }
            Some(if y < 6 && cuts.contains(&x) { 2 } else { 0 })
        },
    )
}
fn check_hierarchy(g: &Scene, results: &[Candidate]) {
    let known: BTreeSet<_> = g
        .cells
        .iter()
        .filter_map(|&(i, id)| (id != 0).then_some(i))
        .collect();
    for (i, c) in results.iter().enumerate() {
        assert!(!c.cells.is_empty() && !c.evidence.is_empty());
        assert!(c.cells.windows(2).all(|w| w[0] < w[1]));
        assert!(c.cells.iter().all(|s| known.contains(s)));
        if let Some(k) = c.parent {
            assert_ne!(k, i);
            assert!(
                c.cells
                    .iter()
                    .all(|s| results[k].cells.binary_search(s).is_ok())
            );
        }
    }
}

#[test]
fn zero_click_distinguishes_six_shop_units_open_hall_and_unobserved_shell() {
    let doors = [3, 8, 13, 18, 23, 28];
    let mut shops = row(&[1, 6, 11, 16, 21, 26, 31], &doors, false, false, false);
    let found = recognize(&shops, None).unwrap();
    assert_eq!(found.len(), 7);
    check_hierarchy(&shops, &found);
    assert_eq!(found[0].kind, "building");
    assert!(
        found[1..]
            .iter()
            .all(|c| c.parent == Some(0) && c.kind == "unit")
    );
    assert!(found.iter().all(|c| c.reasons.is_empty()));
    let wall = index(shops.size, [16, 3, 5]);
    assert!(found[3].cells.contains(&wall) && found[4].cells.contains(&wall));
    assert_eq!(
        found[1..]
            .iter()
            .flat_map(|c| c.cells.iter())
            .copied()
            .collect::<BTreeSet<_>>(),
        found[0].cells.iter().copied().collect()
    );
    shops.cells.reverse();
    assert_eq!(recognize(&shops, None).unwrap(), found);
    let hall = recognize(&row(&[1, 31], &doors, false, false, false), None).unwrap();
    assert_eq!(hall.len(), 1);
    assert!(hall[0].reasons.is_empty());
    let shell = recognize(&row(&[1, 31], &doors, false, false, true), None).unwrap();
    assert_eq!(shell.len(), 1);
    assert!(!shell[0].reasons.is_empty());
    assert_eq!(shell[0].cells, hall[0].cells);
}

#[test]
fn rotated_unequal_units_share_walls_but_upper_residence_is_parent_only() {
    let mut g = row(&[1, 5, 13, 19], &[3, 9, 15], true, true, false);
    g.min = [-500, 60, -19];
    // Remove every material boundary and retain only geometry.
    for (_, id) in &mut g.cells {
        *id = usize::from(*id > 0);
    }
    let r = recognize(&g, None).unwrap();
    check_hierarchy(&g, &r);
    assert_eq!(r.len(), 4);
    let home = index(g.size, [1, 8, 10]);
    assert!(r[0].cells.contains(&home));
    assert!(r[1..].iter().all(|c| !c.cells.contains(&home)));
    let wall = index(g.size, [3, 3, 13]);
    assert!(!r[1].cells.contains(&wall));
    assert!(r[2].cells.contains(&wall) && r[3].cells.contains(&wall));
}

#[test]
fn independent_buildings_on_a_continuous_ground_have_separate_parents() {
    let g = scene([20, 9, 10], |[x, y, z]| {
        let u = x % 10;
        let mass = (2..=7).contains(&u) && (2..=7).contains(&z) && y <= 5;
        Some(usize::from(
            y == 0 || (mass && (y == 5 || u == 2 || u == 7 || z == 2 || z == 7)),
        ))
    });
    let r = recognize(&g, None).unwrap();
    assert_eq!(r.len(), 2);
    assert!(r.iter().all(|c| c.kind == "building" && c.parent.is_none()));
    assert!(!r[0].cells.iter().any(|s| r[1].cells.contains(s)));
}

fn desk(second: bool) -> Scene {
    scene([13, 9, 11], |[x, y, z]| {
        if y == 0
            || (z == 1 && y < 8)
            || (y == 3 && (3..=7).contains(&x) && (2..=4).contains(&z))
            || (y < 3 && matches!(x, 3 | 7) && matches!(z, 2 | 4))
            || x == 5 && ((z == 6 && y <= 2) || (z == 7 && y <= 3))
        {
            return Some(1);
        }
        if y == 4 && (x == 4 || second && x == 6) && z == 3 {
            return Some(4);
        }
        if x == 10 && z == 2 && y <= 5 {
            return Some(5);
        }
        Some(0)
    })
}

#[test]
fn pot_desk_and_chair_expand_without_the_same_material_wall_floor_or_tall_shelf() {
    let g = desk(false);
    let pot = index(g.size, [4, 4, 3]);
    let desk_top = index(g.size, [5, 3, 3]);
    let r = recognize(&g, Some(pot)).unwrap();
    check_hierarchy(&g, &r);
    assert_eq!(
        r.iter().map(|c| c.cells.len()).collect::<Vec<_>>(),
        [1, 24, 29]
    );
    assert_eq!(r[0].cells, [pot]);
    assert_eq!(r[0].parent, Some(1));
    assert_eq!(r[1].parent, Some(2));
    assert!(r[1].cells.contains(&desk_top));
    assert!(!r[2].cells.contains(&index(g.size, [10, 2, 2])));
    assert!(r[2].cells.iter().all(|s| s / 143 > 0 && (s / 13) % 11 != 1));
    let desk_only = recognize(&g, Some(desk_top)).unwrap();
    assert_eq!(desk_only[0].cells.len(), 23);
    assert!(!desk_only[0].cells.contains(&pot));
    let multi = recognize(&desk(true), Some(pot)).unwrap();
    assert_eq!(
        multi.iter().map(|c| c.cells.len()).collect::<Vec<_>>(),
        [1, 2, 25, 30]
    );
    let embedded = recognize(&g, Some(index(g.size, [5, 2, 1]))).unwrap();
    assert_eq!(embedded[0].cells.len(), 1);
    assert!(!embedded[0].reasons.is_empty());
}

#[test]
fn correction_preserves_real_c7_shared_wall_and_disconnected_uncertainty() {
    // The checked-in contract contains one point per line. Ignore its seed
    // metadata and supply our own correction points in the original slot space.
    let text = include_str!("../../../contracts/attached-shops.example.json");
    let points = text
        .split_once("\"blocks\": [")
        .unwrap()
        .1
        .lines()
        .filter_map(|line| {
            let nums = line
                .trim()
                .trim_end_matches(',')
                .strip_prefix('[')?
                .strip_suffix(']')?;
            let xyz: Vec<i32> = nums.split(',').map(|x| x.trim().parse().unwrap()).collect();
            Some([xyz[0] + 6, xyz[1] - 69, xyz[2] + 1])
        })
        .collect::<BTreeSet<_>>();
    assert_eq!(points.len(), 192);
    let g = scene([12, 8, 7], |p| Some(usize::from(points.contains(&p))));
    let full = recognize(&g, None).unwrap();
    assert_eq!(full.len(), 3);
    assert_eq!(full[0].cells.len(), 192);
    let members = &full[0].cells;
    let seeds = [[2, 1, 3], [10, 1, 3]].map(|p| index(g.size, p));
    let r = split(&g, members, &seeds).unwrap();
    let common = r[0].cells.iter().filter(|i| r[1].cells.contains(i)).count();
    assert_eq!(common, 12);
    assert!(r.iter().all(|c| !c.reasons.is_empty()));
    let reversed = split(&g, members, &[seeds[1], seeds[0]]).unwrap();
    assert_eq!(r[0].cells, reversed[1].cells);
    assert_eq!(r[1].cells, reversed[0].cells);
    let isolated = scene([8, 1, 1], |[x, _, _]| Some(usize::from(x != 6)));
    let r = split(&isolated, &[0, 1, 2, 3, 4, 5, 7], &[0, 2, 5]).unwrap();
    assert_eq!(r.len(), 3);
    assert!(
        r.iter()
            .all(|c| !c.cells.contains(&7) && !c.reasons.is_empty())
    );
}

#[test]
fn validation_limits_and_cancellation_cannot_publish_a_partial_result() {
    let mut g = desk(false);
    assert!(recognize(&g, Some(usize::MAX)).is_err());
    assert!(recognize(&g, Some(index(g.size, [0, 1, 0]))).is_err());
    assert!(split(&g, &[0, 1], &[0, 0]).is_err());
    assert!(split(&g, &[0, 1], &[0, 2]).is_err());
    assert!(split(&g, &[0, 1, 1], &[0, 1]).is_err());
    let mut n = 0;
    assert!(
        recognize_cancellable(&g, None, || {
            n += 1;
            n > 3
        })
        .unwrap_err()
        .contains("取消")
    );
    assert!(
        split_cancellable(&g, &[0, 1], &[0, 1], || true)
            .unwrap_err()
            .contains("取消")
    );
    g.cells.push(g.cells[0]);
    assert!(recognize(&g, None).is_err());
    g.cells.pop();
    g.min[0] = i32::MAX;
    assert!(recognize(&g, None).is_err());
    g.min[0] = 0;
    g.size = [512, 512, 512];
    assert!(recognize(&g, None).is_err());
    g.size = [512, 1, 512];
    g.cells = (0..65_537).map(|i| (i, 1)).collect();
    assert!(recognize(&g, None).is_err());
}

#[test]
fn held_out_layouts_use_geometry_without_given_shop_count() {
    // Independent family of widths, orientations, storey counts and origins.
    // The oracle is kept outside Scene and never passed to the predictor.
    for seed in 11..43 {
        let count = 2 + seed % 7;
        let mut walls = vec![1];
        let mut doors = vec![];
        for k in 0..count {
            let start = *walls.last().unwrap();
            let width = 4 + (seed * 17 + k * 7) % 5;
            doors.push(start + width / 2);
            walls.push(start + width);
        }
        let mut g = row(&walls, &doors, seed % 2 == 0, seed % 3 == 0, false);
        g.min = [seed * 16 - 513, -47, 16 - seed * 13];
        let n = g.cells.len();
        g.cells.rotate_left(seed as usize * 19 % n);
        let found = recognize(&g, None).unwrap();
        assert_eq!(found.len(), count as usize + 1, "case {seed}");
        check_hierarchy(&g, &found);
        let hall = row(
            &[1, *walls.last().unwrap()],
            &doors,
            seed % 2 == 0,
            seed % 3 == 0,
            false,
        );
        assert_eq!(recognize(&hall, None).unwrap().len(), 1);
    }
}
