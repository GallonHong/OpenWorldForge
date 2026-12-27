//! Session-local imported blueprint assets, cross-platform bridge placement, and diagnostics.
//!
//! Assets are immutable snapshots retaining raw source bytes and typed per-cell metadata.
//! Importing never replaces the active scene, history, protection box, camera, or dirty flag.
//! Committing a placement emits a standard [`Step::Patch`] so undo, redo, save, reopen,
//! and export remain independent of the imported asset cache.

use super::*;
use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellValue, NbtValue, StructureLimits,
};
use owf_world::tools::{ToolWarning, Transform};
use std::collections::BTreeSet;

pub const MAX_ASSETS: usize = 16;
pub const MAX_ASSET_BYTES: usize = 32 * 1024 * 1024;
const MAX_WARNINGS: usize = 16;
const MAX_ISSUES: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AssetMeta {
    pub id: u64,
    pub version: u32,
    pub name: String,
    pub format: String,
    pub platform: String,
    pub size: [i32; 3],
    pub source_offset: [i32; 3],
    pub block_count: usize,
    pub air_count: usize,
    pub entity_count: usize,
    pub warnings: Vec<String>,
    pub byte_cost: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PlacementIssue {
    pub reason: String,
    pub count: usize,
    pub sample_block: String,
    pub source_local: [i32; 3],
    pub target_world: [i32; 3],
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EntityPlacementPreview {
    pub source_local: [i32; 3],
    pub target_world: [i32; 3],
    pub summary: entity::EntitySummary,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PlacementStats {
    pub added: usize,
    pub replaced: usize,
    pub cleared: usize,
    pub skipped: usize,
    pub conflicts: usize,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub entity_migrated: usize,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub entity_protected: usize,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub entity_unsupported: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_conflict: Option<[i32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub issues: Vec<PlacementIssue>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entity_previews: Vec<EntityPlacementPreview>,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

pub(super) enum AssetData {
    Java {
        entries: Vec<([i32; 3], BlockState)>,
        entities: BTreeMap<[i32; 3], entity::EntityPayload>,
        data_version: i32,
        opaque_entities: BTreeSet<[i32; 3]>,
    },
    Bedrock(Vec<BedrockAssetCell>),
}

pub(super) struct BedrockAssetCell {
    pub offset: [i32; 3],
    pub entry: BedrockPaletteEntry,
    pub secondary: Option<BedrockPaletteEntry>,
    pub entity: Option<entity::EntityPayload>,
    pub entity_reason: Option<&'static str>,
}

fn classify_bedrock_pos_data(value: &NbtValue) -> Option<&'static str> {
    if value.field("block_entity_data").is_some() {
        return None;
    }
    Some("非方块实体附加数据（block_position_data），已保留源数据并跳过")
}

pub(super) struct AssetRecord {
    pub meta: AssetMeta,
    #[allow(dead_code)]
    pub raw: Vec<u8>,
    pub data: AssetData,
}

pub(super) fn platform_of(source: &str) -> &'static str {
    if matches!(source, "bedrock" | project_origin::BEDROCK_SOURCE) {
        "bedrock"
    } else {
        "java"
    }
}

fn push_warning(warnings: &mut Vec<String>, msg: String) {
    if warnings.len() < MAX_WARNINGS {
        warnings.push(msg);
    }
}

fn record_issue(
    issues: &mut Vec<PlacementIssue>,
    reason: String,
    sample_block: String,
    source_local: [i32; 3],
    target_world: [i32; 3],
) {
    if let Some(existing) = issues.iter_mut().find(|i| i.reason == reason) {
        existing.count += 1;
        return;
    }
    if issues.len() < MAX_ISSUES {
        issues.push(PlacementIssue {
            reason,
            count: 1,
            sample_block,
            source_local,
            target_world,
        });
    }
}

fn decode_java_asset(
    id: u64,
    name: String,
    input: Vec<u8>,
) -> std::result::Result<AssetRecord, &'static str> {
    let raw_len = input.len();
    let (maybe_vol, raw_source, data_version, world_entities) = schematic::unpack(input)?;
    let vol = maybe_vol.ok_or("Java 素材格式无效")?;
    let format = vol.source.to_owned();
    let size = [
        (vol.max[0] as i64 - vol.min[0] as i64 + 1) as i32,
        (vol.max[1] as i64 - vol.min[1] as i64 + 1) as i32,
        (vol.max[2] as i64 - vol.min[2] as i64 + 1) as i32,
    ];
    if size.iter().any(|&n| !(1..=512).contains(&n)) {
        return Err("素材尺寸超出 1 至 512 格");
    }
    let volume = size.iter().map(|&n| n as u128).product::<u128>();
    if volume > MAX_CELLS as u128 {
        return Err("单次放置素材体积超过 65,536 格，请缩小素材范围");
    }

    let mut entries = Vec::new();
    let mut entities = BTreeMap::new();
    let mut opaque_entities = BTreeSet::new();
    let mut block_count = 0usize;
    let mut air_count = 0usize;
    let mut entity_count = 0usize;
    let mut warnings = Vec::new();
    let mut byte_cost = raw_len;
    let mut first_entity = None;

    for ly in 0..size[1] {
        for lz in 0..size[2] {
            for lx in 0..size[0] {
                let local = [lx, ly, lz];
                let world_at = [vol.min[0] + lx, vol.min[1] + ly, vol.min[2] + lz];
                if vol.entity_cells.contains(&world_at) {
                    entity_count += 1;
                    if first_entity.is_none() {
                        first_entity = Some(local);
                    }
                    if let Some(payload) = world_entities.get(&world_at) {
                        byte_cost = byte_cost.saturating_add(payload.byte_len());
                        if byte_cost > MAX_ASSET_BYTES {
                            return Err("素材实体数据超过 32 MiB 内存上限");
                        }
                        entities.insert(local, payload.clone());
                    } else {
                        opaque_entities.insert(local);
                    }
                }
                let Some(&state_id) = vol.grid.get(world_at) else {
                    continue;
                };
                let state = vol.states[state_id as usize].clone();
                if state.is_air() {
                    air_count += 1;
                } else {
                    block_count += 1;
                }
                byte_cost =
                    byte_cost.saturating_add(48 + state.id().len() + state.properties().len() * 32);
                if byte_cost > MAX_ASSET_BYTES {
                    return Err("素材状态数据超过 32 MiB 内存上限");
                }
                entries.push((local, state));
            }
        }
    }

    if let Some([x, y, z]) = first_entity {
        let detail = if entities.is_empty() {
            "缺少实体负载，放置时将跳过或报告"
        } else {
            "放置时将按安全策略与平台兼容性校验迁移"
        };
        push_warning(
            &mut warnings,
            format!("素材包含 {entity_count} 个方块实体（首个位于局部 {x},{y},{z}），{detail}"),
        );
    }

    Ok(AssetRecord {
        meta: AssetMeta {
            id,
            version: 1,
            name,
            format,
            platform: String::from("java"),
            size,
            source_offset: vol.min,
            block_count,
            air_count,
            entity_count,
            warnings,
            byte_cost,
        },
        raw: raw_source,
        data: AssetData::Java {
            entries,
            entities,
            data_version,
            opaque_entities,
        },
    })
}

fn decode_bedrock_asset(
    id: u64,
    name: String,
    input: Vec<u8>,
) -> std::result::Result<AssetRecord, &'static str> {
    let s = BedrockStructure::from_bytes(&input, StructureLimits::default())
        .map_err(|_| "无法解析基岩版 .mcstructure 素材")?;
    let size = s.size();
    let origin = s.origin();
    let volume = s.volume();
    if volume > MAX_CELLS {
        return Err("单次放置素材体积超过 65,536 格，请缩小素材范围");
    }

    let mut entity_reasons: BTreeMap<usize, &'static str> = BTreeMap::new();
    let mut entity_payloads: BTreeMap<usize, entity::EntityPayload> = BTreeMap::new();
    if let Some(NbtValue::Compound(default_fields)) = s
        .structure_field("palette")
        .and_then(|p| p.field("default"))
        && let Some(NbtValue::Compound(pos_data)) = default_fields
            .iter()
            .find(|(k, _)| k == "block_position_data")
            .map(|(_, v)| v)
    {
        for (k, v) in pos_data {
            if let Ok(idx) = k.parse::<usize>() {
                if let Some(reason) = classify_bedrock_pos_data(v) {
                    entity_reasons.insert(idx, reason);
                } else if let Some(NbtValue::Compound(be_fields)) = v.field("block_entity_data") {
                    match entity::EntityPayload::from_bedrock_fields(be_fields.clone()) {
                        Ok(payload) => {
                            entity_payloads.insert(idx, payload);
                        }
                        Err(_) => {
                            entity_reasons
                                .insert(idx, "方块实体数据超限或无法解析，已保留源数据并拒绝");
                        }
                    }
                }
            }
        }
    }

    let mut cells = Vec::new();
    let mut block_count = 0usize;
    let mut air_count = 0usize;
    let mut entity_count = 0usize;
    let mut secondary_count = 0usize;
    let mut warnings = Vec::new();
    let mut byte_cost = input.len();
    let mut first_entity = None;
    let mut first_secondary = None;

    for idx in 0..volume {
        let Ok(world_at) = s.index_to_world(idx) else {
            continue;
        };
        let local = [
            world_at[0] - origin[0],
            world_at[1] - origin[1],
            world_at[2] - origin[2],
        ];
        let Ok(cell) = s.get_cell(world_at) else {
            continue;
        };
        let CellValue::Palette(pidx) = cell.primary else {
            // -1 unspecified slot: preserve hole.
            continue;
        };
        let Some(entry) = s.palette_entry(pidx) else {
            continue;
        };
        let secondary = match cell.secondary {
            Some(CellValue::Palette(si)) => s.palette_entry(si).cloned(),
            _ => None,
        };
        let entity_reason = entity_reasons.get(&idx).copied();
        let entity_payload = entity_payloads.get(&idx).cloned();
        if entity_reason.is_some() || entity_payload.is_some() {
            entity_count += 1;
            if first_entity.is_none() {
                first_entity = Some(local);
            }
        }
        if let Some(p) = &entity_payload {
            byte_cost = byte_cost.saturating_add(p.byte_len());
            if byte_cost > MAX_ASSET_BYTES {
                return Err("素材实体数据超过 32 MiB 内存上限");
            }
        }
        if secondary.is_some() {
            secondary_count += 1;
            if first_secondary.is_none() {
                first_secondary = Some(local);
            }
        }
        if entry.is_plain_air() {
            air_count += 1;
        } else {
            block_count += 1;
        }
        byte_cost = byte_cost.saturating_add(64 + entry.name().len());
        if byte_cost > MAX_ASSET_BYTES {
            return Err("素材状态数据超过 32 MiB 内存上限");
        }
        cells.push(BedrockAssetCell {
            offset: local,
            entry: entry.clone(),
            secondary,
            entity: entity_payload,
            entity_reason,
        });
    }

    if let Some([x, y, z]) = first_entity {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {entity_count} 个 block_position_data（首个位于局部 {x},{y},{z}），放置时将按安全策略与目标格式校验"
            ),
        );
    }
    if let Some([x, y, z]) = first_secondary {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {secondary_count} 个附加层格（首个位于局部 {x},{y},{z}），仅静水支持 waterlogged 转换"
            ),
        );
    }
    if s.structure_field("entities")
        .is_some_and(|v| matches!(v, NbtValue::List { items, .. } if !items.is_empty()))
    {
        push_warning(
            &mut warnings,
            String::from("素材包含普通实体，放置时不会复制实体"),
        );
    }

    Ok(AssetRecord {
        meta: AssetMeta {
            id,
            version: 1,
            name,
            format: String::from("mcstructure"),
            platform: String::from("bedrock"),
            size,
            source_offset: origin,
            block_count,
            air_count,
            entity_count,
            warnings,
            byte_cost,
        },
        raw: input,
        data: AssetData::Bedrock(cells),
    })
}

