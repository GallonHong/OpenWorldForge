use owf_world::block::{BlockState, PropertyValue};
use owf_world::grid::PAGE_VOLUME;
use owf_world::palette::{
    BatchError, KNOWN_MASK_WORDS, PackedPageSnapshot, PageIndexError, PageSnapshot, PalettedPage,
    SnapshotError,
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

    fn next_usize(&mut self, bound: usize) -> usize {
        (self.next_u64() as usize) % bound
    }

    fn shuffle<T>(&mut self, slice: &mut [T]) {
        for i in (1..slice.len()).rev() {
            let j = self.next_usize(i + 1);
            slice.swap(i, j);
        }
    }
}

fn state_for_id(id: u32) -> BlockState {
    match id {
        0 => BlockState::air(),
        1 => BlockState::new("minecraft:stone_bricks").unwrap(),
        2 => BlockState::new("minecraft:cobblestone").unwrap(),
        3 => BlockState::new("minecraft:oak_planks").unwrap(),
        4 => BlockState::new("minecraft:glass").unwrap(),
        n => BlockState::with_properties(
            "owf:palette_test",
            [
                ("id", PropertyValue::Int(n as i32)),
                ("even", PropertyValue::Bool(n.is_multiple_of(2))),
            ],
        )
        .unwrap(),
    }
}

fn assert_matches_model(
    page: &PalettedPage<BlockState>,
    model: &[Option<BlockState>],
    seed: u64,
    step: usize,
) {
    assert_eq!(model.len(), PAGE_VOLUME);
    let mut expected_occupied = 0usize;
    for (idx, expected) in model.iter().enumerate() {
        let actual = page.try_get(idx as u16).expect("valid slot index");
        if expected.is_some() {
            expected_occupied += 1;
        }
        assert_eq!(
            actual,
            expected.as_ref(),
            "mismatch at seed={seed:#x} step={step} index={idx}: expected={expected:?} actual={actual:?}"
        );
    }
    assert_eq!(
        page.len(),
        expected_occupied,
        "occupied count mismatch at seed={seed:#x} step={step}"
    );
}

#[test]
fn boundary_indices_all_unknown_all_air_and_slot_reuse() {
    let mut page = PalettedPage::new();
    assert!(page.is_empty());
    assert_eq!(page.active_state_count(), 0);
    assert_eq!(page.palette().len(), 0);
    assert_eq!(page.try_get(0), Ok(None));
    assert_eq!(page.try_get(4095), Ok(None));
    assert_eq!(page.try_get(4096), Err(PageIndexError { index: 4096 }));
    assert_eq!(
        page.try_get(u16::MAX),
        Err(PageIndexError { index: u16::MAX })
    );
    assert_eq!(page.try_remove(4096), Err(PageIndexError { index: 4096 }));
    assert_eq!(
        page.try_remove(u16::MAX),
        Err(PageIndexError { index: u16::MAX })
    );

    // All-unknown canonical & packed snapshots have empty palette and 0 bit_width.
    let empty_snap = page.to_snapshot();
    assert!(empty_snap.palette.is_empty());
    assert_eq!(empty_snap.slots.len(), PAGE_VOLUME);
    let empty_packed = page.to_packed_snapshot();
    assert!(empty_packed.palette.is_empty());
    assert_eq!(empty_packed.bit_width, 0);
    assert!(empty_packed.packed_indices.is_empty());
    assert_eq!(
        PalettedPage::from_packed_snapshot(empty_packed).unwrap(),
        page
    );

    // All-air page has 1 active state and 0-bit packed indices.
    let air = BlockState::air();
    for i in 0..PAGE_VOLUME {
        assert_eq!(page.insert(i as u16, air.clone()), Ok(None));
    }
    assert_eq!(page.len(), PAGE_VOLUME);
    assert_eq!(page.active_state_count(), 1);
    let air_packed = page.to_packed_snapshot();
    assert_eq!(air_packed.palette, vec![air.clone()]);
    assert_eq!(air_packed.bit_width, 0);
    assert!(air_packed.packed_indices.is_empty());
    assert_eq!(
        PalettedPage::from_packed_snapshot(air_packed).unwrap(),
        page
    );

    // Remove and reuse boundary slots 0 and 4095.
    let stone = state_for_id(1);
    assert_eq!(page.try_remove(0), Ok(Some(air.clone())));
    assert_eq!(page.try_remove(4095), Ok(Some(air)));
    assert_eq!(page.len(), PAGE_VOLUME - 2);
    assert_eq!(page.insert(0, stone.clone()), Ok(None));
    assert_eq!(page.insert(4095, stone.clone()), Ok(None));
    assert_eq!(page.try_get(0), Ok(Some(&stone)));
    assert_eq!(page.try_get(4095), Ok(Some(&stone)));
    assert_eq!(page.active_state_count(), 2);
}

