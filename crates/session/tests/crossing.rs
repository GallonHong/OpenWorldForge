use owf_session::editing::{Action, Editor, road::Request};
use serde_json::{Value, json};

fn river(special: Option<([i32; 3], u8)>) -> (Editor, u64) {
    let header=serde_json::to_vec(&json!({"format":"schem","data_version":3465,"size":[13,13,33],"offset":[-6,60,-16],
 "entities":[],"palette":[{"id":"minecraft:air"},{"id":"minecraft:water"},{"id":"minecraft:stone_bricks"},{"id":"minecraft:chain"},{"id":"minecraft:structure_void"}]})).unwrap();
    let mut input = b"OWS1".to_vec();
    input.extend((header.len() as u32).to_le_bytes());
    input.extend(header);
    for y in 60..=72 {
        for z in -16_i32..=16 {
            for x in -6..=6 {
                let p = [x, y, z];
                let value = if let Some((q, v)) = special
                    && q == p
                {
                    v
                } else if y == 60 && z.abs() <= 8 {
                    1
                } else if y == 68 {
                    2
                } else if y == 71 && x == 3 && matches!(z, -1 | 1) {
                    3
                } else {
                    0
                };
                input.extend([value, 0]);
            }
        }
    }
    input.extend([31, 139, 8, 0]);
    let (e, v) = Editor::open(input, i32::MIN, i32::MAX).unwrap();
    (e, v.edit.unwrap().token)
}
fn spec() -> Value {
    json!({"center":[0,68,0],"half_span":8,"approaches":[8,8],"outer":[2,9,2],"opening":11,"rise":[0,0],"drift":[0,0],"mirrored":false,"build":false,
 "join":{"water_y":60,"mode":"transition","south":{"road_surface":"minecraft:gray_concrete","sidewalk":"minecraft:smooth_stone"}},
 "layers":{"master":{"road_surface":"minecraft:stone_bricks","sidewalk":"minecraft:polished_andesite","lamp":"minecraft:lantern","lane_marking":"none","parapet":"minecraft:iron_bars","curb":"minecraft:polished_diorite","roadbed":"minecraft:stone"}}})
}
fn request(op: Value) -> Request {
    serde_json::from_value(op).unwrap()
}
fn road(op: Value) -> Action {
    serde_json::from_value(json!({"action":"road","op":op})).unwrap()
}
#[test]
fn measured_water_and_dual_ends_are_read_only_until_confirmation() {
    let (mut e, t) = river(None);
    let copy = e.export(t).unwrap();
    let line = [[3, 71, -1], [3, 71, 1]];
    let p = serde_json::to_value(e.bridge_probe(t, &request(spec()), Some(line)).unwrap()).unwrap();
    assert_eq!(p["water_count"], 187);
    assert_eq!(p["clearance"], 7);
    assert_eq!(p["sockets"][0]["outward"], json!([0, 0, -1]));
    assert_eq!(p["repairs"][0][0], json!([3, 71, 0]));
    assert_eq!(e.export(t).unwrap(), copy);
    let s = e
        .run(t, Action::CableRepair { line })
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(s.pending, 1);
    let t = e.run(s.token, Action::Cancel).unwrap().edit.unwrap().token;
    assert_eq!(e.export(t).unwrap(), copy);
    let mut road_counts = Vec::new();
    let mut token = t;
    for mode in ["follow_north", "transition", "follow_south"] {
        let mut v = spec();
        v["join"]["mode"] = json!(mode);
        let s = e.run(token, road(v)).unwrap().edit.unwrap();
        assert!(e.bridge_probe(token, &request(spec()), None).is_err());
        road_counts.push(s.pending);
        token = e.run(s.token, Action::Cancel).unwrap().edit.unwrap().token;
    }
    assert_eq!(road_counts[0], 132);
    assert_eq!(road_counts[2], 383);
    assert!(road_counts[1] > 132 && road_counts[1] < 383);
    let s = e.run(token, road(spec())).unwrap().edit.unwrap();
    let saved = e.run(s.token, Action::Commit).unwrap().edit.unwrap();
    assert!(e.run(token, Action::Commit).is_err());
    assert!(e.bridge_probe(saved.token, &request(spec()), None).is_ok());
}
#[test]
fn dry_unknown_locked_or_ambiguous_span_is_atomic() {
    for special in [
        ([0, 60, 0], 0),
        ([0, 63, 0], 2),
        ([0, 60, 0], 4),
        ([0, 69, 0], 2),
    ] {
        let (mut e, t) = river(Some(special));
        let bytes = e.export(t).unwrap();
        assert!(e.bridge_probe(t, &request(spec()), None).is_err());
        assert!(e.run(t, road(spec())).is_err());
        assert_eq!(
            e.instance_conflict(),
            Some(if special.0[1] == 69 {
                [0, 68, 0]
            } else {
                special.0
            })
        );
        assert_eq!(e.export(t).unwrap(), bytes);
    }
    let (mut e, t) = river(None);
    for (k, v) in [
        ("approaches", json!([7, 8])),
        ("rise", json!([4, 0])),
        ("opening", json!(12)),
    ] {
        let mut op = spec();
        op[k] = v;
        assert!(e.run(t, road(op)).is_err());
    }
    let mut op = spec();
    let a = json!({"at":[0,68,-8],"outward":[0,0,1],"width":11});
    op["join"]["anchors"] = json!([a, a]);
    assert!(e.run(t, road(op)).is_err());
    assert_eq!(e.instance_conflict(), Some([0, 68, -8]));
    let guard = [-3, 68, 0];
    let t = e
        .run(
            t,
            Action::Protect {
                min: guard,
                max: guard,
            },
        )
        .unwrap()
        .edit
        .unwrap()
        .token;
    assert!(e.run(t, road(spec())).is_err());
    assert_eq!(e.instance_conflict(), Some(guard));
}
#[test]
fn sloped_landing_uses_sampled_height_but_never_fills_under_the_bridge() {
    let (mut e, t) = river(Some(([0, 69, 16], 2)));
    let mut op = spec();
    op["follow"] = json!(true);
    op["build"] = json!(true);
    let m = serde_json::to_value(e.bridge_probe(t, &request(op.clone()), None).unwrap()).unwrap();
    assert_eq!(m["landings"], json!([[0, 68, -16], [0, 69, 16]]));
    let s = e.run(t, road(op)).unwrap().edit.unwrap();
    let b = s.destination.unwrap();
    assert_eq!(b[0][1], 68);
    assert_eq!(b[1][1], 69);
}
