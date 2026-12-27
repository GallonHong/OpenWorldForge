//! Optional ecology and a local 3D sweep. The original document is immutable:
//! bindings change only this request's working outlines; final attachments and
//! the sweep are evaluated on the assembled columns, never on cached pages.
use super::{
    Area, Boundary, CANCELLED, Document, Kind, LandscapeColumn, ORIGIN, Region, SIDE, Shape, Stop,
};
use owf_formats::Volume;
use owf_world::{landscape::reed_density, tools::IntentBatch};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[cfg(test)]
mod tests;
mod tunnel;

type Point = [i32; 3];
type Xz = [i32; 2];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    forest: u32,
    mountain: u32,
    origin: Xz,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Nature {
    bindings: Vec<Binding>,
    keep: Vec<Point>,
    locks: Vec<u32>,
    reeds: u8,
    sweep: Option<tunnel::Path>,
}

pub(super) struct Prepared {
    config: Nature,
    seed: u32,
    locks: Vec<(String, Region)>,
    clearings: Vec<Region>,
}

#[derive(Default, Serialize)]
pub(super) struct Report {
    reeds: Vec<usize>,
    pinned: Vec<usize>,
    risks: Vec<usize>,
    footprint: Vec<usize>,
    cut: usize,
    filled: usize,
    bottom: i32,
    pub(crate) conflicts: Vec<String>,
    #[serde(skip)]
    changes: IntentBatch,
}

fn pos(i: usize) -> Xz {
    [
        i as i32 % SIDE as i32 + ORIGIN[0],
        i as i32 / SIDE as i32 + ORIGIN[1],
    ]
}

fn index([x, z]: Xz) -> Option<usize> {
    let x = x.checked_sub(ORIGIN[0])? as usize;
    let z = z.checked_sub(ORIGIN[1])? as usize;
    (x < SIDE && z < SIDE).then(|| x + z * SIDE)
}

fn around([x, z]: Xz) -> impl Iterator<Item = usize> {
    (-1..=1).flat_map(move |dz| (-1..=1).filter_map(move |dx| index([x + dx, z + dz])))
}

fn sides([x, z]: Xz) -> impl Iterator<Item = usize> {
    [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]
        .into_iter()
        .filter_map(index)
}

fn region(area: &Area, world: u32) -> Result<Region, String> {
    let boundary = match area.boundary {
        Shape::Exact => Boundary::Exact,
        Shape::Bounded => Boundary::Bounded,
        Shape::Natural => Boundary::Natural,
    };
    Region::new(
        area.outer.clone(),
        area.holes.clone(),
        boundary,
        area.deviation,
        area.feather,
        (u64::from(world) << 32) | u64::from(area.seed),
    )
    .map_err(|_| format!("「{}」保护区或空地轮廓无效", area.name))
}

pub(super) fn prepare(doc: &mut Document) -> Result<Option<Prepared>, String> {
    let Some(config) = doc.nature.take() else {
        return Ok(None);
    };
    if config.bindings.len() > 12
        || config.locks.len() > 12
        || config.keep.len() > 64
        || config.reeds > 100
        || doc.regions.len() > 12
        || doc.regions.iter().any(|a| {
            a.holes.len() > 16 || a.outer.len() + a.holes.iter().map(Vec::len).sum::<usize>() > 256
        })
    {
        return Err("地形生态参数、区域或保留树数量超出预算".into());
    }
    let mut pinned = BTreeSet::new();
    for &[x, y, z] in &config.keep {
        if index([x, z]).is_none() || !(-2048..=2048).contains(&y) || !pinned.insert([x, z]) {
            return Err("保留树坐标重复或超出窗口".into());
        }
    }
    let mut bound = BTreeSet::new();
    for b in &config.bindings {
        if !bound.insert(b.forest) || !b.origin.into_iter().all(|v| (-64..=64).contains(&v)) {
            return Err("林区重复绑定或山体原点无效".into());
        }
        let anchor = *doc
            .regions
            .iter()
            .find(|r| r.id == b.mountain && matches!(r.kind, Kind::Mountain))
            .and_then(|r| r.outer.first())
            .ok_or("绑定的山体不存在，请解除随山绑定")?;
        let forest = doc
            .regions
            .iter_mut()
            .find(|r| r.id == b.forest && matches!(r.kind, Kind::Forest))
            .ok_or("绑定的林区不存在，请解除随山绑定")?;
        for p in forest
            .outer
            .iter_mut()
            .chain(forest.holes.iter_mut().flatten())
        {
            for k in 0..2 {
                if !(-64..=64).contains(&p[k]) || !(-64..=64).contains(&anchor[k]) {
                    return Err("绑定轮廓超出规划窗口".into());
                }
                p[k] += anchor[k] - b.origin[k];
                if !(-64..=64).contains(&p[k]) {
                    return Err(format!(
                        "「{}」随山移动后越界，请缩短位移或解除绑定",
                        forest.name
                    ));
                }
            }
        }
    }
    let mut locks = Vec::new();
    let mut seen = BTreeSet::new();
    for &id in &config.locks {
        if !seen.insert(id) {
            return Err("锁定广场编号重复".into());
        }
        let a = doc
            .regions
            .iter()
            .find(|r| r.id == id && matches!(r.kind, Kind::Reserve))
            .ok_or("锁定范围已不再是预留区，请先解除锁定")?;
        if !a.enabled {
            return Err(format!("「{}」仍锁定，停用前请先解锁", a.name));
        }
        locks.push((a.name.clone(), region(a, doc.seed)?));
    }
    let clearings = doc
        .regions
        .iter()
        .filter(|r| r.enabled && matches!(r.kind, Kind::Forest) && !r.holes.is_empty())
        .map(|r| region(r, doc.seed))
        .collect::<Result<_, _>>()?;
    if let Some(path) = &config.sweep {
        path.validate()?;
    }
    Ok(Some(Prepared {
        config,
        seed: doc.seed,
        locks,
        clearings,
    }))
}

