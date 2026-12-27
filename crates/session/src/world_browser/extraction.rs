//! Resolve the same bounded selection recipe as desktop edits, without granting
//! write access or treating an absent section as explicit air.
use crate::editing::entity::migration::{self, Mode};
use crate::editing::{Brush, entity, tools::brush};
use owf_formats::{
    Volume,
    structure::{read_be_root, write_be_root},
};
use owf_world::{
    grid::split,
    selection_set::{Area, Mode as SelectionMode, resolve},
    tools::{Box3i, Budget, Selection, ToolError},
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
    #[serde(default)]
    observe: bool,
    #[serde(default)]
    mode: Option<Mode>,
    #[serde(default)]
    geometry: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extracted {
    #[serde(skip_serializing_if = "Option::is_none")]
    native_proof: Option<u64>,
    min: Point,
    size: Point,
    palette: Vec<Brush>,
    cells: Vec<(usize, u16)>,
    holes: Vec<usize>,
    entities: Vec<(usize, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<Mode>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    restricted: Vec<(usize, &'static str)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    stripped: Vec<(usize, &'static str)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    entity_types: Vec<(usize, String)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    entity_versions: Vec<(usize, i32)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    entity_pairs: Vec<(usize, usize)>,
}

/// Diagnostic-only response. The sparse members do not describe a transferable
/// selection. A blocked slot belongs to neither the holes nor the observed cells.
#[derive(Serialize)]
pub struct Observation {
    #[serde(flatten)]
    data: Extracted,
    blocked: Vec<(usize, &'static str)>,
}

#[derive(Default)]
pub(super) struct Reply {
    pub(super) extraction: Option<Result<Extracted, String>>,
    pub(super) observation: Option<Result<Observation, String>>,
}

impl Request {
    pub(super) fn group_request(&self) -> bool {
        self.observe
            && self.geometry
            && matches!(self.mode, Some(Mode::Lossless))
            && self.subtract.is_empty()
    }

    pub(super) fn evaluate(
        self,
        world: &Volume,
        guard: Option<&'static str>,
        cancelled: impl Fn() -> bool,
    ) -> Reply {
        let observe = self.observe;
        let result = match guard {
            Some(reason) => Err(reason.to_owned()),
            None => collect(world, self, cancelled),
        };
        if observe {
            Reply {
                observation: Some(result),
                extraction: None,
            }
        } else {
            Reply {
                extraction: Some(result.and_then(|view| {
                    if !view.blocked.is_empty() {
                        return Err("含未观测格的选区不能提取".into());
                    }
                    Ok(view.data)
                })),
                observation: None,
            }
        }
    }
}

fn at_error(at: Point, reason: &str) -> String {
    format!("{reason}（{}, {}, {}）", at[0], at[1], at[2])
}

fn collect(
    world: &Volume,
    req: Request,
    cancelled: impl Fn() -> bool,
) -> Result<Observation, String> {
    let [min, max] = req.bounds;
    let bedrock = world.source == "bedrock";
    let mode = req.mode.unwrap_or_default();
    if req.geometry && req.mode.is_none() {
        return Err("几何识别必须明确指定迁移模式".into());
    }
    if !bedrock && mode != Mode::Lossless {
        return Err("建筑和训练副本仅用于基岩世界".into());
    }
    let bounds = Box3i::new(min, max).map_err(|_| "请按最小角和最大角填写范围")?;
    if bounds.volume() > 65_536 || max[1].abs_diff(min[1]) >= 512 || req.subtract.len() > 63 {
        return Err("单栋最多 65,536 格、高 512 格，最多扣除 63 个范围".into());
    }
    if (req.observe || req.geometry)
        && [0, 2].into_iter().any(|axis| {
            min[axis].abs_diff(max[axis]) >= 128
                || min[axis].unsigned_abs() > 30_000_000
                || max[axis].unsigned_abs() > 30_000_000
        })
    {
        return Err("观察选区坐标或大小越界".into());
    }
    let mut recipe = vec![Area {
        bounds,
        mode: SelectionMode::Replace,
        non_air_only: false,
    }];
    for [low, high] in req.subtract {
        if !bounds.contains(low) || !bounds.contains(high) {
            return Err("扣除范围须位于选区内".into());
        }
        recipe.push(Area {
            bounds: Box3i::new(low, high).map_err(|_| "扣除范围坐标倒置")?,
            mode: SelectionMode::Subtract,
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
        native_proof: None,
        min,
        size,
        palette: vec![brush(&world.states[0])],
        cells: vec![],
        holes: vec![],
        entities: vec![],
        mode: (bedrock || req.geometry).then_some(mode),
        restricted: vec![],
        stripped: vec![],
        entity_types: vec![],
        entity_versions: vec![],
        entity_pairs: vec![],
    };
    let mut palette = BTreeMap::from([(0, 0)]);
    let mut entity_bytes = 0;
    let mut blocked = BTreeMap::new();
    let mut pairs = Vec::new();
    let mut linked = BTreeMap::new();
    let mut restricted = BTreeMap::new();
    let index_at = |[x, y, z]: Point| {
        ((x - min[0]) + size[0] * ((z - min[2]) + size[2] * (y - min[1]))) as usize
    };
    for at in bounds.iter_canonical() {
        if cancelled() {
            return Err(super::CANCELLED.into());
        }
        let local = [0, 1, 2].map(|k| at[k] - min[k]);
        let index = index_at(at);
        if (req.observe || req.geometry) && !world.known_pages.contains(&split(at).0) {
            return Err(at_error(at, "观察范围包含未载入或损坏的页"));
        }
        if !selected.cells.contains(at) {
            result.holes.push(index);
            continue;
        }
        let state_id = id(at);
        let state = &world.states[state_id as usize];
        let payload = if bedrock {
            let raw = world.bedrock_entities.get(&at);
            if let Some(source) = raw
                && state_id != 0
            {
                if !source.kind.is_empty() {
                    result.entity_types.push((index, source.kind.clone()));
                }
                if let Some(version) = source.version {
                    result.entity_versions.push((index, version));
                }
            }
            if req.geometry
                && crate::block_eligibility::unsafe_snapshot_block(
                    state.id().trim_start_matches("minecraft:"),
                )
            {
                Err(Issue::Blocked("危险或特殊用途方块仅可查看"))
            } else if let Some(reason) = world.extraction_losses.get(at) {
                Err(Issue::Blocked(reason))
            } else if (world.entity_cells.contains(&at) && raw.is_none())
                || (raw.is_some() && migration::shell(state.id()).is_none())
            {
                Err(Issue::Blocked("缺少可无损迁移的方块实体"))
            } else {
                match migration::prepare(mode, state, at, raw.map(|s| s.raw.as_ref())) {
                    Err(reason) => Err(Issue::Blocked(reason)),
                    Ok(None) => Ok(None),
                    Ok(Some(record)) => {
                        if raw.is_none() {
                            result.entity_types.push((index, record.kind));
                        }
                        if let Some(reason) = record.stripped {
                            result.stripped.push((index, reason));
                        }
                        if let Some(peer) = record.partner {
                            linked.insert(index, (at, peer));
                        }
                        Ok(record.raw)
                    }
                }
            }
        } else {
            entity_data(
                world,
                &selected.cells,
                at,
                local,
                req.observe || req.geometry,
            )
        };
        match payload {
            Ok(Some(bytes)) => {
                entity_bytes += bytes.len();
                if bytes.len() > entity::MAX_ENTITY_BYTES
                    || entity_bytes > entity::MAX_TOTAL_ENTITY_BYTES
                {
                    return Err(at_error(at, "方块实体数据超限"));
                }
                result.entities.push((index, entity::b64_encode(&bytes)));
                if !bedrock
                    && (req.observe || req.geometry)
                    && let Some(partner) = entity::java_double_chest_partner(state, at)
                {
                    pairs.push((index, index_at(partner)));
                }
            }
            Ok(None) => {}
            Err(Issue::Blocked(reason)) if req.geometry && state_id != 0 => {
                restricted.insert(index, reason);
            }
            Err(Issue::Blocked(reason)) if req.observe => {
                blocked.insert(index, reason);
                continue;
            }
            Err(Issue::Blocked(reason)) => return Err(at_error(at, reason)),
            Err(Issue::Fatal(reason)) => return Err(at_error(at, &reason)),
        }
        let slot = *palette.entry(state_id).or_insert_with(|| {
            let slot = result.palette.len() as u16;
            result.palette.push(brush(state));
            slot
        });
        result.cells.push((index, slot));
    }
    for (&index, &(at, peer)) in &linked {
        if !selected.cells.contains(peer)
            || linked
                .get(&index_at(peer))
                .is_none_or(|&(_, back)| back != at)
            || world.states[id(at) as usize].id() != world.states[id(peer) as usize].id()
        {
            let reason = "床或双箱缺少有效的另一半";
            if req.geometry {
                restricted.insert(index, reason);
            } else if req.observe {
                blocked.insert(index, reason);
            } else {
                return Err(at_error(at, reason));
            }
        }
    }
    // A valid half must not escape when the other half cannot be observed.
    for (index, partner) in pairs {
        if blocked.contains_key(&partner) {
            blocked.insert(index, "双箱另一半不可迁移");
        } else if restricted.contains_key(&partner) {
            restricted.insert(index, "双箱另一半不可迁移");
        } else if req.geometry && index < partner {
            result.entity_pairs.push((index, partner));
        }
    }
    if !blocked.is_empty() {
        result
            .cells
            .retain(|(index, _)| !blocked.contains_key(index));
        result
            .entities
            .retain(|(index, _)| !blocked.contains_key(index));
        result
            .entity_types
            .retain(|(i, _)| !blocked.contains_key(i));
        result
            .entity_versions
            .retain(|(i, _)| !blocked.contains_key(i));
    }
    result.entities.retain(|(i, _)| !restricted.contains_key(i));
    result
        .stripped
        .retain(|(i, _)| !restricted.contains_key(i) && !blocked.contains_key(i));
    result.restricted = restricted.into_iter().collect();
    result.stripped.sort_unstable();
    result.entity_types.sort_unstable();
    result.entity_versions.sort_unstable();
    result.entity_pairs.sort_unstable();
    result.cells.sort_unstable();
    result.holes.sort_unstable();
    result.entities.sort_unstable();
    if bedrock && req.geometry && !req.observe {
        result.native_proof = Some(crate::editing::extraction::proof::issue(
            world,
            mode,
            [min, size],
            &result.cells,
            &result.restricted,
            &result.entities,
            &linked,
        )?);
    }
    Ok(Observation {
        data: result,
        blocked: blocked.into_iter().collect(),
    })
}

enum Issue {
    Blocked(&'static str),
    Fatal(String),
}

fn entity_data(
    world: &Volume,
    selected: &Selection,
    at: Point,
    local: Point,
    observe: bool,
) -> Result<Option<Vec<u8>>, Issue> {
    if let Some(reason) = crate::editing::tools::java_loss(world, at) {
        return Err(Issue::Blocked(reason));
    }
    let state_at = |p| &world.states[world.grid.get(p).copied().unwrap_or(0) as usize];
    let state = state_at(at);
    let expected = entity::expected_java_entity_id(state.id());
    if !world.entity_cells.contains(&at) && expected.is_none() {
        return Ok(None);
    }
    let Some(raw) = world.java_entities.get(&at) else {
        return Err(Issue::Blocked(if observe {
            "缺少可无损迁移的方块实体"
        } else {
            "缺少可无损迁移的方块实体，请扣除此格"
        }));
    };
    if expected.is_none() {
        return Err(Issue::Blocked("未支持该实体外壳"));
    }
    if let Some(partner) = entity::java_double_chest_partner(state, at)
        && (!selected.contains(partner)
            || entity::java_double_chest_partner(state_at(partner), partner) != Some(at))
    {
        return Err(Issue::Blocked("双箱必须成对提取"));
    }
    let mut data = read_be_root(raw, entity::entity_limits())
        .map_err(|_| Issue::Fatal("实体 NBT 无效或超限".into()))?;
    match entity::validate_java_entity(state.id(), &data) {
        entity::EntityVerdict::Allow => {}
        entity::EntityVerdict::Unsupported(_) if observe => {
            return Err(Issue::Blocked("未支持该 Java 方块实体"));
        }
        entity::EntityVerdict::SafetyBlocked(_) if observe => {
            return Err(Issue::Blocked("该方块实体受安全限制，禁止迁移"));
        }
        entity::EntityVerdict::Unsupported(msg) | entity::EntityVerdict::SafetyBlocked(msg) => {
            return Err(Issue::Fatal(msg));
        }
    }
    entity::rewrite_java_entity_pos(&mut data, local);
    write_be_root(&data)
        .map(Some)
        .map_err(|_| Issue::Fatal("实体写出失败".into()))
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
            Request {
                generation: 2,
                bounds: [[-2, 65, 512], [1, 65, 512]],
                subtract,
                observe: false,
                mode: None,
                geometry: false,
            }
            .evaluate(&v, None, || false)
            .extraction
            .unwrap()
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

    #[test]
    fn observation_blocks_both_halves_and_never_copies_one_half_or_dangerous_data() {
        use owf_formats::structure::{NbtRoot, NbtValue as N};
        let mut world = Volume::new("java");
        for x in [-1, 0] {
            world.known_pages.insert([x, 4, 0]);
            let state = BlockState::new("minecraft:chest")
                .unwrap()
                .with_property("type", if x == -1 { "left" } else { "right" })
                .unwrap()
                .with_property("facing", "north")
                .unwrap();
            let id = world.register(state).unwrap();
            world.put([x, 64, 0], id).unwrap();
            world.entity_cells.insert([x, 64, 0]);
        }
        let raw = |id: &str| {
            write_be_root(&NbtRoot {
                name: String::new(),
                entries: vec![
                    ("Id".into(), N::String(id.into())),
                    ("Data".into(), N::Compound(vec![])),
                ],
            })
            .unwrap()
            .into()
        };
        let observe = |v: &Volume| {
            Request {
                generation: 2,
                bounds: [[-1, 64, 0], [1, 64, 0]],
                subtract: vec![],
                observe: true,
                mode: None,
                geometry: false,
            }
            .evaluate(v, None, || false)
            .observation
            .unwrap()
        };
        let geometry = |v: &Volume, mode, geometry| {
            Request {
                generation: 2,
                bounds: [[-1, 64, 0], [1, 64, 0]],
                subtract: vec![],
                observe: false,
                mode,
                geometry,
            }
            .evaluate(v, None, || false)
            .extraction
            .unwrap()
        };
        world
            .java_entities
            .insert([-1, 64, 0], raw("minecraft:chest"));
        let partial = observe(&world).unwrap();
        assert_eq!(partial.blocked[0], (0, "双箱另一半不可迁移"));
        assert_eq!(partial.blocked[1].0, 1);
        assert!(partial.data.entities.is_empty() && partial.data.holes.is_empty());
        assert_eq!(partial.data.cells, [(2, 0)]);
        for (mode, enabled) in [
            (None, false),
            (None, true),
            (Some(Mode::Building), true),
            (Some(Mode::Training), true),
            (Some(Mode::Lossless), false),
        ] {
            assert!(geometry(&world, mode, enabled).is_err());
        }
        let report = geometry(&world, Some(Mode::Lossless), true).unwrap();
        assert_eq!(report.mode, Some(Mode::Lossless));
        assert_eq!(report.cells, [(0, 1), (1, 2), (2, 0)]);
        assert_eq!(report.restricted[0], (0, "双箱另一半不可迁移"));
        assert_eq!(report.restricted[1].0, 1);
        assert!(
            report.entities.is_empty() && report.holes.is_empty() && report.native_proof.is_none()
        );
        world
            .java_entities
            .insert([0, 64, 0], raw("minecraft:chest"));
        let complete = observe(&world).unwrap();
        assert!(complete.blocked.is_empty());
        assert_eq!(complete.data.entities.len(), 2);
        let clean = geometry(&world, Some(Mode::Lossless), true).unwrap();
        assert_eq!(clean.entities.len(), 2);
        assert_eq!(clean.entity_pairs, [(0, 1)]);
        assert!(clean.restricted.is_empty());
        world
            .java_entities
            .insert([-1, 64, 0], raw("minecraft:command_block"));
        let guarded = observe(&world).unwrap();
        assert_eq!(guarded.blocked.len(), 2);
        assert!(guarded.blocked[0].1.contains("安全限制"));
        assert!(guarded.data.entities.is_empty());
        let blocked = geometry(&world, Some(Mode::Lossless), true).unwrap();
        assert_eq!(blocked.restricted.len(), 2);
        assert!(blocked.entities.is_empty());
        world.java_entities.insert([-1, 64, 0], vec![10, 0].into());
        assert!(observe(&world).err().unwrap().contains("NBT 无效"));
        assert!(
            geometry(&world, Some(Mode::Lossless), true)
                .err()
                .unwrap()
                .contains("NBT 无效")
        );
        world.known_pages.remove(&[0, 4, 0]);
        assert!(
            geometry(&world, Some(Mode::Lossless), true)
                .err()
                .unwrap()
                .contains("未载入")
        );
    }

    #[test]
    fn observation_requires_valid_bounds_known_pages_and_a_live_request() {
        let mut world = Volume::new("bedrock");
        world.known_pages.insert([0, 0, 0]);
        world.entity_cells.insert([0, 0, 0]);
        let probe = |at, cancelled| {
            Request {
                generation: 1,
                bounds: [at, at],
                subtract: vec![],
                observe: true,
                mode: None,
                geometry: false,
            }
            .evaluate(&world, None, || cancelled)
            .observation
            .unwrap()
        };
        let only_blocked = probe([0, 0, 0], false).unwrap();
        assert!(only_blocked.data.cells.is_empty() && only_blocked.data.holes.is_empty());
        assert_eq!(only_blocked.blocked.len(), 1);
        assert!(probe([0, 0, 0], true).err().unwrap().contains("取消"));
        assert!(probe([16, 0, 0], false).err().unwrap().contains("未载入"));
        assert!(
            probe([i32::MAX, 0, 0], false)
                .err()
                .unwrap()
                .contains("越界")
        );
    }
}
