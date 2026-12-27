//! Deterministic, bounded joint search for the existing detached planning
//! document. Inactive on older city requests. Each hypothesis starts from
//! exactly the same terrain and keeps the original authored constraints.
use super::*;
use owf_world::site_solver::walk::{self, Network, Policy, Tag, Traveller, Voxel};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
mod spec;
use spec::*;
pub(super) use spec::{Review, Spec};
mod building;
mod delivery;
mod layout;
pub(in crate::world_plan) mod local;
mod movement;
mod outside;
mod shortcuts;
mod site;
mod trips;
use movement::Proof;
// Candidate and approval identities must not survive a change in planning
// semantics. The input schema remains compatible with existing v1 drafts.
const RULES: &str = "owf-joint-2";

#[derive(Clone)]
pub(super) struct Guidance {
    strategy: Strategy,
    sites: BTreeMap<String, (u32, Use, Point)>,
}
fn distance(a: Point, b: Point) -> i32 {
    (a[0] - b[0]).abs() + (a[1] - b[1]).abs()
}
fn signature(value: &impl Serialize) -> Result<String, String> {
    let data = serde_json::to_vec(value).map_err(|_| "无法核对联合方案数据")?;
    Ok(Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
fn elevation(cells: &[LandscapeColumn], p: Point) -> Option<i32> {
    cells[index(p)?]
        .surface
        .filter(|s| s.water().is_none())
        .map(|s| s.ground())
}
fn shoreline(cells: &[LandscapeColumn]) -> Vec<u16> {
    let mut steps = vec![u16::MAX; cells.len()];
    let mut q = VecDeque::new();
    for (i, v) in cells.iter().enumerate() {
        if v.surface.and_then(|s| s.water()).is_some() {
            steps[i] = 0;
            q.push_back(i);
        }
    }
    while let Some(i) = q.pop_front() {
        for next in DIRS.map(|d| plus(coord(i), d)) {
            if let Some(j) = index(next)
                && steps[j] == u16::MAX
            {
                steps[j] = steps[i] + 1;
                q.push_back(j);
            }
        }
    }
    steps
}
impl Guidance {
    fn propose(
        spec: &Spec,
        regions: &BTreeMap<u32, Vec<Point>>,
        cells: &[LandscapeColumn],
        water: &[u16],
        strategy: Strategy,
        stop: &Stop,
    ) -> Result<Self, String> {
        let mut sites = BTreeMap::new();
        for r in &spec.program {
            if stop.stopped() {
                return Err(CANCELLED.into());
            }
            let options = regions
                .get(&r.region_id)
                .ok_or("建筑目标所在分区没有可建设用地")?;
            if options.is_empty() {
                return Err("分区内没有可建设的陆地".into());
            }
            let mut center = [0, 0];
            let mut levels = Vec::with_capacity(options.len());
            for &p in options {
                center = plus(center, p);
                levels.push(elevation(cells, p).unwrap());
            }
            center = center.map(|x| x / options.len() as i32);
            levels.sort();
            let preferred = levels[match strategy {
                Strategy::Split => levels.len() / 3,
                Strategy::Realign => levels.len() / 2,
                Strategy::Terrace => levels.len() * 3 / 4,
            }];
            // Orientation and pinned placement are local constraints. Keep
            // the undeformed road proposal stable when an owner locks a lot.
            let at = {
                *options
                    .iter()
                    .min_by_key(|&&p| {
                        let i = index(p).unwrap();
                        let y = cell_y(cells, i);
                        let mut cost = distance(center, p) * 2
                            + ((y - preferred).abs()
                                * if strategy == Strategy::Terrace { 9 } else { 4 });
                        let shore = i32::from(water[i].min(80));
                        let target = match (r.role, strategy) {
                            (Use::Market, Strategy::Split) => 8,
                            (Use::Market, Strategy::Realign) => 12,
                            (Use::Market, Strategy::Terrace) => 19,
                            (Use::Tavern, _) => 11,
                            (Use::Lookout, _) => 18,
                            (Use::School | Use::Station, _) => 25,
                            _ => 20,
                        };
                        if matches!(r.role, Use::Market | Use::Tavern) && shore < 80 {
                            cost += 9 * (shore - target).abs();
                        }
                        if r.role == Use::Lookout {
                            cost -= y * 5;
                        }
                        let grade = DIRS
                            .iter()
                            .filter_map(|&d| elevation(cells, plus(p, d)))
                            .map(|h| (h - y).abs())
                            .max()
                            .unwrap_or(32);
                        cost += grade * 7;
                        cost
                    })
                    .unwrap()
            };
            sites.insert(r.id.clone(), (r.region_id, r.role, at));
        }
        Ok(Self { sites, strategy })
    }
    pub(super) fn cost(&self, zone: u32, p: Point, width: u8) -> i32 {
        let mut penalty = 0;
        for &(id, use_, site) in self.sites.values() {
            if id != zone {
                continue;
            }
            let d = distance(p, site);
            let (reach, weight) = match use_ {
                Use::Market => (24, 4),
                Use::Station => (31, 5),
                Use::School => (22, 3),
                Use::Tavern => (15, 2),
                _ => (8, 1),
            };
            let setback = i32::from(width) / 2
                + match use_ {
                    Use::School => 10,
                    Use::Station => 6,
                    _ => 7,
                };
            if d < setback - 3 {
                penalty += weight * 10;
            } else if d < reach {
                penalty += weight * ((d - setback).abs() - reach / 3);
            }
        }
        (penalty
            * match self.strategy {
                Strategy::Split => 1,
                Strategy::Realign => 3,
                Strategy::Terrace => 2,
            }
            / 2)
        .clamp(-70, 100)
    }
}
fn cell_y(cells: &[LandscapeColumn], i: usize) -> i32 {
    cells[i].surface.unwrap().ground()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn solve(
    cfg: City,
    mut spec: Spec,
    seed: u32,
    areas: &[Compiled],
    cells: &mut [LandscapeColumn],
    protect: &dyn Fn(Point) -> bool,
    cache: &mut FitCache,
    stop: &Stop,
) -> Result<Report, String> {
    spec.validate(&cfg)?;
    // Use identical logical input for a player-selected alternative. Explicit
    // interior approvals are separately bound to their exact block deltas.
    let selected = spec.selected.take();
    let approvals = std::mem::take(&mut spec.approvals);
    let local = spec.local.take();
    if let Some(ref local) = local
        && selected
            .as_ref()
            .is_some_and(|a| a.strategy != local.strategy)
    {
        return Err("局部调整无法同时替换整套路网".into());
    }
    let blocked = |p: Point| {
        protect(p)
            || spec
                .protected
                .iter()
                .any(|[a, b]| p[0] >= a[0] && p[0] <= b[0] && p[1] >= a[2] && p[1] <= b[2])
    };
    let mut regions = BTreeMap::new();
    for zone in &cfg.zones {
        let area = areas
            .iter()
            .find(|a| a.id == zone.region_id)
            .ok_or("找不到城市分区")?;
        let dry = (0..cells.len())
            .map(coord)
            .filter(|&p| {
                let c = cells[index(p).unwrap()];
                !c.protected
                    && !c.leak
                    && !blocked(p)
                    && elevation(cells, p).is_some()
                    && area.region.sample(p).inside
            })
            .collect::<Vec<_>>();
        regions.insert(zone.region_id, dry);
    }
    let input = cells
        .iter()
        .enumerate()
        .map(|(i, c)| {
            (
                c.surface.map(|s| (s.ground(), s.water())),
                c.tree,
                c.protected,
                c.material,
                c.road,
                c.leak,
                blocked(coord(i)),
            )
        })
        .collect::<Vec<_>>();
    let digest = signature(&(RULES, seed, &cfg, &spec, &regions, input))?;
    if selected.as_ref().is_some_and(|s| s.digest != digest) {
        return Err("地形、建筑或素材已改变，请重新比较方案".into());
    }
    let mut alternatives = Vec::new();
    let mut candidates = vec![];
    let water = shoreline(cells);
    let mut budget = 1_500_000usize;
    let mut rejected: Vec<(Strategy, Vec<RelationCheck>, Option<Point>)> = vec![];
    for strategy in [Strategy::Split, Strategy::Realign, Strategy::Terrace] {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        let id = format!("{}-{}", strategy.id(), &digest[..16]);
        let mut findings = vec![];
        let mut blocker = None;
        let attempt = || -> Result<_, String> {
            if local.as_ref().is_some_and(|l| l.strategy != strategy) {
                return Err("局部修改保留原方案，未切换其他路网".into());
            }
            let guide = Guidance::propose(&spec, &regions, cells, &water, strategy, stop)?;
            let mut request = cfg.clone();
            request.guidance = Some(guide.clone());
            if request.mode != Mode::Manual {
                for zone in &mut request.zones {
                    // Preserve explicit widths, locked lines and grid modules.
                    if zone.style != Style::Grid {
                        zone.spacing = (i32::from(zone.spacing)
                            + match strategy {
                                Strategy::Split => 0,
                                Strategy::Realign => -4,
                                Strategy::Terrace => 5,
                            })
                        .clamp(12, 64) as u16;
                    }
                }
            }
            let mut next = cells.to_vec();
            let mut report = plan_base(request, seed, areas, &mut next, &blocked, cache, stop)?;
            if !report.valid {
                blocker = report.issues.iter().find_map(|i| i.at);
                return Err(report
                    .issues
                    .iter()
                    .map(|i| i.message.clone())
                    .collect::<Vec<_>>()
                    .join(" · "));
            }
            let mut review = Review {
                version: 1,
                rules: RULES,
                digest: digest.clone(),
                selected: id.clone(),
                ..Default::default()
            };
            let mut metrics = Metrics::default();
            for p in &report.road_cells {
                let i = index(*p).ok_or("路面越界")?;
                if blocked(*p) {
                    return Err(format!("道路触及保护范围 {p:?}"));
                }
                metrics.earthwork += cell_y(&next, i).abs_diff(cell_y(cells, i));
            }
            let context = layout::Context {
                cfg: &cfg,
                spec: &spec,
                guide: &guide,
                regions: &regions,
                approvals: &approvals,
                water: &water,
                stop,
            };
            layout::arrange(&context, &mut report, &mut review, &mut next, &mut metrics)?;
            shortcuts::evaluate(
                &context,
                &mut report,
                &mut review,
                &mut next,
                &mut metrics,
                &mut budget,
            )?;
            let graph = movement::network(
                &review.proof,
                |at| movement::sample(at, &next, &report),
                stop,
            )?;
            movement::verify(&mut review, &graph, &mut budget, stop)?;
            let (score, why) = match trips::assess(
                &spec,
                &mut review,
                &graph,
                &report,
                &mut metrics,
                &mut budget,
                stop,
            ) {
                Ok(result) => result,
                Err(error) => {
                    findings = review.relations;
                    blocker = findings.iter().rev().find_map(|r| r.at.map(xz));
                    return Err(error);
                }
            };
            // Judge every modified ground column and authored output, including
            // trestles, sidewalks and manual strokes outside the road centre.
            let changed = next
                .iter()
                .zip(cells.iter())
                .enumerate()
                .filter(|(_, (after, before))| after != before)
                .map(|(i, _)| coord(i))
                .chain(report.writes.keys().map(|&at| xz(at)));
            let conflicts = changed
                .filter(|&p| blocked(p) || index(p).is_some_and(|i| cells[i].protected))
                .collect::<BTreeSet<_>>();
            metrics.protected_changes = conflicts.len() as u32;
            if let Some(&p) = conflicts.first() {
                blocker = Some(p);
                return Err(format!(
                    "规划会覆盖 {} 列保留地形，请先核对位置 {p:?}",
                    conflicts.len()
                ));
            }
            report.joint = Some(review);
            Ok((report, next, metrics, score, why))
        };
        let mut attempt = attempt;
        let (valid, score, metrics, reasons) = match attempt() {
            Ok((report, next, metrics, score, reasons)) => {
                candidates.push((score, strategy, report, next));
                (true, score, metrics, reasons)
            }
            Err(reason) if stop.stopped() || reason == CANCELLED => return Err(CANCELLED.into()),
            Err(reason) => {
                rejected.push((strategy, findings, blocker));
                (false, 0, Metrics::default(), vec![reason])
            }
        };
        alternatives.push(Alternative {
            id,
            strategy,
            label: strategy.label(),
            valid,
            reasons,
            score,
            metrics,
        });
    }
    alternatives.sort_by_key(|a| (!a.valid, std::cmp::Reverse(a.score), a.strategy.id()));
    let winner = match selected {
        Some(ref selection) => Some(selection.strategy),
        None => local
            .as_ref()
            .map(|l| l.strategy)
            .or_else(|| alternatives.iter().find(|s| s.valid).map(|s| s.strategy)),
    };
    if let Some((_, _, mut report, next)) = candidates
        .into_iter()
        .find(|(_, strategy, _, _)| Some(*strategy) == winner)
    {
        report.joint.as_mut().unwrap().alternatives = alternatives;
        cells.copy_from_slice(&next);
        return Ok(report);
    }
    let (_, relations, at) = rejected
        .into_iter()
        .max_by_key(|(s, r, at)| (Some(*s) == winner, r.len(), at.is_some()))
        .unwrap_or((Strategy::Split, vec![], None));
    let reason = alternatives
        .iter()
        .find(|a| Some(a.strategy) == winner)
        .or_else(|| alternatives.first())
        .and_then(|a| a.reasons.first())
        .cloned()
        .unwrap_or_else(|| "无可用方案".into());
    let mut empty = Report {
        joint: Some(Review {
            version: 1,
            rules: RULES,
            digest,
            alternatives,
            relations,
            ..Default::default()
        }),
        ..Report::default()
    };
    empty.block("joint_infeasible", at, reason);
    Ok(empty)
}
pub(super) fn verify_final(
    review: &Review,
    volume: &owf_formats::Volume,
    stop: &Stop,
) -> Result<(), String> {
    movement::recheck(review, volume, stop)
}
