//! Synthetic, private copies only. Reopen through the normal desktop loaders.
#[path = "world_export/external.rs"]
mod external;
#[path = "world_export/legacy.rs"]
mod legacy;
#[path = "../../formats/tests/fixtures/leveldb.rs"]
mod leveldb;
#[path = "world_export/staging.rs"]
mod staging;
#[path = "fixtures/warehouse.rs"]
mod warehouse;
use owf_formats::{
    structure::{NbtRoot, NbtValue as N, write_be_root},
    world_index::java_window,
};
use owf_session::editing::{
    Editor,
    streaming::Source,
    world_export::{ExportRequest, Member, WorldExport},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

type Files = BTreeMap<String, Vec<u8>>;
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "owf-export-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn member(path: &str, data: &[u8]) -> Member {
    use std::fmt::Write as _;
    let mut checksum = String::new();
    for b in Sha256::digest(data) {
        write!(checksum, "{b:02x}").unwrap();
    }
    Member {
        job: 1,
        path: path.into(),
        size: data.len() as u64,
        offset: 0,
        checksum,
    }
}
fn begin(e: &Editor, revision: u32, dir: &Path, files: &Files) -> WorldExport {
    WorldExport::begin(
        e,
        ExportRequest {
            token: e.token(),
            source_id: "a".repeat(64),
            revision,
            files: files.len(),
            bytes: files.values().map(|v| v.len() as u64).sum(),
        },
        dir,
    )
    .unwrap()
}
fn staged(e: &Editor, revision: u32, dir: &Path, files: &Files) -> WorldExport {
    let mut stage = begin(e, revision, dir, files);
    for (name, data) in files {
        stage.append(member(name, data), data).unwrap();
    }
    stage
}
fn paint(e: &mut Editor, min: [i32; 3], max: [i32; 3]) {
    for action in [
        json!({"action":"preview","stroke":{"min":min,"max":max,"brush":{"id":"minecraft:gold_block"}}}),
        json!({"action":"commit"}),
    ] {
        e.run(e.token(), serde_json::from_value(action).unwrap())
            .unwrap();
    }
}
fn name([x, z]: [i32; 2]) -> String {
    format!("region/r.{}.{}.mca", x.div_euclid(32), z.div_euclid(32))
}
fn header([x, z]: [i32; 2]) -> usize {
    ((x & 31) + 32 * (z & 31)) as usize * 4
}
const CHUNKS: [[i32; 2]; 4] = [[-1, 31], [0, 31], [-1, 32], [0, 32]];
fn java_source() -> (Editor, Files) {
    let (_, data) = warehouse::warehouse();
    let mut pos = 0;
    let mut records = vec![];
    let mut files = Files::new();
    let level = write_be_root(&NbtRoot {
        name: "".into(),
        entries: vec![(
            "Data".into(),
            N::Compound(vec![("DataVersion".into(), N::Int(3465))]),
        )],
    })
    .unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(&level).unwrap();
    files.insert("level.dat".into(), gz.finish().unwrap());
    files.insert("DIM-1/region/r.0.0.mca".into(), vec![42, 75, 100]);
    files.insert("playerdata/custom.bin".into(), vec![0, 255, 1]);
    for chunk in CHUNKS {
        let size = u32::from_be_bytes(data[pos..pos + 4].try_into().unwrap()) as usize + 4;
        let record = data[pos..pos + size].to_vec();
        let i = header(chunk);
        let mut region = vec![0; 3 * 4096];
        region[i..i + 4].copy_from_slice(&513u32.to_be_bytes());
        region[8192..8192 + size].copy_from_slice(&record);
        files.insert(name(chunk), region);
        records.push((chunk, record));
        pos += size;
    }
    let source = Source {
        source_id: "a".repeat(64),
        name: "test".into(),
        bedrock: false,
        data_version: 3465,
    };
    let browser = owf_session::world_browser::Browser::default();
    browser
        .open(&warehouse::frame(
            json!({"generation":1,"bedrock":false,"files":[]}),
            &[],
        ))
        .unwrap();
    let sizes = records
        .iter()
        .map(|(at, raw)| (*at, raw.len()))
        .collect::<Vec<_>>();
    browser
        .window(&warehouse::frame(
            json!({"token":1,"generation":2,"mesh":false,"center":[0,32],"records":sizes}),
            &data,
        ))
        .unwrap();
    let volume = browser.editable_window(1, 2, [0, 32]).unwrap();
    assert_eq!(volume.java_entities.len(), 2);
    let (e, _) = Editor::world_window(None, source, [0, 32], Some(volume)).unwrap();
    (e, files)
}
#[test]
fn java_four_regions_preserve_chest_sign_waterlogged_stair_unknown_files_and_history() {
    let temp = Temp::new();
    let (mut e, files) = java_source();
    paint(&mut e, [-2, 66, 510], [1, 66, 513]);
    let saved = e.export(e.token()).unwrap();
    let mut export = staged(&e, 1, &temp.0, &files);
    export.prepare(&|| false).unwrap();
    let copy = export.publish(&e).unwrap();
    assert_eq!((copy.changed, copy.regions), (16, 4));
    assert_eq!(e.export(e.token()).unwrap(), saved);
    let output = Path::new(&copy.path);
    for path in [
        "level.dat",
        "DIM-1/region/r.0.0.mca",
        "playerdata/custom.bin",
    ] {
        assert_eq!(fs::read(output.join(path)).unwrap(), files[path]);
    }
    let mut records = vec![];
    for chunk in CHUNKS {
        let bytes = fs::read(output.join(name(chunk))).unwrap();
        let i = header(chunk);
        let off = (u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap()) >> 8) as usize * 4096;
        let n = u32::from_be_bytes(bytes[off..off + 4].try_into().unwrap()) as usize + 4;
        assert_eq!(&bytes[8192..12288], &files[&name(chunk)][8192..12288]);
        records.push((chunk, bytes[off..off + n].to_vec()));
    }
    let v = java_window([0, 32], records, || false).unwrap().volume;
    assert_eq!(v.java_entities.len(), 2);
    assert_eq!(
        v.states[*v.grid.get([-1, 65, 512]).unwrap() as usize]
            .property("waterlogged")
            .unwrap()
            .to_string(),
        "true"
    );
    for x in -2..=1 {
        for z in 510..=513 {
            assert_eq!(
                v.states[*v.grid.get([x, 66, z]).unwrap() as usize].id(),
                "minecraft:gold_block"
            );
        }
    }
    let mut fresh = staged(&e, 1, &temp.0, &files);
    fresh.prepare(&|| false).unwrap();
    assert_ne!(copy.path, fresh.publish(&e).unwrap().path);
    assert!(output.join("level.dat").is_file());
}
#[test]
fn cancellation_source_mismatch_paths_and_revision_changes_publish_nothing() {
    let temp = Temp::new();
    let (mut e, mut files) = java_source();
    paint(&mut e, [-2, 66, 510], [1, 66, 513]);
    for name in [
        "../spoof", "a\\..\\b", "nul.bin", "/evil", "c:bad", "dir./foo",
    ] {
        let mut s = begin(&e, 1, &temp.0, &files);
        assert!(s.append(member(name, b"x"), b"x").is_err());
    }
    let mut stage = staged(&e, 1, &temp.0, &files);
    assert!(stage.prepare(&|| true).is_err());
    drop(stage);
    let mut good = staged(&e, 1, &temp.0, &files);
    good.prepare(&|| false).unwrap();
    let file = files.get_mut(&name(CHUNKS[0])).unwrap();
    let p = file.windows(5).position(|b| b == b"stone").unwrap();
    file[p..p + 5].copy_from_slice(b"glass");
    let mut changed = staged(&e, 1, &temp.0, &files);
    assert!(changed.prepare(&|| false).unwrap_err().contains("已变化"));
    drop(changed);
    e.run(
        e.token(),
        serde_json::from_value(json!({"action":"undo"})).unwrap(),
    )
    .unwrap();
    assert!(good.publish(&e).is_err());
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 0);
}

