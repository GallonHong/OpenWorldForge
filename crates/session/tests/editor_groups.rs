//! Synthetic window, external lamp and awning; no primary project or imported source is overwritten.
use owf_session::editing::{Action, Editor, Status};
use serde_json::{Value, json};

fn run(e: &mut Editor, action: Value) -> Status {
    e.run(e.token(), serde_json::from_value(action).unwrap())
        .unwrap()
        .edit
        .unwrap()
}
fn paint(e: &mut Editor, at: [i32; 3], id: &str) -> Status {
    run(
        e,
        json!({"action":"preview","stroke":{"min":at,"max":at,"brush":{"id":id}}}),
    );
    run(e, json!({"action":"commit"}))
}
fn group(e: &mut Editor, op: Value) -> Status {
    run(e, json!({"action":"group","op":op}))
}
fn project() -> Editor {
    Editor::open(vec![0], i32::MIN, i32::MAX).unwrap().0
}
fn assert_owner(status: &Status, id: usize, expected: &[[i32; 3]]) {
    let mut actual = status
        .groups
        .iter()
        .find(|g| g.id == id)
        .unwrap()
        .cells
        .clone();
    let mut sorted = expected.to_vec();
    actual.sort();
    sorted.sort();
    assert_eq!(actual, sorted);
}

#[test]
fn ordinary_sparse_placement_is_independent_and_keeps_manual_edits_on_reopen() {
    let mut e = project();
    let (window, lamp, side, awning) = ([15, 66, -17], [16, 66, -17], [17, 66, -17], [15, 67, -17]);
    paint(&mut e, lamp, "minecraft:gold_block");
    let header = serde_json::to_vec(&json!({"format":"schem","size":[3,1,1],"offset":[0,0,0],
        "palette":[{"id":"minecraft:air"},{"id":"minecraft:stone"}],"entities":[]}))
    .unwrap();
    let mut data = b"OWS1".to_vec();
    data.extend((header.len() as u32).to_le_bytes());
    data.extend(header);
    for state in [1u16, 0, 1] {
        data.extend(state.to_le_bytes());
    }
    data.extend([31, 139, 8, 0]);
    let a = e
        .import_asset(e.token(), "窗台.schem".into(), data)
        .unwrap();
    let req = json!({"action":"tool","tool":{"mode":"place","asset_id":a.id,"asset_version":a.version,
        "target":window,"anchor":[0,0,0],"orientation":{"include_air":false},"empty":false}});
    let preview = run(&mut e, req.clone());
    assert!(preview.groups.is_empty());
    assert!(run(&mut e, json!({"action":"cancel"})).groups.is_empty());
    run(&mut e, req);
    let placed = run(&mut e, json!({"action":"commit"}));
    let id = placed.groups[0].id;
    assert_owner(&placed, id, &[window, side]);
    assert!(placed.instances.is_empty());
    assert_owner(
        &paint(&mut e, window, "minecraft:glass"),
        id,
        &[window, side],
    );
    assert_eq!(
        group(&mut e, json!({"kind":"enter","id":id})).active_group,
        Some(id)
    );
    assert_owner(
        &paint(&mut e, awning, "minecraft:glass"),
        id,
        &[window, side, awning],
    );
    assert_owner(&paint(&mut e, side, "minecraft:air"), id, &[window, awning]);
    assert_owner(
        &run(&mut e, json!({"action":"undo"})),
        id,
        &[window, side, awning],
    );
    let saved = e.export(e.token()).unwrap();
    let (mut restored, preview) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
    let status = preview.edit.unwrap();
    assert!(status.active_group.is_none());
    assert!(status.assets.is_empty());
    assert_owner(&status, id, &[window, side, awning]);
    assert_owner(
        &run(&mut restored, json!({"action":"redo"})),
        id,
        &[window, awning],
    );
    run(&mut restored, json!({"action":"undo"}));
    assert_owner(
        &paint(&mut restored, [16, 67, -17], "minecraft:glass"),
        id,
        &[window, side, awning],
    );
    assert!(restored.run(restored.token(), Action::Redo).is_err());
}

