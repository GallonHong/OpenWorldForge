//! Synthetic crossing over negative chunk coordinates, independent of private saves.
use owf_formats::Volume;
use owf_session::{
    editing::{
        Action, Editor,
        streaming::{
            Source,
            synchronize::{Decision, Migration},
        },
    },
    world_browser::Browser,
};
use owf_world::block::BlockState;
use serde_json::{Value, json};
type Point = [i32; 3];
fn source(ch: char) -> Source {
    Source {
        source_id: ch.to_string().repeat(64),
        name: "同名旧桥".into(),
        data_version: 3465,
        bedrock: false,
    }
}
fn set(v: &mut Volume, p: Point, name: &str) {
    let id = v.register(BlockState::new(name).unwrap()).unwrap();
    v.put(p, id).unwrap();
}
fn span() -> Volume {
    let mut v = Volume::new("java");
    for x in [-1, 0] {
        for y in [3, 4] {
            v.known_pages.insert([x, y, 0]);
        }
    }
    for x in -8..=8 {
        set(&mut v, [x, 65, 6], "minecraft:stone");
    }
    for x in [-4, 5] {
        for y in 54..65 {
            set(&mut v, [x, y, 6], "minecraft:cobblestone");
        }
    }
    v
}
fn open() -> Editor {
    Editor::world_window(None, source('a'), [0, 0], Some(span()))
        .unwrap()
        .0
}
fn action(cmd: Value) -> Action {
    serde_json::from_value(cmd).unwrap()
}
fn railing() -> Action {
    action(
        json!({"action":"preview","stroke":{"min":[-1,66,6],"max":[1,66,6],"brush":{"id":"minecraft:oak_planks"}}}),
    )
}
fn bridge() -> Editor {
    let mut editor = open();
    editor.run(editor.token(), railing()).unwrap();
    editor.run(editor.token(), Action::Commit).unwrap();
    editor
}
fn changed(editor: &mut Editor, op: Action) -> usize {
    editor
        .run(editor.token(), op)
        .unwrap()
        .edit
        .unwrap()
        .world_project
        .unwrap()
        .changed
        .len()
}

#[test]
fn first_write_failure_retains_preview_and_does_not_publish_backups() {
    let mut editor = open();
    let before = editor.export(editor.token()).unwrap();
    let browser = Browser::default();
    let mut fail = |_rev, _bytes: &[u8]| Err("模拟磁盘空间不足");
    let preview = editor
        .run_window_action_with_draft(
            editor.token(),
            railing(),
            None,
            &browser,
            None,
            Some(&mut fail),
        )
        .unwrap();
    let status = preview.edit.unwrap();
    assert_eq!((status.pending, status.cursor, status.revision), (3, 0, 0));
    assert!(status.world_project.unwrap().backups.is_empty());
    let token = editor.token();
    assert_eq!(
        editor
            .run_window_action_with_draft(
                token,
                Action::Commit,
                None,
                &browser,
                None,
                Some(&mut fail)
            )
            .err(),
        Some("模拟磁盘空间不足")
    );
    assert_eq!(editor.token(), token);
    assert!(editor.committed_draft(token, 0).is_err());
    let mut written = vec![];
    let mut write = |revision, bytes: &[u8]| {
        assert_eq!(revision, 1);
        assert!(written.is_empty());
        written.extend_from_slice(bytes);
        Ok(())
    };
    editor
        .run_window_action_with_draft(
            token,
            Action::Commit,
            None,
            &browser,
            None,
            Some(&mut write),
        )
        .unwrap();
    assert_ne!(written, before);
    assert_eq!(editor.export(editor.token()).unwrap(), written);
    let (mut offline, view) = Editor::open(written, i32::MIN, i32::MAX).unwrap();
    assert_eq!(view.edit.unwrap().world_project.unwrap().changed.len(), 3);
    assert_eq!(changed(&mut offline, Action::Undo), 0);
    assert_eq!(changed(&mut offline, Action::Redo), 3);
}

