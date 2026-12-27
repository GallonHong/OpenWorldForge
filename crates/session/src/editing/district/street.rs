//! Street edits reuse the editor's district transaction. Only fixed points,
//! style and selections cross IPC. Ground, owners and old values come from
//! the active editor, including edits made after a shop was placed.
use super::*;
use owf_world::{
    regions::{Boundary, Region as BoundaryRegion},
    roads::{
        Section,
        corridors::{self, Pattern},
    },
    site_analysis::{self as site, Bounds, Column, Dependencies, Snapshot as Facts},
};
type Xz = [i32; 2];
type Cells = BTreeMap<Point, BlockState>;
mod crossing;
mod joint;
mod nodes;
mod shops;
mod zone;
use owf_world::district_evaluation::Node;
const WORK: Budget = Budget::new(4_194_304, 8192);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Style {
    OldTown,
    Hillside,
    Waterfront,
    Grid,
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Tavern,
    Bakery,
    FishMarket,
    Lookout,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    #[serde(default)]
    bridge: bool,
    #[serde(default)]
    entrances: bool,
    zone: Option<zone::Zone>,
    #[serde(default)]
    refit: bool,
    #[serde(default)]
    preserve_trees: bool,
    #[serde(default)]
    lamp_spacing: u8,
    id: Option<usize>,
    path: Vec<Xz>,
    width: u16,
    style: Style,
    #[serde(default)]
    shops: Vec<Kind>,
    #[serde(default)]
    locked: Vec<usize>,
    #[serde(default)]
    templates: Vec<Option<shops::Template>>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shop {
    pub(crate) group: usize,
    kind: Kind,
    pub(in crate::editing) door: Point,
    toward: Xz,
    pub(in crate::editing) locked: bool,
    #[serde(default)]
    edited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<shops::Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) previous: Option<Point>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Summary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    span: Option<crossing::Span>,
    #[serde(default)]
    entrances: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    access: Vec<shops::Access>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    joint: Option<joint::Counts>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    nodes: Vec<nodes::Trace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    zone: Option<zone::Zone>,
    #[serde(default)]
    enclosed: usize,
    #[serde(default)]
    preserve_trees: bool,
    #[serde(default)]
    dry_market: bool,
    #[serde(default)]
    lamp_spacing: u8,
    #[serde(default)]
    cut: usize,
    #[serde(default)]
    fill: usize,
    #[serde(default)]
    cleared_trees: usize,
    #[serde(default)]
    connectors: usize,
    pub(crate) id: usize,
    width: u16,
    style: Style,
    anchors: Vec<Xz>,
    pub(super) path: Vec<Point>,
    pub(crate) shops: Vec<Shop>,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct State {
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    underpass: BTreeSet<Xz>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::editing) terrain_doc: Option<Box<terrain::TerrainDocument>>,
    pub(crate) members: Vec<Vec<Point>>,
    #[serde(default)]
    pub(crate) occupied: BTreeSet<Xz>,
    restore: Patch,
}
impl State {
    pub(super) fn validate(&self, summary: &Summary) -> Result<()> {
        if let Some(span) = &summary.span {
            if self.underpass.is_empty()
                || self.underpass.len() != span.wet_cells
                || !self.underpass.is_subset(&self.occupied)
                || span.clearance != 2
                || span.water.checked_add(3) != Some(span.deck)
            {
                return Err("跨水路段的桥面与净空记录不完整");
            }
        } else if !self.underpass.is_empty() {
            return Err("桥下保护缺少桥面记录");
        }
        if let Some(doc) = &self.terrain_doc {
            doc.validate()?;
        }
        if self.terrain_doc.is_some() != summary.joint.is_some() {
            return Err("联动地形与街道历史不匹配");
        }
        if self.restore.size()? > 8192
            || self.occupied.len() > 8192
            || summary.shops.len() > 4
            || self.members.len() != summary.shops.len()
            || summary.path.is_empty()
            || summary.path.len() > 2048
            || !(2..=16).contains(&summary.anchors.len())
            || !matches!(summary.width, 1 | 3 | 5)
            || summary.id == 0
            || summary.id > MAX_STEPS
        {
            return Err("街道历史超出预算或归属缺失");
        }
        if let Some(zone) = &summary.zone {
            zone.mask()?;
            zone.bounds()?;
        }
        nodes::validate(&summary.nodes)?;
        let mut seen = BTreeSet::new();
        for (i, (shop, cells)) in summary.shops.iter().zip(&self.members).enumerate() {
            if shop.group != group_id(summary.id, i)
                || cells.is_empty()
                || cells.len() > 2048
                || !cells.contains(&shop.door)
                || !cells.iter().all(|p| seen.insert(*p))
            {
                return Err("街道商铺成员记录不完整或重叠");
            }
        }
        Ok(())
    }
}
pub(crate) fn group_id(id: usize, index: usize) -> usize {
    MAX_STEPS + 4 * (id - 1) + index + 1
}
pub(in crate::editing) fn latest(h: &History, id: Option<usize>) -> Option<(usize, &Event)> {
    h.steps[..h.cursor]
        .iter()
        .enumerate()
        .rev()
        .find_map(|(i, step)| {
            if let Step::District(event) = step
                && event
                    .report
                    .street
                    .as_ref()
                    .is_some_and(|s| id.is_none_or(|wanted| wanted == s.id))
            {
                Some((i, event.as_ref()))
            } else {
                None
            }
        })
}

