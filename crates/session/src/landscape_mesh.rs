//! Full-resolution planning snapshot. No project, history or write permissions.
use crate::{block_eligibility::default_material, voxels};
use owf_formats::Volume;
use owf_world::{landscape::LandscapeColumn, materials::Detail, terrain::Surface};

const SIDE: usize = 128;
const ORIGIN: i32 = -64;
const MAX_BLOCKS: usize = 2_097_152;
const CANCELLED: &str = "已取消世界规划三维预览";
const CARDINAL: [(isize, isize); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
// Moss carpets use the partial-block path in voxels::render_cached.
const MAX_CARPETS: usize = 12_000;
const TOO_MANY_CARPETS: &str = "苔藓地毯超过 12,000 格，请降低装饰密度或缩小范围";

fn at(i: usize, y: i32) -> [i32; 3] {
    [ORIGIN + (i % SIDE) as i32, y, ORIGIN + (i / SIDE) as i32]
}

fn neighbour(i: usize, dx: isize, dz: isize) -> Option<usize> {
    let x = (i % SIDE).checked_add_signed(dx)?;
    let z = (i / SIDE).checked_add_signed(dz)?;
    (x < SIDE && z < SIDE).then_some(x + z * SIDE)
}

fn trunk_top(i: usize, ground: i32) -> Option<i32> {
    let [x, _, z] = at(i, ground);
    tree_top([x, z], ground)
}

pub(crate) fn tree_top([x, z]: [i32; 2], ground: i32) -> Option<i32> {
    ground.checked_add(3 + ((x ^ z) & 1))
}

fn supported(c: LandscapeColumn, detail: Detail) -> bool {
    !c.protected
        && !c.reserved
        && !c.road
        && !c.leak
        && !c.tree
        && c.step.is_some()
        && c.surface.is_some_and(|s| s.water().is_none())
        && c.material.is_some_and(|id| detail.supports(id))
}

// Reserve the potential crown at the same heights as canopy(), including a
// corner clipped by neighbouring terrain. No new attachment may displace a leaf.
fn under_branch(columns: &[LandscapeColumn], i: usize, y: i32) -> bool {
    for dz in -1..=1 {
        for dx in -1..=1 {
            let Some(root) = neighbour(i, dx, dz) else {
                continue;
            };
            let tree = columns[root];
            if !tree.tree || (tree.forest && !columns[i].forest) {
                continue;
            }
            if let Some(top) = tree.surface.and_then(|s| trunk_top(root, s.ground()))
                && (y == top - 1 || ((dx == 0 || dz == 0) && y == top))
            {
                return true;
            }
        }
    }
    false
}

pub(super) fn resolve_details(
    columns: &mut [LandscapeColumn],
    mut cancelled: impl FnMut() -> bool,
) -> Result<(usize, usize), &'static str> {
    if columns.len() != SIDE * SIDE {
        return Err("地表装饰需要 128×128 个地表列");
    }
    let (mut plants, mut decorations) = (0, 0);
    for i in 0..columns.len() {
        if i % SIDE == 0 && cancelled() {
            return Err(CANCELLED);
        }
        let c = columns[i];
        let Some(detail) = c.detail else { continue };
        if !supported(c, detail)
            || c.surface
                .and_then(|s| s.ground().checked_add(1))
                .is_none_or(|y| under_branch(columns, i, y))
        {
            columns[i].detail = None;
            continue;
        }
        match detail {
            Detail::Plant => plants += 1,
            Detail::Decoration => decorations += 1,
        }
        if decorations > MAX_CARPETS {
            return Err(TOO_MANY_CARPETS);
        }
    }
    Ok((plants, decorations))
}

fn material(world: &mut Volume, id: &str) -> Result<u16, &'static str> {
    world.register(java_material(id)?)
}

pub(crate) fn java_material(id: &str) -> Result<owf_world::block::BlockState, &'static str> {
    let mut state = default_material("java", id)
        .ok_or("规划材质未注册")?
        .state()?;
    if id == "minecraft:oak_leaves" {
        // Same persistent Java canopy as the Riverbend generator.
        for (key, value) in [("persistent", "true"), ("distance", "1")] {
            state.set_property(key, value).map_err(|_| "树叶属性无效")?;
        }
    }
    Ok(state)
}