/// Called by the city solver before accepting a route or building footprint.
pub(super) fn protected(nature: &Option<Prepared>, at: Xz) -> bool {
    nature.as_ref().is_some_and(|n| n.locked(at) || n.kept(at))
}

impl Prepared {
    fn locked(&self, at: Xz) -> bool {
        self.locks.iter().any(|(_, r)| r.sample(at).inside)
    }
    fn kept(&self, [x, z]: Xz) -> bool {
        self.config
            .keep
            .iter()
            .any(|&[a, _, b]| x.abs_diff(a) <= 1 && z.abs_diff(b) <= 1)
    }
    fn clearing(&self, at: Xz) -> bool {
        self.clearings.iter().any(|r| r.contains_hole(at))
    }
}

fn valid_reed(cells: &[LandscapeColumn], i: usize) -> bool {
    let c = cells[i];
    let Some(s) = c.surface else { return false };
    !c.protected
        && !c.road
        && !c.reserved
        && !c.leak
        && c.detail.is_none()
        && c.step.is_some()
        && s.water().is_none()
        && matches!(
            c.material,
            None | Some("minecraft:grass_block" | "minecraft:dirt" | "minecraft:sand")
        )
        && !around(pos(i)).any(|j| cells[j].tree)
        && sides(pos(i))
            .any(|j| !cells[j].leak && cells[j].surface.and_then(|v| v.water()) == Some(s.ground()))
}

#[cfg(test)]
fn apply(
    nature: Option<Prepared>,
    cells: &mut [LandscapeColumn],
    stop: &Stop,
) -> Result<Option<Report>, String> {
    compose(nature.as_ref(), cells, stop)
}
pub(super) fn compose(
    nature: Option<&Prepared>,
    cells: &mut [LandscapeColumn],
    stop: &Stop,
) -> Result<Option<Report>, String> {
    let Some(plan) = nature else { return Ok(None) };
    if cells.len() != SIDE * SIDE || cells.iter().any(|c| c.surface.is_none()) {
        return Err("生态生成需要完整的 128 × 128 地表".into());
    }
    let bottom = cells
        .iter()
        .filter_map(|c| c.surface)
        .map(|s| s.ground())
        .min()
        .and_then(|y| y.checked_sub(2))
        .ok_or("地形底面越界")?;
    let mut report = Report {
        bottom,
        ..Default::default()
    };
    for (name, region) in &plan.locks {
        for (i, c) in cells.iter().enumerate() {
            if i % SIDE == 0 && stop.stopped() {
                return Err(CANCELLED.into());
            }
            if (c.surface.is_some_and(|s| s.water().is_some()) || c.road || c.protected || c.leak)
                && region.sample(pos(i)).inside
            {
                let [x, z] = pos(i);
                report.conflicts.push(format!(
                    "锁定广场「{name}」与水面、低岸或建设范围冲突，X {x} Z {z}"
                ));
                break;
            }
        }
    }
    for &[x, y, z] in &plan.config.keep {
        let i = index([x, z]).ok_or("保留树越界")?;
        let c = cells[i];
        if c.protected
            || c.leak
            || c.road
            || c.reserved
            || plan.clearing([x, z])
            || c.surface
                .is_none_or(|s| s.ground() != y || s.water().is_some())
            || c.step.is_none_or(|v| v > 1)
            || around([x, z]).any(|j| cells[j].protected || cells[j].road || cells[j].reserved)
        {
            report.conflicts.push(format!(
                "保留树 X {x} Y {y} Z {z} 与新地表、空地或建设范围冲突"
            ));
            continue;
        }
        cells[i].tree = true;
        report.pinned.push(i);
    }
    for (i, c) in cells.iter().enumerate() {
        if i % SIDE == 0 && stop.stopped() {
            return Err(CANCELLED.into());
        }
        if c.leak {
            report.risks.push(i);
        }
        if plan.config.reeds > 0
            && valid_reed(cells, i)
            && !plan.clearing(pos(i))
            && reed_density(plan.seed, pos(i), plan.config.reeds)
        {
            report.reeds.push(i);
        }
    }
    if let Some(path) = &plan.config.sweep {
        match path.solve(plan, cells, &report, stop) {
            Ok(changes) => {
                let mut touched = BTreeSet::new();
                for change in &changes.intents {
                    let [x, _, z] = change.at;
                    touched.insert(index([x, z]).ok_or("挖填越界")?);
                    if change.state.is_air() {
                        report.cut += 1
                    } else {
                        report.filled += 1
                    }
                }
                report.footprint = touched.into_iter().collect();
                report.changes = changes;
            }
            Err(_) if stop.stopped() => return Err(CANCELLED.into()),
            Err(reason) => report.conflicts.push(reason),
        }
    }
    if stop.stopped() {
        return Err(CANCELLED.into());
    }
    Ok(Some(report))
}

pub(super) fn volume(
    columns: &[LandscapeColumn],
    report: Option<&Report>,
    stop: &Stop,
) -> Result<Volume, String> {
    if let Some(reason) = report.and_then(|r| r.conflicts.first()) {
        return Err(reason.clone());
    }
    let mut world = crate::landscape_mesh::volume(columns, || stop.stopped())?;
    if let Some(report) = report {
        tunnel::apply_changes(&mut world, columns, report, stop)?;
    }
    Ok(world)
}
