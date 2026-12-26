//! Road profiles use ordinary revision-bound patch history. The WebView sends
//! style layers and control points only, never an approved write list.
use super::*;
use owf_world::roads::{Alignment, End, Field, FitError, Section, Source, Strip, Transition};
type Point = [i32; 3];
type Layers = BTreeMap<String, BTreeMap<String, String>>;
type Resolved = BTreeMap<String, [String; 2]>;
const ROLES: [&str; 7] = [
    "road_surface",
    "sidewalk",
    "curb",
    "lane_marking",
    "lamp",
    "parapet",
    "roadbed",
];
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub(super) center: Point,
    pub(super) half_span: u16,
    outer: [u16; 3],
    opening: u16,
    approaches: [u16; 2],
    drift: [i32; 2],
    rise: [i32; 2],
    #[serde(default)]
    follow: bool,
    mirrored: bool,
    pub(super) layers: Layers,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) join: Option<crossing::Join>,
    #[serde(default)]
    pub(super) build: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub(super) spec: Request,
    pub(super) fields: Resolved,
    pub(super) slices: Vec<[i32; 7]>,
    pub(super) bounds: [Point; 2],
    pub(super) changed: usize,
    pub(super) pages: usize,
    pub(super) preserved: usize,
    deck_pages: usize,
    deck_cells: usize,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Event {
    pub(super) report: Report,
    pub(super) road_patch: Patch,
}
impl Event {
    pub(super) fn size(&self) -> Result<usize> {
        let n = self.road_patch.size()?;
        if self.report.changed != n
            || self.report.slices.is_empty()
            || self.report.slices.len() > 2048
            || self.report.spec.resolve()? != self.report.fields
        {
            return Err("道路历史记录不完整");
        }
        let spec = &self.report.spec;
        spec.validate()?;
        let wanted = 1
            + usize::from(spec.half_span) * 2
            + spec
                .approaches
                .iter()
                .copied()
                .map(usize::from)
                .sum::<usize>();
        let deck_length = usize::from(spec.half_span) * 2 + 1;
        if self.report.slices.len() != wanted
            || self.report.slices.iter().filter(|s| s[3] == 0).count() != deck_length
            || self
                .report
                .slices
                .windows(2)
                .any(|w| w[0][2].checked_add(1) != Some(w[1][2]))
            || self
                .report
                .slices
                .iter()
                .any(|s| s[4..].iter().any(|w| !(1..=63).contains(w)))
        {
            return Err("道路断面记录与控制点不一致");
        }
        Ok(n)
    }
    pub(super) fn apply(&self, world: &mut Volume) -> Result<Effect> {
        self.road_patch.apply(world)
    }
}
pub(super) fn report(history: &History, pending: Option<&Step>) -> Option<Report> {
    pending
        .into_iter()
        .chain(history.steps[..history.cursor].iter().rev())
        .find_map(|s| match s {
            Step::Road(e) => Some(e.report.clone()),
            Step::District(e) => e.road.clone(),
            _ => None,
        })
}
impl Request {
    fn resolve(&self) -> Result<Resolved> {
        let mut out = BTreeMap::new();
        if self.layers.len() > 7
            || self.layers.iter().any(|(k, v)| {
                !matches!(
                    k.as_str(),
                    "locked" | "instance" | "road" | "district" | "world" | "variant" | "master"
                ) || v
                    .iter()
                    .any(|(r, v)| !ROLES.contains(&r.as_str()) || v.len() > 96)
            })
        {
            return Err("道路风格层或用途无效");
        }
        for role in ROLES {
            let get = |level: &str| {
                self.layers
                    .get(level)
                    .and_then(|l| l.get(role))
                    .map(String::as_str)
            };
            let f = Field {
                locked: get("locked"),
                instance: get("instance"),
                road: get("road"),
                district: get("district"),
                world: get("world"),
                variant: get("variant"),
                master: get("master").unwrap_or(""),
            };
            let (source, value) = f.resolve();
            if value.is_empty() || (*value == "none" && matches!(role, "road_surface" | "sidewalk"))
            {
                return Err("缺少道路材料，路面与人行道不能为空");
            }
            let name = match source {
                Source::Lock => "locked",
                Source::Instance => "instance",
                Source::Road => "road",
                Source::District => "district",
                Source::World => "world",
                Source::Variant => "variant",
                Source::Master => "master",
            };
            out.insert(role.into(), [name.to_owned(), value.to_string()]);
        }
        Ok(out)
    }
    fn validate(&self) -> Result<()> {
        if let Some(link) = &self.join
            && (link.south.len() > ROLES.len()
                || link
                    .south
                    .iter()
                    .any(|(k, v)| !ROLES.contains(&k.as_str()) || v.len() > 96))
        {
            return Err("南端道路参数无效");
        }
        if self.half_span == 0
            || self.half_span > 512
            || self.approaches.iter().any(|&a| a > 500)
            || self.outer.iter().any(|&w| w == 0 || w > 63)
        {
            return Err("桥跨、引道或人行道宽度超出范围");
        }
        Ok(())
    }
    pub(super) fn geometry(&self, world: &Volume) -> Result<Vec<owf_world::roads::Slice>> {
        self.validate()?;
        let [left, carriageway, right] = self.outer;
        let mut outer = Section {
            left,
            carriageway,
            right,
        };
        let (mut lengths, mut drift, mut rise) = (self.approaches, self.drift, self.rise);
        if self.mirrored {
            outer = outer.mirrored();
            lengths.reverse();
            drift.reverse();
            rise.reverse();
            for v in &mut drift {
                *v = v.checked_neg().ok_or("引道偏移超限")?;
            }
        }
        let fit =
            Transition::fit(outer, self.opening.into(), 7, 8, lengths).map_err(|e| match e {
                FitError::HalfBlockShift => "桥洞宽度会偏移半格，请保持中心线并使用同奇偶宽度",
                FitError::ShortApproach {
                    end: End::North, ..
                } => "北引道长度不足，无法对称收窄",
                FitError::ShortApproach {
                    end: End::South, ..
                } => "南引道长度不足，无法对称收窄",
                FitError::InsufficientWidth { .. } => "桥洞不足以同时容纳两侧人行道与七格车道",
                _ => "道路横断面无效",
            })?;
        let [x, y, z] = self.center;
        let mut a = Alignment {
            sockets: [self.center; 2],
            ends: [self.center; 2],
        };
        for (i, dir) in [-1, 1].into_iter().enumerate() {
            let edge = z
                .checked_add(dir * i32::from(self.half_span))
                .ok_or("桥面坐标溢出")?;
            let ez = edge
                .checked_add(dir * i32::from(lengths[i]))
                .ok_or("引道坐标溢出")?;
            let ex = x.checked_add(drift[i]).ok_or("引道坐标溢出")?;
            let ey = if self.follow {
                let surface = terrain::surface_at(world, [ex, ez]).ok_or("引道端点地面未知")?;
                if surface.water().is_some() {
                    return Err("引道落点被水覆盖");
                }
                surface.ground()
            } else {
                y.checked_add(rise[i]).ok_or("引道标高溢出")?
            };
            a.sockets[i] = [x, y, edge];
            a.ends[i] = [ex, ey, ez];
        }
        a.sample(fit, MAX_CELLS)
            .map_err(|_| "请检查道路长度、奇数总宽以及引道横移与坡度")
    }
}

