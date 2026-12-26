//! Local two-edition readback. The companion Vitest sends the *real* OWS1
//! transfers from the city blueprint crop and a lossy negative control on stdin.
//! No region, LevelDB or user-project writer is involved.
use owf_formats::structure::{BedrockStructure, CellValue};
use owf_session::editing::{Action, AssetMeta, Editor, Status};
use serde_json::{Value, json};
use std::io::{Read, stdin};

type Point = [i32; 3];

fn run(e: &mut Editor, action: Action) -> Status {
    e.run_interactive(e.token(), action, None)
        .unwrap()
        .edit
        .unwrap()
}
fn placement(a: &AssetMeta, target: Point, allow_partial: bool) -> Action {
    serde_json::from_value(json!({"action":"tool","tool":{
        "mode":"place","asset_id":a.id,"asset_version":a.version,"target":target,
        "anchor":[0,0,0],"orientation":{"rotation":0,"mirror":"none","include_air":true},
        "empty":false,"allow_partial":allow_partial
    }}))
    .unwrap()
}
fn glass(min: [i32; 3], max: [i32; 3]) -> Action {
    serde_json::from_value(json!({"action":"preview","stroke":{
        "min":min,"max":max,"brush":{"id":"minecraft:glass","properties":{}}
    }}))
    .unwrap()
}
fn snapshot(e: &Editor, revision: u32, min: Point, size: Point) -> Vec<Value> {
    let max: [i32; 3] = std::array::from_fn(|i| min[i] + size[i] - 1);
    let spec = serde_json::from_value(json!({"activeBoxId":1,"ops":[
        {"id":1,"mode":"replace","min":min,"max":max,"nonAirOnly":false}
    ]}))
    .unwrap();
    let view = e.extract_building(e.token(), revision, &spec).unwrap();
    assert_eq!((view.min, view.size), (min, size));
    assert!(view.holes.is_empty() && view.entities.is_empty());
    let palette: Vec<_> = view
        .palette
        .iter()
        .map(|s| serde_json::to_value(s).unwrap())
        .collect();
    view.cells
        .into_iter()
        .enumerate()
        .map(|(i, (s, p))| {
            assert_eq!(i, s);
            palette[p].clone()
        })
        .collect()
}

fn project(platform: &str, min: Point, size: Point) -> Editor {
    let version = if platform == "java" {
        "1.20.1"
    } else {
        "1.20.0"
    };
    let intent=serde_json::from_value(json!({"displayName":"City","templateId":"blank_world",
            "platform":platform,"version":version,"origin":min,"size":size,"planeY":64,"surfaceBlock":null})).unwrap();
    Editor::create_project(intent).unwrap().0
}

