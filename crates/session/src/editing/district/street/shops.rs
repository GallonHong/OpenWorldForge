use super::*;
use owf_world::tools::{Mirror, RotationY, transform_block_state};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Ref {
    asset_id: String,
    version: u32,
    digest: String,
    door: Point,
    toward: Xz,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Template {
    source: Ref,
    palette: Vec<String>,
    blocks: Vec<[i32; 4]>,
}
impl Template {
    /// Normalize the saved entrance once. Reject any state whose rotation
    /// would lose data, even if a different placement could hide the loss.
    fn local(&self) -> Result<Vec<(Point, BlockState)>> {
        let r = &self.source;
        if r.asset_id.is_empty()
            || r.asset_id.len() > 128
            || r.version == 0
            || r.digest.is_empty()
            || r.digest.len() > 128
            || !r
                .asset_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            || !r
                .digest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_:-".contains(&b))
            || r.door.iter().any(|v| !(0..=64).contains(v))
            || self.palette.is_empty()
            || self.palette.len() > 512
            || !(1..=2048).contains(&self.blocks.len())
        {
            return Err("商铺版本或内容超过预算");
        }
        let source = [r.toward[0], 0, r.toward[1]];
        let rotation = [
            RotationY::Deg0,
            RotationY::Deg90,
            RotationY::Deg180,
            RotationY::Deg270,
        ]
        .into_iter()
        .find(|rot| rot.apply(source).ok() == Some([0, 0, 1]))
        .ok_or("原店铺入口方向无效")?;
        let palette = self
            .palette
            .iter()
            .map(|s| {
                crate::world_plan::street_state(s)
                    .map_err(|_| "店铺含不支持的方块状态，请检查这个素材版本")
            })
            .collect::<Result<Vec<_>>>()?;
        let mut cells = Cells::new();
        for &[x, y, z, id] in &self.blocks {
            if [x, y, z].iter().any(|v| !(0..=64).contains(v)) {
                return Err("商铺坐标越界");
            }
            let delta = [x - r.door[0], y - r.door[1], z - r.door[2]];
            if delta.iter().any(|n| n.unsigned_abs() > 32) {
                return Err("店铺最远成员超出门槛 32 格");
            }
            let at = rotation.apply(delta).map_err(|_| "店铺旋转越界")?;
            let state = palette.get(id as usize).ok_or("店铺材质索引无效")?;
            let (state, warnings) = transform_block_state(state, rotation, Mirror::None, at);
            if !warnings.is_empty() || cells.insert(at, state).is_some() {
                return Err("商铺状态无法安全旋转或坐标重复");
            }
        }
        if !cells.contains_key(&[0, 0, 0])
            || cells.contains_key(&[0, 1, 0])
            || cells.contains_key(&[0, 2, 0])
        {
            return Err("保存的门槛缺失或门洞受阻");
        }
        Ok(cells.into_iter().collect())
    }
}
pub(super) struct Building {
    source: Option<Ref>,
    kind: Kind,
    group: usize,
    previous: Option<Shop>,
    locked: bool,
    // Existing shops keep their exact orientation; moving them translates
    // all current group members, including later player additions.
    cells: Vec<(Point, BlockState)>,
}
pub(super) fn load(e: &Editor, r: &Request, src: &mut Source) -> Result<Vec<Building>> {
    if let Some(id) = r.id {
        let (_, event) = latest(&e.history, Some(id)).ok_or("街道丢失")?;
        let mut report = event.report.clone();
        super::mark_edits(&e.history, &mut report);
        let old = &report.street.as_ref().ok_or("缺少原建筑")?.shops;
        if !r.templates.is_empty() {
            return Err("改线不能覆盖既有商铺，请另画一条街道");
        }
        if old.iter().map(|s| s.kind).ne(r.shops.iter().copied())
            || r.locked
                .iter()
                .any(|id| !old.iter().any(|s| s.group == *id))
        {
            return Err("改线须完整保留原街道商铺，不得替换或遗漏");
        }
        let groups = groups::summaries(&e.history)?;
        let mut result = vec![];
        for shop in old {
            let cells = &groups
                .iter()
                .find(|g| g.id == shop.group)
                .ok_or("原店铺已被移除，请另建街道")?
                .cells;
            if cells.len() > 2048 || !cells.contains(&shop.door) {
                return Err("原店铺门槛已改变或成员超限，不能安全搬迁");
            }
            let locked = r.locked.contains(&shop.group);
            let mut data = vec![];
            for &p in cells {
                if !src.ground.in_view(split(p).0) {
                    return Err("请先加载整栋店铺");
                }
                let state =
                    tools::read(&e.current, p).ok_or("原店铺有不可无损迁移的实体，请锁定位置")?;
                let local = std::array::from_fn(|i| p[i].saturating_sub(shop.door[i]));
                if local.into_iter().any(|n| n.unsigned_abs() > 32) {
                    return Err("组内附属物超出店铺搬迁范围");
                }
                data.push((local, state));
                if locked {
                    src.manual.insert(p);
                } else {
                    src.manual.remove(&p);
                    write_cell(&mut src.ground, p, 0)?;
                    src.touched.insert(p);
                }
            }
            result.push(Building {
                source: shop.source.clone(),
                kind: shop.kind,
                group: shop.group,
                previous: Some(shop.clone()),
                locked,
                cells: data,
            });
        }
        Ok(result)
    } else {
        if !r.templates.is_empty() && r.templates.len() != r.shops.len() {
            return Err("商铺与请求的独立版本数量不一致");
        }
        if !r.locked.is_empty() {
            return Err("新街道没有可锁定的既有店铺");
        }
        if !r.shops.is_empty() && matches!(e.current.source, "bedrock" | "project_bedrock") {
            return Err("当前商铺模板仅适用于 Java，请选择仅铺路");
        }
        r.shops
            .iter()
            .enumerate()
            .map(|(i, &kind)| {
                let index = match kind {
                    Kind::Tavern | Kind::Bakery => 1,
                    Kind::FishMarket => 0,
                    Kind::Lookout => 2,
                };
                let template = r.templates.get(i).and_then(|v| v.as_ref());
                Ok(Building {
                    source: template.map(|t| t.source.clone()),
                    kind,
                    group: group_id(src.id, i),
                    previous: None,
                    locked: false,
                    cells: if let Some(t) = template {
                        t.local()?
                    } else {
                        let mut cells = crate::world_plan::street_template(index)?;
                        if kind == Kind::Bakery {
                            // The same hand-authored shop shell, with light
                            // plaster, bread-coloured roof and a clear shopfront.
                            for (p, state) in &mut cells {
                                let id = match state.name() {
                                    "bricks" => "minecraft:orange_terracotta",
                                    "spruce_planks" => "minecraft:birch_planks",
                                    "yellow_stained_glass" => "minecraft:light_blue_stained_glass",
                                    "yellow_terracotta" => "minecraft:white_wool",
                                    "dark_oak_planks" if p[1] == 3 => "minecraft:oak_planks",
                                    _ => continue,
                                };
                                *state = crate::world_plan::street_state(id)
                                    .map_err(|_| "面包店材料未注册")?;
                            }
                        }
                        cells
                    },
                })
            })
            .collect()
    }
}
fn turn([x, y, z]: Point, [tx, tz]: Xz) -> Point {
    [x * tz + z * tx, y, z * tz - x * tx]
}
fn add(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] + b[i])
}
fn floor(f: &Facts, q: Xz) -> Option<i32> {
    site::admission(f, q).ok().map(|s| s.ground())
}

