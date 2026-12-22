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

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PlacementStats {
    pub added: usize,
    pub replaced: usize,
    pub cleared: usize,
    pub skipped: usize,
    pub conflicts: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_conflict: Option<[i32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflict_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub issues: Vec<PlacementIssue>,
}

pub(super) enum AssetData {
    Java(Vec<([i32; 3], BlockState)>),
    Bedrock(Vec<BedrockAssetCell>),
}

pub(super) struct BedrockAssetCell {
    pub offset: [i32; 3],
    pub entry: BedrockPaletteEntry,
    pub secondary: Option<BedrockPaletteEntry>,
    pub entity_reason: Option<&'static str>,
}

fn classify_bedrock_pos_data(value: &NbtValue) -> &'static str {
    let Some(NbtValue::Compound(be_fields)) = value.field("block_entity_data") else {
        return "非方块实体附加数据（block_position_data），已保留源数据并跳过";
    };
    let id = be_fields
        .iter()
        .find(|(k, _)| k == "id")
        .and_then(|(_, v)| match v {
            NbtValue::String(s) => Some(s.as_str()),
            _ => None,
        })
        .unwrap_or("");
    let has_pair = be_fields.iter().any(|(k, _)| k == "pairx" || k == "pairz");
    match id {
        "CommandBlock" => "命令方块含可执行指令，禁止自动复制",
        "Chest" | "TrappedChest" if has_pair => "双箱配对需成组迁移，暂不自动复制",
        "Chest" | "TrappedChest" => "单箱容器暂不直接写入目标 .mcstructure，已保留源数据并跳过",
        "Sign" | "HangingSign" => "告示牌文本暂不直接写入目标 .mcstructure，已保留源数据并跳过",
        _ => "未支持的方块实体类型，已保留源数据并跳过",
    }
}

pub(super) struct AssetRecord {
    pub meta: AssetMeta,
    #[allow(dead_code)]
    pub raw: Vec<u8>,
    pub data: AssetData,
}

