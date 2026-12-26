//! P1-16 cross-platform reductions of Windows desktop acceptance failures.
//! Use the public editor API and the same transient OWS1 fixture shape as terrain_contract.
use owf_session::editing::{
    Action, Editor, Status,
    terrain::{TerrainAction, TerrainBlend, TerrainFalloff, TerrainSpace, TerrainTarget},
};
use serde_json::json;

fn field() -> (Editor, Status) {
    let header = serde_json::to_vec(&json!({
        "format":"schem","data_version":3465,"size":[112,16,24],"offset":[-56,60,-12],
        "entities":[],"palette":[{"id":"minecraft:air"},{"id":"minecraft:bedrock"},
        {"id":"minecraft:dirt"},{"id":"minecraft:grass_block"}]
    }))
    .unwrap();
    let mut frame = b"OWS1".to_vec();
    frame.extend((header.len() as u32).to_le_bytes());
    frame.extend(header);
    for y in 60..76 {
        let id: u16 = match y {
            60 => 1,
            61 | 62 => 2,
            63 => 3,
            _ => 0,
        };
        for _ in 0..112 * 24 {
            frame.extend(id.to_le_bytes());
        }
    }
    frame.extend([31, 139, 8, 0]);
    let (editor, initial) = Editor::open(frame, i32::MIN, i32::MAX).unwrap();
    (editor, initial.edit.unwrap())
}

fn apply(editor: &mut Editor, token: u64, op: TerrainAction) -> Status {
    let preview = editor
        .run(token, Action::Terrain { op })
        .unwrap()
        .edit
        .unwrap();
    if preview.pending == 0 {
        return preview;
    }
    editor
        .run(preview.token, Action::Commit)
        .unwrap()
        .edit
        .unwrap()
}
fn raise(editor: &mut Editor, token: u64) -> Status {
    apply(
        editor,
        token,
        TerrainAction::AddStroke {
            name: "抬高".into(),
            start: [0., 0.],
            end: [0., 0.],
            radius: 3.,
            strength: 1.,
            falloff: TerrainFalloff::Smooth,
            blend: TerrainBlend::Offset { amount: 2. },
            space: TerrainSpace::World,
        },
    )
}
#[test]
fn raising_ground_preserves_the_deep_bedrock_floor() {
    let (mut editor, start) = field();
    let raised = raise(&mut editor, start.token);
    let delta = serde_json::to_value(editor.schematic_delta(raised.token).unwrap()).unwrap();
    let writes = delta["writes"].as_array().unwrap();
    assert!(writes.iter().any(|w| w[1] == 65));
    assert_eq!(
        writes.iter().filter(|w| w[1] == 60).count(),
        0,
        "raising grass at Y=63 must not replace bedrock at Y=60"
    );
}

#[test]
fn undo_lock_keeps_the_stroke_and_redo_restores_the_lock() {
    let (mut editor, start) = field();
    let raised = raise(&mut editor, start.token);
    let delta = serde_json::to_value(editor.schematic_delta(raised.token).unwrap()).unwrap();
    let id = raised.terrain.layers[0].id;
    let locked = apply(
        &mut editor,
        raised.token,
        TerrainAction::SetLock {
            target: TerrainTarget::Layer { id },
            locked: true,
        },
    );
    assert!(locked.terrain.layers[0].locked);
    let undo = editor
        .run(locked.token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(
        undo.terrain.layers.len(),
        1,
        "undoing a lock must not remove the prior stroke"
    );
    assert!(!undo.terrain.layers[0].locked);
    assert_eq!(
        serde_json::to_value(editor.schematic_delta(undo.token).unwrap()).unwrap(),
        delta
    );
    let redo = editor.run(undo.token, Action::Redo).unwrap().edit.unwrap();
    assert!(redo.terrain.layers[0].locked);
}

#[test]
fn moving_a_ridge_across_a_gap_keeps_manual_blocks_outside_both_footprints() {
    let (mut editor, start) = field();
    let marker=serde_json::from_value(json!({"action":"preview","stroke":{"min":[-17,64,-1],"max":[-17,64,-1],"brush":{"id":"minecraft:gold_block"}}})).unwrap();
    let p = editor.run(start.token, marker).unwrap().edit.unwrap();
    let placed = editor.run(p.token, Action::Commit).unwrap().edit.unwrap();
    let ridge = apply(
        &mut editor,
        placed.token,
        TerrainAction::AddObject {
            name: "东坡".into(),
            start: [-8., -2.],
            end: [8., 2.],
            radius: 3.,
            strength: 0.75,
            falloff: TerrainFalloff::Smooth,
            blend: TerrainBlend::RaiseTo { target: 74. },
        },
    );
    let shifted = apply(
        &mut editor,
        ridge.token,
        TerrainAction::MoveObject {
            id: ridge.terrain.objects[0].id,
            delta: [-32., 0.],
        },
    );
    assert_eq!(shifted.terrain.objects[0].start, [-40., -2.]);
    let delta = serde_json::to_value(editor.schematic_delta(shifted.token).unwrap()).unwrap();
    let writes = delta["writes"].as_array().unwrap();
    let gold = writes
        .iter()
        .find(|w| w[0] == -17 && w[1] == 64 && w[2] == -1)
        .unwrap();
    assert_eq!(
        delta["palette"][gold[3].as_u64().unwrap() as usize]["id"],
        "minecraft:gold_block"
    );
    assert!(writes.iter().any(|w| w[0] == -32 && w[1] == 64));
    assert!(!writes.iter().any(|w| w[0] == 0 && w[1] == 64));
}
