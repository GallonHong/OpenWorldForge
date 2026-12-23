//! Manual-editor reference for P1-15. No model gets a token or commit permission here.
use owf_session::editing::{Action, Editor};
use owf_world::tools::Box3i;
use serde_json::{Value, json};

fn shop(source: &[u8]) -> Vec<u8> {
    // A transient OWS1 transport fixture, following editing/schematic.rs.
    let meta = serde_json::to_vec(&json!({
        "size":[3,3,3],"offset":[-17,64,0],"entities":[],
        "palette":[{"id":"minecraft:air"},{"id":"minecraft:stone"}]
    }))
    .unwrap();
    let mut data = b"OWS1".to_vec();
    data.extend_from_slice(&(meta.len() as u32).to_le_bytes());
    data.extend(meta);
    for _ in 0..27 {
        data.extend_from_slice(&1u16.to_le_bytes());
    }
    data.extend_from_slice(source);
    data
}

#[test]
fn manual_shop_window_changes_one_cell_and_rejects_a_protected_floor() {
    let req: Value = serde_json::from_str(include_str!(
        "../../../contracts/building-request.example.json"
    ))
    .unwrap();
    let op = &req["operations"][0];
    let (mut editor, initial) = Editor::open(shop(&[31, 139, 8, 0]), i32::MIN, i32::MAX).unwrap();
    let start = initial.edit.unwrap();
    assert_eq!(req["baseRevision"], start.revision);
    let manual: Action = serde_json::from_value(json!({"action":"preview","stroke":{
        "min":op["min"],"max":op["max"],"brush":op["block"]
    }}))
    .unwrap();
    let preview = editor.run(start.token, manual).unwrap().edit.unwrap();
    assert_eq!((preview.revision, preview.pending), (0, 1));
    assert!(editor.run(start.token, Action::Commit).is_err());
    let applied = editor
        .run(preview.token, Action::Commit)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(applied.revision, 1);
    assert!(editor.run(preview.token, Action::Commit).is_err());
    let delta = serde_json::to_value(editor.schematic_delta(applied.token).unwrap()).unwrap();
    assert_eq!(delta["writes"], json!([[-16, 65, 1, 0]]));
    assert_eq!(delta["palette"][0]["id"], "minecraft:glass");
    let (mut via_host, initial) = Editor::open(shop(&[31, 139, 8, 0]), i32::MIN, i32::MAX).unwrap();
    let scope = Box3i::new([-17, 64, 0], [-15, 66, 2]).unwrap();
    let floor = Box3i::new([-17, 64, 0], [-15, 64, 2]).unwrap();
    let p = via_host
        .preview_building(
            initial.edit.unwrap().token,
            scope,
            &[floor],
            serde_json::from_value(req.clone()).unwrap(),
        )
        .unwrap()
        .edit
        .unwrap();
    assert_eq!((p.pending, p.revision), (1, 0));
    let saved = via_host.run(p.token, Action::Commit).unwrap().edit.unwrap();
    let bytes = via_host.export(saved.token).unwrap();
    let (mut loaded, snapshot) = Editor::open(shop(&bytes), i32::MIN, i32::MAX).unwrap();
    let token = snapshot.edit.unwrap().token;
    assert_eq!(
        serde_json::to_value(loaded.schematic_delta(token).unwrap()).unwrap(),
        delta
    );
    let undone_host = loaded.run(token, Action::Undo).unwrap().edit.unwrap();
    assert_eq!(undone_host.revision, 2);
    assert_eq!(
        serde_json::to_value(loaded.schematic_delta(undone_host.token).unwrap()).unwrap()["writes"],
        json!([])
    );
    let undone = editor
        .run(applied.token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(undone.revision, 2);
    let archive = editor.export(undone.token).unwrap();
    let (mut reopened, view) = Editor::open(shop(&archive), i32::MIN, i32::MAX).unwrap();
    let status = view.edit.unwrap();
    assert!(status.redo);
    assert_eq!(status.revision, 2);
    let locked = reopened
        .run(
            status.token,
            Action::Protect {
                min: [-17, 64, 0],
                max: [-15, 64, 2],
            },
        )
        .unwrap()
        .edit
        .unwrap();
    let before = reopened.export(locked.token).unwrap();
    let floor=serde_json::from_value(json!({"action":"preview","stroke":{"min":[-16,64,1],"max":[-16,65,1],"brush":op["block"]}})).unwrap();
    assert!(reopened.run(locked.token, floor).is_err());
    assert_eq!(reopened.export(locked.token).unwrap(), before);
}

#[test]
fn reject_stale_unknown_and_over_budget_requests_without_mutation() {
    let (mut editor, initial) = Editor::open(shop(&[31, 139, 8, 0]), i32::MIN, i32::MAX).unwrap();
    let token = initial.edit.unwrap().token;
    let scope = Box3i::new([-20, 64, -1], [100000, 70, 5]).unwrap();
    let original = editor.export(token).unwrap();
    for (attempt, max_x, expected) in [
        (0, -16, "STALE_CONTEXT"),
        (token, 16, "UNAVAILABLE"),
        (token, 65520, "BUDGET"),
    ] {
        let req = serde_json::from_value(json!({
            "schema":1,"requestId":"bounds","baseRevision":0,
            "selection":{"min":[-17,65,1],"max":[max_x,65,1]},
            "operations":[{"min":[-17,65,1],"max":[max_x,65,1],"block":{"id":"minecraft:glass"}}]
        }))
        .unwrap();
        let rejection = editor
            .preview_building(attempt, scope, &[], req)
            .err()
            .unwrap();
        assert_eq!(rejection.code, expected);
        assert_eq!(editor.export(token).unwrap(), original);
    }
}
