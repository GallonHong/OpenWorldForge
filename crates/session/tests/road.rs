use owf_session::editing::{Action, Editor, Status};
use serde_json::{Value, json};
fn spec() -> Value {
    json!({"center":[0,80,0],"half_span":8,"approaches":[8,8],"outer":[2,9,2],"opening":11,"rise":[0,0],"drift":[0,0],"mirrored":false,"build":true,
 "layers":{"road":{"road_surface":"minecraft:gray_concrete","sidewalk":"minecraft:smooth_stone","lamp":"minecraft:sea_lantern","lane_marking":"minecraft:white_concrete","parapet":"minecraft:iron_bars","curb":"minecraft:polished_diorite","roadbed":"minecraft:stone"},
 "instance":{"lane_marking":"none"},"locked":{"lamp":"minecraft:lantern[hanging=false]"}}})
}
fn action(op: Value) -> Action {
    serde_json::from_value(json!({"action":"road","op":op})).unwrap()
}
fn demo() -> (Editor, u64) {
    let (e, v) = Editor::open(vec![0], i32::MIN, i32::MAX).unwrap();
    (e, v.edit.unwrap().token)
}
fn run(e: &mut Editor, t: u64, a: Action) -> Status {
    e.run(t, a).unwrap().edit.unwrap()
}
#[test]
fn road_is_one_reversible_change_with_pinned_slices() {
    let (mut e, t) = demo();
    let before = e.export(t).unwrap();
    let s = run(&mut e, t, action(spec()));
    assert_eq!(s.pending, 383); // 187 deck + 2*(3*11 + 5*13)
    let report = serde_json::to_value(&s).unwrap()["road"].clone();
    assert_eq!(report["deck_cells"], 187);
    assert_eq!(report["deck_pages"], 4);
    assert_eq!(
        report["fields"]["lane_marking"],
        json!(["instance", "none"])
    );
    assert_eq!(report["fields"]["lamp"][0], "locked");
    assert_eq!(report["fields"]["road_surface"][0], "road");
    assert_eq!(report["slices"].as_array().unwrap().len(), 33);
    assert!(e.run(t, Action::Commit).is_err());
    let t = run(&mut e, s.token, Action::Cancel).token;
    assert_eq!(before, e.export(t).unwrap());
    let t = run(&mut e, t, action(spec())).token;
    let t = run(&mut e, t, Action::Commit).token;
    assert!(e.run(t, action(spec())).is_err());
    let bytes = e.export(t).unwrap();
    let (mut e, v) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    let s = v.edit.unwrap();
    assert_eq!(serde_json::to_value(&s).unwrap()["road"], report);
    let s = run(&mut e, s.token, Action::Undo);
    assert!(s.road.is_none());
    let t = run(&mut e, s.token, Action::Redo).token;
    let mut changed = spec();
    changed["layers"]["road"]["road_surface"] = json!("minecraft:stone_bricks");
    let s = run(&mut e, t, action(changed));
    assert_eq!(s.pending, 383 - 33 * 4);
}
#[test]
fn invalid_routes_and_protection_reject_whole_patch() {
    let (mut e, t) = demo();
    let before = e.export(t).unwrap();
    for (field, value) in [
        ("approaches", json!([7, 8])),
        ("opening", json!(12)),
        ("build", json!(false)),
        ("center", json!([0, 68, 0])),
        ("center", json!([63, 80, 0])),
        ("drift", json!([10, 0])),
        ("center", json!([0, 80, i32::MAX])),
    ] {
        let mut op = spec();
        op[field] = value;
        assert!(e.run(t, action(op)).is_err(), "{field}");
        assert_eq!(before, e.export(t).unwrap());
    }
    let t = run(
        &mut e,
        t,
        Action::Protect {
            min: [0, 80, 0],
            max: [0, 80, 0],
        },
    )
    .token;
    assert!(e.run(t, action(spec())).is_err());
}
#[test]
fn manual_cell_survives_mirrored_bend() {
    let (mut e, t) = demo();
    let a=serde_json::from_value(json!({"action":"preview","stroke":{"min":[0,80,0],"max":[0,80,0],"brush":{"id":"minecraft:gold_block"}}})).unwrap();
    let t = run(&mut e, t, a).token;
    let t = run(&mut e, t, Action::Commit).token;
    let mut r = spec();
    r["outer"] = json!([1, 9, 3]);
    r["drift"] = json!([3, 0]);
    r["mirrored"] = json!(true);
    let s = run(&mut e, t, action(r));
    assert_eq!(s.pending, 382);
    let j = serde_json::to_value(&s).unwrap();
    assert_eq!(j["road"]["preserved"], 1);
    assert_eq!(j["road"]["slices"][32], json!([-3, 80, 16, 8, 3, 9, 1]));
}

