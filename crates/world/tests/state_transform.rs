use owf_world::block::{BlockState, PropertyValue};
use owf_world::tools::{
    ArrayOverlapPolicy, Box3i, Budget, Clipboard, Mirror, PasteOptions, RotationY, Selection,
    Transform, linear_array, move_selection, transform_block_state,
};

fn str_state(id: &str, props: &[(&str, &str)]) -> BlockState {
    BlockState::with_properties(
        id,
        props
            .iter()
            .map(|&(k, v)| (k.to_owned(), PropertyValue::String(v.to_owned()))),
    )
    .unwrap()
}

fn sprop(state: &BlockState, key: &str) -> String {
    state.property(key).unwrap().to_string()
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn pick(&mut self, n: usize) -> usize {
        (self.next() as usize) % n
    }
}

#[test]
fn vanilla_rails_rotate_and_mirror_and_mod_rails_warn() {
    let shapes = [
        "north_south",
        "east_west",
        "south_east",
        "south_west",
        "north_west",
        "north_east",
        "ascending_north",
        "ascending_east",
        "ascending_south",
        "ascending_west",
    ];
    for id in [
        "minecraft:rail",
        "minecraft:powered_rail",
        "minecraft:detector_rail",
        "minecraft:activator_rail",
    ] {
        for shape in shapes {
            let original = str_state(id, &[("shape", shape), ("waterlogged", "true")]);
            // 4x clockwise 90 deg restores original.
            let mut cur = original.clone();
            for _ in 0..4 {
                let (next, w) = transform_block_state(&cur, RotationY::Deg90, Mirror::None, [0; 3]);
                assert!(w.is_empty(), "unexpected warning on {id} {shape}: {w:?}");
                cur = next;
            }
            assert_eq!(cur, original);

            // Double mirror X and Z restores original.
            for mirror in [Mirror::X, Mirror::Z] {
                let (once, w1) = transform_block_state(&original, RotationY::Deg0, mirror, [0; 3]);
                let (twice, w2) = transform_block_state(&once, RotationY::Deg0, mirror, [0; 3]);
                assert!(w1.is_empty() && w2.is_empty());
                assert_eq!(twice, original);
            }
        }
    }

    // Specific spot checks for curved and ascending rails.
    let se = str_state("minecraft:rail", &[("shape", "south_east")]);
    assert_eq!(
        sprop(
            &transform_block_state(&se, RotationY::Deg90, Mirror::None, [0; 3]).0,
            "shape"
        ),
        "south_west"
    );
    assert_eq!(
        sprop(
            &transform_block_state(&se, RotationY::Deg0, Mirror::X, [0; 3]).0,
            "shape"
        ),
        "south_west"
    );
    assert_eq!(
        sprop(
            &transform_block_state(&se, RotationY::Deg0, Mirror::Z, [0; 3]).0,
            "shape"
        ),
        "north_east"
    );
    let asc = str_state("minecraft:powered_rail", &[("shape", "ascending_east")]);
    assert_eq!(
        sprop(
            &transform_block_state(&asc, RotationY::Deg90, Mirror::X, [0; 3]).0,
            "shape"
        ),
        "ascending_north"
    );

    // Mod rail and create:track must NOT be treated as vanilla rails.
    for mod_id in ["create:track", "mod:custom_rail"] {
        let state = str_state(mod_id, &[("shape", "ascending_north")]);
        let (out, warnings) = transform_block_state(&state, RotationY::Deg90, Mirror::X, [3, 4, 5]);
        assert_eq!(out, state);
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].at, Some([3, 4, 5]));
        assert_eq!(warnings[0].property.as_deref(), Some("shape"));
    }
}

#[test]
fn text_rotation_horizontal_fields_orientation_and_double_chest() {
    for r in 0..16u8 {
        let sign = str_state("minecraft:oak_sign", &[("rotation", &r.to_string())]);
        let (rot90, w) = transform_block_state(&sign, RotationY::Deg90, Mirror::None, [0; 3]);
        assert!(w.is_empty());
        assert_eq!(sprop(&rot90, "rotation"), ((r + 4) % 16).to_string());

        let (mx, wx) = transform_block_state(&sign, RotationY::Deg0, Mirror::X, [0; 3]);
        assert!(wx.is_empty());
        assert_eq!(sprop(&mx, "rotation"), ((16 - r) % 16).to_string());

        let (mz, wz) = transform_block_state(&sign, RotationY::Deg0, Mirror::Z, [0; 3]);
        assert!(wz.is_empty());
        assert_eq!(sprop(&mz, "rotation"), ((24 - r) % 16).to_string());

        let (twice_z, _) = transform_block_state(&mz, RotationY::Deg0, Mirror::Z, [0; 3]);
        assert_eq!(twice_z, sign);
    }

    // Invalid leading-zero or numeric rotation must warn and stay unchanged.
    let bad_rot = str_state("minecraft:oak_sign", &[("rotation", "04")]);
    let (bad_out, bad_w) =
        transform_block_state(&bad_rot, RotationY::Deg90, Mirror::None, [1, 2, 3]);
    assert_eq!(bad_out, bad_rot);
    assert_eq!(bad_w.len(), 1);

    let numeric_rot =
        BlockState::with_properties("minecraft:oak_sign", [("rotation", PropertyValue::Int(7))])
            .unwrap();
    let (num_out, num_w) =
        transform_block_state(&numeric_rot, RotationY::Deg90, Mirror::None, [1, 2, 3]);
    assert_eq!(num_out, numeric_rot);
    assert_eq!(num_w.len(), 1);

    // horizontal_facing & horizontal_axis
    let hf = str_state(
        "mod:bench",
        &[("horizontal_facing", "east"), ("horizontal_axis", "x")],
    );
    let (hf_out, hf_w) = transform_block_state(&hf, RotationY::Deg90, Mirror::X, [0; 3]);
    assert!(hf_w.is_empty());
    assert_eq!(sprop(&hf_out, "horizontal_facing"), "north");
    assert_eq!(sprop(&hf_out, "horizontal_axis"), "z");

    // Vanilla jigsaw orientation
    let jig = str_state("minecraft:jigsaw", &[("orientation", "north_up")]);
    let (jig_out, jig_w) = transform_block_state(&jig, RotationY::Deg90, Mirror::X, [0; 3]);
    assert!(jig_w.is_empty());
    assert_eq!(sprop(&jig_out, "orientation"), "east_up");

    // Double chest left/right swaps on mirror only.
    let chest = str_state("minecraft:chest", &[("facing", "north"), ("type", "left")]);
    let (chest_m, cw) = transform_block_state(&chest, RotationY::Deg0, Mirror::X, [0; 3]);
    assert!(cw.is_empty());
    assert_eq!(sprop(&chest_m, "type"), "right");
    let (chest_r, crw) = transform_block_state(&chest, RotationY::Deg90, Mirror::None, [0; 3]);
    assert!(crw.is_empty());
    assert_eq!(sprop(&chest_r, "type"), "left");
    assert_eq!(sprop(&chest_r, "facing"), "east");
}

