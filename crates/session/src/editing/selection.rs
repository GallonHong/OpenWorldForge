//! IPC carries a recipe. Masks displayed in the viewport are never accepted as write authority.
use super::*;
use owf_world::{
    selection_set::{Area, Mode, Resolved, resolve},
    tools::ToolError,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Spec {
    active_box_id: u32,
    ops: Vec<Op>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Op {
    id: u32,
    mode: String,
    min: [i32; 3],
    max: [i32; 3],
    non_air_only: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mask {
    page: [i32; 3],
    count: usize,
    non_air_count: usize,
    slots: Vec<u16>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measurement {
    active_box_id: u32,
    page_masks: Vec<Mask>,
    total_cells: usize,
    non_air_cells: usize,
    bounds: Option<[[i32; 3]; 2]>,
    conflict: Option<[i32; 3]>,
}
impl Editor {
    /// A hand-picked set is a request, never proof that a cell is readable.
    /// Keep gaps and neighbouring street furniture out of transforms.
    pub(super) fn exact_solids(&self, points: &[[i32; 3]]) -> Result<(Box3i, Selection)> {
        if points.is_empty() || points.len() > MAX_CELLS {
            return Err("请选择 1 到 65,536 个实心方块");
        }
        let selected =
            Selection::from_coords(points.iter().copied(), Budget::new(MAX_CELLS, MAX_CELLS))
                .map_err(|_| "精确选区超出预算")?;
        if selected.len() != points.len() {
            return Err("选区含重复位置");
        }
        let bounds = selected.bounds().ok_or("选区为空")?;
        bounds
            .check_scan_budget(MAX_CELLS)
            .map_err(|_| "组的外框超过单件 65,536 格预算")?;
        if bounds.min()[1] < self.low || bounds.max()[1] > self.high {
            return Err("组超出可见高度，请先恢复显示");
        }
        for &p in points {
            if tools::known_allowing_managed(&self.current, &self.live_entities, p)
                .is_none_or(|id| id == 0)
            {
                return Err("组内有空气、未载入或不可安全读取的方块");
            }
        }
        Ok((bounds, selected))
    }
    pub(super) fn resolve_selection(
        &self,
        spec: &Spec,
    ) -> std::result::Result<Resolved, (&'static str, Option<[i32; 3]>)> {
        let mut ids = BTreeSet::new();
        if spec.ops.len() > 64 {
            return Err(("组合选区最多 64 步", None));
        }
        let mut recipe = Vec::new();
        for op in &spec.ops {
            if op.id == 0 || !ids.insert(op.id) {
                return Err(("选框编号重复或无效", None));
            }
            let bounds = Box3i::from_corners(op.min, op.max);
            if bounds.min()[1] < self.low || bounds.max()[1] > self.high {
                return Err(("选区超出可见高度", None));
            }
            let mode = match op.mode.as_str() {
                "replace" => Mode::Replace,
                "add" => Mode::Add,
                "subtract" => Mode::Subtract,
                _ => return Err(("无法识别选区模式", None)),
            };
            recipe.push(Area {
                bounds,
                mode,
                non_air_only: op.non_air_only,
            });
        }
        if !ids.contains(&spec.active_box_id) {
            return Err(("找不到活动框", None));
        }
        resolve(
            &recipe,
            Budget::new(4 * MAX_CELLS, MAX_CELLS),
            |at| {
                tools::known_allowing_managed(&self.current, &self.live_entities, at)
                    .map(|id| !self.current.states[id as usize].is_air())
            },
            || false,
        )
        .map_err(|e| match e {
            ToolError::UnknownBlock { at } => (
                tools::java_loss(&self.current, at)
                    .unwrap_or("选区包含未载入的格子或受保护的方块实体"),
                Some(at),
            ),
            ToolError::ScanBudgetExceeded { .. } => ("组合选区累计扫描超过 262,144 格", None),
            ToolError::OutputBudgetExceeded { .. } => ("选区超过 65,536 格", None),
            _ => ("选区请求无效或已取消", None),
        })
    }
    pub fn selection_probe(
        &self,
        token: u64,
        spec: &Spec,
    ) -> std::result::Result<Measurement, String> {
        if token != self.token || self.pending.is_some() {
            return Err("工作区已变化或仍有预览，请重新选择".into());
        }
        let resolved = self.resolve_selection(spec).map_err(|(err, at)| match at {
            Some([x, y, z]) => format!("{err}（{x}, {y}, {z}）"),
            None => err.into(),
        })?;
        let guard = self
            .history
            .protected
            .and_then(|[a, b]| Box3i::new(a, b).ok());
        let mut page_masks: Vec<Mask> = Vec::new();
        let mut conflict = None;
        for at in resolved.cells.iter() {
            if conflict.is_none() && guard.is_some_and(|g| g.contains(at)) {
                conflict = Some(at);
            }
            let (page, slot) = split(at);
            if page_masks.last().is_none_or(|p| p.page != page) {
                page_masks.push(Mask {
                    page,
                    count: 0,
                    non_air_count: 0,
                    slots: vec![],
                });
            }
            let mask = page_masks.last_mut().expect("nonempty mask");
            mask.count += 1;
            mask.non_air_count += usize::from(resolved.non_air.contains(at));
            mask.slots.push(slot);
        }
        Ok(Measurement {
            active_box_id: spec.active_box_id,
            page_masks,
            conflict,
            total_cells: resolved.cells.len(),
            non_air_cells: resolved.non_air.len(),
            bounds: resolved.cells.bounds().map(|b| [b.min(), b.max()]),
        })
    }
    pub(super) fn chosen(&mut self, spec: &Spec) -> Result<(Box3i, Selection)> {
        let resolved = self.resolve_selection(spec).map_err(|(err, at)| {
            self.instance_conflict = at;
            err
        })?;
        let b = resolved.cells.bounds().ok_or("选区没有选中任何格子")?;
        if b.size().into_iter().any(|n| n > i32::MAX as u64) {
            return Err("选区跨度超过坐标上限");
        }
        Ok((b, resolved.cells))
    }
    pub(super) fn mask_patch(&mut self, spec: &Spec, stroke: &Stroke) -> Result<Patch> {
        if !matches!(stroke.pattern, Pattern::Fill) {
            return Err("组合选区仅支持填充、匹配替换和删除");
        }
        let (_, sel) = self.chosen(spec)?;
        if let Some(at) = sel
            .iter()
            .find(|at| tools::known(&self.current, *at).is_none())
        {
            self.instance_conflict = Some(at);
            return Err("选区包含不可改写的方块实体");
        }
        let batch = stroke.batch(&self.current, &sel)?;
        if batch.is_empty() {
            return Err("没有匹配的变化");
        }
        Ok(Patch::from_batch(batch))
    }
}
