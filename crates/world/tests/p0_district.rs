//! A survey spans slot, chunk and region seams. No asserted mask is passed
//! to the scanner. Variants change the tile layout and local palette order.
use owf_world::recognition::{
    Scene,
    district::{self, Tile},
    recognize,
};
type P = [i32; 3];
const MIN: P = [-553, -41, 488];
const SIZE: P = [96, 48, 48];
fn pos([x, y, z]: P) -> P {
    [x + MIN[0], y + MIN[1], z + MIN[2]]
}
fn slot([x, y, z]: P) -> usize {
    (x + SIZE[0] * (z + SIZE[2] * y)) as usize
}
fn block([x, y, z]: P) -> i32 {
    if y == 2 {
        return 1;
    }
    let wing = |a, b, roof| {
        (a..=b).contains(&x)
            && (8..=39).contains(&z)
            && (3..=roof).contains(&y)
            && (x == a || x == b || z == 8 || z == 39 || y == roof)
            && !(x == a + 3 && z == 8 && y <= 4)
    };
    if wing(7, 45, 18) || wing(45, 86, 23) {
        2
    } else {
        0
    }
}
fn tile(lo: P, hi: P, flip: bool) -> Tile {
    let mut palette = ["minecraft:air", "minecraft:stone", "minecraft:oak_planks"]
        .map(str::to_string)
        .to_vec();
    if flip {
        palette.swap(1, 2)
    }
    let mut values = vec![];
    for y in lo[1]..=hi[1] {
        for z in lo[2]..=hi[2] {
            for x in lo[0]..=hi[0] {
                let id = block([x, y, z]);
                values.push(if flip && id != 0 { 3 - id } else { id });
            }
        }
    }
    Tile {
        min: pos(lo),
        size: std::array::from_fn(|k| hi[k] - lo[k] + 1),
        palette,
        values,
        restricted: vec![],
    }
}
fn bounds() -> [P; 2] {
    [MIN, pos([95, 47, 47])]
}
fn horizontal() -> Vec<Tile> {
    [0, 23, 46, 69]
        .into_iter()
        .enumerate()
        .map(|(k, x)| tile([x, 0, 0], [(x + 26).min(95), 47, 47], k % 2 == 1))
        .collect()
}
#[test]
fn stitched_street_preserves_exact_shared_wall_and_is_independent_of_tile_axes() {
    let a = district::analyze(bounds(), horizontal(), || false).unwrap();
    assert_eq!((a.known, a.tiles, a.overlap), (221184, 4, 12 * 48 * 48));
    let mut rotated = vec![];
    for (lo, hi) in [(0, 13), (12, 25), (24, 37), (36, 47)] {
        rotated.push(tile([0, lo, 0], [95, hi, 47], true));
    }
    rotated.reverse();
    let b = district::analyze(bounds(), rotated, || false).unwrap();
    assert_eq!(a.candidates, b.candidates);
    let mut roots = a
        .candidates
        .iter()
        .filter(|c| c.kind == "building" && !c.incomplete && c.reasons.is_empty())
        .collect::<Vec<_>>();
    roots.sort_by_key(|c| c.cells[0]);
    assert_eq!(
        roots.len(),
        2,
        "{:?}",
        a.candidates.iter().map(|c| &c.reasons).collect::<Vec<_>>()
    );
    for (i, (l, r, h)) in [(7, 45, 18), (45, 86, 23)].into_iter().enumerate() {
        let mut expected = vec![];
        for y in 2..=h {
            for z in 8..=39 {
                for x in l..=r {
                    let p = [x, y, z];
                    if block(p) != 0 {
                        expected.push(slot(p))
                    }
                }
            }
        }
        assert_eq!(roots[i].cells, expected);
    }
    assert_eq!(
        roots[0]
            .cells
            .iter()
            .filter(|s| roots[1].cells.binary_search(s).is_ok())
            .count(),
        17 * 32
    );
}
#[test]
fn overlaps_preserve_holes_restrictions_unknown_and_air_without_double_counting() {
    let mut parts = horizontal();
    for p in &mut parts {
        let [x, y, z] = p.min;
        let [w, _, d] = p.size;
        let index = |[a, b, c]: P| ((a - x) + w * ((c - z) + d * (b - y))) as usize;
        if x <= MIN[0] + 24 && MIN[0] + 24 < x + w {
            p.values[index(pos([24, 15, 10]))] = -1;
            p.values[index(pos([24, 13, 20]))] = -2;
            p.restricted.push(index(pos([24, 18, 20])));
        }
    }
    let a = district::analyze(bounds(), parts, || false).unwrap();
    assert_eq!((a.holes, a.blocked, a.known), (1, 1, 221182));
    assert_eq!(
        a.restricted.into_iter().collect::<Vec<_>>(),
        vec![slot([24, 18, 20])]
    );
    assert!(
        a.candidates
            .iter()
            .filter(|c| c.cells.contains(&slot([12, 2, 9])))
            .all(|c| c.incomplete || !c.reasons.is_empty())
    );
}
#[test]
fn rejects_seam_conflicts_nonoverlap_uncovered_cells_malformed_and_cancelled_inputs() {
    for mode in 0..9 {
        let mut v = horizontal();
        match mode {
            0 => v[1].values[0] = 2,
            1 => v[1].values[0] = -2,
            2 => v[1].restricted.push(2 * 27 * 48),
            3 => v[0] = tile([0, 0, 0], [22, 47, 47], false),
            4 => v[0] = tile([0, 0, 0], [23, 47, 46], false),
            5 => v[1].values[0] = 99,
            6 => v[1].min[0] = i32::MIN,
            7 => v[0].values.clear(),
            _ => v[1].palette[2] = "minecraft:stone[variant=bad]".into(),
        }
        assert!(district::analyze(bounds(), v, || false).is_err(), "{mode}");
    }
    let mut calls = 0;
    assert!(
        district::analyze(bounds(), horizontal(), || {
            calls += 1;
            calls > 2200
        })
        .unwrap_err()
        .contains("取消")
    );
    assert!(district::analyze([MIN, pos([255, 511, 255])], horizontal(), || false).is_err());
    let scene = Scene {
        min: MIN,
        size: SIZE,
        palette: vec!["air".into()],
        cells: (0..221184).map(|i| (i, 0)).collect(),
    };
    assert!(recognize(&scene, None).unwrap_err().contains("65,536"));
}
#[test]
fn fully_observed_air_has_no_phantom_buildings() {
    let mut v = horizontal();
    for t in &mut v {
        t.values.fill(0);
    }
    let result = district::analyze(bounds(), v, || false).unwrap();
    assert_eq!(result.known, 221184);
    assert!(result.candidates.is_empty());
}

