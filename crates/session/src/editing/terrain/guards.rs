use super::*;

pub(super) fn natural(id: &str) -> bool {
    is_natural_subsoil(id)
        || matches!(
            id,
            "minecraft:grass_block"
                | "minecraft:grass"
                | "minecraft:stone"
                | "minecraft:deepslate"
                | "minecraft:granite"
                | "minecraft:diorite"
                | "minecraft:andesite"
                | "minecraft:tuff"
                | "minecraft:calcite"
                | "minecraft:snow_block"
                | "minecraft:moss_block"
                | "minecraft:mycelium"
        )
}

fn conflict([x, y, z]: [i32; 3], reason: &str) -> TerrainPlanResult {
    TerrainPlanResult::Conflict(format!("X {x} Y {y} Z {z} · {reason}。整笔未应用"))
}

// Only inspect the changing span, the adjacent entrance envelope and the
// supporting strata. Never infer a natural surface from an imported roof.
impl Guards<'_> {
    pub(super) fn check_column(
        &self,
        base: &Volume,
        [x, z]: [i32; 2],
        old: i32,
        new: i32,
        original: &ColumnInfo,
    ) -> Option<TerrainPlanResult> {
        let floor = original.surface.ground();
        if self.streets.contains(&[x, z]) {
            return Some(conflict(
                [x, floor, z],
                "已建街道或店铺需要保留，请先调整山坡或改线",
            ));
        }
        let low = floor.min(old).min(new);
        let high = floor.max(old).max(new);
        if !natural(original.top_state.id()) {
            return Some(conflict(
                [x, floor, z],
                "疑似建筑、道路或非自然地表，请缩小笔刷并绕开地基",
            ));
        }
        let bottom = world_y_bounds(base)[0];
        for y in (low.saturating_sub(4).max(bottom)..=high.saturating_add(2)).rev() {
            let at = [x, y, z];
            if self.manual.contains(&at)
                || base.entity_cells.contains(&at)
                || base.extraction_losses.get(at).is_some()
            {
                return Some(conflict(at, "手改或实体格需要保留，请在外侧衔接挡土墙"));
            }
            if y <= high
                && self
                    .protected
                    .is_some_and(|[min, max]| (0..3).all(|a| (min[a]..=max[a]).contains(&at[a])))
            {
                return Some(conflict(at, "修改或支撑涉及保护区，请移开路径"));
            }
            if y <= floor {
                let Some(id) = tools::known(base, at) else {
                    return Some(conflict(at, "支撑层未载入，请补读该页"));
                };
                let kind = base.states[id as usize].id();
                // A newly created sparse plane has no imported underground.
                // Its deliberately empty support below the initial layer is
                // known, while carved holes and later manual edits stay guarded.
                if id == 0 && y < low && crate::project_origin::is_project(base) {
                    continue;
                }
                if id == 0 || is_water(kind) {
                    return Some(conflict(at, "地表下有空腔或水道，请保留洞顶和支撑"));
                }
                if !natural(kind) && !(kind == "minecraft:bedrock" && y < low) {
                    return Some(conflict(at, "检测到地下结构或地基，请绕开并保留挡土墙"));
                }
            } else if y <= high && self.streaming && tools::known(base, at).is_none() {
                return Some(conflict(at, "目标高度未载入，请先补读该页"));
            }
            if y >= low.saturating_sub(1) {
                for (dx, dz) in [(0, 1), (0, -1), (-1, 0), (1, 0)] {
                    let adjacent = [x.saturating_add(dx), y, z.saturating_add(dz)];
                    if self.manual.contains(&adjacent)
                        || base.grid.get(adjacent).is_some_and(|id| {
                            let name = base.states[*id as usize].name();
                            name.ends_with("_door")
                                || name.ends_with("_fence_gate")
                                || name.ends_with("_stairs")
                                || name == "dirt_path"
                        })
                    {
                        if self.streets.contains(&[adjacent[0], adjacent[2]]) {
                            return Some(TerrainPlanResult::StreetContact(
                                [adjacent[0], adjacent[2]],
                                format!("已建街道或店铺的入口受阻 {adjacent:?}，整笔未应用"),
                            ));
                        }
                        return Some(conflict(
                            adjacent,
                            "邻近入口或手改边界，请留出通道，改用每格升降不超过一格的台阶",
                        ));
                    }
                }
            }
        }
        None
    }
}
