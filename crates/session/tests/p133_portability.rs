//! W05-W07: real window decoding, asset import, placement and OWE1 history.
//! Only the Java WebView's decoded OWS1 transport is assembled in memory here.
#[path = "../../formats/tests/fixtures/leveldb.rs"]
mod db;
#[path = "fixtures/warehouse.rs"]
mod fixture;

use fixture::{frame, warehouse};
use owf_formats::structure::{BedrockStructure, CellValue, NbtRoot, NbtValue as N, write_le_root};
use owf_session::{
    block_eligibility::default_material,
    build_strokes::{BuildMode, StrokeRequest},
    editing::{
        Action, AssetMeta, Editor, Status,
        extraction::{Snapshot, bedrock_copy},
    },
    world_browser::Browser,
};
use serde_json::{Value, json};

const START: [i32; 3] = [-2, 64, 510];
const DEST: [i32; 3] = [14, 64, -18];
const SIZE: [i32; 3] = [5, 2, 5];
const HOLE: [i32; 3] = [16, 65, -16];

#[test]
fn sparse_gate_copy_preserves_all_native_bits_without_authorizing_brush_placement() {
    use owf_session::block_eligibility::{Material, bedrock_entry, evaluate};
    for direction in 0..=3 {
        for in_wall in [false, true] {
            for open in [false, true] {
                let properties =
                    json!({"direction":direction,"open_bit":open,"in_wall_bit":in_wall});
                let payload = json!({"min":[-3,70,5],"size":[2,1,1],
                    "palette":[{"id":"minecraft:air"},{"id":"minecraft:dark_oak_fence_gate","properties":properties}],
                    "cells":[[0,1]],"holes":[1]});
                let raw = bedrock_copy(serde_json::from_value(payload.clone()).unwrap()).unwrap();
                let exact = BedrockStructure::from_bytes(&raw, Default::default()).unwrap();
                let CellValue::Palette(index) = exact.get_cell([-3, 70, 5]).unwrap().primary else {
                    panic!()
                };
                let state = exact.palette()[index].to_world_block_state().unwrap();
                let material = Material::from_state("bedrock", &state);
                assert_eq!(material.id, "minecraft:dark_oak_fence_gate");
                assert_eq!(
                    serde_json::to_value(&material.properties).unwrap(),
                    properties
                );
                assert!(matches!(
                    exact.get_cell([-2, 70, 5]).unwrap().primary,
                    CellValue::Unspecified
                ));
                assert!(!evaluate(&material).place);
                assert!(bedrock_entry(&material).is_none());
                for invalid in [
                    json!({}),
                    json!({"direction":4,"open_bit":false,"in_wall_bit":true}),
                    json!({"direction":"0","open_bit":false,"in_wall_bit":true}),
                ] {
                    let mut bad = payload.clone();
                    bad["palette"][1]["properties"] = invalid;
                    assert!(bedrock_copy(serde_json::from_value(bad).unwrap()).is_err());
                }
            }
        }
    }
}

fn bedrock_source() -> Vec<u8> {
    // Persistent v9 SubChunk. Each of the four pages contains a glass floor.
    // A native typed stair and the lamp occupy adjacent slots above that floor.
    let mut records = Vec::new();
    for x in [-1i32, 0] {
        for z in [31i32, 32] {
            let mut key = x.to_le_bytes().to_vec();
            key.extend(z.to_le_bytes());
            key.extend([47, 4]);
            let mut data = vec![9, 1, 4, 4]; // two bits per cell
            for column in 0..256 {
                let upper = match (x, z, column) {
                    (-1, 32, 240) => 2u32,
                    (0, 32, 0) => 1,
                    _ => 0,
                };
                data.extend((1 | (upper << 2)).to_le_bytes());
            }
            data.extend(3u32.to_le_bytes());
            for name in ["air", "glass", "oak_stairs"] {
                let states = if name == "oak_stairs" {
                    vec![
                        ("weirdo_direction".into(), N::Int(2)),
                        ("upside_down_bit".into(), N::Byte(1)),
                    ]
                } else {
                    vec![]
                };
                data.extend(
                    write_le_root(&NbtRoot {
                        name: String::new(),
                        entries: vec![
                            ("name".into(), N::String(format!("minecraft:{name}"))),
                            ("version".into(), N::Int(18087969)),
                            ("states".into(), N::Compound(states)),
                        ],
                    })
                    .unwrap(),
                );
            }
            records.push((key, Some(data)));
        }
    }
    let db = db::files(&records);
    let entries = db.iter().map(|(k, v)| (k, v.len())).collect::<Vec<_>>();
    let body = db.values().flatten().copied().collect::<Vec<_>>();
    frame(
        json!({"generation":1,"bedrock":true,"files":entries}),
        &body,
    )
}

