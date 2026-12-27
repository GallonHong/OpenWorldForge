//! Session-level P1-34 review. No expected labels, candidate IDs or seeds
//! enter the initial recognition request.
use owf_session::recognition::{Action, Input, Item, Review, View};
use std::collections::BTreeSet;

#[path = "p134_review/anchors.rs"]
mod anchors;
#[path = "p134_review/editor_selection.rs"]
mod editor_selection;
#[path = "p134_review/guide.rs"]
mod guide;
#[path = "p134_review/redo.rs"]
mod redo;

const WIDTH: usize = 33;
const DEPTH: usize = 11;
const fn slot(x: usize, y: usize, z: usize) -> usize {
    x + WIDTH * (z + DEPTH * y)
}

fn street() -> Input {
    let mut cells = Vec::new();
    for y in 0..9 {
        for z in 0..DEPTH {
            for x in 0..WIDTH {
                let solid = (1..=31).contains(&x)
                    && (1..=9).contains(&z)
                    && (1..=6).contains(&y)
                    && (y == 1
                        || y == 6
                        || z == 9
                        || x % 5 == 1
                        || (z == 1 && !(x % 5 == 3 && y < 4)));
                cells.push((slot(x, y, z), usize::from(solid)));
            }
        }
    }
    Input {
        min: [-17, 64, -4],
        size: [33, 9, 11],
        palette: vec!["minecraft:air".into(), "minecraft:stone_bricks".into()],
        cells,
        history: vec![],
    }
}

fn edit(op: &str, ids: &[&str], slots: &[usize]) -> Action {
    Action {
        op: op.into(),
        ids: ids.iter().map(|s| s.to_string()).collect(),
        slots: slots.to_vec(),
        automatic: false,
        ..Default::default()
    }
}
fn automatic(mut a: Action) -> Action {
    a.automatic = true;
    a
}
fn apply(r: &mut Review, a: Action) -> View {
    r.apply(r.view().revision, a, || false).unwrap()
}
fn item<'a>(v: &'a View, id: &str) -> &'a Item {
    v.candidates.iter().find(|t| t.id == id).unwrap()
}
fn reject(r: &mut Review, revision: u32, a: Action, cancel: impl FnMut() -> bool) -> String {
    let before = serde_json::to_value(r.view()).unwrap();
    let err = r.apply(revision, a, cancel).unwrap_err();
    assert_eq!(
        serde_json::to_value(r.view()).unwrap(),
        before,
        "failed action published a partial change"
    );
    err
}
fn verify_replay(view: &View) {
    let mut input = street();
    let serialized = serde_json::to_vec(&view.history).unwrap();
    input.history = serde_json::from_slice(&serialized).unwrap();
    // A reordered snapshot must produce identical IDs, references and manual flags.
    input.cells.reverse();
    let copy = Review::open(input, || false).unwrap().view();
    assert_eq!(copy.candidates, view.candidates);
    assert_eq!(serde_json::to_vec(&copy.history).unwrap(), serialized);
}

