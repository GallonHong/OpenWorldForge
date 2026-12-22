//! Session-local imported blueprint assets and placement statistics.
//!
//! Assets are immutable snapshots held in memory inside [`Editor`]. Importing an asset
//! never replaces the active scene, history, protection box, camera, or dirty flag.
//! Committing a placement emits a standard [`Step::Patch`] so undo, redo, save, reopen,
//! and export remain independent of the imported asset cache.

use super::*;
use owf_formats::structure::{BedrockStructure, CellValue, StructureLimits};
use owf_world::tools::{Clipboard, ClipboardEntry, PasteOptions, Transform};
use std::collections::BTreeSet;

pub const MAX_ASSETS: usize = 16;
pub const MAX_ASSET_BYTES: usize = 32 * 1024 * 1024;
const MAX_WARNINGS: usize = 16;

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
}

pub(super) struct AssetRecord {
    pub meta: AssetMeta,
    pub clip: Clipboard,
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

fn decode_java_asset(
    id: u64,
    name: String,
    input: Vec<u8>,
) -> std::result::Result<AssetRecord, &'static str> {
    let (maybe_vol, _raw) = schematic::unpack(input)?;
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
    let mut byte_cost = 0usize;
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
                    // Missing / unspecified cell / structure_void: omit to preserve holes.
                    continue;
                };
                let state = vol.states[state_id as usize].clone();
                if state.is_air() {
                    air_count += 1;
                } else {
                    block_count += 1;
                }
                byte_cost =
                    byte_cost.saturating_add(64 + state.id().len() + state.properties().len() * 48);
                if byte_cost > MAX_ASSET_BYTES {
                    return Err("素材状态数据超过 32 MiB 内存上限");
                }
                entries.push(ClipboardEntry {
                    offset: [lx, ly, lz],
                    state,
                });
            }
        }
    }

    if let Some([x, y, z]) = first_entity {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {entity_count} 个方块实体（首个位于局部 {x},{y},{z}），放置时已跳过实体格"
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
        clip: Clipboard { entries },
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

    let mut entity_indices = BTreeSet::new();
    if let Some(owf_formats::structure::NbtValue::Compound(default_fields)) = s
        .structure_field("palette")
        .and_then(|p| p.field("default"))
        && let Some(owf_formats::structure::NbtValue::Compound(pos_data)) = default_fields
            .iter()
            .find(|(k, _)| k == "block_position_data")
            .map(|(_, v)| v)
    {
        for (k, _) in pos_data {
            if let Ok(idx) = k.parse::<usize>() {
                entity_indices.insert(idx);
            }
        }
    }

    let mut entries = Vec::new();
    let mut block_count = 0usize;
    let mut air_count = 0usize;
    let mut entity_count = 0usize;
    let mut secondary_count = 0usize;
    let mut skipped_unrep = 0usize;
    let mut warnings = Vec::new();
    let mut byte_cost = 0usize;
    let mut first_entity = None;
    let mut first_secondary = None;
    let mut first_unrep = None;

    for idx in 0..volume {
        let Ok(world_at) = s.index_to_world(idx) else {
            continue;
        };
        let local = [
            world_at[0] - origin[0],
            world_at[1] - origin[1],
            world_at[2] - origin[2],
        ];
        if entity_indices.contains(&idx) {
            entity_count += 1;
            if first_entity.is_none() {
                first_entity = Some(local);
            }
            continue;
        }
        let Ok(cell) = s.get_cell(world_at) else {
            continue;
        };
        if let Some(sec) = cell.secondary
            && sec != CellValue::Unspecified
        {
            secondary_count += 1;
            if first_secondary.is_none() {
                first_secondary = Some(local);
            }
            continue;
        }
        let CellValue::Palette(pidx) = cell.primary else {
            // -1 unspecified slot: preserve hole.
            continue;
        };
        let Some(entry) = s.palette_entry(pidx) else {
            continue;
        };
        let Some(state) = entry.to_world_block_state() else {
            skipped_unrep += 1;
            if first_unrep.is_none() {
                first_unrep = Some(local);
            }
            continue;
        };
        if state.is_air() {
            air_count += 1;
        } else {
            block_count += 1;
        }
        byte_cost = byte_cost.saturating_add(64 + state.id().len() + state.properties().len() * 48);
        if byte_cost > MAX_ASSET_BYTES {
            return Err("素材状态数据超过 32 MiB 内存上限");
        }
        entries.push(ClipboardEntry {
            offset: local,
            state,
        });
    }

    if let Some([x, y, z]) = first_entity {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {entity_count} 个方块实体（首个位于局部 {x},{y},{z}），放置时已跳过实体格"
            ),
        );
    }
    if let Some([x, y, z]) = first_secondary {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {secondary_count} 个附加层/含水格（首个位于局部 {x},{y},{z}），放置时已跳过"
            ),
        );
    }
    if let Some([x, y, z]) = first_unrep {
        push_warning(
            &mut warnings,
            format!(
                "素材包含 {skipped_unrep} 个无法无损转换的方块属性（首个位于局部 {x},{y},{z}），已跳过"
            ),
        );
    }
    if s.structure_field("entities").is_some_and(
        |v| matches!(v, owf_formats::structure::NbtValue::List { items, .. } if !items.is_empty()),
    ) {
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
        clip: Clipboard { entries },
    })
}

