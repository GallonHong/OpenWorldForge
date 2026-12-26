use super::*;

mod details;

fn editable(x: i32) -> Value {
    let mut a = brush(x);
    a["graph"] = json!({
        "version":2, "enabled":true, "seed":1898,
        "nodes":[
            {"id":"h","kind":"height"},
            {"id":"incline","kind":"slope","min":0},
            {"id":"scope","kind":"range"},
            {"id":"combine","kind":"mix","op":"and"},
            {"id":"rock","kind":"palette","pool":a["graph"]["pool"]},
            {"id":"ground","kind":"output"}
        ],
        "edges":[
            ["h","incline","height"],
            ["scope","combine","b"],
            ["incline","combine","a"],
            ["combine","rock","mask"],
            ["rock","ground","material"]
        ]
    });
    a
}

fn reopen(a: &Value) -> Document {
    let draft = json!({"version":1,"seed":1898,"regions":[a]});
    serde_json::from_slice(&serde_json::to_vec(&draft).unwrap()).unwrap()
}

#[test]
fn editable_brush_reopens_and_drives_the_same_map_mesh_and_structure_copy() {
    check_material_outputs(|| reopen(&editable(-48)));
}

#[test]
fn upgraded_slope_and_bypass_match_the_original_on_feathered_weighted_brush() {
    let stop = Stop::default();
    let mut legacy = brush(-48);
    let mut upgraded = editable(-48);
    let pool = json!([
        {"id":"minecraft:stone","weight":3},
        {"id":"minecraft:andesite","weight":1}
    ]);
    for a in [&mut legacy, &mut upgraded] {
        a["feather"] = json!(4);
    }
    legacy["graph"]["pool"] = pool.clone();
    upgraded["graph"]["nodes"][4]["pool"] = pool;
    let cache = PlanCache::default();
    for min in [0, 45, 90] {
        legacy["graph"]["minSlope"] = json!(min);
        upgraded["graph"]["nodes"][1]["min"] = json!(min);
        let expected = cache.solve(reopen(&legacy), &stop).unwrap();
        let result = cache.solve(reopen(&upgraded), &stop).unwrap();
        assert_eq!(result.cells, expected.cells);
    }
    legacy["graph"]["bypass"] = json!(true);
    upgraded["graph"]["edges"][3] = json!(["scope", "rock", "mask"]);
    let expected = cache.solve(reopen(&legacy), &stop).unwrap();
    assert!(expected.stats.painted > 0 && expected.stats.painted < 240);
    assert_eq!(
        cache.solve(reopen(&upgraded), &stop).unwrap().cells,
        expected.cells
    );
}

#[test]
fn wire_and_parameter_changes_recompute_only_affected_pages_and_clear_stale_paint() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let render = |a: &Value| cache.solve(reopen(a), &stop).unwrap();
    let mut a = editable(-48);
    let initial = render(&a);
    assert_eq!(initial.stats.painted, 240);
    a["graph"]["nodes"].as_array_mut().unwrap().extend([
        json!({"id":"patch","kind":"noise","scale":5,"threshold":50}),
        json!({"id":"inverse","kind":"invert"}),
        json!({"id":"band","kind":"altitude","min":-2048,"max":2048}),
    ]);
    a["graph"]["edges"].as_array_mut().unwrap().extend([
        json!(["patch", "inverse", "mask"]),
        json!(["h", "band", "height"]),
    ]);
    assert_eq!(render(&a).stats.reused_pages, 64);
    a["graph"]["edges"][2] = json!(["inverse", "combine", "a"]);
    let noise = render(&a);
    assert_eq!(noise.stats.recomputed_pages, 1);
    assert!(noise.stats.painted > 0 && noise.stats.painted < 240);
    a["graph"]["nodes"][1]["min"] = json!(90);
    a["graph"]["edges"].as_array_mut().unwrap().reverse();
    a["graph"]["nodes"].as_array_mut().unwrap().reverse();
    assert_eq!(render(&a).stats.reused_pages, 64);
    a["graph"]["nodes"].as_array_mut().unwrap().reverse();
    a["graph"]["edges"].as_array_mut().unwrap().reverse();
    a["graph"]["nodes"][6]["threshold"] = json!(0);
    assert_eq!(render(&a).stats.painted, 0);
    a["graph"]["nodes"][6]["threshold"] = json!(100);
    assert_eq!(render(&a).cells, initial.cells);
    a["graph"]["nodes"][3]["op"] = json!("subtract");
    a["graph"]["edges"][1] = json!(["band", "combine", "b"]);
    assert_eq!(render(&a).stats.painted, 0);
    a["graph"]["nodes"][8]["max"] = json!(0);
    assert_eq!(render(&a).cells, initial.cells);
    a["graph"]["nodes"][6]["threshold"] = json!(55);
    render(&a);
    a["outer"] = rect(32, -32, 16, 16);
    a["holes"] = json!([rect(38, -26, 4, 4)]);
    let moved = render(&a);
    assert_eq!(moved.stats.recomputed_pages, 2);
    assert_eq!(
        moved.cells,
        PlanCache::default().solve(reopen(&a), &stop).unwrap().cells
    );
    a["graph"]["nodes"][4]["pool"][0]["weight"] = json!(0);
    let empty = render(&a);
    assert_eq!(empty.stats.painted, 0);
    assert_eq!(empty.diagnostics.len(), 1);
    a["graph"]["enabled"] = json!(false);
    assert!(render(&a).diagnostics.is_empty());
}

#[test]
fn invalid_wiring_and_incompatible_document_shapes_cannot_publish() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let valid = editable(-48);
    cache.map(reopen(&valid), &stop).unwrap();
    for (wire, reason) in [
        (json!(["combine", "combine", "a"]), "环路"),
        (json!(["h", "combine", "a"]), "类型"),
        (json!(["incline", "combine", "b"]), "重复接线"),
        (json!(["deleted", "combine", "a"]), "未知"),
    ] {
        let mut a = valid.clone();
        a["graph"]["edges"][2] = wire;
        assert!(
            cache
                .map(reopen(&a), &stop)
                .is_err_and(|s| s.contains(reason))
        );
    }
    let mut missing = valid.clone();
    missing["graph"]["edges"].as_array_mut().unwrap().remove(3);
    assert!(
        cache
            .blueprint(reopen(&missing), &stop)
            .is_err_and(|s| s.contains("rock") && s.contains("mask"))
    );
    let mut invalid = valid.clone();
    invalid["graph"]["version"] = json!(1);
    assert!(cache.map(reopen(&invalid), &stop).is_err());
    let malformed = |a: Value| {
        serde_json::from_value::<Document>(json!({"version":1,"seed":1898,"regions":[a]})).is_err()
    };
    let mut mixed = valid.clone();
    mixed["graph"]["bypass"] = json!(false);
    assert!(malformed(mixed));
    let mut unknown = valid.clone();
    unknown["graph"]["nodes"][0]["kind"] = json!("unsupported");
    assert!(malformed(unknown));
    let mut extra = valid.clone();
    extra["graph"]["nodes"][0]["min"] = json!(0);
    assert!(malformed(extra));
    assert_eq!(
        cache.map(reopen(&valid), &stop).unwrap().stats.reused_pages,
        64
    );
}
