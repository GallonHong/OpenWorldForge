use super::*;
use crate::world_plan::{Document, PlanCache, blueprint, map};
use serde_json::{Value, json};
mod joint_cases;
mod terrain;

fn example() -> Value {
    serde_json::from_str(include_str!(
        "../../../../../contracts/world-city.example.json"
    ))
    .unwrap()
}
fn compute(value: &Value) -> Result<Value, String> {
    map(
        serde_json::from_value(value.clone()).map_err(|e| e.to_string())?,
        &Stop::default(),
    )
    .map(|m| serde_json::to_value(m).unwrap()["city"].clone())
}
#[test]
fn street_to_real_shop() {
    let example = example();
    let city = compute(&example).unwrap();
    assert_eq!(city["valid"], true, "{}", city["issues"]);
    assert!(
        !city["lots"].as_array().unwrap().is_empty(),
        "{}",
        city["issues"]
    );
    assert!(
        !city["buildings"].as_array().unwrap().is_empty(),
        "{}",
        city["lots"][0]["reason"]
    );
    let first = &city["buildings"][0];
    let id = first["lotId"].as_str().unwrap();
    let mut skip = example.clone();
    skip["city"]["omit"] = json!([id]);
    let revised = compute(&skip).unwrap();
    assert_eq!(city["streets"], revised["streets"]);
    assert_eq!(
        revised["buildings"].as_array().unwrap().len() + 1,
        city["buildings"].as_array().unwrap().len()
    );
    let copy = blueprint(serde_json::from_value(example).unwrap(), &Stop::default()).unwrap();
    assert!(copy.palette.iter().any(|p| p == "minecraft:oak_planks"));
}

fn doc(v: &Value) -> Document {
    serde_json::from_value(v.clone()).unwrap()
}

fn crossing(z: i32) -> Value {
    let mut v = example();
    v["regions"][0]["outer"] = json!([
        [10, -54],
        [60, -54],
        [60, 56],
        [10, 56],
        [10, 8],
        [-28, 8],
        [-28, -8],
        [10, -8]
    ]);
    v["city"]["mode"] = json!("semi");
    v["city"]["streets"] = json!([{"id":3,"width":13,"bridge":true,"points":[[-26,z],[26,z]]}]);
    v
}

