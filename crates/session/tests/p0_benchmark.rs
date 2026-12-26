//! The target is defined by a hand-built six-shop fixture, not scan output.
//! All times below are synthetic arithmetic checks, never productivity data.
use owf_session::recognition::{
    Action, Input, Review,
    benchmark::{Request, Source},
};
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn digest() -> String {
    "a9".repeat(32)
}
fn slot(x: usize, y: usize, z: usize) -> usize {
    x + 33 * (z + 11 * y)
}
fn shop(start: usize) -> BTreeSet<usize> {
    let mut mask = BTreeSet::new();
    for x in start..=start + 5 {
        for y in 1..=6 {
            for z in 1..=9 {
                if y == 1
                    || y == 6
                    || x == start
                    || x == start + 5
                    || z == 9
                    || (z == 1 && !(x == start + 2 && y < 4))
                {
                    mask.insert(slot(x, y, z));
                }
            }
        }
    }
    mask
}
fn scene() -> Input {
    let solids: BTreeSet<_> = (0..6).flat_map(|n| shop(1 + 5 * n)).collect();
    Input {
        min: [-17, 64, -4],
        size: [33, 9, 11],
        palette: vec!["minecraft:air".into(), "minecraft:stone_bricks".into()],
        cells: (0..33 * 9 * 11)
            .map(|i| (i, usize::from(solids.contains(&i))))
            .collect(),
        history: vec![],
    }
}
fn source(restricted: &[usize]) -> Source {
    serde_json::from_value(json!({"snapshotDigest":digest(),"restricted":restricted})).unwrap()
}
fn review(restricted: &[usize]) -> Review {
    let mut r = Review::open(scene(), || false).unwrap();
    r.set_benchmark_source(source(restricted)).unwrap();
    r
}
fn request(t: Value) -> Request {
    serde_json::from_value(t).unwrap()
}
fn label() -> Value {
    let mut slots = shop(1);
    assert_eq!(slots.len(), 210);
    let mut shared: BTreeSet<_> = slots.intersection(&shop(6)).copied().collect();
    assert_eq!(shared.len(), 54);
    assert!(slots.remove(&slot(3, 1, 4)));
    assert!(slots.insert(slot(7, 1, 4)));
    assert!(shared.remove(&slot(6, 1, 5)));
    assert!(shared.insert(slot(2, 1, 5)));
    json!({
        "schema":"owf-manual-reference-v1","kind":"manual","snapshotDigest":digest(),
        "slots":slots.into_iter().rev().collect::<Vec<_>>(),"shared":shared,"excluded":[slot(3,1,4)],
        "timing":{"activeMs":7000,"pausedMs":4000,"edits":4,"undo":1,"redo":1}
    })
}
fn trial() -> Value {
    json!({"candidateId":"p0_1","timing":{"activeMs":5000,"pausedMs":1000,"edits":0,"undo":0,"redo":0}})
}
fn report(r: &Review, body: Value) -> Value {
    let v = r.view();
    let result = r.benchmark(v.revision, request(body)).unwrap();
    assert_eq!(json!(r.view()), json!(v), "benchmark altered the review");
    let file = serde_json::to_vec(&result).unwrap();
    serde_json::from_slice(&file).unwrap()
}

#[test]
fn exposure_survives_reimport_and_legacy_files_never_become_blind() {
    let r = review(&[]);
    for exposure in [None, Some("blind"), Some("practice"), Some("unknown")] {
        let mut reference = label();
        if let Some(value) = exposure {
            reference["exposure"] = json!(value);
        }
        let expected = exposure.unwrap_or("unknown");
        let manual = report(
            &r,
            json!({"snapshotDigest":digest(),"reference":reference,"save":true}),
        );
        assert_eq!(manual["reference"]["exposure"], expected);
        let again = report(
            &r,
            json!({"snapshotDigest":digest(),"reference":manual["reference"],"assisted":trial(),"save":true}),
        );
        assert_eq!(again["reference"], manual["reference"]);
        assert_eq!(again["reference"]["kind"], "manual");
        assert!(again["assisted"].get("exposure").is_none());
    }
    for invalid in [
        json!(null),
        json!(""),
        json!("Blind"),
        json!("assisted"),
        json!(true),
        json!(1),
        json!({"blind":null}),
    ] {
        let mut reference = label();
        reference["exposure"] = invalid;
        assert!(
            serde_json::from_value::<Request>(
                json!({"snapshotDigest":digest(),"reference":reference})
            )
            .is_err()
        );
    }
}

