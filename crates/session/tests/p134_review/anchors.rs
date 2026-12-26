//! Numbered guidance must replay in the same immutable frame as XYZ guidance.
use super::*;
use owf_session::recognition::anchors::Request;
use serde_json::{Value, json, to_value};

fn point(id: &str, positives: &[usize], budget: usize) -> Action {
    Action {
        anchor_request: Some(Request {
            target_id: Some(id.to_owned()),
            auto_fill: Some(budget),
        }),
        ..automatic(edit("guide", &[], positives))
    }
}

fn pick(view: &Value, role: &str) -> usize {
    view["anchors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["role"] == role)
        .unwrap()["id"]
        .as_u64()
        .unwrap() as usize
        - 1
}

#[test]
fn observation_points_and_comparison_are_stable_without_any_reference_labels() {
    let mut r = Review::open(street(), || false).unwrap();
    let base = r.view();
    let src = &base.candidates[1];
    let id = &src.id;
    let overview = r.advice(1, None, None, || false).unwrap();
    assert_eq!(overview["total"], 7);
    assert!(
        overview["anchors"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["role"] == "uncertain")
    );
    let observe = || r.advice(1, Some(id), None, || false).unwrap();
    let frame = observe();
    assert_eq!(observe(), frame);
    assert_eq!(frame["sizeXYZ"], json!([33, 9, 11]));
    let mut ids = BTreeSet::new();
    for p in frame["anchors"].as_array().unwrap() {
        let s = p["id"].as_u64().unwrap() as usize - 1;
        assert!(ids.insert(s));
        assert_eq!(street().cells[s].1, 1);
        if p["role"] == "positive" || p["role"] == "shared" {
            assert!(src.cells.contains(&s));
        } else {
            assert!(!src.cells.contains(&s));
        }
    }
    let mut a = point(id, &[pick(&frame, "positive")], 10);
    a.negative.push(pick(&frame, "negative"));
    a.shared.push(pick(&frame, "shared"));
    let first = apply(&mut r, a);
    assert_eq!(first.candidates[..7], base.candidates);
    let m = first.candidates.last().unwrap();
    assert!(!m.manual && !m.reasons.is_empty() && !m.incomplete);
    assert_eq!(m.cells, src.cells);
    let pins = m.guidance.as_ref().unwrap();
    assert_eq!(
        pins.positive.len() + pins.negative.len() + pins.shared.len(),
        10
    );
    let check = r
        .advice(first.revision, Some(id), Some(&m.id), || false)
        .unwrap();
    assert_eq!(
        check["comparison"],
        json!({"added":0,"removed":0,"retained":210})
    );
    assert_eq!(check["manualRequired"], true);
    assert_eq!(check["boundary"]["columns"]["missingBottom"], 0);
    assert_eq!(check["boundary"]["columns"]["missingTop"], 0);
    assert_eq!(check["boundary"]["adjacentUnknown"], 0);
    assert_eq!(check["verdict"], "consistent");
    assert!(r.advice(1, Some(id), None, || false).is_err());
    let mut refine = point(id, &pins.positive, 14);
    refine.ids.push(m.id.clone());
    refine.negative.clone_from(&pins.negative);
    refine.shared.clone_from(&pins.shared);
    let second = apply(&mut r, refine.clone());
    assert_eq!(second.candidates.len(), 8);
    assert_eq!(item(&second, &m.id).cells, src.cells);
    assert_eq!(
        apply(&mut r, edit("undo", &[], &[])).candidates,
        first.candidates
    );
    verify_replay(&apply(&mut r, edit("redo", &[], &[])));
    let done = apply(&mut r, edit("confirm", &[&m.id], &[]));
    reject(&mut r, done.revision, refine, || false);
    let record = to_value(r.mask_trace(&m.id, done.revision, || false).unwrap()).unwrap();
    assert_eq!(record["steps"][0]["source"], "automatic");
    assert_eq!(record["steps"][1]["source"], "automatic");
    assert_eq!(record["steps"][2]["source"], "human");
}

#[test]
fn comparison_localizes_real_solid_differences_not_rectangles() {
    let mut r = Review::open(street(), || false).unwrap();
    let base = r.view();
    let a = &base.candidates[1].id;
    let b = &base.candidates[2].id;
    let f = r.advice(1, Some(a), None, || false).unwrap();
    let x = apply(&mut r, point(a, &[pick(&f, "positive")], 4));
    let mask = x.candidates.last().unwrap();
    let feedback = r.advice(2, Some(b), Some(&mask.id), || false).unwrap();
    assert_eq!(
        feedback["comparison"],
        json!({"retained":54,"added":156,"removed":156})
    );
    assert_eq!(feedback["verdict"], "inspect");
    assert_eq!(feedback["boundary"]["columns"]["newFootprint"], 45);
    assert_eq!(feedback["boundary"]["columns"]["missingTop"], 45);
    let mut fix = point(b, &[], 2);
    fix.ids.push(mask.id.clone());
    for h in feedback["suggestions"].as_array().unwrap() {
        let s = h["id"].as_u64().unwrap() as usize - 1;
        if h["role"] == "positive" {
            fix.slots.push(s);
        }
        if h["role"] == "negative" {
            fix.negative.push(s);
        }
    }
    assert_eq!(fix.slots.len(), 1);
    assert_eq!(fix.negative.len(), 1);
    let next = apply(&mut r, fix);
    assert_eq!(item(&next, &mask.id).cells, base.candidates[2].cells);
    verify_replay(&next);
}

#[test]
fn unoffered_conflicting_or_stale_points_do_not_publish() {
    let mut r = Review::open(street(), || false).unwrap();
    let base = r.view();
    let src = &base.candidates[1];
    let id = &src.id;
    let frame = r.advice(1, Some(id), None, || false).unwrap();
    let s = pick(&frame, "positive");
    let undisclosed = *src
        .cells
        .iter()
        .find(|&&s| {
            !frame["anchors"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a["id"] == s + 1)
        })
        .unwrap();
    let mut human = point(id, &[s], 1);
    human.automatic = false;
    let mut clash = point(id, &[s], 4);
    clash.negative.push(s);
    let mut other = point(id, &[s], 1);
    other.op = "focus".into();
    for invalid in [
        human,
        clash,
        other,
        point("missing", &[s], 1),
        point(id, &[undisclosed], 1),
        point(id, &[], 1),
        point(id, &[s], 0),
        point(id, &[s], 65),
    ] {
        reject(&mut r, 1, invalid, || false);
    }
    reject(&mut r, 1, point(id, &[s], 8), || true);
    assert!(r.advice(1, Some(id), None, || true).is_err());
    assert!(r.advice(1, None, Some(id), || false).is_err());
    assert_eq!(r.view().revision, base.revision);
}

#[test]
fn sparse_large_frame_uses_the_same_number_on_both_sides_of_the_protocol() {
    let src = Input {
        min: [-128, 0, -128],
        size: [256, 2, 256],
        palette: vec!["minecraft:air".into(), "minecraft:stone".into()],
        cells: vec![(70_000, 1)],
        history: vec![],
    };
    let mut r = Review::open(src, || false).unwrap();
    let v = r.advice(1, None, None, || false).unwrap();
    assert_eq!(v["anchors"][0]["id"], 70_001);
    let mut a = point("unused", &[70_000], 1);
    a.anchor_request.as_mut().unwrap().target_id = None;
    let first = apply(&mut r, a);
    let item = first.candidates.last().unwrap();
    let feedback = r.advice(2, None, Some(&item.id), || false).unwrap();
    assert_eq!(feedback["pins"]["positive"], json!([70_001]));
    assert_eq!(feedback["verdict"], "reframe");
    assert!(feedback["boundary"]["adjacentUnknown"].as_u64().unwrap() > 0);
}

#[test]
fn ranked_questions_are_actionable_and_move_after_a_label() {
    let mut r = Review::open(street(), || false).unwrap();
    let src = r.view().candidates[1].clone();
    let frame = r.advice(1, Some(&src.id), None, || false).unwrap();
    let questions = frame["questions"].as_array().unwrap();
    assert_eq!(questions[0]["priority"], 1);
    let wall = questions.iter().find(|q| q["role"] == "shared").unwrap();
    assert_eq!(wall["regionSize"], 54);
    let s = wall["id"].as_u64().unwrap() as usize - 1;
    let mut a = point(&src.id, &[pick(&frame, "positive")], 2);
    a.shared = vec![s];
    let after = apply(&mut r, a);
    let mask = after.candidates.last().unwrap();
    assert_eq!(mask.cells, src.cells);
    let rated = r
        .advice(2, Some(&src.id), Some(&mask.id), || false)
        .unwrap();
    let follow = rated["questions"].as_array().unwrap();
    assert!(!follow.is_empty() && follow.len() <= 5);
    assert!(follow.iter().all(|q| q["id"] != wall["id"]));
    let mut order = BTreeSet::new();
    for (i, q) in follow.iter().enumerate() {
        assert_eq!(q["priority"], i + 1);
        assert!(order.insert(q["id"].as_u64().unwrap()));
    }
    verify_replay(&after);
}