#[test]
fn shuffled_batch_produces_identical_results_and_rejects_atomically() {
    let mut rng = XorShift64(0xBADC_0FFE_E0DD_F00D);
    let base_updates: Vec<(u16, Option<BlockState>)> = vec![
        (0, Some(state_for_id(1))),
        (1, Some(state_for_id(0))),
        (2, Some(state_for_id(2))),
        (2, Some(state_for_id(2))), // duplicate identical
        (255, Some(state_for_id(3))),
        (4095, Some(state_for_id(4))),
        (10, None),
    ];

    let mut reference = PalettedPage::new();
    let ref_changed = reference.apply_batch(base_updates.clone()).unwrap();
    assert_eq!(ref_changed, 5);

    for _ in 0..8 {
        let mut shuffled = base_updates.clone();
        rng.shuffle(&mut shuffled);

        let mut candidate = PalettedPage::new();
        assert_eq!(candidate.apply_batch(shuffled), Ok(ref_changed));
        assert_eq!(candidate, reference);
        assert_eq!(candidate.to_snapshot(), reference.to_snapshot());
    }

    // Shuffled conflicting batch must fail without mutating the page.
    let before_snap = reference.to_snapshot();
    let before_active = reference.active_state_count();
    let before_palette_len = reference.palette().len();
    let mut conflicting = vec![
        (12, Some(state_for_id(5))),
        (255, Some(state_for_id(4))),
        (255, Some(state_for_id(1))),
        (99, None),
    ];
    for _ in 0..6 {
        rng.shuffle(&mut conflicting);
        assert_eq!(
            reference.apply_batch(conflicting.clone()),
            Err(BatchError::ConflictingIndex { index: 255 })
        );
        assert_eq!(reference.to_snapshot(), before_snap);
        assert_eq!(reference.active_state_count(), before_active);
        assert_eq!(reference.palette().len(), before_palette_len);
    }

    // Shuffled out-of-bounds batch must fail without mutating the page.
    let mut oob = vec![
        (13, Some(state_for_id(6))),
        (4096, Some(state_for_id(1))),
        (14, None),
    ];
    rng.shuffle(&mut oob);
    assert_eq!(
        reference.apply_batch(oob),
        Err(BatchError::IndexOutOfBounds { index: 4096 })
    );
    assert_eq!(reference.to_snapshot(), before_snap);
}

