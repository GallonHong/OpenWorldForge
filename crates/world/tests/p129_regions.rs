use owf_world::{
    regions::{Boundary, Region, RegionSample},
    tools::{Box3i, ToolError},
};

type Ring = Vec<[i32; 2]>;

fn square(a: i32, b: i32) -> Ring {
    vec![[a, a], [b, a], [b, b], [a, b]]
}

fn region(mode: Boundary, deviation: u8, feather: u8, seed: u64) -> Region {
    Region::new(
        square(-16, 16),
        vec![square(-2, 2)],
        mode,
        deviation,
        feather,
        seed,
    )
    .unwrap()
}

#[test]
fn half_open_region_keeps_geometry_separate_from_access_and_knowledge() {
    let r = region(Boundary::Exact, 6, 0, 123);
    let mut members = 0;
    let mut analyzable = 0;
    let mut unknown = Vec::new();
    for [x, _, z] in Box3i::new([-17, 0, -17], [16, 0, 16])
        .unwrap()
        .iter_canonical()
    {
        let at = [x, z];
        let sample = r.sample(at);
        let member =
            at.iter().all(|v| (-16..16).contains(v)) && !at.iter().all(|v| (-2..2).contains(v));
        assert_eq!(sample.inside, member, "{at:?}");
        if !member {
            assert_eq!(sample, RegionSample::default());
            continue;
        }
        assert_eq!(sample.weight, 1.0);
        members += 1;
        match at {
            [-8, 0] => (), // protected
            [8, 0] => unknown.push(at),
            _ => analyzable += 1,
        }
    }
    assert_eq!((members, analyzable), (1008, 1006));
    assert_eq!(unknown, vec![[8, 0]]);
}

#[test]
fn samples_use_the_nearest_edge_or_hole_corner_and_feather_only_inside() {
    let r = region(Boundary::Exact, 255, 8, u64::MAX);
    for (at, d) in [
        ([-16, 0], 0.5),
        ([-13, 0], 3.5),
        ([-12, 0], 4.5),
        ([-8, -8], (2.0_f64 * 5.5 * 5.5).sqrt()),
        ([-3, 1], 0.5),
        ([-3, -3], 0.5_f64.sqrt()),
    ] {
        let s = r.sample(at);
        assert!(s.inside);
        assert_eq!(s.distance, d);
        assert_eq!(s.weight, d / 8.0);
    }
    assert_eq!(r.sample([8, 8]).weight, 7.5 / 8.);
    assert_eq!(r.sample([-17, 0]), RegionSample::default());
    assert_eq!(r.sample([-2, 0]), RegionSample::default());
    let large = Region::new(square(-30, 30), vec![], Boundary::Exact, 0, 8, 1).unwrap();
    assert_eq!(large.sample([0, 0]).weight, 1.0);
}

#[test]
fn concavity_explicit_closure_winding_and_diagonal_ties() {
    let mut points = vec![[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6], [0, 0]];
    let exact = |outer| Region::new(outer, vec![], Boundary::Exact, 0, 8, 1).unwrap();
    let a = exact(points.clone());
    points.reverse();
    let b = exact(points);
    for x in 0..6 {
        for z in 0..6 {
            let s = a.sample([x, z]);
            assert_eq!(s, b.sample([x, z]));
            assert_eq!(s.inside, x < 2 || z < 2);
        }
    }
    let low = exact(vec![[0, 0], [8, 0], [8, 8]]);
    let high = exact(vec![[0, 0], [8, 8], [0, 8]]);
    for i in 0..8 {
        let l = low.sample([i, i]);
        let h = high.sample([i, i]);
        assert_ne!(l.inside, h.inside);
        assert_eq!(
            (l.distance, h.distance, l.weight, h.weight),
            (0., 0., 0., 0.)
        );
    }
    let cut = Region::new(
        square(-1, 10),
        vec![vec![[0, 0], [8, 8], [0, 8]]],
        Boundary::Exact,
        0,
        0,
        1,
    )
    .unwrap();
    assert!(!cut.sample([2, 2]).inside);
}

