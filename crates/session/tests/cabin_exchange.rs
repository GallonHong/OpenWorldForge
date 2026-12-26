//! P1-24: real editor histories, not synthetic OWE1 or structure payloads.
use owf_formats::structure::{BedrockStructure, CellValue, StructureLimits};
use owf_session::{
    block_eligibility::{Material, default_material},
    build_strokes::{BuildMode, StrokeRequest},
    editing::{Action, Editor, Status},
};
use serde_json::json;
use std::{fs::OpenOptions, io::Write, path::Path};

type Point = [i32; 3];
const MIN: Point = [-2, 64, -2];
const SIZE: Point = [5, 4, 5];

fn project(platform: &str, origin: Point) -> Editor {
    let version = if platform == "java" {
        "1.20.1"
    } else {
        "1.20.0"
    };
    let intent = serde_json::from_value(json!({
      "displayName":format!("河湾小屋-{platform}"),"templateId":"blank_world",
      "platform":platform,"version":version,"origin":origin,"size":SIZE,"planeY":64,
      "surfaceBlock":null
    }))
    .unwrap();
    Editor::create_project(intent).unwrap().0
}
fn run(editor: &mut Editor, action: Action) -> Status {
    editor
        .run_interactive(editor.token(), action, None)
        .unwrap()
        .edit
        .unwrap()
}
fn place(
    editor: &mut Editor,
    revision: &mut u32,
    material: Material,
    axis: usize,
    samples: Vec<Point>,
    count: usize,
) {
    let stroke = Box::new(StrokeRequest {
        mode: BuildMode::Place,
        material: Some(material),
        revision: *revision,
        axis,
        samples,
    });
    let status = run(editor, Action::Build { stroke });
    *revision += 1;
    assert_eq!(
        (status.revision, status.pending, status.built),
        (*revision, 0, Some(count))
    );
}
fn build(platform: &str) -> Editor {
    let mut editor = project(platform, MIN);
    let mut revision = 0;
    let java = platform == "java";
    let material = |id: &str| default_material(platform, &format!("minecraft:{id}")).unwrap();
    let mut draw = |mat: Material, points: &[Point], count| {
        place(&mut editor, &mut revision, mat, 1, points.to_vec(), count)
    };
    let floor = material(if java { "oak_planks" } else { "planks" });
    let wall = material(if java { "stone_bricks" } else { "stonebrick" });
    // Snake the floor west/east. Each wall path ends at a real door or window gap.
    draw(
        floor,
        &[
            [-2, 64, -2],
            [2, 64, -2],
            [2, 64, -1],
            [-2, 64, -1],
            [-2, 64, 0],
            [2, 64, 0],
            [2, 64, 1],
            [-2, 64, 1],
            [-2, 64, 2],
            [2, 64, 2],
        ],
        25,
    );
    draw(
        wall.clone(),
        &[
            [-1, 65, -2],
            [-2, 65, -2],
            [-2, 65, 2],
            [2, 65, 2],
            [2, 65, -2],
            [1, 65, -2],
        ],
        15,
    );
    draw(
        wall.clone(),
        &[[-2, 66, 1], [-2, 66, 2], [2, 66, 2], [2, 66, 1]],
        7,
    );
    for x in [-2, 2] {
        draw(
            wall.clone(),
            &[[x, 66, -1], [x, 66, -2], [x / 2, 66, -2]],
            3,
        );
        draw(material("glass"), &[[x, 66, 0]], 1);
        let mut stair = material("oak_stairs");
        if java {
            stair
                .properties
                .insert("facing".into(), json!(if x < 0 { "east" } else { "west" }));
        } else {
            stair
                .properties
                .insert("weirdo_direction".into(), json!(if x < 0 { 0 } else { 1 }));
        }
        draw(stair, &[[x, 67, -2], [x, 67, 2]], 5);
    }
    assert_eq!(revision, 9);
    editor
}

