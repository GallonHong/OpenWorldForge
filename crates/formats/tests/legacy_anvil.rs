//! Synthetic pre-flattening Anvil. No archives or local installations required.
use flate2::{
    Compression,
    write::{GzEncoder, ZlibEncoder},
};
use owf_formats::{
    Volume, decode,
    structure::{NbtRoot, NbtValue as N, write_be_root},
    world_index::{java_surface, java_window},
};
use std::io::Write;

fn section(y: i8, entries: &[(usize, u16, u8)]) -> N {
    let mut blocks = vec![0; 4096];
    let mut data = vec![0; 2048];
    let mut add = vec![0; 2048];
    for &(i, id, meta) in entries {
        blocks[i] = id as i8;
        data[i / 2] |= (meta as i8) << ((i % 2) * 4);
        add[i / 2] |= ((id >> 8) as i8) << ((i % 2) * 4);
    }
    N::Compound(vec![
        ("Y".into(), N::Byte(y)),
        ("Blocks".into(), N::ByteArray(blocks)),
        ("Data".into(), N::ByteArray(data)),
        ("Add".into(), N::ByteArray(add)),
    ])
}
fn record(x: i32, version: i32, codec: u8, sections: Vec<N>) -> Vec<u8> {
    let data = write_be_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            ("DataVersion".into(), N::Int(version)),
            (
                "Level".into(),
                N::Compound(vec![
                    ("xPos".into(), N::Int(x)),
                    ("zPos".into(), N::Int(-2)),
                    (
                        "Sections".into(),
                        N::List {
                            elem_type: 10,
                            items: sections,
                        },
                    ),
                ]),
            ),
        ],
    })
    .unwrap();
    let bytes = match codec {
        1 => {
            let mut w = GzEncoder::new(Vec::new(), Compression::fast());
            w.write_all(&data).unwrap();
            w.finish().unwrap()
        }
        2 => {
            let mut w = ZlibEncoder::new(Vec::new(), Compression::fast());
            w.write_all(&data).unwrap();
            w.finish().unwrap()
        }
        _ => data,
    };
    let mut result = ((bytes.len() + 1) as u32).to_be_bytes().to_vec();
    result.push(codec);
    result.extend(bytes);
    result
}
fn state(v: &Volume, at: [i32; 3]) -> &owf_world::block::BlockState {
    &v.states[*v.grid.get(at).unwrap() as usize]
}

fn palette_section(dense: bool) -> N {
    let palette = (0..17)
        .map(|i| {
            N::Compound(vec![(
                "Name".into(),
                N::String(if i == 0 {
                    "minecraft:air".into()
                } else {
                    format!("test:block_{i}")
                }),
            )])
        })
        .collect();
    let mut words = vec![0i64; if dense { 320 } else { 342 }];
    // In older layouts slot 12 occupies the four high bits of one word
    // and the low bit of the next. In 1.17 it starts a new word.
    words[1] = if dense { 1 } else { 16 };
    N::Compound(vec![
        ("Y".into(), N::Byte(4)),
        (
            "Palette".into(),
            N::List {
                elem_type: 10,
                items: palette,
            },
        ),
        ("BlockStates".into(), N::LongArray(words)),
    ])
}

#[test]
fn flat_palettes_before_and_after_word_padding_can_share_a_window() {
    let mut input = Vec::new();
    for (x, ver, dense) in [(-1, 2230, true), (0, 2730, false)] {
        let payload = record(x, ver, 2, vec![palette_section(dense)]);
        let one = decode(&payload).unwrap();
        assert_eq!(state(&one, [16 * x + 12, 64, -32]).id(), "test:block_16");
        assert_eq!(one.counts.iter().sum::<u32>(), 1);
        input.push(([x, -2], payload));
    }
    let projected = java_surface([0, -2], &input, || false, |_| false)
        .unwrap()
        .unwrap();
    for row in &projected.tiles[3..5] {
        assert_eq!(row.top[12], 64);
        assert_eq!(row.ids.iter().filter(|&&id| id != 0).count(), 1);
        assert_eq!(projected.palette[row.ids[12] as usize], "test:block_16");
    }
    let both = java_window([0, -2], input, || false).unwrap();
    assert_eq!(both.volume.known_pages.len(), 2);
    assert_eq!(both.volume.counts.iter().sum::<u32>(), 2);
}

#[test]
fn flat_chunks_reject_partial_indices_and_ambiguous_encodings() {
    let mut bad = palette_section(false);
    let N::Compound(fields) = &mut bad else {
        unreachable!()
    };
    fields[2].1 = N::LongArray(vec![0; 341]);
    assert!(decode(&record(1, 2730, 3, vec![bad])).is_err());
    assert!(
        decode(&record(
            0,
            2730,
            3,
            vec![palette_section(false), section(5, &[])]
        ))
        .is_err()
    );
}

