use std::collections::HashSet;

use owf_world::PAGE_EDGE;
use owf_world::grid::{PAGE_VOLUME, SparseGrid, join, split};

const BOUNDARY_VALUES: [i32; 10] = [
    i32::MIN,
    i32::MIN + 1,
    -17,
    -16,
    -1,
    0,
    15,
    16,
    i32::MAX - 1,
    i32::MAX,
];

#[test]
fn split_and_join_match_acceptance_example() {
    let coord = [-1, 16, -17];
    let (page, index) = split(coord);
    assert_eq!(page, [-1, 1, -2]);
    assert_eq!(index, 255);
    assert_eq!(join(page, index), Some(coord));
}

#[test]
fn split_and_join_round_trip_axis_boundaries() {
    for value in BOUNDARY_VALUES {
        for axis in 0..3 {
            let mut coord = [0; 3];
            coord[axis] = value;

            let (page, index) = split(coord);
            assert!(
                usize::from(index) < PAGE_VOLUME,
                "index {index} out of range for {coord:?}"
            );
            assert_eq!(
                join(page, index),
                Some(coord),
                "round-trip failed for {coord:?}"
            );
        }
    }

    for corner in [
        [i32::MIN, i32::MIN, i32::MIN],
        [i32::MAX, i32::MAX, i32::MAX],
        [i32::MIN, 0, i32::MAX],
        [i32::MAX, -1, i32::MIN],
    ] {
        let (page, index) = split(corner);
        assert!(usize::from(index) < PAGE_VOLUME);
        assert_eq!(join(page, index), Some(corner));
    }
}

#[test]
fn all_page_positions_are_unique_and_round_trip() {
    for base_page in [[0, 0, 0], [-1, -2, -3]] {
        let base_x = base_page[0] * PAGE_EDGE;
        let base_y = base_page[1] * PAGE_EDGE;
        let base_z = base_page[2] * PAGE_EDGE;

        let mut seen = HashSet::with_capacity(PAGE_VOLUME);
        for ly in 0..PAGE_EDGE {
            for lz in 0..PAGE_EDGE {
                for lx in 0..PAGE_EDGE {
                    let coord = [base_x + lx, base_y + ly, base_z + lz];
                    let expected_index = (lx + 16 * lz + 256 * ly) as u16;

                    let (page, index) = split(coord);
                    assert_eq!(page, base_page);
                    assert_eq!(index, expected_index);
                    assert!(
                        seen.insert(index),
                        "duplicate index {index} in page {base_page:?}"
                    );
                    assert_eq!(join(page, index), Some(coord));
                }
            }
        }

        assert_eq!(seen.len(), PAGE_VOLUME);
    }
}

#[test]
fn join_rejects_out_of_range_indices() {
    assert_eq!(join([0, 0, 0], 4096), None);
    assert_eq!(join([0, 0, 0], u16::MAX), None);
    assert_eq!(join([-1, 1, -2], 4096), None);
}

#[test]
fn join_rejects_overflowing_page_coordinates() {
    const MIN_PAGE: i32 = i32::MIN / PAGE_EDGE;
    const MAX_PAGE: i32 = i32::MAX / PAGE_EDGE;

    // Valid edge pages succeed at their respective extreme local offsets.
    assert_eq!(join([MIN_PAGE, 0, 0], 0), Some([i32::MIN, 0, 0]));
    assert_eq!(join([0, MIN_PAGE, 0], 0), Some([0, i32::MIN, 0]));
    assert_eq!(join([0, 0, MIN_PAGE], 0), Some([0, 0, i32::MIN]));
    assert_eq!(
        join([MAX_PAGE, MAX_PAGE, MAX_PAGE], 4095),
        Some([i32::MAX, i32::MAX, i32::MAX])
    );

    // One page beyond either limit overflows on every axis regardless of index.
    for axis in 0..3 {
        let mut underflow_page = [0; 3];
        underflow_page[axis] = MIN_PAGE - 1;
        assert_eq!(join(underflow_page, 4095), None);

        let mut overflow_page = [0; 3];
        overflow_page[axis] = MAX_PAGE + 1;
        assert_eq!(join(overflow_page, 0), None);

        let mut min_page = [0; 3];
        min_page[axis] = i32::MIN;
        assert_eq!(join(min_page, 0), None);

        let mut max_page = [0; 3];
        max_page[axis] = i32::MAX;
        assert_eq!(join(max_page, 0), None);
    }
}

#[derive(Debug, PartialEq, Eq)]
struct NonCopyCell {
    id: String,
    tags: Vec<u32>,
}

