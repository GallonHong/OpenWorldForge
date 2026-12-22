use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use owf_world::block::{BlockState, BlockStateError, PropertyValue};
use owf_world::grid::{PAGE_VOLUME, split};
use owf_world::palette::{PageIndexError, Palette, PalettedPage};

fn hash_of<T: Hash>(value: &T) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

#[test]
fn block_state_covers_a01_contract_blocks() {
    let oak = BlockState::new("minecraft:oak_planks").unwrap();
    let bricks = BlockState::new("minecraft:stone_bricks").unwrap();
    let glass = BlockState::new("minecraft:glass").unwrap();
    let air = BlockState::air();

    assert_eq!(oak.namespace(), "minecraft");
    assert_eq!(oak.name(), "oak_planks");
    assert!(!oak.is_air());
    assert_eq!(oak.to_string(), "minecraft:oak_planks");

    assert_eq!(bricks.id(), "minecraft:stone_bricks");
    assert_eq!(glass.id(), "minecraft:glass");
    assert!(air.is_air());
    assert_eq!(air.id(), "minecraft:air");
    assert_eq!(air.to_string(), "minecraft:air");
}

#[test]
fn block_state_preserves_property_types_in_equality_and_hash() {
    assert_ne!(
        PropertyValue::Bool(true),
        PropertyValue::String(String::from("true"))
    );
    assert_ne!(
        PropertyValue::Int(1),
        PropertyValue::String(String::from("1"))
    );

    let bool_state = BlockState::new("minecraft:lever")
        .unwrap()
        .with_property("powered", true)
        .unwrap();
    let str_bool_state = BlockState::new("minecraft:lever")
        .unwrap()
        .with_property("powered", "true")
        .unwrap();
    assert_ne!(bool_state, str_bool_state);
    assert_ne!(hash_of(&bool_state), hash_of(&str_bool_state));

    let int_state = BlockState::new("minecraft:repeater")
        .unwrap()
        .with_property("delay", 1)
        .unwrap();
    let str_int_state = BlockState::new("minecraft:repeater")
        .unwrap()
        .with_property("delay", "1")
        .unwrap();
    assert_ne!(int_state, str_int_state);
    assert_ne!(hash_of(&int_state), hash_of(&str_int_state));
}

#[test]
fn block_state_equality_hash_and_display_ignore_insertion_order() {
    let first = BlockState::new("minecraft:oak_stairs")
        .unwrap()
        .with_property("waterlogged", false)
        .unwrap()
        .with_property("facing", "north")
        .unwrap()
        .with_property("half", "bottom")
        .unwrap();

    let second = BlockState::new("minecraft:oak_stairs")
        .unwrap()
        .with_property("facing", "north")
        .unwrap()
        .with_property("half", "bottom")
        .unwrap()
        .with_property("waterlogged", false)
        .unwrap();

    assert_eq!(first, second);
    assert_eq!(hash_of(&first), hash_of(&second));
    assert_eq!(
        first.to_string(),
        "minecraft:oak_stairs[facing=north,half=bottom,waterlogged=false]"
    );
    assert_eq!(first.to_string(), second.to_string());
}

#[test]
fn block_state_property_mutation_and_empty_key_error() {
    let mut state = BlockState::new("minecraft:oak_door").unwrap();
    assert_eq!(state.set_property("open", false), Ok(None));
    assert_eq!(
        state.set_property("open", true),
        Ok(Some(PropertyValue::Bool(false)))
    );
    assert_eq!(state.property("open"), Some(&PropertyValue::Bool(true)));
    assert_eq!(
        state.remove_property("open"),
        Some(PropertyValue::Bool(true))
    );
    assert_eq!(state.remove_property("open"), None);
    assert!(state.properties().is_empty());

    assert_eq!(
        state.set_property("", true),
        Err(BlockStateError::EmptyPropertyKey)
    );
    assert_eq!(
        BlockState::new("minecraft:stone")
            .unwrap()
            .with_property("", 1),
        Err(BlockStateError::EmptyPropertyKey)
    );
}

