//! Emits only generated inputs and the production exporter's new copies.
//! The offline runner owns and removes its temporary directory.
use super::*;
use owf_formats::structure::write_le_root;
use owf_session::editing::{Action, extraction::bedrock_copy};

fn modern(version: i32) -> NbtRoot {
    let mut original = legacy::fixture(version, false);
    let level = original.field_mut("Level").unwrap();
    let N::List { items, .. } = level.field("Sections").unwrap() else {
        unreachable!()
    };
    let section = &items[0];
    let blocks = N::Compound(vec![
        ("palette".into(), section.field("Palette").unwrap().clone()),
        ("data".into(), section.field("BlockStates").unwrap().clone()),
    ]);
    let section = N::Compound(vec![
        ("Y".into(), N::Byte(4)),
        ("block_states".into(), blocks),
        (
            "biomes".into(),
            N::Compound(vec![(
                "palette".into(),
                N::List {
                    elem_type: 8,
                    items: vec![N::String("minecraft:plains".into())],
                },
            )]),
        ),
    ]);
    NbtRoot {
        name: String::new(),
        entries: vec![
            ("DataVersion".into(), N::Int(version)),
            ("xPos".into(), N::Int(-1)),
            ("zPos".into(), N::Int(0)),
            ("yPos".into(), N::Int(-4)),
            ("Status".into(), N::String("minecraft:full".into())),
            ("isLightOn".into(), N::Byte(1)),
            (
                "sections".into(),
                N::List {
                    elem_type: 10,
                    items: vec![section],
                },
            ),
            (
                "block_entities".into(),
                level.field("TileEntities").unwrap().clone(),
            ),
            ("OWFTest".into(), N::Long(9876543)),
        ],
    }
}
fn write_source(dir: &Path, files: &Files) {
    fs::create_dir(dir).unwrap();
    for (name, value) in files {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut file = fs::File::create_new(path).unwrap();
        file.write_all(value).unwrap();
    }
}
fn export(dir: &Path, editor: &Editor, files: &Files, revision: u32, name: &str) {
    let before = editor.export(editor.token()).unwrap();
    let (reopened, _) = Editor::open(before.clone(), i32::MIN, i32::MAX).unwrap();
    let mut job = staged(&reopened, revision, dir, files);
    job.prepare(&|| false).unwrap();
    let out = job.publish(&reopened).unwrap();
    assert_eq!(before, editor.export(editor.token()).unwrap());
    fs::rename(&out.path, dir.join(name)).unwrap();
}
fn java(dir: &Path, version: i32, codec: u8) {
    let dir = dir.join(format!("java-{version}"));
    fs::create_dir(&dir).unwrap();
    let root = if version >= 2860 {
        modern(version)
    } else {
        legacy::fixture(version, version <= 1343)
    };
    let (mut editor, mut files) = legacy::input(&root, version, codec);
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), Default::default());
    enc.write_all(&files["level.dat"]).unwrap();
    files.insert("level.dat".into(), enc.finish().unwrap());
    let region = name([-1, 0]);
    for dim in ["DIM-1", "DIM1"] {
        files.insert(format!("{dim}/{region}"), files[&region].clone());
    }
    write_source(&dir.join("input"), &files);
    paint(&mut editor, [-4, 64, 0], [-4, 64, 0]);
    export(&dir, &editor, &files, 1, "output");
}
fn bedrock(dir: &Path) {
    let dir = dir.join("bedrock");
    fs::create_dir(&dir).unwrap();
    let mut files = sample_bedrock();
    // The imported structure straddles old v8 and v9 subchunk encodings,
    // with a hole at X=16. Keep two other dimensions at the same X/Z/Y.
    let cross = [1i32, 2, 0].map(|dimension| {
        let (x, name, mut layer) = match dimension {
            1 => (-1i32, "minecraft:netherrack", vec![9, 1, 255, 0]),
            2 => (-1, "minecraft:end_stone", vec![9, 1, 255, 0]),
            _ => (1, "minecraft:cobblestone", vec![8, 1, 0]),
        };
        let mut key = x.to_le_bytes().to_vec();
        key.extend(0i32.to_le_bytes());
        if dimension != 0 {
            key.extend(dimension.to_le_bytes());
        }
        key.extend([47, if dimension == 0 { 4 } else { 255 }]);
        layer.extend(
            write_le_root(&NbtRoot {
                name: String::new(),
                entries: vec![
                    ("name".into(), N::String(name.into())),
                    ("states".into(), N::Compound(vec![])),
                    ("version".into(), N::Int(18087969)),
                ],
            })
            .unwrap(),
        );
        (key, Some(layer))
    });
    files.insert(
        "db/000005.log".into(),
        leveldb::physical(1, &leveldb::batch(200, &cross)),
    );
    let mut editor = bedrock_editor(&files);
    write_source(&dir.join("input"), &files);
    let point = [-1, -12, 3];
    paint(&mut editor, point, point);
    let copy = json!({
        "min":[0,0,0], "size":[3,1,1],
        "palette":[{"id":"minecraft:air"},{"id":"minecraft:gold_block"},{"id":"minecraft:glass"}],
        "cells":[[0,1],[2,2]], "holes":[1]
    });
    let bytes = bedrock_copy(serde_json::from_value(copy).unwrap()).unwrap();
    let asset = editor
        .import_asset(editor.token(), "W09.mcstructure".into(), bytes)
        .unwrap();
    let place = serde_json::from_value(json!({
        "action":"tool",
        "tool":{
            "mode":"place", "asset_id":asset.id, "asset_version":asset.version,
            "target":[15,64,2], "anchor":[0,0,0],
            "orientation":{"rotation":0,"mirror":"none","include_air":true},
            "empty":false, "allow_partial":false
        }
    }))
    .unwrap();
    editor.run(editor.token(), place).unwrap();
    let committed = editor.run(editor.token(), Action::Commit).unwrap();
    assert_eq!(committed.edit.unwrap().groups[0].cells.len(), 2);
    export(&dir, &editor, &files, 2, "output.mcworld");
}

#[test]
#[ignore = "Generated W08/W09 fixtures for tools/world-export/readback.py"]
fn external_world_copies() {
    let parent = PathBuf::from(std::env::var_os("OWF_EXPORT_QA_ROOT").expect("run readback.py"));
    assert!(parent.is_absolute() && parent.is_dir() && !parent.is_symlink());
    let dir = parent.join("synthetic");
    fs::create_dir(&dir).unwrap();
    for (version, codec) in [
        (1139, 1),
        (1241, 2),
        (1343, 3),
        (1519, 1),
        (1631, 2),
        (1976, 3),
        (2230, 2),
        (2566, 3),
        (2586, 2),
        (2724, 1),
        (2730, 2),
        (2860, 2),
        (3120, 2),
        (3465, 2),
        (3955, 2),
        (4189, 2),
    ] {
        java(&dir, version, codec);
    }
    bedrock(&dir);
}
