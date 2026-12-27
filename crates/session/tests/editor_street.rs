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
fn moving_the_ridge_and_a_generated_road_is_one_replayable_proposal() {
    let mut e = open(ground());
    let terrain = |op: Value| json!({"action":"terrain","op":op});
    apply(
        &mut e,
        terrain(
            json!({"op":"addObject","name":"北岭","start":[-11,0],"end":[20,0],"radius":5,"strength":1,"falloff":"linear","blend":{"mode":"offset","amount":3}}),
        ),
    );
    apply(
        &mut e,
        terrain(json!({"op":"moveObject","id":1,"delta":[0,10]})),
    );
    let mut op = road_only("grid", 3);
    op["op"]["project"] = json!(2);
    op["op"]["dependencies"] = json!(3);
    let result = apply(&mut e, op);
    let path: Vec<Point> =
        serde_json::from_value(result["district"]["street"]["path"].clone()).unwrap();
    assert!(path.iter().any(|p| p[2] == 0 && p[1] == -8));
    assert!(path.iter().any(|p| p[2] == 10 && p[1] == -5));
    assert!(path.windows(2).all(|q| q[0][1].abs_diff(q[1][1]) <= 1));
    let token = e.token();
    let prior = e.export(token).unwrap();
    let move_again = json!({"op":"moveObject","id":1,"delta":[0,-10]});
    let preview = e
        .terrain_feedback(token, serde_json::from_value(move_again.clone()).unwrap())
        .unwrap();
    assert!(preview.warning.is_none() && !preview.columns.is_empty());
    assert_eq!(prior, e.export(token).unwrap());
    let pending = run(&mut e, terrain(move_again.clone()));
    assert!(pending["warning"].as_str().unwrap().contains("山体与街道"));
    assert_eq!(pending["pending"], preview.columns.len());
    assert_eq!(pending["revision"], 3);
    let changes = pending["district"]["writes"].as_array().unwrap();
    assert!(
        changes
            .iter()
            .any(|w| w["part"] == "landmass" && w["owner"] == "world:terrain")
    );
    assert!(
        changes
            .iter()
            .any(|w| w["part"] == "street" && w["owner"] == "world:street")
    );
    assert!(
        pending["district"]["street"]["joint"]["regraded"]
            .as_u64()
            .unwrap()
            > 0
    );
    run(&mut e, json!({"action":"cancel"}));
    assert_eq!(prior, e.export(e.token()).unwrap());
    let committed = apply(&mut e, terrain(move_again));
    assert_eq!(committed["cursor"], 4);
    let updated: Vec<Point> =
        serde_json::from_value(committed["district"]["street"]["path"].clone()).unwrap();
    assert!(updated.iter().any(|p| p[2] == 0 && p[1] == -5));
    assert!(updated.iter().any(|p| p[2] == 10 && p[1] == -8));
    assert_eq!(
        committed["terrain"]["objects"][0]["start"],
        json!([-11., 0.])
    );
    let saved = e.export(e.token()).unwrap();
    let (mut reopened, _) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
    let undone = run(&mut reopened, json!({"action":"undo"}));
    assert_eq!(undone["terrain"], result["terrain"]);
    assert_eq!(
        undone["worldProject"]["changed"],
        result["worldProject"]["changed"]
    );
    assert_eq!(
        undone["district"]["street"]["path"],
        result["district"]["street"]["path"]
    );
    let redone = run(&mut reopened, json!({"action":"redo"}));
    assert_eq!(redone["terrain"], committed["terrain"]);
    assert_eq!(
        redone["worldProject"]["changed"],
        committed["worldProject"]["changed"]
    );
    assert_eq!(
        redone["district"]["street"]["path"],
        committed["district"]["street"]["path"]
    );
    let mut reroute = road_only("grid", 3);
    reroute["op"]["street"]["id"] = json!(3);
    reroute["op"]["street"]["path"] = json!([[10, -9], [10, 20]]);
    let revision = redone["revision"].as_u64().unwrap();
    reroute["op"]["project"] = json!(revision);
    reroute["op"]["dependencies"] = json!(revision + 1);
    let moved = apply(&mut reopened, reroute);
    assert_eq!(at(&moved, [0, -5, 0]), Some("minecraft:stone"));
    // The edit ledger retains explicit restoration writes to the base stone.
    assert_eq!(at(&moved, [0, -8, 10]), Some("minecraft:stone"));
}

