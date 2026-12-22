use std::cmp::Ordering;
use std::collections::BTreeSet;

use owf_world::tools::{
    Axis, Box3i, Budget, Selection, ShapeMode, ToolError, compare_coords, cylinder, ellipsoid,
    line, sphere,
};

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

#[test]
fn selection_boolean_ops_dedup_and_page_reclaim() {
    let budget = Budget::new(10_000, 10_000);
    let a = Selection::from_box(Box3i::new([-2, 0, -2], [1, 1, 1]).unwrap(), budget).unwrap();
    let b = Selection::from_box(Box3i::new([0, 0, 0], [3, 1, 3]).unwrap(), budget).unwrap();

    let u = a.union(&b, 10_000).unwrap();
    let i = a.intersection(&b);
    let d = a.difference(&b);
    let sym = a.symmetric_difference(&b, 10_000).unwrap();

    assert_eq!(i.len(), 8); // [0..=1, 0..=1, 0..=1]
    assert_eq!(u.len(), a.len() + b.len() - i.len());
    assert_eq!(d.len(), a.len() - i.len());
    assert_eq!(sym.len(), u.len() - i.len());
    assert_eq!(sym, u.difference(&i));

    // Duplicate coordinates deduplicate and removing last cell reclaims page.
    let mut s =
        Selection::from_coords([[-17, 0, -1], [-17, 0, -1], [100, 50, -100]], budget).unwrap();
    assert_eq!(s.len(), 2);
    assert_eq!(s.page_count(), 2);
    assert!(s.remove([-17, 0, -1]));
    assert_eq!(s.page_count(), 1);
    assert!(s.remove([100, 50, -100]));
    assert_eq!(s.page_count(), 0);
    assert!(s.is_empty());
    assert_eq!(s.bounds(), None);

    // Output budget enforced.
    assert!(matches!(
        a.union(&b, 10),
        Err(ToolError::OutputBudgetExceeded { limit: 10, .. })
    ));
}

#[test]
fn selection_shells_walls_and_outline_handle_edge_cases() {
    let budget = Budget::new(100_000, 100_000);
    let cube = Box3i::new([-2, 0, -2], [2, 4, 2]).unwrap(); // 5x5x5 = 125

    assert!(Selection::box_shell(cube, 0, budget).unwrap().is_empty());
    let shell1 = Selection::box_shell(cube, 1, budget).unwrap();
    assert_eq!(shell1.len(), 125 - 27);
    assert!(!shell1.contains([0, 2, 0]));
    assert!(shell1.contains([-2, 0, -2]));

    // Thickness > half-width fills the entire box.
    assert_eq!(
        Selection::box_shell(cube, 3, budget).unwrap().len(),
        cube.volume() as usize
    );

    // Walls leave top and bottom centers open.
    let walls = Selection::box_walls(cube, 1, budget).unwrap();
    assert_eq!(walls.len(), 125 - 3 * 3 * 5);
    assert!(!walls.contains([0, 0, 0]));
    assert!(!walls.contains([0, 4, 0]));
    assert!(walls.contains([2, 2, 0]));

    // Outline keeps only the 12 wireframe edges: 125 - (3*3*3 + 6*3*3*1) = 44.
    let outline = Selection::box_outline(cube, 1, budget).unwrap();
    assert_eq!(outline.len(), 44);
    assert!(outline.contains([-2, 0, -2]));
    assert!(!outline.contains([0, 0, 0]));

    // Size 1 box returns single voxel for thickness >= 1.
    let single = Box3i::single([-1, 16, -17]);
    assert_eq!(Selection::box_shell(single, 1, budget).unwrap().len(), 1);
    assert_eq!(Selection::box_walls(single, 1, budget).unwrap().len(), 1);
    assert_eq!(Selection::box_outline(single, 1, budget).unwrap().len(), 1);
}

#[test]
fn shapes_line_sphere_ellipsoid_and_cylinder_satisfy_invariants() {
    let budget = Budget::new(200_000, 200_000);

    // Line: exact endpoints, reverse consistency, 26-connectivity across negative pages.
    let a = [-18, -3, 14];
    let b = [17, 9, -2];
    let l1 = line(a, b, budget).unwrap();
    let l2 = line(b, a, budget).unwrap();
    assert_eq!(l1, l2);
    assert!(l1.contains(a) && l1.contains(b));

    let single_line = line([0, 0, 0], [0, 0, 0], budget).unwrap();
    assert_eq!(single_line.len(), 1);

    // Extreme line rejected immediately by budget check.
    assert!(matches!(
        line([i32::MIN, 0, 0], [i32::MAX, 0, 0], budget),
        Err(ToolError::ScanBudgetExceeded { .. })
    ));

    // Sphere: degenerate radius 0, rotational symmetry, solid vs hollow.
    assert_eq!(
        sphere([-1, 16, -17], 0, ShapeMode::Solid, budget)
            .unwrap()
            .len(),
        1
    );
    let s_solid = sphere([0, 0, 0], 4, ShapeMode::Solid, budget).unwrap();
    let s_hollow = sphere([0, 0, 0], 4, ShapeMode::Hollow, budget).unwrap();
    assert!(s_hollow.len() < s_solid.len());
    assert!(!s_hollow.contains([0, 0, 0]));
    assert!(s_hollow.contains([4, 0, 0]) && s_hollow.contains([-4, 0, 0]));
    assert!(s_hollow.contains([0, 4, 0]) && s_hollow.contains([0, -4, 0]));
    assert!(s_hollow.contains([0, 0, 4]) && s_hollow.contains([0, 0, -4]));

    // Ellipsoid degenerate on Y axis reduces to 2D disk in XZ plane.
    let disk = ellipsoid([0, 5, 0], [3, 0, 3], ShapeMode::Solid, budget).unwrap();
    assert!(disk.iter().all(|c| c[1] == 5));
    assert!(disk.contains([3, 5, 0]) && disk.contains([0, 5, -3]));

    // Cylinder: height 0 -> empty, radius 0 -> 1-wide column, composable with Selection boolean ops.
    assert!(
        cylinder([0, 0, 0], Axis::Y, 3, 0, ShapeMode::Solid, budget)
            .unwrap()
            .is_empty()
    );
    let col = cylinder([-1, 0, -1], Axis::Y, 0, 5, ShapeMode::Solid, budget).unwrap();
    assert_eq!(col.len(), 5);

    let cyl = cylinder([0, 0, 0], Axis::Z, 3, 4, ShapeMode::Solid, budget).unwrap();
    let carved = s_solid.difference(&cyl);
    assert_eq!(
        carved.len(),
        s_solid.len() - s_solid.intersection(&cyl).len()
    );
}