#[test]
fn first_whole_edit_forms_a_sparse_group_rotates_copies_and_rejects_collisions() {
    let mut e = project();
    let (a, b, lamp) = ([-17, 65, 4], [-15, 65, 4], [-16, 65, 4]);
    for p in [a, b, lamp] {
        paint(&mut e, p, "minecraft:glass");
    }
    let request =
        json!({"kind":"transform","cells":[a,b],"delta":[0,0,3],"copy":false,"rotation":0});
    assert!(group(&mut e, request.clone()).groups.is_empty());
    run(&mut e, json!({"action":"cancel"}));
    group(&mut e, request);
    let moved = run(&mut e, json!({"action":"commit"}));
    let id = moved.groups[0].id;
    assert_owner(&moved, id, &[[-17, 65, 7], [-15, 65, 7]]);
    let before = e.export(e.token()).unwrap();
    let collision=serde_json::from_value(json!({"action":"group","op":{"kind":"transform","id":id,"rotation":0,"copy":false,"delta":[1,0,-3]}})).unwrap();
    assert!(e.run(e.token(), collision).is_err());
    assert_eq!(before, e.export(e.token()).unwrap());
    group(
        &mut e,
        json!({"kind":"transform","id":id,"rotation":90,"copy":false,"delta":[0,0,0]}),
    );
    let rotated = run(&mut e, json!({"action":"commit"}));
    assert_owner(&rotated, id, &[[-17, 65, 7], [-17, 65, 9]]);
    group(
        &mut e,
        json!({"kind":"transform","id":id,"rotation":0,"copy":true,"delta":[5,0,0]}),
    );
    let copy = run(&mut e, json!({"action":"commit"}));
    assert_eq!(copy.groups.len(), 2);
    assert_owner(&copy, copy.groups[1].id, &[[-12, 65, 7], [-12, 65, 9]]);
    assert_eq!(run(&mut e, json!({"action":"undo"})).groups.len(), 1);
    assert_owner(
        &run(&mut e, json!({"action":"undo"})),
        id,
        &[[-17, 65, 7], [-15, 65, 7]],
    );
    assert!(run(&mut e, json!({"action":"undo"})).groups.is_empty());
}
#[test]
fn window_change_preserves_exact_group_and_session_entry_but_reopen_exits_group_mode() {
    use owf_session::editing::streaming::Source;
    let src = Source {
        source_id: "b".repeat(64),
        name: "桥头".into(),
        bedrock: false,
        data_version: 3465,
    };
    let window = |x: i32| {
        let mut world = owf_formats::Volume::new("java");
        let stone = world
            .register(owf_world::block::BlockState::new("minecraft:stone").unwrap())
            .unwrap();
        for page in x - 1..=x + 1 {
            world.known_pages.insert([page, 4, 0]);
            world.put([page * 16, 64, 0], stone).unwrap();
        }
        world
    };
    let (mut e, _) = Editor::world_window(None, src.clone(), [0, 0], Some(window(0))).unwrap();
    paint(&mut e, [-1, 65, 1], "minecraft:glass");
    paint(&mut e, [0, 65, 1], "minecraft:glass");
    group(
        &mut e,
        json!({"kind":"transform","cells":[[-1,65,1],[0,65,1]],"delta":[0,0,1],"rotation":0,"copy":false}),
    );
    let id = run(&mut e, json!({"action":"commit"})).groups[0].id;
    group(&mut e, json!({"kind":"enter","id":id}));
    let (mut other, out) =
        Editor::world_window(Some(&mut e), src.clone(), [160, 0], Some(window(160))).unwrap();
    let status = out.edit.unwrap();
    assert_eq!(status.active_group, Some(id));
    assert_owner(&status, id, &[[-1, 65, 2], [0, 65, 2]]);
    let (mut back, out) = Editor::world_window(Some(&mut other), src, [0, 0], None).unwrap();
    assert_eq!(out.edit.unwrap().active_group, Some(id));
    let expected = [[-1, 65, 2], [0, 65, 2], [0, 66, 2]];
    assert_owner(
        &paint(&mut back, [0, 66, 2], "minecraft:glass"),
        id,
        &expected,
    );
    let (_, saved) = Editor::open(back.export(back.token()).unwrap(), i32::MIN, i32::MAX).unwrap();
    let status = saved.edit.unwrap();
    assert_eq!(status.active_group, None);
    assert_owner(&status, id, &expected);
}

#[test]
fn entering_a_hand_selection_is_an_undoable_step_and_leaving_stops_ownership() {
    let mut e = project();
    let a = [-1, 70, 0];
    let b = [1, 70, 0];
    let pane = [1, 71, 1];
    let lamp = [2, 71, 1];
    let created = group(&mut e, json!({"kind":"start","cells":[a,b]}));
    let id = created.active_group.unwrap();
    assert_owner(&created, id, &[a, b]);
    assert!(run(&mut e, json!({"action":"undo"})).groups.is_empty());
    assert_owner(&run(&mut e, json!({"action":"redo"})), id, &[a, b]);
    group(&mut e, json!({"kind":"enter","id":id}));
    assert_owner(&paint(&mut e, pane, "minecraft:glass"), id, &[a, b, pane]);
    group(&mut e, json!({"kind":"leave"}));
    assert_owner(
        &paint(&mut e, lamp, "minecraft:gold_block"),
        id,
        &[a, b, pane],
    );
    let saved = e.export(e.token()).unwrap();
    let (_, view) = Editor::open(saved, i32::MIN, i32::MAX).unwrap();
    assert_owner(&view.edit.unwrap(), id, &[a, b, pane]);
}

