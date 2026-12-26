use owf_formats::Volume;
use owf_session::project_origin::*;
use owf_world::{block::PropertyValue, grid::SparseGrid};
use serde_json::{Value, json};

fn blank() -> ProjectCreateIntent {
    serde_json::from_value(json!({
        "displayName":"河湾小屋","templateId":"blank_world","platform":"java","version":"1.20.1",
        "origin":[-16,60,-16],"size":[32,16,32],"planeY":64,"surfaceBlock":null
    }))
    .unwrap()
}

fn flat() -> ProjectCreateIntent {
    ProjectCreateIntent {
        template_id: "superflat".into(),
        surface_block: Some("minecraft:grass_block".into()),
        ..blank()
    }
}

#[test]
fn empty_box_is_known_without_voxel_or_page_allocation() {
    let intent = blank();
    assert_eq!(
        serde_json::to_value(validate(&intent).unwrap()).unwrap(),
        json!({
            "writableBounds":{"min":[-16,60,-16],"max":[15,75,15]},
            "estimatedCells":16384,"estimatedPages":8,"surfaceCells":0,"surfacePages":0
        })
    );
    let bytes = encode_source(&intent).unwrap();
    assert!(is_source(&bytes));
    assert!(bytes.starts_with(b"OWP1"));
    let restored = decode_source(&bytes).unwrap();
    assert_eq!(restored, intent);
    let world = build_volume(&restored, || false).unwrap();
    assert_eq!(world.source, JAVA_SOURCE);
    assert_eq!(world.grid, SparseGrid::new());
    assert_eq!(world.counts, [0]);
    assert!(world.pages.is_empty() && world.known_pages.is_empty());
    assert!(contains(&world, [-16, 60, -16]) && contains(&world, [15, 75, 15]));
    for outside in [
        [-17, 64, 0],
        [16, 64, 0],
        [0, 59, 0],
        [0, 76, 0],
        [0, 64, -17],
        [0, 64, 16],
    ] {
        assert!(!contains(&world, outside));
    }
    let mut imported = Volume::new("bedrock");
    imported.min = world.min;
    imported.max = world.max;
    assert!(!is_project(&imported) && !contains(&imported, [0, 64, 0]));
}

#[test]
fn flat_surface_ends_below_the_plane_and_round_trips_typed_properties() {
    for (platform, version, source, block, key, value) in [
        (
            "java",
            "1.20.1",
            JAVA_SOURCE,
            "minecraft:grass_block",
            "snowy",
            "false",
        ),
        (
            "bedrock",
            "1.20.0",
            BEDROCK_SOURCE,
            "minecraft:stone",
            "stone_type",
            "stone",
        ),
    ] {
        let intent = ProjectCreateIntent {
            platform: platform.into(),
            version: version.into(),
            surface_block: Some(block.into()),
            surface_thickness: Some(2),
            ..flat()
        };
        let estimate = validate(&intent).unwrap();
        assert_eq!((estimate.surface_cells, estimate.surface_pages), (2048, 4));
        let bytes = encode_source(&intent).unwrap();
        assert!(bytes.len() < 1024);
        let reopened = decode_source(&bytes).unwrap();
        assert_eq!(reopened, intent);
        assert_eq!(encode_source(&reopened).unwrap(), bytes);
        let world = build_volume(&reopened, || false).unwrap();
        assert_eq!(world.source, source);
        assert_eq!((world.min, world.max), ([-16, 60, -16], [15, 75, 15]));
        assert_eq!(world.pages.len(), 4);
        assert_eq!(world.counts, [0, 2048]);
        assert_eq!(world.states[1].id(), block);
        assert_eq!(
            world.states[1].property(key),
            Some(&PropertyValue::String(value.into()))
        );
        for p in [[-16, 62, -16], [0, 63, 0], [15, 63, 15]] {
            assert_eq!(world.grid.get(p), Some(&1))
        }
        assert_eq!(world.grid.get([0, 64, 0]), None);
        assert_eq!(world.grid.get([0, 61, 0]), None);
        assert!(contains(&world, [0, 64, 0]));
    }
}

#[test]
fn workbench_supports_empty_and_platform_specific_foundations() {
    for (platform, version, ids) in [
        (
            "java",
            "1.20.1",
            [
                "grass_block",
                "stone_bricks",
                "cobblestone",
                "stone",
                "glass",
                "dirt",
            ],
        ),
        (
            "bedrock",
            "1.20.0",
            [
                "grass",
                "stonebrick",
                "cobblestone",
                "stone",
                "glass",
                "dirt",
            ],
        ),
    ] {
        let mut intent = ProjectCreateIntent {
            template_id: "building_workbench".into(),
            platform: platform.into(),
            version: version.into(),
            ..blank()
        };
        assert_eq!(validate(&intent).unwrap().surface_cells, 0);
        for id in ids {
            intent.surface_block = Some(format!("minecraft:{id}"));
            let world = build_volume(&intent, || false).unwrap();
            assert_eq!(world.counts, [0, 1024]);
            assert_eq!(world.grid.get([0, 63, 0]), Some(&1));
        }
    }
}

