//! Optional real-codec test. Build only the synthetic directories in
//! tests/editor-landmass-fixtures.test.ts; never supply a game save.
#[allow(dead_code)]
#[path = "fixtures/warehouse.rs"]
mod warehouse;
use owf_session::{
    editing::{Editor, streaming::Source},
    world_browser::Browser,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use warehouse::frame;
struct World {
    root: PathBuf,
    browser: Browser,
    source: Source,
}
impl World {
    fn new(root: &Path, bedrock: bool) -> Self {
        let root = root.join(if bedrock { "bedrock" } else { "java" });
        let browser = Browser::default();
        let mut input = vec![];
        let mut files = vec![];
        if bedrock {
            for name in ["CURRENT", "MANIFEST-000001", "000004.log"] {
                let data = fs::read(root.join("db").join(name)).unwrap();
                files.push((name, data.len()));
                input.extend(data);
            }
        }
        browser
            .open(&frame(
                json!({"generation":1,"bedrock":bedrock,"files":files}),
                &input,
            ))
            .unwrap();
        Self {
            root,
            browser,
            source: Source {
                source_id: if bedrock { "b" } else { "a" }.repeat(64),
                bedrock,
                name: "OWF Ridge Lab".into(),
                data_version: if bedrock { 0 } else { 3465 },
            },
        }
    }
    fn visit(&self, from: Option<&mut Editor>, generation: u64, cx: i32) -> (Editor, Value) {
        let center = [cx, 0];
        let mut payload = vec![];
        let mut records = vec![];
        if !self.source.bedrock {
            for z in -1i32..=1 {
                for x in cx - 1..=cx + 1 {
                    let region = fs::read(self.root.join(format!(
                        "region/r.{}.{}.mca",
                        x.div_euclid(32),
                        z.div_euclid(32)
                    )))
                    .unwrap();
                    let offset = 4 * ((x & 31) + (z & 31) * 32) as usize;
                    let word = u32::from_be_bytes(region[offset..offset + 4].try_into().unwrap());
                    let start = (word >> 8) as usize * 4096;
                    let size = u32::from_be_bytes(region[start..start + 4].try_into().unwrap())
                        as usize
                        + 4;
                    records.push(([x, z], size));
                    payload.extend(&region[start..start + size]);
                }
            }
        }
        let view=self.browser.window(&frame(json!({"generation":generation,"token":1,"center":center,"mesh":true,"records":records}),&payload)).unwrap();
        assert_eq!(
            view.tiles
                .iter()
                .filter(|tile| tile.status == "loaded")
                .count(),
            9
        );
        let v = self.browser.editable_window(1, generation, center).unwrap();
        let (e, view) = Editor::world_window(from, self.source.clone(), center, Some(v)).unwrap();
        (e, serde_json::to_value(view.edit.unwrap()).unwrap())
    }
}
fn run(e: &mut Editor, cmd: Value) -> Value {
    let r = e
        .run(e.token(), serde_json::from_value(cmd.clone()).unwrap())
        .unwrap_or_else(|reason| panic!("{cmd}: {reason}"));
    serde_json::to_value(r.edit.unwrap()).unwrap()
}
fn apply(e: &mut Editor, cmd: Value) -> Value {
    let pending = run(e, cmd.clone());
    assert!(
        pending["pending"].as_u64().unwrap() > 0,
        "{}: {}",
        cmd,
        pending["warning"]
    );
    run(e, json!({"action":"commit"}))
}
fn band(name: &str, rect: [i32; 4], recipe: Value) -> Value {
    let [x, z, u, v] = rect;
    json!({"action":"terrain","op":{"op":"putArea","area":{"name":name,"outline":[[x,z],[u,z],[u,v],[x,v]],"seed":401,"feather":1,"recipe":recipe}}})
}
fn brush(x: i32, z: i32) -> Value {
    json!({"action":"terrain","op":{"op":"brush","name":"小坡","radius":1,"strength":1,"falloff":"linear","space":{"kind":"world"},"samples":[[x,z]],"blend":{"mode":"offset","amount":1}}})
}
fn road(r: u32, x: i32, id: Option<usize>) -> Value {
    json!({"action":"district","op":{"project":r,"dependencies":r+1,"preset":"victorian_harbor","budget":8192,"order":"forward","trigger":"manual_ui","street":{"path":[[x,-9],[x,21]],"id":id,"style":"grid","width":3}}})
}
fn refused(e: &mut Editor, cmd: Value, xyz: &[&str]) {
    let before = e.export(e.token()).unwrap();
    let no = run(e, cmd);
    let reason = no["warning"].as_str().unwrap_or_default();
    assert_eq!(no["terrainConflict"], true);
    assert_eq!(no["pending"], 0, "{reason}");
    assert!(xyz.iter().all(|s| reason.contains(s)), "{reason}");
    assert_eq!(before, e.export(e.token()).unwrap());
}
fn exercise(bedrock: bool) {
    let root = PathBuf::from(
        std::env::var_os("OWF_LANDMASS_FIXTURES").expect("run editor-landmass-fixtures.test.ts"),
    );
    assert!(
        root.file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("landmass-fixtures-")
    );
    let w = World::new(&root, bedrock);
    let (mut e, _) = w.visit(None, 2, 0);
    refused(&mut e, brush(-11, -11), &["X -11", "Z -11"]);
    refused(&mut e, brush(22, 17), &["X 22", "Z 17", "空腔"]);
    refused(
        &mut e,
        band(
            "缺页",
            [29, 5, 36, 11],
            json!({"kind":"forest","density":100}),
        ),
        &["32", "补读"],
    );
    let mountain = band(
        "北山",
        [-7, -6, 7, 3],
        json!({"kind":"mountain","height":2}),
    );
    let before = e.export(e.token()).unwrap();
    assert!(run(&mut e, mountain.clone())["pending"].as_u64().unwrap() > 0);
    run(&mut e, json!({"action":"cancel"}));
    assert_eq!(before, e.export(e.token()).unwrap());
    apply(&mut e, mountain);
    apply(
        &mut e,
        band(
            "松林",
            [-7, 5, 6, 12],
            json!({"kind":"forest","density":100}),
        ),
    );
    apply(
        &mut e,
        band(
            "南湖",
            [-6, 15, 7, 23],
            json!({"kind":"lake","level":70,"depth":2}),
        ),
    );
    apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"addObject","name":"峰脊","start":[-4,0],"end":[4,0],"radius":2,"strength":1,"falloff":"linear","blend":{"mode":"offset","amount":2}}}),
    );
    apply(
        &mut e,
        json!({"action":"terrain","op":{"op":"moveObject","id":4,"delta":[1,1]}}),
    );
    let built = apply(&mut e, road(5, 11, None));
    let moved = apply(&mut e, road(6, 15, Some(6)));
    assert_ne!(
        built["district"]["street"]["path"],
        moved["district"]["street"]["path"]
    );
    assert_eq!(moved["terrain"]["areas"].as_array().unwrap().len(), 3);
    let changed = moved["worldProject"]["changed"].as_array().unwrap();
    for id in ["minecraft:water", "minecraft:oak_log"] {
        assert!(changed.iter().any(|c| c[1] == id), "{id}");
    }
    let (mut clipped, partial) = w.visit(Some(&mut e), 3, 1);
    assert_eq!(partial["revision"], 7);
    // The western half is backed up, but not part of this edit window.
    // Deleting it would orphan the remaining trees on disk.
    refused(
        &mut clipped,
        json!({"action":"terrain","op":{"op":"deleteArea","id":2}}),
        &["补读", "树冠"],
    );
    let (mut away, far) = w.visit(Some(&mut clipped), 4, 8);
    assert_eq!(far["revision"], 7);
    let branch = band(
        "远林",
        [122, 4, 135, 12],
        json!({"kind":"forest","density":95}),
    );
    refused(
        &mut away,
        json!({"action":"terrain","op":{"op":"deleteArea","id":2}}),
        &["补读", "原区域"],
    );
    let remote_forest = apply(&mut away, branch);
    assert_eq!(
        remote_forest["terrain"]["areas"].as_array().unwrap().len(),
        4
    );
    let remote_logs = remote_forest["worldProject"]["changed"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c[0][0].as_i64().unwrap() >= 112 && c[1] == "minecraft:oak_log")
        .cloned()
        .collect::<Vec<_>>();
    assert!(!remote_logs.is_empty());
    let far = run(&mut away, brush(128, 0));
    assert_eq!(far["revision"], 9, "{}", far["warning"]);
    let (e, back) = w.visit(Some(&mut away), 5, 0);
    assert_eq!(back["terrain"]["areas"], remote_forest["terrain"]["areas"]);
    assert_eq!(back["district"]["street"], moved["district"]["street"]);
    let bytes = e.export(e.token()).unwrap();
    drop(e);
    drop(w);
    let (mut offline, view) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    let data = serde_json::to_value(view.edit.unwrap()).unwrap();
    assert_eq!(
        data["worldProject"]["changed"],
        back["worldProject"]["changed"]
    );
    assert_eq!(data["terrain"], back["terrain"]);
    let mut forest = band("松林", [-7, 5, 6, 12], json!({"kind":"forest","density":0}));
    forest["op"]["area"]["id"] = json!(2);
    let sparse = apply(&mut offline, forest);
    assert_eq!(sparse["terrain"]["areas"][1]["recipe"]["density"], 0);
    assert!(remote_logs.iter().all(|p| {
        sparse["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .contains(p)
    }));
    let undo = run(&mut offline, json!({"action":"undo"}));
    assert_eq!(
        undo["worldProject"]["changed"],
        back["worldProject"]["changed"]
    );
    let refined = apply(
        &mut offline,
        json!({"action":"terrain","op":{"op":"updateObject","id":4,"radius":3}}),
    );
    assert_eq!(refined["terrain"]["objects"][0]["radius"], 3.);
    // A new contour crosses the active street, so the proposal must keep
    // terrain state and the single reversible district event together.
    let joint = apply(
        &mut offline,
        json!({"action":"terrain","op":{"op":"addObject","name":"东坡","start":[10,4],"end":[20,4],"radius":3,"strength":1,"falloff":"linear","blend":{"mode":"offset","amount":2}}}),
    );
    assert_eq!(joint["revision"], 13);
    assert!(joint["district"]["street"]["joint"].is_object());
    assert_ne!(
        joint["district"]["street"]["path"],
        refined["district"]["street"]["path"]
    );
    let bytes = offline.export(offline.token()).unwrap();
    drop(offline);
    let (mut offline, _) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    let old = run(&mut offline, json!({"action":"undo"}));
    assert_eq!(old["terrain"], refined["terrain"]);
    assert_eq!(
        old["worldProject"]["changed"],
        refined["worldProject"]["changed"]
    );
    assert_eq!(old["district"]["street"], refined["district"]["street"]);
    let again = run(&mut offline, json!({"action":"redo"}));
    assert_eq!(again["terrain"], joint["terrain"]);
    assert_eq!(
        again["worldProject"]["changed"],
        joint["worldProject"]["changed"]
    );
    assert_eq!(again["district"]["street"], joint["district"]["street"]);
    let shifted = apply(&mut offline, road(15, 12, Some(6)));
    assert_eq!(shifted["district"]["street"]["anchors"][0][0], 12);
    let (mut remote, _) = Editor::world_window(
        Some(&mut offline),
        Source {
            source_id: if bedrock { "b" } else { "a" }.repeat(64),
            name: "OWF Ridge Lab".into(),
            bedrock,
            data_version: if bedrock { 0 } else { 3465 },
        },
        [8, 0],
        None,
    )
    .unwrap();
    let undone = run(&mut remote, json!({"action":"undo"}));
    assert_eq!(undone["district"]["street"]["anchors"][0][0], 15);
    let mut thin = band(
        "远林",
        [122, 4, 135, 12],
        json!({"kind":"forest","density":0}),
    );
    thin["op"]["area"]["id"] = json!(5);
    let clear = apply(&mut remote, thin);
    assert!(remote_logs.iter().all(|p| {
        !clear["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .contains(p)
    }));
    let western = |data: &Value| {
        data["worldProject"]["changed"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c[0][0].as_i64().unwrap() < 32)
            .cloned()
            .collect::<Vec<_>>()
    };
    assert_eq!(western(&clear), western(&undone));
}
#[test]
#[ignore = "requires generated OWF_LANDMASS_FIXTURES"]
fn anvil() {
    exercise(false)
}
#[test]
#[ignore = "requires generated OWF_LANDMASS_FIXTURES"]
fn bedrock() {
    exercise(true)
}
