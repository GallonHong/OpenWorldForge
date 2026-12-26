//! Exercise the public reducer on the same six adjoining shops as P1-34.
use super::*;
use serde_json::{json, to_value};

const FIRST: usize = slot(3, 1, 4);
const NEXT: usize = slot(8, 1, 4);
const WALL: usize = slot(6, 3, 5);
const ROOF: usize = slot(2, 6, 6);

fn hints(ids: &[&str], positive: &[usize], negative: &[usize], shared: &[usize]) -> Action {
    Action {
        negative: negative.to_vec(),
        shared: shared.to_vec(),
        ..edit("guide", ids, positive)
    }
}

#[test]
fn root_refinement_preserves_existing_owners_and_replays_full_prompts() {
    let mut r = Review::open(street(), || false).unwrap();
    let start = r.view();
    let original = to_value(&start).unwrap();
    assert!(original["history"][0].get("negative").is_none());
    assert!(original["history"][0].get("shared").is_none());
    assert!(original["candidates"][0].get("guidance").is_none());
    let first = apply(&mut r, edit("guide", &[], &[NEXT]));
    let target = first.candidates.last().unwrap();
    let id = &target.id;
    assert!(target.parent.is_none() && target.manual && !target.reasons.is_empty());
    assert_eq!(target.cells, start.candidates[2].cells);
    assert_eq!(
        to_value(target).unwrap()["guidance"],
        json!({"positive":[NEXT],"negative":[],"shared":[]})
    );
    let refine = hints(&[id], &[FIRST, ROOF], &[NEXT], &[WALL]);
    reject(&mut r, start.revision, refine.clone(), || false);
    let mut checks = 0;
    reject(&mut r, first.revision, refine.clone(), || {
        checks += 1;
        checks >= 4
    });
    let second = apply(&mut r, refine);
    assert_eq!(second.candidates.len(), start.candidates.len() + 1);
    assert_eq!(
        second.candidates[..start.candidates.len()],
        start.candidates
    );
    let mask = item(&second, id);
    assert_eq!(mask.cells, start.candidates[1].cells);
    assert!(mask.cells.contains(&WALL) && !mask.cells.contains(&NEXT));
    assert_eq!(
        to_value(mask).unwrap()["guidance"],
        json!({"positive":[FIRST,ROOF],"negative":[NEXT],"shared":[WALL]})
    );
    assert!(!mask.incomplete && !mask.reasons.is_empty());
    let undo = apply(&mut r, edit("undo", &[], &[]));
    assert_eq!(undo.candidates, first.candidates);
    reject(
        &mut r,
        undo.revision,
        hints(&[id], &[FIRST], &[FIRST], &[]),
        || false,
    );
    let redo = apply(&mut r, edit("redo", &[], &[]));
    assert_eq!(redo.candidates, second.candidates);
    verify_replay(&redo);
    let mut copy = street();
    copy.history = redo.history.clone();
    let mut reopened = Review::open(copy, || false).unwrap();
    reopened.restore_revision(redo.revision).unwrap();
    reject(
        &mut reopened,
        second.revision,
        edit("confirm", &[id], &[]),
        || false,
    );
    let confirmed = apply(&mut reopened, edit("confirm", &[id], &[]));
    assert!(item(&confirmed, id).reasons.is_empty());
    verify_replay(&confirmed);
    for cmd in [
        edit("guide", &[id], &[NEXT]),
        automatic(edit("guide", &[id], &[NEXT])),
        edit("subtract", &[id], &[slot(2, 1, 5)]),
        edit("add", &[id], &[slot(7, 1, 5)]),
        edit("share", &[&start.candidates[0].id, id], &[WALL]),
        edit("merge", &[id, &start.candidates[0].id], &[]),
        edit("split", &[id], &[FIRST, ROOF]),
        edit("scan", &[], &[]),
    ] {
        reject(&mut reopened, confirmed.revision, cmd, || false);
    }
    let pending = apply(&mut reopened, edit("undo", &[], &[]));
    assert_eq!(pending.candidates, second.candidates);
    let changed = apply(&mut reopened, edit("guide", &[id], &[NEXT]));
    assert_eq!(item(&changed, id).cells, target.cells);
    assert!(!changed.can_redo);
}

