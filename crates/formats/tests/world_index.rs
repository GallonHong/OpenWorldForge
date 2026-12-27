//! Every fixture is generated here. No player worlds or downloads.
use flate2::{
    Compression,
    write::{DeflateEncoder, GzEncoder, ZlibEncoder},
};
use owf_formats::structure::{NbtRoot, NbtValue as N, write_be_root, write_le_root};
use owf_formats::world_index::{
    BedrockIndex, Window, block_to_chunk, chunk_to_region, java_surface, java_window,
};
use owf_world::block::PropertyValue;
use std::{cell::Cell, io::Write};

#[path = "fixtures/leveldb.rs"]
mod db;
use db::{Files, Record, batch, crc, files, physical, var};
fn status(w: &Window, at: [i32; 2]) -> &'static str {
    w.tiles.iter().find(|tile| tile.at == at).unwrap().status
}
fn id(w: &Window, at: [i32; 3]) -> &str {
    w.volume.states[*w.volume.grid.get(at).unwrap() as usize].id()
}

fn compress(data: &[u8], codec: u8) -> Vec<u8> {
    macro_rules! encode {
        ($ty:ident) => {{
            let mut e = $ty::new(Vec::new(), Compression::fast());
            e.write_all(data).unwrap();
            e.finish().unwrap()
        }};
    }
    match codec {
        1 => encode!(GzEncoder),
        2 => encode!(ZlibEncoder),
        4 => encode!(DeflateEncoder),
        _ => data.to_vec(),
    }
}

fn java([x, z]: [i32; 2], codec: u8) -> Vec<u8> {
    let state = N::Compound(vec![(
        "Name".into(),
        N::String("minecraft:gold_block".into()),
    )]);
    let palette = N::List {
        elem_type: 10,
        items: vec![state],
    };
    let section = N::Compound(vec![
        ("Y".into(), N::Byte(-1)),
        (
            "block_states".into(),
            N::Compound(vec![("palette".into(), palette)]),
        ),
    ]);
    let root = NbtRoot {
        name: String::new(),
        entries: vec![
            ("xPos".into(), N::Int(x)),
            ("zPos".into(), N::Int(z)),
            (
                "sections".into(),
                N::List {
                    elem_type: 10,
                    items: vec![section],
                },
            ),
        ],
    };
    let bytes = compress(&write_be_root(&root).unwrap(), codec);
    let mut out = ((bytes.len() + 1) as u32).to_be_bytes().to_vec();
    out.push(codec);
    out.extend(bytes);
    out
}

#[test]
fn negative_and_positive_anvil_seams_are_not_truncated() {
    for (x, c, r) in [
        (-513, -33, -2),
        (-512, -32, -1),
        (-1, -1, -1),
        (0, 0, 0),
        (511, 31, 0),
        (512, 32, 1),
    ] {
        let at = block_to_chunk([x, x]);
        assert_eq!(at, [c, c]);
        assert_eq!(chunk_to_region(at), [r, r]);
    }
    for center in [0, 32] {
        let records = [(center - 1, 1), (center, 2), (center + 1, 3)]
            .map(|(x, codec)| ([x, x], java([x, x], codec)));
        let projected = java_surface([center, center], &records, || false, |_| false)
            .unwrap()
            .unwrap();
        for index in [0, 4, 8] {
            let row = &projected.tiles[index];
            assert_eq!(row.tile.status, "loaded");
            assert_eq!(row.top, [-1; 256]);
            assert!(
                row.ids
                    .iter()
                    .all(|&id| projected.palette[id as usize] == "minecraft:gold_block")
            );
        }
        let w = java_window([center, center], records.into(), || false).unwrap();
        assert_eq!(w.volume.chunks, 3);
        assert_eq!(w.volume.known_pages.len(), 3);
        for block in [center * 16 - 1, center * 16, center * 16 + 16] {
            assert_eq!(id(&w, [block, -1, block]), "minecraft:gold_block");
        }
    }
}

