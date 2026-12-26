use owf_world::{
    block::BlockState,
    terrain::sweep::{Curve, Operation, Sample, Sweep, preview},
    tools::{Budget, IntentBatch, ToolError, compare_coords},
};
use std::{cell::Cell, collections::BTreeMap};

type Point = [i32; 3];
const LIMIT: Budget = Budget::new(1_000_000, 65_536);

fn tunnel(y: i32, z: i32) -> Sweep {
    Sweep {
        points: vec![[-2, y, z], [2, y, z]],
        radius: 1,
        curve: Curve::Linear,
        operation: Operation::Cut { clearance: 3 },
    }
}

fn base([x, y, z]: Point) -> BlockState {
    if y > 20 {
        BlockState::air()
    } else if x == 0 && z == 0 {
        BlockState::with_properties("minecraft:oak_log", [("axis", "x")]).unwrap()
    } else {
        BlockState::new("minecraft:stone").unwrap()
    }
}

fn sample(at: Point) -> Sample {
    let base = base(at);
    Sample {
        current: base.clone(),
        base,
        protected: false,
    }
}

fn create(s: &Sweep) -> IntentBatch {
    preview(None, Some(s), LIMIT, |at| Ok(Some(sample(at))), || false).unwrap()
}

fn changes(batch: IntentBatch) -> BTreeMap<Point, BlockState> {
    batch
        .into_iter()
        .map(|intent| (intent.at, intent.state))
        .collect()
}

fn live(at: Point, edited: &BTreeMap<Point, BlockState>) -> Sample {
    let mut s = sample(at);
    if let Some(value) = edited.get(&at) {
        s.current = value.clone();
    }
    s
}

#[test]
fn straight_cut_preserves_mountain_top_and_removes_only_the_local_volume() {
    let path = tunnel(0, 0);
    let mut reads = 0;
    let batch = preview(
        None,
        Some(&path),
        LIMIT,
        |at| {
            reads += 1;
            assert!((-1..=1).contains(&at[1]));
            Ok(Some(sample(at)))
        },
        || false,
    )
    .unwrap();
    // Five cross-sections of five voxels and one rounded cap at each end.
    assert_eq!(reads, 27);
    assert_eq!(batch.len(), 27);
    assert!(batch.stats.touched_pages >= 4);
    assert!(
        batch
            .intents
            .windows(2)
            .all(|w| compare_coords(w[0].at, w[1].at).is_lt())
    );
    let cut = changes(batch);
    for y in -1..=1 {
        assert!(cut[&[0, y, 0]].is_air());
    }
    for y in 2..=20 {
        assert_eq!(live([0, y, 0], &cut).current, base([0, y, 0]));
    }
}

#[test]
fn moving_and_removing_restore_exact_states_and_do_not_overwrite_later_edits() {
    let old = tunnel(0, 0);
    let new = tunnel(0, 2);
    let cut = changes(create(&old));
    let batch = preview(
        Some(&old),
        Some(&new),
        LIMIT,
        |p| Ok(Some(live(p, &cut))),
        || false,
    )
    .unwrap();
    let delta = changes(batch);
    assert_eq!(delta[&[0, 0, 0]], base([0, 0, 0]));
    assert!(!delta.contains_key(&[0, 0, 1])); // shared air remains open
    assert!(delta[&[0, 0, 2]].is_air());
    let mut moved = cut.clone();
    moved.extend(delta);
    moved.retain(|p, s| *s != base(*p));
    assert_eq!(moved, changes(create(&new)));
    let undo = preview(
        Some(&new),
        None,
        LIMIT,
        |p| Ok(Some(live(p, &moved))),
        || false,
    )
    .unwrap();
    assert_eq!(undo.len(), moved.len());
    assert!(undo.iter().all(|intent| intent.state == base(intent.at)));
    let later_edit = preview(
        Some(&old),
        Some(&new),
        LIMIT,
        |p| {
            let mut voxel = live(p, &cut);
            if p == [0, 0, 0] {
                voxel.current = BlockState::new("minecraft:gold_block").unwrap();
            }
            Ok(Some(voxel))
        },
        || false,
    );
    assert_eq!(
        later_edit,
        Err(ToolError::ConflictingIntent { at: [0, 0, 0] })
    );
}

#[test]
fn smooth_three_dimensional_path_is_reversible_and_translation_invariant_across_pages() {
    let mut path = Sweep {
        points: vec![[-22, -6, -19], [-14, 7, -5], [9, 3, 16], [29, -3, 17]],
        radius: 2,
        curve: Curve::Smooth,
        operation: Operation::Cut { clearance: 4 },
    };
    let first = create(&path);
    let mut angular = path.clone();
    angular.curve = Curve::Linear;
    assert_ne!(first.intents, create(&angular).intents);
    for p in &path.points {
        assert!(first.iter().any(|intent| &intent.at == p));
    }
    path.points.reverse();
    assert_eq!(first, create(&path));
    for [x, _, z] in &mut path.points {
        *x += 45;
        *z -= 21;
    }
    let mut translated = changes(create(&path));
    for i in &first.intents {
        let [x, y, z] = i.at;
        assert_eq!(
            translated.remove(&[x + 45, y, z - 21]),
            Some(BlockState::air())
        );
    }
    assert!(translated.is_empty());
}

