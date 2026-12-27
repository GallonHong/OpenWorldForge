//! Real foreground + district pulls over W05 Anvil sections. No local map.
use owf_session::{
    editing::{Editor, streaming::Source},
    world_browser::Browser,
};
use serde_json::{Value, json};
#[path = "fixtures/warehouse.rs"]
mod fixture;
use fixture::{frame, warehouse};

struct World {
    b: Browser,
    edit: Editor,
    front: Value,
    body: Vec<u8>,
    extra: Value,
    west: Vec<u8>,
}
impl World {
    fn open() -> Self {
        let (all, bytes) = warehouse();
        let b = Browser::default();
        b.open(&frame(
            json!({"generation":1,"bedrock":false,"files":[]}),
            &[],
        ))
        .unwrap();
        // CX 1 foreground includes only the eastern column. The selected
        // neighbouring pair crosses X=0; both rows have unrelated entities.
        let mut front = vec![];
        let mut extra = vec![];
        let mut body = vec![];
        let mut west = vec![];
        let mut start = 0;
        for slot in all.as_array().unwrap() {
            let end = start + slot[1].as_u64().unwrap() as usize;
            if slot[0][0] == 0 {
                front.push(slot);
                body.extend(&bytes[start..end]);
            } else if slot[0][1] == 32 {
                extra.push(slot);
                west.extend(&bytes[start..end]);
            }
            start = end;
        }
        b.window(&frame(
            json!({"generation":2,"token":1,"center":[1,32],"mesh":false,"records":front}),
            &body,
        ))
        .unwrap();
        let volume = b.editable_window(1, 2, [1, 32]).unwrap();
        let source = Source {
            source_id: "c".repeat(64),
            name: "W05".into(),
            bedrock: false,
            data_version: 3465,
        };
        let (mut edit, _) = Editor::world_window(None, source, [1, 32], Some(volume)).unwrap();
        edit.bind_world_window(Some([1, 2]));
        Self {
            b,
            edit,
            body,
            front: json!(front),
            extra: json!(extra),
            west,
        }
    }
    fn prepare(&self, g: u64, y: i32) -> Result<(), &'static str> {
        let mut body = self.body.clone();
        body.extend(&self.west);
        let response=self.b.window(&frame(json!({"generation":g,"token":1,"mesh":false,"center":[1,32],"records":self.front,"district":self.extra,"prepareGroup":true,
        "extract":{"generation":2,"bounds":[[-1,64,513],[0,y,513]],"observe":true,"geometry":true,"mode":"lossless","subtract":[]}}),&body))?;
        assert!(response.observation.unwrap().is_ok());
        Ok(())
    }
    fn go(&mut self, action: Value, key: Option<u64>) -> Result<Value, &'static str> {
        let result = self.edit.run_window_action(
            self.edit.token(),
            serde_json::from_value(action).unwrap(),
            None,
            &self.b,
            key.map(|g| [1, 2, g]),
        )?;
        Ok(serde_json::to_value(result.edit.unwrap()).unwrap())
    }
    fn archive(&mut self) -> Vec<u8> {
        self.edit.export(self.edit.token()).unwrap()
    }
}
fn start() -> Value {
    json!({"action":"group","op":{"kind":"start","cells":[[-1,64,513],[0,64,513]]}})
}
fn transform() -> Value {
    json!({"action":"group","op":{"kind":"transform","cells":[[-1,64,513],[0,64,513]],"delta":[0,2,0],"rotation":0,"copy":false}})
}

