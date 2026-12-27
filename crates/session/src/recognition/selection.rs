//! One editable selection. Explicit additions/exclusions outlive changes in
//! the inferred geometry and are not graph-cut markers or committed blocks.
use super::*;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Mask {
    pub include: Vec<usize>,
    pub exclude: Vec<usize>,
    pub target: Option<Target>,
    /// Explicit hand-picked fragment of a finite blueprint, never a claim
    /// that a clipped inferred building is complete.
    pub local: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Target {
    Building(usize),
    Object(usize),
}

impl Review {
    /// Detached editor preview. Never activates the batch studio, persists a
    /// review or grants permission to submit an unrelated action.
    pub fn preview_selection(
        mut input: Input,
        mask: Action,
        confirm: bool,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<View> {
        if !input.history.is_empty() || mask.op != "mask" || mask.automatic {
            return Err("选区预览只接受当前玩家的手动选择".into());
        }
        input.history.push(mask);
        let mut review = Self::open(input, &mut cancel)?;
        if confirm {
            let confirm = Action {
                op: "confirm".into(),
                ids: vec![
                    review
                        .view
                        .candidates
                        .first()
                        .ok_or("没有可确认的选区")?
                        .id
                        .clone(),
                ],
                ..Default::default()
            };
            review.apply(review.view.revision, confirm, &mut cancel)?;
        } else if let Some(item) = review.view.candidates.first()
            && item.kind == "unit"
            && !item.incomplete
            && item.guidance.is_some()
        {
            // Only highlight cells actually present in two sibling units.
            // A nearby wall, same material or a large overlap is insufficient.
            let proposals = recognize_cancellable(&review.scene, None, &mut cancel)?;
            let mask = review.view.history[0].mask.as_ref().ok_or("缺少手选记录")?;
            let manual: BTreeSet<_> = mask.include.iter().chain(&mask.exclude).copied().collect();
            let selected: BTreeSet<_> = item
                .cells
                .iter()
                .copied()
                .filter(|s| !manual.contains(s))
                .collect();
            let mut choices = proposals.iter().enumerate().filter(|(_, c)| {
                c.kind == "unit"
                    && c.parent.is_some()
                    && !c.incomplete
                    && c.cells
                        .iter()
                        .copied()
                        .filter(|s| !manual.contains(s))
                        .eq(selected.iter().copied())
            });
            if !selected.is_empty()
                && let Some((index, unit)) = choices.next()
                && choices.next().is_none()
            {
                let mut common = BTreeSet::new();
                for (i, c) in proposals.iter().enumerate() {
                    if cancel() {
                        return Err("已取消复核".into());
                    }
                    if i != index && unit.parent == c.parent && c.kind == "unit" && !c.incomplete {
                        common.extend(c.cells.iter().copied().filter(|s| selected.contains(s)));
                    }
                }
                review.view.shared_review = common.into_iter().collect();
            }
        }
        Ok(review.view)
    }

    pub(super) fn compose(
        &self,
        a: &Action,
        id: String,
        mut cancel: impl FnMut() -> bool,
    ) -> Result<Item> {
        let mask = a.mask.as_ref().ok_or("缺少选区记录")?;
        if mask.include.len().saturating_add(mask.exclude.len()) > 65_536
            || a.slots
                .len()
                .saturating_add(a.negative.len())
                .saturating_add(a.shared.len())
                > 64
        {
            return Err("手选最多 65,536 格，三类标记合计最多 64 个".into());
        }
        let plus: BTreeSet<_> = mask.include.iter().copied().collect();
        let minus: BTreeSet<_> = mask.exclude.iter().copied().collect();
        if plus.len() != mask.include.len()
            || minus.len() != mask.exclude.len()
            || !plus.is_disjoint(&minus)
            || !plus.is_subset(&self.solid)
            || !minus.is_subset(&self.solid)
        {
            return Err("手选含未知、空气、冲突或重复格".into());
        }
        if a.slots.iter().chain(&a.shared).any(|s| minus.contains(s))
            || a.negative.iter().any(|s| plus.contains(s))
        {
            return Err("点位和手动修正冲突，请先更改对应格的选取".into());
        }
        if cancel() {
            return Err("已取消选择".into());
        }
        if let Some(Target::Building(i) | Target::Object(i)) = &mask.target
            && !self.solid.contains(i)
        {
            return Err("目标格未读到实心方块".into());
        }
        let has_pins = !a.slots.is_empty() || !a.negative.is_empty() || !a.shared.is_empty();
        if mask.local && (has_pins || mask.target.is_some()) {
            return Err("局部素材只接受已完整读取的蓝图手选格".into());
        }
        let mut proposal = if has_pins {
            Some(guided_cut_cancellable(
                &self.scene,
                &a.slots,
                &a.negative,
                &a.shared,
                &mut cancel,
            )?)
        } else if let Some(target) = &mask.target {
            let (slot, focus) = match target {
                Target::Building(i) => (*i, None),
                Target::Object(i) => (*i, Some(*i)),
            };
            // An outer wall or a shared roof must not select a different
            // building merely because it is centred in the observed window.
            let mut options = recognize_cancellable(&self.scene, focus, &mut cancel)?
                .into_iter()
                .filter(|c| {
                    c.cells.contains(&slot)
                        && (focus.is_some() || (c.kind == "building" && c.parent.is_none()))
                });
            let first = options
                .next()
                .ok_or("没有识别到包含点击格的对象，请换点或手动框选")?;
            if focus.is_none() && options.next().is_some() {
                return Err("点击处属于多个建筑，请换到主体或使用正负点".into());
            }
            Some(first)
        } else {
            None
        };
        let prior_reasons = proposal
            .as_ref()
            .map(|c| c.reasons.clone())
            .unwrap_or_default();
        let (kind, name, mut members, mut evidence, floors, uncertain) = match proposal.take() {
            Some(c) => (c.kind, c.name, c.cells, c.evidence, c.floors, c.incomplete),
            None => (
                "set".into(),
                if mask.local {
                    "局部素材"
                } else {
                    "手动选区"
                }
                .into(),
                vec![],
                vec![],
                None,
                false,
            ),
        };
        members.retain(|s| !minus.contains(s));
        members.extend(plus);
        normalize(&mut members);
        if members.is_empty() {
            return Err("选区为空，请保留实心方块或清空选区".into());
        }
        // Grid validation must precede any source index or stride calculation.
        let clipped = guided_incomplete_cancellable(&self.scene, &members, &mut cancel)?;
        if mask.local {
            if self.scene.cells.len()
                != self
                    .scene
                    .size
                    .iter()
                    .map(|d| *d as usize)
                    .product::<usize>()
            {
                return Err("局部素材不可包含未读取的数据".into());
            }
            check_local_pairs(&self.scene, &members)?;
        }
        let incomplete = (clipped || uncertain) && !mask.local;
        let mut reasons = prior_reasons;
        if reasons.is_empty() {
            reasons.push("请核对选区后确认".into());
        }
        if incomplete {
            reasons.insert(0, "选择触及未观测范围，请补读边界".into());
        }
        evidence.push(format!(
            "手动保留 {} 格，排除 {} 格",
            mask.include.len(),
            mask.exclude.len()
        ));
        Ok(Item {
            id,
            kind,
            name,
            floors,
            parent: None,
            cells: members,
            evidence,
            reasons,
            manual: true,
            incomplete,
            guidance: has_pins.then(|| Guidance {
                positive: a.slots.clone(),
                negative: a.negative.clone(),
                shared: a.shared.clone(),
                anchor: None,
                edited: !mask.include.is_empty() || !mask.exclude.is_empty(),
            }),
            recommended_pins: None,
            suggested: None,
        })
    }
}

// Local means a fragment of the architecture, not half a paired block.
// Entity payloads and native Bedrock proofs remain the copy path's concern.
fn check_local_pairs(scene: &Scene, members: &[usize]) -> Result<()> {
    let mut states = vec![""; scene.cells.len()];
    for &(slot, id) in &scene.cells {
        states[slot] = &scene.palette[id];
    }
    let [w, _, d] = scene.size.map(|v| v as usize);
    let stride = w * d;
    let prop = |state: &str, key: &str, value: &str| {
        state.split_once('[').is_some_and(|(_, list)| {
            list.trim_end_matches(']')
                .split(',')
                .any(|x| x.split_once('=') == Some((key, value)))
        })
    };
    for &slot in members {
        let state = states[slot];
        let name = state.split('[').next().unwrap_or("");
        let delta = if name.ends_with("_door")
            || prop(state, "half", "upper")
            || prop(state, "half", "lower")
        {
            if prop(state, "half", "upper") || prop(state, "upper_block_bit", "true") {
                -(stride as isize)
            } else if prop(state, "half", "lower") || prop(state, "upper_block_bit", "false") {
                stride as isize
            } else {
                return Err("门缺少上下半状态，请重新选择".into());
            }
        } else if name.ends_with("_bed") || name == "minecraft:bed" {
            let sign = if prop(state, "part", "head") || prop(state, "head_piece_bit", "true") {
                -1
            } else if prop(state, "part", "foot") || prop(state, "head_piece_bit", "false") {
                1
            } else {
                return Err("床缺少头尾状态，请重新选择".into());
            };
            let (dx, dz) = if prop(state, "facing", "south") || prop(state, "direction", "0") {
                (0, sign)
            } else if prop(state, "facing", "north") || prop(state, "direction", "2") {
                (0, -sign)
            } else if prop(state, "facing", "east") || prop(state, "direction", "3") {
                (sign, 0)
            } else if prop(state, "facing", "west") || prop(state, "direction", "1") {
                (-sign, 0)
            } else {
                return Err("床缺少朝向，请重新选择".into());
            };
            if (slot % w).checked_add_signed(dx).is_none_or(|x| x >= w)
                || (slot / w % d).checked_add_signed(dz).is_none_or(|z| z >= d)
            {
                return Err("床的另一半在选区外".into());
            }
            dx + dz * w as isize
        } else {
            continue;
        };
        if !slot.checked_add_signed(delta).is_some_and(|other| {
            members.binary_search(&other).is_ok()
                && states[other].split('[').next() == Some(name)
                && states[other] != state
        }) {
            return Err("局部素材缺少配对方块，请同时选取两半".into());
        }
    }
    Ok(())
}
