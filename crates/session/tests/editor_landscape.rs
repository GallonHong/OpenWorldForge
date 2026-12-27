//! Isolated in-memory Java windows, including negative elevations and a page seam.
use owf_formats::Volume;
use owf_session::editing::{Editor, streaming::Source};
use owf_world::block::BlockState;
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn source() -> Source {
    Source {
        source_id: "b".repeat(64),
        name: "地形回归".into(),
        bedrock: false,
        data_version: 3465,
    }
}
fn ground() -> Volume {
    let mut base = Volume::new("java");
    let stone = base
        .register(BlockState::new("minecraft:stone").unwrap())
        .unwrap();
    for cx in [-1, 0] {
        base.known_pages.insert([cx, -1, 0]);
        for x in cx * 16..cx * 16 + 16 {
            for z in 0..16 {
                for y in -16..=-8 {
                    base.put([x, y, z], stone).unwrap();
                }
            }
        }
    }
    base
}
fn open(base: Volume) -> Editor {
    Editor::world_window(None, source(), [0, 0], Some(base))
        .unwrap()
        .0
}
fn run(editor: &mut Editor, action: Value) -> Value {
    let preview = editor
        .run(editor.token(), serde_json::from_value(action).unwrap())
        .unwrap();
    serde_json::to_value(preview.edit.unwrap()).unwrap()
}
fn brush(path: Value) -> Value {
    json!({"action":"terrain","op":{"op":"brush","name":"河岸护坡","samples":path,"radius":1,"strength":1,"falloff":"linear","space":{"kind":"world"},"blend":{"mode":"offset","amount":2}}})
}
fn cells(status: &Value) -> BTreeSet<[i32; 3]> {
    status["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| serde_json::from_value(c[0].clone()).unwrap())
        .collect()
}

#[test]
fn bent_retraced_stroke_is_one_edit_and_survives_undo_redo_reload() {
    let mut editor = open(ground());
    let path = json!([[-4., 4.], [4., 4.], [4., 10.], [4., 4.]]);
    let raised = run(&mut editor, brush(path.clone()));
    assert_eq!(raised["revision"], 1, "{}", raised["warning"]);
    assert_eq!(raised["pending"], 0);
    assert_eq!(raised["terrain"]["layers"][0]["samples"], path);
    let changed = cells(&raised);
    assert_eq!(changed.len(), (9 + 6) * 2);
    for y in [-7, -6] {
        assert!(changed.contains(&[-1, y, 4]) && changed.contains(&[0, y, 4]));
        assert!(changed.contains(&[4, y, 10]));
        assert!(!changed.contains(&[0, y, 7]));
    }
    let archive = editor.export(editor.token()).unwrap();
    let (mut reopened, view) = Editor::open(archive, i32::MIN, i32::MAX).unwrap();
    assert_eq!(view.edit.unwrap().terrain.layers[0].samples.len(), 4);
    let undone = run(&mut reopened, json!({"action":"undo"}));
    assert!(cells(&undone).is_empty());
    assert_eq!(undone["undo"], false);
    assert_eq!(
        cells(&run(&mut reopened, json!({"action":"redo"}))),
        changed
    );
}

#[test]
fn gesture_conflicts_are_located_and_atomic() {
    for (problem, reason) in [
        ("foundation", "地基"),
        ("tunnel", "空腔"),
        ("door", "台阶"),
        ("missing", "补读"),
        ("entity", "实体"),
        ("protected", "保护区"),
    ] {
        let mut base = ground();
        match problem {
            "foundation" => {
                let id = base
                    .register(BlockState::new("minecraft:oak_planks").unwrap())
                    .unwrap();
                base.put([4, -8, 5], id).unwrap();
            }
            "tunnel" => {
                base.grid.remove([4, -10, 5]);
            }
            "door" => {
                let id = base
                    .register(BlockState::new("minecraft:oak_door").unwrap())
                    .unwrap();
                base.put([5, -7, 5], id).unwrap();
            }
            "missing" => {
                base.known_pages.remove(&[0, -1, 0]);
            }
            "entity" => {
                base.entity_cells.insert([4, -7, 5]);
            }
            _ => {}
        }
        let mut editor = open(base);
        let mut revision = json!(0);
        if problem == "protected" {
            revision = run(
                &mut editor,
                json!({"action":"protect","min":[4,-7,5],"max":[4,-6,5]}),
            )["revision"]
                .clone();
        }
        let refused = run(&mut editor, brush(json!([[-5, 5], [4, 5]])));
        assert_eq!(refused["revision"], revision, "{problem}");
        assert_eq!(refused["pending"], 0);
        assert!(cells(&refused).is_empty());
        let message = refused["warning"].as_str().unwrap();
        assert!(
            message.contains('X') && message.contains('Z') && message.contains(reason),
            "{problem} {message}"
        );
    }
}

#[test]
fn off_path_manual_edits_remain_and_direct_hit_does_not_mutate_the_project() {
    let mut editor = open(ground());
    run(
        &mut editor,
        json!({"action":"preview","stroke":{"min":[0,-7,7],"max":[0,-7,7],"brush":{"id":"minecraft:gold_block"}}}),
    );
    run(&mut editor, json!({"action":"commit"}));
    let raised = run(&mut editor, brush(json!([[-5, 4], [5, 4], [5, 10]])));
    assert_eq!(raised["revision"], 2);
    let previous = cells(&raised);
    let conflict = run(&mut editor, brush(json!([[-5, 7], [0, 7]])));
    assert!(conflict["warning"].as_str().unwrap().contains("手改"));
    assert_eq!(conflict["revision"], 2);
    assert_eq!(cells(&conflict), previous);
    let undone = run(&mut editor, json!({"action":"undo"}));
    assert_eq!(
        undone["worldProject"]["changed"],
        json!([[[0, -7, 7], "minecraft:gold_block"]])
    );
}

#[test]
fn oversize_and_empty_trails_are_rejected_before_history() {
    let mut editor = open(ground());
    for p in [vec![], vec![[0, 0]; 4097]] {
        let action = serde_json::from_value(brush(json!(p))).unwrap();
        assert!(editor.run(editor.token(), action).is_err());
    }
    let applied = run(&mut editor, brush(json!([[0, 7]])));
    assert_eq!(applied["revision"], 1);
    assert_eq!(cells(&applied).len(), 2);
}

#[test]
fn live_feedback_matches_commit_but_never_mutates_or_survives_a_stale_token() {
    let mut editor = open(ground());
    let path = brush(json!([[-3, 5], [4, 5], [4, 9]]));
    let op = || serde_json::from_value(path["op"].clone()).unwrap();
    let token = editor.token();
    let archive = editor.export(token).unwrap();
    let report = editor.terrain_feedback(token, op()).unwrap();
    assert!(report.warning.is_none());
    assert_eq!(report.columns.len(), 12);
    assert!(
        report
            .columns
            .iter()
            .all(|[_, _, a, b]| (*a, *b) == (-8, -6))
    );
    assert_eq!(editor.token(), token);
    assert_eq!(archive, editor.export(token).unwrap());
    let rejected = editor
        .terrain_feedback(
            token,
            serde_json::from_value(brush(json!([[1, 2], [19, 2]]))["op"].clone()).unwrap(),
        )
        .unwrap();
    assert!(rejected.columns.is_empty() && rejected.warning.unwrap().contains("补读"));
    assert_eq!(editor.token(), token);
    let applied = run(&mut editor, path.clone());
    assert!(editor.terrain_feedback(token, op()).is_err());
    let changed = cells(&applied);
    assert_eq!(changed.len(), 24);
    for [x, z, a, b] in report.columns {
        for y in a + 1..=b {
            assert!(changed.contains(&[x, y, z]));
        }
    }
}

fn area(recipe: Value) -> Value {
    json!({"action":"terrain","op":{"op":"putArea","area":{"name":"河岸","seed":401,"feather":1,"outline":[[-9,2],[9,2],[9,14],[-9,14]],"recipe":recipe}}})
}
fn apply(editor: &mut Editor, action: Value) -> Value {
    let preview = run(editor, action);
    assert!(
        preview["pending"].as_u64().unwrap() > 0,
        "候选未生成：{}",
        preview["warning"]
    );
    run(editor, json!({"action":"commit"}))
}
fn count(v: &Value, id: &str) -> usize {
    v["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a[1].as_str().unwrap().starts_with(id))
        .count()
}

#[test]
fn editing_a_forest_replays_the_original_pin_and_cancel_leaves_no_new_forest() {
    let mut editor = open(ground());
    let p = apply(
        &mut editor,
        json!({"action":"terrain","op":{"op":"tree","at":[0,8],"remove":false}}),
    );
    assert_eq!(count(&p, "minecraft:oak_log"), 3);
    let forest = area(json!({"kind":"forest","density":100}));
    let pending = run(&mut editor, forest.clone());
    assert!(
        pending["pending"].as_u64().unwrap() > 0,
        "{}",
        pending["warning"]
    );
    let discarded = run(&mut editor, json!({"action":"cancel"}));
    assert_eq!(cells(&p), cells(&discarded));
    let full = apply(&mut editor, forest);
    assert!(count(&full, "minecraft:oak_log") > 12);
    let mut sparse = area(json!({"kind":"forest","density":0}));
    sparse["op"]["area"]["id"] = json!(1);
    let sparse = apply(&mut editor, sparse);
    // The streaming overlay includes *every touched* coordinate, including
    // original air restored when the previous forest was thinned.
    assert_eq!(cells(&sparse), cells(&full));
    let standing: Vec<_> = sparse["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c[1] != "minecraft:air")
        .cloned()
        .collect();
    assert_eq!(standing, *p["worldProject"]["changed"].as_array().unwrap());
    let blocked = run(&mut editor, brush(json!([[0, 8]])));
    assert!(blocked["warning"].as_str().unwrap().contains("手种树"));
    let archive = editor.export(editor.token()).unwrap();
    let (mut editor, _) = Editor::open(archive, i32::MIN, i32::MAX).unwrap();
    let undo = run(&mut editor, json!({"action":"undo"}));
    assert_eq!(
        undo["worldProject"]["changed"],
        full["worldProject"]["changed"]
    );
    assert_eq!(undo["terrain"]["pins"], json!([[0, 8]]));
    assert_eq!(undo["terrain"]["areas"][0]["recipe"]["density"], 100);
}

#[test]
fn lake_uses_the_real_negative_world_datum_and_never_writes_a_low_bank() {
    let mut editor = open(ground());
    let high = run(
        &mut editor,
        area(json!({"kind":"lake","level":-6,"depth":2})),
    );
    assert!(high["warning"].as_str().unwrap().contains("低口"));
    assert_eq!(high["revision"], 0);
    let lake = apply(
        &mut editor,
        area(json!({"kind":"lake","level":-8,"depth":2})),
    );
    assert!(count(&lake, "minecraft:water") >= 216);
    assert!(cells(&lake).iter().all(|p| p[1] <= -8));
    let restored = apply(
        &mut editor,
        json!({"action":"terrain","op":{"op":"deleteArea","id":1}}),
    );
    assert_eq!(cells(&restored), cells(&lake));
    assert_eq!(count(&restored, "minecraft:stone"), cells(&lake).len());
}

#[test]
fn wooded_preset_combines_height_and_forestry_on_the_existing_world() {
    let mut editor = open(ground());
    let forest = apply(
        &mut editor,
        area(json!({"kind":"wooded","height":2,"density":100})),
    );
    assert!(count(&forest, "minecraft:stone") > 40);
    assert!(count(&forest, "minecraft:oak_log") > 3);
    let reserved = apply(&mut editor, area(json!({"kind":"reserve"})));
    assert_eq!(count(&reserved, "minecraft:oak_log"), 0);
    assert_eq!(
        count(&reserved, "minecraft:stone"),
        count(&forest, "minecraft:stone")
    );
    let undone = run(&mut editor, json!({"action":"undo"}));
    assert_eq!(
        undone["worldProject"]["changed"],
        forest["worldProject"]["changed"]
    );
}

#[test]
fn moving_a_contour_restores_its_old_ground_and_respects_painted_changes() {
    let mut editor = open(ground());
    let mut hill = area(json!({"kind":"mountain","height":3}));
    hill["op"]["area"]["outline"] = json!([[-10, 3], [-3, 3], [-3, 11], [-10, 11]]);
    let first = apply(&mut editor, hill.clone());
    assert!(count(&first, "minecraft:stone") >= 30);
    hill["op"]["area"]["id"] = json!(1);
    hill["op"]["area"]["outline"] = json!([[2, 3], [9, 3], [9, 11], [2, 11]]);
    let second = apply(&mut editor, hill.clone());
    for c in second["worldProject"]["changed"].as_array().unwrap() {
        assert_eq!(
            c[1],
            if c[0][0].as_i64().unwrap() < 0 {
                "minecraft:air"
            } else {
                "minecraft:stone"
            }
        );
    }
    let undo = run(&mut editor, json!({"action":"undo"}));
    assert_eq!(
        undo["worldProject"]["changed"],
        first["worldProject"]["changed"]
    );
    apply(
        &mut editor,
        json!({"action":"preview","stroke":{"min":[5,-7,5],"max":[5,-7,5],"brush":{"id":"minecraft:gold_block"}}}),
    );
    let blocked = run(&mut editor, hill);
    assert_eq!(blocked["pending"], 0);
    assert!(blocked["warning"].as_str().unwrap().contains("手改"));
    assert_eq!(count(&blocked, "minecraft:gold_block"), 1);
    assert_eq!(
        count(&blocked, "minecraft:stone"),
        count(&first, "minecraft:stone")
    );
}

#[test]
fn bedrock_window_uses_native_tree_and_water_states() {
    let mut base = ground();
    base.source = "bedrock";
    let s = Source {
        bedrock: true,
        ..source()
    };
    let mut editor = Editor::world_window(None, s, [0, 0], Some(base)).unwrap().0;
    let tree = apply(
        &mut editor,
        json!({"action":"terrain","op":{"op":"tree","at":[0,8],"remove":false}}),
    );
    assert!(count(&tree, "minecraft:oak_leaves") + count(&tree, "minecraft:leaves") > 0);
    run(&mut editor, json!({"action":"undo"}));
    let lake = apply(
        &mut editor,
        area(json!({"kind":"lake","level":-8,"depth":2})),
    );
    assert_eq!(count(&lake, "minecraft:water"), cells(&lake).len());
}

fn spruce() -> Value {
    json!({"assetId":"local-spruce","name":"云杉","version":2,"digest":"spruce-v2","palette":["minecraft:spruce_log[axis=y]","minecraft:spruce_leaves[distance=1,persistent=true,waterlogged=false]"],"blocks":[[0,0,0,0],[0,1,0,0],[0,2,0,1],[1,2,0,1],[-1,2,0,1]]})
}

#[test]
fn ridge_handles_keep_live_feedback_and_attached_strokes_consistent_across_the_page_seam() {
    let mut e = open(ground());
    let action = |op: Value| json!({"action":"terrain","op":op});
    let draw = json!({"op":"addObject","name":"试验山脊","start":[-10,4],"end":[-10,9],"radius":2,"strength":1,"falloff":"linear","blend":{"mode":"offset","amount":2}});
    let token = e.token();
    let ghost = e
        .terrain_feedback(token, serde_json::from_value(draw.clone()).unwrap())
        .unwrap();
    assert_eq!(e.token(), token);
    assert!(ghost.columns.contains(&[-10, 4, -8, -6]));
    apply(&mut e, action(draw));
    let mut bound = brush(json!([[0, 0], [0, 1]]));
    bound["op"]["space"] = json!({"kind":"object","object_id":1});
    bound["op"]["blend"]["amount"] = json!(1);
    run(&mut e, bound);
    run(&mut e, brush(json!([[-10, 8]])));
    let before = e.export(e.token()).unwrap();
    let moved = json!({"op":"moveObject","id":1,"delta":[16,0]});
    let ghost = e
        .terrain_feedback(e.token(), serde_json::from_value(moved.clone()).unwrap())
        .unwrap();
    assert!(ghost.columns.contains(&[-10, 4, -5, -8]));
    assert!(ghost.columns.contains(&[6, 4, -8, -5]));
    assert!(ghost.columns.contains(&[-10, 8, -4, -6]));
    assert_eq!(before, e.export(e.token()).unwrap());
    let shifted = apply(&mut e, action(moved));
    assert_eq!(shifted["terrain"]["objects"][0]["start"], json!([6., 4.]));
    for op in [
        json!({"op":"updateObject","id":1,"end":[8,10]}),
        json!({"op":"updateObject","id":1,"radius":3}),
        json!({"op":"updateObject","id":1,"blend":{"mode":"offset","amount":4}}),
    ] {
        let ghost = e
            .terrain_feedback(e.token(), serde_json::from_value(op.clone()).unwrap())
            .unwrap();
        assert!(ghost.warning.is_none() && !ghost.columns.is_empty());
        apply(&mut e, action(op));
    }
    let archive = e.export(e.token()).unwrap();
    let (mut restored, _) = Editor::open(archive, i32::MIN, i32::MAX).unwrap();
    let undone = run(&mut restored, json!({"action":"undo"}));
    assert_eq!(undone["terrain"]["objects"][0]["radius"], 3.);
    assert_eq!(undone["terrain"]["objects"][0]["blend"]["amount"], 2.);
    let blocked = restored
        .terrain_feedback(
            restored.token(),
            serde_json::from_value(json!({"op":"moveObject","id":1,"delta":[12,0]})).unwrap(),
        )
        .unwrap();
    assert!(blocked.warning.unwrap().contains("补读"));
}

fn soil() -> Volume {
    let mut v = ground();
    let dirt = v
        .register(BlockState::new("minecraft:dirt").unwrap())
        .unwrap();
    for x in -16..16 {
        for z in 0..16 {
            v.put([x, -8, z], dirt).unwrap();
        }
    }
    v
}
fn live_blocks(v: &Value, id: &str) -> BTreeSet<[i32; 3]> {
    v["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c[1] == id)
        .map(|c| serde_json::from_value(c[0].clone()).unwrap())
        .collect()
}

#[test]
fn expanding_a_lake_moves_only_the_actual_reed_strip_and_blocks_a_flooded_pin() {
    let mut e = open(soil());
    let mut op = area(json!({"kind":"lake","level":-8,"depth":2}));
    op["op"]["area"]["reeds"] = json!(100);
    op["op"]["area"]["outline"] = json!([[-4, 4], [4, 4], [4, 12], [-4, 12]]);
    let initial = apply(&mut e, op.clone());
    let reeds = live_blocks(&initial, "minecraft:sugar_cane");
    assert_eq!(reeds.len(), 32);
    assert!(reeds.contains(&[4, -7, 8]));
    op["op"]["area"]["id"] = json!(1);
    op["op"]["area"]["outline"] = json!([[-4, 4], [8, 4], [8, 12], [-4, 12]]);
    let wider = apply(&mut e, op.clone());
    let next = live_blocks(&wider, "minecraft:sugar_cane");
    assert_eq!(next.len(), 40);
    assert!(!next.contains(&[4, -7, 8]) && next.contains(&[8, -7, 8]));
    let pinned = apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"tree","at":[11,8],"remove":false}}),
    );
    op["op"]["area"]["outline"] = json!([[-4, 4], [13, 4], [13, 12], [-4, 12]]);
    let blocked = run(&mut e, op);
    assert_eq!(
        blocked["worldProject"]["changed"],
        pinned["worldProject"]["changed"]
    );
    assert!(blocked["warning"].as_str().unwrap().contains("手种树"));
    assert_eq!(blocked["pending"], 0);
}

