//! Bounded Riverbend generation. A read-only report and an edit are separate
//! requests. Only Rust can construct fragments, ownership and the history event.
use super::*;
use owf_world::district::Proposal;
use owf_world::district_evaluation::{self as graph, Fragment, Node, Ownership};
type Point = [i32; 3];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub road_shift: bool,
    pub ridge_shift: bool,
    pub paving_only: bool,
    pub short_approach: bool,
    pub locked: bool,
    pub facade_width: u16,
    pub road_width: u16,
    pub mode: String,
}
#[derive(Clone)]
struct Prepared {
    fragments: Vec<Fragment>,
    widths: Vec<u16>,
    backtracks: Vec<serde_json::Value>,
    candidates: Vec<String>,
}
#[derive(Debug)]
struct Problem {
    node: Node,
    code: &'static str,
    message: String,
    at: Option<Point>,
}
impl Problem {
    fn new(node: Node, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            node,
            code,
            message: message.into(),
            at: None,
        }
    }
    fn at(mut self, p: Point) -> Self {
        self.at = Some(p);
        self
    }
}
mod fragments;

use owf_world::district::{CurrentCell, Revision};
use serde_json::{Value as Json, json};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    sync::{Arc, Mutex, atomic::AtomicBool},
};
mod journal;
mod report;
pub(super) use journal::Event;

/// Shared outside the workspace mutex, so cancellation can interrupt the reader.
#[derive(Clone, Default)]
pub struct Stop(Arc<AtomicBool>);
impl Stop {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release)
    }
    pub(crate) fn stopped(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}
