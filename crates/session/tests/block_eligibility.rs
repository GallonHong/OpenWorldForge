use owf_session::block_eligibility::{
    Material, bedrock_entry, catalog, catalog_stats, default_material, evaluate, evaluate_legacy,
    evaluate_source,
};
use owf_world::block::BlockState;
use serde_json::{Value, json};

fn material(platform: &str, id: &str) -> Material {
    default_material(platform, &format!("minecraft:{id}")).unwrap()
}

fn denied(m: &Material) {
    let v = evaluate(m);
    assert!(
        v.browse && !v.sample && !v.place && !v.export && v.reason.is_some(),
        "{m:?} => {v:?}"
    );
    assert!(bedrock_entry(m).is_none());
}

#[test]
fn distinct_cards_and_actual_state_counts() {
    for (platform, ids, states) in [("java", 1003, 24135), ("bedrock", 696, 8169)] {
        let list = catalog(platform);
        let stats = catalog_stats(platform);
        println!("{platform}: {stats:?}");
        assert_eq!((stats.ids, stats.states), (ids, states));
        assert_eq!(list.len(), ids);
        assert!(list.windows(2).all(|s| s[0].id < s[1].id));
        assert_eq!(
            list.iter()
                .filter(|m| m.id == "minecraft:oak_stairs")
                .count(),
            1
        );
        assert_eq!(
            stats.placeable_ids,
            list.iter().filter(|m| evaluate(m).place).count()
        );
        assert_eq!(
            stats.exportable_ids,
            list.iter().filter(|m| evaluate(m).export).count()
        );
        assert!((1..ids).contains(&stats.placeable_ids));
        assert!(
            list.iter()
                .all(|m| m.id.starts_with("minecraft:") && evaluate(m).browse)
        );
    }
    assert!(catalog("other").is_empty());
    assert!(default_material("java", "oak_stairs").is_none());
}

#[test]
fn exact_bedrock_rows_round_trip_without_java_projection() {
    let raw: Value = serde_json::from_str(include_str!("../src/editing/bridge_data.json")).unwrap();
    let rows = raw["bedrockPalette"].as_array().unwrap();
    assert_eq!(rows.len(), 8169);
    for pair in rows {
        let mut m = material("bedrock", pair[0].as_str().unwrap());
        let expected = evaluate(&m);
        m.properties = serde_json::from_value(pair[1].clone()).unwrap();
        assert_eq!(evaluate(&m), expected, "{m:?}");
        if expected.export {
            let e = bedrock_entry(&m).unwrap();
            assert_eq!(
                e.version().unwrap() as i64,
                raw["bedrockVersion"].as_i64().unwrap()
            );
            assert_eq!(e.to_world_block_state().unwrap(), m.state().unwrap());
        } else {
            assert!(bedrock_entry(&m).is_none());
        }
    }
}

#[test]
fn common_building_families_and_alias_variants() {
    for platform in ["java", "bedrock"] {
        for id in [
            "air",
            "glass",
            "gold_block",
            "deepslate_bricks",
            "blue_wool",
            "oak_stairs",
            "spruce_stairs",
            "cherry_planks",
            "bamboo_planks",
            "mangrove_planks",
            "warped_planks",
            "crimson_planks",
        ] {
            let m = material(platform, id);
            let v = evaluate(&m);
            assert!(
                v.sample && v.place && v.export && v.reason.is_none(),
                "{m:?}"
            );
        }
    }
    for wood in ["oak", "spruce", "birch", "jungle", "dark_oak", "acacia"] {
        assert!(evaluate(&material("java", &format!("{wood}_planks"))).place);
        let mut m = material("bedrock", "planks");
        m.properties.insert("wood_type".into(), json!(wood));
        assert!(evaluate(&m).export);
    }
    for color in [
        "white",
        "orange",
        "magenta",
        "light_blue",
        "yellow",
        "lime",
        "pink",
        "gray",
        "light_gray",
        "cyan",
        "purple",
        "blue",
        "brown",
        "green",
        "red",
        "black",
    ] {
        for family in [
            "wool",
            "stained_glass",
            "concrete",
            "terracotta",
            "glazed_terracotta",
        ] {
            assert!(evaluate(&material("java", &format!("{color}_{family}"))).export);
        }
        for family in ["concrete", "stained_hardened_clay", "stained_glass"] {
            let mut m = material("bedrock", family);
            m.properties.insert(
                "color".into(),
                json!(if color == "light_gray" {
                    "silver"
                } else {
                    color
                }),
            );
            assert!(evaluate(&m).export, "{m:?}");
        }
        assert!(evaluate(&material("bedrock", &format!("{color}_wool"))).place);
    }
}

