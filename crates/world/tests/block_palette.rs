use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use owf_world::block::{BlockState, BlockStateError, PropertyValue};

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