#[test]
fn fill_bridges_only_known_air_and_can_be_removed() {
    let mut path = tunnel(20, 0);
    let block = BlockState::new("minecraft:andesite").unwrap();
    path.operation = Operation::Fill(block.clone());
    let batch = create(&path);
    assert_eq!(batch.len(), 5);
    assert_eq!(batch.stats.unchanged, 22);
    assert!(batch.iter().all(|i| i.at[1] == 21 && i.state == block));
    let placed = changes(batch);
    let removed = preview(
        Some(&path),
        None,
        LIMIT,
        |p| Ok(Some(live(p, &placed))),
        || false,
    )
    .unwrap();
    assert_eq!(removed.len(), 5);
    assert!(removed.iter().all(|i| i.state.is_air()));
}

#[test]
fn clearance_is_checked_after_restoring_any_previous_volume_and_is_not_overcut() {
    let old = tunnel(2, 0);
    let cut = changes(create(&old));
    let mut new = tunnel(0, 0);
    new.operation = Operation::Cut { clearance: 4 };
    let refused = preview(
        Some(&old),
        Some(&new),
        LIMIT,
        |p| Ok(Some(live(p, &cut))),
        || false,
    );
    assert!(
        matches!(refused, Err(ToolError::InvalidParameter { message }) if message.contains("净空"))
    );
    let open = preview(
        None,
        Some(&new),
        LIMIT,
        |p| {
            let mut v = sample(p);
            if p[1] == 2 {
                v.base = BlockState::air();
                v.current = BlockState::air();
            }
            Ok(Some(v))
        },
        || false,
    )
    .unwrap();
    assert_eq!(open.len(), 27);
    assert!(open.iter().all(|i| i.at[1] < 2));
    let unknown = preview(
        None,
        Some(&new),
        LIMIT,
        |p| Ok((p[1] != 2).then(|| sample(p))),
        || false,
    );
    assert!(matches!(
        unknown,
        Err(ToolError::UnknownBlock { at: [_, 2, _] })
    ));
}

#[test]
fn protected_or_unknown_at_the_far_end_rejects_the_whole_candidate() {
    let path = tunnel(0, 0);
    let protected = preview(
        None,
        Some(&path),
        LIMIT,
        |p| {
            let mut v = sample(p);
            v.protected = p == [3, 0, 0];
            Ok(Some(v))
        },
        || false,
    );
    assert!(
        matches!(protected, Err(ToolError::InvalidParameter{message}) if message.contains("受保护"))
    );
    let cut = changes(create(&path));
    let restore = preview(
        Some(&path),
        None,
        LIMIT,
        |p| Ok((p != [3, 0, 0]).then(|| live(p, &cut))),
        || false,
    );
    assert_eq!(restore, Err(ToolError::UnknownBlock { at: [3, 0, 0] }));
}

#[test]
fn budgets_cancellation_and_coordinate_errors_never_return_partial_work() {
    let mut path = tunnel(0, 0);
    let check =
        |s: &Sweep, budget| preview(None, Some(s), budget, |p| Ok(Some(sample(p))), || false);
    assert!(matches!(
        check(&path, Budget::new(40, 100)),
        Err(ToolError::ScanBudgetExceeded { .. })
    ));
    assert!(matches!(
        check(&path, Budget::new(1000, 26)),
        Err(ToolError::OutputBudgetExceeded { .. })
    ));
    let count = Cell::new(0);
    let stopped = preview(
        None,
        Some(&path),
        LIMIT,
        |p| {
            count.set(count.get() + 1);
            Ok(Some(sample(p)))
        },
        || count.get() >= 11,
    );
    assert!(matches!(stopped, Err(ToolError::Cancelled { .. })));
    assert_eq!(count.get(), 11);
    assert_eq!(
        preview(None, Some(&path), LIMIT, |_| unreachable!(), || true),
        Err(ToolError::Cancelled { scanned: 0 })
    );
    path.points = vec![[i32::MAX - 5, 0, 0], [i32::MAX, 0, 0]];
    assert!(matches!(
        check(&path, LIMIT),
        Err(ToolError::CoordinateOverflow { .. })
    ));
    path.points = vec![[i32::MIN, 0, 0], [i32::MAX, 0, 0]];
    assert!(check(&path, Budget::new(usize::MAX, usize::MAX)).is_err());
    path.points = vec![[0; 3], [1; 3], [0; 3]];
    assert!(check(&path, LIMIT).is_err());
    path = tunnel(0, 0);
    path.radius = 0;
    assert!(check(&path, LIMIT).is_err());
}
