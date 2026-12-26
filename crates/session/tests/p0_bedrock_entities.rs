//! Synthetic LevelDB -> verified window -> cropped mcstructure -> native NBT.
#[path = "../../formats/tests/fixtures/leveldb.rs"]
mod db;
use owf_formats::structure::{BedrockStructure, NbtRoot, NbtValue as N, write_le_root};
use owf_session::{
    editing::extraction::{bedrock_copy, bedrock_copy_prefix},
    world_browser::Browser,
};
use serde_json::{Value, json};

type Fields = Vec<(String, N)>;
const VERSION: i32 = 18_087_969;

fn nbt(entries: Fields) -> Vec<u8> {
    write_le_root(&NbtRoot {
        name: String::new(),
        entries,
    })
    .unwrap()
}
fn frame(header: Value, body: &[u8]) -> Vec<u8> {
    let data = serde_json::to_vec(&header).unwrap();
    let mut bytes = (data.len() as u32).to_le_bytes().to_vec();
    bytes.extend(data);
    bytes.extend(body);
    bytes
}

struct Block<'a> {
    name: &'a str,
    states: Fields,
    kind: &'a str,
    data: Fields,
}
fn barrel() -> Block<'static> {
    Block {
        name: "barrel",
        states: vec![
            ("facing_direction".into(), N::Int(2)),
            ("open_bit".into(), N::Byte(0)),
        ],
        kind: "Barrel",
        data: vec![(
            "Items".into(),
            N::List {
                elem_type: 10,
                items: vec![N::Compound(vec![
                    ("Slot".into(), N::Byte(3)),
                    ("Name".into(), N::String("minecraft:stone".into())),
                    ("Count".into(), N::Byte(2)),
                ])],
            },
        )],
    }
}
fn sign() -> Block<'static> {
    Block {
        name: "wall_sign",
        states: vec![("facing_direction".into(), N::Int(2))],
        kind: "Sign",
        data: vec![(
            "FrontText".into(),
            N::Compound(vec![
                ("Text".into(), N::String("Station".into())),
                ("SignTextColor".into(), N::Int(123)),
                ("TextOwner".into(), N::String("synthetic".into())),
            ]),
        )],
    }
}

fn source(rows: Vec<Block<'_>>) -> Browser {
    // One v9 section. Two arbitrary air rows before the first marker ensure
    // positions differ between X-fast source, SubChunk and Z-fast structure.
    assert!(rows.len() <= 14);
    let mut section = vec![9, 1, 4, 8];
    let mut words = vec![0u32; 512];
    let mut data = vec![];
    let mut palette = vec![nbt(vec![
        ("name".into(), N::String("minecraft:air".into())),
        ("states".into(), N::Compound(vec![])),
        ("version".into(), N::Int(VERSION)),
    ])];
    for (i, row) in rows.into_iter().enumerate() {
        let x = i + 1;
        let cell = x * 256 + 2 * 16 + 1;
        words[cell / 8] |= (x as u32) << ((cell % 8) * 4);
        palette.push(nbt(vec![
            ("name".into(), N::String(format!("minecraft:{}", row.name))),
            ("states".into(), N::Compound(row.states)),
            ("version".into(), N::Int(VERSION)),
        ]));
        if !row.kind.is_empty() {
            let mut fields = vec![
                ("id".into(), N::String(row.kind.into())),
                ("x".into(), N::Int(x as i32)),
                ("y".into(), N::Int(65)),
                ("z".into(), N::Int(2)),
            ];
            fields.extend(row.data);
            data.extend(nbt(fields));
        }
    }
    for w in words {
        section.extend(w.to_le_bytes());
    }
    section.extend((palette.len() as u32).to_le_bytes());
    section.extend(palette.into_iter().flatten());
    let mut key = vec![0u8; 8];
    key.extend([47, 4]);
    let mut entities = vec![0u8; 8];
    entities.push(49);
    let files = db::files(&[(key, Some(section)), (entities, Some(data))]);
    let metadata = files.iter().map(|(k, v)| (k, v.len())).collect::<Vec<_>>();
    let body = files.values().flatten().copied().collect::<Vec<_>>();
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":true,"files":metadata}),
            &body,
        ))
        .unwrap();
    browser
        .window(&frame(
            json!({"token":1,"generation":2,"center":[0,0],"records":[],"mesh":false}),
            &[],
        ))
        .unwrap();
    browser
}
fn ask(b: &Browser, g: u64, extent: i32, options: Value) -> Value {
    let mut req = json!({"generation":2,"bounds":[[1,64,1],[extent,65,3]],"subtract":[]});
    req.as_object_mut()
        .unwrap()
        .extend(options.as_object().unwrap().clone());
    let response=b.window(&frame(json!({"token":1,"generation":g,"center":[0,0],"records":[],"mesh":false,"extract":req}),&[])).unwrap();
    serde_json::to_value(response).unwrap()["extraction"].clone()
}
fn encode(data: &Value) -> Result<Vec<u8>, String> {
    bedrock_copy(serde_json::from_value(data.clone()).map_err(|e| e.to_string())?)
}
fn positions(s: &BedrockStructure) -> &N {
    s.structure_field("palette")
        .unwrap()
        .field("default")
        .unwrap()
        .field("block_position_data")
        .unwrap()
}
fn entity(s: &BedrockStructure, index: &str) -> N {
    positions(s)
        .field(index)
        .unwrap()
        .field("block_entity_data")
        .unwrap()
        .clone()
}

