//! Optional, offline QA. Feed two native browser requests on stdin (each
//! prefixed by a u32 LE byte count): open, then an ordinary published window.
//! Set OWF_LOCAL_REVIEW to [] for surface diagnostics or an array of inclusive
//! [[x,y,z],[x,y,z]] bounds to review. Never persist source data or a snapshot.
use owf_formats::structure::{BedrockStructure, CellValue, NbtValue};
use owf_session::editing::extraction::bedrock_copy;
use owf_session::recognition::{Action, Input, Review};
use owf_session::world_browser::{Browser, MAX_OPEN, MAX_WINDOW};
use serde_json::{Value, json};
use std::collections::BTreeMap;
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
            for &center in chunks.iter().step_by(chunks.len().div_ceil(budget).max(1)) {
                let metadata = serde_json::to_vec(&json!({"generation":2,"token":opened.token,"mesh":false,"center":center,"records":[]})).unwrap();
                let mut frame = (metadata.len() as u32).to_le_bytes().to_vec();
                frame.extend(metadata);
                let view = browser.surface(&frame, |_| false).unwrap();
                if view.palette.len() > 5 {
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
    for (i, b) in bounds.into_iter().enumerate() {
        query["generation"] = json!(window.generation + 1 + i as u64);
        query["extract"] = json!({"generation":window.generation,"bounds":b,"subtract":[]});
        let bytes = serde_json::to_vec(&query).unwrap();
        let mut data = (bytes.len() as u32).to_le_bytes().to_vec();
        data.extend(bytes);
        data.extend(&raw[4 + n..]);
        let snapshot = browser.window(&data).unwrap();
        let result = match snapshot.extraction.unwrap() {
            Ok(extracted) => extracted,
            Err(e) => {
                println!("review {}", json!({"bounds":b,"rejected":e}));
                continue;
            }
        };
        let mut payload = serde_json::to_value(result).unwrap();
        // The production classifier consumes the ID before the state suffix.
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
        payload["palette"] = Value::Array(palette.iter().map(|v| v["id"].clone()).collect());
        payload.as_object_mut().unwrap().remove("entities");
        payload.as_object_mut().unwrap().remove("holes");
        let input: Input = serde_json::from_value(payload).unwrap();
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
        let start = std::time::Instant::now();
        match Review::open(input, || false) {
            Err(e) => println!("review {}", json!({"bounds":b,"rejected":e})),
            Ok(review) => {
                let view = review.view();
                let items = &view.candidates;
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
                    .filter(|c| !c.incomplete && c.reasons.is_empty())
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
