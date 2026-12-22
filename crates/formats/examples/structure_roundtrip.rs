use std::hint::black_box;
use std::io::Write;
use std::mem::size_of;
use std::time::Instant;

use flate2::Compression;
use flate2::write::ZlibEncoder;
use owf_formats::structure::{
    BedrockStructure, CellTarget, CellValue, LayerTarget, NbtRoot, NbtValue, PatchEntry,
    PatchOptions, StructureLimits, StructureWrapper, entries_from_intent_batch,
    verify_patch_roundtrip, write_le_root,
};
use owf_world::block::BlockState;
use owf_world::tools::{BatchOp, BlockFilter, Box3i, Budget, Selection, apply_operation};

fn entry_nbt(name: &str, version: i32) -> NbtValue {
    NbtValue::Compound(vec![
        (String::from("name"), NbtValue::String(name.to_owned())),
        (String::from("states"), NbtValue::Compound(Vec::new())),
        (String::from("version"), NbtValue::Int(version)),
    ])
}

fn build_structure(
    size: [i32; 3],
    origin: [i32; 3],
    primary: Vec<i32>,
    secondary: Option<Vec<i32>>,
    with_entity: bool,
    wrapper: StructureWrapper,
) -> Vec<u8> {
    let mut layer_items = vec![NbtValue::List {
        elem_type: 3,
        items: primary.into_iter().map(NbtValue::Int).collect(),
    }];
    if let Some(sec) = secondary {
        layer_items.push(NbtValue::List {
            elem_type: 3,
            items: sec.into_iter().map(NbtValue::Int).collect(),
        });
    }

    let mut default_fields = vec![(
        String::from("block_palette"),
        NbtValue::List {
            elem_type: 10,
            items: vec![
                entry_nbt("minecraft:air", 18090528),
                entry_nbt("minecraft:stone_bricks", 18090528),
                entry_nbt("minecraft:cobblestone", 18090528),
                entry_nbt("minecraft:chest", 18090528),
                entry_nbt("minecraft:water", 18090528),
            ],
        },
    )];
    if with_entity {
        default_fields.push((
            String::from("block_position_data"),
            NbtValue::Compound(vec![(
                String::from("0"),
                NbtValue::Compound(vec![(
                    String::from("block_entity_data"),
                    NbtValue::Compound(vec![(
                        String::from("id"),
                        NbtValue::String(String::from("Chest")),
                    )]),
                )]),
            )]),
        ));
    }

    let inner = vec![
        (
            String::from("block_indices"),
            NbtValue::List {
                elem_type: 9,
                items: layer_items,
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
                NbtValue::Compound(default_fields),
            )]),
        ),
    ];

    let structure_val = match wrapper {
        StructureWrapper::Plain => NbtValue::Compound(inner),
        StructureWrapper::ZlibCompressed => {
            let raw_inner = write_le_root(&NbtRoot {
                name: String::new(),
                entries: inner,
            })
            .unwrap();
            let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&raw_inner).unwrap();
            NbtValue::ByteArray(enc.finish().unwrap().into_iter().map(|b| b as i8).collect())
        }
    };

    let mut entries = vec![
        (String::from("format_version"), NbtValue::Int(1)),
        (
            String::from("size"),
            NbtValue::List {
                elem_type: 3,
                items: size.into_iter().map(NbtValue::Int).collect(),
            },
        ),
        (
            String::from("structure_world_origin"),
            NbtValue::List {
                elem_type: 3,
                items: origin.into_iter().map(NbtValue::Int).collect(),
            },
        ),
        (String::from("structure"), structure_val),
    ];
    if wrapper == StructureWrapper::ZlibCompressed {
        entries.push((String::from("compression"), NbtValue::Int(1)));
    }

    write_le_root(&NbtRoot {
        name: String::new(),
        entries,
    })
    .unwrap()
}

fn median_and_max(samples: &mut [f64]) -> (f64, f64) {
    samples.sort_by(f64::total_cmp);
    (samples[samples.len() / 2], samples[samples.len() - 1])
}

