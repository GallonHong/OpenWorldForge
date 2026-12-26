use owf_formats::structure::{NbtRoot, NbtValue as N, write_be_root};
use owf_session::world_browser::Browser;
use serde_json::{Value, json};

#[path = "fixtures/warehouse.rs"]
mod fixture;
use fixture::{frame, warehouse};

#[path = "../../formats/tests/fixtures/leveldb.rs"]
mod db;

#[test]
#[ignore = "replay synthetic W04 requests captured by extraction.test.ts in OWF_DISTRICT_FRAMES"]
fn replay_frontend_district() {
    let dir = std::path::PathBuf::from(std::env::var_os("OWF_DISTRICT_FRAMES").unwrap());
    let load = |name: &str| std::fs::read(dir.join(format!("{name}.bin"))).unwrap();
    let browser = Browser::default();
    browser.open(&load("open")).unwrap();
    let view = browser.window(&load("view")).unwrap();
    assert_eq!(
        view.tiles.iter().filter(|t| t.status == "loaded").count(),
        9
    );
    let result = serde_json::to_value(browser.window(&load("district")).unwrap()).unwrap();
    let output = &result["extraction"]["Ok"];
    assert_eq!(output["size"], json!([64, 2, 32]));
    assert_eq!(output["holes"], json!([3104]));
    let cells = output["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 4095);
    assert_eq!(cells.iter().filter(|c| c[1] == 0).count(), 2047);
    assert_eq!(
        output["palette"][cells[0][1].as_u64().unwrap() as usize]["id"],
        "minecraft:stone"
    );
}

#[test]
fn district_reads_eight_java_chunks_once_and_keeps_the_interactive_window() {
    // Original W05 warehouse straddles the seam of two disjoint 3x3 reads.
    let (records, base) = warehouse();
    let browser = Browser::default();
    browser.open(&java_source(1)).unwrap();
    let view = |generation| {
        frame(
            json!({"generation":generation,"token":1,"mesh":false,
        "center":[0,32],"records":records}),
            &base,
        )
    };
    browser.window(&view(2)).unwrap();
    let mut data = base.clone();
    let mut more = Vec::new();
    for x in [-3, -2] {
        for z in [31, 32] {
            let bytes = write_be_root(&NbtRoot {
                name: String::new(),
                entries: vec![
                    ("xPos".into(), N::Int(x)),
                    ("zPos".into(), N::Int(z)),
                    (
                        "sections".into(),
                        N::List {
                            elem_type: 10,
                            items: vec![N::Compound(vec![
                                ("Y".into(), N::Byte(4)),
                                (
                                    "block_states".into(),
                                    N::Compound(vec![(
                                        "palette".into(),
                                        N::List {
                                            elem_type: 10,
                                            items: vec![N::Compound(vec![(
                                                "Name".into(),
                                                N::String("minecraft:air".into()),
                                            )])],
                                        },
                                    )]),
                                ),
                            ])],
                        },
                    ),
                ],
            })
            .unwrap();
            more.push(json!([[x, z], bytes.len() + 5]));
            data.extend(((bytes.len() + 1) as u32).to_be_bytes());
            data.push(3);
            data.extend(bytes);
        }
    }
    let request = |generation, district: Value, bytes: &[u8]| {
        browser.window(&frame(
            json!({"generation":generation,"token":1,"mesh":false,
            "center":[0,32],"records":records,"district":district,
            "extract":{"generation":2,"bounds":[[-48,64,496],[15,65,527]],
            "subtract":[[[0,65,512],[0,65,512]]]}}),
            bytes,
        ))
    };
    let result = serde_json::to_value(request(3, json!(more), &data).unwrap()).unwrap();
    let ok = &result["extraction"]["Ok"];
    assert_eq!(ok["size"], json!([64, 2, 32]));
    assert_eq!(ok["holes"], json!([3120]));
    let cells = ok["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 4095);
    assert_eq!(cells.iter().filter(|c| c[1] == 0).count(), 3068);
    assert!(
        cells
            .windows(2)
            .all(|w| w[0][0].as_u64() < w[1][0].as_u64())
    );
    for (i, id) in [(3055, "minecraft:chest"), (3056, "minecraft:oak_sign")] {
        assert_eq!(
            ok["palette"][cells[i][1].as_u64().unwrap() as usize]["id"],
            id
        );
        assert_eq!(ok["entities"][i - 3055][0], i);
    }
    let mut changed = data.clone();
    changed[20] ^= 1;
    assert!(
        request(4, json!(more), &changed)
            .err()
            .unwrap()
            .contains("变化")
    );
    assert!(
        request(5, json!([]), &base)
            .err()
            .unwrap()
            .contains("未生成")
    );
    let mut duplicate = more.clone();
    duplicate.push(json!([[-2, 31], 0]));
    assert!(
        request(6, json!(duplicate), &data)
            .err()
            .unwrap()
            .contains("重复")
    );
    browser.cancel(7).unwrap();
    assert!(request(7, json!(more), &data).is_err());
    // No district attempt can replace the exact W05 window used by the old path.
    let single = browser
        .window(&frame(
            json!({"generation":8,"token":1,"mesh":false,
        "center":[0,32],"records":records,"extract":{"generation":2,
        "bounds":[[-2,64,510],[2,65,514]],"subtract":[]}}),
            &base,
        ))
        .unwrap();
    assert!(single.extraction.unwrap().is_ok());
    browser.window(&view(9)).unwrap();
    assert!(request(10, json!(more), &data).is_err());
}

#[test]
fn repeated_bedrock_entities_can_be_located_but_not_extracted() {
    use owf_formats::{structure::write_le_root, world_index::BedrockIndex};
    let nbt = |entries| {
        write_le_root(&NbtRoot {
            name: String::new(),
            entries,
        })
        .unwrap()
    };
    let mut section = vec![9, 1, 4, 0];
    section.extend(nbt(vec![
        ("name".into(), N::String("minecraft:stone".into())),
        ("states".into(), N::Compound(vec![])),
        ("version".into(), N::Int(18087969)),
    ]));
    let mut entities = vec![];
    for flag in [1, 2] {
        entities.extend(nbt(vec![
            ("id".into(), N::String("Sign".into())),
            ("x".into(), N::Int(2)),
            ("y".into(), N::Int(65)),
            ("z".into(), N::Int(1)),
            ("flag".into(), N::Int(flag)),
        ]));
    }
    let key = |x: u8, tag: &[u8]| {
        let mut bytes = vec![0; 8];
        bytes[0] = x;
        bytes.extend(tag);
        bytes
    };
    let files = db::files(&[
        (key(0, &[47, 4]), Some(section.clone())),
        (key(1, &[47, 4]), Some(section)),
        (key(0, &[49]), Some(entities)),
    ]);
    let members = files
        .iter()
        .map(|(name, v)| (name, v.len()))
        .collect::<Vec<_>>();
    let bytes = files.values().flatten().copied().collect::<Vec<_>>();
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":true,"files":members}),
            &bytes,
        ))
        .unwrap();
    let interactive = browser.window(&window(1, 2, true, json!([]), &[])).unwrap();
    assert!(interactive.preview.is_some());
    let surface = browser
        .surface(&window(1, 22, false, json!([]), &[]), |_| false)
        .unwrap();
    for response in [interactive, surface] {
        let t = &response.tiles[4];
        assert_eq!(t.status, "loaded");
        assert_eq!(t.top, [79; 256]);
        assert_eq!(t.diagnostic, Some(BedrockIndex::DUPLICATE_ENTITY));
        assert_eq!(response.tiles[5].diagnostic, None);
    }
    let request = |generation, x, district| {
        browser.window(&frame(json!({
        "generation":generation, "token":1, "center":[0,0], "records":[], "mesh":false, "district":district,
        "extract":{"generation":2, "bounds":[[x,65,0],[x,65,0]],"subtract":[]}
    }),&[]))
    };
    let denied = request(3, 0, json!(null))
        .unwrap()
        .extraction
        .unwrap()
        .err()
        .unwrap();
    assert_eq!(denied, BedrockIndex::DUPLICATE_ENTITY);
    assert!(
        request(4, 16, json!(null))
            .unwrap()
            .extraction
            .unwrap()
            .is_ok()
    );
    assert!(request(5, 0, json!([])).err().unwrap().contains("损坏"));
    let blocked = browser
        .window(&frame(
            json!({
                "generation":6,"token":1,"center":[0,0],"mesh":false,"records":[],
                "extract":{"generation":2,"observe":true,"bounds":[[0,65,0],[0,65,0]],"subtract":[]}
            }),
            &[],
        ))
        .unwrap();
    assert!(blocked.extraction.is_none());
    assert_eq!(
        blocked.observation.unwrap().err().unwrap(),
        BedrockIndex::DUPLICATE_ENTITY
    );
}