#[test]
fn integration_with_paste_move_and_linear_array_across_negative_pages() {
    let budget = Budget::new(100, 100);
    let sel = Selection::from_box(Box3i::new([-1, 0, -1], [0, 0, 0]).unwrap(), budget).unwrap();
    let rail = str_state("minecraft:rail", &[("shape", "south_east")]);
    let mod_track = str_state("create:track", &[("shape", "ascending_east")]);
    let reader = |at: [i32; 3]| -> Option<BlockState> {
        match at {
            [-1, 0, -1] => Some(rail.clone()),
            [0, 0, 0] => Some(mod_track.clone()),
            _ => Some(BlockState::air()),
        }
    };

    let clip = Clipboard::copy(&sel, [-1, 0, -1], budget, reader).unwrap();
    let opts = PasteOptions {
        include_air: false,
        only_into_air: false,
        transform: Transform {
            rotation: RotationY::Deg90,
            mirror: Mirror::X,
            offset: [1, 0, 1],
        },
        bounds: None,
    };

    let pasted = clip.paste([-1, 0, -1], opts, budget, reader).unwrap();
    assert!(!pasted.warnings.is_empty());
    assert!(pasted.warnings.iter().all(|w| w.at.is_some()));

    let moved = move_selection(&sel, [-1, 0, -1], [0, 0, -1], opts, budget, reader).unwrap();
    assert!(!moved.touched_pages.is_empty());
    assert!(
        moved
            .warnings
            .iter()
            .any(|w| w.property.as_deref() == Some("shape"))
    );

    let arrayed = linear_array(
        &clip,
        [-1, 0, -1],
        2,
        [4, 0, 0],
        opts,
        ArrayOverlapPolicy::Reject,
        budget,
        reader,
    )
    .unwrap();
    assert_eq!(arrayed.warnings.len(), 2);
}

#[test]
fn deterministic_10000_combinations_preserve_group_invariants() {
    let mut rng = Rng(0x2026_1223_a1b2_c3d4);
    let rotations = [
        RotationY::Deg0,
        RotationY::Deg90,
        RotationY::Deg180,
        RotationY::Deg270,
    ];
    let mirrors = [Mirror::None, Mirror::X, Mirror::Z];
    let samples = [
        str_state(
            "minecraft:rail",
            &[("shape", "south_east"), ("waterlogged", "true")],
        ),
        str_state("minecraft:powered_rail", &[("shape", "ascending_west")]),
        str_state(
            "minecraft:oak_stairs",
            &[
                ("facing", "north"),
                ("half", "top"),
                ("shape", "inner_left"),
            ],
        ),
        str_state(
            "minecraft:oak_door",
            &[("facing", "east"), ("hinge", "left"), ("half", "lower")],
        ),
        str_state("minecraft:chest", &[("facing", "south"), ("type", "right")]),
        str_state("minecraft:oak_sign", &[("rotation", "5")]),
        str_state("minecraft:jigsaw", &[("orientation", "west_up")]),
        str_state("minecraft:oak_log", &[("axis", "x")]),
        str_state(
            "minecraft:iron_bars",
            &[
                ("north", "true"),
                ("east", "false"),
                ("south", "true"),
                ("west", "false"),
            ],
        ),
        str_state(
            "mod:device",
            &[("horizontal_facing", "south"), ("horizontal_axis", "z")],
        ),
    ];

    for _ in 0..10_000 {
        let state = &samples[rng.pick(samples.len())];
        let rot = rotations[rng.pick(rotations.len())];
        let mirror = mirrors[rng.pick(mirrors.len())];

        let (fwd, w1) = transform_block_state(state, rot, mirror, [0; 3]);
        let (unrot, w2) = transform_block_state(&fwd, rot.inverse(), Mirror::None, [0; 3]);
        let (restored, w3) = transform_block_state(&unrot, RotationY::Deg0, mirror, [0; 3]);
        assert!(w1.is_empty() && w2.is_empty() && w3.is_empty());
        assert_eq!(restored, *state);
    }
}