#[test]
fn contract_bridge_stays_at_water_plus_eight_and_samples_only_the_ends() {
    let header=serde_json::to_vec(&json!({"format":"schem","data_version":3465,"size":[13,9,33],"offset":[-6,60,-16],
 "entities":[],"palette":[{"id":"minecraft:air"},{"id":"minecraft:water"},{"id":"minecraft:stone_bricks"}]})).unwrap();
    let mut bytes = b"OWS1".to_vec();
    bytes.extend((header.len() as u32).to_le_bytes());
    bytes.extend(header);
    for y in 60..=68 {
        for _ in 0..13 * 33 {
            bytes.extend([
                match y {
                    60 => 1,
                    68 => 2,
                    _ => 0,
                },
                0,
            ]);
        }
    }
    bytes.extend([31, 139, 8, 0]);
    let (mut e, v) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    let mut op = spec();
    op["center"] = json!([0, 68, 0]);
    op["follow"] = json!(true);
    op["build"] = json!(false);
    let s = run(&mut e, v.edit.unwrap().token, action(op));
    assert_eq!(s.pending, 383);
    let r = serde_json::to_value(&s).unwrap()["road"].clone();
    assert_eq!(r["bounds"], json!([[-6, 68, -16], [6, 68, 16]]));
    assert_eq!(r["deck_pages"], 4);
    assert_eq!(r["deck_cells"], 187);
}

#[test]
fn project_does_not_accept_a_forged_empty_deck() {
    let (mut e, t) = demo();
    let t = run(&mut e, t, action(spec())).token;
    let t = run(&mut e, t, Action::Commit).token;
    let mut file = e.export(t).unwrap();
    let at = 8 + u32::from_le_bytes(file[4..8].try_into().unwrap()) as usize;
    let mut h: Value = serde_json::from_slice(&file[at..]).unwrap();
    for row in h["steps"][0]["report"]["slices"].as_array_mut().unwrap() {
        row[3] = json!(1)
    }
    file.truncate(at);
    file.extend(serde_json::to_vec(&h).unwrap());
    assert!(Editor::open(file, i32::MIN, i32::MAX).is_err());
}

#[test]
fn district_respects_road_snapshot_revisions_pages_and_budget() {
    let (mut e, mut t) = demo();
    let mut raw = spec();
    raw["center"] = json!([0, 80, 0]);
    let stage = |order: &str, trigger: &str, dependencies: u64, budget: usize| -> Action {
        serde_json::from_value(json!({"action":"district","op":{
   "order":order,"trigger":trigger,"preset":"modern","project":0,"dependencies":dependencies,"budget":budget,"road":raw
 }})).unwrap()
    };
    let before = e.export(t).unwrap();
    for a in [
        stage("whole", "manual_ui", 2, 400),
        stage("whole", "procedural_node", 1, 382),
        stage("forward", "mcp_request", 1, 400),
    ] {
        assert!(e.run(t, a).is_err());
        assert_eq!(e.export(t).unwrap(), before);
    }
    let mut snapshots = Vec::new();
    for (order, trigger) in [
        ("forward", "manual_ui"),
        ("reverse", "procedural_node"),
        ("whole", "manual_ui"),
    ] {
        let s = run(&mut e, t, stage(order, trigger, 1, 383));
        assert_eq!(s.pending, 383);
        let report = serde_json::to_value(&s).unwrap()["district"].clone();
        assert_eq!(report["duplicates"], 11);
        snapshots.push(report["writes"].clone());
        t = run(&mut e, s.token, Action::Cancel).token;
        assert_eq!(e.export(t).unwrap(), before);
    }
    assert!(snapshots.windows(2).all(|w| w[0] == w[1]));
    let p = run(&mut e, t, stage("whole", "manual_ui", 1, 383));
    let t = run(&mut e, p.token, Action::Commit).token;
    assert!(e.run(t, stage("whole", "manual_ui", 1, 383)).is_err());
    let (mut e, v) = Editor::open(e.export(t).unwrap(), i32::MIN, i32::MAX).unwrap();
    let s = v.edit.unwrap();
    assert!(s.road.is_some() && s.district.is_some());
    let u = run(&mut e, s.token, Action::Undo);
    assert!(u.road.is_none() && u.district.is_none());
    let r = run(&mut e, u.token, Action::Redo);
    assert!(r.road.is_some() && r.district.is_some());
}
