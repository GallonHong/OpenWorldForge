use owf_world::{
    landscape::{LandscapeKind, LandscapeLayer, LandscapeSample, evaluate},
    materials::{Decision::*, EDGES, Input, MaterialGraph},
    regions::{Boundary, Region, RegionSample},
    terrain::Surface,
};

fn edges() -> Vec<[String; 2]> {
    EDGES.map(|e| e.map(String::from)).to_vec()
}

fn fact(x: i32, z: i32) -> Input {
    Input {
        at: [x, 64, z],
        range: RegionSample {
            inside: true,
            weight: 1.0,
            distance: 8.0,
        },
        slope: Some(60.0),
        ground: true,
        protected: false,
        excluded: false,
    }
}

#[test]
fn six_reference_surfaces_and_empty_pools_are_fail_closed() {
    let stone = ("minecraft:stone".to_string(), 1);
    let compile =
        |pool: &[(String, u32)]| MaterialGraph::compile(1, 42, 45, false, &edges(), pool).unwrap();
    let graph = compile(&[stone]);
    let slope = fact(-16, 0);
    let inputs = [
        Input {
            slope: Some(0.0),
            ..slope
        },
        slope,
        Input {
            protected: true,
            ..slope
        },
        Input {
            slope: None,
            ..slope
        },
        Input {
            excluded: true,
            ..slope
        },
        Input {
            ground: false,
            ..slope
        },
    ];
    assert_eq!(
        inputs.map(|i| graph.evaluate(i)),
        [
            BelowSlope,
            Paint("minecraft:stone"),
            Protected,
            Unknown,
            Excluded,
            WrongSurface
        ]
    );
    assert_eq!(compile(&[]).evaluate(slope), EmptyPool);
    assert_eq!(
        compile(&[("minecraft:sand".into(), 0)]).evaluate(slope),
        EmptyPool
    );
}

#[test]
fn ports_reject_loops_missing_inputs_bad_versions_and_invalid_materials() {
    let graph = |v, e: &[[String; 2]], id: &str| {
        MaterialGraph::compile(v, 42, 45, false, e, &[(id.into(), 1)])
    };
    let mut e = edges();
    let id = "minecraft:stone";
    assert!(graph(2, &e, id).unwrap_err().contains("版本"));
    assert!(graph(1, &e, "minecraft:air").is_err());
    assert!(graph(1, &e[..4], id).unwrap_err().contains("output"));
    e.push(["output".into(), "slope".into()]);
    assert!(graph(1, &e, id).unwrap_err().contains("环路"));
    e.pop();
    e[3][0] = "height".into();
    assert!(graph(1, &e, id).unwrap_err().contains("palette"));
    e[3][0] = "range".into();
    let direct = graph(1, &e, id).unwrap();
    let bypass = MaterialGraph::compile(1, 42, 45, true, &edges(), &[(id.into(), 1)]).unwrap();
    assert_eq!(direct, bypass);
    assert_eq!(
        direct.evaluate(Input {
            slope: Some(0.0),
            ..fact(0, 0)
        }),
        Paint(id)
    );
    assert_eq!(
        direct.evaluate(Input {
            protected: true,
            ..fact(0, 0)
        }),
        Protected
    );
}

#[test]
fn g07_shared_mask_counts_and_weighted_materials_match_in_reverse_pages() {
    let square = |r: i32| vec![[-r, -r], [r, -r], [r, r], [-r, r]];
    let mask = Region::new(square(16), vec![square(2)], Boundary::Exact, 0, 8, 1).unwrap();
    assert!(mask.contains_hole([0, 0]));
    assert!(!mask.intersects_columns([16, -16], [31, -1]));
    assert!(mask.intersects_columns([-16, -16], [-1, -1]));
    let graph = MaterialGraph::compile(
        1,
        u64::MAX,
        45,
        false,
        &edges(),
        &[
            ("minecraft:stone".into(), 1),
            ("minecraft:andesite".into(), 2),
        ],
    )
    .unwrap();
    let sample = |x, z| {
        graph.evaluate(Input {
            range: mask.sample([x, z]),
            protected: [x, z] == [-8, 0],
            slope: ([x, z] != [8, 0]).then_some(60.0),
            ..fact(x, z)
        })
    };
    let mut whole = std::collections::BTreeMap::new();
    for z in -16..16 {
        for x in -16..16 {
            whole.insert([x, z], sample(x, z));
        }
    }
    assert_eq!(whole.values().filter(|v| **v != Outside).count(), 1008);
    assert_eq!(
        whole
            .values()
            .filter(|v| !matches!(v, Outside | Protected | Unknown))
            .count(),
        1006
    );
    assert_eq!(whole[&[-8, 0]], Protected);
    assert_eq!(whole[&[8, 0]], Unknown);
    for id in ["minecraft:stone", "minecraft:andesite"] {
        assert!(whole.values().any(|v| *v == Paint(id)));
    }
    for z0 in [0, -16] {
        for x0 in [0, -16] {
            for z in z0..z0 + 16 {
                for x in x0..x0 + 16 {
                    assert_eq!(whole.remove(&[x, z]), Some(sample(x, z)));
                }
            }
        }
    }
    assert!(whole.is_empty());
}

#[test]
fn shifting_road_constraint_excludes_roots_without_earthwork_or_remote_reroll() {
    let snapshot = |road_x: i32| {
        evaluate(
            [-24, -16],
            [48, 32],
            &[
                LandscapeLayer {
                    kind: LandscapeKind::Forest { density: 100 },
                    seed: 11,
                },
                LandscapeLayer {
                    kind: LandscapeKind::Road,
                    seed: 23,
                },
            ],
            |_| Ok((Some(Surface::new(64, None)?), false)),
            |i, [x, _]| LandscapeSample {
                inside: i == 0 || (road_x..road_x + 4).contains(&x),
                weight: 1.0,
                distance: 2.0,
            },
            || false,
        )
        .unwrap()
    };
    let a = snapshot(-16);
    let b = snapshot(-4);
    assert!(a.iter().zip(&b).any(|(x, y)| x.road && y.tree));
    assert!(a.iter().zip(&b).any(|(x, y)| x.tree && y.road));
    for (x, y) in a.iter().zip(&b) {
        assert_eq!(x.surface, y.surface);
        assert!(!x.road || !x.tree);
        assert!(!y.road || !y.tree);
        if !x.road && !y.road {
            assert_eq!(x, y);
        }
    }
}
