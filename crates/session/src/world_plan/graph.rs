//! The document stays v1. A brush and a region can independently carry either
//! the original fixed graph or an editable v2 graph, never a mixture of fields.
use super::{Arc, Deserialize, MaterialGraph};
use owf_world::materials::{Mix, Node};

#[derive(Deserialize)]
#[serde(transparent)]
pub(super) struct Graph(WireGraph);

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
enum WireGraph {
    Fixed {
        version: u8,
        enabled: bool,
        seed: u32,
        min_slope: u8,
        bypass: bool,
        edges: Vec<[String; 2]>,
        pool: Vec<Entry>,
    },
    Editable {
        version: u8,
        enabled: bool,
        seed: u32,
        nodes: Vec<WireNode>,
        edges: Vec<[String; 3]>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    weight: u32,
}

fn entries(pool: Vec<Entry>) -> Vec<(String, u32)> {
    pool.into_iter().map(|e| (e.id, e.weight)).collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Op {
    And,
    Or,
    Subtract,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum WireNode {
    Height {
        id: String,
    },
    Slope {
        id: String,
        min: u8,
    },
    Altitude {
        id: String,
        min: i32,
        max: i32,
    },
    Noise {
        id: String,
        scale: u8,
        threshold: u8,
    },
    Range {
        id: String,
    },
    Invert {
        id: String,
    },
    Mix {
        id: String,
        op: Op,
    },
    Palette {
        id: String,
        pool: Vec<Entry>,
    },
    Output {
        id: String,
        #[serde(default)]
        vegetation: u8,
        #[serde(default)]
        decoration: u8,
    },
}

impl WireNode {
    fn parts(self) -> (String, Node) {
        match self {
            Self::Height { id } => (id, Node::Height),
            Self::Slope { id, min } => (id, Node::Slope { min }),
            Self::Altitude { id, min, max } => (id, Node::Altitude { min, max }),
            Self::Noise {
                id,
                scale,
                threshold,
            } => (id, Node::Noise { scale, threshold }),
            Self::Range { id } => (id, Node::Range),
            Self::Invert { id } => (id, Node::Invert),
            Self::Mix { id, op } => (
                id,
                Node::Mix(match op {
                    Op::And => Mix::And,
                    Op::Or => Mix::Or,
                    Op::Subtract => Mix::Subtract,
                }),
            ),
            Self::Palette { id, pool } => (id, Node::Palette(entries(pool))),
            Self::Output {
                id,
                vegetation,
                decoration,
            } => (
                id,
                Node::Output {
                    vegetation,
                    decoration,
                },
            ),
        }
    }
}

impl Graph {
    pub(super) fn compile(self, world: u32) -> Result<Option<Arc<MaterialGraph>>, String> {
        let combine = |seed: u32| (u64::from(world) << 32) | u64::from(seed);
        let (enabled, graph) = match self.0 {
            WireGraph::Fixed {
                version,
                enabled,
                seed,
                min_slope,
                bypass,
                edges,
                pool,
            } => (
                enabled,
                MaterialGraph::compile(
                    version,
                    combine(seed),
                    min_slope,
                    bypass,
                    &edges,
                    &entries(pool),
                )?,
            ),
            WireGraph::Editable {
                version,
                enabled,
                seed,
                nodes,
                edges,
            } => {
                if version != 2 {
                    return Err("output · 可编辑材质图需要版本 2".into());
                }
                let nodes: Vec<_> = nodes.into_iter().map(WireNode::parts).collect();
                (
                    enabled,
                    MaterialGraph::compile_v2(combine(seed), &nodes, &edges)?,
                )
            }
        };
        Ok(enabled.then(|| Arc::new(graph)))
    }
}