#[test]
fn observe_bedrock_selection_separates_unobserved_slots_from_air_holes_and_strict_output() {
    use owf_formats::structure::write_le_root;
    let root = |entries| {
        write_le_root(&NbtRoot {
            name: String::new(),
            entries,
        })
        .unwrap()
    };
    let layer = |id: &str| {
        let mut raw = vec![0];
        raw.extend(root(vec![
            ("name".into(), N::String(format!("minecraft:{id}"))),
            ("states".into(), N::Compound(vec![])),
            ("version".into(), N::Int(18087969)),
        ]));
        raw
    };
    let key = |x: i32, tag: &[u8]| {
        let mut k = x.to_le_bytes().to_vec();
        k.extend(0i32.to_le_bytes());
        k.extend(tag);
        k
    };
    let mut rows = vec![];
    for x in -2..=1 {
        let mut value = vec![9, 1, 4];
        value.extend(layer(if x == 1 { "air" } else { "stone" }));
        if x == -2 {
            value[1] = 2;
            value.extend(layer("water"));
        }
        rows.push((key(x, &[47, 4]), Some(value)));
    }
    let sign = root(vec![
        ("id".into(), N::String("Sign".into())),
        ("x".into(), N::Int(2)),
        ("y".into(), N::Int(65)),
        ("z".into(), N::Int(0)),
    ]);
    rows.push((key(0, &[49]), Some(sign)));
    let files = db::files(&rows);
    let members = files
        .iter()
        .map(|(name, v)| (name, v.len()))
        .collect::<Vec<_>>();
    let bytes = files.values().flatten().copied().collect::<Vec<_>>();
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":true,"files":members}),
            &bytes,
        ))
        .unwrap();
    browser
        .window(&window(1, 2, false, json!([]), &[]))
        .unwrap();
    let ask = |generation, observe, x0, x1, district: Value, subtract: Value| {
        let snapshot=browser.window(&frame(json!({
            "generation":generation,"token":1,"center":[0,0],"mesh":false,"records":[],
            "district":district,
            "extract":{"generation":2,"observe":observe,"bounds":[[x0,65,0],[x1,65,0]],"subtract":subtract}
        }),&[])).unwrap();
        serde_json::to_value(snapshot).unwrap()
    };
    let hole = json!([[[4, 65, 0], [4, 65, 0]]]);
    let strict = ask(3, false, 0, 5, Value::Null, hole.clone());
    assert!(strict.get("observation").is_none());
    assert!(
        strict["extraction"]["Err"]
            .as_str()
            .unwrap()
            .contains("2, 65, 0")
    );
    let report = ask(4, true, 0, 5, Value::Null, hole.clone());
    assert!(report.get("extraction").is_none());
    let view = &report["observation"]["Ok"];
    assert_eq!(view["min"], json!([0, 65, 0]));
    assert_eq!(view["cells"], json!([[0, 1], [1, 1], [3, 1], [5, 1]]));
    assert_eq!(view["holes"], json!([4]));
    assert_eq!(view["blocked"], json!([[2, "缺少可无损迁移的方块实体"]]));
    let district = ask(5, true, -32, 31, json!([]), hole);
    assert!(district.get("extraction").is_none());
    let wide = &district["observation"]["Ok"];
    assert_eq!(wide["size"], json!([64, 1, 1]));
    let blocked = wide["blocked"].as_array().unwrap();
    assert_eq!(blocked.len(), 17);
    for (i, row) in blocked[..16].iter().enumerate() {
        assert_eq!(row[0], i);
        assert!(row[1].as_str().unwrap().contains("附加层"));
    }
    assert_eq!(blocked[16][0], 34);
    assert_eq!(wide["holes"], json!([36]));
    let cells = wide["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 46);
    assert_eq!(cells.iter().filter(|c| c[1] == 0).count(), 16);
    assert!(cells.iter().all(|c| !blocked.iter().any(|b| b[0] == c[0])));
    // A diagnostic never replaces the original, byte-verified published view.
    let clean = ask(6, false, 0, 1, Value::Null, json!([]));
    assert_eq!(clean["extraction"]["Ok"]["cells"], json!([[0, 1], [1, 1]]));
    let rejected = ask(7, false, 0, 5, Value::Null, json!([]));
    assert!(rejected["extraction"]["Err"].is_string());
    let unknown = ask(
        8,
        true,
        -32,
        0,
        Value::Null,
        json!([[[-32, 65, 0], [-17, 65, 0]]]),
    );
    assert!(
        unknown["observation"]["Err"]
            .as_str()
            .unwrap()
            .contains("未载入")
    );
}

