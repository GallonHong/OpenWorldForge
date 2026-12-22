use super::*;
use serde_json::{Value as Json, json};
fn demo() -> Editor {
    Editor::open(vec![0], i32::MIN, i32::MAX).unwrap().0
}
fn run(e: &mut Editor, action: Json) -> Result<Status> {
    e.run(e.token, serde_json::from_value(action).unwrap())
        .map(|view| view.edit.unwrap())
}
fn tool(e: &mut Editor, request: Json) -> Result<Status> {
    run(e, json!({"action":"tool","tool":request}))
}
fn commit(e: &mut Editor) {
    e.run(e.token, Action::Commit).unwrap();
}
fn state(e: &Editor, at: [i32; 3]) -> &BlockState {
    &e.current.states[tools::known(&e.current, at).unwrap() as usize]
}
fn put(e: &mut Editor, at: [i32; 3], brush: Json) {
    run(
        e,
        json!({"action":"preview","stroke":{"min":at,"max":at,"brush":brush}}),
    )
    .unwrap();
    commit(e);
}
fn snapshot(e: &Editor) -> Vec<u8> {
    e.export(e.token).unwrap()
}

#[test]
fn full_sequence_is_independent_of_clipboard_and_redo_survives_reopen() {
    let mut e = demo();
    let example: Vec<Json> =
        serde_json::from_str(include_str!("../../../../contracts/tools.example.json")).unwrap();
    let mut counts = Vec::new();
    let pristine = snapshot(&e);
    for (i, action) in example.into_iter().enumerate() {
        let status = run(&mut e, action).unwrap();
        if i == 0 {
            assert_eq!(status.clipboard, Some([5, 1, 1]));
            assert!(!status.dirty);
            assert_eq!(pristine, snapshot(&e));
        }
        if status.pending != 0 {
            counts.push(status.pending);
            assert!(e.export(e.token).is_err());
        }
    }
    assert_eq!(counts, [5, 2, 10, 5]);
    assert_eq!(state(&e, [0, 72, -2]).id(), "minecraft:air");
    for z in -1..=3 {
        for x in [0, 3, 6] {
            assert_eq!(
                state(&e, [x, 72, z]).name(),
                if x == 3 { "glass" } else { "stone_bricks" }
            );
        }
    }
    e.run(e.token, Action::Undo).unwrap();
    let (mut restored, p) = Editor::open(snapshot(&e), 0, 127).unwrap();
    assert!(p.edit.unwrap().clipboard.is_none());
    assert_eq!(state(&restored, [3, 72, 1]).name(), "stone_bricks");
    restored.run(restored.token, Action::Redo).unwrap();
    assert_eq!(state(&restored, [3, 72, 1]).name(), "glass");
    for _ in 0..4 {
        restored.run(restored.token, Action::Undo).unwrap();
    }
    assert_eq!(state(&restored, [0, 72, 0]).name(), "air");
    assert_eq!(state(&restored, [-2, 71, 0]).name(), "stone_bricks");
}
#[test]
fn frozen_copy_mirrors_then_rotates_coordinates_and_properties() {
    let mut e = demo();
    let a = [0, 74, 0];
    put(
        &mut e,
        a,
        json!({"id":"minecraft:oak_stairs","properties":{"facing":"east","shape":"inner_left"}}),
    );
    put(
        &mut e,
        [1, 74, 0],
        json!({"id":"minecraft:oak_log","properties":{"axis":"x"}}),
    );
    run(
        &mut e,
        json!({"action":"copy","source":{"min":a,"max":[1,74,0]}}),
    )
    .unwrap();
    put(&mut e, a, json!({"id":"minecraft:air"}));
    let request = json!({"mode":"paste","target":[-1,74,0],"orientation":{"rotation":90,"mirror":"x"},"empty":true});
    let preview = tool(&mut e, request.clone()).unwrap();
    assert_eq!(preview.destination, Some([[-1, 74, 0], [-1, 74, 1]]));
    assert_eq!(state(&e, [-1, 74, 1]).name(), "air");
    e.run(e.token, Action::Cancel).unwrap();
    tool(&mut e, request).unwrap();
    commit(&mut e);
    let stair = state(&e, [-1, 74, 1]);
    assert_eq!(stair.name(), "oak_stairs");
    assert_eq!(
        stair.property("facing"),
        Some(&PropertyValue::String("north".into()))
    );
    assert_eq!(
        stair.property("shape"),
        Some(&PropertyValue::String("inner_right".into()))
    );
    assert_eq!(
        state(&e, [-1, 74, 0]).property("axis"),
        Some(&PropertyValue::String("z".into()))
    );
}
#[test]
fn protected_source_and_targets_bounds_and_bad_arrays_are_atomic() {
    let mut e = demo();
    let source = json!({"min":[-2,71,0],"max":[2,71,0]});
    let copy = json!({"action":"copy","source":source});
    run(&mut e, copy).unwrap();
    e.run(
        e.token,
        Action::Protect {
            min: [0, 71, 0],
            max: [0, 72, 0],
        },
    )
    .unwrap();
    // Translating the identical row by one leaves the locked center untouched.
    assert_eq!(
        tool(
            &mut e,
            json!({"mode":"move","source":source,"delta":[1,0,0],"orientation":{}})
        )
        .unwrap()
        .pending,
        2
    );
    e.run(e.token, Action::Cancel).unwrap();
    let before = snapshot(&e);
    let token = e.token;
    for request in [
        json!({"mode":"move","source":source,"delta":[0,0,1],"orientation":{}}),
        json!({"mode":"paste","target":[-2,72,0],"empty":false,"orientation":{}}),
        json!({"mode":"paste","target":[61,74,0],"empty":false,"orientation":{}}),
        json!({"mode":"paste","target":[0,74,0],"empty":false,"orientation":{"rotation":45}}),
        json!({"mode":"array","source":source,"copies":3,"step":[1,0,0],"empty":false,"include_air":false}),
        json!({"mode":"array","source":source,"copies":257,"step":[0,1,0],"empty":false,"include_air":false}),
        json!({"mode":"array","source":source,"copies":3,"step":[0,0,i32::MAX],"empty":false,"include_air":false}),
        json!({"mode":"flood","source":source,"seed":[0,71,0],"brush":{"id":"minecraft:glass"},"diagonal":false,"strict":false}),
    ] {
        assert!(tool(&mut e, request).is_err());
        assert_eq!(snapshot(&e), before);
        assert_eq!(e.token, token);
    }
    e.run(e.token, Action::Slice { low: 70, high: 71 }).unwrap();
    assert!(
        tool(
            &mut e,
            json!({"mode":"paste","target":[0,74,0],"empty":false,"orientation":{}})
        )
        .is_err()
    );
}
#[test]
fn flood_uses_the_seed_state_connectivity_and_leak_policy() {
    let mut e = demo();
    for p in [[0, 75, 0], [1, 76, 1], [3, 75, 0]] {
        put(&mut e, p, json!({"id":"minecraft:gold_block"}));
    }
    let flood = |diagonal, strict| json!({"mode":"flood","source":{"min":[0,75,0],"max":[3,77,2]},"seed":[0,75,0],"brush":{"id":"minecraft:glass"},"diagonal":diagonal,"strict":strict});
    assert!(tool(&mut e, flood(false, true)).is_err());
    assert_eq!(tool(&mut e, flood(false, false)).unwrap().pending, 1);
    e.run(e.token, Action::Cancel).unwrap();
    assert_eq!(tool(&mut e, flood(true, false)).unwrap().pending, 2);
    commit(&mut e);
    assert_eq!(state(&e, [3, 75, 0]).name(), "gold_block");
}
#[test]
fn air_mask_and_only_empty_do_not_erase_occupied_cells() {
    let mut e = demo();
    run(
        &mut e,
        json!({"action":"copy","source":{"min":[0,70,0],"max":[0,72,0]}}),
    )
    .unwrap();
    let paste = |air, empty| json!({"mode":"paste","target":[3,67,0],"orientation":{"include_air":air},"empty":empty});
    assert!(tool(&mut e, paste(true, true)).is_err());
    assert_eq!(tool(&mut e, paste(false, false)).unwrap().pending, 2);
    e.run(e.token, Action::Cancel).unwrap();
    assert_eq!(tool(&mut e, paste(true, false)).unwrap().pending, 3);
    commit(&mut e);
    assert_eq!(state(&e, [3, 69, 0]).name(), "air");
}
#[test]
fn directional_unknowns_warn_and_corrupt_patches_never_publish() {
    let mut e = demo();
    put(
        &mut e,
        [0, 74, 0],
        json!({"id":"minecraft:oak_stairs","properties":{"weirdo_direction":3}}),
    );
    let status=tool(&mut e,json!({"mode":"move","source":{"min":[0,74,0],"max":[0,74,0]},"delta":[1,0,0],"orientation":{"rotation":90}})).unwrap();
    assert!(status.warning.unwrap().contains("weirdo_direction"));
    commit(&mut e);
    let bytes = snapshot(&e);
    let mut h: Json = serde_json::from_slice(&bytes[9..]).unwrap();
    for writes in [
        json!([[0, 74, 0, -1]]),
        json!([[64, 74, 0, 0]]),
        json!([[0, 74, 0, 0], [0, 74, 0, 0]]),
    ] {
        h["steps"][1]["writes"] = writes;
        let mut corrupt = bytes[..9].to_vec();
        corrupt.extend(serde_json::to_vec(&h).unwrap());
        assert!(Editor::open(corrupt, 0, 127).is_err());
    }
}