#[test]
fn lossless_preserves_inventory_sign_and_coordinates_building_strips_training_omits() {
    let b = source(vec![barrel(), sign()]);
    let full = &ask(&b, 3, 2, json!({}))["Ok"];
    assert_eq!(full["mode"], "lossless");
    assert_eq!(full["entityTypes"], json!([[8, "Barrel"], [9, "Sign"]]));
    assert_eq!(full["entityVersions"], json!([[8, VERSION], [9, VERSION]]));
    assert!(full.get("stripped").is_none() && full.get("restricted").is_none());
    let raw = encode(full).unwrap();
    assert_eq!(bedrock_copy_prefix(&raw), "extraction");
    let s = BedrockStructure::from_bytes(&raw, Default::default()).unwrap();
    assert_eq!(s.origin(), [1, 64, 1]);
    let stored = entity(&s, "4");
    assert_eq!(stored.field("Items"), Some(&barrel().data[0].1));
    assert_eq!(stored.field("y"), Some(&N::Int(65)));
    assert_eq!(entity(&s, "10").field("FrontText"), Some(&sign().data[0].1));

    let building = &ask(&b, 4, 2, json!({"mode":"building"}))["Ok"];
    assert_eq!(building["stripped"].as_array().unwrap().len(), 2);
    let raw = encode(building).unwrap();
    assert_eq!(bedrock_copy_prefix(&raw), "building");
    let copy = BedrockStructure::from_bytes(&raw, Default::default()).unwrap();
    assert_eq!(copy.palette(), s.palette());
    assert!(entity(&copy, "4").field("Items").is_none());
    let sign = entity(&copy, "10");
    let front = sign.field("FrontText").unwrap();
    assert_eq!(front.field("Text"), Some(&N::String("Station".into())));
    assert!(front.field("TextOwner").is_none());
    assert_eq!(front.field("SignTextColor"), Some(&N::Int(123)));

    let train = &ask(&b, 5, 2, json!({"mode":"training"}))["Ok"];
    assert_eq!(train["entities"], json!([]));
    assert_eq!(train["cells"], full["cells"]);
    let raw = encode(train).unwrap();
    assert_eq!(bedrock_copy_prefix(&raw), "training-geometry");
    let copy = BedrockStructure::from_bytes(&raw, Default::default()).unwrap();
    assert_eq!(copy.palette(), s.palette());
    assert_eq!(positions(&copy), &N::Compound(vec![]));
    assert!(
        matches!(copy.root_field("owf_migration").unwrap().field("stripped"),Some(N::List{items,..}) if items.len()==2)
    );
    for (field, invalid) in [
        ("stripped", json!([])),
        ("entities", full["entities"].clone()),
        ("mode", json!("lossless")),
    ] {
        let mut bad = train.clone();
        bad[field] = invalid;
        assert!(encode(&bad).is_err());
    }
    for (field, invalid) in [
        ("entities", json!([])),
        ("min", json!([2, 64, 1])),
        ("entityTypes", json!([[8, "Sign"]])),
        ("entityVersions", json!([[8, -1]])),
    ] {
        let mut bad = full.clone();
        bad[field] = invalid;
        assert!(encode(&bad).is_err());
    }
}

#[test]
fn unsafe_entities_never_leave_the_reader_but_known_geometry_is_available() {
    let mut bad = barrel();
    bad.data
        .push(("LootTable".into(), N::String("test".into())));
    let b = source(vec![bad, sign()]);
    assert!(ask(&b, 3, 2, json!({}))["Err"].is_string());
    for (i, mode) in ["lossless", "building", "training"].into_iter().enumerate() {
        let geom = &ask(&b, 4 + i as u64, 2, json!({"mode":mode,"geometry":true}))["Ok"];
        assert_eq!(geom["cells"].as_array().unwrap().len(), 12);
        assert_eq!(geom["restricted"][0][0], 8);
        assert!(
            geom["entities"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row[0] != 8)
        );
        assert!(encode(geom).unwrap_err().contains("不可迁移"));
        let mut tampered = geom.clone();
        tampered["restricted"] = json!([]);
        tampered["entityTypes"]
            .as_array_mut()
            .unwrap()
            .retain(|r| r[0] != 8);
        tampered["entityVersions"]
            .as_array_mut()
            .unwrap()
            .retain(|r| r[0] != 8);
        assert!(
            encode(&tampered)
                .unwrap_err()
                .contains("原选区孔洞或不可迁移")
        );
    }
    let selected = &ask(&b, 7, 2, json!({"subtract":[[[1,65,2],[1,65,2]]]}))["Ok"];
    assert_eq!(selected["holes"], json!([8]));
    let data = encode(selected).unwrap();
    let copy = BedrockStructure::from_bytes(&data, Default::default()).unwrap();
    assert!(positions(&copy).field("4").is_none());
    assert!(positions(&copy).field("10").is_some());
}

