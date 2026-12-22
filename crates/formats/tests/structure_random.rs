use std::io::Write;

use flate2::Compression;
use flate2::write::ZlibEncoder;
use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellExpectation, CellTarget, CellValue, LayerTarget,
    NbtRoot, NbtValue, PatchEntry, PatchOptions, ProtectionPolicy, StructureError, StructureLimits,
    write_le_root,
};

struct XorShift64(u64);

impl XorShift64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn choose(&mut self, n: usize) -> usize {
        (self.next_u64() as usize) % n
    }

    fn shuffle<T>(&mut self, slice: &mut [T]) {
        for i in (1..slice.len()).rev() {
            let j = self.choose(i + 1);
            slice.swap(i, j);
        }
    }
}

fn entry_nbt(name: &str, version: i32) -> NbtValue {
    NbtValue::Compound(vec![
        (String::from("name"), NbtValue::String(name.to_owned())),
        (String::from("states"), NbtValue::Compound(Vec::new())),
        (String::from("version"), NbtValue::Int(version)),
    ])
}

fn build_model_structure(
    origin: [i32; 3],
    size: [i32; 3],
    primary: &[i32],
    secondary: &[i32],
    palette: &[&str],
) -> Vec<u8> {
    write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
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
            (
                String::from("structure"),
                NbtValue::Compound(vec![
                    (
                        String::from("block_indices"),
                        NbtValue::List {
                            elem_type: 9,
                            items: vec![
                                NbtValue::List {
                                    elem_type: 3,
                                    items: primary.iter().copied().map(NbtValue::Int).collect(),
                                },
                                NbtValue::List {
                                    elem_type: 3,
                                    items: secondary.iter().copied().map(NbtValue::Int).collect(),
                                },
                            ],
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
                                    items: palette.iter().map(|n| entry_nbt(n, 18090528)).collect(),
                                },
                            )]),
                        )]),
                    ),
                ]),
            ),
        ],
    })
    .unwrap()
}

