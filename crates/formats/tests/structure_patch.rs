use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellExpectation, CellTarget, CellValue, LayerTarget,
    NbtRoot, NbtValue, PatchEntry, PatchOptions, StructureError, StructureLimits,
    entries_from_intent_batch, write_le_root,
};
use owf_world::block::{BlockState, PropertyValue};
use owf_world::tools::{BatchOp, BlockFilter, Box3i, Budget, Selection, apply_operation};

fn build_palette_struct(palette_items: Vec<NbtValue>, indices: Vec<i32>) -> Vec<u8> {
    let size = [indices.len() as i32, 1, 1];
    write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            (String::from("format_version"), NbtValue::Int(1)),
            (
                String::from("size"),
                NbtValue::List {
                    elem_type: 3,
                    items: size.into_iter().map(NbtValue::Int).collect(),
                },
            ),
            (
                String::from("structure"),
                NbtValue::Compound(vec![
                    (
                        String::from("block_indices"),
                        NbtValue::List {
                            elem_type: 9,
                            items: vec![NbtValue::List {
                                elem_type: 3,
                                items: indices.into_iter().map(NbtValue::Int).collect(),
                            }],
                        },
                    ),
                    (
                        String::from("entities"),
                        NbtValue::List {
                            elem_type: 10,
                            items: Vec::new(),
                        },
                    ),
                    (
                        String::from("palette"),
                        NbtValue::Compound(vec![(
                            String::from("default"),
                            NbtValue::Compound(vec![(
                                String::from("block_palette"),
                                NbtValue::List {
                                    elem_type: 10,
                                    items: palette_items,
                                },
                            )]),
                        )]),
                    ),
                ]),
            ),
        ],
    })
    .unwrap()
}

fn entry_nbt(
    name: &str,
    states: Vec<(&str, NbtValue)>,
    version: i32,
    extra: Option<i16>,
) -> NbtValue {
    let mut fields = vec![
        (String::from("name"), NbtValue::String(name.to_owned())),
        (
            String::from("states"),
            NbtValue::Compound(states.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()),
        ),
        (String::from("version"), NbtValue::Int(version)),
    ];
    if let Some(meta) = extra {
        fields.push((String::from("extra_meta"), NbtValue::Short(meta)));
    }
    NbtValue::Compound(fields)
}

#[test]
fn palette_preserves_order_types_duplicates_and_rejects_ambiguity() {
    let raw = build_palette_struct(
        vec![
            entry_nbt("minecraft:air", vec![], 18090528, Some(1)),
            entry_nbt(
                "minecraft:stone",
                vec![("flag", NbtValue::Byte(1))],
                18090528,
                None,
            ),
            entry_nbt(
                "minecraft:stone",
                vec![("flag", NbtValue::Byte(1))],
                18090529,
                None,
            ),
            entry_nbt("minecraft:oak_planks", vec![], 18090528, None),
            entry_nbt("minecraft:oak_planks", vec![], 18090528, None), // duplicate
            entry_nbt(
                "minecraft:cobblestone",
                vec![("mode", NbtValue::Int(1))],
                18090528,
                None,
            ),
        ],
        vec![0, 1, 2, 3, 4, 5],
    );

    let s = BedrockStructure::from_bytes(&raw, StructureLimits::default()).unwrap();
    assert_eq!(s.palette().len(), 6);
    assert_eq!(s.palette_entry(0).unwrap().version(), Some(18090528));
    assert_eq!(s.palette_entry(1).unwrap().version(), Some(18090528));
    assert_eq!(s.palette_entry(2).unwrap().version(), Some(18090529));

    // Unique match succeeds.
    assert_eq!(
        s.resolve_world_state_uniquely(&BlockState::air(), [0, 0, 0]),
        Ok(0)
    );
    let cobble_int =
        BlockState::with_properties("minecraft:cobblestone", [("mode", PropertyValue::Int(1))])
            .unwrap();
    assert_eq!(
        s.resolve_world_state_uniquely(&cobble_int, [5, 0, 0]),
        Ok(5)
    );

    // Bool(true) != Int(1).
    let cobble_bool = BlockState::with_properties(
        "minecraft:cobblestone",
        [("mode", PropertyValue::Bool(true))],
    )
    .unwrap();
    assert!(matches!(
        s.resolve_world_state_uniquely(&cobble_bool, [5, 0, 0]),
        Err(StructureError::UnrepresentableState { .. })
    ));

    // Different versions -> ambiguous.
    let stone_flag =
        BlockState::with_properties("minecraft:stone", [("flag", PropertyValue::Bool(true))])
            .unwrap();
    assert_eq!(
        s.resolve_world_state_uniquely(&stone_flag, [1, 0, 0]),
        Err(StructureError::AmbiguousPaletteMatch {
            at: [1, 0, 0],
            state: stone_flag.to_string(),
            candidates: vec![1, 2],
        })
    );

    // Duplicate identical records -> ambiguous.
    let planks = BlockState::new("minecraft:oak_planks").unwrap();
    assert_eq!(
        s.resolve_world_state_uniquely(&planks, [3, 0, 0]),
        Err(StructureError::AmbiguousPaletteMatch {
            at: [3, 0, 0],
            state: planks.to_string(),
            candidates: vec![3, 4],
        })
    );

    // Unknown block ID -> unrepresentable (never guessed).
    assert!(matches!(
        s.resolve_world_state_uniquely(
            &BlockState::new("minecraft:diamond_block").unwrap(),
            [0, 0, 0]
        ),
        Err(StructureError::UnrepresentableState { .. })
    ));

    // Valid BedrockPaletteEntry constructor.
    let custom = BedrockPaletteEntry::new("minecraft:glass", vec![], 18090528).unwrap();
    assert_eq!(custom.name(), "minecraft:glass");
    assert_eq!(custom.version(), Some(18090528));
}