#[test]
fn the_same_browser_and_exact_group_are_required_and_unknown_pages_stay_unknown() {
    let mut w = World::open();
    let before = w.archive();
    assert!(w.go(start(), None).is_err());
    assert!(w.prepare(3, 80).is_err());
    w.prepare(4, 64).unwrap();
    assert!(w.go(transform(), Some(4)).is_err());
    w.edit.bind_world_window(Some([9, 2]));
    assert!(w.go(start(), Some(4)).is_err());
    w.edit.bind_world_window(Some([1, 2]));
    w.b.cancel(4).unwrap();
    assert!(w.go(start(), Some(4)).is_err());
    w.prepare(5, 64).unwrap();
    w.prepare(6, 64).unwrap();
    assert!(w.go(start(), Some(5)).is_err());
    assert_eq!(before, w.archive());
    let result = w.go(start(), Some(6)).unwrap();
    assert_eq!(result["cursor"], 1);
    assert_eq!(result["groups"][0]["cells"].as_array().unwrap().len(), 2);
    let bytes = w.archive();
    let (mut reopened, _) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
    let undo = reopened
        .run(
            reopened.token(),
            serde_json::from_value(json!({"action":"undo"})).unwrap(),
        )
        .unwrap();
    assert!(undo.edit.unwrap().groups.is_empty());
    assert_eq!(
        reopened
            .run(
                reopened.token(),
                serde_json::from_value(json!({"action":"redo"})).unwrap()
            )
            .unwrap()
            .edit
            .unwrap()
            .groups[0]
            .cells
            .len(),
        2
    );
}

#[test]
fn preview_is_disposable_and_commit_retains_the_previously_painted_cell() {
    let mut w = World::open();
    w.go(json!({"action":"preview","stroke":{"min":[0,64,513],"max":[0,64,513],"brush":{"id":"minecraft:gold_block"}}}),None).unwrap();
    w.go(json!({"action":"commit"}), None).unwrap();
    let before = w.archive();
    w.prepare(3, 66).unwrap();
    let preview = w.go(transform(), Some(3)).unwrap();
    assert!(preview["pending"].as_u64().unwrap() > 0);
    assert_eq!(preview["worldProject"]["backups"], json!([[1, 32]]));
    w.b.cancel(3).unwrap();
    assert!(w.go(json!({"action":"commit"}), None).is_err());
    w.go(json!({"action":"cancel"}), None).unwrap();
    assert_eq!(before, w.archive());
    w.prepare(4, 66).unwrap();
    w.go(transform(), Some(4)).unwrap();
    let after = w.go(json!({"action":"commit"}), None).unwrap();
    assert_eq!(after["cursor"], 2);
    let world = &after["worldProject"];
    let moved = world["overrides"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p[0] == json!([0, 66, 513]))
        .unwrap();
    assert_eq!(
        world["palette"][moved[1].as_u64().unwrap() as usize]["id"],
        "minecraft:gold_block"
    );
    let (mut restored, view) = Editor::open(w.archive(), i32::MIN, i32::MAX).unwrap();
    assert_eq!(view.edit.unwrap().groups[0].cells.len(), 2);
    let undo = restored
        .run(
            restored.token(),
            serde_json::from_value(json!({"action":"undo"})).unwrap(),
        )
        .unwrap();
    assert_eq!(undo.edit.unwrap().world_project.unwrap().overrides.len(), 1);
}

#[path = "../../formats/tests/fixtures/leveldb.rs"]
mod db;