#[test]
fn java_rejects_misplaced_and_bad_records_without_leaking_partially_decoded_data() {
    let mut wrong_length = java([-1, -1], 3);
    wrong_length.push(0);
    let mut trailing = java([1, 1], 2);
    trailing.push(0);
    let len = (trailing.len() - 4) as u32;
    trailing[..4].copy_from_slice(&len.to_be_bytes());
    let records = vec![
        ([-1, -1], wrong_length),
        ([0, 0], java([1, 0], 3)),
        ([0, 1], java([0, 1], 130)),
        ([1, 0], vec![]),
        ([1, 1], trailing),
        ([-1, 0], java([-1, 0], 2)),
    ];
    let projected = java_surface([0, 0], &records, || false, |_| false)
        .unwrap()
        .unwrap();
    let w = java_window([0, 0], records, || false).unwrap();
    for (tile, row) in w.tiles.iter().zip(&projected.tiles) {
        assert_eq!(*tile, row.tile);
        assert_eq!(row.ids.is_empty(), tile.status != "loaded");
    }
    assert_eq!(w.volume.chunks, 1);
    assert_eq!(w.volume.counts, [0, 4096]);
    assert_eq!(status(&w, [-1, 0]), "loaded");
    assert_eq!(status(&w, [0, 1]), "unsupported");
    assert_eq!(status(&w, [-1, 1]), "ungenerated");
    for at in [[0, 0], [1, 0], [-1, -1], [1, 1]] {
        assert_eq!(status(&w, at), "corrupted")
    }
    assert!(java_window([0, 0], vec![([2, 0], vec![])], || false).is_err());
    assert!(java_window([0, 0], vec![([0, 0], vec![]); 2], || false).is_err());
    assert!(java_window([0, 0], vec![], || true).is_err());
    assert!(java_window([i32::MAX, 0], vec![], || false).is_err());
}

fn key(x: i32, z: i32, y: i8, dim: i32) -> Vec<u8> {
    let mut out = x.to_le_bytes().to_vec();
    out.extend(z.to_le_bytes());
    if dim != 0 {
        out.extend(dim.to_le_bytes())
    }
    out.extend([47, y as u8]);
    out
}
fn palette(name: &str) -> Vec<u8> {
    let states = if name == "oak_stairs" {
        vec![
            ("weirdo_direction".into(), N::Int(2)),
            ("upside_down_bit".into(), N::Byte(1)),
        ]
    } else {
        vec![]
    };
    write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            ("name".into(), N::String(format!("minecraft:{name}"))),
            ("states".into(), N::Compound(states)),
            ("version".into(), N::Int(18087969)),
        ],
    })
    .unwrap()
}
fn solid(y: i8, name: &str) -> Vec<u8> {
    let mut out = vec![9, 1, y as u8, 0];
    out.extend(palette(name));
    out
}
fn marker(i: usize) -> Vec<u8> {
    let mut out = vec![8, 1, 6];
    let mut words = vec![0u32; 4096usize.div_ceil(10)];
    words[i / 10] |= 1 << ((i % 10) * 3);
    for word in words {
        out.extend(word.to_le_bytes())
    }
    out.extend(2u32.to_le_bytes());
    out.extend(palette("air"));
    out.extend(palette("oak_stairs"));
    out
}
#[test]
fn wal_v8_v9_negative_height_typed_palette_latest_wins_and_no_dimension_bleed() {
    let mut layers = solid(0, "stone");
    layers[1] = 2;
    layers.push(0);
    layers.extend(palette("water"));
    let records = vec![
        (key(-1, 0, -1, 0), Some(solid(-1, "stone"))),
        (key(-1, 0, -1, 0), Some(marker(15 * 256 + 3 * 16 + 4))),
        (key(-1, 0, -1, 1), Some(solid(-1, "diamond_block"))),
        (key(0, 0, 0, 0), Some(layers)),
        (key(0, 1, 0, 0), Some(solid(0, "air"))),
        (key(1, 0, 0, 0), Some(solid(0, "gold_block"))),
        (key(1, 0, 0, 0), None),
    ];
    let index = BedrockIndex::open(files(&records), || false).unwrap();
    assert_eq!(index.coordinates(), [[-1, 0], [0, 0], [0, 1]]);
    assert_eq!(index.dimensions(), [0, 1]);
    let bytes = index.approximate_bytes();
    let w = index.window([0, 0], || false).unwrap();
    assert_eq!(status(&w, [1, 0]), "ungenerated");
    assert_eq!(status(&w, [0, 1]), "loaded");
    assert!(w.volume.known_pages.contains(&[0, 0, 1]));
    assert_eq!(w.volume.secondary, 4096);
    assert_eq!(id(&w, [0, 0, 0]), "minecraft:stone");
    let at = [-1, -12, 3];
    assert_eq!(id(&w, at), "minecraft:oak_stairs");
    let state = &w.volume.states[*w.volume.grid.get(at).unwrap() as usize];
    assert_eq!(
        state.property("weirdo_direction"),
        Some(&PropertyValue::Int(2))
    );
    assert_eq!(
        state.property("upside_down_bit"),
        Some(&PropertyValue::Bool(true))
    );
    assert_eq!(w.volume.counts.iter().sum::<u32>(), 4097);
    let projected = index.surface([0, 0], || false, |_| false).unwrap();
    let stair = &projected.tiles[3];
    assert_eq!(stair.top[63], -12);
    assert_eq!(
        projected.palette[stair.ids[63] as usize],
        "minecraft:oak_stairs"
    );
    assert!(
        projected.tiles[4]
            .ids
            .iter()
            .all(|&id| projected.palette[id as usize] == "minecraft:stone")
    );
    assert!(projected.tiles[7].top.iter().all(|&y| y == i32::MIN));
    assert_eq!(index.approximate_bytes(), bytes);
}

