//! Riverbend generators produce complete proposals, never a partial edit.
//! The district evaluator owns reconciliation, revision and permission checks.
use super::*;
use Node::*;
use owf_world::{
    block::{BlockState, PropertyValue},
    bridges,
    roads::{Alignment, Section, Strip, Transition},
    tools::{Budget, Transform},
};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
};
mod plots;
type Outcome<T> = std::result::Result<T, Problem>;

struct Layout<'a> {
    editor: &'a Editor,
    prior: &'a Ownership,
    cancelled: &'a dyn Fn() -> bool,
    reads: RefCell<BTreeMap<Node, BTreeSet<Point>>>,
    writes: BTreeMap<Point, (Node, Proposal)>,
}

fn block(id: &str) -> BlockState {
    crate::block_eligibility::default_material("java", &format!("minecraft:{id}"))
        .and_then(|m| m.state().ok())
        .expect("registered Java construction material")
}
fn properties(id: &str, props: &[(&str, &str)]) -> BlockState {
    let mut state = block(id);
    for &(key, value) in props {
        state
            .set_property(key, PropertyValue::from(value))
            .expect("built-in state key");
    }
    state
}

fn paving(s: &Settings) -> BlockState {
    block(if s.paving_only {
        "stone_bricks"
    } else {
        "gray_concrete"
    })
}

/// Only use after the host has validated the previous inputs and source. The
/// host rebases before-states against current accepted ownership before merging.
pub(super) fn repave(previous: &Prepared, settings: &Settings) -> Prepared {
    let mut next = previous.clone();
    let target = paving(settings);
    for fragment in next.fragments.iter_mut().filter(|f| f.node == PavingStyle) {
        for change in &mut fragment.changes {
            change.after = target.clone();
        }
    }
    next
}

impl Layout<'_> {
    fn check(&self, node: Node) -> Outcome<()> {
        if (self.cancelled)() {
            Err(Problem::new(node, "cancelled", "街区生成已取消"))
        } else {
            Ok(())
        }
    }
    // The previous generator image must not become the next terrain input.
    // Live edits at previously owned coordinates remain visible to evaluate().
    fn base(&self, node: Node, p: Point) -> Option<BlockState> {
        self.reads.borrow_mut().entry(node).or_default().insert(p);
        self.prior
            .get(&p)
            .map(|o| o.base.clone())
            .or_else(|| tools::read(&self.editor.current, p))
    }
    fn staged(&self, node: Node, p: Point) -> Option<BlockState> {
        let base = self.base(node, p)?;
        Some(self.writes.get(&p).map_or(base, |(_, c)| c.after.clone()))
    }
    fn require(&self, node: Node, p: Point) -> Outcome<BlockState> {
        self.base(node, p).ok_or_else(|| {
            Problem::new(node, "missing_inputs", "读取位置未载入或含受保护的附加数据").at(p)
        })
    }
    fn emit(&mut self, node: Node, p: Point, owner: &str, state: BlockState) -> Outcome<()> {
        self.check(node)?;
        let base = self.require(node, p)?;
        let before = self.prior.get(&p).map_or(base, |o| o.generated.clone());
        let proposal = Proposal {
            at: p,
            owner: owner.to_owned(),
            before,
            after: state,
        };
        if let Some((n, c)) = self.writes.get(&p) {
            if *n == node && *c == proposal {
                return Ok(());
            }
            return Err(Problem::new(node, "owner_conflict", "两个构件占用了同一格").at(p));
        }
        if self.writes.len() >= 8192 {
            return Err(
                Problem::new(node, "search_budget_exceeded", "街区生成候选超过 8192 格").at(p),
            );
        }
        self.writes.insert(p, (node, proposal));
        Ok(())
    }
    fn place_air(&mut self, node: Node, p: Point, owner: &str, state: BlockState) -> Outcome<()> {
        if !self.require(node, p)?.is_air() {
            return Err(Problem::new(node, "manual_conflict", "构件将覆盖现有方块").at(p));
        }
        self.emit(node, p, owner, state)
    }
    fn finish(self) -> Vec<Fragment> {
        let mut reads = self.reads.into_inner();
        let mut groups: BTreeMap<Node, Vec<Proposal>> = BTreeMap::new();
        for (n, c) in self.writes.into_values() {
            groups.entry(n).or_default().push(c);
        }
        Node::ALL
            .into_iter()
            .map(|node| Fragment {
                node,
                reads: reads
                    .remove(&node)
                    .unwrap_or_default()
                    .into_iter()
                    .collect(),
                changes: groups.remove(&node).unwrap_or_default(),
            })
            .collect()
    }
}

