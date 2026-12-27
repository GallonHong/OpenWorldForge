//! Independent ownership of exact block sets. Membership changes belong to
//! ordinary history steps; no second cursor and no dependency on a library.
use super::*;
type Point = [i32; 3];

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Delta {
    step: usize,
    owner: usize,
    add: Vec<Point>,
    remove: Vec<Point>,
}
#[derive(Serialize)]
pub struct Info {
    pub id: usize,
    pub cells: Vec<Point>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Enter {
        id: usize,
    },
    Start {
        cells: Vec<Point>,
    },
    Leave,
    Transform {
        id: Option<usize>,
        #[serde(default)]
        cells: Vec<Point>,
        delta: Point,
        rotation: u16,
        copy: bool,
    },
}
#[derive(Default, Clone)]
pub(super) enum Intent {
    #[default]
    Ordinary,
    Place,
    Paint,
    Transform {
        owner: Option<usize>,
        dest: Vec<Point>,
    },
}

fn owners(h: &History, until: usize) -> Result<BTreeMap<Point, usize>> {
    let mut index = BTreeMap::new();
    let mut last = 0;
    let mut sizes = BTreeMap::<usize, usize>::new();
    let mut deltas = h.memberships.iter().peekable();
    for (i, step) in h.steps.iter().take(until).enumerate() {
        if let Step::District(e) = step
            && let (Some(state), Some(street)) = (&e.street, &e.report.street)
        {
            if street.id == 0
                || street.id > i + 1
                || street.shops.len() > 4
                || state.members.len() != street.shops.len()
            {
                return Err("街道商铺归属记录无效");
            }
            // A street updates all its shop groups in one history entry.
            // Independent placements and later player edits retain their own deltas.
            for (j, shop) in street.shops.iter().enumerate() {
                if shop.group != district::street::group_id(street.id, j)
                    || (street.id != i + 1 && !sizes.contains_key(&shop.group))
                {
                    return Err("街道商铺引用了不存在的分组");
                }
                index.retain(|_, owner| *owner != shop.group);
            }
            for (shop, cells) in street.shops.iter().zip(&state.members) {
                if cells.is_empty()
                    || cells.len() > 2048
                    || cells.iter().any(|&p| index.insert(p, shop.group).is_some())
                {
                    return Err("商铺会覆盖另一组，整条街保持原位");
                }
                sizes.insert(shop.group, cells.len());
            }
        }
        let Some(d) = deltas.next_if(|d| d.step == i + 1) else {
            continue;
        };
        if d.step <= last
            || d.step > h.steps.len()
            || d.owner > d.step && !sizes.contains_key(&d.owner)
            || d.add.len() > MAX_CELLS
            || d.remove.len() > MAX_CELLS
            || (d.owner == 0) != d.add.is_empty()
            || d.add.is_empty() && d.remove.is_empty()
            || d.owner != 0
                && d.owner != d.step
                && sizes.get(&d.owner).copied().unwrap_or_default() == 0
        {
            return Err("工程分组记录无效");
        }
        last = d.step;
        for p in &d.remove {
            let owner = index.remove(p).ok_or("工程分组出现无效移除")?;
            *sizes.get_mut(&owner).ok_or("分组计数无效")? -= 1;
        }
        let n = sizes.entry(d.owner).or_default();
        *n += d.add.len();
        if *n > MAX_CELLS {
            return Err("单组成员不能超过 65,536 格");
        }
        for &p in &d.add {
            if index.insert(p, d.owner).is_some() {
                return Err("同一格不能属于多个独立组");
            }
        }
    }
    if deltas.peek().is_some_and(|d| d.step <= until)
        || sizes.values().filter(|&&n| n > 0).count() > MAX_STEPS
    {
        return Err("工程分组顺序无效或超过 256 组");
    }
    Ok(index)
}
pub(super) fn validate(h: &History) -> Result<()> {
    for (i, step) in h.steps.iter().enumerate() {
        if let Step::GroupStart { group_size } = step
            && !h.memberships.iter().any(|d| {
                d.step == i + 1
                    && d.owner == i + 1
                    && d.add.len() == *group_size
                    && d.remove.is_empty()
            })
        {
            return Err("分组步骤与成员记录不一致");
        }
    }
    owners(h, usize::MAX).map(|_| ())
}
pub(super) fn summaries(h: &History) -> Result<Vec<Info>> {
    let mut grouped = BTreeMap::<usize, Vec<Point>>::new();
    for (p, id) in owners(h, h.cursor)? {
        grouped.entry(id).or_default().push(p);
    }
    Ok(grouped
        .into_iter()
        .map(|(id, cells)| Info { id, cells })
        .collect())
}
pub(super) fn edited_since(
    h: &History,
    since: usize,
    owner: usize,
    cells: &BTreeSet<Point>,
) -> bool {
    h.memberships.iter().any(|d| {
        d.step > since
            && d.step <= h.cursor
            && (d.owner == owner || d.remove.iter().any(|p| cells.contains(p)))
    })
}

