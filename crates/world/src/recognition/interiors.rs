//! Focus expansion never edits the source. Large supporting planes remain
//! context, including when the furniture and the wall use the same block.
use super::*;
use std::collections::VecDeque;

fn prop(id: &str) -> bool {
    id.starts_with("potted_")
        || id.ends_with("_candle")
        || id.ends_with("_button")
        || matches!(
            id,
            "flower_pot"
                | "decorated_pot"
                | "lantern"
                | "soul_lantern"
                | "candle"
                | "torch"
                | "flowerpot"
        )
}

// Check the density around the picked item instead of matching a material or
// treating every horizontal row (such as the tabletop) as a supporting plane.
fn floor(g: &Grid, [x, y, z]: Point) -> Option<i32> {
    let left = (x - 6).max(0);
    let right = (x + 6).min(g.size[0] - 1);
    let front = (z - 6).max(0);
    let back = (z + 6).min(g.size[2] - 1);
    let area = (right - left + 1) * (back - front + 1);
    ((y - 7).max(0)..y).rev().find(|&h| {
        let mut count = 0;
        for u in left..=right {
            for v in front..=back {
                count += i32::from(g.at([u, h, v]));
            }
        }
        area >= 16 && count * 4 >= area * 3
    })
}

fn wall(g: &Grid, p: Point, base: i32) -> bool {
    [0, 2].into_iter().any(|axis| {
        let mut rows = 0;
        for y in (base + 1).max(p[1] - 3)..=(p[1] + 3).min(g.size[1] - 1) {
            let mut count = 0;
            for d in -5..=5 {
                let mut q = p;
                q[axis] += d;
                q[1] = y;
                count += usize::from(g.at(q));
            }
            rows += usize::from(count >= 5);
        }
        rows >= 4
    })
}

fn object_name(id: &str) -> &'static str {
    if id.contains("pot") {
        "花盆"
    } else if id.contains("lantern") {
        "灯笼"
    } else if id.contains("furnace") || id.contains("campfire") {
        "炉具"
    } else {
        "单件"
    }
}

fn close(a: Point, b: Point) -> bool {
    a[1].abs_diff(b[1]) <= 2 && a[0].abs_diff(b[0]) + a[2].abs_diff(b[2]) <= 3
}

pub(super) fn discover(g: &Grid, slot: usize, work: &mut Work) -> Proposals {
    let focus = g.point(slot);
    let ground = floor(g, focus);
    let base = ground.unwrap_or(-1);
    let mut possible = vec![false; g.slots.len()];
    let mut limit = false;
    let mut uncertain = false;
    let mut props = Vec::new();
    for &i in &g.solids {
        work.tick()?;
        let p = g.point(i);
        if p[1] <= base || (0..3).any(|k| p[k].abs_diff(focus[k]) > 8) {
            continue;
        }
        if prop(g.name(i)) {
            props.push(i);
        } else if !wall(g, p, base) {
            possible[i] = true;
        }
    }

    let is_prop = prop(g.name(slot));
    let start = if is_prop {
        slot.checked_sub(g.plane)
    } else {
        Some(slot)
    };
    let mut groups = vec![];
    let mut primary = None;
    for &i in &g.solids {
        if !possible[i] {
            continue;
        }
        possible[i] = false;
        let mut queue = VecDeque::from([i]);
        let mut group = vec![];
        while let Some(s) = queue.pop_front() {
            work.tick()?;
            if Some(s) == start {
                primary = Some(groups.len());
            }
            group.push(s);
            g.neighbors(s, |j| {
                if possible[j] {
                    possible[j] = false;
                    queue.push_back(j);
                }
            });
        }
        groups.push(group);
    }
    let mut result = vec![];
    if is_prop || primary.is_none() {
        let mut single = candidate(
            "object",
            object_name(g.name(slot)).into(),
            vec![slot],
            "保留点选格，支撑面单独判断".into(),
        );
        if primary.is_none() {
            single
                .reasons
                .push("与墙地面相连或未找到支撑，嵌墙范围需复核".into());
        } else {
            single.reasons.push("单独使用时需要目标支撑面".into());
        }
        result.push(single);
    }
    if let Some(k) = primary {
        let body = &groups[k];
        let mut top = vec![];
        let mut horizontal = vec![0; g.size[1] as usize];
        let mut belongs = vec![false; g.slots.len()];
        for &s in body {
            belongs[s] = true;
            horizontal[s / g.plane] += 1;
        }
        for p in props {
            if p.checked_sub(g.plane).is_some_and(|j| belongs[j]) {
                top.push(p);
            }
        }
        let table = horizontal.into_iter().max().unwrap_or(0) >= 5;
        if !is_prop {
            result.push(candidate(
                "object",
                if table { "桌体" } else { "独立构件" }.into(),
                body.clone(),
                "排除连续墙面和地板，保留六面相连的主体".into(),
            ));
        } else if top.len() > 1 {
            let mut objects = candidate(
                "set",
                "桌面摆件".into(),
                top.clone(),
                "这些摆件由同一构件直接支撑".into(),
            );
            objects.reasons.push("摆件组合未包含下方支撑".into());
            result.push(objects);
        }
        let mut whole = body.clone();
        if !top.is_empty() {
            whole.extend(top);
            result.push(candidate(
                "set",
                if table {
                    "书桌与摆件"
                } else {
                    "构件与摆件"
                }
                .into(),
                whole.clone(),
                "包含主体及其上方直接支撑的摆件".into(),
            ));
        }
        // Furniture next to the subject is an optional, reviewable expansion.
        // Exclude lone dropped pieces and tall, unsupported disconnected solids.
        let mut together = whole.clone();
        for (j, group) in groups.iter().enumerate() {
            if j == k || !(2..=128).contains(&group.len()) {
                continue;
            }
            if !group.iter().any(|&s| g.point(s)[1] == base + 1)
                || group.iter().any(|&s| g.point(s)[1] > base + 4)
            {
                continue;
            }
            let mut near = false;
            'search: for &s in group {
                for &other in body {
                    work.tick()?;
                    if close(g.point(s), g.point(other)) {
                        near = true;
                        break 'search;
                    }
                }
            }
            if near {
                together.extend(group);
            }
        }
        if together.len() > whole.len() {
            let mut set = candidate(
                "set",
                "邻近家具组合".into(),
                together,
                "同一地面上相邻的独立构件".into(),
            );
            set.reasons
                .push("邻近不一定属于同一套家具，请核对组合".into());
            result.push(set);
        }
    }
    for i in 0..result.len() {
        let last = i + 1 == result.len();
        let c = &mut result[i];
        if !last {
            c.parent = Some(i + 1);
        }
        for &s in &c.cells {
            work.tick()?;
            let p = g.point(s);
            limit |=
                (0..3).any(|k| p[k].abs_diff(focus[k]) == 8 || p[k] == 0 || p[k] == g.size[k] - 1);
            g.neighbors(s, |j| uncertain |= g.slots[j] == UNKNOWN);
        }
        if limit || uncertain {
            c.incomplete = true;
            c.reasons
                .push("靠近未加载区域或局部取样截断，请扩大范围".into());
        }
        if ground.is_none() {
            c.reasons.push("缺少连续地面参照，支撑关系待核".into());
        }
        if c.cells.iter().any(|&s| {
            let id = g.name(s);
            id.ends_with("_bed")
                || id.ends_with("_door")
                || id.contains("chest")
                || id.contains("furnace")
                || id.ends_with("campfire")
        }) {
            c.reasons.push("需核对多格配对、实体与依附关系".into());
        }
    }
    Ok(result)
}
