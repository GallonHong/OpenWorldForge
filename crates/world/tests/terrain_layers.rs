use owf_world::{
    terrain::{
        Surface,
        layers::{
            self, Blend, Falloff, LayerNode, LayerOp, SmoothBrush, Stroke, StrokeSpace,
            TerrainObject, affected_xz_bounds, resolve_ops, sample_ops,
        },
        river_valley,
    },
    tools::{Budget, ToolError},
};
use std::collections::BTreeMap;
const B: Budget = Budget::new(16384, 4096);
fn stamp(mode: Blend, weight: f64) -> Stroke {
    Stroke::new([0, 0], [0, 0], 4.0, weight, Falloff::Linear, mode).unwrap()
}

#[test]
fn directional_targets_and_quarter_blocks_round_only_once() {
    let center = |mode| layers::height(100, [0, 0], &[stamp(mode, 0.5)]).unwrap();
    assert_eq!(center(Blend::RaiseTo(80.)), 100.);
    assert_eq!(center(Blend::LowerTo(80.)), 90.);
    assert_eq!(center(Blend::Set(120.)), 110.);
    let increments = [stamp(Blend::Offset(0.25), 1.); 4];
    let tile = layers::sample(
        [0, 0],
        [1, 1],
        B,
        &increments,
        |_| Surface::new(100, None).map(Some),
        || false,
    )
    .unwrap();
    assert_eq!(tile.cells()[0].surface.unwrap().ground(), 101);
    assert_eq!(layers::height(100, [2, 0], &increments).unwrap(), 100.5);
    assert_eq!(layers::height(100, [4, 0], &increments).unwrap(), 100.);
    let set = stamp(Blend::Set(77.), 1.);
    let add = stamp(Blend::Offset(4.), 1.);
    assert_eq!(layers::height(100, [0, 0], &[set, add]).unwrap(), 81.);
    assert_eq!(layers::height(100, [0, 0], &[add, set]).unwrap(), 77.);
}

#[test]
fn ridge_across_negative_pages_stitches_with_identical_water_and_slope() {
    let strokes = [
        Stroke::new(
            [-24, -4],
            [20, 3],
            4.5,
            0.8,
            Falloff::Smooth,
            Blend::RaiseTo(82.),
        )
        .unwrap(),
        stamp(Blend::LowerTo(60.), 0.35),
    ];
    let tile = |x, w| {
        layers::sample(
            [x, -8],
            [w, 17],
            B,
            &strokes,
            |at| Ok(Some(river_valley(1898, at))),
            || false,
        )
        .unwrap()
    };
    let whole = tile(-20, 40);
    let mut cells = BTreeMap::new();
    for (start, width) in [(16, 4), (0, 16), (-16, 16), (-20, 4)] {
        for (at, cell) in tile(start, width).page_order() {
            assert!(cells.insert(at, *cell).is_none());
        }
    }
    assert_eq!(cells.len(), 40 * 17);
    for (at, c) in whole.page_order() {
        assert_eq!(cells[&at], *c);
    }
    assert!(
        whole.get([-16, -3]).unwrap().surface.unwrap().ground()
            > river_valley(1898, [-16, -3]).ground()
    );
}

#[test]
fn smooth_filter_stitches_across_negative_pages_and_respects_unknowns() {
    let ops = [
        LayerOp::Stroke(
            Stroke::new(
                [-18, -2],
                [18, 2],
                5.0,
                0.9,
                Falloff::Smooth,
                Blend::RaiseTo(84.),
            )
            .unwrap(),
        ),
        LayerOp::Smooth(
            SmoothBrush::new([-20.0, -4.0], [20.0, 4.0], 7.0, 0.75, Falloff::Linear, 2, 2).unwrap(),
        ),
    ];
    let tile = |x, w| {
        sample_ops(
            [x, -8],
            [w, 17],
            B,
            &ops,
            |at| Ok(Some(river_valley(1898, at))),
            || false,
        )
        .unwrap()
    };
    let whole = tile(-20, 40);
    let mut stitched = BTreeMap::new();
    for (start, width) in [(16, 4), (0, 16), (-16, 16), (-20, 4)] {
        for (at, cell) in tile(start, width).page_order() {
            assert!(stitched.insert(at, *cell).is_none());
        }
    }
    assert_eq!(stitched.len(), 40 * 17);
    for (at, cell) in whole.page_order() {
        assert_eq!(stitched[&at], *cell);
    }

    // Smoothing skips unknown columns rather than inventing height 0.
    let unknown_tile = sample_ops(
        [0, 0],
        [3, 1],
        B,
        &[LayerOp::Smooth(
            SmoothBrush::new([0.0, 0.0], [2.0, 0.0], 4.0, 1.0, Falloff::Linear, 1, 1).unwrap(),
        )],
        |[x, _]| {
            if x == 1 {
                Ok(None)
            } else {
                Surface::new(70, None).map(Some)
            }
        },
        || false,
    )
    .unwrap();
    assert_eq!(
        unknown_tile.get([0, 0]).unwrap().surface.unwrap().ground(),
        70
    );
    assert_eq!(unknown_tile.get([1, 0]).unwrap().surface, None);
    assert_eq!(
        unknown_tile.get([2, 0]).unwrap().surface.unwrap().ground(),
        70
    );
}