#[test]
fn six_units_share_one_wall_and_replaying_local_edits_preserves_the_parent() {
    let mut r = Review::open(street(), || false).unwrap();
    let start = r.view();
    assert_eq!(start.revision, 1);
    assert_eq!(start.history.len(), 1);
    assert_eq!(start.history[0].op, "scan");
    assert!(start.history[0].slots.is_empty());
    let root = &start.candidates[0];
    assert!(root.parent.is_none());
    assert_eq!(root.kind, "building");
    assert_eq!(start.candidates.len(), 7);
    let shops = &start.candidates[1..];
    assert!(
        shops
            .iter()
            .all(|s| s.parent.as_ref() == Some(&root.id) && s.kind == "unit" && !s.manual)
    );
    let all: BTreeSet<_> = shops.iter().flat_map(|s| s.cells.iter().copied()).collect();
    assert_eq!(root.cells, all.into_iter().collect::<Vec<_>>());
    let (c, d) = (shops[2].id.as_str(), shops[3].id.as_str());
    let w = slot(16, 3, 5);
    assert_eq!(
        shops
            .iter()
            .filter(|s| s.cells.contains(&w))
            .map(|s| s.id.as_str())
            .collect::<Vec<_>>(),
        [c, d]
    );
    let changed = apply(&mut r, edit("subtract", &[d], &[w]));
    assert!(item(&changed, d).manual);
    assert!(!item(&changed, d).cells.contains(&w));
    for original in &start.candidates {
        if original.id != d {
            assert_eq!(item(&changed, &original.id), original);
        }
    }
    let shared = apply(&mut r, edit("share", &[c, d], &[w]));
    assert_eq!(item(&shared, &root.id), root);
    for id in [c, d] {
        let shop = item(&shared, id);
        assert!(shop.manual);
        assert_eq!(shop.cells, item(&start, id).cells);
        assert_eq!(shop.cells.iter().filter(|&&i| i == w).count(), 1);
    }
    assert_eq!(shared.candidates.iter().filter(|s| s.manual).count(), 2);
    verify_replay(&shared);
    let undo = apply(&mut r, edit("undo", &[], &[]));
    assert!(undo.can_redo);
    assert_eq!(undo.candidates, changed.candidates);
    assert!(undo.revision > shared.revision);
    reject(&mut r, shared.revision, edit("redo", &[], &[]), || false);
    let redo = apply(&mut r, edit("redo", &[], &[]));
    assert_eq!(redo.candidates, shared.candidates);
    assert!(!redo.can_redo);
    verify_replay(&redo);
}

#[test]
fn automatic_edits_cannot_overwrite_manual_work_and_failures_preserve_redo() {
    let mut r = Review::open(street(), || false).unwrap();
    let start = r.view();
    let (a, b) = (&start.candidates[1].id, &start.candidates[2].id);
    let at = slot(3, 1, 4);
    let manual = apply(&mut r, edit("subtract", &[a], &[at]));
    reject(&mut r, start.revision, edit("add", &[a], &[at]), || false);
    for a in [
        edit("add", &[a], &[at]),
        edit("share", &[a, b], &[at]),
        edit("merge", &[b, a], &[]),
        edit("confirm", &[b], &[]),
        edit("scan", &[], &[]),
        edit("undo", &[], &[]),
    ] {
        reject(&mut r, manual.revision, automatic(a), || false);
    }
    let second = apply(&mut r, edit("confirm", &[b], &[]));
    let undo = apply(&mut r, edit("undo", &[], &[]));
    assert_eq!(undo.candidates, manual.candidates);
    reject(
        &mut r,
        undo.revision,
        automatic(edit("redo", &[], &[])),
        || false,
    );
    let mut polls = 0;
    // Cancel after reduce mutated the tentative view and popped the redo item.
    reject(&mut r, undo.revision, edit("redo", &[], &[]), || {
        polls += 1;
        polls > 1
    });
    assert_eq!(
        apply(&mut r, edit("redo", &[], &[])).candidates,
        second.candidates
    );
    apply(&mut r, edit("undo", &[], &[]));
    let branch = apply(&mut r, edit("add", &[a], &[at]));
    assert!(!branch.can_redo);
    reject(&mut r, branch.revision, edit("redo", &[], &[]), || false);
    verify_replay(&branch);
}