pub(super) fn transform_bedrock_entry(
    entry: &BedrockPaletteEntry,
    rotation: owf_world::tools::RotationY,
    mirror: owf_world::tools::Mirror,
) -> Option<BedrockPaletteEntry> {
    if rotation == owf_world::tools::RotationY::Deg0 && mirror == owf_world::tools::Mirror::None {
        return Some(entry.clone());
    }
    let version = entry.version()?;
    let states = entry.states()?.to_vec();
    let mut out = Vec::with_capacity(states.len());
    for (k, v) in states {
        let next_v = match (k.as_str(), &v) {
            ("weirdo_direction", NbtValue::Int(dir))
                if entry.name().ends_with("_stairs") && (0..=3).contains(dir) =>
            {
                // Native stairs use east/west/south/north. Their Java shape is
                // ambiguous in the pinned bridge, so preserve the native row.
                use owf_world::tools::{Mirror, RotationY};
                let mut d = match (mirror, *dir) {
                    (Mirror::X, 0 | 1) | (Mirror::Z, 2 | 3) => *dir ^ 1,
                    _ => *dir,
                };
                let turns = match rotation {
                    RotationY::Deg0 => 0,
                    RotationY::Deg90 => 1,
                    RotationY::Deg180 => 2,
                    RotationY::Deg270 => 3,
                };
                for _ in 0..turns {
                    d = [2, 3, 1, 0][d as usize];
                }
                NbtValue::Int(d)
            }
            ("facing_direction", NbtValue::Int(dir)) if (2..=5).contains(dir) => {
                // Bedrock facing_direction: 2=north, 3=south, 4=west, 5=east
                let mut d = *dir;
                d = match (mirror, d) {
                    (owf_world::tools::Mirror::X, 4) => 5,
                    (owf_world::tools::Mirror::X, 5) => 4,
                    (owf_world::tools::Mirror::Z, 2) => 3,
                    (owf_world::tools::Mirror::Z, 3) => 2,
                    _ => d,
                };
                let steps = match rotation {
                    owf_world::tools::RotationY::Deg0 => 0,
                    owf_world::tools::RotationY::Deg90 => 1,
                    owf_world::tools::RotationY::Deg180 => 2,
                    owf_world::tools::RotationY::Deg270 => 3,
                };
                for _ in 0..steps {
                    d = match d {
                        2 => 5,
                        5 => 3,
                        3 => 4,
                        4 => 2,
                        other => other,
                    };
                }
                NbtValue::Int(d)
            }
            ("ground_sign_direction", NbtValue::Int(rot)) if (0..=15).contains(rot) => {
                let mut r = *rot;
                r = match mirror {
                    owf_world::tools::Mirror::X => (16 - r) & 15,
                    owf_world::tools::Mirror::Z => (8 - r) & 15,
                    owf_world::tools::Mirror::None => r,
                };
                let delta = match rotation {
                    owf_world::tools::RotationY::Deg0 => 0,
                    owf_world::tools::RotationY::Deg90 => 4,
                    owf_world::tools::RotationY::Deg180 => 8,
                    owf_world::tools::RotationY::Deg270 => 12,
                };
                NbtValue::Int((r + delta) & 15)
            }
            _ => v,
        };
        out.push((k, next_v));
    }
    BedrockPaletteEntry::new(entry.name(), out, version).ok()
}

pub(super) fn target_bedrock_version(source_bytes: &[u8]) -> Option<i32> {
    if project_origin::is_source(source_bytes) {
        return project_origin::decode_source(source_bytes)
            .ok()
            .filter(|p| p.platform == "bedrock")
            .map(|_| bridge::default_bedrock_version());
    }
    let s = BedrockStructure::from_bytes(source_bytes, StructureLimits::default()).ok()?;
    let mut versions = BTreeSet::new();
    for entry in s.palette() {
        versions.insert(entry.version());
    }
    versions
        .first()
        .copied()
        .flatten()
        .filter(|&n| versions.len() == 1 && n > 0)
}

impl Editor {
    pub fn list_assets(&self) -> Vec<AssetMeta> {
        self.assets.values().map(|r| r.meta.clone()).collect()
    }

    /// Imports a blueprint file as an immutable in-session placement asset (cross-platform allowed).
    ///
    /// Never modifies the active world, history, protection box, pending preview, or token.
    pub fn import_asset(&mut self, token: u64, name: String, input: Vec<u8>) -> Result<AssetMeta> {
        if token != self.token {
            return Err("工作区已变化，请重试导入素材");
        }
        if name.trim().is_empty() || name.len() > 256 {
            return Err("素材文件名无效");
        }
        if self.assets.len() >= MAX_ASSETS {
            return Err("素材缓存已满（最多 16 个），请先移除旧素材");
        }
        if input.len() > MAX_ASSET_BYTES {
            return Err("素材文件超过 32 MiB 上限");
        }
        let id = self.next_asset_id;
        let record = if input.starts_with(b"OWS1") {
            decode_java_asset(id, name, input)?
        } else if input.first() == Some(&10) {
            decode_bedrock_asset(id, name, input)?
        } else {
            return Err("仅支持 .schem、.litematic、.nbt 或 .mcstructure 素材");
        };

        let used: usize = self.assets.values().map(|r| r.meta.byte_cost).sum();
        if used.saturating_add(record.meta.byte_cost) > MAX_ASSET_BYTES {
            return Err("素材缓存内存超过 32 MiB 上限，请先清理旧素材");
        }

        let meta = record.meta.clone();
        self.next_asset_id = self.next_asset_id.saturating_add(1);
        self.assets.insert(id, record);
        Ok(meta)
    }

    /// Removes one cached asset and discards any pending preview referencing it.
    pub fn remove_asset(&mut self, token: u64, asset_id: u64) -> Result<Preview> {
        if token != self.token {
            return Err("工作区已变化，请刷新后再试");
        }
        if self.assets.remove(&asset_id).is_none() {
            return Err("素材不存在");
        }
        if self
            .pending_asset
            .is_some_and(|(pending_id, _)| pending_id == asset_id)
        {
            self.pending = None;
            self.pending_asset = None;
            self.preview_effect = Effect::default();
            return self.run(
                token,
                Action::Slice {
                    low: self.low,
                    high: self.high,
                },
            );
        }
        self.refresh_status_only()
    }

    /// Clears all cached assets and discards any pending asset placement preview.
    pub fn clear_assets(&mut self, token: u64) -> Result<Preview> {
        if token != self.token {
            return Err("工作区已变化，请刷新后再试");
        }
        self.assets.clear();
        if self.pending_asset.is_some() {
            self.pending = None;
            self.pending_asset = None;
            self.preview_effect = Effect::default();
            return self.run(
                token,
                Action::Slice {
                    low: self.low,
                    high: self.high,
                },
            );
        }
        self.refresh_status_only()
    }

    fn refresh_status_only(&mut self) -> Result<Preview> {
        let mut result = voxels::render_cached(
            self.current.clone(),
            self.low,
            self.high,
            &self.cache,
            &PageSet::new(),
            true,
        )?;
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        self.token = token;
        result.edit = Some(Status {
            groups: groups::summaries(&self.history)?,
            active_group: self.active_group,
            world_project: self
                .stream
                .as_ref()
                .map(|d| d.status(&self.current, &self.effects[..self.history.cursor])),
            built: None,
            graph_settings: generation::settings(&self.history),
            project: self.project.clone(),
            hotbar: self.history.hotbar.clone(),
            road: road::report(&self.history, None),
            district: district::report(&self.history, None),
            clipboard: self.clipboard.as_ref().map(|c| c.size),
            clipboard_cells: self.clipboard.as_ref().map(Snapshot::len),
            destination: None,
            warning: None,
            terrain_conflict: None,
            placement: None,
            assets: self.list_assets(),
            instances: linked::summaries(&self.history),
            instance_preview: None,
            protected: self.history.protected,
            terrain: self
                .pending
                .as_ref()
                .and_then(Step::terrain_doc)
                .cloned()
                .unwrap_or_else(|| self.history.terrain.clone()),
            token,
            revision: self.history.revision,
            cursor: self.history.cursor,
            undo: self.history.cursor > 0,
            redo: self.history.cursor < self.history.steps.len(),
            pending: if self.pending.is_some() {
                self.preview_effect.changed
            } else {
                0
            },
            dirty: self.history.revision != self.saved,
        });
        Ok(result)
    }