#[test]
fn block_state_validates_namespaced_ids() {
    for invalid in [
        "",
        "stone",
        ":stone",
        "minecraft:",
        "Minecraft:stone",
        "minecraft:stone brick",
        "a:b:c",
        "owf/:stone",
        "minecraft:Stone",
    ] {
        assert_eq!(
            BlockState::new(invalid),
            Err(BlockStateError::InvalidId(String::from(invalid))),
            "expected {invalid:?} to be rejected"
        );
    }

    let custom = BlockState::new("owf:test_block/v1.0-alpha").unwrap();
    assert_eq!(custom.namespace(), "owf");
    assert_eq!(custom.name(), "test_block/v1.0-alpha");
}

#[test]
fn block_state_with_properties_enforces_strict_validation() {
    // Empty sequence is allowed.
    let plain =
        BlockState::with_properties("minecraft:stone_bricks", Vec::<(&str, &str)>::new()).unwrap();
    assert_eq!(plain, BlockState::new("minecraft:stone_bricks").unwrap());

    // Multi-type properties and order independence.
    let props_a = [
        ("waterlogged", PropertyValue::Bool(false)),
        ("delay", PropertyValue::Int(2)),
        ("facing", PropertyValue::from("east")),
    ];
    let props_b = [
        ("facing", PropertyValue::from("east")),
        ("waterlogged", PropertyValue::Bool(false)),
        ("delay", PropertyValue::Int(2)),
    ];
    let state_a = BlockState::with_properties("owf:custom/node_v1", props_a).unwrap();
    let state_b = BlockState::with_properties("owf:custom/node_v1", props_b).unwrap();
    assert_eq!(state_a, state_b);
    assert_eq!(hash_of(&state_a), hash_of(&state_b));
    assert_eq!(state_a.to_string(), state_b.to_string());

    // Duplicate property key rejected with both same and different values.
    assert_eq!(
        BlockState::with_properties(
            "minecraft:oak_stairs",
            [("facing", "north"), ("facing", "north")]
        ),
        Err(BlockStateError::DuplicatePropertyKey(String::from(
            "facing"
        )))
    );
    assert_eq!(
        BlockState::with_properties(
            "minecraft:oak_stairs",
            [("facing", "north"), ("facing", "south")]
        ),
        Err(BlockStateError::DuplicatePropertyKey(String::from(
            "facing"
        )))
    );

    // Empty property key rejected.
    assert_eq!(
        BlockState::with_properties("minecraft:stone", [("", "value")]),
        Err(BlockStateError::EmptyPropertyKey)
    );

    // Invalid IDs rejected (including whitespace).
    for invalid in [
        "stone",
        ":stone",
        "minecraft:",
        "minecraft:stone\tbrick",
        "minecraft: stone",
    ] {
        assert_eq!(
            BlockState::with_properties(invalid, [("a", 1)]),
            Err(BlockStateError::InvalidId(String::from(invalid)))
        );
    }

    // set_property retains active replacement semantics.
    let mut mutable = state_a;
    assert_eq!(
        mutable.set_property("delay", 4),
        Ok(Some(PropertyValue::Int(2)))
    );
    assert_eq!(mutable.property("delay"), Some(&PropertyValue::Int(4)));
}

#[test]
fn palette_deduplicates_block_states_and_keeps_property_types_distinct() {
    let mut palette = Palette::new();

    let stairs_a = BlockState::new("minecraft:oak_stairs")
        .unwrap()
        .with_property("half", "bottom")
        .unwrap()
        .with_property("facing", "north")
        .unwrap();
    let stairs_b = BlockState::new("minecraft:oak_stairs")
        .unwrap()
        .with_property("facing", "north")
        .unwrap()
        .with_property("half", "bottom")
        .unwrap();

    let id_a = palette.intern(stairs_a.clone()).unwrap();
    let id_b = palette.intern(stairs_b).unwrap();
    assert_eq!(id_a, id_b);
    assert_eq!(palette.len(), 1);
    assert_eq!(palette.bit_width(), 0);
    assert_eq!(palette.id_of(&stairs_a), Some(id_a));
    assert_eq!(palette.get(id_a), Some(&stairs_a));

    let powered_bool = BlockState::new("minecraft:lever")
        .unwrap()
        .with_property("powered", true)
        .unwrap();
    let powered_str = BlockState::new("minecraft:lever")
        .unwrap()
        .with_property("powered", "true")
        .unwrap();
    let id_bool = palette.intern(powered_bool).unwrap();
    let id_str = palette.intern(powered_str).unwrap();
    assert_ne!(id_bool, id_str);
    assert_eq!(palette.len(), 3);
    assert_eq!(palette.bit_width(), 2);
}

