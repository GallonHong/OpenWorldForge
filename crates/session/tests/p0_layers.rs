use owf_session::world_browser::Browser;
use serde_json::json;

#[path = "fixtures/warehouse.rs"]
mod fixture;
use fixture::{frame, warehouse};

#[test]
fn cut_only_changes_preview_and_failed_navigation_retains_published_source() {
    let (records, body) = warehouse();
    let browser = Browser::default();
    browser
        .open(&frame(
            json!({"generation":1,"bedrock":false,"files":[]}),
            &[],
        ))
        .unwrap();
    let preview = |generation, y: Option<i32>| {
        browser
            .window(&frame(
                json!({"generation":generation,"token":1,"mesh":true,
               "meshY":y,"center":[0,32],"records":records}),
                &body,
            ))
            .unwrap()
    };
    let extract = |generation, published| {
        let result = browser
            .window(&frame(
                json!({"generation":generation,"token":1,"mesh":false,
               "center":[0,32],"records":records,"extract":{"generation":published,
               "bounds":[[-2,64,510],[2,65,514]],"subtract":[]}}),
                &body,
            ))
            .unwrap()
            .extraction
            .unwrap()
            .unwrap();
        serde_json::to_value(result).unwrap()
    };
    let surface = serde_json::to_value(preview(2, None)).unwrap();
    let before = extract(3, 2);
    let slice = serde_json::to_value(preview(4, Some(64))).unwrap();
    assert_eq!(surface["preview"]["max"][1], 65);
    assert_eq!(slice["preview"]["max"][1], 64);
    assert_eq!(surface["tiles"], slice["tiles"]);
    assert_eq!(slice["tiles"][4]["openY"].as_array().unwrap().len(), 256);
    assert_eq!(before["entities"].as_array().unwrap().len(), 2);
    assert_eq!(before, extract(5, 4));
    assert!(preview(6, Some(48)).preview.is_none());
    let empty = browser
        .window(&frame(
            json!({"generation":7,"token":1,"mesh":true,
            "keepOnEmpty":true,"center":[8,32],"records":[]}),
            &[],
        ))
        .unwrap();
    assert!(empty.preview.is_none());
    assert_eq!(before, extract(8, 4));
}