pub(super) fn mark_edits(h: &History, report: &mut Report) {
    let Some(summary) = report.street.as_mut() else {
        return;
    };
    let Some((index, event)) = latest(h, Some(summary.id)) else {
        return;
    };
    let Some(state) = &event.street else {
        return;
    };
    for (shop, members) in summary.shops.iter_mut().zip(&state.members) {
        if shop.edited {
            continue;
        }
        let contains = members.iter().copied().collect::<BTreeSet<_>>();
        shop.edited = h.steps[index + 1..h.cursor].iter().any(|s| match s {
            Step::Brush(b) => members
                .iter()
                .any(|p| (0..3).all(|a| (b.min[a]..=b.max[a]).contains(&p[a]))),
            Step::Patch(patch) => patch
                .writes
                .iter()
                .any(|&[x, y, z, _]| contains.contains(&[x, y, z])),
            _ => false,
        }) || groups::edited_since(h, index + 1, shop.group, &contains);
    }
}
pub(super) struct Follow<'a> {
    op: terrain::TerrainAction,
    issue: &'a mut Option<String>,
}
pub(super) fn plan(
    e: &mut Editor,
    mut request: Request,
    preset: Preset,
    mountain: Option<Follow<'_>>,
) -> Result<(Patch, Summary, State)> {
    if (request.zone.is_none() && !(2..=16).contains(&request.path.len()))
        || request.path.len() > 16
        || !matches!(request.lamp_spacing, 0 | 4..=32)
        || request.shops.len() > 4
        || request.locked.len() > 4
        || !matches!(request.width, 1 | 3 | 5)
        || request
            .path
            .iter()
            .flatten()
            .any(|n| n.unsigned_abs() > 30_000_000)
    {
        return Err("每条街需 2–16 个锚点、1/3/5 格宽，最多四家商铺");
    }
    let zone_mask = request.zone.as_ref().map(|z| z.mask()).transpose()?;
    if request.bridge && (request.zone.is_some() || request.path.len() != 2) {
        return Err("过河桥使用一条两点路径，请先退出圈街区或减少拐点");
    }
    if let Some(zone) = &request.zone {
        zone.bounds()?;
    }
    let mut src = Source::load(e, &request)?;
    let shops = shops::load(e, &request, &mut src)?;
    if let Some(id) = request.id
        && let Some((_, event)) = latest(&e.history, Some(id))
        && let Some(prior) = &event.street
    {
        terrain::recover_forest(
            &e.base,
            &mut src.ground,
            &e.history.terrain,
            &prior.occupied,
            &src.manual,
            &mut src.touched,
        )?;
    }
    let joint = mountain
        .map(|op| joint::reshape(e, &request, &mut src, op))
        .transpose()?;
    let doc = joint.as_ref().map_or(&e.history.terrain, |j| &j.0);
    let mut trees =
        terrain::removable_trees(&e.base, &src.ground, doc, &src.manual, e.history.protected)?;
    if request.preserve_trees {
        trees.clear();
    }
    if let Some(mask) = &zone_mask {
        trees.retain(|cells| cells.iter().all(|p| mask.sample([p[0], p[2]]).inside));
    }
    let mut foliage = Cells::new();
    for &at in trees.iter().flatten() {
        if let std::collections::btree_map::Entry::Vacant(item) = foliage.entry(at) {
            item.insert(tools::read(&src.ground, at).ok_or("自动林区不完整")?);
            write_cell(&mut src.ground, at, 0)?;
        }
    }
    let (mut facts, mask) = sample(e, &src, &request)?;
    let mut trace = nodes::Counters::begin(&facts)?;
    if let Some((_, writes)) = &joint {
        for &p in writes {
            trace.assign(p, Node::TerrainSnapshot);
        }
    }
    trace.inputs(Node::VegetationScatter, trees.len());
    let mask = zone_mask.unwrap_or(mask);
    if let Some(zone) = &request.zone {
        for f in &mut facts.cells {
            f.protected |= !mask.sample(f.at).inside;
        }
        request.path = zone.anchors(&facts, request.width)?;
        if zone.layout == zone::Layout::Market {
            request.style = Style::Waterfront;
        }
    }
    let section = Section {
        left: 0,
        carriageway: request.width,
        right: 0,
    };
    let district = corridors::District {
        boundary: &mask,
        pattern: match request.style {
            Style::OldTown => Pattern::OldTown,
            Style::Hillside => Pattern::Hillside,
            Style::Waterfront => Pattern::Waterfront { setback: 3 },
            Style::Grid => Pattern::Grid {
                origin: request.path[0],
                spacing: 8,
            },
        },
    };
    let mut path = vec![];
    let mut reserve = BTreeSet::new();
    let mut span = None;
    let mut underpass = BTreeSet::new();
    if request.bridge {
        let crossing =
            crossing::plan(e, &src, &facts, &request.path, section).map_err(|(at, msg)| {
                e.instance_conflict = Some(at);
                msg
            })?;
        path = crossing.center;
        reserve = crossing.reserve;
        underpass = crossing.wet;
        span = Some(crossing.span);
    } else {
        for pair in request.path.windows(2) {
            let part = corridors::connect(
                &facts,
                &[district],
                [pair[0], pair[1]],
                section,
                WORK,
                || false,
            )
            .map_err(|why| match why {
                corridors::Failure::InvalidEndpoint(p) => {
                    e.instance_conflict = Some([
                        p[0],
                        facts
                            .get(p)
                            .and_then(|c| c.surface)
                            .map_or(0, |s| s.ground()),
                        p[1],
                    ]);
                    "锚点或路宽涉及未加载地表、水体、树木、地基或保护内容，请挪动锚点或缩减路宽"
                }
                corridors::Failure::BudgetExceeded => "街道求解超出预算，请缩短分段",
                _ => "没有满足路宽和坡度的通路，请绕开障碍物重新画线",
            })?;
            if !path.is_empty() {
                path.pop();
            }
            path.extend(part.center);
            reserve.extend(part.reserve);
            if path.len() > 2048 || reserve.len() > 8192 {
                return Err("街道范围过大，请分段建设");
            }
        }
    }
    let enclosed = if request
        .zone
        .as_ref()
        .is_some_and(|z| z.layout == zone::Layout::Block)
    {
        let blocks = corridors::enclosed_blocks(&facts, &reserve, WORK, || false)
            .map_err(|_| "街区围合检查超出预算")?;
        let n = blocks
            .iter()
            .filter(|b| !b.buildable.is_empty() && !b.frontage.is_empty())
            .count();
        if n == 0 {
            return Err("未围合出有临街面的可用街区，请扩大轮廓或缩窄道路");
        }
        n
    } else {
        0
    };
    let center = path
        .iter()
        .map(|&[x, _, z]| [x, z])
        .collect::<BTreeSet<_>>();
    trace.inputs(Node::RoadCorridor, request.path.len());
    trace.inputs(Node::PavingStyle, reserve.len());
    trace.inputs(Node::PlotSiting, path.len());
    let mut generated = Cells::new();
    // A station's cross section shares its centre grade. On overlaps, choose
    // the closest station, then the earlier one. No lateral terracing and no
    // unsupported slab above a cavity are implied by a successful centreline.
    let mut grades = BTreeMap::new();
    let radius = i32::from(request.width / 2);
    for (i, &[x, y, z]) in path.iter().enumerate() {
        for dx in -radius..=radius {
            for dz in -radius..=radius {
                let candidate = (dx * dx + dz * dz, i, y);
                let entry = grades.entry([x + dx, z + dz]).or_insert(candidate);
                *entry = (*entry).min(candidate);
            }
        }
    }
    let mut cut = 0;
    let mut fill = 0;
    for &[x, z] in &reserve {
        let y = grades.get(&[x, z]).ok_or("街道横断面缺失")?.2;
        let wet = underpass.contains(&[x, z]);
        let original = if wet {
            y
        } else {
            site::admission(&facts, [x, z])
                .map_err(|_| "道路缺少完整地表")?
                .ground()
        };
        if original.abs_diff(y) > 1 && !request.bridge {
            return Err("路肩高差过大，请重选道路");
        }
        if y < original {
            cut += 1;
            generated.insert([x, original, z], BlockState::air());
        } else if y > original {
            fill += original.abs_diff(y) as usize;
            for support in original + 1..y {
                generated.insert([x, support, z], paving(&src.ground, preset, true)?);
                trace.assign([x, support, z], Node::BridgeTransition);
            }
            if tools::known(&src.ground, [x, y + 2, z]) != Some(0) {
                return Err("抬高路肩后没有两格通行净空");
            }
        }
        let side = request.width > 1 && !center.contains(&[x, z]);
        let light = request.lamp_spacing != 0
            && grades[&[x, z]]
                .1
                .is_multiple_of(usize::from(request.lamp_spacing))
            && (!side && request.width == 1 || side);
        let material = if light {
            let (platform, id) = if matches!(src.ground.source, "bedrock" | "project_bedrock") {
                ("bedrock", "minecraft:sea_lantern")
            } else {
                ("java", "minecraft:sea_lantern")
            };
            if !road::lamp(id) {
                return Err("街道地灯未注册");
            }
            crate::block_eligibility::default_material(platform, id)
                .ok_or("街道地灯无可用版本")?
                .state()?
        } else {
            paving(&src.ground, preset, side)?
        };
        generated.insert([x, y, z], material);
        trace.assign(
            [x, y, z],
            if wet {
                Node::BridgeTransition
            } else {
                Node::PavingStyle
            },
        );
    }
    for f in &mut facts.cells {
        if underpass.contains(&f.at) {
            f.protected = true;
            continue;
        }
        if let Some((_, _, grade)) = grades.get(&f.at) {
            f.surface =
                Some(owf_world::terrain::Surface::new(*grade, None).map_err(|_| "道路标高越界")?);
        }
    }
    let id = request.id.unwrap_or(e.history.cursor + 1);
    let (stores, members) = shops::fit(e, &src, &facts, &path, &reserve, shops, &mut generated)?;
    trace.inputs(Node::BridgeTransition, stores.len());
    for &p in members.iter().flatten() {
        trace.assign(p, Node::PlotSiting);
    }
    let prior = generated.keys().copied().collect::<BTreeSet<_>>();
    if let Some(id) = request.id
        && let Some((_, event)) = latest(&e.history, Some(id))
        && let Some(old) = &event.report.street
        && !request.refit
        && old.anchors == request.path
        && old.width == request.width
        && old.style == request.style
        && (old.path != path
            || old
                .shops
                .iter()
                .zip(&stores)
                .any(|(a, b)| a.door != b.door || a.toward != b.toward))
    {
        return Err("更换铺装或灯距不能改变路线和店铺位置，请先复核新障碍或明确改线");
    }
    let connectors = shops::connect_locked(
        &stores,
        &mut generated,
        &path,
        &facts,
        district,
        &src.ground,
        preset,
    )?;
    let access = shops::entrances(
        &stores,
        &mut generated,
        &center,
        &facts,
        &src.ground,
        request.entrances,
        joint.as_ref().map(|(_, positions)| positions.as_slice()),
    )?;
    for &p in generated.keys() {
        if !prior.contains(&p) {
            trace.assign(p, Node::BridgeTransition);
        }
    }
    let mut built = generated
        .keys()
        .map(|p| [p[0], p[2]])
        .collect::<BTreeSet<_>>();
    built.extend(members.iter().flatten().map(|p| [p[0], p[2]]));
    let mut generation = BTreeSet::new();
    let mut keep = BTreeSet::new();
    let mut cleared_trees = 0;
    for tree in trees {
        if tree.iter().any(|p| built.contains(&[p[0], p[2]])) {
            cleared_trees += usize::from(tree.len() > 1);
        } else {
            keep.extend(tree);
        }
    }
    for (p, state) in foliage {
        let idx = src.ground.register(state)?;
        write_cell(&mut src.ground, p, idx)?;
        if !keep.contains(&p) {
            generation.insert(p);
            if !generated.contains_key(&p) {
                trace.assign(p, Node::VegetationScatter);
            }
            generated.entry(p).or_insert_with(BlockState::air);
        }
    }
    let dry_market = stores.iter().any(|s| {
        s.kind == Kind::FishMarket
            && facts
                .get([s.door[0], s.door[2]])
                .and_then(|f| f.distance_to_water)
                .is_none_or(|d| d > 8)
    });
    let mut summary = Summary {
        span,
        entrances: request.entrances || access.iter().any(|v| v.stair),
        access,
        joint: joint
            .as_ref()
            .map(|(_, writes)| joint::counts(&e.history, id, &path, writes.len())),
        nodes: Vec::new(),
        zone: request.zone,
        enclosed,
        preserve_trees: request.preserve_trees,
        dry_market,
        lamp_spacing: request.lamp_spacing,
        cut,
        fill,
        cleared_trees,
        connectors,
        id,
        width: request.width,
        style: request.style,
        anchors: request.path,
        path,
        shops: stores,
    };
    let mut original = Vec::new();
    for (&at, state) in &generated {
        // A reroute regenerates vegetation from the current forest rules,
        // never the old tree frozen when the street was first laid.
        let before = if generation.contains(&at) {
            BlockState::air()
        } else {
            tools::read(&src.ground, at).ok_or("街道遇到未知格，未修改")?
        };
        if before != *state {
            original.push((at, before, None));
        }
        src.touched.insert(at);
    }
    let mut changes = vec![];
    let linked = linked::owners(&e.history);
    for at in src.touched {
        let target = if let Some(v) = generated.remove(&at) {
            v
        } else {
            tools::read(&src.ground, at).ok_or("原街道恢复范围不完整")?
        };
        let current = tools::read(&e.current, at).ok_or("道路冲突或方块实体不可迁移")?;
        if target == current {
            continue;
        }
        if linked.contains_key(&at) || !e.current.in_view(split(at).0) {
            e.instance_conflict = Some(at);
            return Err("街道涉及关联素材或离开已加载窗口，请缩小范围");
        }
        changes.push((at, target, None));
    }
    summary.nodes = trace.finish(&changes);
    Ok((
        Patch::from_bridge(changes, vec![])?,
        summary,
        State {
            underpass,
            terrain_doc: joint.map(|j| Box::new(j.0)),
            members,
            occupied: built,
            restore: Patch::from_bridge(original, vec![])?,
        },
    ))
}