#[test]
fn selection_tools_copy_move_overlap_array_and_protect_entities() {
    use owf_formats::structure::{BedrockPaletteEntry, NbtRoot, NbtValue, write_le_root};

    let ver = bridge::default_bedrock_version();
    let air = BedrockPaletteEntry::new("minecraft:air", vec![], ver).unwrap();
    let chest_b = BedrockPaletteEntry::new(
        "minecraft:chest",
        vec![(String::from("facing_direction"), NbtValue::Int(2))],
        ver,
    )
    .unwrap();
    let make_struct = |size: [i32; 3], primary: Vec<i32>, pos_data: Vec<(String, NbtValue)>| {
        let vol = (size[0] * size[1] * size[2]) as usize;
        let mut default_fields = vec![(
            String::from("block_palette"),
            NbtValue::List {
                elem_type: 10,
                items: vec![
                    NbtValue::Compound(air.raw_fields().to_vec()),
                    NbtValue::Compound(chest_b.raw_fields().to_vec()),
                ],
            },
        )];
        if !pos_data.is_empty() {
            default_fields.push((
                String::from("block_position_data"),
                NbtValue::Compound(pos_data),
            ));
        }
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
                    String::from("structure_world_origin"),
                    NbtValue::List {
                        elem_type: 3,
                        items: vec![NbtValue::Int(0), NbtValue::Int(0), NbtValue::Int(0)],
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
                                        items: primary.into_iter().map(NbtValue::Int).collect(),
                                    },
                                    NbtValue::List {
                                        elem_type: 3,
                                        items: vec![NbtValue::Int(-1); vol],
                                    },
                                ],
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

    // 8x1x1 Bedrock scene with one chest carrying a custom name at [0,0,0].
    let mut primary = vec![0; 8];
    primary[0] = 1;
    let chest_entry = NbtValue::Compound(vec![(
        String::from("block_entity_data"),
        NbtValue::Compound(vec![
            (String::from("id"), NbtValue::String(String::from("Chest"))),
            (String::from("x"), NbtValue::Int(0)),
            (String::from("y"), NbtValue::Int(0)),
            (String::from("z"), NbtValue::Int(0)),
            (
                String::from("CustomName"),
                NbtValue::String(String::from("移动箱")),
            ),
        ]),
    )]);
    let (mut e, _) = Editor::open(
        make_struct([8, 1, 1], primary, vec![(String::from("0"), chest_entry)]),
        i32::MIN,
        i32::MAX,
    )
    .unwrap();

    // Ordinary brush still cannot overwrite the chest entity.
    assert!(
        run(
            &mut e,
            json!({"action":"preview","stroke":{"min":[0,0,0],"max":[0,0,0],"brush":{"id":"minecraft:glass"}}})
        )
        .is_err()
    );

    // Move overlapping region [0..=1, 0, 0] -> [1..=2, 0, 0] moves entity cleanly without duplicating.
    tool(
        &mut e,
        json!({"mode":"move","source":{"min":[0,0,0],"max":[1,0,0]},"delta":[1,0,0],"orientation":{"rotation":0}}),
    )
    .unwrap();
    commit(&mut e);
    assert!(!e.live_entities.contains_key(&[0, 0, 0]));
    assert!(e.live_entities.contains_key(&[1, 0, 0]));
    let moved_fields = e.live_entities[&[1, 0, 0]].decode_bedrock().unwrap();
    assert_eq!(entity::get_int(&moved_fields, "x"), Some(1));
    assert_eq!(entity::get_str(&moved_fields, "CustomName"), Some("移动箱"));

    // Linear array copies chest to [3,0,0] and [5,0,0] with updated coordinates.
    tool(
        &mut e,
        json!({"mode":"array","source":{"min":[1,0,0],"max":[1,0,0]},"step":[2,0,0],"copies":2,"include_air":false,"empty":true}),
    )
    .unwrap();
    commit(&mut e);
    for x in [1, 3, 5] {
        let f = e.live_entities[&[x, 0, 0]].decode_bedrock().unwrap();
        assert_eq!(entity::get_int(&f, "x"), Some(x));
        assert_eq!(entity::get_str(&f, "CustomName"), Some("移动箱"));
    }

    // Copy & paste to [7,0,0] with 90° rotation updates entity coordinate and protects target.
    run(
        &mut e,
        json!({"action":"copy","source":{"min":[1,0,0],"max":[1,0,0]}}),
    )
    .unwrap();
    tool(
        &mut e,
        json!({"mode":"paste","target":[7,0,0],"orientation":{"rotation":90},"empty":true}),
    )
    .unwrap();
    commit(&mut e);
    let pasted_f = e.live_entities[&[7, 0, 0]].decode_bedrock().unwrap();
    assert_eq!(entity::get_int(&pasted_f, "x"), Some(7));
    // An occupied, non-entity cell must not acquire inventory when the
    // corresponding block write is skipped by "only into air".
    put(&mut e, [6, 0, 0], json!({"id":"minecraft:glass"}));
    for request in [
        json!({"mode":"paste","target":[6,0,0],"orientation":{},"empty":true}),
        json!({"mode":"array","source":{"min":[5,0,0],"max":[5,0,0]},"step":[1,0,0],"copies":1,"include_air":false,"empty":true}),
    ] {
        assert!(tool(&mut e, request).is_err());
        assert!(!e.live_entities.contains_key(&[6, 0, 0]));
    }
    // Pasting over existing entity at [5,0,0] is rejected.
    assert!(
        tool(
            &mut e,
            json!({"mode":"paste","target":[5,0,0],"orientation":{"rotation":0},"empty":false})
        )
        .is_err()
    );
}

