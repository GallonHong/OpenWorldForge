//! Small synthetic windows at arbitrarily distant locations. No map files.
use owf_formats::Volume;
use owf_session::editing::{Action, Editor, streaming::Source};
use owf_world::block::BlockState;
use serde_json::{Value, json};

fn source() -> Source {
    Source {
        source_id: "a".repeat(64),
        name: "跨河新镇".into(),
        bedrock: false,
        data_version: 3465,
    }
}
fn ground(center: i32) -> Volume {
    let mut volume = Volume::new("java");
    let stone = volume
        .register(BlockState::new("minecraft:stone").unwrap())
        .unwrap();
    for x in center - 1..=center + 1 {
        volume.known_pages.insert([x, 4, 0]);
        for a in 0..16 {
            for b in 0..16 {
                volume.put([x * 16 + a, 64, b], stone).unwrap();
            }
        }
    }
    volume
}
fn go(editor: &mut Editor, action: Value) -> Value {
    let preview = editor
        .run(editor.token(), serde_json::from_value(action).unwrap())
        .unwrap();
    serde_json::to_value(preview.edit.unwrap()).unwrap()
}
fn paint(editor: &mut Editor, x: i32) -> Value {
    go(
        editor,
        json!({"action":"preview","stroke":{"min":[x,65,0],"max":[x+1,65,0],"brush":{"id":"minecraft:gold_block"}}}),
    );
    go(editor, json!({"action":"commit"}))
}

