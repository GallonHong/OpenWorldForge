//! Resolve the same bounded selection recipe as desktop edits, without granting
//! write access or treating an absent section as explicit air.
use crate::editing::{Brush, entity, tools::brush};
use owf_formats::{
    Volume,
    structure::{read_be_root, write_be_root},
};
use owf_world::{
    grid::split,
    selection_set::{Area, Mode, resolve},
    tools::{Box3i, Budget, ToolError},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
type Point = [i32; 3];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub(super) generation: u64,
    pub(super) bounds: [Point; 2],
    subtract: Vec<[Point; 2]>,
}
#[derive(Serialize)]
pub struct Extracted {
    min: Point,
    size: Point,
    palette: Vec<Brush>,
    cells: Vec<(usize, u16)>,
    holes: Vec<usize>,
    entities: Vec<(usize, String)>,
}

fn at_error(at: Point, reason: &str) -> String {
    format!("{reason}（{}, {}, {}）", at[0], at[1], at[2])
}

pub(super) fn extract(
    world: &Volume,
    req: Request,
    cancelled: impl Fn() -> bool,
) -> Result<Extracted, String> {
    let [min, max] = req.bounds;
    let bounds = Box3i::new(min, max).map_err(|_| "请按最小角和最大角填写范围")?;
    if bounds.volume() > 65_536 || max[1].abs_diff(min[1]) >= 512 || req.subtract.len() > 63 {
        return Err("单栋最多 65,536 格、高 512 格，最多扣除 63 个范围".into());
    }
    let mut recipe = vec![Area {
        bounds,
        mode: Mode::Replace,
        non_air_only: false,
    }];
    for [low, high] in req.subtract {
        if !bounds.contains(low) || !bounds.contains(high) {
            return Err("扣除范围须位于选区内".into());
        }
        recipe.push(Area {
            bounds: Box3i::new(low, high).map_err(|_| "扣除范围坐标倒置")?,
            mode: Mode::Subtract,
            non_air_only: false,
        });
    }
    let id = |at| world.grid.get(at).copied().unwrap_or(0);
    let selected = resolve(
        &recipe,
        Budget::new(262_144, 65_536),
        |at| {
            world
                .known_pages
                .contains(&split(at).0)
                .then(|| id(at) != 0)
        },
        &cancelled,
    )
    .map_err(|e| match e {
        ToolError::UnknownBlock { at } => at_error(
            at,
            "选区存在未载入或损坏的页，请移动窗口、缩小范围或扣除未知格",
        ),
        ToolError::Cancelled { .. } => super::CANCELLED.to_owned(),
        _ => "选区累计扫描超过 262,144 格".into(),
    })?;
    if selected.cells.is_empty() {
        return Err("扣除后选区为空".into());
    }
    let size = [0, 1, 2].map(|axis| max[axis] - min[axis] + 1);
    let mut result = Extracted {
        min,
        size,
        palette: vec![brush(&world.states[0])],
        cells: vec![],
        holes: vec![],
        entities: vec![],
    };
    let mut palette = BTreeMap::from([(0, 0)]);
    let mut entity_bytes = 0;
    for at in bounds.iter_canonical() {
        if cancelled() {
            return Err(super::CANCELLED.into());
        }
        let local = [0, 1, 2].map(|k| at[k] - min[k]);
        let [x, y, z] = local;
        let index = (x + size[0] * (z + size[2] * y)) as usize;
        if !selected.cells.contains(at) {
            result.holes.push(index);
            continue;
        }
        if let Some(reason) = world.extraction_losses.get(at) {
            return Err(at_error(at, reason));
        }
        let state_id = id(at);
        let state = &world.states[state_id as usize];
        let expected = entity::expected_java_entity_id(state.id());
        if world.entity_cells.contains(&at) || expected.is_some() {
            let Some(raw) = world.java_entities.get(&at) else {
                return Err(at_error(at, "缺少可无损迁移的方块实体，请扣除此格"));
            };
            if expected.is_none() {
                return Err(at_error(at, "未支持该实体外壳"));
            }
            if let Some(partner) = entity::java_double_chest_partner(state, at)
                && (!selected.cells.contains(partner)
                    || entity::java_double_chest_partner(
                        &world.states[id(partner) as usize],
                        partner,
                    ) != Some(at))
            {
                return Err(at_error(at, "双箱必须成对提取"));
            }
            let mut data = read_be_root(raw, entity::entity_limits())
                .map_err(|_| at_error(at, "实体 NBT 无效或超限"))?;
            match entity::validate_java_entity(state.id(), &data) {
                entity::EntityVerdict::Allow => {}
                entity::EntityVerdict::Unsupported(msg)
                | entity::EntityVerdict::SafetyBlocked(msg) => return Err(at_error(at, &msg)),
            }
            entity::rewrite_java_entity_pos(&mut data, local);
            let bytes = write_be_root(&data).map_err(|_| at_error(at, "实体写出失败"))?;
            entity_bytes += bytes.len();
            if bytes.len() > entity::MAX_ENTITY_BYTES
                || entity_bytes > entity::MAX_TOTAL_ENTITY_BYTES
            {
                return Err(at_error(at, "方块实体数据超限"));
            }
            result.entities.push((index, entity::b64_encode(&bytes)));
        }
        let slot = *palette.entry(state_id).or_insert_with(|| {
            let slot = result.palette.len() as u16;
            result.palette.push(brush(state));
            slot
        });
        result.cells.push((index, slot));
    }
    result.cells.sort_unstable();
    result.holes.sort_unstable();
    result.entities.sort_unstable();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_world::block::BlockState;

    #[test]
    fn bedrock_diagnostics_are_per_cell_and_single_layer_preserves_types() {
        let mut v = Volume::new("bedrock");
        let state = BlockState::new("minecraft:oak_stairs")
            .unwrap()
            .with_property("upside_down_bit", true)
            .unwrap()
            .with_property("weirdo_direction", 2)
            .unwrap();
        let id = v.register(state).unwrap();
        v.known_pages.insert([-1, 4, 32]);
        v.known_pages.insert([0, 4, 32]);
        v.put([-2, 65, 512], id).unwrap();
        v.extraction_losses.insert([-1, 65, 512], "附加层");
        v.entity_cells.insert([0, 65, 512]);
        let sample = |subtract| {
            extract(
                &v,
                Request {
                    generation: 2,
                    bounds: [[-2, 65, 512], [1, 65, 512]],
                    subtract,
                },
                || false,
            )
        };
        assert!(sample(vec![]).err().unwrap().contains("-1, 65, 512"));
        assert!(
            sample(vec![[[-1, 65, 512]; 2]])
                .err()
                .unwrap()
                .contains("0, 65, 512")
        );
        let value =
            serde_json::to_value(sample(vec![[[-1, 65, 512], [0, 65, 512]]]).unwrap()).unwrap();
        assert_eq!(value["cells"], serde_json::json!([[0, 1], [3, 0]]));
        assert_eq!(value["holes"], serde_json::json!([1, 2]));
        assert_eq!(
            value["palette"][1]["properties"],
            serde_json::json!({"upside_down_bit":true,"weirdo_direction":2})
        );
    }
}
