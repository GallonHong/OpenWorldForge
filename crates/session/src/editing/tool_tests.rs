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

fn gate_spec() -> Json {
    serde_json::from_str(include_str!("../../../../contracts/selection.example.json")).unwrap()
}
fn masked(selection: Json, id: &str) -> Json {
    json!({"action":"masked","selection":selection,"stroke":{"min":[-4,70,0],"max":[4,71,0],"brush":{"id":id}}})
}
fn probe(e: &Editor, spec: Json) -> std::result::Result<Json, String> {
    let spec = serde_json::from_value(spec).unwrap();
    e.selection_probe(e.token, &spec)
        .map(|v| serde_json::to_value(v).unwrap())
}
#[test]
fn masked_gate_protection_and_reopen() {
    let mut e = demo();
    let token = e.token;
    let before = snapshot(&e);
    let s = gate_spec();
    for (i, count) in [12, 14, 14, 13].into_iter().enumerate() {
        let mut part = s.clone();
        part["ops"].as_array_mut().unwrap().truncate(i + 1);
        part["activeBoxId"] = json!(i + 1);
        let result = probe(&e, part).unwrap();
        assert_eq!(result["nonAirCells"], count);
        assert_eq!(result["totalCells"], count);
        assert_eq!(result["pageMasks"].as_array().unwrap().len(), 2);
    }
    assert_eq!(e.token, token);
    assert_eq!(snapshot(&e), before);
    run(
        &mut e,
        json!({"action":"protect","min":[0,70,0],"max":[0,70,0]}),
    )
    .unwrap();
    assert!(probe(&e, s.clone()).unwrap()["conflict"].is_null());
    let brush = masked(s.clone(), "minecraft:glass");
    assert_eq!(run(&mut e, brush.clone()).unwrap().pending, 13);
    assert!(probe(&e, s.clone()).is_err());
    run(&mut e, json!({"action":"cancel"})).unwrap();
    let mut match_request = brush.clone();
    match_request["stroke"]["filter"] = json!({"id":"minecraft:stone_bricks"});
    assert_eq!(run(&mut e, match_request).unwrap().pending, 13);
    commit(&mut e);
    assert_eq!(state(&e, [0, 70, 0]).name(), "gold_block");
    assert_eq!(state(&e, [3, 70, 0]).name(), "glass");
    assert!(state(&e, [3, 71, 0]).is_air());
    let (mut e, _) = Editor::open(snapshot(&e), 0, 127).unwrap();
    run(&mut e, json!({"action":"undo"})).unwrap();
    assert_eq!(state(&e, [3, 70, 0]).name(), "stone_bricks");
    run(&mut e, json!({"action":"unlock"})).unwrap();
    run(
        &mut e,
        json!({"action":"protect","min":[4,70,0],"max":[4,70,0]}),
    )
    .unwrap();
    assert_eq!(probe(&e, s.clone()).unwrap()["conflict"], json!([4, 70, 0]));
    let saved = snapshot(&e);
    assert!(run(&mut e, masked(s, "minecraft:air")).is_err());
    assert_eq!(e.instance_conflict(), Some([4, 70, 0]));
    assert_eq!(saved, snapshot(&e));
}
#[test]
fn masked_copy_holes_air_move_overlap() {
    let mut e = demo();
    let s = json!({"activeBoxId":2,"ops":[
        {"id":1,"mode":"replace","min":[0,78,0],"max":[3,78,0],"nonAirOnly":false},
        {"id":2,"mode":"subtract","min":[2,78,0],"max":[2,78,0],"nonAirOnly":false}
    ]});
    let source = json!({"min":[0,78,0],"max":[3,78,0],"selection":s});
    let orient = json!({"rotation":0,"mirror":"none","include_air":true});
    for (x, id) in [
        (0, "stone"),
        (1, "glass"),
        (2, "dirt"),
        (12, "dirt"),
        (13, "stone"),
    ] {
        put(&mut e, [x, 78, 0], json!({"id":format!("minecraft:{id}")}));
    }
    let copied = run(&mut e, json!({"action":"copy","source":source})).unwrap();
    assert_eq!(copied.clipboard_cells, Some(3));
    assert_eq!(copied.clipboard, Some([4, 1, 1]));
    tool(
        &mut e,
        json!({"mode":"paste","target":[10,78,0],"orientation":orient,"empty":false}),
    )
    .unwrap();
    commit(&mut e);
    assert_eq!(state(&e, [12, 78, 0]).name(), "dirt");
    assert!(state(&e, [13, 78, 0]).is_air());
    assert_eq!(state(&e, [10, 78, 0]).name(), "stone");
    assert!(tool(&mut e,json!({"mode":"array","source":source,"step":[4,0,0],"copies":1,"include_air":true,"empty":false})).is_err());
    tool(
        &mut e,
        json!({"mode":"move","source":source,"delta":[1,0,0],"orientation":orient}),
    )
    .unwrap();
    commit(&mut e);
    assert!(state(&e, [0, 78, 0]).is_air());
    assert_eq!(state(&e, [1, 78, 0]).name(), "stone");
    assert_eq!(state(&e, [2, 78, 0]).name(), "glass");
    run(&mut e, json!({"action":"undo"})).unwrap();
    assert_eq!(state(&e, [2, 78, 0]).name(), "dirt");
    assert_eq!(state(&e, [1, 78, 0]).name(), "glass");
}
#[test]
fn masked_bad_input_is_atomic() {
    let mut e = demo();
    let saved = snapshot(&e);
    let mut spec = gate_spec();
    spec["activeBoxId"] = json!(20);
    assert!(probe(&e, spec.clone()).is_err());
    spec["activeBoxId"] = json!(1);
    spec["ops"][0]["id"] = json!(2);
    assert!(probe(&e, spec).is_err());
    let spec = gate_spec();
    assert!(
        e.selection_probe(e.token + 5, &serde_json::from_value(spec.clone()).unwrap())
            .is_err()
    );
    let mut malformed = masked(spec, "minecraft:glass");
    malformed["stroke"]["pattern"] = json!("line");
    assert!(run(&mut e, malformed).is_err());
    let mut spec = gate_spec();
    spec["ops"][0]["min"] = json!([-65, 70, 0]);
    assert!(run(&mut e, masked(spec, "minecraft:glass")).is_err());
    assert_eq!(e.instance_conflict(), Some([-65, 70, 0]));
    assert_eq!(saved, snapshot(&e));
}

