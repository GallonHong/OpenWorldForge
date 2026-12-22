//! Bedrock export always patches the original payload, never a flattened viewport or slice.
use super::*;
use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellExpectation, CellTarget, CellValue,
    EntityPatchEntry, EntityPatchTarget, LayerTarget, PatchEntry, PatchOptions, StructureError,
    StructureLimits, verify_patch_roundtrip_with_entities,
};
type ExportResult<T> = std::result::Result<T, String>;

pub(super) fn extract_bedrock_entities(source: &[u8]) -> BTreeMap<[i32; 3], entity::EntityPayload> {
    let mut map = BTreeMap::new();
    let Ok(input) = BedrockStructure::from_bytes(source, StructureLimits::default()) else {
        return map;
    };
    let Some(NbtValue::Compound(pos_data)) = input
        .structure_field("palette")
        .and_then(|p| p.field("default"))
        .and_then(|d| d.field("block_position_data"))
    else {
        return map;
    };
    for (k, v) in pos_data {
        let Ok(idx) = k.parse::<usize>() else {
            continue;
        };
        let Ok(at) = input.index_to_world(idx) else {
            continue;
        };
        if let Some(NbtValue::Compound(be_fields)) = v.field("block_entity_data")
            && let Ok(payload) = entity::EntityPayload::from_bedrock_fields(be_fields.clone())
        {
            map.insert(at, payload);
        }
    }
    map
}
use owf_formats::structure::NbtValue;

fn diagnostic(error: StructureError) -> String {
    match error {
        StructureError::ProtectedCell {
            at: Some(p),
            reason,
            ..
        } => {
            let why = match reason {
                "block_entity" => "方块实体或附加数据",
                "secondary_layer" => "含水或其他附加层",
                _ => "不能安全定位的元数据",
            };
            format!("无法导出，{p:?} 涉及{why}。请撤销相关修改或另存工程。")
        }
        StructureError::VerificationFailed { message } => {
            format!("导出回读检查失败，未写入文件。{message}")
        }
        e => format!("无法安全导出此结构。{e}"),
    }
}

