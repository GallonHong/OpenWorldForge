//! Multi-source correction. A shared partition wall is represented by repeated
//! original slots. Unreachable islands and unsupported ties stay with the parent.
use super::*;
use std::{cmp::Reverse, collections::BinaryHeap};

fn wall_axis(g: &Grid, i: usize, axis: usize, member: &[bool]) -> bool {
    let p = g.point(i);
    let has = |k: usize, delta: i32| {
        let mut q = p;
        q[k] += delta;
        g.slot(q).is_some_and(|s| member[s])
    };
    // A floor-only bisector must not turn into a shared vertical wall.
    (has(1, 1) || has(1, -1)) && (has(2 - axis, 1) || has(2 - axis, -1))
}

pub(super) fn divide(g: &Grid, members: &[usize], seeds: &[usize], work: &mut Work) -> Proposals {
    if !(2..=32).contains(&seeds.len()) || members.len() > MAX_CELLS {
        return Err("需给出 2 至 32 个不同的主体点，范围最多 65,536 格".into());
    }
    let n = g.slots.len();
    let mut member = vec![false; n];
    for &i in members {
        work.tick()?;
        if !g.solid(i) || member[i] {
            return Err("分隔范围含重复、未知或非实心格".into());
        }
        member[i] = true;
    }
    for (k, &seed) in seeds.iter().enumerate() {
        if !member.get(seed).copied().unwrap_or(false) || seeds[..k].contains(&seed) {
            return Err("主体点重复或不在选中对象内".into());
        }
    }
    let mut best = vec![u32::MAX; n];
    let mut labels = vec![0u32; n];
    let mut dist = vec![u32::MAX; n];
    // One distance field per seed, reused in place. Store all equal-cost
    // labels so heap ordering cannot silently choose an owner at junctions.
    for (side, &seed) in seeds.iter().enumerate() {
        for &i in members {
            dist[i] = u32::MAX;
        }
        dist[seed] = 0;
        let mut heap = BinaryHeap::from([Reverse((0u32, seed))]);
        while let Some(Reverse((d, i))) = heap.pop() {
            work.tick()?;
            if dist[i] != d || d > best[i] {
                continue;
            }
            if d < best[i] {
                labels[i] = 0;
                best[i] = d;
            }
            labels[i] |= 1 << side;
            g.neighbors(i, |j| {
                if !member[j] {
                    return;
                }
                // Crossing a change of material is a weak cue. A vertical
                // detour costs more than a horizontal step on the same floor.
                let step = 10
                    + u32::from(g.name(i) != g.name(j)) * 2
                    + u32::from(i.abs_diff(j) == g.plane) * 3;
                let next = d + step;
                if next < dist[j] && next <= best[j] {
                    dist[j] = next;
                    heap.push(Reverse((next, j)));
                }
            });
        }
    }
    let mut groups = vec![vec![]; seeds.len()];
    let mut unresolved = 0;
    let mut shared = vec![0; seeds.len()];
    let mut disconnected = 0;
    for &i in members {
        work.tick()?;
        let mask = labels[i];
        match mask.count_ones() {
            0 => disconnected += 1,
            1 => groups[mask.trailing_zeros() as usize].push(i),
            2 => {
                let a = mask.trailing_zeros() as usize;
                let b = 31 - mask.leading_zeros() as usize;
                let left = g.point(seeds[a]);
                let right = g.point(seeds[b]);
                let axis = if left[0].abs_diff(right[0]) >= left[2].abs_diff(right[2]) {
                    0
                } else {
                    2
                };
                let x = g.point(i)[axis];
                if left[axis].min(right[axis]) < x
                    && x < left[axis].max(right[axis])
                    && wall_axis(g, i, axis, &member)
                {
                    for side in [a, b] {
                        groups[side].push(i);
                        shared[side] += 1;
                    }
                } else {
                    unresolved += 1;
                }
            }
            _ => unresolved += 1,
        }
    }
    let mut proposals: Vec<_> = groups
        .into_iter()
        .enumerate()
        .map(|(side, cells)| {
            let mut part = candidate(
                "unit",
                format!("分区 {}", side + 1),
                cells,
                format!(
                    "主体点 {} · 六邻接加权距离，跨材质及跨层增加代价",
                    seeds[side]
                ),
            );
            if shared[side] > 0 {
                part.reasons
                    .push(format!("{} 格等距竖墙建议共享，请核对", shared[side]));
            }
            if unresolved + disconnected > 0 {
                part.reasons.push(format!(
                    "父级保留 {unresolved} 格分界待定、{disconnected} 格不连通"
                ));
            }
            part
        })
        .collect();
    if disconnected == 0 {
        buildings::verify_split(g, &member, members, seeds, &mut proposals, work)?;
    }
    Ok(proposals)
}
