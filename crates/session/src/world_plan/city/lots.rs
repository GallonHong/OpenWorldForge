use super::*;
#[path = "frontages.rs"]
mod frontages;
use crate::block_eligibility::{self, Material};
use owf_world::{
    instances::AssetRef,
    site_solver::{self, Cell, Entrance, Pose, Warehouse},
    tools::{Mirror, RotationY, Selection, transform_block_state},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Asset {
    pub(super) id: String,
    pub(super) version: u64,
    pub(super) digest: String,
    pub(super) name: String,
    pub(super) size: Pos,
    pub(super) entrance: Door,
    pub(super) palette: Vec<String>,
    pub(super) blocks: Vec<[usize; 4]>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Door {
    pub(super) local: Pos,
    pub(super) face: String,
}

#[derive(PartialEq, Eq)]
pub(super) struct Shop {
    shape: Warehouse,
    palette: Vec<BlockState>,
    indices: Vec<usize>,
}

pub(crate) fn parse(s: &str) -> Result<BlockState, String> {
    if s.len() > 1024 || !s.starts_with("minecraft:") {
        return Err("商铺方块状态无效".into());
    }
    let (id, props) = s.split_once('[').map_or((s, None), |(id, v)| (id, Some(v)));
    let mut state = BlockState::new(id).map_err(|_| "方块编号无效")?;
    if let Some(p) = props {
        for pair in p.strip_suffix(']').ok_or("方块属性缺少右括号")?.split(',') {
            let (k, v) = pair.split_once('=').ok_or("方块属性格式无效")?;
            if state
                .set_property(k, v)
                .map_err(|_| "方块属性无效")?
                .is_some()
            {
                return Err("方块属性重复".into());
            }
        }
    }
    let verdict = block_eligibility::evaluate(&Material::from_state("java", &state));
    if state.is_air() || !verdict.place || !verdict.export {
        return Err(format!(
            "商铺方块 {id} 不可放置，{}",
            verdict.reason.unwrap_or("不支持该状态")
        ));
    }
    Ok(state)
}

pub(super) fn prepare(assets: &[Asset]) -> Result<Vec<Shop>, String> {
    let mut count = 0;
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for a in assets {
        let valid = |s: &str, digest: bool| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || (digest && b == b':')
                })
        };
        count += a.blocks.len();
        if !valid(&a.id, false)
            || !valid(&a.digest, true)
            || !seen.insert((&a.id, a.version))
            || !(1..=9_007_199_254_740_991).contains(&a.version)
            || a.name.trim().is_empty()
            || a.name.chars().count() > 128
            || a.name.chars().any(char::is_control)
            || !a.size.iter().all(|n| (1..=128).contains(n))
            || a.size.iter().product::<i32>() > 65536
            || a.blocks.is_empty()
            || count > 65536
            || !(1..=8192).contains(&a.palette.len())
        {
            return Err("绑定素材重复、尺寸或版本无效，或超过 65,536 格预算".into());
        }
        let palette = a
            .palette
            .iter()
            .map(|s| parse(s))
            .collect::<Result<Vec<_>, _>>()?;
        let mut solid = Vec::new();
        let mut occupied = BTreeSet::new();
        let mut indices = Vec::new();
        for &[x, y, z, k] in &a.blocks {
            if x >= a.size[0] as usize
                || y >= a.size[1] as usize
                || z >= a.size[2] as usize
                || k >= palette.len()
            {
                return Err("绑定商铺含越界方块或无效调色板索引".into());
            }
            let p = [x as i32, y as i32, z as i32];
            if !occupied.insert(p) {
                return Err("商铺方块坐标重复".into());
            }
            solid.push(p);
            indices.push(k);
        }
        let direction = match a.entrance.face.as_str() {
            "+X" => [1, 0],
            "-X" => [-1, 0],
            "+Z" => [0, 1],
            "-Z" => [0, -1],
            _ => return Err("商铺门口朝向无效".into()),
        };
        let door = Entrance {
            at: a.entrance.local,
            out: direction,
        };
        if !occupied.contains(&door.at) {
            return Err("入口必须标在有支撑的门槛方块上".into());
        }
        let shape = Warehouse {
            source: AssetRef {
                asset_id: a.id.clone(),
                version: a.version,
            },
            size: a.size,
            footprint: (0..a.size[0])
                .flat_map(|x| (0..a.size[2]).map(move |z| [x, z]))
                .collect(),
            solid,
            entrances: vec![door],
        };
        out.push(Shop {
            shape,
            palette,
            indices,
        });
    }
    out.sort_by(|a, b| {
        a.shape
            .source
            .asset_id
            .cmp(&b.shape.source.asset_id)
            .then(a.shape.source.version.cmp(&b.shape.source.version))
    });
    Ok(out)
}