fn benchmark_case(
    label: &str,
    size: [i32; 3],
    wrapper: StructureWrapper,
    rounds: usize,
    sparse: bool,
) {
    let vol = (size[0] as usize) * (size[1] as usize) * (size[2] as usize);
    let mut primary = vec![if sparse { -1 } else { 0 }; vol];
    if sparse {
        for i in (0..vol).step_by(257) {
            primary[i] = 1;
        }
    } else {
        primary[0] = 1;
        primary[vol / 2] = 1;
    }

    let raw_plain = build_structure(
        size,
        [0, 0, 0],
        primary.clone(),
        None,
        false,
        StructureWrapper::Plain,
    );
    let raw = match wrapper {
        StructureWrapper::Plain => raw_plain.clone(),
        StructureWrapper::ZlibCompressed => build_structure(
            size,
            [0, 0, 0],
            primary,
            None,
            false,
            StructureWrapper::ZlibCompressed,
        ),
    };
    let ratio = raw_plain.len() as f64 / raw.len().max(1) as f64;
    let limits = StructureLimits::default();
    let patch_entry = [PatchEntry {
        at: [0, 0, 0],
        layer: LayerTarget::Primary,
        target: CellTarget::ExistingPaletteIndex(2),
        expected_old: None,
    }];

    let mut parse_ms = Vec::with_capacity(rounds);
    let mut patch_ms = Vec::with_capacity(rounds);
    let mut reread_ms = Vec::with_capacity(rounds);

    for _ in 0..rounds {
        let t0 = Instant::now();
        let s = BedrockStructure::from_bytes(&raw, limits).unwrap();
        parse_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t1 = Instant::now();
        let (patched, _) = s
            .apply_patch(&patch_entry, PatchOptions::default(), || false)
            .unwrap();
        patch_ms.push(t1.elapsed().as_secs_f64() * 1000.0);

        let t2 = Instant::now();
        let reopened = BedrockStructure::from_bytes(&patched, limits).unwrap();
        reread_ms.push(t2.elapsed().as_secs_f64() * 1000.0);
        black_box(reopened);
    }

    let (p_med, p_max) = median_and_max(&mut parse_ms);
    let (m_med, m_max) = median_and_max(&mut patch_ms);
    let (r_med, r_max) = median_and_max(&mut reread_ms);
    let est_index_bytes = vol * size_of::<i32>();

    println!(
        "  {label:<20} | vol={vol:>7} | raw={:>7} B | ratio={ratio:>5.2}x | idx_mem~={est_index_bytes:>7} B | parse={p_med:>6.2}/{p_max:>6.2} ms | patch={m_med:>6.2}/{m_max:>6.2} ms | reread={r_med:>6.2}/{r_max:>6.2} ms",
        raw.len(),
    );
}

fn main() {
    println!("=== 1. 自制双层含箱子结构：world-tools 候选 -> 预检 -> 补丁 -> 独立回读验证 ===");
    // 4x2x2 = 16 cells, origin [-2, 0, -1]
    let mut primary = vec![0i32; 16];
    let mut secondary = vec![-1i32; 16];
    primary[0] = 3; // chest at [-2,0,-1] (has block_position_data)
    primary[5] = 1; // stone_bricks at [-1,0,0]
    secondary[5] = 4; // waterlogged
    primary[12] = 1; // editable plain stone_bricks

    let raw = build_structure(
        [4, 2, 2],
        [-2, 0, -1],
        primary,
        Some(secondary),
        true,
        StructureWrapper::ZlibCompressed,
    );
    let limits = StructureLimits::default();
    let s = BedrockStructure::from_bytes(&raw, limits).unwrap();
    let editable_coord = s.index_to_world(12).unwrap();

    // Generate candidate via owf_world::tools.
    let budget = Budget::new(100, 100);
    let sel = Selection::from_box(Box3i::single(editable_coord), budget).unwrap();
    let batch = apply_operation(
        &sel,
        &BatchOp::Replace {
            filter: BlockFilter::Exact(BlockState::new("minecraft:stone_bricks").unwrap()),
            target: BlockState::new("minecraft:cobblestone").unwrap(),
        },
        budget,
        |c| {
            let CellValue::Palette(idx) = s.get_layer(c, LayerTarget::Primary).ok()? else {
                return None;
            };
            s.palette_entry(idx)?.to_world_block_state()
        },
    )
    .unwrap();
    let entries = entries_from_intent_batch(&batch, LayerTarget::Primary);
    let preflight = s
        .preflight_patch(&entries, PatchOptions::default(), || false)
        .unwrap();
    let (patched, audit) = s
        .apply_patch(&entries, PatchOptions::default(), || false)
        .unwrap();
    assert_eq!(preflight.changed, audit.changed);

    let report = verify_patch_roundtrip(&s, &patched, &audit.changed_coords, limits).unwrap();
    println!(
        "  已安全修改 {:?} -> minecraft:cobblestone（未改格校验={}，保留调色板前缀={}，预览子集核对={}）",
        editable_coord,
        report.untouched_cells_checked,
        report.preserved_palette_prefix,
        report.preview_checked_cells
    );

    // Demonstrate rejection when touching chest block-entity cell.
    let chest_err = s.apply_patch(
        &[PatchEntry {
            at: [-2, 0, -1],
            layer: LayerTarget::Primary,
            target: CellTarget::ExplicitAir,
            expected_old: None,
        }],
        PatchOptions::default(),
        || false,
    );
    println!("  拒绝破坏箱子实体格: {:?}", chest_err.unwrap_err());

    println!("=== 2. Release 性能与压缩比实测（中位数/最慢，无机器相关阈值） ===");
    benchmark_case(
        "16^3 Plain",
        [16, 16, 16],
        StructureWrapper::Plain,
        20,
        false,
    );
    benchmark_case(
        "16^3 Zlib",
        [16, 16, 16],
        StructureWrapper::ZlibCompressed,
        20,
        false,
    );
    benchmark_case(
        "64^3 Plain",
        [64, 64, 64],
        StructureWrapper::Plain,
        3,
        false,
    );
    benchmark_case(
        "64^3 Zlib",
        [64, 64, 64],
        StructureWrapper::ZlibCompressed,
        3,
        false,
    );
    benchmark_case(
        "128x64x128 Sparse",
        [128, 64, 128],
        StructureWrapper::ZlibCompressed,
        2,
        true,
    );
}