fn crossing(layout: &mut Layout<'_>, s: &Settings) -> Outcome<graph::BridgePlan> {
    let width = s.road_width;
    if !matches!(width, 11 | 13) {
        return Err(Problem::new(
            RoadCorridor,
            "missing_inputs",
            "道路宽度仅支持 11 或 13 格",
        ));
    }
    let outer = Section {
        left: 2,
        right: 2,
        carriageway: width - 4,
    };
    let approach = if s.short_approach { 7 } else { 8 };
    let transition = Transition::fit(outer, 11, 7, 8, [approach, 8]).map_err(|_| {
        Problem::new(
            BridgeTransition,
            "infeasible_bridge_approach",
            "北侧引道不足，无法保留两侧步道并完成收窄",
        )
        .at([0, 68, -8])
    })?;
    let alignment = Alignment {
        sockets: [[0, 68, -8], [0, 68, 8]],
        ends: [[0, 68, -8 - i32::from(approach)], [0, 68, 16]],
    };
    let span = bridges::Span {
        center: [0, 68, 0],
        transform: Transform::identity(),
        width: 11,
        half_length: 8,
        water_y: 60,
        min_air: 7,
    };
    for p in [[-5, 69, -8], [5, 69, 8]] {
        if layout.require(BridgeTransition, p)?.id() != "minecraft:lantern" {
            return Err(Problem::new(
                BridgeTransition,
                "protected_conflict",
                "锁定灯具已变化，请检查原桥头",
            )
            .at(p));
        }
    }
    let plan = graph::approve_bridge(
        transition,
        alignment,
        span,
        Budget::new(8192, 2048),
        |p| {
            layout
                .base(BridgeTransition, p)
                .map(|state| match state.id() {
                    "minecraft:water" => bridges::Cell::Water,
                    "minecraft:air" => bridges::Cell::Air,
                    _ => bridges::Cell::Solid,
                })
        },
        |[x, y, z]| {
            (1..=2).all(|dy| {
                layout
                    .base(BridgeTransition, [x, y + dy, z])
                    .is_some_and(|s| s.is_air())
            })
        },
        layout.cancelled,
    )
    .map_err(|issue| {
        let mut e = Problem::new(
            BridgeTransition,
            issue.code,
            "桥下水面、净空或桥头步道不满足接驳要求",
        );
        e.at = issue.at;
        e
    })?;
    Ok(plan)
}

fn road(layout: &mut Layout<'_>, s: &Settings, plan: &graph::BridgePlan) -> Outcome<i32> {
    let east = if s.road_shift { 12 } else { 0 };
    let mut rows = plan.rows.clone();
    let outer = rows.last().expect("approved section").section;
    // Grade and horizontal drift come from the same rasterizer as the bridge.
    let straight = Transition::fit(outer, outer.width(), 7, 0, [0, 0])
        .map_err(|_| Problem::new(RoadCorridor, "missing_inputs", "外侧道路断面无效"))?;
    let continuation = Alignment {
        sockets: [[0, 68, 16], [east, 68, 28]],
        ends: [[0, 68, 16], [east, 68, 47]],
    }
    .sample(straight, 2048)
    .map_err(|_| {
        Problem::new(
            RoadCorridor,
            "infeasible_bridge_approach",
            "道路移动距离超出接驳长度",
        )
    })?;
    rows.extend(continuation.into_iter().filter(|row| row.center[2] >= 17));
    bridges::continuous_walks(&rows, |[x, y, z]| {
        (1..=2).all(|dy| {
            layout
                .base(RoadCorridor, [x, y + dy, z])
                .is_some_and(|s| s.is_air())
        })
    })
    .map_err(|_| {
        Problem::new(
            RoadCorridor,
            "infeasible_bridge_approach",
            "连续步道被阻挡，不能接入街区",
        )
    })?;
    for row in rows {
        let [center, y, z] = row.center;
        let half = row.section.width() as i32 / 2;
        for col in 0..row.section.width() {
            let x = center + col as i32 - half;
            let p = [x, y, z];
            let base = layout.require(RoadCorridor, p)?;
            if !matches!(
                base.id(),
                "minecraft:grass_block"
                    | "minecraft:smooth_sandstone"
                    | "minecraft:stone_bricks"
                    | "minecraft:gray_concrete"
            ) {
                return Err(Problem::new(
                    RoadCorridor,
                    "manual_conflict",
                    "现有路面与可替换铺装不符",
                )
                .at(p));
            }
            if z >= 17 {
                let sub = [x, y - 1, z];
                if layout.require(RoadCorridor, sub)?.id() != "minecraft:dirt" {
                    return Err(Problem::new(
                        RoadCorridor,
                        "manual_conflict",
                        "路床下存在非土层方块",
                    )
                    .at(sub));
                }
                layout.emit(RoadCorridor, sub, "riverbend:road-base", block("gravel"))?;
            }
            let is_walk = matches!(
                row.section.strip(col),
                Some(Strip::LeftWalk | Strip::RightWalk)
            );
            let node = if is_walk {
                if z <= 16 {
                    BridgeTransition
                } else {
                    RoadCorridor
                }
            } else {
                PavingStyle
            };
            let state = if is_walk {
                block("smooth_sandstone")
            } else {
                paving(s)
            };
            let owner = if z.abs() <= 8 {
                "riverbend:bridge"
            } else if z <= 16 {
                "riverbend:approach"
            } else {
                "riverbend:avenue"
            };
            layout.emit(node, p, owner, state)?;
        }
        if matches!(z, 19 | 25 | 31 | 37 | 43) {
            let x = center + half + 1;
            let owner = format!("riverbend:lamp:{z}");
            for dy in 1..=4 {
                let material = match dy {
                    1 => block("polished_blackstone"),
                    4 => properties("lantern", &[("hanging", "false")]),
                    _ => block("iron_bars"),
                };
                layout.place_air(RoadCorridor, [x, y + dy, z], &owner, material)?;
            }
        }
    }
    Ok(east)
}

