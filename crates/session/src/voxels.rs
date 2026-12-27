//! Read-only render snapshots. Surface IDs point into this response's palette only.
use owf_formats::Volume;
use owf_geometry::{Kind, Quad, mesh_visible_if};
use owf_world::block::{BlockState, PropertyValue};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(untagged)]
enum Value {
    Bool(bool),
    Int(i32),
    Text(String),
}
#[derive(Serialize)]
struct Material {
    id: String,
    properties: BTreeMap<String, Value>,
    count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    layer: Option<&'static str>,
}
#[derive(Serialize, Clone)]
pub(crate) struct Page {
    at: [i32; 3],
    quads: Vec<Quad>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    parts: Vec<[u16; 4]>,
}
#[derive(Serialize)]
pub struct Preview {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit: Option<crate::editing::Status>,
    #[serde(rename = "skyline", skip_serializing_if = "Option::is_none")]
    skyline: Option<Vec<i32>>,
    version: u8,
    source: &'static str,
    min: [i32; 3],
    max: [i32; 3],
    chunks: usize,
    secondary: usize,
    palette: Vec<Material>,
    pub(crate) pages: Vec<Page>,
}

// A small original inspection target spanning the X/Z page seams.
pub(crate) fn demo() -> Result<Volume, &'static str> {
    let mut v = Volume::new("demo");
    let grass = v.register(BlockState::new("minecraft:grass_block").unwrap())?;
    let dirt = v.register(BlockState::new("minecraft:dirt").unwrap())?;
    let stone = v.register(BlockState::new("minecraft:stone_bricks").unwrap())?;
    let beam = v.register(
        BlockState::new("minecraft:oak_log")
            .unwrap()
            .with_property("axis", "y")
            .unwrap(),
    )?;
    let gold = v.register(BlockState::new("minecraft:gold_block").unwrap())?;
    for x in -6..=6 {
        for z in -4..=4 {
            v.put([x, 62, z], dirt)?;
            v.put(
                [x, 63, z],
                if (-1..=1).contains(&x) { stone } else { grass },
            )?;
        }
    }
    for x in [-3, 3] {
        for y in 64..=69 {
            v.put([x, y, 0], if y == 64 || y == 69 { stone } else { beam })?;
        }
    }
    for x in -4..=4 {
        v.put([x, 70, 0], if x == 0 { gold } else { stone })?;
    }
    for x in -2..=2 {
        v.put([x, 71, 0], stone)?;
    }
    Ok(v)
}

pub fn preview(bytes: &[u8]) -> Result<Preview, &'static str> {
    preview_range(bytes, i32::MIN, i32::MAX)
}

pub fn preview_range(bytes: &[u8], low: i32, high: i32) -> Result<Preview, &'static str> {
    if low > high {
        return Err("起始高度不能大于结束高度");
    }
    let world = if bytes == [0] {
        demo()?
    } else {
        owf_formats::decode(bytes)?
    };
    render_cached(world, low, high, &[], &Default::default(), false)
}

pub(crate) fn render_cached(
    mut world: Volume,
    low: i32,
    high: i32,
    cache: &[Page],
    dirty: &std::collections::BTreeSet<[i32; 3]>,
    allow_empty: bool,
) -> Result<Preview, &'static str> {
    if let Some(center) = world.render_center {
        let exposure = crate::world_browser::exposure::Exposure::edited(&mut world, center)?;
        let surface = low == i32::MIN && high == i32::MAX;
        // A new opening can illuminate a neighbouring page even if none of
        // its voxels were edited. Invalidate only columns within sky reach.
        let mut changed = dirty.clone();
        if surface && !cache.is_empty() && !dirty.is_empty() {
            for &p in &world.pages {
                if dirty
                    .iter()
                    .any(|q| q[0].abs_diff(p[0]) <= 1 && q[2].abs_diff(p[2]) <= 1)
                {
                    changed.insert(p);
                }
            }
        }
        let mut view = render_filtered(
            world,
            low,
            high,
            cache,
            &changed,
            allow_empty,
            |at, face, kind| !surface || exposure.visible(at, face, kind),
        )?;
        view.skyline = Some(exposure.into_columns());
        return Ok(view);
    }
    render_filtered(world, low, high, cache, dirty, allow_empty, |_, _, _| true)
}

