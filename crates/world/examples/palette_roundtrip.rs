use std::collections::HashMap;
use std::hint::black_box;
use std::mem::size_of;
use std::time::Instant;

use owf_world::block::{BlockState, PropertyValue};
use owf_world::grid::{PAGE_VOLUME, SparseGrid, join, split};
use owf_world::palette::PalettedPage;

fn variant_state(i: usize) -> BlockState {
    BlockState::with_properties(
        "owf:bench_block",
        [
            ("variant", PropertyValue::Int(i as i32)),
            ("lit", PropertyValue::Bool(i.is_multiple_of(2))),
        ],
    )
    .unwrap()
}

fn estimate_block_state_heap(state: &BlockState) -> usize {
    let id_bytes = state.id().capacity_hint();
    let props_bytes = state
        .properties()
        .iter()
        .map(|(k, v)| {
            let val_bytes = match v {
                PropertyValue::String(s) => s.capacity(),
                PropertyValue::Bool(_) | PropertyValue::Int(_) => 0,
            };
            k.capacity() + val_bytes + size_of::<(String, PropertyValue)>() + 16
        })
        .sum::<usize>();
    id_bytes + props_bytes
}

trait StrCap {
    fn capacity_hint(&self) -> usize;
}

impl StrCap for str {
    fn capacity_hint(&self) -> usize {
        self.len()
    }
}

fn run_a01_shop_scene() {
    println!("=== 1. A01 商铺单页存储回读（仅验证存储层，不含编辑授权/保护区校验） ===");
    let mut page = PalettedPage::new();
    let air = BlockState::air();
    let oak = BlockState::new("minecraft:oak_planks").unwrap();
    let stone_bricks = BlockState::new("minecraft:stone_bricks").unwrap();
    let cobblestone = BlockState::new("minecraft:cobblestone").unwrap();
    let glass = BlockState::new("minecraft:glass").unwrap();

    // Fill [0,0,0]..=[8,9,8] with explicit air; coordinates outside remain unknown (None).
    let mut air_count = 0usize;
    for y in 0..=9 {
        for z in 0..=8 {
            for x in 0..=8 {
                let (p, idx) = split([x, y, z]);
                assert_eq!(p, [0, 0, 0]);
                page.insert(idx, air.clone()).unwrap();
                air_count += 1;
            }
        }
    }

    for (coord, state) in [
        ([2, 1, 3], &oak),
        ([2, 6, 0], &stone_bricks),
        ([3, 6, 0], &glass),
    ] {
        let (_, idx) = split(coord);
        page.insert(idx, state.clone()).unwrap();
    }

    let (_, outside_idx) = split([9, 0, 0]);
    assert_eq!(page.try_get(outside_idx), Ok(None));

    // Replace [2,6,0] from stone_bricks to cobblestone.
    let (_, wall_idx) = split([2, 6, 0]);
    let prev = page.insert(wall_idx, cobblestone.clone()).unwrap();
    assert_eq!(prev, Some(stone_bricks));

    let snap = page.to_snapshot();
    let packed = page.to_packed_snapshot();
    let from_snap = PalettedPage::from_snapshot(snap.clone()).unwrap();
    let from_packed = PalettedPage::from_packed_snapshot(packed.clone()).unwrap();

    assert_eq!(from_snap, page);
    assert_eq!(from_packed, page);
    assert_eq!(from_packed.try_get(wall_idx), Ok(Some(&cobblestone)));
    assert_eq!(from_packed.try_get(outside_idx), Ok(None));

    println!(
        "  已填充包围盒 [0,0,0]..=[8,9,8] 共 {} 格（{} 个位置保持未知），活跃状态数={}，[2,6,0]={}，bit_width={}，索引字节={} B",
        air_count,
        PAGE_VOLUME - air_count,
        from_packed.active_state_count(),
        from_packed.try_get(wall_idx).unwrap().unwrap(),
        packed.bit_width,
        packed.index_byte_len(),
    );
}

