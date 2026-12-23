use owf_world::{
    grid::split,
    terrain::{HeightTile, Surface, river_valley},
    tools::{Budget, ToolError},
};
use std::collections::BTreeMap;

const B: Budget = Budget::new(514 * 514, 512 * 512);

#[test]
fn contract_raster_distinguishes_unknowns_from_water_and_air() {
    let ground = [Some(3), Some(2), None, Some(-1), Some(0), Some(1)];
    let water = [None, None, None, Some(0), Some(1), None];
    let tile = HeightTile::sample(
        [-17, -1],
        [3, 2],
        Budget::new(20, 6),
        |[x, z]| {
            if !(-17..=-15).contains(&x) || !(-1..=0).contains(&z) {
                return Ok(None);
            }
            let i = ((x + 17) + 3 * (z + 1)) as usize;
            ground[i].map(|h| Surface::new(h, water[i])).transpose()
        },
        || false,
    )
    .unwrap();
    assert_eq!(tile.cells().len(), 6);
    for (i, c) in tile.cells().iter().enumerate() {
        assert_eq!(c.surface.map(Surface::ground), ground[i]);
        assert_eq!(c.surface.and_then(Surface::water), water[i]);
        assert_eq!(c.max_step, None);
    }
    assert_eq!(tile.get([-16, 0]), Some(&tile.cells()[4]));
    assert_eq!(tile.get([-15, -1]).unwrap().surface, None);
    assert_eq!(tile.get([-18, 0]), None);
    assert!(Surface::new(3, Some(3)).is_err());
    assert!(Surface::new(3, Some(-4)).is_err());
}

#[test]
fn halo_reads_ground_across_page_seams_and_handles_extreme_heights() {
    let t = HeightTile::sample(
        [-16, 0],
        [1, 1],
        B,
        |[x, _]| Surface::new(if x == -17 { i32::MIN } else { i32::MAX }, None).map(Some),
        || false,
    )
    .unwrap();
    assert_eq!(t.cells()[0].max_step, Some(u32::MAX));
    let wet = HeightTile::sample(
        [0, 0],
        [1, 1],
        B,
        |[x, _]| Surface::new(2 * x, Some(6)).map(Some),
        || false,
    )
    .unwrap();
    assert_eq!(wet.cells()[0].max_step, Some(2));
}

#[test]
fn tiles_stitch_exactly_in_reverse_order_with_uneven_widths() {
    let sample = |origin, size, seed| {
        HeightTile::sample(
            origin,
            size,
            B,
            |at| Ok(Some(river_valley(seed, at))),
            || false,
        )
        .unwrap()
    };
    let full = sample([-33, -17], [73, 51], 1);
    let mut stitched = BTreeMap::new();
    for (z, d) in [(15, 19), (-1, 16), (-17, 16)] {
        for (x, w) in [(16, 24), (-16, 32), (-33, 17)] {
            for (at, c) in sample([x, z], [w, d], 1).page_order() {
                assert!(stitched.insert(at, *c).is_none());
            }
        }
    }
    let mut prev = None;
    for (at, c) in full.page_order() {
        assert_eq!(stitched.remove(&at), Some(*c));
        let key = split([at[0], 0, at[1]]);
        assert!(prev.is_none_or(|p| p < key));
        prev = Some(key);
    }
    assert!(stitched.is_empty());
    assert_ne!(
        full.cells(),
        sample([-33, -17], [73, 51], 1 + (1u64 << 32)).cells()
    );
    assert!(
        full.cells()
            .iter()
            .any(|c| c.surface.unwrap().water() == Some(62))
    );
    assert!(full.cells().iter().all(|c| c.max_step.is_some()));
}

#[test]
fn invalid_extents_or_budgets_fail_before_reading() {
    for (origin, size, b) in [
        ([0, 0], [513, 1], B),
        ([0, 0], [1, 0], B),
        ([i32::MIN, 0], [1, 1], B),
        ([0, i32::MAX], [1, 1], B),
        ([i32::MAX, 0], [2, 1], B),
        ([0, 0], [3, 2], Budget::new(19, 6)),
        ([0, 0], [3, 2], Budget::new(20, 5)),
    ] {
        assert!(
            HeightTile::sample(origin, size, b, |_| panic!("unbudgeted read"), || false).is_err()
        );
    }
}

#[test]
fn cancellation_does_not_publish_partial_tiles() {
    let mut polls = 0;
    let err = HeightTile::sample(
        [0, 0],
        [10, 20],
        B,
        |_| Ok(None),
        || {
            polls += 1;
            polls == 13
        },
    )
    .unwrap_err();
    assert!(matches!(err, ToolError::Cancelled { scanned: 12 }));
    let err = HeightTile::sample(
        [0, 0],
        [1, 1],
        B,
        |_| Err(ToolError::Cancelled { scanned: 0 }),
        || false,
    )
    .unwrap_err();
    assert!(matches!(err, ToolError::Cancelled { scanned: 0 }));
}
