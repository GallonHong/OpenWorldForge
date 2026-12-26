//! Optional, offline QA. Feed two native browser requests on stdin (each
//! prefixed by a u32 LE byte count): open, then an ordinary published window.
//! Set OWF_LOCAL_REVIEW to [] for surface diagnostics or an array of inclusive
//! [[x,y,z],[x,y,z]] bounds to review. Never persist source data or a snapshot.
//! The optional OWF_LOCAL_GUIDE input is supplied by p0_scope.py guide.
#[path = "p0_local_recognition/district.rs"]
mod district_qa;
#[path = "p0_local_recognition/pins.rs"]
mod pins;
use owf_formats::structure::{BedrockStructure, CellValue, NbtValue};
use owf_session::editing::extraction::bedrock_copy;
use owf_session::recognition::{Action, Input, Item, Review};
use owf_session::world_browser::{Browser, MAX_OPEN, MAX_WINDOW, Snapshot};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, stdin};

fn request(limit: usize) -> Vec<u8> {
    let mut len = [0u8; 4];
    stdin().read_exact(&mut len).unwrap();
    let len = u32::from_le_bytes(len) as usize;
    assert!((4..=limit).contains(&len));
    let mut bytes = vec![0; len];
    stdin().read_exact(&mut bytes).unwrap();
    bytes
}

// Offline discovery only. Keep the source palette and raw cells out of the
// process transcript. The caller consumes these derived heights in memory.
fn columns(view: &Snapshot, center: [i32; 2]) {
    if std::env::var_os("OWF_LOCAL_COLUMNS").is_none() {
        return;
    }
    let materials: Vec<_> = view
        .palette
        .iter()
        .map(|id| {
            if id.contains("stairs") {
                3
            } else if [
                "bricks",
                "planks",
                "slab",
                "concrete",
                "glass",
                "quartz",
                "terracotta",
                "wool",
                "tiles",
                "copper",
                "sandstone",
            ]
            .iter()
            .any(|v| id.contains(v))
            {
                2
            } else {
                1
            }
        })
        .collect();
    let tiles: Vec<_> = view
        .tiles
        .iter()
        .filter(|t| t.status == "loaded")
        .map(|t| {
            let classes: Vec<_> = t.ids.iter().map(|id| materials[*id as usize]).collect();
            (t.chunk_x, t.chunk_z, &t.top, classes)
        })
        .collect();
    println!("columns {}", json!({"center":center,"tiles":tiles}));
}