#[test]
fn canonical_snapshot_is_order_independent_and_rejects_malformed_inputs() {
    let mut page_a = PalettedPage::new();
    page_a.insert(0, state_for_id(1)).unwrap();
    page_a.insert(100, state_for_id(0)).unwrap();
    page_a.insert(500, state_for_id(2)).unwrap();

    let mut page_b = PalettedPage::new();
    page_b.insert(500, state_for_id(2)).unwrap();
    page_b.insert(200, state_for_id(9)).unwrap(); // retired later
    page_b.insert(100, state_for_id(0)).unwrap();
    page_b.insert(0, state_for_id(1)).unwrap();
    page_b.try_remove(200).unwrap();

    let snap_a = page_a.to_snapshot();
    let snap_b = page_b.to_snapshot();
    assert_eq!(snap_a, snap_b);
    assert_eq!(
        snap_a.palette,
        vec![state_for_id(1), state_for_id(0), state_for_id(2)]
    );
    assert_eq!(page_a.to_packed_snapshot(), page_b.to_packed_snapshot());

    // Wrong slot count.
    assert_eq!(
        PalettedPage::from_snapshot(PageSnapshot {
            palette: vec![state_for_id(0)],
            slots: vec![None; PAGE_VOLUME - 1],
        }),
        Err(SnapshotError::InvalidSlotCount {
            expected: PAGE_VOLUME,
            actual: PAGE_VOLUME - 1,
        })
    );

    // Too many palette entries.
    let too_many: Vec<BlockState> = (0..=PAGE_VOLUME as u32).map(state_for_id).collect();
    assert_eq!(
        PalettedPage::from_snapshot(PageSnapshot {
            palette: too_many.clone(),
            slots: vec![None; PAGE_VOLUME],
        }),
        Err(SnapshotError::TooManyPaletteEntries {
            max: PAGE_VOLUME,
            actual: PAGE_VOLUME + 1,
        })
    );

    // Duplicate palette entries.
    assert_eq!(
        PalettedPage::from_snapshot(PageSnapshot {
            palette: vec![state_for_id(1), state_for_id(1)],
            slots: vec![None; PAGE_VOLUME],
        }),
        Err(SnapshotError::DuplicatePaletteEntry {
            first_id: 0,
            duplicate_id: 1,
        })
    );

    // Dangling palette ID.
    let mut bad_slots = vec![None; PAGE_VOLUME];
    bad_slots[7] = Some(2);
    assert_eq!(
        PalettedPage::from_snapshot(PageSnapshot {
            palette: vec![state_for_id(1)],
            slots: bad_slots,
        }),
        Err(SnapshotError::DanglingPaletteId {
            slot: 7,
            id: 2,
            palette_len: 1,
        })
    );

    // Packed snapshot malformed cases.
    let mut bad_mask = vec![0u64; KNOWN_MASK_WORDS];
    bad_mask[0] = 1;
    assert_eq!(
        PalettedPage::from_packed_snapshot(PackedPageSnapshot {
            palette: Vec::<BlockState>::new(),
            known_mask: bad_mask,
            bit_width: 0,
            packed_indices: Vec::new(),
        }),
        Err(SnapshotError::DanglingPaletteId {
            slot: 0,
            id: 0,
            palette_len: 0,
        })
    );

    assert_eq!(
        PalettedPage::from_packed_snapshot(PackedPageSnapshot {
            palette: vec![state_for_id(0), state_for_id(1)],
            known_mask: vec![0u64; KNOWN_MASK_WORDS - 1],
            bit_width: 1,
            packed_indices: vec![0u64; KNOWN_MASK_WORDS],
        }),
        Err(SnapshotError::InvalidKnownMaskLen {
            expected: KNOWN_MASK_WORDS,
            actual: KNOWN_MASK_WORDS - 1,
        })
    );

    assert_eq!(
        PalettedPage::from_packed_snapshot(PackedPageSnapshot {
            palette: vec![state_for_id(0), state_for_id(1)],
            known_mask: vec![0u64; KNOWN_MASK_WORDS],
            bit_width: 2,
            packed_indices: vec![0u64; KNOWN_MASK_WORDS * 2],
        }),
        Err(SnapshotError::InvalidBitWidth {
            expected: 1,
            actual: 2,
            palette_len: 2,
        })
    );

    assert_eq!(
        PalettedPage::from_packed_snapshot(PackedPageSnapshot {
            palette: vec![state_for_id(0), state_for_id(1)],
            known_mask: vec![0u64; KNOWN_MASK_WORDS],
            bit_width: 1,
            packed_indices: vec![0u64; KNOWN_MASK_WORDS - 1],
        }),
        Err(SnapshotError::InvalidPackedDataLen {
            expected: KNOWN_MASK_WORDS,
            actual: KNOWN_MASK_WORDS - 1,
        })
    );

    assert_eq!(
        PalettedPage::from_packed_snapshot(PackedPageSnapshot {
            palette: too_many,
            known_mask: vec![0u64; KNOWN_MASK_WORDS],
            bit_width: 12,
            packed_indices: vec![0u64; KNOWN_MASK_WORDS * 12],
        }),
        Err(SnapshotError::TooManyPaletteEntries {
            max: PAGE_VOLUME,
            actual: PAGE_VOLUME + 1,
        })
    );
}

#[test]
fn packed_snapshot_covers_required_bit_widths_and_out_of_range_decoded_ids() {
    let cases = [
        (0usize, 0u8),
        (1, 0),
        (2, 1),
        (3, 2),
        (5, 3),
        (17, 5),
        (129, 8),
        (1025, 11),
        (4096, 12),
    ];

    for (palette_len, expected_bits) in cases {
        let mut page = PalettedPage::new();
        if palette_len > 0 {
            for i in 0..PAGE_VOLUME {
                // Leave a deterministic pattern of unknown slots when palette_len > 0 and < 4096.
                if palette_len < PAGE_VOLUME && i % 13 == 0 {
                    continue;
                }
                page.insert(i as u16, state_for_id((i % palette_len) as u32))
                    .unwrap();
            }
        }

        let snap = page.to_snapshot();
        let packed = page.to_packed_snapshot();
        assert_eq!(packed.bit_width, expected_bits, "palette_len={palette_len}");
        assert_eq!(packed.known_mask.len(), KNOWN_MASK_WORDS);
        assert_eq!(
            packed.packed_indices.len(),
            KNOWN_MASK_WORDS * usize::from(expected_bits)
        );
        assert_eq!(
            packed.index_byte_len(),
            (KNOWN_MASK_WORDS + KNOWN_MASK_WORDS * usize::from(expected_bits)) * 8
        );

        let restored = PalettedPage::from_packed_snapshot(packed).unwrap();
        assert_eq!(restored, page);
        assert_eq!(restored.to_snapshot(), snap);
    }

    // Corrupt decoded ID: 3-entry palette (2 bits) where slot 1 encodes ID 3 (>= len 3).
    let mut known_mask = vec![0u64; KNOWN_MASK_WORDS];
    known_mask[0] = 0b10; // slot 1 known
    let mut packed_indices = vec![0u64; KNOWN_MASK_WORDS * 2];
    packed_indices[0] = 0b11 << 2; // slot 1 = ID 3
    assert_eq!(
        PalettedPage::from_packed_snapshot(PackedPageSnapshot {
            palette: vec![state_for_id(0), state_for_id(1), state_for_id(2)],
            known_mask,
            bit_width: 2,
            packed_indices,
        }),
        Err(SnapshotError::DanglingPaletteId {
            slot: 1,
            id: 3,
            palette_len: 3,
        })
    );
}

