use std::collections::{BTreeMap, BTreeSet, VecDeque};

use owf_world::block::{BlockState, PropertyValue};
use owf_world::tools::{
    BatchOp, BlockFilter, Box3i, Budget, Clipboard, Connectivity, FloodConfig, Mirror,
    PasteOptions, RotationY, Selection, ToolError, Transform, apply_operation, compare_coords,
    flood_fill, transform_block_state,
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

    fn range_i32(&mut self, lo: i32, hi: i32) -> i32 {
        let span = (i64::from(hi) - i64::from(lo) + 1) as u64;
        lo + (self.next_u64() % span) as i32
    }

    fn choose(&mut self, n: usize) -> usize {
        (self.next_u64() as usize) % n
    }
}

fn naive_bfs(
    seed: [i32; 3],
    bounds: Box3i,
    world: &BTreeMap<[i32; 3], BlockState>,
    conn: Connectivity,
) -> BTreeSet<[i32; 3]> {
    let mut visited = BTreeSet::new();
    let mut matched = BTreeSet::new();
    let mut q = VecDeque::new();
    visited.insert(seed);
    q.push_back(seed);
    while let Some(at) = q.pop_front() {
        let Some(state) = world.get(&at) else {
            continue;
        };
        if !state.is_air() {
            continue;
        }
        matched.insert(at);
        match conn {
            Connectivity::Face6 => {
                for o in [
                    [-1, 0, 0],
                    [1, 0, 0],
                    [0, -1, 0],
                    [0, 1, 0],
                    [0, 0, -1],
                    [0, 0, 1],
                ] {
                    let next = [at[0] + o[0], at[1] + o[1], at[2] + o[2]];
                    if bounds.contains(next) && visited.insert(next) {
                        q.push_back(next);
                    }
                }
            }
            Connectivity::Full26 => {
                for dx in -1..=1 {
                    for dy in -1..=1 {
                        for dz in -1..=1 {
                            if dx == 0 && dy == 0 && dz == 0 {
                                continue;
                            }
                            let next = [at[0] + dx, at[1] + dy, at[2] + dz];
                            if bounds.contains(next) && visited.insert(next) {
                                q.push_back(next);
                            }
                        }
                    }
                }
            }
        }
    }
    matched
}

