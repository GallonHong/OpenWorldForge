//! Explicit, local-only export of the confirmed branch. Unobserved cells never
//! appear in the input and a non-member is not automatically a negative label.
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaskTrace {
    schema: &'static str,
    revision: u32,
    candidate_id: String,
    kind: String,
    min: [i32; 3],
    size: [i32; 3],
    indexing: &'static str,
    palette: Vec<String>,
    cells: Vec<(usize, usize)>,
    steps: Vec<Interaction>,
    confirmed_slots: Vec<usize>,
    unlabelled: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Interaction {
    step: usize,
    action: String,
    source: &'static str,
    positive: Vec<[i32; 3]>,
    negative: Vec<[i32; 3]>,
    shared: Vec<[i32; 3]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    edited_points: Vec<[i32; 3]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    other_owners: Vec<String>,
    added: Vec<usize>,
    removed: Vec<usize>,
}

impl MaskTrace {
    /// Keep the labels on observed source slots, including out-of-mask
    /// neighbours. Never attach raw block entity bytes to a training trace.
    pub fn check_migration(
        &self,
        restricted: &[(usize, String)],
        stripped: &[(usize, String)],
        entity_types: &[(usize, String)],
    ) -> Result<()> {
        if restricted.is_empty() && stripped.is_empty() && entity_types.is_empty() {
            return Ok(());
        }
        let solids: BTreeSet<_> = self
            .cells
            .iter()
            .filter(|(_, p)| *p != 0)
            .map(|(s, _)| *s)
            .collect();
        for fields in [restricted, stripped, entity_types] {
            let mut seen = BTreeSet::new();
            if fields.len() > solids.len()
                || fields.iter().any(|(slot, text)| {
                    !solids.contains(slot)
                        || !seen.insert(*slot)
                        || text.is_empty()
                        || text.len() > 512
                        || text.chars().any(char::is_control)
                })
            {
                return Err("标注迁移信息含无效或重复的方块编号或标签".into());
            }
        }
        let blocked: BTreeSet<_> = restricted.iter().map(|(s, _)| *s).collect();
        if self.confirmed_slots.iter().any(|s| blocked.contains(s))
            || stripped.iter().any(|(s, _)| blocked.contains(s))
        {
            return Err("已确认的标注不能包含受阻方块".into());
        }
        Ok(())
    }
}

impl Review {
    pub fn mask_trace(
        &self,
        id: &str,
        revision: u32,
        cancel: impl FnMut() -> bool,
    ) -> Result<MaskTrace> {
        self.replay_mask_trace(id, revision, cancel, |_, _, _, _| Ok(()))
    }

    /// Observe the actual per-action candidates before converting slots into
    /// world positions. Callers must discard intermediate results on any error.
    pub(super) fn replay_mask_trace(
        &self,
        id: &str,
        revision: u32,
        mut cancel: impl FnMut() -> bool,
        mut visit: impl FnMut(usize, &'static str, &Action, &Item) -> Result<()>,
    ) -> Result<MaskTrace> {
        if self.view.revision != revision {
            return Err("标注已更新，请重新选择".into());
        }
        let current = self
            .view
            .candidates
            .iter()
            .find(|c| c.id == id)
            .ok_or("未找到该蒙版")?;
        if current.guidance.is_none()
            || !current.manual
            || current.incomplete
            || !current.reasons.is_empty()
        {
            return Err("仅可导出已人工确认且范围完整的三维蒙版".into());
        }
        let [width, _, depth] = self.scene.size.map(|v| v as usize);
        let at = |i: &usize| {
            let offset = [*i % width, *i / width / depth, *i / width % depth];
            std::array::from_fn(|k| self.scene.min[k] + offset[k] as i32)
        };
        let mut items = Vec::new();
        let mut steps = Vec::new();
        let mut previous = BTreeSet::new();
        let mut changes = 0;
        for (step, a) in self.view.history.iter().enumerate() {
            if cancel() {
                return Err("已取消导出".into());
            }
            self.reduce(&mut items, a, step, &mut cancel)?;
            let Some(candidate) = items.iter().find(|c| c.id == id) else {
                continue;
            };
            let Some(g) = &candidate.guidance else {
                return Err("指导来源已改变，请新建蒙版".into());
            };
            if !(a.ids.iter().any(|i| i == id)
                || steps.is_empty() && matches!(a.op.as_str(), "guide" | "suggest"))
            {
                continue;
            }
            let cells = candidate.cells.iter().copied().collect::<BTreeSet<_>>();
            let added: Vec<_> = cells.difference(&previous).copied().collect();
            let removed: Vec<_> = previous.difference(&cells).copied().collect();
            changes += added.len() + removed.len();
            if changes > 1_048_576 {
                return Err("本次蒙版变化记录过长，请分批导出".into());
            }
            let source = if a.automatic || a.op == "suggest" {
                "automatic"
            } else {
                "human"
            };
            visit(step, source, a, candidate)?;
            steps.push(Interaction {
                step,
                action: a.op.clone(),
                source,
                positive: g.positive.iter().map(at).collect(),
                negative: g.negative.iter().map(at).collect(),
                shared: g.shared.iter().map(at).collect(),
                edited_points: if matches!(a.op.as_str(), "add" | "subtract" | "share") {
                    a.slots.iter().map(at).collect()
                } else {
                    vec![]
                },
                other_owners: if a.op == "share" {
                    a.ids.iter().filter(|s| s.as_str() != id).cloned().collect()
                } else {
                    vec![]
                },
                added,
                removed,
            });
            previous = cells;
        }
        if steps
            .last()
            .is_none_or(|s| s.action != "confirm" || s.source != "human")
            || previous.into_iter().ne(current.cells.iter().copied())
            || cancel()
        {
            return Err("标注回放与当前确认结果不一致".into());
        }
        Ok(MaskTrace {
            schema: "owf-guided-mask-v1",
            revision,
            candidate_id: id.into(),
            kind: current.kind.clone(),
            min: self.scene.min,
            size: self.scene.size,
            indexing: "x + sizeX * (z + sizeZ * y)",
            palette: self.scene.palette.clone(),
            cells: self.scene.cells.clone(),
            steps,
            confirmed_slots: current.cells.clone(),
            unlabelled: "unobserved-or-unreviewed",
        })
    }
}
