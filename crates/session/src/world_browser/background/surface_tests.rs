//! Production command parity using only generated Anvil and LevelDB records.
use super::{
    Browser, Snapshot,
    fixture::{frame, warehouse},
    log_fixture,
};
use owf_formats::structure::{NbtRoot, NbtValue as N, read_be_root, write_be_root, write_le_root};
use serde_json::json;
use std::{cell::Cell, time::Instant};

const NAMES: [&str; 8] = [
    "air",
    "stone",
    "water",
    "glass",
    "barrier",
    "light",
    "structure_void",
    "oak_planks",
];
fn value(x: usize, y: usize, z: usize, roof: bool) -> usize {
    if !roof {
        return 1 + (x + z + y) % 3;
    }
    match y {
        0 => 1,
        5 => 2,
        9 if z < 4 => 3,
        11 if x == 13 => 7,
        15 => 4 + x % 3,
        _ => 0,
    }
}
fn java(x: i32, z: i32, count: i8) -> Vec<u8> {
    let mut sections = vec![];
    for n in (0..count).rev() {
        let mut words = vec![0i64; 256];
        for i in 0..4096 {
            let id = value(i & 15, i >> 8, (i >> 4) & 15, n + 1 == count);
            words[i / 16] |= (id as i64) << (4 * (i & 15));
        }
        let palette = NAMES
            .iter()
            .map(|name| {
                N::Compound(vec![(
                    "Name".into(),
                    N::String(format!("minecraft:{name}")),
                )])
            })
            .collect();
        sections.push(N::Compound(vec![
            ("Y".into(), N::Byte(n - 2)),
            (
                "block_states".into(),
                N::Compound(vec![
                    (
                        "palette".into(),
                        N::List {
                            elem_type: 10,
                            items: palette,
                        },
                    ),
                    ("data".into(), N::LongArray(words)),
                ]),
            ),
        ]));
    }
    let root = NbtRoot {
        name: String::new(),
        entries: vec![
            ("xPos".into(), N::Int(x)),
            ("zPos".into(), N::Int(z)),
            ("DataVersion".into(), N::Int(3465)),
            (
                "sections".into(),
                N::List {
                    elem_type: 10,
                    items: sections,
                },
            ),
        ],
    };
    anvil(&root)
}
fn anvil(root: &NbtRoot) -> Vec<u8> {
    let bytes = write_be_root(root).unwrap();
    let mut out = ((bytes.len() + 1) as u32).to_be_bytes().to_vec();
    out.push(3);
    out.extend(bytes);
    out
}
fn key(x: i32, z: i32, kind: u8) -> Vec<u8> {
    [
        x.to_le_bytes().as_slice(),
        z.to_le_bytes().as_slice(),
        &[kind],
    ]
    .concat()
}
fn bedrock(y: i8, roof: bool) -> Vec<u8> {
    let mut out = vec![9, 1, y as u8, 8];
    let mut words = vec![0u32; 512];
    for i in 0..4096 {
        let id = value(i >> 8, i & 15, (i >> 4) & 15, roof);
        words[i / 8] |= (id as u32) << (4 * (i & 7));
    }
    for word in words {
        out.extend(word.to_le_bytes());
    }
    out.extend((NAMES.len() as u32).to_le_bytes());
    for id in NAMES {
        out.extend(
            write_le_root(&NbtRoot {
                name: String::new(),
                entries: vec![
                    ("name".into(), N::String(format!("minecraft:{id}"))),
                    ("states".into(), N::Compound(vec![])),
                    ("version".into(), N::Int(18087969)),
                ],
            })
            .unwrap(),
        );
    }
    out
}
fn setup(is_bedrock: bool, count: i8) -> (Browser, Vec<u8>) {
    let mut log = vec![];
    let mut data = vec![];
    let mut records = vec![];
    for z in -1..=1 {
        for x in -1..=1 {
            if is_bedrock {
                let rows = (0..count)
                    .map(|n| {
                        let mut k = key(x, z, 47);
                        k.push((n - 2) as u8);
                        (k, Some(bedrock(n - 2, n + 1 == count)))
                    })
                    .collect::<Vec<_>>();
                let seq = 100 + log.len() as u64;
                let mut block = log_fixture::physical(1, &log_fixture::batch(seq, &rows));
                assert!(block.len() < 32768);
                block.resize(32768, 0);
                log.extend(block);
            } else {
                let bytes = java(x, z, count);
                records.push(([x, z], bytes.len()));
                data.extend(bytes);
            }
        }
    }
    let mut files = vec![];
    let mut buf = vec![];
    if is_bedrock {
        let mut db = log_fixture::files(&[]);
        db.insert("000004.log".into(), log);
        for (name, member) in db {
            files.push((name, member.len()));
            buf.extend(member);
        }
    }
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":is_bedrock,"files":files}),
            &buf,
        ))
        .unwrap();
    (
        browser,
        frame(
            json!({"generation":2,"token":1,"records":records,"center":[0,0],"mesh":false}),
            &data,
        ),
    )
}