#[test]
fn differential_20000_ops_against_naive_models() {
    const SEED: u64 = 0x2026_1223_7001_5EED;
    const ITERATIONS: usize = 20_000;

    let mut rng = XorShift64(SEED);
    let air = BlockState::air();
    let stone = BlockState::new("minecraft:stone_bricks").unwrap();
    let budget = Budget::new(4096, 4096);

    let rotations = [
        RotationY::Deg0,
        RotationY::Deg90,
        RotationY::Deg180,
        RotationY::Deg270,
    ];
    let mirrors = [Mirror::None, Mirror::X, Mirror::Z];
    let dirs = ["north", "east", "south", "west"];
    let shapes = [
        "straight",
        "inner_left",
        "inner_right",
        "outer_left",
        "outer_right",
    ];
    let hinges = ["left", "right"];

    for step in 0..ITERATIONS {
        match step % 5 {
            0 => {
                // Box3i canonical iteration vs sorted BTreeSet across negative page boundary.
                let a = [
                    rng.range_i32(-19, 17),
                    rng.range_i32(-18, 1),
                    rng.range_i32(-17, 17),
                ];
                let b = [
                    a[0] + rng.range_i32(0, 3),
                    a[1] + rng.range_i32(0, 2),
                    a[2] + rng.range_i32(0, 3),
                ];
                let box3 = Box3i::new(a, b).unwrap();
                let mut naive = Vec::new();
                for x in a[0]..=b[0] {
                    for y in a[1]..=b[1] {
                        for z in a[2]..=b[2] {
                            naive.push([x, y, z]);
                        }
                    }
                }
                naive.sort_by(|p, q| compare_coords(*p, *q));
                let actual: Vec<_> = box3.iter_canonical().collect();
                assert_eq!(actual, naive, "box3 mismatch at seed={SEED:#x} step={step}");
            }
            1 => {
                // Selection boolean identities & duplicate coordinate handling vs BTreeSet.
                let mut coords_a = Vec::new();
                let mut coords_b = Vec::new();
                for _ in 0..10 {
                    coords_a.push([
                        rng.range_i32(-20, 20),
                        rng.range_i32(-2, 2),
                        rng.range_i32(-20, 20),
                    ]);
                    coords_b.push([
                        rng.range_i32(-20, 20),
                        rng.range_i32(-2, 2),
                        rng.range_i32(-20, 20),
                    ]);
                }
                let sa = Selection::from_coords(coords_a.clone(), budget).unwrap();
                let sb = Selection::from_coords(coords_b.clone(), budget).unwrap();
                let set_a: BTreeSet<_> = coords_a.into_iter().collect();
                let set_b: BTreeSet<_> = coords_b.into_iter().collect();

                let union_set: BTreeSet<_> = set_a.union(&set_b).copied().collect();
                let inter_set: BTreeSet<_> = set_a.intersection(&set_b).copied().collect();
                let diff_set: BTreeSet<_> = set_a.difference(&set_b).copied().collect();
                let sym_set: BTreeSet<_> = set_a.symmetric_difference(&set_b).copied().collect();

                assert_eq!(sa.union(&sb, 4096).unwrap().len(), union_set.len());
                assert_eq!(sa.intersection(&sb).len(), inter_set.len());
                assert_eq!(sa.difference(&sb).len(), diff_set.len());
                assert_eq!(
                    sa.symmetric_difference(&sb, 4096).unwrap().len(),
                    sym_set.len()
                );
            }
            2 => {
                // Coordinate + directional BlockState transform inverse round-trip.
                let rot = rotations[rng.choose(rotations.len())];
                let mirror = mirrors[rng.choose(mirrors.len())];
                let rel = [
                    rng.range_i32(-100, 100),
                    rng.range_i32(-100, 100),
                    rng.range_i32(-100, 100),
                ];
                let t = Transform {
                    rotation: rot,
                    mirror,
                    offset: [0, 0, 0],
                };
                let fwd_rel = t.apply_relative(rel).unwrap();
                assert_eq!(t.apply_inverse_relative(fwd_rel).unwrap(), rel);

                let original = BlockState::with_properties(
                    "minecraft:oak_stairs",
                    [
                        ("facing", PropertyValue::from(dirs[rng.choose(dirs.len())])),
                        (
                            "shape",
                            PropertyValue::from(shapes[rng.choose(shapes.len())]),
                        ),
                        (
                            "hinge",
                            PropertyValue::from(hinges[rng.choose(hinges.len())]),
                        ),
                        ("north", PropertyValue::Bool(rng.choose(2) == 0)),
                        ("east", PropertyValue::Bool(rng.choose(2) == 0)),
                        ("south", PropertyValue::Bool(rng.choose(2) == 0)),
                        ("west", PropertyValue::Bool(rng.choose(2) == 0)),
                    ],
                )
                .unwrap();

                let (fwd_state, w1) = transform_block_state(&original, rot, mirror, rel);
                let (unrot, w2) =
                    transform_block_state(&fwd_state, rot.inverse(), Mirror::None, rel);
                let (restored, w3) = transform_block_state(&unrot, RotationY::Deg0, mirror, rel);
                assert!(w1.is_empty() && w2.is_empty() && w3.is_empty());
                assert_eq!(restored, original, "transform mismatch at step={step}");
            }
            3 => {
                // Flood fill vs naive BFS on small 4x2x4 region crossing negative boundary.
                let bounds = Box3i::new([-2, 0, -2], [1, 1, 1]).unwrap();
                let mut world = BTreeMap::new();
                for c in bounds.iter_canonical() {
                    world.insert(
                        c,
                        if rng.choose(3) == 0 {
                            stone.clone()
                        } else {
                            air.clone()
                        },
                    );
                }
                let seed = [
                    rng.range_i32(-2, 1),
                    rng.range_i32(0, 1),
                    rng.range_i32(-2, 1),
                ];
                let conn = if rng.choose(2) == 0 {
                    Connectivity::Face6
                } else {
                    Connectivity::Full26
                };
                let expected = naive_bfs(seed, bounds, &world, conn);
                let cfg = FloodConfig {
                    bounds,
                    connectivity: conn,
                    budget,
                    filter: BlockFilter::Air,
                    stop_on_bounds_leak: false,
                };
                let actual = flood_fill(
                    seed,
                    stone.clone(),
                    &cfg,
                    |c| world.get(&c).cloned(),
                    || false,
                )
                .unwrap();
                let actual_set: BTreeSet<_> = actual.intents.iter().map(|i| i.at).collect();
                assert_eq!(actual_set, expected, "flood mismatch at step={step}");
            }
            _ => {
                // Budget boundary fast rejection on large Box3i.
                let limit = rng.choose(64);
                let b = Box3i::new([0, 0, 0], [5, 5, 5]).unwrap(); // volume = 216
                assert!(matches!(
                    b.check_scan_budget(limit),
                    Err(ToolError::ScanBudgetExceeded { .. })
                ));
            }
        }
    }
}

#[test]
fn a01_shop_candidate_generation_does_not_claim_authorization_or_commit() {
    let air = BlockState::air();
    let oak = BlockState::new("minecraft:oak_planks").unwrap();
    let bricks = BlockState::new("minecraft:stone_bricks").unwrap();
    let cobble = BlockState::new("minecraft:cobblestone").unwrap();
    let glass = BlockState::new("minecraft:glass").unwrap();

    let shop_bounds = Box3i::new([0, 0, 0], [8, 9, 8]).unwrap();
    let mut world = BTreeMap::new();
    for c in shop_bounds.iter_canonical() {
        world.insert(c, air.clone());
    }
    world.insert([2, 1, 3], oak);
    world.insert([2, 6, 0], bricks.clone());
    world.insert([3, 6, 0], glass);

    let budget = Budget::new(2000, 100);
    let wall_sel = Selection::from_coords([[2, 6, 0]], budget).unwrap();

    // Generates a candidate intent only; protection zones / revision checks belong to owf-session.
    let batch = apply_operation(
        &wall_sel,
        &BatchOp::Replace {
            filter: BlockFilter::Exact(bricks),
            target: cobble.clone(),
        },
        budget,
        |c| world.get(&c).cloned(),
    )
    .unwrap();
    assert_eq!(batch.len(), 1);
    assert_eq!(batch.intents[0].at, [2, 6, 0]);
    assert_eq!(batch.intents[0].state, cobble);
    assert_eq!(batch.touched_pages, vec![[0, 0, 0]]);
    // Read-only world map was untouched.
    assert_eq!(
        world.get(&[2, 6, 0]).map(BlockState::id),
        Some("minecraft:stone_bricks")
    );

    // Copy + rotate 90° preview candidate stays pure.
    let clip = Clipboard::copy(&wall_sel, [2, 6, 0], budget, |c| world.get(&c).cloned()).unwrap();
    let preview = clip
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
                bounds: Some(shop_bounds),
            },
            budget,
            |c| world.get(&c).cloned(),
        )
        .unwrap();
    assert_eq!(preview.len(), 1);
    assert_eq!(preview.intents[0].at, [4, 6, 0]);
}