type Layout = (Vec<Shop>, Vec<Vec<Point>>);

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Access {
    group: usize,
    at: Point,
    rise: i32,
    pub(super) stair: bool,
    note: String,
}

/// Inspect the final road grade, including any shoulder cut. Never raise
/// a through lane, replace a lamp, or fill an unobserved doorway.
pub(super) fn entrances(
    stores: &[Shop],
    generated: &mut Cells,
    center: &BTreeSet<Xz>,
    facts: &Facts,
    ground: &Volume,
    requested: bool,
    terrain_change: Option<&[Point]>,
) -> Result<Vec<Access>> {
    let mut result = vec![];
    for shop in stores {
        let [x, y, z] = shop.door;
        let [dx, dz] = shop.toward;
        let [u, v] = [x + dx, z + dz];
        let g = floor(facts, [u, v]).ok_or("店铺门口缺少完整的落脚点")?;
        let rise = y - g;
        if !(-1..=1).contains(&rise) {
            return Err("门槛高差超过一格，无法安全接路");
        }
        let at = [u, g + 1, v];
        let involved = terrain_change.is_some_and(|writes| {
            shop.previous != Some(shop.door)
                || writes
                    .iter()
                    .any(|&[a, _, b]| a.abs_diff(u) + b.abs_diff(v) <= 2)
        });
        if !requested && !involved {
            continue;
        }
        let clear = |p: Point| {
            generated
                .get(&p)
                .map_or_else(|| tools::known(ground, p) == Some(0), BlockState::is_air)
        };
        if !(1..=2).all(|dy| clear([u, g + dy, v]) && clear([x, y + dy, z])) {
            return Err("路肩或店铺门洞没有两格通行净空，未修改");
        }
        let back = [u + dx, v + dz];
        let mut stair = false;
        let note = if rise == 0 {
            "门前平接"
        } else if rise < 0 {
            "门前下行一格，保留原门槛"
        } else if center.contains(&[u, v]) {
            "门前为主路，保留净宽"
        } else if generated
            .get(&[u, g, v])
            .is_none_or(|b| b.is_air() || b.id() == "minecraft:sea_lantern")
        {
            "保留原有路面或地灯"
        } else if !clear([u, g + 3, v])
            || floor(facts, back) != Some(g)
            || !(1..=2).all(|dy| clear([back[0], g + dy, back[1]]))
        {
            "没有足够净空或平直落脚点，保留一格高差"
        } else {
            let state = terrain::uphill_stair(ground, [-dx, -dz])?.state()?;
            generated.insert(at, state);
            stair = true;
            "补一格石砖踏步"
        };
        result.push(Access {
            group: shop.group,
            at,
            rise,
            stair,
            note: note.into(),
        });
    }
    Ok(result)
}