#[test]
fn manual_reference_roundtrip_and_real_sibling_intersections_have_hand_counted_scores() {
    let r = review(&[]);
    let single = report(
        &r,
        json!({"snapshotDigest":digest(),"reference":label(),"save":true}),
    );
    assert!(single.get("assisted").is_none() && single.get("score").is_none());
    assert_eq!(single["schema"], "owf-benchmark-v1");
    for key in [
        "scene", "palette", "cells", "world", "sourceId", "path", "entities", "scope", "history",
    ] {
        assert!(single.get(key).is_none());
    }
    let body =
        json!({"snapshotDigest":digest(),"reference":single["reference"],"assisted":trial()});
    let both = report(&r, body.clone());
    assert!(both.get("pointCurve").is_none());
    assert!(both["assisted"].get("pins").is_none());
    assert_eq!(both["assisted"]["slots"], json!(shop(1)));
    assert_eq!(both["assisted"]["shared"].as_array().unwrap().len(), 54);
    let score = &both["score"];
    for (key, hits, total) in [("geometry", 209, 211), ("shared", 53, 55)] {
        assert_eq!(score[key]["tp"], hits);
        assert_eq!(score[key]["fp"], 1);
        assert_eq!(score[key]["fn"], 1);
        assert!((score[key]["iou"].as_f64().unwrap() - hits as f64 / total as f64).abs() < 1e-12);
    }
    assert_eq!(score["excludedHits"], 1);
    assert_eq!(score["savedMs"], 2000);
    let mut slower = body;
    slower["assisted"]["timing"]["activeMs"] = json!(7900);
    assert_eq!(report(&r, slower)["score"]["savedMs"], -900);
}

fn assisted_choice(id: &str) -> Value {
    let mut assisted = trial();
    assisted["candidateId"] = json!(id);
    json!({"snapshotDigest":digest(),"reference":label(),"assisted":assisted})
}

fn correct_second_shop(r: &mut Review) -> String {
    let apply = |r: &mut Review, op: &str, ids: Vec<String>, slots: Vec<usize>| {
        r.apply(
            r.view().revision,
            Action {
                op: op.into(),
                ids,
                slots,
                ..Default::default()
            },
            || false,
        )
        .unwrap()
    };
    let next = slot(8, 1, 4);
    let first = r
        .apply(
            r.view().revision,
            Action {
                op: "guide".into(),
                automatic: true,
                slots: vec![next],
                ..Default::default()
            },
            || false,
        )
        .unwrap();
    let id = first.candidates.last().unwrap().id.clone();
    // An unrelated action and an undone proposal must not become measurements.
    apply(r, "confirm", vec![first.candidates[1].id.clone()], vec![]);
    apply(r, "guide", vec![id.clone()], vec![slot(13, 1, 4)]);
    apply(r, "undo", vec![], vec![]);
    r.apply(
        r.view().revision,
        Action {
            op: "guide".into(),
            ids: vec![id.clone()],
            slots: vec![slot(3, 1, 4), slot(2, 6, 6)],
            negative: vec![next],
            shared: vec![slot(6, 3, 5)],
            ..Default::default()
        },
        || false,
    )
    .unwrap();
    apply(r, "subtract", vec![id.clone()], vec![slot(4, 1, 4)]);
    apply(r, "confirm", vec![id.clone()], vec![]);
    id
}

#[test]
fn point_curve_scores_the_real_sequence_separately_from_later_manual_changes() {
    let mut r = review(&[]);
    let id = correct_second_shop(&mut r);
    let body = assisted_choice(&id);
    let result = report(&r, body.clone());
    let pins = json!({"positive":2,"negative":1,"shared":1,"total":4});
    assert_eq!(result["assisted"]["pins"], pins);
    let steps = result["pointCurve"].as_array().unwrap();
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[0]["step"], 1);
    assert_eq!(steps[0]["source"], "automatic");
    assert_eq!(steps[0]["total"], 1);
    assert_eq!(steps[0]["geometry"]["tp"], 55);
    assert_eq!(steps[0]["geometry"]["fp"], 155);
    assert_eq!(steps[0]["geometry"]["fn"], 155);
    assert_eq!(steps[0]["sharedScore"]["fn"], 54);
    assert_eq!(steps[0]["excludedHits"], 0);
    assert_eq!(steps[1]["step"], 3);
    assert_eq!(steps[1]["source"], "human");
    for key in ["positive", "negative", "shared", "total"] {
        assert_eq!(steps[1][key], pins[key]);
    }
    assert_eq!(steps[1]["geometry"]["tp"], 209);
    assert_eq!(steps[1]["sharedScore"]["tp"], 1);
    assert_eq!(steps[1]["sharedScore"]["fn"], 53);
    assert_eq!(steps[1]["excludedHits"], 1);
    assert_eq!(result["score"]["geometry"]["tp"], 208);
    let assisted_only = report(
        &r,
        json!({"snapshotDigest":digest(),"assisted":body["assisted"]}),
    );
    assert_eq!(assisted_only["assisted"]["pins"], pins);
    assert!(assisted_only.get("pointCurve").is_none());
    let mut input = scene();
    input.history = r.view().history;
    let mut reopened = Review::open(input, || false).unwrap();
    reopened.set_benchmark_source(source(&[])).unwrap();
    assert_eq!(report(&reopened, body)["pointCurve"], result["pointCurve"]);
}