impl Editor {
    pub fn list_assets(&self) -> Vec<AssetMeta> {
        self.assets.values().map(|r| r.meta.clone()).collect()
    }

    /// Imports a blueprint file as an immutable in-session placement asset.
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

        let scene_platform = platform_of(self.base.source);
        if scene_platform != record.meta.platform {
            return Err("跨平台放置尚未支持：Java 与基岩素材不能混放");
        }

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

    pub(super) fn plan_place(
        &self,
        asset_id: u64,
        asset_version: u32,
        target: [i32; 3],
        anchor: [i32; 3],
        orientation: tools::Orientation,
        empty: bool,
    ) -> Result<(tools::Plan, PlacementStats, (u64, u32))> {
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
        let mut transform = Transform {
            rotation: orientation.rotation_y()?,
            mirror: orientation.mirror_axis()?,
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
        let dest_min = [c0[0].min(c1[0]), c0[1].min(c1[1]), c0[2].min(c1[2])];
        let dest_max = [c0[0].max(c1[0]), c0[1].max(c1[1]), c0[2].max(c1[2])];
        let dest = Box3i::new(dest_min, dest_max).map_err(|_| "目标范围无效")?;
        if dest.min()[1] < self.low || dest.max()[1] > self.high {
            return Err("放置范围超出当前可见高度");
        }

        let options = PasteOptions {
            transform,
            only_into_air: empty,
            include_air: orientation.include_air(),
            bounds: None,
        };
        let guard = self
            .history
            .protected
            .and_then(|[a, b]| Box3i::new(a, b).ok());

        let mut stats = PlacementStats::default();
        for entry in &record.clip.entries {
            let src_air = entry.state.is_air();
            if !options.include_air && src_air {
                stats.skipped += 1;
                continue;
            }
            let dst = transform
                .apply_to_world(target, entry.offset)
                .map_err(|_| "目标坐标超出整数范围")?;
            let Some(old_id) = tools::known(&self.current, dst) else {
                stats.conflicts += 1;
                if stats.first_conflict.is_none() {
                    stats.first_conflict = Some(dst);
                    stats.conflict_reason = Some(String::from("未载入格或受保护的方块实体"));
                }
                continue;
            };
            let old_state = &self.current.states[old_id as usize];
            let dst_air = old_state.is_air();
            if options.only_into_air && !dst_air {
                stats.skipped += 1;
                continue;
            }
            let (next_state, _) = owf_world::tools::transform_block_state(
                &entry.state,
                transform.rotation,
                transform.mirror,
                dst,
            );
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
            let new_air = next_state.is_air();
            if dst_air && !new_air {
                stats.added += 1;
            } else if !dst_air && new_air {
                stats.cleared += 1;
            } else {
                stats.replaced += 1;
            }
        }

        if stats.conflicts > 0 {
            return Err("放置冲突：包含保护区、方块实体或未载入格，整笔已拒绝");
        }
        let batch = record
            .clip
            .paste(target, options, Budget::new(MAX_CELLS, MAX_CELLS), |at| {
                tools::known(&self.current, at).map(|id| self.current.states[id as usize].clone())
            })
            .map_err(|_| "放置超出预算或包含不可写格，整笔已拒绝")?;
        if batch.is_empty() {
            return Err("没有匹配的放置变化，请检查目标坐标、空气选项或覆盖设置");
        }
        Ok((
            tools::Plan {
                batch,
                destination: dest,
            },
            stats,
            (asset_id, asset_version),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_formats::structure::{NbtRoot, NbtValue, write_le_root};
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

    fn bedrock_sample(origin: [i32; 3], size: [i32; 3], primary: Vec<i32>) -> Vec<u8> {
        let entry = |name: &str| {
            NbtValue::Compound(vec![
                (String::from("name"), NbtValue::String(name.to_owned())),
                (String::from("states"), NbtValue::Compound(Vec::new())),
                (String::from("version"), NbtValue::Int(18090528)),
            ])
        };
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
                                items: vec![NbtValue::List {
                                    elem_type: 3,
                                    items: primary.into_iter().map(NbtValue::Int).collect(),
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
                                            entry("minecraft:air"),
                                            entry("minecraft:stone_bricks"),
                                            entry("minecraft:cobblestone"),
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
    fn import_asset_preserves_editor_state_and_rejects_cross_platform() {
        let mut e = demo();
        let token = e.token;
        let rev = e.history.revision;
        let before = e.export(token).unwrap();

        for fmt in ["schem", "nbt", "litematic"] {
            let frame = java_asset_frame(
                fmt,
                [2, 1, 1],
                [-5, 3, -2],
                json!([
                    {"id": "minecraft:air"},
                    {"id": "minecraft:oak_stairs", "properties": {"facing": "north", "half": "bottom", "shape": "straight"}}
                ]),
                &[1, 0],
                &[],
            );
            let meta = e
                .import_asset(token, format!("sample.{fmt}"), frame)
                .unwrap();
            assert_eq!(meta.format, fmt);
            assert_eq!(meta.platform, "java");
            assert_eq!(meta.source_offset, [-5, 3, -2]);
            assert_eq!(meta.block_count, 1);
            assert_eq!(meta.air_count, 1);
            assert_eq!(e.token, token);
            assert_eq!(e.history.revision, rev);
            assert_eq!(e.export(token).unwrap(), before);
        }

        // Cross-platform Bedrock asset rejected in Java scene.
        let bed = bedrock_sample([0, 0, 0], [2, 1, 1], vec![1, 2]);
        assert!(
            e.import_asset(token, "bed.mcstructure".into(), bed.clone())
                .is_err()
        );

        // Bedrock scene accepts Bedrock asset and rejects Java asset.
        let (mut be, _) = Editor::open(bed.clone(), i32::MIN, i32::MAX).unwrap();
        let bmeta = be
            .import_asset(be.token, "bed.mcstructure".into(), bed)
            .unwrap();
        assert_eq!(bmeta.platform, "bedrock");
        assert_eq!(bmeta.block_count, 2);
        let jframe = java_asset_frame(
            "schem",
            [1, 1, 1],
            [0, 0, 0],
            json!([{"id": "minecraft:air"}, {"id": "minecraft:stone"}]),
            &[1],
            &[],
        );
        assert!(be.import_asset(be.token, "j.schem".into(), jframe).is_err());
    }

    #[test]
    fn place_commit_undo_remove_asset_reopen_and_conflicts() {
        let mut e = demo();
        let frame = java_asset_frame(
            "litematic",
            [2, 1, 1],
            [-10, 5, -7],
            json!([
                {"id": "minecraft:air"},
                {"id": "minecraft:oak_stairs", "properties": {"facing": "north", "half": "bottom", "shape": "straight"}}
            ]),
            &[1, 0],
            &[],
        );
        let meta = e
            .import_asset(e.token, "stair.litematic".into(), frame)
            .unwrap();

        // Preview placing at [-1, 80, 0] with 90 deg CW + X mirror.
        let preview = e
            .run(
                e.token,
                Action::Tool {
                    tool: Tool::Place {
                        asset_id: meta.id,
                        asset_version: meta.version,
                        target: [-1, 80, 0],
                        anchor: [0, 0, 0],
                        orientation: serde_json::from_value(
                            json!({"rotation": 90, "mirror": "x", "include_air": false}),
                        )
                        .unwrap(),
                        empty: true,
                    },
                },
            )
            .unwrap();
        let status = preview.edit.unwrap();
        assert_eq!(status.pending, 1);
        let stats = status.placement.unwrap();
        assert_eq!(stats.added, 1);
        assert_eq!(stats.skipped, 1);
        assert_eq!(stats.conflicts, 0);

        // Commit, remove asset, export, reopen, undo/redo still work independently.
        e.run(e.token, Action::Commit).unwrap();
        e.remove_asset(e.token, meta.id).unwrap();
        let saved = e.export(e.token).unwrap();
        let (mut reopened, view) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
        assert!(view.edit.unwrap().undo);
        reopened.run(reopened.token, Action::Undo).unwrap();
        reopened.run(reopened.token, Action::Redo).unwrap();

        // Re-import & verify protection box rejects entire batch atomically.
        let meta2 = e
            .import_asset(
                e.token,
                "stair2.schem".into(),
                java_asset_frame(
                    "schem",
                    [2, 1, 1],
                    [0, 0, 0],
                    json!([{"id": "minecraft:air"}, {"id": "minecraft:stone"}]),
                    &[1, 1],
                    &[],
                ),
            )
            .unwrap();
        e.run(
            e.token,
            Action::Protect {
                min: [1, 80, 0],
                max: [1, 80, 0],
            },
        )
        .unwrap();
        let err = e.run(
            e.token,
            Action::Tool {
                tool: Tool::Place {
                    asset_id: meta2.id,
                    asset_version: meta2.version,
                    target: [0, 80, 0],
                    anchor: [0, 0, 0],
                    orientation: Default::default(),
                    empty: false,
                },
            },
        );
        assert!(err.is_err());
    }
}
