use super::*;
fn label(node: Node) -> &'static str {
    match node {
        Node::TerrainSnapshot => "地形与山脊",
        Node::RoadCorridor => "道路走廊",
        Node::BridgeTransition => "桥头接驳",
        Node::PlotSiting => "仓库与通道",
        Node::PavingStyle => "路面铺装",
        Node::VegetationScatter => "植被散布",
    }
}
fn node_info(n: Node) -> Json {
    json!({"nodeId":n.id(),"label":label(n),"dependencies":n.dependencies().iter().map(|a|a.id()).collect::<Vec<_>>(),"readCount":0,"changeCount":0,"cacheHit":false,"recomputed":false})
}
fn bounds<'a>(points: impl Iterator<Item = &'a Point>) -> Option<Json> {
    let b = points
        .map(|&p| Box3i::single(p))
        .reduce(|a, b| a.union(b))?;
    Some(json!({"min":b.min(),"max":b.max()}))
}
pub(super) fn rejection(generation: u64, e: Problem) -> Json {
    let hint = match e.code {
        "manual_conflict" | "protected_conflict" | "write_out_of_bounds" => {
            "保持原场景，检查手工修改、锁定部件及可写范围。"
        }
        "infeasible_bridge_approach" => "恢复完整引道并检查桥下净空。",
        "missing_inputs" => "打开河湾街区示例，在完整高度范围内重新运行。",
        _ => "调整约束或换用可行方案后重新运行。",
    };
    let path = e
        .node
        .dependencies()
        .iter()
        .map(|v| v.id())
        .chain(std::iter::once(e.node.id()))
        .collect::<Vec<_>>();
    json!({"ok":false,"generation":generation,"nodes":Node::ALL.map(node_info),
        "conflicts":[{"code":e.code,"nodeId":e.node.id(),"message":e.message,"coords":e.at.into_iter().collect::<Vec<_>>(),"suggestion":hint,"path":path}],
        "backtracks":[],"bridgeTransitionWidths":[],"changed":0,"restored":0,"canPreview":false})
}
pub(super) fn signature(e: &graph::Evaluation) -> String {
    // Deterministic comparison label only. Authorization requires the host's
    // exact token, revision, ticket, settings and retained validated event.
    let mut h = DefaultHasher::new();
    for (p, o) in &e.ownership {
        (p, o.node as usize, &o.owner, &o.base, &o.generated).hash(&mut h)
    }
    for c in &e.changes {
        (
            c.at,
            c.node as usize,
            &c.owner,
            &c.base,
            &c.current,
            &c.next,
            c.action,
        )
            .hash(&mut h)
    }
    format!("{:016x}", h.finish())
}
pub(super) fn success(
    generation: u64,
    plan: &Prepared,
    e: &graph::Evaluation,
    digest: &str,
    reused: bool,
    versions: [u64; 6],
) -> Json {
    let nodes = e
        .nodes
        .iter()
        .map(|t| {
            let mut n = node_info(t.node);
            let i = t.node as usize;
            n["readCount"] = json!(t.reads.len());
            n["changeCount"] = json!(
                e.changes
                    .iter()
                    .filter(|c| c.node == t.node && c.current != c.next)
                    .count()
            );
            n["cacheHit"] = json!(t.cache_hit);
            n["recomputed"] = json!(!t.cache_hit);
            n["inputs"] = json!([
                format!("种子 1898 · 输入版本 {}", versions[i]),
                format!("读取 {} 格", t.reads.len())
            ]);
            n["outputs"] = json!([format!(
                "归属 {} 格",
                e.ownership.values().filter(|o| o.node == t.node).count()
            )]);
            if let Some(b) = bounds(t.writes.iter()).or_else(|| bounds(t.reads.iter())) {
                n["bounds"] = b
            }
            if t.node == Node::PlotSiting {
                n["candidates"] = json!(plan.candidates);
                n["rejectedCandidates"] = json!(
                    plan.backtracks
                        .iter()
                        .map(|v| &v["rejectedCandidateId"])
                        .collect::<Vec<_>>()
                );
                n["outputs"] = json!([if reused {
                    "沿用已核验的选址和入口路径"
                } else {
                    "已检查双地块的共享通道"
                }])
            }
            n
        })
        .collect::<Vec<_>>();
    let changes=e.changes.iter().map(|c|json!({"node":c.node.id(),"at":c.at,"owner":c.owner,"base":c.base.to_string(),"current":c.current.to_string(),"next":c.next.to_string(),"action":c.action})).collect::<Vec<_>>();
    json!({"ok":true,"generation":generation,"nodes":nodes,"conflicts":[],"backtracks":plan.backtracks,
        "bridgeTransitionWidths":plan.widths,"restored":e.restored,"changed":e.batch.len(),
        "changes":changes,"canPreview":!e.batch.is_empty(),"snapshotDigest":digest,"reusedLayout":reused})
}