#[test]
fn differential_30000_randomized_structure_operations() {
    const SEED: u64 = 0x2026_1223_570C_0001;
    const OPS: usize = 30_000;

    let mut rng = XorShift64(SEED);
    let origin = [-17, -1, 15]; // crosses negative page boundaries
    let size = [3, 2, 4]; // 24 voxels
    let vol = 24usize;
    let palette_names = [
        "minecraft:air",
        "minecraft:stone_bricks",
        "minecraft:cobblestone",
        "minecraft:water",
    ];

    let mut model_primary = vec![0i32; vol];
    let mut model_secondary = vec![-1i32; vol];
    let mut cur_bytes = build_model_structure(
        origin,
        size,
        &model_primary,
        &model_secondary,
        &palette_names,
    );
    let mut cur_struct =
        BedrockStructure::from_bytes(&cur_bytes, StructureLimits::default()).unwrap();

    let open_opts = PatchOptions {
        policy: ProtectionPolicy {
            protect_block_entities: false,
            protect_secondary_layer: false,
            protect_unknown_metadata: false,
        },
        max_ops: 64,
        max_palette_len: 32,
    };

    let idx_to_world = |idx: usize| -> [i32; 3] {
        let lz = (idx % size[2] as usize) as i32;
        let rem = idx / size[2] as usize;
        let ly = (rem % size[1] as usize) as i32;
        let lx = (rem / size[1] as usize) as i32;
        [origin[0] + lx, origin[1] + ly, origin[2] + lz]
    };

    let to_cell_val = |raw: i32| {
        if raw == -1 {
            CellValue::Unspecified
        } else {
            CellValue::Palette(raw as usize)
        }
    };

    let mut op_count = 0usize;
    while op_count < OPS {
        match rng.choose(10) {
            0 => {
                // Empty patch returns exact original bytes.
                let (bytes, audit) = cur_struct.apply_patch(&[], open_opts, || false).unwrap();
                assert_eq!(audit.changed, 0);
                assert_eq!(bytes, cur_bytes);
                op_count += 1;
            }
            1..=5 => {
                // Random valid multi-op patch, shuffled and checked against naive model.
                let n = 1 + rng.choose(5);
                let mut entries = Vec::with_capacity(n);
                let mut undo = Vec::with_capacity(n);
                let mut touched_keys = Vec::new();
                for _ in 0..n {
                    let idx = rng.choose(vol);
                    let layer = if rng.choose(3) == 0 {
                        LayerTarget::Secondary
                    } else {
                        LayerTarget::Primary
                    };
                    if touched_keys.contains(&(idx, layer)) {
                        continue;
                    }
                    touched_keys.push((idx, layer));
                    let at = idx_to_world(idx);
                    let old_raw = match layer {
                        LayerTarget::Primary => model_primary[idx],
                        LayerTarget::Secondary => model_secondary[idx],
                    };
                    let new_raw = (rng.choose(palette_names.len() + 1) as i32) - 1;
                    let target = if new_raw == -1 {
                        CellTarget::Unspecified
                    } else {
                        CellTarget::ExistingPaletteIndex(new_raw as usize)
                    };
                    let old_target = if old_raw == -1 {
                        CellTarget::Unspecified
                    } else {
                        CellTarget::ExistingPaletteIndex(old_raw as usize)
                    };
                    entries.push(PatchEntry {
                        at,
                        layer,
                        target,
                        expected_old: Some(match old_raw {
                            -1 => CellExpectation::Unspecified,
                            k => CellExpectation::PaletteIndex(k as usize),
                        }),
                    });
                    undo.push(PatchEntry {
                        at,
                        layer,
                        target: old_target,
                        expected_old: None,
                    });
                }

                // Shuffling entries produces identical resulting state.
                let mut shuffled = entries.clone();
                rng.shuffle(&mut shuffled);
                let (bytes_a, audit_a) = cur_struct
                    .apply_patch(&entries, open_opts, || false)
                    .unwrap();
                let (bytes_b, audit_b) = cur_struct
                    .apply_patch(&shuffled, open_opts, || false)
                    .unwrap();
                assert_eq!(audit_a.changed_coords, audit_b.changed_coords);
                assert_eq!(audit_a.changed, audit_b.changed);
                assert_eq!(
                    BedrockStructure::from_bytes(&bytes_a, StructureLimits::default())
                        .unwrap()
                        .get_cell(idx_to_world(0)),
                    BedrockStructure::from_bytes(&bytes_b, StructureLimits::default())
                        .unwrap()
                        .get_cell(idx_to_world(0)),
                );

                // Apply undo patch and confirm exact restoration of naive model.
                let after =
                    BedrockStructure::from_bytes(&bytes_a, StructureLimits::default()).unwrap();
                let (undone_bytes, _) = after.apply_patch(&undo, open_opts, || false).unwrap();
                let undone =
                    BedrockStructure::from_bytes(&undone_bytes, StructureLimits::default())
                        .unwrap();
                for i in 0..vol {
                    let at = idx_to_world(i);
                    assert_eq!(
                        undone.get_layer(at, LayerTarget::Primary).unwrap(),
                        to_cell_val(model_primary[i])
                    );
                    assert_eq!(
                        undone.get_layer(at, LayerTarget::Secondary).unwrap(),
                        to_cell_val(model_secondary[i])
                    );
                }

                // Periodically commit forward to advance state.
                if rng.choose(3) == 0 {
                    for e in &entries {
                        let idx = cur_struct.world_to_index(e.at).unwrap();
                        let val = match e.target {
                            CellTarget::Unspecified => -1,
                            CellTarget::ExistingPaletteIndex(k) => k as i32,
                            _ => unreachable!(),
                        };
                        match e.layer {
                            LayerTarget::Primary => model_primary[idx] = val,
                            LayerTarget::Secondary => model_secondary[idx] = val,
                        }
                    }
                    cur_bytes = bytes_a;
                    cur_struct = after;
                }
                op_count += entries.len();
            }
            6 => {
                // Guaranteed-failing out-of-bounds mixed batch leaves source untouched.
                let bad = vec![
                    PatchEntry {
                        at: idx_to_world(0),
                        layer: LayerTarget::Primary,
                        target: CellTarget::ExplicitAir,
                        expected_old: None,
                    },
                    PatchEntry {
                        at: [origin[0] - 1, origin[1], origin[2]],
                        layer: LayerTarget::Primary,
                        target: CellTarget::ExplicitAir,
                        expected_old: None,
                    },
                ];
                assert!(matches!(
                    cur_struct.apply_patch(&bad, open_opts, || false),
                    Err(StructureError::OutOfBounds { .. })
                ));
                op_count += 1;
            }
            7 => {
                // Guaranteed-failing conflicting duplicate patch.
                let at = idx_to_world(rng.choose(vol));
                let bad = vec![
                    PatchEntry {
                        at,
                        layer: LayerTarget::Primary,
                        target: CellTarget::Unspecified,
                        expected_old: None,
                    },
                    PatchEntry {
                        at,
                        layer: LayerTarget::Primary,
                        target: CellTarget::ExistingPaletteIndex(1),
                        expected_old: None,
                    },
                ];
                assert!(matches!(
                    cur_struct.apply_patch(&bad, open_opts, || false),
                    Err(StructureError::ConflictingPatch { .. })
                ));
                op_count += 1;
            }
            8 => {
                // Extend palette with a validated BedrockRecord (and verify prefix unchanged).
                let rec =
                    BedrockPaletteEntry::new("minecraft:glass", Vec::new(), 18090528).unwrap();
                let at = idx_to_world(rng.choose(vol));
                let res = cur_struct.apply_patch(
                    &[PatchEntry {
                        at,
                        layer: LayerTarget::Primary,
                        target: CellTarget::BedrockRecord(rec),
                        expected_old: None,
                    }],
                    open_opts,
                    || false,
                );
                let (patched, _) = res.unwrap();
                let reopened =
                    BedrockStructure::from_bytes(&patched, StructureLimits::default()).unwrap();
                assert_eq!(&reopened.palette()[..4], &cur_struct.palette()[..4]);
                op_count += 1;
            }
            _ => {
                // Duplicate identical entry deduplicates cleanly.
                let idx = rng.choose(vol);
                let at = idx_to_world(idx);
                let entry = PatchEntry {
                    at,
                    layer: LayerTarget::Primary,
                    target: CellTarget::ExistingPaletteIndex(1),
                    expected_old: None,
                };
                let (b1, a1) = cur_struct
                    .apply_patch(std::slice::from_ref(&entry), open_opts, || false)
                    .unwrap();
                let (b2, a2) = cur_struct
                    .apply_patch(&[entry.clone(), entry], open_opts, || false)
                    .unwrap();
                assert_eq!(a1.changed, a2.changed);
                assert_eq!(b1, b2);
                op_count += 1;
            }
        }
    }
}