#[test]
fn invalid_slots_out_of_parent_membership_and_cross_parent_relations_are_atomic() {
    let mut r = Review::open(street(), || false).unwrap();
    let initial = r.view();
    let (root, a, b) = (
        &initial.candidates[0].id,
        &initial.candidates[1].id,
        &initial.candidates[2].id,
    );
    let x = slot(3, 1, 5);
    for op in [
        edit("add", &[a], &[slot(3, 2, 1)]), // known air at an entrance
        edit("add", &[a], &[usize::MAX]),
        edit("add", &["deleted"], &[x]),
        edit("subtract", &[root], &[x]), // still referenced by a child
        edit("subtract", &[b], &[x]),
        edit("subtract", &[a], &[x, x]),
        edit("split", &[root], &[x, slot(7, 1, 5)]),
        edit("share", &[a, a], &[x]),
        edit("share", &[root, a], &[x]),
        edit("merge", &[root, a], &[]),
    ] {
        reject(&mut r, initial.revision, op, || false);
    }
    let left = apply(&mut r, edit("split", &[a], &[slot(2, 1, 5), slot(5, 1, 5)]));
    let right = apply(
        &mut r,
        edit("split", &[b], &[slot(7, 1, 5), slot(10, 1, 5)]),
    );
    let child_of = |v: &View, parent: &String| {
        v.candidates
            .iter()
            .find(|c| c.parent.as_ref() == Some(parent))
            .unwrap()
            .id
            .clone()
    };
    let u = child_of(&left, a);
    let v = child_of(&right, b);
    for op in [
        edit("merge", &[&u, &v], &[]),
        edit("share", &[&u, &v], &[slot(6, 2, 4)]), // both parents really contain this wall
        edit("add", &[&u], &[slot(7, 1, 5)]),
    ] {
        reject(&mut r, right.revision, op, || false);
    }
    let siblings: Vec<_> = right
        .candidates
        .iter()
        .filter(|c| c.parent.as_ref() == Some(a))
        .map(|c| c.id.as_str())
        .collect();
    let merged = apply(&mut r, edit("merge", &siblings, &[]));
    assert_eq!(item(&merged, &v), item(&right, &v));
    assert_eq!(item(&merged, &u).parent.as_ref(), Some(a));
    verify_replay(&merged);
}

#[test]
fn cancellation_corrupt_logs_unknown_observations_and_outdated_targets_do_not_publish() {
    let mut polls = 0;
    assert!(
        Review::open(street(), || {
            polls += 1;
            polls >= 5
        })
        .is_err()
    );
    let mut r = Review::open(street(), || false).unwrap();
    let start = r.view();
    let a = &start.candidates[1].id;
    let mut polls = 0;
    reject(
        &mut r,
        start.revision,
        edit("split", &[a], &[slot(2, 1, 5), slot(5, 1, 5)]),
        || {
            polls += 1;
            polls >= 5
        },
    );
    let edited = apply(&mut r, edit("confirm", &[a], &[]));
    let mut polls = 0;
    reject(&mut r, edited.revision, edit("undo", &[], &[]), || {
        polls += 1;
        polls >= 5
    });
    for history in [
        vec![edit("subtract", &[a], &[slot(3, 1, 5)])],
        vec![edit("scan", &[], &[]), edit("confirm", &["expired"], &[])],
        vec![edit("scan", &[], &[]); 129],
    ] {
        let mut input = street();
        input.history = history;
        assert!(Review::open(input, || false).is_err());
    }
    let mut shell = street();
    let omitted = slot(4, 2, 4);
    shell.cells.retain(|&(s, _)| s != omitted);
    let mut r = Review::open(shell, || false).unwrap();
    let view = r.view();
    let root = &view.candidates[0];
    assert!(!root.reasons.is_empty());
    reject(
        &mut r,
        view.revision,
        edit("confirm", &[&root.id], &[]),
        || false,
    );
    reject(
        &mut r,
        view.revision,
        edit("add", &[&root.id], &[omitted]),
        || false,
    );
}

#[test]
fn missing_parent_context_blocks_confirmation_including_after_resplitting() {
    let mut input = street();
    // Removing one observed air cell by the floor is enough to invalidate
    // completeness. The building and its storefront geometry stay unchanged.
    input.cells.retain(|&(s, _)| s != slot(4, 2, 4));
    let mut review = Review::open(input, || false).unwrap();
    let initial = review.view();
    let root = &initial.candidates[0];
    let first = &initial.candidates[1];
    assert_eq!(first.parent.as_ref(), Some(&root.id));
    for candidate in [root, first] {
        assert!(candidate.incomplete && !candidate.reasons.is_empty());
        reject(
            &mut review,
            initial.revision,
            edit("confirm", &[&candidate.id], &[]),
            || false,
        );
    }
    let split = apply(
        &mut review,
        edit("split", &[&first.id], &[slot(2, 1, 5), slot(5, 1, 5)]),
    );
    let children: Vec<_> = split
        .candidates
        .iter()
        .filter(|c| c.parent.as_ref() == Some(&first.id))
        .collect();
    assert_eq!(children.len(), 2);
    for child in children {
        assert!(child.incomplete && !child.reasons.is_empty());
        reject(
            &mut review,
            split.revision,
            edit("confirm", &[&child.id], &[]),
            || false,
        );
    }
}

