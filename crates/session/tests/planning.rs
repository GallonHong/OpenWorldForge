//! Integration via real session tokens, imported OWS1 asset frames and OWE1.
//! Fixtures generate their own block data. No client or player saves are used.
use owf_session::editing::{
    Action, Editor,
    planning::{Scope, Settings, Weights},
};
use serde_json::{Value, json};

fn weights(n: u32) -> Weights {
    serde_json::from_value(
        json!({"id":"custom","label":"场地权重","distanceWeight":n,"earthworkWeight":2}),
    )
    .unwrap()
}
fn scope() -> Scope {
    Scope {
        min: [-16, 60, -16],
        max: [15, 75, 15],
    }
}
fn settings(id: u64) -> Value {
    json!({"assetId":id,"version":1,"entrance":[2,0,0],"out":[0,-1],"road":[0,63,-13],"searchBudget":25600,"weights":weights(3)})
}
fn parse(v: &Value) -> Settings {
    serde_json::from_value(v.clone()).unwrap()
}
fn project(platform: &str) -> Editor {
    let input = json!({"displayName":"河湾测试","templateId":"superflat","platform":platform,
        "version":if platform=="java"{"1.20.1"}else{"1.20.0"},"origin":[-16,60,-16],"size":[32,16,32],"planeY":64,
        "surfaceBlock":if platform=="java"{"minecraft:grass_block"}else{"minecraft:grass"},"surfaceThickness":3});
    Editor::create_project(serde_json::from_value(input).unwrap())
        .unwrap()
        .0
}
fn warehouse() -> Vec<u8> {
    let header=serde_json::to_vec(&json!({"size":[5,4,5],"format":"schem","data_version":3465,"offset":[-52,68,73],"entities":[],
        "palette":[{"id":"minecraft:air"},{"id":"minecraft:stone_bricks"},{"id":"minecraft:oak_planks"},{"id":"minecraft:glass"},{"id":"minecraft:spruce_planks"}]})).unwrap();
    let mut raw = b"OWS1".to_vec();
    raw.extend((header.len() as u32).to_le_bytes());
    raw.extend(header);
    for y in 0..4 {
        for z in 0..5 {
            for x in 0..5 {
                let id: u16 = match (x, y, z) {
                    (_, 0, _) => 1,
                    (_, 3, _) => 4,
                    (2, _, 0) => 0,
                    (0 | 4, 2, 2) => 3,
                    (0 | 4, _, _) | (_, _, 0 | 4) => 2,
                    _ => 0,
                };
                raw.extend(id.to_le_bytes());
            }
        }
    }
    // Archived bytes are opaque in the OWS1 host contract.
    raw.extend([31, 139, 8, 0]);
    raw
}
fn imported(e: &mut Editor) -> Value {
    let asset = e
        .import_asset(e.token(), "仓库.schem".into(), warehouse())
        .unwrap();
    assert_eq!(asset.size, [5, 4, 5]);
    assert_eq!(asset.block_count, 80);
    settings(asset.id)
}
fn action(s: &Value, revision: u32, id: &str) -> Action {
    serde_json::from_value(json!({"action":"placement_preview","settings":s,"candidateId":id,"revision":revision,"scope":{"min":scope().min,"max":scope().max}})).unwrap()
}
fn probe(e: &Editor, p: [i32; 3]) -> String {
    e.sample_material(e.token(), p).unwrap().id
}

#[test]
fn d01_d02_reports_use_live_columns_and_separate_manual_comparisons_without_mutation() {
    let mut e = project("java");
    let token = e.token();
    let bytes = e.export(token).unwrap();
    for (weight, winner, cost) in [(3, "A", 12), (8, "B", 28), (6, "A", 24)] {
        let r = e
            .suitability_report(token, 0, None, &weights(weight), true)
            .unwrap();
        assert_eq!(r["result"]["winnerId"], winner);
        assert_eq!(r["result"]["ranked"][0]["totalScore"], cost);
        assert_eq!(r["result"]["excluded"][0]["id"], "C");
        assert_eq!(r["facts"]["coordinateSpace"], "world_xz");
        assert_eq!(r["facts"]["cells"][0]["groundY"], Value::Null);
        assert_eq!(r["facts"]["readOnly"], true);
        assert_eq!(r["result"]["readOnly"], true);
        assert_eq!(r["seed"], 1898);
    }
    assert!(
        e.suitability_report(token, 0, None, &weights(101), true)
            .is_err()
    );
    assert!(
        e.suitability_report(token, 1, Some(scope()), &weights(3), false)
            .is_err()
    );
    let live = e
        .suitability_report(token, 0, Some(scope()), &weights(3), false)
        .unwrap();
    assert_eq!(live["facts"]["cells"].as_array().unwrap().len(), 1024);
    assert_eq!(live["facts"]["cells"][0]["groundY"], 63);
    assert_eq!(live["facts"]["cells"][0]["slope"], Value::Null);
    assert_eq!(live["facts"]["cells"][33]["relief"], 0);
    assert_eq!(e.export(token).unwrap(), bytes);
    let locked = e
        .run(
            token,
            Action::Protect {
                min: [-15, 63, -15],
                max: [-15, 65, -15],
            },
        )
        .unwrap()
        .edit
        .unwrap();
    let r = e
        .suitability_report(
            locked.token,
            locked.revision,
            Some(scope()),
            &weights(100),
            false,
        )
        .unwrap();
    assert_eq!(r["facts"]["cells"][33]["protectedConflict"], true);
    assert_eq!(r["facts"]["cells"][33]["cost"], Value::Null);
    assert!(
        e.suitability_report(token, 0, Some(scope()), &weights(3), false)
            .is_err()
    );
}

