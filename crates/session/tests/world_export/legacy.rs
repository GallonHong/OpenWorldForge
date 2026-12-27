//! One synthetic chunk west of zero. Slot 12 starts at bit 60 after the
//! 16-entry palette grows to 17 entries, so its high bit crosses a word in 1.15.
use super::*;
use owf_formats::structure::read_be_root;
use std::io::Read;

const CHUNK: [i32; 2] = [-1, 0];
const TARGET: [i32; 3] = [-4, 64, 0];
pub(super) fn fixture(version: i32, numeric: bool) -> NbtRoot {
    let mut fields = vec![
        ("Y".into(), N::Byte(4)),
        ("SkyLight".into(), N::ByteArray(vec![0x55; 2048])),
        ("BlockLight".into(), N::ByteArray(vec![3; 2048])),
        ("ModData".into(), N::Long(-1000)),
    ];
    if numeric {
        let mut low = vec![0; 4096];
        low[..256].fill(1);
        low[12] = 35;
        low[13] = 35;
        low[14] = 54;
        let mut data = vec![0; 2048];
        data[6] = 0xfeu8 as i8;
        data[7] = 2;
        let mut add = vec![0; 2048];
        add[40] = 0x70;
        fields.extend([
            ("Blocks".into(), N::ByteArray(low)),
            ("Data".into(), N::ByteArray(data)),
            ("Add".into(), N::ByteArray(add)),
        ]);
    } else {
        let mut words = vec![0; 256];
        words[..16].fill(0x1111_1111_1111_1111);
        words[0] = 0x1211_1111_1111_1111;
        let palette = [
            "air",
            "stone",
            "chest",
            "glass",
            "cobblestone",
            "dirt",
            "oak_planks",
            "granite",
            "andesite",
            "iron_block",
            "diamond_block",
            "bricks",
            "stone_bricks",
            "blue_wool",
            "ice",
            "black_wool",
        ];
        fields.extend([
            (
                "Palette".into(),
                N::List {
                    elem_type: 10,
                    items: palette
                        .into_iter()
                        .map(|s| {
                            N::Compound(vec![("Name".into(), N::String(format!("minecraft:{s}")))])
                        })
                        .collect(),
                },
            ),
            ("BlockStates".into(), N::LongArray(words)),
        ]);
    }
    let mut level = vec![
        ("xPos".into(), N::Int(-1)),
        ("zPos".into(), N::Int(0)),
        (
            "Sections".into(),
            N::List {
                elem_type: 10,
                items: vec![N::Compound(fields)],
            },
        ),
        (
            "TileEntities".into(),
            N::List {
                elem_type: 10,
                items: vec![N::Compound(vec![
                    ("id".into(), N::String("minecraft:chest".into())),
                    ("x".into(), N::Int(-2)),
                    ("y".into(), N::Int(64)),
                    ("z".into(), N::Int(0)),
                    ("CustomName".into(), N::String("stock fixture".into())),
                ])],
            },
        ),
        (
            "Entities".into(),
            N::List {
                elem_type: 10,
                items: vec![N::Compound(vec![(
                    "opaque".into(),
                    N::IntArray(vec![10, 20, 30]),
                )])],
            },
        ),
        ("Biomes".into(), N::IntArray(vec![1; 256])),
        (
            "Heightmaps".into(),
            N::Compound(vec![
                ("WORLD_SURFACE".into(), N::LongArray(vec![1; 37])),
                ("Other".into(), N::Byte(4)),
            ]),
        ),
        ("isLightOn".into(), N::Byte(1)),
        (
            "Status".into(),
            N::String(
                if version <= 1631 {
                    "postprocessed"
                } else {
                    "full"
                }
                .into(),
            ),
        ),
    ];
    if numeric {
        level.retain(|(key, _)| {
            !matches!(String::as_str(key), "Status" | "Heightmaps" | "isLightOn")
        });
        level.extend([
            ("TerrainPopulated".into(), N::Byte(1)),
            ("LightPopulated".into(), N::Byte(1)),
            ("HeightMap".into(), N::IntArray(vec![65; 256])),
        ]);
    }
    NbtRoot {
        name: String::new(),
        entries: vec![
            ("DataVersion".into(), N::Int(version)),
            ("Level".into(), N::Compound(level)),
        ],
    }
}
fn encode(root: &NbtRoot, codec: u8) -> Vec<u8> {
    let raw = write_be_root(root).unwrap();
    let data = match codec {
        1 => {
            let mut e = flate2::write::GzEncoder::new(Vec::new(), Default::default());
            e.write_all(&raw).unwrap();
            e.finish().unwrap()
        }
        2 => {
            let mut e = flate2::write::ZlibEncoder::new(Vec::new(), Default::default());
            e.write_all(&raw).unwrap();
            e.finish().unwrap()
        }
        3 => raw,
        _ => unreachable!(),
    };
    let mut r = ((data.len() + 1) as u32).to_be_bytes().to_vec();
    r.push(codec);
    r.extend(data);
    r
}
pub(super) fn input(root: &NbtRoot, version: i32, codec: u8) -> (Editor, Files) {
    let record = encode(root, codec);
    let n = record.len().div_ceil(4096);
    let mut region = vec![0; (2 + n) * 4096];
    region[8192..8192 + record.len()].copy_from_slice(&record);
    let h = header(CHUNK);
    region[h..h + 4].copy_from_slice(&(512 + n as u32).to_be_bytes());
    let level = write_be_root(&NbtRoot {
        name: "".into(),
        entries: vec![(
            "Data".into(),
            N::Compound(vec![("DataVersion".into(), N::Int(version))]),
        )],
    })
    .unwrap();
    let files = Files::from([("level.dat".into(), level), (name(CHUNK), region)]);
    let view = java_window(CHUNK, vec![(CHUNK, record)], || false).unwrap();
    assert_eq!(view.tiles[4].status, "loaded", "{:?}", view.tiles[4]);
    let id = Source {
        bedrock: false,
        source_id: "a".repeat(64),
        data_version: version,
        name: "test".into(),
    };
    (
        Editor::world_window(None, id, CHUNK, Some(view.volume))
            .unwrap()
            .0,
        files,
    )
}
fn read(folder: &str, codec: u8) -> NbtRoot {
    let bytes = fs::read(Path::new(folder).join(name(CHUNK))).unwrap();
    let i = header(CHUNK);
    let pos = (u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap()) >> 8) as usize * 4096;
    let n = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
    let record = bytes[pos..pos + 4 + n].to_vec();
    assert_eq!(record[4], codec);
    let v = java_window(CHUNK, vec![(CHUNK, record.clone())], || false)
        .unwrap()
        .volume;
    assert_eq!(
        v.states[*v.grid.get(TARGET).unwrap() as usize].id(),
        "minecraft:gold_block"
    );
    assert!(v.entity_cells.contains(&[-2, 64, 0]));
    let data = &record[5..];
    let mut out = vec![];
    match codec {
        1 => flate2::read::GzDecoder::new(data)
            .read_to_end(&mut out)
            .unwrap(),
        2 => flate2::read::ZlibDecoder::new(data)
            .read_to_end(&mut out)
            .unwrap(),
        _ => {
            out.extend(data);
            out.len()
        }
    };
    read_be_root(&out, Default::default()).unwrap()
}
fn section(root: &NbtRoot) -> &N {
    let N::List { items, .. } = root.field("Level").unwrap().field("Sections").unwrap() else {
        panic!()
    };
    &items[0]
}