#[test]
fn blocked_intermediate_mask_omits_optional_curve_without_losing_final_score() {
    let mut r = review(&[slot(9, 1, 4)]);
    let id = correct_second_shop(&mut r);
    let result = report(&r, assisted_choice(&id));
    assert!(result.get("pointCurve").is_none());
    assert_eq!(result["assisted"]["pins"]["total"], 4);
    assert_eq!(result["score"]["geometry"]["tp"], 208);
}

#[test]
fn initial_and_refined_suggestions_score_actual_automatic_pins_once_each() {
    // Two different roof heights produce a suggested room mask. The expected
    // prompt count comes from the accepted mask, not a target pin budget.
    let mut input = scene();
    input.size = [33, 12, 11];
    let mut left = BTreeSet::new();
    input.cells = (0..33 * 12 * 11)
        .map(|i| {
            let (x, y, z) = (i % 33, i / (33 * 11), i / 33 % 11);
            let wing = |a: usize, b: usize, roof: usize| {
                (a..=b).contains(&x)
                    && (1..=roof).contains(&y)
                    && (1..=9).contains(&z)
                    && (y == 1
                        || y == roof
                        || z == 9
                        || x == a
                        || x == b
                        || (z == 1 && !(x == a + 3 && y < 4)))
            };
            if wing(1, 10, 6) {
                left.insert(i);
            }
            (i, usize::from(wing(1, 10, 6) || wing(10, 21, 9)))
        })
        .collect();
    let mut r = Review::open(input, || false).unwrap();
    r.set_benchmark_source(source(&[])).unwrap();
    let origin = r.view().candidates[0].id.clone();
    let suggested = r
        .apply(
            1,
            Action {
                op: "suggest".into(),
                ids: vec![origin],
                ..Default::default()
            },
            || false,
        )
        .unwrap();
    let mask = suggested.candidates.last().unwrap();
    let n = mask.guidance.as_ref().unwrap();
    let count = n.positive.len() + n.negative.len() + n.shared.len();
    let more = r
        .apply(
            suggested.revision,
            Action {
                op: "suggest".into(),
                ids: vec![mask.id.clone()],
                pin_budget: Some(12),
                ..Default::default()
            },
            || false,
        )
        .unwrap();
    let refined = more
        .candidates
        .iter()
        .find(|i| i.id == mask.id)
        .unwrap()
        .guidance
        .as_ref()
        .unwrap();
    let after = refined.positive.len() + refined.negative.len() + refined.shared.len();
    assert!(after > count);
    r.apply(
        more.revision,
        Action {
            op: "confirm".into(),
            ids: vec![mask.id.clone()],
            ..Default::default()
        },
        || false,
    )
    .unwrap();
    let mut body = assisted_choice(&mask.id);
    body["reference"]["slots"] = json!(left);
    body["reference"]["shared"] = json!([]);
    body["reference"]["excluded"] = json!([]);
    let result = report(&r, body);
    let curve = result["pointCurve"].as_array().unwrap();
    assert_eq!(curve.len(), 2);
    assert_eq!(curve[0]["step"], 1);
    assert_eq!(curve[0]["source"], "automatic");
    assert_eq!(curve[0]["total"], count);
    assert_eq!(curve[1]["step"], 2);
    assert_eq!(curve[1]["source"], "automatic");
    assert_eq!(curve[1]["total"], after);
    assert_eq!(result["assisted"]["pins"]["total"], after);
    assert_eq!(curve[1]["geometry"], result["score"]["geometry"]);
    assert_eq!(curve[1]["sharedScore"], result["score"]["shared"]);
}

