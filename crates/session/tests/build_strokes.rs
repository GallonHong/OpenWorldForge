use owf_formats::structure::{BedrockStructure, CellValue, NbtValue, StructureLimits};
use owf_session::block_eligibility::{Material, default_material};
use owf_session::build_strokes::*;
use owf_world::{
    block::BlockState,
    tools::{Box3i, Mirror, RotationY, transform_block_state},
};
use serde_json::json;

fn material(platform: &str, id: &str) -> Material {
    default_material(platform, &format!("minecraft:{id}")).unwrap()
}

fn stroke() -> StrokeRequest {
    StrokeRequest {
        mode: BuildMode::Place,
        axis: 1,
        samples: vec![
            [-2, 64, 0],
            [-2, 64, 0],
            [2, 64, 0],
            [2, 64, 0],
            [-2, 64, 0],
        ],
        material: Some(material("java", "spruce_planks")),
        revision: 7,
    }
}

#[test]
fn repeated_fast_drag_crosses_negative_page_once_in_a_single_batch() {
    let request = stroke();
    let mut seen = Vec::new();
    let batch = plan_stroke(
        &request,
        7,
        |at| {
            seen.push(at);
            Ok(BlockState::air())
        },
        || false,
    )
    .unwrap();
    let expected: Vec<_> = (-2..=2).map(|x| [x, 64, 0]).collect();
    assert_eq!(seen, expected);
    assert_eq!(batch.iter().map(|i| i.at).collect::<Vec<_>>(), expected);
    assert_eq!(
        (batch.len(), batch.stats.scanned, batch.stats.emitted),
        (5, 5, 5)
    );
    assert_eq!(batch.touched_pages, [[-1, 4, 0], [0, 4, 0]]);
    assert!(
        batch
            .iter()
            .all(|i| i.state.id() == "minecraft:spruce_planks")
    );
    let mut single = request.clone();
    single.samples = vec![[i32::MAX, 64, i32::MIN]];
    assert_eq!(
        plan_stroke(&single, 7, |_| Ok(BlockState::air()), || false)
            .unwrap()
            .len(),
        1
    );
    let serialized = serde_json::to_value(&request).unwrap();
    assert_eq!(serialized["mode"], "place");
    assert_eq!(serialized["material"]["targetFormat"], "schem");
    assert_eq!(
        serde_json::from_value::<StrokeRequest>(serialized).unwrap(),
        request
    );
}