#[test]
fn dense_and_padded_word_growth_preserve_mixed_versions_and_saved_projects() {
    for (version, codec) in [
        (1519, 1),
        (1631, 2),
        (1976, 3),
        (2230, 2),
        (2566, 3),
        (2586, 2),
        (2724, 1),
        (2730, 2),
    ] {
        let out = Temp::new();
        let raw = fixture(version, false);
        let (mut e, files) = input(&raw, if version == 2230 { 2730 } else { version }, codec);
        paint(&mut e, TARGET, TARGET);
        let saved = e.export(e.token()).unwrap();
        let (editor, _) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
        let mut job = staged(&editor, 1, &out.0, &files);
        job.prepare(&|| false).unwrap();
        let copy = job.publish(&editor).unwrap();
        let decoded = read(&copy.path, codec);
        assert_eq!(decoded.field("DataVersion"), raw.field("DataVersion"));
        for key in [
            "TileEntities",
            "Entities",
            "Biomes",
            "Heightmaps",
            "isLightOn",
        ] {
            assert_eq!(
                decoded.field("Level").unwrap().field(key),
                raw.field("Level").unwrap().field(key)
            );
        }
        let N::LongArray(words) = section(&decoded).field("BlockStates").unwrap() else {
            panic!()
        };
        if version <= 2230 {
            assert_eq!(words.len(), 320);
            assert_eq!(words[1] & 1, 1);
        } else {
            assert_eq!(words.len(), 342);
            assert_eq!(words[1] & 31, 16);
            assert_eq!(words[0] as u64 >> 60, 0);
        }
    }
}