#[test]
fn understory_thinning_preserves_tree_positions_and_feedback_matches_live_forest_brush() {
    let mut e = open(soil());
    let shape = json!({"name":"林下草本","recipe":{"kind":"forest","density":65},"seed":951,"outline":[],"feather":2,"understory":100});
    let op = forest_brush(shape, false, json!([[-8, 8], [8, 8]]), 5);
    let token = e.token();
    let preview = e
        .terrain_feedback(token, serde_json::from_value(op["op"].clone()).unwrap())
        .unwrap();
    assert!(preview.warning.is_none());
    assert_eq!(e.token(), token);
    let covered = run(&mut e, op);
    assert_eq!(cells(&covered).len(), preview.columns.len());
    assert!(count(&covered, "minecraft:fern") > 15);
    let mut a = covered["terrain"]["areas"][0].clone();
    a["understory"] = json!(0);
    let thinned = apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"putArea","area":a}}),
    );
    assert_eq!(count(&thinned, "minecraft:fern"), 0);
    for id in ["minecraft:oak_log", "minecraft:oak_leaves"] {
        assert_eq!(live_blocks(&covered, id), live_blocks(&thinned, id));
    }
}
fn forest_brush(area: Value, erase: bool, path: Value, radius: u8) -> Value {
    json!({"action":"terrain","op":{"op":"forestBrush","area":area,"samples":path,"radius":radius,"erase":erase}})
}
fn commit_if_needed(editor: &mut Editor, op: Value) -> Value {
    let p = run(editor, op);
    if p["pending"].as_u64().unwrap() > 0 {
        run(editor, json!({"action":"commit"}))
    } else {
        p
    }
}
#[test]
fn brush_regenerates_pinned_local_spruce_without_library_after_reopen() {
    let mut e = open(ground());
    let shape = json!({"name":"手刷云杉林","recipe":{"kind":"forest","density":100},"seed":7,"outline":[],"feather":2,"tree":spruce()});
    let full = run(
        &mut e,
        forest_brush(shape, false, json!([[-8, 8], [8, 8]]), 5),
    );
    assert_eq!(full["revision"], 1, "{}", full["warning"]);
    assert_eq!(full["pending"], 0);
    assert!(count(&full, "minecraft:spruce_log") >= 8);
    let p = full["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b[1] == "minecraft:spruce_log")
        .unwrap();
    let at = json!([p[0][0], p[0][2]]);
    let pinned = commit_if_needed(
        &mut e,
        json!({"action":"terrain","op":{"op":"retainTree","at":at}}),
    );
    assert_eq!(
        pinned["terrain"]["saplings"][0]["tree"]["assetId"],
        "local-spruce"
    );
    let deleted = apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"deleteArea","id":1}}),
    );
    assert_eq!(count(&deleted, "minecraft:spruce_log"), 2);
    let bytes = e.export(e.token()).unwrap();
    let (mut reopened, _) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    let moved = apply(
        &mut reopened,
        json!({"action":"terrain","op":{"op":"moveTree","at":at,"to":[12,7]}}),
    );
    assert_eq!(moved["terrain"]["pins"], json!([[12, 7]]));
    assert_eq!(count(&moved, "minecraft:spruce_leaves"), 3);
    let undo = run(&mut reopened, json!({"action":"undo"}));
    assert_eq!(undo["terrain"]["pins"], json!([at]));
}

