use owf_formats::structure::{
    NbtRoot, NbtValue, StructureError, StructureLimits, read_le_root, write_le_root,
};

#[test]
fn nbt_roundtrips_all_12_tags_raw_float_bits_and_compound_order() {
    let neg_zero_bits = (-0.0f32).to_bits();
    let custom_nan_f64_bits = 0x7ff8_1234_5678_9abcu64;

    let root = NbtRoot {
        name: String::from("root_name"),
        entries: vec![
            (String::from("b"), NbtValue::Byte(-5)),
            (String::from("s"), NbtValue::Short(-1234)),
            (String::from("i"), NbtValue::Int(i32::MIN)),
            (String::from("l"), NbtValue::Long(i64::MAX)),
            (String::from("f"), NbtValue::Float(neg_zero_bits)),
            (String::from("d"), NbtValue::Double(custom_nan_f64_bits)),
            (String::from("ba"), NbtValue::ByteArray(vec![-1, 0, 127])),
            (String::from("str"), NbtValue::String(String::from("你好"))),
            (
                String::from("empty_list"),
                NbtValue::List {
                    elem_type: 10,
                    items: Vec::new(),
                },
            ),
            (
                String::from("ia"),
                NbtValue::IntArray(vec![i32::MIN, 0, i32::MAX]),
            ),
            (
                String::from("la"),
                NbtValue::LongArray(vec![i64::MIN, 42, i64::MAX]),
            ),
            (
                String::from("z_order"),
                NbtValue::Compound(vec![
                    (String::from("second"), NbtValue::Byte(2)),
                    (String::from("first"), NbtValue::Byte(1)),
                ]),
            ),
        ],
    };

    let bytes = write_le_root(&root).unwrap();
    let decoded = read_le_root(&bytes, StructureLimits::default()).unwrap();
    assert_eq!(decoded, root);
    let reencoded = write_le_root(&decoded).unwrap();
    assert_eq!(reencoded, bytes);
}

#[test]
fn nbt_rejects_malformed_tags_duplicates_trailing_and_limit_violations() {
    let limits = StructureLimits::default();

    // Unknown tag id 13.
    let unknown = vec![10, 0, 0, 13, 0, 0, 0];
    assert!(matches!(
        read_le_root(&unknown, limits),
        Err(StructureError::UnknownTagId { tag_id: 13, .. })
    ));

    // Duplicate compound key.
    let dup = vec![10, 0, 0, 1, 1, 0, b'a', 1, 1, 1, 0, b'a', 2, 0];
    assert!(matches!(
        read_le_root(&dup, limits),
        Err(StructureError::DuplicateCompoundKey { .. })
    ));

    // Negative list length.
    let neg_len = vec![10, 0, 0, 9, 1, 0, b'l', 3, 255, 255, 255, 255, 0];
    assert!(matches!(
        read_le_root(&neg_len, limits),
        Err(StructureError::MalformedNbt { .. })
    ));

    // Trailing bytes.
    let trailing = vec![10, 0, 0, 0, 0x99];
    assert_eq!(
        read_le_root(&trailing, limits),
        Err(StructureError::TrailingBytes { count: 1 })
    );

    // Small depth / tag / string / alloc limits.
    let deep = [10, 0, 0].repeat(10);
    assert!(
        read_le_root(
            &deep,
            StructureLimits {
                max_nbt_depth: 3,
                ..limits
            }
        )
        .is_err()
    );

    let str_bytes = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![(String::from("k"), NbtValue::String(String::from("abcdef")))],
    })
    .unwrap();
    assert!(matches!(
        read_le_root(
            &str_bytes,
            StructureLimits {
                max_string_bytes: 3,
                ..limits
            }
        ),
        Err(StructureError::NbtLimitExceeded {
            kind: "string length",
            ..
        })
    ));
    assert!(matches!(
        read_le_root(
            &str_bytes,
            StructureLimits {
                max_nbt_tags: 1,
                ..limits
            }
        ),
        Err(StructureError::NbtLimitExceeded {
            kind: "tag count",
            ..
        })
    ));
    assert!(matches!(
        read_le_root(
            &str_bytes,
            StructureLimits {
                max_total_alloc_bytes: 4,
                ..limits
            }
        ),
        Err(StructureError::NbtLimitExceeded {
            kind: "allocation",
            ..
        })
    ));
}
