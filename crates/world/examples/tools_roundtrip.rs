use std::collections::BTreeMap;
use std::hint::black_box;
use std::mem::size_of;
use std::time::Instant;

use owf_world::block::BlockState;
use owf_world::tools::{
    BatchOp, BlockFilter, Box3i, Budget, Clipboard, Mirror, PasteOptions, RotationY, Selection,
    ShapeMode, Transform, apply_operation, line, sphere,
};

fn median_and_max(samples: &mut [f64]) -> (f64, f64) {
    samples.sort_by(f64::total_cmp);
    let median = samples[samples.len() / 2];
    let worst = samples[samples.len() - 1];
    (median, worst)
}

fn bench_selection(label: &str, rounds: usize, build: impl Fn() -> Selection) {
    let air = BlockState::air();
    let stone = BlockState::new("minecraft:stone_bricks").unwrap();
    let mut times_us = Vec::with_capacity(rounds);
    let mut last_scanned = 0usize;
    let mut last_emitted = 0usize;
    let mut last_pages = 0usize;
    let mut est_bitmap_bytes = 0usize;

    for _ in 0..rounds {
        let start = Instant::now();
        let sel = build();
        let budget = Budget::new(sel.len().max(1), sel.len().max(1));
        let batch = apply_operation(&sel, &BatchOp::FillAirOnly(stone.clone()), budget, |_| {
            Some(air.clone())
        })
        .unwrap();
        let elapsed_us = start.elapsed().as_secs_f64() * 1_000_000.0;
        times_us.push(elapsed_us);
        last_scanned = batch.stats.scanned;
        last_emitted = batch.stats.emitted;
        last_pages = batch.stats.touched_pages;
        // 64 u64 words per touched page bitmap (excluding BTreeMap node overhead).
        est_bitmap_bytes = sel.page_count() * 64 * size_of::<u64>();
        black_box(batch);
    }

    let (median_us, worst_us) = median_and_max(&mut times_us);
    println!(
        "  {label:<22} | scanned={last_scanned:>7} | emitted={last_emitted:>7} | pages={last_pages:>4} | bitmap~={est_bitmap_bytes:>7} B | median={median_us:>8.1} µs | worst={worst_us:>8.1} µs"
    );
}

fn main() {
    println!("=== 1. A01 两层商铺候选意图生成（仅生成候选，不代表授权或已提交） ===");
    let air = BlockState::air();
    let oak = BlockState::new("minecraft:oak_planks").unwrap();
    let bricks = BlockState::new("minecraft:stone_bricks").unwrap();
    let cobble = BlockState::new("minecraft:cobblestone").unwrap();
    let glass = BlockState::new("minecraft:glass").unwrap();
    let shop = Box3i::new([0, 0, 0], [8, 9, 8]).unwrap();

    let mut world = BTreeMap::new();
    for c in shop.iter_canonical() {
        world.insert(c, air.clone());
    }
    world.insert([2, 1, 3], oak);
    world.insert([2, 6, 0], bricks.clone());
    world.insert([3, 6, 0], glass);

    let budget = Budget::new(2000, 100);
    let sel = Selection::from_coords([[2, 6, 0]], budget).unwrap();
    let replace = apply_operation(
        &sel,
        &BatchOp::Replace {
            filter: BlockFilter::Exact(bricks),
            target: cobble,
        },
        budget,
        |c| world.get(&c).cloned(),
    )
    .unwrap();
    let clip = Clipboard::copy(&sel, [2, 6, 0], budget, |c| world.get(&c).cloned()).unwrap();
    let pasted = clip
        .paste(
            [4, 6, 0],
            PasteOptions {
                include_air: true,
                only_into_air: true,
                transform: Transform {
                    rotation: RotationY::Deg90,
                    mirror: Mirror::None,
                    offset: [0, 0, 0],
                },
                bounds: Some(shop),
            },
            budget,
            |c| world.get(&c).cloned(),
        )
        .unwrap();

    println!(
        "  替换候选: {} 格 -> {:?}；旋转粘贴候选: {} 格 -> {:?}",
        replace.len(),
        replace.intents[0],
        pasted.len(),
        pasted.intents[0]
    );

    println!("=== 2. Release 选区与批量意图实测（不设机器相关硬性阈值） ===");
    println!(
        "  说明：bitmap 仅统计每页 64x u64 位图主体（512 B/页），不含 BTreeMap 节点与 Intent Vec 堆内存。"
    );
    bench_selection("16^3 实心立方体", 30, || {
        Selection::from_box(
            Box3i::new([0, 0, 0], [15, 15, 15]).unwrap(),
            Budget::new(5_000, 5_000),
        )
        .unwrap()
    });
    bench_selection("64^3 实心立方体", 5, || {
        Selection::from_box(
            Box3i::new([-32, -32, -32], [31, 31, 31]).unwrap(),
            Budget::new(300_000, 300_000),
        )
        .unwrap()
    });
    bench_selection("256x128x256 稀疏组合", 10, || {
        let b = Budget::new(200_000, 200_000);
        let shell = Selection::box_outline(
            Box3i::new([-128, -64, -128], [127, 63, 127]).unwrap(),
            1,
            Budget::new(10_000_000, 50_000),
        )
        .unwrap();
        let diag = line([-128, -64, -128], [127, 63, 127], b).unwrap();
        let dome = sphere([0, 0, 0], 10, ShapeMode::Hollow, b).unwrap();
        shell
            .union(&diag, 100_000)
            .unwrap()
            .union(&dome, 100_000)
            .unwrap()
    });
}