#[test]
fn numeric_preserves_other_nibbles_extended_ids_light_and_container() {
    for (version, codec) in [(1139, 1), (1241, 2), (1343, 3)] {
        let out = Temp::new();
        let raw = fixture(version, true);
        let (mut e, files) = input(&raw, version, codec);
        paint(&mut e, TARGET, TARGET);
        let mut job = staged(&e, 1, &out.0, &files);
        job.prepare(&|| false).unwrap();
        let next = read(&job.publish(&e).unwrap().path, codec);
        let mut expected = raw.clone();
        let N::List { items, .. } = expected
            .field_mut("Level")
            .unwrap()
            .field_mut("Sections")
            .unwrap()
        else {
            panic!()
        };
        let N::ByteArray(blocks) = items[0].field_mut("Blocks").unwrap() else {
            panic!()
        };
        blocks[12] = 41;
        let N::ByteArray(data) = items[0].field_mut("Data").unwrap() else {
            panic!()
        };
        data[6] = 0xf0u8 as i8;
        assert_eq!(next, expected);
    }
}

#[test]
fn numeric_new_geometry_and_mixed_unknown_versions_fail_without_publishing() {
    for (version, newer) in [(1343, false), (2730, true)] {
        let out = Temp::new();
        let raw = fixture(version, !newer);
        let (mut e, files) = input(&raw, if newer { 2230 } else { version }, 3);
        let point = if newer { TARGET } else { [-4, 65, 0] };
        paint(&mut e, point, point);
        let mut job = staged(&e, 1, &out.0, &files);
        assert!(job.prepare(&|| false).is_err());
        assert!(job.publish(&e).is_err());
        assert_eq!(fs::read_dir(&out.0).unwrap().count(), 0);
    }
}

#[test]
fn geometry_edits_preserve_nonstandard_fields_and_reopen_five_bit_indices() {
    for version in [1976, 2230, 2566, 2730] {
        let out = Temp::new();
        let raw = fixture(version, false);
        let (mut e, files) = input(&raw, version, 2);
        paint(&mut e, TARGET, [-4, 65, 0]);
        let mut job = staged(&e, 1, &out.0, &files);
        job.prepare(&|| false).unwrap();
        let edited = read(&job.publish(&e).unwrap().path, 2);
        let level = edited.field("Level").unwrap();
        assert_eq!(level.field("isLightOn"), None);
        assert_eq!(
            level.field("Heightmaps"),
            Some(&N::Compound(vec![("Other".into(), N::Byte(4))]))
        );
        for k in ["SkyLight", "BlockLight"] {
            assert_eq!(section(&edited).field(k), None);
        }
        assert_eq!(
            section(&edited).field("ModData"),
            section(&raw).field("ModData")
        );
        for key in ["Entities", "TileEntities", "Biomes"] {
            assert_eq!(level.field(key), raw.field("Level").unwrap().field(key));
        }
        // Re-export a 5-bit input. The two changed slots have an index of 16,
        // occupying the last four bits of one long and the first bit of the next.
        let (mut e, files) = input(&edited, version, 2);
        paint(&mut e, [-3, 64, 0], [-3, 64, 0]);
        let mut job = staged(&e, 1, &out.0, &files);
        job.prepare(&|| false).unwrap();
        let verified = read(&job.publish(&e).unwrap().path, 2);
        let N::LongArray(words) = section(&verified).field("BlockStates").unwrap() else {
            panic!()
        };
        if version <= 2230 {
            assert_eq!(words[1] & 63, 33);
        } else {
            assert_eq!(words[1] & 1023, 528);
        }
        if version == 2230 {
            // Reading is intentionally tolerant of both layouts. Writing a
            // dense chunk marked as padded would silently relocate its blocks.
            let mut mixed = verified;
            *mixed.field_mut("DataVersion").unwrap() = N::Int(2730);
            let (mut e, files) = input(&mixed, 2730, 2);
            paint(&mut e, [-5, 64, 0], [-5, 64, 0]);
            let mut job = staged(&e, 1, &out.0, &files);
            assert!(job.prepare(&|| false).unwrap_err().contains("索引布局"));
            assert!(job.publish(&e).is_err());
        }
    }
}
