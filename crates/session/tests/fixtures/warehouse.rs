use owf_formats::structure::{NbtRoot, NbtValue as N, write_be_root};
use serde_json::{Value, json};

pub fn frame(header: Value, bytes: &[u8]) -> Vec<u8> {
    let json = serde_json::to_vec(&header).unwrap();
    let mut result = (json.len() as u32).to_le_bytes().to_vec();
    result.extend(json);
    result.extend(bytes);
    result
}

// W05: four actual Anvil records meeting at X=0, Z=512. A stone floor, one
// chest, one sign, a waterlogged stair, and a street light to subtract.
pub fn warehouse() -> (Value, Vec<u8>) {
    let mut slots = vec![];
    let mut data = vec![];
    for (x, z, name) in [
        (-1, 31, "chest"),
        (0, 31, "oak_sign"),
        (-1, 32, "oak_stairs"),
        (0, 32, "lantern"),
    ] {
        let dx = if x < 0 { 15 } else { 0 };
        let dz = if z == 31 { 15 } else { 0 };
        let mut words = vec![0i64; 256];
        words[..16].fill(0x1111_1111_1111_1111);
        words[16 + dz] = 2 << (dx * 4);
        let palette = ["air", "stone", name]
            .into_iter()
            .map(|id| {
                let mut props = vec![("Name".into(), N::String(format!("minecraft:{id}")))];
                if id == "oak_stairs" {
                    props.push((
                        "Properties".into(),
                        N::Compound(vec![("waterlogged".into(), N::String("true".into()))]),
                    ));
                }
                N::Compound(props)
            })
            .collect();
        let section = N::Compound(vec![
            ("Y".into(), N::Byte(4)),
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
        ]);
        let mut entities = vec![];
        if z == 31 {
            let mut fields = vec![
                (
                    "id".into(),
                    N::String(
                        if x < 0 {
                            "minecraft:chest"
                        } else {
                            "minecraft:sign"
                        }
                        .into(),
                    ),
                ),
                ("x".into(), N::Int(x)),
                ("y".into(), N::Int(65)),
                ("z".into(), N::Int(511)),
            ];
            fields.push(if x < 0 {
                (
                    "Items".into(),
                    N::List {
                        elem_type: 10,
                        items: vec![N::Compound(vec![
                            ("Slot".into(), N::Byte(0)),
                            ("Count".into(), N::Byte(3)),
                            ("id".into(), N::String("minecraft:stone".into())),
                        ])],
                    },
                )
            } else {
                ("Text1".into(), N::String("Harbor".into()))
            });
            entities.push(N::Compound(fields));
        }
        let bytes = write_be_root(&NbtRoot {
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
                (
                    "block_entities".into(),
                    N::List {
                        elem_type: 10,
                        items: entities,
                    },
                ),
            ],
        })
        .unwrap();
        slots.push(json!([[x, z], bytes.len() + 5]));
        data.extend(((bytes.len() + 1) as u32).to_be_bytes());
        data.push(3);
        data.extend(bytes);
    }
    (json!(slots), data)
}
