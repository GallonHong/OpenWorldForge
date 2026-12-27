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
    Add {
        id: usize,
        cells: Vec<Point>,
    },
    Remove {
        id: usize,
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
    Members {
        id: usize,
        adding: bool,
        cells: Vec<Point>,
    },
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
        if let Step::MemberEdit {
            member_group,
            member_count,
            member_add,
        } = step
        {
            let group_exists = sizes.get(member_group).copied().unwrap_or_default() > 0;
            let valid = if *member_add {
                d.owner == *member_group && d.remove.is_empty() && d.add.len() == *member_count
            } else {
                d.add.is_empty()
                    && d.remove.len() == *member_count
                    && d.remove.iter().all(|p| index.get(p) == Some(member_group))
            };
            if !group_exists || !valid {
                return Err("工程分组的成员变更与原归属不一致");
            }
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
        if matches!(step, Step::MemberEdit { .. }) && !h.memberships.iter().any(|d| d.step == i + 1)
        {
            return Err("工程缺少组成员变更记录");
        }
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
    if let Intent::Members { id, adding, cells } = intent {
        owner = *id;
        if *adding {
            add.extend(cells.iter().copied());
        } else {
            remove.extend(cells.iter().copied());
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
    // Metadata-only edits use the same exact world-space coordinates, entity
    // guards, backups and history cursor as real voxel edits.
    pub(super) fn member_edit(&mut self, op: Operation) -> Result<(Step, Intent)> {
        let (id, adding, cells) = match op {
            Operation::Add { id, cells } => (id, true, cells),
            Operation::Remove { id, cells } => (id, false, cells),
            _ => return Err("请选择加入组或移出组"),
        };
        if self.active_group.is_some_and(|active| active != id) {
            return Err("请先退出当前组编辑，再选择其他组");
        }
        self.exact_solids(&cells)?;
        self.guard_material_cells(&cells)?;
        let index = owners(&self.history, self.history.cursor)?;
        let count = index.values().filter(|&&owner| owner == id).count();
        if count == 0 {
            return Err("指定组已不存在，请重新选择");
        }
        let protected = self
            .history
            .protected
            .map(|[min, max]| Box3i::from_corners(min, max));
        for &p in &cells {
            if protected.is_some_and(|b| b.contains(p)) {
                self.instance_conflict = Some(p);
                return Err("选区含受保护的方块，归属保持不变");
            }
            match (adding, index.get(&p)) {
                (true, None) => (),
                (false, Some(&owner)) if owner == id => (),
                (true, Some(&owner)) if owner == id => {
                    return Err("所选方块已经在该组内，请只选新增部分");
                }
                (true, Some(_)) => return Err("所选方块属于其他组，请先从原组移出"),
                (false, _) => return Err("请仅选中属于指定组的方块"),
            }
        }
        let selected = cells.iter().copied().collect::<BTreeSet<_>>();
        let mut latest = BTreeSet::new();
        for step in self.history.steps[..self.history.cursor].iter().rev() {
            let Step::District(event) = step else {
                continue;
            };
            let Some(street) = &event.report.street else {
                continue;
            };
            if !latest.insert(street.id) {
                continue;
            }
            if let Some(shop) = street.shops.iter().find(|s| s.group == id) {
                if shop.locked {
                    return Err("这家店铺已锁定，请先解除保留");
                }
                if !adding && selected.contains(&shop.door) {
                    return Err("店铺入口不能移出组，请先修改街道规划");
                }
                if adding
                    && (count + cells.len() > 2048
                        || cells
                            .iter()
                            .any(|p| (0..3).any(|i| p[i].abs_diff(shop.door[i]) > 32)))
                {
                    return Err("加入后店铺超过 2,048 格或距入口超过 32 格");
                }
            }
            if adding {
                let old = event
                    .street
                    .as_ref()
                    .map(|state| state.members.iter().flatten().collect::<BTreeSet<_>>());
                if let Some(&[x, y, z, _]) =
                    event.district_patch.writes.iter().find(|&&[x, y, z, _]| {
                        let at = [x, y, z];
                        selected.contains(&at) && !old.as_ref().is_some_and(|set| set.contains(&at))
                    })
                {
                    self.instance_conflict = Some([x, y, z]);
                    return Err("不能把程序化街道路面或公共设施加入分组");
                }
            }
        }
        let step = Step::MemberEdit {
            member_group: id,
            member_count: cells.len(),
            member_add: adding,
        };
        Ok((step, Intent::Members { id, adding, cells }))
    }

    pub(super) fn prepare_group(
        &mut self,
        op: Operation,
        active: &mut Option<usize>,
    ) -> Result<Option<Prepared>> {
        let owners = owners(&self.history, self.history.cursor)?;
        let (id, mut cells, delta, rotation, copy) = match op {
            Operation::Start { .. } | Operation::Add { .. } | Operation::Remove { .. } => {
                return Err("请从手选范围调整分组");
            }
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
