//! A local edit is recomputed against its own frozen logical predecessor.
//! Compare the realized block states, never palette ordinals, before issuing
//! a new preview. Refuse the entire edit on any nonlocal change.
use super::*;
use owf_formats::Volume;
use owf_world::grid::join;

pub(in crate::world_plan) fn reference(city: &City) -> Result<Option<(City, String)>, String> {
    let Some(spec) = &city.joint else {
        return Ok(None);
    };
    let Some(local) = &spec.local else {
        return Ok(None);
    };
    spec.validate(city)?;
    let mut prior = city.clone();
    let s = prior.joint.as_mut().unwrap();
    s.local = None;
    s.program = local.program.clone();
    s.approvals.clear();
    s.selected = Some(Selected {
        digest: local.digest.clone(),
        strategy: local.strategy,
    });
    Ok(Some((prior, local.focus.clone())))
}
pub(in crate::world_plan) fn pending(report: &Report) -> bool {
    report.joint.as_ref().is_some_and(|r| r.awaiting_approval())
}
fn scope(o: &Object) -> BTreeSet<Point> {
    let [a, b] = o.bounds;
    (a[0]..=b[0])
        .flat_map(|x| (a[2]..=b[2]).map(move |z| [x, z]))
        .chain(o.approach.iter().chain(&o.support).copied().map(xz))
        .collect()
}
fn kind<'a>(v: &'a Volume, id: &Option<u16>) -> Option<&'a BlockState> {
    id.and_then(|n| v.states.get(n as usize))
        .filter(|b| !b.is_air())
}
fn footprint(o: &Object) -> [Pos; 2] {
    let mut b = o.bounds;
    for p in o.approach.iter().chain(&o.support) {
        for (i, &n) in p.iter().enumerate() {
            b[0][i] = b[0][i].min(n);
            b[1][i] = b[1][i].max(n);
        }
    }
    b
}
fn same_access(a: &Object, b: &Object) -> Result<bool, String> {
    Ok(signature(a)? == signature(b)?)
}
fn compare(
    previous: &Review,
    now: &mut Review,
    focus: &str,
    a: &Volume,
    b: &Volume,
    stop: &Stop,
) -> Result<(), (String, Option<Point>)> {
    let missing = || ("无法继承建筑身份，请重新定位".to_string(), None);
    let lhs = previous
        .objects
        .iter()
        .find(|o| o.id == focus)
        .ok_or_else(missing)?;
    let rhs = now
        .objects
        .iter()
        .find(|o| o.id == focus)
        .ok_or_else(missing)?;
    if lhs.locked || rhs.locked {
        return Err(("建筑已锁定，不能局部移动".into(), Some(xz(lhs.origin))));
    }
    let mut allowed = scope(lhs);
    allowed.extend(scope(rhs));
    let mut reviewed = vec![];
    let mut nearby = allowed.clone();
    for &p in &allowed {
        nearby.extend(DIRS.map(|d| plus(p, d)));
    }
    for o in &previous.objects {
        if o.id == focus {
            continue;
        }
        let next = now
            .objects
            .iter()
            .find(|q| q.id == o.id)
            .ok_or_else(missing)?;
        if !same_access(o, next).map_err(|e| (e, None))? {
            return Err((
                format!("调整会影响相邻建筑 {} 的位置或唯一通道，请缩小范围", o.id),
                Some(xz(o.origin)),
            ));
        }
        let columns = scope(o);
        if !columns.is_disjoint(&nearby) || o.locked {
            reviewed.push(Affected {
                id: o.id.clone(),
                effect: if o.locked { "protected" } else { "review" },
                bounds: footprint(o),
            });
        }
    }
    let combined = std::array::from_fn(|i| lhs.bounds[0][i].min(rhs.bounds[0][i]));
    let max = std::array::from_fn(|i| lhs.bounds[1][i].max(rhs.bounds[1][i]));
    reviewed.push(Affected {
        id: focus.into(),
        effect: "direct",
        bounds: [combined, max],
    });
    let mut linked: Option<[Pos; 2]> = None;
    let mut changes = vec![];
    for &page in a.pages.union(&b.pages) {
        if stop.stopped() {
            return Err((CANCELLED.into(), None));
        }
        let old = a.grid.slots(page);
        let new = b.grid.slots(page);
        for i in 0..4096 {
            let before = old.and_then(|s| kind(a, &s[i]));
            let after = new.and_then(|s| kind(b, &s[i]));
            if before == after {
                continue;
            }
            let at = join(page, i as u16).ok_or_else(missing)?;
            if !allowed.contains(&xz(at)) {
                return Err((
                    format!("变更超出 {} 及其接路范围，已保留原方案 · {at:?}", focus),
                    Some(xz(at)),
                ));
            }
            if ![lhs, rhs]
                .iter()
                .any(|o| (0..3).all(|k| o.bounds[0][k] <= at[k] && at[k] <= o.bounds[1][k]))
            {
                let range = linked.get_or_insert([at, at]);
                for (k, &n) in at.iter().enumerate() {
                    range[0][k] = range[0][k].min(n);
                    range[1][k] = range[1][k].max(n);
                }
            }
            if changes.len() >= 65536 {
                return Err(("调整超过 65,536 格，请分次进行".into(), Some(xz(at))));
            }
            let label = |s: Option<&BlockState>| {
                s.map(ToString::to_string)
                    .unwrap_or_else(|| "minecraft:air".into())
            };
            changes.push(Change {
                at,
                owner: focus.into(),
                before: label(before),
                after: label(after),
            });
        }
    }
    if let Some(bounds) = linked {
        reviewed.push(Affected {
            id: format!("{focus}-approach"),
            effect: "linked",
            bounds,
        });
    }
    now.changes = changes;
    now.affected = reviewed;
    Ok(())
}
pub(in crate::world_plan) fn validate(
    before: Report,
    after: &mut Report,
    focus: &str,
    a: Volume,
    b: Volume,
    stop: &Stop,
) -> Result<(), String> {
    let first = before.joint.ok_or("参照规划已过期")?;
    let last = after.joint.as_mut().ok_or("缺少当前联合规划")?;
    if let Err((reason, at)) = compare(&first, last, focus, &a, &b, stop) {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        if let Some(choice) = last.alternatives.iter_mut().find(|r| r.id == last.selected) {
            choice.valid = false;
            choice.reasons = vec![reason.clone()];
            choice.metrics.unrelated_changes = 1;
        }
        last.selected.clear();
        last.changes.clear();
        last.routes.clear();
        last.affected.clear();
        after.block("local_conflict", at, reason);
    }
    Ok(())
}
