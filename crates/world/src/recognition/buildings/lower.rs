//! Conservative lower-storey attribution for aligned, enclosed bays.
//! Vertical position alone never establishes private ownership.
use super::*;
use audit::slot;

fn shaft(g: &Grid, s: usize) -> bool {
    g.solid(s) && matches!(g.name(s), "ladder" | "scaffolding")
}

pub(super) fn assign(
    g: &Grid,
    active: &[bool],
    b: Bounds,
    p: &Profile,
    root: &Candidate,
    units: &mut Vec<Candidate>,
    work: &mut Work,
) -> Result<(), String> {
    if units.is_empty() || units.len() + 1 != p.cuts.len() {
        for unit in units {
            unit.reasons.push("下层与沿街分区不对应，归属待核".into());
        }
        return Ok(());
    }
    let parent = units[0].parent;
    let a = p.axis;
    let d = 2 - a;
    let mut cuts = audit::planes(g, active, b, a, work)?;
    // Even when a side wall is breached, keep the observed lower solids
    // visible as a pending proposal. Never infer missing volume as air.
    if cuts.first() != Some(&b.lo[a]) {
        cuts.insert(0, b.lo[a]);
    }
    if cuts.last() != Some(&b.hi[a]) {
        cuts.push(b.hi[a]);
    }
    for (k, w) in cuts.windows(2).enumerate() {
        let mut cells = Vec::new();
        for &s in &root.cells {
            work.tick()?;
            let q = g.point(s);
            if q[1] >= b.lo[1] && q[1] < b.hi[1] && (w[0]..=w[1]).contains(&q[a]) {
                cells.push(s);
            }
        }
        if cells.is_empty() {
            continue;
        }
        let related: Vec<_> = p
            .cuts
            .windows(2)
            .enumerate()
            .filter_map(|(i, r)| (w[0] < r[1] && w[1] > r[0]).then_some(i))
            .collect();
        let mut clear =
            w[1] - w[0] >= 3 && b.span(d) >= 4 && p.cuts.contains(&w[0]) && p.cuts.contains(&w[1]);
        let mut links = vec![false; p.cuts.len() - 1];
        let mut unknown = false;
        for u in w[0]..=w[1] {
            for v in b.lo[d]..=b.hi[d] {
                let at = |y| slot(g, a, u, y, v);
                let rim = u == w[0] || u == w[1] || v == b.lo[d] || v == b.hi[d];
                let mut access = !rim;
                for y in b.lo[1]..=b.hi[1] {
                    work.tick()?;
                    let s = at(y);
                    unknown |= g.slots[s] == UNKNOWN;
                    clear &= active[s] == g.solid(s);
                    if rim || y == b.lo[1] {
                        clear &= active[s] && !walkable(g, s);
                    } else {
                        access &= shaft(g, s);
                        // Continuous two-block headroom over the whole lower
                        // core proves horizontal connectivity across the bays.
                        if y <= b.lo[1] + 2 {
                            clear &= g.slots[s] == 0 || shaft(g, s);
                        }
                    }
                }
                let top = at(b.hi[1]);
                if !active[top] || shaft(g, top) || g.name(top).ends_with("_trapdoor") {
                    let bay = p.cuts.windows(2).position(|r| r[0] < u && u < r[1]);
                    if let Some(i) = bay
                        && access
                        && (1..=2).all(|h| walkable(g, at(b.hi[1] + h)))
                    {
                        links[i] = true;
                    } else {
                        clear = false;
                    }
                }
            }
        }
        let verified = clear && !unknown && links.iter().filter(|&&v| v).count() == related.len();
        if let [i] = related.as_slice()
            && verified
        {
            let unit = &mut units[*i];
            unit.evidence.push(format!(
                "独用下层有连续垂直通道及封闭隔墙，随店保留 {} 格",
                cells.len()
            ));
            unit.cells.extend(cells);
            unit.cells.sort_unstable();
            continue;
        }
        let mut space = candidate(
            "space",
            format!(
                "{} {}",
                if verified {
                    "共用下层"
                } else {
                    "下层待核"
                },
                k + 1
            ),
            cells,
            format!(
                "下层跨 {} 个沿街分区，核实 {} 处独立通道",
                related.len(),
                links.iter().filter(|&&v| v).count()
            ),
        );
        space.parent = parent;
        space.incomplete = root.incomplete || unknown;
        if space.incomplete {
            space.reasons.push("下层观测不完整，请补充取样".into());
        }
        if !verified {
            space
                .reasons
                .push("下层围护、净空或通道不明确，未自动分配".into());
        }
        for i in related {
            if verified {
                units[i]
                    .evidence
                    .push("贯通下层已单列为共用空间，不随单店重复提取".into());
            } else {
                units[i].reasons.push("下层归属待核，暂未随店提取".into());
                units[i].incomplete |= unknown;
            }
        }
        units.push(space);
    }
    Ok(())
}