// Each lot reaches a real street. Protected voids are removed after the street
// enclosure has been established, so no doorway can be assigned to a hole.
pub(super) fn divide(
    owners: &BTreeMap<Point, &Zone>,
    facts: &Snapshot,
    report: &mut Report,
    stop: &Stop,
) -> Result<(), String> {
    let blocks = corridors::enclosed_blocks(facts, &report.road_cells, MAX_OPS, || stop.stopped())
        .map_err(|_| "街区搜索超出预算或已取消")?;
    for block in blocks {
        let Some(zone) = block.frontage.iter().find_map(|p| owners.get(p)) else {
            continue;
        };
        if zone.style != Style::Grid {
            continue;
        }
        let mut frame = block;
        frame
            .buildable
            .retain(|p| owners.get(p).is_some_and(|z| z.region_id == zone.region_id));
        frame.frontage.retain(|p| frame.buildable.contains(p));
        let mut chosen = Vec::new();
        let mut best = 0;
        // Compare both row orientations by usable street-facing area, before
        // inspecting any building. Opposite rows cannot compete for the same land.
        for a in 0..2 {
            let mut remaining = frame.clone();
            let mut candidate = Vec::new();
            let mut score = 0;
            for towards in [DIRS[a], DIRS[a + 2]] {
                let division = corridors::street_lots(
                    &remaining,
                    towards,
                    zone.lot_width,
                    zone.depth,
                    MAX_OPS,
                    || stop.stopped(),
                )
                .map_err(|_| "地块划分失败或已取消")?;
                for lot in division.lots {
                    let front = lot.frontage[0];
                    score += lot.footprint.len();
                    candidate.push(Lot {
                        id: format!(
                            "r{}-{}-{}-{}-{}",
                            zone.region_id, front[0], front[1], towards[0], towards[1]
                        ),
                        region_id: zone.region_id,
                        cells: lot.footprint.into_iter().collect(),
                        frontage: lot.frontage,
                        reason: String::new(),
                        towards,
                        terraced: false,
                    });
                }
                remaining.buildable = division.remainder;
                remaining
                    .frontage
                    .retain(|p| remaining.buildable.contains(p));
            }
            if score > best {
                best = score;
                chosen = candidate
            }
        }
        report.lots.extend(chosen);
        if report.lots.len() > 512 {
            return Err("地块超过 512 块，请增大临街面宽".into());
        }
    }
    frontages::divide(owners, facts, report, stop)?;
    report.lots.sort_by(|a, b| a.id.cmp(&b.id));
    if report.lots.is_empty() {
        report.issues.push(Issue {
            code: "no_lots",
            at: None,
            message: "没有足够宽的闭合街区，请补画路线或缩小临街面宽。".into(),
        })
    }
    Ok(())
}

fn rotated(warehouse: &Warehouse, towards: Point) -> (RotationY, Pos, Pos) {
    let door = warehouse.entrances[0];
    let rot = [
        RotationY::Deg0,
        RotationY::Deg90,
        RotationY::Deg180,
        RotationY::Deg270,
    ]
    .into_iter()
    .find(|r| xz(r.apply(xyz(door.out, 0)).unwrap()) == towards)
    .unwrap();
    let max = rot.apply(warehouse.size.map(|n| n - 1)).unwrap();
    let offset = rot.apply(door.at).unwrap();
    (
        rot,
        max.map(|n| n.abs() + 1),
        std::array::from_fn(|i| offset[i] - max[i].min(0)),
    )
}

#[test]
fn all_four_frontages_rotate_an_offset_door_without_mirroring() {
    let w = Warehouse {
        source: AssetRef {
            asset_id: "sample".into(),
            version: 1,
        },
        size: [7, 4, 3],
        footprint: vec![],
        solid: vec![],
        entrances: vec![Entrance {
            at: [1, 0, 2],
            out: [0, 1],
        }],
    };
    let mut angles = BTreeSet::new();
    for d in DIRS {
        let (rot, size, door) = rotated(&w, d);
        angles.insert(rot as u16);
        let expected = match d {
            [0, 1] => ([7, 4, 3], [1, 0, 2]),
            [0, -1] => ([7, 4, 3], [5, 0, 0]),
            [1, 0] => ([3, 4, 7], [2, 0, 5]),
            _ => ([3, 4, 7], [0, 0, 1]),
        };
        assert_eq!((size, door), expected);
    }
    assert_eq!(angles.len(), 4);
}

