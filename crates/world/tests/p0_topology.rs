//! Independent shape oracles. The solver sees only the observed slots.
use owf_world::recognition::{
    Candidate, Scene, guided_cut_cancellable, recognize, recognize_cancellable,
};
use std::collections::BTreeSet;
type P = [i32; 3];
type Cells = BTreeSet<usize>;
const SIZE: P = [31, 16, 18];
fn slot([x, y, z]: P) -> usize {
    (x + 31 * (z + 18 * y)) as usize
}
fn world(mut block: impl FnMut(P) -> usize) -> Scene {
    let mut cells = vec![];
    for y in 0..SIZE[1] {
        for z in 0..SIZE[2] {
            for x in 0..SIZE[0] {
                let p = [x, y, z];
                cells.push((slot(p), block(p)));
            }
        }
    }
    Scene {
        size: SIZE,
        min: [-777, 12, -901],
        cells,
        palette: [
            "air",
            "stone",
            "spruce_door",
            "oak_wall_sign",
            "stone_stairs",
            "bricks",
        ]
        .map(|n| format!("minecraft:{n}"))
        .into(),
    }
}
#[derive(Clone, Copy)]
struct Wing {
    a: i32,
    b: i32,
    front: i32,
    roof: i32,
    upper: bool,
}
impl Wing {
    fn at(self, [x, y, z]: P) -> usize {
        if !(self.a..=self.b).contains(&x)
            || !(self.front..=13).contains(&z)
            || !(2..=self.roof).contains(&y)
        {
            return 0;
        }
        if z == self.front && x == self.a + 3 && matches!(y, 3 | 4) {
            return 2;
        }
        usize::from(
            x == self.a
                || x == self.b
                || z == self.front
                || z == 13
                || y == 2
                || y == self.roof
                || self.upper && y == 7,
        )
    }
    fn expected(self) -> Cells {
        let g = world(|p| self.at(p));
        g.cells
            .into_iter()
            .filter_map(|(i, m)| (m != 0).then_some(i))
            .collect()
    }
}
const A: Wing = Wing {
    a: 3,
    b: 10,
    front: 3,
    roof: 7,
    upper: false,
};
const B: Wing = Wing {
    a: 10,
    b: 20,
    front: 5,
    roof: 10,
    upper: false,
};
fn scan(g: &Scene) -> Vec<Candidate> {
    let data = recognize(g, None).unwrap();
    for c in &data {
        assert!(c.cells.windows(2).all(|p| p[0] < p[1]));
        if let Some(id) = c.parent {
            assert!(c.cells.iter().all(|s| data[id].cells.contains(s)))
        }
    }
    data
}
fn roots(data: &[Candidate]) -> Vec<Cells> {
    data.iter()
        .filter(|c| c.kind == "building" && c.parent.is_none())
        .map(|c| c.cells.iter().copied().collect())
        .collect()
}
fn verified(c: &Candidate) -> bool {
    !c.incomplete && c.reasons.is_empty()
}

#[test]
fn stepped_facades_and_unequal_roofs_share_only_the_actual_party_wall() {
    let mut g = world(|p| A.at(p).max(B.at(p)));
    let out = scan(&g);
    let mut want = vec![A.expected(), B.expected()];
    let mut actual = roots(&out);
    want.sort();
    actual.sort();
    assert_eq!(actual.len(), 2, "{out:?}");
    assert_eq!(actual, want);
    assert!(out.iter().all(verified));
    assert_eq!(actual[0].intersection(&actual[1]).count(), 54);
    let guide = guided_cut_cancellable(
        &g,
        &[slot([6, 2, 6])],
        &[slot([14, 2, 6])],
        &[slot([10, 5, 9])],
        || false,
    )
    .unwrap();
    assert_eq!(guide.cells.into_iter().collect::<Cells>(), A.expected());
    g.cells.reverse();
    assert_eq!(out, scan(&g));
}

#[test]
fn bridge_becomes_its_own_review_object_and_not_a_join_or_fake_floor() {
    let other = Wing { a: 18, b: 26, ..A };
    let mut bridge = Cells::new();
    let g = world(|p @ [x, y, z]| {
        if (11..18).contains(&x) && (6..=7).contains(&z) && y == 6 {
            bridge.insert(slot(p));
            1
        } else {
            A.at(p).max(other.at(p))
        }
    });
    let out = scan(&g);
    let r = roots(&out);
    assert_eq!(r.len(), 2);
    assert!(r.contains(&A.expected()) && r.contains(&other.expected()));
    assert!(out.iter().filter(|c| c.kind == "building").all(verified));
    let span = out.iter().find(|c| c.kind == "space").unwrap();
    assert_eq!(span.cells.iter().copied().collect::<Cells>(), bridge);
    assert!(!verified(span));
}

#[test]
fn stacked_flats_over_independent_entries_do_not_become_one_long_shop_row() {
    let a = Wing {
        upper: true,
        roof: 12,
        ..A
    };
    let b = Wing {
        upper: true,
        roof: 12,
        front: 3,
        ..B
    };
    let g = world(|p| a.at(p).max(b.at(p)));
    let out = scan(&g);
    let r = roots(&out);
    assert_eq!(r.len(), 2);
    assert!(r.contains(&a.expected()) && r.contains(&b.expected()));
    assert!(out.iter().all(verified));
    let home = world(|p @ [x, y, z]| {
        if x == 10 && y > 7 && y < 12 && z > 3 && z < 13 {
            0
        } else {
            a.at(p).max(b.at(p))
        }
    });
    let out = scan(&home);
    assert_eq!(roots(&out).len(), 1);
    assert_eq!(out.iter().filter(|c| c.kind == "unit").count(), 2);
    assert!(
        out.iter()
            .filter(|c| c.kind == "unit")
            .all(|c| !c.cells.contains(&slot([5, 12, 6])))
    );
}