#[test]
fn invalid_subchunks_are_local_and_deferred_until_requested() {
    let mut bad = marker(0);
    bad[3] = 7;
    let index = BedrockIndex::open(
        files(&[
            (key(0, 0, 0, 0), Some(solid(0, "gold_block"))),
            (key(5, 0, 1, 0), Some(solid(1, "glass"))),
            (key(5, 0, 2, 0), Some(bad)),
            (key(6, 0, 0, 0), Some(vec![8, 1, 1])),
            (key(5, 1, 0, 0), Some(vec![12, 1, 0])),
            (key(4, 0, 1, 0), Some(solid(0, "stone"))),
        ]),
        || false,
    )
    .unwrap();
    let w = index.window([0, 0], || false).unwrap();
    assert_eq!(w.volume.chunks, 1);
    assert_eq!(w.volume.states.len(), 2);
    let w = index.window([5, 0], || false).unwrap();
    let projected = index.surface([5, 0], || false, |_| false).unwrap();
    for (old, new) in w.tiles.iter().zip(&projected.tiles) {
        assert_eq!(old, &new.tile);
        assert!(new.top.is_empty() && new.ids.is_empty());
    }
    assert_eq!(projected.palette, ["minecraft:air"]);
    assert_eq!(status(&w, [5, 0]), "corrupted");
    assert_eq!(status(&w, [4, 0]), "corrupted");
    assert_eq!(status(&w, [6, 0]), "unsupported");
    assert_eq!(status(&w, [5, 1]), "unsupported");
    assert_eq!(status(&w, [4, 1]), "ungenerated");
    assert!(w.volume.known_pages.is_empty() && w.volume.pages.is_empty());
    assert_eq!(w.volume.states.len(), 1);
}

