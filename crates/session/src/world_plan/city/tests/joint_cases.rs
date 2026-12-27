use super::*;
mod replay;
pub(super) fn sample() -> Value {
    serde_json::from_str(include_str!(
        "../../../../../../contracts/world-joint.example.json"
    ))
    .unwrap()
}
fn city(v: &Value) -> Value {
    let out = compute(v).unwrap();
    assert_eq!(out["valid"], true, "{}", out["joint"]["alternatives"]);
    out
}
fn loading_bay() -> Value {
    let mut v = sample();
    let c = &mut v["city"];
    let blocks = (0..5)
        .flat_map(|z| (0..9).map(move |x| [x, 0, z, 0]))
        .collect::<Vec<_>>();
    c["assets"] = json!([{"id":"grocer","version":1,"digest":"delivery-v1","name":"双入口临街商铺","size":[9,5,5],
        "entrance":{"local":[4,0,0],"face":"-Z"},"palette":["minecraft:stone_bricks"],"blocks":blocks}]);
    let joint = &mut c["joint"];
    joint["program"][3]["assetId"] = json!("grocer");
    joint["program"][3]["version"] = json!(1);
    joint["assets"] = json!([{"schema":1,"assetId":"grocer","version":1,"digest":"delivery-v1","use":"shop","entrances":[
        {"id":"front","local":[4,0,0],"face":"-Z","purpose":"customer","width":1,"height":2},
        {"id":"stock","local":[7,0,0],"face":"-Z","purpose":"freight","width":1,"height":3}
    ]}]);
    joint["relations"].as_array_mut().unwrap().push(json!({"id":"stock-route","objectId":"r1-shop","kind":"freightOutside","required":true,"entranceId":"stock"}));
    v
}

