//! Integration tests for P1-16 PRD 002 (T01-T04), river_valley readback,
//! manual block preservation, cancel, undo/redo, and .owfedit save/reopen.
use owf_session::editing::{
    Action, Editor,
    terrain::{TerrainAction, TerrainBlend, TerrainFalloff, TerrainSpace, TerrainTarget},
};
use owf_world::terrain::river_valley;
use serde_json::json;

/// Builds an OWS1 schematic frame matching `tools/terrain/river-valley.mjs` (`small`, seed 1898,
/// `40x25x32`, min `[-20, 56, -16]`) so `Editor::open` opens a realistic Java `.schem` scene.
fn build_river_valley_small_ows1(seed: u64) -> Vec<u8> {
    let origin = [-20_i32, 56_i32, -16_i32];
    let size = [40_usize, 25_usize, 32_usize];
    let [w, h, l] = size;
    let total = w * h * l;

    let mut palette: Vec<serde_json::Value> = vec![
        json!({"id":"minecraft:air","properties":{}}),
        json!({"id":"minecraft:stone","properties":{}}),
        json!({"id":"minecraft:dirt","properties":{}}),
        json!({"id":"minecraft:grass_block","properties":{}}),
        json!({"id":"minecraft:sand","properties":{}}),
        json!({"id":"minecraft:water","properties":{"level":"0"}}),
    ];
    let mut cells = vec![0_u16; total];
    let idx = |x: usize, y: usize, z: usize| -> usize { x + w * (z + l * y) };

    for z in 0..l {
        for x in 0..w {
            let wx = origin[0] + x as i32;
            let wz = origin[2] + z as i32;
            let surf = river_valley(seed, [wx, wz]);
            let g = surf.ground().clamp(origin[1], origin[1] + h as i32 - 1);
            let top_idx = if g <= 63 { 4 } else { 3 };
            for wy in origin[1]..=g {
                let y = (wy - origin[1]) as usize;
                cells[idx(x, y, z)] = if wy == g {
                    top_idx
                } else if g - wy <= 2 && top_idx == 3 {
                    2
                } else {
                    1
                };
            }
            if let Some(w_top) = surf.water() {
                for wy in (g + 1)..=w_top.min(origin[1] + h as i32 - 1) {
                    let y = (wy - origin[1]) as usize;
                    cells[idx(x, y, z)] = 5;
                }
            }
        }
    }

    let _ = &mut palette;
    let header = serde_json::to_vec(&json!({
        "format": "schem",
        "data_version": 3465,
        "size": size,
        "offset": origin,
        "palette": palette,
        "entities": []
    }))
    .unwrap();

    let mut out = Vec::with_capacity(8 + header.len() + total * 2 + 8);
    out.extend_from_slice(b"OWS1");
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(&header);
    for c in cells {
        out.extend_from_slice(&c.to_le_bytes());
    }
    // Stub gzip header marker representing preserved original `.schem` bytes.
    out.extend_from_slice(&[
        31, 139, 8, 0, 0, 0, 0, 0, 0, 3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    out
}

fn terrain_action(op: TerrainAction) -> Action {
    Action::Terrain { op }
}

#[test]
fn t02_t04_movable_ridge_spaces_protection_cancel_undo_and_owfedit_reopen() {
    let ows1 = build_river_valley_small_ows1(1898);
    let (mut editor, initial) = Editor::open(ows1.clone(), i32::MIN, i32::MAX).unwrap();
    let mut token = initial.edit.unwrap().token;

    // 1. Place a manual stone block (simulating a town entrance marker) at Z=10 outside the ridge's path.
    let manual_preview = editor
        .run(
            token,
            serde_json::from_value(json!({
                "action": "preview",
                "stroke": {
                    "min": [-17, 65, 10],
                    "max": [-17, 65, 10],
                    "brush": { "id": "minecraft:stone_bricks" }
                }
            }))
            .unwrap(),
        )
        .unwrap();
    token = manual_preview.edit.unwrap().token;
    let manual_commit = editor.run(token, Action::Commit).unwrap();
    token = manual_commit.edit.unwrap().token;

    // 2. Add a movable ridge at east X=10..14 and an object-bound stroke + world-bound stroke.
    let add_ridge = editor
        .run(
            token,
            terrain_action(TerrainAction::AddObject {
                name: "东坡山脊".into(),
                start: [12.0, -4.0],
                end: [12.0, 4.0],
                radius: 4.0,
                strength: 1.0,
                falloff: TerrainFalloff::Smooth,
                blend: TerrainBlend::RaiseTo { target: 76.0 },
            }),
        )
        .unwrap();
    assert!(add_ridge.edit.as_ref().unwrap().pending > 0);
    token = add_ridge.edit.unwrap().token;
    let c1 = editor.run(token, Action::Commit).unwrap();
    token = c1.edit.unwrap().token;

    // Attach an object-space +2 offset stroke (anchor-relative [0, 0]) and a world-space stroke at [-6, -10].
    let add_obj_stroke = editor
        .run(
            token,
            terrain_action(TerrainAction::AddStroke {
                name: "山脊冠顶".into(),
                start: [0.0, 0.0],
                end: [0.0, 0.0],
                radius: 2.5,
                strength: 1.0,
                falloff: TerrainFalloff::Linear,
                blend: TerrainBlend::Offset { amount: 2.0 },
                space: TerrainSpace::Object { object_id: 1 },
            }),
        )
        .unwrap();
    token = add_obj_stroke.edit.unwrap().token;
    let c2 = editor.run(token, Action::Commit).unwrap();
    token = c2.edit.unwrap().token;

    let add_world_stroke = editor
        .run(
            token,
            terrain_action(TerrainAction::AddStroke {
                name: "镇口台地".into(),
                start: [-6.0, -10.0],
                end: [-6.0, -10.0],
                radius: 2.0,
                strength: 1.0,
                falloff: TerrainFalloff::Linear,
                blend: TerrainBlend::Set { target: 68.0 },
                space: TerrainSpace::World,
            }),
        )
        .unwrap();
    token = add_world_stroke.edit.unwrap().token;
    let c3 = editor.run(token, Action::Commit).unwrap();
    token = c3.edit.unwrap().token;

    // 3. T04: Protect a box near the west destination and verify collision rejects the entire move.
    let protected_view = editor
        .run(
            token,
            Action::Protect {
                min: [-20, 60, -6],
                max: [-18, 79, 6],
            },
        )
        .unwrap();
    token = protected_view.edit.as_ref().unwrap().token;
    let rev_before_reject = protected_view.edit.as_ref().unwrap().revision;
    assert!(
        editor
            .run(
                token,
                terrain_action(TerrainAction::MoveObject {
                    id: 1,
                    delta: [-30.0, 0.0],
                }),
            )
            .is_err()
    );
    // Revision and state remain unchanged on rejection.
    let unlocked = editor.run(token, Action::Unlock).unwrap();
    assert_eq!(
        unlocked.edit.as_ref().unwrap().revision,
        rev_before_reject + 1
    );
    token = unlocked.edit.as_ref().unwrap().token;

    // 4. Preview moving the ridge west by 30 blocks, then CANCEL (zero writes, revision unchanged).
    let rev_before_cancel = unlocked.edit.as_ref().unwrap().revision;
    let preview_move = editor
        .run(
            token,
            terrain_action(TerrainAction::MoveObject {
                id: 1,
                delta: [-30.0, 0.0],
            }),
        )
        .unwrap();
    assert!(preview_move.edit.as_ref().unwrap().pending > 0);
    let cancelled = editor
        .run(preview_move.edit.unwrap().token, Action::Cancel)
        .unwrap();
    assert_eq!(cancelled.edit.as_ref().unwrap().pending, 0);
    assert_eq!(cancelled.edit.as_ref().unwrap().revision, rev_before_cancel);
    assert_eq!(
        cancelled.edit.as_ref().unwrap().terrain.objects[0].start,
        [12.0, -4.0]
    );
    token = cancelled.edit.unwrap().token;

    // 5. T02: Actually move ridge west (-30 blocks) and commit; export .owfedit, reopen, undo/redo.
    let move_preview = editor
        .run(
            token,
            terrain_action(TerrainAction::MoveObject {
                id: 1,
                delta: [-30.0, 0.0],
            }),
        )
        .unwrap();
    let moved_commit = editor
        .run(move_preview.edit.unwrap().token, Action::Commit)
        .unwrap();
    let moved_status = moved_commit.edit.unwrap();
    assert_eq!(moved_status.terrain.objects[0].start, [-18.0, -4.0]);
    // World-space stroke remains fixed at [-6, -10].
    assert_eq!(moved_status.terrain.layers[1].start, [-6.0, -10.0]);
    // Schematic delta contains clean net changes (including restoring east old ridge back to base!).
    let delta = editor.schematic_delta(moved_status.token).unwrap();
    let delta_json = serde_json::to_value(&delta).unwrap();
    assert!(!delta_json["writes"].as_array().unwrap().is_empty());

    // Save `.owfedit` and reopen in a fresh `Editor` (re-wrapping with the OWS1 client frame
    // just as `packages/client/src/blueprints.ts` does when reopening blueprint `.owfedit` files).
    let owfedit = editor.export(moved_status.token).unwrap();
    let header_len = u32::from_le_bytes(ows1[4..8].try_into().unwrap()) as usize;
    let frame_prefix_len = 8 + header_len + (40 * 25 * 32) * 2;
    let mut reopened_input = Vec::with_capacity(frame_prefix_len + owfedit.len());
    reopened_input.extend_from_slice(&ows1[..frame_prefix_len]);
    reopened_input.extend_from_slice(&owfedit);
    let (mut reopened, reopened_view) = Editor::open(reopened_input, i32::MIN, i32::MAX).unwrap();
    let reopened_edit = reopened_view.edit.unwrap();
    assert_eq!(reopened_edit.terrain.objects[0].start, [-18.0, -4.0]);
    assert!(reopened_edit.undo);

    // Undo in reopened project restores east position [12, -4].
    let undone = reopened.run(reopened_edit.token, Action::Undo).unwrap();
    let undone_edit = undone.edit.unwrap();
    assert_eq!(undone_edit.terrain.objects[0].start, [12.0, -4.0]);
    assert!(undone_edit.redo);

    // Redo restores west position [-18, -4].
    let redone = reopened.run(undone_edit.token, Action::Redo).unwrap();
    assert_eq!(redone.edit.unwrap().terrain.objects[0].start, [-18.0, -4.0]);
}

#[test]
fn t03_quarter_block_accumulation_and_legacy_owfedit_compat() {
    // 1. Legacy OWE1 without `terrain` field opens cleanly with empty default TerrainDocument.
    let legacy_meta = serde_json::to_vec(&json!({
        "protected": null,
        "steps": [],
        "cursor": 0,
        "revision": 0
    }))
    .unwrap();
    let mut legacy = Vec::new();
    legacy.extend_from_slice(b"OWE1");
    legacy.extend_from_slice(&1_u32.to_le_bytes());
    legacy.push(0); // demo source byte
    legacy.extend_from_slice(&legacy_meta);
    let (_legacy_editor, legacy_view) = Editor::open(legacy, i32::MIN, i32::MAX).unwrap();
    let legacy_edit = legacy_view.edit.unwrap();
    assert_eq!(legacy_edit.terrain.schema, 1);
    assert!(legacy_edit.terrain.objects.is_empty());
    assert!(legacy_edit.terrain.layers.is_empty());

    // 2. T03 inside Editor: four 0.25-block offset strokes accumulate to +1 quantized block.
    let ows1 = build_river_valley_small_ows1(1898);
    let (mut editor, initial) = Editor::open(ows1, i32::MIN, i32::MAX).unwrap();
    let mut token = initial.edit.unwrap().token;
    let mut committed_any = false;
    for i in 1..=4 {
        let res = editor
            .run(
                token,
                terrain_action(TerrainAction::AddStroke {
                    name: format!("微调 {i}"),
                    start: [-10.0, 0.0],
                    end: [-10.0, 0.0],
                    radius: 2.0,
                    strength: 1.0,
                    falloff: TerrainFalloff::Linear,
                    blend: TerrainBlend::Offset { amount: 0.25 },
                    space: TerrainSpace::World,
                }),
            )
            .unwrap();
        let st = res.edit.unwrap();
        token = st.token;
        if st.pending > 0 {
            let c = editor.run(token, Action::Commit).unwrap();
            token = c.edit.unwrap().token;
            committed_any = true;
        }
    }
    assert!(
        committed_any,
        "four 0.25-block offsets must produce quantized block changes"
    );
}

#[test]
fn terrain_rejects_overwriting_manual_building_cells_and_honors_layer_locks() {
    let ows1 = build_river_valley_small_ows1(1898);
    let (mut editor, initial) = Editor::open(ows1, i32::MIN, i32::MAX).unwrap();
    let mut token = initial.edit.unwrap().token;

    // Place a manual block right at [0, 62, 0] (in the valley).
    let p = editor
        .run(
            token,
            serde_json::from_value(json!({
                "action": "preview",
                "stroke": {
                    "min": [0, 62, 0],
                    "max": [0, 62, 0],
                    "brush": { "id": "minecraft:gold_block" }
                }
            }))
            .unwrap(),
        )
        .unwrap();
    token = editor
        .run(p.edit.unwrap().token, Action::Commit)
        .unwrap()
        .edit
        .unwrap()
        .token;

    // Attempting to sculpt directly over [0, 62, 0] is rejected to preserve manual building.
    assert!(
        editor
            .run(
                token,
                terrain_action(TerrainAction::AddStroke {
                    name: "覆盖测试".into(),
                    start: [0.0, 0.0],
                    end: [0.0, 0.0],
                    radius: 2.0,
                    strength: 1.0,
                    falloff: TerrainFalloff::Linear,
                    blend: TerrainBlend::RaiseTo { target: 72.0 },
                    space: TerrainSpace::World,
                }),
            )
            .is_err()
    );

    // Add a valid stroke at [-14, -10], commit, lock it, and confirm locked stroke rejects edits.
    let ok_prev = editor
        .run(
            token,
            terrain_action(TerrainAction::AddStroke {
                name: "北坡小丘".into(),
                start: [-14.0, -10.0],
                end: [-14.0, -10.0],
                radius: 3.0,
                strength: 1.0,
                falloff: TerrainFalloff::Smooth,
                blend: TerrainBlend::Offset { amount: 2.0 },
                space: TerrainSpace::World,
            }),
        )
        .unwrap();
    token = editor
        .run(ok_prev.edit.unwrap().token, Action::Commit)
        .unwrap()
        .edit
        .unwrap()
        .token;

    let locked = editor
        .run(
            token,
            terrain_action(TerrainAction::SetLock {
                target: TerrainTarget::Layer { id: 1 },
                locked: true,
            }),
        )
        .unwrap();
    token = locked.edit.unwrap().token;
    assert!(
        editor
            .run(token, terrain_action(TerrainAction::DeleteStroke { id: 1 }),)
            .is_err()
    );
}

fn build_layered_ows1(
    origin: [i32; 3],
    size: [usize; 3],
    mut block_at: impl FnMut(i32, i32, i32) -> u16,
    palette: serde_json::Value,
) -> Vec<u8> {
    let [w, h, l] = size;
    let total = w * h * l;
    let header = serde_json::to_vec(&json!({
        "format": "schem",
        "data_version": 3465,
        "size": size,
        "offset": origin,
        "palette": palette,
        "entities": []
    }))
    .unwrap();
    let mut out = Vec::with_capacity(8 + header.len() + total * 2 + 8);
    out.extend_from_slice(b"OWS1");
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(&header);
    for y in 0..h {
        for z in 0..l {
            for x in 0..w {
                let id = block_at(
                    origin[0] + x as i32,
                    origin[1] + y as i32,
                    origin[2] + z as i32,
                );
                out.extend_from_slice(&id.to_le_bytes());
            }
        }
    }
    out.extend_from_slice(&[31, 139, 8, 0]);
    out
}

fn reopen_with_ows1(ows1: &[u8], owfedit: &[u8], size: [usize; 3]) -> Vec<u8> {
    let header_len = u32::from_le_bytes(ows1[4..8].try_into().unwrap()) as usize;
    let prefix_len = 8 + header_len + (size[0] * size[1] * size[2]) * 2;
    let mut out = Vec::with_capacity(prefix_len + owfedit.len());
    out.extend_from_slice(&ows1[..prefix_len]);
    out.extend_from_slice(owfedit);
    out
}

fn apply_terrain(
    editor: &mut Editor,
    token: u64,
    op: TerrainAction,
) -> owf_session::editing::Status {
    let preview = editor.run(token, terrain_action(op)).unwrap().edit.unwrap();
    if preview.pending == 0 {
        return preview;
    }
    editor
        .run(preview.token, Action::Commit)
        .unwrap()
        .edit
        .unwrap()
}

#[test]
fn rev3_deep_strata_caves_ores_foliage_and_restore_are_preserved() {
    let origin = [-16, 60, -16];
    let size = [32, 16, 32];
    let palette = json!([
        {"id":"minecraft:air"},
        {"id":"minecraft:bedrock"},
        {"id":"minecraft:diamond_ore"},
        {"id":"minecraft:dirt"},
        {"id":"minecraft:grass_block"},
        {"id":"minecraft:oak_leaves"}
    ]);
    // Y=60 bedrock, Y=61 cave air everywhere except diamond_ore at [0,61,0],
    // Y=62 dirt, Y=63 grass, Y=70 oak leaves above [0,_,0].
    let ows1 = build_layered_ows1(
        origin,
        size,
        |x, y, z| match y {
            60 => 1,
            61 => {
                if x == 0 && z == 0 {
                    2
                } else {
                    0
                }
            }
            62 => 3,
            63 => 4,
            70 if x == 0 && z == 0 => 5,
            _ => 0,
        },
        palette,
    );

    let (mut editor, init) = Editor::open(ows1.clone(), i32::MIN, i32::MAX).unwrap();
    let st0 = init.edit.unwrap();

    // Raise grass at [0, 0] by +3.
    let st1 = apply_terrain(
        &mut editor,
        st0.token,
        TerrainAction::AddStroke {
            name: "抬高表层".into(),
            start: [0.0, 0.0],
            end: [0.0, 0.0],
            radius: 3.0,
            strength: 1.0,
            falloff: TerrainFalloff::Smooth,
            blend: TerrainBlend::Offset { amount: 3.0 },
            space: TerrainSpace::World,
        },
    );
    let delta1 = serde_json::to_value(editor.schematic_delta(st1.token).unwrap()).unwrap();
    let writes1 = delta1["writes"].as_array().unwrap();
    assert!(writes1.iter().any(|w| w[0] == 0 && w[1] == 66 && w[2] == 0));
    assert!(
        writes1.iter().all(|w| w[1].as_i64().unwrap() > 62),
        "deep bedrock (60), cave/ore (61), and dirt (62) must never be modified when raising grass"
    );
    assert!(
        !writes1.iter().any(|w| w[0] == 0 && w[1] == 70 && w[2] == 0),
        "existing oak leaves above the raised hill must remain untouched"
    );

    // Lower a nearby spot [8, 0] by -2 -> removes grass/dirt above Y=61 without touching Y=60 bedrock.
    let st2 = apply_terrain(
        &mut editor,
        st1.token,
        TerrainAction::AddStroke {
            name: "浅挖坑".into(),
            start: [8.0, 0.0],
            end: [8.0, 0.0],
            radius: 2.0,
            strength: 1.0,
            falloff: TerrainFalloff::Linear,
            blend: TerrainBlend::Offset { amount: -2.0 },
            space: TerrainSpace::World,
        },
    );
    let delta2 = serde_json::to_value(editor.schematic_delta(st2.token).unwrap()).unwrap();
    let writes2 = delta2["writes"].as_array().unwrap();
    assert!(
        writes2.iter().all(|w| w[1].as_i64().unwrap() >= 61),
        "shallow lower must preserve Y=60 bedrock"
    );

    // Disabling both layers restores exact base state (zero net schematic delta writes).
    let st3 = apply_terrain(
        &mut editor,
        st2.token,
        TerrainAction::UpdateStroke {
            id: 1,
            name: None,
            start: None,
            end: None,
            radius: None,
            strength: None,
            falloff: None,
            blend: None,
            space: None,
            enabled: Some(false),
            hidden: None,
        },
    );
    let st4 = apply_terrain(
        &mut editor,
        st3.token,
        TerrainAction::UpdateStroke {
            id: 2,
            name: None,
            start: None,
            end: None,
            radius: None,
            strength: None,
            falloff: None,
            blend: None,
            space: None,
            enabled: Some(false),
            hidden: None,
        },
    );
    let restored_delta = serde_json::to_value(editor.schematic_delta(st4.token).unwrap()).unwrap();
    assert!(
        restored_delta["writes"].as_array().unwrap().is_empty(),
        "restoring original surface must leave zero net block diffs"
    );

    // Save/reopen preserves undo/redo and strata protection.
    let saved = editor.export(st4.token).unwrap();
    let (mut reopened, view) =
        Editor::open(reopen_with_ows1(&ows1, &saved, size), i32::MIN, i32::MAX).unwrap();
    let u1 = reopened
        .run(view.edit.unwrap().token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert!(u1.terrain.layers[1].enabled);
    let r1 = reopened.run(u1.token, Action::Redo).unwrap().edit.unwrap();
    assert!(!r1.terrain.layers[1].enabled);
}

#[test]
fn rev3_metadata_history_undo_redo_branching_and_reopen() {
    let origin = [-16, 60, -16];
    let size = [32, 16, 32];
    let palette = json!([
        {"id":"minecraft:air"},
        {"id":"minecraft:bedrock"},
        {"id":"minecraft:dirt"},
        {"id":"minecraft:grass_block"}
    ]);
    let ows1 = build_layered_ows1(
        origin,
        size,
        |_, y, _| match y {
            60 => 1,
            61 | 62 => 2,
            63 => 3,
            _ => 0,
        },
        palette,
    );
    let (mut editor, init) = Editor::open(ows1.clone(), i32::MIN, i32::MAX).unwrap();
    let st0 = init.edit.unwrap();

    // Four 0.25-block sub-block strokes accumulate to +1 on the 4th stroke.
    let mut tok = st0.token;
    for i in 1..=4 {
        let st = apply_terrain(
            &mut editor,
            tok,
            TerrainAction::AddStroke {
                name: format!("微调{i}"),
                start: [0.0, 0.0],
                end: [0.0, 0.0],
                radius: 2.0,
                strength: 1.0,
                falloff: TerrainFalloff::Linear,
                blend: TerrainBlend::Offset { amount: 0.25 },
                space: TerrainSpace::World,
            },
        );
        tok = st.token;
    }
    let delta_after_4 = serde_json::to_value(editor.schematic_delta(tok).unwrap()).unwrap();
    assert!(
        delta_after_4["writes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w[0] == 0 && w[1] == 64 && w[2] == 0)
    );

    // Rename stroke 1 (metadata-only) and lock stroke 1 (metadata-only).
    let renamed = apply_terrain(
        &mut editor,
        tok,
        TerrainAction::UpdateStroke {
            id: 1,
            name: Some("主抬高".into()),
            start: None,
            end: None,
            radius: None,
            strength: None,
            falloff: None,
            blend: None,
            space: None,
            enabled: None,
            hidden: None,
        },
    );
    assert_eq!(renamed.terrain.layers[0].name, "主抬高");

    let locked = apply_terrain(
        &mut editor,
        renamed.token,
        TerrainAction::SetLock {
            target: TerrainTarget::Layer { id: 1 },
            locked: true,
        },
    );
    assert!(locked.terrain.layers[0].locked);

    // Save and reopen before undoing metadata steps.
    let saved = editor.export(locked.token).unwrap();
    let (mut reopened, view) =
        Editor::open(reopen_with_ows1(&ows1, &saved, size), i32::MIN, i32::MAX).unwrap();
    let re = view.edit.unwrap();
    assert!(re.terrain.layers[0].locked);
    assert_eq!(re.terrain.layers[0].name, "主抬高");

    // Undo lock -> unlocks without changing name, count, or blocks.
    let u_lock = reopened.run(re.token, Action::Undo).unwrap().edit.unwrap();
    assert_eq!(u_lock.terrain.layers.len(), 4);
    assert!(!u_lock.terrain.layers[0].locked);
    assert_eq!(u_lock.terrain.layers[0].name, "主抬高");
    assert_eq!(
        serde_json::to_value(reopened.schematic_delta(u_lock.token).unwrap()).unwrap(),
        delta_after_4
    );

    // Undo rename -> restores original name while keeping all 4 strokes.
    let u_rename = reopened
        .run(u_lock.token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(u_rename.terrain.layers.len(), 4);
    assert_eq!(u_rename.terrain.layers[0].name, "微调1");

    // Branch history after undo: new metadata edit discards old redo stack.
    let branched = apply_terrain(
        &mut reopened,
        u_rename.token,
        TerrainAction::UpdateStroke {
            id: 1,
            name: Some("分支名称".into()),
            start: None,
            end: None,
            radius: None,
            strength: None,
            falloff: None,
            blend: None,
            space: None,
            enabled: None,
            hidden: None,
        },
    );
    assert!(!branched.redo);
    assert_eq!(branched.terrain.layers[0].name, "分支名称");
    assert!(!branched.terrain.layers[0].locked);

    // Undo branch edit, then undo 4th (64.00), 3rd (63.75), and 2nd (63.50 -> rounds to 64) strokes.
    let u_branch = reopened
        .run(branched.token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    let u_4 = reopened
        .run(u_branch.token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(u_4.terrain.layers.len(), 3);
    assert!(
        serde_json::to_value(reopened.schematic_delta(u_4.token).unwrap()).unwrap()["writes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w[0] == 0 && w[1] == 64 && w[2] == 0),
        "0.75 total offset still rounds to +1"
    );
    let u_3 = reopened.run(u_4.token, Action::Undo).unwrap().edit.unwrap();
    assert_eq!(u_3.terrain.layers.len(), 2);
    assert!(
        serde_json::to_value(reopened.schematic_delta(u_3.token).unwrap()).unwrap()["writes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w[0] == 0 && w[1] == 64 && w[2] == 0),
        "0.50 total offset still rounds half away from zero to +1"
    );
    let u_2 = reopened.run(u_3.token, Action::Undo).unwrap().edit.unwrap();
    assert_eq!(u_2.terrain.layers.len(), 1);
    assert!(
        serde_json::to_value(reopened.schematic_delta(u_2.token).unwrap()).unwrap()["writes"]
            .as_array()
            .unwrap()
            .is_empty(),
        "0.25 total offset rounds back to base 63 with zero net block writes"
    );
}

#[test]
fn rev3_smoothing_halo_keeps_manual_blocks_and_protected_or_direct_hit_still_rejects() {
    let origin = [-56, 60, -12];
    let size = [112, 16, 24];
    let palette = json!([
        {"id":"minecraft:air"},
        {"id":"minecraft:bedrock"},
        {"id":"minecraft:dirt"},
        {"id":"minecraft:grass_block"}
    ]);
    let ows1 = build_layered_ows1(
        origin,
        size,
        |_, y, _| match y {
            60 => 1,
            61 | 62 => 2,
            63 => 3,
            _ => 0,
        },
        palette,
    );
    let (mut editor, init) = Editor::open(ows1, i32::MIN, i32::MAX).unwrap();
    let st0 = init.edit.unwrap();

    // Place a manual gold block in the read-only smoothing halo outside the brush radius.
    let p = editor
        .run(
            st0.token,
            serde_json::from_value(json!({
                "action": "preview",
                "stroke": {
                    "min": [-17, 64, -1],
                    "max": [-17, 64, -1],
                    "brush": { "id": "minecraft:gold_block" }
                }
            }))
            .unwrap(),
        )
        .unwrap()
        .edit
        .unwrap();
    let placed = editor.run(p.token, Action::Commit).unwrap().edit.unwrap();

    // Add a ridge at [-8, -2]..[8, 2] and move west 32 blocks: [-17, 64, -1] is untouched.
    let ridge = apply_terrain(
        &mut editor,
        placed.token,
        TerrainAction::AddObject {
            name: "东坡".into(),
            start: [-8.0, -2.0],
            end: [8.0, 2.0],
            radius: 3.0,
            strength: 0.75,
            falloff: TerrainFalloff::Smooth,
            blend: TerrainBlend::RaiseTo { target: 74.0 },
        },
    );
    let moved = apply_terrain(
        &mut editor,
        ridge.token,
        TerrainAction::MoveObject {
            id: ridge.terrain.objects[0].id,
            delta: [-32.0, 0.0],
        },
    );
    assert_eq!(moved.terrain.objects[0].start, [-40.0, -2.0]);

    // A smooth brush whose kernel halo (radius 2 + kernel 2) touches [-17, -1] without changing it
    // on flat terrain stays accepted as metadata/no-op.
    let halo_smooth = apply_terrain(
        &mut editor,
        moved.token,
        TerrainAction::AddStroke {
            name: "外圈平滑".into(),
            start: [-13.0, -1.0],
            end: [-13.0, -1.0],
            radius: 2.0,
            strength: 0.5,
            falloff: TerrainFalloff::Linear,
            blend: TerrainBlend::Smooth {
                kernel_radius: 2,
                iterations: 1,
            },
            space: TerrainSpace::World,
        },
    );
    assert_eq!(halo_smooth.terrain.layers.len(), 1);

    // Direct intersection with manual block [-17, 64, -1] MUST be rejected atomically.
    assert!(
        editor
            .run(
                halo_smooth.token,
                terrain_action(TerrainAction::AddStroke {
                    name: "直击金块".into(),
                    start: [-17.0, -1.0],
                    end: [-17.0, -1.0],
                    radius: 2.0,
                    strength: 1.0,
                    falloff: TerrainFalloff::Linear,
                    blend: TerrainBlend::RaiseTo { target: 70.0 },
                    space: TerrainSpace::World,
                }),
            )
            .is_err()
    );

    // Protected zone overlapping target MUST be rejected atomically.
    let protected = editor
        .run(
            halo_smooth.token,
            Action::Protect {
                min: [30, 60, -2],
                max: [34, 70, 2],
            },
        )
        .unwrap()
        .edit
        .unwrap();
    assert!(
        editor
            .run(
                protected.token,
                terrain_action(TerrainAction::AddStroke {
                    name: "侵入保护区".into(),
                    start: [32.0, 0.0],
                    end: [32.0, 0.0],
                    radius: 3.0,
                    strength: 1.0,
                    falloff: TerrainFalloff::Linear,
                    blend: TerrainBlend::RaiseTo { target: 70.0 },
                    space: TerrainSpace::World,
                }),
            )
            .is_err()
    );
}

#[test]
fn rev3_non_origin_blueprint_sculpt_move_undo_and_reopen() {
    let origin = [200, 100, -180];
    let size = [32, 16, 32];
    let palette = json!([
        {"id":"minecraft:air"},
        {"id":"minecraft:bedrock"},
        {"id":"minecraft:dirt"},
        {"id":"minecraft:grass_block"}
    ]);
    let ows1 = build_layered_ows1(
        origin,
        size,
        |_, y, _| match y {
            100 => 1,
            101 | 102 => 2,
            103 => 3,
            _ => 0,
        },
        palette,
    );
    let (mut editor, init) = Editor::open(ows1.clone(), i32::MIN, i32::MAX).unwrap();
    let st0 = init.edit.unwrap();

    // Ridge placed around blueprint center [216, -164], nowhere near world origin [0, 0].
    let ridge = apply_terrain(
        &mut editor,
        st0.token,
        TerrainAction::AddObject {
            name: "远端山脊".into(),
            start: [212.0, -166.0],
            end: [220.0, -162.0],
            radius: 3.0,
            strength: 1.0,
            falloff: TerrainFalloff::Smooth,
            blend: TerrainBlend::RaiseTo { target: 110.0 },
        },
    );
    let moved = apply_terrain(
        &mut editor,
        ridge.token,
        TerrainAction::MoveObject {
            id: ridge.terrain.objects[0].id,
            delta: [-4.0, 2.0],
        },
    );
    assert_eq!(moved.terrain.objects[0].start, [208.0, -164.0]);
    let delta = serde_json::to_value(editor.schematic_delta(moved.token).unwrap()).unwrap();
    let writes = delta["writes"].as_array().unwrap();
    assert!(
        writes
            .iter()
            .any(|w| w[0] == 208 && w[1] == 110 && w[2] == -164)
    );
    assert!(
        writes.iter().all(|w| w[1].as_i64().unwrap() > 100),
        "non-origin blueprint bedrock at Y=100 must remain untouched"
    );

    let saved = editor.export(moved.token).unwrap();
    let (mut reopened, view) =
        Editor::open(reopen_with_ows1(&ows1, &saved, size), i32::MIN, i32::MAX).unwrap();
    let undone = reopened
        .run(view.edit.unwrap().token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(undone.terrain.objects[0].start, [212.0, -166.0]);
}
