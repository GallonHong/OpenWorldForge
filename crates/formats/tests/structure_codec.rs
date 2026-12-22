use std::io::Write;

use flate2::Compression;
use flate2::write::ZlibEncoder;
use owf_formats::structure::{
    BedrockStructure, NbtRoot, NbtValue, StructureError, StructureLimits, StructureWrapper,
    write_le_root,
};

fn build_fixture(wrapper: StructureWrapper, compression_tag: i32, trailing_zlib: bool) -> Vec<u8> {
    let inner = vec![
        (
            String::from("block_indices"),
            NbtValue::List {
                elem_type: 9,
                items: vec![NbtValue::List {
                    elem_type: 3,
                    items: vec![NbtValue::Int(0); 30],
                }],
            },
        ),
        (
            String::from("entities"),
            NbtValue::List {
                elem_type: 10,
                items: Vec::new(),
            },
        ),
        (
            String::from("palette"),
            NbtValue::Compound(vec![(
                String::from("default"),
                NbtValue::Compound(vec![(
                    String::from("block_palette"),
                    NbtValue::List {
                        elem_type: 10,
                        items: vec![NbtValue::Compound(vec![
                            (
                                String::from("name"),
                                NbtValue::String(String::from("minecraft:air")),
                            ),
                            (String::from("states"), NbtValue::Compound(Vec::new())),
                            (String::from("version"), NbtValue::Int(18090528)),
                        ])],
                    },
                )]),
            )]),
        ),
        (String::from("extra_inner"), NbtValue::Short(99)),
    ];

    let structure_val = match wrapper {
        StructureWrapper::Plain => NbtValue::Compound(inner),
        StructureWrapper::ZlibCompressed => {
            let inner_bytes = write_le_root(&NbtRoot {
                name: String::from("inner_name"),
                entries: inner,
            })
            .unwrap();
            let mut enc = ZlibEncoder::new(Vec::new(), Compression::best());
            enc.write_all(&inner_bytes).unwrap();
            let mut compressed = enc.finish().unwrap();
            if trailing_zlib {
                compressed.push(0xAA);
            }
            NbtValue::ByteArray(compressed.into_iter().map(|b| b as i8).collect())
        }
    };

    let mut entries = vec![
        (String::from("format_version"), NbtValue::Int(1)),
        (
            String::from("size"),
            NbtValue::List {
                elem_type: 3,
                items: vec![NbtValue::Int(2), NbtValue::Int(3), NbtValue::Int(5)],
            },
        ),
        (
            String::from("structure_world_origin"),
            NbtValue::List {
                elem_type: 3,
                items: vec![NbtValue::Int(-17), NbtValue::Int(-1), NbtValue::Int(15)],
            },
        ),
        (String::from("structure"), structure_val),
        (
            String::from("extra_root"),
            NbtValue::String(String::from("keep-me")),
        ),
    ];
    if wrapper == StructureWrapper::ZlibCompressed {
        entries.push((String::from("compression"), NbtValue::Int(compression_tag)));
    }
    write_le_root(&NbtRoot {
        name: String::from("outer"),
        entries,
    })
    .unwrap()
}

#[test]
fn unmodified_plain_and_zlib_roundtrip_byte_exact() {
    let limits = StructureLimits::default();
    for wrapper in [StructureWrapper::Plain, StructureWrapper::ZlibCompressed] {
        let raw = build_fixture(wrapper, 1, false);
        let parsed = BedrockStructure::from_bytes(&raw, limits).unwrap();
        assert_eq!(parsed.wrapper(), wrapper);
        assert_eq!(parsed.root_name(), "outer");
        assert!(!parsed.is_dirty());
        assert_eq!(parsed.to_bytes().unwrap(), raw);
        assert_eq!(
            parsed.root_field("extra_root"),
            Some(&NbtValue::String(String::from("keep-me")))
        );
        assert_eq!(
            parsed.structure_field("extra_inner"),
            Some(&NbtValue::Short(99))
        );
    }
}

#[test]
fn rejects_bad_compression_trailing_zlib_truncation_and_bomb_limit() {
    let limits = StructureLimits::default();

    let bad_comp = build_fixture(StructureWrapper::ZlibCompressed, 2, false);
    assert!(matches!(
        BedrockStructure::from_bytes(&bad_comp, limits),
        Err(StructureError::UnsupportedFormat { .. })
    ));

    let trailing_zlib = build_fixture(StructureWrapper::ZlibCompressed, 1, true);
    assert!(matches!(
        BedrockStructure::from_bytes(&trailing_zlib, limits),
        Err(StructureError::TrailingBytes { count: 1 })
    ));

    let valid_zlib = build_fixture(StructureWrapper::ZlibCompressed, 1, false);
    assert!(BedrockStructure::from_bytes(&valid_zlib[..valid_zlib.len() - 5], limits).is_err());

    // Zip-bomb style limit check with small max_decompressed_bytes.
    let small_limits = StructureLimits {
        max_decompressed_bytes: 32,
        ..limits
    };
    assert!(matches!(
        BedrockStructure::from_bytes(&valid_zlib, small_limits),
        Err(StructureError::InputTooLarge {
            kind: "decompressed structure",
            ..
        })
    ));
}