fn run_negative_cross_page_scene() {
    println!("=== 2. 负坐标与跨页 SparseGrid 往返对照 ===");
    let samples: Vec<([i32; 3], BlockState)> = vec![
        (
            [-1, 16, -17],
            BlockState::new("minecraft:stone_bricks").unwrap(),
        ),
        ([-16, -1, -1], BlockState::air()),
        (
            [-17, -16, 15],
            BlockState::new("minecraft:oak_planks").unwrap(),
        ),
        ([0, 0, 0], BlockState::new("minecraft:glass").unwrap()),
        (
            [15, 15, 15],
            BlockState::new("minecraft:cobblestone").unwrap(),
        ),
        ([16, 16, 16], variant_state(7)),
        ([i32::MIN, 0, i32::MAX], variant_state(42)),
    ];

    let mut grid = SparseGrid::new();
    let mut pages: HashMap<[i32; 3], PalettedPage<BlockState>> = HashMap::new();

    for (coord, state) in &samples {
        grid.insert(*coord, state.clone());
        let (page_coord, local_idx) = split(*coord);
        pages
            .entry(page_coord)
            .or_default()
            .insert(local_idx, state.clone())
            .unwrap();
    }

    // Roundtrip every page via PackedPageSnapshot and restore world coordinates via join.
    let mut restored_grid: SparseGrid<BlockState> = SparseGrid::new();
    for (page_coord, page) in &pages {
        let packed = page.to_packed_snapshot();
        let rebuilt = PalettedPage::from_packed_snapshot(packed).unwrap();
        assert_eq!(&rebuilt, page);
        for idx in 0..PAGE_VOLUME as u16 {
            if let Some(state) = rebuilt.try_get(idx).unwrap() {
                let world_coord = join(*page_coord, idx).expect("valid page coord");
                restored_grid.insert(world_coord, state.clone());
            }
        }
    }

    for (coord, expected) in &samples {
        assert_eq!(grid.get(*coord), Some(expected));
        assert_eq!(restored_grid.get(*coord), Some(expected));
    }

    println!(
        "  样本数={}，跨越页数={}，所有坐标经 split -> packed roundtrip -> join 后逐格与 SparseGrid 一致。",
        samples.len(),
        pages.len()
    );
}

fn benchmark_case(label: &str, distinct_states: usize, rounds: usize) {
    let states: Vec<BlockState> = (0..distinct_states)
        .map(|i| {
            if i == 0 {
                BlockState::air()
            } else {
                variant_state(i)
            }
        })
        .collect();

    // Write benchmark (fill all 4096 slots if distinct_states > 0, else leave empty).
    let mut page = PalettedPage::new();
    let t_write = Instant::now();
    for _ in 0..rounds {
        let mut p = PalettedPage::new();
        if distinct_states > 0 {
            for i in 0..PAGE_VOLUME {
                p.insert(i as u16, states[i % distinct_states].clone())
                    .unwrap();
            }
        }
        page = black_box(p);
    }
    let write_us = t_write.elapsed().as_secs_f64() * 1_000_000.0 / rounds as f64;

    // Read benchmark (4096 checked reads per round).
    let t_read = Instant::now();
    for _ in 0..rounds {
        let mut hits = 0usize;
        for i in 0..PAGE_VOLUME as u16 {
            if black_box(page.try_get(i).unwrap()).is_some() {
                hits += 1;
            }
        }
        black_box(hits);
    }
    let read_us = t_read.elapsed().as_secs_f64() * 1_000_000.0 / rounds as f64;

    // Canonical snapshot roundtrip.
    let t_snap = Instant::now();
    for _ in 0..rounds {
        let s = page.to_snapshot();
        let rebuilt = PalettedPage::from_snapshot(s).unwrap();
        black_box(rebuilt);
    }
    let snap_us = t_snap.elapsed().as_secs_f64() * 1_000_000.0 / rounds as f64;

    // Packed snapshot roundtrip.
    let packed_sample = page.to_packed_snapshot();
    let t_packed = Instant::now();
    for _ in 0..rounds {
        let p = page.to_packed_snapshot();
        let rebuilt = PalettedPage::from_packed_snapshot(p).unwrap();
        black_box(rebuilt);
    }
    let packed_us = t_packed.elapsed().as_secs_f64() * 1_000_000.0 / rounds as f64;

    // Memory breakdown (distinguishing stack size_of, index bytes, and estimated heap).
    let page_stack = size_of::<PalettedPage<BlockState>>();
    let page_slots_heap = PAGE_VOLUME * size_of::<Option<u16>>();
    let page_refcounts_heap = page.palette().len() * size_of::<u16>();
    let palette_entries_heap: usize = page
        .palette()
        .entries()
        .iter()
        .map(|s| size_of::<BlockState>() + estimate_block_state_heap(s))
        .sum();
    let est_page_heap = page_slots_heap + page_refcounts_heap + palette_entries_heap;
    let packed_index_bytes = packed_sample.index_byte_len();

    let bits = packed_sample.bit_width;
    println!(
        "  {label:<10} | states={distinct_states:<4} | bits={bits:<2} | rounds={rounds:<3} | write={write_us:>8.1} µs | read={read_us:>6.1} µs | snap_rt={snap_us:>8.1} µs | packed_rt={packed_us:>8.1} µs | idx_bytes={packed_index_bytes:>5} B | size_of={page_stack} B | est_heap~={est_page_heap} B"
    );
}

fn main() {
    run_a01_shop_scene();
    run_negative_cross_page_scene();

    println!("=== 3. Release 读写与回读耗时/内存口径（单次均值，无机器阈值断言） ===");
    println!(
        "  说明：size_of 为栈上结构大小；idx_bytes = (known_mask + packed_indices) * 8；est_heap 仅估算 slots + ref_counts + palette entries（不含 HashMap 桶与 allocator 元数据）。"
    );
    benchmark_case("空页", 0, 200);
    benchmark_case("单材质页", 1, 200);
    benchmark_case("16状态页", 16, 200);
    benchmark_case("4096状态页", 4096, 50);
}