#[test]
fn bounds_seed_scale_and_holes_are_independent_of_feather() {
    let exact = region(Boundary::Exact, 0, 8, 0);
    let bounded = region(Boundary::Bounded, 6, 8, 17);
    let natural = region(Boundary::Natural, 6, 8, 17);
    let zero = region(Boundary::Natural, 0, 8, 17);
    let hard = region(Boundary::Bounded, 6, 0, 17);
    let changed_seed = region(Boundary::Bounded, 6, 8, 17 + (1 << 32));
    let mut differences = [0; 4];
    for x in -24..24 {
        for z in -24..24 {
            let at = [x, z];
            let e = exact.sample(at);
            let b = bounded.sample(at);
            let n = natural.sample(at);
            assert_eq!(zero.sample(at), e);
            assert_eq!(hard.sample(at).inside, b.inside);
            assert_eq!(hard.sample(at).distance, b.distance);
            for s in [b, n] {
                assert!((0.0..=1.0).contains(&s.weight));
                assert_eq!(s.weight, (s.distance / 8.).min(1.));
                if (-2..2).contains(&x) && (-2..2).contains(&z) {
                    assert_eq!(s, RegionSample::default());
                }
                if s.inside != e.inside {
                    let dx = (x as f64 + 0.5).abs() - 16.;
                    let dz = (z as f64 + 0.5).abs() - 16.;
                    let distance = if e.inside {
                        -dx.max(dz)
                    } else {
                        dx.max(0.).hypot(dz.max(0.))
                    };
                    assert!(distance <= 6.0, "{at:?}");
                }
            }
            for (i, (left, right)) in [(b, e), (n, e), (b, n), (b, changed_seed.sample(at))]
                .into_iter()
                .enumerate()
            {
                differences[i] += usize::from(left.inside != right.inside);
            }
        }
    }
    assert!(differences.into_iter().all(|n| n > 0), "{differences:?}");
}

#[test]
fn locks_keep_drawn_edges_and_holes_fixed_even_with_narrow_clearance() {
    for mode in [Boundary::Natural, Boundary::Bounded] {
        for seed in [1, 77, u64::MAX] {
            let r = Region::with_locked_edges(
                square(-16, 16),
                vec![square(-2, 2)],
                mode,
                6,
                8,
                seed,
                &[0],
            )
            .unwrap();
            for x in -8..8 {
                assert_eq!(r.sample([x, -16]).distance, 0.5);
                assert!(!r.sample([x, -17]).inside);
            }
            let near =
                Region::new(square(-16, 16), vec![square(-15, 15)], mode, 255, 0, seed).unwrap();
            for x in -15..15 {
                assert!(!near.sample([x, -15]).inside);
                assert!(!near.sample([14, x]).inside);
            }
        }
    }
    assert!(
        Region::with_locked_edges(square(-1, 1), vec![], Boundary::Bounded, 1, 1, 1, &[4]).is_err()
    );
}

#[test]
fn whole_preview_matches_shuffled_negative_pages_and_apron_queries() {
    let make = || {
        Region::new(
            square(-50, 50),
            vec![square(-9, 9)],
            Boundary::Natural,
            6,
            8,
            13,
        )
        .unwrap()
    };
    let a = make();
    let b = make();
    let bounds = Box3i::new([-64, 0, -64], [63, 0, 63]).unwrap();
    let pages: Vec<_> = bounds.page_slices().collect();
    let all: Vec<_> = (-64..64)
        .flat_map(|z| (-64..64).map(move |x| [x, z]))
        .map(|at| a.sample(at))
        .collect();
    let mut seen = vec![false; 128 * 128];
    for i in 0..pages.len() {
        let page = pages[(i * 29 + 9) % pages.len()];
        for [x, _, z] in page.bounds.iter_canonical() {
            let j = (x + 64 + (z + 64) * 128) as usize;
            assert!(!seen[j]);
            seen[j] = true;
            assert_eq!(all[j], b.sample([x, z]));
        }
    }
    assert!(seen.into_iter().all(|s| s));
    for at in [[64, 0], [-65, 0], [0, 64], [0, -65]] {
        assert_eq!(a.sample(at), RegionSample::default());
    }
}

