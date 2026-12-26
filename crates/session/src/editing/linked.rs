//! Linked assets share the ordinary placement transform, patch and history.
//! Each version pins its effective baseline. Lock changes reference it without
//! copying it. Undo/redo derives the active records from the history cursor.
use super::*;
use owf_world::instances::{AssetRef, Instance, PartCell, UpgradeError, plan_upgrade};
type Point = [i32; 3];
type Bounds = [Point; 2];

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Part {
    id: String,
    name: String,
    role: String,
    bounds: Bounds,
    locked: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Info {
    id: u32,
    library_id: String,
    version: u64,
    name: String,
    target: Point,
    anchor: Point,
    orientation: tools::Orientation,
    pub(super) bounds: Bounds,
    parts: Vec<Part>,
}
#[derive(Clone, Serialize)]
pub struct Summary {
    pub(super) previous: u64,
    pub(super) version: u64,
    pub(super) preserved: Vec<Point>,
    changed: usize,
    instance_id: u32,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Place {
        asset_id: u64,
        asset_version: u32,
        library_id: String,
        version: u64,
        name: String,
        target: Point,
        anchor: Point,
        orientation: tools::Orientation,
    },
    Upgrade {
        id: u32,
        previous: u64,
        asset_id: u64,
        asset_version: u32,
        library_id: String,
        version: u64,
    },
    Mark {
        id: u32,
        part: Part,
    },
    Lock {
        id: u32,
        part_id: String,
        locked: bool,
    },
    Move {
        id: u32,
        previous: u64,
        target: Point,
        #[serde(default)]
        keep_manual: bool,
    },
    Detach {
        id: u32,
    },
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Event {
    pub(super) linked_id: u32,
    pub(super) info: Option<Info>,
    // The original placement patch doubles as its own baseline.
    baseline: Option<Patch>,
    patch: Option<Patch>,
    #[serde(skip)]
    pub(super) summary: Option<Summary>,
}
pub(super) struct Plan {
    pub(super) event: Event,
    pub(super) asset: Option<(u64, u32)>,
}
fn valid_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn bounds(b: Bounds) -> Result<Box3i> {
    Box3i::new(b[0], b[1]).map_err(|_| "实例边界无效")
}
fn includes(b: Bounds, p: Point) -> bool {
    (0..3).all(|a| p[a] >= b[0][a] && p[a] <= b[1][a])
}
impl Info {
    fn validate(&self) -> Result<()> {
        if self.id == 0
            || !valid_id(&self.library_id)
            || !(1..=9_007_199_254_740_991).contains(&self.version)
            || self.name.trim().is_empty()
            || self.name.chars().count() > 128
            || self.parts.len() > 64
            || self.orientation.include_air()
        {
            return Err("实例引用、版本、名称或构件数量无效");
        }
        self.orientation.rotation_y()?;
        self.orientation.mirror_axis()?;
        let area = bounds(self.bounds)?;
        let mut ids = BTreeSet::new();
        for p in &self.parts {
            bounds(p.bounds)?;
            if p.id == "unassigned"
                || !valid_id(&p.id)
                || !ids.insert(&p.id)
                || p.name.trim().is_empty()
                || p.name.chars().count() > 64
                || !matches!(
                    p.role.as_str(),
                    "road" | "lamp" | "protected" | "roof" | "tower" | "pier" | "walkway" | "other"
                )
                || !p.bounds.iter().all(|v| area.contains(*v))
                || (p.role == "protected" && !p.locked)
            {
                return Err("构件标注重复、越界或无效");
            }
        }
        Ok(())
    }
    fn part(&self, at: Point) -> Option<&Part> {
        self.parts.iter().find(|p| includes(p.bounds, at))
    }
}
impl Event {
    pub(super) fn size(&self) -> Result<usize> {
        if let Some(info) = &self.info {
            if info.id != self.linked_id {
                return Err("实例标识不一致");
            }
            info.validate()?;
        } else if self.patch.is_some() || self.baseline.is_some() {
            return Err("解除关联不能修改方块");
        }
        let mut cost = 1;
        for patch in [&self.patch, &self.baseline].into_iter().flatten() {
            if !patch.entity_writes.is_empty() || patch.secondary_writes.is_some() {
                return Err("关联实例不支持实体或附加层");
            }
            cost += patch.size()?;
        }
        Ok(cost)
    }
    pub(super) fn apply(&self, world: &mut Volume) -> Result<Effect> {
        self.patch
            .as_ref()
            .map_or_else(|| Ok(Effect::default()), |p| p.apply(world))
    }
}

pub(super) fn validate_history(h: &History) -> Result<()> {
    let mut versions = BTreeMap::new();
    for step in &h.steps {
        if let Step::Linked(e) = step {
            match (&e.info, versions.get(&e.linked_id)) {
                (None, Some(_)) => {
                    versions.remove(&e.linked_id);
                }
                (Some(i), None) if e.patch.is_some() && e.baseline.is_none() => {
                    versions.insert(i.id, (&i.library_id, i.version));
                }
                (Some(i), Some((library, version)))
                    if *library == &i.library_id
                        && ((i.version == *version
                            && e.patch.is_none()
                            && e.baseline.is_none())
                            || (i.version > *version && e.baseline.is_some())
                            || (i.version == *version
                                && e.baseline.is_some()
                                && e.patch.is_some())) =>
                {
                    versions.insert(i.id, (&i.library_id, i.version));
                }
                _ => return Err("关联实例工程历史无效"),
            }
        }
    }
    Ok(())
}
fn active(history: &History) -> BTreeMap<u32, (&Info, &Patch)> {
    let mut links = BTreeMap::new();
    for step in &history.steps[..history.cursor] {
        if let Step::Linked(e) = step {
            if let Some(i) = &e.info {
                if let Some(p) = e.baseline.as_ref().or(e.patch.as_ref()) {
                    links.insert(i.id, (i, p));
                } else if let Some(v) = links.get_mut(&i.id) {
                    v.0 = i;
                }
            } else {
                links.remove(&e.linked_id);
            }
        }
    }
    links
}
pub(super) fn summaries(history: &History) -> Vec<Info> {
    active(history)
        .values()
        .map(|(i, _)| (*i).clone())
        .collect()
}
fn cells(p: &Patch, info: &Info) -> Result<BTreeMap<Point, PartCell>> {
    let palette = p
        .palette
        .iter()
        .map(Brush::state)
        .collect::<Result<Vec<_>>>()?;
    let mut out = BTreeMap::new();
    for &[x, y, z, idx] in &p.writes {
        let at = [x, y, z];
        let state = palette.get(idx as usize).ok_or("实例快照索引无效")?.clone();
        if !includes(info.bounds, at) || state.is_air() {
            return Err("实例快照占地无效");
        }
        let part_id = info
            .part(at)
            .map_or("unassigned", |p| p.id.as_str())
            .to_owned();
        if out.insert(at, PartCell { part_id, state }).is_some() {
            return Err("实例快照坐标重复");
        }
    }
    Ok(out)
}

impl Editor {
    fn linked_source(
        &self,
        key: (u64, u32),
        info: &Info,
        upgrade: bool,
    ) -> Result<(Patch, Bounds)> {
        let record = self.assets.get(&key.0).ok_or("请先载入指定素材版本")?;
        if record.meta.platform != asset::platform_of(self.base.source)
            || record.meta.entity_count != 0
            || matches!(&record.data,asset::AssetData::Bedrock(v) if v.iter().any(|c|c.secondary.is_some()||c.entity_reason.is_some()))
        {
            return Err("关联仅支持同平台无方块实体和附加层的素材，请使用普通放置");
        }
        let (p, d, w, stats, _) = self.plan_place(
            key.0,
            key.1,
            info.target,
            info.anchor,
            info.orientation.clone(),
            !upgrade,
            false,
            upgrade,
        )?;
        if !w.is_empty()
            || p.writes.len() != record.meta.block_count
            || p.secondary_writes.is_some()
            || !p.entity_writes.is_empty()
            || (!upgrade && stats.replaced != 0)
        {
            return Err("关联要求完整、无损的固定占地，不能跳过已占用格或未知状态");
        }
        if record.meta.platform == "bedrock"
            && p.bedrock_palette
                .as_ref()
                .is_none_or(|v| v.iter().any(Option::is_none))
        {
            return Err("无法保留基岩方向属性，请改用普通放置");
        }
        Ok((p, [d.min(), d.max()]))
    }
    pub(super) fn plan_link(&mut self, op: Action) -> Result<Plan> {
        let links = active(&self.history);
        let get = |id: &u32| links.get(id).copied().ok_or("实例不存在或已解除关联");
        let mut asset = None;
        let mut patch = None;
        let mut baseline = None;
        let mut summary = None;
        let (linked_id, info) = match op {
            Action::Place {
                asset_id,
                asset_version,
                library_id,
                version,
                name,
                target,
                anchor,
                orientation,
            } => {
                let id = self
                    .history
                    .revision
                    .checked_add(1)
                    .ok_or("修订号已达上限")?;
                if links.contains_key(&id) {
                    return Err("实例 ID 重复");
                }
                let mut i = Info {
                    id,
                    library_id,
                    version,
                    name,
                    target,
                    anchor,
                    orientation,
                    bounds: [target, target],
                    parts: vec![],
                };
                i.validate()?;
                let key = (asset_id, asset_version);
                let (p, b) = self.linked_source(key, &i, false)?;
                let occupied: BTreeSet<_> =
                    p.writes.iter().map(|&[x, y, z, _]| [x, y, z]).collect();
                if links.values().any(|(_, old)| {
                    old.writes
                        .iter()
                        .any(|&[x, y, z, _]| occupied.contains(&[x, y, z]))
                }) {
                    return Err("位置已属于其他关联实例");
                }
                i.bounds = b;
                patch = Some(p);
                asset = Some(key);
                (id, Some(i))
            }
            Action::Mark { id, part } => {
                let (old, p) = get(&id)?;
                if !p
                    .writes
                    .iter()
                    .any(|&[x, y, z, _]| includes(part.bounds, [x, y, z]))
                {
                    return Err("框选未包含实例方块");
                }
                if old.parts.iter().any(|other| {
                    (0..3).all(|a| {
                        other.bounds[0][a] <= part.bounds[1][a]
                            && part.bounds[0][a] <= other.bounds[1][a]
                    })
                }) {
                    return Err("请勿重叠标注构件");
                }
                let mut i = old.clone();
                i.parts.push(part);
                (id, Some(i))
            }
            Action::Lock {
                id,
                part_id,
                locked,
            } => {
                let mut i = get(&id)?.0.clone();
                let part = i
                    .parts
                    .iter_mut()
                    .find(|p| p.id == part_id)
                    .ok_or("构件不存在")?;
                if part.locked == locked {
                    return Err("锁定状态未变化");
                }
                part.locked = locked;
                (id, Some(i))
            }
            Action::Move {
                id,
                previous,
                target,
                keep_manual,
            } => {
                let (old, stored) = get(&id)?;
                if previous != old.version || target == old.target {
                    return Err("请选择不同落点并核对关联版本");
                }
                let mut delta = [0; 3];
                for i in 0..3 {
                    delta[i] = target[i].checked_sub(old.target[i]).ok_or("移动距离溢出")?;
                }
                let translate = |p: Point| -> Result<Point> {
                    let mut out = p;
                    for i in 0..3 {
                        out[i] = p[i].checked_add(delta[i]).ok_or("移动坐标溢出")?;
                    }
                    Ok(out)
                };
                let mut new = old.clone();
                new.target = target;
                for b in std::iter::once(&mut new.bounds)
                    .chain(new.parts.iter_mut().map(|p| &mut p.bounds))
                {
                    *b = [translate(b[0])?, translate(b[1])?];
                }
                if old.bounds[0][1] < self.low
                    || old.bounds[1][1] > self.high
                    || new.bounds[0][1] < self.low
                    || new.bounds[1][1] > self.high
                {
                    return Err("实例或目标超过当前高度范围");
                }
                let original = cells(stored, old)?;
                let mut preserved = BTreeSet::new();
                for (&p, c) in &original {
                    let now = tools::read(&self.current, p).ok_or("实例包含未知格或方块实体")?;
                    if now != c.state {
                        if !keep_manual {
                            self.instance_conflict = Some(p);
                            return Err("实例含手改，选择保留原位后重试");
                        }
                        preserved.insert(p);
                    }
                }
                let mut snapshot = stored.clone();
                let mut indexes = BTreeMap::new();
                let other: BTreeSet<_> = links
                    .iter()
                    .filter(|(k, _)| **k != id)
                    .flat_map(|(_, (_, p))| p.writes.iter().map(|&[x, y, z, _]| [x, y, z]))
                    .collect();
                for v in &mut snapshot.writes {
                    let [x, y, z, i] = *v;
                    let p = translate([x, y, z])?;
                    if preserved.contains(&p)
                        || other.contains(&p)
                        || (!original.contains_key(&p)
                            && !tools::read(&self.current, p).is_some_and(|b| b.is_air()))
                    {
                        self.instance_conflict = Some(p);
                        return Err("移动落点非空、未知或归属其他实例");
                    }
                    indexes.insert(p, i);
                    *v = [p[0], p[1], p[2], i];
                }
                snapshot.writes.sort_by(|a, b| {
                    owf_world::tools::compare_coords([a[0], a[1], a[2]], [b[0], b[1], b[2]])
                });
                let sel = Selection::from_coords(
                    original.keys().copied(),
                    Budget::new(MAX_CELLS, MAX_CELLS),
                )
                .map_err(|_| "移动实例超限")?;
                // Linked placement only accepts empty destinations. Its exact
                // non-air footprint (not its box) is the set safe to restore.
                let batch = owf_world::tools::move_selection(
                    &sel,
                    old.target,
                    target,
                    Default::default(),
                    Budget::new(2 * MAX_CELLS, MAX_CELLS),
                    |p| {
                        original
                            .get(&p)
                            .map(|c| c.state.clone())
                            .or_else(|| tools::read(&self.current, p))
                    },
                )
                .map_err(|_| "实例移动超限或越界")?;
                let mut changes = snapshot.clone();
                let empty = changes.palette.len() as i32;
                changes.palette.push(tools::brush(&BlockState::air()));
                if let Some(raw) = &mut changes.bedrock_palette {
                    raw.push(None);
                }
                changes.writes = batch
                    .intents
                    .into_iter()
                    .filter(|i| !preserved.contains(&i.at))
                    .map(|i| {
                        let [x, y, z] = i.at;
                        [x, y, z, indexes.get(&i.at).copied().unwrap_or(empty)]
                    })
                    .collect();
                if changes.writes.is_empty() {
                    return Err("没有可移动的关联方块");
                }
                summary = Some(Summary {
                    previous,
                    version: previous,
                    instance_id: id,
                    preserved: preserved.into_iter().collect(),
                    changed: changes.writes.len(),
                });
                baseline = Some(snapshot);
                patch = Some(changes);
                (id, Some(new))
            }
            Action::Detach { id } => {
                get(&id)?;
                (id, None)
            }
            Action::Upgrade {
                id,
                previous,
                asset_id,
                asset_version,
                library_id,
                version,
            } => {
                let (old, stored) = get(&id)?;
                if old.version != previous || old.library_id != library_id || version <= previous {
                    return Err("请为同一母版选择更新的版本");
                }
                let key = (asset_id, asset_version);
                let (mut p, b) = self.linked_source(key, old, true)?;
                if b != old.bounds {
                    return Err("新版本尺寸改变，请重新放置");
                }
                let before = Instance {
                    instance_id: id.to_string(),
                    source: AssetRef {
                        asset_id: library_id.clone(),
                        version: previous,
                    },
                    baseline: cells(stored, old)?,
                };
                let target = AssetRef {
                    asset_id: library_id,
                    version,
                };
                let after = cells(&p, old)?;
                let plan = plan_upgrade(
                    &before,
                    &target,
                    &after,
                    Budget::new(MAX_CELLS, MAX_CELLS),
                    |at| tools::read(&self.current, at),
                    |at| old.part(at).is_some_and(|part| part.locked),
                )
                .map_err(|e| match e {
                    UpgradeError::Diverged(at) => {
                        self.instance_conflict = Some(at);
                        "实例手改与母版新值冲突，已拒绝整笔升级"
                    }
                    UpgradeError::PartChanged(_) | UpgradeError::FootprintChanged => {
                        "构件或占地发生变化，请重新放置"
                    }
                    _ => "无法安全升级，请检查母版、范围、实体与版本",
                })?;
                let changed: BTreeSet<_> = plan
                    .changes
                    .intents
                    .iter()
                    .map(|intent| intent.at)
                    .collect();
                p.writes
                    .retain(|&[x, y, z, _]| changed.contains(&[x, y, z]));
                if !p.writes.is_empty() {
                    patch = Some(p);
                }
                baseline = Some(Patch::from_bridge(
                    plan.next
                        .baseline
                        .into_iter()
                        .map(|(at, c)| (at, c.state, None))
                        .collect(),
                    vec![],
                )?);
                let mut i = old.clone();
                i.version = version;
                asset = Some(key);
                summary = Some(Summary {
                    previous,
                    version,
                    preserved: plan.preserved,
                    changed: changed.len(),
                    instance_id: id,
                });
                (id, Some(i))
            }
        };
        Ok(Plan {
            event: Event {
                linked_id,
                info,
                patch,
                baseline,
                summary,
            },
            asset,
        })
    }
}

/// A bridge planner must not repurpose locked instances, towers or supports.
pub(super) fn reserved(history: &History) -> Result<BTreeSet<Point>> {
    let mut set = BTreeSet::new();
    for (_, (info, stored)) in active(history) {
        for &[x, y, z, _] in &stored.writes {
            let p = [x, y, z];
            if info.part(p).is_some_and(|v| {
                v.locked || matches!(v.role.as_str(), "tower" | "pier" | "protected")
            }) {
                set.insert(p);
            }
        }
    }
    Ok(set)
}

/// Only explicitly tagged, active parts inherit a road. A detached instance
/// becomes ordinary user content, even if its original placement is in history.
pub(super) fn road_parts(history: &History) -> BTreeSet<Point> {
    let mut set = BTreeSet::new();
    for (_, (info, stored)) in active(history) {
        for &[x, y, z, _] in &stored.writes {
            let p = [x, y, z];
            if info
                .part(p)
                .is_some_and(|v| !v.locked && matches!(v.role.as_str(), "road" | "lamp"))
            {
                set.insert(p);
            }
        }
    }
    set
}

pub(super) fn owners(history: &History) -> BTreeMap<Point, u32> {
    active(history)
        .into_iter()
        .flat_map(|(id, (_, p))| p.writes.iter().map(move |&[x, y, z, _]| ([x, y, z], id)))
        .collect()
}
