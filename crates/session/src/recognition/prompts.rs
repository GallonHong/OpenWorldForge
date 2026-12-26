//! Deterministic 3-D prompt sampling on known object members. Shape scores are
//! heuristics for allocating clicks, never evidence for automatic approval.
use super::{Guidance, Item, Result};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn at(s: usize, size: [i32; 3]) -> [i32; 3] {
    let [x, _, z] = size.map(|v| v as usize);
    [(s % x) as i32, (s / x / z) as i32, (s / x % z) as i32]
}
pub(super) fn recommend(cells: &[usize], size: [i32; 3], joined: bool) -> usize {
    let mut columns = BTreeMap::new();
    let mut lo = [i32::MAX; 3];
    let mut hi = [i32::MIN; 3];
    for &i in cells {
        let q = at(i, size);
        for j in 0..3 {
            lo[j] = lo[j].min(q[j]);
            hi[j] = hi[j].max(q[j]);
        }
        columns
            .entry((q[0], q[2]))
            .and_modify(|h: &mut i32| *h = (*h).max(q[1]))
            .or_insert(q[1]);
    }
    if cells.len() < 4 {
        return cells.len();
    }
    let mut tiers = BTreeMap::new();
    for &h in columns.values() {
        *tiers.entry(h).or_insert(0usize) += 1;
    }
    let steps = tiers
        .values()
        .filter(|&&n| n * 16 >= columns.len())
        .count()
        .saturating_sub(1);
    let spans: [i32; 3] = std::array::from_fn(|i| hi[i] - lo[i] + 1);
    let irregular = columns.len() * 10 < (spans[0] * spans[2]) as usize * 9;
    let tall = spans[1] > spans[0].max(spans[2]);
    let detail = usize::from(irregular) * 3 + steps.min(3) * 2 + usize::from(tall);
    let count = if joined {
        10 + detail.min(6)
    } else {
        4 + detail.min(6)
    };
    count.min(cells.len())
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Role {
    Include,
    Exclude,
    Wall,
}
struct Point {
    slot: usize,
    role: Role,
    xyz: [i32; 3],
    priority: i32,
    distance: i32,
}

fn add(g: &mut Guidance, kind: Role, s: usize) {
    match kind {
        Role::Include => &mut g.positive,
        Role::Exclude => &mut g.negative,
        Role::Wall => &mut g.shared,
    }
    .push(s)
}
pub(super) fn total(g: &Guidance) -> usize {
    g.positive.len() + g.negative.len() + g.shared.len()
}

/// Use only unambiguous peers. A parent covering the object is not a negative
/// region. Overlap evidence is deliberately unavailable for arbitrary overlays.
pub(super) fn peers<'a>(items: &'a [Item], source: &'a Item) -> impl Iterator<Item = &'a Item> {
    let base = if source.guidance.is_none() {
        Some(source)
    } else {
        items
            .iter()
            .find(|c| c.guidance.is_none() && c.kind == source.kind && c.cells == source.cells)
    };
    items.iter().filter(move |other| {
        base.is_some_and(|b| {
            other.id != b.id
                && other.guidance.is_none()
                && b.parent == other.parent
                && b.kind == other.kind
                && (b.parent.is_some()
                    || b.kind == "building"
                        && !b.incomplete
                        && !other.incomplete
                        && b.reasons.is_empty()
                        && other.reasons.is_empty())
        })
    })
}

pub(super) fn sample(
    items: &[Item],
    index: usize,
    size: [i32; 3],
    budget: usize,
    cancel: impl FnMut() -> bool,
) -> Result<Guidance> {
    extend(
        items,
        index,
        size,
        budget,
        items[index].guidance.clone(),
        cancel,
    )
}

pub(super) fn extend(
    items: &[Item],
    index: usize,
    size: [i32; 3],
    budget: usize,
    initial: Option<Guidance>,
    mut cancel: impl FnMut() -> bool,
) -> Result<Guidance> {
    if !(1..=64).contains(&budget) {
        return Err("总点数应为 1 到 64".into());
    }
    let item = &items[index];
    let mut out = initial.unwrap_or_else(|| Guidance {
        anchor: None,
        positive: vec![],
        negative: vec![],
        shared: vec![],
        edited: false,
    });
    if out.edited || total(&out) >= budget {
        return Err("请保留已有点，目标总数须大于当前点数".into());
    }
    let mut used: BTreeSet<_> = out
        .positive
        .iter()
        .chain(&out.negative)
        .chain(&out.shared)
        .copied()
        .collect();
    let mut own = BTreeSet::new();
    let mut lo = [i32::MAX; 3];
    let mut hi = [i32::MIN; 3];
    for &s in &item.cells {
        let p = at(s, size);
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
        own.insert(s);
    }
    let mut nearby = BTreeSet::new();
    let mut walls = BTreeSet::new();
    for other in peers(items, item) {
        if cancel() {
            return Err("已取消自动补点".into());
        }
        for &s in &other.cells {
            if own.contains(&s) {
                walls.insert(s);
                continue;
            }
            let p = at(s, size);
            if (0..3).all(|k| (lo[k] - 3..=hi[k] + 3).contains(&p[k])) {
                nearby.insert(s);
            }
        }
    }
    let mut preferred = BTreeMap::new();
    if let Some(g) = &item.suggested {
        for &i in &g.negative {
            if !own.contains(&i) {
                nearby.insert(i);
                preferred.insert(i, Role::Exclude);
            }
        }
        for &i in &g.shared {
            if own.contains(&i) {
                walls.insert(i);
                preferred.insert(i, Role::Wall);
            }
        }
        for &i in &g.positive {
            if own.contains(&i) && !walls.contains(&i) {
                preferred.insert(i, Role::Include);
            }
        }
        if out.positive.is_empty()
            && let Some(&s) = g
                .positive
                .iter()
                .find(|i| preferred.get(i) == Some(&Role::Include))
        {
            used.insert(s);
            out.positive.push(s);
        }
    }
    let began = total(&out);
    let scale = |s: usize| {
        let p = at(s, size);
        std::array::from_fn(|k| (p[k] - lo[k]) * 256 / (hi[k] - lo[k]).max(3))
    };
    let mut points = Vec::new();
    let [w, _, d] = size.map(|n| n as usize);
    for &s in own.iter().chain(&nearby) {
        if used.contains(&s) {
            continue;
        }
        let role = if nearby.contains(&s) {
            Role::Exclude
        } else if walls.contains(&s) {
            Role::Wall
        } else {
            Role::Include
        };
        let p = at(s, size);
        let mut faces = 0;
        for (k, stride) in [1, w * d, w].into_iter().enumerate() {
            if p[k] == 0 || !own.contains(&(s - stride)) {
                faces += 1;
            }
            if p[k] + 1 == size[k] || !own.contains(&(s + stride)) {
                faces += 1;
            }
        }
        if role != Role::Exclude && faces == 0 && !preferred.contains_key(&s) {
            continue;
        }
        let mut priority = if preferred.get(&s) == Some(&role) {
            1000
        } else {
            0
        };
        // Prefer protruding surfaces and nearby exclusions touching the mask.
        priority += if role == Role::Exclude {
            6 - faces
        } else {
            faces.min(4)
        };
        points.push(Point {
            slot: s,
            role,
            xyz: scale(s),
            priority,
            distance: 300_000,
        });
    }
    let priorities = [
        Role::Include,
        Role::Exclude,
        Role::Wall,
        Role::Include,
        Role::Include,
        Role::Exclude,
        Role::Include,
        Role::Wall,
    ];
    let mut fresh: Vec<_> = used.iter().copied().collect();
    while total(&out) < budget && !points.is_empty() {
        let mut pick = None;
        let mut best = (false, false, 0i64);
        let want = priorities[total(&out) % priorities.len()];
        for (idx, p) in points.iter_mut().enumerate() {
            if idx % 512 == 0 && cancel() {
                return Err("已取消自动补点".into());
            }
            for &i in &fresh {
                let q = scale(i);
                // Clamp each axis for a manually selected far-away exclusion.
                let sq = (0..3)
                    .map(|k| (p.xyz[k] - q[k]).clamp(-1024, 1024).pow(2))
                    .sum::<i32>();
                p.distance = p.distance.min(sq);
            }
            if out.positive.is_empty() && p.role != Role::Include {
                continue;
            }
            if p.role == Role::Exclude && out.negative.len() >= budget.div_ceil(3) {
                continue;
            }
            if p.role == Role::Wall && out.shared.len() >= budget.div_ceil(4) {
                continue;
            }
            let score = (
                p.role == want,
                p.role == Role::Include,
                (p.distance as i64 + 64) * (8 + p.priority as i64),
            );
            if pick.is_none() || score > best {
                pick = Some(idx);
                best = score;
            }
        }
        let Some(i) = pick else { break };
        let p = points.swap_remove(i);
        add(&mut out, p.role, p.slot);
        fresh.clear();
        fresh.push(p.slot);
    }
    if out.positive.is_empty() || item.guidance.is_some() && total(&out) == began {
        return Err("没有可补充的独立点位，请手动指定".into());
    }
    Ok(out)
}

/// Both masks use sorted, unique, known solid slots. Check against the
/// first mask, not the last step. A small difference in volume alone can
/// hide a swap between buildings of the same size.
pub(super) fn local_boundary(base: &[usize], next: &[usize], size: [i32; 3]) -> bool {
    let limit = base.len() / 10;
    if base.len().abs_diff(next.len()) > limit {
        return false;
    }
    let [w, _, d] = size.map(|n| n as usize);
    let mut changes = 0;
    for (from, to) in [(base, next), (next, base)] {
        for &s in from {
            if to.binary_search(&s).is_ok() {
                continue;
            }
            changes += 1;
            let p = at(s, size);
            if changes > limit
                || ![1, w * d, w].into_iter().enumerate().any(|(axis, stride)| {
                    (p[axis] > 0 && to.binary_search(&(s - stride)).is_ok())
                        || (p[axis] + 1 < size[axis] && to.binary_search(&(s + stride)).is_ok())
                })
            {
                return false;
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recognition::{Action, Input, Review, guided_cut_cancellable};

    #[test]
    fn automatic_resampling_does_not_turn_a_partial_mask_into_the_connected_mass() {
        let input = Input {
            min: [0; 3],
            size: [18, 8, 12],
            palette: vec!["minecraft:air".into(), "minecraft:stone".into()],
            cells: (0..18 * 8 * 12).map(|i| (i, 1)).collect(),
            history: vec![],
        };
        let review = Review::open(input, || false).unwrap();
        // Feed the reducer an observed fragment like a storefront joined to
        // continuous masonry. No independent enclosure constrains the cut.
        let fragment: Vec<_> = (0..18 * 8 * 12)
            .filter(|s| s % 18 < 4 && (s / 18) % 12 < 3)
            .collect();
        let mut objects = vec![Item {
            floors: None,
            id: "partial".into(),
            name: "街角".into(),
            kind: "building".into(),
            parent: None,
            cells: fragment.clone(),
            evidence: vec![],
            reasons: vec!["截断".into()],
            manual: false,
            incomplete: true,
            guidance: None,
            suggested: None,
            recommended_pins: Some(4),
        }];
        for (step, n) in [4, 8, 12, 16].into_iter().enumerate() {
            let action = Action {
                op: "suggest".into(),
                ids: vec![objects.last().unwrap().id.clone()],
                pin_budget: Some(n),
                ..Action::default()
            };
            review
                .reduce(&mut objects, &action, step + 1, || false)
                .unwrap();
            let draft = objects.last().unwrap();
            assert_eq!(draft.cells, fragment);
            assert!(draft.incomplete);
            let pins = draft.guidance.as_ref().unwrap();
            assert_eq!(pins.positive.len(), n);
            if n > 4 {
                let unrestricted =
                    guided_cut_cancellable(&review.scene, &pins.positive, &[], &[], || false)
                        .unwrap();
                assert!(unrestricted.cells.len() > 10 * fragment.len());
                assert_eq!(
                    draft
                        .reasons
                        .iter()
                        .filter(|s| s.contains("已保留原蒙版"))
                        .count(),
                    1
                );
            }
        }
    }

    #[test]
    fn resampling_cannot_leak_across_roads_or_walk_away_from_the_original_mask() {
        let size = [32, 8, 32];
        let base: Vec<_> = (32..52).collect();
        let near: Vec<_> = (32..53).collect();
        let spread: Vec<_> = (32..54).collect();
        assert!(local_boundary(&base, &near, size));
        assert!(local_boundary(&near, &spread, size));
        assert!(!local_boundary(&base, &spread, size));
        assert!(!local_boundary(&base, &(32..159).collect::<Vec<_>>(), size));
        assert!(!local_boundary(
            &base,
            &(1024..1044).collect::<Vec<_>>(),
            size
        ));
        // Adjacent encoded slots 31 and 32 wrap around the X edge.
        assert!(!local_boundary(&base, &(31..52).collect::<Vec<_>>(), size));
        assert!(!local_boundary(&base, &(35..52).collect::<Vec<_>>(), size));
    }

    #[test]
    fn budget_reflects_concavity_roof_levels_and_shared_sides() {
        let size = [16, 12, 16];
        let rectangle: Vec<_> = (0..256).collect();
        let l: Vec<_> = (0..256).filter(|&s| s % 16 < 8 || s / 16 < 8).collect();
        let tiered: Vec<_> = l.iter().map(|&s| s + 256 * (s % 4)).collect();
        assert_eq!(recommend(&rectangle, size, false), 4);
        assert_eq!(recommend(&l, size, false), 7);
        assert_eq!(recommend(&tiered, size, false), 10);
        assert_eq!(recommend(&tiered, size, true), 16);
    }
}