#[test]
fn invalid_and_mixed_prompts_leave_every_candidate_and_revision_intact() {
    let mut r = Review::open(street(), || false).unwrap();
    let view = r.view();
    let ordinary = &view.candidates[1].id;
    let slots: Vec<_> = view.candidates[1].cells.iter().copied().take(65).collect();
    for action in [
        hints(&[], &[], &[NEXT], &[WALL]),
        hints(&[], &[FIRST], &[FIRST], &[]),
        hints(&[], &[FIRST], &[], &[FIRST]),
        hints(&[], &[FIRST], &[WALL], &[WALL]),
        hints(&[], &[FIRST], &[NEXT, NEXT], &[]),
        hints(&[], &[FIRST], &[], &[WALL, WALL]),
        hints(&[], &slots[..1], &slots[1..64], &slots[64..]),
        hints(&[], &[FIRST], &[usize::MAX], &[]),
        hints(&[], &[FIRST], &[], &[slot(3, 2, 4)]),
        hints(&[ordinary], &[FIRST], &[], &[]),
        hints(&[ordinary, &view.candidates[2].id], &[FIRST], &[], &[]),
        Action {
            negative: vec![NEXT],
            ..edit("confirm", &[ordinary], &[])
        },
        Action {
            shared: vec![WALL],
            ..edit("scan", &[], &[])
        },
    ] {
        reject(&mut r, view.revision, action, || false);
    }
    let mut input = street();
    input.history = vec![hints(&[], &slots[..1], &[], &slots[1..64])];
    let single = Review::open(input, || false).unwrap().view();
    assert_eq!(single.candidates.len(), 1);
    verify_replay(&single);
}

#[test]
fn automatic_masks_cannot_bypass_locks_or_drop_manual_corrections() {
    let mut r = Review::open(street(), || false).unwrap();
    let first = apply(&mut r, automatic(edit("guide", &[], &[FIRST])));
    let id = &first.candidates.last().unwrap().id;
    let original = &first.candidates[0].id;
    let request = hints(&[id], &[FIRST], &[NEXT], &[WALL]);
    let auto = apply(&mut r, automatic(request.clone()));
    assert!(!item(&auto, id).manual && !item(&auto, id).reasons.is_empty());
    for cmd in [
        automatic(edit("confirm", &[id], &[])),
        automatic(edit("merge", &[original, id], &[])),
        automatic(edit("split", &[id], &[FIRST, ROOF])),
        automatic(edit("subtract", &[id], &[ROOF])),
        automatic(edit("share", &[original, id], &[WALL])),
        edit("subtract", &[id], &[FIRST]),
        edit("subtract", &[id], &[WALL]),
        edit("add", &[id], &[NEXT]),
        edit("share", &[original, id], &[NEXT]),
        edit("scan", &[], &[]),
    ] {
        reject(&mut r, auto.revision, cmd, || false);
    }
    let locked = apply(&mut r, edit("confirm", &[original], &[]));
    reject(
        &mut r,
        locked.revision,
        edit("share", &[original, id], &[WALL]),
        || false,
    );
    let manual = apply(&mut r, edit("subtract", &[id], &[ROOF]));
    let edited = item(&manual, id);
    assert!(edited.manual && edited.guidance.as_ref().unwrap().edited);
    assert_eq!(to_value(edited).unwrap()["guidance"]["edited"], true);
    assert!(!edited.cells.contains(&ROOF));
    assert_eq!(item(&locked, original), item(&manual, original));
    reject(&mut r, manual.revision, automatic(request.clone()), || {
        false
    });
    reject(&mut r, manual.revision, request.clone(), || false);
    verify_replay(&manual);
    apply(&mut r, edit("undo", &[], &[]));
    let by_hand = apply(&mut r, request.clone());
    assert!(item(&by_hand, id).manual);
    reject(&mut r, by_hand.revision, automatic(request), || false);
}

#[test]
fn clipping_and_unknowns_cannot_be_confirmed_even_after_a_manual_edit() {
    let mut input = street();
    let omitted = slot(4, 2, 4);
    input.cells.retain(|&(i, _)| i != omitted);
    let mut r = Review::open(input, || false).unwrap();
    reject(&mut r, 1, hints(&[], &[FIRST], &[], &[omitted]), || false);
    let cut = apply(&mut r, hints(&[], &[FIRST], &[NEXT], &[WALL]));
    let target = cut.candidates.last().unwrap();
    assert!(target.incomplete);
    reject(
        &mut r,
        cut.revision,
        edit("confirm", &[&target.id], &[]),
        || false,
    );
    let mut input = street();
    let edge = slot(0, 3, 4);
    input.cells[edge].1 = 1;
    let mut r = Review::open(input, || false).unwrap();
    let cut = apply(&mut r, edit("guide", &[], &[NEXT]));
    let target = cut.candidates.last().unwrap();
    let added = apply(&mut r, edit("add", &[&target.id], &[edge]));
    assert!(item(&added, &target.id).incomplete);
    reject(
        &mut r,
        added.revision,
        edit("confirm", &[&target.id], &[]),
        || false,
    );
}