#[test]
#[ignore = "local only: provide OWF_LOCAL_REVIEW and two native IPC requests on stdin"]
fn review_loaded_window() {
    let bounds: Vec<[[i32; 3]; 2]> =
        serde_json::from_str(&std::env::var("OWF_LOCAL_REVIEW").unwrap()).unwrap();
    assert!(bounds.len() <= 16);
    let browser = Browser::default();
    let opened = browser.open(&request(MAX_OPEN)).unwrap();
    if let Ok(chunks) = browser.surface_index(opened.token) {
        if let Ok(var) = std::env::var("OWF_LOCAL_SURVEY") {
            let budget: usize = var.parse().unwrap();
            assert!((1..=256).contains(&budget));
            let mut sampled = vec![];
            let centers: Vec<[i32; 2]> = match std::env::var("OWF_LOCAL_CENTERS") {
                Ok(raw) => serde_json::from_str(&raw).unwrap(),
                Err(_) => chunks
                    .iter()
                    .step_by(chunks.len().div_ceil(budget).max(1))
                    .copied()
                    .collect(),
            };
            assert!(centers.len() <= budget);
            for center in centers {
                let metadata = serde_json::to_vec(&json!({"generation":2,"token":opened.token,"mesh":false,"center":center,"records":[]})).unwrap();
                let mut frame = (metadata.len() as u32).to_le_bytes().to_vec();
                frame.extend(metadata);
                let view = browser.surface(&frame, |_| false).unwrap();
                if view.palette.len() > 5 {
                    columns(&view, center);
                    let high = view.tiles.iter().flat_map(|t| &t.top).max().copied();
                    sampled.push((view.palette.len(), center, high));
                }
            }
            sampled.sort_unstable_by_key(|v| std::cmp::Reverse(v.0));
            println!(
                "index {}",
                json!({"nontrivial":sampled.len(),"sample":sampled.iter().take(12).collect::<Vec<_>>()})
            );
        }
        println!(
            "index {}",
            json!({"total":chunks.len(),"median":chunks.get(chunks.len()/2)})
        );
    }
    let raw = request(MAX_WINDOW);
    let window = browser.window(&raw).unwrap();
    if let Ok(plan) = std::env::var("OWF_LOCAL_DISTRICT") {
        district_qa::check(&browser, &plan);
        browser.close(opened.token).unwrap();
        return;
    }
    let mut status = BTreeMap::new();
    let mut heights = BTreeMap::new();
    for tile in &window.tiles {
        *status
            .entry(tile.diagnostic.unwrap_or(tile.status))
            .or_insert(0usize) += 1;
        for &h in &tile.top {
            if h != i32::MIN {
                *heights.entry(h).or_insert(0usize) += 1;
            }
        }
    }
    let mut ranks: Vec<_> = heights.into_iter().collect();
    ranks.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    let mut ordered = opened.regions;
    ordered.truncate(5);
    println!(
        "surface {}",
        json!({"regions":ordered,"tiles":status,"heights":ranks.iter().take(6).collect::<Vec<_>>(),"paletteSize":window.palette.len()})
    );
    let n = u32::from_le_bytes(raw[..4].try_into().unwrap()) as usize;
    let mut query: Value = serde_json::from_slice(&raw[4..4 + n]).unwrap();
    if std::env::var_os("OWF_LOCAL_SURVEY").is_none() {
        columns(
            &window,
            serde_json::from_value(query["center"].clone()).unwrap(),
        );
    }
    let mut reference = None;
    let guide: Option<Trial> = std::env::var("OWF_LOCAL_GUIDE")
        .ok()
        .map(|s| serde_json::from_str(&s).unwrap());
    for (i, b) in bounds.into_iter().enumerate() {
        query["generation"] = json!(window.generation + 1 + 2 * i as u64);
        query["extract"] = json!({"generation":window.generation,"bounds":b,"subtract":[]});
        let mode = std::env::var("OWF_LOCAL_MODE").ok();
        if let Some(m) = &mode {
            assert!(matches!(m.as_str(), "lossless" | "building" | "training"));
            query["extract"]["mode"] = json!(m);
            query["extract"]["geometry"] = json!(true);
        }
        if let Some(trial) = &guide
            && trial.omit_shared
        {
            let point = trial.shared[0];
            query["extract"]["subtract"] = json!([[point, point]]);
        }
        let bytes = serde_json::to_vec(&query).unwrap();
        let mut data = (bytes.len() as u32).to_le_bytes().to_vec();
        data.extend(bytes);
        data.extend(&raw[4 + n..]);
        let snapshot = browser.window(&data).unwrap();
        let result = match snapshot.extraction.unwrap() {
            Ok(extracted) => extracted,
            Err(e) => {
                println!("review {}", json!({"bounds":b,"rejected":e}));
                if std::env::var_os("OWF_LOCAL_OBSERVE").is_some() {
                    observe(&browser, &mut query, &raw[4 + n..]);
                }
                continue;
            }
        };
        let mut payload = serde_json::to_value(result).unwrap();
        let restricted: BTreeSet<_> = payload["restricted"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|row| row[0].as_u64().unwrap() as usize)
            .collect();
        if mode.is_some() && query["records"] != json!([]) {
            println!(
                "migration {}",
                json!({"restricted":restricted.len(),"kept":payload["entities"].as_array().map_or(0,Vec::len)})
            );
        } else if mode.is_some() {
            let count = |key: &str| payload[key].as_array().map_or(0, Vec::len);
            let mut blocking = BTreeMap::new();
            for pair in payload["restricted"].as_array().into_iter().flatten() {
                *blocking.entry(pair[1].as_str().unwrap()).or_insert(0usize) += 1;
            }
            let transfer = bedrock_copy(serde_json::from_value(payload.clone()).unwrap());
            let mut verified = false;
            if let Ok(bytes) = &transfer {
                let copy = BedrockStructure::from_bytes(bytes, Default::default()).unwrap();
                assert_eq!(copy.origin(), b[0]);
                let size: [i32; 3] = serde_json::from_value(payload["size"].clone()).unwrap();
                for cell in payload["cells"].as_array().unwrap() {
                    let i = cell[0].as_i64().unwrap() as i32;
                    let pos = [
                        b[0][0] + i % size[0],
                        b[0][1] + i / size[0] / size[2],
                        b[0][2] + i / size[0] % size[2],
                    ];
                    let CellValue::Palette(id) = copy.get_cell(pos).unwrap().primary else {
                        panic!("missing observed block")
                    };
                    assert!(
                        payload["palette"][cell[1].as_u64().unwrap() as usize]["id"]
                            == copy.palette()[id].name()
                    );
                }
                verified = true;
            }
            println!(
                "migration {}",
                json!({"types":count("entityTypes"),"kept":count("entities"),"stripped":count("stripped"),"blocked":blocking,"verified":verified,"copyError":transfer.err()})
            );
        }
        // Material rules read the ID. Stair traversal also needs the original orientation.
        let palette = payload["palette"].as_array().unwrap();
        let mut structural = 0usize;
        let mut glass = 0usize;
        let mut doors = 0usize;
        for cell in payload["cells"].as_array().unwrap() {
            let s = palette[cell[1].as_u64().unwrap() as usize]["id"]
                .as_str()
                .unwrap();
            structural += usize::from(
                ["stairs", "planks", "bricks", "concrete", "slab", "quartz"]
                    .iter()
                    .any(|id| s.contains(id)),
            );
            glass += usize::from(s.contains("glass"));
            doors += usize::from(s.ends_with("_door"));
        }
        let brushes = payload["palette"].clone();
        let no_entities = payload["entities"].as_array().unwrap().is_empty();
        payload["palette"] = Value::Array(
            palette
                .iter()
                .map(|v| {
                    let id = v["id"].as_str().unwrap();
                    if !id.ends_with("_stairs") {
                        return v["id"].clone();
                    }
                    let fields = v["properties"]
                        .as_object()
                        .into_iter()
                        .flatten()
                        .map(|(k, value)| {
                            format!(
                                "{k}={}",
                                value
                                    .as_str()
                                    .map_or_else(|| value.to_string(), str::to_owned)
                            )
                        })
                        .collect::<Vec<_>>();
                    json!(format!("{id}[{}]", fields.join(",")))
                })
                .collect(),
        );
        payload
            .as_object_mut()
            .unwrap()
            .retain(|k, _| matches!(k.as_str(), "min" | "size" | "cells" | "palette"));
        let input: Input = serde_json::from_value(payload).unwrap();
        if let Some(trial) = &guide {
            guided_trial(&input, trial);
            continue;
        }
        let plane = (input.size[0] * input.size[2]) as usize;
        let mut density = vec![0; input.size[1] as usize];
        for &(i, id) in &input.cells {
            density[i / plane] += usize::from(id > 0);
        }
        let bottom: Vec<_> = density.iter().take(8).map(|n| n * 100 / plane).collect();
        if query["records"] == json!([])
            && no_entities
            && std::env::var_os("OWF_LOCAL_PROP").is_some()
        {
            prop_trial(&input, &brushes);
        }
        let audit = std::env::var_os("OWF_LOCAL_AUDIT").map(|_| {
            let mut grid = vec![usize::MAX; plane * input.size[1] as usize];
            for &(i, id) in &input.cells {
                grid[i] = id;
            }
            (input.min, input.size, grid, input.palette.clone())
        });
        let start = std::time::Instant::now();
        match Review::open(input, || false) {
            Err(e) => println!(
                "review {}",
                json!({"bounds":b,"rejected":e,"stage":"recognition"})
            ),
            Ok(mut review) => {
                let view = review.view();
                let items = &view.candidates;
                if std::env::var_os("OWF_LOCAL_PINS").is_some() {
                    println!("pins {}", pins::compare(&mut review, items));
                }
                if let Some((min, size, grid, palette)) = audit {
                    for item in items
                        .iter()
                        .filter(|c| c.parent.is_none() && !c.incomplete && c.reasons.is_empty())
                    {
                        audit_root(min, size, &grid, &palette, item, items, &mut reference);
                    }
                }
                let mut counts = BTreeMap::new();
                let mut reasons = BTreeMap::new();
                for item in items {
                    *counts.entry(item.kind.as_str()).or_insert(0usize) += 1;
                    for reason in &item.reasons {
                        *reasons.entry(reason).or_insert(0usize) += 1;
                    }
                }
                let ready = items
                    .iter()
                    .filter(|c| {
                        !c.incomplete
                            && c.reasons.is_empty()
                            && c.cells.iter().all(|i| !restricted.contains(i))
                    })
                    .count();
                println!(
                    "review {}",
                    json!({"bounds":b,"basePct":bottom,"grounded":items.iter().filter(|t| t.evidence.iter().any(|e|e.starts_with("连续基底"))).count(),"structural":structural,"glass":glass,"doors":doors,"counts":counts,"ready":ready,"pending":items.len()-ready,"incomplete":items.iter().filter(|c|c.incomplete).count(),"reasons":reasons,"elapsedMs":start.elapsed().as_millis()})
                );
            }
        }
    }
    browser.close(opened.token).unwrap();
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Trial {
    positive: Vec<[i32; 3]>,
    negative: Vec<[i32; 3]>,
    shared: Vec<[i32; 3]>,
    focus: Option<[i32; 3]>,
    #[serde(default)]
    clipped: bool,
    #[serde(default)]
    omit_shared: bool,
}

// These are actual strict window slots. Unknown cells must never acquire an
// invented material, even when a caller points at the edge of the window.
fn guided_trial(src: &Input, trial: &Trial) {
    let slot = |p: [i32; 3]| {
        let [x, y, z] = [0, 1, 2].map(|a| {
            let c = p[a] - src.min[a];
            assert!(
                (0..src.size[a]).contains(&c),
                "Point outside the test bounds"
            );
            c
        });
        (x + src.size[0] * (z + src.size[2] * y)) as usize
    };
    let input = |history| Input {
        min: src.min,
        size: src.size,
        cells: src.cells.clone(),
        palette: src.palette.clone(),
        history,
    };
    let mut review = Review::open(input(vec![]), || false).unwrap();
    let start = review.view();
    let cmd = Action {
        op: "guide".into(),
        automatic: true,
        slots: trial.positive.iter().copied().map(slot).collect(),
        negative: trial.negative.iter().copied().map(slot).collect(),
        shared: trial.shared.iter().copied().map(slot).collect(),
        ..Default::default()
    };
    assert!(cmd.slots.len() >= 2 && !cmd.shared.is_empty() && !cmd.negative.is_empty());
    if trial.omit_shared {
        let hole = cmd.shared[0];
        assert!(!src.cells.iter().any(|c| c.0 == hole));
        for role in 0..3 {
            let mut invalid = cmd.clone();
            invalid.shared.clear();
            match role {
                0 => invalid.slots.push(hole),
                1 => invalid.negative.push(hole),
                _ => invalid.shared.push(hole),
            }
            assert!(review.apply(start.revision, invalid, || false).is_err());
            assert!(
                serde_json::to_value(review.view()).unwrap()
                    == serde_json::to_value(&start).unwrap()
            );
        }
        println!("guide {}", json!({"rejectedMissingRoles":3}));
        return;
    }
    let direct = review.apply(start.revision, cmd.clone(), || false).unwrap();
    assert!(direct.candidates.len() == start.candidates.len() + 1);
    assert!(direct.candidates[..start.candidates.len()] == start.candidates);
    let mask = direct.candidates.last().unwrap();
    let has = |s: &usize| mask.cells.binary_search(s).is_ok();
    assert!(cmd.slots.iter().chain(&cmd.shared).all(has) && !cmd.negative.iter().any(has));
    assert!(mask.incomplete == trial.clipped && !mask.manual && !mask.reasons.is_empty());
    assert!(
        review
            .mask_trace(&mask.id, direct.revision, || false)
            .is_err()
    );
    let action = |op: &str, slots: Vec<usize>| Action {
        op: op.into(),
        ids: vec![mask.id.clone()],
        slots,
        ..Default::default()
    };
    let reject = |review: &mut Review, a: Action| {
        let before = review.view();
        assert!(review.apply(before.revision, a, || false).is_err());
        assert!(
            serde_json::to_value(review.view()).unwrap() == serde_json::to_value(before).unwrap()
        );
    };
    reject(
        &mut review,
        Action {
            automatic: true,
            ..action("confirm", vec![])
        },
    );
    reject(&mut review, action("subtract", vec![cmd.slots[0]]));
    reject(&mut review, action("subtract", vec![cmd.shared[0]]));
    reject(&mut review, action("add", vec![cmd.negative[0]]));
    reject(
        &mut review,
        Action {
            negative: vec![cmd.slots[0]],
            ..cmd.clone()
        },
    );
    let air = src.cells.iter().find(|c| c.1 == 0).unwrap().0;
    reject(
        &mut review,
        Action {
            shared: vec![air],
            ..cmd.clone()
        },
    );
    if trial.clipped {
        reject(&mut review, action("confirm", vec![]));
        println!(
            "guide {}",
            json!({"members":mask.cells.len(),"incomplete":true,"pending":true,"manualRejected":true})
        );
        return;
    }

    // Reuse the ordinary prior on this snapshot. No desired geometry is
    // passed into the solver. The baseline is a comparison, not ground truth.
    let reference = if let Some(p) = trial.focus {
        let f = Review::open(
            input(vec![Action {
                op: "focus".into(),
                slots: vec![slot(p)],
                ..Default::default()
            }]),
            || false,
        )
        .unwrap()
        .view();
        f.candidates.into_iter().next()
    } else {
        start
            .candidates
            .iter()
            .find(|c| {
                c.parent.is_none()
                    && !c.incomplete
                    && c.reasons.is_empty()
                    && c.cells.contains(&cmd.slots[0])
            })
            .cloned()
    }
    .expect("Expected a complete source candidate");
    assert!(!reference.incomplete && reference.reasons.is_empty());
    let a: BTreeSet<_> = reference.cells.iter().collect();
    let b: BTreeSet<_> = mask.cells.iter().collect();
    let diff = json!({"reference":a.len(),"added":b.difference(&a).count(),"missing":a.difference(&b).count()});

    // Start again from a single pin. Refinement replaces the previous
    // prompt, using the same id. Reverse the positive pins as a control.
    let mut r = Review::open(input(vec![]), || false).unwrap();
    let first = r
        .apply(
            start.revision,
            Action {
                op: "guide".into(),
                automatic: true,
                slots: vec![cmd.slots[0]],
                ..Default::default()
            },
            || false,
        )
        .unwrap();
    let single = first.candidates.last().unwrap();
    let mut refine = cmd;
    refine.ids = vec![single.id.clone()];
    refine.slots.reverse();
    let second = r.apply(first.revision, refine.clone(), || false).unwrap();
    let guided = second.candidates.last().unwrap();
    assert!(
        second.candidates.len() == direct.candidates.len()
            && second.candidates[..start.candidates.len()] == start.candidates
    );
    assert!(
        guided.id == single.id
            && guided.cells == mask.cells
            && !guided.incomplete
            && !guided.manual
            && !guided.reasons.is_empty()
    );
    let step = |op: &str| Action {
        op: op.into(),
        ..Default::default()
    };
    let undo = r.apply(second.revision, step("undo"), || false).unwrap();
    assert!(undo.candidates == first.candidates);
    let redo = r.apply(undo.revision, step("redo"), || false).unwrap();
    assert!(redo.candidates == second.candidates);
    assert!(
        Review::open(input(redo.history.clone()), || false)
            .unwrap()
            .view()
            .candidates
            == second.candidates
    );
    assert!(r.mask_trace(&single.id, redo.revision, || false).is_err());

    // A simulated manual action, never persisted to an asset library.
    let confirmed = r
        .apply(
            redo.revision,
            Action {
                ids: vec![single.id.clone()],
                ..step("confirm")
            },
            || false,
        )
        .unwrap();
    let trace = serde_json::to_value(
        r.mask_trace(&single.id, confirmed.revision, || false)
            .unwrap(),
    )
    .unwrap();
    assert!(trace["confirmedSlots"] == json!(mask.cells));
    let pins = &trace["steps"][1];
    assert!(pins["source"] == "automatic" && trace["steps"][2]["source"] == "human");
    assert!(pins["positive"] == json!(trial.positive.iter().rev().collect::<Vec<_>>()));
    assert!(pins["negative"] == json!(trial.negative) && pins["shared"] == json!(trial.shared));
    reject(&mut r, refine);
    println!(
        "guide {}",
        json!({"single":single.cells.len(),"singleMatches":single.cells==mask.cells,"members":mask.cells.len(),"diff":diff,
        "incomplete":false,"pending":true,"refined":true,"replayed":true,"traceVerified":true})
    );
}

// Compare the actual member sets across nested windows. Dimensions and
// counts alone cannot detect a shifted footprint or an unrelated structure.
fn audit_root(
    min: [i32; 3],
    size: [i32; 3],
    grid: &[usize],
    palette: &[String],
    item: &Item,
    items: &[Item],
    reference: &mut Option<BTreeSet<[i32; 3]>>,
) {
    let [w, _, d] = size.map(|v| v as usize);
    let plane = w * d;
    let point = |i: usize| {
        [
            min[0] + (i % w) as i32,
            min[1] + (i / plane) as i32,
            min[2] + (i / w % d) as i32,
        ]
    };
    let members: BTreeSet<_> = item.cells.iter().map(|&i| point(i)).collect();
    let lo = [0, 1, 2].map(|a| members.iter().map(|p| p[a]).min().unwrap());
    let hi = [0, 1, 2].map(|a| members.iter().map(|p| p[a]).max().unwrap());
    let mut floors = BTreeMap::new();
    let mut doors = 0;
    let mut glass = 0;
    let mut roof = 0;
    let mut outside = 0;
    let mut greenery = 0;
    let mut outside_layers = BTreeMap::new();
    let mut thin_parts = 0;
    let mut door_columns = BTreeMap::<_, Vec<_>>::new();
    let mut cut = 0;
    for &i in &item.cells {
        let p = point(i);
        let name = &palette[grid[i]];
        doors += usize::from(name.ends_with("_door"));
        if name.ends_with("_door") {
            door_columns.entry((p[0], p[2])).or_default().push(p[1]);
        }
        thin_parts += usize::from(name.ends_with("_wall") || name.ends_with("_fence"));
        glass += usize::from(name.contains("glass"));
        *floors.entry(p[1] - lo[1]).or_insert(0usize) += 1;
        if p[1] == lo[1] {
            // Two explicit air cells with a higher member in this column.
            if hi[1] - lo[1] >= 3
                && grid[i + plane] == 0
                && grid[i + 2 * plane] == 0
                && (lo[1] + 3..=hi[1]).any(|y| members.contains(&[p[0], y, p[2]]))
            {
                roof += 1;
            }
            continue;
        }
        for (a, delta) in [(0, -1), (0, 1), (1, 1), (2, -1), (2, 1)] {
            let mut q = p;
            q[a] += delta;
            if members.contains(&q) {
                continue;
            }
            if q[a] < min[a] || q[a] >= min[a] + size[a] {
                cut += 1;
                continue;
            }
            let [x, y, z] = [0, 1, 2].map(|k| (q[k] - min[k]) as usize);
            match grid[x + w * (z + d * y)] {
                usize::MAX => cut += 1,
                0 => {}
                id => {
                    outside += 1;
                    *outside_layers.entry(q[1] - lo[1]).or_insert(0usize) += 1;
                    let block = palette[id].split(':').next_back().unwrap();
                    greenery += usize::from(
                        block.ends_with("_leaves")
                            || matches!(
                                block,
                                "leaves" | "leaves2" | "vine" | "short_grass" | "tall_grass"
                            ),
                    );
                }
            }
        }
    }
    let first = reference.get_or_insert_with(|| members.clone());
    let paired = door_columns
        .values()
        .filter(|ys| ys.len() == 2 && ys[0].abs_diff(ys[1]) == 1)
        .count();
    let other_roots: BTreeSet<_> = items
        .iter()
        .filter(|r| r.parent.is_none() && r.id != item.id)
        .flat_map(|r| r.cells.iter().copied())
        .collect();
    let ready_roots: BTreeSet<_> = items
        .iter()
        .filter(|r| r.parent.is_none() && r.id != item.id && !r.incomplete && r.reasons.is_empty())
        .flat_map(|r| r.cells.iter().copied())
        .collect();
    if std::env::var_os("OWF_LOCAL_RELATION").is_some() {
        // Only the parent driver consumes these positions, in memory. Never
        // write a member list or a coordinate to a public report.
        println!("relation {}", json!({"origin":lo,"members":members}));
    }
    println!(
        "audit {}",
        json!({"members":members.len(),"size":([0,1,2].map(|a|hi[a]-lo[a]+1)),
        "rootsOverlap":item.cells.iter().filter(|i|other_roots.contains(i)).count(),
        "readyRootsOverlap":item.cells.iter().filter(|i|ready_roots.contains(i)).count(),
        "pairedDoorColumns":paired,"fencesAndWalls":thin_parts,"contactLayers":outside_layers,
        "layers":floors,"doors":doors,"glass":glass,"coveredHeadroom":roof,"unknownFacesAboveBase":cut,
        "adjacentNonmembersAboveBase":outside,"greeneryFaces":greenery,
        "symmetricDifference":members.symmetric_difference(first).count()})
    );
}

// Only called after strict extraction failed. The driver pipes the local
// occupancy mask and candidate references to the desktop's describeObservation
// in memory. Never send names, palette states, source bytes or entity payloads.
fn observe(browser: &Browser, query: &mut Value, body: &[u8]) {
    query["generation"] = json!(query["generation"].as_u64().unwrap() + 1);
    query["extract"]["observe"] = json!(true);
    let header = serde_json::to_vec(query).unwrap();
    let mut data = (header.len() as u32).to_le_bytes().to_vec();
    data.extend(header);
    data.extend(body);
    let snapshot = browser.window(&data).unwrap();
    assert!(snapshot.extraction.is_none());
    let value = match snapshot.observation.unwrap() {
        Ok(data) => serde_json::to_value(data).unwrap(),
        Err(_) => {
            println!("observation {}", json!({"rejected":true}));
            return;
        }
    };
    let input = Input {
        min: serde_json::from_value(value["min"].clone()).unwrap(),
        size: serde_json::from_value(value["size"].clone()).unwrap(),
        palette: value["palette"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap().into())
            .collect(),
        cells: serde_json::from_value(value["cells"].clone()).unwrap(),
        history: vec![],
    };
    let blocked: Vec<(usize, String)> = serde_json::from_value(value["blocked"].clone()).unwrap();
    let holes: Vec<usize> = serde_json::from_value(value["holes"].clone()).unwrap();
    let mut seen = vec![false; input.size.iter().product::<i32>() as usize];
    for slot in input
        .cells
        .iter()
        .map(|c| c.0)
        .chain(holes)
        .chain(blocked.iter().map(|b| b.0))
    {
        assert!(!std::mem::replace(&mut seen[slot], true));
    }
    assert!(seen.into_iter().all(|v| v));
    let solid: Vec<_> = input
        .cells
        .iter()
        .filter_map(|&(s, i)| (i != 0).then_some(s))
        .collect();
    let result = Review::open(input, || false);
    let candidates = result
        .as_ref()
        .map(|r| r.view().candidates)
        .unwrap_or_default();
    println!(
        "observation {}",
        json!({
            "min":value["min"],"size":value["size"],"blocked":blocked,"solid":solid,
            "candidates":candidates.iter().map(|c|json!({"name":c.kind,"cells":c.cells,"incomplete":c.incomplete,"parent":c.parent,"reasons":c.reasons})).collect::<Vec<_>>(),
            "scanFailed": result.is_err()
        })
    );
}

// Optional Bedrock focus trial. Only accept a complete, free-standing
// assembly: all external neighbours except its support must be observed air.
fn prop_trial(src: &Input, brushes: &Value) {
    let [w, h, d] = src.size.map(|n| n as usize);
    let plane = w * d;
    let mut grid = vec![usize::MAX; w * h * d];
    for &(s, id) in &src.cells {
        grid[s] = id;
    }
    let point = |s: usize| [s % w, s / plane, (s / w) % d];
    let mut attempts = 0;
    let mut rejected = std::collections::BTreeSet::new();
    for &(seed, id) in &src.cells {
        if attempts >= 24 {
            break;
        }
        if id == 0
            || seed < plane
            || grid[seed - plane] == 0
            || ![
                "fence",
                "wall",
                "bars",
                "lamp",
                "lantern",
                "stairs",
                "slab",
                "chain",
                "rod",
                "glowstone",
            ]
            .iter()
            .any(|m| src.palette[id].contains(m))
        {
            continue;
        }
        let origin = point(seed);
        if (0..3).any(|a| origin[a] < 2 || origin[a] + 2 >= src.size[a] as usize) {
            continue;
        }
        // Ignore flat paving and long walls when choosing a point. The
        // classifier itself receives just the original snapshot and slot.
        if [seed - 1, seed + 1, seed - w, seed + w]
            .iter()
            .filter(|&&s| grid[s] == 0)
            .count()
            < 2
        {
            continue;
        }
        attempts += 1;
        let trial = Input {
            min: src.min,
            size: src.size,
            palette: src.palette.clone(),
            cells: src.cells.clone(),
            history: vec![Action {
                op: "focus".into(),
                slots: vec![seed],
                ..Default::default()
            }],
        };
        let Ok(review) = Review::open(trial, || false) else {
            continue;
        };
        for t in review.view().candidates {
            if t.incomplete || !t.reasons.is_empty() || !(2..=128).contains(&t.cells.len()) {
                continue;
            }
            let lo = [0, 1, 2].map(|a| t.cells.iter().map(|&i| point(i)[a]).min().unwrap());
            let hi = [0, 1, 2].map(|a| t.cells.iter().map(|&i| point(i)[a]).max().unwrap());
            if lo[1] == hi[1]
                || t.cells.iter().any(|&i| {
                    let below = i - plane;
                    [i - 1, i + 1, i - w, i + w, below, i + plane]
                        .into_iter()
                        .any(|j| {
                            if j == below && point(i)[1] == lo[1] {
                                return matches!(grid[j], 0 | usize::MAX);
                            }
                            grid[j] != 0 && t.cells.binary_search(&j).is_err()
                        })
                })
            {
                continue;
            }
            let size = [0, 1, 2].map(|a| hi[a] - lo[a] + 1);
            let min = [0, 1, 2].map(|a| src.min[a] + lo[a] as i32);
            let mut cells = vec![];
            let mut holes = vec![];
            for y in lo[1]..=hi[1] {
                for z in lo[2]..=hi[2] {
                    for x in lo[0]..=hi[0] {
                        let i = x + w * (z + d * y);
                        let local = cells.len() + holes.len();
                        if t.cells.binary_search(&i).is_ok() {
                            cells.push((local, grid[i]));
                        } else {
                            holes.push(local);
                        }
                    }
                }
            }
            let request =
                json!({"min":min,"size":size,"palette":brushes,"cells":cells,"holes":holes});
            let bytes = match bedrock_copy(serde_json::from_value(request).unwrap()) {
                Ok(bytes) => bytes,
                Err(reason) => {
                    if rejected.insert(t.cells.clone()) {
                        println!(
                            "prop {}",
                            json!({"rejected":reason,"members":t.cells.len(),"size":size})
                        );
                    }
                    continue;
                }
            };
            let copy = BedrockStructure::from_bytes(&bytes, Default::default()).unwrap();
            assert!(copy.origin() == min);
            for i in 0..cells.len() + holes.len() {
                let local = [i % size[0], i / size[0] / size[2], (i / size[0]) % size[2]];
                let pos = [0, 1, 2].map(|a| min[a] + local[a] as i32);
                let got = copy.get_cell(pos).unwrap().primary;
                if holes.binary_search(&i).is_ok() {
                    assert!(matches!(got, CellValue::Unspecified));
                    continue;
                }
                let CellValue::Palette(id) = got else {
                    panic!("missing member");
                };
                let state = &copy.palette()[id];
                let original = &brushes[cells[cells.binary_search_by_key(&i, |v| v.0).unwrap()].1];
                assert!(original["id"] == state.name());
                let props = state.states().unwrap_or_default();
                assert_eq!(
                    props.len(),
                    original["properties"].as_object().map_or(0, |v| v.len())
                );
                for (k, v) in props {
                    let expected = &original["properties"][k];
                    assert!(match v {
                        NbtValue::Byte(n) => expected == &json!(*n != 0),
                        NbtValue::Int(n) => expected == &json!(n),
                        NbtValue::String(s) => expected == s,
                        _ => false,
                    });
                }
            }
            println!(
                "prop {}",
                json!({"attempts":attempts,"seed":([0,1,2].map(|i|src.min[i]+origin[i] as i32)),"members":cells.len(),"holes":holes.len(),"size":size,"bytes":bytes.len(),"verified":true})
            );
            return;
        }
    }
    println!("prop {}", json!({"attempts":attempts,"verified":false}));
}
