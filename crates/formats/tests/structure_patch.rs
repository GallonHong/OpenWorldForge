use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, NbtRoot, NbtValue, StructureError, StructureLimits,
    write_le_root,
};
use owf_world::block::{BlockState, PropertyValue};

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