#[test]
fn surface_keeps_layer_priority_flags_duplicates_and_checks_hidden_vertical_limits() {
    let mut layered = vec![9, 2, 255, 4];
    // X=0,Z=0. The highest cell holds a hidden marker, then structure_void
    // and then a real primary block. Secondary water may fill only the void.
    let mut packed = vec![0u32; 256];
    packed[0] = 1 << 30 | 2 << 28 | 3 << 26;
    for word in packed {
        layered.extend(word.to_le_bytes());
    }
    layered.extend(4u32.to_le_bytes());
    for id in ["air", "barrier", "structure_void", "stone"] {
        layered.extend(palette(id));
    }
    layered.push(0);
    layered.extend(palette("water"));
    let mut ek = vec![0; 8];
    ek.push(49);
    let entity = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            ("x".into(), N::Int(0)),
            ("y".into(), N::Int(-3)),
            ("z".into(), N::Int(0)),
        ],
    })
    .unwrap();
    let mut invalid = marker(0);
    invalid[3] = 7;
    let db = BedrockIndex::open(
        files(&[
            (key(0, 0, -1, 0), Some(layered)),
            (ek, Some(entity.repeat(2))),
            (key(1, 0, 31, 0), Some(solid(31, "barrier"))),
            (key(0, 1, 0, 0), Some(invalid)),
            (key(0, 1, 1, 0), Some(solid(1, "stone"))),
        ]),
        || false,
    )
    .unwrap();
    let full = db.browse_window([0, 0], || false).unwrap();
    let projected = db
        .surface([0, 0], || false, |s| s == "minecraft:barrier")
        .unwrap();
    for (tile, row) in full.tiles.iter().zip(&projected.tiles) {
        assert_eq!(tile, &row.tile);
    }
    let wet = &projected.tiles[4];
    assert_eq!(wet.tile.diagnostic, Some(BedrockIndex::DUPLICATE_ENTITY));
    assert_eq!(wet.top[0], -2);
    assert_eq!(projected.palette[wet.ids[0] as usize], "minecraft:water");
    assert_eq!(wet.top[1], -1);
    assert_eq!(id(&full, [0, -3, 0]), "minecraft:stone");
    assert_eq!(
        projected.tiles[5].tile.diagnostic,
        Some("预览跨度超过 512 格")
    );
    assert_eq!(
        projected.tiles[7].tile.diagnostic,
        Some("基岩调色板编号越界")
    );
    assert!(projected.tiles[5].ids.is_empty() && projected.tiles[7].top.is_empty());
    assert_eq!(
        status(&db.window([0, 0], || false).unwrap(), [0, 0]),
        "corrupted"
    );
}

#[test]
fn wal_fragmentation_manifest_live_set_crc_budget_and_cancellation() {
    let mut db = files(&[]);
    let data = batch(
        1,
        &[
            (b"irrelevant".to_vec(), Some(vec![1; 40000])),
            (key(0, 0, 0, 0), Some(solid(0, "stone"))),
        ],
    );
    let mut log = physical(2, &data[..32761]);
    log.extend(physical(4, &data[32761..]));
    db.insert("000004.log".into(), log);
    db.insert("000003.log".into(), vec![0xff; 24]);
    db.insert("000001.ldb".into(), vec![0; 1]);
    let index = BedrockIndex::open(db.clone(), || false).unwrap();
    assert_eq!(index.coordinates(), [[0, 0]]);
    assert!(index.approximate_bytes() < 1000);
    let polls = Cell::new(0);
    assert!(
        index
            .window([0, 0], || {
                polls.set(polls.get() + 1);
                polls.get() >= 6
            })
            .is_err()
    );
    assert!(BedrockIndex::open(db.clone(), || true).is_err());
    for name in ["CURRENT", "MANIFEST-000001", "000004.log"] {
        let mut invalid = db.clone();
        invalid.remove(name);
        assert!(BedrockIndex::open(invalid, || false).is_err());
    }
    let mut oversized = db.clone();
    for n in 0..4097 {
        oversized.insert(format!("skip{n}"), vec![]);
    }
    assert!(BedrockIndex::open(oversized, || false).is_err());
    db.get_mut("000004.log").unwrap()[8] ^= 1;
    assert!(
        BedrockIndex::open(db, || false)
            .err()
            .unwrap()
            .contains("CRC")
    );
}