#[test]
fn java_same_format_keeps_corners_and_legacy_does_not_fill_defaults() {
    let mut m = material("java", "oak_stairs");
    for direction in ["north", "south", "east", "west"] {
        for shape in ["straight", "inner_right", "outer_left"] {
            m.properties.insert("facing".into(), json!(direction));
            m.properties.insert("shape".into(), json!(shape));
            assert!(evaluate(&m).export);
            assert_eq!(Material::from_state("java", &m.state().unwrap()), m);
        }
    }
    let mut slab = material("java", "stone_brick_slab");
    for ty in ["top", "bottom", "double"] {
        slab.properties.insert("type".into(), json!(ty));
        assert!(evaluate(&slab).place);
    }
    m.properties.insert("waterlogged".into(), json!(false));
    denied(&m);
    m.properties.remove("waterlogged");
    denied(&m);
    let legacy = m.state().unwrap();
    let result = evaluate_legacy(&legacy, "java");
    assert!(result.place && !result.export && result.reason.is_some());
    assert_eq!(legacy.properties().len(), 3);
    m.properties.insert("facing".into(), json!("up"));
    assert!(!evaluate_legacy(&m.state().unwrap(), "java").place);
    let state = BlockState::new("minecraft:stone").unwrap();
    assert!(evaluate_legacy(&state, "bedrock").place);
    assert!(!evaluate_legacy(&state, "unknown").place);
}

#[test]
fn bedrock_values_are_typed_and_must_occur_together() {
    let mut m = material("bedrock", "oak_stairs");
    assert_eq!(m.properties["upside_down_bit"], json!(false));
    assert_eq!(m.properties["weirdo_direction"], json!(3));
    for v in [json!("true"), json!(1), json!(null), json!({}), json!([])] {
        m.properties.insert("upside_down_bit".into(), v);
        denied(&m);
    }
    m.properties.insert("upside_down_bit".into(), json!(false));
    for v in [
        json!(true),
        json!("1"),
        json!(1.1),
        json!(2147483648_i64),
        json!(4),
    ] {
        m.properties.insert("weirdo_direction".into(), v);
        denied(&m);
    }
    m.properties.remove("weirdo_direction");
    denied(&m);
    let mut quartz = material("bedrock", "quartz_block");
    quartz.properties.insert("pillar_axis".into(), json!("x"));
    denied(&quartz);
    assert!(!evaluate_legacy(&quartz.state().unwrap(), "bedrock").place);
    quartz
        .properties
        .insert("chisel_type".into(), json!("lines"));
    assert!(evaluate(&quartz).export);
    let mut slab = material("bedrock", "wooden_slab");
    assert_eq!(slab.properties["top_slot_bit"], json!(false));
    slab.properties.insert("top_slot_bit".into(), json!(true));
    assert!(evaluate(&slab).export);
}