#[test]
fn district_uses_the_pinned_bedrock_index_and_never_accepts_missing_sections() {
    use owf_formats::structure::write_le_root;
    let mut rows = Vec::new();
    for x in -2i32..=1 {
        for z in -1i32..=0 {
            let mut key = x.to_le_bytes().to_vec();
            key.extend(z.to_le_bytes());
            key.extend([47, 4]);
            let mut value = vec![9, 1, 4, 0];
            let name = if x == -2 {
                "minecraft:air"
            } else {
                "minecraft:stone"
            };
            value.extend(
                write_le_root(&NbtRoot {
                    name: String::new(),
                    entries: vec![
                        ("name".into(), N::String(name.into())),
                        ("states".into(), N::Compound(vec![])),
                        ("version".into(), N::Int(18087969)),
                    ],
                })
                .unwrap(),
            );
            rows.push((key, Some(value)));
        }
    }
    let files = db::files(&rows);
    let members = files
        .iter()
        .map(|(name, v)| (name, v.len()))
        .collect::<Vec<_>>();
    let bytes = files.values().flatten().copied().collect::<Vec<_>>();
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":true,"files":members}),
            &bytes,
        ))
        .unwrap();
    browser
        .window(&window(1, 2, false, json!([]), &[]))
        .unwrap();
    let query = |generation, top| {
        browser.window(&frame(json!({
        "generation":generation,"token":1,"center":[0,0],"mesh":false,"records":[],"district":[],
        "extract":{"generation":2,"bounds":[[-32,64,-16],[31,top,15]],"subtract":[]}
    }),&[]))
    };
    let result = serde_json::to_value(query(3, 64).unwrap()).unwrap();
    let cells = result["extraction"]["Ok"]["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 2048);
    assert_eq!(cells.iter().filter(|c| c[1] == 0).count(), 512);
    assert!(query(4, 80).err().unwrap().contains("未生成"));
    assert!(query(5, 96).err().unwrap().contains("65,536"));
}

