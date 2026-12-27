//! A bridge is an explicit street choice. Reuse the city profile's longitudinal
//! frame and Alignment sampler with the active, narrower street cross-section.
use super::*;
use owf_world::roads::{Alignment, Transition};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Span {
    pub(super) water: i32,
    pub(super) deck: i32,
    pub(super) wet_cells: usize,
    pub(super) clearance: u8,
}
pub(super) struct Plan {
    pub center: Vec<Point>,
    pub reserve: BTreeSet<Xz>,
    pub wet: BTreeSet<Xz>,
    pub span: Span,
}

pub(super) fn plan(
    e: &Editor,
    src: &Source,
    facts: &Facts,
    path: &[Xz],
    section: Section,
) -> std::result::Result<Plan, (Point, &'static str)> {
    let &[a, b] = path else {
        return Err(([0, 0, 0], "桥梁只接受两个端点"));
    };
    let delta = [b[0] - a[0], b[1] - a[1]];
    let here = |[x, z]: Xz| {
        [
            x,
            facts
                .get([x, z])
                .and_then(|f| f.surface)
                .map_or(0, |s| s.ground()),
            z,
        ]
    };
    if (delta[0] == 0) == (delta[1] == 0) {
        return Err((here(a), "桥梁两端应沿 X 或 Z 轴排列"));
    }
    let length = delta[0].abs() + delta[1].abs();
    let [dx, dz] = delta.map(i32::signum);
    let col = |station: i32, side: i32| {
        [
            a[0] + dx * station - dz * side,
            a[1] + dz * station + dx * side,
        ]
    };
    let radius = (section.width() / 2) as i32;
    let manual = src
        .manual
        .iter()
        .map(|p| [p[0], p[2]])
        .collect::<BTreeSet<_>>();
    let guard = e.guarded_materials();
    let mut first = None;
    let mut last = 0;
    let mut level = None;
    let mut wet = BTreeSet::new();
    let mut reserve = BTreeSet::new();
    for t in 0..=length {
        let mut wet_count = 0u32;
        for side in -radius..=radius {
            let p @ [x, z] = col(t, side);
            let blocked = |m| (here(p), m);
            reserve.insert(p);
            let surface = facts
                .get(p)
                .and_then(|f| f.surface)
                .ok_or_else(|| blocked("桥梁需要完整的两岸与水面数据"))?;
            let Some(y) = surface.water() else {
                site::admission(facts, p)
                    .map_err(|_| blocked("引道涉及手改、地基、树木、地下通道或未知列"))?;
                continue;
            };
            if level.is_some_and(|h| h != y) {
                return Err(([x, y, z], "桥下水位不一致，请避开堰坝或分段过河"));
            }
            level = Some(y);
            if manual.contains(&p)
                || e.history
                    .protected
                    .is_some_and(|[l, r]| (l[0]..=r[0]).contains(&x) && (l[2]..=r[2]).contains(&z))
            {
                return Err(([x, y, z], "桥下含手改或保护区，未调整原桥位"));
            }
            let top = y.checked_add(5).ok_or_else(|| blocked("桥面高程越界"))?;
            let bed = surface.ground();
            if y.abs_diff(bed) > 128 {
                return Err(([x, y, z], "桥下水体超出 128 格核对范围"));
            }
            for h in bed..=top {
                let at = [x, h, z];
                if guard.contains(at)
                    || !src.ground.in_view(split(at).0)
                    || tools::read(&src.ground, at).is_none_or(|s| {
                        if h == bed {
                            !terrain::natural_surface(s.id()) && s.id() != "minecraft:bedrock"
                        } else if h <= y {
                            !matches!(s.id(), "minecraft:water" | "minecraft:flowing_water")
                        } else {
                            !s.is_air()
                        }
                    })
                {
                    return Err((at, "桥面、桥上或桥下两格净空不完整，请移动桥位"));
                }
            }
            wet.insert(p);
            wet_count += 1;
        }
        if wet_count > 0 {
            if wet_count != section.width() {
                return Err((here(col(t, 0)), "桥位岸线未贯穿全宽，请调整桥位或道路宽度"));
            }
            if first.is_some() && t != last + 1 {
                return Err((here(col(t, 0)), "单次仅支持一道连续河面，请分段布桥"));
            }
            first.get_or_insert(t);
            last = t;
        }
    }
    let first = first.ok_or_else(|| (here(a), "中心线没有跨越水面，请关闭过河桥或移动端点"))?;
    let water = level.ok_or_else(|| (here(a), "缺少水面"))?;
    let deck = water + 3;
    const RUN: i32 = 8;
    if first < RUN || length - last < RUN {
        return Err((
            here(if first < RUN { a } else { b }),
            "两端各需至少八格连续、完整路宽的干地引道",
        ));
    }
    let profile = Transition::fit(
        section,
        section.width(),
        section.carriageway,
        RUN as u16,
        [first as u16, (length - last) as u16],
    )
    .map_err(|_| (here(a), "桥面无法保持道路全宽"))?;
    // The two adjacent dry abutments fix the deck even over one wet row.
    let frame = Alignment {
        sockets: [[0, deck, first - 1], [0, deck, last + 1]],
        ends: [[0, here(a)[1], 0], [0, here(b)[1], length]],
    };
    let rows = frame
        .sample(profile, 8192)
        .map_err(|_| (here(a), "桥面与引道高差过大，无法逐格衔接"))?;
    let mut center = Vec::new();
    for row in rows {
        let [_, grade, t] = row.center;
        let [u, v] = col(t, 0);
        center.push([u, grade, v]);
        for side in -radius..=radius {
            let p @ [x, z] = col(t, side);
            if wet.contains(&p) {
                continue;
            }
            let g = here(p)[1];
            if !(-1..=6).contains(&(grade - g)) {
                return Err((
                    [x, g, z],
                    "引道挖方超过一格或需超过六格填方，请换岸坡较平缓处",
                ));
            }
            for y in g + 1..=grade + 2 {
                let at = [x, y, z];
                if tools::known(&src.ground, at) != Some(0) || guard.contains(at) {
                    return Err((at, "桥头填方或行走净空被占用，未覆盖已有内容"));
                }
            }
        }
    }
    let span = Span {
        water,
        deck,
        clearance: 2,
        wet_cells: wet.len(),
    };
    Ok(Plan {
        center,
        reserve,
        wet,
        span,
    })
}