#[test]
fn bridge_crosses_actual_water_and_keeps_both_sidewalks() {
    let stop = Stop::default();
    let solution = PlanCache::default()
        .solve(doc(&crossing(0)), &stop)
        .unwrap();
    let city = solution.city.as_ref().unwrap();
    assert!(city.valid);
    assert!(!city.buildings.is_empty());
    let volume = solution.volume(&stop).unwrap();
    let mut wet = 0;
    for (&p, deck) in &city.deck {
        let at = xyz(p, deck.y);
        let state = &city.writes[&at];
        assert_eq!(
            state,
            &BlockState::new(if deck.walk {
                "minecraft:smooth_stone"
            } else {
                "minecraft:stone_bricks"
            })
            .unwrap()
        );
        if let Some(y) = deck.water {
            wet += 1;
            let base = owf_world::terrain::river_valley(1898, p);
            assert_eq!(solution.cells[index(p).unwrap()].surface, Some(base));
            assert!(deck.y >= y + 3);
            let water = *volume.grid.get(xyz(p, y)).unwrap();
            let mut expected = BlockState::new("minecraft:water").unwrap();
            expected.set_property("level", "0").unwrap();
            assert_eq!(volume.states[water as usize], expected);
        }
    }
    assert!(wet > 0);
    let mid = city.deck.iter().find(|(_, d)| d.water.is_some()).unwrap().0[0];
    for (x, width) in [(-26, 13), (mid, 11), (26, 13)] {
        let row: Vec<_> = city
            .deck
            .iter()
            .filter(|(p, _)| p[0] == x)
            .map(|(_, d)| d.walk)
            .collect();
        assert_eq!(row.len(), width);
        assert_eq!(
            row,
            (0..width)
                .map(|col| col < 2 || col >= width - 2)
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn a_bridge_is_explicit_and_needs_both_approaches() {
    let mut v = crossing(0);
    v["city"]["streets"][0]["bridge"] = json!(false);
    assert_eq!(compute(&v).unwrap()["issues"][0]["code"], "road_blocked");
    v["city"]["streets"][0]["bridge"] = json!(true);
    v["city"]["streets"][0]["points"] = json!([[-1, 0], [26, 0]]);
    assert_eq!(compute(&v).unwrap()["issues"][0]["code"], "bridge_blocked");
    assert!(blueprint(doc(&v), &Stop::default()).is_err());
}

#[test]
fn moving_the_bridge_twice_matches_a_cold_copy_and_leaves_no_old_voxels() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let mut previous = Vec::new();
    for z in [0, 1, -1] {
        let v = crossing(z);
        let hot = cache.blueprint(doc(&v), &stop).unwrap();
        let cold = blueprint(doc(&v), &stop).unwrap();
        assert_eq!(hot.palette, cold.palette);
        assert_eq!(hot.offset, cold.offset);
        assert!(hot.runs == cold.runs);
        assert!(previous != hot.runs);
        previous = hot.runs;
        if z != 0 {
            assert!(cache.fit_hits() > 0);
        }
    }
}

#[test]
fn fit_cache_matches_actual_inputs_and_retries_only_changed_sites() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let mut v = example();
    let solve = |v: &Value| cache.solve(doc(v), &stop).unwrap().city.unwrap();
    let initial = solve(&v);
    let count = initial.lots.len();
    assert_eq!(cache.fit_hits(), 0);
    v["city"]["zones"][0]["paving"] = json!("brick");
    let repaved = solve(&v);
    assert_eq!(cache.fit_hits(), count);
    assert_eq!(
        serde_json::to_value(&initial.buildings).unwrap(),
        serde_json::to_value(&repaved.buildings).unwrap()
    );
    v["city"]["omit"] = json!([initial.buildings[0].lot_id]);
    let omitted = solve(&v);
    assert_eq!(cache.fit_hits(), count - 1);
    assert_eq!(omitted.buildings.len() + 1, initial.buildings.len());
    v["city"]["omit"] = json!([]);
    let restored = solve(&v);
    assert_eq!(cache.fit_hits(), count - 1);
    assert!(restored.writes == repaved.writes);
    // The same id, version and claimed digest cannot hide a changed palette.
    v["city"]["assets"][0]["palette"][0] = json!("minecraft:gold_block");
    let changed = solve(&v);
    assert_eq!(cache.fit_hits(), 0);
    assert!(changed.writes != restored.writes);
    let cancelled = Stop::default();
    cancelled.cancel();
    assert!(cache.solve(doc(&example()), &cancelled).is_err());
    assert!(solve(&v).writes == changed.writes);
    assert_eq!(cache.fit_hits(), count);
}

#[test]
fn manual_disconnection_is_located_and_semi_auto_reconnects() {
    let mut v = example();
    v["city"]["mode"] = json!("manual");
    v["city"]["streets"] = json!([{"id":2,"width":3,"points":[[22,0],[29,0]]},{"id":1,"width":3,"points":[[44,8],[48,8]]}]);
    let manual = compute(&v).unwrap();
    assert_eq!(manual["valid"], false);
    assert_eq!(manual["issues"][0]["code"], "disconnected");
    assert!(manual["issues"][0]["at"].is_array());
    v["city"]["mode"] = json!("semi");
    let semi = compute(&v).unwrap();
    assert_eq!(semi["valid"], true, "{}", semi["issues"]);
    assert_eq!(
        semi["streets"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["manual"] == true)
            .count(),
        2
    );
    v["city"]["streets"].as_array_mut().unwrap().reverse();
    assert_eq!(compute(&v).unwrap(), semi);
}

#[test]
fn missing_locked_asset_never_silently_becomes_a_vacancy() {
    let mut v = example();
    let city = compute(&v).unwrap();
    let b = &city["buildings"][0];
    v["city"]["pins"] = json!([{"lotId":b["lotId"],"assetId":b["assetId"],"origin":b["origin"],"version":b["version"],"rotation":b["rotation"]}]);
    assert_eq!(compute(&v).unwrap()["buildings"], city["buildings"]);
    v["city"]["assets"] = json!([]);
    let failed = compute(&v).unwrap();
    assert_eq!(failed["valid"], false);
    assert_eq!(failed["issues"][0]["code"], "pinned_building");
    assert!(
        blueprint(doc(&v), &Stop::default())
            .err()
            .unwrap()
            .contains("保留建筑")
    );
}

fn landscape_sample(axis: usize, water: bool, reverse: bool) -> Report {
    let mut v = example();
    v["regions"][0]["outer"] = json!([[-56, -56], [56, -56], [56, 56], [-56, 56]]);
    v["regions"][0]["holes"] = json!([[[31, 28], [36, 28], [36, 33], [31, 33]]]);
    v["city"]["zones"][0]["style"] = json!("waterfront");
    v["city"]["zones"][0]["landmarks"] = json!(true);
    let mut doc = doc(&v);
    let cfg = doc.city.take().unwrap();
    let stop = Stop::default();
    let (areas, _) = crate::world_plan::compile(doc, &stop).unwrap();
    let mut cells: Vec<_> = (0..SIDE * SIDE)
        .map(|i| {
            let p = coord(i);
            let t = p[axis];
            let n = if reverse { -p[1 - axis] } else { p[1 - axis] };
            let margin = n - t.div_euclid(4) + 20;
            let s = if water && margin < 0 {
                Surface::new(45, Some(49))
            } else {
                Surface::new(50 + margin.max(0) / 6, None)
            };
            LandscapeColumn {
                surface: Some(s.unwrap()),
                ..Default::default()
            }
        })
        .collect();
    let protect = |[x, z]: Point| (37..=42).contains(&x) && (-48..=-38).contains(&z);
    let report = plan(
        cfg,
        73451,
        &areas,
        &mut cells,
        protect,
        &mut FitCache::default(),
        &stop,
    )
    .unwrap();
    assert!(
        report.valid,
        "{}",
        serde_json::to_string(&report.issues).unwrap()
    );
    assert!(
        report
            .road_cells
            .iter()
            .all(|&p| !protect(p) && areas[0].region.sample(p).inside)
    );
    assert!(
        report
            .lots
            .iter()
            .flat_map(|l| &l.cells)
            .all(|&p| !protect(p) && areas[0].region.sample(p).inside)
    );
    assert!(!report.buildings.is_empty());
    let mut vol = crate::world_plan::nature::volume(&cells, None, &stop).unwrap();
    report.construct(&mut vol, &stop).unwrap();
    for street in &report.streets {
        assert!(
            street
                .points
                .windows(2)
                .all(|ab| ab[0][1].abs_diff(ab[1][1]) <= 1)
        );
    }
    report
}

#[test]
fn winding_street_tracks_the_bank_in_both_axes_and_in_mirror() {
    for (axis, reverse) in [(0, false), (1, true)] {
        let report = landscape_sample(axis, true, reverse);
        let street = report
            .streets
            .iter()
            .find(|s| s.tier == Some("main"))
            .unwrap();
        let along: BTreeSet<_> = street.points.iter().map(|&p| xz(p)[axis]).collect();
        let across: BTreeSet<_> = street.points.iter().map(|&p| xz(p)[1 - axis]).collect();
        assert!(along.len() >= 90 && across.len() >= 15);
        for expected in ["pier", "fishMarket", "tavern"] {
            assert!(
                report.places.iter().any(|p| p.kind == expected),
                "{expected}"
            );
        }
        for tier in ["main", "lane", "path"] {
            assert!(report.streets.iter().any(|s| s.tier == Some(tier)));
        }
    }
}

#[test]
fn dry_hills_follow_grade_instead_of_inventing_a_port() {
    let town = landscape_sample(0, false, false);
    assert!(
        town.places
            .iter()
            .all(|p| p.kind != "pier" && p.kind != "fishMarket")
    );
    assert!(town.places.iter().any(|p| p.kind == "lookout"));
    assert!(town.deck.is_empty());
}