#[test]
fn paletted_page_distinguishes_missing_from_explicit_air() {
    let mut page = PalettedPage::new();
    let (_, index) = split([-1, 16, -17]);
    assert_eq!(index, 255);

    assert!(page.is_empty());
    assert_eq!(page.get(index), None);

    let air = BlockState::air();
    assert_eq!(page.insert(index, air.clone()), Ok(None));
    assert_eq!(page.len(), 1);
    assert_eq!(page.get(index), Some(&air));
    assert_eq!(page.get(254), None);

    assert_eq!(page.remove(index), Some(air));
    assert!(page.is_empty());
    assert_eq!(page.get(index), None);
}

#[test]
fn paletted_page_equality_ignores_palette_id_order_and_unused_entries() {
    let planks = BlockState::new("minecraft:oak_planks").unwrap();
    let bricks = BlockState::new("minecraft:stone_bricks").unwrap();
    let glass = BlockState::new("minecraft:glass").unwrap();

    let mut page_a = PalettedPage::new();
    page_a.insert(0, planks.clone()).unwrap();
    page_a.insert(1, bricks.clone()).unwrap();

    let mut page_b = PalettedPage::new();
    page_b.insert(1, bricks.clone()).unwrap();
    page_b.insert(2, glass).unwrap();
    page_b.insert(0, planks.clone()).unwrap();
    page_b.remove(2);

    assert_ne!(page_a.palette().entries(), page_b.palette().entries());
    assert_eq!(page_a, page_b);

    assert_eq!(page_b.compact(), 1);
    assert_eq!(page_a, page_b);
}

#[test]
fn paletted_page_rejects_out_of_range_indices() {
    let mut page = PalettedPage::new();
    let stone = BlockState::new("minecraft:stone_bricks").unwrap();

    assert_eq!(page.get(4096), None);
    assert_eq!(page.get(u16::MAX), None);
    assert_eq!(page.remove(4096), None);
    assert_eq!(page.remove(u16::MAX), None);
    assert_eq!(
        page.insert(4096, stone.clone()),
        Err(PageIndexError { index: 4096 })
    );
    assert_eq!(
        page.insert(u16::MAX, stone),
        Err(PageIndexError { index: u16::MAX })
    );
    assert!(page.is_empty());
}

#[test]
fn paletted_page_replace_remove_compact_and_capacity_with_block_states() {
    let mut page = PalettedPage::new();
    for i in 0..PAGE_VOLUME {
        let state = BlockState::new("owf:variant")
            .unwrap()
            .with_property("index", i as i32)
            .unwrap();
        assert_eq!(page.insert(i as u16, state), Ok(None));
    }
    assert_eq!(page.len(), PAGE_VOLUME);
    assert_eq!(page.palette().len(), PAGE_VOLUME);

    let replacement = BlockState::new("minecraft:cobblestone").unwrap();
    let old = page.insert(255, replacement.clone()).unwrap().unwrap();
    assert_eq!(old.property("index"), Some(&PropertyValue::Int(255)));
    assert_eq!(page.get(255), Some(&replacement));
    assert_eq!(page.palette().len(), PAGE_VOLUME);
    assert_eq!(page.active_state_count(), PAGE_VOLUME);
    assert_eq!(page.compact(), 0);
}

#[test]
fn paletted_page_overwrites_single_slot_over_65536_times() {
    let mut page = PalettedPage::new();
    for i in 0..70_000u32 {
        let state = BlockState::new("owf:cycle")
            .unwrap()
            .with_property("n", i as i32)
            .unwrap();
        let _ = page.insert(17, state).unwrap();
    }
    assert_eq!(page.len(), 1);
    assert_eq!(page.active_state_count(), 1);
    assert!(page.palette().len() <= PAGE_VOLUME);
    assert_eq!(
        page.try_get(17).unwrap().and_then(|s| s.property("n")),
        Some(&PropertyValue::Int(69_999))
    );
    let before_compact = page.palette().len();
    assert_eq!(page.compact(), before_compact - 1);
    assert_eq!(page.palette().len(), 1);
}