#[test]
fn distant_carved_columns_do_not_disable_independent_enclosures_or_grant_a_damaged_one() {
    let mut parts = horizontal();
    for p in &mut parts {
        let w = p.size[0] as usize;
        for (i, n) in p.values.iter_mut().enumerate() {
            let x = p.min[0] - MIN[0] + (i % w) as i32;
            let y = (i / w / 48) as i32;
            let z = (i / w % 48) as i32;
            let wing = |low: i32| {
                (low..=low + 12).contains(&x)
                    && (7..=19).contains(&z)
                    && (3..=10).contains(&y)
                    && (y == 10 || x == low || x == low + 12 || z == 7 || z == 19)
                    && !(x == low + 4 && z == 7 && y < 5)
            };
            *n = if x == 11 && z == 11 {
                -1
            } else if y == 2 || wing(5) || wing(53) {
                1
            } else {
                0
            };
        }
        p.palette = ["minecraft:air", "minecraft:stone"]
            .map(str::to_string)
            .to_vec();
    }
    let report = district::analyze(bounds(), parts, || false).unwrap();
    assert_eq!(report.holes, 48);
    let complete = report
        .candidates
        .iter()
        .filter(|c| c.reasons.is_empty() && !c.incomplete)
        .collect::<Vec<_>>();
    assert_eq!(complete.len(), 1);
    assert!(complete[0].cells.contains(&slot([56, 2, 11])));
    assert!(
        report
            .candidates
            .iter()
            .any(|c| c.incomplete && c.cells.contains(&slot([8, 2, 11])))
    );
}