    #[allow(clippy::too_many_arguments, clippy::type_complexity)]
    pub(super) fn plan_place(
        &self,
        asset_id: u64,
        asset_version: u32,
        target: [i32; 3],
        anchor: [i32; 3],
        orientation: tools::Orientation,
        empty: bool,
        allow_partial: bool,
        // Return all transformed cells for a linked upgrade, including unchanged ones.
        // Only the filtered three-way patch is ever applied by Editor::run.
        snapshot: bool,
    ) -> Result<(
        tools::Patch,
        Box3i,
        Vec<ToolWarning>,
        PlacementStats,
        (u64, u32),
    )> {
        let record = self
            .assets
            .get(&asset_id)
            .ok_or("素材已被移除，请重新导入或切换素材")?;
        if record.meta.version != asset_version {
            return Err("素材版本已过期，请重新生成预览");
        }
        let size = record.meta.size;
        for axis in 0..3 {
            if anchor[axis] < 0 || anchor[axis] >= size[axis] {
                return Err("锚点超出素材局部范围");
            }
        }
        let rotation = orientation.rotation_y()?;
        let mirror = orientation.mirror_axis()?;
        let include_air = orientation.include_air();
        let mut transform = Transform {
            rotation,
            mirror,
            offset: [0; 3],
        };
        let anchor_rot = transform
            .apply_relative(anchor)
            .map_err(|_| "目标坐标超出整数范围")?;
        transform.offset = anchor_rot.map(|v| -v);

        let c0 = transform
            .apply_to_world(target, [0, 0, 0])
            .map_err(|_| "目标坐标超出整数范围")?;
        let c1 = transform
            .apply_to_world(target, size.map(|n| n - 1))
            .map_err(|_| "目标坐标超出整数范围")?;
        let dest = Box3i::new(
            [c0[0].min(c1[0]), c0[1].min(c1[1]), c0[2].min(c1[2])],
            [c0[0].max(c1[0]), c0[1].max(c1[1]), c0[2].max(c1[2])],
        )
        .map_err(|_| "目标范围无效")?;
        if dest.min()[1] < self.low || dest.max()[1] > self.high {
            return Err("放置范围超出当前可见高度");
        }

        let scene_platform = platform_of(self.base.source);
        let target_ver = if scene_platform == "bedrock" {
            target_bedrock_version(&self.source)
        } else {
            None
        };
        let guard = self
            .history
            .protected
            .filter(|_| !snapshot)
            .and_then(|[a, b]| Box3i::new(a, b).ok());

        let mut stats = PlacementStats::default();
        let mut primary_writes: Vec<([i32; 3], BlockState, Option<BedrockPaletteEntry>)> =
            Vec::new();
        let mut secondary_writes: Vec<([i32; 3], bool)> = Vec::new();
        let mut entity_writes: Vec<([i32; 3], Option<entity::EntityPayload>)> = Vec::new();
        let mut safety_blocked = false;
        let mut warnings = Vec::new();

        // Helper closure: push a bounded plain-text read-only preview.
        let push_preview = |previews: &mut Vec<EntityPlacementPreview>,
                            local: [i32; 3],
                            dst: [i32; 3],
                            payload: &entity::EntityPayload| {
            if previews.len() < MAX_ISSUES
                && let Some(summary) = payload.summary()
            {
                previews.push(EntityPlacementPreview {
                    source_local: local,
                    target_world: dst,
                    summary,
                });
            }
        };

        // Check original secondary water layer state on Bedrock targets for secondary-only diffs.
        let orig_bedrock = if self.current.source == "bedrock" {
            BedrockStructure::from_bytes(&self.source, StructureLimits::default()).ok()
        } else {
            None
        };

        let mut current_water_map = BTreeMap::new();
        for eff in &self.effects[..self.history.cursor] {
            for (at, wet) in &eff.secondary_water {
                current_water_map.insert(*at, *wet);
            }
        }

        match (&record.data, scene_platform) {
            // Java -> Java (same format or compatible data_version cross-format, with entity migration)
            (
                AssetData::Java {
                    entries,
                    entities,
                    data_version,
                    opaque_entities,
                },
                "java",
            ) => {
                let same_format = record.meta.format == self.base.source;
                // An absent version in either Java format is not evidence
                // that the other format's entity schema is compatible.
                let compat_ver =
                    same_format || (*data_version > 0 && *data_version == self.data_version);
                // Pre-check double-chest pairs inside the asset.
                let mut entry_map: BTreeMap<[i32; 3], &BlockState> = BTreeMap::new();
                for (off, st) in entries {
                    entry_map.insert(*off, st);
                }
                let mut broken_pair_halves: BTreeMap<[i32; 3], String> = BTreeMap::new();
                for (off, st) in entries {
                    if let Some(partner_local) = entity::java_double_chest_partner(st, *off) {
                        let valid_partner = entry_map.get(&partner_local).is_some_and(|p_st| {
                            p_st.id() == st.id()
                                && entity::java_double_chest_partner(p_st, partner_local)
                                    == Some(*off)
                                && entities.contains_key(&partner_local)
                        });
                        if !valid_partner {
                            let msg = String::from("双箱半箱缺失、越界或配对不一致，拒绝整组迁移");
                            broken_pair_halves.insert(*off, msg.clone());
                            broken_pair_halves.insert(partner_local, msg);
                        }
                    }
                }
                for (offset, state) in entries {
                    let src_air = state.is_air();
                    if !include_air && src_air {
                        stats.skipped += 1;
                        continue;
                    }
                    let dst = transform
                        .apply_to_world(target, *offset)
                        .map_err(|_| "目标坐标超出整数范围")?;
                    if opaque_entities.contains(offset) && !entities.contains_key(offset) {
                        stats.entity_unsupported += 1;
                        record_issue(
                            &mut stats.issues,
                            String::from("源方块实体缺少负载数据，拒绝放置空外壳"),
                            state.id().to_owned(),
                            *offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    }
                    let maybe_ent = entities.get(offset);
                    if let Some(payload) = maybe_ent {
                        if !compat_ver {
                            stats.entity_unsupported += 1;
                            record_issue(
                                &mut stats.issues,
                                format!(
                                    "跨 Java 格式 DataVersion 缺失或不一致（源 {data_version} vs 目标 {}），拒绝迁移方块实体",
                                    self.data_version
                                ),
                                state.id().to_owned(),
                                *offset,
                                dst,
                            );
                            stats.skipped += 1;
                            continue;
                        }
                        if let Some(reason) = broken_pair_halves.get(offset) {
                            stats.entity_unsupported += 1;
                            record_issue(
                                &mut stats.issues,
                                reason.clone(),
                                state.id().to_owned(),
                                *offset,
                                dst,
                            );
                            stats.skipped += 1;
                            continue;
                        }
                        let mut root = payload.decode_java()?;
                        match entity::validate_java_entity(state.id(), &root) {
                            entity::EntityVerdict::Allow => {
                                if self.live_entities.contains_key(&dst)
                                    || self.current.entity_cells.contains(&dst)
                                {
                                    stats.entity_protected += 1;
                                    stats.conflicts += 1;
                                    if stats.first_conflict.is_none() {
                                        stats.first_conflict = Some(dst);
                                        stats.conflict_reason = Some(String::from(
                                            "目标位置已有方块实体或容器，拒绝静默覆盖",
                                        ));
                                    }
                                    continue;
                                }
                                entity::rewrite_java_entity_pos(&mut root, dst);
                                let next_payload = entity::EntityPayload::from_java_root(&root)?;
                                let (next_state, mut w) = owf_world::tools::transform_block_state(
                                    state, rotation, mirror, dst,
                                );
                                warnings.append(&mut w);
                                if guard.is_some_and(|g| g.contains(dst)) {
                                    stats.conflicts += 1;
                                    if stats.first_conflict.is_none() {
                                        stats.first_conflict = Some(dst);
                                        stats.conflict_reason =
                                            Some(String::from("位于锁定保护区内"));
                                    }
                                    continue;
                                }
                                let Some(old_id) = tools::known(&self.current, dst) else {
                                    stats.conflicts += 1;
                                    if stats.first_conflict.is_none() {
                                        stats.first_conflict = Some(dst);
                                        stats.conflict_reason =
                                            Some(String::from("未载入格或受保护的方块实体"));
                                    }
                                    continue;
                                };
                                let old_state = &self.current.states[old_id as usize];
                                if empty && !old_state.is_air() {
                                    stats.skipped += 1;
                                    continue;
                                }
                                if old_state.is_air() && !next_state.is_air() {
                                    stats.added += 1;
                                } else {
                                    stats.replaced += 1;
                                }
                                if *old_state != next_state {
                                    primary_writes.push((dst, next_state, None));
                                }
                                push_preview(
                                    &mut stats.entity_previews,
                                    *offset,
                                    dst,
                                    &next_payload,
                                );
                                entity_writes.push((dst, Some(next_payload)));
                                stats.entity_migrated += 1;
                                continue;
                            }
                            entity::EntityVerdict::SafetyBlocked(msg) => {
                                safety_blocked = true;
                                stats.entity_protected += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    state.id().to_owned(),
                                    *offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                            entity::EntityVerdict::Unsupported(msg) => {
                                stats.entity_unsupported += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    state.id().to_owned(),
                                    *offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                        }
                    }
                    let Some(old_id) = tools::known(&self.current, dst) else {
                        stats.conflicts += 1;
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason =
                                Some(String::from("未载入格或受保护的方块实体"));
                        }
                        continue;
                    };
                    let old_state = &self.current.states[old_id as usize];
                    if empty && !old_state.is_air() {
                        stats.skipped += 1;
                        continue;
                    }
                    let (next_state, mut w) =
                        owf_world::tools::transform_block_state(state, rotation, mirror, dst);
                    warnings.append(&mut w);
                    if !snapshot && *old_state == next_state {
                        stats.skipped += 1;
                        continue;
                    }
                    if guard.is_some_and(|g| g.contains(dst)) {
                        stats.conflicts += 1;
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason = Some(String::from("位于锁定保护区内"));
                        }
                        continue;
                    }
                    if old_state.is_air() && !next_state.is_air() {
                        stats.added += 1;
                    } else if !old_state.is_air() && next_state.is_air() {
                        stats.cleared += 1;
                    } else {
                        stats.replaced += 1;
                    }
                    primary_writes.push((dst, next_state, None));
                }
            }
            // Java -> Bedrock (transform in Java first, then bridge to typed Bedrock record + entity + secondary water)
            (
                AssetData::Java {
                    entries,
                    entities,
                    opaque_entities,
                    ..
                },
                "bedrock",
            ) => {
                for (offset, state) in entries {
                    let src_air = state.is_air();
                    if !include_air && src_air {
                        stats.skipped += 1;
                        continue;
                    }
                    let dst = transform
                        .apply_to_world(target, *offset)
                        .map_err(|_| "目标坐标超出整数范围")?;
                    if opaque_entities.contains(offset) && !entities.contains_key(offset) {
                        stats.entity_unsupported += 1;
                        record_issue(
                            &mut stats.issues,
                            String::from("源方块实体缺少负载数据，拒绝跨版放置空外壳"),
                            state.id().to_owned(),
                            *offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    }
                    let converted_entity = if let Some(payload) = entities.get(offset) {
                        let root = payload.decode_java()?;
                        match entity::validate_java_entity(state.id(), &root) {
                            entity::EntityVerdict::SafetyBlocked(msg) => {
                                safety_blocked = true;
                                stats.entity_protected += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    state.id().to_owned(),
                                    *offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                            entity::EntityVerdict::Unsupported(msg) => {
                                stats.entity_unsupported += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    state.id().to_owned(),
                                    *offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                            entity::EntityVerdict::Allow => {}
                        }
                        if matches!(
                            state.property("type"),
                            Some(owf_world::block::PropertyValue::String(t)) if t != "single"
                        ) {
                            stats.entity_unsupported += 1;
                            record_issue(
                                &mut stats.issues,
                                String::from("首批跨版暂不支持双箱转换，拒绝放置空壳"),
                                state.id().to_owned(),
                                *offset,
                                dst,
                            );
                            stats.skipped += 1;
                            continue;
                        }
                        match entity::convert_java_to_bedrock(&root, dst) {
                            Ok(fields) => Some(entity::EntityPayload::from_bedrock_fields(fields)?),
                            Err(msg) => {
                                stats.entity_unsupported += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    state.id().to_owned(),
                                    *offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                        }
                    } else {
                        None
                    };
                    let Some(old_id) = tools::known(&self.current, dst) else {
                        stats.conflicts += 1;
                        if converted_entity.is_some() {
                            stats.entity_protected += 1;
                        }
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason =
                                Some(String::from("未载入格或受保护的方块实体"));
                        }
                        continue;
                    };
                    let old_state = &self.current.states[old_id as usize];
                    if empty && !old_state.is_air() {
                        stats.skipped += 1;
                        continue;
                    }
                    let (transformed_java, mut w) =
                        owf_world::tools::transform_block_state(state, rotation, mirror, dst);
                    warnings.append(&mut w);
                    let mapped = match bridge::java_to_bedrock(&transformed_java, target_ver) {
                        Ok(m) => m,
                        Err(issue) => {
                            if converted_entity.is_some() {
                                stats.entity_unsupported += 1;
                            }
                            record_issue(
                                &mut stats.issues,
                                issue.reason().to_owned(),
                                transformed_java.id().to_owned(),
                                *offset,
                                dst,
                            );
                            stats.skipped += 1;
                            continue;
                        }
                    };
                    let Some(display_state) = mapped.entry.to_world_block_state() else {
                        record_issue(
                            &mut stats.issues,
                            String::from("基岩调色板属性无法在会话中表示"),
                            mapped.entry.name().to_owned(),
                            *offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    };
                    let old_wet = current_water_map.get(&dst).copied().unwrap_or_else(|| {
                        orig_bedrock
                            .as_ref()
                            .and_then(|bs| bs.get_cell(dst).ok())
                            .and_then(|c| c.secondary)
                            .and_then(|s| match s {
                                CellValue::Palette(i) => orig_bedrock
                                    .as_ref()
                                    .and_then(|bs| bs.palette_entry(i))
                                    .map(bridge::is_still_water),
                                CellValue::Unspecified => Some(false),
                            })
                            .unwrap_or(false)
                    });
                    let primary_diff = snapshot || *old_state != display_state;
                    let wet_diff = mapped.waterlogged != old_wet;
                    if !primary_diff && !wet_diff && converted_entity.is_none() {
                        stats.skipped += 1;
                        continue;
                    }
                    if guard.is_some_and(|g| g.contains(dst)) {
                        stats.conflicts += 1;
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason = Some(String::from("位于锁定保护区内"));
                        }
                        continue;
                    }
                    if primary_diff {
                        if old_state.is_air() && !display_state.is_air() {
                            stats.added += 1;
                        } else if !old_state.is_air() && display_state.is_air() {
                            stats.cleared += 1;
                        } else {
                            stats.replaced += 1;
                        }
                        primary_writes.push((dst, display_state, Some(mapped.entry)));
                    } else {
                        stats.replaced += 1;
                    }
                    if wet_diff {
                        secondary_writes.push((dst, mapped.waterlogged));
                    }
                    if let Some(be_payload) = converted_entity {
                        push_preview(&mut stats.entity_previews, *offset, dst, &be_payload);
                        entity_writes.push((dst, Some(be_payload)));
                        stats.entity_migrated += 1;
                    }
                }
            }
            // Bedrock -> Bedrock (pass through exact typed record + entity migration + double chest pairing + still water)
            (AssetData::Bedrock(cells), "bedrock") => {
                // Pre-index double chest pairs by local coordinate.
                let mut be_pair_map: BTreeMap<[i32; 3], [i32; 3]> = BTreeMap::new();
                let mut be_broken_pairs: BTreeMap<[i32; 3], String> = BTreeMap::new();
                let src_origin = record.meta.source_offset;
                for cell in cells {
                    if let Some(payload) = &cell.entity
                        && let Ok(fields) = payload.decode_bedrock()
                        && let Some(partner_world) = entity::bedrock_is_double_chest(&fields)
                    {
                        let partner_local = entity::relative_partner(partner_world, src_origin)?;
                        be_pair_map.insert(cell.offset, partner_local);
                    }
                }
                for (&local, &partner_local) in &be_pair_map {
                    if be_pair_map.get(&partner_local) != Some(&local) {
                        let msg = String::from("基岩双箱半箱缺失、越界或配对不一致，拒绝整组迁移");
                        be_broken_pairs.insert(local, msg.clone());
                        be_broken_pairs.insert(partner_local, msg);
                    }
                }
                for cell in cells {
                    let src_air = cell.entry.is_plain_air() && cell.secondary.is_none();
                    if !include_air && src_air {
                        stats.skipped += 1;
                        continue;
                    }
                    let dst = transform
                        .apply_to_world(target, cell.offset)
                        .map_err(|_| "目标坐标超出整数范围")?;
                    if let Some(reason) = cell.entity_reason {
                        stats.entity_unsupported += 1;
                        record_issue(
                            &mut stats.issues,
                            reason.to_owned(),
                            cell.entry.name().to_owned(),
                            cell.offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    }
                    let sec_non_water = cell
                        .secondary
                        .as_ref()
                        .is_some_and(|s| !bridge::is_still_water(s));
                    if sec_non_water {
                        record_issue(
                            &mut stats.issues,
                            String::from("源附加层不是静水，无法自动放置"),
                            cell.entry.name().to_owned(),
                            cell.offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    }
                    let migrated_entity = if let Some(payload) = &cell.entity {
                        if let Some(msg) = be_broken_pairs.get(&cell.offset) {
                            stats.entity_unsupported += 1;
                            record_issue(
                                &mut stats.issues,
                                msg.clone(),
                                cell.entry.name().to_owned(),
                                cell.offset,
                                dst,
                            );
                            stats.skipped += 1;
                            continue;
                        }
                        let mut fields = payload.decode_bedrock()?;
                        match entity::validate_bedrock_entity(&fields) {
                            entity::EntityVerdict::Allow => {
                                entity::rewrite_bedrock_entity_pos(&mut fields, dst);
                                if let Some(&partner_local) = be_pair_map.get(&cell.offset) {
                                    let new_partner = transform
                                        .apply_to_world(target, partner_local)
                                        .map_err(|_| "双箱配对目标坐标超出整数范围")?;
                                    entity::transform_bedrock_pair(
                                        &mut fields,
                                        new_partner,
                                        rotation,
                                        mirror,
                                    );
                                }
                                Some(entity::EntityPayload::from_bedrock_fields(fields)?)
                            }
                            entity::EntityVerdict::SafetyBlocked(msg) => {
                                safety_blocked = true;
                                stats.entity_protected += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    cell.entry.name().to_owned(),
                                    cell.offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                            entity::EntityVerdict::Unsupported(msg) => {
                                stats.entity_unsupported += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    cell.entry.name().to_owned(),
                                    cell.offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                        }
                    } else {
                        None
                    };
                    let src_wet = cell.secondary.as_ref().is_some_and(bridge::is_still_water);
                    let Some(old_id) = tools::known(&self.current, dst) else {
                        stats.conflicts += 1;
                        if migrated_entity.is_some() {
                            stats.entity_protected += 1;
                        }
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason =
                                Some(String::from("未载入格或受保护的方块实体"));
                        }
                        continue;
                    };
                    let old_state = &self.current.states[old_id as usize];
                    if empty && !old_state.is_air() {
                        stats.skipped += 1;
                        continue;
                    }
                    let Some(base_display) = cell.entry.to_world_block_state() else {
                        record_issue(
                            &mut stats.issues,
                            String::from("源基岩属性类型无法在会话中表示"),
                            cell.entry.name().to_owned(),
                            cell.offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    };
                    let (display_state, mut w) = owf_world::tools::transform_block_state(
                        &base_display,
                        rotation,
                        mirror,
                        dst,
                    );
                    warnings.append(&mut w);
                    let old_wet = current_water_map.get(&dst).copied().unwrap_or(false);
                    let primary_diff = snapshot || *old_state != display_state;
                    let wet_diff = src_wet != old_wet;
                    if !primary_diff && !wet_diff && migrated_entity.is_none() {
                        stats.skipped += 1;
                        continue;
                    }
                    if guard.is_some_and(|g| g.contains(dst)) {
                        stats.conflicts += 1;
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason = Some(String::from("位于锁定保护区内"));
                        }
                        continue;
                    }
                    if primary_diff {
                        if old_state.is_air() && !display_state.is_air() {
                            stats.added += 1;
                        } else if !old_state.is_air() && display_state.is_air() {
                            stats.cleared += 1;
                        } else {
                            stats.replaced += 1;
                        }
                        let kept_entry = transform_bedrock_entry(&cell.entry, rotation, mirror);
                        primary_writes.push((dst, display_state, kept_entry));
                    } else {
                        stats.replaced += 1;
                    }
                    if wet_diff {
                        secondary_writes.push((dst, src_wet));
                    }
                    if let Some(be_payload) = migrated_entity {
                        push_preview(&mut stats.entity_previews, cell.offset, dst, &be_payload);
                        entity_writes.push((dst, Some(be_payload)));
                        stats.entity_migrated += 1;
                    }
                }
            }
            // Bedrock -> Java (verify reverse uniqueness + first-batch entities + waterlogged + transform in Java)
            (AssetData::Bedrock(cells), "java") => {
                for cell in cells {
                    let src_air = cell.entry.is_plain_air() && cell.secondary.is_none();
                    if !include_air && src_air {
                        stats.skipped += 1;
                        continue;
                    }
                    let dst = transform
                        .apply_to_world(target, cell.offset)
                        .map_err(|_| "目标坐标超出整数范围")?;
                    if let Some(reason) = cell.entity_reason {
                        stats.entity_unsupported += 1;
                        record_issue(
                            &mut stats.issues,
                            reason.to_owned(),
                            cell.entry.name().to_owned(),
                            cell.offset,
                            dst,
                        );
                        stats.skipped += 1;
                        continue;
                    }
                    let converted_entity = if let Some(payload) = &cell.entity {
                        let fields = payload.decode_bedrock()?;
                        match entity::validate_bedrock_entity(&fields) {
                            entity::EntityVerdict::SafetyBlocked(msg) => {
                                safety_blocked = true;
                                stats.entity_protected += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    cell.entry.name().to_owned(),
                                    cell.offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                            entity::EntityVerdict::Unsupported(msg) => {
                                stats.entity_unsupported += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    cell.entry.name().to_owned(),
                                    cell.offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                            entity::EntityVerdict::Allow => {}
                        }
                        match entity::convert_bedrock_to_java(&fields, dst) {
                            Ok(root) => Some(entity::EntityPayload::from_java_root(&root)?),
                            Err(msg) => {
                                stats.entity_unsupported += 1;
                                record_issue(
                                    &mut stats.issues,
                                    msg,
                                    cell.entry.name().to_owned(),
                                    cell.offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                        }
                    } else {
                        None
                    };
                    let src_wet = cell.secondary.as_ref().is_some_and(bridge::is_still_water);
                    let non_water = cell
                        .secondary
                        .as_ref()
                        .is_some_and(|s| !bridge::is_still_water(s));
                    let java_state = match bridge::bedrock_to_java(&cell.entry, src_wet, non_water)
                    {
                        Ok(st) => st,
                        Err(issue) => {
                            // Disambiguate single chest shells using the verified block entity.
                            let single_chest = if converted_entity.is_some()
                                && matches!(
                                    cell.entry.name(),
                                    "minecraft:chest" | "minecraft:trapped_chest"
                                )
                                && !non_water
                            {
                                let facing = cell
                                    .entry
                                    .states()
                                    .and_then(|s| s.iter().find(|(k, _)| k == "facing_direction"))
                                    .and_then(|(_, v)| match v {
                                        NbtValue::Int(2) => Some("north"),
                                        NbtValue::Int(3) => Some("south"),
                                        NbtValue::Int(4) => Some("west"),
                                        NbtValue::Int(5) => Some("east"),
                                        _ => None,
                                    });
                                facing.and_then(|f| {
                                    let cand = BlockState::with_properties(
                                        cell.entry.name(),
                                        [
                                            ("facing".to_owned(), PropertyValue::String(f.into())),
                                            (
                                                "type".to_owned(),
                                                PropertyValue::String("single".into()),
                                            ),
                                            (
                                                "waterlogged".to_owned(),
                                                PropertyValue::String(
                                                    if src_wet { "true" } else { "false" }.into(),
                                                ),
                                            ),
                                        ],
                                    )
                                    .ok()?;
                                    let back = bridge::java_to_bedrock(&cand, cell.entry.version())
                                        .ok()?;
                                    (back.entry.name() == cell.entry.name()
                                        && back.waterlogged == src_wet)
                                        .then_some(cand)
                                })
                            } else {
                                None
                            };
                            if let Some(resolved) = single_chest {
                                resolved
                            } else {
                                if converted_entity.is_some() {
                                    stats.entity_unsupported += 1;
                                }
                                record_issue(
                                    &mut stats.issues,
                                    issue.reason().to_owned(),
                                    cell.entry.name().to_owned(),
                                    cell.offset,
                                    dst,
                                );
                                stats.skipped += 1;
                                continue;
                            }
                        }
                    };
                    let Some(old_id) = tools::known(&self.current, dst) else {
                        stats.conflicts += 1;
                        if converted_entity.is_some() {
                            stats.entity_protected += 1;
                        }
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason =
                                Some(String::from("未载入格或受保护的方块实体"));
                        }
                        continue;
                    };
                    let old_state = &self.current.states[old_id as usize];
                    if empty && !old_state.is_air() {
                        stats.skipped += 1;
                        continue;
                    }
                    let (next_state, mut w) =
                        owf_world::tools::transform_block_state(&java_state, rotation, mirror, dst);
                    warnings.append(&mut w);
                    if *old_state == next_state && converted_entity.is_none() {
                        stats.skipped += 1;
                        continue;
                    }
                    if guard.is_some_and(|g| g.contains(dst)) {
                        stats.conflicts += 1;
                        if stats.first_conflict.is_none() {
                            stats.first_conflict = Some(dst);
                            stats.conflict_reason = Some(String::from("位于锁定保护区内"));
                        }
                        continue;
                    }
                    if old_state.is_air() && !next_state.is_air() {
                        stats.added += 1;
                    } else if !old_state.is_air() && next_state.is_air() {
                        stats.cleared += 1;
                    } else {
                        stats.replaced += 1;
                    }
                    if *old_state != next_state {
                        primary_writes.push((dst, next_state, None));
                    }
                    if let Some(j_payload) = converted_entity {
                        push_preview(&mut stats.entity_previews, cell.offset, dst, &j_payload);
                        entity_writes.push((dst, Some(j_payload)));
                        stats.entity_migrated += 1;
                    }
                }
            }
            _ => return Err("不支持的素材或目标平台组合"),
        }

        if stats.conflicts > 0 {
            return Err("放置冲突：包含保护区、方块实体或未载入格，整笔已拒绝");
        }
        if safety_blocked {
            return Err(
                "安全拒绝：素材包含命令方块、结构方块、战利品或危险交互事件，严禁复制或通过部分模式跳过",
            );
        }
        if !allow_partial && !stats.issues.is_empty() {
            return Err(
                "严格模式拒绝：素材包含无法无损转换或有歧义的方块/实体，可勾选“仅放置可靠部分”后重试",
            );
        }
        if primary_writes.is_empty() && secondary_writes.is_empty() && entity_writes.is_empty() {
            return Err("没有匹配的放置变化，请检查目标坐标、空气选项或覆盖设置");
        }
        let patch = tools::Patch::from_bridge_with_entities(
            primary_writes,
            secondary_writes,
            entity_writes,
        )?;
        Ok((patch, dest, warnings, stats, (asset_id, asset_version)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_formats::structure::{NbtRoot, write_le_root};
    use serde_json::json;

    fn demo() -> Editor {
        Editor::open(vec![0], i32::MIN, i32::MAX).unwrap().0
    }

    fn java_asset_frame(
        format: &str,
        size: [usize; 3],
        offset: [i32; 3],
        palette: serde_json::Value,
        cells: &[u16],
        entities: &[usize],
    ) -> Vec<u8> {
        let meta = serde_json::to_vec(&json!({
            "format": format,
            "size": size,
            "offset": offset,
            "palette": palette,
            "entities": entities,
        }))
        .unwrap();
        let mut data = b"OWS1".to_vec();
        data.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        data.extend(meta);
        for id in cells {
            data.extend_from_slice(&id.to_le_bytes());
        }
        match format {
            "nbt" => {
                data.extend_from_slice(b"OWJ1N");
                data.extend_from_slice(&[31, 139, 8, 0]);
            }
            "litematic" => {
                data.extend_from_slice(b"OWJ1L");
                data.extend_from_slice(&[31, 139, 8, 0]);
            }
            _ => {
                data.extend_from_slice(&[31, 139, 8, 0]);
            }
        }
        data
    }

    fn bedrock_sample(
        origin: [i32; 3],
        size: [i32; 3],
        primary: Vec<i32>,
        secondary: Option<Vec<i32>>,
    ) -> Vec<u8> {
        let entry = |name: &str| {
            NbtValue::Compound(vec![
                (String::from("name"), NbtValue::String(name.to_owned())),
                (String::from("states"), NbtValue::Compound(Vec::new())),
                (String::from("version"), NbtValue::Int(18090528)),
            ])
        };
        let mut layers = vec![NbtValue::List {
            elem_type: 3,
            items: primary.into_iter().map(NbtValue::Int).collect(),
        }];
        if let Some(sec) = secondary {
            layers.push(NbtValue::List {
                elem_type: 3,
                items: sec.into_iter().map(NbtValue::Int).collect(),
            });
        }
        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                (String::from("format_version"), NbtValue::Int(1)),
                (
                    String::from("size"),
                    NbtValue::List {
                        elem_type: 3,
                        items: size.into_iter().map(NbtValue::Int).collect(),
                    },
                ),
                (
                    String::from("structure_world_origin"),
                    NbtValue::List {
                        elem_type: 3,
                        items: origin.into_iter().map(NbtValue::Int).collect(),
                    },
                ),
                (
                    String::from("structure"),
                    NbtValue::Compound(vec![
                        (
                            String::from("block_indices"),
                            NbtValue::List {
                                elem_type: 9,
                                items: layers,
                            },
                        ),
                        (
                            String::from("entities"),
                            NbtValue::List {
                                elem_type: 10,
                                items: Vec::new(),
                            },
                        ),
                        (
                            String::from("palette"),
                            NbtValue::Compound(vec![(
                                String::from("default"),
                                NbtValue::Compound(vec![(
                                    String::from("block_palette"),
                                    NbtValue::List {
                                        elem_type: 10,
                                        items: vec![
                                            entry("minecraft:air"),
                                            entry("minecraft:stone"),
                                            entry("minecraft:water"),
                                        ],
                                    },
                                )]),
                            )]),
                        ),
                    ]),
                ),
            ],
        })
        .unwrap()
    }

    #[test]
    fn java_to_bedrock_round_trip_with_waterlogged_and_partial_skip() {
        let target_raw = bedrock_sample([-2, 5, 0], [4, 2, 2], vec![0; 16], Some(vec![-1; 16]));
        let (mut be, _) = Editor::open(target_raw, i32::MIN, i32::MAX).unwrap();

        let java_frame = java_asset_frame(
            "schem",
            [3, 1, 1],
            [-1, 2, 0],
            json!([
                {"id": "minecraft:air"},
                {"id": "minecraft:oak_stairs", "properties": {"facing": "north", "half": "top", "shape": "straight", "waterlogged": "true"}},
                {"id": "minecraft:oak_slab", "properties": {"type": "top", "waterlogged": "false"}},
                {"id": "create:copycat_panel", "properties": {"facing": "east"}}
            ]),
            &[1, 2, 3],
            &[],
        );
        let meta = be
            .import_asset(be.token, "mixed.schem".into(), java_frame)
            .unwrap();
        assert_eq!(meta.platform, "java");

        // Strict mode must reject due to mod block create:copycat_panel.
        assert!(
            be.run(
                be.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [-2, 5, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .is_err()
        );

        // Partial mode places stairs (waterlogged) + slab and skips mod block.
        let p = be
            .run(
                be.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [-2, 5, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: true,
                    },
                },
            )
            .unwrap();
        let stats = p.edit.unwrap().placement.unwrap();
        assert_eq!(stats.added, 2);
        assert_eq!(stats.issues.len(), 1);
        assert!(stats.issues[0].reason.contains("create:copycat_panel"));

        be.run(be.token, Action::Commit).unwrap();
        be.remove_asset(be.token, meta.id).unwrap();
        let saved = be.export(be.token).unwrap();
        let (reopened, _) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
        let (exported, changed) = reopened.export_structure(reopened.token).unwrap();
        assert!(changed >= 2);

        let verify = BedrockStructure::from_bytes(&exported, StructureLimits::default()).unwrap();
        let stair_cell = verify.get_cell([-2, 5, 0]).unwrap();
        let CellValue::Palette(si) = stair_cell.primary else {
            panic!("expected palette entry");
        };
        let stair_entry = verify.palette_entry(si).unwrap();
        assert_eq!(stair_entry.name(), "minecraft:oak_stairs");
        assert!(matches!(
            stair_entry
                .states()
                .unwrap()
                .iter()
                .find(|(k, _)| k == "upside_down_bit")
                .map(|(_, v)| v),
            Some(NbtValue::Byte(1))
        ));
        let Some(CellValue::Palette(wi)) = stair_cell.secondary else {
            panic!("expected waterlogged secondary layer");
        };
        assert!(bridge::is_still_water(verify.palette_entry(wi).unwrap()));
        // Skipped mod cell kept untouched as air.
        let skipped = verify.get_cell([0, 5, 0]).unwrap();
        assert_eq!(skipped.primary, CellValue::Palette(0));
    }

    #[test]
    fn bedrock_to_java_and_same_platform_import_preserve_state() {
        let mut e = demo();
        let stone_rec =
            bridge::java_to_bedrock(&BlockState::new("minecraft:stone").unwrap(), Some(18090528))
                .unwrap()
                .entry;
        let bed = write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                (String::from("format_version"), NbtValue::Int(1)),
                (
                    String::from("size"),
                    NbtValue::List {
                        elem_type: 3,
                        items: vec![NbtValue::Int(2), NbtValue::Int(1), NbtValue::Int(1)],
                    },
                ),
                (
                    String::from("structure_world_origin"),
                    NbtValue::List {
                        elem_type: 3,
                        items: vec![NbtValue::Int(0), NbtValue::Int(0), NbtValue::Int(0)],
                    },
                ),
                (
                    String::from("structure"),
                    NbtValue::Compound(vec![
                        (
                            String::from("block_indices"),
                            NbtValue::List {
                                elem_type: 9,
                                items: vec![NbtValue::List {
                                    elem_type: 3,
                                    items: vec![NbtValue::Int(1), NbtValue::Int(0)],
                                }],
                            },
                        ),
                        (
                            String::from("entities"),
                            NbtValue::List {
                                elem_type: 10,
                                items: Vec::new(),
                            },
                        ),
                        (
                            String::from("palette"),
                            NbtValue::Compound(vec![(
                                String::from("default"),
                                NbtValue::Compound(vec![(
                                    String::from("block_palette"),
                                    NbtValue::List {
                                        elem_type: 10,
                                        items: vec![
                                            NbtValue::Compound(vec![
                                                (
                                                    String::from("name"),
                                                    NbtValue::String(String::from("minecraft:air")),
                                                ),
                                                (
                                                    String::from("states"),
                                                    NbtValue::Compound(Vec::new()),
                                                ),
                                                (String::from("version"), NbtValue::Int(18090528)),
                                            ]),
                                            NbtValue::Compound(stone_rec.raw_fields().to_vec()),
                                        ],
                                    },
                                )]),
                            )]),
                        ),
                    ]),
                ),
            ],
        })
        .unwrap();
        let meta = e
            .import_asset(e.token, "stone.mcstructure".into(), bed)
            .unwrap();
        assert_eq!(meta.platform, "bedrock");
        let p = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [0, 80, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .unwrap();
        assert_eq!(p.edit.unwrap().placement.unwrap().added, 1);
        e.run(e.token, Action::Commit).unwrap();
        e.remove_asset(e.token, meta.id).unwrap();
        let saved = e.export(e.token).unwrap();
        let (mut reopened, view) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
        assert!(view.edit.unwrap().undo);
        reopened.run(reopened.token, Action::Undo).unwrap();
        reopened.run(reopened.token, Action::Redo).unwrap();
    }

    #[test]
    fn classifies_bedrock_block_position_data_safely() {
        let make = |fields: Vec<(&str, NbtValue)>| {
            fields
                .into_iter()
                .map(|(k, v)| (k.to_owned(), v))
                .collect::<Vec<_>>()
        };
        assert!(matches!(
            entity::validate_bedrock_entity(&make(vec![(
                "id",
                NbtValue::String(String::from("CommandBlock"))
            )])),
            entity::EntityVerdict::SafetyBlocked(msg) if msg.contains("CommandBlock")
        ));
        assert!(matches!(
            entity::validate_bedrock_entity(&make(vec![
                ("id", NbtValue::String(String::from("Chest"))),
                (
                    "LootTable",
                    NbtValue::String(String::from("loot_tables/chests/simple_dungeon.json"))
                ),
            ])),
            entity::EntityVerdict::SafetyBlocked(msg) if msg.contains("LootTable")
        ));
        assert_eq!(
            entity::validate_bedrock_entity(&make(vec![(
                "id",
                NbtValue::String(String::from("Chest"))
            )])),
            entity::EntityVerdict::Allow
        );
        assert_eq!(
            entity::validate_bedrock_entity(&make(vec![(
                "id",
                NbtValue::String(String::from("Sign"))
            )])),
            entity::EntityVerdict::Allow
        );
        assert!(matches!(
            entity::validate_bedrock_entity(&make(vec![
                ("id", NbtValue::String(String::from("Furnace"))),
                ("BurnTime", NbtValue::Short(10)),
            ])),
            entity::EntityVerdict::Unsupported(_)
        ));
        assert!(
            classify_bedrock_pos_data(&NbtValue::Compound(Vec::new()))
                .is_some_and(|s| s.contains("非方块实体"))
        );
    }

    fn build_bedrock_with_entities(
        size: [i32; 3],
        origin: [i32; 3],
        palette: Vec<BedrockPaletteEntry>,
        primary: Vec<i32>,
        pos_data: Vec<(String, NbtValue)>,
    ) -> Vec<u8> {
        let vol = (size[0] * size[1] * size[2]) as usize;
        let palette_items = palette
            .into_iter()
            .map(|e| NbtValue::Compound(e.raw_fields().to_vec()))
            .collect();
        let mut default_fields = vec![(
            String::from("block_palette"),
            NbtValue::List {
                elem_type: 10,
                items: palette_items,
            },
        )];
        if !pos_data.is_empty() {
            default_fields.push((
                String::from("block_position_data"),
                NbtValue::Compound(pos_data),
            ));
        }
        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                (String::from("format_version"), NbtValue::Int(1)),
                (
                    String::from("size"),
                    NbtValue::List {
                        elem_type: 3,
                        items: size.into_iter().map(NbtValue::Int).collect(),
                    },
                ),
                (
                    String::from("structure_world_origin"),
                    NbtValue::List {
                        elem_type: 3,
                        items: origin.into_iter().map(NbtValue::Int).collect(),
                    },
                ),
                (
                    String::from("structure"),
                    NbtValue::Compound(vec![
                        (
                            String::from("block_indices"),
                            NbtValue::List {
                                elem_type: 9,
                                items: vec![
                                    NbtValue::List {
                                        elem_type: 3,
                                        items: primary.into_iter().map(NbtValue::Int).collect(),
                                    },
                                    NbtValue::List {
                                        elem_type: 3,
                                        items: vec![NbtValue::Int(-1); vol],
                                    },
                                ],
                            },
                        ),
                        (
                            String::from("palette"),
                            NbtValue::Compound(vec![(
                                String::from("default"),
                                NbtValue::Compound(default_fields),
                            )]),
                        ),
                    ]),
                ),
            ],
        })
        .unwrap()
    }

    #[test]
    fn bedrock_same_platform_entity_round_trip_and_safety_blocks() {
        let ver = bridge::default_bedrock_version();
        let air = BedrockPaletteEntry::new("minecraft:air", vec![], ver).unwrap();
        let chest_b = BedrockPaletteEntry::new(
            "minecraft:chest",
            vec![(String::from("facing_direction"), NbtValue::Int(2))],
            ver,
        )
        .unwrap();
        let barrel_b = BedrockPaletteEntry::new(
            "minecraft:barrel",
            vec![
                (String::from("facing_direction"), NbtValue::Int(1)),
                (String::from("open_bit"), NbtValue::Byte(0)),
            ],
            ver,
        )
        .unwrap();
        let sign_b = BedrockPaletteEntry::new(
            "minecraft:standing_sign",
            vec![(String::from("ground_sign_direction"), NbtValue::Int(0))],
            ver,
        )
        .unwrap();

        // Source asset: 3x1x1 with chest (with item), barrel, sign (Chinese + quotes + emoji).
        let sign_text = "第一行\n\"引号\" 🧱\n\n末行";
        let chest_be = NbtValue::Compound(vec![
            (String::from("id"), NbtValue::String(String::from("Chest"))),
            (String::from("x"), NbtValue::Int(0)),
            (String::from("y"), NbtValue::Int(0)),
            (String::from("z"), NbtValue::Int(0)),
            (
                String::from("CustomName"),
                NbtValue::String(String::from("工具箱")),
            ),
            (
                String::from("Items"),
                NbtValue::List {
                    elem_type: 10,
                    items: vec![NbtValue::Compound(vec![
                        (String::from("Slot"), NbtValue::Byte(4)),
                        (
                            String::from("Name"),
                            NbtValue::String(String::from("minecraft:diamond")),
                        ),
                        (String::from("Count"), NbtValue::Byte(12)),
                        (String::from("Damage"), NbtValue::Short(0)),
                    ])],
                },
            ),
        ]);
        let barrel_be = NbtValue::Compound(vec![
            (String::from("id"), NbtValue::String(String::from("Barrel"))),
            (String::from("x"), NbtValue::Int(1)),
            (String::from("y"), NbtValue::Int(0)),
            (String::from("z"), NbtValue::Int(0)),
        ]);
        let sign_be = NbtValue::Compound(vec![
            (String::from("id"), NbtValue::String(String::from("Sign"))),
            (String::from("x"), NbtValue::Int(2)),
            (String::from("y"), NbtValue::Int(0)),
            (String::from("z"), NbtValue::Int(0)),
            (String::from("IsWaxed"), NbtValue::Byte(1)),
            (
                String::from("FrontText"),
                NbtValue::Compound(vec![
                    (String::from("Text"), NbtValue::String(sign_text.to_owned())),
                    (String::from("IgnoreLighting"), NbtValue::Byte(1)),
                    (String::from("SignTextColor"), NbtValue::Int(-16_777_216)),
                ]),
            ),
        ]);
        let src_bytes = build_bedrock_with_entities(
            [3, 1, 1],
            [0, 0, 0],
            vec![air.clone(), chest_b, barrel_b, sign_b],
            vec![1, 2, 3],
            vec![
                (
                    String::from("0"),
                    NbtValue::Compound(vec![(String::from("block_entity_data"), chest_be)]),
                ),
                (
                    String::from("1"),
                    NbtValue::Compound(vec![(String::from("block_entity_data"), barrel_be)]),
                ),
                (
                    String::from("2"),
                    NbtValue::Compound(vec![(String::from("block_entity_data"), sign_be)]),
                ),
            ],
        );

        // Target structure: 4x1x1 with negative origin [-17, 5, -1], index 3 has sibling data.
        let target_bytes = build_bedrock_with_entities(
            [4, 1, 1],
            [-17, 5, -1],
            vec![air],
            vec![0, 0, 0, 0],
            vec![(
                String::from("0"),
                NbtValue::Compound(vec![(String::from("keep_sibling"), NbtValue::Long(99))]),
            )],
        );
        let (mut e, _) = Editor::open(target_bytes, i32::MIN, i32::MAX).unwrap();
        let meta = e
            .import_asset(e.token, String::from("ent.mcstructure"), src_bytes)
            .unwrap();
        assert_eq!(meta.entity_count, 3);
        let prev = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [-17, 5, -1],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .unwrap();
        let stats = prev.edit.unwrap().placement.unwrap();
        assert_eq!(stats.entity_migrated, 3);
        assert_eq!(stats.entity_previews.len(), 3);
        assert_eq!(
            stats.entity_previews[2].summary.sign_lines[1],
            "\"引号\" 🧱"
        );

        // Commit, remove asset, save OWE1, reopen, undo/redo, export & independently verify.
        e.run(e.token, Action::Commit).unwrap();
        e.remove_asset(e.token, meta.id).unwrap();
        let saved = e.export(e.token).unwrap();
        let (mut reopened, _) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
        let (exported, net) = reopened.export_structure(reopened.token).unwrap();
        assert!(net >= 3);
        let out = BedrockStructure::from_bytes(&exported, StructureLimits::default()).unwrap();
        let out_chest = out.block_entity_data([-17, 5, -1]).unwrap().unwrap();
        assert_eq!(entity::get_int(out_chest, "x"), Some(-17));
        assert_eq!(entity::get_str(out_chest, "CustomName"), Some("工具箱"));
        let out_sign = out.block_entity_data([-15, 5, -1]).unwrap().unwrap();
        assert_eq!(entity::get_int(out_sign, "IsWaxed"), Some(1));
        assert_eq!(
            entity::find_field(out_sign, "FrontText").and_then(|v| v.field("Text")),
            Some(&NbtValue::String(sign_text.to_owned()))
        );
        // Sibling field at index 0 must survive untouched.
        let pd = out
            .structure_field("palette")
            .and_then(|p| p.field("default"))
            .and_then(|d| d.field("block_position_data"))
            .unwrap();
        assert_eq!(
            pd.field("0").unwrap().field("keep_sibling"),
            Some(&NbtValue::Long(99))
        );

        // Undo removes entities cleanly; ordinary brush cannot overwrite committed chest.
        reopened.run(reopened.token, Action::Undo).unwrap();
        let (undone, n_undone) = reopened.export_structure(reopened.token).unwrap();
        assert_eq!(n_undone, 0);
        let undone_s = BedrockStructure::from_bytes(&undone, StructureLimits::default()).unwrap();
        assert!(undone_s.block_entity_data([-17, 5, -1]).unwrap().is_none());
        reopened.run(reopened.token, Action::Redo).unwrap();
        let brush_over_chest: Action = serde_json::from_value(json!({
            "action": "preview",
            "stroke": {
                "min": [-17, 5, -1],
                "max": [-17, 5, -1],
                "brush": { "id": "minecraft:glass" }
            }
        }))
        .unwrap();
        assert!(reopened.run(reopened.token, brush_over_chest).is_err());

        // Security check: CommandBlock is hard-blocked even when allow_partial = true!
        let cmd_bytes = build_bedrock_with_entities(
            [1, 1, 1],
            [0, 0, 0],
            vec![BedrockPaletteEntry::new("minecraft:command_block", vec![], ver).unwrap()],
            vec![0],
            vec![(
                String::from("0"),
                NbtValue::Compound(vec![(
                    String::from("block_entity_data"),
                    NbtValue::Compound(vec![
                        (
                            String::from("id"),
                            NbtValue::String(String::from("CommandBlock")),
                        ),
                        (
                            String::from("Command"),
                            NbtValue::String(String::from("say hi")),
                        ),
                    ]),
                )]),
            )],
        );
        let cmd_meta = e
            .import_asset(e.token, String::from("cmd.mcstructure"), cmd_bytes)
            .unwrap();
        let err = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: cmd_meta.id,
                        asset_version: cmd_meta.version,
                        target: [-14, 5, -1],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: true,
                    },
                },
            )
            .err()
            .unwrap();
        assert!(err.contains("安全拒绝"), "unexpected: {err}");
    }

    fn make_java_ows_with_entities(
        format: &str,
        data_version: i32,
        size: [usize; 3],
        offset: [i32; 3],
        palette: serde_json::Value,
        cells: &[u16],
        entities: Vec<(usize, NbtRoot)>,
    ) -> Vec<u8> {
        let mut ent_indices = Vec::new();
        let mut ent_data = serde_json::Map::new();
        for (idx, root) in entities {
            let raw = owf_formats::structure::write_be_root(&root).unwrap();
            ent_indices.push(idx);
            ent_data.insert(idx.to_string(), json!(entity::b64_encode(&raw)));
        }
        let header = serde_json::to_vec(&json!({
            "format": format,
            "data_version": data_version,
            "size": size,
            "offset": offset,
            "palette": palette,
            "entities": ent_indices,
            "entity_data": ent_data,
        }))
        .unwrap();
        let mut out = b"OWS1".to_vec();
        out.extend_from_slice(&(header.len() as u32).to_le_bytes());
        out.extend_from_slice(&header);
        for &c in cells {
            out.extend_from_slice(&c.to_le_bytes());
        }
        match format {
            "nbt" => out.extend_from_slice(b"OWJ1N\x1f\x8b\x08\x00"),
            "litematic" => out.extend_from_slice(b"OWJ1L\x1f\x8b\x08\x00"),
            _ => out.extend_from_slice(&[31, 139, 8, 0]),
        }
        out
    }

    #[test]
    fn java_entity_exchange_requires_known_matching_versions_across_formats() {
        for (src, dst, allowed) in [
            (3465, 3465, true),
            (0, 3465, false),
            (3465, 0, false),
            (0, 0, false),
            (3465, 3700, false),
        ] {
            let target = make_java_ows_with_entities(
                "schem",
                dst,
                [1; 3],
                [0; 3],
                json!([{"id":"minecraft:air"},{"id":"minecraft:stone"}]),
                &[1],
                vec![],
            );
            let (mut e, _) = Editor::open(target, i32::MIN, i32::MAX).unwrap();
            let chest = NbtRoot {
                name: String::new(),
                entries: vec![
                    ("Id".into(), NbtValue::String("minecraft:chest".into())),
                    ("Pos".into(), NbtValue::IntArray(vec![0; 3])),
                    ("Data".into(), NbtValue::Compound(vec![])),
                ],
            };
            let bytes = make_java_ows_with_entities(
                "nbt",
                src,
                [1; 3],
                [0; 3],
                json!([{"id":"minecraft:air"},{"id":"minecraft:chest","properties":{"type":"single","facing":"north"}}]),
                &[1],
                vec![(0, chest)],
            );
            let m = e.import_asset(e.token, "single.nbt".into(), bytes).unwrap();
            let result = e.run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: m.id,
                        asset_version: m.version,
                        target: [0; 3],
                        anchor: [0; 3],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            );
            assert_eq!(result.is_ok(), allowed, "source={src}, target={dst}");
            assert_eq!(e.pending.is_some(), allowed);
        }
    }

    #[test]
    fn double_chest_pairing_rotations_mirrors_and_broken_pair_rejection() {
        let ver = bridge::default_bedrock_version();
        let air = BedrockPaletteEntry::new("minecraft:air", vec![], ver).unwrap();
        let chest_b = BedrockPaletteEntry::new(
            "minecraft:chest",
            vec![(String::from("facing_direction"), NbtValue::Int(2))],
            ver,
        )
        .unwrap();

        let make_half = |x: i32, px: i32, lead: i8| {
            NbtValue::Compound(vec![(
                String::from("block_entity_data"),
                NbtValue::Compound(vec![
                    (String::from("id"), NbtValue::String(String::from("Chest"))),
                    (String::from("x"), NbtValue::Int(x)),
                    (String::from("y"), NbtValue::Int(0)),
                    (String::from("z"), NbtValue::Int(0)),
                    (String::from("pairx"), NbtValue::Int(px)),
                    (String::from("pairz"), NbtValue::Int(0)),
                    (String::from("pairlead"), NbtValue::Byte(lead)),
                ]),
            )])
        };

        // Valid 2x1x1 double chest pair.
        let pair_bytes = build_bedrock_with_entities(
            [2, 1, 1],
            [0, 0, 0],
            vec![air.clone(), chest_b.clone()],
            vec![1, 1],
            vec![
                (String::from("0"), make_half(0, 1, 1)),
                (String::from("1"), make_half(1, 0, 0)),
            ],
        );
        let mut blocks = vec![0; 36];
        blocks[0] = 1;
        let target_bytes = build_bedrock_with_entities(
            [6, 1, 6],
            [0, 0, 0],
            vec![
                air.clone(),
                BedrockPaletteEntry::new("minecraft:glass", vec![], ver).unwrap(),
            ],
            blocks,
            vec![],
        );
        let (mut e, _) = Editor::open(target_bytes, i32::MIN, i32::MAX).unwrap();
        let meta = e
            .import_asset(e.token, String::from("pair.mcstructure"), pair_bytes)
            .unwrap();

        // Mirror X flips pairlead and preserves mutual pairing.
        let prev = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [2, 0, 2],
                        anchor: [0, 0, 0],
                        orientation: serde_json::from_value(json!({"rotation": 0, "mirror": "x"}))
                            .unwrap(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .unwrap();
        assert_eq!(prev.edit.unwrap().placement.unwrap().entity_migrated, 2);
        e.run(e.token, Action::Commit).unwrap();
        let (exported, _) = e.export_structure(e.token).unwrap();
        let out = BedrockStructure::from_bytes(&exported, StructureLimits::default()).unwrap();
        let h0 = out.block_entity_data([1, 0, 2]).unwrap().unwrap();
        let h1 = out.block_entity_data([2, 0, 2]).unwrap().unwrap();
        assert_eq!(entity::get_int(h0, "pairx"), Some(2));
        assert_eq!(entity::get_int(h1, "pairx"), Some(1));
        assert_eq!(entity::get_int(h0, "pairlead"), Some(1));
        assert_eq!(entity::get_int(h1, "pairlead"), Some(0));

        // The clipboard origin is not zero. The new pair must point at itself.
        let action = |v| serde_json::from_value::<Action>(v).unwrap();
        e.run(
            e.token,
            action(json!({"action":"copy","source":{"min":[1,0,2],"max":[2,0,2]}})),
        )
        .unwrap();
        let paste = |target: [i32; 3]| {
            action(
                json!({"action":"tool","tool":{"mode":"paste","target":target,"orientation":{},"empty":true}}),
            )
        };
        e.run(e.token, paste([3, 0, 3])).unwrap();
        e.run(e.token, Action::Commit).unwrap();
        for (x, partner) in [(3, 4), (4, 3)] {
            let fields = e.live_entities[&[x, 0, 3]].decode_bedrock().unwrap();
            assert_eq!(
                entity::bedrock_is_double_chest(&fields),
                Some([partner, 0, 3])
            );
        }
        // Glass blocks one half, so neither clipboard nor asset may write a lone half.
        assert!(e.run(e.token, paste([0, 0, 0])).is_err());
        assert!(
            e.run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [0; 3],
                        anchor: [0; 3],
                        orientation: Default::default(),
                        empty: true,
                        allow_partial: true
                    }
                }
            )
            .is_err()
        );
        assert!(e.pending.is_none());
        assert!(!e.live_entities.contains_key(&[1, 0, 0]));

        // 4x90° rotation identity check on Java double-chest partner math.
        let mut st = BlockState::with_properties(
            "minecraft:chest",
            [
                ("facing".to_owned(), PropertyValue::String("north".into())),
                ("type".to_owned(), PropertyValue::String("left".into())),
            ],
        )
        .unwrap();
        for _ in 0..4 {
            st = owf_world::tools::transform_block_state(
                &st,
                owf_world::tools::RotationY::Deg90,
                owf_world::tools::Mirror::None,
                [0, 0, 0],
            )
            .0;
        }
        assert_eq!(
            entity::java_double_chest_partner(&st, [10, 5, 10]),
            Some([11, 5, 10])
        );

        // Broken half-chest (partner missing) must reject the entire group.
        let broken_bytes = build_bedrock_with_entities(
            [1, 1, 1],
            [0, 0, 0],
            vec![chest_b],
            vec![0],
            vec![(String::from("0"), make_half(0, 1, 1))],
        );
        let bmeta = e
            .import_asset(e.token, String::from("broken.mcstructure"), broken_bytes)
            .unwrap();
        assert!(
            e.run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: bmeta.id,
                        asset_version: bmeta.version,
                        target: [4, 0, 4],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .is_err()
        );
    }