struct Source {
    ground: Volume,
    touched: BTreeSet<Point>,
    manual: BTreeSet<Point>,
    id: usize,
}
impl Source {
    fn load(e: &mut Editor, r: &Request) -> Result<Self> {
        let mut ground = e.current.clone();
        let mut touched = BTreeSet::new();
        let mut manual = BTreeSet::new();
        let prev =
            r.id.map(|id| latest(&e.history, Some(id)).ok_or("原街道不存在，不能继续改线"))
                .transpose()?;
        let mut later = BTreeSet::new();
        for (i, (step, eff)) in e.history.steps[..e.history.cursor]
            .iter()
            .zip(&e.effects)
            .enumerate()
        {
            if let Step::District(event) = step
                && event
                    .report
                    .street
                    .as_ref()
                    .is_some_and(|s| Some(s.id) == r.id)
            {
                continue;
            }
            if prev.is_some_and(|(n, _)| i > n) {
                later.extend(eff.cells.iter().copied());
            }
            if let Step::District(event) = step
                && let Some(state) = &event.street
                && state.terrain_doc.is_some()
            {
                manual.extend(
                    eff.cells
                        .iter()
                        .copied()
                        .filter(|p| state.occupied.contains(&[p[0], p[2]])),
                );
            } else if !eff.is_terrain {
                manual.extend(eff.cells.iter().copied());
            }
        }
        if let Some((_, event)) = prev {
            let state = event.street.as_ref().ok_or("缺少原始街道路基")?;
            let occupied = state
                .members
                .iter()
                .flatten()
                .copied()
                .collect::<BTreeSet<_>>();
            for &[x, y, z, index] in &state.restore.writes {
                let at = [x, y, z];
                if occupied.contains(&at) {
                    continue;
                }
                if later.contains(&at) || !ground.in_view(split(at).0) {
                    e.instance_conflict = Some(at);
                    return Err("原路面或支撑已有手工修改，或不在当前窗口，请先复核");
                }
                let block = state
                    .restore
                    .palette
                    .get(index as usize)
                    .ok_or("原街道记录无效")?
                    .state()?;
                let id = ground.register(block)?;
                write_cell(&mut ground, at, id)?;
                touched.insert(at);
            }
        }
        Ok(Self {
            ground,
            touched,
            manual,
            id: r.id.unwrap_or(e.history.cursor + 1),
        })
    }
}