fn compare(browser: &Browser, bytes: &[u8]) -> Snapshot {
    let expected = browser.read_surface(bytes, |_| false, false).unwrap();
    let actual = browser.surface(bytes, |_| false).unwrap();
    assert_eq!(
        serde_json::to_vec(&actual).unwrap(),
        serde_json::to_vec(&expected).unwrap()
    );
    actual
}
#[test]
fn every_column_matches_including_markers_glass_water_and_negative_sections() {
    for is_bedrock in [false, true] {
        let (browser, bytes) = setup(is_bedrock, 3);
        let view = compare(&browser, &bytes);
        assert_eq!(view.tiles.len(), 9);
        for t in &view.tiles {
            assert_eq!(t.status, "loaded", "{:?}", t.diagnostic);
            for i in 0..256 {
                let (name, height) = if i & 15 == 13 {
                    ("minecraft:oak_planks", 11)
                } else if i >> 4 < 4 {
                    ("minecraft:glass", 9)
                } else {
                    ("minecraft:water", 5)
                };
                assert_eq!(t.top[i], height);
                assert_eq!(view.palette[t.ids[i] as usize], name);
            }
        }
        let calls = Cell::new(0);
        assert!(
            browser
                .surface(&bytes, |_| {
                    calls.set(calls.get() + 1);
                    calls.get() > 12
                })
                .is_err()
        );
        compare(&browser, &bytes);
    }
}
#[test]
fn preserving_entities_and_bad_neighbors_does_not_require_publishing_a_volume() {
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":false,"files":[]}),
            &[],
        ))
        .unwrap();
    let (records, bytes) = warehouse();
    let data = frame(
        json!({"generation":2,"token":1,"mesh":false,"records":records,"center":[0,32]}),
        &bytes,
    );
    compare(&browser, &data);
    let mut bad = java(0, 0, 2);
    bad.pop();
    let mut data = java(-1, 0, 2);
    let records = vec![([-1, 0], data.len()), ([0, 0], bad.len())];
    data.extend(bad);
    let view = compare(
        &browser,
        &frame(
            json!({"generation":3,"token":1,"mesh":false,"records":records,"center":[0,0]}),
            &data,
        ),
    );
    assert_eq!(view.tiles[3].status, "loaded");
    assert_eq!(view.tiles[4].status, "corrupted");
    assert!(view.tiles[4].ids.is_empty());
}
#[test]
fn top_section_cannot_hide_invalid_data_and_numeric_neighbors_take_the_full_path() {
    let (browser, _) = setup(false, 1);
    // An all-column roof precedes an invalid final palette index below it.
    let mut root = read_be_root(&java(0, 0, 2)[5..], Default::default()).unwrap();
    let Some(N::List { items, .. }) = root.field_mut("sections") else {
        panic!()
    };
    let Some(N::LongArray(words)) = items[1]
        .field_mut("block_states")
        .unwrap()
        .field_mut("data")
    else {
        panic!()
    };
    words[255] |= 15i64 << 60;
    let corrupt = anvil(&root);
    let q = frame(
        json!({"generation":6,"token":1,"mesh":false,"records":[[[0,0],corrupt.len()]],"center":[0,0]}),
        &corrupt,
    );
    let result = compare(&browser, &q);
    assert_eq!(result.tiles[4].diagnostic, Some("子区块调色板编号越界"));
    assert!(result.tiles[4].top.is_empty());
    assert_eq!(result.palette, ["minecraft:air"]);
    let old = NbtRoot {
        name: String::new(),
        entries: vec![
            ("DataVersion".into(), N::Int(1343)),
            (
                "Level".into(),
                N::Compound(vec![
                    ("xPos".into(), N::Int(0)),
                    ("zPos".into(), N::Int(0)),
                    (
                        "Sections".into(),
                        N::List {
                            elem_type: 10,
                            items: vec![N::Compound(vec![
                                ("Y".into(), N::Byte(0)),
                                ("Blocks".into(), N::ByteArray(vec![1; 4096])),
                                ("Data".into(), N::ByteArray(vec![0; 2048])),
                            ])],
                        },
                    ),
                ]),
            ),
        ],
    };
    let mut input = java(-1, 0, 3);
    let numeric = anvil(&old);
    let records = vec![([-1, 0], input.len()), ([0, 0], numeric.len())];
    input.extend(numeric);
    let bytes = frame(
        json!({"generation":7,"token":1,"mesh":false,"records":records,"center":[0,0]}),
        &input,
    );
    let result = compare(&browser, &bytes);
    assert_eq!(result.tiles[3].top[13], 11);
    assert_eq!(result.tiles[4].top[13], 15);
    assert_eq!(
        result.palette[result.tiles[4].ids[13] as usize],
        "minecraft:stone"
    );
}

#[test]
#[ignore = "release-only wall clock comparison, no fixed host-speed assertions"]
fn surface_timing() {
    for bedrock in [false, true] {
        for depth in [1, 8] {
            let (browser, bytes) = setup(bedrock, depth);
            let result = compare(&browser, &bytes);
            assert!(result.tiles.iter().all(|t| t.status == "loaded"));
            let mut timings = [vec![], vec![]];
            for i in 0..24 {
                for n in [i % 2, 1 - i % 2] {
                    let start = Instant::now();
                    let page = browser.read_surface(&bytes, |_| false, n == 1).unwrap();
                    std::hint::black_box(page);
                    timings[n].push(start.elapsed().as_micros());
                }
            }
            for sample in &mut timings {
                sample.sort_unstable();
            }
            println!(
                "bedrock={bedrock} sections={depth} 9 chunks, 24 iterations, full p50/p95={} / {} us, columns={} / {} us",
                timings[0][11], timings[0][22], timings[1][11], timings[1][22]
            );
        }
    }
}