#[test]
#[ignore = "run with packages/client/src/plan-delivery.test.ts and OWF_PLAN_PREVIEW_EXE"]
fn street_across_pages() {
    let mut data = Vec::new();
    stdin()
        .take(4 * 1024 * 1024)
        .read_to_end(&mut data)
        .unwrap();
    let (bridge, street, lossy): (bool, Vec<u8>, Vec<u8>) = serde_json::from_slice(&data).unwrap();
    let (min, size, road, far) = if bridge {
        (
            [-27, 58, -7],
            [64, 12, 48],
            [[-1, 65, 0], [0, 65, 0]],
            [33, 64, 30],
        )
    } else {
        (
            [11, 62, -12],
            [48, 12, 48],
            [[15, 67, -6], [16, 67, -6]],
            [55, 64, 30],
        )
    };
    let slot = |[x, y, z]: Point| {
        ((x - min[0]) + size[0] * ((z - min[2]) + size[2] * (y - min[1]))) as usize
    };
    let place = |a: &AssetMeta| placement(a, min, false);
    for platform in ["java", "bedrock"] {
        let mut e = project(platform, min, size);
        if platform == "bedrock" {
            let bad = e
                .import_asset(e.token(), "bad.schem".into(), lossy.clone())
                .unwrap();
            let prior = e.export(e.token()).unwrap();
            assert!(e.run(e.token(), place(&bad)).is_err());
            assert_eq!(e.export(e.token()).unwrap(), prior);
        }
        run(&mut e, glass(far, far));
        run(&mut e, Action::Commit);
        let a = e
            .import_asset(e.token(), "street.schem".into(), street.clone())
            .unwrap();
        assert_eq!(a.source_offset, min);
        let placed = run(&mut e, place(&a)).placement.unwrap();
        assert_eq!(
            (placed.added, placed.skipped, placed.conflicts),
            (a.block_count, a.air_count, 0)
        );
        assert!(placed.issues.is_empty());
        let revision = run(&mut e, Action::Commit).revision;
        let before = snapshot(&e, revision, min, size);
        assert_eq!(before[slot(far)]["id"], "minecraft:glass");
        if bridge {
            let water: Vec<_> = before
                .iter()
                .filter(|b| b["id"] == "minecraft:water")
                .collect();
            assert_eq!(water.len(), 283);
            if platform == "java" {
                assert!(water.iter().all(|b| b["properties"]["level"] == "0"));
            } else {
                assert!(water.iter().all(|b| b["properties"]["liquid_depth"] == 0));
            }
            for x in [-1, 0] {
                assert_eq!(before[slot([x, 62, 0])]["id"], "minecraft:water");
                for y in [63, 64] {
                    assert_eq!(before[slot([x, y, 0])]["id"], "minecraft:air");
                }
            }
            for x in [-22, 22] {
                assert_ne!(before[slot([x, 62, 0])]["id"], "minecraft:air");
            }
        }
        assert_eq!(before.len(), (size.iter().product::<i32>()) as usize);
        run(
            &mut e,
            Action::Protect {
                min: road[1],
                max: road[1],
            },
        );
        let protected = e.export(e.token()).unwrap();
        assert!(e.run(e.token(), glass(road[0], road[1])).is_err());
        assert_eq!(e.export(e.token()).unwrap(), protected);
        run(&mut e, Action::Unlock);
        run(&mut e, glass(road[0], road[1]));
        let revision = run(&mut e, Action::Commit).revision;
        let after = snapshot(&e, revision, min, size);
        let edits: Vec<_> = before
            .iter()
            .zip(&after)
            .enumerate()
            .filter_map(|(i, (a, b))| (a != b).then_some(i))
            .collect();
        assert_eq!(edits, road.map(slot));
        for at in road {
            assert_eq!(after[slot(at)]["id"], "minecraft:glass");
        }
        let mut reopened = Editor::open(e.export(e.token()).unwrap(), i32::MIN, i32::MAX)
            .unwrap()
            .0;
        assert!(reopened.list_assets().is_empty());
        let undone = run(&mut reopened, Action::Undo).revision;
        assert_eq!(snapshot(&reopened, undone, min, size), before);
        let redone = run(&mut reopened, Action::Redo).revision;
        assert_eq!(snapshot(&reopened, redone, min, size), after);
        if platform == "java" {
            let plan = reopened.project_java(reopened.token(), None).unwrap();
            println!("P148 {}", serde_json::to_string(&plan).unwrap());
        } else {
            let output = reopened.project_bedrock(reopened.token(), None).unwrap();
            let copy = BedrockStructure::from_bytes(&output, Default::default()).unwrap();
            assert_eq!(copy.origin(), min);
            assert_eq!(copy.volume(), after.len());
            for i in 0..copy.volume() {
                let at = copy.index_to_world(i).unwrap();
                let cell = copy.get_cell(at).unwrap();
                let CellValue::Palette(index) = cell.primary else {
                    panic!("unspecified cell")
                };
                let actual = copy.palette()[index].to_world_block_state().unwrap();
                let native =
                    owf_session::block_eligibility::Material::from_state(platform, &actual);
                let expected = &after[slot(at)];
                assert_eq!(expected["id"], native.id);
                assert_eq!(expected["properties"], json!(native.properties));
                assert!(matches!(
                    cell.secondary,
                    None | Some(CellValue::Unspecified)
                ));
            }
            println!("P148_BE {}", copy.volume());
            let mut java = project("java", min, size);
            let asset = java
                .import_asset(java.token(), "native.mcstructure".into(), output)
                .unwrap();
            // Deliberately inspect the reverse direction. A forward transfer does not
            // prove the inverse is unambiguous. The partial preview is never applied.
            let unchanged = java.export(java.token()).unwrap();
            assert!(java.run(java.token(), place(&asset)).is_err());
            assert_eq!(java.export(java.token()).unwrap(), unchanged);
            let preview = run(&mut java, placement(&asset, min, true))
                .placement
                .unwrap();
            assert!(!preview.issues.is_empty());
            println!(
                "REVERSE {}",
                serde_json::to_string(&preview.issues).unwrap()
            );
            run(&mut java, Action::Cancel);
            assert_eq!(java.export(java.token()).unwrap(), unchanged);
        }
    }
}