#[test]
fn atomic_patch_handles_keep_air_unspecified_intent_batch_conflicts_and_cancel() {
    let raw = build_palette_struct(
        vec![
            entry_nbt("minecraft:air", vec![], 18090528, None),
            entry_nbt("minecraft:stone_bricks", vec![], 18090528, None),
            entry_nbt("minecraft:cobblestone", vec![], 18090528, None),
        ],
        vec![1, 1, 0],
    );
    let s = BedrockStructure::from_bytes(&raw, StructureLimits::default()).unwrap();
    let opts = PatchOptions::default();

    // Consume world-tools IntentBatch to replace [0,0,0] stone_bricks -> cobblestone.
    let budget = Budget::new(100, 100);
    let sel = Selection::from_box(Box3i::new([0, 0, 0], [0, 0, 0]).unwrap(), budget).unwrap();
    let batch = apply_operation(
        &sel,
        &BatchOp::Replace {
            filter: BlockFilter::Exact(BlockState::new("minecraft:stone_bricks").unwrap()),
            target: BlockState::new("minecraft:cobblestone").unwrap(),
        },
        budget,
        |c| {
            let CellValue::Palette(idx) = s.get_layer(c, LayerTarget::Primary).ok()? else {
                return None;
            };
            s.palette_entry(idx)?.to_world_block_state()
        },
    )
    .unwrap();
    let mut entries = entries_from_intent_batch(&batch, LayerTarget::Primary);
    entries.push(PatchEntry {
        at: [1, 0, 0],
        layer: LayerTarget::Primary,
        target: CellTarget::Unspecified,
        expected_old: Some(CellExpectation::BlockName(String::from(
            "minecraft:stone_bricks",
        ))),
    });
    entries.push(PatchEntry {
        at: [2, 0, 0],
        layer: LayerTarget::Primary,
        target: CellTarget::Keep,
        expected_old: None,
    });

    let (patched_bytes, audit) = s.apply_patch(&entries, opts, || false).unwrap();
    assert_eq!(audit.changed, 2);
    assert_eq!(audit.skipped_unchanged, 1);

    // Original structure untouched; reopened bytes reflect exact changes.
    assert_eq!(
        s.get_layer([0, 0, 0], LayerTarget::Primary).unwrap(),
        CellValue::Palette(1)
    );
    let reopened =
        BedrockStructure::from_bytes(&patched_bytes, StructureLimits::default()).unwrap();
    assert_eq!(
        reopened.get_layer([0, 0, 0], LayerTarget::Primary).unwrap(),
        CellValue::Palette(2)
    );
    assert_eq!(
        reopened.get_layer([1, 0, 0], LayerTarget::Primary).unwrap(),
        CellValue::Unspecified
    );
    assert_eq!(
        reopened.get_layer([2, 0, 0], LayerTarget::Primary).unwrap(),
        CellValue::Palette(0)
    );

    // Conflicting duplicate patch rejected atomically.
    let conflict = vec![
        PatchEntry {
            at: [0, 0, 0],
            layer: LayerTarget::Primary,
            target: CellTarget::ExplicitAir,
            expected_old: None,
        },
        PatchEntry {
            at: [0, 0, 0],
            layer: LayerTarget::Primary,
            target: CellTarget::Unspecified,
            expected_old: None,
        },
    ];
    assert!(matches!(
        s.apply_patch(&conflict, opts, || false),
        Err(StructureError::ConflictingPatch { .. })
    ));

    // Mismatched expected_old rejected.
    assert!(matches!(
        s.preflight_patch(
            &[PatchEntry {
                at: [0, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: Some(CellExpectation::Unspecified),
            }],
            opts,
            || false
        ),
        Err(StructureError::ExpectationMismatch { .. })
    ));

    // Cancellation rejected.
    assert!(matches!(
        s.preflight_patch(&entries, opts, || true),
        Err(StructureError::Cancelled { .. })
    ));

    // Unchanged patch returns byte-exact original buffer.
    let (noop_bytes, noop_audit) = s
        .apply_patch(
            &[PatchEntry {
                at: [2, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            opts,
            || false,
        )
        .unwrap();
    assert_eq!(noop_audit.changed, 0);
    assert_eq!(noop_bytes, raw);
}