fn java_source(generation: u64) -> Vec<u8> {
    frame(
        json!({"generation":generation,"bedrock":false,"files":[]}),
        &[],
    )
}
fn window(token: u64, generation: u64, mesh: bool, records: Value, data: &[u8]) -> Vec<u8> {
    frame(
        json!({"generation":generation,"token":token,"mesh":mesh,"center":[0,0],"records":records}),
        data,
    )
}
// One marker at local [15,4,3], section -1. Its world column is [-1,3].
fn java_chunk() -> Vec<u8> {
    java_column(&["minecraft:gold_block"])
}

fn java_column(stack: &[&str]) -> Vec<u8> {
    let palette = std::iter::once("minecraft:air")
        .chain(stack.iter().copied())
        .map(|id| N::Compound(vec![("Name".into(), N::String(id.into()))]))
        .collect();
    let mut data = vec![0i64; 256];
    for i in 0..stack.len() {
        data[(4 + i) * 16 + 3] = ((i + 1) as i64) << 60;
    }
    let states = N::Compound(vec![
        (
            "palette".into(),
            N::List {
                elem_type: 10,
                items: palette,
            },
        ),
        ("data".into(), N::LongArray(data)),
    ]);
    let section = N::Compound(vec![
        ("Y".into(), N::Byte(-1)),
        ("block_states".into(), states),
    ]);
    let root = NbtRoot {
        name: String::new(),
        entries: vec![
            ("xPos".into(), N::Int(-1)),
            ("zPos".into(), N::Int(0)),
            (
                "sections".into(),
                N::List {
                    elem_type: 10,
                    items: vec![section],
                },
            ),
        ],
    };
    let payload = write_be_root(&root).unwrap();
    let mut bytes = ((payload.len() + 1) as u32).to_be_bytes().to_vec();
    bytes.push(3);
    bytes.extend(payload);
    bytes
}
#[test]
fn invisible_markers_do_not_occlude_browsing_and_remain_in_the_original_extraction() {
    let browser = Browser::default();
    browser.open(&java_source(1)).unwrap();
    let stack = [
        "minecraft:gold_block",
        "minecraft:barrier",
        "minecraft:light",
        "minecraft:light_block",
    ];
    let data = java_column(&stack);
    let records = json!([[[-1, 0], data.len()]]);
    let query = window(1, 2, false, records.clone(), &data);
    for map in [
        browser.surface(&query, |_| false).unwrap(),
        browser.window(&query).unwrap(),
    ] {
        let tile = &map.tiles[3];
        assert_eq!(tile.status, "loaded");
        assert_eq!(tile.top[63], -12);
        assert_eq!(map.palette[tile.ids[63] as usize], stack[0]);
    }
    for (generation, y) in [(3, None), (4, Some(-9))] {
        let scene=browser.window(&frame(json!({
            "generation":generation,"token":1,"mesh":true,"meshY":y,"center":[0,0],"records":records
        }),&data)).unwrap();
        assert_eq!(scene.tiles[3].open_y.as_ref().unwrap()[63], -11);
        let mesh = serde_json::to_value(scene.preview.unwrap()).unwrap();
        assert_eq!(mesh["min"], json!([-1, -12, 3]));
        assert_eq!(mesh["max"], json!([-1, -12, 3]));
        assert_eq!(mesh["pages"][0]["quads"].as_array().unwrap().len(), 6);
        assert_eq!(mesh["palette"][1]["count"], 1);
        for id in 2..=4 {
            assert_eq!(mesh["palette"][id]["count"], 0);
        }
    }
    let raw = browser
        .window(&frame(
            json!({
                "generation":5,"token":1,"mesh":false,"center":[0,0],"records":records,
                "extract":{"generation":4,"bounds":[[-1,-12,3],[-1,-9,3]],"subtract":[]}
            }),
            &data,
        ))
        .unwrap();
    let result = serde_json::to_value(raw).unwrap();
    let selected = &result["extraction"]["Ok"];
    for (i, id) in stack.iter().enumerate() {
        let index = selected["cells"][i][1].as_u64().unwrap() as usize;
        assert_eq!(selected["palette"][index]["id"], *id);
    }
}