#[test]
fn yzx_and_both_nibbles_survive_all_three_record_encodings() {
    for (ver, codec) in [(1139, 1), (1241, 2), (1343, 3)] {
        let b = record(
            -2,
            ver,
            codec,
            vec![section(
                15,
                &[
                    (0, 35, 14),
                    (1, 35, 11),
                    (14, 0x201, 6),
                    (15, 0xabc, 4),
                    (4095, 17, 4),
                ],
            )],
        );
        let v = decode(&b).unwrap();
        assert_eq!(state(&v, [-32, 240, -32]).id(), "minecraft:red_wool");
        assert_eq!(state(&v, [-31, 240, -32]).id(), "minecraft:blue_wool");
        assert_eq!(state(&v, [-18, 240, -32]).id(), "owf:legacy_513_6");
        assert_eq!(state(&v, [-17, 240, -32]).id(), "owf:legacy_2748_4");
        assert!(v.extraction_losses.get([-18, 240, -32]).is_some());
        assert_eq!(
            state(&v, [-17, 255, -17])
                .property("axis")
                .unwrap()
                .to_string(),
            "x"
        );
    }
}

#[test]
fn two_block_plants_and_doors_are_resolved_after_both_vertical_sections() {
    let a = section(3, &[(3841, 175, 2), (3842, 64, 5)]);
    let b = section(4, &[(1, 175, 11), (2, 64, 10)]);
    for pages in [vec![a.clone(), b.clone()], vec![b, a]] {
        let v = decode(&record(-1, 1139, 2, pages)).unwrap();
        assert_eq!(state(&v, [-15, 64, -32]).id(), "minecraft:tall_grass");
        assert_eq!(
            state(&v, [-15, 64, -32])
                .property("half")
                .unwrap()
                .to_string(),
            "upper"
        );
        for y in [63, 64] {
            let p = [-14, y, -32];
            for (k, value) in [
                ("open", "true"),
                ("powered", "true"),
                ("hinge", "left"),
                ("facing", "south"),
            ] {
                assert_eq!(state(&v, p).property(k).unwrap().to_string(), value);
            }
            assert!(v.extraction_losses.get(p).is_none());
        }
    }
}
#[test]
fn stairs_use_real_neighbours_across_the_negative_chunk_boundary() {
    let a = record(-1, 1139, 2, vec![section(4, &[(31, 53, 0)])]);
    let b = record(0, 1343, 1, vec![section(4, &[(16, 53, 3)])]);
    let mixed = [
        ([-1, -2], a.clone()),
        ([0, -2], b.clone()),
        ([1, -2], record(1, 2730, 2, vec![palette_section(false)])),
    ];
    assert!(
        java_surface([0, -2], &mixed, || false, |_| false)
            .unwrap()
            .is_none()
    );
    let p = [-1, 64, -31];
    assert!(decode(&a).unwrap().extraction_losses.get(p).is_some());
    for bytes in [
        [a.clone(), b.clone()].concat(),
        [b.clone(), a.clone()].concat(),
    ] {
        let v = decode(&bytes).unwrap();
        assert_eq!(
            state(&v, p).property("shape").unwrap().to_string(),
            "outer_left"
        );
        assert!(v.extraction_losses.get(p).is_none());
    }
    let win = java_window([0, -2], vec![([-1, -2], a), ([0, -2], b)], || false).unwrap();
    assert_eq!(
        state(&win.volume, p).property("shape").unwrap().to_string(),
        "outer_left"
    );
}
#[test]
fn malformed_or_unrecognised_sections_cannot_leak_into_a_good_neighbour() {
    let mut bad = section(6, &[(0, 20, 0)]);
    let N::Compound(fields) = &mut bad else {
        unreachable!()
    };
    fields[2].1 = N::ByteArray(vec![0; 2047]);
    let corrupt = record(1, 1343, 3, vec![section(5, &[(3, 53, 0)]), bad]);
    let original = record(0, 1139, 3, vec![section(2, &[(3, 1, 0)])]);
    let unknown = record(-1, 1631, 3, vec![section(0, &[])]);
    let win = java_window(
        [0, -2],
        vec![([0, -2], original), ([1, -2], corrupt), ([-1, -2], unknown)],
        || false,
    )
    .unwrap();
    let status = |x| win.tiles.iter().find(|t| t.at == [x, -2]).unwrap().status;
    assert_eq!(status(0), "loaded");
    assert_eq!(status(1), "corrupted");
    assert_eq!(status(-1), "unsupported");
    assert_eq!(win.volume.known_pages.len(), 1);
    assert_eq!(win.volume.counts.iter().sum::<u32>(), 1);
    assert!(decode(&record(0, 1139, 3, vec![section(0, &[]), section(0, &[])])).is_err());
    assert!(decode(&record(0, 1139, 3, vec![section(16, &[])])).is_err());
}
