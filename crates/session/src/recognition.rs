//! A bounded review of an immutable copy. References are X-fastest source slots,
//! never positions in a filtered display list. The UI and MCP share this reducer.
pub mod anchors;
pub mod benchmark;
mod prompts;
mod selection;
pub use selection::{Mask, Target};
mod trace;
use owf_world::recognition::{
    Candidate, Scene, guided_cut_cancellable, guided_incomplete_cancellable, recognize_cancellable,
    split_cancellable,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
pub use trace::MaskTrace;

type Result<T> = std::result::Result<T, String>;
const MAX_ACTIONS: usize = 128;
const MAX_REFS: usize = 524_288;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub min: [i32; 3],
    pub size: [i32; 3],
    pub cells: Vec<(usize, usize)>,
    pub palette: Vec<String>,
    #[serde(default)]
    pub history: Vec<Action>,
}
#[derive(Deserialize, Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Action {
    pub op: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mask: Option<Mask>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor_request: Option<anchors::Request>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin_budget: Option<usize>,
    pub ids: Vec<String>,
    pub slots: Vec<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub negative: Vec<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub shared: Vec<usize>,
    pub automatic: bool,
}
impl Action {
    fn validate_shape(&self) -> Result<()> {
        if (self.op == "mask") != self.mask.is_some()
            || self.mask.is_some() && (self.automatic || !self.ids.is_empty())
        {
            return Err("手选蒙版只能由玩家在当前选区操作".into());
        }
        if let Some(query) = &self.anchor_request {
            if self.op != "guide" || !self.automatic {
                return Err("编号锚点只接受自动引导请求".into());
            }
            query.check(self)?;
        }
        if self
            .pin_budget
            .is_some_and(|n| self.op != "suggest" || !(1..=64).contains(&n))
        {
            return Err("仅自动点建议可指定 1 到 64 个总点数".into());
        }
        if !matches!(self.op.as_str(), "guide" | "mask")
            && (!self.negative.is_empty() || !self.shared.is_empty())
        {
            return Err("排除点和共享点仅用于多点分割".into());
        }
        if matches!(self.op.as_str(), "undo" | "redo")
            && (!self.ids.is_empty() || !self.slots.is_empty())
            || matches!(self.op.as_str(), "confirm" | "merge") && !self.slots.is_empty()
        {
            return Err("此动作不接受额外的点位或对象".into());
        }
        Ok(())
    }
}
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Guidance {
    pub positive: Vec<usize>,
    pub negative: Vec<usize>,
    pub shared: Vec<usize>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
    // Rebuilt by replay. Repeated resampling cannot move the reference
    // boundary. Only a user-supplied set of constraints starts a new run.
    #[serde(skip)]
    anchor: Option<std::sync::Arc<[usize]>>,
}

