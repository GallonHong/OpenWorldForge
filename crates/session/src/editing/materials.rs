//! The shared snapshot defines states. The open source determines which of them
//! can be written without guessing a palette record or changing format versions.
use super::*;
use crate::block_eligibility::{self as catalog, Material, Verdict};
use owf_formats::structure::{BedrockStructure, CellValue, NbtValue};

pub const SNAPSHOT: &[u8] = include_bytes!("bridge_data.json");
pub type Slots = Vec<Option<Material>>;

pub(super) fn validate_slots(slots: &Slots) -> Result<()> {
    if !slots.is_empty() && slots.len() != 9 {
        return Err("工程快捷栏应包含九个槽位");
    }
    // Old or unknown versions remain visible, but can never authorize a write.
    for slot in slots.iter().flatten() {
        if slot.version.len() > 64
            || slot.platform.len() > 24
            || slot.target_format.len() > 24
            || slot.state().is_err()
        {
            return Err("工程快捷栏方块记录损坏");
        }
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Origin {
    version: Option<i32>,
    palette: BTreeMap<BlockState, bool>,
    guarded: Selection,
}
impl Origin {
    pub(super) fn from_window(world: &Volume) -> Self {
        let mut origin = Self::default();
        if world.source == "bedrock" {
            let mut versions = BTreeSet::new();
            for (&id, &version) in &world.bedrock_versions {
                if let Some(state) = world.states.get(id as usize) {
                    origin.palette.insert(state.clone(), version > 0);
                    versions.insert(version);
                }
            }
            origin.version = versions
                .first()
                .copied()
                .filter(|n| versions.len() == 1 && *n > 0);
        }
        origin
    }
    pub(super) fn from_bedrock(input: &BedrockStructure) -> Self {
        let mut index = Self::default();
        let mut versions = BTreeSet::new();
        for row in input.palette() {
            versions.insert(row.version());
            if let Some(st) = row.to_world_block_state() {
                index
                    .palette
                    .entry(st)
                    .and_modify(|unique| *unique = false)
                    .or_insert(true);
            }
        }
        index.version = versions
            .first()
            .copied()
            .flatten()
            .filter(|&n| versions.len() == 1 && n > 0);
        if let Some(NbtValue::Compound(data)) = input
            .structure_field("palette")
            .and_then(|p| p.field("default"))
            .and_then(|d| d.field("block_position_data"))
        {
            for (k, _) in data {
                if let Ok(i) = k.parse::<usize>()
                    && let Ok(at) = input.index_to_world(i)
                {
                    index.guarded.insert(at);
                }
            }
        }
        if input.layer_count() > 1 {
            for i in 0..input.volume() {
                if let Ok(at) = input.index_to_world(i)
                    && let Ok(c) = input.get_cell(at)
                    && (matches!(c.primary, CellValue::Unspecified)
                        || matches!(c.secondary, Some(CellValue::Palette(_))))
                {
                    index.guarded.insert(at);
                }
            }
        }
        index
    }
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub can_place: bool,
    pub can_export: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
}
impl Capability {
    fn new(v: Verdict) -> Self {
        Self {
            can_place: v.place,
            can_export: v.export,
            reason: v.reason,
        }
    }
    fn deny(message: &'static str) -> Self {
        Self {
            can_place: false,
            can_export: false,
            reason: Some(message),
        }
    }
    fn working_copy(reason: &'static str) -> Self {
        Self {
            can_place: true,
            can_export: false,
            reason: Some(reason),
        }
    }
    pub(super) fn require(&self) -> Result<()> {
        if self.can_place {
            Ok(())
        } else {
            Err(self.reason.unwrap_or("该方块不可放置"))
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub platform: &'static str,
    pub source_version: Option<i32>,
    pub entries: BTreeMap<String, Capability>,
}
impl Editor {
    pub(super) fn platform(&self) -> &'static str {
        if matches!(
            self.current.source,
            "bedrock" | project_origin::BEDROCK_SOURCE
        ) {
            "bedrock"
        } else {
            "java"
        }
    }
    fn check_material_read(&self, token: u64) -> Result<()> {
        if token != self.token || self.pending.is_some() {
            Err("工程已变化或仍有预览，请重新选材")
        } else {
            Ok(())
        }
    }
    pub fn material_catalog(&self, token: u64) -> Result<Catalog> {
        self.check_material_read(token)?;
        let platform = self.platform();
        let entries = catalog::catalog(platform)
            .into_iter()
            .map(|m| {
                let v = self.capability(&m);
                (m.id, v)
            })
            .collect();
        Ok(Catalog {
            platform,
            source_version: if self.current.source == project_origin::BEDROCK_SOURCE {
                Some(bridge::default_bedrock_version())
            } else if platform == "bedrock" {
                self.material_origin.version
            } else {
                (self.data_version > 0).then_some(self.data_version)
            },
            entries,
        })
    }
    pub fn material_probe(&self, token: u64, m: &Material) -> Result<Capability> {
        self.check_material_read(token)?;
        Ok(self.capability(m))
    }
    pub(super) fn capability(&self, m: &Material) -> Capability {
        if m.platform != self.platform() {
            return Capability::deny("选材平台与当前工程不一致");
        }
        let valid = catalog::evaluate(m);
        if !valid.place {
            return Capability::new(valid);
        }
        let Ok(state) = m.state() else {
            return Capability::deny("无法解析方块状态");
        };
        match self.current.source {
            "bedrock" => {
                if let Some(&unique) = self.material_origin.palette.get(&state) {
                    if !unique {
                        return Capability::deny("源调色板中此状态有多条记录，无法唯一定位");
                    }
                    return Capability::new(valid);
                }
                match self.material_origin.version {
                    Some(version) if version == bridge::default_bedrock_version() => {
                        Capability::new(valid)
                    }
                    Some(_) if plain_bedrock(&state) => Capability::new(valid),
                    _ => Capability::deny(
                        "源调色板版本与固定快照不匹配，限用原有状态或已验证基础方块",
                    ),
                }
            }
            "demo" | "java" => Capability::working_copy("当前场景可编辑和另存工程，未开启结构写出"),
            "schem" | "nbt" | "litematic" if self.data_version != 3465 => Capability::working_copy(
                "源数据版本与 Java 1.20.1 不同，仅确认工作副本可用，导出须另行回读",
            ),
            _ => Capability::new(valid),
        }
    }
    // Each secondary edit is visited once, not once per candidate cell.
    pub(super) fn guarded_materials(&self) -> Selection {
        let mut guarded = self.material_origin.guarded.clone();
        for eff in &self.effects[..self.history.cursor] {
            for &(at, wet) in &eff.secondary_water {
                if wet {
                    guarded.insert(at);
                } else if !self.material_origin.guarded.contains(at) {
                    guarded.remove(at);
                }
            }
        }
        for &at in &self.current.entity_cells {
            guarded.insert(at);
        }
        guarded
    }
    pub fn sample_material(&self, token: u64, at: [i32; 3]) -> Result<Material> {
        self.check_material_read(token)?;
        if at[1] < self.low || at[1] > self.high || self.guarded_materials().contains(at) {
            return Err("无法取样隐藏格、方块实体或附加层，原状态已保留");
        }
        let state = tools::read(&self.current, at).ok_or("取样格未载入")?;
        let m = Material::from_state(self.platform(), &state);
        self.capability(&m).require()?;
        Ok(m)
    }
    pub(super) fn authorize_brush(&self, brush: &Brush, material: Option<&Material>) -> Result<()> {
        let state = brush.state()?;
        if let Some(m) = material {
            self.capability(m).require()?;
            if m.state()? != state {
                return Err("选材与实际笔刷不一致");
            }
            return Ok(());
        }
        // Earlier project strokes may omit Java defaults. Validate every value
        // supplied and preserve the exact old representation for history replay.
        let native = catalog::evaluate_legacy(&state, self.platform());
        if native.place
            && (self.platform() == "java"
                || native.export
                    && self
                        .capability(&Material::from_state("bedrock", &state))
                        .can_place
                || self.material_origin.palette.get(&state) == Some(&true))
        {
            return Ok(());
        }
        // The sample has historically supported typed Bedrock directions for
        // transform diagnostics. They must still occur in a real Bedrock row.
        if self.current.source == "demo" && catalog::evaluate_legacy(&state, "bedrock").place {
            return Ok(());
        }
        if self.current.source == "bedrock"
            && self.material_origin.version != Some(bridge::default_bedrock_version())
            && matches!(
                state.name(),
                "oak_stairs"
                    | "light_blue_stained_glass"
                    | "glass"
                    | "cobblestone"
                    | "gold_block"
                    | "air"
            )
            && catalog::evaluate_legacy(&state, "java").place
        {
            return Ok(());
        }
        Err(native
            .reason
            .unwrap_or("工程版本未确认此方块，请从方块库重新选择"))
    }
    pub(super) fn guard_material_cells(&mut self, cells: &[[i32; 3]]) -> Result<()> {
        let guarded = self.guarded_materials();
        if let Some(&at) = cells.iter().find(|&&at| guarded.contains(at)) {
            self.instance_conflict = Some(at);
            return Err("目标含方块实体、附加层或未指定主层，整笔修改已拒绝");
        }
        Ok(())
    }
}
pub(super) fn plain_bedrock(state: &BlockState) -> bool {
    state.properties().is_empty()
        && matches!(
            state.id(),
            "minecraft:air" | "minecraft:cobblestone" | "minecraft:glass" | "minecraft:gold_block"
        )
}