#[test]
fn fault_regression_truncation_limits_duplicates_and_zip_bomb() {
    let valid = build_model_structure(
        [0, 0, 0],
        [2, 1, 2],
        &[0, 1, 1, 0],
        &[-1; 4],
        &["minecraft:air", "minecraft:stone"],
    );
    let limits = StructureLimits::default();

    // Every truncated prefix must fail cleanly without panicking.
    for cut in 0..valid.len() {
        assert!(
            BedrockStructure::from_bytes(&valid[..cut], limits).is_err(),
            "prefix len {cut} unexpectedly succeeded"
        );
    }

    // Trailing byte must fail.
    let mut trailing = valid.clone();
    trailing.push(0x00);
    assert!(matches!(
        BedrockStructure::from_bytes(&trailing, limits),
        Err(StructureError::TrailingBytes { count: 1 })
    ));

    // Patch op limit enforced.
    let s = BedrockStructure::from_bytes(&valid, limits).unwrap();
    let entries = vec![
        PatchEntry {
            at: [0, 0, 0],
            layer: LayerTarget::Primary,
            target: CellTarget::ExplicitAir,
            expected_old: None,
        },
        PatchEntry {
            at: [1, 0, 0],
            layer: LayerTarget::Primary,
            target: CellTarget::ExplicitAir,
            expected_old: None,
        },
    ];
    assert!(matches!(
        s.preflight_patch(
            &entries,
            PatchOptions {
                max_ops: 1,
                ..PatchOptions::default()
            },
            || false
        ),
        Err(StructureError::PatchLimitExceeded {
            limit: 1,
            actual: 2
        })
    ));

    // Small compressed zip-bomb rejected before unbounded expansion.
    let zeros = vec![0u8; 64 * 1024];
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::best());
    enc.write_all(&zeros).unwrap();
    let bomb = enc.finish().unwrap();
    let bomb_struct = write_le_root(&NbtRoot {
        name: String::new(),
        entries: vec![
            (String::from("format_version"), NbtValue::Int(1)),
            (String::from("compression"), NbtValue::Int(1)),
            (
                String::from("size"),
                NbtValue::List {
                    elem_type: 3,
                    items: vec![NbtValue::Int(1), NbtValue::Int(1), NbtValue::Int(1)],
                },
            ),
            (
                String::from("structure"),
                NbtValue::ByteArray(bomb.into_iter().map(|b| b as i8).collect()),
            ),
        ],
    })
    .unwrap();
    assert!(matches!(
        BedrockStructure::from_bytes(
            &bomb_struct,
            StructureLimits {
                max_decompressed_bytes: 1024,
                ..limits
            }
        ),
        Err(StructureError::InputTooLarge {
            kind: "decompressed structure",
            ..
        })
    ));

    // Cancellation mid-batch returns Cancelled with no output.
    let mut ticks = 0usize;
    assert!(matches!(
        s.apply_patch(&entries, PatchOptions::default(), || {
            ticks += 1;
            ticks >= 2
        }),
        Err(StructureError::Cancelled { .. })
    ));
}