// Both native readers see the same absolute bounds, subtraction and four chunks.
fn extract(java: bool) -> Value {
    let browser = Browser::default();
    let (records, body) = if java {
        browser
            .open(&frame(
                json!({"generation":1,"bedrock":false,"files":[]}),
                &[],
            ))
            .unwrap();
        warehouse()
    } else {
        browser.open(&bedrock_source()).unwrap();
        (json!([]), vec![])
    };
    let query = |generation, extract: Value| {
        let header = json!({
            "generation": generation, "token": 1, "mesh": false,
            "center": [0, 32], "records": records, "extract": extract
        });
        browser.window(&frame(header, &body)).unwrap()
    };
    let view = query(2, Value::Null);
    assert_eq!(
        view.tiles.iter().filter(|t| t.status == "loaded").count(),
        4
    );
    let payload = query(
        3,
        json!({"generation":2,"bounds":[START,[2,65,514]],
        "subtract":[[[0,65,512],[0,65,512]]]}),
    )
    .extraction
    .unwrap()
    .unwrap();
    browser.close(1).unwrap();
    let result = serde_json::to_value(payload).unwrap();
    assert_eq!(result["holes"], json!([37]));
    assert_eq!(result["cells"].as_array().unwrap().len(), 49);
    result
}

fn run(e: &mut Editor, action: Action) -> Status {
    e.run_interactive(e.token(), action, None)
        .unwrap()
        .edit
        .unwrap()
}

fn target(platform: &str) -> Editor {
    let version = if platform == "java" {
        "1.20.1"
    } else {
        "1.20.0"
    };
    let intent = serde_json::from_value(json!({
      "displayName":"Harbor","templateId":"blank_world","platform":platform,
      "version":version,"origin":DEST,"size":SIZE,"planeY":64,"surfaceBlock":null
    }))
    .unwrap();
    let mut e = Editor::create_project(intent).unwrap().0;
    // One marker behind the excluded lamp, one behind explicit air.
    run(
        &mut e,
        Action::Build {
            stroke: Box::new(StrokeRequest {
                mode: BuildMode::Place,
                axis: 1,
                revision: 0,
                material: Some(default_material(platform, "minecraft:glass").unwrap()),
                samples: vec![HOLE, [17, 65, -16]],
            }),
        },
    );
    e
}

fn placement(a: &AssetMeta) -> Action {
    serde_json::from_value(json!({"action":"tool","tool":{
        "mode":"place","asset_id":a.id,"asset_version":a.version,"target":DEST,
        "anchor":[0,0,0],"orientation":{"rotation":0,"mirror":"none","include_air":true},
        "empty":false,"allow_partial":false
    }}))
    .unwrap()
}

fn snapshot(e: &Editor, revision: u32) -> Snapshot {
    let spec = serde_json::from_value(json!({"activeBoxId":1,"ops":[
        {"id":1,"mode":"replace","min":DEST,"max":[18,65,-14],"nonAirOnly":false}
    ]}))
    .unwrap();
    e.extract_building(e.token(), revision, &spec).unwrap()
}

fn states(s: &Snapshot) -> Vec<Value> {
    let mut cells = vec![Value::Null; 50];
    for &(i, id) in &s.cells {
        cells[i] = serde_json::to_value(&s.palette[id]).unwrap();
    }
    cells
}

fn expected_states(selection: &Value) -> Vec<Value> {
    let mut cells = vec![Value::Null; 50];
    cells[37] = json!({"id":"minecraft:glass","properties":{}}); // marker behind the hole
    for row in selection["cells"].as_array().unwrap() {
        let index = row[0].as_u64().unwrap() as usize;
        let slot = row[1].as_u64().unwrap() as usize;
        cells[index] = selection["palette"][slot].clone();
    }
    assert!(cells.iter().all(Value::is_object));
    cells
}

