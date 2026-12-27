use owf_world::{
    terrain::{
        Surface,
        layers::{Blend, Falloff, LayerOp, SmoothBrush, Stroke, Trail, sample_ops, unchanged_ends},
    },
    tools::{Budget, ToolError},
};

fn trail(points: &[[f64; 2]]) -> LayerOp<'_> {
    let stamp = Stroke::new([0, 0], [0, 0], 1., 1., Falloff::Linear, Blend::Offset(2.)).unwrap();
    LayerOp::Trail(Trail::new(LayerOp::Stroke(stamp), points).unwrap())
}

#[test]
fn bends_have_no_diagonal_and_retracing_does_not_stack() {
    let path = trail(&[[-3., 0.], [3., 0.], [3., 5.], [3., 0.]]);
    let scope = path.dependencies(Budget::new(200, 12)).unwrap();
    assert_eq!(scope.len(), 12);
    assert!(!scope.contains(&[0, 2]));
    assert!(scope.contains(&[3, 5]));
    assert_eq!(unchanged_ends(&[path], &[path, path]), (1, 0));
    let result = sample_ops(
        [-4, -1],
        [9, 8],
        Budget::new(200, 100),
        &[path],
        |_| Surface::new(0, None).map(Some),
        || false,
    )
    .unwrap();
    for (at, c) in result.page_order() {
        assert_eq!(
            c.surface.unwrap().ground(),
            if scope.contains(&at) { 2 } else { 0 }
        );
    }
}

#[test]
fn smooth_trails_match_one_pass_and_stitch_across_negative_pages() {
    let brush = LayerOp::Smooth(
        SmoothBrush::new([-4., 0.], [4., 0.], 2., 1., Falloff::Smooth, 2, 1).unwrap(),
    );
    let path = LayerOp::Trail(Trail::new(brush, &[[-4., 0.], [4., 0.], [-4., 0.]]).unwrap());
    let dependencies = path.dependencies(Budget::new(4096, 512)).unwrap();
    assert!(dependencies.contains(&[0, 3]));
    assert!(!dependencies.contains(&[0, 4]));
    let sample = |op, x, width| {
        sample_ops(
            [x, -4],
            [width, 9],
            Budget::new(4096, 512),
            &[op],
            |[x, z]| Surface::new(if x == z { 9 } else { 0 }, None).map(Some),
            || false,
        )
        .unwrap()
    };
    let reference = sample(brush, -8, 16);
    for start in [-8, 0] {
        for (at, c) in sample(path, start, 8).page_order() {
            assert_eq!(Some(c), reference.get(at));
        }
    }
}

#[test]
fn reject_overflow_clamped_work_and_cancel_before_output() {
    let path = trail(&[[1., 2.], [20., 3.]]);
    assert!(path.dependencies(Budget::new(10, 10)).is_err());
    assert!(path.dependencies(Budget::new(256, 2)).is_err());
    let brush = LayerOp::Stroke(
        Stroke::new([0, 0], [0, 0], 3., 1., Falloff::Smooth, Blend::Offset(1.)).unwrap(),
    );
    for samples in [
        vec![],
        vec![[f64::NAN, 0.]],
        vec![[60_000_001., 0.]],
        vec![[0.; 2]; 4097],
    ] {
        assert!(Trail::new(brush, &samples).is_err());
    }
    assert!(matches!(
        sample_ops(
            [0, 0],
            [8, 8],
            Budget::new(256, 128),
            &[path],
            |_| Surface::new(0, None).map(Some),
            || true
        ),
        Err(ToolError::Cancelled { .. })
    ));
}