#[test]
fn marker_only_chunk_is_loaded_empty_and_similarly_named_blocks_stay_visible() {
    let browser = Browser::default();
    browser.open(&java_source(1)).unwrap();
    let show = |generation, id: &str| {
        let data = java_column(&[id]);
        browser
            .window(&window(
                1,
                generation,
                true,
                json!([[[-1, 0], data.len()]]),
                &data,
            ))
            .unwrap()
    };
    let empty = show(2, "minecraft:barrier");
    assert_eq!(empty.tiles[3].status, "loaded");
    assert_eq!(empty.tiles[3].top[63], i32::MIN);
    assert_eq!(empty.tiles[3].ids[63], 0);
    assert!(empty.preview.is_none());
    for (generation, id) in [(3, "minecraft:light_blue_wool"), (4, "custom:barrier")] {
        let visible = show(generation, id);
        assert_eq!(visible.tiles[3].top[63], -12);
        assert!(visible.preview.is_some());
    }
}
#[test]
fn surface_and_pick_mesh_share_the_same_negative_world_column() {
    let browser = Browser::default();
    let source = browser.open(&java_source(1)).unwrap();
    let chunk = java_chunk();
    let mut payload = chunk.clone();
    payload.extend([0, 0, 0, 2, 127, 0]);
    let slots = json!([[[-1, 0], chunk.len()], [[0, 0], 0], [[1, 0], 6]]);
    let map = browser
        .window(&window(source.token, 2, false, slots.clone(), &payload))
        .unwrap();
    assert_eq!(map.tiles.len(), 9);
    assert!(map.preview.is_none());
    let tile = &map.tiles[3];
    assert_eq!(tile.status, "loaded");
    assert_eq!(tile.top[63], -12);
    assert_eq!(tile.top[62], i32::MIN);
    assert_eq!(map.palette[tile.ids[63] as usize], "minecraft:gold_block");
    assert_eq!(map.tiles[4].status, "corrupted");
    assert_eq!(map.tiles[5].status, "unsupported");
    assert_eq!(map.tiles[0].status, "ungenerated");
    let mesh = browser
        .window(&window(source.token, 3, true, slots, &payload))
        .unwrap();
    let result = serde_json::to_value(mesh).unwrap();
    assert_eq!(result["preview"]["min"], json!([-1, -12, 3]));
    assert_eq!(result["preview"]["max"], json!([-1, -12, 3]));
    assert_eq!(
        result["preview"]["palette"][1]["id"],
        "minecraft:gold_block"
    );
    assert!(result["preview"].get("edit").is_none());
}
#[test]
fn stale_dispatch_failed_replacement_cancellation_and_close_are_isolated() {
    let browser = Browser::default();
    browser.open(&java_source(7)).unwrap();
    let query =
        |token, generation| browser.window(&window(token, generation, false, json!([]), &[]));
    assert!(query(7, 9).is_ok());
    assert!(query(7, 8).is_err());
    browser.cancel(10).unwrap();
    assert!(query(7, 10).is_err());
    assert!(
        browser
            .open(&frame(
                json!({"generation":11,"bedrock":true,"files":[["CURRENT",3]]}),
                b"bad"
            ))
            .is_err()
    );
    assert!(query(7, 12).is_ok());
    browser.open(&java_source(13)).unwrap();
    browser.close(7).unwrap();
    assert!(query(7, 14).is_err());
    assert!(query(13, 15).is_ok());
    browser.close(13).unwrap();
    assert!(query(13, 16).is_err());
}
#[test]
fn refuses_malformed_binary_headers_and_foreign_members() {
    let browser = Browser::default();
    for bytes in [
        vec![],
        vec![255; 4],
        frame(
            json!({"generation":1,"bedrock":true,"files":[["../CURRENT",1]]}),
            b"X",
        ),
        frame(json!({"generation":2,"bedrock":false,"files":[]}), b"extra"),
    ] {
        assert!(browser.open(&bytes).is_err());
    }
    browser.open(&java_source(3)).unwrap();
    assert!(
        browser
            .window(&window(3, 4, true, json!([[[0, 0], 20]]), &[0; 4]))
            .is_err()
    );
    assert!(
        browser
            .window(&window(3, 5, true, json!([]), b"trailing"))
            .is_err()
    );
    assert!(
        browser
            .window(&window(3, 6, true, json!([[[3, 0], 0]]), &[]))
            .is_err()
    );
}