#[test]
fn empty_budget_is_independent_of_initial_fill_and_cancellation_is_atomic() {
    let mut intent = ProjectCreateIntent {
        origin: [0, 0, 0],
        size: [512, 16, 512],
        plane_y: 12,
        ..blank()
    };
    let info = validate(&intent).unwrap();
    assert_eq!(
        (info.estimated_cells, info.estimated_pages),
        (4194304, 1024)
    );
    assert_eq!(
        build_volume(&intent, || false).unwrap().grid,
        SparseGrid::new()
    );
    intent.size[1] = 17;
    assert!(validate(&intent).unwrap_err().contains("4,194,304"));
    intent.size[1] = 16;
    intent.template_id = "superflat".into();
    intent.surface_block = Some("minecraft:stone".into());
    assert!(validate(&intent).unwrap_err().contains("640"));
    intent.surface_thickness = Some(9);
    assert!(validate(&intent).unwrap_err().contains("2,097,152"));
    intent.size = [128, 16, 128];
    intent.surface_block = Some("minecraft:oak_stairs".into());
    assert!(validate(&intent).unwrap_err().contains("12,000"));
    assert!(build_volume(&blank(), || true).is_err());
    let mut polls = 0;
    let aborted = build_volume(&flat(), || {
        polls += 1;
        polls >= 3
    });
    assert!(matches!(aborted, Err("已取消新建工程")));
    assert_eq!(polls, 3);
    assert_eq!(build_volume(&flat(), || false).unwrap().counts, [0, 1024]);
}

#[test]
fn exact_i32_extremes_mesh_successfully_and_overflow_is_rejected() {
    for base in [i32::MIN, i32::MAX - 1] {
        let intent = ProjectCreateIntent {
            origin: [base; 3],
            size: [2; 3],
            plane_y: base + 1,
            ..flat()
        };
        let world = build_volume(&intent, || false).unwrap();
        assert_eq!(world.max, [base + 1; 3]);
        assert_eq!(world.counts, [0, 4]);
        assert_eq!(world.grid.get([base + 1, base, base + 1]), Some(&1));
        let page = *world.pages.first().unwrap();
        assert_eq!(
            owf_geometry::mesh_page(&world.grid, page, 100)
                .unwrap()
                .len(),
            6
        );
    }
    for axis in 0..3 {
        let mut intent = blank();
        intent.origin[axis] = i32::MAX;
        assert!(validate(&intent).unwrap_err().contains("max."));
        for invalid in [i32::MIN, -1, 0, 513, i32::MAX] {
            let mut intent = blank();
            intent.size[axis] = invalid;
            assert!(validate(&intent).is_err());
        }
    }
    let intent = ProjectCreateIntent {
        origin: [0, i32::MIN, 0],
        plane_y: i32::MIN,
        ..flat()
    };
    assert!(validate(&intent).is_err());
    let intent = ProjectCreateIntent {
        origin: [-17, -17, -17],
        size: [2; 3],
        plane_y: -16,
        ..flat()
    };
    let estimate = validate(&intent).unwrap();
    assert_eq!((estimate.estimated_pages, estimate.surface_pages), (8, 4));
}

#[test]
fn reject_invalid_inputs_before_allocation() {
    for name in [
        "",
        " ",
        " 小屋",
        "小屋 ",
        "小屋.",
        "../工程",
        "C:工程",
        "A\\B",
        "x\0y",
        "aux.txt",
        "COM9",
        "LPT¹",
        "CONOUT$",
        "nul .json",
    ] {
        assert!(
            validate(&ProjectCreateIntent {
                display_name: name.into(),
                ..blank()
            })
            .is_err(),
            "{name:?}"
        );
    }
    assert!(
        validate(&ProjectCreateIntent {
            display_name: "屋".repeat(64),
            ..blank()
        })
        .is_ok()
    );
    assert!(
        validate(&ProjectCreateIntent {
            display_name: "屋".repeat(65),
            ..blank()
        })
        .is_err()
    );
    for (key, value) in [
        ("version", json!("1.20")),
        ("platform", json!("bedrock")),
        ("platform", json!("unknown")),
        ("templateId", json!("future")),
        ("surfaceBlock", Value::Null),
        ("templateId", json!("blank_world")),
        ("planeY", json!(76)),
        ("planeY", json!(59)),
        ("planeY", json!(60)),
        ("surfaceThickness", json!(0)),
        ("surfaceThickness", json!(5)),
        ("surfaceThickness", json!(-1)),
        ("surfaceBlock", json!("grass_block")),
        ("surfaceBlock", json!("minecraft:chest")),
        ("surfaceBlock", json!("minecraft:air")),
        ("surfaceBlock", json!("minecraft:tnt")),
        ("surfaceBlock", json!("mod:stone")),
        ("surfaceBlock", json!("minecraft:planks")),
    ] {
        let mut input = serde_json::to_value(flat()).unwrap();
        input[key] = value;
        let intent: ProjectCreateIntent = serde_json::from_value(input).unwrap();
        assert!(
            encode_source(&intent).is_err() && build_volume(&intent, || false).is_err(),
            "{intent:?}"
        );
    }
}

