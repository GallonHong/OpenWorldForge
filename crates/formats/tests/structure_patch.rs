use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellExpectation, CellTarget, CellValue, LayerTarget,
    NbtRoot, NbtValue, PatchEntry, PatchOptions, ProtectionPolicy, StructureError, StructureLimits,
    entries_from_intent_batch, verify_patch_roundtrip, write_le_root,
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

#[test]
fn protection_policy_guards_block_entities_secondary_layer_and_unknown_metadata() {
    let build_complex = |extra_default: Vec<(&str, NbtValue)>, pos_data_key: &str| {
        let mut default_fields = vec![(
            String::from("block_palette"),
            NbtValue::List {
                elem_type: 10,
                items: vec![
                    entry_nbt("minecraft:air", vec![], 18090528, None),
                    entry_nbt("minecraft:chest", vec![], 18090528, None),
                    entry_nbt("minecraft:water", vec![], 18090528, None),
                    entry_nbt("minecraft:stone_bricks", vec![], 18090528, None),
                ],
            },
        )];
        default_fields.push((
            String::from("block_position_data"),
            NbtValue::Compound(vec![(
                pos_data_key.to_owned(),
                NbtValue::Compound(vec![(
                    String::from("block_entity_data"),
                    NbtValue::Compound(vec![(
                        String::from("id"),
                        NbtValue::String(String::from("Chest")),
                    )]),
                )]),
            )]),
        ));
        for (k, v) in extra_default {
            default_fields.push((k.to_owned(), v));
        }

        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                (String::from("format_version"), NbtValue::Int(1)),
                (
                    String::from("size"),
                    NbtValue::List {
                        elem_type: 3,
                        items: vec![NbtValue::Int(3), NbtValue::Int(1), NbtValue::Int(1)],
                    },
                ),
                (
                    String::from("structure"),
                    NbtValue::Compound(vec![
                        (
                            String::from("block_indices"),
                            NbtValue::List {
                                elem_type: 9,
                                items: vec![
                                    NbtValue::List {
                                        elem_type: 3,
                                        items: vec![
                                            NbtValue::Int(1), // [0,0,0] chest (entity)
                                            NbtValue::Int(3), // [1,0,0] stone + waterlogged secondary
                                            NbtValue::Int(3), // [2,0,0] safe plain stone
                                        ],
                                    },
                                    NbtValue::List {
                                        elem_type: 3,
                                        items: vec![
                                            NbtValue::Int(-1),
                                            NbtValue::Int(2), // water on secondary
                                            NbtValue::Int(-1),
                                        ],
                                    },
                                ],
                            },
                        ),
                        (
                            String::from("entities"),
                            NbtValue::List {
                                elem_type: 10,
                                items: vec![NbtValue::Compound(vec![(
                                    String::from("identifier"),
                                    NbtValue::String(String::from("minecraft:armor_stand")),
                                )])],
                            },
                        ),
                        (
                            String::from("palette"),
                            NbtValue::Compound(vec![(
                                String::from("default"),
                                NbtValue::Compound(default_fields),
                            )]),
                        ),
                    ]),
                ),
            ],
        })
        .unwrap()
    };

    let raw = build_complex(vec![], "0");
    let s = BedrockStructure::from_bytes(&raw, StructureLimits::default()).unwrap();
    let default_opts = PatchOptions::default();

    // Editing chest block entity rejected by default.
    assert!(matches!(
        s.apply_patch(
            &[PatchEntry {
                at: [0, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            default_opts,
            || false
        ),
        Err(StructureError::ProtectedCell {
            reason: "block_entity",
            ..
        })
    ));

    // Editing primary block with secondary waterlogged layer rejected by default.
    assert!(matches!(
        s.apply_patch(
            &[PatchEntry {
                at: [1, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            default_opts,
            || false
        ),
        Err(StructureError::ProtectedCell {
            reason: "secondary_layer",
            ..
        })
    ));

    // Safe cell [2,0,0] edits cleanly and preserves block_position_data, entities, and secondary layer.
    let (patched, audit) = s
        .apply_patch(
            &[PatchEntry {
                at: [2, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            default_opts,
            || false,
        )
        .unwrap();
    assert_eq!(audit.changed, 1);
    let reopened = BedrockStructure::from_bytes(&patched, StructureLimits::default()).unwrap();
    assert_eq!(
        reopened.structure_field("entities"),
        s.structure_field("entities")
    );
    assert_eq!(
        reopened
            .structure_field("palette")
            .and_then(|p| p.field("default"))
            .and_then(|d| d.field("block_position_data")),
        s.structure_field("palette")
            .and_then(|p| p.field("default"))
            .and_then(|d| d.field("block_position_data"))
    );
    assert_eq!(
        reopened
            .get_layer([1, 0, 0], LayerTarget::Secondary)
            .unwrap(),
        CellValue::Palette(2)
    );

    // Unknown metadata key in palette.default conservatively rejects edit.
    let raw_unknown = build_complex(vec![("vendor_ext", NbtValue::Byte(1))], "0");
    let s_unknown = BedrockStructure::from_bytes(&raw_unknown, StructureLimits::default()).unwrap();
    assert!(matches!(
        s_unknown.apply_patch(
            &[PatchEntry {
                at: [2, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            default_opts,
            || false
        ),
        Err(StructureError::ProtectedCell {
            reason: "unknown_metadata",
            ..
        })
    ));

    // Non-numeric key in block_position_data also triggers conservative rejection.
    let raw_bad_key = build_complex(vec![], "not_an_index");
    let s_bad_key = BedrockStructure::from_bytes(&raw_bad_key, StructureLimits::default()).unwrap();
    assert!(matches!(
        s_bad_key.apply_patch(
            &[PatchEntry {
                at: [2, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            default_opts,
            || false
        ),
        Err(StructureError::ProtectedCell {
            reason: "unknown_metadata",
            ..
        })
    ));

    // Opting out explicitly allows editing the secondary layer.
    let open_opts = PatchOptions {
        policy: ProtectionPolicy {
            protect_block_entities: false,
            protect_secondary_layer: false,
            protect_unknown_metadata: false,
        },
        ..default_opts
    };
    let (_, open_audit) = s
        .apply_patch(
            &[PatchEntry {
                at: [1, 0, 0],
                layer: LayerTarget::Secondary,
                target: CellTarget::Unspecified,
                expected_old: None,
            }],
            open_opts,
            || false,
        )
        .unwrap();
    assert_eq!(open_audit.secondary_changes, 1);
}

#[test]
fn roundtrip_verifier_checks_untouched_cells_metadata_and_preview_subset() {
    let raw = build_palette_struct(
        vec![
            entry_nbt("minecraft:air", vec![], 18090528, None),
            entry_nbt("minecraft:stone_bricks", vec![], 18090528, Some(7)),
            entry_nbt("minecraft:cobblestone", vec![], 18090528, None),
        ],
        vec![1, 1, 0, 1],
    );
    let s = BedrockStructure::from_bytes(&raw, StructureLimits::default()).unwrap();
    let (patched, audit) = s
        .apply_patch(
            &[
                PatchEntry {
                    at: [3, 0, 0],
                    layer: LayerTarget::Primary,
                    target: CellTarget::ExistingPaletteIndex(2),
                    expected_old: None,
                },
                PatchEntry {
                    at: [0, 0, 0],
                    layer: LayerTarget::Primary,
                    target: CellTarget::ExistingPaletteIndex(2),
                    expected_old: None,
                },
            ],
            PatchOptions::default(),
            || false,
        )
        .unwrap();

    // Canonical order: [0,0,0] comes before [3,0,0].
    assert_eq!(audit.changed_coords, vec![[0, 0, 0], [3, 0, 0]]);
    assert_eq!(audit.touched_pages, vec![[0, 0, 0]]);

    let report = verify_patch_roundtrip(
        &s,
        &patched,
        &audit.changed_coords,
        StructureLimits::default(),
    )
    .unwrap();
    assert_eq!(report.untouched_cells_checked, 2);
    assert_eq!(report.preserved_palette_prefix, 3);
    assert_eq!(report.preview_checked_cells, 3);

    // Omitting an actually edited coordinate must fail verification.
    assert!(matches!(
        verify_patch_roundtrip(&s, &patched, &[[0, 0, 0]], StructureLimits::default()),
        Err(StructureError::VerificationFailed { .. })
    ));
}

#[test]
fn regression_empty_palette_existing_index_sibling_palette_and_short_state() {
    let limits = StructureLimits::default();

    // 1. Empty block_palette with elem_type=0 must update elem_type to 10 on append.
    let empty_palette_raw = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            (String::from("format_version"), NbtValue::Int(1)),
            (
                String::from("size"),
                NbtValue::List {
                    elem_type: 3,
                    items: vec![NbtValue::Int(2), NbtValue::Int(1), NbtValue::Int(1)],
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
                                items: vec![NbtValue::Int(-1), NbtValue::Int(-1)],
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
                                    elem_type: 0,
                                    items: Vec::new(),
                                },
                            )]),
                        )]),
                    ),
                ]),
            ),
        ],
    })
    .unwrap();
    let empty_s = BedrockStructure::from_bytes(&empty_palette_raw, limits).unwrap();
    let (empty_patched, empty_audit) = empty_s
        .apply_patch(
            &[PatchEntry {
                at: [0, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExplicitAir,
                expected_old: None,
            }],
            PatchOptions::default(),
            || false,
        )
        .unwrap();
    assert_eq!(empty_audit.added_palette_entries, 1);
    let empty_report = verify_patch_roundtrip(
        &empty_s,
        &empty_patched,
        &empty_audit.changed_coords,
        limits,
    )
    .unwrap();
    assert_eq!(empty_report.untouched_cells_checked, 1);
    assert_eq!(empty_report.preserved_palette_prefix, 0);

    // 2. ExistingPaletteIndex must reject indices added later in the same batch.
    let base_raw = build_palette_struct(
        vec![entry_nbt("minecraft:air", vec![], 18090528, None)],
        vec![0, 0],
    );
    let base_s = BedrockStructure::from_bytes(&base_raw, limits).unwrap();
    let new_stone = BedrockPaletteEntry::new("minecraft:stone", Vec::new(), 18090528).unwrap();
    let err = base_s
        .apply_patch(
            &[
                PatchEntry {
                    at: [0, 0, 0],
                    layer: LayerTarget::Primary,
                    target: CellTarget::BedrockRecord(new_stone),
                    expected_old: None,
                },
                PatchEntry {
                    at: [1, 0, 0],
                    layer: LayerTarget::Primary,
                    target: CellTarget::ExistingPaletteIndex(1),
                    expected_old: None,
                },
            ],
            PatchOptions::default(),
            || false,
        )
        .unwrap_err();
    assert!(matches!(
        err,
        StructureError::InvalidPaletteIndex {
            index: 1,
            palette_len: 1,
            at: Some([1, 0, 0]),
        }
    ));

    // 3. Non-default sibling palette under structure.palette is protected and verified.
    let build_sibling_raw = |tag_val: i32| {
        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                (String::from("format_version"), NbtValue::Int(1)),
                (
                    String::from("size"),
                    NbtValue::List {
                        elem_type: 3,
                        items: vec![NbtValue::Int(2), NbtValue::Int(1), NbtValue::Int(1)],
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
                                    items: vec![NbtValue::Int(0), NbtValue::Int(1)],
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
                            NbtValue::Compound(vec![
                                (
                                    String::from("default"),
                                    NbtValue::Compound(vec![(
                                        String::from("block_palette"),
                                        NbtValue::List {
                                            elem_type: 10,
                                            items: vec![
                                                entry_nbt("minecraft:air", vec![], 18090528, None),
                                                entry_nbt(
                                                    "minecraft:stone",
                                                    vec![],
                                                    18090528,
                                                    None,
                                                ),
                                            ],
                                        },
                                    )]),
                                ),
                                (
                                    String::from("custom"),
                                    NbtValue::Compound(vec![(
                                        String::from("tag"),
                                        NbtValue::Int(tag_val),
                                    )]),
                                ),
                            ]),
                        ),
                    ]),
                ),
            ],
        })
        .unwrap()
    };
    let sib_s = BedrockStructure::from_bytes(&build_sibling_raw(7), limits).unwrap();
    let sib_patch = [PatchEntry {
        at: [0, 0, 0],
        layer: LayerTarget::Primary,
        target: CellTarget::ExistingPaletteIndex(1),
        expected_old: None,
    }];
    assert!(matches!(
        sib_s.apply_patch(&sib_patch, PatchOptions::default(), || false),
        Err(StructureError::ProtectedCell {
            reason: "unknown_metadata",
            ..
        })
    ));
    let open_opts = PatchOptions {
        policy: ProtectionPolicy {
            protect_unknown_metadata: false,
            ..ProtectionPolicy::default()
        },
        ..PatchOptions::default()
    };
    let (sib_patched, sib_audit) = sib_s.apply_patch(&sib_patch, open_opts, || false).unwrap();
    verify_patch_roundtrip(&sib_s, &sib_patched, &sib_audit.changed_coords, limits).unwrap();
    // Tampering with palette.custom must fail roundtrip verification.
    let tampered_s = BedrockStructure::from_bytes(&build_sibling_raw(99), limits).unwrap();
    assert!(matches!(
        verify_patch_roundtrip(&tampered_s, &sib_patched, &sib_audit.changed_coords, limits),
        Err(StructureError::VerificationFailed { .. })
    ));

    // 4. Short state property (unsupported by lossy decode) still passes full NBT verification.
    let short_raw = build_palette_struct(
        vec![
            entry_nbt("minecraft:air", vec![], 18090528, None),
            entry_nbt(
                "minecraft:stone",
                vec![("custom_short", NbtValue::Short(3))],
                18090528,
                None,
            ),
        ],
        vec![0, 1],
    );
    let short_s = BedrockStructure::from_bytes(&short_raw, limits).unwrap();
    let (short_patched, short_audit) = short_s
        .apply_patch(
            &[PatchEntry {
                at: [0, 0, 0],
                layer: LayerTarget::Primary,
                target: CellTarget::ExistingPaletteIndex(1),
                expected_old: None,
            }],
            PatchOptions::default(),
            || false,
        )
        .unwrap();
    let short_report = verify_patch_roundtrip(
        &short_s,
        &short_patched,
        &short_audit.changed_coords,
        limits,
    )
    .unwrap();
    assert_eq!(short_report.preview_checked_cells, 0);
    assert_eq!(short_report.untouched_cells_checked, 1);
    assert_eq!(short_report.preserved_palette_prefix, 2);
}