fn paving(v: &Volume, preset: Preset, side: bool) -> Result<BlockState> {
    let platform = if matches!(v.source, "bedrock" | "project_bedrock") {
        "bedrock"
    } else {
        "java"
    };
    let id = match (platform, side, preset) {
        ("bedrock", false, Preset::VictorianHarbor) => "minecraft:stonebrick",
        ("bedrock", false, _) => "minecraft:smooth_stone",
        (_, true, _) => "minecraft:cobblestone",
        _ => preset.id(),
    };
    if !road::paving(id) {
        return Err("道路铺装不可用");
    }
    crate::block_eligibility::default_material(platform, id)
        .ok_or("版本不支持该铺装")?
        .state()
}

fn sample(e: &Editor, src: &Source, r: &Request) -> Result<(Facts, BoundaryRegion)> {
    let mut lo = [i32::MAX; 2];
    let mut hi = [i32::MIN; 2];
    for p in &r.path {
        for i in 0..2 {
            lo[i] = lo[i].min(p[i] - 12);
            hi[i] = hi[i].max(p[i] + 12);
        }
    }
    if let Some(zone) = &r.zone {
        let b = zone.bounds()?;
        lo = b.min;
        hi = b.max;
    }
    if (0..2).any(|i| hi[i].abs_diff(lo[i]) >= 128) {
        return Err("一条街道的规划范围含两侧退距不能超过 128×128");
    }
    let area = Bounds { min: lo, max: hi };
    let read = Bounds {
        min: lo.map(|n| n - 1),
        max: hi.map(|n| n + 1),
    };
    let v = &src.ground;
    let guard = e.guarded_materials();
    let manual = src
        .manual
        .iter()
        .map(|p| [p[0], p[2]])
        .collect::<BTreeSet<_>>();
    let rev = u64::from(e.history.revision);
    let mask = BoundaryRegion::new(
        vec![
            lo,
            [hi[0] + 1, lo[1]],
            [hi[0] + 1, hi[1] + 1],
            [lo[0], hi[1] + 1],
        ],
        vec![],
        Boundary::Exact,
        0,
        0,
        0,
    )
    .map_err(|_| "街道边界无效")?;
    let facts = site::sample(
        area,
        read,
        Dependencies {
            terrain: rev,
            protection: rev,
            roads: rev,
        },
        |[x, z]| {
            let surface = terrain::surface_at(v, [x, z]);
            let blocked = manual.contains(&[x, z])
                || surface.is_none_or(|s| {
                    let y = s.ground();
                    let at = [x, y, z];
                    !v.in_view(split(at).0)
                        || guard.contains(at)
                        || e.history.protected.is_some_and(|[a, b]| {
                            (a[0]..=b[0]).contains(&x) && (a[2]..=b[2]).contains(&z)
                        })
                        || tools::read(v, at).is_none_or(|b| !terrain::natural_surface(b.id()))
                        || (1..=3).any(|dy| {
                            let level = y.saturating_sub(dy);
                            if level < v.min[1] {
                                return false;
                            }
                            let below = [x, level, z];
                            match tools::read(v, below) {
                                Some(block)
                                    if block.is_air() && crate::project_origin::is_project(v) =>
                                {
                                    false
                                }
                                Some(block) => {
                                    !terrain::natural_surface(block.id())
                                        && block.id() != "minecraft:bedrock"
                                }
                                None => true,
                            }
                        })
                        || (1..=2)
                            .any(|dy| tools::known(v, [x, y.saturating_add(dy), z]) != Some(0))
                });
            Column {
                surface,
                protected: blocked,
            }
        },
        || false,
    )?;
    Ok((facts, mask))
}