#[test]
fn common_height_with_offset_openings_retains_a_parent_and_two_children() {
    let b = Wing { roof: 7, ..B };
    let g = world(|p| A.at(p).max(b.at(p)));
    let out = scan(&g);
    assert_eq!(roots(&out).len(), 1);
    let units = out.iter().filter(|c| c.kind == "unit").collect::<Vec<_>>();
    assert_eq!(units.len(), 2);
    assert!(
        units.iter().all(|c| verified(c) && c.parent == Some(0)),
        "{:?}",
        units.iter().map(|c| &c.reasons).collect::<Vec<_>>()
    );
    assert!(
        units
            .iter()
            .any(|c| c.cells.iter().copied().collect::<Cells>() == b.expected())
    );
}

#[test]
fn cut_assigns_only_supported_trim_and_does_not_invent_a_missing_ceiling() {
    let sign = slot([8, 5, 2]);
    let mut g = world(|p| {
        if slot(p) == sign {
            3
        } else {
            A.at(p).max(B.at(p))
        }
    });
    let out = scan(&g);
    let mut left = A.expected();
    left.insert(sign);
    assert!(roots(&out).contains(&left));
    assert!(roots(&out).contains(&B.expected()));
    g.cells.retain(|(i, _)| *i != slot([7, 7, 8]));
    let broken = scan(&g);
    assert!(
        broken
            .iter()
            .all(|c| !verified(c) || !c.cells.contains(&slot([6, 2, 6])))
    );
    let mut calls = 0;
    assert!(
        recognize_cancellable(&g, None, || {
            calls += 1;
            calls > 90
        })
        .is_err()
    );
}

fn downstairs(bedrock: bool) -> Scene {
    let mut w = world(|[x, y, z]| {
        if !(2..=22).contains(&x) || !(2..=13).contains(&z) || !(2..=12).contains(&y) {
            return 0;
        }
        match [x, y, z] {
            [4, 3, 6] | [5, 4, 6] => return 4,
            [6, 5, 6] | [6, 6, 7] => return 6,
            [5 | 6, 6, 6] => return 0,
            [17, 3..=6, 6] => return 7,
            [6 | 17, 7 | 8, 2] => return 0,
            _ => {}
        }
        usize::from(matches!(x, 2 | 12 | 22) || matches!(z, 2 | 13) || matches!(y, 2 | 6 | 12))
    });
    let stairs = |f: &str, n: i32| {
        if bedrock {
            format!("minecraft:stone_stairs[upside_down_bit=false,weirdo_direction={n}]")
        } else {
            format!("minecraft:stone_stairs[facing={f},half=bottom,shape=straight]")
        }
    };
    w.palette[4] = stairs("east", 0);
    w.palette.push(stairs("south", 2));
    w.palette.push("minecraft:ladder".into());
    w
}
#[test]
fn a_verified_turning_stair_joins_only_its_own_cellar() {
    for bedrock in [false, true] {
        let mut g = downstairs(bedrock);
        let out = scan(&g);
        let private = slot([5, 2, 6]);
        let other = slot([18, 2, 6]);
        let unit = out
            .iter()
            .find(|r| r.kind == "unit" && r.cells.contains(&private))
            .unwrap_or_else(|| {
                panic!(
                    "verified private stair {:?}",
                    out.iter()
                        .map(|c| (&c.name, &c.evidence, &c.reasons))
                        .collect::<Vec<_>>()
                )
            });
        assert!(verified(unit), "{:?}", unit.reasons);
        assert!(!unit.cells.contains(&other));
        assert!(unit.evidence.iter().any(|r| r.contains("楼梯")));
        // These stairs form the same solid shape, but the turn now faces a wall.
        g.palette[6] = g.palette[4].clone();
        let blocked = scan(&g);
        assert!(
            blocked
                .iter()
                .all(|r| r.kind != "unit" || !r.cells.contains(&private))
        );
        assert!(
            blocked
                .iter()
                .any(|r| r.kind == "space" && !verified(r) && r.cells.contains(&private))
        );
        assert!(
            blocked
                .iter()
                .any(|r| r.kind == "unit" && verified(r) && r.cells.contains(&other))
        );
    }
}

#[test]
fn opaque_fluid_ids_are_not_a_roof_and_sealed_basements_cannot_disappear() {
    let mut wet = world(|p @ [x, y, z]| {
        if y == 7 && (4..10).contains(&x) && (4..13).contains(&z) {
            6
        } else {
            A.at(p).max(B.at(p))
        }
    });
    wet.palette.push("minecraft:water".into());
    assert!(
        scan(&wet)
            .iter()
            .all(|c| !verified(c) || !c.cells.contains(&slot([6, 7, 6])))
    );
    let down = world(|[x, y, z]| {
        if (4..=9).contains(&x)
            && (5..=10).contains(&z)
            && (1..=5).contains(&y)
            && (y == 1 || matches!(x, 4 | 9) || matches!(z, 5 | 10))
        {
            1
        } else {
            A.at([x, y - 4, z]).max(B.at([x, y - 4, z]))
        }
    });
    let scan = scan(&down);
    assert!(
        scan.iter()
            .any(|c| !verified(c) && c.cells.contains(&slot([6, 1, 7])))
    );
    assert!(
        scan.iter()
            .filter(|c| c.cells.contains(&slot([6, 6, 6])))
            .all(|c| !verified(c))
    );
}