fn ridge(layout: &mut Layout<'_>, moved: bool) -> Outcome<()> {
    use owf_world::terrain::layers::{Blend, Falloff, Stroke, height};
    let cx = if moved { -52 } else { -20 };
    let stroke = Stroke::new(
        [cx, 22],
        [cx, 24],
        3.8,
        1.0,
        Falloff::Smooth,
        Blend::Offset(4.0),
    )
    .map_err(|_| Problem::new(TerrainSnapshot, "missing_inputs", "地形笔触参数不合法"))?;
    for z in 18..=28 {
        for x in cx - 4..=cx + 4 {
            let top = height(68, [x, z], &[stroke])
                .map_err(|_| Problem::new(TerrainSnapshot, "missing_inputs", "山脊高度计算失败"))?
                .round() as i32;
            if top == 68 {
                continue;
            }
            let base = [x, 68, z];
            if layout.require(TerrainSnapshot, base)?.id() != "minecraft:grass_block" {
                return Err(Problem::new(
                    TerrainSnapshot,
                    "manual_conflict",
                    "山脊落点已不是原草地",
                )
                .at(base));
            }
            layout.emit(TerrainSnapshot, base, "riverbend:ridge", block("dirt"))?;
            for y in 69..=top {
                let material = if y == top {
                    properties("grass_block", &[("snowy", "false")])
                } else if y == 69 {
                    block("stone")
                } else {
                    block("dirt")
                };
                layout.place_air(TerrainSnapshot, [x, y, z], "riverbend:ridge", material)?;
            }
        }
    }
    Ok(())
}

fn vegetation(layout: &mut Layout<'_>, east: i32) -> Outcome<()> {
    // Object-based jitter is independent of page enumeration and paving.
    for (index, z) in [22, 32, 42].into_iter().enumerate() {
        let owner = format!("riverbend:tree:{index}");
        let seed = VegetationScatter.seed(1898, &owner);
        let x = east + 12 + (seed % 3) as i32;
        let p = [x, 68, z];
        if layout.require(VegetationScatter, p)?.id() != "minecraft:grass_block" {
            continue;
        }
        let trunk = 3 + ((seed >> 8) % 2) as i32;
        let mut tree = vec![];
        for dy in 1..=trunk {
            tree.push(([x, 68 + dy, z], properties("oak_log", &[("axis", "y")])));
        }
        for dy in -1i32..=2 {
            let radius = if dy == 2 { 1 } else { 2 };
            for dx in -radius..=radius {
                for dz in -radius..=radius {
                    if (dx == 0 && dz == 0 && dy <= 0) || dx * dx + dz * dz > radius * radius + 1 {
                        continue;
                    }
                    tree.push((
                        [x + dx, 68 + trunk + dy, z + dz],
                        properties(
                            "oak_leaves",
                            &[
                                ("distance", "1"),
                                ("persistent", "true"),
                                ("waterlogged", "false"),
                            ],
                        ),
                    ));
                }
            }
        }
        if tree.iter().any(|(p, _)| {
            !layout
                .staged(VegetationScatter, *p)
                .is_some_and(|s| s.is_air())
        }) {
            continue;
        }
        for (p, state) in tree {
            layout.emit(VegetationScatter, p, &owner, state)?
        }
    }
    Ok(())
}

pub(super) fn prepare(
    editor: &Editor,
    settings: &Settings,
    prior: &Ownership,
    cancelled: &dyn Fn() -> bool,
) -> Outcome<Prepared> {
    let mut layout = Layout {
        editor,
        prior,
        cancelled,
        reads: RefCell::new(BTreeMap::new()),
        writes: BTreeMap::new(),
    };
    layout.check(TerrainSnapshot)?;
    let bridge = crossing(&mut layout, settings)?;
    let widths = bridge
        .rows
        .iter()
        .filter(|r| r.center[2] >= 8)
        .map(|r| r.section.carriageway)
        .collect();
    let east = road(&mut layout, settings, &bridge)?;
    ridge(&mut layout, settings.ridge_shift)?;
    let (candidates, backtracks) = plots::generate(&mut layout, settings, east)?;
    vegetation(&mut layout, east)?;
    Ok(Prepared {
        fragments: layout.finish(),
        widths,
        backtracks,
        candidates,
    })
}

#[cfg(test)]
mod tests;