// Independent coordinate oracle. Every absent floor-plan cell must be explicit air.
fn expected([x, y, z]: Point) -> &'static str {
    match (x, y, z) {
        (_, 0, _) => "minecraft:oak_planks",
        (2, 1 | 2, 0) => "minecraft:air",
        (0 | 4, 2, 2) => "minecraft:glass",
        (0 | 4, 1 | 2, _) | (_, 1 | 2, 0 | 4) => "minecraft:stone_bricks",
        (0, 3, _) => {
            "minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]"
        }
        (4, 3, _) => {
            "minecraft:oak_stairs[facing=west,half=bottom,shape=straight,waterlogged=false]"
        }
        _ => "minecraft:air",
    }
}
fn indices() -> impl Iterator<Item = Point> {
    (0..4).flat_map(|y| (0..5).flat_map(move |z| (0..5).map(move |x| [x, y, z])))
}
fn verified_java(editor: &mut Editor) -> Vec<String> {
    let plan = editor.project_java(editor.token(), None).unwrap();
    assert_eq!(plan.min, MIN);
    assert_eq!(plan.size, [5, 4, 5]);
    assert_eq!(plan.data_version, 3465);
    assert_eq!(plan.palette[0], "minecraft:air");
    assert_eq!(plan.cells.len(), 65);
    let mut result = vec![plan.palette[0].clone(); 100];
    for [k, id] in plan.cells {
        assert_ne!(id, 0);
        assert_eq!(result[k as usize], "minecraft:air");
        result[k as usize] = plan.palette[id as usize].clone();
    }
    for (i, local) in indices().enumerate() {
        assert_eq!(
            result[i],
            expected(local),
            "Java local {local:?}, index {i}"
        );
    }
    result
}
fn bedrock_cells(bytes: &[u8], origin: Point) -> Vec<String> {
    let structure = BedrockStructure::from_bytes(bytes, StructureLimits::default()).unwrap();
    assert_eq!(structure.origin(), origin);
    assert_eq!(structure.size(), SIZE);
    assert_eq!(structure.volume(), 100);
    let mut out = Vec::new();
    for local in indices() {
        let at = std::array::from_fn(|i| origin[i] + local[i]);
        let cell = structure.get_cell(at).unwrap();
        assert_eq!(cell.secondary, Some(CellValue::Unspecified));
        let CellValue::Palette(id) = cell.primary else {
            panic!("unspecified cell at {at:?}")
        };
        let state = structure.palette()[id].to_world_block_state().unwrap();
        let mat = Material::from_state("bedrock", &state);
        let props = serde_json::to_value(mat.properties).unwrap();
        let mapped = match mat.id.as_str() {
            "minecraft:air" | "minecraft:glass" => {
                assert_eq!(props, json!({}));
                mat.id
            }
            "minecraft:planks" => {
                assert_eq!(props, json!({"wood_type":"oak"}));
                "minecraft:oak_planks".into()
            }
            "minecraft:stonebrick" => {
                assert_eq!(props, json!({"stone_brick_type":"default"}));
                "minecraft:stone_bricks".into()
            }
            "minecraft:oak_stairs" => {
                let direction = if local[0] == 0 { 0 } else { 1 };
                assert_eq!(
                    props,
                    json!({"upside_down_bit":false,"weirdo_direction":direction}),
                    "stair at {at:?}"
                );
                let facing = if direction == 0 { "east" } else { "west" };
                format!(
                    "minecraft:oak_stairs[facing={facing},half=bottom,shape=straight,waterlogged=false]"
                )
            }
            other => panic!("unexpected material {other} at {at:?}"),
        };
        out.push(mapped);
    }
    out
}

fn place_again(bytes: Vec<u8>, expected_cells: &[String]) {
    let target = [14, 64, -18];
    let mut editor = project("bedrock", target);
    // Fill both door cells first. Explicit imported air must clear them, then undo restores both.
    let glass = default_material("bedrock", "minecraft:glass").unwrap();
    let mut rev = 0;
    place(
        &mut editor,
        &mut rev,
        glass,
        0,
        vec![[16, 65, -18], [16, 66, -18]],
        2,
    );
    let original = editor.project_bedrock(editor.token(), None).unwrap();
    let asset = editor
        .import_asset(editor.token(), "小屋.mcstructure".into(), bytes)
        .unwrap();
    assert_eq!(asset.size, SIZE);
    assert_eq!(asset.source_offset, MIN);
    assert_eq!(
        (asset.block_count, asset.air_count, asset.entity_count),
        (65, 35, 0)
    );
    let action = serde_json::from_value(json!({"action":"tool","tool":{
     "mode":"place","asset_id":asset.id,"asset_version":asset.version,"target":target,
     "anchor":[0,0,0],"orientation":{"rotation":0,"mirror":"none","include_air":true},
     "empty":false,"allow_partial":false
    }}))
    .unwrap();
    let preview = run(&mut editor, action);
    let stats = preview.placement.unwrap();
    assert_eq!((stats.added, stats.cleared, stats.conflicts), (65, 2, 0));
    assert_eq!(preview.pending, 67);
    run(&mut editor, Action::Commit);
    let placed = editor.project_bedrock(editor.token(), None).unwrap();
    assert_eq!(bedrock_cells(&placed, target), expected_cells);
    run(&mut editor, Action::Undo);
    assert_eq!(
        editor.project_bedrock(editor.token(), None).unwrap(),
        original
    );
}

#[test]
fn real_cabins_reopen_export_and_place_again() {
    let mut java = build("java");
    let mut bedrock = build("bedrock");
    let saved_java = java.export(java.token()).unwrap();
    let saved_bedrock = bedrock.export(bedrock.token()).unwrap();
    let before = verified_java(&mut java);
    let original = bedrock.project_bedrock(bedrock.token(), None).unwrap();
    assert_eq!(bedrock_cells(&original, MIN), before);
    let reopen = |bytes: Vec<u8>| {
        let (editor, view) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
        let status = view.edit.unwrap();
        assert_eq!(status.revision, 9);
        assert!(status.undo);
        editor
    };
    let mut java = reopen(saved_java.clone());
    let mut bedrock = reopen(saved_bedrock.clone());
    let after = verified_java(&mut java);
    assert_eq!(before, after);
    let bytes = bedrock.project_bedrock(bedrock.token(), None).unwrap();
    assert_eq!(bytes, original);
    assert_eq!(bedrock_cells(&bytes, MIN), after);
    place_again(bytes, &after);
    if std::env::var("OWF_CABIN_FIXTURES").as_deref() == Ok("1") {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target");
        for (name, bytes) in [
            ("cabin-java.owfedit", saved_java),
            ("cabin-bedrock.owfedit", saved_bedrock),
        ] {
            OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(root.join(name))
                .unwrap()
                .write_all(&bytes)
                .unwrap();
        }
    }
}
