//! The Python adapter sends the ordinary open/window requests followed by
//! one native observation request per desktop-planned tile. There is no
//! independent recognizer here. All reports omit source positions and states.
use super::{Browser, MAX_WINDOW, request};
use owf_session::district::{ObservationTile, inspect};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Instant};

type Point = [i32; 3];

fn state(brush: &Value) -> String {
    // Match extraction/brushState: stable property order and native values.
    let mut id = brush["id"].as_str().unwrap().to_owned();
    if let Some(props) = brush["properties"].as_object().filter(|p| !p.is_empty()) {
        let mut entries = props.iter().collect::<Vec<_>>();
        entries.sort_by_key(|(k, _)| *k);
        id.push('[');
        for (i, (k, v)) in entries.into_iter().enumerate() {
            if i > 0 {
                id.push(',');
            }
            id.push_str(k);
            id.push('=');
            if let Some(s) = v.as_str() {
                id.push_str(s);
            } else {
                id.push_str(&v.to_string());
            }
        }
        id.push(']');
    }
    id
}

fn tile(v: Value) -> Value {
    let size: Point = serde_json::from_value(v["size"].clone()).unwrap();
    let n = size.iter().product::<i32>() as usize;
    assert!((1..=65_536).contains(&n));
    let mut values = vec![i32::MIN; n];
    let palette: Vec<_> = v["palette"].as_array().unwrap().iter().map(state).collect();
    let mut set = |i: usize, id: i32| {
        assert!(
            i < n && values[i] == i32::MIN,
            "overlapping or invalid source slots"
        );
        values[i] = id;
    };
    for pair in v["cells"].as_array().unwrap() {
        let index = pair[1].as_u64().unwrap() as usize;
        assert!(index < palette.len());
        set(pair[0].as_u64().unwrap() as usize, index as i32);
    }
    for hole in v["holes"].as_array().unwrap() {
        set(hole.as_u64().unwrap() as usize, -1);
    }
    for pair in v["blocked"].as_array().unwrap() {
        set(pair[0].as_u64().unwrap() as usize, -2);
    }
    assert!(!values.contains(&i32::MIN), "missing observation category");
    let restricted: Vec<_> = v["restricted"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| p[0].as_u64().unwrap() as usize)
        .collect();
    json!({"min":v["min"],"size":size,"palette":palette,"values":values,"restricted":restricted})
}

fn decode(tiles: &[Value]) -> Vec<ObservationTile> {
    tiles
        .iter()
        .map(|v| serde_json::from_value(v.clone()).unwrap())
        .collect()
}

