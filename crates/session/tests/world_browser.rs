use owf_formats::structure::{NbtRoot, NbtValue as N, write_be_root};
use owf_session::world_browser::Browser;
use serde_json::{Value, json};

fn frame(header: Value, bytes: &[u8]) -> Vec<u8> {
    let json = serde_json::to_vec(&header).unwrap();
    let mut result = (json.len() as u32).to_le_bytes().to_vec();
    result.extend(json);
    result.extend(bytes);
    result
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
    let palette = ["minecraft:air", "minecraft:gold_block"]
        .into_iter()
        .map(|id| N::Compound(vec![("Name".into(), N::String(id.into()))]))
        .collect();
    let mut data = vec![0i64; 256];
    data[4 * 16 + 3] = 1i64 << 60;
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