#[test]
fn invalid_or_over_budget_geometry_is_rejected_before_sampling() {
    let exact = |outer, holes| Region::new(outer, holes, Boundary::Exact, 0, 0, 1);
    for invalid in [
        vec![],
        vec![[1, 2], [2, 1]],
        vec![[0, 0], [1, 1], [2, 2]],
        vec![[0, 0], [5, 5], [3, 0], [0, 4]], // nonzero-area self-intersection
        vec![[0, 0], [5, 0], [4, 0], [5, 4], [0, 4]],
        vec![[0, 0], [2, 0], [2, 0], [2, 2], [0, 2]],
        vec![[0, 0], [4, 0], [4, 4], [2, 0], [0, 4]],
    ] {
        assert!(matches!(
            exact(invalid, vec![]),
            Err(ToolError::InvalidParameter { .. })
        ));
    }
    for invalid in [
        vec![square(16, 20)],
        vec![square(8, 16)],
        vec![square(9, 17)],
        vec![square(-6, 6), square(-2, 2)],
        vec![square(-4, 0), square(0, 4)],
        vec![square(-2, 3), square(-1, 4)],
        vec![vec![[0, 0], [3, 3], [0, 3], [3, 0]]],
    ] {
        assert!(matches!(
            exact(square(-16, 16), invalid),
            Err(ToolError::InvalidParameter { .. })
        ));
    }
    let many = (0..253).map(|i| [i, 0]).collect();
    assert!(matches!(
        exact(square(-16, 16), vec![many]),
        Err(ToolError::ScanBudgetExceeded {
            limit: 256,
            requested: 257
        })
    ));
}

#[test]
fn extrema_do_not_overflow_or_trigger_world_sized_allocations() {
    let (min, max) = (i32::MIN, i32::MAX);
    let r = Region::new(square(min, max), vec![], Boundary::Exact, 0, 8, 0).unwrap();
    assert_eq!(r.sample([min, min]).distance, 0.5);
    assert_eq!(r.sample([max - 1, max - 1]).distance, 0.5);
    assert!(!r.sample([max, max]).inside);
    let huge = Region::new(
        square(min, max),
        vec![],
        Boundary::Natural,
        255,
        255,
        u64::MAX,
    )
    .unwrap();
    assert_eq!(huge.sample([0, 0]).weight, 1.0);
    assert!(huge.sample([min, max]).distance.is_finite());
    let diag = Region::new(
        vec![[min, min], [max, min], [max, max]],
        vec![],
        Boundary::Exact,
        0,
        0,
        1,
    )
    .unwrap();
    assert!(diag.sample([0, -1]).inside);
    assert!(!diag.sample([-1, 0]).inside);
}

#[test]
fn moved_mask_and_hole_match_full_resampling_in_the_existing_stroke_change_bounds() {
    use owf_world::terrain::layers::{
        Blend, Falloff, Stroke, TerrainObject, changed_xz_regions, resolve_ops,
    };

    // A fixture with an integer anchor and a known square extent. Object and
    // world-space masks share Region, only the input vertices move.
    let mut stamp = TerrainObject {
        id: 7,
        stroke: Stroke::new([0, 0], [0, 0], 16., 1., Falloff::Linear, Blend::Offset(4.)).unwrap(),
        enabled: true,
    };
    let anchored = |object: TerrainObject| {
        let [x, z] = object.anchor().map(|v| v as i32);
        let ring = |n: i32| {
            square(-n, n)
                .into_iter()
                .map(|[a, b]| [x + a, z + b])
                .collect()
        };
        Region::new(ring(16), vec![ring(2)], Boundary::Exact, 0, 8, 0).unwrap()
    };
    let before = anchored(stamp);
    let before_ops = resolve_ops(&[stamp], &[]).unwrap();
    stamp.translate([-48., 0.]).unwrap();
    let after = anchored(stamp);
    let after_ops = resolve_ops(&[stamp], &[]).unwrap();
    let changed = changed_xz_regions(&before_ops, &after_ops);
    assert_eq!(changed.len(), 2);
    assert!(!after.sample([-48, 0]).inside);
    assert!(after.sample([-40, 0]).inside);
    assert!(before.sample([8, 0]).inside);
    for [x, _, z] in Box3i::new([-66, 0, -18], [18, 0, 18])
        .unwrap()
        .iter_canonical()
    {
        let refresh = changed
            .iter()
            .any(|&[x0, z0, x1, z1]| (x0..=x1).contains(&x) && (z0..=z1).contains(&z));
        let updated = if refresh { &after } else { &before }.sample([x, z]);
        assert_eq!(updated, after.sample([x, z]));
        assert_eq!(updated, before.sample([x + 48, z]));
    }
}