fn sample_bedrock() -> Files {
    use owf_formats::structure::write_le_root;
    let nbt = |fields: Vec<(&str, N)>| {
        write_le_root(&NbtRoot {
            name: "".into(),
            entries: fields.into_iter().map(|(k, v)| (k.into(), v)).collect(),
        })
        .unwrap()
    };
    let palette = |name: &str| {
        nbt(vec![
            ("name", N::String(format!("minecraft:{name}"))),
            ("states", N::Compound(vec![])),
            ("version", N::Int(18087969)),
        ])
    };
    let mut raw = vec![9, 2, 255, 2];
    let mut primary = [0u32; 128];
    let chest = 12 * 256 + 3 * 16 + 5;
    primary[chest / 32] |= 1 << (chest % 32);
    for word in primary {
        raw.extend(word.to_le_bytes());
    }
    raw.extend(2u32.to_le_bytes());
    raw.extend(palette("cobblestone"));
    raw.extend(palette("chest"));
    raw.push(2);
    let mut secondary = [0u32; 128];
    let wet = 4 * 256 + 7 * 16 + 4;
    secondary[wet / 32] |= 1 << (wet % 32);
    for word in secondary {
        raw.extend(word.to_le_bytes());
    }
    raw.extend(2u32.to_le_bytes());
    raw.extend(palette("air"));
    raw.extend(palette("water"));
    let key = |bytes: &[u8]| {
        let mut out = (-1i32).to_le_bytes().to_vec();
        out.extend(0i32.to_le_bytes());
        out.extend(bytes);
        out
    };
    let entity = nbt(vec![
        ("id", N::String("Chest".into())),
        ("x", N::Int(-4)),
        ("y", N::Int(-11)),
        ("z", N::Int(3)),
        ("CustomName", N::String("QA".into())),
    ]);
    let mut db = leveldb::files(&[
        (key(&[47, 255]), Some(raw)),
        (key(&[49]), Some(entity)),
        (b"~local_player".to_vec(), Some(vec![90; 1200])),
        (b"unknown-key".to_vec(), Some(vec![44; 29000])),
    ]);
    let mut bytes = vec![9, 1, 4, 0];
    bytes.extend(palette("cobblestone"));
    let mut other = vec![0; 8];
    other.extend([47, 4]);
    db.get_mut("000004.log").unwrap().extend(leveldb::physical(
        1,
        &leveldb::batch(100, &[(other, Some(bytes))]),
    ));
    let mut files: Files = db
        .into_iter()
        .map(|(k, v)| (format!("db/{k}"), v))
        .collect();
    let content = nbt(vec![("StorageVersion", N::Int(10))]);
    let mut level = 10i32.to_le_bytes().to_vec();
    level.extend((content.len() as u32).to_le_bytes());
    level.extend(content);
    files.insert("level.dat".into(), level);
    files.insert(
        "resource_packs/example/manifest.json".into(),
        b"{}".to_vec(),
    );
    files
}
fn db(files: &Files) -> owf_formats::world_index::BedrockIndex {
    owf_formats::world_index::BedrockIndex::open(
        files
            .iter()
            .filter_map(|(k, v)| k.strip_prefix("db/").map(|s| (s.to_owned(), v.clone())))
            .collect(),
        || false,
    )
    .unwrap()
}
fn bedrock_editor(files: &Files) -> Editor {
    let index = db(files);
    let window = index.window([0, 0], || false).unwrap();
    assert_eq!(window.volume.secondary, 1);
    let source = Source {
        source_id: "a".repeat(64),
        name: "test".into(),
        bedrock: true,
        data_version: 0,
    };
    Editor::world_window(None, source, [0, 0], Some(window.volume))
        .unwrap()
        .0
}
fn archive(path: &str) -> Files {
    use std::io::Read;
    let mut z = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    let mut files = Files::new();
    for i in 0..z.len() {
        let mut row = z.by_index(i).unwrap();
        let mut bytes = vec![];
        row.read_to_end(&mut bytes).unwrap();
        assert!(
            files
                .insert(row.name().unwrap().into_owned(), bytes)
                .is_none()
        );
    }
    assert!(files.contains_key("level.dat"));
    files
}
#[test]
fn bedrock_secondary_water_entity_and_unknown_records_survive_cross_block_wal_append() {
    let temp = Temp::new();
    let files = sample_bedrock();
    let mut editor = bedrock_editor(&files);
    for at in [[-1, -12, 3], [0, 64, 0]] {
        paint(&mut editor, at, at);
    }
    let mut stage = staged(&editor, 2, &temp.0, &files);
    stage.prepare(&|| false).unwrap();
    let copy = stage.publish(&editor).unwrap();
    assert_eq!(copy.changed, 2);
    let after = archive(&copy.path);
    assert_eq!(after.len(), files.len());
    for (k, v) in &files {
        if k == "db/000004.log" {
            assert!(v.len() < 32768);
            assert!(after[k].len() > 32768);
            assert!(after[k].starts_with(v));
        } else {
            assert_eq!(&after[k], v);
        }
    }
    let read = db(&after).window([0, 0], || false).unwrap().volume;
    assert_eq!(read.secondary, 1);
    assert!(read.extraction_losses.get([-12, -12, 7]).is_some());
    assert_eq!(read.bedrock_entities.len(), 1);
    for at in [[-1, -12, 3], [0, 64, 0]] {
        assert_eq!(
            read.states[*read.grid.get(at).unwrap() as usize].id(),
            "minecraft:gold_block"
        );
    }
    let mut damaged = files.clone();
    damaged.get_mut("db/000004.log").unwrap()[0] ^= 0x04;
    let mut retry = staged(&editor, 2, &temp.0, &damaged);
    assert!(retry.prepare(&|| false).unwrap_err().contains("CRC32C"));
}
#[test]
fn zero_net_changes_copy_original_files_verbatim_on_both_platforms() {
    let t = Temp::new();
    let (e, files) = java_source();
    let mut stage = staged(&e, 0, &t.0, &files);
    stage.prepare(&|| false).unwrap();
    let result = stage.publish(&e).unwrap();
    assert_eq!(result.changed, 0);
    for (k, v) in files {
        assert_eq!(fs::read(Path::new(&result.path).join(k)).unwrap(), v);
    }
    let bedrock = sample_bedrock();
    let e = bedrock_editor(&bedrock);
    let mut stage = staged(&e, 0, &t.0, &bedrock);
    stage.prepare(&|| false).unwrap();
    let result = stage.publish(&e).unwrap();
    assert_eq!(result.changed, 0);
    assert_eq!(archive(&result.path), bedrock);
}