/// Trunks are already complete. Each side branch touches the log directly.
/// A clipped corner must still reach a branch on the same level.
fn canopy(
    world: &mut Volume,
    columns: &[LandscapeColumn],
    root: usize,
    top: i32,
    leaves: u16,
) -> Result<(), &'static str> {
    world.put(at(root, top + 1), leaves)?;
    branches(top, |dx, dz, y| {
        let Some(j) = neighbour(root, dx, dz) else {
            return Ok(false);
        };
        let p = at(j, y);
        let c = columns[j];
        if c.reserved
            || c.protected
            || c.road
            || c.surface.and_then(Surface::water).is_some()
            || (columns[root].forest && !c.forest)
        {
            return Ok(false);
        }
        if let Some(id) = world.grid.get(p) {
            return Ok(*id == leaves);
        }
        world.put(p, leaves)?;
        Ok(true)
    })
}

pub(crate) fn branches(
    top: i32,
    mut put: impl FnMut(isize, isize, i32) -> Result<bool, &'static str>,
) -> Result<(), &'static str> {
    for y in [top - 1, top] {
        for (dx, dz) in CARDINAL {
            if put(dx, dz, y)? && y == top - 1 {
                // Two lower corners share this arm. Overlapping trees may
                // share leaves, never replace an occupied trunk or hillside.
                for sign in [-1, 1] {
                    put(dx + sign * dz, dz + sign * dx, y)?;
                }
            }
        }
    }
    Ok(())
}

/// Generate a closed, solid landform down to two blocks below the lowest bed.
/// This is the same transient snapshot consumed by the preview and copy paths.
pub(crate) fn volume(
    columns: &[LandscapeColumn],
    mut cancelled: impl FnMut() -> bool,
) -> Result<Volume, &'static str> {
    if columns.len() != SIDE * SIDE {
        return Err("三维预览需要 128×128 个地表列");
    }
    if cancelled() {
        return Err(CANCELLED);
    }
    let surfaces = columns
        .iter()
        .map(|c| c.surface.ok_or("三维预览存在未知地表列"))
        .collect::<Result<Vec<_>, _>>()?;
    let bottom = surfaces
        .iter()
        .map(|s| s.ground())
        .min()
        .and_then(|y| y.checked_sub(2))
        .ok_or("规划底面高度越界")?;
    let mut blocks = 0;
    let mut carpets = 0;
    let mut attachments = Vec::new();
    for (i, (&c, &s)) in columns.iter().zip(&surfaces).enumerate() {
        // Four logs and at most twelve side leaves plus one cap per tree.
        let height = s.water().unwrap_or(s.ground()).abs_diff(bottom);
        if height >= 512 || (c.tree && s.ground().checked_add(5).is_none()) {
            return Err("规划高度超出预览范围");
        }
        blocks += height as usize + 1 + if c.tree { 17 } else { 0 };
        if let Some(detail) = c.detail {
            if !supported(c, detail) {
                return Err("植物或装饰缺少有效支撑或占用受限列");
            }
            let y = s.ground().checked_add(1).ok_or("地表装饰高度越界")?;
            let id = match detail {
                Detail::Plant => "minecraft:fern",
                Detail::Decoration => {
                    carpets += 1;
                    if carpets > MAX_CARPETS {
                        return Err(TOO_MANY_CARPETS);
                    }
                    "minecraft:moss_carpet"
                }
            };
            attachments.push((at(i, y), id));
            blocks += 1;
        }
        if blocks > MAX_BLOCKS {
            return Err("规划方块超过 2,097,152 格，请降低山体高度或水深");
        }
    }
    let mut world = Volume::new("demo");
    let stone = material(&mut world, "minecraft:stone")?;
    let dirt = material(&mut world, "minecraft:dirt")?;
    let grass = material(&mut world, "minecraft:grass_block")?;
    let sand = material(&mut world, "minecraft:sand")?;
    let snow = material(&mut world, "minecraft:snow_block")?;
    let water = material(&mut world, "minecraft:water")?;
    let log = material(&mut world, "minecraft:oak_log")?;
    let leaves = material(&mut world, "minecraft:oak_leaves")?;
    let mut overrides = std::collections::BTreeMap::new();
    let mut trunks = Vec::new();
    for (i, &s) in surfaces.iter().enumerate() {
        if i % 32 == 0 && cancelled() {
            return Err(CANCELLED);
        }
        let ground = s.ground();
        let neighbours = CARDINAL
            .into_iter()
            .filter_map(|(dx, dz)| neighbour(i, dx, dz))
            .map(|j| surfaces[j]);
        let step = neighbours
            .clone()
            .map(|other| other.ground().abs_diff(ground))
            .max()
            .unwrap_or(0);
        let shore = neighbours
            .filter_map(Surface::water)
            .any(|level| level.abs_diff(ground) <= 1);
        let top = if s.water().is_some() || shore {
            sand
        } else if ground >= 96 {
            snow
        } else if step > 2 {
            stone
        } else {
            grass
        };
        for y in bottom..ground - 1 {
            world.put(at(i, y), stone)?;
        }
        world.put(at(i, ground - 1), if top == grass { dirt } else { stone })?;
        let c = columns[i];
        // Surface paint never changes the substrate, water or tree decisions.
        let painted = if let Some(id) = c.material
            && !c.protected
            && s.water().is_none()
            && !c.leak
        {
            if !owf_world::materials::MATERIALS.contains(&id) {
                return Err("规划地表材质不在允许的方块池内");
            }
            match overrides.entry(id) {
                std::collections::btree_map::Entry::Occupied(e) => *e.get(),
                std::collections::btree_map::Entry::Vacant(e) => {
                    *e.insert(material(&mut world, id)?)
                }
            }
        } else {
            top
        };
        world.put(at(i, ground), painted)?;
        if let Some(level) = s.water() {
            for y in ground + 1..=level {
                world.put(at(i, y), water)?;
            }
        } else if c.tree && !c.reserved && !c.protected && !c.road && step <= 1 {
            let trunk = trunk_top(i, ground).ok_or("树干高度越界")?;
            for y in ground + 1..=trunk {
                world.put(at(i, y), log)?;
            }
            trunks.push((i, trunk));
        }
    }
    for (root, top) in trunks {
        if cancelled() {
            return Err(CANCELLED);
        }
        canopy(&mut world, columns, root, top, leaves)?;
    }
    for (i, (p, id)) in attachments.into_iter().enumerate() {
        if i % SIDE == 0 && cancelled() {
            return Err(CANCELLED);
        }
        if world.grid.get(p).is_some() {
            return Err("植物或装饰与树冠、树干或地形冲突");
        }
        let block = match overrides.entry(id) {
            std::collections::btree_map::Entry::Occupied(e) => *e.get(),
            std::collections::btree_map::Entry::Vacant(e) => *e.insert(material(&mut world, id)?),
        };
        world.put(p, block)?;
    }
    if cancelled() {
        return Err(CANCELLED);
    }
    Ok(world)
}

