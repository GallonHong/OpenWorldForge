use super::*;
use owf_session::recognition::{Mask, Target};

fn manual(add: &[usize], remove: &[usize]) -> Action {
    Action {
        op: "mask".into(),
        mask: Some(Mask {
            include: add.to_vec(),
            exclude: remove.to_vec(),
            target: None,
            local: false,
        }),
        ..Default::default()
    }
}

#[test]
fn manual_selection_then_pins_preserve_window_and_cut() {
    let pane = slot(27, 4, 1);
    let cut = slot(4, 4, 1);
    let mut a = manual(&[pane, slot(2, 4, 1)], &[cut]);
    let base = Review::preview_selection(street(), a.clone(), false, || false).unwrap();
    assert_eq!(base.candidates[0].cells.len(), 2);
    assert!(!base.candidates[0].reasons.is_empty());
    a.slots = vec![slot(2, 3, 1)];
    a.negative = vec![slot(7, 3, 1)];
    a.shared = vec![slot(6, 3, 1)];
    let next = Review::preview_selection(street(), a.clone(), true, || false).unwrap();
    let item = &next.candidates[0];
    for s in [pane, slot(2, 3, 1), slot(6, 3, 1)] {
        assert!(item.cells.contains(&s));
    }
    for s in [cut, slot(7, 3, 1)] {
        assert!(!item.cells.contains(&s));
    }
    assert!(item.reasons.is_empty());
    assert!(item.guidance.as_ref().unwrap().edited);
    let mut replay = street();
    replay.history = next.history.clone();
    let view = Review::open(replay, || false).unwrap().view();
    assert_eq!(view.candidates[0].cells, item.cells);
    assert!(view.candidates[0].reasons.is_empty());
}

#[test]
fn building_is_selected_by_hit_and_unknown_boundary_cannot_be_confirmed() {
    let at = slot(27, 4, 1);
    let mut a = manual(&[], &[]);
    a.mask.as_mut().unwrap().target = Some(Target::Building(at));
    let selected = Review::preview_selection(street(), a, true, || false).unwrap();
    assert_eq!(selected.candidates[0].kind, "building");
    assert!(selected.candidates[0].cells.contains(&at));
    let mut unknown = street();
    unknown.cells.retain(|(s, _)| *s != slot(27, 4, 0));
    let mut unknown2 = street();
    unknown2.cells.clone_from(&unknown.cells);
    let cut = manual(&[at], &[]);
    let row = Review::preview_selection(unknown, cut.clone(), false, || false).unwrap();
    assert!(row.candidates[0].incomplete);
    assert!(Review::preview_selection(unknown2, cut, true, || false).is_err());
}

#[test]
fn preview_never_accepts_batch_edits_invalid_or_conflicting_cells() {
    let s = slot(2, 3, 1);
    let ok = manual(&[s], &[]);
    let mut conflict = ok.clone();
    conflict.negative.push(s);
    conflict.slots.push(slot(4, 3, 1));
    for invalid in [
        automatic(ok.clone()),
        edit("scan", &[], &[]),
        manual(&[0], &[]),
        manual(&[s, s], &[]),
        manual(&[s], &[s]),
        conflict,
    ] {
        assert!(Review::preview_selection(street(), invalid, false, || false).is_err());
    }
    assert!(Review::preview_selection(street(), ok.clone(), false, || true).is_err());
    let mut r = Review::open(street(), || false).unwrap();
    let rev = r.view().revision;
    reject(&mut r, rev, ok, || false);
}
#[test]
fn finite_partial_mask_never_certifies_a_clipped_building_or_unknown_cell() {
    let mut a = manual(&[slot(2, 3, 1)], &[]);
    a.mask.as_mut().unwrap().local = true;
    let item = Review::preview_selection(street(), a.clone(), true, || false)
        .unwrap()
        .candidates
        .remove(0);
    assert_eq!(item.name, "局部素材");
    assert_eq!(item.kind, "set");
    let mut hole = street();
    hole.cells.remove(0);
    assert!(Review::preview_selection(hole, a.clone(), true, || false).is_err());
    a.mask.as_mut().unwrap().target = Some(Target::Building(slot(2, 3, 1)));
    assert!(Review::preview_selection(street(), a, true, || false).is_err());
}

#[test]
fn hand_picked_fragment_cannot_drop_the_other_door_half() {
    let lower = slot(2, 3, 1);
    let upper = slot(2, 4, 1);
    let fixture = || {
        let mut scene = street();
        scene.palette.extend([
            "minecraft:oak_door[half=lower]".into(),
            "minecraft:oak_door[half=upper]".into(),
        ]);
        scene.cells[lower].1 = 2;
        scene.cells[upper].1 = 3;
        scene
    };
    let mut action = manual(&[lower], &[]);
    action.mask.as_mut().unwrap().local = true;
    assert!(Review::preview_selection(fixture(), action.clone(), true, || false).is_err());
    action.mask.as_mut().unwrap().include.push(upper);
    assert!(Review::preview_selection(fixture(), action, true, || false).is_ok());
}

#[test]
fn review_highlights_only_the_actual_shared_sibling_cells_without_changing_masks() {
    let mut request = manual(&[], &[slot(3, 6, 4)]);
    request.slots = vec![slot(3, 1, 4)];
    request.negative = vec![slot(8, 1, 4)];
    let result = Review::preview_selection(street(), request.clone(), false, || false).unwrap();
    assert_eq!(result.candidates[0].cells.len(), 209);
    assert_eq!(result.shared_review.len(), 54);
    assert!(result.shared_review.iter().all(|s| s % WIDTH == 6));
    let approved = Review::preview_selection(street(), request, true, || false).unwrap();
    assert!(approved.shared_review.is_empty());
    assert_eq!(approved.candidates[0].cells, result.candidates[0].cells);
}
