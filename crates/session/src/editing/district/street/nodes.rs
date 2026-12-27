//! The graph inspector consumes the registered six-node dependency order.
//! Count distinct inputs per stage and changes from the final patch only.
use super::*;
use owf_world::district_evaluation::{Node, validate_graph};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Trace {
    node_id: String,
    label: String,
    dependencies: Vec<String>,
    read_count: usize,
    change_count: usize,
    cache_hit: bool,
    recomputed: bool,
}
pub(super) struct Counters {
    reads: [usize; 6],
    owners: BTreeMap<Point, Node>,
}
pub(super) fn validate(trace: &[Trace]) -> Result<()> {
    if trace.is_empty() {
        return Ok(()); // Old street snapshots predate the node readout.
    }
    if trace.len() != Node::ALL.len()
        || trace.iter().zip(Node::ALL).any(|(row, node)| {
            row.node_id != node.id()
                || row.label.len() > 96
                || row.change_count > 8192
                || row
                    .dependencies
                    .iter()
                    .map(String::as_str)
                    .ne(node.dependencies().iter().map(|n| n.id()))
        })
    {
        return Err("街道历史节点顺序或依赖无效");
    }
    Ok(())
}
impl Counters {
    pub(super) fn begin(facts: &Facts) -> Result<Self> {
        let links = Node::ALL.map(|node| (node, node.dependencies().to_vec()));
        validate_graph(&links, [1; 6]).map_err(|_| "街道节点连线无效")?;
        let mut reads = [0; 6];
        reads[Node::TerrainSnapshot as usize] = facts.cells.len();
        Ok(Self {
            reads,
            owners: BTreeMap::new(),
        })
    }
    pub(super) fn inputs(&mut self, node: Node, count: usize) {
        self.reads[node as usize] = count;
    }
    pub(super) fn assign(&mut self, at: Point, node: Node) {
        self.owners.insert(at, node);
    }
    pub(super) fn finish(
        self,
        changes: &[(
            Point,
            BlockState,
            Option<owf_formats::structure::BedrockPaletteEntry>,
        )],
    ) -> Vec<Trace> {
        let mut counts = [0usize; 6];
        for (p, _, _) in changes {
            counts[*self.owners.get(p).unwrap_or(&Node::RoadCorridor) as usize] += 1;
        }
        Node::ALL
            .into_iter()
            .map(|node| Trace {
                node_id: node.id().into(),
                label: match node {
                    Node::TerrainSnapshot => "当前地表",
                    Node::RoadCorridor => "道路走廊",
                    Node::BridgeTransition => "入口接驳",
                    Node::PavingStyle => "道路铺装",
                    Node::PlotSiting => "临街铺位",
                    Node::VegetationScatter => "植被避让",
                }
                .into(),
                dependencies: node
                    .dependencies()
                    .iter()
                    .map(|n| n.id().to_string())
                    .collect(),
                read_count: self.reads[node as usize],
                change_count: counts[node as usize],
                cache_hit: false,
                recomputed: true,
            })
            .collect()
    }
}