fn one_entry(key: &[u8], value: &[u8]) -> Vec<u8> {
    let mut out = vec![0];
    out.extend(var(key.len()));
    out.extend(var(value.len()));
    out.extend(key);
    out.extend(value);
    out.extend(0u32.to_le_bytes());
    out.extend(1u32.to_le_bytes());
    out
}
fn append_block(table: &mut Vec<u8>, data: &[u8], codec: u8) -> Vec<u8> {
    let mut bytes = compress(data, codec);
    let mut handle = var(table.len());
    handle.extend(var(bytes.len()));
    bytes.push(codec);
    table.extend(&bytes);
    table.extend(crc(&bytes));
    handle
}
fn sst(codec: u8) -> Vec<u8> {
    let mut data = vec![];
    let mut key = key(-1, -1, 0, 0);
    key.extend(((8u64 << 8) | 1).to_le_bytes());
    let mut value = append_block(&mut data, &one_entry(&key, &solid(0, "stone")), codec);
    value.resize(20, 0);
    let mut footer = append_block(&mut data, &[0, 0, 0, 0, 1, 0, 0, 0], 0);
    footer.extend(append_block(&mut data, &one_entry(&key, &value), 4));
    footer.resize(40, 0);
    footer.extend(0xdb4775248b80fb57u64.to_le_bytes());
    data.extend(footer);
    data
}
fn with_table(codec: u8, records: &[Record]) -> Files {
    let mut db = files(records);
    let table = sst(codec);
    let mut edit = vec![7, 2, 5];
    edit.extend(var(table.len()));
    edit.extend([0, 0]);
    db.get_mut("MANIFEST-000001")
        .unwrap()
        .extend(physical(1, &edit));
    db.insert("000005.ldb".into(), table);
    db
}

#[test]
fn staged_snapshot_over_64_mib_reads_active_table_and_log_without_retaining_them() {
    use std::{collections::BTreeMap, fs::OpenOptions};
    let mut opts = OpenOptions::new();
    opts.create_new(true).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(0).custom_flags(0x04000000);
    }
    let path = std::env::temp_dir().join(format!("owf-index-test-{}.tmp", std::process::id()));
    let mut file = opts.open(&path).unwrap();
    #[cfg(not(windows))]
    std::fs::remove_file(&path).unwrap();
    let mut offsets = BTreeMap::new();
    let mut offset = 0u64;
    let padding = batch(70, &[(b"unused".to_vec(), Some(vec![1; 32000]))]);
    let mut record = physical(1, &padding);
    record.resize(32768, 0);
    for number in [6, 7] {
        offsets.insert(format!("{number:06}.log"), (offset, 32 * 1024 * 1024));
        for _ in 0..1024 {
            file.write_all(&record).unwrap();
            offset += record.len() as u64;
        }
    }
    for (name, data) in with_table(4, &[(key(0, 0, 0, 0), Some(solid(0, "glass")))]) {
        offsets.insert(name, (offset, data.len()));
        file.write_all(&data).unwrap();
        offset += data.len() as u64;
    }
    assert!(offset > 64 * 1024 * 1024);
    let mut invalid = offsets.clone();
    invalid.get_mut("CURRENT").unwrap().0 = 0;
    assert!(BedrockIndex::open_staged(file.try_clone().unwrap(), invalid, || false).is_err());
    assert!(
        BedrockIndex::open_staged(file.try_clone().unwrap(), offsets.clone(), || true).is_err()
    );
    let index = BedrockIndex::open_staged(file, offsets, || false).unwrap();
    assert!(index.approximate_bytes() < 1024);
    assert_eq!(index.coordinates(), [[-1, -1], [0, 0]]);
    let w = index.window([0, 0], || false).unwrap();
    assert_eq!(id(&w, [-1, 1, -1]), "minecraft:stone");
    assert_eq!(id(&w, [0, 1, 0]), "minecraft:glass");
}

#[test]
fn raw_deflate_zlib_and_uncompressed_tables_obey_wal_tombstones() {
    for codec in [0, 2, 4] {
        let index = BedrockIndex::open(with_table(codec, &[]), || false).unwrap();
        let w = index.window([0, 0], || false).unwrap();
        assert_eq!(id(&w, [-1, 1, -1]), "minecraft:stone");
        let deleted =
            BedrockIndex::open(with_table(codec, &[(key(-1, -1, 0, 0), None)]), || false).unwrap();
        assert!(deleted.coordinates().is_empty());
        let replaced = BedrockIndex::open(
            with_table(codec, &[(key(-1, -1, 0, 0), Some(solid(0, "glass")))]),
            || false,
        )
        .unwrap();
        assert_eq!(
            id(&replaced.window([0, 0], || false).unwrap(), [-1, 1, -1]),
            "minecraft:glass"
        );
    }
    let err = BedrockIndex::open(with_table(1, &[]), || false)
        .err()
        .unwrap();
    assert!(err.contains("压缩类型"));
    let mut db = with_table(4, &[]);
    db.get_mut("000005.ldb").unwrap()[0] ^= 1;
    assert!(
        BedrockIndex::open(db, || false)
            .err()
            .unwrap()
            .contains("CRC")
    );
    let mut db = with_table(4, &[]);
    db.remove("000005.ldb");
    assert!(BedrockIndex::open(db, || false).is_err());
}