/// Called only by tools/world-export/verify.mjs on its own temporary sample.
#[test]
#[ignore = "offline cross-reader probe with a generated Bedrock directory"]
fn generated_bedrock_bridge() {
    let root = PathBuf::from(
        std::env::var_os("OWF_W09_FIXTURE").expect("run tools/world-export/verify.mjs"),
    );
    assert!(
        root.file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("owf-w09-probe-")
    );
    let mut files = Files::new();
    for key in [
        "level.dat",
        "db/CURRENT",
        "db/MANIFEST-000001",
        "db/000004.log",
    ] {
        files.insert(key.into(), fs::read(root.join("source").join(key)).unwrap());
    }
    let mut editor = bedrock_editor(&files);
    for at in [[-1, -12, 3], [0, 64, 0]] {
        paint(&mut editor, at, at);
    }
    let mut stage = staged(&editor, 2, &root.join("output"), &files);
    stage.prepare(&|| false).unwrap();
    let copy = stage.publish(&editor).unwrap();
    assert_eq!(copy.changed, 2);
}

#[test]
fn java_export_checks_unedited_neighbour_sections_including_their_entity_payload() {
    let temp = Temp::new();
    let (mut editor, mut files) = java_source();
    paint(&mut editor, [1, 66, 513], [1, 66, 513]);
    let before = editor.export(editor.token()).unwrap();
    // A different, unedited region still belongs to the backed-up neighbourhood.
    // Change only sign text, preserving every region length and chunk location.
    let signed = files.get_mut(&name([0, 31])).unwrap();
    let off = signed.windows(6).position(|w| w == b"Harbor").unwrap();
    signed[off..off + 6].copy_from_slice(b"Market");
    let mut job = staged(&editor, 1, &temp.0, &files);
    let reason = job.prepare(&|| false).unwrap_err();
    assert!(reason.contains("相邻依赖"), "{reason}");
    drop(job);
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 0);
    assert_eq!(before, editor.export(editor.token()).unwrap());
}