pub fn preview(
    columns: &[LandscapeColumn],
    mut cancelled: impl FnMut() -> bool,
) -> Result<voxels::Preview, &'static str> {
    let world = volume(columns, &mut cancelled)?;
    let result = voxels::render_cached(world, i32::MIN, i32::MAX, &[], &Default::default(), false)?;
    if cancelled() {
        return Err(CANCELLED);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_world::{
        block::PropertyValue,
        landscape::{LandscapeKind::*, LandscapeLayer, LandscapeSample, evaluate},
        terrain::river_valley,
    };

    fn flat() -> Vec<LandscapeColumn> {
        vec![
            LandscapeColumn {
                surface: Some(Surface::new(64, None).unwrap()),
                ..Default::default()
            };
            SIDE * SIDE
        ]
    }

    #[test]
    fn attachments_respect_unknown_restricted_cells_and_crowns_on_the_next_page() {
        let mut columns = flat();
        for c in &mut columns[..10] {
            c.material = Some("minecraft:dirt");
            c.step = Some(0);
            c.detail = Some(Detail::Plant);
        }
        columns[0].protected = true;
        columns[1].reserved = true;
        columns[2].road = true;
        columns[3].leak = true;
        columns[4].surface = Some(Surface::new(64, Some(65)).unwrap());
        columns[5].step = None;
        columns[6].material = None;
        columns[7].material = Some("minecraft:stone");
        columns[8].tree = true;
        let root = 63 * SIDE + 63;
        columns[root].tree = true;
        columns[root + 1] = LandscapeColumn {
            step: Some(1),
            surface: Some(Surface::new(65, None).unwrap()),
            material: Some("minecraft:stone"),
            detail: Some(Detail::Decoration),
            ..Default::default()
        };
        assert_eq!(resolve_details(&mut columns, || true), Err(CANCELLED));
        assert_eq!(resolve_details(&mut columns, || false), Ok((1, 0)));
        assert!(columns[..9].iter().all(|c| c.detail.is_none()));
        assert_eq!(columns[9].detail, Some(Detail::Plant));
        assert_eq!(columns[root + 1].detail, None);
        let world = volume(&columns, || false).unwrap();
        let name = |p| {
            world
                .grid
                .get(p)
                .map(|&id| world.states[id as usize].name())
        };
        assert_eq!(name(at(9, 65)), Some("fern"));
        assert_eq!(name(at(root + 1, 66)), Some("oak_leaves"));
        columns[root + 1].detail = Some(Detail::Decoration);
        assert!(volume(&columns, || false).is_err_and(|e| e.contains("树冠")));
    }

    #[test]
    fn solid_cliffs_water_and_connected_canopy_respect_the_actual_plan() {
        let mut columns = flat();
        let centre = 64 * SIDE + 64;
        columns[centre].tree = true;
        columns[centre - 1].protected = true;
        columns[centre - SIDE].reserved = true;
        columns[0].tree = true;
        columns[2].surface = Some(Surface::new(61, Some(64)).unwrap());
        columns[2].tree = true;
        columns[4].surface = Some(Surface::new(96, None).unwrap());
        columns[6].surface = Some(Surface::new(84, None).unwrap());
        let v = volume(&columns, || false).unwrap();
        let block = |p| v.grid.get(p).map(|&id| v.states[id as usize].name());
        assert_eq!(v.min, [-64, 59, -64]);
        assert_eq!(v.max, [63, 96, 63]);
        assert_eq!(block(at(4, 96)), Some("snow_block"));
        assert_eq!(block(at(6, 84)), Some("stone"));
        assert_eq!(block(at(2, 61)), Some("sand"));
        assert_eq!(block(at(3, 64)), Some("sand"));
        for y in 62..=64 {
            assert_eq!(block(at(2, y)), Some("water"));
        }
        assert_eq!(block(at(2, 65)), None);
        for (i, c) in columns.iter().enumerate() {
            let s = c.surface.unwrap();
            for y in v.min[1]..=s.water().unwrap_or(s.ground()) {
                assert!(block(at(i, y)).is_some());
            }
        }
        assert_eq!(block([0, 63, 0]), Some("dirt"));
        assert_eq!(block([0, 64, 0]), Some("grass_block"));
        for y in 65..=67 {
            assert_eq!(block([0, y, 0]), Some("oak_log"));
        }
        assert_eq!(block([0, 68, 0]), Some("oak_leaves"));
        assert_eq!(block([1, 66, 1]), Some("oak_leaves"));
        for y in 65..=68 {
            // North and west are excluded. The isolated NW diagonal cannot float.
            for [x, z] in [[-1, 0], [0, -1], [-1, -1]] {
                assert_eq!(block([x, y, z]), None);
            }
        }
        for state in &v.states {
            assert!(
                state
                    .properties()
                    .values()
                    .all(|v| matches!(v, PropertyValue::String(_)))
            );
        }
    }

    #[test]
    fn full_valley_renders_in_budget_as_a_read_only_snapshot() {
        let layers = [
            Mountain { height: 36 },
            Lake {
                level: 65,
                depth: 8,
            },
            Forest { density: 100 },
            Reserve,
        ]
        .map(|kind| LandscapeLayer { kind, seed: 1898 });
        let columns = evaluate(
            [ORIGIN; 2],
            [SIDE; 2],
            &layers,
            |p| Ok((Some(river_valley(1898, p)), false)),
            |i, [x, z]| LandscapeSample {
                inside: match i {
                    0 => z < -32,
                    1 => x * x + z * z < 18 * 18,
                    2 => true,
                    _ => z > 40 && x > 24,
                },
                weight: 1.0,
                distance: 8.0,
            },
            || false,
        )
        .unwrap();
        let result = preview(&columns, || false).unwrap();
        assert!(result.edit.is_none());
        let snapshot = serde_json::to_value(result).unwrap();
        assert_eq!(snapshot["source"], "demo");
        let pages = snapshot["pages"].as_array().unwrap();
        let faces: usize = pages
            .iter()
            .map(|p| p["quads"].as_array().unwrap().len())
            .sum();
        assert!((64..=640).contains(&pages.len()));
        assert!((1..=120_000).contains(&faces));
        for (id, layer) in [
            ("minecraft:water", "blend"),
            ("minecraft:oak_leaves", "cutout"),
        ] {
            assert!(
                snapshot["palette"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["id"] == id
                        && m["layer"] == layer
                        && m["count"].as_u64().unwrap() > 0)
            );
        }
    }

    #[test]
    fn invalid_input_or_cancellation_never_returns_a_partial_volume() {
        let mut c = flat();
        assert!(preview(&c[1..], || false).is_err());
        assert_eq!(preview(&c, || true).err(), Some(CANCELLED));
        let mut checks = 0;
        assert_eq!(
            volume(&c, || {
                checks += 1;
                checks > 5
            })
            .err(),
            Some(CANCELLED)
        );
        c[0].surface = None;
        assert!(volume(&c, || false).is_err());
        for y in [i32::MIN, i32::MAX, -100] {
            c[0].surface = Some(Surface::new(y, None).unwrap());
            assert!(volume(&c, || false).is_err());
        }
    }
}