#[test]
fn editor_snapshots_only_detach_written_pages_and_keep_negative_seams_independent() {
    let mut original = SparseGrid::snapshotting();
    original.insert([-1, 0, 0], 3);
    original.insert([16, 0, 0], 7);
    let mut trial = original.clone();
    let same = |a: &SparseGrid<i32>, b: &SparseGrid<i32>, page| {
        std::ptr::eq(a.slots(page).unwrap(), b.slots(page).unwrap())
    };
    assert!(same(&original, &trial, [-1, 0, 0]));
    trial.insert([-1, 0, 0], 4);
    assert!(!same(&original, &trial, [-1, 0, 0]));
    assert_eq!(original.get([-1, 0, 0]), Some(&3));
    assert_eq!(trial.remove([17, 0, 0]), None);
    assert!(same(&original, &trial, [1, 0, 0]));
    assert_eq!(original.remove([16, 0, 0]), Some(7));
    assert_eq!(trial.get([16, 0, 0]), Some(&7));
}

#[test]
fn sparse_grid_distinguishes_missing_from_explicit_air() {
    let mut grid: SparseGrid<u8> = SparseGrid::new();
    let coord = [-1, 16, -17];

    assert_eq!(grid.get(coord), None);
    assert_eq!(grid.insert(coord, 0), None);
    assert_eq!(grid.get(coord), Some(&0));
    assert_eq!(grid.get([-1, 16, -16]), None);

    assert_eq!(grid.remove(coord), Some(0));
    assert_eq!(grid.get(coord), None);
}

#[test]
fn sparse_grid_isolates_pages_and_supports_cross_page_boundaries() {
    let mut grid = SparseGrid::new();

    // Same local index (0) across distinct positive, negative, and extreme pages.
    let entries = [
        ([0, 0, 0], 1),
        ([16, 0, 0], 2),
        ([-16, 0, 0], 3),
        ([0, -16, 0], 4),
        ([0, 0, -16], 5),
        ([i32::MIN, i32::MIN, i32::MIN], 6),
        ([i32::MAX, i32::MAX, i32::MAX], 7),
        ([-1, 16, -17], 8),
        ([15, 31, -1], 9),
    ];

    for (coord, value) in entries {
        assert_eq!(grid.insert(coord, value), None);
    }

    for (coord, value) in entries {
        assert_eq!(grid.get(coord), Some(&value));
    }

    // Mutating one page does not affect the same local slot in another page.
    assert_eq!(grid.insert([16, 0, 0], 20), Some(2));
    assert_eq!(grid.get([0, 0, 0]), Some(&1));
    assert_eq!(grid.get([-16, 0, 0]), Some(&3));
    assert_eq!(grid.get([16, 0, 0]), Some(&20));

    // Removing one entry leaves all other entries intact.
    assert_eq!(grid.remove([-1, 16, -17]), Some(8));
    assert_eq!(grid.get([-1, 16, -17]), None);
    assert_eq!(grid.get([15, 31, -1]), Some(&9));
    assert_eq!(grid.get([i32::MIN, i32::MIN, i32::MIN]), Some(&6));
    assert_eq!(grid.get([i32::MAX, i32::MAX, i32::MAX]), Some(&7));
}

#[test]
fn sparse_grid_replace_remove_and_reinsert() {
    let mut grid = SparseGrid::new();
    let coord = [-17, 0, 15];

    assert_eq!(grid.insert(coord, 10), None);
    assert_eq!(grid.insert(coord, 20), Some(10));
    assert_eq!(grid.get(coord), Some(&20));

    assert_eq!(grid.remove(coord), Some(20));
    assert_eq!(grid.remove(coord), None);
    assert_eq!(grid.get(coord), None);

    // Re-inserting after the page was reclaimed behaves like a fresh grid.
    assert_eq!(grid.insert(coord, 30), None);
    assert_eq!(grid.get(coord), Some(&30));
}

#[test]
fn sparse_grid_supports_non_copy_non_default_values() {
    let mut grid: SparseGrid<NonCopyCell> = SparseGrid::new();
    let coord = [2, 6, 0];

    let stone_bricks = NonCopyCell {
        id: String::from("minecraft:stone_bricks"),
        tags: vec![1, 2],
    };
    let cobblestone = NonCopyCell {
        id: String::from("minecraft:cobblestone"),
        tags: vec![3],
    };

    assert_eq!(grid.insert(coord, stone_bricks), None);
    assert_eq!(
        grid.get(coord),
        Some(&NonCopyCell {
            id: String::from("minecraft:stone_bricks"),
            tags: vec![1, 2],
        })
    );

    let replaced = grid.insert(coord, cobblestone);
    assert_eq!(
        replaced,
        Some(NonCopyCell {
            id: String::from("minecraft:stone_bricks"),
            tags: vec![1, 2],
        })
    );

    let removed = grid.remove(coord);
    assert_eq!(
        removed,
        Some(NonCopyCell {
            id: String::from("minecraft:cobblestone"),
            tags: vec![3],
        })
    );
    assert_eq!(grid.get(coord), None);
}