#[test]
fn bedrock_offline_reopen_keeps_overlay_count_and_rechecks_untouched_layer_and_chest() {
    let files = sample_bedrock();
    let mut editor = bedrock_editor(&files);
    for at in [[-1, -12, 3], [0, 64, 0]] {
        paint(&mut editor, at, at);
    }
    let bytes = editor.export(editor.token()).unwrap();
    let (mut restored, view) = Editor::open(bytes.clone(), i32::MIN, i32::MAX).unwrap();
    let source = view
        .edit
        .as_ref()
        .unwrap()
        .world_project
        .as_ref()
        .unwrap()
        .source
        .clone();
    let original = db(&files).window([0, 0], || false).unwrap().volume;
    let token = restored.token();
    restored
        .verify_world_backup(token, [0, 0], &source, &original)
        .unwrap();
    let mut changed = original.clone();
    changed.multi_layer.clear();
    assert!(
        restored
            .verify_world_backup(token, [0, 0], &source, &changed)
            .is_err()
    );
    let mut different = original.clone();
    different.bedrock_entities.clear();
    assert!(
        restored
            .verify_world_backup(token, [0, 0], &source, &different)
            .is_err()
    );
    assert_eq!(restored.export(token).unwrap(), bytes);
    let undo = restored
        .run(
            token,
            serde_json::from_value(json!({"action":"undo"})).unwrap(),
        )
        .unwrap();
    assert_eq!(
        undo.edit
            .as_ref()
            .unwrap()
            .world_project
            .as_ref()
            .unwrap()
            .changed
            .len(),
        1
    );
    for preview in [view, undo] {
        assert_eq!(serde_json::to_value(preview).unwrap()["secondary"], 1);
    }
}

#[test]
fn bedrock_export_rejects_a_changed_neighbour_before_wal_publication() {
    let temp = Temp::new();
    let mut files = sample_bedrock();
    let mut editor = bedrock_editor(&files);
    let p = [-1, -12, 3];
    paint(&mut editor, p, p);
    let mut key = vec![0; 8];
    key.extend([47, 4]);
    let mut different = vec![9, 1, 4, 0];
    different.extend(
        owf_formats::structure::write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                ("name".into(), N::String("minecraft:glass".into())),
                ("states".into(), N::Compound(vec![])),
                ("version".into(), N::Int(18087969)),
            ],
        })
        .unwrap(),
    );
    files
        .get_mut("db/000004.log")
        .unwrap()
        .extend(leveldb::physical(
            1,
            &leveldb::batch(101, &[(key, Some(different))]),
        ));
    let mut stage = staged(&editor, 1, &temp.0, &files);
    let err = stage.prepare(&|| false).unwrap_err();
    assert!(err.contains("相邻依赖"), "{err}");
    drop(stage);
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 0);
}
