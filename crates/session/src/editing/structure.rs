//! Bedrock export always patches the original payload, never a flattened viewport or slice.
use super::*;
use owf_formats::structure::{
    BedrockPaletteEntry, BedrockStructure, CellExpectation, CellTarget, CellValue, LayerTarget,
    PatchEntry, PatchOptions, StructureError, StructureLimits, verify_patch_roundtrip,
};
type ExportResult<T> = std::result::Result<T, String>;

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
        // Base palette indices are stable in this session but unrelated to raw NBT indices.
        let mut coordinates = BTreeSet::new();
        for effect in &self.effects[..self.history.cursor] {
            for &at in &effect.cells {
                if self.current.grid.get(at) != self.base.grid.get(at) {
                    coordinates.insert(at);
                    if coordinates.len() > options.max_ops {
                        return Err("单次结构导出最多包含 65,536 格净修改，请先另存工程".into());
                    }
                }
            }
        }
        let mut entries = Vec::with_capacity(coordinates.len());
        for at in coordinates {
            let id = tools::known(&self.current, at).ok_or("目标超出结构范围")?;
            let state = &self.current.states[id as usize];
            let old = input.get_cell(at).map_err(diagnostic)?;
            let CellValue::Palette(old_id) = old.primary else {
                return Err(format!("{at:?} 的主层未指定，不能将附加层当作主层覆盖"));
            };
            if old.secondary.is_some_and(|s| s != CellValue::Unspecified) {
                return Err(format!(
                    "{at:?} 存在含水或其他附加层，无法安全导出。请撤销相关修改。"
                ));
            }
            let target = match indices.get(state) {
                Some(Some(index)) => CellTarget::ExistingPaletteIndex(*index),
                Some(None) => {
                    return Err(format!(
                        "{at:?} 的 {} 对应多条基岩版调色板记录，无法唯一确定",
                        state.id()
                    ));
                }
                None => {
                    // Only explicit, property-free Bedrock blocks with a single known source version.
                    // No conversion of Java variants, numeric orientations, or block entities.
                    let version = versions
                        .first()
                        .copied()
                        .flatten()
                        .filter(|&n| versions.len() == 1 && n > 0);
                    let simple = matches!(
                        state.id(),
                        "minecraft:air"
                            | "minecraft:cobblestone"
                            | "minecraft:glass"
                            | "minecraft:gold_block"
                    );
                    let Some(version) = version.filter(|_| state.properties().is_empty() && simple)
                    else {
                        return Err(format!(
                            "{at:?} 缺少可确认的基岩版记录 {}。请吸取原结构中的方块，或另存工程。",
                            state.id()
                        ));
                    };
                    // Only source indices are stable. The codec owns additions and deduplication.
                    CellTarget::BedrockRecord(
                        BedrockPaletteEntry::new(state.id(), vec![], version)
                            .map_err(diagnostic)?,
                    )
                }
            };
            entries.push(PatchEntry {
                at,
                layer: LayerTarget::Primary,
                target,
                expected_old: Some(CellExpectation::PaletteIndex(old_id)),
            });
        }
        let (bytes, audit) = input
            .apply_patch(&entries, options, || false)
            .map_err(diagnostic)?;
        if audit.changed != entries.len() || audit.secondary_changes != 0 {
            return Err("结构修改数与预期不符，已停止导出".into());
        }
        verify_patch_roundtrip(&input, &bytes, &audit.changed_coords, limits)
            .map_err(diagnostic)?;
        // The codec verifies untouched cells. Also verify every changed state and its other layer.
        if !entries.is_empty() {
            let output = BedrockStructure::from_bytes(&bytes, limits).map_err(diagnostic)?;
            let palette: Vec<_> = output
                .palette()
                .iter()
                .map(BedrockPaletteEntry::to_world_block_state)
                .collect();
            for entry in &entries {
                let at = entry.at;
                let cell = output.get_cell(at).map_err(diagnostic)?;
                let expected = self
                    .current
                    .grid
                    .get(at)
                    .and_then(|&id| self.current.states.get(id as usize));
                let actual = match cell.primary {
                    CellValue::Palette(i) => palette[i].as_ref(),
                    CellValue::Unspecified => None,
                };
                if expected.is_none()
                    || expected != actual
                    || cell.secondary != input.get_cell(at).map_err(diagnostic)?.secondary
                {
                    return Err(format!("回读 {at:?} 与工程内容不一致，已停止导出"));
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
}