#[test]
fn refuses_fake_references_wrong_sources_and_invalid_slots_without_changing_review() {
    let blocked = slot(8, 1, 4);
    let mut input = scene();
    input.cells.retain(|&(i, _)| i != slot(32, 7, 7));
    let mut r = Review::open(input, || false).unwrap();
    let valid = json!({"snapshotDigest":digest(),"reference":label()});
    let rev = r.view().revision;
    assert!(r.benchmark(rev, request(valid.clone())).is_err());
    for ids in [&[0][..], &[blocked, blocked], &[slot(32, 7, 7)]] {
        assert!(r.set_benchmark_source(source(ids)).is_err());
    }
    let mut malformed = json!({"snapshotDigest":"other","restricted":[]});
    assert!(
        r.set_benchmark_source(serde_json::from_value(malformed.take()).unwrap())
            .is_err()
    );
    r.set_benchmark_source(source(&[blocked])).unwrap();
    assert!(r.set_benchmark_source(source(&[])).is_err());
    let previous = json!(r.view());
    assert!(r.benchmark(rev - 1, request(valid.clone())).is_err());
    assert!(
        r.benchmark(
            rev,
            request(json!({"snapshotDigest":"bb".repeat(32),"reference":label()}))
        )
        .is_err()
    );
    for (field, wrong) in [
        ("slots", json!([])),
        ("slots", json!([0])),
        ("slots", json!([999_999])),
        ("slots", json!([slot(32, 7, 7)])),
        ("slots", json!([blocked])),
        ("slots", json!(vec![1; 65_537])),
        ("slots", json!([slot(1, 1, 1), slot(1, 1, 1)])),
        ("shared", json!([slot(8, 1, 3)])),
        ("shared", json!([slot(1, 1, 1), slot(1, 1, 1)])),
        ("excluded", json!([slot(1, 1, 1)])),
        ("excluded", json!([blocked])),
        ("snapshotDigest", json!("bb".repeat(32))),
    ] {
        let mut bad = valid.clone();
        bad["reference"][field] = wrong;
        assert!(r.benchmark(rev, request(bad)).is_err(), "{field}");
    }
    for (key, v) in [
        ("edits", 0),
        ("activeMs", 0),
        ("pausedMs", 604800000),
        ("undo", 1_000_001),
    ] {
        let mut bad = valid.clone();
        bad["reference"]["timing"][key] = json!(v);
        assert!(r.benchmark(rev, request(bad)).is_err());
    }
    for (key, v) in [
        ("kind", json!("assisted")),
        ("schema", json!("owf-guided-mask-v1")),
        ("candidateId", json!("p0_1")),
        ("path", json!("any")),
    ] {
        let mut bad = valid.clone();
        bad["reference"][key] = v;
        assert!(serde_json::from_value::<Request>(bad).is_err());
    }
    assert_eq!(previous, json!(r.view()));
}

#[test]
fn assisted_result_uses_only_current_eligible_candidate_and_distinguishes_empty_shared_sets() {
    let mut r = review(&[]);
    let body = json!({"snapshotDigest":digest(),"assisted":trial()});
    let only = report(&r, body.clone());
    assert!(only.get("score").is_none() && only.get("reference").is_none());
    assert_eq!(only["assisted"]["kind"], "assisted");
    let mut tampered = body.clone();
    tampered["assisted"]["slots"] = json!([1]);
    assert!(serde_json::from_value::<Request>(tampered).is_err());
    let blocked = review(&[slot(1, 1, 1)]);
    assert!(blocked.benchmark(1, request(body.clone())).is_err());
    let pending = r
        .apply(
            1,
            Action {
                op: "guide".into(),
                slots: vec![slot(3, 1, 4)],
                ..Default::default()
            },
            || false,
        )
        .unwrap();
    let mut compare = body;
    let item = &pending.candidates.last().unwrap().id;
    compare["assisted"]["candidateId"] = json!(item);
    assert!(
        r.benchmark(pending.revision, request(compare.clone()))
            .is_err()
    );
    let confirmed = r
        .apply(
            pending.revision,
            Action {
                op: "confirm".into(),
                ids: vec![item.clone()],
                ..Default::default()
            },
            || false,
        )
        .unwrap();
    assert!(
        r.benchmark(pending.revision, request(compare.clone()))
            .is_err()
    );
    compare["reference"] = label();
    compare["reference"]["shared"] = json!([]);
    let check = report(&r, compare.clone());
    assert_eq!(check["assisted"]["shared"], json!([]));
    assert_eq!(
        check["score"]["shared"],
        json!({"tp":0,"fp":0,"fn":0,"iou":null})
    );
    r.apply(
        confirmed.revision,
        Action {
            op: "undo".into(),
            ..Default::default()
        },
        || false,
    )
    .unwrap();
    assert!(r.benchmark(r.view().revision, request(compare)).is_err());
}
