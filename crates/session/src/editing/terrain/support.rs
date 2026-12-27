//! Opt-in access works. The proposed stairs and two retaining cheeks enter
//! ordinary manual history, and can never be rebuilt by a terrain resample.
use super::*;
use crate::block_eligibility::{bedrock_entry, default_material};
use owf_world::tools::line;

type Xz = [i32; 2];

pub(in crate::editing) fn uphill_stair(
    current: &Volume,
    [dx, dz]: Xz,
) -> Result<crate::block_eligibility::Material> {
    let (face, dir) = match (dx, dz) {
        (1, 0) => ("east", 0),
        (-1, 0) => ("west", 1),
        (0, 1) => ("south", 2),
        (0, -1) => ("north", 3),
        _ => return Err("台阶朝向必须沿主轴"),
    };
    let bedrock = matches!(current.source, "bedrock" | "project_bedrock");
    let platform = if bedrock { "bedrock" } else { "java" };
    let mut stair =
        default_material(platform, "minecraft:stone_brick_stairs").ok_or("当前版本无石砖楼梯")?;
    if bedrock {
        stair
            .properties
            .insert("weirdo_direction".into(), dir.into());
    } else {
        stair.properties.insert("facing".into(), face.into());
    }
    Ok(stair)
}

fn reject([x, z]: Xz, problem: &str) -> TerrainPlanResult {
    TerrainPlanResult::Conflict(format!("X {x} Z {z} · {problem}。原坡面已保留"))
}

pub(super) fn preview(
    current: &Volume,
    doc: &TerrainDocument,
    guards: Guards<'_>,
    mut from: Xz,
    mut to: Xz,
    [low, high]: [i32; 2],
) -> Result<TerrainPlanResult> {
    if (from[0] == to[0]) == (from[1] == to[1])
        || from
            .into_iter()
            .chain(to)
            .any(|v| v.unsigned_abs() > 30_000_000)
    {
        return Err("沿一条直线选择坡脚与坡顶，最多 64 格");
    }
    let length = from[0].abs_diff(to[0]).max(from[1].abs_diff(to[1]));
    if !(2..=64).contains(&length) {
        return Err("挡土墙与台阶长度应为 2 至 64 格");
    }
    let [Some(first), Some(last)] = [from, to].map(|p| surface_at(current, p)) else {
        return Ok(reject(from, "端点地面缺失，请补读完整坡地"));
    };
    if first.water().is_some() || last.water().is_some() {
        return Ok(reject(from, "台阶需要两端有干燥落脚点"));
    }
    let bottom = first.ground().min(last.ground());
    let rise = first.ground().abs_diff(last.ground());
    if rise == 0 || rise >= length || rise > 16 {
        return Ok(reject(
            to,
            "台阶需保留两端平台，每格升高不超过一格，请延长路径或降低坡顶",
        ));
    }
    if first.ground() > last.ground() {
        std::mem::swap(&mut from, &mut to);
    }
    let dx = (to[0] - from[0]).signum();
    let dz = (to[1] - from[1]).signum();
    let stair = uphill_stair(current, [dx, dz])?;
    let bedrock = matches!(current.source, "bedrock" | "project_bedrock");
    let platform = if bedrock { "bedrock" } else { "java" };
    let wall = default_material(
        platform,
        if bedrock {
            "minecraft:stonebrick"
        } else {
            "minecraft:stone_bricks"
        },
    )
    .ok_or("当前版本没有石砖")?;
    let cells = line(
        [from[0], 0, from[1]],
        [to[0], 0, to[1]],
        Budget::new(65, 65),
    )
    .map_err(|_| "台阶路径超出预算")?;
    let mut writes = vec![];
    let mut min = [i32::MAX; 3];
    let mut max = [i32::MIN; 3];
    for [x, _, z] in cells.iter() {
        let station = x.abs_diff(from[0]).max(z.abs_diff(from[1]));
        let grade = |n: u32| bottom + (rise * n / (length - 1)) as i32;
        if station == 0 || station == length {
            let base = if station == 0 {
                bottom
            } else {
                last.ground().max(first.ground())
            };
            if !(1..=2).all(|dy| tools::known(current, [x, base.saturating_add(dy), z]) == Some(0))
            {
                return Ok(reject([x, z], "端点没有两格通行净空"));
            }
            continue;
        }
        let target = grade(station);
        let step = target > grade(station - 1);
        for side in -1..=1 {
            let p @ [u, v] = [x - dz * side, z + dx * side];
            let Some(col) = inspect_base_column(current, p) else {
                return Ok(reject(p, "挡墙或台阶缺少支撑，请补读三格宽的路径"));
            };
            let g = col.surface.ground();
            if col.surface.water().is_some()
                || g.abs_diff(target) > 16
                || !guards::natural(col.top_state.id())
            {
                return Ok(reject(p, "挡墙碰到建筑、水域或过陡边坡，请移动走向"));
            }
            if let Some(problem) = guards.check_column(current, p, g, target, &col) {
                return Ok(problem);
            }
            if g > target {
                return Ok(reject(
                    p,
                    "前方高于台阶，会破坏现有坡体，请先调整山坡或另选路径",
                ));
            }
            if target > high
                || g < low
                || !(1..=2)
                    .all(|dy| tools::known(current, [u, target.saturating_add(dy), v]) == Some(0))
            {
                return Ok(reject(p, "通行净空不足或超出切片，请核对两格净空"));
            }
            for y in target.min(g + 1)..=target {
                let at = [u, y, v];
                let Some(old) = tools::read(current, at) else {
                    return Ok(reject(p, "存在未知方块或实体"));
                };
                if y > g && !old.is_air() {
                    return Ok(reject(p, "台阶会覆盖植被或其他方块"));
                }
                let want = if y == target && side == 0 && step {
                    &stair
                } else {
                    &wall
                };
                let state = want.state()?;
                if state == old {
                    continue;
                }
                let entry = if bedrock {
                    Some(bedrock_entry(want).ok_or("当前基岩版本无法确认台阶朝向")?)
                } else {
                    None
                };
                for axis in 0..3 {
                    min[axis] = min[axis].min(at[axis]);
                    max[axis] = max[axis].max(at[axis]);
                }
                writes.push((at, state, entry));
            }
        }
    }
    if writes.is_empty() {
        return Ok(reject(from, "已经有相同的通路"));
    }
    Ok(TerrainPlanResult::Preview {
        doc: doc.clone(),
        patch: tools::Patch::from_bridge(writes, vec![])?,
        destination: [min, max],
        impact: Some(format!(
            "配套建设 · {rise} 级台阶与两侧挡墙，确认后作为手工设施保留"
        )),
    })
}
