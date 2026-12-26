use owf_world::{
    grid::split,
    selection_set::{Area, Mode::*, resolve},
    tools::{Box3i, Budget, ToolError},
};

fn area(mode: owf_world::selection_set::Mode, a: [i32; 3], b: [i32; 3], filter: bool) -> Area {
    Area {
        bounds: Box3i::from_corners(a, b),
        mode,
        non_air_only: filter,
    }
}
const LIMIT: Budget = Budget::new(262_144, 65_536);

#[test]
fn stone_gate_negative_pages_reverse_duplicates_and_hole() {
    let add = area(Add, [4, 70, 0], [3, 70, 0], true);
    let recipe = [
        area(Replace, [2, 71, 0], [-4, 70, 0], true),
        add,
        add,
        area(Subtract, [0, 70, 0], [0, 70, 0], false),
    ];
    for (i, expected) in [12, 14, 14, 13].into_iter().enumerate() {
        let got = resolve(
            &recipe[..=i],
            LIMIT,
            |[x, y, _]| Some(y == 70 || (-2..=2).contains(&x)),
            || false,
        )
        .unwrap();
        assert_eq!(got.cells.len(), expected);
        assert_eq!(got.non_air, got.cells);
        assert_eq!(got.cells.page_count(), 2);
        assert_eq!(got.cells.contains([0, 70, 0]), i != 3);
        let keys: Vec<_> = got.cells.iter().map(split).collect();
        assert!(keys.windows(2).all(|w| w[0] < w[1]));
    }
}
#[test]
fn explicit_air_holes_and_sparse_extremes_are_distinct() {
    let mut ops = vec![
        area(Replace, [-1, 1, 0], [1, 1, 0], false),
        area(Subtract, [0, 1, 0], [0, 1, 0], false),
    ];
    for x in [i32::MIN, i32::MAX] {
        ops.push(area(Add, [x, 1, 0], [x, 1, 0], false));
    }
    let got = resolve(
        &ops,
        Budget::new(6, 4),
        |[x, _, _]| (x != 0).then_some(x > 0),
        || false,
    )
    .unwrap();
    assert_eq!((got.cells.len(), got.non_air.len(), got.scanned), (4, 2, 6));
    assert!(got.cells.contains([-1, 1, 0]) && !got.cells.contains([0, 1, 0]));
    ops.push(area(Replace, [3, 1, 0], [3, 1, 0], false));
    assert_eq!(
        resolve(&ops, LIMIT, |_| Some(true), || false)
            .unwrap()
            .cells
            .len(),
        1
    );
}
#[test]
fn no_partial_result_on_bad_input_unknown_cancel_or_budget() {
    let a = area(Add, [0; 3], [2, 0, 0], false);
    let huge = area(Add, [i32::MIN; 3], [i32::MAX; 3], false);
    for cases in [vec![], vec![a; 65]] {
        assert!(resolve(&cases, LIMIT, |_| Some(true), || false).is_err());
    }
    assert!(matches!(
        resolve(&[huge], LIMIT, |_| panic!(), || false),
        Err(ToolError::ScanBudgetExceeded { .. })
    ));
    assert!(matches!(
        resolve(&[a, a], Budget::new(5, 3), |_| Some(true), || false),
        Err(ToolError::ScanBudgetExceeded { .. })
    ));
    assert!(matches!(
        resolve(&[a], Budget::new(3, 2), |_| Some(true), || false),
        Err(ToolError::OutputBudgetExceeded { .. })
    ));
    assert!(matches!(
        resolve(&[a], LIMIT, |_| None, || false),
        Err(ToolError::UnknownBlock { at: [0, 0, 0] })
    ));
    let remaining = std::cell::Cell::new(2i32);
    let cancel = || {
        remaining.set(remaining.get() - 1);
        remaining.get() < 0
    };
    assert!(matches!(
        resolve(&[a], LIMIT, |_| Some(true), cancel),
        Err(ToolError::Cancelled { scanned: 2 })
    ));
}