#[test]
fn trace_is_confirmed_only_and_replays_signed_xyz_including_negative_world_positions() {
    let mut r = Review::open(street(), || false).unwrap();
    let first = apply(&mut r, automatic(hints(&[], &[NEXT], &[], &[])));
    let id = &first.candidates.last().unwrap().id;
    assert!(r.mask_trace(id, first.revision, || false).is_err());
    let second = apply(&mut r, hints(&[id], &[FIRST, ROOF], &[NEXT], &[WALL]));
    let aborted = apply(&mut r, edit("undo", &[], &[]));
    assert!(r.mask_trace(id, aborted.revision, || false).is_err());
    apply(&mut r, edit("redo", &[], &[]));
    let saved = apply(&mut r, edit("confirm", &[id], &[]));
    assert!(r.mask_trace(id, second.revision, || false).is_err());
    assert!(r.mask_trace(id, saved.revision, || true).is_err());
    let record = to_value(r.mask_trace(id, saved.revision, || false).unwrap()).unwrap();
    assert_eq!(record["schema"], "owf-guided-mask-v1");
    assert_eq!(record["steps"][0]["source"], "automatic");
    assert_eq!(record["steps"][1]["source"], "human");
    assert_eq!(
        record["steps"][1]["positive"],
        json!([[-14, 65, 0], [-15, 70, 2]])
    );
    assert_eq!(record["steps"][1]["negative"], json!([[-9, 65, 0]]));
    assert_eq!(record["steps"][1]["shared"], json!([[-11, 67, 1]]));
    let mut replay = BTreeSet::new();
    let steps = record["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 3);
    for step in steps {
        for s in step["removed"].as_array().unwrap() {
            assert!(replay.remove(&(s.as_u64().unwrap() as usize)))
        }
        for s in step["added"].as_array().unwrap() {
            assert!(replay.insert(s.as_u64().unwrap() as usize))
        }
    }
    assert_eq!(record["confirmedSlots"], json!(item(&saved, id).cells));
    assert_eq!(record["confirmedSlots"], json!(replay));
    assert_eq!(replay.len(), 210);
    assert_eq!(item(&r.view(), id).cells, item(&saved, id).cells);
    let undone = apply(&mut r, edit("undo", &[], &[]));
    assert!(r.mask_trace(id, undone.revision, || false).is_err());
}

#[test]
fn guided_mask_contract_is_a_reproducible_review_payload() {
    let mut r = Review::open(
        Input {
            min: [-2, 64, -1],
            size: [5, 3, 3],
            cells: (0..45)
                .map(|s| (s, usize::from((21..=23).contains(&s))))
                .collect(),
            palette: vec!["minecraft:air".into(), "minecraft:stone_bricks".into()],
            history: vec![hints(&[], &[21], &[23], &[22])],
        },
        || false,
    )
    .unwrap();
    let v = apply(&mut r, edit("confirm", &["p0_0"], &[]));
    let checked = r.mask_trace("p0_0", v.revision, || false).unwrap();
    let label = |s| (s, "Sign".to_string());
    checked
        .check_migration(&[label(23)], &[label(21)], &[label(21), label(23)])
        .unwrap();
    assert!(checked.check_migration(&[label(21)], &[], &[]).is_err());
    assert!(checked.check_migration(&[], &[label(0)], &[]).is_err());
    assert!(
        checked
            .check_migration(&[], &[], &[label(23), label(23)])
            .is_err()
    );
    let example: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../contracts/guided-mask.example.json"
    ))
    .unwrap();
    assert_eq!(
        to_value(r.mask_trace("p0_0", v.revision, || false).unwrap()).unwrap(),
        example
    );
}

#[test]
fn detached_room_prompts_replay_without_labelling_rule_generated_points_as_human() {
    let mut sample = street();
    sample.size = [33, 12, 11];
    sample.cells = (0..33 * 12 * 11)
        .map(|i| {
            let (x, y, z) = (i % 33, i / 33 / 11, i / 33 % 11);
            let wing = |left: usize, right: usize, roof: usize| {
                (left..=right).contains(&x)
                    && (1..=roof).contains(&y)
                    && (1..=9).contains(&z)
                    && (y == 1
                        || y == roof
                        || z == 9
                        || x == left
                        || x == right
                        || (z == 1 && !(x == left + 3 && y < 4)))
            };
            (i, usize::from(wing(1, 10, 6) || wing(10, 21, 9)))
        })
        .collect();
    let mut r = Review::open(sample, || false).unwrap();
    let before = r.view();
    let left = &before.candidates[0];
    let pins = left.suggested.as_ref().unwrap();
    assert_eq!(
        (pins.positive.len(), pins.negative.len(), pins.shared.len()),
        (2, 1, 1)
    );
    assert!(
        pins.shared
            .iter()
            .all(|s| before.candidates[1].cells.contains(s) && left.cells.contains(s))
    );
    let op = edit("suggest", &[&left.id], &[]);
    reject(&mut r, before.revision, automatic(op.clone()), || false);
    let after = apply(&mut r, op);
    let pending = after.candidates.last().unwrap();
    assert_ne!(pending.id, left.id);
    assert_eq!(pending.cells, left.cells);
    assert_eq!(pending.guidance.as_ref(), Some(pins));
    assert!(pending.manual && !pending.reasons.is_empty());
    assert_eq!(&after.candidates[..2], &before.candidates);
    apply(&mut r, edit("undo", &[], &[]));
    let redo = apply(&mut r, edit("redo", &[], &[]));
    assert_eq!(redo.candidates, after.candidates);
    let saved = apply(&mut r, edit("confirm", &[&pending.id], &[]));
    let trace = to_value(r.mask_trace(&pending.id, saved.revision, || false).unwrap()).unwrap();
    assert_eq!(trace["steps"][0]["action"], "suggest");
    assert_eq!(trace["steps"][0]["source"], "automatic");
    assert_eq!(trace["steps"][1]["source"], "human");
}