pub(super) fn connect_locked(
    stores: &[Shop],
    generated: &mut Cells,
    path: &[Point],
    facts: &Facts,
    district: corridors::District<'_>,
    ground: &Volume,
    preset: Preset,
) -> Result<usize> {
    let mut connectors = 0;
    let mut walk = facts.clone();
    for (p, block) in generated.iter() {
        if block.is_air() {
            continue;
        }
        if let Some(f) = walk.get([p[0], p[2]])
            && f.surface.is_some_and(|s| s.ground() < p[1])
        {
            let at = f.at;
            let width = (walk.valid_range.max[0] - walk.valid_range.min[0] + 1) as usize;
            let index = (at[0] - walk.valid_range.min[0]) as usize
                + (at[1] - walk.valid_range.min[1]) as usize * width;
            walk.cells[index].protected = true;
        }
    }
    for shop in stores.iter().filter(|s| s.locked) {
        let [x, y, z] = shop.door;
        let [dx, dz] = shop.toward;
        let start = [x + dx, z + dz];
        if floor(&walk, start).is_none_or(|g| g.abs_diff(y) > 1) {
            return Err("锁定店铺的门前地面受阻，无法保持入口，请调整街道");
        }
        let next = path
            .iter()
            .min_by_key(|p| p[0].abs_diff(start[0]) + p[2].abs_diff(start[1]))
            .ok_or("缺少路口")?;
        if [next[0], next[2]] == start {
            continue;
        }
        let route = corridors::connect(
            &walk,
            &[district],
            [start, [next[0], next[2]]],
            Section {
                left: 0,
                carriageway: 1,
                right: 0,
            },
            WORK,
            || false,
        )
        .map_err(|_| "锁定店铺无法接入新街道，已保留原路")?;
        for at in route.center {
            if let std::collections::btree_map::Entry::Vacant(cell) = generated.entry(at) {
                cell.insert(paving(ground, preset, true)?);
                connectors += 1;
            }
        }
    }
    Ok(connectors)
}
pub(super) fn fit(
    e: &mut Editor,
    src: &Source,
    facts: &Facts,
    path: &[Point],
    reserve: &BTreeSet<Xz>,
    stores: Vec<Building>,
    generated: &mut Cells,
) -> Result<Layout> {
    let mut records = vec![];
    let mut members = vec![];
    let mut taken = reserve.clone();
    let mut checks = 0usize;
    for (i, b) in stores.iter().enumerate() {
        if b.locked {
            let mut old = b.previous.clone().ok_or("未知锁定商铺")?;
            old.previous = Some(old.door);
            old.locked = true;
            members.push(b.cells.iter().map(|(p, _)| add(*p, old.door)).collect());
            records.push(old);
            continue;
        }
        let mut order: Vec<_> = (0..path.len()).collect();
        let slot = (i + 1) * path.len() / (stores.len() + 1);
        order.sort_by_key(|&n| {
            let [x, _, z] = path[n];
            let score = if b.previous.is_some() {
                0
            } else {
                match b.kind {
                    Kind::FishMarket => facts
                        .get([x, z])
                        .and_then(|f| f.distance_to_water)
                        .map_or(64, |d| d.min(64)) as usize,
                    Kind::Tavern => usize::from(
                        n == 0
                            || n + 1 == path.len()
                            || path[n - 1][0] == path[n + 1][0]
                            || path[n - 1][2] == path[n + 1][2],
                    ),
                    _ => 0,
                }
            };
            (score, n.abs_diff(slot))
        });
        let mut chosen = None;
        // Prefer the previous orientation anywhere along the new road.
        // Only turn a hand-edited storefront if no such site fits.
        let count = if b.previous.is_some() { 2 } else { 1 };
        'sites: for (pass, n) in (0..count).flat_map(|pass| order.iter().map(move |&n| (pass, n))) {
            let [x, _, z] = path[n];
            for toward in [[0, 1], [1, 0], [0, -1], [-1, 0]] {
                if b.previous
                    .as_ref()
                    .is_some_and(|old| (old.toward != toward) != (pass == 1))
                {
                    continue;
                }
                let [tx, tz] = toward;
                let mut q = [x, z];
                for _ in 0..=3 {
                    if !reserve.contains(&q) {
                        break;
                    }
                    q = [q[0] - tx, q[1] - tz];
                }
                if taken.contains(&q) {
                    continue;
                }
                let Some(g) = floor(facts, q) else {
                    continue;
                };
                let street = [q[0] + tx, q[1] + tz];
                let Some(approach) = floor(facts, street) else {
                    continue;
                };
                if !reserve.contains(&street) || approach.abs_diff(g + 1) > 1 {
                    continue;
                }
                let door = [q[0], g + 1, q[1]];
                let mut footprint = BTreeSet::new();
                let mut valid = true;
                for a in -2..=2 {
                    for c in -4..=0 {
                        checks += 1;
                        let [u, _, v] = add(door, turn([a, 0, c], toward));
                        let at = [u, v];
                        if taken.contains(&at) || floor(facts, at) != Some(g) {
                            valid = false;
                            break;
                        }
                        footprint.insert(at);
                    }
                    if !valid {
                        break;
                    }
                }
                if !valid {
                    continue;
                }
                let mut cells = vec![];
                let src_dir = b.previous.as_ref().map_or([0, 1], |s| s.toward);
                let rotation = [
                    RotationY::Deg0,
                    RotationY::Deg90,
                    RotationY::Deg180,
                    RotationY::Deg270,
                ]
                .into_iter()
                .find(|r| {
                    r.apply([src_dir[0], 0, src_dir[1]]).ok() == Some([toward[0], 0, toward[1]])
                })
                .ok_or("入口朝向无效")?;
                for (local, block) in &b.cells {
                    checks += 1;
                    if checks > 1_048_576 {
                        return Err("临街位置复核超出预算，请缩短街道");
                    }
                    let rel = rotation.apply(*local).map_err(|_| "商铺相对坐标越界")?;
                    let pos = add(door, rel);
                    let col = [pos[0], pos[2]];
                    if taken.contains(&col)
                        || floor(facts, col).is_none()
                        || tools::known(&src.ground, pos) != Some(0)
                        || generated.contains_key(&pos)
                        || pos[1] < e.low
                        || pos[1] > e.high
                        || ([1, 2].contains(&rel[1]) && rel[0] == 0 && rel[2] == 0)
                    {
                        valid = false;
                        break;
                    }
                    footprint.insert(col);
                    let state = if rotation != RotationY::Deg0 {
                        let (state, warnings) =
                            transform_block_state(block, rotation, Mirror::None, pos);
                        if !warnings.is_empty() {
                            valid = false;
                            break;
                        }
                        state
                    } else {
                        block.clone()
                    };
                    cells.push((pos, state));
                }
                if valid {
                    chosen = Some((door, toward, footprint, cells));
                    break 'sites;
                }
            }
        }
        let Some((door, toward, footprint, cells)) = chosen else {
            e.instance_conflict = Some(path[slot]);
            return Err("沿街找不到地基平整、门前可通行的完整铺位，请调整街道或锁定原店铺");
        };
        taken.extend(footprint);
        members.push(cells.iter().map(|(at, _)| *at).collect());
        generated.extend(cells);
        records.push(Shop {
            source: b.source.clone(),
            edited: b.previous.as_ref().is_some_and(|s| s.edited),
            group: b.group,
            kind: b.kind,
            door,
            toward,
            locked: false,
            previous: b.previous.as_ref().map(|s| s.door),
        });
    }
    Ok((records, members))
}
