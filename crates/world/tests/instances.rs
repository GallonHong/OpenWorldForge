use owf_world::{
    block::BlockState,
    instances::{AssetRef, Instance, PartCell, UpgradeError, plan_upgrade},
    tools::{Budget, ToolError},
};
fn state(id: &str) -> BlockState {
    BlockState::new(format!("minecraft:{id}")).unwrap()
}
fn sample(id: &str, version: u64) -> Instance {
    let part = |name: &str, mat: &str| PartCell {
        part_id: name.into(),
        state: state(mat),
    };
    Instance {
        instance_id: id.into(),
        source: AssetRef {
            asset_id: "harbor-bridge".into(),
            version,
        },
        baseline: [
            ([-1, 68, 0], part("road", "stone")),
            ([0, 71, 0], part("lamp", "lantern")),
            ([0, 85, 0], part("roof", "bricks")),
        ]
        .into(),
    }
}
const B: Budget = Budget::new(3, 3);
#[test]
fn selected_instance_upgrades_without_moving_the_pin_of_another() {
    let a = sample("a", 1);
    let b = sample("b", 1);
    let mut v2 = sample("b", 2);
    v2.baseline.get_mut(&[-1, 68, 0]).unwrap().state = state("andesite");
    v2.baseline.get_mut(&[0, 71, 0]).unwrap().state = state("torch");
    let plan = plan_upgrade(
        &b,
        &v2.source,
        &v2.baseline,
        B,
        |p| {
            Some(if p[1] == 85 {
                state("gold_block")
            } else {
                b.baseline[&p].state.clone()
            })
        },
        |p| p[1] == 71,
    )
    .unwrap();
    assert_eq!(a.source.version, 1);
    assert_eq!(b.source.version, 1);
    assert_eq!(plan.next.source.version, 2);
    assert_eq!(plan.changes.len(), 1);
    assert_eq!(plan.changes.intents[0].at, [-1, 68, 0]);
    assert_eq!(plan.preserved, vec![[0, 71, 0], [0, 85, 0]]);
    assert_eq!(plan.next.baseline[&[0, 71, 0]], b.baseline[&[0, 71, 0]]);
}
#[test]
fn conflicting_manual_edit_rejects_whole_upgrade_and_equal_edits_converge() {
    let b = sample("b", 1);
    let mut v = sample("b", 2);
    let p = [0, 85, 0];
    v.baseline.get_mut(&p).unwrap().state = state("glass");
    let run = |id: &str| {
        plan_upgrade(
            &b,
            &v.source,
            &v.baseline,
            B,
            |at| {
                Some(if at == p {
                    state(id)
                } else {
                    b.baseline[&at].state.clone()
                })
            },
            |_| false,
        )
    };
    assert_eq!(run("dirt").unwrap_err(), UpgradeError::Diverged(p));
    let same = run("glass").unwrap();
    assert!(same.changes.is_empty());
    assert_eq!(same.next.baseline, v.baseline);
}
#[test]
fn missing_content_changed_identity_and_budget_fail_closed() {
    let b = sample("b", 1);
    let mut v = sample("b", 2);
    let run = |v: &Instance, budget| {
        plan_upgrade(&b, &v.source, &v.baseline, budget, |_| None, |_| false).unwrap_err()
    };
    assert!(matches!(
        run(&v, B),
        UpgradeError::Tools(ToolError::UnknownBlock { .. })
    ));
    assert!(matches!(
        run(&v, Budget::new(1, 1)),
        UpgradeError::Tools(ToolError::ScanBudgetExceeded { .. })
    ));
    assert_eq!(run(&b, B), UpgradeError::InvalidReference);
    v.baseline.get_mut(&[-1, 68, 0]).unwrap().part_id = "new".into();
    assert!(matches!(run(&v, B), UpgradeError::PartChanged(_)));
    v.baseline.clear();
    assert_eq!(run(&v, B), UpgradeError::FootprintChanged);
}