fn budget(id: &str, n: usize) -> Action {
    Action {
        pin_budget: Some(n),
        ..edit("suggest", &[id], &[])
    }
}

#[test]
fn budgeted_shop_masks_are_spatial_deterministic_and_keep_the_scanned_owner() {
    let mut r = Review::open(street(), || false).unwrap();
    let base = r.view();
    let first = &base.candidates[1];
    assert!((10..=16).contains(&first.recommended_pins.unwrap()));
    for n in [0, 65] {
        reject(&mut r, base.revision, budget(&first.id, n), || false);
    }
    reject(
        &mut r,
        base.revision,
        automatic(budget(&first.id, 4)),
        || false,
    );
    let mut bad = edit("guide", &[], &[FIRST]);
    bad.pin_budget = Some(4);
    reject(&mut r, base.revision, bad, || false);
    let a = apply(&mut r, budget(&first.id, 4));
    let id = &a.candidates.last().unwrap().id;
    let mut prior = [BTreeSet::new(), BTreeSet::new(), BTreeSet::new()];
    let mut polls = 0;
    reject(&mut r, a.revision, budget(id, 64), || {
        polls += 1;
        polls >= 5
    });
    for n in [4, 12, 64] {
        let v = if n == 4 {
            a.clone()
        } else {
            apply(&mut r, budget(id, n))
        };
        assert_eq!(v.candidates.len(), base.candidates.len() + 1);
        assert_eq!(&v.candidates[..base.candidates.len()], &base.candidates);
        let mask = item(&v, id);
        assert_eq!(mask.cells, first.cells);
        let g = mask.guidance.as_ref().unwrap();
        let mut unique = BTreeSet::new();
        for (old, group) in prior.iter_mut().zip([&g.positive, &g.negative, &g.shared]) {
            assert!(!group.is_empty());
            assert!(old.iter().all(|s| group.contains(s)));
            for &s in group {
                assert!(unique.insert(s));
                old.insert(s);
            }
        }
        assert_eq!(unique.len(), n);
        assert!(g.shared.iter().all(|&s| s % WIDTH == 6));
        assert!(g.negative.iter().all(|&s| s % WIDTH > 6));
        assert!(g.positive.iter().all(|&s| s % WIDTH < 6));
        assert!(
            g.positive
                .iter()
                .map(|s| s / (WIDTH * DEPTH))
                .collect::<BTreeSet<_>>()
                .len()
                > 1
        );
        reject(&mut r, v.revision, budget(id, n), || false);
        verify_replay(&v);
    }
    let last = r.view();
    apply(&mut r, edit("undo", &[], &[]));
    assert_eq!(
        apply(&mut r, edit("redo", &[], &[])).candidates,
        last.candidates
    );
    let done = apply(&mut r, edit("confirm", &[id], &[]));
    reject(&mut r, done.revision, budget(id, 61), || false);
}

#[test]
fn manual_pins_survive_growth_and_manual_geometry_stops_resampling() {
    let mut r = Review::open(street(), || false).unwrap();
    let original = apply(&mut r, hints(&[], &[FIRST, ROOF], &[NEXT], &[WALL]));
    let id = &original.candidates.last().unwrap().id;
    let grown = apply(&mut r, budget(id, 10));
    let mask = item(&grown, id);
    let g = mask.guidance.as_ref().unwrap();
    assert!(g.positive.contains(&FIRST) && g.positive.contains(&ROOF));
    assert!(g.negative.contains(&NEXT) && g.shared.contains(&WALL));
    assert_eq!(g.positive.len() + g.negative.len() + g.shared.len(), 10);
    assert_eq!(mask.cells, original.candidates[1].cells);
    let spare = mask
        .cells
        .iter()
        .copied()
        .find(|s| !g.positive.contains(s) && !g.shared.contains(s))
        .unwrap();
    let edited = apply(&mut r, edit("subtract", &[id], &[spare]));
    reject(&mut r, edited.revision, budget(id, 12), || false);
    verify_replay(&edited);
}
