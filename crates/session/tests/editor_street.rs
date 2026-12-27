//! Synthetic, two-page-high negative-elevation main-world editing window.
use owf_formats::Volume;
use owf_session::editing::{Editor, streaming::Source};
use owf_world::block::BlockState;
use serde_json::{Value, json};
type Point = [i32; 3];
fn source() -> Source {
    Source {
        source_id: "c".repeat(64),
        name: "街道样本".into(),
        bedrock: false,
        data_version: 3465,
    }
}
fn ground() -> Volume {
    let mut v = Volume::new("java");
    let stone = v
        .register(BlockState::new("minecraft:stone").unwrap())
        .unwrap();
    for x in -16i32..32 {
        for z in -16i32..32 {
            for y in [-1, 0] {
                v.known_pages
                    .insert([x.div_euclid(16), y, z.div_euclid(16)]);
            }
            for y in -13..=-8 {
                v.put([x, y, z], stone).unwrap();
            }
        }
    }
    v
}
fn open(v: Volume) -> Editor {
    Editor::world_window(None, source(), [0, 0], Some(v))
        .unwrap()
        .0
}
fn run(e: &mut Editor, op: Value) -> Value {
    let r = e
        .run(e.token(), serde_json::from_value(op).unwrap())
        .unwrap();
    serde_json::to_value(r.edit.unwrap()).unwrap()
}
fn apply(e: &mut Editor, op: Value) -> Value {
    assert!(run(e, op)["pending"].as_u64().unwrap() > 0);
    run(e, json!({"action":"commit"}))
}
fn street(revision: u32, x: i32, id: Option<usize>, locked: Vec<usize>) -> Value {
    json!({"action":"district","op":{"trigger":"manual_ui","project":revision,"dependencies":revision+1,"budget":8192,"order":"forward","preset":"victorian_harbor","street":{"id":id,"width":3,"style":"oldTown","path":[[x,-9],[x,20]],"shops":["tavern","fishMarket"],"locked":locked}}})
}
fn at(v: &Value, p: Point) -> Option<&str> {
    v["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c[0] == json!(p))
        .and_then(|c| c[1].as_str())
}
fn road_only(style: &str, width: u16) -> Value {
    let mut op = street(0, 0, None, vec![]);
    let s = &mut op["op"]["street"];
    s["shops"] = json!([]);
    s["style"] = json!(style);
    s["width"] = json!(width);
    op
}

#[test]
fn full_width_shoulders_are_cut_and_filled_and_undone_together() {
    let mut v = ground();
    for z in -12..=24 {
        v.put([-2, -7, z], 1).unwrap();
        v.grid.remove([2, -8, z]);
    }
    let mut e = open(v);
    let mut op = road_only("grid", 5);
    op["op"]["street"]["lampSpacing"] = json!(6);
    let changed = apply(&mut e, op);
    let report = &changed["district"]["street"];
    assert_eq!(report["cut"], 34);
    assert_eq!(report["fill"], 34);
    for z in -11..=22 {
        assert_eq!(at(&changed, [-2, -7, z]), Some("minecraft:air"));
        for x in -2..=2 {
            assert!(matches!(
                at(&changed, [x, -8, z]),
                Some("minecraft:cobblestone" | "minecraft:stone_bricks" | "minecraft:sea_lantern")
            ));
        }
        assert!(at(&changed, [3, -8, z]).is_none());
    }
    assert!(
        changed["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p[1] == "minecraft:sea_lantern")
    );
    let undo = run(&mut e, json!({"action":"undo"}));
    assert!(
        undo["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn moving_the_bank_shifts_a_waterfront_route_while_anchors_stay_fixed() {
    let path = |edge: i32| {
        let mut v = ground();
        let water = v
            .register(BlockState::new("minecraft:water").unwrap())
            .unwrap();
        for x in -16..=edge {
            for z in -16..32 {
                v.put([x, -7, z], water).unwrap();
            }
        }
        let mut e = open(v);
        let result = apply(&mut e, road_only("waterfront", 3));
        let points: Vec<Point> =
            serde_json::from_value(result["district"]["street"]["path"].clone()).unwrap();
        assert_eq!(points[0], [0, -8, -9]);
        assert_eq!(points.last().unwrap(), &[0, -8, 20]);
        assert!(points.iter().all(|p| p[0] > edge + 1));
        points
            .iter()
            .filter(|p| (1..=9).contains(&p[2]))
            .map(|p| p[0])
            .collect::<Vec<_>>()
    };
    let a = path(-7);
    let b = path(-3);
    assert!(a.iter().all(|x| *x == -4), "{a:?}");
    assert!(b.iter().all(|x| *x == 0), "{b:?}");
}

#[test]
fn hillside_and_vertical_clearance_avoid_the_ridge_and_a_shallow_tunnel() {
    let mut v = ground();
    for x in -5i32..=5 {
        for z in 0i32..=11 {
            let h = (4 - x.abs()).min(z).min(11 - z).max(0);
            for y in 1..=h {
                v.put([x, -8 + y, z], 1).unwrap();
            }
        }
    }
    v.grid.remove([0, -10, -4]);
    let mut e = open(v);
    let result = apply(&mut e, road_only("hillside", 3));
    let path: Vec<Point> =
        serde_json::from_value(result["district"]["street"]["path"].clone()).unwrap();
    assert!(path.iter().all(|p| p[1] == -8));
    assert!(path.iter().any(|p| p[0].abs() >= 4));
    assert!(path.iter().filter(|p| p[2] == -4).all(|p| p[0].abs() >= 2));
    assert!(at(&result, [0, -8, -4]).is_none());
}
fn paint(e: &mut Editor, p: Point, id: &str) -> Value {
    apply(
        e,
        json!({"action":"preview","stroke":{"min":p,"max":p,"brush":{"id":id}}}),
    )
}
#[test]
fn shops_follow_reroute_with_exact_manual_edits_and_survive_reopen() {
    let mut e = open(ground());
    let op = street(0, 0, None, vec![]);
    let preview = run(&mut e, op.clone());
    assert!(preview["pending"].as_u64().unwrap() > 150);
    assert!(preview["groups"].is_null() || preview["groups"] == json!([]));
    let cancel = run(&mut e, json!({"action":"cancel"}));
    assert_eq!(cancel["revision"], 0);
    let first = apply(&mut e, op);
    let groups = first["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 2);
    let street1 = &first["district"]["street"];
    let shops = street1["shops"].as_array().unwrap();
    let shop = &shops[0];
    let id = shop["group"].as_u64().unwrap();
    let locked = shops[1]["group"].as_u64().unwrap() as usize;
    let door: Point = serde_json::from_value(shop["door"].clone()).unwrap();
    assert_eq!(shop["toward"], json!([1, 0]));
    let [x, y, z] = door;
    let sign = [x, y + 3, z];
    let counter = [x - 2, y + 1, z];
    assert!(at(&first, sign).is_some());
    run(
        &mut e,
        json!({"action":"group","op":{"kind":"enter","id":id}}),
    );
    paint(&mut e, sign, "minecraft:gold_block");
    paint(&mut e, counter, "minecraft:iron_block");
    let outside = [-10, y, 3];
    run(&mut e, json!({"action":"group","op":{"kind":"leave"}}));
    let edited = paint(&mut e, outside, "minecraft:glowstone");
    let before = edited["groups"].clone();
    assert_eq!(edited["district"]["street"]["shops"][0]["edited"], true);
    assert_eq!(edited["district"]["street"]["shops"][1]["edited"], false);
    let rev = edited["revision"].as_u64().unwrap() as u32;
    let moved = apply(&mut e, street(rev, 10, Some(1), vec![locked]));
    let moved_shops = &moved["district"]["street"]["shops"];
    assert!(moved["district"]["street"]["connectors"].as_u64().unwrap() > 0);
    assert_eq!(moved_shops[0]["door"], json!([x + 10, y, z]));
    assert_eq!(moved_shops[1]["door"], shops[1]["door"]);
    assert_eq!(at(&moved, sign), Some("minecraft:air"));
    assert_eq!(at(&moved, [x + 10, y + 3, z]), Some("minecraft:gold_block"));
    assert_eq!(at(&moved, [x + 8, y + 1, z]), Some("minecraft:iron_block"));
    assert_eq!(at(&moved, outside), Some("minecraft:glowstone"));
    assert_eq!(at(&moved, [0, -8, 12]), Some("minecraft:stone"));
    let mut remote = Volume::new("java");
    remote.known_pages.insert([40, -1, 0]);
    let stone = remote
        .register(BlockState::new("minecraft:stone").unwrap())
        .unwrap();
    remote.put([640, -8, 0], stone).unwrap();
    let (mut offscreen, _) =
        Editor::world_window(Some(&mut e), source(), [40, 0], Some(remote)).unwrap();
    let (e, _) = Editor::world_window(Some(&mut offscreen), source(), [0, 0], None).unwrap();
    let archive = e.export(e.token()).unwrap();
    let (mut reopened, _) = Editor::open(archive, i32::MIN, i32::MAX).unwrap();
    let undo = run(&mut reopened, json!({"action":"undo"}));
    assert_eq!(undo["groups"], before);
    assert_eq!(at(&undo, sign), Some("minecraft:gold_block"));
    let redo = run(&mut reopened, json!({"action":"redo"}));
    assert_eq!(redo["groups"], moved["groups"]);
    assert_eq!(
        redo["worldProject"]["changed"],
        moved["worldProject"]["changed"]
    );
}

#[test]
fn saved_version_rotates_with_the_new_frontage_and_cannot_override_an_existing_shop() {
    let mut e = open(ground());
    let mut op = street(0, 8, None, vec![]);
    op["op"]["street"]["templates"] = json!([{
      "source":{"assetId":"asset-shop","version":1,"digest":"saved-v1","door":[1,0,2],"toward":[0,1]},
      "palette":["minecraft:stone_bricks","minecraft:gold_block"],
      "blocks":[[1,0,2,0],[1,0,1,0],[1,1,1,1]]},null]);
    let mut corrupt = op.clone();
    corrupt["op"]["street"]["templates"][0]["palette"][1] = json!("minecraft:command_block");
    let token = e.token();
    assert!(
        e.run(token, serde_json::from_value(corrupt).unwrap())
            .is_err()
    );
    assert_eq!(e.token(), token);
    let new = apply(&mut e, op.clone());
    let report = &new["district"]["street"]["shops"];
    assert_eq!(report[0]["source"]["version"], 1);
    assert!(report[1]["source"].is_null());
    let [x, y, z]: Point = serde_json::from_value(report[0]["door"].clone()).unwrap();
    assert_eq!(at(&new, [x - 1, y + 1, z]), Some("minecraft:gold_block"));
    op["op"]["project"] = json!(1);
    op["op"]["dependencies"] = json!(2);
    op["op"]["street"]["id"] = json!(1);
    assert!(
        e.run(e.token(), serde_json::from_value(op).unwrap())
            .is_err()
    );
}

#[test]
fn rerouting_restores_auto_forest_and_never_uproots_a_retained_tree() {
    let mut e = open(ground());
    apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"tree","at":[5,3],"remove":false}}),
    );
    let original = apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"putArea","area":{"name":"西林","seed":1,"feather":1,"outline":[[-6,-5],[3,-5],[3,14],[-6,14]],"recipe":{"kind":"forest","density":100}}}}),
    );
    let logs = original["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c[1] == "minecraft:oak_log")
        .map(|c| serde_json::from_value::<Point>(c[0].clone()).unwrap())
        .collect::<Vec<_>>();
    assert!(logs.len() > 10);
    let mut op = street(2, 0, None, vec![]);
    op["op"]["street"]["shops"] = json!([]);
    let built = apply(&mut e, op);
    assert!(
        built["district"]["street"]["clearedTrees"]
            .as_u64()
            .unwrap()
            > 0
    );
    assert_eq!(at(&built, [5, -7, 3]), Some("minecraft:oak_log"));
    let mut move_op = street(3, 10, Some(3), vec![]);
    move_op["op"]["street"]["shops"] = json!([]);
    let moved = apply(&mut e, move_op);
    for p in logs {
        assert_eq!(at(&moved, p), Some("minecraft:oak_log"), "missing {p:?}");
    }
    let mut bad = street(4, 5, Some(3), vec![]);
    bad["op"]["street"]["shops"] = json!([]);
    bad["op"]["street"]["path"] = json!([[5, 3], [5, 12]]);
    assert!(
        e.run(e.token(), serde_json::from_value(bad).unwrap())
            .is_err()
    );
}
#[test]
fn protected_column_routes_around_real_land_and_forbidden_endpoint_refuses_atomically() {
    let mut e = open(ground());
    let locked = run(
        &mut e,
        json!({"action":"protect","min":[-1,-9,2],"max":[1,0,6]}),
    );
    let rev = locked["revision"].as_u64().unwrap() as u32;
    let mut op = street(rev, 0, None, vec![]);
    op["op"]["street"]["shops"] = json!([]);
    let p = run(&mut e, op.clone());
    let line = p["district"]["street"]["path"].as_array().unwrap();
    assert!(line.iter().any(|c| c[0].as_i64().unwrap().abs() >= 3));
    run(&mut e, json!({"action":"cancel"}));
    let mut bad = op.clone();
    bad["op"]["street"]["path"] = json!([[0, 3], [0, 15]]);
    let token = e.token();
    assert!(e.run(token, serde_json::from_value(bad).unwrap()).is_err());
    assert_eq!(token, e.token());
    let done = apply(&mut e, op.clone());
    assert!(at(&done, [0, -8, 4]).is_none());
    assert!(
        e.run(e.token(), serde_json::from_value(op).unwrap())
            .is_err()
    );
}