pub(super) fn record(
    h: &mut History,
    intent: &Intent,
    active: Option<usize>,
    effect: &Effect,
    world: &Volume,
) -> Result<()> {
    h.memberships.retain(|d| d.step < h.cursor);
    if let Some(Step::District(e)) = h.steps.get(h.cursor - 1)
        && let Some(street) = &e.street
    {
        if street
            .members
            .iter()
            .flatten()
            .any(|&p| world.grid.get(p).is_none_or(|&id| id == 0))
        {
            return Err("商铺成员缺失，街道未移动");
        }
        return Ok(());
    }
    let owners = owners(h, h.cursor - 1)?;
    let mut remove = BTreeSet::new();
    let mut add = BTreeSet::new();
    let mut owner = 0;
    // Keep a replaced window in its original group. Only newly occupied
    // cells enter the active group. A deleted block loses ownership.
    for &at in &effect.cells {
        let old = owners.get(&at).copied();
        if old.is_some()
            && (matches!(intent, Intent::Place)
                || matches!(intent, Intent::Paint) && active.is_some() && old != active)
        {
            return Err("修改涉及另一组，请先退出组编辑并换位置");
        }
        let solid = world.grid.get(at).is_some_and(|&id| id != 0);
        if !solid {
            if old.is_some() {
                remove.insert(at);
            }
            continue;
        }
        match intent {
            Intent::Place => {
                owner = h.cursor;
                add.insert(at);
            }
            Intent::Paint if old.is_none() => {
                if let Some(id) = active {
                    owner = id;
                    add.insert(at);
                }
            }
            _ => {}
        }
    }
    if let Intent::Transform { owner: id, dest } = intent {
        owner = id.unwrap_or(h.cursor);
        let targets: BTreeSet<_> = dest.iter().copied().collect();
        if targets.len() != dest.len() {
            return Err("整体变换出现重复目标格");
        }
        if id.is_some() {
            remove.extend(
                owners.iter().filter_map(|(at, i)| {
                    (Some(*i) == *id && !targets.contains(at)).then_some(*at)
                }),
            );
        }
        for at in targets {
            if world.grid.get(at).is_none_or(|&id| id == 0) {
                return Err("分组变换没有保留全部成员");
            }
            match owners.get(&at) {
                Some(old) if *old == owner => {}
                Some(_) => return Err("目标已属于另一组"),
                None => {
                    add.insert(at);
                }
            }
        }
    }
    if !remove.is_empty() || !add.is_empty() {
        h.memberships.push(Delta {
            step: h.cursor,
            owner: if add.is_empty() { 0 } else { owner },
            add: add.into_iter().collect(),
            remove: remove.into_iter().collect(),
        });
    }
    Ok(())
}

type Prepared = (Patch, [Point; 2], Intent);

impl Editor {
    pub(super) fn prepare_group(
        &mut self,
        op: Operation,
        active: &mut Option<usize>,
    ) -> Result<Option<Prepared>> {
        let owners = owners(&self.history, self.history.cursor)?;
        let (id, mut cells, delta, rotation, copy) = match op {
            Operation::Start { .. } => return Err("请从当前选区建立新组"),
            Operation::Leave => {
                *active = None;
                return Ok(None);
            }
            Operation::Enter { id } => {
                if !owners.values().any(|&i| i == id) {
                    return Err("组已不存在，请重新选择");
                }
                *active = Some(id);
                return Ok(None);
            }
            Operation::Transform {
                id,
                cells,
                delta,
                rotation,
                copy,
            } => (id, cells, delta, rotation, copy),
        };
        if let Some(id) = id {
            if !cells.is_empty() {
                return Err("已分组对象不能另外指定成员");
            }
            cells = owners
                .iter()
                .filter_map(|(&p, &v)| (v == id).then_some(p))
                .collect();
        } else if cells.iter().any(|p| owners.contains_key(p)) {
            return Err("选择已包含组成员，请直接操作原组");
        }
        let (b, sel) = self.exact_solids(&cells)?;
        let target = b.translate(delta).map_err(|_| "组移动坐标超出范围")?.min();
        let orientation = tools::Orientation::group_rotation(rotation);
        let (options, foot) = orientation.placement(b.size().map(|n| n as i32), target, false)?;
        let mut dest = Vec::with_capacity(cells.len());
        for p in cells {
            let min = b.min();
            let rel = [p[0] - min[0], p[1] - min[1], p[2] - min[2]];
            let dst = options
                .transform
                .apply_to_world(target, rel)
                .map_err(|_| "组变换坐标超出范围")?;
            if (copy || !sel.contains(dst)) && tools::known(&self.current, dst) != Some(0) {
                self.instance_conflict = Some(dst);
                return Err("目标存在方块或未载入，组未移动");
            }
            dest.push(dst);
        }
        let plan = if copy {
            // Borrow the clipboard code to preserve native entity checks and
            // orientation. Restore the user's clipboard even on refusal.
            let snapshot =
                Snapshot::capture_selected(&self.current, &self.live_entities, b, &sel, 1)?;
            let saved = self.clipboard.replace(snapshot);
            let plan = self.plan(Tool::Paste {
                target,
                orientation,
                empty: false,
            });
            self.clipboard = saved;
            plan?
        } else {
            self.plan_selected(
                Tool::Move {
                    source: Region::exact(b),
                    delta,
                    orientation,
                },
                Some((b, sel)),
            )?
        };
        if !plan.batch.warnings.is_empty() {
            return Err("组内方块方向不能安全转换，请先核对");
        }
        let writes = plan
            .batch
            .intents
            .into_iter()
            .map(|i| (i.at, i.state, None))
            .collect();
        let patch = Patch::from_bridge_with_entities(writes, vec![], plan.entity_writes)?;
        Ok(Some((
            patch,
            [foot.min(), foot.max()],
            Intent::Transform {
                owner: if copy { None } else { id },
                dest,
            },
        )))
    }
}
