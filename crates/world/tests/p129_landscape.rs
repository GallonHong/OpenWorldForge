use owf_world::{
    landscape::{
        LandscapeKind::{self, *},
        LandscapeLayer, LandscapeSample, evaluate,
    },
    terrain::{Surface, river_valley},
    tools::ToolError,
};

fn layer(kind: LandscapeKind) -> LandscapeLayer {
    LandscapeLayer { kind, seed: 17 }
}

fn mask(inside: bool) -> LandscapeSample {
    LandscapeSample {
        inside,
        weight: 1.0,
        distance: 8.0,
    }
}

fn flat(y: i32) -> Result<(Option<Surface>, bool), ToolError> {
    Ok((Some(Surface::new(y, None)?), false))
}

#[test]
fn lake_carves_only_inside_and_reports_low_or_unknown_bank_across_the_apron() {
    // A 3x3 basin with an east bank just outside the requested preview.
    let sample = |bank: Option<i32>, level| {
        evaluate(
            [-1, -1],
            [3, 3],
            &[layer(Lake { level, depth: 6 })],
            |p| match p {
                [2, 0] => bank.map_or(Ok((None, false)), flat),
                [0, 0] => flat(70),
                _ => flat(64),
            },
            |_, [x, z]| {
                let edge = x.abs().max(z.abs());
                LandscapeSample {
                    distance: if edge == 0 { 8.0 } else { 0.0 },
                    ..mask(edge <= 1)
                }
            },
            || false,
        )
        .unwrap()
    };
    let sealed = sample(Some(64), 64);
    assert_eq!(sealed.len(), 9);
    for (i, column) in sealed.iter().enumerate() {
        let ground = if i == 4 { 58 } else { 63 };
        assert_eq!(
            column.surface,
            Some(Surface::new(ground, Some(64)).unwrap())
        );
        assert!(!column.leak);
    }
    for bank in [None, Some(62)] {
        let low = sample(bank, 64);
        assert_eq!(low.iter().filter(|c| c.leak).count(), 1);
        assert!(low[5].leak);
    }
    assert!(sample(Some(62), 62).iter().all(|c| !c.leak));
}

#[test]
fn high_lake_shore_grades_inward_before_flooding_and_low_banks_still_leak() {
    // The desktop preset uses six blocks of inward feather and depth seven.
    let profile = |ground| {
        evaluate(
            [0, 0],
            [7, 1],
            &[layer(Lake {
                level: 64,
                depth: 7,
            })],
            |_| flat(ground),
            |_, [x, _]| LandscapeSample {
                inside: x >= 0,
                weight: (f64::from(x) / 6.0).clamp(0.0, 1.0),
                distance: f64::from(x.max(0)),
            },
            || false,
        )
        .unwrap()
    };
    let high = profile(80);
    let ground = high
        .iter()
        .map(|c| c.surface.unwrap().ground())
        .collect::<Vec<_>>();
    assert_eq!(ground, [80, 77, 74, 70, 66, 62, 57]);
    for c in high {
        let s = c.surface.unwrap();
        assert_eq!(s.water(), (s.ground() < 64).then_some(64));
        assert!(!c.leak);
    }
    let low = profile(60);
    assert!(low[0].leak);
    assert!(low[1..].iter().all(|c| !c.leak));
    assert!(low.iter().all(|c| {
        let s = c.surface.unwrap();
        s.ground() <= 60 && s.water() == Some(64)
    }));
}