pub(super) fn platform_of(source: &str) -> &'static str {
    if source == "bedrock" {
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
    let (maybe_vol, raw_source) = schematic::unpack(input)?;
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
    let mut block_count = 0usize;
    let mut air_count = 0usize;
    let mut entity_count = 0usize;
    let mut warnings = Vec::new();
    let mut byte_cost = raw_len;
    let mut first_entity = None;

    for ly in 0..size[1] {
        for lz in 0..size[2] {
            for lx in 0..size[0] {
                let world_at = [vol.min[0] + lx, vol.min[1] + ly, vol.min[2] + lz];
                if vol.entity_cells.contains(&world_at) {
                    entity_count += 1;
                    if first_entity.is_none() {
                        first_entity = Some([lx, ly, lz]);
                    }
                    continue;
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
                entries.push(([lx, ly, lz], state));
            }
        }
    }

    if let Some([x, y, z]) = first_entity {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {entity_count} 个方块实体（首个位于局部 {x},{y},{z}），放置时将跳过或报告"
            ),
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
        data: AssetData::Java(entries),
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
                entity_reasons.insert(idx, classify_bedrock_pos_data(v));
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
        if entity_reason.is_some() {
            entity_count += 1;
            if first_entity.is_none() {
                first_entity = Some(local);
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
            entity_reason,
        });
    }

    if let Some([x, y, z]) = first_entity {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {entity_count} 个 block_position_data（首个位于局部 {x},{y},{z}），跨版或未支持的实体不会复制"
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

fn target_bedrock_version(source_bytes: &[u8]) -> Option<i32> {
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
            clipboard: self.clipboard.as_ref().map(|c| c.size),
            destination: None,
            warning: None,
            placement: None,
            assets: self.list_assets(),
            protected: self.history.protected,
            token,
            revision: self.history.revision,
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
            .and_then(|[a, b]| Box3i::new(a, b).ok());

        let mut stats = PlacementStats::default();
        let mut primary_writes: Vec<([i32; 3], BlockState, Option<BedrockPaletteEntry>)> =
            Vec::new();
        let mut secondary_writes: Vec<([i32; 3], bool)> = Vec::new();
        let mut warnings = Vec::new();

        // Check original secondary water layer state on Bedrock targets for secondary-only diffs.
        let orig_bedrock = if scene_platform == "bedrock" {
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
            // Java -> Java (fast path)
            (AssetData::Java(entries), "java") => {
                for (offset, state) in entries {
                    let src_air = state.is_air();
                    if !include_air && src_air {
                        stats.skipped += 1;
                        continue;
                    }
                    let dst = transform
                        .apply_to_world(target, *offset)
                        .map_err(|_| "目标坐标超出整数范围")?;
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
                    if *old_state == next_state {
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
            // Java -> Bedrock (transform in Java first, then bridge to typed Bedrock record + secondary water)
            (AssetData::Java(entries), "bedrock") => {
                for (offset, state) in entries {
                    let src_air = state.is_air();
                    if !include_air && src_air {
                        stats.skipped += 1;
                        continue;
                    }
                    let dst = transform
                        .apply_to_world(target, *offset)
                        .map_err(|_| "目标坐标超出整数范围")?;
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
                    let (transformed_java, mut w) =
                        owf_world::tools::transform_block_state(state, rotation, mirror, dst);
                    warnings.append(&mut w);
                    let mapped = match bridge::java_to_bedrock(&transformed_java, target_ver) {
                        Ok(m) => m,
                        Err(issue) => {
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
                    let primary_diff = *old_state != display_state;
                    let wet_diff = mapped.waterlogged != old_wet;
                    if !primary_diff && !wet_diff {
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
                }
            }
            // Bedrock -> Bedrock (pass through exact typed record + still water secondary layer)
            (AssetData::Bedrock(cells), "bedrock") => {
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
                    let src_wet = cell.secondary.as_ref().is_some_and(bridge::is_still_water);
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
                    let primary_diff = *old_state != display_state;
                    let wet_diff = src_wet != old_wet;
                    if !primary_diff && !wet_diff {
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
                        let kept_entry = if rotation == owf_world::tools::RotationY::Deg0
                            && mirror == owf_world::tools::Mirror::None
                        {
                            Some(cell.entry.clone())
                        } else {
                            None
                        };
                        primary_writes.push((dst, display_state, kept_entry));
                    } else {
                        stats.replaced += 1;
                    }
                    if wet_diff {
                        secondary_writes.push((dst, src_wet));
                    }
                }
            }
            // Bedrock -> Java (verify reverse uniqueness + waterlogged + transform in Java)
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
                    let src_wet = cell.secondary.as_ref().is_some_and(bridge::is_still_water);
                    let non_water = cell
                        .secondary
                        .as_ref()
                        .is_some_and(|s| !bridge::is_still_water(s));
                    let java_state = match bridge::bedrock_to_java(&cell.entry, src_wet, non_water)
                    {
                        Ok(st) => st,
                        Err(issue) => {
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
                    };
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
                        owf_world::tools::transform_block_state(&java_state, rotation, mirror, dst);
                    warnings.append(&mut w);
                    if *old_state == next_state {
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
            _ => return Err("不支持的素材或目标平台组合"),
        }

        if stats.conflicts > 0 {
            return Err("放置冲突：包含保护区、方块实体或未载入格，整笔已拒绝");
        }
        if !allow_partial && !stats.issues.is_empty() {
            return Err(
                "严格模式拒绝：素材包含无法无损转换或有歧义的方块，可勾选“仅放置可靠部分”后重试",
            );
        }
        if primary_writes.is_empty() && secondary_writes.is_empty() {
            return Err("没有匹配的放置变化，请检查目标坐标、空气选项或覆盖设置");
        }
        let patch = tools::Patch::from_bridge(primary_writes, secondary_writes)?;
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
            NbtValue::Compound(vec![(
                String::from("block_entity_data"),
                NbtValue::Compound(fields.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()),
            )])
        };
        assert!(
            classify_bedrock_pos_data(&make(vec![(
                "id",
                NbtValue::String(String::from("CommandBlock"))
            )]))
            .contains("命令方块")
        );
        assert!(
            classify_bedrock_pos_data(&make(vec![
                ("id", NbtValue::String(String::from("Chest"))),
                ("pairx", NbtValue::Int(1)),
            ]))
            .contains("双箱")
        );
        assert!(
            classify_bedrock_pos_data(&make(vec![("id", NbtValue::String(String::from("Chest")))]))
                .contains("单箱")
        );
        assert!(
            classify_bedrock_pos_data(&make(vec![("id", NbtValue::String(String::from("Sign")))]))
                .contains("告示牌")
        );
        assert!(classify_bedrock_pos_data(&NbtValue::Compound(Vec::new())).contains("非方块实体"));
    }
}