fn hill(start: [i32; 2], end: [i32; 2]) -> Value {
    json!({"action":"terrain","op":{"op":"addObject","name":"联动山脊","start":start,"end":end,"radius":4,"strength":1,"falloff":"linear","blend":{"mode":"offset","amount":2}}})
}

#[test]
fn two_streets_or_a_hand_edited_paving_refuse_a_joint_preview_atomically() {
    let mut e = open(ground());
    apply(&mut e, road_only("grid", 3));
    let mut other = street(1, 10, None, vec![]);
    other["op"]["street"]["shops"] = json!([]);
    apply(&mut e, other);
    let old = e.export(e.token()).unwrap();
    let no = run(&mut e, hill([-7, 3], [17, 3]));
    assert_eq!(no["pending"], 0);
    assert!(
        no["warning"].as_str().unwrap().contains("另一条街道"),
        "{}",
        no["warning"]
    );
    assert_eq!(e.export(e.token()).unwrap(), old);
    paint(&mut e, [0, -8, 3], "minecraft:gold_block");
    let guarded = e.export(e.token()).unwrap();
    let no = run(&mut e, hill([-7, 2], [2, 2]));
    assert_eq!(no["pending"], 0);
    assert!(
        no["warning"].as_str().unwrap().contains("手工修改"),
        "{}",
        no["warning"]
    );
    assert_eq!(e.export(e.token()).unwrap(), guarded);
}

