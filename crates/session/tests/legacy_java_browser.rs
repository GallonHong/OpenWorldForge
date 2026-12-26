//! Synthetic Java 1.12 Anvil records. No source folder or game save is opened.
use owf_formats::structure::{NbtRoot, NbtValue as N, write_be_root};
use owf_session::{
    editing::{Action, Editor},
    world_browser::Browser,
};
use serde_json::{Value, json};

fn frame(header: Value, body: &[u8]) -> Vec<u8> {
    let header = serde_json::to_vec(&header).unwrap();
    let mut frame = (header.len() as u32).to_le_bytes().to_vec();
    frame.extend(header);
    frame.extend(body);
    frame
}

fn browser() -> Browser {
    let b = Browser::default();
    b.open(&frame(
        json!({"generation":1,"bedrock":false,"files":[]}),
        &[],
    ))
    .unwrap();
    b
}

// Y=65 and Z=-1. Adjacent even and odd X slots exercise both nibbles.
// A numerically known chest has an old entity; Add changes 1:3 into 257:3.
fn record(x: i32, version: i32, lossy: bool) -> Vec<u8> {
    fixture(
        x,
        version,
        if lossy {
            Fixture::Unsafe
        } else {
            Fixture::Plain
        },
    )
}
enum Fixture {
    Plain,
    Unsafe,
    PlayerHead,
    ShortAdd,
    EdgeStair,
}
fn fixture(x: i32, version: i32, kind: Fixture) -> Vec<u8> {
    let mut ids = vec![0; 4096];
    let mut data = vec![0; 2048];
    let mut add = vec![0; 2048];
    let start = 256 + 15 * 16 + 12;
    ids[start] = 1;
    ids[start + 1] = 20;
    let mut entities = vec![];
    if matches!(kind, Fixture::Unsafe) {
        ids[start + 2] = 54;
        ids[start + 3] = 1;
        data[(start + 2) / 2] = 0x32;
        add[(start + 2) / 2] = 0x10;
        entities.push(N::Compound(vec![
            ("id".into(), N::String("minecraft:chest".into())),
            ("x".into(), N::Int(16 * x + 14)),
            ("y".into(), N::Int(65)),
            ("z".into(), N::Int(-1)),
            ("CustomName".into(), N::String("never-copy-old-nbt".into())),
            (
                "Items".into(),
                N::List {
                    elem_type: 10,
                    items: vec![],
                },
            ),
        ]));
    }
    if matches!(kind, Fixture::EdgeStair) {
        // Facing east, exactly on the positive-X chunk edge.
        ids[start + 3] = 53;
    }
    if matches!(kind, Fixture::ShortAdd) {
        add.pop();
    }
    if matches!(kind, Fixture::PlayerHead) {
        ids[start + 2] = 144u8 as i8;
        data[(start + 2) / 2] = 1;
        entities.push(N::Compound(vec![
            ("id".into(), N::String("minecraft:skull".into())),
            ("x".into(), N::Int(16 * x + 14)),
            ("y".into(), N::Int(65)),
            ("z".into(), N::Int(-1)),
            ("SkullType".into(), N::Byte(3)),
            ("Rot".into(), N::Byte(7)),
            (
                "Owner".into(),
                N::Compound(vec![(
                    "Name".into(),
                    N::String("never-copy-old-profile".into()),
                )]),
            ),
        ]));
    }
    let section = N::Compound(vec![
        ("Y".into(), N::Byte(4)),
        ("Blocks".into(), N::ByteArray(ids)),
        ("Data".into(), N::ByteArray(data)),
        ("Add".into(), N::ByteArray(add)),
    ]);
    let level = N::Compound(vec![
        ("xPos".into(), N::Int(x)),
        ("zPos".into(), N::Int(-1)),
        ("TerrainPopulated".into(), N::Byte(1)),
        ("LightPopulated".into(), N::Byte(1)),
        (
            "Sections".into(),
            N::List {
                elem_type: 10,
                items: vec![section],
            },
        ),
        (
            "TileEntities".into(),
            N::List {
                elem_type: 10,
                items: entities,
            },
        ),
    ]);
    let raw = write_be_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            ("DataVersion".into(), N::Int(version)),
            ("Level".into(), level),
        ],
    })
    .unwrap();
    let mut result = ((raw.len() + 1) as u32).to_be_bytes().to_vec();
    result.push(3);
    result.extend(raw);
    result
}