#[test]
fn mixed_masks_preserve_unknown_protected_and_existing_deep_columns() {
    let layers = [
        layer(Forest { density: 100 }),
        layer(Reserve),
        layer(Lake {
            level: 64,
            depth: 5,
        }),
        layer(Mountain { height: 1 }),
        layer(Lake {
            level: 68,
            depth: 3,
        }),
    ];
    let original = Surface::new(50, Some(52)).unwrap();
    let result = evaluate(
        [0, 0],
        [6, 1],
        &layers,
        |[x, _]| Ok(((x != 2).then_some(original), x == 1)),
        |i, [x, _]| {
            assert_ne!(x, 1);
            assert_ne!(x, 2);
            mask(x != 5 && (i != 4 || x == 4) && i != 3)
        },
        || false,
    )
    .unwrap();
    assert!(result[0].reserved && result[0].leak);
    assert_eq!(result[0].surface, Some(Surface::new(50, Some(64)).unwrap()));
    assert!(result[1].protected);
    assert_eq!(result[1].surface, Some(original));
    assert!(!result[1].reserved);
    assert!(result[2].surface.is_none());
    assert!(result[3].leak);
    assert!(result[4].leak);
    assert_eq!(result[4].surface, Some(original));
    assert_eq!(result[5].surface, Some(original));
    assert!(!result[5].reserved);
    assert!(result.iter().all(|c| !c.tree));
}

#[test]
fn mountains_compose_before_lakes_and_quantize_only_once() {
    let mountain = layer(Mountain { height: 1 });
    let lake = layer(Lake {
        level: 65,
        depth: 7,
    });
    let sample = |layers: &[LandscapeLayer]| {
        evaluate(
            [0, 0],
            [1, 1],
            layers,
            |_| Ok((Some(Surface::new(60, Some(62))?), false)),
            |i, _| LandscapeSample {
                weight: if layers[i] == mountain { 0.25 } else { 1.0 },
                ..mask(true)
            },
            || false,
        )
        .unwrap()[0]
            .surface
            .unwrap()
    };
    assert_eq!(sample(&[mountain]).ground(), 60);
    let lifted = sample(&[mountain; 12]);
    assert!((61..=63).contains(&lifted.ground()));
    assert_eq!(lifted.water(), (lifted.ground() < 62).then_some(62));
    assert_eq!(sample(&[lake, mountain]), sample(&[mountain, lake]));
    assert_eq!(
        sample(&[lake, mountain]),
        Surface::new(58, Some(65)).unwrap()
    );
}

#[test]
fn forest_thinning_reserve_and_slope_checks_do_not_relocate_trees() {
    let sample = |density, reserve, seed| {
        evaluate(
            [-16, -16],
            [32, 32],
            &[
                LandscapeLayer {
                    kind: Forest { density },
                    seed,
                },
                layer(Reserve),
            ],
            |[x, z]| match (x, z) {
                (_, -10) => Ok((None, false)),
                (_, -5) => Ok((Some(Surface::new(63, None)?), true)),
                (_, 6) => Ok((Some(Surface::new(63, Some(64))?), false)),
                _ => flat(if x < 0 { 63 } else { 72 }),
            },
            |i, [x, _]| mask(i == 0 || reserve && x < 0),
            || false,
        )
        .unwrap()
    };
    let full = sample(100, false, 1);
    let sparse = sample(30, false, 1);
    let reserved = sample(100, true, 1);
    assert_ne!(full, sample(100, false, 1 + (1u64 << 32)));
    assert!(sample(0, false, 1).iter().all(|c| !c.tree));
    assert!(sparse.iter().any(|c| c.tree));
    assert!(full.iter().zip(&sparse).any(|(a, b)| a.tree && !b.tree));
    assert!(full.iter().zip(&reserved).any(|(a, b)| a.tree && !b.tree));
    for (i, c) in full.iter().enumerate() {
        let x = i as i32 % 32 - 16;
        let z = i as i32 / 32 - 16;
        assert!(!sparse[i].tree || c.tree);
        assert_eq!(reserved[i].surface, c.surface);
        assert_eq!(reserved[i].tree, c.tree && x >= 0);
        if c.tree {
            assert!(!matches!(x, -1 | 0));
            assert!(!matches!(z, -11..=-9 | -5 | 6));
            for j in [i + 1, i + 31, i + 32, i + 33] {
                if j < full.len() && (j % 32).abs_diff(i % 32) <= 1 {
                    assert!(!full[j].tree);
                }
            }
        }
    }
}

