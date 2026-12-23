//! Use a compact OWS1 transfer fixture. The WebView2 test covers real Archivox bytes.
use owf_session::editing::{Action, Editor, Status};
use serde_json::{Value, json};

fn kit(a: &str, b: &str) -> Vec<u8> {
    let header = serde_json::to_vec(&json!({
        "format":"schem","data_version":3465,"size":[2,1,1],"offset":[0,0,0],
        "entities":[],"palette":[{"id":"minecraft:air"},{"id":a},{"id":b}]
    }))
    .unwrap();
    let mut bytes = b"OWS1".to_vec();
    bytes.extend((header.len() as u32).to_le_bytes());
    bytes.extend(header);
    bytes.extend([1, 0, 2, 0, 31, 139, 8, 0]);
    bytes
}
fn fixture() -> (Editor, u64) {
    let (mut e, p) = Editor::open(vec![0], i32::MIN, i32::MAX).unwrap();
    let t = p.edit.unwrap().token;
    for (n, b) in [
        kit("minecraft:stone", "minecraft:oak_planks"),
        kit("minecraft:glass", "minecraft:bricks"),
    ]
    .into_iter()
    .enumerate()
    {
        let a = e.import_asset(t, format!("kit{n}.schem"), b).unwrap();
        assert_eq!(a.id as usize, n + 1);
    }
    let t=run(&mut e,t,json!({"kind":"place","library_id":"kit","name":"甲","version":1,"asset_id":1,"asset_version":1,
        "target":[-16,80,0],"anchor":[0,0,0],"orientation":{"rotation":90,"mirror":"x"}})).token;
    let t = e.run(t, Action::Commit).unwrap().edit.unwrap().token;
    (e, t)
}
fn action(op: Value) -> Action {
    serde_json::from_value(json!({"action":"instance","op":op})).unwrap()
}
fn run(e: &mut Editor, t: u64, op: Value) -> Status {
    e.run(t, action(op)).unwrap().edit.unwrap()
}
fn upgrade() -> Value {
    json!({"kind":"upgrade","id":1,"previous":1,"library_id":"kit","version":2,"asset_id":2,"asset_version":1})
}
fn edit(e: &mut Editor, t: u64) -> u64 {
    let a=serde_json::from_value(json!({"action":"preview","stroke":{"min":[-16,80,0],"max":[-16,80,0],"brush":{"id":"minecraft:gold_block"}}})).unwrap();
    let t = e.run(t, a).unwrap().edit.unwrap().token;
    e.run(t, Action::Commit).unwrap().edit.unwrap().token
}
#[test]
fn upgrade_conflict_is_atomic_and_lock_keeps_a_manual_edit() {
    let (mut e, t) = fixture();
    let t = edit(&mut e, t);
    let before = e.export(t).unwrap();
    assert!(e.run(t, action(upgrade())).is_err());
    assert_eq!(e.instance_conflict(), Some([-16, 80, 0]));
    assert_eq!(e.export(t).unwrap(), before);
    let s = run(
        &mut e,
        t,
        json!({"kind":"mark","id":1,"part":{"id":"roof","name":"手改塔顶","role":"roof","locked":true,"bounds":[[-16,80,0],[-16,80,0]]}}),
    );
    let p = run(&mut e, s.token, upgrade());
    assert_eq!(p.pending, 1);
    assert_eq!(
        serde_json::to_value(&p).unwrap()["instance_preview"]["preserved"],
        json!([[-16, 80, 0]])
    );
    assert!(e.run(s.token, Action::Commit).is_err());
    let t = e.run(p.token, Action::Commit).unwrap().edit.unwrap().token;
    assert!(e.run(t, action(upgrade())).is_err());
    let file = e.export(t).unwrap();
    let (mut reopened, p) = Editor::open(file, i32::MIN, i32::MAX).unwrap();
    let old = reopened
        .run(p.edit.unwrap().token, Action::Undo)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(
        serde_json::to_value(&old).unwrap()["instances"][0]["version"],
        1
    );
    let new = reopened.run(old.token, Action::Redo).unwrap().edit.unwrap();
    assert_eq!(
        serde_json::to_value(new).unwrap()["instances"][0]["version"],
        2
    );
}
#[test]
fn mismatched_ids_removed_versions_and_protection_never_commit() {
    let (mut e, t) = fixture();
    let mut wrong = upgrade();
    wrong["library_id"] = json!("other");
    assert!(e.run(t, action(wrong)).is_err());
    let at = [-16, 80, -1];
    let t = e
        .run(t, Action::Protect { min: at, max: at })
        .unwrap()
        .edit
        .unwrap()
        .token;
    assert!(e.run(t, action(upgrade())).is_err());
    let t = e.run(t, Action::Unlock).unwrap().edit.unwrap().token;
    let p = run(&mut e, t, upgrade());
    let s = e.remove_asset(p.token, 2).unwrap().edit.unwrap();
    assert_eq!(s.pending, 0);
    assert!(e.run(p.token, Action::Commit).is_err());
    assert!(e.run(s.token, Action::Commit).is_err());
    assert_eq!(
        serde_json::to_value(s).unwrap()["instances"][0]["version"],
        1
    );
}