impl Guidance {
    fn consistent(&self, cells: &[usize]) -> bool {
        self.positive
            .iter()
            .chain(&self.shared)
            .all(|s| cells.binary_search(s).is_ok())
            && self
                .negative
                .iter()
                .all(|s| cells.binary_search(s).is_err())
    }
}
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub floors: Option<usize>,
    pub id: String,
    pub name: String,
    pub kind: String,
    pub parent: Option<String>,
    pub cells: Vec<usize>,
    pub evidence: Vec<String>,
    pub reasons: Vec<String>,
    pub manual: bool,
    pub incomplete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guidance: Option<Guidance>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggested: Option<Guidance>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommended_pins: Option<usize>,
}
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// Read-only overlay for the editor, not additional seeds or a saved mask.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub shared_review: Vec<usize>,
    pub revision: u32,
    pub candidates: Vec<Item>,
    pub history: Vec<Action>,
    /// Stack order: the final entry is the next action to redo.
    #[serde(default)]
    pub redo_history: Vec<Action>,
    pub can_redo: bool,
}
pub struct Review {
    scene: Scene,
    solid: BTreeSet<usize>,
    view: View,
    benchmark_source: Option<benchmark::Source>,
}
fn normalize(cells: &mut Vec<usize>) {
    cells.sort_unstable();
    cells.dedup();
}
impl Review {
    pub fn open(input: Input, mut cancel: impl FnMut() -> bool) -> Result<Self> {
        if input.history.len() > MAX_ACTIONS
            || input.palette.iter().map(String::len).sum::<usize>() > 2_000_000
        {
            return Err("恢复数据超过上限".into());
        }
        let scene = Scene {
            min: input.min,
            size: input.size,
            cells: input.cells,
            palette: input.palette,
        };
        let solid = scene
            .cells
            .iter()
            .filter_map(|&(i, p)| (p > 0).then_some(i))
            .collect();
        let mut out = Self {
            scene,
            solid,
            benchmark_source: None,
            view: View {
                shared_review: vec![],
                revision: 0,
                candidates: vec![],
                history: vec![],
                redo_history: vec![],
                can_redo: false,
            },
        };
        let mut log = input.history;
        if log.is_empty() {
            log.push(Action {
                op: "scan".into(),
                ..Default::default()
            });
        }
        if !matches!(log[0].op.as_str(), "scan" | "focus" | "guide" | "mask") {
            return Err("恢复记录缺少起始快照".into());
        }
        for a in log {
            if matches!(a.op.as_str(), "undo" | "redo") {
                return Err("恢复记录只接受当前分支的操作".into());
            }
            out.apply(out.view.revision, a, &mut cancel)?;
        }
        Ok(out)
    }
    /// Replaying the active branch of history omits undone actions. Never
    /// resurrect an older revision on reconnect after an undo.
    pub fn restore_revision(&mut self, revision: u32) -> Result<()> {
        if revision < self.view.revision || revision > 1_000_000 {
            return Err("断点修订无效".into());
        }
        self.view.revision = revision;
        Ok(())
    }
    /// Verify every pending action against the preceding tentative result.
    /// Never restore candidate payloads from a checkpoint or publish this replay.
    pub fn restore_redo(
        &mut self,
        redo_history: Vec<Action>,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<()> {
        let step = self.view.history.len();
        if redo_history.len() > MAX_ACTIONS - step {
            return Err("恢复的历史和重做记录合计超过上限".into());
        }
        if !redo_history.is_empty() {
            let mut staged = self.view.candidates.clone();
            for (i, action) in redo_history.iter().rev().enumerate() {
                action.validate_shape()?;
                if matches!(action.op.as_str(), "undo" | "redo") {
                    return Err("重做记录不能嵌套撤销或重做".into());
                }
                self.reduce(&mut staged, action, step + i, &mut cancel)?;
            }
        }
        if cancel() {
            return Err("已停止，未恢复重做记录".into());
        }
        self.view.can_redo = !redo_history.is_empty();
        self.view.redo_history = redo_history;
        Ok(())
    }
    pub fn view(&self) -> View {
        self.view.clone()
    }
    pub fn apply(
        &mut self,
        revision: u32,
        action: Action,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<View> {
        if self.view.revision != revision {
            return Err("候选已更新，请先刷新清单".into());
        }
        let undo = action.op == "undo";
        let redo = action.op == "redo";
        action.validate_shape()?;
        if action.automatic && (undo || redo || self.view.redo_history.iter().any(|a| !a.automatic))
        {
            return Err("自动任务不能改写人工历史".into());
        }
        let mut log = self.view.history.clone();
        let mut future = self.view.redo_history.clone();
        let mut next = self.view.candidates.clone();
        if undo {
            if log.len() <= 1 {
                return Err("没有更早的纠错操作".into());
            }
            future.push(log.pop().unwrap());
            next.clear();
            for (i, a) in log.iter().enumerate() {
                self.reduce(&mut next, a, i, &mut cancel)?;
            }
        } else {
            if log.len() >= MAX_ACTIONS {
                return Err("已达到单次复核记录上限，请先保存".into());
            }
            let cmd = if redo {
                future.pop().ok_or("没有可重做的操作")?
            } else {
                future.clear();
                action
            };
            self.reduce(&mut next, &cmd, log.len(), &mut cancel)?;
            log.push(cmd);
        }
        if cancel() {
            return Err("已停止，未应用本次操作".into());
        }
        self.view = View {
            shared_review: vec![],
            revision: revision + 1,
            candidates: next,
            history: log,
            can_redo: !future.is_empty(),
            redo_history: future,
        };
        Ok(self.view())
    }
    fn reduce(
        &self,
        items: &mut Vec<Item>,
        a: &Action,
        step: usize,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<()> {
        if cancel() || a.slots.len() > 4096 || a.ids.len() > 256 {
            return Err("已取消或操作超出预算".into());
        }
        let chosen: BTreeSet<_> = a.ids.iter().cloned().collect();
        let slots: BTreeSet<_> = a.slots.iter().copied().collect();
        if chosen.len() != a.ids.len()
            || slots.len() != a.slots.len()
            || !slots.is_subset(&self.solid)
        {
            return Err("重复对象、空格或无效点位".into());
        }
        let indices = a
            .ids
            .iter()
            .map(|id| {
                items
                    .iter()
                    .position(|i| i.id == *id)
                    .ok_or_else(|| "候选编号不存在".to_owned())
            })
            .collect::<Result<Vec<_>>>()?;
        let id = |n: usize| format!("p{step}_{n}");
        let convert = |proposals: Vec<Candidate>, under: Option<String>| {
            proposals
                .into_iter()
                .enumerate()
                .map(|(n, c)| Item {
                    floors: c.floors,
                    id: id(n),
                    name: c.name,
                    recommended_pins: matches!(c.kind.as_str(), "building" | "unit").then(|| {
                        prompts::recommend(
                            &c.cells,
                            self.scene.size,
                            c.kind == "unit"
                                || c.suggested.as_ref().is_some_and(|s| !s.shared.is_empty()),
                        )
                    }),
                    kind: c.kind,
                    parent: under.clone().or_else(|| c.parent.map(id)),
                    cells: c.cells,
                    reasons: c.reasons,
                    incomplete: c.incomplete,
                    evidence: c.evidence,
                    manual: under.is_some() && !a.automatic,
                    guidance: None,
                    suggested: c.suggested.map(|pins| Guidance {
                        anchor: None,
                        positive: pins.positive,
                        negative: pins.negative,
                        shared: pins.shared,
                        edited: false,
                    }),
                })
                .collect::<Vec<_>>()
        };
        if a.automatic && indices.iter().any(|&i| items[i].manual) {
            return Err("已人工修正，自动任务不能更改".into());
        }
        if indices.iter().any(|&i| items[i].guidance.is_some()) {
            if indices
                .iter()
                .any(|&i| items[i].guidance.is_some() && items[i].reasons.is_empty())
            {
                return Err("多点分割已确认，请先撤销确认再修改".into());
            }
            if !matches!(
                a.op.as_str(),
                "guide" | "suggest" | "confirm" | "add" | "subtract" | "share"
            ) {
                return Err("多点分割不能与其他对象合并或拆分，请调整引导点".into());
            }
            if a.automatic && a.op != "guide" {
                return Err("自动任务只能细化未人工修改的多点分割".into());
            }
            if indices
                .iter()
                .any(|&i| items[i].guidance.is_none() && items[i].manual)
            {
                return Err("共享会更改已人工修正的对象，请另选共享点".into());
            }
        }
        let first = || {
            indices
                .first()
                .copied()
                .ok_or_else(|| "请选择一个对象".to_owned())
        };
        let leaf = |i: usize| {
            !items
                .iter()
                .any(|t| t.parent.as_ref() == Some(&items[i].id))
        };
        let freeze = |t: &mut Item| {
            if !a.automatic {
                t.manual = true;
            }
        };
        match a.op.as_str() {
            "mask" => {
                // Standalone selection sessions must not overwrite a batch or its
                // other candidates. Replaying a frame needs only its source inputs.
                if step != 0 || !items.is_empty() {
                    return Err("请在独立选区内建立手动蒙版".into());
                }
                items.push(self.compose(a, id(0), &mut cancel)?);
            }
            "scan" => {
                if !slots.is_empty()
                    || !chosen.is_empty()
                    || items.iter().any(|x| x.manual || x.guidance.is_some())
                    || a.automatic && step > 1
                {
                    return Err("重扫会丢弃纠错，请使用现有清单".into());
                }
                *items = convert(recognize_cancellable(&self.scene, None, &mut cancel)?, None);
            }
            "suggest" => {
                if a.automatic || indices.len() != 1 || !slots.is_empty() {
                    return Err("请选择一个自动分栋候选生成蒙版".into());
                }
                let mut draft = items[indices[0]].clone();
                let mut pins = if let Some(n) = a.pin_budget {
                    if draft.guidance.is_none()
                        && (draft.manual || draft.recommended_pins.is_none())
                    {
                        return Err("请选择未修改的建筑或单元，也可以在蒙版中补点".into());
                    }
                    prompts::sample(items, indices[0], self.scene.size, n, &mut cancel)?
                } else {
                    draft.suggested.take().ok_or("该候选没有自动引导点")?
                };
                if !pins.consistent(&draft.cells) || draft.manual && draft.guidance.is_none() {
                    return Err("原分栋已修改，请改用手动打点".into());
                }
                if draft.guidance.is_some() {
                    let proposal = guided_cut_cancellable(
                        &self.scene,
                        &pins.positive,
                        &pins.negative,
                        &pins.shared,
                        &mut cancel,
                    )?;
                    let anchor = pins
                        .anchor
                        .get_or_insert_with(|| draft.cells.as_slice().into());
                    // Extra points sampled from a mask are not independent
                    // evidence of ownership. Never let the unconstrained cut
                    // leak through a road or remove a distant wing.
                    let held = proposal.cells != draft.cells
                        && (draft.incomplete
                            || proposal.incomplete
                            || !prompts::local_boundary(anchor, &proposal.cells, self.scene.size));
                    let warning = "补点会改变过大范围或涉及截断，已保留原蒙版。请在漏选处加正点、邻楼加排除点，或扩大选区";
                    if held {
                        if !draft.reasons.iter().any(|r| r == warning) {
                            draft.reasons.insert(0, warning.into());
                        }
                    } else if proposal.cells != draft.cells {
                        draft.cells = proposal.cells;
                        draft.floors = proposal.floors;
                        draft.reasons = proposal.reasons;
                        draft.name = proposal.name;
                        draft.kind = proposal.kind;
                        draft.evidence = proposal.evidence;
                    } else if proposal.incomplete && !draft.incomplete {
                        draft.incomplete = true;
                        draft.reasons.extend(proposal.reasons);
                    }
                    draft.recommended_pins = Some(prompts::recommend(
                        &draft.cells,
                        self.scene.size,
                        !pins.shared.is_empty() || draft.kind == "unit",
                    ));
                    draft.guidance = Some(pins);
                    draft.manual = true;
                    if draft.reasons.is_empty() {
                        draft.reasons.push("补点后的结果需要人工确认".into());
                    }
                    items[indices[0]] = draft;
                } else {
                    // Copy the exact scan proposal first. Subsequent clicks refine
                    // a detached mask; the original candidate remains untouched.
                    draft.id = id(0);
                    draft.parent = None;
                    draft.suggested = None;
                    draft.guidance = Some(pins);
                    draft.manual = true;
                    draft.reasons.push("自动引导蒙版需要人工确认".into());
                    items.push(draft);
                }
            }
            "guide" => {
                if indices.len() > 1 {
                    return Err("一次只能细化一个多点分割对象".into());
                }
                let target = indices.first().copied();
                if let Some(i) = target {
                    let guidance = items[i]
                        .guidance
                        .as_ref()
                        .ok_or("只能细化已有的多点分割对象")?;
                    if guidance.edited || !leaf(i) || items[i].parent.is_some() {
                        return Err("已有手工补扣或共享，请先撤销这些修改再细化".into());
                    }
                }
                // The solver validates all three groups together, including
                // duplicates, known solid membership and the 64-point cap.
                let mut pins = Guidance {
                    anchor: None,
                    positive: a.slots.clone(),
                    negative: a.negative.clone(),
                    shared: a.shared.clone(),
                    edited: false,
                };
                let mut c = if let Some(query) = &a.anchor_request {
                    self.point(items, target, query, &mut pins, &mut cancel)?
                } else {
                    guided_cut_cancellable(
                        &self.scene,
                        &a.slots,
                        &a.negative,
                        &a.shared,
                        &mut cancel,
                    )?
                };
                c.reasons.push("多点分割结果需人工确认".into());
                let item = Item {
                    floors: c.floors,
                    id: target.map_or_else(|| id(0), |i| items[i].id.clone()),
                    recommended_pins: Some(prompts::recommend(
                        &c.cells,
                        self.scene.size,
                        !pins.shared.is_empty() || c.kind == "unit",
                    )),
                    name: c.name,
                    kind: c.kind,
                    parent: None,
                    cells: c.cells,
                    reasons: c.reasons,
                    evidence: c.evidence,
                    incomplete: c.incomplete,
                    manual: !a.automatic,
                    suggested: None,
                    guidance: Some(pins),
                };
                if let Some(i) = target {
                    items[i] = item;
                } else {
                    items.push(item);
                }
            }
            "focus" => {
                if slots.len() != 1 || !chosen.is_empty() {
                    return Err("请点选一个内饰方块".into());
                }
                let proposals = recognize_cancellable(&self.scene, Some(a.slots[0]), &mut cancel)?;
                let fresh = convert(proposals, None);
                if fresh.is_empty() {
                    return Err("此处未发现独立构件".into());
                }
                if items
                    .iter()
                    .any(|t| t.kind == fresh[0].kind && t.cells == fresh[0].cells)
                {
                    return Err("该对象已在候选清单中".into());
                }
                items.extend(fresh);
            }
            "split" => {
                let k = first()?;
                if chosen.len() != 1 || !leaf(k) || slots.len() < 2 || slots.len() > 32 {
                    return Err("请选一个末级对象和 2 至 32 个主体点".into());
                }
                let parts = split_cancellable(&self.scene, &items[k].cells, &a.slots, &mut cancel)?;
                let mut children = convert(parts, Some(items[k].id.clone()));
                if items[k].kind == "space" {
                    for child in &mut children {
                        child.kind = "space".into();
                    }
                }
                if items[k].incomplete {
                    for child in &mut children {
                        child.incomplete = true;
                        child.reasons.push("上级取样范围截断，请重新框选".into());
                    }
                }
                freeze(&mut items[k]);
                items.extend(children);
            }
            "merge" => {
                let k = first()?;
                if indices.len() < 2
                    || indices.iter().any(|&i| {
                        !leaf(i)
                            || items[i].parent != items[k].parent
                            || items[i].kind != items[k].kind
                    })
                {
                    return Err("只能合并同层、同类且没有子项的对象".into());
                }
                let mut joined = items[k].clone();
                for &i in &indices[1..] {
                    joined.cells.extend(&items[i].cells);
                    joined.incomplete |= items[i].incomplete;
                    joined.reasons.extend(items[i].reasons.iter().cloned());
                }
                joined
                    .reasons
                    .push("合并后范围已变化，需复核合并对象或重新分区".into());
                joined.reasons.sort();
                joined.reasons.dedup();
                joined
                    .evidence
                    .push(format!("合并 {} 个单元", indices.len()));
                freeze(&mut joined);
                items.retain(|t| !chosen.contains(&t.id));
                items.push(joined);
            }
            "confirm" => {
                if a.automatic || indices.len() != 1 {
                    return Err("仅允许人工逐项复核".into());
                }
                let t = &mut items[first()?];
                if t.incomplete {
                    return Err("范围不完整，请补充源数据或重新框选".into());
                }
                t.reasons.clear();
                t.manual = true;
            }
            "add" | "subtract" | "share" => {
                let k = first()?;
                if slots.is_empty()
                    || (a.op == "share" && indices.len() < 2)
                    || (a.op != "share" && indices.len() != 1)
                    || indices.iter().any(|&i| items[i].parent != items[k].parent)
                {
                    return Err("请指定同层候选与要调整的实心格".into());
                }
                for &i in &indices {
                    let t = &mut items[i];
                    let changed = a.op == "subtract"
                        || slots.iter().any(|s| t.cells.binary_search(s).is_err());
                    if a.op == "subtract" {
                        if slots.iter().any(|s| t.cells.binary_search(s).is_err()) {
                            return Err("点位不属于该候选".into());
                        }
                        t.cells.retain(|s| !slots.contains(s));
                    } else {
                        t.cells.extend(&slots);
                    }
                    if changed {
                        // Evidence applies to the old geometry only, even when
                        // this edit came from an automated tool.
                        let reason = "方块归属变更，需重新核对范围";
                        if !t.reasons.iter().any(|r| r == reason) {
                            t.reasons.push(reason.into());
                        }
                    }
                    if let Some(guidance) = &mut t.guidance {
                        guidance.edited = true;
                        normalize(&mut t.cells);
                        if changed
                            && !t.incomplete
                            && guided_incomplete_cancellable(&self.scene, &t.cells, &mut cancel)?
                        {
                            t.incomplete = true;
                            t.reasons
                                .push("手工调整触及未观测范围，请补充源数据或撤销修改".into());
                        }
                    }
                    freeze(t);
                }
            }
            _ => return Err("没有这个识别动作".into()),
        }
        if items.len() > 256 || items.iter().map(|c| c.cells.len()).sum::<usize>() > MAX_REFS {
            return Err("候选数量超出上限，请缩小范围".into());
        }
        for item in items.iter_mut() {
            if item.manual
                || matches!(
                    a.op.as_str(),
                    "add" | "subtract" | "share" | "merge" | "split"
                ) && a.ids.contains(&item.id)
            {
                item.suggested = None;
            }
            normalize(&mut item.cells);
            if item.cells.is_empty() || !item.cells.iter().all(|s| self.solid.contains(s)) {
                return Err("对象为空或超出已知方块范围".into());
            }
            if item
                .guidance
                .as_ref()
                .is_some_and(|g| !g.consistent(&item.cells))
            {
                return Err("不能移除正点或共享点，也不能补回排除点，请调整引导点".into());
            }
        }
        let by_id: BTreeMap<_, _> = items.iter().map(|t| (&t.id, t)).collect();
        for t in items.iter() {
            if let Some(p) = &t.parent {
                let parent = by_id.get(p).ok_or("找不到上级对象")?;
                if !t
                    .cells
                    .iter()
                    .all(|s| parent.cells.binary_search(s).is_ok())
                {
                    return Err("操作超出上级范围，请先调整上级或子项".into());
                }
            }
        }
        Ok(())
    }
}
