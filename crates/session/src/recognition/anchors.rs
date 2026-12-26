//! Numbered solid anchors for a single, immutable extraction snapshot.
//! IDs are one-based X-fast slots. No projection, raw paths or caller-provided
//! geometry participate in the solve. Suggestions are never approval evidence.
use super::prompts::{self, at, total};
use super::*;
use serde_json::{Value, json};
mod questions;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_fill: Option<usize>,
}

impl Request {
    pub(super) fn check(&self, action: &Action) -> Result<()> {
        let count = action.slots.len() + action.negative.len() + action.shared.len();
        if action.slots.is_empty()
            || count > 64
            || self.auto_fill.is_some_and(|b| !(count..=64).contains(&b))
        {
            return Err("至少一个正点，自动补点目标须包含已有三类点且总计不超过 64".into());
        }
        Ok(())
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Anchor {
    id: usize,
    role: &'static str,
    part: &'static str,
    at_pct: [i32; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
}

fn find(items: &[Item], id: &str, mask: bool) -> Result<usize> {
    items
        .iter()
        .position(|t| t.id == id && t.guidance.is_some() == mask)
        .ok_or_else(|| {
            if mask {
                "请使用 point 返回的蒙版编号".into()
            } else {
                "目标应为 observe 返回的原始候选编号".into()
            }
        })
}
fn pct(p: [i32; 3], size: [i32; 3]) -> [i32; 3] {
    std::array::from_fn(|k| {
        if size[k] == 1 {
            50
        } else {
            p[k] * 100 / (size[k] - 1)
        }
    })
}
fn extent(slots: &[usize], size: [i32; 3]) -> ([i32; 3], [i32; 3]) {
    let (mut lo, mut hi) = (size, [0; 3]);
    for &s in slots {
        let p = at(s, size);
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    (lo, hi)
}
fn descriptor(item: &Item, size: [i32; 3]) -> Value {
    let (lo, hi) = extent(&item.cells, size);
    let dims: [i32; 3] = std::array::from_fn(|k| hi[k] - lo[k] + 1);
    let center: [i32; 3] = std::array::from_fn(|k| (lo[k] + hi[k]) / 2);
    json!({"id":item.id,"kind":item.kind,"parent":item.parent,"count":item.cells.len(),
        "floors":item.floors, "reasons":item.reasons.iter().take(3).collect::<Vec<_>>(),
        "centerPct":pct(center,size),"sizeXYZ":dims,
        "status":if item.incomplete {"truncated"} else if !item.reasons.is_empty() {"pending"} else {"complete"}})
}
fn anchor(
    s: usize,
    size: [i32; 3],
    role: &'static str,
    part: &'static str,
    owner: Option<&str>,
) -> Anchor {
    Anchor {
        id: s + 1,
        role,
        part,
        at_pct: pct(at(s, size), size),
        owner: owner.map(str::to_owned),
    }
}

fn adjacent(slot: usize, size: [i32; 3], mut visit: impl FnMut(usize)) {
    let p = at(slot, size);
    let [w, _, d] = size.map(|k| k as usize);
    for (axis, step) in [1, w * d, w].into_iter().enumerate() {
        if p[axis] > 0 {
            visit(slot - step);
        }
        if p[axis] + 1 < size[axis] {
            visit(slot + step);
        }
    }
}

// Rank actual face-connected patches, then pick their nearest solid to
// the centre. A bounding-box midpoint could be empty in an L-shaped wing.
fn patches(mut slots: BTreeSet<usize>, size: [i32; 3]) -> Vec<(usize, usize)> {
    let mut out = vec![];
    while let Some(start) = slots.pop_first() {
        let mut region = vec![start];
        let mut cursor = 0;
        let mut center = [0i64; 3];
        while cursor < region.len() {
            let s = region[cursor];
            cursor += 1;
            for (sum, x) in center.iter_mut().zip(at(s, size)) {
                *sum += x as i64;
            }
            adjacent(s, size, |j| {
                if slots.remove(&j) {
                    region.push(j)
                }
            });
        }
        let n = region.len() as i64;
        let mid = region
            .iter()
            .min_by_key(|&&s| {
                let p = at(s, size);
                (0..3)
                    .map(|k| (p[k] as i64 * n - center[k]).pow(2))
                    .sum::<i64>()
            })
            .unwrap();
        out.push((region.len(), *mid));
    }
    out.sort_unstable_by_key(|&(n, s)| (std::cmp::Reverse(n), s));
    out
}

fn reference(c: &Item) -> Candidate {
    Candidate {
        floors: c.floors,
        kind: c.kind.clone(),
        name: c.name.clone(),
        parent: None,
        cells: c.cells.clone(),
        reasons: c.reasons.clone(),
        incomplete: c.incomplete,
        evidence: c.evidence.clone(),
        suggested: None,
    }
}
fn as_item(c: &Candidate) -> Item {
    Item {
        floors: c.floors,
        id: String::new(),
        name: String::new(),
        kind: c.kind.clone(),
        parent: None,
        cells: c.cells.clone(),
        evidence: vec![],
        reasons: vec![],
        incomplete: c.incomplete,
        manual: false,
        guidance: None,
        suggested: None,
        recommended_pins: None,
    }
}

fn differences(source: &Item, mask: &Item, size: [i32; 3]) -> (Value, Vec<Anchor>) {
    let mut hints = vec![];
    let diff = |x: &Item, y: &Item| {
        x.cells
            .iter()
            .copied()
            .filter(|i| y.cells.binary_search(i).is_err())
            .collect::<BTreeSet<_>>()
    };
    let added = diff(mask, source);
    let removed = diff(source, mask);
    let stats = json!({"added":added.len(),"removed":removed.len(),"retained":source.cells.len()-removed.len()});
    for (delta, role, label) in [
        (removed, "positive", "原候选内未选区域"),
        (added, "negative", "原候选外扩张区域"),
    ] {
        for (_, s) in patches(delta, size).into_iter().take(4) {
            hints.push(anchor(s, size, role, label, None));
        }
    }
    (stats, hints)
}

// Decompose crop contact and vertical loss without treating either the
// initial scan or a column maximum as a ground-truth roof.
fn boundary(scene: &Scene, source: Option<&Item>, mask: &Item) -> Value {
    let size = scene.size;
    let plane = (size[0] * size[2]) as usize;
    let mut known = vec![false; plane * size[1] as usize];
    for &(s, _) in &scene.cells {
        known[s] = true;
    }
    let mut faces = [0usize; 6];
    let mut gaps = BTreeSet::new();
    for &s in &mask.cells {
        for (k, p) in at(s, size).into_iter().enumerate() {
            faces[2 * k] += usize::from(p == 0);
            faces[2 * k + 1] += usize::from(p + 1 == size[k]);
        }
        adjacent(s, size, |j| {
            if !known[j] {
                gaps.insert(j);
            }
        });
    }
    let contact: BTreeMap<_, _> = ["west", "east", "bottom", "top", "north", "south"]
        .into_iter()
        .zip(faces)
        .filter(|&(_, n)| n != 0)
        .collect();
    let columns=source.map(|c|{
        let mut spans:BTreeMap<usize,(usize,usize)>=BTreeMap::new();
        for &s in &c.cells{
            spans.entry(s%plane).and_modify(|q|q.1=s).or_insert((s,s));
        }
        let missing=|s|mask.cells.binary_search(&s).is_err();
        let top=spans.values().filter(|&&(_,s)|missing(s)).count();
        let bottom=spans.values().filter(|&&(s,_)|missing(s)).count();
        let extra=mask.cells.iter().map(|s|s%plane).filter(|s|!spans.contains_key(s)).collect::<BTreeSet<_>>();
        json!({"reference":spans.len(),"missingTop":top,"missingBottom":bottom,"newFootprint":extra.len()})
    });
    json!({"contact":contact,"adjacentUnknown":gaps.len(),"columns":columns})
}

impl Review {
    fn anchor_set(
        &self,
        items: &[Item],
        index: Option<usize>,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<Vec<Anchor>> {
        if cancel() {
            return Err("观察已取消".into());
        }
        let size = self.scene.size;
        if self.solid.is_empty() {
            return Ok(vec![]);
        }
        let scene;
        let (item, pins) = if let Some(i) = index {
            let c = &items[i];
            (c, prompts::sample(items, i, size, 16, &mut cancel)?)
        } else {
            // Coarse surfaces remain available even when no building passed
            // preflight. Do not mark them as definite positive labels.
            scene = Item {
                floors: None,
                id: String::new(),
                kind: "scene".into(),
                parent: None,
                name: String::new(),
                cells: self.solid.iter().copied().collect(),
                evidence: vec![],
                reasons: vec![],
                incomplete: true,
                manual: false,
                guidance: None,
                suggested: None,
                recommended_pins: None,
            };
            (
                &scene,
                prompts::sample(std::slice::from_ref(&scene), 0, size, 20, &mut cancel)?,
            )
        };
        let (lo, hi) = extent(&item.cells, size);
        let mut used = BTreeSet::new();
        let mut marks = vec![];
        for (group, role) in [
            (&pins.positive, "positive"),
            (&pins.negative, "negative"),
            (&pins.shared, "shared"),
        ] {
            for &s in group {
                if !used.insert(s) {
                    continue;
                }
                let p = at(s, size);
                let part = match role {
                    "shared" => "共有界面",
                    "negative" => "相邻主体",
                    _ if p[1] == hi[1] => "顶部",
                    _ if p[1] == lo[1] => "底部",
                    _ if p[0] == lo[0] => "西侧",
                    _ if p[0] == hi[0] => "东侧",
                    _ if p[2] == lo[2] => "北侧",
                    _ if p[2] == hi[2] => "南侧",
                    _ => "主体表面",
                };
                let owner = match role {
                    "negative" => items
                        .iter()
                        .find(|t| {
                            t.guidance.is_none()
                                && t.kind == item.kind
                                && t.parent == item.parent
                                && t.cells.binary_search(&s).is_ok()
                        })
                        .map(|t| t.id.as_str()),
                    _ => index.map(|_| item.id.as_str()),
                };
                marks.push(anchor(
                    s,
                    size,
                    if index.is_some() { role } else { "uncertain" },
                    part,
                    owner,
                ));
            }
        }
        if index.is_some() {
            // Adjacent external patches are *questions* (wing or paving?).
            // Never make them negative just because the proposal omitted them.
            let mut rim = BTreeSet::new();
            for &s in &item.cells {
                adjacent(s, size, |j| {
                    if self.solid.contains(&j) && item.cells.binary_search(&j).is_err() {
                        rim.insert(j);
                    }
                });
            }
            for (_, s) in patches(rim, size).into_iter().take(6) {
                if used.insert(s) {
                    marks.push(anchor(s, size, "uncertain", "外部接触面", None));
                }
            }
        }
        if cancel() {
            return Err("观察已取消".into());
        }
        Ok(marks)
    }

    /// Read-only summaries and disagreements. An existing scan is a useful
    /// comparison, never a truth mask. No benchmark labels enter this API.
    pub fn advice(
        &self,
        revision: u32,
        target: Option<&str>,
        mask: Option<&str>,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<Value> {
        if revision != self.view.revision || cancel() {
            return Err("观察已过期，请刷新".into());
        }
        let items = &self.view.candidates;
        let base = target.map(|id| find(items, id, false)).transpose()?;
        let src = base.map(|i| &items[i]);
        let size = self.scene.size;
        let result = if let Some(id) = mask {
            let item = &items[find(items, id, true)?];
            let g = item.guidance.as_ref().unwrap();
            let (stats, mut suggestions) =
                src.map(|c| differences(c, item, size)).unwrap_or_default();
            let connected = patches(item.cells.iter().copied().collect(), size);
            let mut risks = vec![];
            if item.incomplete {
                risks.push("蒙版接触取样边界或未知格，须重新框选");
            }
            if src.is_some_and(|c| c.incomplete) {
                risks.push("对照候选本身截断，无法验证完整建筑");
            }
            if src.is_some_and(|c| !c.reasons.is_empty()) {
                risks.push("原候选待复核，不能独立验证归属");
            }
            if src.is_none() {
                risks.push("没有对照候选，需核对目标范围");
            }
            if connected.len() > 1 {
                risks.push("存在多个不连通部件，请检查孤立附属物");
            }
            if stats["added"].as_u64().unwrap_or(0) > 0 {
                risks.push("向原候选外扩张，请核对邻楼和道路");
            }
            if stats["removed"].as_u64().unwrap_or(0) > 0 {
                risks.push("未覆盖原候选的部分结构，请核对屋顶和侧翼");
            }
            if item
                .reasons
                .iter()
                .any(|r| r.contains("保留原") || r.contains("保留补点前"))
            {
                risks.push("发现跨界变化，本轮保留了已有边界");
            }
            for &(_, s) in connected.iter().skip(1).take(3) {
                if !suggestions.iter().any(|h| h.id == s + 1) {
                    suggestions.push(anchor(s, size, "uncertain", "孤立部件", None));
                }
            }
            let ids = |group: &Vec<usize>| group.iter().map(|i| i + 1).collect::<Vec<_>>();
            json!({"targetId":target,"mask":descriptor(item,size),
                "questions": questions::rank(self,items,base,Some(item)),
                "pins":{"positive":ids(&g.positive),"negative":ids(&g.negative),"shared":ids(&g.shared)},
                "components":connected.len(),"comparison":stats,"boundary":boundary(&self.scene,src,item),"risks":risks,
                "suggestions":suggestions,"verdict":if item.incomplete {"reframe"} else if !risks.is_empty() {"inspect"} else {"consistent"},
                "manualRequired":true})
        } else {
            let anchors = self.anchor_set(items, base, &mut cancel)?;
            let mut originals: Vec<_> = items.iter().filter(|i| i.guidance.is_none()).collect();
            originals.sort_by_key(|t| {
                (
                    t.incomplete,
                    t.parent.is_some(),
                    std::cmp::Reverse(t.cells.len()),
                    &t.id,
                )
            });
            let n = originals.len();
            let candidates: Vec<_> = originals
                .into_iter()
                .filter(|c| target.is_none_or(|id| c.id == id))
                .take(64)
                .map(|t| descriptor(t, size))
                .collect();
            json!({"sizeXYZ":size,"targetId":target,"total":n,"candidates":candidates,"anchors":anchors,
                "questions": questions::rank(self,items,base,None),
                "recommendedPins":src.and_then(|c|c.recommended_pins),
                "axes":"atPct 和 centerPct 按西到东、下到上、北到南，0 到 100。uncertain 表示归属未知。"})
        };
        if cancel() {
            return Err("观察已取消".into());
        }
        Ok(result)
    }

    pub(super) fn point(
        &self,
        items: &[Item],
        existing: Option<usize>,
        req: &Request,
        pins: &mut Guidance,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<Candidate> {
        let index = req
            .target_id
            .as_deref()
            .map(|id| find(items, id, false))
            .transpose()?;
        let original = index.map(|i| &items[i]);
        let size = self.scene.size;
        let mut offered: BTreeSet<_> = self
            .anchor_set(items, index, &mut cancel)?
            .into_iter()
            .map(|a| a.id - 1)
            .collect();
        offered.extend(
            questions::rank(self, items, index, None)
                .into_iter()
                .map(|q| q.point.id - 1),
        );
        let all = |g: &Guidance| {
            g.positive
                .iter()
                .chain(&g.negative)
                .chain(&g.shared)
                .copied()
                .collect::<BTreeSet<_>>()
        };
        if let Some(i) = existing {
            let old = &items[i];
            offered.extend(
                questions::rank(self, items, index, Some(old))
                    .into_iter()
                    .map(|q| q.point.id - 1),
            );
            offered.extend(all(old.guidance.as_ref().ok_or("需要一个有效的蒙版")?));
            if let Some(c) = original {
                offered.extend(differences(c, old, size).1.into_iter().map(|a| a.id - 1));
            }
            offered.extend(
                patches(old.cells.iter().copied().collect(), size)
                    .into_iter()
                    .skip(1)
                    .take(3)
                    .map(|(_, s)| s),
            );
        }
        let used = all(pins);
        if used.len() != total(pins) || !used.is_subset(&offered) {
            return Err("编号冲突或未列出，请按同一 targetId 的 observe、review 结果选点".into());
        }
        let solve = |p: &Guidance, cancel: &mut dyn FnMut() -> bool| {
            guided_cut_cancellable(&self.scene, &p.positive, &p.negative, &p.shared, cancel)
        };
        // Never trust the number of selected cells alone. Only use a scan
        // as a fallback when the requested labels agree with every member.
        let aligned = original.filter(|c| pins.consistent(&c.cells));
        let mut first = solve(pins, &mut cancel)?;
        if let Some(c) = aligned
            && c.cells != first.cells
            && (first.incomplete
                || c.incomplete
                || !prompts::local_boundary(&c.cells, &first.cells, size))
        {
            first = reference(c);
            first
                .reasons
                .push("编号点重算与原候选严重不符，保留原候选，请核对边界和目标".into());
        }
        if let Some(n) = req.auto_fill
            && n > total(pins)
        {
            let next = if let Some(i) = index.filter(|&i| items[i].cells == first.cells) {
                prompts::extend(items, i, size, n, Some(pins.clone()), &mut cancel)?
            } else {
                let temp = as_item(&first);
                prompts::extend(&[temp], 0, size, n, Some(pins.clone()), &mut cancel)?
            };
            if total(&next) > total(pins) {
                let extra = solve(&next, &mut cancel)?;
                if extra.cells != first.cells {
                    if first.incomplete
                        || extra.incomplete
                        || !prompts::local_boundary(&first.cells, &extra.cells, size)
                    {
                        first
                            .reasons
                            .push("自动点将改变非局部边界，保留补点前的范围".into());
                    } else {
                        first = extra;
                    }
                }
                *pins = next;
            }
        }
        if original.is_some_and(|c| c.incomplete && c.cells == first.cells) {
            first.incomplete = true;
        }
        if !pins.consistent(&first.cells) || cancel() {
            return Err("编号点与蒙版冲突或操作已取消".into());
        }
        Ok(first)
    }
}
