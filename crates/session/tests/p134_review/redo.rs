use super::*;
use serde_json::to_value;

fn saved_branch() -> (View, View, View) {
    let mut r = Review::open(street(), || false).unwrap();
    let pending = apply(&mut r, automatic(edit("guide", &[], &[slot(3, 1, 4)])));
    let id = &pending.candidates.last().unwrap().id;
    let confirmed = apply(&mut r, edit("confirm", &[id], &[]));
    apply(&mut r, edit("undo", &[], &[]));
    let undone = apply(&mut r, edit("undo", &[], &[]));
    (pending, confirmed, undone)
}

fn restore(saved: &View) -> Review {
    let mut input = street();
    let wire = to_value(saved).unwrap();
    input.history = serde_json::from_value(wire["history"].clone()).unwrap();
    let mut r = Review::open(input, || false).unwrap();
    r.restore_revision(saved.revision).unwrap();
    r.restore_redo(
        serde_json::from_value(wire["redoHistory"].clone()).unwrap(),
        || false,
    )
    .unwrap();
    assert_eq!(to_value(r.view()).unwrap(), wire);
    r
}

#[test]
fn manual_confirmation_behind_automatic_redo_survives_reopen_and_cancellation() {
    let (pending, confirmed, undone) = saved_branch();
    assert!(undone.can_redo);
    assert_eq!(undone.redo_history[0].op, "confirm");
    assert!(undone.redo_history[1].automatic);
    let mut r = restore(&undone);
    let guide = automatic(edit("guide", &[], &[slot(8, 1, 4)]));
    reject(&mut r, undone.revision, guide.clone(), || false);
    reject(
        &mut r,
        undone.revision,
        automatic(edit("scan", &[], &[])),
        || false,
    );
    reject(&mut r, undone.revision, edit("redo", &[], &[]), || true);
    let first = apply(&mut r, edit("redo", &[], &[]));
    assert_eq!(first.candidates, pending.candidates);
    assert!(first.can_redo);
    let id = &first.candidates.last().unwrap().id;
    let mut r = restore(&first);
    reject(&mut r, first.revision, guide, || false);
    reject(
        &mut r,
        first.revision,
        automatic(edit("guide", &[id], &[slot(8, 1, 4)])),
        || false,
    );
    let final_view = apply(&mut r, edit("redo", &[], &[]));
    assert_eq!(final_view.candidates, confirmed.candidates);
    assert!(final_view.revision > undone.revision);
    assert!(!final_view.can_redo && final_view.redo_history.is_empty());
    // The user can still intentionally create a new branch.
    apply(&mut r, edit("undo", &[], &[]));
    let branch = apply(&mut r, edit("guide", &[id], &[slot(8, 1, 4)]));
    assert!(!branch.can_redo && branch.redo_history.is_empty());
}

#[test]
fn bad_redo_suffix_does_not_publish_the_valid_prefix_or_replace_the_previous_stack() {
    let (_, _, saved) = saved_branch();
    let mut r = restore(&saved);
    let before = to_value(r.view()).unwrap();
    let confirm = &saved.redo_history[0];
    let guide = &saved.redo_history[1];
    for stack in [
        vec![confirm.clone()],
        vec![guide.clone(), confirm.clone()],
        vec![automatic(confirm.clone()), guide.clone()],
        vec![
            Action {
                negative: vec![slot(8, 1, 4)],
                ..confirm.clone()
            },
            guide.clone(),
        ],
        vec![edit("undo", &[], &[]), guide.clone()],
        vec![edit("redo", &[], &[]), guide.clone()],
        vec![guide.clone(); 128],
    ] {
        assert!(r.restore_redo(stack, || false).is_err());
        assert_eq!(to_value(r.view()).unwrap(), before);
    }
    // Cancel after the first action has completed in the scratch candidate set.
    let mut polls = 0;
    let mut probe = Review::open(street(), || false).unwrap();
    probe
        .restore_redo(vec![guide.clone()], || {
            polls += 1;
            false
        })
        .unwrap();
    let mut calls = 0;
    assert!(
        r.restore_redo(saved.redo_history.clone(), || {
            calls += 1;
            calls >= polls
        })
        .is_err()
    );
    assert_eq!(to_value(r.view()).unwrap(), before);
    r.restore_redo(vec![], || false).unwrap();
    let current = r.view();
    assert!(!current.can_redo && current.redo_history.is_empty());
    assert_eq!(current.revision, saved.revision);
    assert_eq!(current.candidates, saved.candidates);
}

#[test]
fn automated_work_can_branch_from_a_purely_automatic_redo_stack() {
    let mut r = Review::open(street(), || false).unwrap();
    apply(&mut r, automatic(edit("guide", &[], &[slot(3, 1, 4)])));
    let saved = apply(&mut r, edit("undo", &[], &[]));
    let mut r = restore(&saved);
    let new = apply(&mut r, automatic(edit("guide", &[], &[slot(8, 1, 4)])));
    assert!(!new.can_redo && new.redo_history.is_empty());
    assert_eq!(
        new.candidates
            .last()
            .unwrap()
            .guidance
            .as_ref()
            .unwrap()
            .positive,
        [slot(8, 1, 4)]
    );
}
