//! V2 uses a small acyclic graph. Validate every edge, but only demand complete
//! inputs on the output path. Compile in input-port order so canvas order,
//! renamed IDs and disconnected experiments do not invalidate generated pages.
use super::{Decision, Input, MaterialGraph, splitmix64};
use crate::terrain::field;
use std::collections::BTreeMap;

const LIMIT: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mix {
    And,
    Or,
    Subtract,
}

#[derive(Debug)]
pub enum Node {
    Height,
    Slope { min: u8 },
    Altitude { min: i32, max: i32 },
    Range,
    Noise { scale: u8, threshold: u8 },
    Invert,
    Mix(Mix),
    Palette(Vec<(String, u32)>),
    Output { vegetation: u8, decoration: u8 },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Port {
    Height,
    Mask,
    Material,
}

impl Node {
    fn inputs(&self) -> &'static [(&'static str, Port)] {
        match self {
            Self::Height | Self::Range | Self::Noise { .. } => &[],
            Self::Slope { .. } | Self::Altitude { .. } => &[("height", Port::Height)],
            Self::Invert | Self::Palette(_) => &[("mask", Port::Mask)],
            Self::Mix(_) => &[("a", Port::Mask), ("b", Port::Mask)],
            Self::Output { .. } => &[("material", Port::Material)],
        }
    }

    fn output(&self) -> Option<Port> {
        match self {
            Self::Height => Some(Port::Height),
            Self::Palette(_) => Some(Port::Material),
            Self::Output { .. } => None,
            _ => Some(Port::Mask),
        }
    }
}

type Wiring = [Option<usize>; 2];

fn visit(
    i: usize,
    nodes: &[(String, Node)],
    wires: &[Wiring],
    visiting: &mut [bool],
    order: &mut Vec<usize>,
    active: bool,
) -> Result<(), String> {
    let (id, node) = &nodes[i];
    if visiting[i] {
        return Err(format!("{id} · 材质图存在环路"));
    }
    if order.contains(&i) {
        return Ok(());
    }
    visiting[i] = true;
    for (slot, (port, _)) in node.inputs().iter().enumerate() {
        if let Some(source) = wires[i][slot] {
            visit(source, nodes, wires, visiting, order, active)?;
        } else if active {
            return Err(format!("{id} · 缺少输入端口 {port} 的连线"));
        }
    }
    visiting[i] = false;
    order.push(i);
    Ok(())
}

impl MaterialGraph {
    /// A connection contains [source node, destination node, destination port].
    /// Each producer has one output. The sole output node terminates evaluation.
    pub fn compile_v2(
        seed: u64,
        nodes: &[(String, Node)],
        edges: &[[String; 3]],
    ) -> Result<Self, String> {
        if nodes.len() > LIMIT || edges.len() > 64 {
            return Err("output · 材质图最多 32 个节点和 64 条连线".into());
        }
        let mut lookup = BTreeMap::new();
        let mut output = None;
        let mut palettes = BTreeMap::new();
        for (i, (id, node)) in nodes.iter().enumerate() {
            if id.len() > 32
                || !id.starts_with(|c: char| c.is_ascii_alphabetic())
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err(
                    "节点编号须以英文字母开头，限 32 位英文字母、数字、下划线或短横线".into(),
                );
            }
            if lookup.insert(id, i).is_some() {
                return Err(format!("{id} · 节点编号重复"));
            }
            match node {
                Node::Output {
                    vegetation,
                    decoration,
                } => {
                    if output.is_some() {
                        return Err(format!("{id} · 只能有一个输出节点"));
                    }
                    if *vegetation > 100 || *decoration > 100 {
                        return Err(format!("{id} · 植物和装饰密度应为 0 至 100"));
                    }
                    output = Some((i, *vegetation, *decoration));
                }
                Node::Slope { min } if *min > 90 => {
                    return Err(format!("{id} · 最小坡度应为 0 至 90 度"));
                }
                Node::Altitude { min, max } if min > max || *min < -2048 || *max > 2048 => {
                    return Err(format!("{id} · 海拔上下限必须有序且在 -2048 至 2048 之间"));
                }
                Node::Noise { scale, threshold }
                    if !(1..=128).contains(scale) || *threshold > 100 =>
                {
                    return Err(format!("{id} · 斑块尺度须为 1 至 128，阈值须为 0 至 100"));
                }
                Node::Palette(entries) => {
                    palettes.insert(i, Self::palette(id, entries)?);
                }
                _ => {}
            }
        }
        let (root, vegetation, decoration) = output.ok_or("output · 缺少输出节点")?;
        let mut wires = vec![[None; 2]; nodes.len()];
        let index = |id: &String| {
            lookup
                .get(id)
                .copied()
                .ok_or_else(|| format!("{id} · 未知材质节点"))
        };
        for [from, to, port] in edges {
            let (a, b) = (index(from)?, index(to)?);
            let inputs = nodes[b].1.inputs();
            let slot = inputs
                .iter()
                .position(|(p, _)| *p == port)
                .ok_or_else(|| format!("{to} · 不存在输入端口 {port}"))?;
            if nodes[a].1.output() != Some(inputs[slot].1) {
                return Err(format!("{to} · 输入端口 {port} 与 {from} 的类型不匹配"));
            }
            if wires[b][slot].replace(a).is_some() {
                return Err(format!("{to} · 输入端口 {port} 重复接线"));
            }
        }

