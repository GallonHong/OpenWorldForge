//! A bounded review of an immutable copy. References are X-fastest source slots,
//! never positions in a filtered display list. The UI and MCP share this reducer.
use owf_world::recognition::{Candidate, Scene, recognize_cancellable, split_cancellable};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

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
    pub ids: Vec<String>,
    pub slots: Vec<usize>,
    pub automatic: bool,
}
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub parent: Option<String>,
    pub cells: Vec<usize>,
    pub evidence: Vec<String>,
    pub reasons: Vec<String>,
    pub manual: bool,
    pub incomplete: bool,
}
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub revision: u32,
    pub candidates: Vec<Item>,
    pub history: Vec<Action>,
    pub can_redo: bool,
}
pub struct Review {
    scene: Scene,
    solid: BTreeSet<usize>,
    view: View,
    future: Vec<Action>,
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
            view: View {
                revision: 0,
                candidates: vec![],
                history: vec![],
                can_redo: false,
            },
            future: vec![],
        };
        let mut log = input.history;
        if log.is_empty() {
            log.push(Action {
                op: "scan".into(),
                ..Default::default()
            });
        }
        if !matches!(log[0].op.as_str(), "scan" | "focus") {
            return Err("恢复记录缺少起始快照".into());
        }
        for a in log {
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
        if action.automatic && (undo || redo) {
            return Err("自动任务不能改写人工历史".into());
        }
        let mut log = self.view.history.clone();
        let mut future = self.future.clone();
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
            revision: revision + 1,
            candidates: next,
            history: log,
            can_redo: !future.is_empty(),
        };
        self.future = future;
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
                    id: id(n),
                    name: c.name,
                    kind: c.kind,
                    parent: under.clone().or_else(|| c.parent.map(id)),
                    cells: c.cells,
                    reasons: c.reasons,
                    incomplete: c.incomplete,
                    evidence: c.evidence,
                    manual: under.is_some() && !a.automatic,
                })
                .collect::<Vec<_>>()
        };
        if a.automatic && indices.iter().any(|&i| items[i].manual) {
            return Err("已人工修正，自动任务不能更改".into());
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
            "scan" => {
                if !slots.is_empty()
                    || !chosen.is_empty()
                    || items.iter().any(|x| x.manual)
                    || a.automatic && step > 1
                {
                    return Err("重扫会丢弃纠错，请使用现有清单".into());
                }
                *items = convert(recognize_cancellable(&self.scene, None, &mut cancel)?, None);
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
                    freeze(t);
                }
            }
            _ => return Err("没有这个识别动作".into()),
        }
        if items.len() > 256 || items.iter().map(|c| c.cells.len()).sum::<usize>() > MAX_REFS {
            return Err("候选数量超出上限，请缩小范围".into());
        }
        for item in items.iter_mut() {
            normalize(&mut item.cells);
            if item.cells.is_empty() || !item.cells.iter().all(|s| self.solid.contains(s)) {
                return Err("对象为空或超出已知方块范围".into());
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
