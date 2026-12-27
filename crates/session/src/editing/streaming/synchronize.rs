//! Three-way migration creates a distinct Editor. Inspection borrows the old
//! workspace and never calls Editor::run on it, including on error/cancel.
use super::*;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub at: Point,
    pub dependency: Option<Point>,
    pub before: String,
    pub edited: String,
    pub incoming: String,
    pub can_keep: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub copied: usize,
    pub identical: usize,
    pub conflicts: Vec<Conflict>,
    pub can_replay: bool,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Decision {
    pub at: Point,
    pub keep_edit: bool,
}

pub struct Migration {
    expected_token: u64,
    origins: Vec<Chunk>,
    next: Document,
    loaded: usize,
}

fn state(base: &Volume, p: Point) -> Option<&BlockState> {
    tools::known(base, p).map(|id| &base.states[id as usize])
}
fn label(block: Option<&BlockState>) -> String {
    match block {
        None => "无法读取或受保护".into(),
        Some(b) => {
            let mut text = b.id().to_string();
            if !b.properties().is_empty() {
                text.push_str(
                    &serde_json::to_string(&tools::brush(b).properties).unwrap_or_default(),
                );
            }
            text
        }
    }
}

// A railing can be in an unchanged air cell even though its supports were
// removed in the newer world. Follow the local load path, not the whole map.
fn affected_support(
    old: &Volume,
    new: &Volume,
    at: Point,
    touched: &BTreeSet<Point>,
) -> Option<Point> {
    let [x, y, z] = at;
    for (dx, dz) in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)] {
        for depth in 0..=8 {
            if depth == 0 && dx == 0 && dz == 0 {
                continue;
            }
            let q = [x + dx, y - depth, z + dz];
            if touched.contains(&q) {
                continue;
            }
            let Some(prev) = state(old, q) else { break };
            if prev.id() == "minecraft:air" {
                if depth > 1 {
                    break;
                }
                continue;
            }
            if state(new, q) != Some(prev) {
                return Some(q);
            }
        }
    }
    // A load-bearing pier can be several columns along an elevated
    // deck. Follow only straight, continuous, originally supported runs.
    // Requiring an intervening void avoids treating a solid field as a
    // bridge and unrelated work on nearby foundations as a conflict.
    let solid = |p| {
        state(old, p).filter(|b| {
            !b.is_air()
                && !matches!(
                    b.name(),
                    "water" | "flowing_water" | "lava" | "flowing_lava"
                )
        })
    };
    for deck in [y - 1, y] {
        if solid([x, deck, z]).is_none() {
            continue;
        }
        for (dx, dz) in [(1, 0), (-1, 0), (0, -1), (0, 1)] {
            let mut gap = false;
            for offset in 0..=6 {
                let [cx, cz] = [x + offset * dx, z + offset * dz];
                let top = [cx, deck, cz];
                let Some(before) = solid(top) else { break };
                if gap && !touched.contains(&top) && state(new, top) != Some(before) {
                    return Some(top);
                }
                let below = [cx, deck - 1, cz];
                if state(old, below).is_none() {
                    break;
                }
                if solid(below).is_none() {
                    gap = true;
                    continue;
                }
                if offset == 0 {
                    continue;
                }
                if gap {
                    for depth in 1..=12 {
                        let q = [cx, deck - depth, cz];
                        let Some(prior) = solid(q) else { break };
                        if !touched.contains(&q) && state(new, q) != Some(prior) {
                            return Some(q);
                        }
                    }
                }
                break;
            }
        }
    }
    None
}

