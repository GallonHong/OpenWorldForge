//! Pick a few questions where a new label can actually discriminate between
//! plausible geometries. Never convert an unresolved contact into a hard pin.
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Question {
    #[serde(flatten)]
    pub(super) point: Anchor,
    priority: usize,
    region_size: usize,
    reason: &'static str,
}

pub(super) fn rank(
    review: &Review,
    items: &[Item],
    base: Option<usize>,
    mask: Option<&Item>,
) -> Vec<Question> {
    let source = base.map(|i| &items[i]);
    let Some(subject) = mask.or(source) else {
        return vec![];
    };
    let size = review.scene.size;
    let mut used = BTreeSet::new();
    if let Some(g) = &subject.guidance {
        used.extend(
            g.positive
                .iter()
                .chain(&g.negative)
                .chain(&g.shared)
                .copied(),
        );
    }
    let mut pool = vec![];
    let has = |c: &Item, s| c.cells.binary_search(&s).is_ok();
    // Keep patches intact when scoring area. Pick a new member, even if a
    // user previously labelled the centroid of the same connected patch.
    let mut add = |mut set: BTreeSet<usize>, role, part, reason, weight: usize| {
        set.retain(|s| !used.contains(s));
        for (n, s) in patches(set, size).into_iter().take(4) {
            pool.push(Question {
                point: anchor(s, size, role, part, None),
                region_size: n,
                priority: weight * (1 + (n + 1).ilog2() as usize),
                reason,
            });
        }
    };
    if let (Some(src), Some(m)) = (source, mask) {
        add(
            src.cells.iter().copied().filter(|&s| !has(m, s)).collect(),
            "positive",
            "遗漏候选",
            "原候选包含此区域，请核对漏选的侧翼和楼板",
            12,
        );
        add(
            m.cells.iter().copied().filter(|&s| !has(src, s)).collect(),
            "negative",
            "扩张候选",
            "本轮超出原候选，请核对是否带入街面或邻楼",
            14,
        );
    }
    let mut walls = BTreeSet::new();
    let mut adjacent_mass = BTreeSet::new();
    let mut exposed = BTreeSet::new();
    if let Some(src) = source {
        for other in prompts::peers(items, src) {
            for &s in &other.cells {
                if has(src, s) {
                    walls.insert(s);
                } else {
                    adjacent_mass.insert(s);
                }
            }
        }
        if let Some(p) = &src.suggested {
            adjacent_mass.extend(p.negative.iter().copied());
            walls.extend(p.shared.iter().copied());
        }
        let mut contact = BTreeSet::new();
        let mut boundary = BTreeSet::new();
        for &s in &subject.cells {
            adjacent(s, size, |j| {
                if !review.solid.contains(&j) || has(subject, j) {
                    return;
                }
                if adjacent_mass.contains(&j) {
                    boundary.insert(j);
                } else if !has(src, j) {
                    contact.insert(j);
                }
            });
        }
        // Separate horizontal plate continuations from vertical protrusions.
        let plane = (size[0] * size[2]) as usize;
        let min = *src.cells.first().unwrap() / plane;
        let known: BTreeSet<_> = review
            .scene
            .cells
            .iter()
            .filter_map(|&(s, k)| (k == 0).then_some(s))
            .collect();
        for &s in &contact {
            if s / plane == min && known.contains(&(s + plane)) && known.contains(&(s + plane * 2))
            {
                exposed.insert(s);
            }
        }
        contact.retain(|s| !exposed.contains(s));
        if let Some(p) = &src.suggested {
            boundary.extend(p.negative.iter().copied());
        }
        add(
            boundary,
            "negative",
            "外部边界",
            "相邻主体或贯通铺面，确认后再排除",
            8,
        );
        add(
            walls,
            "shared",
            "共墙",
            "多个同级主体都引用该位置，请核对是否共享",
            8,
        );
        add(
            exposed,
            "uncertain",
            "底板外缘",
            "与底座同高的外露平面，核对是否为公共路面",
            6,
        );
        add(
            contact,
            "uncertain",
            "侧翼接触",
            "与实心结构相连但归属未定，核对檐口、连廊和支撑",
            4,
        );
    }
    // Greedy diversity over three scene-relative axes. Later questions are
    // penalized near existing pins and earlier questions. A large dispute
    // should not consume every suggestion along the same seam.
    let mut result = vec![];
    while result.len() < 5 && !pool.is_empty() {
        let score = |q: &Question| {
            let p = q.point.at_pct;
            let distance = used
                .iter()
                .map(|&s| {
                    let near = pct(at(s, size), size);
                    (0..3)
                        .map(|i| (p[i] - near[i]).pow(2) as usize)
                        .sum::<usize>()
                })
                .min()
                .unwrap_or(1600);
            (
                q.priority * (400 + distance.min(1600)),
                std::cmp::Reverse(q.point.id),
            )
        };
        let i = pool
            .iter()
            .enumerate()
            .max_by_key(|(_, q)| score(q))
            .unwrap()
            .0;
        let mut best = pool.swap_remove(i);
        if used.insert(best.point.id - 1) {
            best.priority = result.len() + 1;
            result.push(best);
        }
    }
    result
}