#[test]
fn envelope_constraints_protected_sources_and_unknown_identity() {
    let m = material("java", "spruce_planks");
    let payload = json!({"platform":"java","version":"1.20.1","id":"minecraft:spruce_planks","properties":{},"targetFormat":"schem"});
    assert_eq!(serde_json::to_value(&m).unwrap(), payload);
    for key in payload.as_object().unwrap().keys() {
        let mut invalid = payload.clone();
        invalid.as_object_mut().unwrap().remove(key);
        assert!(serde_json::from_value::<Material>(invalid).is_err());
    }
    for (key, value) in [
        ("version", "1.20"),
        ("platform", "other"),
        ("targetFormat", "mcstructure"),
        ("id", "stone"),
        ("id", "mod:stone"),
        ("id", "minecraft:future_stone"),
    ] {
        let mut invalid = payload.clone();
        invalid[key] = json!(value);
        let restored: Material = serde_json::from_value(invalid.clone()).unwrap();
        denied(&restored);
        assert_eq!(serde_json::to_value(restored).unwrap(), invalid);
    }
    for (entity, extra) in [(true, false), (false, true)] {
        let v = evaluate_source(&m, entity, extra);
        assert!(v.browse && !v.sample && !v.place && !v.export && v.reason.is_some());
    }
    for platform in ["java", "bedrock"] {
        for id in [
            "chest",
            "command_block",
            "tnt",
            "furnace",
            "barrel",
            "iron_door",
            "jigsaw",
            "structure_block",
            "beacon",
            "chiseled_bookshelf",
        ] {
            denied(&material(platform, id));
        }
    }
    let mut bad = material("bedrock", "stone");
    bad.version = "1.20.1".into();
    denied(&bad);
    bad.version = "1.20.0".into();
    bad.target_format = "schem".into();
    denied(&bad);
    let mut large = m.clone();
    large.properties = (0..65).map(|i| (i.to_string(), json!("foo"))).collect();
    assert!(large.state().is_err());
    denied(&large);
}

#[test]
fn every_java_state_and_both_platforms_construction_families() {
    let raw: Value = serde_json::from_str(include_str!("../src/editing/bridge_data.json")).unwrap();
    let mut count = 0;
    for (id, spec) in raw["java"].as_object().unwrap() {
        let mut m = material("java", id);
        let expected = evaluate(&m);
        let fields = &spec.as_array().unwrap()[1..];
        let total = fields
            .iter()
            .map(|f| f[2].as_array().unwrap().len())
            .product::<usize>();
        for i in 0..total {
            let mut offset = i;
            for field in fields.iter().rev() {
                let values = field[2].as_array().unwrap();
                m.properties.insert(
                    field[0].as_str().unwrap().into(),
                    values[offset % values.len()].clone(),
                );
                offset /= values.len();
            }
            assert_eq!(evaluate(&m), expected, "{m:?}");
            count += 1;
        }
    }
    assert_eq!(count, 24135);
    for (platform, counts) in [
        ("java", [53, 57, 11, 16, 16, 33, 16]),
        ("bedrock", [53, 54, 6, 16, 1, 16, 1]),
    ] {
        let list = catalog(platform);
        for (family, n) in [
            "stairs",
            "slab",
            "planks",
            "wool",
            "concrete",
            "terracotta",
            "stained_glass",
        ]
        .into_iter()
        .zip(counts)
        {
            let members: Vec<_> = list
                .iter()
                .filter(|m| {
                    let id = m.id.strip_prefix("minecraft:").unwrap();
                    id == family
                        || id.ends_with(&format!("_{family}"))
                        || (family == "slab"
                            && ["_slab2", "_slab3", "_slab4"]
                                .iter()
                                .any(|s| id.ends_with(s)))
                })
                .collect();
            assert_eq!(members.len(), n, "{platform} {family}");
            for m in members {
                let verdict = evaluate(m);
                assert!(verdict.place && verdict.export, "{m:?} => {verdict:?}");
            }
        }
    }
    denied(&material("java", "infested_cobblestone"));
    denied(&material("bedrock", "infested_deepslate"));
}