#[test]
#[ignore = "run with frames from the optional authorized Riverbend desktop.test.ts check"]
fn read_browser_generated_riverbend_requests() {
    let dir = std::path::PathBuf::from(std::env::var_os("OWF_WORLD_BROWSER_FRAMES").unwrap());
    for site in ["Harbor", "Modern"] {
        let mut previous = None;
        for source in ["java", "mcworld", "bedrock_dir"] {
            let get = |kind: &str| {
                std::fs::read(dir.join(format!("{site}-{source}-{kind}.bin"))).unwrap()
            };
            let browser = Browser::default();
            let opened = browser.open(&get("world_open")).unwrap();
            if source != "java" {
                assert!(opened.index_bytes > 0);
                assert!(!opened.regions.is_empty());
            }
            let response = browser.window(&get("world_window")).unwrap();
            let n = response
                .tiles
                .iter()
                .filter(|t| t.status == "loaded")
                .count();
            println!(
                "{site} {source}: {n} loaded, {} bytes indexed",
                opened.index_bytes
            );
            assert!(n > 0);
            assert!(
                response
                    .tiles
                    .iter()
                    .all(|tile| matches!(tile.status, "loaded" | "ungenerated"))
            );
            assert!(response.preview.is_some());
            let value = serde_json::to_value(response).unwrap();
            if source == "mcworld" {
                previous = Some(value);
            } else if source == "bedrock_dir" {
                let prev = previous.as_ref().unwrap();
                for key in ["tiles", "palette", "preview"] {
                    assert_eq!(value[key], prev[key]);
                }
            }
        }
    }
}