#[test]
fn moving_ridge_west_32_moves_object_strokes_and_keeps_world_strokes_fixed() {
    let ridge = TerrainObject {
        id: 1,
        stroke: Stroke::new(
            [12, -2],
            [18, 4],
            4.0,
            1.0,
            Falloff::Smooth,
            Blend::RaiseTo(82.),
        )
        .unwrap(),
        enabled: true,
    };
    let object_stroke = LayerNode {
        op: LayerOp::Stroke(
            Stroke::new(
                [0, 0],
                [0, 0],
                2.5,
                1.0,
                Falloff::Linear,
                Blend::Offset(3.0),
            )
            .unwrap(),
        ),
        space: StrokeSpace::Object(1),
        enabled: true,
    };
    let world_stroke = LayerNode {
        op: LayerOp::Stroke(
            Stroke::new(
                [-12, 0],
                [-12, 0],
                2.5,
                1.0,
                Falloff::Linear,
                Blend::Set(66.0),
            )
            .unwrap(),
        ),
        space: StrokeSpace::World,
        enabled: true,
    };
    let disabled_stroke = LayerNode {
        op: LayerOp::Stroke(
            Stroke::new(
                [-12, 0],
                [-12, 0],
                3.0,
                1.0,
                Falloff::Linear,
                Blend::Set(120.0),
            )
            .unwrap(),
        ),
        space: StrokeSpace::World,
        enabled: false,
    };
    let layers = [object_stroke, world_stroke, disabled_stroke];

    let before_ops = resolve_ops(&[ridge], &layers).unwrap();
    let mut moved = ridge;
    moved.translate([-32.0, 0.0]).unwrap();
    let after_ops = resolve_ops(&[moved], &layers).unwrap();

    // Affected bounds span both old east position (+12..+18) and new west position (-20..-14).
    let bounds = affected_xz_bounds(&before_ops, &after_ops).unwrap();
    assert!(bounds[0] <= -24 && bounds[2] >= 22);

    // At old ridge anchor [12, -2]: after moving west, base river_valley ground is restored cleanly.
    let old_anchor_h =
        layers::eval_ops_at([12, -2], &after_ops, |at| Ok(Some(river_valley(1898, at))))
            .unwrap()
            .unwrap();
    assert_eq!(
        old_anchor_h.round() as i32,
        river_valley(1898, [12, -2]).ground()
    );

    // At new ridge anchor [-20, -2]: both ridge (+82) and object-bound +3 offset apply -> ~85.
    let new_anchor_h =
        layers::eval_ops_at([-20, -2], &after_ops, |at| Ok(Some(river_valley(1898, at))))
            .unwrap()
            .unwrap();
    assert_eq!(new_anchor_h.round() as i32, 85);

    // World-space stroke at [-12, 0] stays fixed at 66 (disabled 120 stroke ignored).
    let world_h = layers::eval_ops_at([-12, 0], &after_ops, |at| Ok(Some(river_valley(1898, at))))
        .unwrap()
        .unwrap();
    assert_eq!(world_h.round() as i32, 66);
}

#[test]
fn unknown_stays_unknown_and_water_is_resolved_after_all_layers() {
    let lift = stamp(Blend::Offset(10.), 1.);
    let lower = stamp(Blend::Offset(-10.), 1.);
    let sample = |strokes: &[Stroke]| {
        layers::sample(
            [0, 0],
            [2, 1],
            B,
            strokes,
            |[x, _]| {
                if x == 1 {
                    Ok(None)
                } else {
                    Surface::new(59, Some(62)).map(Some)
                }
            },
            || false,
        )
        .unwrap()
    };
    let tile = sample(&[lift, lower]);
    assert_eq!(
        tile.get([0, 0]).unwrap().surface,
        Some(Surface::new(59, Some(62)).unwrap())
    );
    assert_eq!(tile.get([0, 0]).unwrap().max_step, None);
    assert_eq!(tile.get([1, 0]).unwrap().surface, None);
    assert_eq!(
        sample(&[lift])
            .get([0, 0])
            .unwrap()
            .surface
            .unwrap()
            .water(),
        None
    );
    let dry = layers::sample(
        [0, 0],
        [1, 1],
        B,
        &[lower],
        |_| Surface::new(63, None).map(Some),
        || false,
    )
    .unwrap();
    assert_eq!(dry.cells()[0].surface.unwrap().water(), None);
}

#[test]
fn invalid_parameters_overflow_budget_and_cancellation_never_publish_a_tile() {
    for (radius, strength, target) in [
        (0., 1., 0.),
        (-1., 1., 0.),
        (f64::NAN, 1., 0.),
        (1., 1.1, 0.),
        (1., 0.5, f64::INFINITY),
    ] {
        assert!(
            Stroke::new(
                [0, 0],
                [0, 0],
                radius,
                strength,
                Falloff::Smooth,
                Blend::Set(target)
            )
            .is_err()
        );
    }
    let high = [stamp(Blend::Offset(1.), 1.)];
    assert!(
        layers::sample(
            [0, 0],
            [1, 1],
            B,
            &high,
            |_| Surface::new(i32::MAX, None).map(Some),
            || false
        )
        .is_err()
    );
    assert!(
        layers::sample(
            [0, 0],
            [1, 1],
            Budget::new(8, 1),
            &high,
            |_| panic!("budget checked before sampling"),
            || false
        )
        .is_err()
    );
    let mut n = 0;
    let result = layers::sample(
        [0, 0],
        [12, 8],
        B,
        &high,
        |at| Ok(Some(river_valley(1898, at))),
        || {
            n += 1;
            n > 9
        },
    );
    assert!(matches!(result, Err(ToolError::Cancelled { .. })));
}