fn request(raw: &[u8], generation: u64, mesh: bool, selection: Value) -> Vec<u8> {
    frame(
        json!({"generation":generation,"token":1,"center":[-1,-1],"mesh":mesh,
        "records":[[[-1,-1],raw.len()]],"extract":selection}),
        raw,
    )
}
fn row() -> Value {
    json!({"generation":2,"bounds":[[-5,65,-1],[-1,65,-1]],"subtract":[]})
}
fn check_restricted(output: &Value, first: usize) {
    let issues = output["restricted"].as_array().unwrap();
    assert_eq!(issues.len(), 2);
    for (offset, issue) in issues.iter().enumerate() {
        let slot = first + offset;
        assert_eq!(issue[0], slot);
        assert!(issue[1].as_str().unwrap().starts_with("旧版"));
        let cell = &output["cells"][slot];
        assert_eq!(cell[0], slot);
        assert_ne!(cell[1], 0);
        if offset == 1 {
            let id = cell[1].as_u64().unwrap() as usize;
            assert_eq!(output["palette"][id]["id"], "owf:legacy_257_3");
        }
    }
    assert_eq!(output["entities"], json!([]));
    assert_eq!(output["holes"], json!([]));
    assert!(output.get("nativeProof").is_none());
}

#[test]
fn negative_column_is_read_only_and_never_substitutes_air_for_legacy_states() {
    for version in [1139, 1241, 1343] {
        let raw = record(-1, version, true);
        let b = browser();
        let background = b
            .surface(&request(&raw, 2, false, Value::Null), |_| false)
            .unwrap();
        let current = b.window(&request(&raw, 2, true, Value::Null)).unwrap();
        for s in [&background, &current] {
            let tile = &s.tiles[4];
            assert_eq!(tile.status, "loaded", "{:?}", tile.diagnostic);
            assert_eq!(tile.top[255], 65);
            assert_eq!(s.palette[usize::from(tile.ids[255])], "owf:legacy_257_3");
            assert_eq!(s.palette[usize::from(tile.ids[252])], "minecraft:stone");
            assert_eq!(s.palette[usize::from(tile.ids[253])], "minecraft:glass");
            assert_eq!(tile.top[251], i32::MIN);
        }
        let view = serde_json::to_value(current).unwrap();
        assert!(view["preview"].is_object() && view["preview"].get("edit").is_none());
        let pick = |generation, selection| {
            serde_json::to_value(
                b.window(&request(&raw, generation, false, selection))
                    .unwrap(),
            )
            .unwrap()
        };
        let strict = pick(3, row());
        let err = strict["extraction"]["Err"].as_str().unwrap();
        assert!(err.contains("旧版") && err.contains("-2, 65, -1"), "{err}");
        let mut geometry = row();
        geometry["geometry"] = json!(true);
        geometry["mode"] = json!("lossless");
        let out = pick(4, geometry);
        check_restricted(&out["extraction"]["Ok"], 3);
        assert!(!out.to_string().contains("never-copy-old-nbt"));
        let mut observed = row();
        observed["observe"] = json!(true);
        let out = pick(5, observed);
        let obs = &out["observation"]["Ok"];
        assert_eq!(obs["cells"], json!([[0, 0], [1, 1], [2, 2]]));
        assert_eq!(obs["holes"], json!([]));
        assert_eq!(obs["blocked"][0][0], 3);
        assert_eq!(obs["blocked"][1][0], 4);
        let mut sub = row();
        sub["subtract"] = json!([[[-2, 65, -1], [-2, 65, -1]]]);
        let out = pick(6, sub.clone());
        let err = out["extraction"]["Err"].as_str().unwrap();
        assert!(err.contains("旧版") && err.contains("-1, 65, -1"), "{err}");
        sub["subtract"] = json!([[[-2, 65, -1], [-1, 65, -1]]]);
        let out = pick(7, sub);
        let ok = &out["extraction"]["Ok"];
        assert_eq!(ok["cells"], json!([[0, 0], [1, 1], [2, 2]]));
        assert_eq!(ok["holes"], json!([3, 4]));
        assert_eq!(ok["palette"][1]["id"], "minecraft:stone");
        assert_eq!(ok["palette"][2]["id"], "minecraft:glass");
        let mut missing = row();
        missing["bounds"] = json!([[-5, 63, -1], [-5, 65, -1]]);
        assert!(
            pick(8, missing)["extraction"]["Err"]
                .as_str()
                .unwrap()
                .contains("未载入")
        );
        b.close(1).unwrap();
        assert!(b.window(&request(&raw, 9, false, row())).is_err());
    }
}

