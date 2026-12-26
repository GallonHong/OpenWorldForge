use owf_session::{
    block_eligibility::default_material,
    editing::{Action, Editor, selection::Spec},
};
use serde_json::{Value, json};
fn project(platform: &str) -> Editor {
    let version = if platform == "java" {
        "1.20.1"
    } else {
        "1.20.0"
    };
    let intent = serde_json::from_value(
        json!({"displayName":"河湾小屋","templateId":"blank_world","platform":platform,
 "version":version,"origin":[-16,60,-16],"size":[32,16,32],"planeY":64,"surfaceBlock":null}),
    )
    .unwrap();
    Editor::create_project(intent).unwrap().0
}
fn action(data: Value) -> Action {
    serde_json::from_value(data).unwrap()
}
fn drag(platform: &str, revision: u32) -> Action {
    let material = default_material(platform, "minecraft:glass").unwrap();
    action(
        json!({"action":"build","stroke":{"mode":"place","axis":1,"samples":[[-2,64,0],[2,64,0],[2,64,0],[-2,64,0]],"material":material,"revision":revision}}),
    )
}
fn run(editor: &mut Editor, action: Action) -> owf_session::voxels::Preview {
    editor
        .run_interactive(editor.token(), action, None)
        .unwrap()
}
#[test]
fn five_cells_cross_pages_and_replay_in_one_revision() {
    let mut e = project("java");
    let before = e.token();
    let view = run(&mut e, drag("java", 0)).edit.unwrap();
    assert_eq!((view.revision, view.pending, view.built), (1, 0, Some(5)));
    assert!(e.project_java(before, None).is_err());
    let plan = e.project_java(e.token(), None).unwrap();
    assert_eq!(plan.cells.len(), 5);
    assert_eq!(plan.palette, ["minecraft:air", "minecraft:glass"]);
    assert_eq!(plan.min, [-16, 60, -16]);
    let before = e.export(e.token()).unwrap();
    assert!(e.run(e.token(), drag("java", 1)).is_err());
    assert!(e.run(e.token(), drag("java", 0)).is_err());
    assert_eq!(e.export(e.token()).unwrap(), before);
    let mut e = Editor::open(before, i32::MIN, i32::MAX).unwrap().0;
    run(&mut e, Action::Undo);
    assert!(e.project_java(e.token(), None).unwrap().cells.is_empty());
    run(&mut e, Action::Redo);
    assert_eq!(e.project_java(e.token(), None).unwrap().cells, plan.cells);
}
#[test]
fn locked_middle_stale_material_wrong_platform_and_hidden_y_fail_atomically() {
    let mut e = project("java");
    run(
        &mut e,
        Action::Protect {
            min: [0, 64, 0],
            max: [0, 64, 0],
        },
    );
    let before = e.export(e.token()).unwrap();
    assert!(e.run(e.token(), drag("java", 1)).is_err());
    assert_eq!(e.instance_conflict(), Some([0, 64, 0]));
    assert!(e.run(e.token(), drag("bedrock", 1)).is_err());
    assert_eq!(before, e.export(e.token()).unwrap());
    run(&mut e, Action::Unlock);
    run(&mut e, Action::Slice { low: 60, high: 63 });
    assert!(e.run(e.token(), drag("java", 2)).is_err());
    assert_eq!(e.instance_conflict(), Some([-2, 64, 0]));
}
#[test]
fn rectangular_crop_keeps_offset_air_and_hole_is_rejected() {
    let mut e = project("java");
    run(&mut e, drag("java", 0));
    let mut recipe = json!({"activeBoxId":1,"ops":[{"id":1,"mode":"replace","min":[-3,64,0],"max":[3,65,0],"nonAirOnly":false}]});
    let s: Spec = serde_json::from_value(recipe.clone()).unwrap();
    let plan = e.project_java(e.token(), Some(&s)).unwrap();
    assert_eq!(plan.min, [-3, 64, 0]);
    assert_eq!(plan.size, [7, 2, 1]);
    assert_eq!(plan.cells.len(), 5);
    recipe["ops"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":2,"mode":"subtract","min":[0,64,0],"max":[0,64,0],"nonAirOnly":false}));
    let s: Spec = serde_json::from_value(recipe).unwrap();
    assert!(
        e.project_java(e.token(), Some(&s))
            .err()
            .unwrap()
            .contains("[0, 64, 0]")
    );
    assert!(e.project_bedrock(e.token(), None).is_err());
}
#[test]
fn native_orientation_and_bedrock_export_keep_project_history_intact() {
    for platform in ["java", "bedrock"] {
        let mut e = project(platform);
        let original = default_material(platform, "minecraft:oak_stairs").unwrap();
        let mut m = original.clone();
        for turn in 0..4 {
            m = e.rotate_build_material(e.token(), &m).unwrap();
            if turn == 0 {
                assert_ne!(m, original)
            }
        }
        assert_eq!(m, original);
        if platform == "bedrock" {
            run(&mut e, drag(platform, 0));
            let before = e.export(e.token()).unwrap();
            assert!(!e.project_bedrock(e.token(), None).unwrap().is_empty());
            assert_eq!(e.export(e.token()).unwrap(), before);
            assert!(e.project_java(e.token(), None).is_err());
        }
    }
}