#[test]
fn d03_one_patch_cancel_commit_undo_redo_and_reopen_without_asset_cache() {
    let mut e = project("java");
    let s = imported(&mut e);
    let initial = e.export(e.token()).unwrap();
    let report = e
        .placement_report(e.token(), 0, scope(), &parse(&s))
        .unwrap();
    let plans = report["alternatives"].as_array().unwrap();
    assert!(!plans.is_empty(), "{report}");
    let top = &plans[0];
    let id = top["id"].as_str().unwrap();
    let floor: [i32; 3] = serde_json::from_value(top["anchor"].clone()).unwrap();
    let route: [i32; 3] = serde_json::from_value(top["path"][0].clone()).unwrap();
    assert_ne!(route, [0, 63, -13]);
    assert_eq!(probe(&e, floor), "minecraft:air");
    assert_eq!(probe(&e, route), "minecraft:grass_block");
    assert!(e.run(e.token(), action(&s, 0, "forged")).is_err());
    let mut changed = s.clone();
    changed["weights"] = json!(weights(8));
    assert!(e.run(e.token(), action(&changed, 0, id)).is_err());
    assert!(e.run(e.token(), action(&s, 1, id)).is_err());
    assert_eq!(e.export(e.token()).unwrap(), initial);
    let preview = e
        .run_interactive(e.token(), action(&s, 0, id), None)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(preview.pending as u64, top["writes"].as_u64().unwrap());
    assert!(
        e.placement_report(preview.token, 0, scope(), &parse(&s))
            .is_err()
    );
    let cancelled = e.run(preview.token, Action::Cancel).unwrap().edit.unwrap();
    assert_eq!(cancelled.revision, 0);
    assert_eq!(e.export(cancelled.token).unwrap(), initial);
    e.run(e.token(), action(&s, 0, id)).unwrap();
    let committed = e.run(e.token(), Action::Commit).unwrap().edit.unwrap();
    assert_eq!(committed.revision, 1);
    assert_eq!(probe(&e, floor), "minecraft:stone_bricks");
    assert_eq!(probe(&e, route), "minecraft:stone_bricks");
    assert_eq!(probe(&e, [0, 63, -13]), "minecraft:grass_block");
    let bytes = e.export(e.token()).unwrap();
    let (mut reopened, _) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    assert!(reopened.list_assets().is_empty());
    assert_eq!(probe(&reopened, floor), "minecraft:stone_bricks");
    let undo = reopened
        .run(reopened.token(), Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert!(!undo.undo);
    assert_eq!(probe(&reopened, floor), "minecraft:air");
    assert_eq!(probe(&reopened, route), "minecraft:grass_block");
    reopened.run(reopened.token(), Action::Redo).unwrap();
    assert_eq!(probe(&reopened, floor), "minecraft:stone_bricks");
}

#[test]
fn d03_version_marker_budget_protection_and_asset_removal_cannot_leave_a_partial_write() {
    let mut e = project("java");
    let s = imported(&mut e);
    for (field, value, code) in [
        ("entrance", Value::Null, "missing_entrance_marker"),
        ("road", Value::Null, "missing_road_anchor"),
        ("searchBudget", json!(1), "search_budget_exceeded"),
    ] {
        let mut bad = s.clone();
        bad[field] = value;
        let r = e
            .placement_report(e.token(), 0, scope(), &parse(&bad))
            .unwrap();
        assert_eq!(r["rejected"][0]["code"], code, "{r}");
        assert!(r["alternatives"].as_array().unwrap().is_empty());
    }
    let mut stale = s.clone();
    stale["version"] = json!(2);
    assert!(
        e.placement_report(e.token(), 0, scope(), &parse(&stale))
            .is_err()
    );
    let first = e
        .placement_report(e.token(), 0, scope(), &parse(&s))
        .unwrap();
    let choice = &first["alternatives"][0];
    let id = choice["id"].as_str().unwrap();
    let pos: [i32; 3] = serde_json::from_value(choice["anchor"].clone()).unwrap();
    let status = e
        .run(e.token(), Action::Protect { min: pos, max: pos })
        .unwrap()
        .edit
        .unwrap();
    let revised = e
        .placement_report(e.token(), status.revision, scope(), &parse(&s))
        .unwrap();
    assert!(
        revised["alternatives"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["id"] != id)
    );
    assert!(e.run(e.token(), action(&s, status.revision, id)).is_err());
    let next = revised["alternatives"][0]["id"].as_str().unwrap();
    let before = e.export(e.token()).unwrap();
    e.run(e.token(), action(&s, status.revision, next)).unwrap();
    e.remove_asset(e.token(), s["assetId"].as_u64().unwrap())
        .unwrap();
    assert!(e.run(e.token(), Action::Commit).is_err());
    assert_eq!(e.export(e.token()).unwrap(), before);
}

fn uneven() -> Editor {
    let header=serde_json::to_vec(&json!({
        "size":[32,16,32],"format":"schem","data_version":3465,"offset":[-16,60,-16],"entities":[],
        "palette":[{"id":"minecraft:air"},{"id":"minecraft:bedrock"},{"id":"minecraft:dirt"},{"id":"minecraft:grass_block","properties":{"snowy":"false"}}]
    })).unwrap();
    let mut frame = b"OWS1".to_vec();
    frame.extend((header.len() as u32).to_le_bytes());
    frame.extend(header);
    for y in 60..=75 {
        for _ in 0..32 {
            for x in -16i32..=15 {
                let h = match x.rem_euclid(5) {
                    1 => 64,
                    3 => 62,
                    _ => 63,
                };
                let state: u16 = if y == 60 {
                    1
                } else if y == h {
                    3
                } else if y < h {
                    2
                } else {
                    0
                };
                frame.extend(state.to_le_bytes());
            }
        }
    }
    frame.extend([31, 139, 8, 0]);
    Editor::open(frame, i32::MIN, i32::MAX).unwrap().0
}

#[test]
fn d03_slope_excavation_fill_and_imported_cells_replay_as_one_patch_above_bedrock() {
    let mut editor = uneven();
    let s = imported(&mut editor);
    let before = editor.export(editor.token()).unwrap();
    let report = editor
        .placement_report(editor.token(), 0, scope(), &parse(&s))
        .unwrap();
    let first = &report["alternatives"][0];
    assert_eq!(first["cut"], 5, "{report}");
    assert_eq!(first["fill"], 5);
    let id = first["id"].as_str().unwrap();
    let [x, y, z]: [i32; 3] = serde_json::from_value(first["anchor"].clone()).unwrap();
    assert_eq!(y, 64);
    editor.run(editor.token(), action(&s, 0, id)).unwrap();
    editor.run(editor.token(), Action::Commit).unwrap();
    for wx in x..x + 5 {
        for wz in z..z + 5 {
            assert_eq!(probe(&editor, [wx, 64, wz]), "minecraft:stone_bricks");
            if wx.rem_euclid(5) == 3 {
                assert_eq!(probe(&editor, [wx, 63, wz]), "minecraft:cobblestone");
            }
        }
    }
    // The eyedropper correctly refuses bedrock. Check the entire exported
    // write set against the original bedrock layer rather than sampling it.
    let delta = serde_json::to_value(editor.schematic_delta(editor.token()).unwrap()).unwrap();
    let writes = delta["writes"].as_array().unwrap();
    assert_eq!(writes.len() as u64, first["writes"].as_u64().unwrap());
    assert!(writes.iter().all(|p| p[1].as_i64().unwrap() > 60));
    assert_ne!(before, editor.export(editor.token()).unwrap());
    let undone = editor
        .run(editor.token(), Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert!(!undone.undo);
    let restored = serde_json::to_value(editor.schematic_delta(editor.token()).unwrap()).unwrap();
    assert_eq!(restored["writes"], json!([]));
    for wx in x..x + 5 {
        if wx.rem_euclid(5) == 3 {
            assert_eq!(probe(&editor, [wx, 63, z]), "minecraft:air")
        }
        if wx.rem_euclid(5) == 1 {
            assert_eq!(probe(&editor, [wx, 64, z]), "minecraft:grass_block")
        }
    }
}

#[test]
fn actual_bedrock_warehouse_roundtrips_native_palette_and_road() {
    use owf_session::{block_eligibility::default_material, build_strokes::export_bedrock};
    use owf_world::tools::Box3i;
    let bytes = export_bedrock(
        Box3i::new([-2, 0, -2], [2, 3, 2]).unwrap(),
        |[x, y, z]| {
            let id = match (x, y, z) {
                (_, 0, _) => "stonebrick",
                (_, 3, _) => "spruce_log",
                (0, _, -2) => "air",
                (-2 | 2, _, _) | (_, _, -2 | 2) => "planks",
                _ => "air",
            };
            default_material("bedrock", &format!("minecraft:{id}"))
                .unwrap()
                .state()
        },
        || false,
    )
    .unwrap();
    let mut e = project("bedrock");
    let id = e
        .import_asset(e.token(), "本地仓库.mcstructure".into(), bytes)
        .unwrap()
        .id;
    let s = settings(id);
    let report = e
        .placement_report(e.token(), 0, scope(), &parse(&s))
        .unwrap();
    let p = &report["alternatives"][0];
    assert!(p["id"].is_string(), "{report}");
    let anchor: [i32; 3] = serde_json::from_value(p["anchor"].clone()).unwrap();
    let road: [i32; 3] = serde_json::from_value(p["path"][0].clone()).unwrap();
    e.run(e.token(), action(&s, 0, p["id"].as_str().unwrap()))
        .unwrap();
    e.run(e.token(), Action::Commit).unwrap();
    let (reopened, _) = Editor::open(e.export(e.token()).unwrap(), i32::MIN, i32::MAX).unwrap();
    let expected = default_material("bedrock", "minecraft:stonebrick").unwrap();
    assert_eq!(
        reopened.sample_material(reopened.token(), anchor).unwrap(),
        expected
    );
    assert_eq!(
        reopened.sample_material(reopened.token(), road).unwrap(),
        expected
    );
}

#[test]
fn manual_cell_forces_a_new_pose_and_road_history_is_a_real_read_only_endpoint() {
    let mut e = project("java");
    let s = imported(&mut e);
    let first = e
        .placement_report(e.token(), 0, scope(), &parse(&s))
        .unwrap();
    let old = &first["alternatives"][0];
    let pos = old["anchor"].clone();
    let brush=serde_json::from_value(json!({"action":"preview","stroke":{"min":pos,"max":pos,"brush":{"id":"minecraft:gold_block"}}})).unwrap();
    e.run(e.token(), brush).unwrap();
    e.run(e.token(), Action::Commit).unwrap();
    let updated = e
        .placement_report(e.token(), 1, scope(), &parse(&s))
        .unwrap();
    assert!(updated["alternatives"][0]["id"].is_string());
    assert_ne!(updated["alternatives"][0]["id"], old["id"]);
    assert!(
        e.run(e.token(), action(&s, 1, old["id"].as_str().unwrap()))
            .is_err()
    );
    let pos: [i32; 3] = serde_json::from_value(pos).unwrap();
    assert_eq!(probe(&e, pos), "minecraft:gold_block");
    let mut e = project("java");
    let mut s = imported(&mut e);
    let road=serde_json::from_value(json!({"action":"road","op":{
        "center":[-9,63,0],"half_span":5,"approaches":[8,8],"outer":[2,9,2],"opening":11,
        "rise":[0,0],"drift":[0,0],"mirrored":false,"build":true,
        "layers":{"road":{"road_surface":"minecraft:gray_concrete","sidewalk":"minecraft:smooth_stone","lamp":"minecraft:sea_lantern","lane_marking":"minecraft:white_concrete","parapet":"minecraft:iron_bars","curb":"minecraft:polished_diorite","roadbed":"minecraft:stone"},
        "instance":{"lane_marking":"none"},"locked":{"lamp":"minecraft:lantern[hanging=false]"}}}})).unwrap();
    e.run(e.token(), road).unwrap();
    e.run(e.token(), Action::Commit).unwrap();
    s["road"] = Value::Null;
    let r = e
        .placement_report(e.token(), 1, scope(), &parse(&s))
        .unwrap();
    let plan = &r["alternatives"][0];
    assert!(plan["id"].is_string(), "{r}");
    let endpoint: [i32; 3] =
        serde_json::from_value(plan["path"].as_array().unwrap().last().unwrap().clone()).unwrap();
    let before = probe(&e, endpoint);
    assert!(matches!(
        before.as_str(),
        "minecraft:smooth_stone" | "minecraft:gray_concrete"
    ));
    e.run(e.token(), action(&s, 1, plan["id"].as_str().unwrap()))
        .unwrap();
    e.run(e.token(), Action::Commit).unwrap();
    assert_eq!(probe(&e, endpoint), before);
}
