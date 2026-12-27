//! Reconcile immutable partitions on the current session. Raw coordinates,
//! owners and before-states never come from MCP or the desktop.
use super::*;
use owf_world::district::{self as world, CurrentCell, Partition, Proposal, Revision};
use owf_world::tools::ToolError;
pub(super) mod street;
type Point = [i32; 3];
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    Modern,
    VictorianHarbor,
}
impl Preset {
    fn id(self) -> &'static str {
        match self {
            Self::Modern => "minecraft:gray_concrete",
            Self::VictorianHarbor => "minecraft:stone_bricks",
        }
    }
}
#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Order {
    Forward,
    Reverse,
    Whole,
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    ManualUi,
    ProceduralNode,
    McpRequest,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub project: u32,
    pub dependencies: u64,
    pub preset: Preset,
    pub order: Order,
    pub trigger: Trigger,
    pub budget: usize,
    pub road: Option<road::Request>,
    pub street: Option<street::Request>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Change {
    at: Point,
    owner: String,
    part: String,
    block: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Page {
    page: Point,
    changed: usize,
    duplicates: usize,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Report {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) street: Option<street::Summary>,
    project: u32,
    dependencies: u64,
    trigger: Trigger,
    order: Order,
    preset: Preset,
    riverbend: bool,
    pub(super) bounds: [Point; 2],
    pub(super) pages: Vec<Page>,
    pub(super) duplicates: usize,
    writes: Vec<Change>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Event {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) street: Option<street::State>,
    pub(super) report: Report,
    pub(super) road: Option<road::Report>,
    pub(super) district_patch: Patch,
}
impl Event {
    pub(super) fn feedback(&self, feedback: &mut terrain::Feedback) {
        let writes = &self.report.writes;
        for item in writes.iter().step_by(writes.len().div_ceil(4096).max(1)) {
            let [x, y, z] = item.at;
            let floor = y.saturating_sub(1);
            feedback.columns.push(if item.block == "minecraft:air" {
                [x, z, y, floor]
            } else {
                [x, z, floor, y]
            });
        }
    }
    pub(super) fn joint_description(&self) -> String {
        let Some(s) = &self.report.street else {
            return "地形方案".into();
        };
        let moved = s
            .shops
            .iter()
            .filter(|shop| shop.previous.is_some_and(|p| p != shop.door))
            .count();
        let fixed = s.shops.iter().filter(|shop| shop.locked).count();
        format!(
            "山体与街道 {} · 共 {} 格 · 搬迁 {} 家 · 原址锁定 {} 家。核对后一起应用，可一次撤销",
            s.id,
            self.report.writes.len(),
            moved,
            fixed
        )
    }
    pub(super) fn size(&self) -> Result<usize> {
        let n = self.district_patch.size()?;
        let r = &self.report;
        if n != r.writes.len()
            || usize::from(r.riverbend)
                + usize::from(self.road.is_some())
                + usize::from(self.street.is_some())
                != 1
            || self.street.is_some() != r.street.is_some()
            || r.pages.is_empty()
            || r.pages.len() > n
            || r.duplicates > n
            || n > 8192
        {
            return Err("街区归属数量无效");
        }
        if let (Some(state), Some(summary)) = (&self.street, &r.street) {
            state.validate(summary)?;
        }
        if let Some(ref report) = self.road {
            road::Event {
                report: report.clone(),
                road_patch: self.district_patch.clone(),
            }
            .size()?;
        }
        for (&[x, y, z, i], c) in self.district_patch.writes.iter().zip(&r.writes) {
            if c.at != [x, y, z]
                || c.owner.is_empty()
                || c.owner.len() > 128
                || c.part.len() > 64
                || self
                    .district_patch
                    .palette
                    .get(i as usize)
                    .is_none_or(|b| b.id != c.block)
            {
                return Err("街区归属与修改坐标不一致");
            }
        }
        Ok(n)
    }
}
pub(super) fn report(h: &History, pending: Option<&Step>) -> Option<Report> {
    let mut report = match pending {
        Some(Step::District(e)) => Some(e.report.clone()),
        Some(_) => None,
        None => h.steps[..h.cursor]
            .last()
            .and_then(|s| {
                if let Step::District(e) = s {
                    Some(e.report.clone())
                } else {
                    None
                }
            })
            .or_else(|| street::latest(h, None).map(|(_, e)| e.report.clone())),
    }?;
    if pending.is_none() {
        street::mark_edits(h, &mut report);
    }
    Some(report)
}
/// Fixed review scene. Only the known blank road slots of this blueprint are
/// eligible; neither a free-form selection nor caller-provided writes are accepted.
fn riverbend(e: &Editor, preset: Preset) -> Result<Patch> {
    if e.current.source != "schem" || !e.live_entities.contains_key(&[-16, 65, -10]) {
        return Err("请先打开河湾镇示例，或使用已应用的道路");
    }
    for (p, id) in [
        ([18, 65, -18], "minecraft:oak_log"),
        ([-16, 66, -9], "minecraft:light_blue_stained_glass"),
        ([-5, 69, -8], "minecraft:lantern"),
        ([5, 69, 8], "minecraft:lantern"),
    ] {
        if !tools::read(&e.current, p).is_some_and(|s| s.id() == id) {
            return Err("河湾镇保留对象不匹配，禁止套用固定样本");
        }
    }
    let mut manual = BTreeSet::new();
    for (step, eff) in e.history.steps[..e.history.cursor].iter().zip(&e.effects) {
        if !matches!(step, Step::District(_)) {
            manual.extend(eff.cells.iter().copied());
        }
    }
    let target = BlockState::new(preset.id()).map_err(|_| "铺装预设无效")?;
    let mut cells = vec![];
    for z in -12i32..=12 {
        let w = if z.abs() <= 8 { 5 } else { 2 };
        for x in -w..=w {
            let p = [x, 68, z];
            let state = tools::read(&e.current, p).ok_or("河湾镇路面超出已知范围")?;
            if manual.contains(&p)
                || !matches!(
                    state.id(),
                    "minecraft:stone_bricks" | "minecraft:gray_concrete"
                )
                || !state.properties().is_empty()
            {
                return Err("桥面或引道已有手改，请先检查冲突");
            }
            if state != target {
                cells.push((p, target.clone(), None))
            }
        }
    }
    Patch::from_bridge(cells, vec![])
}
impl Editor {
    /// Read the very same district proposal used on release. Only the
    /// transient conflict marker may be touched by the planner; restore it.
    pub fn street_feedback(
        &mut self,
        token: u64,
        op: Request,
    ) -> std::result::Result<terrain::Feedback, String> {
        if self.token != token || self.pending.is_some() {
            return Err("工程发生变化，请重新画线".into());
        }
        if op.street.is_none() || op.road.is_some() || op.trigger != Trigger::ManualUi {
            return Err("只接受当前视口手绘街道".into());
        }
        let previous = self.instance_conflict.take();
        let proposed = self.plan_district(op);
        let at = std::mem::replace(&mut self.instance_conflict, previous);
        let mut feedback = terrain::Feedback::default();
        match proposed {
            Ok(event) => {
                event.size()?;
                event.feedback(&mut feedback);
            }
            Err(message) => {
                feedback.warning =
                    Some(at.map_or_else(|| message.to_owned(), |p| format!("{message} {p:?}")))
            }
        }
        Ok(feedback)
    }
    pub(super) fn plan_district(&mut self, op: Request) -> Result<Event> {
        self.plan_district_with_terrain(op, None)
    }
    fn plan_district_with_terrain(
        &mut self,
        op: Request,
        mountain: Option<street::Follow<'_>>,
    ) -> Result<Event> {
        let revision = Revision {
            project: self.history.revision,
            dependencies: u64::from(self.history.revision) + 1,
        };
        if revision.project != op.project || revision.dependencies != op.dependencies {
            return Err("街区工程或依赖版本已变化，请重新生成");
        }
        if !(1..=8192).contains(&op.budget) {
            return Err("街区预算必须在 1 至 8192 格之间");
        }
        let mut street_info = None;
        let (patch, road, center, half) = if let Some(request) = op.street {
            if op.road.is_some() || op.trigger != Trigger::ManualUi {
                return Err("当前工程街道仅接受手动规划");
            }
            let (patch, summary, state) = street::plan(self, request, op.preset, mountain)?;
            let center = summary.path[0][2];
            street_info = Some((summary, state));
            (patch, None, center, 0)
        } else if let Some(spec) = op.road {
            if op.trigger == Trigger::McpRequest {
                return Err("固定 MCP 请求仅能操作河湾镇");
            }
            if spec
                .layers
                .get("road")
                .and_then(|l| l.get("road_surface"))
                .map(String::as_str)
                != Some(op.preset.id())
            {
                return Err("道路节点与目标预设不匹配");
            }
            let plan = self.plan_road(spec)?;
            let b = &plan.report.spec;
            let z = b.center[2];
            let half = i32::from(b.half_span);
            (plan.road_patch, Some(plan.report), z, half)
        } else {
            (riverbend(self, op.preset)?, None, 0, 8)
        };
        if patch.writes.is_empty() {
            return Err("街区没有净变化");
        }
        if patch.writes.len() > op.budget {
            return Err("街区净变化超过预算，未写入");
        }
        let owners = linked::owners(&self.history);
        let palette = patch
            .palette
            .iter()
            .map(Brush::state)
            .collect::<Result<Vec<_>>>()?;
        let mut parts = [
            Partition {
                revision,
                changes: vec![],
            },
            Partition {
                revision,
                changes: vec![],
            },
        ];
        let mut counts = BTreeMap::<Point, Page>::new();
        // A joint proposal stores one canonical write per voxel. Reclaimed
        // ground is attributed to terrain; active road/plot columns own
        // their finished grade and any buried support in the same column.
        let landmass = |[x, _, z]: Point| {
            street_info
                .as_ref()
                .is_some_and(|(_, s)| s.terrain_doc.is_some() && !s.occupied.contains(&[x, z]))
        };
        let mut bounds = [[i32::MAX; 3], [i32::MIN; 3]];
        let mut duplicates = 0;
        for &[x, y, z, i] in &patch.writes {
            let at = [x, y, z];
            if y < self.low || y > self.high || self.live_entities.contains_key(&at) {
                self.instance_conflict = Some(at);
                return Err("街区修改越出切片或涉及库存");
            }
            let section = if landmass(at) {
                "world:terrain"
            } else if street_info.is_some() {
                "world:street"
            } else if z.abs_diff(center) <= half as u32 {
                "harbor-bridge"
            } else {
                "world:road"
            };
            let owner = owners
                .get(&at)
                .map(|id| format!("instance-{id}"))
                .unwrap_or_else(|| section.into());
            let change = Proposal {
                owner,
                at,
                before: tools::read(&self.current, at).ok_or("街区含未知格")?,
                after: palette[i as usize].clone(),
            };
            let page = split(at).0;
            let entry = counts.entry(page).or_insert(Page {
                page,
                changed: 0,
                duplicates: 0,
            });
            entry.changed += 1;
            for (j, p) in at.into_iter().enumerate() {
                bounds[0][j] = bounds[0][j].min(p);
                bounds[1][j] = bounds[1][j].max(p);
            }
            if z == center {
                duplicates += 1;
                entry.duplicates += 1;
            }
            if z <= center {
                parts[0].changes.push(change.clone())
            }
            if z >= center {
                parts[1].changes.push(change)
            }
        }
        match op.order {
            Order::Forward => (),
            Order::Reverse => parts.reverse(),
            Order::Whole => {
                let southern = std::mem::take(&mut parts[1].changes);
                parts[0].changes.extend(southern)
            }
        }
        let guard = self
            .history
            .protected
            .and_then(|[lo, hi]| Box3i::new(lo, hi).ok());
        let reviewed = world::preview(
            revision,
            &parts,
            Budget::new(2 * op.budget, op.budget),
            |at| {
                Some(CurrentCell {
                    state: tools::read(&self.current, at)?,
                    protected: guard.is_some_and(|v| v.contains(at)),
                })
            },
            || false,
        )
        .map_err(|c| match c {
            world::Conflict::Protected(p) => {
                self.instance_conflict = Some(p);
                "街区涉及保护区，整笔拒绝"
            }
            world::Conflict::DifferentOwners(p)
            | world::Conflict::InvalidOwner(p)
            | world::Conflict::DifferentValues(p)
            | world::Conflict::ManualEdit(p)
            | world::Conflict::Tools(ToolError::UnknownBlock { at: p }) => {
                self.instance_conflict = Some(p);
                "分区归属或方块状态冲突"
            }
            _ => "街区依赖过期或预算不足",
        })?;
        // Keep the original typed Bedrock palette. A different ordering or any
        // difference between the approved and stored values aborts the whole plan.
        if reviewed.batch.len() != patch.writes.len() {
            return Err("街区批准数量不一致");
        }
        let mut writes = Vec::with_capacity(patch.writes.len());
        for (intent, &[x, y, z, i]) in reviewed.batch.intents.iter().zip(&patch.writes) {
            if intent.at != [x, y, z] || intent.state != palette[i as usize] {
                return Err("街区批准顺序或状态不一致");
            }
            let part = if landmass(intent.at) {
                "landmass"
            } else if street_info.is_some() {
                "street"
            } else if z.abs_diff(center) <= half as u32 {
                "deck"
            } else if z < center {
                "approach_north"
            } else {
                "approach_south"
            };
            writes.push(Change {
                at: intent.at,
                owner: reviewed.owners[&intent.at].clone(),
                part: part.into(),
                block: intent.state.id().to_string(),
            })
        }
        let (street, records) = street_info.unzip();
        let report = Report {
            project: op.project,
            dependencies: op.dependencies,
            order: op.order,
            preset: op.preset,
            trigger: op.trigger,
            riverbend: road.is_none() && street.is_none(),
            street,
            pages: counts.into_values().collect(),
            duplicates,
            bounds,
            writes,
        };
        Ok(Event {
            street: records,
            report,
            road,
            district_patch: patch,
        })
    }
}
