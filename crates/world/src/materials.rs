//! Typed ground-material graphs shared by presets, brushes and the canvas.
//! Geometry, final terrain steps and authorization are inputs, never graph writes.
use crate::{
    block::BlockState,
    regions::RegionSample,
    tools::{WeightedEntry, WeightedPalette, ops::splitmix64},
};
mod nodes;
use nodes::Mask;
pub use nodes::{Mix, Node};

pub const MATERIALS: [&str; 8] = [
    "minecraft:stone",
    "minecraft:andesite",
    "minecraft:cobblestone",
    "minecraft:mossy_cobblestone",
    "minecraft:dirt",
    "minecraft:grass_block",
    "minecraft:sand",
    "minecraft:snow_block",
];
pub const EDGES: [[&str; 2]; 5] = [
    ["height", "slope"],
    ["slope", "mask"],
    ["range", "mask"],
    ["mask", "palette"],
    ["palette", "output"],
];
const NODES: [&str; 6] = ["height", "slope", "range", "mask", "palette", "output"];

#[derive(Clone, Copy, Debug)]
pub struct Input {
    pub at: [i32; 3],
    pub range: RegionSample,
    /// Degrees. A missing centre or an unknown slope neighbourhood is unresolved.
    pub slope: Option<f64>,
    pub ground: bool,
    pub protected: bool,
    pub excluded: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Paint(&'static str),
    Outside,
    WrongSurface,
    Unknown,
    Protected,
    Excluded,
    BelowSlope,
    Feather,
    EmptyPool,
}

/// One supported Java block above a successful ground override.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Detail {
    Plant,
    Decoration,
}

impl Detail {
    pub fn supports(self, ground: &str) -> bool {
        match self {
            Self::Plant => matches!(ground, "minecraft:grass_block" | "minecraft:dirt"),
            Self::Decoration => MATERIALS.contains(&ground),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MaterialGraph {
    seed: u64,
    mask: Mask,
    pool: Option<WeightedPalette>,
    vegetation: u8,
    decoration: u8,
}

// Like district_evaluation::validate_graph, only registered ports are legal.
// Here range may feed palette directly, in which case slope is disconnected.
fn ports(edges: &[[String; 2]]) -> Result<bool, String> {
    if edges.len() > 16 {
        return Err("output · 连线数量超过上限".into());
    }
    let node = |id: &str| {
        NODES
            .iter()
            .position(|&n| n == id)
            .ok_or_else(|| format!("未知材质节点 {id}"))
    };
    let mut links = [[false; 6]; 6];
    for [from, to] in edges {
        let (a, b) = (node(from)?, node(to)?);
        if links[a][b] {
            return Err(format!("{from} → {to} 重复连线"));
        }
        links[a][b] = true;
    }
    let mut reach = links;
    for k in 0..6 {
        for i in 0..6 {
            for j in 0..6 {
                reach[i][j] |= reach[i][k] && reach[k][j];
            }
        }
    }
    if let Some(i) = (0..6).find(|&i| reach[i][i]) {
        return Err(format!("{} · 材质图存在环路", NODES[i]));
    }
    let direct = links[node("range")?][node("palette")?];
    let mut expected = EDGES;
    if direct {
        expected[3] = ["range", "palette"];
    }
    for [from, to] in edges {
        if !expected.contains(&[from.as_str(), to.as_str()]) {
            return Err(format!("{from} → {to} 端口不匹配"));
        }
    }
    for [from, to] in expected {
        if !links[node(from)?][node(to)?] {
            return Err(format!("{to} 缺少来自 {from} 的输入"));
        }
    }
    Ok(direct)
}

impl MaterialGraph {
    pub fn compile(
        version: u8,
        seed: u64,
        min_slope: u8,
        bypass: bool,
        edges: &[[String; 2]],
        entries: &[(String, u32)],
    ) -> Result<Self, String> {
        if version != 1 {
            return Err("output · 未注册的材质图版本".into());
        }
        let direct = ports(edges)?;
        if min_slope > 90 {
            return Err("slope · 最小坡度应为 0 至 90 度".into());
        }
        Ok(Self {
            seed,
            mask: Mask::Legacy((!direct && !bypass).then_some(min_slope)),
            pool: Self::palette("palette", entries)?,
            vegetation: 0,
            decoration: 0,
        })
    }

    fn palette(node: &str, entries: &[(String, u32)]) -> Result<Option<WeightedPalette>, String> {
        if entries.len() > MATERIALS.len() {
            return Err(format!("{node} · 方块池最多 8 项"));
        }
        let mut pool = Vec::new();
        for (id, weight) in entries {
            if !MATERIALS.contains(&id.as_str()) || *weight > 1000 {
                return Err(format!("{node} · 不支持材质 {id} 或权重超出 0 至 1000"));
            }
            if *weight > 0 {
                pool.push(WeightedEntry {
                    state: BlockState::new(id).map_err(|_| "palette · 无效方块")?,
                    weight: *weight,
                });
            }
        }
        Ok(if pool.is_empty() {
            None
        } else {
            Some(WeightedPalette::new(pool).map_err(|err| err.to_string())?)
        })
    }

    pub fn is_empty(&self) -> bool {
        self.pool.is_none()
    }

    pub fn has_details(&self) -> bool {
        self.vegetation != 0 || self.decoration != 0
    }

    /// Reuse the exact material decision, including the feather ticket. Each
    /// density has its own stable draw, independent of page and traversal order.
    pub fn evaluate_surface(&self, input: Input) -> (Decision, Option<Detail>) {
        let decision = self.evaluate(input);
        let Decision::Paint(id) = decision else {
            return (decision, None);
        };
        let [x, _, z] = input.at;
        let key = (u64::from(x as u32) << 32) | u64::from(z as u32);
        let hits = |density: u8, salt: u64| {
            density > 0 && splitmix64(splitmix64(self.seed ^ salt) ^ key) % 100 < u64::from(density)
        };
        let detail = if hits(self.vegetation, 0x6665726e) && Detail::Plant.supports(id) {
            Some(Detail::Plant)
        } else if hits(self.decoration, 0x6d6f7373) && Detail::Decoration.supports(id) {
            Some(Detail::Decoration)
        } else {
            None
        };
        (decision, detail)
    }

    pub fn evaluate(&self, input: Input) -> Decision {
        if !input.range.inside {
            return Decision::Outside;
        }
        if !input.ground {
            return Decision::WrongSurface;
        }
        if input.protected {
            return Decision::Protected;
        }
        if input.excluded {
            return Decision::Excluded;
        }
        let Some(slope) = input.slope.filter(|v| (0.0..=90.0).contains(v)) else {
            return Decision::Unknown;
        };
        let weight = match self.mask.weight(self.seed, input, slope) {
            Ok(value) => value,
            Err(decision) => return decision,
        };
        let Some(pool) = &self.pool else {
            return Decision::EmptyPool;
        };
        let [x, _, z] = input.at;
        let key = (u64::from(x as u32) << 32) | u64::from(z as u32);
        let ticket = (splitmix64(self.seed ^ key) >> 11) as f64 / (1u64 << 53) as f64;
        if !(0.0..=1.0).contains(&input.range.weight) || ticket >= weight {
            return Decision::Feather;
        }
        let id = pool.pick(input.at, self.seed).id();
        Decision::Paint(
            MATERIALS
                .iter()
                .find(|&&m| m == id)
                .expect("validated palette"),
        )
    }
}