#[test]
fn changed_pier_on_the_next_page_requires_review_without_taking_unrelated_houses() {
    let mut old = bridge();
    let snapshot = old.export(old.token()).unwrap();
    let mut incoming = span();
    // The isolated tree behind an undeveloped bank has no continuous load path.
    set(&mut incoming, [7, 64, 11], "minecraft:oak_log");
    let mut no_conflict = Migration::begin(&old, old.token(), source('b')).unwrap();
    no_conflict.capture([0, 0], incoming.clone()).unwrap();
    let r = no_conflict.review(&old).unwrap();
    assert_eq!((r.copied, r.conflicts.len(), r.can_replay), (3, 0, true));
    let (mut next, _) = no_conflict.finish(&old, &[]).unwrap();
    let mut house = Volume::new("java");
    house.known_pages.insert([400, 4, 0]);
    set(&mut house, [6402, 67, 6], "minecraft:bricks");
    let (mut away, view) =
        Editor::world_window(Some(&mut next), source('b'), [400, 0], Some(house.clone())).unwrap();
    let visible = serde_json::to_value(view).unwrap();
    assert!(
        visible["palette"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == "minecraft:bricks" && s["count"] == 1)
    );
    assert!(Editor::world_window(Some(&mut old), source('b'), [400, 0], Some(house)).is_err());
    assert!(Editor::world_window(Some(&mut old), source('a'), [400, 0], None).is_err());
    // Save while looking at a distant unedited area: reopen at a recoverable centre.
    let (mut fork, view) =
        Editor::open(away.export(away.token()).unwrap(), i32::MIN, i32::MAX).unwrap();
    assert_eq!(
        view.edit.unwrap().world_project.unwrap().source,
        source('b')
    );
    assert_eq!(changed(&mut fork, Action::Undo), 0);
    assert_eq!(changed(&mut fork, Action::Redo), 3);
    assert_eq!(changed(&mut away, Action::Undo), 0);
    let pier = [-4, 56, 6];
    assert!(incoming.grid.remove(pier).is_some());
    let mut conflict = Migration::begin(&old, old.token(), source('c')).unwrap();
    conflict.capture([0, 0], incoming.clone()).unwrap();
    let report = conflict.review(&old).unwrap();
    assert_eq!(report.conflicts.len(), 3);
    assert!(
        report
            .conflicts
            .iter()
            .all(|r| r.dependency == Some(pier) && r.can_keep)
    );
    assert!(conflict.finish(&old, &[]).is_err());
    let decisions = report
        .conflicts
        .iter()
        .map(|r| Decision {
            at: r.at,
            keep_edit: r.at[0] != 0,
        })
        .collect::<Vec<_>>();
    let (adapted, view) = conflict.finish(&old, &decisions).unwrap();
    assert_eq!(view.edit.unwrap().world_project.unwrap().changed.len(), 2);
    let (mut reopened, _) =
        Editor::open(adapted.export(adapted.token()).unwrap(), i32::MIN, i32::MAX).unwrap();
    assert_eq!(changed(&mut reopened, Action::Undo), 0);
    assert_eq!(old.export(old.token()).unwrap(), snapshot);
    assert!(
        old.verify_world_backup(old.token(), [0, 0], &source('a'), &incoming)
            .is_err()
    );
    old.verify_world_backup(old.token(), [0, 0], &source('a'), &span())
        .unwrap();
    let (mut initial, _) = Editor::open(snapshot, i32::MIN, i32::MAX).unwrap();
    assert_eq!(changed(&mut initial, Action::Undo), 0);
    assert_eq!(changed(&mut initial, Action::Redo), 3);
}

#[test]
fn an_old_group_cannot_silently_claim_a_rebuilt_block_in_the_new_world() {
    let mut old = open();
    old.run(
        old.token(),
        action(json!({"action":"group","op":{"kind":"start","cells":[[-1,65,6],[0,65,6]]}})),
    )
    .unwrap();
    let mut replaced = span();
    set(&mut replaced, [-1, 65, 6], "minecraft:glass");
    let mut migration = Migration::begin(&old, old.token(), source('e')).unwrap();
    migration.capture([0, 0], replaced).unwrap();
    let review = migration.review(&old).unwrap();
    assert_eq!(review.conflicts.len(), 1);
    assert_eq!(review.conflicts[0].at, [-1, 65, 6]);
    assert!(!review.conflicts[0].can_keep);
    assert!(!review.can_replay);
    assert!(migration.finish(&old, &[]).is_err());
    let (_, view) = migration
        .finish(
            &old,
            &[Decision {
                at: [-1, 65, 6],
                keep_edit: false,
            }],
        )
        .unwrap();
    let status = view.edit.unwrap();
    assert_eq!(status.groups[0].cells, vec![[0, 65, 6]]);
    assert!(status.world_project.unwrap().changed.is_empty());
}