#[derive(Default)]
pub struct Clock(Mutex<Option<(u64, u64, Stop)>>);
impl Clock {
    pub fn begin(&self, token: u64, generation: u64) -> Result<Stop> {
        if generation == 0 || generation > 9_007_199_254_740_991 {
            return Err("无效的生成请求序号");
        }
        let mut current = self.0.lock().map_err(|_| "街区任务不可用")?;
        if let Some((old, id, stop)) = &*current {
            if token < *old || (token == *old && generation <= *id) {
                return Err("已丢弃迟到的街区请求");
            }
            stop.cancel()
        }
        let stop = Stop::default();
        *current = Some((token, generation, stop.clone()));
        Ok(stop)
    }
    pub fn cancel(&self, token: u64, generation: u64) -> Result<()> {
        let mut state = self.0.lock().map_err(|_| "街区任务不可用")?;
        if let Some((old, id, stop)) = &*state {
            if token != *old || generation < *id {
                return Ok(());
            }
            stop.cancel();
        }
        // Remember an early cancellation even if the worker hasn't started.
        let stop = Stop::default();
        stop.cancel();
        *state = Some((token, generation, stop));
        Ok(())
    }
}
impl Settings {
    fn validate(&self) -> Result<()> {
        if !matches!(self.road_width, 11 | 13)
            || !matches!(self.facade_width, 29 | 30)
            || !matches!(
                self.mode.as_str(),
                "whole" | "partition_forward" | "partition_shuffled" | "cleared_cache"
            )
        {
            return Err("街区规则或分区模式不受支持");
        }
        Ok(())
    }
    fn geometry(&self) -> (bool, bool, bool, bool, u16, u16) {
        (
            self.road_shift,
            self.ridge_shift,
            self.short_approach,
            self.locked,
            self.facade_width,
            self.road_width,
        )
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    pub settings: Settings,
    pub generation: u64,
    pub revision: u32,
    pub snapshot_digest: String,
}

#[derive(Default)]
pub(super) struct Runtime {
    latest: u64,
    accepted: Option<Review>,
    cache: Option<graph::Cache>,
    prepared: Option<CachedLayout>,
}
struct CachedLayout {
    settings: Settings,
    plan: Prepared,
    // Raw, pre-generator decision inputs. A cached layout is reusable only
    // when every observed cell, including empty clearance, is unchanged.
    base: BTreeMap<Point, (BlockState, bool)>,
}
struct Review {
    token: u64,
    revision: u32,
    generation: u64,
    digest: String,
    stop: Stop,
    event: Event,
}
pub(super) fn last(history: &History) -> Option<&Event> {
    history.steps[..history.cursor]
        .iter()
        .rev()
        .find_map(|s| match s {
            Step::Generation(e) => Some(e.as_ref()),
            _ => None,
        })
}
pub(super) fn settings(history: &History) -> Option<Settings> {
    last(history).map(|e| e.settings.clone())
}

const MIN: Point = [-56, 59, -22];
const MAX: Point = [39, 77, 47];
fn area() -> Box3i {
    Box3i::from_corners(MIN, MAX)
}
fn in_corridor([x, y, z]: Point) -> bool {
    area().contains([x, y, z])
        && ((z >= 17 && y >= 66) || ((-16..=16).contains(&z) && (-6..=6).contains(&x) && y == 68))
}
fn source(world: &Volume) -> bool {
    world.source == "schem"
        && world.min == MIN
        && world.max == MAX
        && world.entity_cells.contains(&[-16, 65, -10])
}

fn regroup(mut data: Vec<Fragment>, mode: &str) -> Vec<Fragment> {
    if !mode.starts_with("partition_") {
        return data;
    }
    let mut map = BTreeMap::new();
    for f in data.drain(..) {
        let key = |p: Point| (f.node, p.map(|v| v.div_euclid(16)));
        let empty = || Fragment {
            node: f.node,
            reads: Vec::new(),
            changes: Vec::new(),
        };
        for p in f.reads {
            map.entry(key(p)).or_insert_with(empty).reads.push(p)
        }
        for p in f.changes {
            map.entry(key(p.at)).or_insert_with(empty).changes.push(p)
        }
    }
    let mut result = map.into_values().collect::<Vec<_>>();
    if mode == "partition_shuffled" {
        result.reverse();
        for fragment in &mut result {
            fragment.reads.reverse();
            fragment.changes.reverse()
        }
    }
    result
}

fn snapshot(
    editor: &Editor,
    prior: &Ownership,
    plan: &Prepared,
    locked: &impl Fn(Point) -> bool,
) -> BTreeMap<Point, (BlockState, bool)> {
    let mut facts = BTreeMap::new();
    for f in &plan.fragments {
        for &p in f.reads.iter().chain(f.changes.iter().map(|c| &c.at)) {
            if facts.contains_key(&p) {
                continue;
            }
            if let Some(state) = tools::read(&editor.current, p) {
                let base = prior
                    .get(&p)
                    .filter(|o| o.generated == state)
                    .map(|o| o.base.clone())
                    .unwrap_or(state);
                facts.insert(p, (base, locked(p)));
            }
        }
    }
    facts
}
fn issue(err: graph::Issue) -> Problem {
    let message = match err.code {
        "protected_conflict" => "该格被保护、手工修改或由其他实例锁定",
        "manual_conflict" => "手工修改和本次生成同时改动此格",
        "owner_conflict" => "两个生成对象要求写入同一格",
        "write_out_of_bounds" => "超出当前街区允许写入的范围",
        "cancelled" => "街区任务已取消",
        "search_budget_exceeded" => "分区读取或生成超出预算",
        _ => "现场数据已变化或缺失，请检查标记位置后重算",
    };
    Problem {
        node: err.node,
        code: err.code,
        message: message.into(),
        at: err.at,
    }
}

impl Editor {
    pub fn district_report(
        &mut self,
        token: u64,
        revision: u32,
        generation: u64,
        settings: Settings,
        stop: Stop,
    ) -> Result<Json> {
        if token != self.token
            || self.pending.is_some()
            || self.history.revision != revision
            || generation == 0
            || generation <= self.graph.latest
        {
            return Err("街区计算已过期，或有待确认的修改");
        }
        self.graph.latest = generation;
        self.graph.accepted = None;
        settings.validate()?;
        let cancelled = || stop.stopped();
        if cancelled() {
            return Err("街区任务已取消");
        }
        if !source(&self.current)
            || self.low > MIN[1]
            || self.high < MAX[1]
            || !self.live_entities.contains_key(&[-16, 65, -10])
            || !tools::read(&self.current, [-52, 69, 43])
                .is_some_and(|s| s.id() == "minecraft:oak_log")
        {
            return Ok(report::rejection(
                generation,
                Problem::new(
                    Node::TerrainSnapshot,
                    "missing_inputs",
                    "当前场景不是完整的河湾街区。请打开河湾街区示例或其工程副本。",
                ),
            ));
        }
        let prior = last(&self.history)
            .map(Event::decode)
            .transpose()?
            .unwrap_or_default();
        let mut guarded = self.guarded_materials();
        for p in linked::reserved(&self.history)? {
            guarded.insert(p);
        }
        let region = self
            .history
            .protected
            .map(|[a, b]| Box3i::from_corners(a, b));
        for (step, eff) in self.history.steps[..self.history.cursor]
            .iter()
            .zip(&self.effects)
        {
            if !matches!(step, Step::Generation(_)) {
                for &p in &eff.cells {
                    guarded.insert(p);
                }
            }
        }
        let locked = |p: Point| guarded.contains(p) || region.is_some_and(|b| b.contains(p));
        let clear = settings.mode == "cleared_cache";
        let reusable = self.graph.prepared.as_ref().filter(|p| {
            !clear
                && p.settings.geometry() == settings.geometry()
                && p.base == snapshot(self, &prior, &p.plan, &locked)
        });
        let reused = reusable.is_some();
        let plan = if let Some(cache) = reusable {
            let mut next = fragments::repave(&cache.plan, &settings);
            for f in &mut next.fragments {
                for c in &mut f.changes {
                    c.before = prior
                        .get(&c.at)
                        .map(|o| o.generated.clone())
                        .or_else(|| tools::read(&self.current, c.at))
                        .ok_or("原有候选格已不可读")?;
                }
            }
            next
        } else {
            match fragments::prepare(self, &settings, &prior, &cancelled) {
                Ok(v) => v,
                Err(_) if cancelled() => return Err("街区任务已取消"),
                Err(e) => return Ok(report::rejection(generation, e)),
            }
        };
        let mut allowed = Selection::empty();
        for p in prior.keys().copied().chain(
            plan.fragments
                .iter()
                .flat_map(|f| f.changes.iter().map(|c| c.at)),
        ) {
            if in_corridor(p) {
                allowed.insert(p);
            }
        }
        let version = Revision {
            project: revision,
            dependencies: 1,
        };
        let width = u64::from(settings.road_width);
        let versions = [
            1 + u64::from(settings.ridge_shift),
            width + 32 * u64::from(settings.road_shift),
            width + 32 * u64::from(settings.short_approach),
            u64::from(settings.facade_width) + 64 * u64::from(settings.locked),
            1 + u64::from(settings.paving_only),
            1,
        ];
        let request = graph::Request {
            revision: version,
            generation,
            seed: 1898,
            graph_version: 1,
            rule_version: 1,
            versions,
            fragments: regroup(plan.fragments.clone(), &settings.mode),
            budget: Budget::new(262144, 8192),
        };
        let cache = if clear {
            None
        } else {
            self.graph.cache.as_ref()
        };
        let evaluation = graph::evaluate(
            &request,
            version,
            generation,
            &prior,
            cache,
            &allowed,
            |p| {
                tools::read(&self.current, p).map(|state| CurrentCell {
                    state,
                    protected: locked(p),
                })
            },
            cancelled,
        );
        let e = match evaluation {
            Ok(e) => e,
            Err(_) if cancelled() => return Err("街区任务已取消"),
            Err(err) => return Ok(report::rejection(generation, issue(err))),
        };
        if cancelled() {
            return Err("街区任务已取消");
        }
        let digest = report::signature(&e);
        let output = report::success(generation, &plan, &e, &digest, reused, versions);
        let facts = snapshot(self, &prior, &plan, &locked);
        let candidate = if e.batch.is_empty() {
            None
        } else {
            Some(Event::new(
                settings.clone(),
                Patch::from_batch(e.batch),
                &e.ownership,
            )?)
        };
        if cancelled() {
            return Err("街区任务已取消");
        }
        self.graph.cache = Some(e.cache);
        self.graph.prepared = Some(CachedLayout {
            settings,
            plan,
            base: facts,
        });
        self.graph.accepted = candidate.map(|event| Review {
            token,
            revision,
            generation,
            digest,
            stop,
            event,
        });
        Ok(output)
    }
    pub(super) fn graph_step(&mut self, request: PreviewRequest) -> Result<Event> {
        let review = self
            .graph
            .accepted
            .take()
            .ok_or("请先运行街区生成图核对候选")?;
        if review.stop.stopped()
            || review.token != self.token
            || review.revision != self.history.revision
            || review.revision != request.revision
            || review.generation != request.generation
            || review.event.settings != request.settings
            || review.digest != request.snapshot_digest
        {
            return Err("街区方案已失效、取消或参数改变，请重新计算");
        }
        Ok(review.event)
    }
}