#[test]
fn level_coordinates_and_original_bytes_are_checked_before_selection() {
    let b = browser();
    let raw = record(-1, 1343, true);
    let displaced = record(-2, 1343, true);
    let bad = b
        .window(&request(&displaced, 2, true, Value::Null))
        .unwrap();
    assert_eq!(bad.tiles[4].status, "corrupted");
    assert!(bad.tiles[4].diagnostic.unwrap().contains("xPos"));
    assert!(bad.preview.is_none());
    let current = b.window(&request(&raw, 3, false, Value::Null)).unwrap();
    assert_eq!(current.tiles[4].status, "loaded");
    let mut query = row();
    query["generation"] = json!(3);
    let altered = record(-1, 1241, true);
    assert_eq!(raw.len(), altered.len());
    assert!(
        b.window(&request(&altered, 4, false, query))
            .err()
            .unwrap()
            .contains("变化")
    );
}

#[test]
fn district_preserves_loss_positions_across_disjoint_reads() {
    let b = browser();
    let mut records = Vec::new();
    let mut body = Vec::new();
    for x in [-3, -2, -1] {
        let chunk = record(x, 1343, false);
        records.push(json!([[x, -1], chunk.len()]));
        body.extend(chunk);
    }
    let mut meta =
        json!({"generation":2,"token":1,"center":[-2,-1],"mesh":false,"records":records});
    b.window(&frame(meta.clone(), &body)).unwrap();
    let extra = record(0, 1343, true);
    meta["district"] = json!([[[0, -1], extra.len()]]);
    body.extend(extra);
    meta["generation"] = json!(3);
    meta["extract"] = json!({"generation":2,"bounds":[[-48,65,-1],[15,65,-1]],"subtract":[]});
    let strict = b
        .window(&frame(meta.clone(), &body))
        .unwrap()
        .extraction
        .unwrap();
    assert!(strict.err().unwrap().contains("14, 65, -1"));
    meta["generation"] = json!(4);
    meta["extract"]["geometry"] = json!(true);
    meta["extract"]["mode"] = json!("lossless");
    let out = serde_json::to_value(b.window(&frame(meta.clone(), &body)).unwrap()).unwrap();
    check_restricted(&out["extraction"]["Ok"], 62);
    assert_eq!(
        out["extraction"]["Ok"]["cells"].as_array().unwrap().len(),
        64
    );
    meta["generation"] = json!(5);
    meta["district"] = json!([]);
    body.truncate(body.len() - record(0, 1343, true).len());
    assert!(
        b.window(&frame(meta, &body))
            .err()
            .unwrap()
            .contains("未生成")
    );
}

#[test]
fn standalone_region_cannot_launder_a_preview_only_voxel_through_edits_or_history() {
    let raw = record(-1, 1343, true);
    let (mut e, _) = Editor::open(raw.clone(), 0, 255).unwrap();
    let original = e.export(e.token()).unwrap();
    assert_eq!(&original[8..8 + raw.len()], raw.as_slice());
    let selection = |x| {
        serde_json::from_value(json!({"activeBoxId":1,"ops":[{"id":1,"mode":"replace","min":[x,65,-1],"max":[x,65,-1],"nonAirOnly":false}]})).unwrap()
    };
    let safe = e.extract_building(e.token(), 0, &selection(-4)).unwrap();
    assert_eq!(safe.cells, vec![(0, 1)]);
    for x in [-2, -1] {
        let rejected = e
            .extract_building(e.token(), 0, &selection(x))
            .err()
            .unwrap();
        assert!(
            rejected.contains("旧版") && rejected.contains(&format!("{x}, 65, -1")),
            "{rejected}"
        );
        let edit: Action = serde_json::from_value(json!({
            "action":"preview",
            "stroke":{"min":[x,65,-1],"max":[x,65,-1],"brush":{"id":"minecraft:glass"}}
        }))
        .unwrap();
        assert!(e.run(e.token(), edit).is_err());
        assert_eq!(e.export(e.token()).unwrap(), original);
    }
    assert!(e.check_schematic(e.token()).is_err());
    assert!(e.export_structure(e.token()).is_err());
    assert!(e.project_java(e.token(), None).is_err());
    let reopened = Editor::open(original.clone(), 0, 255).unwrap().0;
    assert!(
        reopened
            .extract_building(reopened.token(), 0, &selection(-1))
            .is_err()
    );
    assert_eq!(reopened.export(reopened.token()).unwrap(), original);
    // Neither entity replacements nor secondary-only edits may evade the
    // primary-state guard when a stale project log is restored.
    for step in [
        json!({
            "palette":[{"id":"minecraft:glass"}],
            "writes":[[-1,65,-1,0]],
            "entity_writes":[[[-1,65,-1],null]]
        }),
        json!({
            "palette":[], "writes":[],
            "secondary_writes":[[-2,65,-1,1]]
        }),
    ] {
        let mut stale = original[..8 + raw.len()].to_vec();
        let log = json!({"steps":[step],"cursor":1,"revision":1});
        stale.extend(serde_json::to_vec(&log).unwrap());
        assert!(Editor::open(stale, 0, 255).err().unwrap().contains("旧版"));
    }
}

