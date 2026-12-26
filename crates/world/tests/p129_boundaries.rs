use owf_world::{
    boundaries::{A, B, Point, UNDECIDED, partition},
    tools::{Budget, ToolError},
};

fn street() -> Vec<Point> {
    let mut cells = vec![];
    for y in 70..=74 {
        for z in 0..=4 {
            for x in -5..=4 {
                if x == 0 {
                    if (1..=3).contains(&z) && y < 74 {
                        cells.push([x, y, z]);
                    }
                    continue;
                }
                if x == 4 && (1..=3).contains(&z) && (y == 71 || y == 72 && z <= 2) {
                    continue;
                }
                if y == 70
                    || y == 74
                    || z == 0
                    || z == 4
                    || matches!(x, -5 | -1 | 1 | 4)
                    || (x == -4 && z == 2 && matches!(y, 71 | 72))
                {
                    cells.push([x, y, z]);
                }
            }
        }
    }
    cells.extend((-1..=1).map(|x| [x, 75, 2]));
    cells
}
#[test]
fn shared_cells_and_overhang_are_not_fixed_by_a_vertical_slice() {
    let mut cells = street();
    let budget = Budget::new(768, 192);
    let seeds = [[-4, 70, 2], [4, 70, 2]];
    let result = partition(&cells, seeds, budget, || false).unwrap();
    assert_eq!(result.owners.len(), 192);
    assert_eq!(result.owners[&[0, 70, 2]], UNDECIDED);
    assert!(!result.edges.is_empty());
    cells.reverse();
    assert_eq!(partition(&cells, seeds, budget, || false).unwrap(), result);
    let reversed = partition(&cells, [seeds[1], seeds[0]], budget, || false).unwrap();
    for (p, value) in &result.owners {
        assert_eq!(
            reversed.owners[p],
            match *value {
                A => B,
                B => A,
                _ => UNDECIDED,
            }
        );
    }
    assert!(!result.owners.contains_key(&[0, 69, 2]));
    // These explicit review operations are never provided to the partitioner.
    let mut reviewed = result.owners.clone();
    for (&[x, y, _], mask) in &mut reviewed {
        if y == 75 {
            *mask = B
        } else if x == 0 {
            *mask = A | B
        }
    }
    let count = |side| reviewed.values().filter(|&&mask| mask & side != 0).count();
    assert_eq!((count(A), count(B)), (112, 92));
    assert_eq!(reviewed.values().filter(|&&mask| mask == 3).count(), 12);
    assert_eq!(reviewed[&[-1, 75, 2]], B);
}
#[test]
fn unrelated_islands_require_review_and_work_is_bounded() {
    let ps = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [4, 0, 0], [9, 0, 0]];
    let normal = Budget::new(20, 5);
    let seeds = [ps[0], ps[3]];
    let labels = partition(&ps, seeds, normal, || false).unwrap();
    assert_eq!(labels.owners[&ps[2]], A);
    assert_eq!(labels.owners[&ps[4]], UNDECIDED);
    assert!(partition(&ps, [ps[0]; 2], normal, || false).is_err());
    assert!(partition(&ps, seeds, Budget::new(1, 5), || false).is_err());
    assert!(partition(&ps, seeds, Budget::new(30, 2), || false).is_err());
    assert!(matches!(
        partition(&ps, seeds, normal, || true),
        Err(ToolError::Cancelled { .. })
    ));
}