#[test]
fn a_mountain_proposes_access_for_a_moved_shop_and_preserves_its_manual_sign() {
    let mut e = open(ground());
    let built = apply(&mut e, street(0, 0, None, vec![]));
    let old = &built["district"]["street"]["shops"][0];
    let [x, y, z]: Point = serde_json::from_value(old["door"].clone()).unwrap();
    let edited = paint(&mut e, [x, y + 3, z], "minecraft:gold_block");
    let cmd = hill([x - 1, z], [x + 1, z]);
    let candidate = run(&mut e, cmd);
    assert!(
        candidate["pending"].as_u64().unwrap() > 0,
        "{}",
        candidate["warning"]
    );
    let summary = &candidate["district"]["street"];
    assert!(
        summary["access"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["group"] == old["group"] && a["stair"] == true),
        "{}",
        summary["access"]
    );
    let new = &summary["shops"][0];
    assert_ne!(new["door"], old["door"]);
    let [u, v, w]: Point = serde_json::from_value(new["door"].clone()).unwrap();
    let done = run(&mut e, json!({"action":"commit"}));
    assert_eq!(at(&done, [u, v + 3, w]), Some("minecraft:gold_block"));
    let undone = run(&mut e, json!({"action":"undo"}));
    assert_eq!(
        edited["worldProject"]["changed"],
        undone["worldProject"]["changed"]
    );
}
#[test]
fn entrance_suggestions_use_the_final_shoulder_and_do_not_occupy_a_one_wide_lane() {
    for width in [3, 1] {
        let mut e = open(ground());
        let mut op = street(0, 0, None, vec![]);
        op["op"]["street"]["entrances"] = json!(true);
        op["op"]["street"]["width"] = json!(width);
        let old = e.export(e.token()).unwrap();
        let pending = run(&mut e, op.clone());
        let summary = &pending["district"]["street"];
        assert_eq!(summary["access"].as_array().unwrap().len(), 2);
        for i in 0..2 {
            let entry = &summary["access"][i];
            let shop = &summary["shops"][i];
            let [x, y, z]: Point = serde_json::from_value(shop["door"].clone()).unwrap();
            let [dx, dz]: [i32; 2] = serde_json::from_value(shop["toward"].clone()).unwrap();
            assert_eq!(entry["group"], shop["group"]);
            assert_eq!(entry["at"], json!([x + dx, y, z + dz]));
            assert_eq!(entry["rise"], 1);
            assert_eq!(entry["stair"], width == 3);
        }
        run(&mut e, json!({"action":"cancel"}));
        assert_eq!(old, e.export(e.token()).unwrap());
        let done = apply(&mut e, op);
        let count = done["district"]["writes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["block"] == "minecraft:stone_brick_stairs")
            .count();
        assert_eq!(count, if width == 3 { 2 } else { 0 });
        let undone = run(&mut e, json!({"action":"undo"}));
        assert_eq!(undone["worldProject"]["changed"], json!([]));
    }
}
#[test]
fn a_locked_store_and_its_door_can_never_move_with_a_hill() {
    let mut e = open(ground());
    let old = apply(&mut e, street(0, 0, None, vec![]));
    let shop = &old["district"]["street"]["shops"][0];
    let lock = shop["group"].as_u64().unwrap() as usize;
    let [x, _, z]: Point = serde_json::from_value(shop["door"].clone()).unwrap();
    let mut paving = street(1, 0, Some(1), vec![lock]);
    paving["op"]["preset"] = json!("modern");
    let applied = apply(&mut e, paving);
    assert_eq!(applied["district"]["street"]["shops"][0]["locked"], true);
    let old = e.export(e.token()).unwrap();
    let refused = run(&mut e, hill([x - 1, z], [x + 1, z]));
    assert_eq!(refused["pending"], 0);
    assert!(
        refused["warning"].as_str().unwrap().contains("锁定"),
        "{}",
        refused["warning"]
    );
    assert_eq!(old, e.export(e.token()).unwrap());
}

#[test]
fn raising_one_bridge_approach_keeps_the_deck_and_water_level_and_undoes_the_hill_in_one_step() {
    let mut e = open(channel());
    let mut op = road_only("grid", 3);
    op["op"]["street"]["bridge"] = json!(true);
    let b = apply(&mut e, op);
    let changed = run(&mut e, hill([-3, -9], [3, -9]));
    assert!(
        changed["pending"].as_u64().unwrap() > 0,
        "{}",
        changed["warning"]
    );
    let result = run(&mut e, json!({"action":"commit"}));
    let s = &result["district"]["street"];
    assert_eq!(s["span"], b["district"]["street"]["span"]);
    assert_eq!(s["path"][0], json!([0, -6, -9]));
    assert!(s["joint"]["regraded"].as_u64().unwrap() > 0);
    for z in 4..=7 {
        for x in -1..=1 {
            assert_eq!(at(&result, [x, -4, z]), at(&b, [x, -4, z]));
            for y in -7..=-5 {
                assert_eq!(at(&result, [x, y, z]), None);
            }
        }
    }
    let undo = run(&mut e, json!({"action":"undo"}));
    assert_eq!(
        undo["worldProject"]["changed"],
        b["worldProject"]["changed"]
    );
    assert_eq!(undo["terrain"], b["terrain"]);
}

#[test]
fn explicit_crossing_preserves_water_moves_the_whole_deck_and_guards_the_underpass() {
    let mut e = open(channel());
    let mut op = road_only("grid", 3);
    op["op"]["street"]["bridge"] = json!(true);
    let first = apply(&mut e, op.clone());
    let summary = &first["district"]["street"];
    assert_eq!(
        summary["span"],
        json!({"water":-7,"deck":-4,"clearance":2,"wetCells":12})
    );
    for z in 4..=7 {
        for x in -1..=1 {
            for y in -8..=-5 {
                assert_eq!(at(&first, [x, y, z]), None, "overwrote {x} {y} {z}");
            }
            assert!(at(&first, [x, -4, z]).is_some());
        }
    }
    let old = e.export(e.token()).unwrap();
    let no = run(&mut e, hill([-4, 5], [4, 5]));
    assert_eq!(no["pending"], 0);
    assert!(
        no["warning"].as_str().unwrap().contains("桥下"),
        "{}",
        no["warning"]
    );
    assert_eq!(old, e.export(e.token()).unwrap());
    op["op"]["project"] = json!(1);
    op["op"]["dependencies"] = json!(2);
    op["op"]["street"]["id"] = json!(1);
    op["op"]["street"]["path"] = json!([[9, 20], [9, -9]]);
    let second = apply(&mut e, op);
    for z in 4..=7 {
        assert_eq!(at(&second, [0, -4, z]), Some("minecraft:air"));
        assert!(at(&second, [9, -4, z]).is_some());
        assert_eq!(at(&second, [9, -7, z]), None);
    }
    let saved = e.export(e.token()).unwrap();
    let (mut reopened, _) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
    let restored = run(&mut reopened, json!({"action":"undo"}));
    assert_eq!(
        restored["worldProject"]["changed"],
        first["worldProject"]["changed"]
    );
}

fn channel() -> Volume {
    let mut v = ground();
    let water = v
        .register(BlockState::new("minecraft:water").unwrap())
        .unwrap();
    for x in -16..32 {
        for z in 4..=7 {
            v.put([x, -7, z], water).unwrap();
        }
    }
    v
}
#[test]
fn a_bridge_refuses_incomplete_width_uneven_water_short_approaches_and_existing_obstructions() {
    for case in 0..6 {
        let mut v = channel();
        let mut op = road_only("grid", 3);
        let s = &mut op["op"]["street"];
        s["bridge"] = json!(true);
        let water = v
            .register(BlockState::new("minecraft:water").unwrap())
            .unwrap();
        let solid = v
            .register(BlockState::new("minecraft:gold_block").unwrap())
            .unwrap();
        match case {
            0 => {
                v.put([1, -6, 5], water).unwrap();
            }
            1 => {
                v.put([1, -6, 5], solid).unwrap();
            }
            2 => {
                v.put([0, -4, 6], solid).unwrap();
            }
            3 => s["path"] = json!([[0, 0], [0, 20]]),
            4 => s["path"] = json!([[0, -9], [1, 20]]),
            _ => {
                v.put([-1, -7, 8], water).unwrap();
            }
        }
        let mut e = open(v);
        let prior = e.export(e.token()).unwrap();
        let t = e.token();
        assert!(
            e.run(t, serde_json::from_value(op).unwrap()).is_err(),
            "case {case}"
        );
        assert_eq!(prior, e.export(t).unwrap());
    }
}

#[test]
fn a_drawn_block_uses_the_real_polygon_guards_and_registered_node_trace() {
    let mut e = open(ground());
    let mut op = street(0, 0, None, vec![]);
    op["op"]["street"]["path"] = json!([]);
    let ring = vec![[-12, -12], [26, -12], [26, 26], [-12, 26]];
    op["op"]["street"]["zone"] = json!({"outline":ring,"layout":"block"});
    let plan = apply(&mut e, op);
    let zone = &plan["district"]["street"];
    assert_eq!(zone["enclosed"], 1);
    assert_eq!(zone["zone"]["outline"], json!(ring));
    assert_eq!(
        zone["anchors"].as_array().unwrap().first(),
        zone["anchors"].as_array().unwrap().last()
    );
    let nodes = zone["nodes"].as_array().unwrap();
    assert_eq!(nodes.len(), 6);
    assert_eq!(
        nodes
            .iter()
            .map(|n| n["changeCount"].as_u64().unwrap())
            .sum::<u64>(),
        plan["district"]["writes"].as_array().unwrap().len() as u64
    );
    assert!(
        nodes
            .iter()
            .any(|n| n["nodeId"] == "plot_siting" && n["changeCount"].as_u64().unwrap() > 0)
    );
    for write in plan["district"]["writes"].as_array().unwrap() {
        let [x, _, z]: Point = serde_json::from_value(write["at"].clone()).unwrap();
        assert!((-12..26).contains(&x) && (-12..26).contains(&z));
    }
    let bytes = e.export(e.token()).unwrap();
    let (mut again, _) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    assert!(run(&mut again, json!({"action":"undo"}))["groups"].is_null());
}

#[test]
fn bounded_market_follows_water_without_overflow_and_rejects_crossed_contours() {
    let mut v = ground();
    let water = v
        .register(BlockState::new("minecraft:water").unwrap())
        .unwrap();
    for x in -16..=-4 {
        for z in -16..32 {
            v.put([x, -7, z], water).unwrap();
        }
    }
    let mut e = open(v);
    let mut op = street(0, 0, None, vec![]);
    let s = &mut op["op"]["street"];
    s["shops"] = json!(["fishMarket"]);
    s["path"] = json!([]);
    s["zone"] = json!({"layout":"market","outline":[[-8,-10],[18,23],[-8,23],[18,-10]]});
    let t = e.token();
    assert!(
        e.run(t, serde_json::from_value(op.clone()).unwrap())
            .is_err()
    );
    assert_eq!(e.token(), t);
    // Wider than tall, but the actual river here runs on the Z axis.
    op["op"]["street"]["zone"]["outline"] = json!([[-8, -10], [29, -10], [29, 23], [-8, 23]]);
    let plan = apply(&mut e, op);
    let region = &plan["district"]["street"];
    assert_eq!(region["style"], "waterfront");
    let anchors: Vec<[i32; 2]> = serde_json::from_value(region["anchors"].clone()).unwrap();
    assert!(anchors[0][1].abs_diff(anchors[1][1]) >= 23);
    assert_eq!(region["dryMarket"], false);
    assert!(
        region["path"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p[0].as_i64().unwrap() > -3)
    );
}

#[test]
fn dragging_a_bend_previews_the_exact_candidate_without_mutating_or_stealing_an_existing_preview() {
    let mut e = open(ground());
    let mut op = road_only("hillside", 3);
    op["op"]["street"]["path"] = json!([[0, -9], [-6, 5], [0, 20]]);
    let token = e.token();
    let before = e.export(token).unwrap();
    let request = || serde_json::from_value(op["op"].clone()).unwrap();
    let ghost = e.street_feedback(token, request()).unwrap();
    assert!(ghost.warning.is_none());
    assert!(!ghost.columns.is_empty());
    assert_eq!(before, e.export(token).unwrap());
    let preview = run(&mut e, op.clone());
    assert_eq!(
        preview["pending"].as_u64().unwrap() as usize,
        ghost.columns.len()
    );
    assert!(e.street_feedback(e.token(), request()).is_err());
    let done = run(&mut e, json!({"action":"commit"}));
    assert!(e.street_feedback(token, request()).is_err());
    for [x, z, _, y] in ghost.columns {
        assert!(at(&done, [x, y, z]).is_some());
    }
}
#[test]
fn bedrock_paving_and_lighting_are_native_and_a_java_shop_is_never_silently_substituted() {
    let mut v = ground();
    v.source = "bedrock";
    let mut e = Editor::world_window(
        None,
        Source {
            bedrock: true,
            ..source()
        },
        [0, 0],
        Some(v),
    )
    .unwrap()
    .0;
    let op = street(0, 0, None, vec![]);
    assert!(
        e.run(e.token(), serde_json::from_value(op).unwrap())
            .is_err()
    );
    let mut request = road_only("grid", 3);
    request["op"]["street"]["lampSpacing"] = json!(8);
    let built = apply(&mut e, request);
    assert_eq!(at(&built, [0, -8, 0]), Some("minecraft:stonebrick"));
    assert!(
        built["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p[1] == "minecraft:sea_lantern")
    );
    let archive = e.export(e.token()).unwrap();
    let (mut again, _) = Editor::open(archive, i32::MIN, i32::MAX).unwrap();
    assert!(
        run(&mut again, json!({"action":"undo"}))["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn snapshot_only_the_tavern_then_change_the_original_and_reuse_the_saved_revision_elsewhere() {
    let mut e = open(ground());
    let mut op = street(0, 0, None, vec![]);
    op["op"]["street"]["shops"] = json!(["tavern", "bakery"]);
    let first = apply(&mut e, op.clone());
    let [x, y, z]: Point =
        serde_json::from_value(first["district"]["street"]["shops"][0]["door"].clone()).unwrap();
    let [u, v, w]: Point =
        serde_json::from_value(first["district"]["street"]["shops"][1]["door"].clone()).unwrap();
    let window = [u - 1, v + 2, w - 1];
    let sign = [x, y + 3, z];
    let bar = [x - 2, y + 1, z];
    assert_eq!(
        at(&first, window),
        Some("minecraft:light_blue_stained_glass")
    );
    run(
        &mut e,
        json!({"action":"group","op":{"kind":"enter","id":257}}),
    );
    paint(&mut e, sign, "minecraft:gold_block");
    paint(&mut e, bar, "minecraft:iron_block");
    run(&mut e, json!({"action":"group","op":{"kind":"leave"}}));
    let edited = paint(&mut e, window, "minecraft:emerald_block");
    let mut palette = vec![];
    let mut blocks = vec![];
    for raw in edited["groups"][0]["cells"].as_array().unwrap() {
        let p: Point = serde_json::from_value(raw.clone()).unwrap();
        let material = at(&edited, p).unwrap();
        let i = palette
            .iter()
            .position(|&m| m == material)
            .unwrap_or_else(|| {
                palette.push(material);
                palette.len() - 1
            });
        blocks.push([p[0] - x + 4, p[1] - y, p[2] - z + 2, i as i32]);
    }
    let original = paint(&mut e, sign, "minecraft:diamond_block");
    let mut second = open(ground());
    op["op"]["street"]["path"] = json!([[10, -9], [10, 20]]);
    op["op"]["street"]["templates"] = json!([{
      "source":{"assetId":"snapshot","version":1,"digest":"v1","door":[4,0,2],"toward":[1,0]},
      "palette":palette,"blocks":blocks},null]);
    let restored = apply(&mut second, op);
    assert_eq!(
        at(&restored, [x + 10, y + 3, z]),
        Some("minecraft:gold_block")
    );
    assert_eq!(
        at(&restored, [x + 8, y + 1, z]),
        Some("minecraft:iron_block")
    );
    assert_eq!(
        at(&restored, [u + 9, v + 2, w - 1]),
        Some("minecraft:light_blue_stained_glass")
    );
    assert_eq!(at(&original, window), Some("minecraft:emerald_block"));
    assert_eq!(at(&original, sign), Some("minecraft:diamond_block"));
    assert_eq!(at(&original, bar), Some("minecraft:iron_block"));
}

#[test]
fn repaving_keeps_the_route_shops_and_their_later_edits_in_place() {
    let mut e = open(ground());
    let mut op = street(0, 0, None, vec![]);
    op["op"]["street"]["shops"] = json!(["tavern", "bakery"]);
    let first = apply(&mut e, op.clone());
    let old = &first["district"]["street"];
    let [x, y, z]: Point = serde_json::from_value(old["shops"][0]["door"].clone()).unwrap();
    let [u, v, w]: Point = serde_json::from_value(old["shops"][1]["door"].clone()).unwrap();
    paint(&mut e, [x, y + 3, z], "minecraft:gold_block");
    let changed = paint(&mut e, [u - 1, v + 2, w - 1], "minecraft:emerald_block");
    for s in changed["district"]["street"]["shops"].as_array().unwrap() {
        assert_eq!(s["edited"], true);
    }
    op["op"]["project"] = json!(3);
    op["op"]["dependencies"] = json!(4);
    op["op"]["street"]["id"] = json!(1);
    op["op"]["preset"] = json!("modern");
    let done = apply(&mut e, op);
    assert_eq!(old["path"], done["district"]["street"]["path"]);
    assert_eq!(done["groups"], changed["groups"]);
    assert_eq!(at(&done, [x, y + 3, z]), Some("minecraft:gold_block"));
    assert_eq!(
        at(&done, [u - 1, v + 2, w - 1]),
        Some("minecraft:emerald_block")
    );
    assert_eq!(at(&done, [0, -8, 1]), Some("minecraft:gray_concrete"));
}

#[test]
fn an_authored_shop_can_turn_onto_a_cross_street_without_losing_the_threshold() {
    let mut e = open(ground());
    let mut op = street(0, 0, None, vec![]);
    op["op"]["street"]["shops"] = json!(["tavern"]);
    let first = apply(&mut e, op.clone());
    let [x, y, z]: Point =
        serde_json::from_value(first["district"]["street"]["shops"][0]["door"].clone()).unwrap();
    paint(&mut e, [x, y + 3, z], "minecraft:gold_block");
    op["op"]["project"] = json!(2);
    op["op"]["dependencies"] = json!(3);
    op["op"]["street"]["id"] = json!(1);
    op["op"]["street"]["path"] = json!([[-14, 14], [29, 14]]);
    let changed = apply(&mut e, op);
    let shop = &changed["district"]["street"]["shops"][0];
    assert_eq!(shop["toward"], json!([0, 1]));
    let [u, v, w]: Point = serde_json::from_value(shop["door"].clone()).unwrap();
    assert_eq!(at(&changed, [u, v + 3, w]), Some("minecraft:gold_block"));
    assert_eq!(
        at(&changed, [u, v - 1, w + 1]),
        Some("minecraft:cobblestone")
    );
    assert_ne!(at(&changed, [u, v + 1, w]), Some("minecraft:gold_block"));
}

#[test]
fn replanting_never_obstructs_a_built_road_and_a_reroute_restores_the_new_seed() {
    let mut e = open(ground());
    let mut road = road_only("oldTown", 3);
    let built = apply(&mut e, road.clone());
    assert_eq!(at(&built, [0, -8, 0]), Some("minecraft:stone_bricks"));
    let make = |seed: u32, id: usize| json!({"action":"terrain","op":{"op":"putArea","area":{"id":id,"name":"新林","seed":seed,"feather":1,"outline":[[-6,-5],[4,-5],[4,12],[-6,12]],"recipe":{"kind":"forest","density":100}}}});
    apply(&mut e, make(10, 0));
    let changed = apply(&mut e, make(17, 1));
    for p in changed["worldProject"]["changed"].as_array().unwrap() {
        if p[0][0].as_i64().unwrap().abs() <= 1 {
            assert_eq!(p[0][1], -8, "{p}");
        }
    }
    road["op"]["project"] = json!(3);
    road["op"]["dependencies"] = json!(4);
    road["op"]["street"]["id"] = json!(1);
    road["op"]["street"]["path"] = json!([[10, -9], [10, 20]]);
    let moved = apply(&mut e, road);
    let mut control = open(ground());
    let expected = apply(&mut control, make(17, 0));
    let trees = |s: &Value| {
        s["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p[1].as_str().unwrap().starts_with("minecraft:oak_"))
            .cloned()
            .collect::<Vec<_>>()
    };
    assert!(!trees(&expected).is_empty());
    assert_eq!(trees(&moved), trees(&expected));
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
fn switching_to_keep_generated_trees_requires_explicit_refit_before_moving_the_road() {
    let mut e = open(ground());
    let base = apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"putArea","area":{"name":"河口林","seed":1,"feather":1,"outline":[[-4,-5],[3,-5],[3,14],[-4,14]],"recipe":{"kind":"forest","density":100}}}}),
    );
    let mut op = road_only("grid", 3);
    op["op"]["project"] = json!(1);
    op["op"]["dependencies"] = json!(2);
    let road = apply(&mut e, op.clone());
    let built = &road["district"]["street"];
    assert!(built["clearedTrees"].as_u64().unwrap() > 0);
    op["op"]["project"] = json!(2);
    op["op"]["dependencies"] = json!(3);
    op["op"]["preset"] = json!("modern");
    op["op"]["street"]["id"] = built["id"].clone();
    op["op"]["street"]["preserveTrees"] = json!(true);
    let before = e.export(e.token()).unwrap();
    let request = serde_json::from_value(op["op"].clone()).unwrap();
    let blocked = e.street_feedback(e.token(), request).unwrap();
    assert!(
        blocked
            .warning
            .as_deref()
            .is_some_and(|message| message.contains("改线")),
        "{:?}",
        blocked.warning
    );
    assert_eq!(before, e.export(e.token()).unwrap());
    op["op"]["street"]["refit"] = json!(true);
    let fresh = apply(&mut e, op);
    let after = &fresh["district"]["street"];
    assert_ne!(built["path"], after["path"]);
    assert_eq!(after["clearedTrees"], 0);
    for cell in base["worldProject"]["changed"].as_array().unwrap() {
        if cell[1] == "minecraft:oak_log" || cell[1] == "minecraft:oak_leaves" {
            let p: Point = serde_json::from_value(cell[0].clone()).unwrap();
            assert_eq!(at(&fresh, p), cell[1].as_str(), "missing {p:?}");
        }
    }
    let undone = run(&mut e, json!({"action":"undo"}));
    assert_eq!(
        road["worldProject"]["changed"],
        undone["worldProject"]["changed"]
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
    let [x, _, z] = *logs.iter().find(|p| p[0] < 3).unwrap();
    let mut keep = street(2, 0, None, vec![]);
    keep["op"]["street"]["preserveTrees"] = json!(true);
    keep["op"]["street"]["shops"] = json!([]);
    keep["op"]["street"]["path"] = json!([[x, z], [x, 20]]);
    let source = e.export(e.token()).unwrap();
    assert!(
        e.run(e.token(), serde_json::from_value(keep).unwrap())
            .is_err()
    );
    assert_eq!(source, e.export(e.token()).unwrap());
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

#[test]
fn manual_membership_cannot_detach_doors_reassign_locked_shops_or_absorb_the_road() {
    let mut e = open(ground());
    let first = apply(&mut e, street(0, 0, None, vec![]));
    let summary = &first["district"]["street"];
    let shops = &summary["shops"];
    let [a, b] = [0, 1].map(|i| shops[i]["group"].as_u64().unwrap() as usize);
    let reject = |e: &mut Editor, kind: &str, id: usize, pos: &Value, reason: &str| {
        let token = e.token();
        let action = json!({"action":"group","op":{"kind":kind,"id":id,"cells":[pos]}});
        let error = e
            .run(token, serde_json::from_value(action).unwrap())
            .err()
            .unwrap();
        assert!(error.contains(reason), "{error}");
        assert_eq!(e.token(), token);
    };
    reject(&mut e, "remove", a, &shops[0]["door"], "入口");
    reject(&mut e, "add", a, &summary["path"][2], "路面");
    let moved = apply(&mut e, street(1, 10, Some(1), vec![b]));
    let fixed = &moved["district"]["street"]["shops"][1];
    assert_eq!(fixed["locked"], true);
    reject(&mut e, "remove", b, &fixed["door"], "锁定");
}