#[test]
fn repair_replaces_exactly_one_known_solid_retains_its_group_and_undo_step() {
    let mut e = project();
    let p = [-17, 66, 16];
    paint(&mut e, p, "minecraft:stone");
    let id = group(&mut e, json!({"kind":"start","cells":[p]})).groups[0].id;
    let repair = |a, b, id: &str| {
        serde_json::from_value(
            json!({"action":"repair","stroke":{"min":a,"max":b,"brush":{"id":id}}}),
        )
        .unwrap()
    };
    let valid = || repair(p, p, "minecraft:glass");
    let token = e.token();
    let bytes = e.export(token).unwrap();
    for action in [
        repair(p, [-16, 66, 16], "minecraft:glass"),
        repair([4, 99, 4], [4, 99, 4], "minecraft:glass"),
        repair(p, p, "minecraft:air"),
    ] {
        assert!(e.run_interactive(token, action, None).is_err());
        assert_eq!(e.token(), token);
    }
    assert_eq!(e.export(token).unwrap(), bytes);
    let after = e
        .run_interactive(token, valid(), None)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!((after.cursor, after.pending), (3, 0));
    assert_owner(&after, id, &[p]);
    let undo = run(&mut e, json!({"action":"undo"}));
    assert_eq!(undo.cursor, 2);
    assert_owner(&undo, id, &[p]);
    assert_owner(&run(&mut e, json!({"action":"redo"})), id, &[p]);
    run(&mut e, json!({"action":"protect","min":p,"max":p}));
    let token = e.token();
    assert!(
        e.run_interactive(token, repair(p, p, "minecraft:gold_block"), None)
            .is_err()
    );
    assert_eq!(e.token(), token);
}

#[test]
fn precise_membership_uses_one_reversible_step_and_never_writes_materials() {
    let mut e = project();
    let (a, b, lamp) = ([-17, 66, 1], [-16, 66, 1], [-15, 66, 1]);
    for (p, id) in [
        (a, "minecraft:stone"),
        (b, "minecraft:glass"),
        (lamp, "minecraft:gold_block"),
    ] {
        paint(&mut e, p, id);
    }
    let first = group(&mut e, json!({"kind":"start","cells":[a]}));
    let id = first.active_group.unwrap();
    let joined = group(&mut e, json!({"kind":"add","id":id,"cells":[b]}));
    assert_eq!((joined.cursor, joined.pending), (first.cursor + 1, 0));
    assert_owner(&joined, id, &[a, b]);
    let removed = group(&mut e, json!({"kind":"remove","id":id,"cells":[b]}));
    assert_owner(&removed, id, &[a]);
    let (mut restored, preview) =
        Editor::open(e.export(e.token()).unwrap(), i32::MIN, i32::MAX).unwrap();
    assert_owner(&preview.edit.unwrap(), id, &[a]);
    assert_owner(&run(&mut restored, json!({"action":"undo"})), id, &[a, b]);
    assert_owner(&run(&mut restored, json!({"action":"redo"})), id, &[a]);
    let lamp_group = group(&mut restored, json!({"kind":"start","cells":[lamp]}))
        .active_group
        .unwrap();
    group(&mut restored, json!({"kind":"leave"}));
    let before = restored.export(restored.token()).unwrap();
    for op in [
        json!({"kind":"add","id":id,"cells":[b,lamp]}),
        json!({"kind":"remove","id":id,"cells":[a,lamp]}),
        json!({"kind":"add","id":id,"cells":[b,b]}),
        json!({"kind":"add","id":id,"cells":[[-14,66,1]]}),
        json!({"kind":"add","id":999,"cells":[b]}),
    ] {
        let cmd = serde_json::from_value(json!({"action":"group","op":op})).unwrap();
        assert!(restored.run(restored.token(), cmd).is_err());
    }
    assert_eq!(restored.export(restored.token()).unwrap(), before);
    // Existing glass is available to join another group. No brush operation
    // was required to keep this cell after the first group relinquished it.
    let new = group(
        &mut restored,
        json!({"kind":"add","id":lamp_group,"cells":[b]}),
    );
    assert_owner(&new, lamp_group, &[lamp, b]);
    let empty = group(&mut restored, json!({"kind":"remove","id":id,"cells":[a]}));
    assert!(empty.groups.iter().all(|g| g.id != id));
    assert_owner(&run(&mut restored, json!({"action":"undo"})), id, &[a]);
    run(&mut restored, json!({"action":"protect","min":b,"max":b}));
    let remove = serde_json::from_value(
        json!({"action":"group","op":{"kind":"remove","id":lamp_group,"cells":[b]}}),
    )
    .unwrap();
    assert!(restored.run(restored.token(), remove).is_err());
}
