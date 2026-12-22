use std::collections::BTreeMap;

use owf_world::block::{BlockState, PropertyValue};
use owf_world::tools::{
    BatchOp, BlockFilter, Box3i, Budget, Selection, ToolError, WeightedEntry, WeightedPalette,
    apply_operation,
};

fn air() -> BlockState {
    BlockState::air()
}

fn state(id: &str) -> BlockState {
    BlockState::new(id).unwrap()
}

#[test]
fn filters_fill_air_replace_update_props_and_unchanged_suppression() {
    let budget = Budget::new(1000, 1000);
    let sel = Selection::from_box(Box3i::new([0, 0, 0], [2, 0, 0]).unwrap(), budget).unwrap();

    let mut world = BTreeMap::new();
    world.insert([0, 0, 0], air());
    world.insert([1, 0, 0], state("minecraft:stone_bricks"));
    world.insert(
        [2, 0, 0],
        BlockState::with_properties(
            "minecraft:oak_stairs",
            [
                ("facing", PropertyValue::from("north")),
                ("waterlogged", PropertyValue::Bool(false)),
            ],
        )
        .unwrap(),
    );

    // FillAirOnly modifies only [0,0,0].
    let fill = apply_operation(
        &sel,
        &BatchOp::FillAirOnly(state("minecraft:cobblestone")),
        budget,
        |c| world.get(&c).cloned(),
    )
    .unwrap();
    assert_eq!(fill.len(), 1);
    assert_eq!(fill.intents[0].at, [0, 0, 0]);
    assert_eq!(fill.stats.scanned, 3);
    assert_eq!(fill.stats.matched, 1);

    // Replace with identical state produces 0 intents and records unchanged = 1.
    let noop = apply_operation(
        &sel,
        &BatchOp::Replace {
            filter: BlockFilter::Id(String::from("minecraft:stone_bricks")),
            target: state("minecraft:stone_bricks"),
        },
        budget,
        |c| world.get(&c).cloned(),
    )
    .unwrap();
    assert!(noop.is_empty());
    assert_eq!(noop.stats.matched, 1);
    assert_eq!(noop.stats.unchanged, 1);

    // UpdateProperties preserves untouched `facing` property.
    let mut updates = BTreeMap::new();
    updates.insert(String::from("waterlogged"), PropertyValue::Bool(true));
    let mut props = BTreeMap::new();
    props.insert(String::from("waterlogged"), PropertyValue::Bool(false));
    let updated = apply_operation(
        &sel,
        &BatchOp::UpdateProperties {
            filter: BlockFilter::And(vec![BlockFilter::NonAir, BlockFilter::Properties(props)]),
            updates,
        },
        budget,
        |c| world.get(&c).cloned(),
    )
    .unwrap();
    assert_eq!(updated.len(), 1);
    assert_eq!(updated.intents[0].at, [2, 0, 0]);
    assert_eq!(
        updated.intents[0].state.property("facing"),
        Some(&PropertyValue::from("north"))
    );
    assert_eq!(
        updated.intents[0].state.property("waterlogged"),
        Some(&PropertyValue::Bool(true))
    );

    // Unknown block (None) aborts entire batch.
    world.remove(&[1, 0, 0]);
    assert_eq!(
        apply_operation(&sel, &BatchOp::Set(air()), budget, |c| world
            .get(&c)
            .cloned()),
        Err(ToolError::UnknownBlock { at: [1, 0, 0] })
    );
}

#[test]
fn weighted_brush_is_deterministic_order_independent_and_validates_weights() {
    assert!(WeightedPalette::new(Vec::new()).is_err());
    assert!(
        WeightedPalette::new(vec![WeightedEntry {
            state: state("minecraft:stone"),
            weight: 0,
        }])
        .is_err()
    );

    let p1 = WeightedPalette::new(vec![
        WeightedEntry {
            state: state("minecraft:stone_bricks"),
            weight: 3,
        },
        WeightedEntry {
            state: state("minecraft:mossy_stone_bricks"),
            weight: 1,
        },
        WeightedEntry {
            state: state("minecraft:cracked_stone_bricks"),
            weight: 1,
        },
    ])
    .unwrap();
    let p2 = WeightedPalette::new(vec![
        WeightedEntry {
            state: state("minecraft:cracked_stone_bricks"),
            weight: 1,
        },
        WeightedEntry {
            state: state("minecraft:stone_bricks"),
            weight: 3,
        },
        WeightedEntry {
            state: state("minecraft:mossy_stone_bricks"),
            weight: 1,
        },
    ])
    .unwrap();

    let budget = Budget::new(1000, 1000);
    let sel = Selection::from_box(Box3i::new([-5, 0, -5], [5, 0, 5]).unwrap(), budget).unwrap();

    let b1 = apply_operation(
        &sel,
        &BatchOp::Brush {
            filter: BlockFilter::Air,
            palette: p1,
            seed: 42,
        },
        budget,
        |_| Some(air()),
    )
    .unwrap();
    let b2 = apply_operation(
        &sel,
        &BatchOp::Brush {
            filter: BlockFilter::Air,
            palette: p2,
            seed: 42,
        },
        budget,
        |_| Some(air()),
    )
    .unwrap();
    assert_eq!(b1, b2);
}