#[test]
fn invalid_sparse_copy_never_replaces_a_missing_slot_or_unsupported_state_with_air() {
    let valid = json!({
        "min": START, "size": [2,1,1], "cells": [[0,1]], "holes": [1],
        "palette": [{"id":"minecraft:air"},{"id":"minecraft:glass"}],
    });
    for (name, bad) in [
        ("holes", json!([0])), // hole shadows an existing block, no member at index one
        ("holes", json!([])),
        ("holes", json!([2])),
        ("cells", json!([[0, 2]])),
        ("cells", json!([[2, 1]])),
        ("min", json!([i32::MAX, 0, 0])),
        (
            "palette",
            json!([{"id":"minecraft:air"},{"id":"minecraft:oak_stairs","properties":{"weirdo_direction":"2","upside_down_bit":true}}]),
        ),
        (
            "palette",
            json!([{"id":"minecraft:air"},{"id":"owf:no_native_mapping"}]),
        ),
    ] {
        let mut request = valid.clone();
        request[name] = bad;
        assert!(
            bedrock_copy(serde_json::from_value(request.clone()).unwrap()).is_err(),
            "{request}"
        );
    }
    let mut extra = valid;
    extra["entities"] = json!([[0, "opaque"]]);
    assert!(
        serde_json::from_value::<owf_session::editing::extraction::BedrockCopy>(extra).is_err()
    );
}

#[test]
fn sparse_bedrock_copy_places_across_four_pages_and_undo_restores_air_and_hole_markers() {
    let mut selection = extract(false);
    let expected = expected_states(&selection);
    assert_eq!(
        selection.as_object_mut().unwrap().remove("entities"),
        Some(json!([]))
    );
    let bytes = bedrock_copy(serde_json::from_value(selection).unwrap()).unwrap();
    let copy = BedrockStructure::from_bytes(&bytes, Default::default()).unwrap();
    assert_eq!(copy.origin(), START);
    assert_eq!(
        copy.get_cell([0, 65, 512]).unwrap().primary,
        CellValue::Unspecified
    );
    let CellValue::Palette(air) = copy.get_cell([1, 65, 512]).unwrap().primary else {
        panic!()
    };
    assert!(copy.palette()[air].is_plain_air());
    let mut e = target("bedrock");
    let before = e.project_bedrock(e.token(), None).unwrap();
    let asset = e
        .import_asset(e.token(), "Harbor.mcstructure".into(), bytes)
        .unwrap();
    assert_eq!(
        (asset.block_count, asset.air_count, asset.entity_count),
        (26, 23, 0)
    );
    assert_eq!(asset.size, SIZE);
    run(
        &mut e,
        Action::Protect {
            min: DEST,
            max: DEST,
        },
    );
    let locked = e.export(e.token()).unwrap();
    assert!(e.run(e.token(), placement(&asset)).is_err());
    assert_eq!(e.export(e.token()).unwrap(), locked);
    run(&mut e, Action::Unlock);
    let stats = run(&mut e, placement(&asset)).placement.unwrap();
    assert_eq!((stats.added, stats.cleared, stats.conflicts), (26, 1, 0));
    let revision = run(&mut e, Action::Commit).revision;
    let s = states(&snapshot(&e, revision));
    assert_eq!(s, expected);
    assert_eq!(
        s[36]["properties"],
        json!({"upside_down_bit":true,"weirdo_direction":2})
    );
    assert_eq!(s[37]["id"], "minecraft:glass");
    assert_eq!(s[38]["id"], "minecraft:air");
    let after = e.project_bedrock(e.token(), None).unwrap();
    let mut reopened = Editor::open(e.export(e.token()).unwrap(), 0, 127)
        .unwrap()
        .0;
    assert!(reopened.list_assets().is_empty());
    assert_eq!(
        reopened.project_bedrock(reopened.token(), None).unwrap(),
        after
    );
    run(&mut reopened, Action::Undo);
    assert_eq!(
        reopened.project_bedrock(reopened.token(), None).unwrap(),
        before
    );
    run(&mut reopened, Action::Redo);
    assert_eq!(
        reopened.project_bedrock(reopened.token(), None).unwrap(),
        after
    );
}

