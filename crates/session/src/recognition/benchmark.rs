//! Local, single-target comparisons on an immutable review. Manual labels and
//! assisted results have distinct schemas. Neither can authorize a write to a
//! project, approve a candidate, or start a library operation.
use super::{Guidance, Item, Result, Review};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const MAX_SLOTS: usize = 65_536;

#[derive(Deserialize, Serialize)]
enum ReferenceFormat {
    #[serde(rename = "owf-manual-reference-v1")]
    V1,
}

#[derive(Deserialize, Serialize)]
enum Origin {
    #[serde(rename = "manual")]
    Manual,
}

/// Self-reported context, independent of who drew the reference. Never
/// infer blindness from the current screen or upgrade legacy references.
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase", try_from = "String")]
enum Exposure {
    Blind,
    Practice,
    #[default]
    Unknown,
}

impl TryFrom<String> for Exposure {
    type Error = &'static str;
    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        match value.as_str() {
            "blind" => Ok(Self::Blind),
            "practice" => Ok(Self::Practice),
            "unknown" => Ok(Self::Unknown),
            _ => Err("人工参考的查看状态无效"),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Timing {
    active_ms: u64,
    paused_ms: u64,
    edits: u32,
    undo: u32,
    redo: u32,
}

impl Timing {
    fn check(&self, manual: bool) -> Result<()> {
        if self.active_ms == 0
            || self.active_ms.saturating_add(self.paused_ms) > 7 * 86_400_000
            || self
                .edits
                .saturating_add(self.undo)
                .saturating_add(self.redo)
                > 1_000_000
            || (manual && self.edits == 0)
        {
            return Err("标注时长或操作次数无效".into());
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reference {
    schema: ReferenceFormat,
    kind: Origin,
    #[serde(default)]
    exposure: Exposure,
    snapshot_digest: String,
    slots: Vec<usize>,
    shared: Vec<usize>,
    excluded: Vec<usize>,
    timing: Timing,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Trial {
    candidate_id: String,
    timing: Timing,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    snapshot_digest: String,
    reference: Option<Reference>,
    assisted: Option<Trial>,
    #[serde(default)]
    pub save: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Assisted {
    kind: &'static str,
    candidate_id: String,
    timing: Timing,
    slots: Vec<usize>,
    shared: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pins: Option<Pins>,
}

#[derive(Serialize)]
struct Pins {
    positive: usize,
    negative: usize,
    shared: usize,
    total: usize,
}

impl From<&Guidance> for Pins {
    fn from(g: &Guidance) -> Self {
        let (positive, negative, shared) = (g.positive.len(), g.negative.len(), g.shared.len());
        Self {
            positive,
            negative,
            shared,
            total: positive + negative + shared,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PointScore {
    step: usize,
    source: &'static str,
    #[serde(flatten)]
    pins: Pins,
    geometry: Overlap,
    shared_score: Overlap,
    excluded_hits: usize,
}

#[derive(Serialize)]
struct Overlap {
    tp: usize,
    fp: usize,
    #[serde(rename = "fn")]
    missed: usize,
    iou: Option<f64>,
}

impl Overlap {
    fn measure(reference: &[usize], selection: &[usize]) -> Self {
        let tp = reference
            .iter()
            .filter(|s| selection.binary_search(s).is_ok())
            .count();
        let fp = selection.len() - tp;
        let missed = reference.len() - tp;
        let union = tp + fp + missed;
        Self {
            tp,
            fp,
            missed,
            iou: if union == 0 {
                None
            } else {
                Some(tp as f64 / union as f64)
            },
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Score {
    geometry: Overlap,
    shared: Overlap,
    excluded_hits: usize,
    saved_ms: i64,
}

impl Reference {
    fn excluded_hits(&self, slots: &[usize]) -> usize {
        self.excluded
            .iter()
            .filter(|s| slots.binary_search(s).is_ok())
            .count()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    schema: &'static str,
    snapshot_digest: String,
    revision: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    reference: Option<Reference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    assisted: Option<Assisted>,
    #[serde(skip_serializing_if = "Option::is_none")]
    score: Option<Score>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point_curve: Option<Vec<PointScore>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    snapshot_digest: String,
    restricted: Vec<usize>,
}

impl Review {
    pub fn set_benchmark_source(&mut self, mut source: Source) -> Result<()> {
        if self.benchmark_source.is_some() {
            return Err("本次复核已绑定标注来源".into());
        }
        if source.snapshot_digest.len() != 64
            || !source
                .snapshot_digest
                .bytes()
                .all(|v| v.is_ascii_hexdigit())
            || source.restricted.len() > self.solid.len()
        {
            return Err("标注来源摘要或受阻清单无效".into());
        }
        source.restricted.sort_unstable();
        if source.restricted.windows(2).any(|p| p[0] == p[1])
            || source.restricted.iter().any(|s| !self.solid.contains(s))
        {
            return Err("受阻清单含重复或未知的方块编号".into());
        }
        self.benchmark_source = Some(source);
        Ok(())
    }

    pub fn benchmark(&self, revision: u32, mut request: Request) -> Result<Report> {
        if revision != self.view.revision {
            return Err("候选修订已变化，请重新检查".into());
        }
        let source = self
            .benchmark_source
            .as_ref()
            .ok_or("当前会话未绑定标注来源")?;
        if request.snapshot_digest != source.snapshot_digest {
            return Err("基准快照与当前来源不一致".into());
        }
        if request.reference.is_none() && request.assisted.is_none() {
            return Err("请先完成手工标注或辅助复核".into());
        }
        let check_slots = |slots: &mut [usize]| -> Result<()> {
            if slots.len() > MAX_SLOTS || slots.len() > self.solid.len() {
                return Err("标注范围超出当前快照".into());
            }
            slots.sort_unstable();
            if slots.windows(2).any(|w| w[0] == w[1]) {
                return Err("标注含重复方块".into());
            }
            if slots
                .iter()
                .any(|s| !self.solid.contains(s) || source.restricted.binary_search(s).is_ok())
            {
                return Err("标注含未观测、空气或受阻方块".into());
            }
            Ok(())
        };
        if let Some(r) = &mut request.reference {
            if r.snapshot_digest != source.snapshot_digest || r.slots.is_empty() {
                return Err("手工参考为空或属于其他快照".into());
            }
            r.timing.check(true)?;
            check_slots(&mut r.slots)?;
            check_slots(&mut r.shared)?;
            check_slots(&mut r.excluded)?;
            if r.shared.iter().any(|s| r.slots.binary_search(s).is_err())
                || r.excluded.iter().any(|s| r.slots.binary_search(s).is_ok())
            {
                return Err("共墙必须属于目标，排除格不能同时属于目标".into());
            }
        }
        let assisted = if let Some(trial) = request.assisted {
            trial.timing.check(false)?;
            let item = self
                .view
                .candidates
                .iter()
                .find(|c| c.id == trial.candidate_id)
                .ok_or("当前修订没有这个候选")?;
            if item.incomplete || !item.reasons.is_empty() || item.cells.is_empty() {
                return Err("候选不完整或仍待复核，无法计入辅助结果".into());
            }
            let mut slots = item.cells.clone();
            check_slots(&mut slots)?;
            Some(Assisted {
                kind: "assisted",
                candidate_id: trial.candidate_id,
                timing: trial.timing,
                slots,
                shared: self.shared_members(item),
                pins: item.guidance.as_ref().map(Pins::from),
            })
        } else {
            None
        };
        let score = request
            .reference
            .as_ref()
            .zip(assisted.as_ref())
            .map(|(r, a)| Score {
                geometry: Overlap::measure(&r.slots, &a.slots),
                shared: Overlap::measure(&r.shared, &a.shared),
                excluded_hits: r.excluded_hits(&a.slots),
                saved_ms: r.timing.active_ms as i64 - a.timing.active_ms as i64,
            });
        let point_curve = match (&request.reference, &assisted) {
            (Some(r), Some(a)) if a.pins.is_some() => self.point_curve(&a.candidate_id, r, source),
            _ => None,
        };
        Ok(Report {
            schema: "owf-benchmark-v1",
            snapshot_digest: request.snapshot_digest,
            revision,
            reference: request.reference,
            assisted,
            score,
            point_curve,
        })
    }

    fn point_curve(
        &self,
        id: &str,
        reference: &Reference,
        source: &Source,
    ) -> Option<Vec<PointScore>> {
        // Replay is optional. Bound the reconstruction of large grids, solver
        // cancellation polls and scoring separately from the ordinary result.
        let volume: usize = self.scene.size.iter().map(|&n| n as usize).product();
        if volume.saturating_mul(self.view.history.len()) > 32 * 1024 * 1024 {
            return None;
        }
        let mut polls = 0;
        let mut remaining: usize = 4 * 1024 * 1024;
        let mut points = Vec::new();
        self.replay_mask_trace(
            id,
            self.view.revision,
            || {
                polls += 1;
                polls > 131_072
            },
            |step, origin, action, item| {
                if !matches!(action.op.as_str(), "guide" | "suggest") {
                    return Ok(());
                }
                remaining = remaining
                    .checked_sub(
                        item.cells.len()
                            + reference.slots.len()
                            + reference.shared.len()
                            + reference.excluded.len(),
                    )
                    .ok_or("曲线计分超过预算")?;
                if !source.restricted.is_empty()
                    && item
                        .cells
                        .iter()
                        .any(|s| source.restricted.binary_search(s).is_ok())
                {
                    return Err("引导步骤包含受阻方块".into());
                }
                let g = item.guidance.as_ref().ok_or("引导记录缺失")?;
                let mut shared = g.shared.clone();
                shared.sort_unstable();
                points.push(PointScore {
                    step,
                    source: origin,
                    pins: Pins::from(g),
                    geometry: Overlap::measure(&reference.slots, &item.cells),
                    shared_score: Overlap::measure(&reference.shared, &shared),
                    excluded_hits: reference.excluded_hits(&item.cells),
                });
                Ok(())
            },
        )
        .ok()?;
        (!points.is_empty()).then_some(points)
    }

    fn shared_members(&self, item: &Item) -> Vec<usize> {
        // Use the same sibling rule as candidate inspection. An independent
        // guided overlay may intersect its entire source; that is not a wall.
        let verified_building = |c: &Item| {
            c.parent.is_none()
                && c.kind == "building"
                && c.guidance.is_none()
                && !c.incomplete
                && c.reasons.is_empty()
        };
        let mut shared = BTreeSet::new();
        if let Some(g) = &item.guidance {
            shared.extend(g.shared.iter().copied());
        }
        // Keep the 128 history bits separately per owner and slot. Building
        // the product of owners and slots could exceed the selection budget.
        const {
            assert!(super::MAX_ACTIONS <= u128::BITS as usize);
        }
        let mut owners = BTreeMap::new();
        let mut explicit = BTreeMap::new();
        for (step, a) in self.view.history.iter().enumerate() {
            if a.op != "share" || !a.ids.contains(&item.id) {
                continue;
            }
            for id in &a.ids {
                *owners.entry(id).or_insert(0u128) |= 1u128 << step;
            }
            for &slot in &a.slots {
                *explicit.entry(slot).or_insert(0u128) |= 1u128 << step;
            }
        }
        for other in &self.view.candidates {
            if item.id == other.id || item.parent != other.parent {
                continue;
            }
            let compare =
                item.parent.is_some() || (verified_building(item) && verified_building(other));
            let steps = owners.get(&other.id).copied().unwrap_or_default();
            if !compare && steps == 0 {
                continue;
            }
            for &s in &other.cells {
                if (compare || explicit.get(&s).is_some_and(|mask| mask & steps != 0))
                    && item.cells.binary_search(&s).is_ok()
                {
                    shared.insert(s);
                }
            }
        }
        shared.into_iter().collect()
    }
}