#[test]
fn sparse_65536_cell_asset_with_multiple_entities_stays_within_budget() {
    use owf_formats::structure::{BedrockPaletteEntry, NbtRoot, NbtValue, write_le_root};
    let ver = bridge::default_bedrock_version();
    let air = BedrockPaletteEntry::new("minecraft:air", vec![], ver).unwrap();
    let sign_b = BedrockPaletteEntry::new(
        "minecraft:standing_sign",
        vec![(String::from("ground_sign_direction"), NbtValue::Int(0))],
        ver,
    )
    .unwrap();
    // 64 x 16 x 64 = 65,536 cells, sparse: only 16 signs populated.
    let vol = 64 * 16 * 64;
    let mut primary = vec![-1i32; vol];
    let mut pos_data = Vec::new();
    for i in 0..16 {
        let x = i * 4;
        let idx = x * (16 * 64);
        primary[idx] = 1;
        pos_data.push((
            idx.to_string(),
            NbtValue::Compound(vec![(
                String::from("block_entity_data"),
                NbtValue::Compound(vec![
                    (String::from("id"), NbtValue::String(String::from("Sign"))),
                    (String::from("x"), NbtValue::Int(x as i32)),
                    (String::from("y"), NbtValue::Int(0)),
                    (String::from("z"), NbtValue::Int(0)),
                    (
                        String::from("FrontText"),
                        NbtValue::Compound(vec![(
                            String::from("Text"),
                            NbtValue::String(format!("标志 #{i}")),
                        )]),
                    ),
                ]),
            )]),
        ));
    }
    let bytes = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            (String::from("format_version"), NbtValue::Int(1)),
            (
                String::from("size"),
                NbtValue::List {
                    elem_type: 3,
                    items: vec![NbtValue::Int(64), NbtValue::Int(16), NbtValue::Int(64)],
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
                                    items: primary.into_iter().map(NbtValue::Int).collect(),
                                },
                                NbtValue::List {
                                    elem_type: 3,
                                    items: vec![NbtValue::Int(-1); vol],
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
                                        items: vec![
                                            NbtValue::Compound(air.raw_fields().to_vec()),
                                            NbtValue::Compound(sign_b.raw_fields().to_vec()),
                                        ],
                                    },
                                ),
                                (
                                    String::from("block_position_data"),
                                    NbtValue::Compound(pos_data),
                                ),
                            ]),
                        )]),
                    ),
                ]),
            ),
        ],
    })
    .unwrap();
    let mut e = demo();
    let meta = e
        .import_asset(e.token, String::from("sparse64k.mcstructure"), bytes)
        .unwrap();
    assert_eq!(meta.entity_count, 16);
    assert_eq!(meta.block_count, 16);
    assert!(meta.byte_cost < asset::MAX_ASSET_BYTES);
}
