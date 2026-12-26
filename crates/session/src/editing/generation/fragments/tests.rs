use super::*;
use owf_world::district::{CurrentCell, Revision};

fn fixture() -> Editor {
    if let Some(path) = std::env::var_os("OWF_GENERATION_FIXTURE") {
        return Editor::open(std::fs::read(path).unwrap(), i32::MIN, i32::MAX)
            .unwrap()
            .0;
    }
    let input = serde_json::from_value(serde_json::json!({
        "displayName":"河湾候选测试","templateId":"superflat","platform":"java","version":"1.20.1",
        "origin":[-56,59,-22],"size":[96,19,70],"planeY":69,"surfaceBlock":"minecraft:grass_block"
    }))
    .unwrap();
    let mut editor = Editor::create_project(input).unwrap().0;
    let water = editor
        .current
        .register(properties("water", &[("level", "0")]))
        .unwrap();
    let stone = editor.current.register(block("stone_bricks")).unwrap();
    let soil = editor.current.register(block("dirt")).unwrap();
    let light = editor
        .current
        .register(properties("lantern", &[("hanging", "false")]))
        .unwrap();
    for z in -16..=16 {
        for x in -6..=6 {
            editor.current.put([x, 68, z], stone).unwrap();
            if (-8..=8).contains(&z) {
                editor.current.put([x, 60, z], water).unwrap();
            }
        }
    }
    for z in 17..=47 {
        for x in -56..=39 {
            editor.current.put([x, 67, z], soil).unwrap()
        }
    }
    for p in [[-5, 69, -8], [5, 69, 8]] {
        editor.current.put(p, light).unwrap()
    }
    editor
}
fn settings() -> Settings {
    Settings {
        road_shift: false,
        ridge_shift: false,
        paving_only: false,
        short_approach: false,
        locked: false,
        facade_width: 29,
        road_width: 13,
        mode: "whole".into(),
    }
}
fn planned(editor: &Editor, settings: &Settings, prior: &Ownership) -> Prepared {
    prepare(editor, settings, prior, &|| false)
        .unwrap_or_else(|e| panic!("{:?}: {} {} {:?}", e.node, e.code, e.message, e.at))
}
fn eval(editor: &Editor, p: Prepared, prior: &Ownership) -> graph::Evaluation {
    let revision = Revision {
        project: 1,
        dependencies: 2,
    };
    let request = graph::Request {
        revision,
        generation: 3,
        seed: 1898,
        graph_version: 1,
        rule_version: 1,
        versions: [1; 6],
        fragments: p.fragments,
        budget: Budget::new(262144, 8192),
    };
    let mut allowed = owf_world::tools::Selection::empty();
    for p in prior.keys().copied().chain(
        request
            .fragments
            .iter()
            .flat_map(|f| f.changes.iter().map(|p| p.at)),
    ) {
        allowed.insert(p);
    }
    graph::evaluate(
        &request,
        revision,
        3,
        prior,
        None,
        &allowed,
        |p| {
            tools::read(&editor.current, p).map(|state| CurrentCell {
                state,
                protected: false,
            })
        },
        || false,
    )
    .unwrap()
}