#[test]
fn entity_patch_preserves_siblings_removes_cleanly_and_be_nbt_roundtrips() {
    use owf_formats::structure::{
        EntityPatchEntry, EntityPatchTarget, read_be_root, verify_patch_roundtrip_with_entities,
        write_be_root,
    };

    let be_root = NbtRoot {
        name: String::new(),
        entries: vec![
            (
                String::from("Id"),
                NbtValue::String(String::from("minecraft:chest")),
            ),
            (String::from("Pos"), NbtValue::IntArray(vec![-3, 12, 5])),
            (
                String::from("Data"),
                NbtValue::Compound(vec![(
                    String::from("CustomName"),
                    NbtValue::String(String::from("{\"text\":\"箱子\"}")),
                )]),
            ),
        ],
    };
    let be_bytes = write_be_root(&be_root).unwrap();
    let be_back = read_be_root(&be_bytes, StructureLimits::default()).unwrap();
    assert_eq!(be_root, be_back);

    let raw = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            (String::from("format_version"), NbtValue::Int(1)),
            (
                String::from("size"),
                NbtValue::List {
                    elem_type: 3,
                    items: vec![NbtValue::Int(3), NbtValue::Int(1), NbtValue::Int(1)],
                },
            ),
            (
                String::from("structure"),
                NbtValue::Compound(vec![
                    (
                        String::from("block_indices"),
                        NbtValue::List {
                            elem_type: 9,
                            items: vec![
                                NbtValue::List {
                                    elem_type: 3,
                                    items: vec![
                                        NbtValue::Int(0),
                                        NbtValue::Int(0),
                                        NbtValue::Int(0),
                                    ],
                                },
                                NbtValue::List {
                                    elem_type: 3,
                                    items: vec![
                                        NbtValue::Int(-1),
                                        NbtValue::Int(-1),
                                        NbtValue::Int(-1),
                                    ],
                                },
                            ],
                        },
                    ),
                    (
                        String::from("palette"),
                        NbtValue::Compound(vec![(
                            String::from("default"),
                            NbtValue::Compound(vec![
                                (
                                    String::from("block_palette"),
                                    NbtValue::List {
                                        elem_type: 10,
                                        items: vec![entry_nbt(
                                            "minecraft:chest",
                                            vec![],
                                            18090528,
                                            None,
                                        )],
                                    },
                                ),
                                (
                                    String::from("block_position_data"),
                                    NbtValue::Compound(vec![(
                                        String::from("0"),
                                        NbtValue::Compound(vec![
                                            (
                                                String::from("block_entity_data"),
                                                NbtValue::Compound(vec![(
                                                    String::from("id"),
                                                    NbtValue::String(String::from("Chest")),
                                                )]),
                                            ),
                                            (String::from("custom_tick_info"), NbtValue::Long(42)),
                                        ]),
                                    )]),
                                ),
                            ]),
                        )]),
                    ),
                ]),
            ),
        ],
    })
    .unwrap();

    let limits = StructureLimits::default();
    let s = BedrockStructure::from_bytes(&raw, limits).unwrap();
    // Default protect_block_entities blocks overwriting existing entity at [0, 0, 0].
    let add_entries = vec![
        EntityPatchEntry {
            at: [0, 0, 0],
            target: EntityPatchTarget::SetBlockEntity(vec![(
                String::from("id"),
                NbtValue::String(String::from("Chest")),
            )]),
        },
        EntityPatchEntry {
            at: [2, 0, 0],
            target: EntityPatchTarget::SetBlockEntity(vec![
                (String::from("id"), NbtValue::String(String::from("Sign"))),
                (
                    String::from("CustomName"),
                    NbtValue::String(String::from("你好")),
                ),
            ]),
        },
    ];
    let allow_opts = PatchOptions {
        policy: ProtectionPolicy {
            protect_block_entities: false,
            ..Default::default()
        },
        ..Default::default()
    };
    let (patched, audit) = s
        .apply_patch_with_entities(&[], &add_entries, allow_opts, || false)
        .unwrap();
    assert_eq!(audit.entity_changes, 1);
    assert_eq!(audit.changed, 1);
    verify_patch_roundtrip_with_entities(&s, &patched, &audit.changed_coords, &[[2, 0, 0]], limits)
        .unwrap();

    // Remove entity at [0, 0, 0]: sibling `custom_tick_info` must survive verbatim.
    let s2 = BedrockStructure::from_bytes(&patched, limits).unwrap();
    assert_eq!(s2.block_entity_data([2, 0, 0]).unwrap().unwrap().len(), 2);
    let (removed, r_audit) = s2
        .apply_patch_with_entities(
            &[],
            &[
                EntityPatchEntry {
                    at: [0, 0, 0],
                    target: EntityPatchTarget::RemoveBlockEntity,
                },
                EntityPatchEntry {
                    at: [2, 0, 0],
                    target: EntityPatchTarget::RemoveBlockEntity,
                },
            ],
            allow_opts,
            || false,
        )
        .unwrap();
    assert_eq!(r_audit.entity_changes, 2);
    verify_patch_roundtrip_with_entities(
        &s2,
        &removed,
        &r_audit.changed_coords,
        &[[0, 0, 0], [2, 0, 0]],
        limits,
    )
    .unwrap();
    let s3 = BedrockStructure::from_bytes(&removed, limits).unwrap();
    assert!(s3.block_entity_data([0, 0, 0]).unwrap().is_none());
    assert!(s3.block_entity_data([2, 0, 0]).unwrap().is_none());
    let pd = s3
        .structure_field("palette")
        .and_then(|p| p.field("default"))
        .and_then(|d| d.field("block_position_data"))
        .unwrap();
    assert_eq!(
        pd.field("0").unwrap().field("custom_tick_info"),
        Some(&NbtValue::Long(42))
    );
    assert!(pd.field("2").is_none());
}