// Only retain the geometry used for construction. Do not keep thousands of
// voxel reads per pose alive after the solver has checked their preconditions.
#[derive(Clone)]
struct Fit {
    pose: Pose,
    size: Pos,
    asset_target: Pos,
    entrance: Pos,
    path: Vec<Pos>,
    pave: Vec<Pos>,
    score: u64,
}

#[derive(PartialEq, Eq)]
struct Site {
    terraced: bool,
    frontage: Vec<Point>,
    towards: Point,
    cells: Vec<Point>,
    pin: Option<Pin>,
    context: Vec<(Point, Option<Column>, bool)>,
}

impl Site {
    fn read(lot: &Lot, pin: Option<&Pin>, ground: &Snapshot, roads: &BTreeSet<Point>) -> Self {
        // The site solver can only walk inside the footprint or step onto a
        // street anchor. Include the one-cell apron for all door landings.
        let mut area = BTreeSet::new();
        for &p in &lot.cells {
            area.insert(p);
            area.extend(DIRS.map(|d| plus(p, d)));
        }
        let context = area
            .into_iter()
            .map(|p| {
                let sample = ground.get(p).map(|f| Column {
                    surface: f.surface,
                    protected: f.protected,
                });
                (p, sample, roads.contains(&p))
            })
            .collect();
        Self {
            cells: lot.cells.clone(),
            frontage: lot.frontage.clone(),
            towards: lot.towards,
            terraced: lot.terraced,
            pin: pin.cloned(),
            context,
        }
    }
}

struct Entry {
    site: Site,
    results: Vec<Option<Result<Fit, &'static str>>>,
}

#[derive(Default, Clone)]
pub(in crate::world_plan) struct FitCache {
    shops: std::sync::Arc<[Shop]>,
    entries: std::sync::Arc<BTreeMap<String, Entry>>,
    #[cfg(test)]
    pub(in crate::world_plan) hits: usize,
}

