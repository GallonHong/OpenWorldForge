//! Split independent masses before looking for storeys and frontage divisions.
//! Projecting the entire selection to XZ would lose upper residences and eaves.
use super::*;
mod audit;
mod enclosure;
mod lower;
mod storeys;
mod topology;
pub(super) use audit::verify_split;
use std::collections::VecDeque;

#[derive(Clone, Copy)]
struct Bounds {
    lo: Point,
    hi: Point,
}
impl Bounds {
    fn of(g: &Grid, cells: &[usize]) -> Self {
        let mut lo = g.point(cells[0]);
        let mut hi = lo;
        for &i in cells {
            let p = g.point(i);
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        Self { lo, hi }
    }
    fn contains(self, p: Point) -> bool {
        (0..3).all(|k| (self.lo[k]..=self.hi[k]).contains(&p[k]))
    }
    fn has_unknown(self, g: &Grid, work: &mut Work) -> Result<bool, String> {
        for y in self.lo[1]..=self.hi[1] {
            for z in self.lo[2]..=self.hi[2] {
                for x in self.lo[0]..=self.hi[0] {
                    work.tick()?;
                    if g.slots[g.slot([x, y, z]).unwrap()] == UNKNOWN {
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }
    fn span(self, k: usize) -> i32 {
        self.hi[k] - self.lo[k] + 1
    }
}

fn foliage(name: &str) -> bool {
    name.ends_with("_leaves")
        || matches!(
            name,
            "leaves" | "leaves2" | "vine" | "short_grass" | "tall_grass"
        )
}

/// Peel a solid base from the first observed solid upwards. Some imported
/// flat maps have several fully observed air layers below their foundation.
/// A mostly paved surface can be the last layer only: a known opening may
/// lead below it. The complete perimeter prevents mistaking a local building
/// footprint for a terrain layer. No unknown or vertical access is discarded.
fn base_layers(g: &Grid, work: &mut Work) -> Result<(i32, i32), String> {
    let start = (g.solids[0] / g.plane) as i32;
    for &id in &g.slots[..start as usize * g.plane] {
        work.tick()?;
        if id != 0 {
            return Ok((0, 0));
        }
    }
    let mut layers = 0;
    'layer: for y in start..g.size[1] - 3 {
        let mut gaps = 0;
        let offset = y as usize * g.plane;
        for i in offset..offset + g.plane {
            work.tick()?;
            if g.slots[i] == UNKNOWN {
                break 'layer;
            }
            if g.solid(i) {
                let name = g.name(i);
                if matches!(name, "ladder" | "scaffolding" | "water" | "lava")
                    || name.ends_with("_stairs")
                    || name.ends_with("_door")
                    || name.ends_with("_trapdoor")
                {
                    break 'layer;
                }
            } else {
                gaps += 1;
                let q = g.point(i);
                if gaps * 10 > g.plane
                    || [0, 2]
                        .into_iter()
                        .any(|a| q[a] == 0 || q[a] == g.size[a] - 1)
                {
                    break 'layer;
                }
            }
        }
        layers += 1;
        if gaps > 0 {
            break;
        }
    }
    Ok((start + layers, layers))
}

pub(super) fn structural_neighbors(g: &Grid, s: usize, mut f: impl FnMut(usize)) {
    g.neighbors(s, &mut f);
    lower::next_treads(g, s, f);
}

pub(super) fn discover(g: &Grid, work: &mut Work) -> Proposals {
    discover_tiled(g, &[], work)
}

pub(super) fn discover_tiled(g: &Grid, windows: &[district::Window], work: &mut Work) -> Proposals {
    let mut available = vec![false; g.slots.len()];
    // A continuous ground layer under several houses is not a connecting wall.
    let (above, layers) = base_layers(g, work)?;
    for &i in &g.solids {
        available[i] = i >= above as usize * g.plane && !foliage(g.name(i));
    }
    let mut result = Vec::new();
    let mut active = vec![false; g.slots.len()];
    let mut seen = vec![false; g.slots.len()];
    let mut joined = district::components(g, windows, &available, work)?;
    for &i in &g.solids {
        if !available[i] {
            continue;
        }
        let mut cells = if windows.is_empty() {
            let mut queue = VecDeque::from([i]);
            let mut cells = vec![];
            available[i] = false;
            while let Some(j) = queue.pop_front() {
                work.tick()?;
                cells.push(j);
                let enqueue = |s: usize| {
                    if available[s] {
                        available[s] = false;
                        queue.push_back(s);
                    }
                };
                structural_neighbors(g, j, enqueue);
            }
            cells
        } else if let Some(component) = joined.remove(&i) {
            component
        } else {
            continue;
        };
        let mut b = Bounds::of(g, &cells);
        if cells.len() < 6 || b.span(1) < 2 || b.span(0).max(b.span(2)) < 2 {
            continue;
        }
        let ground = layers > 0 && b.lo[1] == above;
        let mut floor_gap = false;
        if ground {
            b.lo[1] -= 1;
            for x in b.lo[0]..=b.hi[0] {
                for z in b.lo[2]..=b.hi[2] {
                    work.tick()?;
                    let floor = g.slot([x, b.lo[1], z]).unwrap();
                    if g.solid(floor) {
                        cells.push(floor);
                    } else {
                        floor_gap = true;
                    }
                }
            }
        }
        if result.len() >= MAX_GROUPS {
            return Err("候选数量超过预算，请缩小框选范围".into());
        }
        let parent = result.len();
        let ordinal = result
            .iter()
            .filter(|c: &&Candidate| c.parent.is_none())
            .count()
            + 1;
        result.push(candidate(
            "building",
            format!("建筑 {ordinal}"),
            cells,
            "按六面邻接与连续楼梯定位主体，未用预填栋数".into(),
        ));
        let root = &mut result[parent];
        if ground {
            root.evidence.push(format!(
                "连续基底 {layers} 层，仅保留建筑范围内的实际表层地板"
            ));
            if floor_gap {
                root.reasons.push("基底存在缺口，需核对下层通道".into());
            }
        }
        let mut unknown = false;
        let mut heights = vec![0; g.size[1] as usize];
        for &s in &root.cells {
            active[s] = true;
            heights[s / g.plane] += 1;
            // Exterior truncation invalidates the whole mass. Interior
            // gaps are checked per bay and separately for the whole parent.
            g.neighbors(s, |adj| {
                unknown |= g.slots[adj] == UNKNOWN && !b.contains(g.point(adj))
            });
        }
        if unknown {
            root.incomplete = true;
            root.reasons.push("主体接触未观测格，范围可能截断".into());
        }
        if (0..3).any(|k| (b.lo[k] == 0 && !(ground && k == 1)) || b.hi[k] == g.size[k] - 1) {
            root.incomplete = true;
            root.reasons.push("主体触及取样边界，请核对是否截断".into());
        }
        if b.span(0).min(b.span(2)) < 3 || b.span(1) < 4 {
            root.reasons.push("只有立面或残片，纵深和栋数待核".into());
        } else {
            let area = b.span(0) * b.span(2);
            let decks: Vec<i32> = (b.lo[1]..=b.hi[1])
                .filter(|&y| heights[y as usize] * 5 >= area * 4)
                .collect();
            if let Some(&floor) = decks.first()
                && let Some(&roof) = decks.iter().find(|&&y| y >= floor + 3)
            {
                let mut band = Bounds {
                    lo: [b.lo[0], floor, b.lo[2]],
                    hi: [b.hi[0], roof, b.hi[2]],
                };
                let mut p = best_profile(g, &active, band, work)?;
                let mut below = None;
                // Only move the storefront band up when the lower storey
                // lacks a street frontage and the next has independent bays.
                if p.doors.len() < 2
                    && let Some(&top) = decks.iter().find(|&&y| y >= roof + 3)
                {
                    let mut next = band;
                    next.lo[1] = roof;
                    next.hi[1] = top;
                    let higher = best_profile(g, &active, next, work)?;
                    if higher.supported() >= 2 {
                        below = Some(band);
                        band = next;
                        p = higher;
                    }
                }
                let upper = decks.iter().any(|&y| y >= band.hi[1] + 3);
                root.evidence.push(format!(
                    "检测到地板和顶板，层间高差 {} 格",
                    band.span(1) - 1
                ));
                if upper {
                    root.evidence
                        .push("上层保留在整栋，未沿首层分界继续切分".into());
                }
                if ground && p.cuts.len() == 2 && below.is_none() {
                    // A roadside fragment on a slab cannot become a ready
                    // standalone building merely because its base was peeled.
                    audit::inspect(g, &active, band, p.axis, false, root, work)?;
                }
                let mut units = frontage(
                    g,
                    &active,
                    &p,
                    Storey {
                        band,
                        upper,
                        below: below.is_some(),
                        parent,
                    },
                    root,
                    work,
                )?;
                if let Some(lower) = below {
                    root.evidence
                        .push("按独立入口定位沿街层，下层另核对连通范围和垂直通道".into());
                    lower::assign(g, &active, lower, &p, root, &mut units, work)?;
                }
                if result.len() + units.len() > MAX_GROUPS {
                    return Err("单元候选超过预算，请缩小范围".into());
                }
                result.extend(units);
            } else {
                root.reasons
                    .push("缺少成对的地板和顶板，保留整体待核".into());
            }
        }
        // Interior gaps need not touch a solid. Do this after inspecting
        // children so a missing cell in C cannot veto an intact, sealed F.
        if !result[parent].incomplete && b.has_unknown(g, work)? {
            result[parent].incomplete = true;
            result[parent]
                .reasons
                .push("主体范围含未观测格，请补齐源数据".into());
        }
        // Do not side-step a rejected common foundation. Sparse streets
        // are checked per footprint; a continuous slab needs its whole
        // underlying observation, including the supposedly empty prefix.
        let interrupted = result[parent].incomplete
            && heights
                .iter()
                .rposition(|&n| n * 10 >= g.plane as i32 * 9)
                .is_some_and(|y| g.slots[..(y + 1) * g.plane].contains(&UNKNOWN));
        // A separately proved enclosure is stronger evidence than an estimated
        // room boundary. Never trade an established mask for a speculative cut.
        let gates =
            if !interrupted && !floor_gap && b.span(1) >= 4 && result[parent].cells.len() >= 64 {
                enclosure::storefront::gates(g, &active, &result[parent], work)?
            } else {
                vec![]
            };
        let mut local = if (!interrupted || !windows.is_empty())
            && !result[parent].reasons.is_empty()
            && result[parent + 1..].iter().all(|c| !c.reasons.is_empty())
        {
            enclosure::recover(g, &active, &result[parent], &mut seen, &gates, work)?
        } else {
            vec![]
        };
        if interrupted && !local.is_empty() {
            // A hole elsewhere in a city-wide common slab must not suppress
            // an independent, locally proved building. Require full vertical
            // observation, including the foundation and two columns of context.
            // These are survey outlines only. Extraction still rechecks the crop.
            let mut separate = vec![];
            for item in local {
                let mut proof = Bounds::of(g, &item.cells);
                proof.lo[1] = 0;
                proof.hi[1] = g.size[1] - 1;
                for axis in [0, 2] {
                    proof.lo[axis] = (proof.lo[axis] - 2).max(0);
                    proof.hi[axis] = (proof.hi[axis] + 2).min(g.size[axis] - 1);
                }
                if !proof.has_unknown(g, work)? {
                    separate.push(item);
                }
            }
            local = separate;
        }
        if !interrupted
            && !floor_gap
            && b.span(1) >= 4
            && !result[parent + 1..].iter().any(|c| c.kind == "space")
            && let Some(replacement) =
                topology::recover(g, &active, &result[parent..], parent, ordinal, &gates, work)?
            && local.iter().all(|proved| {
                replacement.iter().any(|c| {
                    c.kind == "building"
                        && !c.incomplete
                        && c.reasons.is_empty()
                        && c.cells == proved.cells
                })
            })
        {
            for &s in &result[parent].cells {
                active[s] = false;
            }
            if parent + replacement.len() > MAX_GROUPS {
                return Err("空间拓扑候选超过预算，请缩小范围".into());
            }
            result.truncate(parent);
            result.extend(replacement);
            continue;
        }
        for &s in &result[parent].cells {
            active[s] = false;
        }
        if !local.is_empty() {
            // Preserve the original review path when a linked neighbour,
            // upper fragment, or pending child was not explained by a proof.
            let covered: std::collections::HashSet<usize> =
                local.iter().flat_map(|c| c.cells.iter().copied()).collect();
            let base = local.iter().map(|c| c.cells[0] / g.plane).min().unwrap();
            let retain = result.len() > parent + 1
                || result[parent].cells.iter().any(|&s| {
                    s / g.plane >= base + 4 && !covered.contains(&s) && !enclosure::post(g.name(s))
                });
            if retain {
                result[parent].evidence.push(
                    "已另列局部建筑候选，原连通范围仍有残余或待核单元，保留原范围供复核".into(),
                );
            } else {
                result.truncate(parent);
            }
            for (j, c) in local.iter_mut().enumerate() {
                c.name = format!("建筑 {}", ordinal + usize::from(retain) + j);
            }
            result.extend(local);
            if result.len() > MAX_GROUPS {
                return Err("局部候选超过预算，请缩小范围".into());
            }
        }
    }
    // Preserve the stronger existing proofs. An independent, review-only
    // footprint is useful when streets or slabs joined multiple floors.
    // An unseen part of a shared slab or stairwell can change connectivity
    // even if the missing cell does not touch the proposed volume.
    if !g.slots.contains(&UNKNOWN)
        && result
            .iter()
            .any(|c| c.kind == "building" && (c.incomplete || !c.reasons.is_empty()))
    {
        storeys::supplement(g, &mut result, work)?;
    }
    // The geometry grid includes fluid voxels. A flood, channel or fountain
    // must not accidentally complete a missing deck or party wall.
    if g.names.iter().any(|name| fluid(name)) {
        for item in &mut result {
            for &s in &item.cells {
                work.tick()?;
                if fluid(g.name(s)) {
                    item.reasons
                        .push("范围包含流体，需核对围护、楼板和水景边界".into());
                    break;
                }
            }
        }
    }
    // A small decoration may contain no building at all. Keep the window
    // interactive so a user can still pick a single object in the same scene.
    Ok(result)
}

fn fluid(name: &str) -> bool {
    matches!(
        name,
        "water" | "flowing_water" | "lava" | "flowing_lava" | "bubble_column"
    )
}

struct Profile {
    axis: usize,
    cuts: Vec<i32>,
    doors: Vec<i32>,
    cores: Vec<i32>,
}

fn walkable(g: &Grid, s: usize) -> bool {
    g.slots[s] == 0 || (g.solid(s) && g.name(s).ends_with("_door"))
}

fn profile(
    g: &Grid,
    active: &[bool],
    b: Bounds,
    a: usize,
    work: &mut Work,
) -> Result<Profile, String> {
    let d = 2 - a;
    let mut doors: [Vec<i32>; 2] = Default::default();
    let mut prev = [false; 2];
    let mut walls: Vec<(i32, i32)> = vec![];
    let mut cores = vec![];
    for u in b.lo[a] + 1..b.hi[a] {
        let slot = |v: i32, y: i32| {
            let p = if a == 0 { [u, y, v] } else { [v, y, u] };
            g.slot(p).unwrap()
        };
        let clear = |v| walkable(g, slot(v, b.lo[1] + 1)) && walkable(g, slot(v, b.lo[1] + 2));
        for (k, v) in [b.lo[d], b.hi[d]].into_iter().enumerate() {
            let opening = clear(v) && active[slot(v, b.lo[1])];
            if opening && !prev[k] {
                doors[k].push(u);
            }
            prev[k] = opening;
        }
        let mut covered = 0;
        let mut core = false;
        for v in b.lo[d] + 1..b.hi[d] {
            core |= clear(v) && active[slot(v, b.lo[1])];
            for y in b.lo[1] + 1..b.hi[1] {
                work.tick()?;
                let s = slot(v, y);
                if active[s] && !g.name(s).ends_with("_door") {
                    covered += 1;
                }
            }
        }
        if core {
            cores.push(u);
        }
        // Combine a thick separating wall into one proposed centre line.
        if covered * 5 >= 4 * (b.span(d) - 2) * (b.span(1) - 2) {
            if let Some((_, last)) = walls.last_mut()
                && *last == u - 1
            {
                *last = u;
            } else {
                walls.push((u, u));
            }
        }
    }
    let mut cuts = vec![b.lo[a]];
    for (lo, hi) in walls {
        if cores.iter().any(|&x| x > *cuts.last().unwrap() && x < lo)
            && cores.iter().any(|&x| x > hi)
        {
            cuts.push((lo + hi) / 2);
        }
    }
    cuts.push(b.hi[a]);
    let [front, back] = doors;
    let doors = if back.len() > front.len() {
        back
    } else {
        front
    };
    Ok(Profile {
        axis: a,
        cuts,
        doors,
        cores,
    })
}

impl Profile {
    fn supported(&self) -> usize {
        self.cuts
            .windows(2)
            .filter(|w| self.doors.iter().any(|&x| w[0] < x && x < w[1]))
            .count()
    }
}

fn best_profile(g: &Grid, active: &[bool], b: Bounds, work: &mut Work) -> Result<Profile, String> {
    let choices = [
        profile(g, active, b, 0, work)?,
        profile(g, active, b, 2, work)?,
    ];
    Ok(choices
        .into_iter()
        .max_by_key(|p| {
            let supported = p.supported();
            (supported >= 2, p.cuts.len(), supported)
        })
        .unwrap())
}

struct Storey {
    band: Bounds,
    upper: bool,
    below: bool,
    parent: usize,
}

fn frontage(
    g: &Grid,
    active: &[bool],
    p: &Profile,
    storey: Storey,
    root: &mut Candidate,
    work: &mut Work,
) -> Proposals {
    let Storey {
        band: b,
        upper,
        below,
        parent,
    } = storey;
    root.evidence.push(format!(
        "沿 {} 轴有 {} 处入口线索、{} 道纵深隔墙",
        if p.axis == 0 { "X" } else { "Z" },
        p.doors.len(),
        p.cuts.len() - 2
    ));
    if p.cuts.len() == 2 {
        if p.cores.is_empty() {
            root.reasons.push("缺少已知室内净空，未推定内部归属".into());
        } else if p.doors.len() > 1 {
            root.evidence
                .push("入口之间未发现贯通隔墙，按大厅或连续外壳保留整体".into());
        }
        return Ok(vec![]);
    }
    if p.cuts.len() > MAX_GROUPS {
        return Err("开间数量超过预算".into());
    }
    let mut units = Vec::new();
    for (k, w) in p.cuts.windows(2).enumerate() {
        let mut cells = vec![];
        for &s in &root.cells {
            work.tick()?;
            let q = g.point(s);
            if q[1] >= b.lo[1]
                && q[1] <= b.hi[1] - i32::from(upper)
                && (w[0]..=w[1]).contains(&q[p.axis])
            {
                cells.push(s);
            }
        }
        if cells.is_empty() {
            continue;
        }
        let mut part = candidate(
            "unit",
            format!("首层单元 {}", k + 1),
            cells,
            "按首层纵深隔墙及可通行净空分区，分界墙可被相邻两侧共同引用".into(),
        );
        part.parent = Some(parent);
        let n = p.doors.iter().filter(|&&u| u > w[0] && u < w[1]).count();
        if n == 1 {
            part.evidence.push("一个沿街入口对应一个分区".into());
        } else {
            part.reasons
                .push(format!("入口线索 {n} 处，需核对房间与店面关系"));
        }
        part.incomplete = root.incomplete;
        if !root.reasons.is_empty() {
            part.reasons.push("所属建筑的观测范围待核".into());
        }
        audit::inspect(
            g,
            active,
            b.strip(p.axis, w),
            p.axis,
            below,
            &mut part,
            work,
        )?;
        units.push(part);
    }
    Ok(units)
}