#[test]
fn masked_unfiltered_gate_keeps_corners_posts_and_markers() {
    let mut e = demo();
    let mut s = json!({"activeBoxId":2,"ops":[
        {"id":1,"mode":"replace","min":[-2,71,0],"max":[2,71,0],"nonAirOnly":false},
        {"id":2,"mode":"add","min":[4,70,0],"max":[-4,70,0],"nonAirOnly":false}
    ]});
    assert_eq!(probe(&e, s.clone()).unwrap()["totalCells"], 14);
    assert_eq!(
        run(&mut e, masked(s.clone(), "minecraft:glass"))
            .unwrap()
            .pending,
        14
    );
    commit(&mut e);
    for x in [-3, 3] {
        assert!(state(&e, [x, 71, 0]).is_air());
        assert_eq!(state(&e, [x, 69, 0]).name(), "stone_bricks");
        s["ops"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":x+6,"mode":"add","min":[x,69,0],"max":[x,69,0],"nonAirOnly":false}));
    }
    assert_eq!(probe(&e, s).unwrap()["totalCells"], 16);
    run(&mut e, json!({"action":"undo"})).unwrap();
    for at in [[0, 70, 4], [-3, 71, 4], [3, 71, 4]] {
        put(&mut e, at, json!({"id":"minecraft:diamond_block"}));
    }
    let source = json!({"min":[-4,70,0],"max":[4,71,0],"selection":gate_spec()});
    run(&mut e, json!({"action":"copy","source":source})).unwrap();
    let status=tool(&mut e,json!({"mode":"paste","target":[-4,70,4],"orientation":{"rotation":0,"mirror":"none","include_air":true},"empty":false})).unwrap();
    assert_eq!(status.pending, 13);
    commit(&mut e);
    for at in [[0, 70, 4], [-3, 71, 4], [3, 71, 4]] {
        assert_eq!(state(&e, at).name(), "diamond_block");
    }
    assert_eq!(state(&e, [4, 70, 4]).name(), "stone_bricks");
}