#[test]
fn desktop_uses_the_same_state_for_hotbar_sample_and_edit() {
    use owf_session::block_eligibility::default_material;
    use owf_session::editing::{Action, Editor};
    use serde_json::json;
    let (mut editor, view) = Editor::open(vec![0], 0, 127).unwrap();
    let start = view.edit.unwrap().token;
    let mut stair = default_material("java", "minecraft:oak_stairs").unwrap();
    stair.properties.insert("facing".into(), json!("east"));
    let at = [0, 74, 0];
    let action = || {
        serde_json::from_value(json!({"action":"preview","stroke":{"min":at,"max":at,
        "brush":{"id":stair.id,"properties":stair.properties}}}))
        .unwrap()
    };
    let plan = editor.material_catalog(start).unwrap();
    assert_eq!(plan.entries.len(), 1003);
    assert!(plan.entries[&stair.id].can_place);
    assert!(!plan.entries[&stair.id].can_export);
    let mut invalid = stair.clone();
    invalid.version = "unknown".into();
    let saved = editor.export(start).unwrap();
    for record in [
        invalid,
        default_material("java", "minecraft:chest").unwrap(),
        default_material("bedrock", "minecraft:oak_stairs").unwrap(),
    ] {
        assert!(!editor.material_probe(start, &record).unwrap().can_place);
        assert!(
            editor
                .run_interactive(
                    start,
                    Action::Hotbar {
                        index: 0,
                        record: Some(record.clone())
                    },
                    None
                )
                .is_err()
        );
        assert!(
            editor
                .run_interactive(start, action(), Some(record))
                .is_err()
        );
    }
    assert!(
        editor
            .run_interactive(
                start,
                action(),
                Some(default_material("java", "minecraft:glass").unwrap())
            )
            .is_err()
    );
    assert_eq!(editor.export(start).unwrap(), saved);
    let slot = editor
        .run_interactive(
            start,
            Action::Hotbar {
                index: 8,
                record: Some(stair.clone()),
            },
            None,
        )
        .unwrap()
        .edit
        .unwrap();
    assert!(slot.dirty && !slot.undo);
    assert_eq!(slot.hotbar[8], Some(stair.clone()));
    assert!(editor.material_probe(start, &stair).is_err());
    let preview = editor
        .run_interactive(slot.token, action(), Some(stair.clone()))
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(preview.pending, 1);
    assert!(editor.sample_material(preview.token, at).is_err());
    let done = editor
        .run_interactive(preview.token, Action::Commit, None)
        .unwrap()
        .edit
        .unwrap();
    assert_eq!(editor.sample_material(done.token, at).unwrap(), stair);
    let (mut next, view) = Editor::open(editor.export(done.token).unwrap(), 0, 127).unwrap();
    let status = view.edit.unwrap();
    assert_eq!(status.hotbar[8], Some(stair.clone()));
    let after = next.run(status.token, Action::Undo).unwrap().edit.unwrap();
    assert_eq!(after.hotbar[8], Some(stair));
    assert!(
        next.run_interactive(
            after.token,
            Action::Hotbar {
                index: 9,
                record: None
            },
            None
        )
        .is_err()
    );
    let bad=serde_json::from_value(json!({"action":"preview","stroke":{"min":at,"max":at,"brush":{"id":"minecraft:oak_stairs","properties":{"facing":7}}}})).unwrap();
    assert!(next.run_interactive(after.token, bad, None).is_err());
}

#[test]
fn shared_picks_are_exact_and_no_unrecognized_hotbar_material_writes() {
    use owf_session::editing::{Action, Editor};
    let fixture: Value =
        serde_json::from_str(include_str!("../../../contracts/material.example.json")).unwrap();
    for platform in ["java", "bedrock"] {
        let record: Material = serde_json::from_value(fixture[platform].clone()).unwrap();
        assert!(evaluate(&record).export);
        assert_eq!(serde_json::to_value(&record).unwrap(), fixture[platform]);
    }
    let (mut e, p) = Editor::open(vec![0], 0, 127).unwrap();
    let token = p.edit.unwrap().token;
    let m: Material = serde_json::from_value(fixture["java"].clone()).unwrap();
    let view = e
        .run_interactive(
            token,
            Action::Hotbar {
                index: 2,
                record: Some(m),
            },
            None,
        )
        .unwrap();
    let input = e.export(view.edit.unwrap().token).unwrap();
    let mut meta: Value = serde_json::from_slice(&input[9..]).unwrap();
    meta["hotbar"][2]["version"] = json!("unknown");
    let mut modified = input[..9].to_vec();
    modified.extend(serde_json::to_vec(&meta).unwrap());
    let (mut old, p) = Editor::open(modified, 0, 127).unwrap();
    let status = p.edit.unwrap();
    let stale = status.hotbar[2].clone().unwrap();
    assert_eq!(stale.id, "minecraft:oak_stairs");
    assert!(!old.material_probe(status.token, &stale).unwrap().can_place);
    assert!(
        old.run_interactive(
            status.token,
            Action::Hotbar {
                index: 0,
                record: Some(stale)
            },
            None
        )
        .is_err()
    );
    let mut altered = input[..9].to_vec();
    meta["hotbar"] = json!([null]);
    altered.extend(serde_json::to_vec(&meta).unwrap());
    assert!(Editor::open(altered, 0, 127).is_err());
}