#[test]
fn w05_four_region_building_preserves_air_holes_entities_and_rejects_changed_source() {
    let (slots, data) = warehouse();
    let browser = Browser::default();
    browser.open(&java_source(1)).unwrap();
    let query = |generation, source: &[u8], extract: Value| {
        browser.window(&frame(json!({
        "generation":generation,"token":1,"mesh":false,"center":[0,32],"records":slots,"extract":extract
    }),source))
    };
    let selection = json!({"generation":2,"bounds":[[-2,64,510],[2,65,514]],"subtract":[[[0,65,512],[0,65,512]]]});
    assert!(query(1, &data, selection.clone()).is_err());
    let view = query(2, &data, Value::Null).unwrap();
    assert_eq!(
        view.tiles.iter().filter(|t| t.status == "loaded").count(),
        4
    );
    let result = serde_json::to_value(query(3, &data, selection.clone()).unwrap()).unwrap();
    let ok = &result["extraction"]["Ok"];
    assert_eq!(ok["min"], json!([-2, 64, 510]), "{result}");
    assert_eq!(ok["size"], json!([5, 2, 5]));
    assert_eq!(ok["holes"], json!([37]));
    let cells = ok["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 49);
    assert_eq!(cells.iter().filter(|c| c[1] == 0).count(), 21);
    let palette = ok["palette"].as_array().unwrap();
    assert!(palette.iter().all(|p| p["id"] != "minecraft:lantern"));
    let state = |i: usize| &palette[cells[i][1].as_u64().unwrap() as usize];
    assert_eq!(state(31)["id"], "minecraft:chest");
    assert_eq!(state(32)["id"], "minecraft:oak_sign");
    assert_eq!(state(36)["properties"]["waterlogged"], "true");
    let entities = ok["entities"].as_array().unwrap();
    assert_eq!(entities.len(), 2);
    assert_eq!(entities[0][0], 31);
    assert_eq!(entities[1][0], 32);
    assert!(
        entities
            .iter()
            .all(|row| row[1].as_str().unwrap().len() > 60)
    );
    let mut changed = data.clone();
    changed[120] ^= 1;
    assert!(
        query(4, &changed, selection.clone())
            .err()
            .unwrap()
            .contains("变化")
    );
    let unknown = json!({"generation":2,"bounds":[[-1,63,510],[0,64,510]],"subtract":[]});
    let err = query(5, &data, unknown.clone())
        .unwrap()
        .extraction
        .unwrap()
        .err()
        .unwrap();
    assert!(err.contains("63"));
    let mut excluded = unknown;
    excluded["subtract"] = json!([[[-1, 63, 510], [0, 63, 510]]]);
    assert!(
        query(6, &data, excluded)
            .unwrap()
            .extraction
            .unwrap()
            .is_ok()
    );
    query(7, &data, Value::Null).unwrap();
    assert!(query(8, &data, selection).is_err());
}

#[test]
fn w06_four_page_stroke_is_atomic_after_cache_loss_reopen_and_protection() {
    use owf_session::editing::{Action, Editor};
    let (_, records) = warehouse();
    let browser = Browser::default();
    browser.open(&java_source(1)).unwrap();
    let (mut edit, original) = Editor::open(records.clone(), 0, 127).unwrap();
    let surface = |mut view: owf_session::voxels::Preview| {
        view.edit = None;
        serde_json::to_value(view).unwrap()
    };
    let stroke = || {
        serde_json::from_value(json!({"action":"preview","stroke":{
            "min":[-1,64,511],"max":[0,64,512],"brush":{"id":"minecraft:gold_block"}
        }}))
        .unwrap()
    };
    let before = edit.token();
    edit.run(before, stroke()).unwrap();
    assert!(edit.export(edit.token()).is_err());
    assert!(edit.run(before, Action::Commit).is_err());
    let committed = surface(edit.run(edit.token(), Action::Commit).unwrap());
    let bytes = edit.export(edit.token()).unwrap();
    assert_eq!(&bytes[8..8 + records.len()], records);
    browser.close(1).unwrap();
    drop(edit);
    let (mut reopened, preview) = Editor::open(bytes.clone(), 0, 127).unwrap();
    assert_eq!(surface(preview), committed);
    assert_eq!(
        surface(reopened.run(reopened.token(), Action::Undo).unwrap()),
        surface(original)
    );
    assert_eq!(
        surface(reopened.run(reopened.token(), Action::Redo).unwrap()),
        committed
    );
    reopened
        .run(
            reopened.token(),
            Action::Protect {
                min: [0, 64, 512],
                max: [0, 64, 512],
            },
        )
        .unwrap();
    let locked = reopened.export(reopened.token()).unwrap();
    let (mut locked_edit, _) = Editor::open(locked.clone(), 0, 127).unwrap();
    assert!(locked_edit.run(locked_edit.token(), Action::Undo).is_err());
    assert_eq!(locked_edit.export(locked_edit.token()).unwrap(), locked);
    assert!(Editor::open(bytes[..bytes.len() - 2].to_vec(), 0, 127).is_err());
}