#[test]
fn freight_uses_a_distinct_curb_and_rechecks_its_actual_headroom() {
    let v = loading_bay();
    let stop = Stop::default();
    let result = city(&v);
    let report = &result["joint"];
    let shop = report["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|o| o["id"] == "r1-shop")
        .unwrap();
    let path = |i: usize| shop["doors"][i]["path"].as_array().unwrap();
    assert_ne!(path(0).last(), path(1).last());
    let delivery = report["routes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["kind"] == "freight")
        .unwrap();
    let line: Vec<Pos> = serde_json::from_value(delivery["path"].clone()).unwrap();
    assert_eq!(json!(line[0]), shop["doors"][1]["at"]);
    assert!(
        path(0)
            .iter()
            .take(1)
            .all(|p| !delivery["path"].as_array().unwrap().contains(p))
    );
    let solution = PlanCache::default().solve(doc(&v), &stop).unwrap();
    let mut volume = solution.volume(&stop).unwrap();
    let evidence = solution.city.as_ref().unwrap().joint.as_ref().unwrap();
    joint::verify_final(evidence, &volume, &stop).unwrap();
    let mut ceiling = line[line.len() / 2];
    ceiling[1] += 3;
    volume.grid.insert(ceiling, 1);
    assert!(joint::verify_final(evidence, &volume, &stop).is_err());
    let mut scoped = v.clone();
    let front: Pos = serde_json::from_value(shop["doors"][0]["at"].clone()).unwrap();
    let loading = line[0];
    let side = if loading[0] > front[0] {
        "+X"
    } else if loading[0] < front[0] {
        "-X"
    } else if loading[2] > front[2] {
        "+Z"
    } else {
        "-Z"
    };
    scoped["city"]["joint"]["relations"][3]["side"] = json!(side);
    let restricted = city(&scoped);
    assert_eq!(restricted["joint"]["relations"][3]["status"], "met");
    scoped["city"]["joint"]["relations"][3]["kind"] = json!("outdoor");
    assert!(compute(&scoped).is_err());
    let mut repeated = v.clone();
    repeated["city"]["joint"]["relations"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"another-instruction","objectId":"r1-shop","kind":"freightOutside","required":true,
        }));
    let verified = city(&repeated);
    let allocated = verified["joint"]["routes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "freight")
        .map(|t| t["demand"].as_u64().unwrap())
        .sum::<u64>();
    assert_eq!(
        allocated, 4,
        "a second constraint must not duplicate supply traffic"
    );
    let mut missing = v.clone();
    missing["city"]["joint"]["relations"][3]["entranceId"] = json!("not-marked");
    assert_eq!(compute(&missing).unwrap()["valid"], false);
}
#[test]
fn harbor_geometry() {
    let v = sample();
    let result = city(&v);
    let joint = &result["joint"];
    assert_eq!(joint["rules"], "owf-joint-2");
    let routes = joint["routes"].as_array().unwrap();
    assert_eq!(joint["alternatives"].as_array().unwrap().len(), 3);
    let visitor_trips = routes
        .iter()
        .filter(|r| {
            r["to"] == "r1-market" && matches!(r["kind"].as_str(), Some("plaza" | "direct"))
        })
        .collect::<Vec<_>>();
    assert_eq!(visitor_trips.len(), 2);
    assert_ne!(visitor_trips[0]["doorId"], visitor_trips[1]["doorId"]);
    assert_eq!(
        visitor_trips
            .iter()
            .map(|t| t["demand"].as_u64().unwrap())
            .sum::<u64>(),
        54
    );
    let mut ends = vec![];
    for kind in ["indoor", "outdoor", "removed"] {
        let path = routes.iter().find(|r| r["kind"] == kind).unwrap()["path"]
            .as_array()
            .unwrap();
        ends.push((path.first(), path.last()));
        assert!(path.len() >= 10);
    }
    assert!(ends.windows(2).all(|w| w[0] == w[1]));
    let through = routes
        .iter()
        .filter(|t| matches!(t["kind"].as_str(), Some("indoor" | "outdoor" | "removed")))
        .map(|t| t["demand"].as_u64().unwrap())
        .sum::<u64>();
    assert_eq!(
        through, 18,
        "three independent proofs have one shared demand"
    );
    for a in joint["alternatives"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|a| a["valid"] == true)
    {
        let m = &a["metrics"];
        assert_eq!(m["throughTrips"], through);
        assert_eq!(
            m["reachable"].as_u64().unwrap() + m["unreachable"].as_u64().unwrap(),
            126
        );
    }
    assert!(
        joint["objects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["level"] == "L1" && o["doors"][0]["reserved"] == true)
    );
    assert!(
        joint["relations"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["status"] == "met"),
        "{}",
        joint["relations"]
    );
    let _ = blueprint(doc(&v), &Stop::default()).unwrap();
}
fn fixture(sealed: bool) -> Value {
    let mut d = sample();
    let asset: Value = serde_json::from_str(include_str!(
        "../../../../../../contracts/world-joint-assets.example.json"
    ))
    .unwrap();
    let c = &mut d["city"];
    c["assets"] = json!([asset["asset"]]);
    c["joint"]["assets"] = json!([asset["meta"]]);
    c["joint"]["program"][0]["assetId"] = asset["asset"]["id"].clone();
    c["joint"]["program"][0]["version"] = json!(1);
    if sealed {
        let blocks = c["assets"][0]["blocks"].as_array_mut().unwrap();
        blocks.extend([json!([1, 9, 10, 0]), json!([1, 10, 10, 0])]);
    }
    d
}
#[test]
fn only_an_exact_valid_request_reuses_the_last_joint_layout() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let get = |v: &Value| {
        let out = cache.map(doc(v), &stop).unwrap();
        serde_json::to_value(out).unwrap()["city"].clone()
    };
    let base = sample();
    let original = get(&base);
    assert_eq!(cache.joint_hits(), 0);
    assert_eq!(get(&base), original);
    assert_eq!(cache.joint_hits(), 1);
    cache.blueprint(doc(&base), &stop).unwrap();
    assert_eq!(cache.joint_hits(), 2);
    let mut changed = base.clone();
    changed["city"]["joint"]["protected"] = json!([[[52, 63, 53], [54, 75, 54]]]);
    let shifted = get(&changed);
    assert_ne!(shifted["joint"]["digest"], original["joint"]["digest"]);
    assert_eq!(cache.joint_hits(), 2);
    assert_eq!(get(&base), original);
    assert_eq!(cache.joint_hits(), 2, "only the last city can be resident");
    let mut new_seed = base.clone();
    new_seed["seed"] = json!(1899);
    assert_eq!(get(&new_seed), compute(&new_seed).unwrap());
    let cancelled = Stop::default();
    cancelled.cancel();
    assert!(cache.map(doc(&base), &cancelled).is_err());
    assert_eq!(get(&new_seed), compute(&new_seed).unwrap());
    assert_eq!(cache.joint_hits(), 3);
    let opened = fixture(false);
    assert_eq!(get(&opened), city(&opened));
    let blocked = fixture(true);
    for _ in 0..2 {
        let approval = get(&blocked);
        assert_eq!(
            approval["joint"]["approvals"][0]["cells"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(cache.blueprint(doc(&blocked), &stop).is_err());
    }
    assert_eq!(cache.joint_hits(), 3, "approval gates must be reevaluated");
}

#[test]
fn sealed_market_needs_fresh_approval_before_real_export() {
    let original = fixture(true);
    let result = city(&original);
    let check = &result["joint"]["approvals"][0];
    assert_eq!(check["cells"].as_array().unwrap().len(), 2);
    assert_eq!(result["joint"]["changes"].as_array().unwrap().len(), 2);
    assert!(
        blueprint(doc(&original), &Stop::default())
            .err()
            .unwrap()
            .contains("先核对")
    );
    let mut approved = original.clone();
    approved["city"]["joint"]["approvals"] = json!([{"id":check["id"],"digest":check["digest"]}]);
    blueprint(doc(&approved), &Stop::default()).unwrap();
    let mut different = approved.clone();
    different["seed"] = json!(63825);
    let rejected = compute(&different).unwrap();
    assert_eq!(rejected["valid"], false);
    assert_eq!(original["city"]["assets"], approved["city"]["assets"]);
    assert!(original["city"]["joint"].get("approvals").is_none());
}
#[test]
fn no_guessing_another_door_or_ignoring_a_mandatory_relation() {
    let mut d = fixture(false);
    d["city"]["joint"]["assets"][0]["entrances"]
        .as_array_mut()
        .unwrap()
        .pop();
    let bad = compute(&d).unwrap();
    assert_eq!(bad["valid"], false);
    assert!(
        bad["joint"]["relations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["status"] == "conflict" && r["at"].as_array().unwrap().len() == 3)
    );
    assert!(bad["issues"][0]["at"].is_array());
    assert!(bad["joint"]["routes"].as_array().unwrap().is_empty());
}
#[test]
fn stale_candidate_unsupported_recipe_and_wrong_permissions_are_refused() {
    let mut v = fixture(false);
    let spec = &mut v["city"]["joint"];
    spec["selected"] = json!({"strategy":"split","digest":"0".repeat(64)});
    assert!(compute(&v).unwrap_err().contains("重新比较"));
    for kind in 0..6 {
        let mut v = fixture(false);
        let s = &mut v["city"]["joint"];
        match kind {
            0 => s["assets"][0]["entrances"][0]["face"] = json!("+Z"),
            1 => s["assets"][0]["entrances"][1]["id"] = json!("lower"),
            2 => s["assets"][0]["entrances"][0]["height"] = json!(9),
            3 => s["protected"] = json!([[[0, 0, 0], [64, 5, 4]]]),
            4 => s["program"][1]["id"] = json!("r1-market"),
            _ => s["version"] = json!(99),
        }
        assert!(compute(&v).is_err());
    }
}
fn action(v: &mut Value, old: &Value, n: usize, key: &str, value: Value) {
    let preview = &old["joint"];
    let selected = preview["alternatives"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == preview["selected"])
        .unwrap();
    let s = &mut v["city"]["joint"];
    s["local"] = json!({"program":s["program"],"focus":s["program"][n]["id"],"strategy":selected["strategy"],"digest":preview["digest"]});
    s["program"][n][key] = value;
}
#[test]
fn local_adjustment_matches_actual_voxels_and_leaves_other_objects_untouched() {
    let mut v = sample();
    let before = city(&v);
    let old = before["joint"]["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == "r1-tavern")
        .unwrap();
    let face = if old["doors"][0]["face"] == "+X" {
        "-Z"
    } else {
        "+X"
    };
    action(&mut v, &before, 1, "facing", json!(face));
    let solved = city(&v);
    let new = &solved["joint"];
    let changes = new["changes"].as_array().unwrap();
    assert!(!changes.is_empty());
    assert!(
        changes
            .iter()
            .all(|v| v["owner"] == "r1-tavern" && v["before"] != v["after"])
    );
    assert_eq!(new["alternatives"][0]["metrics"]["unrelatedChanges"], 0);
    let in_use = new["objects"].as_array().unwrap();
    for o in before["joint"]["objects"].as_array().unwrap() {
        let after = in_use.iter().find(|n| n["id"] == o["id"]).unwrap();
        if o["id"] != "r1-tavern" {
            assert_eq!(o, after);
        } else {
            assert_eq!(after["doors"][0]["face"], face);
            assert_eq!(after["origin"], old["origin"]);
        }
    }
    let mut bad = v.clone();
    bad["city"]["joint"]["program"][2]["state"] = json!("removed");
    assert!(compute(&bad).unwrap_err().contains("同一建筑"));
    bad = v.clone();
    bad["seed"] = json!(1234);
    assert!(compute(&bad).is_err());
}
#[test]
fn shutter_then_remove_the_hall_and_recheck_original_outside_addresses() {
    let mut v = sample();
    let mut map = city(&v);
    let route = |m: &Value| {
        m["joint"]["routes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["kind"] == "outdoor")
            .unwrap()["path"]
            .clone()
    };
    let original = route(&map);
    for state in ["closed", "removed"] {
        action(&mut v, &map, 0, "state", json!(state));
        map = city(&v);
        let back = route(&map);
        assert_eq!(original[0], back[0]);
        assert_eq!(
            original.as_array().unwrap().last(),
            back.as_array().unwrap().last()
        );
        assert!(
            !map["joint"]["routes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["kind"] == "indoor")
        );
        let active = if state == "removed" {
            "removed"
        } else {
            "outdoor"
        };
        let outside = map["joint"]["routes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["kind"] == active)
            .unwrap();
        assert_eq!(outside["demand"], 18);
        if state == "removed" {
            assert!(!map["joint"]["changes"].as_array().unwrap().is_empty());
        }
    }
}
#[test]
fn compiled_mesh_fails_when_the_stair_or_door_is_physically_blocked() {
    let stop = Stop::default();
    let solution = PlanCache::default().solve(doc(&sample()), &stop).unwrap();
    let volume = solution.volume(&stop).unwrap();
    let report = solution.city.unwrap();
    let views = report.joint.as_ref().unwrap();
    let (upper, stairs) = {
        let info = serde_json::to_value(views).unwrap();
        let top: Pos =
            serde_json::from_value(info["objects"][0]["doors"][1]["at"].clone()).unwrap();
        let path: Vec<Pos> = serde_json::from_value(info["routes"][0]["path"].clone()).unwrap();
        (top, path)
    };
    let mut cut = volume.clone();
    cut.grid.remove(stairs[stairs.len() / 2]);
    assert!(joint::verify_final(views, &cut, &stop).is_err());
    let mut blocked = volume;
    blocked.grid.insert([upper[0], upper[1] + 1, upper[2]], 1);
    assert!(joint::verify_final(views, &blocked, &stop).is_err());
}