    #[test]
    fn cross_platform_pure_sign_and_curated_chest_items_and_whole_chest_reject() {
        // Build Java 1.20.1 OWS1 with a pure-text sign + chest with curated items.
        let sign_root = NbtRoot {
            name: String::new(),
            entries: vec![
                (
                    String::from("Id"),
                    NbtValue::String(String::from("minecraft:sign")),
                ),
                (String::from("Pos"), NbtValue::IntArray(vec![0, 0, 0])),
                (
                    String::from("Data"),
                    NbtValue::Compound(vec![
                        (String::from("is_waxed"), NbtValue::Byte(1)),
                        (
                            String::from("front_text"),
                            NbtValue::Compound(vec![
                                (
                                    String::from("color"),
                                    NbtValue::String(String::from("black")),
                                ),
                                (String::from("has_glowing_text"), NbtValue::Byte(0)),
                                (
                                    String::from("messages"),
                                    NbtValue::List {
                                        elem_type: 8,
                                        items: vec![
                                            NbtValue::String(String::from("{\"text\":\"你好\"}")),
                                            NbtValue::String(String::from("{\"text\":\"世界\"}")),
                                            NbtValue::String(String::from("{\"text\":\"\"}")),
                                            NbtValue::String(String::from("{\"text\":\"\"}")),
                                        ],
                                    },
                                ),
                            ]),
                        ),
                    ]),
                ),
            ],
        };
        let chest_root = NbtRoot {
            name: String::new(),
            entries: vec![
                (
                    String::from("Id"),
                    NbtValue::String(String::from("minecraft:chest")),
                ),
                (String::from("Pos"), NbtValue::IntArray(vec![1, 0, 0])),
                (
                    String::from("Data"),
                    NbtValue::Compound(vec![
                        (
                            String::from("CustomName"),
                            NbtValue::String(String::from("{\"text\":\"补给箱\"}")),
                        ),
                        (
                            String::from("Items"),
                            NbtValue::List {
                                elem_type: 10,
                                items: vec![NbtValue::Compound(vec![
                                    (String::from("Slot"), NbtValue::Byte(0)),
                                    (
                                        String::from("id"),
                                        NbtValue::String(String::from("minecraft:diamond")),
                                    ),
                                    (String::from("Count"), NbtValue::Byte(5)),
                                ])],
                            },
                        ),
                    ]),
                ),
            ],
        };
        let j_ows = make_java_ows_with_entities(
            "schem",
            3465,
            [2, 1, 1],
            [0, 0, 0],
            json!([
                {"id": "minecraft:air"},
                {"id": "minecraft:oak_sign", "properties": {"rotation": "0"}},
                {"id": "minecraft:chest", "properties": {"facing": "north", "type": "single"}}
            ]),
            &[1, 2],
            vec![(0, sign_root), (1, chest_root)],
        );

        let ver = bridge::default_bedrock_version();
        let air = BedrockPaletteEntry::new("minecraft:air", vec![], ver).unwrap();
        let target_b =
            build_bedrock_with_entities([4, 1, 1], [0, 0, 0], vec![air], vec![0; 4], vec![]);
        let (mut e, _) = Editor::open(target_b, i32::MIN, i32::MAX).unwrap();
        let meta = e
            .import_asset(e.token, String::from("bridge.schem"), j_ows)
            .unwrap();
        let prev = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [0, 0, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .unwrap();
        assert_eq!(prev.edit.unwrap().placement.unwrap().entity_migrated, 2);
        e.run(e.token, Action::Commit).unwrap();
        let (exported, _) = e.export_structure(e.token).unwrap();

        // Reverse round-trip: Bedrock -> Java verifies pure-text sign and curated chest items.
        let (mut j_editor, _) = Editor::open(
            make_java_ows_with_entities(
                "schem",
                3465,
                [4, 1, 1],
                [0, 0, 0],
                json!([{"id": "minecraft:air"}]),
                &[0, 0, 0, 0],
                vec![],
            ),
            i32::MIN,
            i32::MAX,
        )
        .unwrap();
        let b_meta = j_editor
            .import_asset(j_editor.token, String::from("back.mcstructure"), exported)
            .unwrap();
        let back_prev = j_editor
            .run(
                j_editor.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: b_meta.id,
                        asset_version: b_meta.version,
                        target: [0, 0, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .unwrap();
        let back_stats = back_prev.edit.unwrap().placement.unwrap();
        assert_eq!(back_stats.entity_migrated, 2);
        assert_eq!(back_stats.entity_previews[0].summary.sign_lines[0], "你好");
        assert_eq!(
            back_stats.entity_previews[1].summary.items[0].id,
            "minecraft:diamond"
        );
        assert_eq!(back_stats.entity_previews[1].summary.items[0].count, 5);

        // Whole-chest reject when one slot has an enchanted/unmapped item (never places empty chest!).
        let bad_chest = NbtRoot {
            name: String::new(),
            entries: vec![
                (
                    String::from("Id"),
                    NbtValue::String(String::from("minecraft:chest")),
                ),
                (String::from("Pos"), NbtValue::IntArray(vec![0, 0, 0])),
                (
                    String::from("Data"),
                    NbtValue::Compound(vec![(
                        String::from("Items"),
                        NbtValue::List {
                            elem_type: 10,
                            items: vec![NbtValue::Compound(vec![
                                (String::from("Slot"), NbtValue::Byte(7)),
                                (
                                    String::from("id"),
                                    NbtValue::String(String::from("minecraft:diamond")),
                                ),
                                (String::from("Count"), NbtValue::Byte(1)),
                                (
                                    String::from("tag"),
                                    NbtValue::Compound(vec![(
                                        String::from("Enchantments"),
                                        NbtValue::List {
                                            elem_type: 10,
                                            items: vec![],
                                        },
                                    )]),
                                ),
                            ])],
                        },
                    )]),
                ),
            ],
        };
        let bad_ows = make_java_ows_with_entities(
            "schem",
            3465,
            [1, 1, 1],
            [0, 0, 0],
            json!([
                {"id": "minecraft:air"},
                {"id": "minecraft:chest", "properties": {"facing": "north", "type": "single"}}
            ]),
            &[1],
            vec![(0, bad_chest)],
        );
        let bad_meta = e
            .import_asset(e.token, String::from("bad_chest.schem"), bad_ows)
            .unwrap();
        assert!(
            e.run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: bad_meta.id,
                        asset_version: bad_meta.version,
                        target: [3, 0, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: false,
                    },
                },
            )
            .is_err()
        );
        // Also verify clickEvent inside sign is hard-blocked even under allow_partial=true.
        let click_sign = NbtRoot {
            name: String::new(),
            entries: vec![
                (
                    String::from("Id"),
                    NbtValue::String(String::from("minecraft:sign")),
                ),
                (String::from("Pos"), NbtValue::IntArray(vec![0, 0, 0])),
                (
                    String::from("Data"),
                    NbtValue::Compound(vec![(
                        String::from("front_text"),
                        NbtValue::Compound(vec![(
                            String::from("messages"),
                            NbtValue::List {
                                elem_type: 8,
                                items: vec![NbtValue::String(String::from(
                                    "{\"text\":\"click\",\"clickEvent\":{\"action\":\"run_command\",\"value\":\"/say hi\"}}",
                                ))],
                            },
                        )]),
                    )]),
                ),
            ],
        };
        let click_ows = make_java_ows_with_entities(
            "schem",
            3465,
            [1, 1, 1],
            [0, 0, 0],
            json!([
                {"id": "minecraft:air"},
                {"id": "minecraft:oak_sign", "properties": {"rotation": "0"}}
            ]),
            &[1],
            vec![(0, click_sign)],
        );
        let click_meta = e
            .import_asset(e.token, String::from("click.schem"), click_ows)
            .unwrap();
        let err = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: click_meta.id,
                        asset_version: click_meta.version,
                        target: [3, 0, 0],
                        anchor: [0, 0, 0],
                        orientation: Default::default(),
                        empty: false,
                        allow_partial: true,
                    },
                },
            )
            .err()
            .unwrap();
        assert!(err.contains("安全拒绝"), "unexpected: {err}");
    }
}
