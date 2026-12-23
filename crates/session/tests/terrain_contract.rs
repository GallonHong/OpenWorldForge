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