// A detached lot owns the whole building and entry path, not its neighbour.
// The existing site solver checks foundation, voxel clearance and stair steps.
fn fit(
    shop: &Shop,
    lot: &Lot,
    facts: &Snapshot,
    roads: &BTreeSet<Point>,
    pin: Option<&Pin>,
    stop: &Stop,
) -> Result<Fit, &'static str> {
    let w = &shop.shape;
    let (rotation, size, door) = rotated(w, lot.towards);
    if pin.is_some_and(|p| p.rotation != rotation as u16 * 90) {
        return Err("保留建筑的入口方向已不临街");
    }
    let low = lot
        .cells
        .iter()
        .fold([i32::MAX; 2], |a, b| [a[0].min(b[0]), a[1].min(b[1])]);
    let high = lot
        .cells
        .iter()
        .fold([i32::MIN; 2], |a, b| [a[0].max(b[0]), a[1].max(b[1])]);
    let slack = [
        high[0] - low[0] + 1 - size[0],
        high[1] - low[1] + 1 - size[2],
    ];
    if slack.iter().any(|n| *n < 0) {
        return Err("尺寸或临街面宽不足");
    }
    let ground = |p: Point| facts.get(p).and_then(|c| c.surface).map(|s| s.ground());
    let footprint: BTreeSet<_> = lot.cells.iter().copied().collect();
    let road_anchors: Vec<_> = lot
        .frontage
        .iter()
        .map(|&p| plus(p, lot.towards))
        .filter(|p| roads.contains(p))
        .filter_map(|p| ground(p).map(|y| xyz(p, y)))
        .collect();
    if road_anchors.is_empty() {
        return Err("没有通往路面的入口");
    }
    let anchors: BTreeSet<_> = road_anchors.iter().map(|&p| xz(p)).collect();
    let mut poses = Vec::new();
    let normal = usize::from(lot.towards[1] != 0);
    let mut offsets = vec![slack[1 - normal] / 2, 0, slack[1 - normal]];
    offsets.sort();
    offsets.dedup();
    if pin.is_some() {
        offsets = vec![0];
    }
    let mut setbacks = vec![slack[normal].min(1)];
    if lot.terraced && pin.is_none() && slack[normal] > 0 {
        // Work back from a non-level curb. Try a storefront flush with
        // the road and a deeper landing before declaring the parcel empty.
        setbacks.push(0);
        if slack[normal] >= 2 {
            setbacks.push(2);
        }
    }
    for (shift, setback) in offsets
        .into_iter()
        .flat_map(|s| setbacks.iter().map(move |&n| (s, n)))
    {
        let mut pos = low;
        pos[1 - normal] += shift;
        pos[normal] += if lot.towards[normal] > 0 {
            slack[normal] - setback
        } else {
            setback
        };
        if let Some(p) = pin {
            pos = xz(p.origin)
        }
        let landing = plus(plus(pos, xz(door)), lot.towards);
        let Some(y) = ground(landing) else { continue };
        let anchor = pin.map_or(xyz(pos, y - door[1]), |p| p.origin);
        if !(0..size[0]).all(|x| {
            (0..size[2]).all(|z| {
                let p = plus(pos, [x, z]);
                footprint.contains(&p) && ground(p).is_some_and(|g| g.abs_diff(anchor[1] - 1) <= 4)
            })
        }) {
            continue;
        }
        poses.push(Pose {
            id: format!("{}-{shift}-{setback}", lot.id),
            anchor,
            rotation,
            mirror: Mirror::None,
        });
    }
    if poses.is_empty() {
        return Err("占地越界或整地高差超过 4 格");
    }
    let floor = lot.cells.iter().filter_map(|&p| ground(p)).min().unwrap() - 6;
    let ceil = poses
        .iter()
        .map(|p| p.anchor[1] + size[1] + 3)
        .max()
        .unwrap();
    let allowed = Selection::from_coords(
        lot.cells
            .iter()
            .flat_map(|&p| (floor..=ceil).map(move |y| xyz(p, y))),
        MAX_OPS,
    )
    .map_err(|_| "地块精算超出预算")?;
    let req = site_solver::Request {
        source: w.source.clone(),
        dependencies: facts.dependencies,
        poses,
        road_anchors,
        weights: site_analysis::Weights {
            distance: 3,
            earthwork: 2,
        },
        search_budget: 4096,
    };
    let report = site_solver::solve(
        facts,
        w,
        &req,
        &allowed,
        |p| {
            let at = xz(p);
            if !footprint.contains(&at) && !anchors.contains(&at) {
                return Cell::Blocked;
            }
            match ground(at) {
                None => Cell::Unknown,
                Some(y) if p[1] > y => Cell::Air,
                Some(y) if p[1] == y && anchors.contains(&at) => Cell::Road,
                _ => Cell::Terrain,
            }
        },
        || stop.stopped(),
    )
    .map_err(|e| match e.code {
        "invalid_entrance_marker" => "请标注临街门槛并在上方留出两格",
        "search_budget_exceeded" => "入口检查超出预算",
        _ => "门口不通或地基受阻",
    })?;
    let plan = report
        .alternatives
        .into_iter()
        .next()
        .ok_or("没有安全的落位方案")?;
    Ok(Fit {
        pose: plan.pose,
        size,
        asset_target: plan.asset_target,
        entrance: plan.entrances[0],
        path: plan.path,
        pave: plan.pave,
        score: plan.score,
    })
}