// Feed the extracted NBT unchanged into schematic::unpack. The independent
// WebView test owns the Sponge encoder. No fake compressed source is needed
// for import_asset, which consumes the decoded, exact OWS1 transfer.
fn java_transport(mut selection: Value, include_payloads: bool) -> Vec<u8> {
    let mut data = serde_json::Map::new();
    let mut entities = vec![];
    for row in selection["entities"].as_array().unwrap() {
        entities.push(row[0].clone());
        if include_payloads {
            data.insert(row[0].to_string(), row[1].clone());
        }
    }
    let palette = selection["palette"].as_array_mut().unwrap();
    let skip = palette.len() as u16;
    palette.push(json!({"id":"minecraft:structure_void"}));
    let meta = serde_json::to_vec(
        &json!({"format":"schem","data_version":3465,"offset":START,"size":SIZE,
        "palette":palette,"entities":entities,"entity_data":data}),
    )
    .unwrap();
    let mut cells = [skip; 50];
    for row in selection["cells"].as_array().unwrap() {
        cells[row[0].as_u64().unwrap() as usize] = row[1].as_u64().unwrap() as u16;
    }
    let mut bytes = b"OWS1".to_vec();
    bytes.extend((meta.len() as u32).to_le_bytes());
    bytes.extend(meta);
    bytes.extend(cells.into_iter().flat_map(u16::to_le_bytes));
    bytes
}

#[test]
fn java_entities_survive_transfer_reopen_and_redo_but_missing_payload_is_rejected() {
    let selection = extract(true);
    let expected = expected_states(&selection);
    let mut e = target("java");
    let before = states(&snapshot(&e, 1));
    let missing = e
        .import_asset(
            e.token(),
            "Opaque.schem".into(),
            java_transport(selection.clone(), false),
        )
        .unwrap();
    let original = e.export(e.token()).unwrap();
    assert!(e.run(e.token(), placement(&missing)).is_err());
    assert_eq!(e.export(e.token()).unwrap(), original);
    let asset = e
        .import_asset(
            e.token(),
            "Harbor.schem".into(),
            java_transport(selection, true),
        )
        .unwrap();
    assert_eq!(
        (asset.block_count, asset.air_count, asset.entity_count),
        (28, 21, 2)
    );
    let stats = run(&mut e, placement(&asset)).placement.unwrap();
    assert_eq!(
        (stats.added, stats.cleared, stats.entity_migrated),
        (28, 1, 2)
    );
    let chest = &stats.entity_previews[0];
    assert_eq!(chest.target_world, [15, 65, -17]);
    assert_eq!(chest.summary.items[0].id, "minecraft:stone");
    assert_eq!(chest.summary.items[0].count, 3);
    let sign = &stats.entity_previews[1];
    assert_eq!(sign.target_world, [16, 65, -17]);
    assert_eq!(sign.summary.sign_lines, ["Harbor"]);
    let revision = run(&mut e, Action::Commit).revision;
    let placed = snapshot(&e, revision);
    assert_eq!(placed.entities.len(), 2);
    let after = states(&placed);
    assert_eq!(after, expected);
    assert_eq!(after[36]["properties"]["waterlogged"], "true");
    assert_eq!(after[37]["id"], "minecraft:glass");
    assert_eq!(after[38]["id"], "minecraft:air");
    assert!(e.project_java(e.token(), None).is_err());
    let bytes = e.export(e.token()).unwrap();
    assert!(e.run(e.token(), placement(&asset)).is_err());
    assert_eq!(e.export(e.token()).unwrap(), bytes);
    let mut reopened = Editor::open(bytes, 0, 127).unwrap().0;
    assert_eq!(snapshot(&reopened, revision).entities, placed.entities);
    let rev = run(&mut reopened, Action::Undo).revision;
    let restored = snapshot(&reopened, rev);
    assert_eq!(states(&restored), before);
    assert!(restored.entities.is_empty());
    let rev = run(&mut reopened, Action::Redo).revision;
    let redone = snapshot(&reopened, rev);
    assert_eq!(states(&redone), after);
    assert_eq!(redone.entities, placed.entities);
}
