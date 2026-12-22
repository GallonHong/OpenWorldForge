use owf_world::{block::BlockState, tools::*};

#[test]
fn cancel_discards_partial_operations_and_arrays() {
    let budget = Budget::new(16, 16);
    let selection = Selection::from_box(Box3i::new([0; 3], [2, 0, 0]).unwrap(), budget).unwrap();
    let stone = BlockState::new("minecraft:stone").unwrap();
    let mut count = 0;
    let result = apply_operation_cancellable(
        &selection,
        &BatchOp::Set(stone.clone()),
        budget,
        |_| Some(BlockState::air()),
        || {
            count += 1;
            count > 1
        },
    );
    assert!(matches!(result, Err(ToolError::Cancelled { scanned: 1 })));
    let clip = Clipboard {
        entries: vec![ClipboardEntry {
            offset: [0; 3],
            state: stone,
        }],
    };
    count = 0;
    let result = linear_array_cancellable(
        &clip,
        [0; 3],
        3,
        [1, 0, 0],
        PasteOptions::default(),
        ArrayOverlapPolicy::Reject,
        budget,
        |_| Some(BlockState::air()),
        || {
            count += 1;
            count > 2
        },
    );
    assert!(matches!(result, Err(ToolError::Cancelled { scanned: 2 })));
}
#[test]
fn empty_array_skips_all_instances_before_coordinate_arithmetic() {
    let result = linear_array(
        &Clipboard { entries: vec![] },
        [i32::MAX; 3],
        usize::MAX,
        [1; 3],
        PasteOptions::default(),
        ArrayOverlapPolicy::Reject,
        Budget::new(1, 1),
        |_| panic!("nothing to read"),
    )
    .unwrap();
    assert_eq!(result, IntentBatch::default());
}