        let mut order = Vec::new();
        let mut visiting = [false; LIMIT];
        visit(root, nodes, &wires, &mut visiting, &mut order, true)?;
        let active = order.len();
        for i in 0..nodes.len() {
            visit(i, nodes, &wires, &mut visiting, &mut order, false)?;
        }

        // Height is a reference to the single final terrain field. Its value
        // and the one-block slope are already sampled by the page evaluator.
        let mut steps = Vec::new();
        let mut offsets = [0; LIMIT];
        for &i in &order[..active] {
            let source = |port: usize| offsets[wires[i][port].expect("verified input")];
            let step = match nodes[i].1 {
                Node::Range => Step::Range,
                Node::Slope { min } => Step::Slope(min),
                Node::Altitude { min, max } => Step::Altitude(min, max),
                Node::Noise { scale, threshold } => Step::Noise(scale, threshold),
                Node::Invert => Step::Invert(source(0)),
                Node::Mix(op) => Step::Mix(op, source(0), source(1)),
                Node::Height | Node::Palette(_) | Node::Output { .. } => continue,
            };
            offsets[i] = steps.len();
            steps.push(step);
        }
        let palette = wires[root][0].expect("verified material input");
        Ok(Self {
            seed,
            pool: palettes.remove(&palette).expect("validated palette"),
            mask: Mask::Steps(steps),
            vegetation,
            decoration,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Mask {
    Legacy(Option<u8>),
    Steps(Vec<Step>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Step {
    Range,
    Slope(u8),
    Altitude(i32, i32),
    Noise(u8, u8),
    Invert(usize),
    Mix(Mix, usize, usize),
}

impl Mask {
    pub(super) fn weight(&self, seed: u64, input: Input, slope: f64) -> Result<f64, Decision> {
        let steps = match self {
            Self::Legacy(Some(min)) if slope < f64::from(*min) => return Err(Decision::BelowSlope),
            Self::Legacy(_) => return Ok(input.range.weight),
            Self::Steps(steps) => steps,
        };
        let [x, y, z] = input.at;
        let mut values = [0.0f64; LIMIT];
        for (i, step) in steps.iter().enumerate() {
            values[i] = match *step {
                Step::Range => input.range.weight,
                Step::Slope(min) => f64::from(slope >= f64::from(min)),
                Step::Altitude(min, max) => f64::from((min..=max).contains(&y)),
                Step::Noise(_, 0) => 1.0,
                Step::Noise(_, 100) => 0.0,
                Step::Noise(scale, threshold) => {
                    // At unit scale the interpolation weights are zero. Hash the
                    // lattice point directly, including at i32::MAX (no x+1).
                    let salt = splitmix64(seed ^ 0x6e6f697365);
                    let sample = if scale == 1 {
                        let key = (u64::from(x as u32) << 32) | u64::from(z as u32);
                        (splitmix64(salt ^ key) >> 11) as f64 / (1u64 << 53) as f64
                    } else {
                        (field(salt, x, z, i32::from(scale)) + 1.0) * 0.5
                    };
                    f64::from(sample * 100.0 >= f64::from(threshold))
                }
                Step::Invert(a) => 1.0 - values[a],
                Step::Mix(op, a, b) => match op {
                    Mix::And => values[a].min(values[b]),
                    Mix::Or => values[a].max(values[b]),
                    Mix::Subtract => values[a].min(1.0 - values[b]),
                },
            };
        }
        // A validated output consumes exactly one palette with a mask input.
        Ok(values[steps.len() - 1])
    }
}