#[test]
fn truncated_zlib_cannot_publish_a_complete_but_unverified_nbt_payload() {
    let mut record = java([0, 0], 2);
    record.truncate(record.len() - 3);
    let length = (record.len() - 4) as u32;
    record[..4].copy_from_slice(&length.to_be_bytes());
    let w = java_window([0, 0], vec![([0, 0], record)], || false).unwrap();
    assert_eq!(status(&w, [0, 0]), "corrupted");
    assert!(w.volume.pages.is_empty());
}

#[test]
fn generated_column_markers_cannot_turn_unread_sections_into_empty_terrain() {
    let mut marker = key(0, 0, 0, 0);
    marker.truncate(8);
    marker.push(44);
    let index = BedrockIndex::open(files(&[(marker.clone(), Some(vec![40]))]), || false).unwrap();
    let w = index.window([0, 0], || false).unwrap();
    assert_eq!(status(&w, [0, 0]), "unsupported");
    assert_eq!(status(&w, [0, 1]), "ungenerated");
    assert!(w.volume.known_pages.is_empty());
    let deleted = BedrockIndex::open(
        files(&[(marker.clone(), Some(vec![40])), (marker, None)]),
        || false,
    )
    .unwrap();
    assert!(deleted.coordinates().is_empty());
}

#[test]
fn duplicate_table_numbers_and_ambiguous_sequences_are_rejected() {
    let mut db = with_table(4, &[]);
    db.insert("000005.sst".into(), db["000005.ldb"].clone());
    assert!(BedrockIndex::open(db, || false).is_err());
    let mut db = with_table(4, &[]);
    db.insert(
        "000004.log".into(),
        physical(
            1,
            &batch(8, &[(key(-1, -1, 0, 0), Some(solid(0, "glass")))]),
        ),
    );
    assert!(BedrockIndex::open(db, || false).is_err());
    let mut db = with_table(4, &[]);
    db.insert(
        "000004.log".into(),
        physical(1, &batch(8, &[(key(-1, -1, 0, 0), None)])),
    );
    assert!(
        BedrockIndex::open(db, || false)
            .unwrap()
            .coordinates()
            .is_empty()
    );
}

#[test]
fn duplicate_entities_do_not_hide_invalid_records_or_bypass_the_entity_budget() {
    let entity = |x, y| {
        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                ("id".into(), N::String("Sign".into())),
                ("x".into(), N::Int(x)),
                ("y".into(), N::Int(y)),
                ("z".into(), N::Int(0)),
            ],
        })
        .unwrap()
    };
    let root = entity(0, 1);
    let mut ek = vec![0; 8];
    ek.push(49);
    for extra in [
        entity(16, 1),
        entity(0, 2048),
        vec![10, 0],
        root.repeat(8191),
    ] {
        let mut values = root.repeat(2);
        values.extend(extra);
        let payload = batch(
            10,
            &[
                (key(0, 0, 0, 0), Some(solid(0, "stone"))),
                (ek.clone(), Some(values)),
            ],
        );
        let mut log = Vec::new();
        let parts = payload.chunks(32761);
        let last = parts.len() - 1;
        for (i, part) in parts.enumerate() {
            let kind = match (i == 0, i == last) {
                (true, true) => 1,
                (true, false) => 2,
                (false, false) => 3,
                (false, true) => 4,
            };
            log.extend(physical(kind, part));
        }
        let mut rows = files(&[]);
        rows.insert("000004.log".into(), log);
        let index = BedrockIndex::open(rows, || false).unwrap();
        let view = index.browse_window([0, 0], || false).unwrap();
        assert_eq!(view.tiles[4].status, "corrupted");
        let projected = index.surface([0, 0], || false, |_| false).unwrap();
        assert_eq!(projected.tiles[4].tile, view.tiles[4]);
        assert!(projected.tiles[4].top.is_empty());
        assert_ne!(
            view.tiles[4].diagnostic,
            Some(BedrockIndex::DUPLICATE_ENTITY)
        );
        assert!(view.volume.known_pages.is_empty());
    }
}