#[test]
fn projection_is_not_recomputed_and_diagonal_direction_is_canonical() {
    let mut req = stroke();
    req.samples = vec![[0, 64, 0], [2, 64, -1]];
    let batch = plan_stroke(&req, 7, |_| Ok(BlockState::air()), || false).unwrap();
    assert!(batch.iter().any(|i| i.at == [1, 64, -1]));
    req.samples.reverse();
    assert_eq!(
        plan_stroke(&req, 7, |_| Ok(BlockState::air()), || false).unwrap(),
        batch
    );
    req.samples.push([4, 65, 0]);
    let err = plan_stroke(
        &req,
        7,
        |_| panic!("plane must be checked before reading"),
        || false,
    )
    .unwrap_err();
    assert_eq!(err.at, Some([4, 65, 0]));
    req.axis = 0;
    req.samples = vec![[0, -17, 0], [0, -15, 0]];
    assert_eq!(
        plan_stroke(&req, 7, |_| Ok(BlockState::air()), || false)
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn protected_occupied_unknown_and_lost_focus_abort_all_changes() {
    let req = stroke();
    for reason in ["保护区", "未知格", "附加层", "方块实体"] {
        let err = plan_stroke(
            &req,
            7,
            |at| {
                if at[0] == 0 {
                    Err(reason)
                } else {
                    Ok(BlockState::air())
                }
            },
            || false,
        )
        .unwrap_err();
        assert_eq!((err.at, err.reason), (Some([0, 64, 0]), reason));
        assert_eq!(serde_json::to_value(err).unwrap()["at"], json!([0, 64, 0]));
    }
    let same = req.material.as_ref().unwrap().state().unwrap();
    let err = plan_stroke(
        &req,
        7,
        |at| {
            if at[0] == 0 {
                Ok(same.clone())
            } else {
                Ok(BlockState::air())
            }
        },
        || false,
    )
    .unwrap_err();
    assert_eq!(err.at, Some([0, 64, 0]));
    assert!(err.reason.contains("占用"));
    for lost_on_read in [0, 2, 5] {
        let reads = std::cell::Cell::new(0);
        let result = plan_stroke(
            &req,
            7,
            |_| {
                reads.set(reads.get() + 1);
                Ok(BlockState::air())
            },
            || reads.get() >= lost_on_read,
        );
        assert!(result.unwrap_err().reason.contains("取消"));
        assert_eq!(reads.get(), lost_on_read);
    }
    assert!(plan_stroke(&req, 8, |_| panic!(), || false).is_err());
}

#[test]
fn erase_skips_air_and_does_not_emit_empty_history() {
    let mut req = stroke();
    req.mode = BuildMode::Erase;
    req.material = None;
    let glass = material("java", "glass").state().unwrap();
    let batch = plan_stroke(
        &req,
        7,
        |at| {
            Ok(if at[0] == 0 {
                BlockState::air()
            } else {
                glass.clone()
            })
        },
        || false,
    )
    .unwrap();
    assert_eq!((batch.len(), batch.stats.unchanged), (4, 1));
    assert!(batch.iter().all(|i| i.state.is_air()));
    assert!(plan_stroke(&req, 7, |_| Ok(BlockState::air()), || false).is_err());
    req.material = Some(material("java", "glass"));
    assert!(plan_stroke(&req, 7, |_| panic!(), || false).is_err());
}

#[test]
fn reject_invalid_materials_and_over_budget_gestures_before_world_reads() {
    let mut req = stroke();
    let reject = |r: &StrokeRequest| assert!(plan_stroke(r, 7, |_| panic!(), || false).is_err());
    req.material = None;
    reject(&req);
    req.material = Some(material("java", "air"));
    reject(&req);
    req.material = Some(material("java", "chest"));
    reject(&req);
    req.material = Some(material("bedrock", "oak_stairs"));
    req.material
        .as_mut()
        .unwrap()
        .properties
        .insert("weirdo_direction".into(), json!("1"));
    reject(&req);
    req = stroke();
    req.axis = 3;
    reject(&req);
    req.axis = 1;
    req.samples.clear();
    reject(&req);
    req.samples = vec![[0, 0, 0]; 65_537];
    reject(&req);
    req.samples = vec![[i32::MIN, 0, 0], [i32::MAX, 0, 0]];
    reject(&req);
    req.samples = vec![[0, 0, 0], [256, 0, 256]];
    reject(&req);
}

#[test]
fn full_directional_states_survive_single_cell_planning() {
    let mut req = stroke();
    req.samples.truncate(1);
    let stairs = material("java", "oak_stairs").state().unwrap();
    let (rotated, warnings) =
        transform_block_state(&stairs, RotationY::Deg90, Mirror::None, [0; 3]);
    assert!(warnings.is_empty());
    let mut expected = Material::from_state("java", &rotated);
    assert_eq!(expected.properties["facing"], "east");
    expected
        .properties
        .insert("shape".into(), json!("outer_left"));
    let mut bedrock = material("bedrock", "oak_stairs");
    bedrock
        .properties
        .insert("weirdo_direction".into(), json!(1));
    bedrock
        .properties
        .insert("upside_down_bit".into(), json!(true));
    for m in [expected, bedrock] {
        req.material = Some(m.clone());
        let batch = plan_stroke(&req, 7, |_| Ok(BlockState::air()), || false).unwrap();
        assert_eq!(batch.intents[0].state, m.state().unwrap());
    }
}

// Match the shared 5×4×5 cabin geometry using native Bedrock states only.
fn cabin([x, y, z]: [i32; 3]) -> BlockState {
    let mut m = match (x, y, z) {
        (_, 0, _) => material("bedrock", "planks"),
        (2, 1 | 2, 0) => return BlockState::air(),
        (0 | 4, 2, 2) => material("bedrock", "glass_pane"),
        (_, 1 | 2, _) if x == 0 || x == 4 || z == 0 || z == 4 => material("bedrock", "stonebrick"),
        (0 | 4, 3, _) => material("bedrock", "oak_stairs"),
        _ => return BlockState::air(),
    };
    if y == 3 {
        m.properties
            .insert("weirdo_direction".into(), json!(if x == 0 { 0 } else { 1 }));
    }
    m.state().unwrap()
}

#[test]
fn native_cabin_reopens_exactly_in_both_structure_codec_and_editor_volume() {
    let bounds = Box3i::new([-18, 60, -3], [-14, 63, 1]).unwrap();
    let local = |[x, y, z]: [i32; 3]| [x + 18, y - 60, z + 3];
    let bytes = export_bedrock(bounds, |at| Ok(cabin(local(at))), || false).unwrap();
    let output = BedrockStructure::from_bytes(&bytes, StructureLimits::default()).unwrap();
    let volume = owf_formats::decode(&bytes).unwrap();
    assert_eq!(output.size(), [5, 4, 5]);
    assert_eq!(output.origin(), bounds.min());
    assert_eq!(output.layer_count(), 2);
    assert_eq!(output.palette().len(), 6);
    let (mut stairs, mut glass, mut air) = (0, 0, 0);
    for at in bounds.iter_canonical() {
        let expected = cabin(local(at));
        let cell = output.get_cell(at).unwrap();
        assert_eq!(cell.secondary, Some(CellValue::Unspecified));
        let CellValue::Palette(index) = cell.primary else {
            panic!("unexpected hole at {at:?}")
        };
        let entry = output.palette_entry(index).unwrap();
        assert_eq!(entry.to_world_block_state(), Some(expected.clone()));
        assert_eq!(
            volume.states[*volume.grid.get(at).unwrap() as usize],
            expected
        );
        let [x, y, z] = local(at);
        if y == 3 && matches!(x, 0 | 4) {
            stairs += 1;
            let fields = entry.states().unwrap();
            assert!(fields.contains(&("upside_down_bit".into(), NbtValue::Byte(0))));
            assert!(fields.contains(&(
                "weirdo_direction".into(),
                NbtValue::Int(if x == 0 { 0 } else { 1 })
            )));
        }
        if entry.name() == "minecraft:glass_pane" {
            glass += 1
        }
        if entry.is_plain_air() {
            air += 1
        }
        if x == 2 && z == 0 && matches!(y, 1 | 2) {
            assert!(entry.is_plain_air())
        }
    }
    assert_eq!((stairs, glass, air), (10, 2, 35));
    assert_eq!(volume.secondary, 0);
}

#[test]
fn export_checks_bounds_native_types_permissions_and_cancellation() {
    let bounds = Box3i::new([0; 3], [2, 1, 0]).unwrap();
    for reason in ["选区空洞", "未知格", "附加层", "实体"] {
        let err = export_bedrock(
            bounds,
            |at| {
                if at == [1, 1, 0] {
                    Err(reason)
                } else {
                    Ok(BlockState::air())
                }
            },
            || false,
        )
        .unwrap_err();
        assert_eq!((err.at, err.reason), (Some([1, 1, 0]), reason));
    }
    for state in [
        material("java", "oak_stairs").state().unwrap(),
        material("bedrock", "chest").state().unwrap(),
        BlockState::new("minecraft:stone").unwrap(),
    ] {
        assert_eq!(
            export_bedrock(bounds, |_| Ok(state.clone()), || false)
                .unwrap_err()
                .at,
            Some([0; 3])
        );
    }
    for max in [[64, 0, 0], [0, 384, 0], [0, 0, 64], [63, 244, 63]] {
        assert!(export_bedrock(Box3i::new([0; 3], max).unwrap(), |_| panic!(), || false).is_err());
    }
    let mut polls = 0;
    assert!(
        export_bedrock(
            bounds,
            |_| Ok(BlockState::air()),
            || {
                polls += 1;
                polls >= 4
            }
        )
        .is_err()
    );
    let bytes = export_bedrock(bounds, |_| Ok(BlockState::air()), || false).unwrap();
    let volume = owf_formats::decode(&bytes).unwrap();
    assert!(volume.pages.is_empty());
    assert_eq!((volume.min, volume.max), (bounds.min(), bounds.max()));
}