pub(super) fn paving(id: &str) -> bool {
    matches!(
        id.strip_prefix("minecraft:"),
        Some(
            "stone"
                | "stone_bricks"
                | "stonebrick"
                | "cobblestone"
                | "gravel"
                | "grass"
                | "grass_block"
                | "dirt"
                | "dirt_path"
                | "smooth_stone"
                | "smooth_sandstone"
                | "polished_andesite"
                | "andesite"
                | "gray_concrete"
                | "light_gray_concrete"
                | "white_concrete"
                | "polished_diorite"
                | "deepslate_bricks"
                | "exposed_cut_copper"
                | "copper_block"
                | "deepslate"
                | "gold_block"
                | "concrete"
        )
    )
}
pub(super) fn lamp(id: &str) -> bool {
    matches!(
        id,
        "minecraft:sea_lantern"
            | "minecraft:sealantern"
            | "minecraft:lantern"
            | "minecraft:soul_lantern"
    )
}
fn material(v: &str, is_lamp: bool) -> Result<BlockState> {
    let name = v.strip_suffix("[hanging=false]").unwrap_or(v);
    if if is_lamp { !lamp(name) } else { !paving(v) } {
        return Err("道路材料不在安全铺装或灯具清单中");
    }
    if v != name {
        BlockState::with_properties(name, [("hanging", PropertyValue::String("false".into()))])
    } else {
        BlockState::new(name)
    }
    .map_err(|_| "道路方块状态无效")
}
impl Editor {
    pub(super) fn plan_road(&mut self, spec: Request) -> Result<Event> {
        let rows = spec.geometry(&self.current)?;
        let fields = spec.resolve()?;
        if spec.join.is_some() {
            self.inspect_span(&spec, &rows).map_err(|e| {
                self.instance_conflict = e.at;
                e.message
            })?;
        }
        let bedrock = self.current.source == "bedrock";
        let ver = if bedrock {
            asset::target_bedrock_version(&self.source)
        } else {
            None
        };
        let materials = |fields: &Resolved| -> Result<_> {
            let mut palette = BTreeMap::new();
            for role in ["road_surface", "sidewalk", "lane_marking", "lamp"] {
                let v = &fields[role][1];
                if v == "none" {
                    continue;
                }
                let state = material(v, role == "lamp")?;
                let pair = if bedrock {
                    let mapped = bridge::java_to_bedrock(&state, ver)
                        .map_err(|_| "道路材料缺少可靠的基岩映射")?;
                    (
                        mapped
                            .entry
                            .to_world_block_state()
                            .ok_or("无法显示道路材料")?,
                        Some(mapped.entry),
                    )
                } else {
                    (state, None)
                };
                palette.insert(role, pair);
            }
            Ok(palette)
        };
        let north = materials(&fields)?;
        let south = if let Some(join) = &spec.join {
            let mut other = spec.clone();
            other.layers.insert("road".into(), join.south.clone());
            Some(materials(&other.resolve()?)?)
        } else {
            None
        };
        let tagged = linked::road_parts(&self.history);
        let mut manual = BTreeSet::new();
        for (s, e) in self.history.steps[..self.history.cursor]
            .iter()
            .zip(&self.effects)
        {
            if !e.is_terrain && !matches!(s, Step::Road(_) | Step::District(_)) {
                for p in &e.cells {
                    if matches!(s, Step::Linked(_)) && tagged.contains(p) {
                        manual.remove(p);
                    } else {
                        manual.insert(*p);
                    }
                }
            }
        }
        let mut writes = Vec::new();
        let mut pages = PageSet::new();
        let mut deck_pages = PageSet::new();
        let (mut preserved, mut deck_cells) = (0, 0);
        let mut slices = Vec::new();
        let mut bounds = [[i32::MAX; 3], [i32::MIN; 3]];
        for row in rows {
            let s = row.section;
            let [x, y, z] = row.center;
            if y < self.low || y > self.high {
                return Err("道路超出可见高度");
            }
            slices.push([
                x,
                y,
                z,
                row.station,
                s.left.into(),
                s.carriageway.into(),
                s.right.into(),
            ]);
            for column in 0..s.width() {
                let dx = column as i32 - (s.width() / 2) as i32;
                let at = [x + dx, y, z];
                if row.station == 0 {
                    deck_pages.insert(split(at).0);
                    deck_cells += 1;
                }
                let old =
                    tools::read(&self.current, at).ok_or("道路经过未知格或方块实体，未写入")?;
                if old.is_air() && !spec.build {
                    return Err("铺装遇到空气，请核对标高或启用新建路面");
                }
                if manual.contains(&at) {
                    if spec.join.is_some() && old.is_air() {
                        self.instance_conflict = Some(at);
                        return Err("接驳遇到手工留空的格子，请先确认原作");
                    }
                    preserved += 1;
                    continue;
                }
                if !old.is_air() && !paving(old.id()) {
                    return Err("路线上有非路面方块，请调整标高或避开建筑");
                }
                let palette = match (&spec.join, &south) {
                    (Some(join), Some(other)) if join.southern(at, spec.center, spec.half_span) => {
                        other
                    }
                    _ => &north,
                };
                let role = match s.strip(column) {
                    Some(Strip::Road) if dx == 0 && palette.contains_key("lane_marking") => {
                        "lane_marking"
                    }
                    Some(Strip::Road) => "road_surface",
                    _ => "sidewalk",
                };
                let mut emit = |p: Point, role: &str, old: &BlockState| {
                    let (new, raw) = &palette[role];
                    if old != new {
                        pages.insert(split(p).0);
                        for (i, v) in p.into_iter().enumerate() {
                            bounds[0][i] = bounds[0][i].min(v);
                            bounds[1][i] = bounds[1][i].max(v);
                        }
                        writes.push((p, new.clone(), raw.clone()));
                    }
                };
                emit(at, role, &old);
                if (column == 0 || column + 1 == s.width())
                    && let Some(ly) = y.checked_add(1)
                    && ly <= self.high
                {
                    let p = [at[0], ly, z];
                    if let Some(old) = tools::read(&self.current, p)
                        && lamp(old.id())
                    {
                        if manual.contains(&p)
                            || fields["lamp"][0] == "locked"
                            || !palette.contains_key("lamp")
                        {
                            preserved += 1;
                        } else {
                            emit(p, "lamp", &old);
                        }
                    }
                }
                if writes.len() > MAX_CELLS {
                    return Err("道路修改超过 65,536 格");
                }
            }
        }
        if writes.is_empty() {
            return Err("没有需要重铺的格子");
        }
        let report = Report {
            spec,
            fields,
            slices,
            bounds,
            changed: writes.len(),
            pages: pages.len(),
            preserved,
            deck_pages: deck_pages.len(),
            deck_cells,
        };
        Ok(Event {
            report,
            road_patch: Patch::from_bridge(writes, vec![])?,
        })
    }
}