#[test]
fn deterministic_differential_test_against_vec_model_12000_ops() {
    const SEED: u64 = 0x2026_1222_5EED_0002;
    const STEPS: usize = 12_000;

    let mut rng = XorShift64(SEED);
    let mut page: PalettedPage<BlockState> = PalettedPage::new();
    let mut model: Vec<Option<BlockState>> = vec![None; PAGE_VOLUME];

    for step in 0..STEPS {
        match rng.next_usize(100) {
            0..=44 => {
                // Insert / overwrite.
                let idx = rng.next_usize(PAGE_VOLUME);
                let state = state_for_id(rng.next_usize(64) as u32);
                let actual_prev = page.insert(idx as u16, state.clone()).unwrap();
                let expected_prev = model[idx].replace(state);
                assert_eq!(
                    actual_prev, expected_prev,
                    "insert prev mismatch at seed={SEED:#x} step={step} index={idx}"
                );
            }
            45..=69 => {
                // Remove.
                let idx = rng.next_usize(PAGE_VOLUME);
                let actual_prev = page.try_remove(idx as u16).unwrap();
                let expected_prev = model[idx].take();
                assert_eq!(
                    actual_prev, expected_prev,
                    "remove prev mismatch at seed={SEED:#x} step={step} index={idx}"
                );
            }
            70..=79 => {
                // Checked read.
                let idx = rng.next_usize(PAGE_VOLUME);
                let actual = page.try_get(idx as u16).unwrap();
                assert_eq!(
                    actual,
                    model[idx].as_ref(),
                    "try_get mismatch at seed={SEED:#x} step={step} index={idx}"
                );
            }
            80..=89 => {
                // Valid batch update.
                let count = rng.next_usize(12);
                let mut updates = Vec::with_capacity(count);
                let mut seen = std::collections::BTreeMap::new();
                for _ in 0..count {
                    let idx = rng.next_usize(PAGE_VOLUME) as u16;
                    let val = if rng.next_usize(4) == 0 {
                        None
                    } else {
                        Some(state_for_id(rng.next_usize(64) as u32))
                    };
                    if seen.contains_key(&idx) {
                        continue;
                    }
                    seen.insert(idx, val.clone());
                    updates.push((idx, val));
                }
                let mut expected_changed = 0usize;
                for (idx, val) in &seen {
                    if model[usize::from(*idx)] != *val {
                        expected_changed += 1;
                    }
                }
                let actual_changed = page.apply_batch(updates).unwrap();
                assert_eq!(
                    actual_changed, expected_changed,
                    "batch changed mismatch at seed={SEED:#x} step={step}"
                );
                for (idx, val) in seen {
                    model[usize::from(idx)] = val;
                }
            }
            90..=92 => {
                // Invalid batch must leave page untouched.
                let bad = vec![(0, Some(state_for_id(1))), (0, Some(state_for_id(2)))];
                assert!(page.apply_batch(bad).is_err());
            }
            93..=95 => {
                // Compact.
                let _ = page.compact();
                assert_eq!(page.active_state_count(), page.palette().len());
            }
            96..=97 => {
                // Canonical snapshot roundtrip.
                let snap = page.to_snapshot();
                page = PalettedPage::from_snapshot(snap).unwrap();
            }
            _ => {
                // Packed snapshot roundtrip.
                let packed = page.to_packed_snapshot();
                page = PalettedPage::from_packed_snapshot(packed).unwrap();
            }
        }

        if step % 500 == 0 || step + 1 == STEPS {
            assert_matches_model(&page, &model, SEED, step);
        }
    }
}