#[test]
fn visual_head_keeps_rotation_but_is_never_a_portable_entity() {
    let raw = fixture(-1, 1343, Fixture::PlayerHead);
    let b = browser();
    let view = b.window(&request(&raw, 2, false, Value::Null)).unwrap();
    assert_eq!(
        view.palette[usize::from(view.tiles[4].ids[254])],
        "minecraft:player_head"
    );
    let mut selection = row();
    let out = b
        .window(&request(&raw, 3, false, selection.clone()))
        .unwrap();
    assert!(
        out.extraction
            .unwrap()
            .err()
            .unwrap()
            .contains("-2, 65, -1")
    );
    selection["geometry"] = json!(true);
    selection["mode"] = json!("lossless");
    let observed =
        serde_json::to_value(b.window(&request(&raw, 4, false, selection)).unwrap()).unwrap();
    let data = &observed["extraction"]["Ok"];
    let id = data["cells"][3][1].as_u64().unwrap() as usize;
    assert_eq!(data["palette"][id]["properties"]["rotation"], "7");
    assert_eq!(data["restricted"][0][0], 3);
    assert_eq!(data["entities"], json!([]));
    assert!(!observed.to_string().contains("never-copy-old-profile"));
}

#[test]
fn damaged_add_array_never_publishes_a_partial_section_even_for_geometry() {
    let raw = fixture(-1, 1343, Fixture::ShortAdd);
    let b = browser();
    let view = b.window(&request(&raw, 2, true, Value::Null)).unwrap();
    assert_eq!(view.tiles[4].status, "corrupted");
    assert!(view.preview.is_none());
    assert!(view.tiles[4].top.iter().all(|v| *v == i32::MIN));
    let mut selection = row();
    selection["geometry"] = json!(true);
    selection["mode"] = json!("lossless");
    let out = b.window(&request(&raw, 3, false, selection)).unwrap();
    assert!(out.extraction.unwrap().err().unwrap().contains("损坏"));
}

#[test]
fn district_seam_stairs_remain_restricted_unless_the_neighbours_were_resolved_together() {
    let b = browser();
    let mut records = Vec::new();
    let mut body = Vec::new();
    for x in [-3, -2, -1] {
        let chunk = fixture(x, 1343, Fixture::EdgeStair);
        records.push(json!([[x, -1], chunk.len()]));
        body.extend(chunk);
    }
    let mut meta =
        json!({"generation":2,"token":1,"center":[-2,-1],"mesh":false,"records":records});
    b.window(&frame(meta.clone(), &body)).unwrap();
    let east = record(0, 1343, false);
    meta["district"] = json!([[[0, -1], east.len()]]);
    body.extend(east);
    meta["generation"] = json!(3);
    meta["extract"] = json!({"generation":2,"bounds":[[-48,65,-1],[0,65,-1]],"subtract":[]});
    let strict = b
        .window(&frame(meta.clone(), &body))
        .unwrap()
        .extraction
        .unwrap();
    assert!(strict.err().unwrap().contains("-1, 65, -1"));
    meta["generation"] = json!(4);
    meta["extract"]["geometry"] = json!(true);
    meta["extract"]["mode"] = json!("lossless");
    let out = serde_json::to_value(b.window(&frame(meta, &body)).unwrap()).unwrap();
    let data = &out["extraction"]["Ok"];
    // The first two steps face an adjacent page resolved in the same window.
    // The third one faces the next 3x3 read. Its shape is still provisional.
    let issues = data["restricted"].as_array().unwrap();
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0][0], 47);
    for slot in [15, 31, 47] {
        let id = data["cells"][slot][1].as_u64().unwrap() as usize;
        assert_eq!(data["palette"][id]["id"], "minecraft:oak_stairs");
    }
}