#[test]
fn w05_bedrock_four_chunks_protect_only_affected_entity_and_second_layer_cells() {
    let mut entity_key = key(0, 32, 4, 0);
    entity_key.truncate(8);
    entity_key.push(49);
    let raw = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            ("id".into(), N::String("Sign".into())),
            ("x".into(), N::Int(1)),
            ("y".into(), N::Int(65)),
            ("z".into(), N::Int(513)),
        ],
    })
    .unwrap();
    let mut layered = solid(4, "stone");
    layered[1] = 2;
    // A single non-air layer entry at local [15,1,0].
    let second = marker(15 * 256 + 1);
    layered.extend_from_slice(&second[2..]);
    let db = BedrockIndex::open(
        files(&[
            (key(-1, 31, 4, 0), Some(solid(4, "stone"))),
            (key(0, 31, 4, 0), Some(solid(4, "air"))),
            (key(-1, 32, 4, 0), Some(layered)),
            (key(0, 32, 4, 0), Some(solid(4, "stone"))),
            (entity_key, Some(raw)),
        ]),
        || false,
    )
    .unwrap();
    let w = db.window([0, 32], || false).unwrap();
    assert_eq!(w.volume.known_pages.len(), 4);
    assert_eq!(w.volume.secondary, 1);
    assert!(w.volume.entity_cells.contains(&[1, 65, 513]));
    assert!(!w.volume.entity_cells.contains(&[0, 65, 513]));
    assert!(w.volume.extraction_losses.get([-1, 65, 512]).is_some());
    assert!(w.volume.extraction_losses.get([-2, 65, 512]).is_none());
}

#[test]
fn staged_wal_offsets_span_files_but_only_fragmented_values_extend_the_spool() {
    use std::{collections::BTreeMap, fs::OpenOptions};
    let mut opts = OpenOptions::new();
    opts.create_new(true).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(0).custom_flags(0x04000000);
    }
    let path = std::env::temp_dir().join(format!("owf-wal-offsets-{}.tmp", std::process::id()));
    let mut file = opts.open(&path).unwrap();
    #[cfg(not(windows))]
    std::fs::remove_file(&path).unwrap();
    let mut members = files(&[
        (key(-1, 0, 4, 0), Some(solid(4, "glass"))),
        (b"unknown".to_vec(), Some(vec![44; 23])),
        (key(0, 0, 4, 0), Some(solid(4, "cobblestone"))),
    ]);
    let split = solid(4, "gold_block");
    let big = batch(
        100,
        &[
            (b"other".to_vec(), Some(vec![17; 40000])),
            (key(1, 0, 4, 0), Some(split.clone())),
        ],
    );
    let mut log = physical(2, &big[..32761]);
    log.extend(physical(4, &big[32761..]));
    // Another complete batch after the reassembled record in the same file.
    log.extend(physical(
        1,
        &batch(200, &[(key(-1, 0, 4, 0), Some(solid(4, "stone")))]),
    ));
    members.insert("000006.log".into(), log);
    let mut offsets = BTreeMap::new();
    let mut size = 0;
    for (name, bytes) in &members {
        offsets.insert(name.clone(), (size, bytes.len()));
        file.write_all(bytes).unwrap();
        size += bytes.len() as u64;
    }
    let index = BedrockIndex::open_staged(file.try_clone().unwrap(), offsets, || false).unwrap();
    assert_eq!(file.metadata().unwrap().len(), size + split.len() as u64);
    let window = index.window([0, 0], || false).unwrap();
    for (x, name) in [
        (-1, "minecraft:stone"),
        (0, "minecraft:cobblestone"),
        (16, "minecraft:gold_block"),
    ] {
        assert_eq!(id(&window, [x, 64, 0]), name);
    }
}