#[test]
fn native_receipt_covers_exact_cropped_positions_metadata_and_not_edited_cells() {
    let modern = Block {
        name: "polished_tuff_slab",
        states: vec![("minecraft:vertical_half".into(), N::String("top".into()))],
        kind: "",
        data: vec![],
    };
    let b = source(vec![modern, sign()]);
    let full = ask(&b, 3, 2, json!({"mode":"lossless","geometry":true}))["Ok"].clone();
    let same_site = source(vec![barrel(), barrel()]);
    let altered = ask(&same_site, 3, 2, json!({}))["Ok"].clone();
    assert!(full["nativeProof"].is_u64());
    b.close(1).unwrap();
    let bytes = encode(&full).unwrap();
    let copy = BedrockStructure::from_bytes(&bytes, Default::default()).unwrap();
    assert!(
        copy.palette()
            .iter()
            .any(|entry| entry.name() == "minecraft:polished_tuff_slab"
                && entry.version() == Some(VERSION))
    );
    let mut bare = full.clone();
    bare.as_object_mut().unwrap().remove("nativeProof");
    assert!(encode(&bare).is_err());
    let mut one = full.clone();
    one["min"] = json!([1, 65, 2]);
    one["size"] = json!([1, 1, 1]);
    one["cells"] = json!([[0, 1]]);
    for field in ["entities", "entityTypes", "entityVersions"] {
        one[field] = json!([]);
    }
    encode(&one).unwrap();
    for (field, value) in [
        ("min", json!([2, 65, 2])),
        ("mode", json!("training")),
        ("nativeProof", json!(999_999_999)),
        ("cells", json!([[0, 0]])),
    ] {
        let mut forged = one.clone();
        forged[field] = value;
        assert!(encode(&forged).is_err(), "{field}");
    }
    one["palette"][1]["properties"]["minecraft:vertical_half"] = json!("bottom");
    assert!(encode(&one).is_err());
    let mut swapped = full.clone();
    swapped["entities"][0][1] = altered["entities"][1][1].clone();
    assert!(encode(&swapped).unwrap_err().contains("已变化"));
    let mut wrong_version = full;
    wrong_version["entityVersions"][0][1] = json!(1);
    assert!(encode(&wrong_version).unwrap_err().contains("已变化"));
}

#[test]
fn native_snapshot_cannot_copy_hazardous_blocks_or_turn_missing_data_into_a_lossless_shell() {
    let mut missing = barrel();
    missing.kind = "";
    let b = source(vec![
        missing,
        Block {
            name: "barrier",
            states: vec![],
            kind: "",
            data: vec![],
        },
    ]);
    assert!(ask(&b, 3, 2, json!({}))["Err"].is_string());
    let guarded = ask(&b, 4, 2, json!({"mode":"lossless","geometry":true}))["Ok"].clone();
    assert_eq!(guarded["restricted"].as_array().unwrap().len(), 2);
    let stripped = ask(&b, 5, 1, json!({"mode":"training","geometry":true}))["Ok"].clone();
    assert!(
        stripped["stripped"][0][1]
            .as_str()
            .unwrap()
            .contains("缺少源实体")
    );
    assert_eq!(
        bedrock_copy_prefix(&encode(&stripped).unwrap()),
        "training-geometry"
    );
}

#[test]
fn paired_chest_and_bed_are_checked_again_after_cropping() {
    let chest = |peer| Block {
        name: "chest",
        states: vec![("facing_direction".into(), N::Int(2))],
        kind: "Chest",
        data: vec![("pairx".into(), N::Int(peer)), ("pairz".into(), N::Int(2))],
    };
    let bed = |head| Block {
        name: "bed",
        states: vec![
            ("head_piece_bit".into(), N::Byte(head)),
            ("occupied_bit".into(), N::Byte(0)),
            ("direction".into(), N::Int(3)),
        ],
        kind: "Bed",
        data: vec![("color".into(), N::Byte(6))],
    };
    for b in [
        source(vec![chest(2), chest(1)]),
        source(vec![bed(0), bed(1)]),
    ] {
        assert!(ask(&b, 3, 1, json!({}))["Err"].is_string());
        let mut complete = ask(&b, 4, 2, json!({}))["Ok"].clone();
        encode(&complete).unwrap();
        complete["cells"]
            .as_array_mut()
            .unwrap()
            .retain(|v| v[0] != 9);
        complete["holes"] = json!([9]);
        for key in ["entityTypes", "entityVersions", "entities"] {
            complete[key].as_array_mut().unwrap().retain(|v| v[0] != 9);
        }
        assert!(encode(&complete).unwrap_err().contains("两半"));
    }
}