impl Migration {
    pub fn begin(old: &Editor, token: u64, source: Source) -> Result<Self> {
        let prev = old.stream.as_ref().ok_or("请打开要同步的世界工程")?;
        if old.token != token || old.pending.is_some() {
            return Err("工程已变化，请先应用或取消预览");
        }
        if source.bedrock != prev.source.bedrock || source.data_version != prev.source.data_version
        {
            return Err("同步需要同平台、同数据版本的存档，原工程仍然保留");
        }
        if old
            .effects
            .iter()
            .take(old.history.cursor)
            .any(|e| !e.secondary_water.is_empty() || !e.entity_writes.is_empty())
        {
            return Err("同步暂不支持改写方块实体或附加层，请保留原工程");
        }
        let origins = if prev.origins.is_empty() {
            vec![prev.center]
        } else {
            prev.origins.clone()
        };
        let next = Document::new(source, origins[0])?;
        Ok(Self {
            expected_token: token,
            origins,
            next,
            loaded: 0,
        })
    }
    pub fn remaining(&self) -> usize {
        self.origins.len() - self.loaded
    }
    pub fn capture(&mut self, center: Chunk, volume: Volume) -> Result<()> {
        if self.origins.get(self.loaded) != Some(&center)
            || self.next.source.kind() != volume.source
        {
            return Err("同步区域或来源顺序不一致");
        }
        if !volume.known_pages.iter().any(|&q| near(q, center)) {
            return Err("新版存档缺少原修改区域，已保留原工程");
        }
        // Overlapping windows must agree before any version can be published.
        for (&at, seen) in &self.next.pages {
            if near(at, center)
                && (!volume.known_pages.contains(&at)
                    || serde_json::to_vec(&Page::capture(&volume, at)?).ok()
                        != serde_json::to_vec(seen.as_ref()).ok())
            {
                return Err("同步期间原始区块发生变化，请重新选择存档");
            }
        }
        self.next.center = center;
        self.next.backup(&volume, &[])?;
        self.loaded += 1;
        Ok(())
    }
    fn check(&self, old: &Editor) -> Result<()> {
        if self.expected_token != old.token || old.pending.is_some() {
            return Err("同步期间工程已变化，未覆盖当前工作");
        }
        if self.remaining() != 0 {
            return Err("尚未读完所有修改区域");
        }
        Ok(())
    }
    pub fn review(&self, old: &Editor) -> Result<Review> {
        self.check(old)?;
        let base = self.next.restore()?;
        self.compare(old, &base)
    }
    fn compare(&self, old: &Editor, base: &Volume) -> Result<Review> {
        let mut report = Review {
            copied: 0,
            identical: 0,
            conflicts: vec![],
            can_replay: true,
        };
        let touched = old.net_changes(MAX_CELLS)?;
        for &at in &touched {
            let before = state(&old.base, at);
            let desired = state(&old.current, at);
            let incoming = state(base, at);
            if before == desired {
                continue;
            }
            if desired.is_none() {
                return Err("有修改的方块无法核实，原工程已保留");
            }
            if incoming == desired {
                report.identical += 1;
                report.can_replay = false;
                continue;
            }
            let dependency = affected_support(&old.base, base, at, &touched);
            if before == incoming && incoming.is_some() && dependency.is_none() {
                report.copied += 1;
            } else {
                report.can_replay = false;
                report.conflicts.push(Conflict {
                    at,
                    dependency,
                    before: label(before),
                    edited: label(desired),
                    incoming: label(incoming),
                    can_keep: incoming.is_some(),
                });
            }
        }
        // Membership-only history has no voxel effect. Replaying it on
        // air, a replacement or an unknown entity would silently claim
        // someone else's block. Keeping the new cell drops that membership.
        for group in groups::summaries(&old.history)? {
            for at in group.cells {
                if touched.contains(&at) {
                    continue;
                }
                let before = state(&old.base, at);
                let incoming = state(base, at);
                if before != incoming || incoming.is_none() {
                    if report.conflicts.len() >= MAX_CELLS {
                        return Err("同步冲突超过单次复核预算，请保留原工程");
                    }
                    report.can_replay = false;
                    report.conflicts.push(Conflict {
                        at,
                        dependency: None,
                        before: label(before),
                        edited: format!("保留独立组 {} 的归属", group.id),
                        incoming: label(incoming),
                        can_keep: false,
                    });
                }
            }
        }
        if report.can_replay {
            report.can_replay = old
                .effects
                .iter()
                .take(old.history.cursor)
                .flat_map(|e| &e.cells)
                .all(|&q| state(&old.base, q) == state(base, q));
        }
        Ok(report)
    }
    pub fn finish(&self, old: &Editor, decisions: &[Decision]) -> Result<(Editor, Preview)> {
        self.check(old)?;
        let base = self.next.restore()?;
        let review = self.compare(old, &base)?;
        let choices: BTreeMap<_, _> = decisions.iter().map(|d| (d.at, d.keep_edit)).collect();
        if decisions.len() != review.conflicts.len()
            || choices.len() != decisions.len()
            || review
                .conflicts
                .iter()
                .any(|c| choices.get(&c.at).is_none_or(|keep| *keep && !c.can_keep))
        {
            return Err("请逐处处理冲突，受保护区域只能保留新版");
        }
        let mut wanted = BTreeMap::new();
        for at in old.net_changes(MAX_CELLS)? {
            if choices.get(&at) == Some(&false) {
                continue;
            }
            let next = state(&old.current, at).ok_or("原工程修改已失效")?;
            if state(&old.base, at) != Some(next) && state(&base, at) != Some(next) {
                wanted.insert(at, next.clone());
            }
        }
        let build = |world: Volume, h: History| -> Result<(Editor, Preview)> {
            h.validate()?;
            let mut created = Editor::empty(world, h, i32::MIN, i32::MAX);
            created.data_version = self.next.source.data_version;
            created.material_origin = materials::Origin::from_window(&created.base);
            created.stream = Some(self.next.clone());
            created.saved = u32::MAX;
            let (next, view) = Editor::from_source(created)?;
            let diff = next.net_changes(MAX_CELLS)?;
            for &at in &diff {
                let current = state(&next.current, at);
                if state(&next.base, at) != current && wanted.get(&at) != current {
                    return Err("迁移会改动未指定的方块");
                }
            }
            if wanted
                .iter()
                .any(|(&p, id)| state(&next.current, p) != Some(id))
            {
                return Err("部分修改无法核实，未切换工程");
            }
            // Make sure the new project is independently recoverable before
            // the caller swaps it in. The old project remains unchanged.
            next.serialize_project()?;
            Ok((next, view))
        };
        if review.can_replay && old.history.cursor == old.history.steps.len() {
            let mut h = old.history.clone();
            h.revision = h.revision.max(1);
            if let Ok(candidate) = build(base.clone(), h) {
                return Ok(candidate);
            }
        }
        // Conflicting original operations may be broad fills. Materialize
        // reviewed net writes rather than re-applying a fill to a newer street.
        let mut h = History {
            hotbar: old.history.hotbar.clone(),
            protected: old.history.protected,
            revision: 1,
            ..History::default()
        };
        let mut world = base.clone();
        if !wanted.is_empty() {
            let patch = Patch::from_bridge(
                wanted.iter().map(|(&p, b)| (p, b.clone(), None)).collect(),
                vec![],
            )?;
            patch.apply(&mut world)?;
            h.steps.push(Step::Patch(patch));
            h.cursor += 1;
        }
        for g in groups::summaries(&old.history)? {
            let cells = g
                .cells
                .into_iter()
                .filter(|p| {
                    choices.get(p) != Some(&false)
                        && state(&world, *p).is_some_and(|b| b.id() != "minecraft:air")
                        && state(&old.current, *p) == state(&world, *p)
                })
                .collect::<Vec<_>>();
            if !cells.is_empty() {
                h.steps.push(Step::GroupStart {
                    group_size: cells.len(),
                });
                h.cursor += 1;
                groups::record(
                    &mut h,
                    &groups::Intent::Transform {
                        owner: None,
                        dest: cells,
                    },
                    None,
                    &Effect::default(),
                    &world,
                )?;
            }
        }
        build(base, h)
    }
}