#[test]
fn approved_bridge_shared_access_and_exact_restoration() {
    let mut e = fixture();
    let initial = planned(&e, &settings(), &Ownership::new());
    assert_eq!(initial.widths, [7, 7, 7, 7, 9, 9, 9, 9, 9]);
    assert_eq!(initial.fragments.len(), 6);
    assert!(
        initial
            .fragments
            .iter()
            .all(|f| !f.reads.is_empty() && !f.changes.is_empty())
    );
    assert_eq!(initial.backtracks.len(), 1);
    assert_eq!(initial.backtracks[0]["rejectedCandidateId"], "A-near");
    assert_eq!(initial.backtracks[0]["fallbackCandidateId"], "A-south");
    let baseline = eval(&e, initial, &Ownership::new());
    assert!(baseline.batch.len() < 8192);
    for p in [
        [-5, 69, -8],
        [5, 69, 8],
        [-52, 69, 43],
        [-17, 64, -1],
        [0, 60, 0],
        [0, 67, 0],
    ] {
        assert!(!baseline.ownership.contains_key(&p));
    }
    for change in baseline.batch.iter() {
        let id = e.current.register(change.state.clone()).unwrap();
        e.current.put(change.at, id).unwrap();
    }
    let prior = &baseline.ownership;
    let same = eval(&e, planned(&e, &settings(), prior), prior);
    assert!(same.batch.is_empty());
    let paving = Settings {
        paving_only: true,
        ..settings()
    };
    let styled = eval(&e, planned(&e, &paving, prior), prior);
    assert!(!styled.batch.is_empty());
    assert!(
        styled
            .changes
            .iter()
            .all(|change| change.node == PavingStyle)
    );
    let shifted = Settings {
        road_shift: true,
        ridge_shift: true,
        ..settings()
    };
    let moved = eval(&e, planned(&e, &shifted, prior), prior);
    assert!(moved.restored > 0 && moved.batch.len() < 8192);
    assert!(moved.changes.iter().any(|c| c.at == [0, 68, 40]
        && c.action == "restore"
        && c.next.id() == "minecraft:grass_block"));
    assert!(moved.ownership.contains_key(&[12, 68, 40]));
    assert!(moved.ownership.contains_key(&[-52, 72, 22]));
    assert!(moved.changes.iter().all(|c| c.at != [-52, 69, 43]));
    println!(
        "initial={} paving={} shifted={} restored={}",
        baseline.batch.len(),
        styled.batch.len(),
        moved.batch.len(),
        moved.restored
    );
}
#[test]
fn width_lock_facade_and_cancellation_refuse_partial_results() {
    let e = fixture();
    let prior = Ownership::new();
    for (setting, reason) in [
        (
            Settings {
                short_approach: true,
                ..settings()
            },
            "infeasible_bridge_approach",
        ),
        (
            Settings {
                locked: true,
                ..settings()
            },
            "shared_access_conflict",
        ),
        (
            Settings {
                facade_width: 30,
                ..settings()
            },
            "even_facade_center_conflict",
        ),
    ] {
        let result = prepare(&e, &setting, &prior, &|| false);
        assert_eq!(result.err().unwrap().code, reason);
    }
    assert_eq!(
        prepare(&e, &settings(), &prior, &|| true)
            .err()
            .unwrap()
            .code,
        "cancelled"
    );
    for road_shift in [false, true] {
        let narrow = Settings {
            road_width: 11,
            road_shift,
            ..settings()
        };
        let result = planned(&e, &narrow, &prior);
        assert_eq!(result.widths, [7; 9]);
        assert_eq!(result.backtracks.len(), 1);
    }
}

#[test]
fn material_only_replay_matches_cold_planning_even_after_repeated_commits() {
    let mut e = fixture();
    let mut prior = Ownership::new();
    let original = planned(&e, &settings(), &prior);
    let mut previous = original.clone();
    let mut initial_owners = None;
    for (i, style) in [false, true, false, true, false].into_iter().enumerate() {
        let s = Settings {
            paving_only: style,
            ..settings()
        };
        let mut prepared = repave(&previous, &s);
        // Mirror the host's accepted-before refresh, keeping targeting and
        // approved shapes exactly as they were in the first solved scene.
        for fragment in &mut prepared.fragments {
            for change in &mut fragment.changes {
                if let Some(owned) = prior.get(&change.at) {
                    change.before = owned.generated.clone();
                }
            }
        }
        assert_eq!(prepared.candidates, original.candidates);
        assert_eq!(prepared.backtracks, original.backtracks);
        assert_eq!(prepared.widths, original.widths);
        let cold = planned(&e, &s, &prior);
        assert_eq!(prepared.fragments.len(), cold.fragments.len());
        for (hot, fresh) in prepared.fragments.iter().zip(&cold.fragments) {
            assert_eq!(hot.node, fresh.node);
            assert_eq!(hot.reads, fresh.reads);
            assert_eq!(hot.changes, fresh.changes);
        }
        let current = eval(&e, prepared.clone(), &prior);
        if i == 0 {
            initial_owners = Some(current.ownership.clone());
        } else {
            assert!(current.changes.iter().all(|c| c.node == PavingStyle));
            assert_eq!(
                current.batch.len(),
                prepared
                    .fragments
                    .iter()
                    .find(|f| f.node == PavingStyle)
                    .unwrap()
                    .changes
                    .len()
            );
            if !style {
                assert_eq!(Some(&current.ownership), initial_owners.as_ref());
            }
        }
        for change in current.batch.iter() {
            let id = e.current.register(change.state.clone()).unwrap();
            e.current.put(change.at, id).unwrap();
        }
        prior = current.ownership;
        previous = prepared;
    }
}

#[test]
fn real_clearance_and_lamp_conflicts_abort_before_any_patch() {
    let mut e = fixture();
    let obstruction = e.current.register(block("gold_block")).unwrap();
    let p = [0, 63, 0];
    e.current.put(p, obstruction).unwrap();
    let issue = prepare(&e, &settings(), &Ownership::new(), &|| false)
        .err()
        .unwrap();
    assert_eq!(issue.at, Some(p));
    e.current.grid.insert(p, 0);
    let lamp = [-5, 69, -8];
    e.current.put(lamp, obstruction).unwrap();
    let issue = prepare(&e, &settings(), &Ownership::new(), &|| false)
        .err()
        .unwrap();
    assert_eq!(issue.at, Some(lamp));
    assert_eq!(issue.code, "protected_conflict");
}
