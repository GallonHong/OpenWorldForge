use super::*;
use analysis::{Bounds, Candidate, Column, Conflict, Dependencies, Score, Site, Snapshot};

fn hand_sample(weights: analysis::Weights) -> Result<Vec<Score>> {
    let mut fixed = vec![];
    for (id, anchor, distance, earthwork) in [
        ("A", [-10, 64, -4], 4, 0),
        ("B", [-4, 65, -2], 2, 6),
        ("C", [-17, 64, -1], 1, 0),
    ] {
        fixed.push(Candidate {
            id: id.into(),
            anchor,
            distance,
            earthwork,
            conflict: (id == "C").then_some(Conflict {
                at: xz(anchor),
                reason: "protected_conflict",
            }),
        });
    }
    analysis::rank(&fixed, weights)
}

fn example() -> Result<Snapshot> {
    analysis::sample(
        Bounds {
            min: [-20, -8],
            max: [-1, 7],
        },
        Bounds {
            min: [-32, -16],
            max: [16, 15],
        },
        Dependencies {
            terrain: 1,
            protection: 1,
            roads: 1,
        },
        |p| Column {
            surface: (p != [-20, -8]).then(|| river_valley(1898, p)),
            protected: p == [-17, -1],
        },
        || false,
    )
}

fn spatial(
    snapshot: &Snapshot,
    roads: &BTreeSet<Point>,
    weights: analysis::Weights,
) -> Result<(Vec<Score>, bool)> {
    let mut destinations: Vec<_> = roads
        .iter()
        .copied()
        .filter(|&p| {
            snapshot
                .get(xz(p))
                .and_then(|f| f.surface)
                .is_some_and(|s| s.ground() == p[1])
        })
        .map(xz)
        .collect();
    let reference = destinations.is_empty();
    if reference {
        // Explicitly labelled reference line for projects without an existing
        // road. Never pass it to the warehouse solver as a real endpoint.
        if let Some(edge) = snapshot
            .cells
            .iter()
            .find(|f| f.surface.is_some())
            .map(|f| f.at[1])
        {
            destinations.extend(
                snapshot
                    .cells
                    .iter()
                    .filter(|f| f.at[1] == edge && f.surface.is_some())
                    .map(|f| f.at),
            );
        }
    }
    if destinations.is_empty() {
        return Ok((vec![], true));
    }
    let mut sites = Vec::with_capacity(snapshot.cells.len());
    for cell in &snapshot.cells {
        let [x, z] = cell.at;
        let Some(surface) = cell.surface else {
            continue;
        };
        let footprint = (-1..=1)
            .flat_map(|dz| (-1..=1).map(move |dx| [x + dx, z + dz]))
            .collect();
        sites.push(Site {
            id: format!("X{x}Z{z}"),
            anchor: [x, surface.ground(), z],
            entrance: [x, z],
            footprint,
        });
    }
    Ok((
        analysis::evaluate(snapshot, &sites, &destinations, weights, || false)?,
        reference,
    ))
}

impl Editor {
    /// The seed fixture and the hand-calculated comparison are explicitly
    /// separate from the live world's 3×3 ground estimates.
    pub fn suitability_report(
        &self,
        token: u64,
        revision: u32,
        scope: Option<Scope>,
        weights: &Weights,
        sample: bool,
    ) -> Result<Report> {
        self.check_planning(token, revision)?;
        let w = weights.checked()?;
        let (facts, roads) = if sample {
            (example()?, BTreeSet::new())
        } else {
            let scope = scope.ok_or("请先框选要分析的范围")?;
            let scene = Scene::new(self, scope)?;
            (scene.facts(scope)?, scene.roads)
        };
        let (scores, reference) = spatial(&facts, &roads, w)?;
        let map: BTreeMap<_, _> = scores
            .iter()
            .map(|s| (xz(s.candidate.anchor), s.total))
            .collect();
        let cells:Vec<_>=facts.cells.iter().map(|f|json!({
            "x":f.at[0],"z":f.at[1],"groundY":f.surface.map(|s|s.ground()),
            "waterY":f.surface.and_then(|s|s.water()),"slope":f.slope,"relief":f.relief,
            "distanceToWater":f.distance_to_water,"protectedConflict":f.protected,"cost":map.get(&f.at)
        })).collect();
        let results = if sample { hand_sample(w)? } else { scores };
        let mut ranked = vec![];
        let mut excluded = vec![];
        let mut seen = BTreeSet::new();
        let mut candidates = vec![];
        for row in &results {
            let c = &row.candidate;
            if let Some(e) = c.conflict {
                if !seen.insert(e.reason) {
                    continue;
                }
            } else if ranked.len() >= 3 {
                continue;
            }
            let label = match c.id.as_str() {
                "A" => "候选 A（河湾平地）".into(),
                "B" => "候选 B（临路微坡）".into(),
                "C" => "候选 C（保护石阶）".into(),
                _ => format!("地基 · {} / {}", c.anchor[0], c.anchor[2]),
            };
            let conflicts: Vec<_> = c
                .conflict
                .iter()
                .map(|e| [e.at[0], c.anchor[1], e.at[1]])
                .collect();
            let view = json!({"id":c.id,"label":label,"anchor":c.anchor,"eligible":row.total.is_some(),
                "distanceCost":row.distance_cost,"earthworkCost":row.earthwork_cost,"totalScore":row.total,
                "excludeCode":c.conflict.map(|e|e.reason),"conflictCoords":conflicts});
            candidates.push(json!({"id":c.id,"label":label,"anchor":c.anchor,"distanceToRoad":c.distance,"earthworkCells":c.earthwork,
                "protectedConflicts":if c.conflict.is_some_and(|e|e.reason=="protected_conflict"){conflicts}else{vec![]}}));
            if row.total.is_some() {
                ranked.push(view)
            } else {
                excluded.push(view)
            }
        }
        let source = if sample {
            "河谷实算热图 · A/B/C 为独立手算对照"
        } else if reference {
            "当前工程 · 3×3 地基 · 无道路，按北侧首行已知列估距"
        } else {
            "当前工程 · 3×3 地基 · 已有道路距离下界"
        };
        Ok(
            json!({"facts":{"snapshotVersion":if sample{1}else{revision},"readOnly":true,
            "coordinateSpace":analysis::COORDINATE_SPACE,"units":{"distance":analysis::DISTANCE_UNIT,"earthwork":"blocks","slope":analysis::SLOPE_UNIT},
            "validRange":{"min":facts.valid_range.min,"max":facts.valid_range.max},
            "readRange":{"min":facts.read_bounds.min,"max":facts.read_bounds.max},
            "dependencies":{"terrain":facts.dependencies.terrain,"protection":facts.dependencies.protection,"roads":facts.dependencies.roads},
            "cells":cells},"candidates":candidates,"source":source,"seed":if sample{1898}else{0},
            "result":{"ok":true,"readOnly":true,"weights":weights,"winnerId":ranked.first().map(|r|&r["id"]),"ranked":ranked,"excluded":excluded}}),
        )
    }
}
