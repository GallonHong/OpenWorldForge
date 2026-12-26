use owf_world::{
    bridges::{BridgeError, Cell, Socket, Span},
    tools::{Budget, Mirror, RotationY, ToolError, Transform},
};
const B: Budget = Budget::new(187 * 9, 187);
fn bridge() -> Span {
    Span {
        center: [0, 68, 0],
        transform: Transform::identity(),
        width: 11,
        half_length: 8,
        water_y: 60,
        min_air: 7,
    }
}
fn known(p: [i32; 3]) -> Option<Cell> {
    Some(if p[1] == 60 { Cell::Water } else { Cell::Air })
}
#[test]
fn transformed_sockets_require_exactly_one_inward_road() {
    let mut b = bridge();
    b.transform.rotation = RotationY::Deg90;
    b.transform.mirror = Mirror::Z;
    let [a, z] = b.sockets().unwrap();
    assert_eq!(a.at[2], 0);
    assert_eq!(a.at[0], 8 * a.outward[0]);
    assert_eq!(a.outward, z.outward.map(|v| -v));
    let road = Socket {
        outward: a.outward.map(|v| -v),
        ..a
    };
    assert_eq!(a.match_road(&[a, road]), Ok(1));
    assert_eq!(
        a.match_road(&[road, road]),
        Err(BridgeError::Ambiguous(a.at))
    );
    for invalid in [
        Socket { width: 13, ..road },
        Socket {
            at: [a.at[0], 69, a.at[2]],
            ..road
        },
        a,
    ] {
        assert_eq!(a.match_road(&[invalid]), Err(BridgeError::NoMatch(a.at)))
    }
}
#[test]
fn mirrored_deck_preserves_ordered_strips_and_never_emits_foundations() {
    let mut b = bridge();
    b.transform.mirror = Mirror::X;
    let deck = b.inspect(B, known, || false).unwrap();
    assert_eq!(deck.len(), 187);
    for c in deck {
        assert_eq!(c.at[1], 68);
        assert_eq!(i32::from(c.column), 5 - c.at[0]);
    }
}
#[test]
fn unknowns_locks_piers_and_blocked_water_reject_the_batch() {
    for (at, cell, err) in [
        (
            [0, 60, 0],
            None,
            BridgeError::Tools(ToolError::UnknownBlock { at: [0, 60, 0] }),
        ),
        (
            [0, 68, 0],
            Some(Cell::Protected),
            BridgeError::Protected([0, 68, 0]),
        ),
        (
            [0, 65, 0],
            Some(Cell::Solid),
            BridgeError::Obstructed([0, 65, 0]),
        ),
        (
            [0, 60, 0],
            Some(Cell::Solid),
            BridgeError::ExpectedWater([0, 60, 0]),
        ),
    ] {
        assert_eq!(
            bridge().inspect(B, |p| if p == at { cell } else { known(p) }, || false),
            Err(err)
        );
    }
    assert!(matches!(
        Span {
            min_air: 8,
            ..bridge()
        }
        .inspect(B, known, || false),
        Err(BridgeError::InsufficientClearance(_))
    ));
}
#[test]
fn checked_bounds_budget_and_cancel() {
    assert!(matches!(
        bridge().inspect(Budget::new(1682, 187), |_| panic!(), || false),
        Err(BridgeError::Tools(ToolError::ScanBudgetExceeded { .. }))
    ));
    assert!(matches!(
        bridge().inspect(B, known, || true),
        Err(BridgeError::Tools(ToolError::Cancelled { .. }))
    ));
    assert!(
        Span {
            center: [0, 68, i32::MAX],
            ..bridge()
        }
        .sockets()
        .is_err()
    );
    assert!(
        Span {
            width: 10,
            ..bridge()
        }
        .inspect(B, known, || false)
        .is_err()
    );
}

#[test]
fn footways_reject_diagonal_only_and_allow_sideways_detours() {
    use owf_world::{
        bridges::continuous_walks,
        roads::{Section, Slice},
    };
    let mut rows: Vec<_> = (0..4)
        .map(|z| Slice {
            center: [0, 68, z],
            station: 0,
            section: Section {
                left: 2,
                carriageway: 7,
                right: 2,
            },
        })
        .collect();
    assert!(
        continuous_walks(&rows, |[x, _, z]| !(x == -5 && z == 1 || x == -4 && z == 2)).is_err()
    );
    assert!(continuous_walks(&rows, |[x, _, z]| !(x == -5 && z == 0 || x == -4 && z == 3)).is_ok());
    rows[2].center[1] = 70;
    assert!(continuous_walks(&rows, |_| true).is_err());
}
