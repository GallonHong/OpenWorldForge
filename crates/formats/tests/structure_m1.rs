use std::io::Write;

use flate2::Compression;
use flate2::write::ZlibEncoder;
use owf_formats::structure::{StructureLimits, StructureWrapper};

/// Minimal synthetic Bedrock little-endian NBT writer used strictly by tests.
#[derive(Clone)]
enum Val {
    Byte(i8),
    Short(i16),
    Int(i32),
    Long(i64),
    Float(f32),
    Double(f64),
    ByteArray(Vec<u8>),
    Str(&'static str),
    List(u8, Vec<Val>),
    Compound(Vec<(&'static str, Val)>),
    IntArray(Vec<i32>),
}

impl Val {
    fn tag_id(&self) -> u8 {
        match self {
            Self::Byte(_) => 1,
            Self::Short(_) => 2,
            Self::Int(_) => 3,
            Self::Long(_) => 4,
            Self::Float(_) => 5,
            Self::Double(_) => 6,
            Self::ByteArray(_) => 7,
            Self::Str(_) => 8,
            Self::List(_, _) => 9,
            Self::Compound(_) => 10,
            Self::IntArray(_) => 11,
        }
    }

    fn write_payload(&self, out: &mut Vec<u8>) {
        match self {
            Self::Byte(v) => out.push(*v as u8),
            Self::Short(v) => out.extend_from_slice(&v.to_le_bytes()),
            Self::Int(v) => out.extend_from_slice(&v.to_le_bytes()),
            Self::Long(v) => out.extend_from_slice(&v.to_le_bytes()),
            Self::Float(v) => out.extend_from_slice(&v.to_le_bytes()),
            Self::Double(v) => out.extend_from_slice(&v.to_le_bytes()),
            Self::ByteArray(b) => {
                out.extend_from_slice(&(b.len() as i32).to_le_bytes());
                out.extend_from_slice(b);
            }
            Self::Str(s) => write_str(out, s),
            Self::List(elem, items) => {
                out.push(*elem);
                out.extend_from_slice(&(items.len() as i32).to_le_bytes());
                for item in items {
                    item.write_payload(out);
                }
            }
            Self::Compound(entries) => {
                for (k, v) in entries {
                    out.push(v.tag_id());
                    write_str(out, k);
                    v.write_payload(out);
                }
                out.push(0);
            }
            Self::IntArray(arr) => {
                out.extend_from_slice(&(arr.len() as i32).to_le_bytes());
                for v in arr {
                    out.extend_from_slice(&v.to_le_bytes());
                }
            }
        }
    }
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u16).to_le_bytes());
    out.extend_from_slice(s.as_bytes());
}

fn write_root(name: &str, entries: Vec<(&'static str, Val)>) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(10);
    write_str(&mut out, name);
    Val::Compound(entries).write_payload(&mut out);
    out
}

fn block_entry(name: &'static str, version: i32, extra: Vec<(&'static str, Val)>) -> Val {
    let mut fields = vec![
        ("name", Val::Str(name)),
        ("states", Val::Compound(extra)),
        ("version", Val::Int(version)),
    ];
    fields.push(("custom_meta", Val::Short(7)));
    Val::Compound(fields)
}

fn build_asymmetric_structure(wrapper: StructureWrapper) -> Vec<u8> {
    let size = [2, 3, 5]; // 30 cells
    let origin = [-17, -1, 15];
    let mut primary = vec![0i32; 30]; // air
    let mut secondary = vec![-1i32; 30]; // unspecified
    // z + sizeZ*(y + sizeY*x):
    // local [1, 2, 4] = 4 + 5*(2 + 3*1) = 29 -> stone_bricks + waterlogged secondary
    primary[29] = 1;
    secondary[29] = 2;
    // local [0, 0, 0] -> unspecified (-1)
    primary[0] = -1;

    let palette = Val::List(
        10,
        vec![
            block_entry("minecraft:air", 18090528, vec![]),
            block_entry(
                "minecraft:stone_bricks",
                18090528,
                vec![("stone_brick_type", Val::Str("default"))],
            ),
            block_entry(
                "minecraft:water",
                18090528,
                vec![("liquid_depth", Val::Int(0))],
            ),
        ],
    );

    let block_position_data = Val::Compound(vec![(
        "29",
        Val::Compound(vec![(
            "block_entity_data",
            Val::Compound(vec![("id", Val::Str("Chest")), ("x", Val::Int(-16))]),
        )]),
    )]);

    let inner = vec![
        (
            "block_indices",
            Val::List(
                9,
                vec![
                    Val::List(3, primary.into_iter().map(Val::Int).collect()),
                    Val::List(3, secondary.into_iter().map(Val::Int).collect()),
                ],
            ),
        ),
        (
            "entities",
            Val::List(10, vec![]), // empty list
        ),
        (
            "palette",
            Val::Compound(vec![(
                "default",
                Val::Compound(vec![
                    ("block_palette", palette),
                    ("block_position_data", block_position_data),
                ]),
            )]),
        ),
        ("extra_unknown", Val::Double(3.5)),
        ("raw_bytes", Val::ByteArray(vec![1, 2, 3])),
        ("raw_ints", Val::IntArray(vec![-5, 9])),
        ("raw_long", Val::Long(123_456_789_012)),
        ("raw_float", Val::Float(-0.25)),
        ("raw_byte", Val::Byte(1)),
    ];

    let structure_val = match wrapper {
        StructureWrapper::Plain => Val::Compound(inner),
        StructureWrapper::ZlibCompressed => {
            let inner_bytes = write_root("", inner);
            let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&inner_bytes).unwrap();
            Val::ByteArray(enc.finish().unwrap())
        }
    };

    let mut root = vec![
        ("format_version", Val::Int(1)),
        (
            "size",
            Val::List(3, size.into_iter().map(Val::Int).collect()),
        ),
        (
            "structure_world_origin",
            Val::List(3, origin.into_iter().map(Val::Int).collect()),
        ),
        ("structure", structure_val),
        ("author_tag", Val::Str("owf-synthetic")),
    ];
    if wrapper == StructureWrapper::ZlibCompressed {
        root.push(("compression", Val::Int(1)));
    }
    write_root("test_struct", root)
}

#[test]
fn synthetic_plain_and_zlib_structures_decode_via_existing_preview() {
    let limits = StructureLimits::default();
    assert!(limits.max_volume >= 1_048_576);

    for wrapper in [StructureWrapper::Plain, StructureWrapper::ZlibCompressed] {
        let bytes = build_asymmetric_structure(wrapper);
        let volume = owf_formats::decode(&bytes).expect("existing preview decodes fixture");
        assert_eq!(volume.source, "bedrock");
        assert_eq!(volume.secondary, 1);
    }
}
