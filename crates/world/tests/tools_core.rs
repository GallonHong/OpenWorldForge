use std::cmp::Ordering;
use std::collections::BTreeSet;

use owf_world::tools::{Box3i, ToolError, compare_coords};

const BOUNDARY_AXES: [i32; 8] = [i32::MIN, -17, -16, -1, 0, 15, 16, i32::MAX];

#[test]
fn box3i_distinguishes_inverted_from_disjoint_intersection() {
    assert_eq!(
        Box3i::new([5, 0, 0], [4, 0, 0]),
        Err(ToolError::InvertedBounds {
            min: [5, 0, 0],
            max: [4, 0, 0],
        })
    );

    let normalized = Box3i::from_corners([5, -2, 10], [-1, 3, -4]);
    assert_eq!(normalized.min(), [-1, -2, -4]);
    assert_eq!(normalized.max(), [5, 3, 10]);

    let a = Box3i::new([-17, -16, -1], [-1, 0, 15]).unwrap();
    let b = Box3i::new([0, 0, 0], [16, 16, 16]).unwrap();
    assert!(!a.intersects(b));
    assert_eq!(a.intersection(b), None);

    let c = Box3i::new([-1, -1, -1], [1, 1, 1]).unwrap();
    assert!(a.intersects(c));
    assert_eq!(
        a.intersection(c),
        Some(Box3i::new([-1, -1, -1], [-1, 0, 1]).unwrap())
    );
    assert_eq!(
        a.union(b),
        Box3i::new([-17, -16, -1], [16, 16, 16]).unwrap()
    );
}

#[test]
fn box3i_handles_extreme_i32_bounds_volume_and_budget_precheck() {
    let full = Box3i::new(
        [i32::MIN, i32::MIN, i32::MIN],
        [i32::MAX, i32::MAX, i32::MAX],
    )
    .unwrap();
    let edge = (u32::MAX as u64) + 1;
    assert_eq!(full.size(), [edge, edge, edge]);
    assert_eq!(
        full.volume(),
        (edge as u128) * (edge as u128) * (edge as u128)
    );
    assert!(matches!(
        full.check_scan_budget(1_000_000),
        Err(ToolError::ScanBudgetExceeded {
            limit: 1_000_000,
            ..
        })
    ));

    // Overflow checks on translate and expand.
    let top = Box3i::single([i32::MAX, 0, 0]);
    assert!(matches!(
        top.translate([1, 0, 0]),
        Err(ToolError::CoordinateOverflow { .. })
    ));
    assert!(matches!(
        top.expand([1, 0, 0]),
        Err(ToolError::CoordinateOverflow { .. })
    ));

    let bottom = Box3i::single([i32::MIN, 0, 0]);
    assert!(matches!(
        bottom.translate([-1, 0, 0]),
        Err(ToolError::CoordinateOverflow { .. })
    ));
    assert!(matches!(
        bottom.expand([1, 0, 0]),
        Err(ToolError::CoordinateOverflow { .. })
    ));

    // Shrink collapses cleanly to Ok(None).
    let small = Box3i::new([0, 0, 0], [2, 2, 2]).unwrap();
    assert_eq!(small.shrink([1, 1, 1]), Ok(Some(Box3i::single([1, 1, 1]))));
    assert_eq!(small.shrink([2, 0, 0]), Ok(None));
    assert!(matches!(
        small.shrink([-1, 0, 0]),
        Err(ToolError::InvalidParameter { .. })
    ));
}

#[test]
fn box3i_canonical_iteration_matches_page_boundaries_without_duplicates_or_gaps() {
    for &axis_val in &BOUNDARY_AXES {
        let b = Box3i::single([axis_val, axis_val, axis_val]);
        let coords: Vec<_> = b.iter_canonical().collect();
        assert_eq!(coords, vec![[axis_val, axis_val, axis_val]]);
    }

    let bounds = Box3i::new([-17, -1, 14], [-15, 1, 17]).unwrap();
    let coords: Vec<_> = bounds.iter_canonical().collect();
    assert_eq!(coords.len() as u128, bounds.volume());

    let unique: BTreeSet<_> = coords.iter().copied().collect();
    assert_eq!(unique.len(), coords.len());

    // Strictly ascending in canonical page-then-local order.
    for pair in coords.windows(2) {
        assert_eq!(compare_coords(pair[0], pair[1]), Ordering::Less);
    }

    // Page slices cover exact same volume and never duplicate pages.
    let slices: Vec<_> = bounds.page_slices().collect();
    let slice_pages: BTreeSet<_> = slices.iter().map(|s| s.page).collect();
    assert_eq!(slice_pages.len(), slices.len());
    let slice_volume: u128 = slices.iter().map(|s| s.bounds.volume()).sum();
    assert_eq!(slice_volume, bounds.volume());
}