#[test]
fn ambiguous_entrance_is_local_and_parent_confirmation_does_not_approve_children() {
    let mut input = street();
    // Close only shop C's entrance, keeping every voxel explicitly observed.
    for y in [2, 3] {
        input.cells[slot(13, y, 1)].1 = 1;
    }
    let mut review = Review::open(input, || false).unwrap();
    let initial = review.view();
    let root = &initial.candidates[0];
    let c = &initial.candidates[3];
    assert!(!root.incomplete && root.reasons.is_empty());
    assert!(!c.incomplete && !c.reasons.is_empty());
    assert_eq!(
        initial
            .candidates
            .iter()
            .filter(|t| !t.reasons.is_empty())
            .count(),
        1
    );
    let parent = apply(&mut review, edit("confirm", &[&root.id], &[]));
    assert!(item(&parent, &root.id).manual);
    assert_eq!(item(&parent, &c.id), c);
    let child = apply(&mut review, edit("confirm", &[&c.id], &[]));
    assert!(item(&child, &c.id).manual && item(&child, &c.id).reasons.is_empty());
    for other in &parent.candidates {
        if other.id != c.id {
            assert_eq!(item(&child, &other.id), other);
        }
    }
}

#[test]
fn production_resplit_rechecks_both_trial_seed_pairs_and_preserves_unrelated_locks() {
    for (seeds, correction) in [
        ([slot(3, 1, 4), slot(8, 1, 4)], true),
        ([slot(1, 1, 5), slot(11, 1, 5)], false),
    ] {
        let mut input = street();
        input.palette.push("minecraft:glass".into());
        for x in 2..31 {
            if matches!(x % 5, 2 | 4) {
                input.cells[slot(x, 3, 1)].1 = 2;
            }
        }
        let mut r = Review::open(input, || false).unwrap();
        let original = r.view();
        let shops = &original.candidates[1..];
        let a = &shops[0].id;
        let b = &shops[1].id;
        let f = &shops[5].id;
        let locked = apply(&mut r, edit("confirm", &[f], &[]));
        let merged = apply(&mut r, automatic(edit("merge", &[a, b], &[])));
        assert_eq!(item(&merged, a).cells.len(), 366);
        assert!(!item(&merged, a).reasons.is_empty());
        let after = apply(&mut r, automatic(edit("split", &[a], &seeds)));
        let parts: Vec<_> = after
            .candidates
            .iter()
            .filter(|c| c.parent.as_ref() == Some(a))
            .collect();
        assert_eq!(parts.len(), 2);
        for (i, t) in parts.iter().enumerate() {
            assert!(t.reasons.is_empty() && !t.manual && !t.incomplete);
            assert_eq!(t.cells.len(), 210);
            assert!(t.cells.iter().all(|s| {
                let x = s % WIDTH;
                (1 + 5 * i..=6 + 5 * i).contains(&x)
            }));
            assert_eq!(
                t.evidence.iter().any(|e| e.contains("纠正距离分界")),
                correction
            );
        }
        let shared: Vec<_> = parts[0]
            .cells
            .iter()
            .filter(|s| parts[1].cells.contains(s))
            .copied()
            .collect();
        assert_eq!(shared.len(), 54);
        assert!(shared.iter().all(|s| s % WIDTH == 6));
        for t in &shops[2..] {
            assert_eq!(item(&after, &t.id), item(&locked, &t.id));
        }
        let changed = apply(
            &mut r,
            automatic(edit("subtract", &[&parts[0].id], &[shared[0]])),
        );
        assert!(!item(&changed, &parts[0].id).reasons.is_empty());
        assert_eq!(item(&changed, &parts[1].id), parts[1]);
        reject(
            &mut r,
            changed.revision,
            automatic(edit("confirm", &[&parts[0].id], &[])),
            || false,
        );
        assert_eq!(
            apply(&mut r, edit("undo", &[], &[])).candidates,
            after.candidates
        );
    }
}
