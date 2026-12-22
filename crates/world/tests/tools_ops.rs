use std::collections::BTreeMap;

use owf_world::block::{BlockState, PropertyValue};
use owf_world::tools::{
    ArrayOverlapPolicy, BatchOp, BlockFilter, Box3i, Budget, Clipboard, ClipboardEntry,
    Connectivity, FloodConfig, Mirror, PasteOptions, RotationY, Selection, ToolError, Transform,
    WeightedEntry, WeightedPalette, apply_operation, flood_fill, linear_array, move_selection,
    transform_block_state,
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

#[test]
fn flood_fill_handles_connectivity_leaks_islands_unknown_budget_and_cancel() {
    let bounds = Box3i::new([-2, 0, -2], [2, 0, 2]).unwrap();
    let water = state("minecraft:water");
    let stone = state("minecraft:stone_bricks");

    // 3x3 enclosed cavity with a diagonal air corner at [2,0,2] and an isolated island at [-2,0,-2].
    let mut world = BTreeMap::new();
    for c in bounds.iter_canonical() {
        world.insert(c, stone.clone());
    }
    for c in [
        [0, 0, 0],
        [1, 0, 0],
        [0, 0, 1],
        [1, 0, 1],
        [2, 0, 2],   // diagonal corner touching [1,0,1]
        [-2, 0, -2], // disconnected island
    ] {
        world.insert(c, air());
    }

    // Face6 fills only the 4-cell cavity (does NOT cross diagonal or reach island).
    let cfg6 = FloodConfig {
        bounds,
        connectivity: Connectivity::Face6,
        budget: Budget::new(1000, 1000),
        filter: BlockFilter::Air,
        stop_on_bounds_leak: false,
    };
    let r6 = flood_fill(
        [0, 0, 0],
        water.clone(),
        &cfg6,
        |c| world.get(&c).cloned(),
        || false,
    )
    .unwrap();
    assert_eq!(r6.len(), 4);

    // Full26 reaches diagonal corner [2,0,2] but still NOT the island [-2,0,-2].
    let cfg26 = FloodConfig {
        connectivity: Connectivity::Full26,
        ..cfg6.clone()
    };
    let r26 = flood_fill(
        [0, 0, 0],
        water.clone(),
        &cfg26,
        |c| world.get(&c).cloned(),
        || false,
    )
    .unwrap();
    assert_eq!(r26.len(), 5);

    // stop_on_bounds_leak catches [2,0,2] stepping outside bounds.
    let cfg_leak = FloodConfig {
        stop_on_bounds_leak: true,
        ..cfg26.clone()
    };
    assert!(matches!(
        flood_fill(
            [0, 0, 0],
            water.clone(),
            &cfg_leak,
            |c| world.get(&c).cloned(),
            || false
        ),
        Err(ToolError::OutOfBounds { .. })
    ));

    // Seed outside bounds.
    assert!(matches!(
        flood_fill(
            [9, 0, 0],
            water.clone(),
            &cfg6,
            |c| world.get(&c).cloned(),
            || false
        ),
        Err(ToolError::OutOfBounds { at: [9, 0, 0], .. })
    ));

    // Unknown block inside traversal.
    world.remove(&[1, 0, 1]);
    assert_eq!(
        flood_fill(
            [0, 0, 0],
            water.clone(),
            &cfg6,
            |c| world.get(&c).cloned(),
            || false
        ),
        Err(ToolError::UnknownBlock { at: [1, 0, 1] })
    );

    // Cancellation and scan/output budgets.
    world.insert([1, 0, 1], air());
    let mut ticks = 0usize;
    assert!(matches!(
        flood_fill(
            [0, 0, 0],
            water.clone(),
            &cfg6,
            |c| world.get(&c).cloned(),
            || {
                ticks += 1;
                ticks > 2
            }
        ),
        Err(ToolError::Cancelled { .. })
    ));
    let tiny_out = FloodConfig {
        budget: Budget::new(100, 2),
        ..cfg6.clone()
    };
    assert!(matches!(
        flood_fill(
            [0, 0, 0],
            water.clone(),
            &tiny_out,
            |c| world.get(&c).cloned(),
            || false
        ),
        Err(ToolError::OutputBudgetExceeded { limit: 2, .. })
    ));

    // Large flat plane across pages (non-recursive 64x1x64 = 4096 cells).
    let plane_bounds = Box3i::new([-32, 0, -32], [31, 0, 31]).unwrap();
    let plane_cfg = FloodConfig {
        bounds: plane_bounds,
        connectivity: Connectivity::Face6,
        budget: Budget::new(20_000, 10_000),
        filter: BlockFilter::Air,
        stop_on_bounds_leak: false,
    };
    let plane_res = flood_fill([0, 0, 0], water, &plane_cfg, |_| Some(air()), || false).unwrap();
    assert_eq!(plane_res.len(), 64 * 64);
    assert_eq!(plane_res.stats.touched_pages, 16);
}

#[test]
fn clipboard_preserves_air_vs_holes_and_move_handles_overlap_safely() {
    let budget = Budget::new(10_000, 10_000);
    let stone = state("minecraft:stone_bricks");
    let glass = state("minecraft:glass");

    // Irregular selection: [0,0,0] stone, [1,0,0] explicit air, [2,0,0] is a hole (unselected).
    let mut world = BTreeMap::new();
    for x in -1..=6 {
        world.insert([x, 0, 0], air());
    }
    world.insert([0, 0, 0], stone.clone());
    world.insert([1, 0, 0], air());
    world.insert([2, 0, 0], glass.clone());
    world.insert([3, 0, 0], glass.clone());

    let sel = Selection::from_coords([[0, 0, 0], [1, 0, 0]], budget).unwrap();
    let clip = Clipboard::copy(&sel, [0, 0, 0], budget, |c| world.get(&c).cloned()).unwrap();
    assert_eq!(clip.entries.len(), 2);

    // Paste with include_air = true overwrites glass at [3,0,0] with explicit air.
    let pasted = clip
        .paste([2, 0, 0], PasteOptions::default(), budget, |c| {
            world.get(&c).cloned()
        })
        .unwrap();
    assert_eq!(pasted.len(), 2);
    assert_eq!(pasted.intents[0].at, [2, 0, 0]);
    assert_eq!(pasted.intents[0].state, stone);
    assert_eq!(pasted.intents[1].at, [3, 0, 0]);
    assert_eq!(pasted.intents[1].state, air());

    // Paste with only_into_air skips occupied [2,0,0] and [3,0,0].
    let skipped = clip
        .paste(
            [2, 0, 0],
            PasteOptions {
                include_air: false,
                only_into_air: true,
                transform: Transform::identity(),
                bounds: None,
            },
            budget,
            |c| world.get(&c).cloned(),
        )
        .unwrap();
    assert!(skipped.is_empty());

    // Overlapping move: shift [0,0,0]..=[1,0,0] right by +1 onto [1,0,0]..=[2,0,0].
    // [0,0,0] (stone) -> air, [1,0,0] (glass) -> stone (single intent despite overlap!), [2,0,0] (air) -> glass.
    world.insert([1, 0, 0], glass.clone());
    world.insert([2, 0, 0], air());
    let move_sel = Selection::from_coords([[0, 0, 0], [1, 0, 0]], budget).unwrap();
    let moved = move_selection(
        &move_sel,
        [0, 0, 0],
        [1, 0, 0],
        PasteOptions::default(),
        budget,
        |c| world.get(&c).cloned(),
    )
    .unwrap();
    assert_eq!(moved.intents.len(), 3);
    let mut map = BTreeMap::new();
    for intent in &moved.intents {
        assert!(map.insert(intent.at, intent.state.clone()).is_none());
    }
    assert_eq!(map.get(&[0, 0, 0]), Some(&air()));
    assert_eq!(map.get(&[1, 0, 0]), Some(&stone));
    assert_eq!(map.get(&[2, 0, 0]), Some(&glass));

    // Out-of-bounds rejects entire move.
    let tight_bounds = Box3i::new([0, 0, 0], [1, 0, 0]).unwrap();
    assert!(matches!(
        move_selection(
            &move_sel,
            [0, 0, 0],
            [1, 0, 0],
            PasteOptions {
                bounds: Some(tight_bounds),
                ..PasteOptions::default()
            },
            budget,
            |c| world.get(&c).cloned(),
        ),
        Err(ToolError::OutOfBounds { .. })
    ));

    // Transform relative inverse sanity.
    let t = Transform {
        rotation: RotationY::Deg90,
        mirror: Mirror::X,
        offset: [0, 0, 0],
    };
    let rel = [3, -2, 5];
    assert_eq!(
        t.apply_inverse_relative(t.apply_relative(rel).unwrap()),
        Ok(rel)
    );
}

#[test]
fn directional_block_state_transforms_and_linear_array() {
    let stair = BlockState::with_properties(
        "minecraft:oak_stairs",
        [
            ("facing", PropertyValue::from("north")),
            ("half", PropertyValue::from("top")),
            ("shape", PropertyValue::from("inner_left")),
        ],
    )
    .unwrap();
    let log =
        BlockState::with_properties("minecraft:oak_log", [("axis", PropertyValue::from("x"))])
            .unwrap();
    let door = BlockState::with_properties(
        "minecraft:oak_door",
        [
            ("facing", PropertyValue::from("east")),
            ("hinge", PropertyValue::from("left")),
        ],
    )
    .unwrap();
    let fence = BlockState::with_properties(
        "minecraft:oak_fence",
        [
            ("north", PropertyValue::Bool(true)),
            ("east", PropertyValue::Bool(false)),
            ("south", PropertyValue::Bool(false)),
            ("west", PropertyValue::Bool(true)),
        ],
    )
    .unwrap();
    let sign =
        BlockState::with_properties("minecraft:oak_sign", [("rotation", PropertyValue::Int(7))])
            .unwrap();

    // 4x Deg90 restores every directional block.
    for original in [&stair, &log, &door, &fence] {
        let mut cur = original.clone();
        for _ in 0..4 {
            let (next, warnings) =
                transform_block_state(&cur, RotationY::Deg90, Mirror::None, [0, 0, 0]);
            assert!(warnings.is_empty());
            cur = next;
        }
        assert_eq!(&cur, original);
    }

    // 2x MirrorX and 2x MirrorZ restore state.
    for mirror in [Mirror::X, Mirror::Z] {
        for original in [&stair, &log, &door, &fence] {
            let (once, _) = transform_block_state(original, RotationY::Deg0, mirror, [0, 0, 0]);
            let (twice, _) = transform_block_state(&once, RotationY::Deg0, mirror, [0, 0, 0]);
            assert_eq!(&twice, original);
        }
    }

    // Forward + inverse transform restores state.
    let (fwd, _) = transform_block_state(&stair, RotationY::Deg90, Mirror::X, [1, 2, 3]);
    assert_eq!(fwd.property("facing"), Some(&PropertyValue::from("east")));
    assert_eq!(
        fwd.property("shape"),
        Some(&PropertyValue::from("inner_right"))
    );
    let (unrot, _) = transform_block_state(&fwd, RotationY::Deg270, Mirror::None, [1, 2, 3]);
    let (restored, _) = transform_block_state(&unrot, RotationY::Deg0, Mirror::X, [1, 2, 3]);
    assert_eq!(restored, stair);

    // Unknown numeric directional property preserved with warning.
    let (sign_rot, sign_warn) =
        transform_block_state(&sign, RotationY::Deg90, Mirror::None, [5, 6, 7]);
    assert_eq!(sign_rot, sign);
    assert_eq!(sign_warn.len(), 1);
    assert_eq!(sign_warn[0].at, Some([5, 6, 7]));
    assert_eq!(sign_warn[0].property.as_deref(), Some("rotation"));

    // Linear array: valid repetition across pages, overlap Reject / KeepFirst / KeepLast, step overflow.
    let budget = Budget::new(1000, 1000);
    let clip = Clipboard {
        entries: vec![
            ClipboardEntry {
                offset: [0, 0, 0],
                state: state("minecraft:stone_bricks"),
            },
            ClipboardEntry {
                offset: [1, 0, 0],
                state: state("minecraft:glass"),
            },
        ],
    };

    let arr = linear_array(
        &clip,
        [14, 0, 0],
        3,
        [2, 0, 0],
        PasteOptions::default(),
        ArrayOverlapPolicy::Reject,
        budget,
        |_| Some(air()),
    )
    .unwrap();
    assert_eq!(arr.len(), 6);
    assert_eq!(arr.touched_pages, vec![[0, 0, 0], [1, 0, 0]]);

    // Overlapping step=1 collides stone_bricks and glass at [15,0,0].
    assert!(matches!(
        linear_array(
            &clip,
            [14, 0, 0],
            2,
            [1, 0, 0],
            PasteOptions::default(),
            ArrayOverlapPolicy::Reject,
            budget,
            |_| Some(air()),
        ),
        Err(ToolError::ConflictingIntent { at: [15, 0, 0] })
    ));

    let keep_first = linear_array(
        &clip,
        [14, 0, 0],
        2,
        [1, 0, 0],
        PasteOptions::default(),
        ArrayOverlapPolicy::KeepFirst,
        budget,
        |_| Some(air()),
    )
    .unwrap();
    assert_eq!(
        keep_first
            .intents
            .iter()
            .find(|i| i.at == [15, 0, 0])
            .unwrap()
            .state,
        state("minecraft:glass")
    );

    let keep_last = linear_array(
        &clip,
        [14, 0, 0],
        2,
        [1, 0, 0],
        PasteOptions::default(),
        ArrayOverlapPolicy::KeepLast,
        budget,
        |_| Some(air()),
    )
    .unwrap();
    assert_eq!(
        keep_last
            .intents
            .iter()
            .find(|i| i.at == [15, 0, 0])
            .unwrap()
            .state,
        state("minecraft:stone_bricks")
    );

    // Step overflow & count == 0 rejected.
    assert!(matches!(
        linear_array(
            &clip,
            [i32::MAX, 0, 0],
            2,
            [1, 0, 0],
            PasteOptions::default(),
            ArrayOverlapPolicy::Reject,
            budget,
            |_| Some(air()),
        ),
        Err(ToolError::CoordinateOverflow { .. })
    ));
    assert!(matches!(
        linear_array(
            &clip,
            [0, 0, 0],
            0,
            [1, 0, 0],
            PasteOptions::default(),
            ArrayOverlapPolicy::Reject,
            budget,
            |_| Some(air()),
        ),
        Err(ToolError::InvalidParameter { .. })
    ));
}