#[test]
fn distant_windows_share_history_restore_offline_and_keep_only_changed_neighbourhoods() {
    let (mut editor, _) = Editor::world_window(None, source(), [0, 0], Some(ground(0))).unwrap();
    let status = paint(&mut editor, -1);
    assert_eq!(
        status["worldProject"]["changed"].as_array().unwrap().len(),
        2
    );
    for x in [1, 15, 320, -7100] {
        let (new, view) =
            Editor::world_window(Some(&mut editor), source(), [x, 0], Some(ground(x))).unwrap();
        editor = new;
        let out = serde_json::to_value(view).unwrap();
        assert_eq!(out["min"][0], (x - 1) * 16);
        assert_eq!(out["edit"]["worldProject"]["backups"], json!([[0, 0]]));
        assert_eq!(out["edit"]["revision"], 1);
    }
    paint(&mut editor, -7100 * 16);
    let bytes = editor.export(editor.token()).unwrap();
    let (mut reopened, view) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    assert_eq!(view.edit.unwrap().world_project.unwrap().backups.len(), 2);
    let s = go(&mut reopened, json!({"action":"undo"}));
    assert_eq!(s["worldProject"]["changed"].as_array().unwrap().len(), 2);
    let (mut back, view) =
        Editor::world_window(Some(&mut reopened), source(), [0, 0], None).unwrap();
    let display = serde_json::to_value(view).unwrap();
    assert_eq!(
        display["palette"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == "minecraft:gold_block")
            .unwrap()["count"],
        2
    );
    assert!(
        go(&mut back, json!({"action":"undo"}))["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    go(&mut back, json!({"action":"redo"}));
    assert_eq!(
        go(&mut back, json!({"action":"redo"}))["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
}

#[test]
fn unknown_pages_and_source_disagreement_never_replace_a_good_edit() {
    let (mut editor, _) = Editor::world_window(None, source(), [0, 0], Some(ground(0))).unwrap();
    paint(&mut editor, 0);
    let token = editor.token();
    let unknown:Action=serde_json::from_value(json!({"action":"preview","stroke":{"min":[31,65,0],"max":[32,65,0],"brush":{"id":"minecraft:stone"}}})).unwrap();
    assert!(editor.run(token, unknown).is_err());
    let mut changed = ground(0);
    changed.put([7, 66, 1], 1).unwrap();
    assert!(Editor::world_window(Some(&mut editor), source(), [0, 0], Some(changed)).is_err());
    assert!(Editor::world_window(Some(&mut editor), source(), [42, 0], None).is_err());
    assert_eq!(editor.token(), token);
    assert!(
        go(&mut editor, json!({"action":"undo"}))["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn sync_disjoint_versions_replays_history_and_does_not_touch_the_old_project() {
    use owf_session::editing::streaming::synchronize::Migration;
    let (mut original, _) = Editor::world_window(None, source(), [0, 0], Some(ground(0))).unwrap();
    paint(&mut original, 1);
    let saved = original.export(original.token()).unwrap();
    let mut next = ground(0);
    let brick = next
        .register(BlockState::new("minecraft:bricks").unwrap())
        .unwrap();
    next.put([14, 70, 5], brick).unwrap();
    let mut job = Migration::begin(
        &original,
        original.token(),
        Source {
            source_id: "b".repeat(64),
            ..source()
        },
    )
    .unwrap();
    assert!(job.review(&original).is_err());
    job.capture([0, 0], next).unwrap();
    let result = job.review(&original).unwrap();
    assert_eq!(
        (
            result.copied,
            result.identical,
            result.conflicts.len(),
            result.can_replay
        ),
        (2, 0, 0, true)
    );
    let (fresh, view) = job.finish(&original, &[]).unwrap();
    let data = serde_json::to_value(view).unwrap();
    assert!(
        data["palette"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["id"] == "minecraft:bricks" && b["count"] == 1)
    );
    let (mut reopened, _) =
        Editor::open(fresh.export(fresh.token()).unwrap(), i32::MIN, i32::MAX).unwrap();
    let undo = go(&mut reopened, json!({"action":"undo"}));
    assert!(
        undo["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(undo["worldProject"]["source"]["sourceId"], "b".repeat(64));
    assert_eq!(original.export(original.token()).unwrap(), saved);
}

#[test]
fn sync_reviews_changed_support_and_divergent_writes_and_coalesces_equal_results() {
    use owf_session::editing::streaming::synchronize::{Decision, Migration};
    let (mut old, _) = Editor::world_window(None, source(), [0, 0], Some(ground(0))).unwrap();
    paint(&mut old, 1);
    paint(&mut old, 12);
    let mut latest = ground(0);
    let brick = latest
        .register(BlockState::new("minecraft:bricks").unwrap())
        .unwrap();
    let gold = latest
        .register(BlockState::new("minecraft:gold_block").unwrap())
        .unwrap();
    latest.put([1, 65, 0], brick).unwrap();
    latest.put([2, 65, 0], gold).unwrap();
    latest.put([12, 64, 0], brick).unwrap();
    let mut job = Migration::begin(
        &old,
        old.token(),
        Source {
            source_id: "c".repeat(64),
            ..source()
        },
    )
    .unwrap();
    job.capture([0, 0], latest).unwrap();
    let report = job.review(&old).unwrap();
    assert_eq!(report.identical, 1);
    assert_eq!(report.conflicts.len(), 3);
    assert_eq!(report.conflicts[1].dependency, Some([12, 64, 0]));
    assert!(job.finish(&old, &[]).is_err());
    let answers = report
        .conflicts
        .iter()
        .map(|c| Decision {
            at: c.at,
            keep_edit: c.at[0] >= 12,
        })
        .collect::<Vec<_>>();
    let (_, view) = job.finish(&old, &answers).unwrap();
    let status = view.edit.unwrap().world_project.unwrap();
    assert_eq!(status.changed.len(), 2);
    assert!(status.changed.iter().all(|(p, _)| p[0] >= 12));
    go(&mut old, json!({"action":"undo"}));
    assert!(job.finish(&old, &answers).is_err());
}

#[test]
fn original_entity_payload_is_retained_in_compressed_backups_and_rechecked() {
    let mut original = ground(0);
    original.entity_cells.insert([5, 64, 0]);
    original
        .java_entities
        .insert([5, 64, 0], vec![11; 8192].into());
    let (mut old, _) =
        Editor::world_window(None, source(), [0, 0], Some(original.clone())).unwrap();
    paint(&mut old, 1);
    let file = old.export(old.token()).unwrap();
    assert_eq!(&file[8..13], b"OWM1\x01");
    let (mut reopened, _) = Editor::open(file, i32::MIN, i32::MAX).unwrap();
    original
        .java_entities
        .insert([5, 64, 0], vec![4; 8192].into());
    assert!(Editor::world_window(Some(&mut reopened), source(), [0, 0], Some(original)).is_err());
}