#[test]
fn source_codec_rejects_legacy_bytes_corruption_and_substituted_defaults() {
    for bytes in [b"OWE1".as_slice(), b"OWP2", b"OWP1{", b"\0", b""] {
        assert!(decode_source(bytes).is_err());
    }
    let mut bytes = encode_source(&flat()).unwrap();
    let mut meta: Value = serde_json::from_slice(&bytes[4..]).unwrap();
    meta["surface"]["properties"]["snowy"] = json!("true");
    bytes.truncate(4);
    serde_json::to_writer(&mut bytes, &meta).unwrap();
    assert!(decode_source(&bytes).is_err());
    let mut bytes = encode_source(&blank()).unwrap();
    bytes.resize(16385, b' ');
    assert!(decode_source(&bytes).is_err());
    let mut input = serde_json::to_value(blank()).unwrap();
    input["path"] = json!("C:/outside");
    assert!(serde_json::from_value::<ProjectCreateIntent>(input).is_err());
}

fn paint(at: [i32; 3], id: &str) -> owf_session::editing::Action {
    serde_json::from_value(
        json!({"action":"preview","stroke":{"min":at,"max":at,"brush":{"id":id}}}),
    )
    .unwrap()
}
#[test]
fn explicit_bounds_survive_empty_save_last_delete_and_history() {
    use owf_session::editing::{Action, Editor};
    for bedrock in [false, true] {
        let mut intent = blank();
        if bedrock {
            intent.platform = "bedrock".into();
            intent.version = "1.20.0".into();
        }
        let (e, view) = Editor::create_project(intent.clone()).unwrap();
        let status = view.edit.unwrap();
        assert!(status.dirty && !status.undo);
        assert_eq!(status.project.as_ref(), Some(&intent));
        let saved = e.export(e.token()).unwrap();
        assert_eq!(&saved[..4], b"OWE1");
        assert_eq!(&saved[8..12], b"OWP1");
        assert!(saved.len() < 2048);
        let (mut e, v) = Editor::open(saved.clone(), i32::MIN, i32::MAX).unwrap();
        assert!(!v.edit.unwrap().dirty);
        assert_eq!(e.project(), Some(&intent));
        let at = [15, 75, 15];
        for outside in [[16, 75, 15], [-17, 60, 0], [0, 76, 0], [0, 64, -17]] {
            assert!(e.run(e.token(), paint(outside, "minecraft:glass")).is_err());
            assert!(
                e.run(
                    e.token(),
                    Action::Protect {
                        min: outside,
                        max: outside
                    }
                )
                .is_err()
            );
            assert_eq!(e.export(e.token()).unwrap(), saved);
        }
        for id in ["minecraft:glass", "minecraft:air"] {
            let preview = e.run(e.token(), paint(at, id)).unwrap();
            assert_eq!(preview.edit.unwrap().pending, 1);
            e.run(e.token(), Action::Commit).unwrap();
            assert_eq!(e.sample_material(e.token(), at).unwrap().id, id);
        }
        let after = e.export(e.token()).unwrap();
        let (mut e, v) = Editor::open(after, 0, 127).unwrap();
        let p = serde_json::to_value(v).unwrap();
        assert_eq!(p["pages"], json!([]));
        assert_eq!(p["min"], json!([-16, 60, -16]));
        assert_eq!(p["max"], json!([15, 75, 15]));
        e.run(e.token(), Action::Undo).unwrap();
        assert_eq!(
            e.sample_material(e.token(), at).unwrap().id,
            "minecraft:glass"
        );
        e.run(e.token(), Action::Redo).unwrap();
        e.run(e.token(), paint([-16, 60, -16], "minecraft:gold_block"))
            .unwrap();
        e.run(e.token(), Action::Commit).unwrap();
        assert_eq!(
            e.sample_material(e.token(), [-16, 60, -16]).unwrap().id,
            "minecraft:gold_block"
        );
    }
}
#[test]
fn a_bad_template_never_replaces_a_valid_editor_and_workplane_is_not_a_block() {
    use owf_session::editing::Editor;
    let (e, _) = Editor::create_project(flat()).unwrap();
    let original = e.export(e.token()).unwrap();
    assert_eq!(
        e.sample_material(e.token(), [-2, 63, -2]).unwrap().id,
        "minecraft:grass_block"
    );
    assert_eq!(
        e.sample_material(e.token(), [-2, 64, -2]).unwrap().id,
        "minecraft:air"
    );
    let mut invalid = flat();
    invalid.plane_y = 60;
    assert!(Editor::create_project(invalid).is_err());
    assert_eq!(original, e.export(e.token()).unwrap());
    let (old, _) = Editor::open(vec![0], 0, 127).unwrap();
    assert!(
        Editor::open(old.export(old.token()).unwrap(), 0, 127)
            .unwrap()
            .0
            .project()
            .is_none()
    );
}
