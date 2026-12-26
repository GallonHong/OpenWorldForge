use owf_world::roads::{End, Field, FitError, Section, Source, Strip, Transition};
const ROAD: Section = Section {
    left: 2,
    carriageway: 9,
    right: 2,
};
#[test]
fn lock_beats_local_override_and_explicit_none_beats_road_markings() {
    let mut value = Field {
        locked: Some(Some("gas")),
        instance: Some(None),
        road: Some(Some("modern")),
        district: Some(Some("harbor")),
        world: Some(Some("city")),
        variant: Some(Some("stone")),
        master: Some("lamp"),
    };
    assert_eq!(value.resolve(), (Source::Lock, &Some("gas")));
    value.locked = None;
    assert_eq!(value.resolve(), (Source::Instance, &None));
    value.instance = None;
    assert_eq!(value.resolve(), (Source::Road, &Some("modern")));
    value.road = None;
    assert_eq!(value.resolve().0, Source::District);
    value.district = None;
    assert_eq!(value.resolve().0, Source::World);
    value.world = None;
    assert_eq!(value.resolve().0, Source::Variant);
    value.variant = None;
    assert_eq!(value.resolve().0, Source::Master);
}
#[test]
fn thirteen_to_eleven_and_back_preserves_both_walks() {
    let transition = Transition::fit(ROAD, 11, 7, 8, [8, 8]).unwrap();
    let widths: Vec<_> = (-8_i16..=8)
        .map(|i| {
            let s = transition.at(i.unsigned_abs());
            assert_eq!((s.left, s.right), (2, 2));
            assert_eq!(s.strip(0), Some(Strip::LeftWalk));
            assert_eq!(s.strip(s.width() - 1), Some(Strip::RightWalk));
            assert_eq!(s.strip(s.width()), None);
            assert_eq!(s.strip(s.width() / 2), Some(Strip::Road));
            s.width()
        })
        .collect();
    assert_eq!((widths[0], widths[8], widths[16]), (13, 11, 13));
    assert!(widths.iter().eq(widths.iter().rev()));
}
#[test]
fn insufficient_space_identifies_which_approach_fails() {
    for (runs, end) in [([7, 8], End::North), ([8, 7], End::South)] {
        assert_eq!(
            Transition::fit(ROAD, 11, 7, 8, runs).unwrap_err(),
            FitError::ShortApproach {
                end,
                required: 8,
                available: 7
            }
        );
    }
    assert_eq!(
        Transition::fit(ROAD, 10, 7, 8, [8, 8]).unwrap_err(),
        FitError::InsufficientWidth {
            required: 11,
            available: 10
        }
    );
    assert_eq!(
        Transition::fit(ROAD, 12, 7, 8, [8, 8]).unwrap_err(),
        FitError::HalfBlockShift
    );
    assert_eq!(Transition::fit(ROAD, 15, 7, 8, [0, 0]).unwrap().at(0), ROAD);
}
#[test]
fn taper_uses_the_required_run_not_the_available_approach_length() {
    let asymmetric = Section {
        left: 1,
        right: 3,
        ..ROAD
    };
    for outer in [ROAD, asymmetric, asymmetric.mirrored()] {
        for available in [[8, 8], [12, 16], [16, 8]] {
            let fit = Transition::fit(outer, 11, 7, 8, available).unwrap();
            for (distance, width) in [7, 7, 7, 7, 9, 9, 9, 9, 9].into_iter().enumerate() {
                assert_eq!(
                    fit.at(distance as u16),
                    Section {
                        carriageway: width,
                        ..outer
                    }
                );
            }
            for length in available {
                assert_eq!(fit.at(length), outer);
            }
            assert_eq!(
                Transition::fit(outer, 12, 7, 8, available).unwrap_err(),
                FitError::HalfBlockShift
            );
            let unchanged = Transition::fit(outer, 13, 7, 8, available).unwrap();
            assert!((0..=16).all(|distance| unchanged.at(distance) == outer));
        }
    }
}

#[test]
fn two_blocks_per_side_are_recovered_in_symmetric_pairs() {
    let wide = Section {
        carriageway: 11,
        ..ROAD
    };
    let fit = Transition::fit(wide, 11, 7, 8, [8, 8]).unwrap();
    let actual = (0..=8).map(|d| fit.at(d).carriageway).collect::<Vec<_>>();
    assert_eq!(actual, [7, 7, 9, 9, 9, 9, 11, 11, 11]);
    let short = Transition::fit(wide, 11, 7, 1, [2, 1]).unwrap_err();
    assert_eq!(
        short,
        FitError::ShortApproach {
            end: End::South,
            required: 2,
            available: 1
        }
    );
}

#[test]
fn mirrored_asymmetric_section_and_large_ramp_are_stable() {
    let a = Section {
        left: 1,
        right: 3,
        ..ROAD
    };
    let b = Transition::fit(a.mirrored(), 11, 7, 8, [8, 8])
        .unwrap()
        .at(0);
    assert_eq!((b.left, b.carriageway, b.right), (3, 7, 1));
    let big = Section {
        carriageway: u16::MAX,
        ..a
    };
    let profile = Transition::fit(big, 5, 1, u16::MAX, [u16::MAX; 2]).unwrap();
    assert!(profile.at(u16::MAX - 1).width() <= big.width());
    assert_eq!(profile.at(u16::MAX), big);
}

#[test]
fn linear_spline_uses_shared_socket_once_and_rejects_extremes() {
    use owf_world::roads::{Alignment, Section, Transition};
    let tr = Transition::fit(
        Section {
            left: 2,
            carriageway: 9,
            right: 2,
        },
        11,
        7,
        8,
        [8, 8],
    )
    .unwrap();
    let mut road = Alignment {
        sockets: [[0, 68, -8], [0, 68, 8]],
        ends: [[-3, 67, -16], [5, 70, 16]],
    };
    let rows = road.sample(tr, 65536).unwrap();
    assert_eq!(rows.len(), 33);
    assert_eq!(rows.first().unwrap().center, road.ends[0]);
    assert_eq!(rows.last().unwrap().center, road.ends[1]);
    assert_eq!(rows.iter().filter(|r| r.station == 0).count(), 17);
    assert_eq!(rows[8].center, [0, 68, -8]);
    assert_eq!(rows[24].center, [0, 68, 8]);
    assert!(
        rows.windows(2).all(|w| w[1].center[2] == w[0].center[2] + 1
            && w[0].center[0].abs_diff(w[1].center[0]) <= 1)
    );
    assert!(road.sample(tr, 186).is_err());
    road.ends[0][2] = i32::MIN;
    assert!(road.sample(tr, 65536).is_err());
}
