//! Optional stability check. Compare actual member sets, not just volume.
//! No positions or map identifiers are emitted. No reference accuracy is inferred.
use super::{Action, Item, Review, Value, json};

pub(super) fn compare(review: &mut Review, original: &[Item]) -> Value {
    let mut reports = vec![];
    for (index, source) in original.iter().enumerate() {
        let Some(recommended) = source.recommended_pins else {
            continue;
        };
        let mut id = source.id.clone();
        let mut steps = vec![];
        let mut error = None;
        let mut previous = [vec![], vec![], vec![]];
        for budget in [4, 8, 12, 16] {
            let action = Action {
                op: "suggest".into(),
                pin_budget: Some(budget),
                ids: vec![id.clone()],
                ..Default::default()
            };
            let view = match review.apply(review.view().revision, action, || false) {
                Ok(v) => v,
                Err(reason) => {
                    error = Some(reason);
                    break;
                }
            };
            assert_eq!(view.candidates.len(), original.len() + 1);
            assert!(view.candidates[..original.len()] == *original);
            let target = view.candidates.last().unwrap();
            if steps.is_empty() {
                id = target.id.clone();
            }
            assert_eq!(target.id, id);
            let guide = target.guidance.as_ref().unwrap();
            let groups = [&guide.positive, &guide.negative, &guide.shared];
            for (old, group) in previous.iter_mut().zip(groups) {
                assert!(old.iter().all(|s| group.contains(s)));
                old.clone_from(group);
            }
            let kept = target
                .cells
                .iter()
                .filter(|s| source.cells.binary_search(s).is_ok())
                .count();
            steps.push(json!({
                "budget":budget, "positive":guide.positive.len(), "negative":guide.negative.len(),
                "shared":guide.shared.len(), "added":target.cells.len()-kept,
                "removed":source.cells.len()-kept, "incomplete":target.incomplete,
                "pending":!target.reasons.is_empty()
            }));
        }
        for _ in 0..steps.len() {
            review
                .apply(
                    review.view().revision,
                    Action {
                        op: "undo".into(),
                        ..Default::default()
                    },
                    || false,
                )
                .unwrap();
        }
        assert!(review.view().candidates == original);
        reports.push(json!({ "index":index, "kind":source.kind, "initial":source.cells.len(),
            "recommended":recommended, "incomplete":source.incomplete, "steps":steps, "error":error
        }));
    }
    Value::Array(reports)
}
