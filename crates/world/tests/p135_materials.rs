use owf_world::{
    materials::{Decision::*, Input, MaterialGraph, Mix, Node},
    regions::RegionSample,
};

fn column() -> Input {
    Input {
        at: [-17, 70, -16],
        range: RegionSample {
            inside: true,
            weight: 1.,
            distance: 10.,
        },
        slope: Some(45.),
        ground: true,
        protected: false,
        excluded: false,
    }
}

fn graph(nodes: Vec<(&str, Node)>, edges: &[[&str; 3]]) -> Result<MaterialGraph, String> {
    let mut nodes: Vec<_> = nodes
        .into_iter()
        .map(|(id, n)| (id.to_owned(), n))
        .collect();
    nodes.push((
        "rocks".into(),
        Node::Palette(vec![("minecraft:andesite".into(), 1)]),
    ));
    nodes.push((
        "result".into(),
        Node::Output {
            vegetation: 0,
            decoration: 0,
        },
    ));
    let mut edges: Vec<_> = edges.iter().map(|e| e.map(String::from)).collect();
    edges.push(["mask", "rocks", "mask"].map(String::from));
    edges.push(["rocks", "result", "material"].map(String::from));
    MaterialGraph::compile_v2(1898, &nodes, &edges)
}

#[test]
fn shared_height_and_two_masks_obey_typed_connections_and_inclusive_thresholds() {
    let mixed = |op| {
        graph(
            vec![
                ("h", Node::Height),
                ("level", Node::Altitude { min: 70, max: 70 }),
                ("cliff", Node::Slope { min: 45 }),
                ("mask", Node::Mix(op)),
            ],
            &[
                ["cliff", "mask", "b"],
                ["level", "mask", "a"],
                ["h", "cliff", "height"],
                ["h", "level", "height"],
            ],
        )
        .unwrap()
    };
    let base = column();
    let low = Input {
        at: [-17, 69, -16],
        ..base
    };
    let flat = Input {
        slope: Some(44.9),
        ..base
    };
    let neither = Input { at: low.at, ..flat };
    let hits = |op| {
        let g = mixed(op);
        [base, low, flat, neither].map(|c| matches!(g.evaluate(c), Paint("minecraft:andesite")))
    };
    assert_eq!(hits(Mix::And), [true, false, false, false]);
    assert_eq!(hits(Mix::Or), [true, true, true, false]);
    assert_eq!(hits(Mix::Subtract), [false, false, true, false]);
}

#[test]
fn inverted_noise_cannot_bypass_authority_or_unknown_neighbourhoods() {
    let inverted = graph(
        vec![
            (
                "noise",
                Node::Noise {
                    scale: 1,
                    threshold: 100,
                },
            ),
            ("mask", Node::Invert),
        ],
        &[["noise", "mask", "mask"]],
    )
    .unwrap();
    let c = column();
    assert_eq!(inverted.evaluate(c), Paint("minecraft:andesite"));
    assert_eq!(
        inverted.evaluate(Input {
            range: RegionSample::default(),
            ..c
        }),
        Outside
    );
    assert_eq!(
        inverted.evaluate(Input {
            protected: true,
            ..c
        }),
        Protected
    );
    assert_eq!(
        inverted.evaluate(Input { ground: false, ..c }),
        WrongSurface
    );
    assert_eq!(
        inverted.evaluate(Input {
            excluded: true,
            ..c
        }),
        Excluded
    );
    assert_eq!(inverted.evaluate(Input { slope: None, ..c }), Unknown);
    assert_eq!(
        inverted.evaluate(Input {
            slope: Some(f64::NAN),
            ..c
        }),
        Unknown
    );
}

#[test]
fn noise_is_stable_across_negative_page_boundaries_and_threshold_extremes() {
    for scale in [1, 7, 128] {
        let run = |threshold| graph(vec![("mask", Node::Noise { scale, threshold })], &[]).unwrap();
        let empty = run(100);
        let full = run(0);
        let half = run(50);
        let positions = (i32::MIN..=i32::MIN + 4).chain(-256..256).chain([i32::MAX]);
        let sample = |x| Input {
            at: [x, 70, x],
            ..column()
        };
        let mask: Vec<_> = positions
            .clone()
            .map(|x| {
                let c = sample(x);
                assert_eq!(full.evaluate(c), Paint("minecraft:andesite"));
                assert!(!matches!(empty.evaluate(c), Paint(_)));
                half.evaluate(c)
            })
            .collect();
        assert!(mask.iter().any(|d| matches!(d, Paint(_))));
        assert!(mask.iter().any(|d| !matches!(d, Paint(_))));
        let again = run(50);
        assert!(
            positions
                .rev()
                .map(|x| again.evaluate(sample(x)))
                .eq(mask.into_iter().rev())
        );
    }
}

#[test]
fn validation_covers_disconnected_nodes_too_but_allows_incomplete_unused_inputs() {
    let scope = || ("mask", Node::Range);
    let rejects = |other, edges: &[[&str; 3]], reason: &str| {
        let err = graph(vec![scope(), other], edges).unwrap_err();
        assert!(err.contains(reason), "{err}");
    };
    assert!(graph(vec![scope(), ("idle", Node::Mix(Mix::And))], &[]).is_ok());
    rejects(("mask", Node::Range), &[], "重复");
    rejects(("0no", Node::Range), &[], "编号");
    rejects(
        (
            "r",
            Node::Output {
                vegetation: 0,
                decoration: 0,
            },
        ),
        &[],
        "输出",
    );
    rejects(("r", Node::Slope { min: 91 }), &[], "坡度");
    rejects(
        (
            "r",
            Node::Noise {
                scale: 0,
                threshold: 50,
            },
        ),
        &[],
        "尺度",
    );
    rejects(
        (
            "r",
            Node::Noise {
                scale: 16,
                threshold: 101,
            },
        ),
        &[],
        "阈值",
    );
    rejects(("r", Node::Altitude { min: 0, max: -1 }), &[], "海拔");
    rejects(
        ("r", Node::Palette(vec![("minecraft:air".into(), 1)])),
        &[],
        "材质",
    );
    rejects(("r", Node::Invert), &[["r", "r", "mask"]], "环路");
    rejects(("r", Node::Invert), &[["absent", "r", "mask"]], "未知");
    rejects(("r", Node::Invert), &[["mask", "r", "a"]], "端口");
    rejects(("r", Node::Height), &[["r", "rocks", "mask"]], "类型");
    rejects(("r", Node::Range), &[["r", "rocks", "mask"]], "重复接线");
    assert!(
        graph(vec![("mask", Node::Invert)], &[])
            .unwrap_err()
            .contains("缺少输入")
    );
    assert!(
        graph(vec![scope()], &[["mask", "rocks", "mask"]; 63])
            .unwrap_err()
            .contains("64")
    );
    let mut over = Vec::from([scope()]);
    over.extend((0..30).map(|_| ("other", Node::Range)));
    assert!(graph(over, &[]).unwrap_err().contains("32"));
}