pub(super) fn check(browser: &Browser, plan: &str) {
    let plan: Value = serde_json::from_str(plan).unwrap();
    let bounds: [Point; 2] = serde_json::from_value(plan["bounds"].clone()).unwrap();
    let total = plan["tiles"].as_u64().unwrap() as usize;
    assert!((2..=64).contains(&total));
    let volume = (0..3)
        .map(|k| bounds[1][k] - bounds[0][k] + 1)
        .product::<i32>() as usize;
    assert!((65_537..=1_000_000).contains(&volume));
    let started = Instant::now();
    let mut tiles = Vec::new();
    let mut samples = 0;
    for index in 0..total {
        let raw = request(MAX_WINDOW);
        let snapshot = match browser.window(&raw) {
            Ok(snapshot) => snapshot,
            Err(_) => {
                println!(
                    "district {}",
                    json!({"rejected":"window","tile":index+1,"tiles":total})
                );
                return;
            }
        };
        assert!(snapshot.extraction.is_none());
        let Ok(observation) = snapshot.observation.expect("expected native observation") else {
            println!(
                "district {}",
                json!({"rejected":"observation","tile":index+1,"tiles":total})
            );
            return;
        };
        let encoded = tile(serde_json::to_value(observation).unwrap());
        samples += encoded["values"].as_array().unwrap().len();
        assert!(samples <= 2_000_000);
        tiles.push(encoded);
    }
    let source_ms = started.elapsed().as_millis();
    let ordered = decode(&tiles);
    let timer = Instant::now();
    let first = inspect(bounds, ordered, || false);
    let inspect_ms = timer.elapsed().as_millis();
    let mut reverse = decode(&tiles);
    reverse.reverse();
    let second = inspect(bounds, reverse, || false);
    assert!(
        serde_json::to_value(&first).unwrap() == serde_json::to_value(second).unwrap(),
        "district inspection differs on reversing observations"
    );
    let result = match first {
        Ok(value) => value,
        Err(reason) => {
            println!(
                "district {}",
                json!({"rejected":"inspection","tiles":total,"orderStable":true,
                "overlapConflict":reason.contains("重叠"),"budget":reason.contains("预算")})
            );
            return;
        }
    };
    assert_eq!(result.tiles, total);
    assert_eq!(result.known + result.holes + result.blocked, volume);
    assert_eq!(result.overlap, samples - volume);
    assert!(result.overlap > 0);
    // A bounding box that cannot fit in a single observed tile is evidence
    // of a cross-seam proposal. It says nothing about semantic accuracy.
    let spans: Vec<(Point, Point)> = tiles
        .iter()
        .map(|v| {
            (
                serde_json::from_value(v["min"].clone()).unwrap(),
                serde_json::from_value(v["size"].clone()).unwrap(),
            )
        })
        .collect();
    let mut crosses_seam = 0;
    let mut distinct = std::collections::BTreeSet::new();
    let mut kinds = BTreeMap::new();
    let mut complete_roots = Vec::new();
    let mut clear_roots = Vec::new();
    for item in &result.items {
        *kinds.entry(item.kind.as_str()).or_insert(0usize) += 1;
        assert!(
            (0..3).all(|i| item.bounds[0][i] >= bounds[0][i] && item.bounds[1][i] <= bounds[1][i])
        );
        if item.kind == "building" && item.parent.is_none() && !item.incomplete {
            complete_roots.push(item.count);
            if item.notes.is_empty() && item.restricted == 0 {
                clear_roots.push(item.count);
                distinct.insert(item.bounds);
                if !spans.iter().any(|(min, size)| {
                    (0..3).all(|i| {
                        item.bounds[0][i] >= min[i] && item.bounds[1][i] < min[i] + size[i]
                    })
                }) {
                    crosses_seam += 1;
                }
            }
        }
    }
    let mut polls = 0usize;
    assert!(
        inspect(bounds, decode(&tiles), || {
            polls += 1;
            polls >= 4
        })
        .is_err_and(|e| e.contains("取消"))
    );
    assert!(polls >= 4);
    // The second planned tile starts inside the first one's overlap strip.
    // Mutate the diagnostic copy only, never the source or a native request.
    let a: Point = serde_json::from_value(tiles[0]["min"].clone()).unwrap();
    let size: Point = serde_json::from_value(tiles[0]["size"].clone()).unwrap();
    let b: Point = serde_json::from_value(tiles[1]["min"].clone()).unwrap();
    assert!((0..3).all(|i| (a[i]..a[i] + size[i]).contains(&b[i])));
    let original = tiles[1]["values"][0].as_i64().unwrap();
    tiles[1]["values"][0] = json!(if original == -1 { 0 } else { -1 });
    tiles[1]["restricted"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s.as_u64() != Some(0));
    assert!(inspect(bounds, decode(&tiles), || false).is_err_and(|e| e.contains("重叠")));
    println!(
        "district {}",
        json!({"volume":volume,"tiles":total,"known":result.known,
      "holes":result.holes,"blocked":result.blocked,"overlap":result.overlap,
      "counts":kinds,"completeRootSizes":complete_roots,"unflaggedRootSizes":clear_roots,
      "crossTileUnflaggedRoots":crosses_seam,"distinctUnflaggedBoxes":distinct.len(),
      "cancelledCleanly":true,"incomplete":result.items.iter().filter(|item|item.incomplete).count(),
      "restrictedCandidates":result.items.iter().filter(|item|item.restricted>0).count(),
      "orderStable":true,"conflictRejected":true,"readMs":source_ms,"inspectMs":inspect_ms})
    );
}