pub(super) fn populate(
    cfg: &City,
    shops: Vec<Shop>,
    facts: &Snapshot,
    cells: &mut [LandscapeColumn],
    report: &mut Report,
    cache: &mut FitCache,
    stop: &Stop,
) -> Result<(), String> {
    // Asset ids and digests alone are insufficient for an untrusted draft.
    // Compare the complete, parsed asset once per pass. A new candidate can
    // compete with the cached fits without having to solve each old one again.
    let previous: Vec<_> = shops
        .iter()
        .map(|shop| cache.shops.iter().position(|old| old == shop))
        .collect();
    let mut entries = BTreeMap::new();
    #[cfg(test)]
    {
        cache.hits = 0;
    }
    let mut occupied = BTreeSet::new();
    let uses = frontages::allocate(cfg, &shops, facts, report, stop)?;
    let mut proposals = 0;
    for lot in &mut report.lots {
        if stop.stopped() {
            return Err(CANCELLED.into());
        }
        if cfg.guidance.is_some() && !cfg.pins.iter().any(|p| p.lot_id == lot.id) {
            continue;
        }
        if cfg.omit.contains(&lot.id) {
            lot.reason = "已跳过".into();
            continue;
        }
        if shops.is_empty() {
            lot.reason = "未绑定建筑".into();
            continue;
        }
        let mut candidates = Vec::new();
        let pin = cfg.pins.iter().find(|p| p.lot_id == lot.id);
        let assigned = uses.get(&lot.id);
        let site = Site::read(lot, pin, facts, &report.road_cells);
        let old = cache.entries.get(&lot.id).filter(|e| e.site == site);
        let mut results = vec![None; shops.len()];
        for i in 0..shops.len() {
            let shop = &shops[i];
            if frontages::role(&shop.shape.source.asset_id) != assigned.copied() {
                continue;
            }
            if stop.stopped() {
                return Err(CANCELLED.into());
            }
            if pin.is_some_and(|p| {
                p.asset_id != shop.shape.source.asset_id || p.version != shop.shape.source.version
            }) {
                continue;
            }
            proposals += 1;
            if proposals > 2048 {
                return Err("商铺匹配超过 2048 次，请减少素材或地块".into());
            }
            let candidate = if let Some(hit) = old.and_then(|e| e.results[previous[i]?].as_ref()) {
                #[cfg(test)]
                {
                    cache.hits += 1;
                }
                hit.clone()
            } else {
                fit(shop, lot, facts, &report.road_cells, pin, stop)
            };
            results[i] = Some(candidate.clone());
            match candidate {
                Ok(plan) => {
                    // Normalize earthwork by the number of foundation columns,
                    // then allow up to half a block extra per column. All
                    // hard safety, clearance and frontage checks still apply.
                    let area = shop.shape.footprint.len() as u64;
                    let cost = plan.score.saturating_mul(100) / area;
                    candidates.push((cost, shop, plan));
                }
                Err(reason) => lot.reason = reason.into(),
            }
        }
        entries.insert(lot.id.clone(), Entry { site, results });
        let Some(minimum) = candidates.iter().map(|c| c.0).min() else {
            if lot.reason.is_empty() {
                lot.reason = "未绑定合适的建筑".into();
            }
            continue;
        };
        candidates.retain(|c| c.0 <= minimum.saturating_add(100));
        // A stable ticket per lot and sorted catalogue. The number of special
        // buildings or failures in other lots never changes this selection.
        let ticket = lot.id.bytes().fold(facts.dependencies.terrain, |a, b| {
            (a ^ u64::from(b)).wrapping_mul(1099511628211)
        });
        let (_, shop, plan) =
            candidates.swap_remove(((ticket ^ (ticket >> 32)) % candidates.len() as u64) as usize);
        let size = plan.size;
        let origin = plan.pose.anchor;
        let mut changes = BTreeMap::new();
        let mut compatible = true;
        let mut states = BTreeMap::new();
        for (&local, &idx) in shop.shape.solid.iter().zip(&shop.indices) {
            let off = plan.pose.rotation.apply(local).map_err(|e| e.to_string())?;
            let at = std::array::from_fn(|k| plan.asset_target[k] + off[k]);
            let (state, warnings) = states.entry(idx).or_insert_with(|| {
                transform_block_state(&shop.palette[idx], plan.pose.rotation, Mirror::None, at)
            });
            if !warnings.is_empty() {
                compatible = false;
                break;
            }
            changes.insert(at, state.clone());
        }
        if !compatible {
            lot.reason = "旋转后无法保留方块状态".into();
            continue;
        }
        for x in origin[0]..origin[0] + size[0] {
            for z in origin[2]..origin[2] + size[2] {
                let p = [x, z];
                if !occupied.insert(p) || report.road_cells.contains(&p) {
                    return Err("建筑占地与道路或邻楼冲突".into());
                }
                let c = &mut cells[index(p).ok_or("建筑超出窗口")?];
                c.surface = Some(Surface::new(origin[1] - 1, None).map_err(|e| e.to_string())?);
                c.tree = false;
                c.detail = None;
                c.material = None;
                c.protected = true;
            }
        }
        for &p in &plan.pave {
            let c = &mut cells[index(xz(p)).ok_or("接路超出窗口")?];
            c.road = true;
            c.tree = false;
            c.detail = None;
            c.material = None;
            changes.insert(
                p,
                BlockState::new("minecraft:smooth_stone").map_err(|e| e.to_string())?,
            );
        }
        if report.writes.len() + changes.len() > 262_144 {
            return Err("街区输出超过 262,144 格，请调低密度".into());
        }
        report.writes.append(&mut changes);
        lot.reason.clear();
        if let Some(kind) = assigned {
            report.places.push(Place {
                kind,
                region_id: lot.region_id,
                at: plan.entrance,
                lot_id: Some(lot.id.clone()),
            });
        }
        report.buildings.push(Building {
            lot_id: lot.id.clone(),
            asset_id: shop.shape.source.asset_id.clone(),
            version: shop.shape.source.version,
            origin,
            size,
            rotation: plan.pose.rotation as u16 * 90,
            entrance: plan.entrance,
            path: plan.path,
        });
    }
    cache.shops = shops.into();
    cache.entries = entries.into();
    Ok(())
}
