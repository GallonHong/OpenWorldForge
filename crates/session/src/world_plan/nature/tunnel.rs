//! The sweep reads only the generated world's solid/air boundary. Surface
//! blocks, water, features, the bottom layer and protected columns are not cut.
//! The same checked intents are then applied to a fresh transient volume.
use super::*;
use crate::block_eligibility::default_material;
use owf_world::{
    block::BlockState,
    terrain::sweep::{self, Curve, Operation, Sample, Sweep},
    tools::{Budget, ToolError},
};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Cut,
    Fill,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Shape {
    Linear,
    Smooth,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Material {
    Stone,
    Andesite,
    Dirt,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Path {
    points: Vec<Point>,
    radius: u8,
    curve: Shape,
    mode: Mode,
    clearance: u8,
    material: Material,
}

fn state(id: &str) -> Result<BlockState, String> {
    default_material("java", id)
        .ok_or("规划方块未注册")?
        .state()
        .map_err(String::from)
}

impl Path {
    pub(super) fn validate(&self) -> Result<(), String> {
        if !(2..=16).contains(&self.points.len())
            || !(1..=8).contains(&self.radius)
            || !(1..=16).contains(&self.clearance)
            || self
                .points
                .iter()
                .any(|&[x, y, z]| index([x, z]).is_none() || !(-2048..=2048).contains(&y))
        {
            return Err("挖填需要窗口内 2 至 16 个控制点，半径 1 至 8 格，净空 1 至 16 格".into());
        }
        Ok(())
    }

    pub(super) fn solve(
        &self,
        plan: &Prepared,
        cells: &[LandscapeColumn],
        report: &Report,
        stop: &Stop,
    ) -> Result<IntentBatch, String> {
        let op = match self.mode {
            Mode::Cut => Operation::Cut {
                clearance: self.clearance,
            },
            Mode::Fill => Operation::Fill(state(match self.material {
                Material::Stone => "minecraft:stone",
                Material::Andesite => "minecraft:andesite",
                Material::Dirt => "minecraft:dirt",
            })?),
        };
        let path = Sweep {
            points: self.points.clone(),
            curve: match self.curve {
                Shape::Linear => Curve::Linear,
                Shape::Smooth => Curve::Smooth,
            },
            radius: self.radius,
            operation: op,
        };
        let stone = state("minecraft:stone")?;
        let air = BlockState::air();
        let batch = sweep::preview(
            None,
            Some(&path),
            Budget::new(4_194_304, 65536),
            |at| {
                let [x, y, z] = at;
                let xz = [x, z];
                let i = index(xz).ok_or(ToolError::UnknownBlock { at })?;
                let c = cells[i];
                let s = c.surface.ok_or(ToolError::UnknownBlock { at })?;
                if y <= report.bottom || y >= report.bottom + 512 {
                    return Err(ToolError::InvalidParameter {
                        message: format!("挖填超出已知高度或触及底板 {at:?}"),
                    });
                }
                if c.protected
                    || c.road
                    || c.reserved
                    || plan.kept(xz)
                    || c.leak
                    || s.water().is_some()
                    || c.tree
                    || c.detail.is_some()
                    || report.reeds.binary_search(&i).is_ok()
                    || around(xz).any(|j| cells[j].tree)
                {
                    return Err(ToolError::InvalidParameter {
                        message: format!("挖填与道路、预留、保护对象、植被或水域冲突 {at:?}"),
                    });
                }
                if matches!(self.mode, Mode::Cut) {
                    if y == s.ground() {
                        return Err(ToolError::InvalidParameter {
                            message: format!("洞顶穿出地表 {at:?}，请降低路径或缩小半径"),
                        });
                    }
                    if sides(xz).any(|j| {
                        cells[j]
                            .surface
                            .is_some_and(|v| v.ground() < y && v.water().is_some_and(|h| y <= h))
                    }) {
                        return Err(ToolError::InvalidParameter {
                            message: format!("挖穿岸壁可能引水 {at:?}"),
                        });
                    }
                }
                let value = if y <= s.ground() { &stone } else { &air };
                Ok(Some(Sample {
                    base: value.clone(),
                    current: value.clone(),
                    protected: false,
                }))
            },
            || stop.stopped(),
        )
        .map_err(|e| match e {
            ToolError::InvalidParameter { message } => message,
            ToolError::UnknownBlock { at } => format!("挖填超出已知窗口 {at:?}"),
            ToolError::Cancelled { .. } => CANCELLED.to_owned(),
            _ => format!("挖填超过本地预算或参数错误 · {e}"),
        })?;
        if batch.is_empty() {
            return Err(match self.mode {
                Mode::Cut => "路径没有进入山体，请降低高度或移入山坡",
                Mode::Fill => "路径没有触及可填充的空气，请将路径移至地面附近",
            }
            .into());
        }
        if matches!(self.mode, Mode::Fill) {
            let mut starts = BTreeMap::new();
            for intent in &batch.intents {
                let [x, y, z] = intent.at;
                starts.entry([x, z]).or_insert_with(Vec::new).push(y);
            }
            for (at, mut heights) in starts {
                let ground = cells[index(at).ok_or("填充超出窗口")?]
                    .surface
                    .ok_or("缺少支撑")?
                    .ground();
                heights.sort_unstable();
                if heights
                    .iter()
                    .enumerate()
                    .any(|(n, &v)| v != ground + 1 + n as i32)
                {
                    return Err(format!("填充在 X {} Z {} 处悬空，请降低路径", at[0], at[1]));
                }
            }
        }
        Ok(batch)
    }
}

pub(super) fn apply_changes(
    world: &mut Volume,
    cells: &[LandscapeColumn],
    report: &Report,
    stop: &Stop,
) -> Result<(), String> {
    if world.counts.iter().map(|n| *n as usize).sum::<usize>() + report.filled + report.reeds.len()
        > 2_097_152
    {
        return Err("地形点缀与填充超过预览方块预算".into());
    }
    let cane = if report.reeds.is_empty() {
        None
    } else {
        Some(world.register(state("minecraft:sugar_cane")?)?)
    };
    for (n, &i) in report.reeds.iter().enumerate() {
        if n % 128 == 0 && stop.stopped() {
            return Err(CANCELLED.into());
        }
        let [x, z] = pos(i);
        let y = cells[i].surface.ok_or("芦苇带缺少地表")?.ground();
        let ground = world
            .grid
            .get([x, y, z])
            .map(|&id| world.states[id as usize].name());
        if !matches!(ground, Some("grass_block" | "dirt" | "sand"))
            || world.grid.get([x, y + 1, z]).is_some()
        {
            return Err(format!("芦苇带缺少支撑或上方被占用 X {x} Z {z}"));
        }
        world.put([x, y + 1, z], cane.ok_or("芦苇带缺少方块")?)?;
    }
    let mut fill = None;
    for (i, intent) in report.changes.iter().enumerate() {
        if i % 128 == 0 && stop.stopped() {
            return Err(CANCELLED.into());
        }
        if intent.state.is_air() {
            let id = world.grid.remove(intent.at).ok_or("挖洞候选与基底不一致")?;
            world.counts[id as usize] -= 1;
        } else {
            if world.grid.get(intent.at).is_some() {
                return Err("填充目标已占用".into());
            }
            let id = match fill {
                Some(id) => id,
                None => {
                    let id = world.register(intent.state.clone())?;
                    fill = Some(id);
                    id
                }
            };
            world.put(intent.at, id)?;
        }
    }
    if stop.stopped() {
        return Err(CANCELLED.into());
    }
    Ok(())
}
