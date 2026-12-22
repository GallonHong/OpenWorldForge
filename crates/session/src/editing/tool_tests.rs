use super::*;
use serde_json::{Value as Json, json};
fn demo() -> Editor {
    Editor::open(vec![0], i32::MIN, i32::MAX).unwrap().0
}
fn run(e: &mut Editor, action: Json) -> Result<Status> {
    e.run(e.token, serde_json::from_value(action).unwrap())
        .map(|view| view.edit.unwrap())
}
fn tool(e: &mut Editor, request: Json) -> Result<Status> {
    run(e, json!({"action":"tool","tool":request}))
}
fn commit(e: &mut Editor) {
    e.run(e.token, Action::Commit).unwrap();
}
fn state(e: &Editor, at: [i32; 3]) -> &BlockState {
    &e.current.states[tools::known(&e.current, at).unwrap() as usize]
}
fn put(e: &mut Editor, at: [i32; 3], brush: Json) {
    run(
        e,
        json!({"action":"preview","stroke":{"min":at,"max":at,"brush":brush}}),
    )
    .unwrap();
    commit(e);
}
fn snapshot(e: &Editor) -> Vec<u8> {
    e.export(e.token).unwrap()
}

#[test]
fn full_sequence_is_independent_of_clipboard_and_redo_survives_reopen() {
    let mut e = demo();
    let example: Vec<Json> =
        serde_json::from_str(include_str!("../../../../contracts/tools.example.json")).unwrap();
    let mut counts = Vec::new();
    let pristine = snapshot(&e);
    for (i, action) in example.into_iter().enumerate() {
        let status = run(&mut e, action).unwrap();
        if i == 0 {
            assert_eq!(status.clipboard, Some([5, 1, 1]));
            assert!(!status.dirty);
            assert_eq!(pristine, snapshot(&e));
        }
        if status.pending != 0 {
            counts.push(status.pending);
            assert!(e.export(e.token).is_err());
        }
    }
    assert_eq!(counts, [5, 2, 10, 5]);
    assert_eq!(state(&e, [0, 72, -2]).id(), "minecraft:air");
    for z in -1..=3 {
        for x in [0, 3, 6] {
            assert_eq!(
                state(&e, [x, 72, z]).name(),
                if x == 3 { "glass" } else { "stone_bricks" }
            );
        }
    }
    e.run(e.token, Action::Undo).unwrap();
    let (mut restored, p) = Editor::open(snapshot(&e), 0, 127).unwrap();
    assert!(p.edit.unwrap().clipboard.is_none());
    assert_eq!(state(&restored, [3, 72, 1]).name(), "stone_bricks");
    restored.run(restored.token, Action::Redo).unwrap();
    assert_eq!(state(&restored, [3, 72, 1]).name(), "glass");
    for _ in 0..4 {
        restored.run(restored.token, Action::Undo).unwrap();
    }
    assert_eq!(state(&restored, [0, 72, 0]).name(), "air");
    assert_eq!(state(&restored, [-2, 71, 0]).name(), "stone_bricks");
}
#[test]
fn frozen_copy_mirrors_then_rotates_coordinates_and_properties() {
    let mut e = demo();
    let a = [0, 74, 0];
    put(
        &mut e,
        a,
        json!({"id":"minecraft:oak_stairs","properties":{"facing":"east","shape":"inner_left"}}),
    );
    put(
        &mut e,
        [1, 74, 0],
        json!({"id":"minecraft:oak_log","properties":{"axis":"x"}}),
    );
    run(
        &mut e,
        json!({"action":"copy","source":{"min":a,"max":[1,74,0]}}),
    )
    .unwrap();
    put(&mut e, a, json!({"id":"minecraft:air"}));
    let request = json!({"mode":"paste","target":[-1,74,0],"orientation":{"rotation":90,"mirror":"x"},"empty":true});
    let preview = tool(&mut e, request.clone()).unwrap();
    assert_eq!(preview.destination, Some([[-1, 74, 0], [-1, 74, 1]]));
    assert_eq!(state(&e, [-1, 74, 1]).name(), "air");
    e.run(e.token, Action::Cancel).unwrap();
    tool(&mut e, request).unwrap();
    commit(&mut e);
    let stair = state(&e, [-1, 74, 1]);
    assert_eq!(stair.name(), "oak_stairs");
    assert_eq!(
        stair.property("facing"),
        Some(&PropertyValue::String("north".into()))
    );
    assert_eq!(
        stair.property("shape"),
        Some(&PropertyValue::String("inner_right".into()))
    );
    assert_eq!(
        state(&e, [-1, 74, 0]).property("axis"),
        Some(&PropertyValue::String("z".into()))
    );
}
#[test]
fn protected_source_and_targets_bounds_and_bad_arrays_are_atomic() {
    let mut e = demo();
    let source = json!({"min":[-2,71,0],"max":[2,71,0]});
    let copy = json!({"action":"copy","source":source});
    run(&mut e, copy).unwrap();
    e.run(
        e.token,
        Action::Protect {
            min: [0, 71, 0],
            max: [0, 72, 0],
        },
    )
    .unwrap();
    // Translating the identical row by one leaves the locked center untouched.
    assert_eq!(
        tool(
            &mut e,
            json!({"mode":"move","source":source,"delta":[1,0,0],"orientation":{}})
        )
        .unwrap()
        .pending,
        2
    );
    e.run(e.token, Action::Cancel).unwrap();
    let before = snapshot(&e);
    let token = e.token;
    for request in [
        json!({"mode":"move","source":source,"delta":[0,0,1],"orientation":{}}),
        json!({"mode":"paste","target":[-2,72,0],"empty":false,"orientation":{}}),
        json!({"mode":"paste","target":[61,74,0],"empty":false,"orientation":{}}),
        json!({"mode":"paste","target":[0,74,0],"empty":false,"orientation":{"rotation":45}}),
        json!({"mode":"array","source":source,"copies":3,"step":[1,0,0],"empty":false,"include_air":false}),
        json!({"mode":"array","source":source,"copies":257,"step":[0,1,0],"empty":false,"include_air":false}),
        json!({"mode":"array","source":source,"copies":3,"step":[0,0,i32::MAX],"empty":false,"include_air":false}),
        json!({"mode":"flood","source":source,"seed":[0,71,0],"brush":{"id":"minecraft:glass"},"diagonal":false,"strict":false}),
    ] {
        assert!(tool(&mut e, request).is_err());
        assert_eq!(snapshot(&e), before);
        assert_eq!(e.token, token);
    }
    e.run(e.token, Action::Slice { low: 70, high: 71 }).unwrap();
    assert!(
        tool(
            &mut e,
            json!({"mode":"paste","target":[0,74,0],"empty":false,"orientation":{}})
        )
        .is_err()
    );
}
#[test]
fn flood_uses_the_seed_state_connectivity_and_leak_policy() {
    let mut e = demo();
    for p in [[0, 75, 0], [1, 76, 1], [3, 75, 0]] {
        put(&mut e, p, json!({"id":"minecraft:gold_block"}));
    }
    let flood = |diagonal, strict| json!({"mode":"flood","source":{"min":[0,75,0],"max":[3,77,2]},"seed":[0,75,0],"brush":{"id":"minecraft:glass"},"diagonal":diagonal,"strict":strict});
    assert!(tool(&mut e, flood(false, true)).is_err());
    assert_eq!(tool(&mut e, flood(false, false)).unwrap().pending, 1);
    e.run(e.token, Action::Cancel).unwrap();
    assert_eq!(tool(&mut e, flood(true, false)).unwrap().pending, 2);
    commit(&mut e);
    assert_eq!(state(&e, [3, 75, 0]).name(), "gold_block");
}
#[test]
fn air_mask_and_only_empty_do_not_erase_occupied_cells() {
    let mut e = demo();
    run(
        &mut e,
        json!({"action":"copy","source":{"min":[0,70,0],"max":[0,72,0]}}),
    )
    .unwrap();
    let paste = |air, empty| json!({"mode":"paste","target":[3,67,0],"orientation":{"include_air":air},"empty":empty});
    assert!(tool(&mut e, paste(true, true)).is_err());
    assert_eq!(tool(&mut e, paste(false, false)).unwrap().pending, 2);
    e.run(e.token, Action::Cancel).unwrap();
    assert_eq!(tool(&mut e, paste(true, false)).unwrap().pending, 3);
    commit(&mut e);
    assert_eq!(state(&e, [3, 69, 0]).name(), "air");
}
#[test]
fn directional_unknowns_warn_and_corrupt_patches_never_publish() {
    let mut e = demo();
    put(
        &mut e,
        [0, 74, 0],
        json!({"id":"minecraft:oak_stairs","properties":{"weirdo_direction":3}}),
    );
    let status=tool(&mut e,json!({"mode":"move","source":{"min":[0,74,0],"max":[0,74,0]},"delta":[1,0,0],"orientation":{"rotation":90}})).unwrap();
    assert!(status.warning.unwrap().contains("weirdo_direction"));
    commit(&mut e);
    let bytes = snapshot(&e);
    let mut h: Json = serde_json::from_slice(&bytes[9..]).unwrap();
    for writes in [
        json!([[0, 74, 0, -1]]),
        json!([[64, 74, 0, 0]]),
        json!([[0, 74, 0, 0], [0, 74, 0, 0]]),
    ] {
        h["steps"][1]["writes"] = writes;
        let mut corrupt = bytes[..9].to_vec();
        corrupt.extend(serde_json::to_vec(&h).unwrap());
        assert!(Editor::open(corrupt, 0, 127).is_err());
    }
}