#[test]
fn erased_walkway_survives_density_and_seed_changes_and_invalid_assets_are_rejected() {
    let mut e = open(ground());
    let base = area(json!({"kind":"forest","density":70}));
    let grown = apply(&mut e, base);
    let edited = run(
        &mut e,
        forest_brush(
            grown["terrain"]["areas"][0].clone(),
            true,
            json!([[0, 2], [0, 13]]),
            2,
        ),
    );
    assert_eq!(edited["pending"], 0);
    let mut changed = edited["terrain"]["areas"][0].clone();
    changed["seed"] = json!(21);
    changed["recipe"]["density"] = json!(100);
    let denser = apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"putArea","area":changed}}),
    );
    assert!(
        denser["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b[0][0].as_i64().unwrap().abs() > 1 || b[1] == "minecraft:air")
    );
    let mut invalid = spruce();
    invalid["blocks"][2][1] = json!(10);
    let token = e.token();
    let bad = serde_json::from_value(
        json!({"action":"terrain","op":{"op":"tree","at":[9,6],"remove":false,"tree":invalid}}),
    )
    .unwrap();
    assert!(e.run(token, bad).is_err());
    assert_eq!(token, e.token());
}

fn terrace(orientation: i32) -> Volume {
    let mut v = ground();
    for dx in 8..=13 {
        for z in 4..=12 {
            for y in -7..=-5 {
                v.put([dx * orientation, y, z], 1).unwrap();
            }
        }
    }
    v
}
#[test]
fn support_is_a_three_wide_opt_in_manual_step_with_two_end_landings() {
    for sign in [1, -1] {
        let mut e = open(terrace(sign));
        let op = json!({"action":"terrain","op":{"op":"supports","from":[0,8],"to":[sign*8,8]}});
        let p = run(&mut e, op.clone());
        assert!(p["pending"].as_u64().unwrap() > 10, "{}", p["warning"]);
        let cancel = run(&mut e, json!({"action":"cancel"}));
        assert!(cells(&cancel).is_empty());
        let done = apply(&mut e, op);
        assert_eq!(count(&done, "minecraft:stone_brick_stairs"), 3);
        let structure = cells(&done);
        assert!(
            structure
                .iter()
                .all(|p| (1..=7).contains(&(p[0] * sign)) && (7..=9).contains(&p[2]))
        );
        for x in 1..=7 {
            let target = -8 + (x * 3) / 7;
            for z in 7..=9 {
                assert!(structure.contains(&[x * sign, target, z]));
            }
        }
        let conflict = run(&mut e, brush(json!([[sign * 4, 8]])));
        assert_eq!(conflict["revision"], 1);
        assert!(conflict["warning"].as_str().unwrap().contains("手改"));
        assert!(cells(&run(&mut e, json!({"action":"undo"}))).is_empty());
    }
}
#[test]
fn support_refuses_an_occupied_flank_low_clearance_and_an_impossible_rise() {
    for variant in 0..3 {
        let mut v = terrace(1);
        if variant < 2 {
            let id = v
                .register(BlockState::new("minecraft:oak_planks").unwrap())
                .unwrap();
            v.put(if variant == 0 { [4, -7, 7] } else { [4, -5, 8] }, id)
                .unwrap();
        }
        let mut e = open(v);
        let done = run(
            &mut e,
            json!({"action":"terrain","op":{"op":"supports","from":[if variant==2{6}else{0},8],"to":[8,8]}}),
        );
        assert_eq!(done["revision"], 0);
        assert_eq!(done["pending"], 0);
        assert!(done["warning"].as_str().unwrap().contains("原坡面"));
        assert!(cells(&done).is_empty());
    }
}

#[test]
fn mountain_footprint_retreats_around_the_door_and_does_not_seal_the_underground() {
    let mut v = ground();
    let door = v
        .register(BlockState::new("minecraft:oak_door").unwrap())
        .unwrap();
    v.put([0, -7, 7], door).unwrap();
    v.grid.remove([-5, -10, 8]);
    let mut e = open(v);
    let hill = apply(&mut e, area(json!({"kind":"mountain","height":6})));
    let changed = cells(&hill);
    assert!(changed.len() > 30);
    for [x, y, z] in changed {
        assert!(x.abs().max((z - 7).abs()) > 1);
        assert!((x + 5).abs().max((z - 8).abs()) > 1);
        if x.abs().max((z - 7).abs()) == 2 {
            assert!(y <= -7);
        }
    }
    let bytes = e.export(e.token()).unwrap();
    let (mut restored, _) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    assert!(cells(&run(&mut restored, json!({"action":"undo"}))).is_empty());
}