#[test]
fn reverse_uneven_windows_match_the_full_valley_including_water_and_tree_seams() {
    let sample = |origin, size, seed| {
        evaluate(
            origin,
            size,
            &[
                layer(Forest { density: 90 }),
                layer(Lake {
                    level: 68,
                    depth: 5,
                }),
                LandscapeLayer {
                    kind: Mountain { height: 24 },
                    seed,
                },
                layer(Reserve),
            ],
            |p| Ok((Some(river_valley(1898, p)), false)),
            |i, [x, z]| match i {
                1 => mask((-19..=-12).contains(&x) && z.abs() < 7),
                2 => mask(z < -3),
                3 => mask(z > 8),
                _ => mask(true),
            },
            || false,
        )
        .unwrap()
    };
    let full = sample([-25, -14], [50, 28], 9);
    assert_ne!(full, sample([-25, -14], [50, 28], 9 + (1u64 << 32)));
    assert!(full.iter().any(|c| c.tree));
    assert!(full.iter().any(|c| c.leak));
    for (z, depth) in [(0, 14), (-14, 14)] {
        for (x, width) in [(1, 24), (-16, 17), (-25, 9)] {
            let part = sample([x, z], [width, depth], 9);
            for (i, c) in part.iter().enumerate() {
                let dx = (x + 25) as usize + i % width;
                let dz = (z + 14) as usize + i / width;
                assert_eq!(*c, full[dx + 50 * dz]);
            }
        }
    }
}

#[test]
fn maximum_window_reads_each_column_and_mask_once_including_apron() {
    let mut reads = 0;
    let mut masks = 0;
    let layers = [layer(Mountain { height: 80 }); 12];
    let result = evaluate(
        [i32::MIN + 1, i32::MAX - 128],
        [128, 128],
        &layers,
        |p| {
            reads += 1;
            Ok((Some(river_valley(u64::MAX, p)), false))
        },
        |_, _| {
            masks += 1;
            mask(true)
        },
        || false,
    )
    .unwrap();
    assert_eq!(reads, 130 * 130);
    assert_eq!(masks, reads * layers.len());
    assert_eq!(result.len(), 128 * 128);
    assert!(result.iter().all(|c| c.surface.unwrap().water().is_none()));
}

#[test]
fn invalid_limits_stop_before_sampling_and_cancellation_returns_no_partial_window() {
    let rejected = |origin, size, layers: &[LandscapeLayer]| {
        assert!(
            evaluate(
                origin,
                size,
                layers,
                |_| panic!(),
                |_, _| panic!(),
                || false
            )
            .is_err()
        );
    };
    for kind in [
        Mountain { height: 0 },
        Mountain { height: 81 },
        Lake {
            level: 39,
            depth: 1,
        },
        Lake {
            level: 121,
            depth: 1,
        },
        Lake {
            level: 64,
            depth: 0,
        },
        Lake {
            level: 64,
            depth: 33,
        },
        Forest { density: 101 },
    ] {
        rejected([0; 2], [1; 2], &[layer(kind)]);
    }
    rejected([0; 2], [1; 2], &[layer(Reserve); 13]);
    rejected([0; 2], [1, 129], &[]);
    rejected([0; 2], [0, 1], &[]);
    rejected([i32::MIN, 0], [1; 2], &[]);
    rejected([0, i32::MAX], [1; 2], &[]);
    for weight in [f64::NAN, f64::INFINITY, -1.0, 1.1] {
        assert!(
            evaluate(
                [0; 2],
                [1; 2],
                &[layer(Reserve)],
                |_| flat(64),
                |_, _| LandscapeSample {
                    weight,
                    ..mask(true)
                },
                || false
            )
            .is_err()
        );
    }
    assert!(
        evaluate(
            [0; 2],
            [1; 2],
            &[layer(Mountain { height: 80 })],
            |_| flat(i32::MAX),
            |_, _| mask(true),
            || false
        )
        .is_err()
    );
    let mut checks = 0;
    let result = evaluate(
        [0; 2],
        [128; 2],
        &[layer(Reserve); 12],
        |_| flat(64),
        |_, _| mask(true),
        || {
            checks += 1;
            checks > 8
        },
    );
    assert!(matches!(result, Err(ToolError::Cancelled { scanned: 8 })));
}