pub(crate) fn render_filtered(
    mut world: Volume,
    low: i32,
    high: i32,
    cache: &[Page],
    dirty: &std::collections::BTreeSet<[i32; 3]>,
    allow_empty: bool,
    visible: impl Fn([i32; 3], usize, Kind) -> bool,
) -> Result<Preview, &'static str> {
    if low > high {
        return Err("起始高度不能大于结束高度");
    }
    let old_bounds = (world.min, world.max);
    if low > world.min[1] || high < world.max[1] {
        // Slice the transient render copy before culling to expose cut faces.
        let old = std::mem::take(&mut world.pages);
        world.min = [i32::MAX; 3];
        world.max = [i32::MIN; 3];
        for page in old {
            for slot in 0..4096 {
                let at = owf_world::grid::join(page, slot).ok_or("页坐标无效")?;
                if !(low..=high).contains(&at[1]) {
                    if let Some(id) = world.grid.remove(at).filter(|&id| id != 0) {
                        world.counts[id as usize] -= 1;
                    }
                } else if world.grid.get(at).is_some_and(|id| *id != 0) {
                    for (axis, value) in at.into_iter().enumerate() {
                        world.min[axis] = world.min[axis].min(value);
                        world.max[axis] = world.max[axis].max(value);
                    }
                    world.pages.insert(page);
                }
            }
        }
    }
    if world.pages.is_empty() {
        if !allow_empty || old_bounds.0[0] > old_bounds.1[0] {
            return Err("该范围内没有可显示的方块");
        }
        (world.min, world.max) = old_bounds;
    }
    let kinds = world
        .states
        .iter()
        .map(owf_geometry::kind)
        .collect::<Vec<_>>();
    let mut pages = Vec::new();
    let mut budget: usize = 120_000;
    let mut special = 0;
    for at in world.pages {
        if !dirty.contains(&at)
            && let Ok(i) = cache.binary_search_by_key(&at, |p| p.at)
        {
            let page = &cache[i];
            budget = budget
                .checked_sub(page.quads.len() + page.parts.len())
                .ok_or("可见面过多")?;
            special += page.parts.len();
            pages.push(page.clone());
            continue;
        }
        let mut parts = Vec::new();
        let quads = mesh_visible_if(&world.grid, at, budget, &kinds, &mut parts, &visible)?;
        special += parts.len();
        budget -= quads.len() + parts.len();
        if !quads.is_empty() || !parts.is_empty() {
            pages.push(Page { at, quads, parts });
        }
    }
    if special > 12000 {
        return Err("异形方块超过 12,000 格，请缩小范围");
    }
    let palette = world
        .states
        .iter()
        .zip(world.counts)
        .map(|(state, count)| Material {
            layer: match owf_geometry::kind(state) {
                Kind::Blend => Some("blend"),
                Kind::Cutout => Some("cutout"),
                Kind::Partial if state.name().ends_with("glass_pane") => Some("blend"),
                _ => None,
            },
            id: state.id().to_owned(),
            count,
            properties: state
                .properties()
                .iter()
                .map(|(key, value)| {
                    (
                        key.clone(),
                        match value {
                            PropertyValue::Bool(v) => Value::Bool(*v),
                            PropertyValue::Int(v) => Value::Int(*v),
                            PropertyValue::String(s) => Value::Text(s.clone()),
                        },
                    )
                })
                .collect(),
        })
        .collect();
    Ok(Preview {
        edit: None,
        skyline: None,
        version: 1,
        source: world.source,
        min: world.min,
        max: world.max,
        chunks: world.chunks,
        secondary: world.secondary,
        palette,
        pages,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn demo_matches_shared_geometry_and_slices_reveal_faces() {
        let expected: serde_json::Value =
            serde_json::from_str(include_str!("../../../contracts/voxel.example.json")).unwrap();
        assert_eq!(
            serde_json::to_value(preview(&[0]).unwrap()).unwrap(),
            expected
        );
        let slice = preview_range(&[0], 62, 62).unwrap();
        assert_eq!(slice.palette.iter().map(|s| s.count).sum::<u32>(), 117);
        assert_eq!(
            slice
                .pages
                .iter()
                .flat_map(|p| &p.quads)
                .filter(|q| q[3] == 3)
                .map(|q| q[4] * q[5])
                .sum::<u16>(),
            117
        );
        assert!(preview_range(&[0], 78, 90).is_err());
        assert!(preview_range(&[0], 64, 63).is_err());
    }
    #[test]
    fn invalid_inputs_do_not_fall_back_to_demo() {
        for data in [&[][..], &[10, 0, 0, 9, 1], &[0, 0, 0, 2, 2, 3]] {
            assert!(preview(data).is_err());
        }
    }
}