impl Editor {
    /// Returns an independently verified copy and the number of net changed primary cells.
    pub fn export_structure(&self, token: u64) -> ExportResult<(Vec<u8>, usize)> {
        if token != self.token {
            return Err("工作区已变化，请重新导出".into());
        }
        if self.pending.is_some() {
            return Err("请先应用或取消预览".into());
        }
        if self.base.source != "bedrock" {
            return Err("仅支持从基岩版结构及其工程副本导出".into());
        }
        let limits = StructureLimits {
            max_palette_len: 8192,
            ..Default::default()
        };
        let options = PatchOptions {
            max_palette_len: limits.max_palette_len,
            ..Default::default()
        };
        let input = BedrockStructure::from_bytes(&self.source, limits).map_err(diagnostic)?;
        let mut indices = BTreeMap::<BlockState, Option<usize>>::new();
        let mut versions = BTreeSet::new();
        for (i, entry) in input.palette().iter().enumerate() {
            versions.insert(entry.version());
            if let Some(state) = entry.to_world_block_state() {
                indices
                    .entry(state)
                    .and_modify(|v| *v = None)
                    .or_insert(Some(i));
            }
        }
        let mut coordinates = self.net_changes(options.max_ops)?;
        let mut desired_bedrock: BTreeMap<[i32; 3], BedrockPaletteEntry> = BTreeMap::new();
        let mut desired_water: BTreeMap<[i32; 3], bool> = BTreeMap::new();
        for effect in &self.effects[..self.history.cursor] {
            for (at, rec) in &effect.bedrock_records {
                desired_bedrock.insert(*at, rec.clone());
            }
            for (at, wet) in &effect.secondary_water {
                desired_water.insert(*at, *wet);
                coordinates.insert(*at);
            }
        }
        if coordinates.len() > options.max_ops {
            return Err("单次结构导出最多包含 65,536 格净修改，请先另存工程".into());
        }
        let uniform_version = versions
            .first()
            .copied()
            .flatten()
            .filter(|&n| versions.len() == 1 && n > 0);
        let mut entries = Vec::with_capacity(coordinates.len());
        let mut primary_checked = Vec::new();
        let mut secondary_edits = Vec::new();
        let mut entity_entries = Vec::new();
        type CheckedEntity = ([i32; 3], Option<Vec<(String, NbtValue)>>);
        let mut entity_checked: Vec<CheckedEntity> = Vec::new();
        for at in coordinates {
            let id = self
                .current
                .grid
                .get(at)
                .copied()
                .ok_or("目标超出结构范围")?;
            let state = &self.current.states[id as usize];
            let old = input.get_cell(at).map_err(diagnostic)?;
            let CellValue::Palette(old_id) = old.primary else {
                return Err(format!("{at:?} 的主层未指定，不能将附加层当作主层覆盖"));
            };
            let entity_diff = self.live_entities.get(&at) != self.base_entities.get(&at);
            if entity_diff {
                match self.live_entities.get(&at) {
                    Some(payload) => {
                        let fields = payload.decode_bedrock().map_err(str::to_owned)?;
                        entity_entries.push(EntityPatchEntry {
                            at,
                            target: EntityPatchTarget::SetBlockEntity(fields.clone()),
                        });
                        entity_checked.push((at, Some(fields)));
                    }
                    None => {
                        entity_entries.push(EntityPatchEntry {
                            at,
                            target: EntityPatchTarget::RemoveBlockEntity,
                        });
                        entity_checked.push((at, None));
                    }
                }
            }
            let old_sec_water = match old.secondary {
                Some(CellValue::Palette(i)) => {
                    input.palette_entry(i).is_some_and(bridge::is_still_water)
                }
                _ => false,
            };
            let has_non_water_sec = match old.secondary {
                Some(CellValue::Palette(i)) => {
                    !input.palette_entry(i).is_some_and(bridge::is_still_water)
                }
                _ => false,
            };
            if has_non_water_sec {
                return Err(format!(
                    "{at:?} 存在非静水附加层，无法安全导出。请撤销相关修改。"
                ));
            }
            let target_wet = desired_water.get(&at).copied().unwrap_or(old_sec_water);
            let sec_changed = target_wet != old_sec_water;
            if old.secondary.is_some_and(|s| s != CellValue::Unspecified)
                && !desired_water.contains_key(&at)
            {
                return Err(format!(
                    "{at:?} 存在含水或其他附加层，无法安全导出。请撤销相关修改。"
                ));
            }

            let primary_changed = self.current.grid.get(at) != self.base.grid.get(at);
            if primary_changed {
                let target = if let Some(exact_rec) = desired_bedrock
                    .get(&at)
                    .filter(|rec| rec.to_world_block_state().as_ref() == Some(state))
                {
                    CellTarget::BedrockRecord(exact_rec.clone())
                } else {
                    match indices.get(state) {
                        Some(Some(index)) => CellTarget::ExistingPaletteIndex(*index),
                        Some(None) => {
                            return Err(format!(
                                "{at:?} 的 {} 对应多条基岩版调色板记录，无法唯一确定",
                                state.id()
                            ));
                        }
                        None => {
                            let simple = matches!(
                                state.id(),
                                "minecraft:air"
                                    | "minecraft:cobblestone"
                                    | "minecraft:glass"
                                    | "minecraft:gold_block"
                            );
                            if state.properties().is_empty() && simple {
                                let Some(version) = uniform_version else {
                                    return Err(format!(
                                        "{at:?} 的原调色板版本不统一，无法新增 {}",
                                        state.id()
                                    ));
                                };
                                CellTarget::BedrockRecord(
                                    BedrockPaletteEntry::new(state.id(), vec![], version)
                                        .map_err(diagnostic)?,
                                )
                            } else {
                                return Err(format!(
                                    "{at:?} 缺少可确认的基岩版记录 {}。请吸取原结构中的方块，或另存工程。",
                                    state.id()
                                ));
                            }
                        }
                    }
                };
                entries.push(PatchEntry {
                    at,
                    layer: LayerTarget::Primary,
                    target,
                    expected_old: Some(CellExpectation::PaletteIndex(old_id)),
                });
                primary_checked.push(at);
            }

            if sec_changed {
                let sec_target = if target_wet {
                    let version = uniform_version.unwrap_or_else(bridge::default_bedrock_version);
                    CellTarget::BedrockRecord(bridge::still_water_record(version))
                } else {
                    CellTarget::Unspecified
                };
                entries.push(PatchEntry {
                    at,
                    layer: LayerTarget::Secondary,
                    target: sec_target,
                    expected_old: None,
                });
                secondary_edits.push((at, target_wet));
            }
        }
        let patch_options = if secondary_edits.is_empty() && entity_entries.is_empty() {
            options
        } else {
            PatchOptions {
                policy: owf_formats::structure::ProtectionPolicy {
                    protect_secondary_layer: secondary_edits.is_empty(),
                    protect_block_entities: entity_entries.is_empty(),
                    ..options.policy
                },
                ..options
            }
        };
        let (bytes, audit) = input
            .apply_patch_with_entities(&entries, &entity_entries, patch_options, || false)
            .map_err(diagnostic)?;
        if audit.primary_changes != primary_checked.len()
            || audit.secondary_changes != secondary_edits.len()
            || audit.entity_changes != entity_entries.len()
        {
            return Err("结构修改数与预期不符，已停止导出".into());
        }
        let entity_coords: Vec<[i32; 3]> = entity_entries.iter().map(|e| e.at).collect();
        verify_patch_roundtrip_with_entities(
            &input,
            &bytes,
            &audit.changed_coords,
            &entity_coords,
            limits,
        )
        .map_err(diagnostic)?;
        // The codec verifies untouched cells. Also verify every changed state, secondary layer, and entity.
        if !entries.is_empty() || !entity_entries.is_empty() {
            let output = BedrockStructure::from_bytes(&bytes, limits).map_err(diagnostic)?;
            let palette: Vec<_> = output
                .palette()
                .iter()
                .map(BedrockPaletteEntry::to_world_block_state)
                .collect();
            for at in &primary_checked {
                let cell = output.get_cell(*at).map_err(diagnostic)?;
                let expected = self
                    .current
                    .grid
                    .get(*at)
                    .and_then(|&id| self.current.states.get(id as usize));
                let actual = match cell.primary {
                    CellValue::Palette(i) => palette[i].as_ref(),
                    CellValue::Unspecified => None,
                };
                if expected.is_none() || expected != actual {
                    return Err(format!("回读 {at:?} 与工程内容不一致，已停止导出"));
                }
            }
            for (at, expected_wet) in &secondary_edits {
                let cell = output.get_cell(*at).map_err(diagnostic)?;
                let actual_wet = match cell.secondary {
                    Some(CellValue::Palette(i)) => {
                        output.palette_entry(i).is_some_and(bridge::is_still_water)
                    }
                    _ => false,
                };
                if actual_wet != *expected_wet {
                    return Err(format!("回读 {at:?} 的含水附加层不一致，已停止导出"));
                }
            }
            for (at, expected_fields) in &entity_checked {
                let actual_fields = output.block_entity_data(*at).map_err(diagnostic)?;
                if actual_fields != expected_fields.as_deref() {
                    return Err(format!("回读 {at:?} 的方块实体数据不一致，已停止导出"));
                }
            }
        }
        Ok((bytes, audit.changed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_formats::structure::{NbtRoot, NbtValue as N, write_le_root};
    fn fixture(guard: bool) -> Vec<u8> {
        fn ints(v: [i32; 3]) -> N {
            N::List {
                elem_type: 3,
                items: v.into_iter().map(N::Int).collect(),
            }
        }
        let extras = if guard {
            vec![(
                "0".into(),
                N::Compound(vec![("custom".into(), N::Long(27))]),
            )]
        } else {
            vec![]
        };
        let palette = N::Compound(vec![
            (
                "block_palette".into(),
                N::List {
                    elem_type: 10,
                    items: vec![N::Compound(
                        BedrockPaletteEntry::new("minecraft:stone", vec![], 18100737)
                            .unwrap()
                            .raw_fields()
                            .to_vec(),
                    )],
                },
            ),
            ("block_position_data".into(), N::Compound(extras)),
        ]);
        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                ("format_version".into(), N::Int(1)),
                ("size".into(), ints([3, 1, 1])),
                ("structure_world_origin".into(), ints([-1, 5, 7])),
                (
                    "structure".into(),
                    N::Compound(vec![
                        (
                            "block_indices".into(),
                            N::List {
                                elem_type: 9,
                                items: vec![
                                    ints([0; 3]),
                                    ints(if guard { [-1, -1, 0] } else { [-1; 3] }),
                                ],
                            },
                        ),
                        (
                            "palette".into(),
                            N::Compound(vec![("default".into(), palette)]),
                        ),
                    ]),
                ),
            ],
        })
        .unwrap()
    }
    fn stage(e: &mut Editor, x: i32, end: i32, id: &str) {
        let stroke = Stroke {
            min: [x, 5, 7],
            max: [end, 5, 7],
            brush: Brush {
                id: id.into(),
                properties: BTreeMap::new(),
            },
            filter: None,
            pattern: Pattern::Fill,
            empty_only: false,
        };
        e.run(e.token, Action::Preview { stroke }).unwrap();
    }
    #[test]
    fn export_is_a_net_diff_and_never_consumes_history() {
        let source = fixture(false);
        let (mut e, _) = Editor::open(source.clone(), 0, 10).unwrap();
        let old = e.token;
        stage(&mut e, -1, 1, "minecraft:glass");
        assert!(e.export_structure(e.token).is_err());
        e.run(e.token, Action::Commit).unwrap();
        assert!(e.export_structure(old).is_err());
        stage(&mut e, 0, 0, "minecraft:stone");
        e.run(e.token, Action::Commit).unwrap();
        let (output, n) = e.export_structure(e.token).unwrap();
        assert_eq!(n, 2);
        let v = owf_formats::decode(&output).unwrap();
        assert_eq!(v.counts[1..], [1, 2]);
        assert_eq!(e.saved, 0);
        for _ in 0..2 {
            e.run(e.token, Action::Undo).unwrap();
        }
        assert_eq!(e.export_structure(e.token).unwrap(), (source, 0));
        e.run(e.token, Action::Redo).unwrap();
        assert_eq!(e.export_structure(e.token).unwrap().1, 3);
    }
    #[test]
    fn entity_and_waterlogged_cells_reject_across_mixed_edits() {
        for (start, end, reason) in [(-1, 0, "方块实体"), (0, 1, "附加层")] {
            let (mut e, _) = Editor::open(fixture(true), 0, 10).unwrap();
            stage(&mut e, start, end, "minecraft:glass");
            e.run(e.token, Action::Commit).unwrap();
            let saved = e.export(e.token).unwrap();
            assert!(e.export_structure(e.token).unwrap_err().contains(reason));
            assert_eq!(e.export(e.token).unwrap(), saved);
        }
    }
    #[test]
    fn repeated_new_materials_share_records_without_guessing_future_indices() {
        let (mut editor, _) = Editor::open(fixture(false), 0, 10).unwrap();
        stage(&mut editor, -1, 1, "minecraft:glass");
        editor.run(editor.token, Action::Commit).unwrap();
        stage(&mut editor, 0, 0, "minecraft:gold_block");
        editor.run(editor.token, Action::Commit).unwrap();
        let (data, count) = editor.export_structure(editor.token).unwrap();
        let result = BedrockStructure::from_bytes(&data, StructureLimits::default()).unwrap();
        assert_eq!(count, 3);
        assert_eq!(result.palette().len(), 3);
        for (x, index) in [(-1, 1), (0, 2), (1, 1)] {
            assert_eq!(
                result.get_cell([x, 5, 7]).unwrap().primary,
                CellValue::Palette(index)
            );
        }
    }
    #[test]
    fn clear_everything_and_reopen_the_export() {
        let (mut e, _) = Editor::open(fixture(false), 0, 10).unwrap();
        stage(&mut e, -1, 1, "minecraft:air");
        e.run(e.token, Action::Commit).unwrap();
        let (data, n) = e.export_structure(e.token).unwrap();
        assert_eq!(n, 3);
        let (mut reopened, frame) = Editor::open(data, 0, 10).unwrap();
        assert!(frame.pages.is_empty());
        stage(&mut reopened, -1, 1, "minecraft:glass");
        reopened.run(reopened.token, Action::Commit).unwrap();
        assert_eq!(reopened.export_structure(reopened.token).unwrap().1, 3);
    }
    #[test]
    fn unconfirmed_java_brush_edit_rejects_export_with_block_id() {
        let (mut e, _) = Editor::open(fixture(false), 0, 10).unwrap();
        let stroke = Stroke {
            min: [0, 5, 7],
            max: [0, 5, 7],
            brush: Brush {
                id: "minecraft:oak_stairs".into(),
                properties: BTreeMap::from([
                    ("facing".into(), Value::Text("north".into())),
                    ("half".into(), Value::Text("bottom".into())),
                    ("shape".into(), Value::Text("straight".into())),
                ]),
            },
            filter: None,
            pattern: Pattern::Fill,
            empty_only: false,
        };
        e.run(e.token, Action::Preview { stroke }).unwrap();
        e.run(e.token, Action::Commit).unwrap();
        let err = e.export_structure(e.token).unwrap_err();
        assert!(err.contains("minecraft:oak_stairs"), "unexpected: {err}");
    }
}