#[test]
fn bedrock_pages_are_decoded_from_the_pinned_db_and_can_be_restored_offline() {
    use owf_formats::structure::{NbtRoot, NbtValue as N, write_le_root};
    let mut bytes = vec![9, 1, 4, 0];
    bytes.extend(
        write_le_root(&NbtRoot {
            name: String::new(),
            entries: vec![
                ("name".into(), N::String("minecraft:stone".into())),
                ("states".into(), N::Compound(vec![])),
                ("version".into(), N::Int(18_087_969)),
            ],
        })
        .unwrap(),
    );
    let files =
        db::files(&[1, 2].map(|x| (vec![x, 0, 0, 0, 0, 0, 0, 0, 47, 4], Some(bytes.clone()))));
    let header = files.iter().map(|(k, v)| (k, v.len())).collect::<Vec<_>>();
    let db = files.values().flatten().copied().collect::<Vec<_>>();
    let b = Browser::default();
    b.open(&frame(
        json!({"generation":1,"bedrock":true,"files":header}),
        &db,
    ))
    .unwrap();
    b.window(&frame(
        json!({"generation":2,"token":1,"center":[0,0],"mesh":false,"records":[]}),
        &[],
    ))
    .unwrap();
    let volume = b.editable_window(1, 2, [0, 0]).unwrap();
    let source = Source {
        source_id: "d".repeat(64),
        name: "W05".into(),
        bedrock: true,
        data_version: 18087969,
    };
    let (mut edit, _) = Editor::world_window(None, source, [0, 0], Some(volume)).unwrap();
    edit.bind_world_window(Some([1, 2]));
    let bounds = [[31, 79, 0], [32, 79, 0]];
    let frame = frame(
        json!({"generation":3,"token":1,"center":[0,0],"mesh":false,"records":[],"district":[],"prepareGroup":true,
      "extract":{"generation":2,"bounds":bounds,"observe":true,"geometry":true,"mode":"lossless","subtract":[]}}),
        &[],
    );
    assert!(b.window(&frame).unwrap().observation.unwrap().is_ok());
    let action =
        serde_json::from_value(json!({"action":"group","op":{"kind":"start","cells":bounds}}))
            .unwrap();
    edit.run_window_action(edit.token(), action, None, &b, Some([1, 2, 3]))
        .unwrap();
    b.close(1).unwrap();
    let restored = Editor::open(edit.export(edit.token()).unwrap(), i32::MIN, i32::MAX)
        .unwrap()
        .1;
    let result = restored.edit.unwrap();
    assert_eq!(result.groups[0].cells, bounds);
    assert!(result.world_project.unwrap().source.bedrock);
}

#[test]
fn modified_extra_record_does_not_replace_the_projects_saved_original() {
    let mut w = World::open();
    w.prepare(3, 64).unwrap();
    w.go(start(), Some(3)).unwrap();
    let before = w.archive();
    // The published chunk is unchanged but the extra chunk has been altered.
    let needle = b"minecraft:stone";
    let offset = w
        .west
        .windows(needle.len())
        .position(|v| v == needle)
        .unwrap();
    w.west[offset..offset + needle.len()].copy_from_slice(b"minecraft:glass");
    w.prepare(4, 66).unwrap();
    let action = json!({"action":"group","op":{"kind":"transform","id":1,"delta":[0,2,0],"rotation":0,"copy":false}});
    let err = w.go(action, Some(4)).unwrap_err();
    assert!(err.contains("已经变化"));
    assert_eq!(before, w.archive());
}

#[test]
fn adding_a_western_member_requires_a_verified_page_and_creates_no_overrides() {
    let mut w = World::open();
    let start = w
        .go(
            json!({"action":"group","op":{"kind":"start","cells":[[0,64,513]]}}),
            None,
        )
        .unwrap();
    assert_eq!(start["activeGroup"], 1);
    let add = json!({"action":"group","op":{"kind":"add","id":1,"cells":[[-1,64,513]]}});
    assert!(w.go(add.clone(), None).is_err());
    let mut all = w.body.clone();
    all.extend(&w.west);
    let req = frame(
        json!({"generation":3,"token":1,"mesh":false,"center":[1,32],"records":w.front,"district":w.extra,"prepareGroup":true,
        "extract":{"generation":2,"bounds":[[-1,64,513],[-1,64,513]],"observe":true,"geometry":true,"mode":"lossless","subtract":[]}}),
        &all,
    );
    assert!(w.b.window(&req).unwrap().observation.unwrap().is_ok());
    let joined = w.go(add, Some(3)).unwrap();
    assert_eq!(joined["groups"][0]["cells"].as_array().unwrap().len(), 2);
    assert_eq!(joined["worldProject"]["overrides"], json!([]));
    assert_eq!(joined["worldProject"]["changed"], json!([]));
    let undo = w.go(json!({"action":"undo"}), None).unwrap();
    assert_eq!(undo["groups"][0]["cells"], json!([[0, 64, 513]]));
    let redo = w.go(json!({"action":"redo"}), None).unwrap();
    assert_eq!(redo["groups"][0]["cells"], joined["groups"][0]["cells"]);
}
