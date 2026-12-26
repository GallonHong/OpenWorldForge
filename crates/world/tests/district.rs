use owf_world::{
    block::BlockState,
    district::{Conflict, CurrentCell, Partition, Proposal, Revision, preview},
    tools::{Budget, ToolError},
};
const REV: Revision = Revision {
    project: 4,
    dependencies: 7,
};
const LIMIT: Budget = Budget::new(512, 256);
fn road(at: [i32; 3]) -> Proposal {
    Proposal {
        owner: "bridge-a".into(),
        at,
        before: BlockState::new("minecraft:stone").unwrap(),
        after: BlockState::new("minecraft:stone_bricks").unwrap(),
    }
}
fn read(at: [i32; 3]) -> Option<CurrentCell> {
    assert_ne!(at, [18, 65, -18]);
    Some(CurrentCell {
        state: road(at).before,
        protected: false,
    })
}
fn part(changes: Vec<Proposal>) -> Partition {
    Partition {
        revision: REV,
        changes,
    }
}
#[test]
fn a_bridge_crossing_four_pages_has_the_same_output_in_every_order() {
    let mut parts = Vec::new();
    for (xmin, xmax) in [(-5, 0), (0, 5)] {
        for (zmin, zmax) in [(-8, 0), (0, 8)] {
            let mut cells = Vec::new();
            for x in xmin..=xmax {
                for z in zmin..=zmax {
                    cells.push(road([x, 68, z]));
                }
            }
            parts.push(part(cells));
        }
    }
    let mut calls = 0;
    let a = preview(
        REV,
        &parts,
        LIMIT,
        |at| {
            calls += 1;
            read(at)
        },
        || false,
    )
    .unwrap();
    assert_eq!(calls, 187);
    assert_eq!(a.batch.len(), 187);
    assert_eq!(a.owners.len(), 187);
    assert_eq!(
        a.batch.touched_pages,
        vec![[-1, 4, -1], [-1, 4, 0], [0, 4, -1], [0, 4, 0]]
    );
    parts.reverse();
    let b = preview(REV, &parts, LIMIT, read, || false).unwrap();
    assert_eq!(a, b);
    let whole = part(
        (-5..=5)
            .flat_map(|x| (-8..=8).map(move |z| road([x, 68, z])))
            .collect(),
    );
    let c = preview(REV, &[whole], LIMIT, read, || false).unwrap();
    assert_eq!(a.batch.intents, c.batch.intents);
    assert_eq!(a.owners, c.owners);
}
#[test]
fn both_owner_and_state_must_match_on_a_seam() {
    let pos = [0, 68, 0];
    let lamp = road(pos);
    let run = |other| {
        preview(
            REV,
            &[part(vec![lamp.clone()]), part(vec![other])],
            LIMIT,
            read,
            || false,
        )
    };
    assert_eq!(run(lamp.clone()).unwrap().batch.len(), 1);
    let mut second = lamp.clone();
    second.owner = "other".into();
    assert_eq!(run(second), Err(Conflict::DifferentOwners(pos)));
    let mut second = lamp.clone();
    second.after = BlockState::air();
    assert_eq!(run(second), Err(Conflict::DifferentValues(pos)));
}
#[test]
fn conflicts_and_unknowns_cannot_publish_partial_updates() {
    let pos = [1, 68, 0];
    let parts = [part(vec![road([-1, 68, 0]), road(pos)])];
    let run = |state: BlockState, protected| {
        preview(
            REV,
            &parts,
            LIMIT,
            |at| {
                if at == pos {
                    Some(CurrentCell {
                        state: state.clone(),
                        protected,
                    })
                } else {
                    read(at)
                }
            },
            || false,
        )
    };
    assert_eq!(
        run(BlockState::air(), false),
        Err(Conflict::ManualEdit(pos))
    );
    assert_eq!(run(road(pos).before, true), Err(Conflict::Protected(pos)));
    assert_eq!(
        preview(
            REV,
            &parts,
            LIMIT,
            |at| if at == pos { None } else { read(at) },
            || false
        ),
        Err(Conflict::Tools(ToolError::UnknownBlock { at: pos }))
    );
}
#[test]
fn stale_revisions_budget_and_cancellation_are_checked() {
    let parts = [part(vec![road([0; 3]), road([1; 3])])];
    for rev in [
        Revision { project: 5, ..REV },
        Revision {
            dependencies: 8,
            ..REV
        },
    ] {
        assert_eq!(
            preview(rev, &parts, LIMIT, |_| panic!(), || false),
            Err(Conflict::Stale)
        );
    }
    for budget in [Budget::new(1, 2), Budget::new(2, 1)] {
        assert!(preview(REV, &parts, budget, read, || false).is_err())
    }
    let mut n = 0;
    assert!(matches!(
        preview(REV, &parts, LIMIT, read, || {
            n += 1;
            n >= 5
        }),
        Err(Conflict::Tools(ToolError::Cancelled { .. }))
    ));
}
