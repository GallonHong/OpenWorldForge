use super::*;
use crate::world_plan::PlanCache;
use owf_world::terrain::Surface;
use serde_json::{Value, json};

fn base() -> Value {
    json!({"version":1,"seed":1898,"regions":[],"nature":{"bindings":[],"locks":[],"keep":[],"reeds":100}})
}
fn rect(x: i32, z: i32, w: i32, d: i32) -> Value {
    json!([[x, z], [x + w, z], [x + w, z + d], [x, z + d]])
}
fn area(id: u32, kind: &str, outer: Value) -> Value {
    json!({"id":id,"name":kind,"kind":kind,"outer":outer,"holes":[],"boundary":"exact",
        "feather":0,"deviation":0,"height":22,"density":88,"depth":4,"level":66,"enabled":true,"seed":id})
}
fn west() -> Value {
    let mut doc = base();
    doc["regions"] = json!([
        area(1, "mountain", rect(-20, -49, 22, 27)),
        area(2, "forest", rect(-59, -36, 47, 38)),
        area(3, "forest", rect(-18, -36, 17, 12)),
        area(4, "lake", rect(-55, 8, 23, 18)),
        area(5, "reserve", rect(-49, 19, 12, 15))
    ]);
    doc["regions"][1]["holes"] = json!([rect(-44, -29, 7, 8)]);
    doc["regions"][2]["density"] = json!(90);
    doc["regions"][3]["feather"] = json!(4);
    doc["nature"]["bindings"] = json!([{"forest":3,"mountain":1,"origin":[-20,-49]}]);
    doc
}
fn path(mode: &str, x: i32, y: i32, z: i32) -> Value {
    json!({"points":[[x,y,z],[x+9,y,z]],"radius":1,"curve":"smooth","mode":mode,"clearance":3,"material":"andesite"})
}
fn open(v: &Value) -> Document {
    serde_json::from_slice(&serde_json::to_vec(v).unwrap()).unwrap()
}

#[test]
fn west_bank_keeps_its_clearings_and_nonmoving_tree_and_recomputes_the_shore() {
    let stop = Stop::default();
    let cache = PlanCache::default();
    let mut doc = west();
    let initial = cache.solve(open(&doc), &stop).unwrap();
    let original = initial.nature.as_ref().unwrap();
    assert!(original.conflicts.is_empty());
    assert!(!original.reeds.is_empty());
    assert!(
        original.risks.is_empty(),
        "{} low banks",
        original.risks.len()
    );
    let pinned = initial
        .cells
        .iter()
        .enumerate()
        .find(|(i, c)| c.tree && pos(*i)[0] < -53 && pos(*i)[1] > -18)
        .unwrap();
    let [x, z] = pos(pinned.0);
    doc["nature"]["keep"] = json!([[x, pinned.1.surface.unwrap().ground(), z]]);
    doc["regions"][0]["outer"] = rect(-52, -49, 22, 27);
    let moved = cache.solve(open(&doc), &stop).unwrap();
    let cold = PlanCache::default().solve(open(&doc), &stop).unwrap();
    assert_eq!(moved.cells, cold.cells);
    assert!(moved.stats.reused_pages > 0 && moved.stats.recomputed_pages > 0);
    let report = moved.nature.as_ref().unwrap();
    assert_eq!(report.pinned, [pinned.0]);
    assert_eq!(moved.cells[pinned.0], *pinned.1);
    assert!(report.conflicts.is_empty());
    assert_ne!(report.reeds, original.reeds);
    assert_eq!(report.reeds, cold.nature.as_ref().unwrap().reeds);
    assert!(initial.cells[index([-6, -30]).unwrap()].forest);
    assert!(!moved.cells[index([-6, -30]).unwrap()].forest);
    assert!(moved.cells[index([-50, -34]).unwrap()].forest);
    let volume = moved.volume(&stop).unwrap();
    for &i in &report.reeds {
        let [x, z] = pos(i);
        let y = moved.cells[i].surface.unwrap().ground();
        let id = *volume.grid.get([x, y + 1, z]).unwrap();
        assert_eq!(volume.states[id as usize].name(), "sugar_cane");
        assert!(sides([x, z]).any(|j| moved.cells[j].surface.unwrap().water() == Some(y)));
    }
    for x in -44..-37 {
        for z in -29..-21 {
            let i = index([x, z]).unwrap();
            assert!(!moved.cells[i].tree && !moved.cells[i].forest);
            assert!(!report.reeds.contains(&i));
        }
    }
    doc["nature"]["locks"] = json!([5]);
    let locked = cache.map(open(&doc), &stop).unwrap();
    assert!(locked.nature.unwrap().conflicts[0].contains("锁定广场"));
    assert!(
        cache
            .mesh(open(&doc), &stop)
            .is_err_and(|e| e.contains("锁定广场"))
    );
    assert!(
        cache
            .blueprint(open(&doc), &stop)
            .is_err_and(|e| e.contains("锁定广场"))
    );
    doc["nature"]["locks"] = json!([]);
    assert_eq!(cache.solve(open(&doc), &stop).unwrap().cells, moved.cells);
}

#[test]
fn tunnel_is_an_open_local_air_volume_moving_it_restores_the_original_rock() {
    let stop = Stop::default();
    let mut draft = base();
    let mut cells = (0..SIDE * SIDE)
        .map(|i| LandscapeColumn {
            surface: Some(Surface::new(if pos(i)[0] < 0 { 64 } else { 76 }, None).unwrap()),
            step: Some(0),
            ..Default::default()
        })
        .collect::<Vec<_>>();
    let preview = |v: &Value, c: &mut [LandscapeColumn]| {
        apply(prepare(&mut open(v)).unwrap(), c, &stop)
            .unwrap()
            .unwrap()
    };
    draft["nature"]["sweep"] = path("cut", -3, 68, 0);
    let report = preview(&draft, &mut cells);
    assert!(report.conflicts.is_empty());
    assert_eq!(report.cut, 36);
    let cut = volume(&cells, Some(&report), &stop).unwrap();
    assert!(cut.grid.get([2, 68, 0]).is_none());
    assert!(cut.grid.get([2, 76, 0]).is_some());
    draft["nature"]["sweep"] = path("cut", -3, 68, 4);
    let moved = preview(&draft, &mut cells);
    let second = volume(&cells, Some(&moved), &stop).unwrap();
    assert!(second.grid.get([2, 68, 0]).is_some());
    assert!(second.grid.get([2, 68, 4]).is_none());
    draft["nature"]["sweep"] = path("fill", -30, 65, 0);
    let fill = preview(&draft, &mut cells);
    assert_eq!(fill.filled, 42);
    let added = volume(&cells, Some(&fill), &stop).unwrap();
    let id = *added.grid.get([-29, 65, 0]).unwrap();
    assert_eq!(added.states[id as usize].name(), "andesite");
    assert!(added.grid.get([2, 68, 4]).is_some());
    for (x, y, mode) in [
        (-30, 70, "fill"),
        (-64, 68, "cut"),
        (-3, 64, "cut"),
        (-3, 62, "cut"),
    ] {
        draft["nature"]["sweep"] = path(mode, x, y, 0);
        let failed = preview(&draft, &mut cells);
        assert!(!failed.conflicts.is_empty());
        assert!(failed.changes.is_empty());
        assert!(volume(&cells, Some(&failed), &stop).is_err());
    }
    draft["nature"]["sweep"] = path("cut", -3, 68, 0);
    let middle = index([3, 0]).unwrap();
    cells[middle].protected = true;
    assert!(!preview(&draft, &mut cells).conflicts.is_empty());
    cells[middle].protected = false;
    cells[middle].road = true;
    assert!(!preview(&draft, &mut cells).conflicts.is_empty());
    cells[middle].road = false;
    cells[middle].surface = Some(Surface::new(65, Some(68)).unwrap());
    assert!(!preview(&draft, &mut cells).conflicts.is_empty());
}

#[test]
fn index_does_not_wrap() {
    assert_eq!(index([-64, -64]), Some(0));
    assert_eq!(index([63, 63]), Some(16383));
    assert_eq!(index([64, 0]), None);
    assert_eq!(index([0, -65]), None);
}

#[test]
fn bound_holes_move_with_the_ridge_while_retained_roots_survive_forest_removal() {
    let stop = Stop::default();
    let cache = PlanCache::default();
    let mut doc = west();
    doc["regions"][2]["holes"] = json!([rect(-15, -35, 5, 3)]);
    let initial = cache.solve(open(&doc), &stop).unwrap();
    let (slot, c) = initial
        .cells
        .iter()
        .enumerate()
        .find(|(i, c)| {
            let [x, z] = pos(*i);
            c.tree && x < -53 && z > -18
        })
        .unwrap();
    let [x, z] = pos(slot);
    let y = c.surface.unwrap().ground();
    doc["nature"]["keep"] = json!([[x, y, z]]);
    doc["regions"][0]["outer"] = rect(-52, -49, 22, 27);
    let mut working = open(&doc);
    let prepared = prepare(&mut working).unwrap();
    assert!(protected(&prepared, [x, z]));
    assert_eq!(working.regions[1].outer[0], [-59, -36]);
    assert_eq!(working.regions[1].holes[0][0], [-44, -29]);
    assert_eq!(working.regions[2].outer[0], [-50, -36]);
    assert_eq!(working.regions[2].holes[0][0], [-47, -35]);
    let shifted = cache.solve(open(&doc), &stop).unwrap();
    for x in -47..-42 {
        for z in -35..-32 {
            let opening = shifted.cells[index([x, z]).unwrap()];
            assert!(!opening.forest && !opening.tree);
        }
    }
    doc["regions"][1]["enabled"] = json!(false);
    let retained = cache.solve(open(&doc), &stop).unwrap();
    assert!(retained.cells[slot].tree && !retained.cells[slot].forest);
    let world = retained.volume(&stop).unwrap();
    let id = *world.grid.get([x, y + 1, z]).unwrap();
    assert_eq!(world.states[id as usize].name(), "oak_log");
    let mut unpinned = doc.clone();
    unpinned["nature"]["keep"] = json!([]);
    assert!(!cache.solve(open(&unpinned), &stop).unwrap().cells[slot].tree);
    doc["regions"]
        .as_array_mut()
        .unwrap()
        .push(area(6, "road", rect(x, z, 2, 2)));
    let blocked = cache.solve(open(&doc), &stop).unwrap();
    let conflict = blocked.nature.as_ref().unwrap();
    assert!(conflict.pinned.is_empty() && conflict.conflicts[0].contains("保留树"));
    assert!(blocked.volume(&stop).is_err());
}

#[test]
fn one_path_replays_on_the_same_base_after_a_move_lock_and_invalid_change() {
    let stop = Stop::default();
    let cache = PlanCache::default();
    let mut draft = base();
    draft["regions"] = json!([area(1, "mountain", rect(-20, -49, 22, 27))]);
    let clean = cache
        .solve(open(&draft), &stop)
        .unwrap()
        .volume(&stop)
        .unwrap();
    let mut old = draft.clone();
    old["nature"]["sweep"] = path("cut", -5, 69, -42);
    let previous = cache.solve(open(&old), &stop).unwrap();
    let cut = previous.nature.as_ref().unwrap();
    assert!(cut.cut > 0, "{:?}", cut.conflicts);
    let old_volume = previous.volume(&stop).unwrap();
    let mut shifted = old.clone();
    shifted["nature"]["sweep"] = path("cut", -5, 69, -46);
    let next = cache.solve(open(&shifted), &stop).unwrap();
    assert_eq!(next.stats.reused_pages, 64);
    let report = next.nature.as_ref().unwrap();
    assert!(report.cut > 0, "{:?}", report.conflicts);
    let moved = next.volume(&stop).unwrap();
    for op in cut.changes.iter() {
        assert!(old_volume.grid.get(op.at).is_none());
        assert!(clean.grid.get(op.at).is_some());
        assert_eq!(clean.grid.get(op.at), moved.grid.get(op.at));
    }
    for op in report.changes.iter() {
        assert!(moved.grid.get(op.at).is_none());
        assert_eq!(clean.grid.get(op.at), old_volume.grid.get(op.at));
    }
    let mut locked = shifted.clone();
    locked["regions"]
        .as_array_mut()
        .unwrap()
        .push(area(2, "reserve", rect(-4, -47, 3, 3)));
    locked["nature"]["locks"] = json!([2]);
    let mut broken = shifted.clone();
    broken["nature"]["sweep"]["points"][1] = json!([-5, 69, -46]);
    for invalid in [locked, broken] {
        let failed = cache.solve(open(&invalid), &stop).unwrap();
        let pending = failed.nature.as_ref().unwrap();
        assert!(!pending.conflicts.is_empty());
        assert!(pending.changes.is_empty() && pending.footprint.is_empty());
        assert!(failed.volume(&stop).is_err());
        assert!(cache.blueprint(open(&invalid), &stop).is_err());
        let replay = cache.solve(open(&shifted), &stop).unwrap();
        assert_eq!(replay.nature.as_ref().unwrap().changes, report.changes);
        assert_eq!(replay.volume(&stop).unwrap().counts, moved.counts);
    }
    let restored = cache
        .solve(open(&draft), &stop)
        .unwrap()
        .volume(&stop)
        .unwrap();
    assert_eq!(restored.counts, clean.counts);
    for op in report.changes.iter() {
        assert_eq!(clean.grid.get(op.at), restored.grid.get(op.at));
    }
}

#[test]
fn expansion_relocates_real_shore_plants_and_paint_preserves_all_tree_roots() {
    let stop = Stop::default();
    let cache = PlanCache::default();
    let mut doc = west();
    doc["regions"][0]["outer"] = rect(-52, -49, 22, 27);
    let before = cache.solve(open(&doc), &stop).unwrap();
    doc["regions"][3]["outer"] = rect(-55, 0, 23, 26);
    let expanded = cache.solve(open(&doc), &stop).unwrap();
    let previous = before.nature.unwrap();
    let newer = expanded.nature.as_ref().unwrap();
    let shore = |r: &Report| {
        r.reeds
            .iter()
            .copied()
            .filter(|&i| {
                let [x, z] = pos(i);
                (-56..=-31).contains(&x) && (-1..=26).contains(&z)
            })
            .map(pos)
            .collect::<BTreeSet<_>>()
    };
    let old_shore = shore(&previous);
    let new_shore = shore(newer);
    assert_eq!((old_shore.len(), new_shore.len()), (12, 37));
    assert!(newer.risks.is_empty());
    assert_eq!(old_shore.difference(&new_shore).count(), 1);
    assert_eq!(new_shore.difference(&old_shore).count(), 26);
    assert!(expanded.stats.recomputed_pages > 0 && expanded.stats.reused_pages > 0);
    let cold = PlanCache::default().solve(open(&doc), &stop).unwrap();
    assert_eq!(expanded.cells, cold.cells);
    assert_eq!(newer.reeds, cold.nature.unwrap().reeds);
    let snapshot = expanded.volume(&stop).unwrap();
    for &[x, z] in old_shore.union(&new_shore) {
        let i = index([x, z]).unwrap();
        let y = expanded.cells[i].surface.unwrap().ground();
        let cane = snapshot
            .grid
            .get([x, y + 1, z])
            .is_some_and(|&id| snapshot.states[id as usize].name() == "sugar_cane");
        assert_eq!(cane, new_shore.contains(&[x, z]));
    }
    let mut material = area(6, "material", rect(-60, -36, 47, 38));
    material["graph"] = json!({
        "version":2,"enabled":true,"seed":7,
        "nodes":[{"id":"brush","kind":"range"},{"id":"palette","kind":"palette","pool":[{"id":"minecraft:dirt","weight":1}]},
        {"id":"finish","kind":"output","vegetation":100,"decoration":100}],
        "edges":[["brush","palette","mask"],["palette","finish","material"]]
    });
    let mut painted = doc.clone();
    painted["regions"].as_array_mut().unwrap().push(material);
    let mut roots = Vec::new();
    for (i, c) in expanded.cells.iter().enumerate() {
        if c.tree {
            roots.push(i)
        }
    }
    assert!(!roots.is_empty());
    for (id, detail) in [
        ("minecraft:dirt", "plant"),
        ("minecraft:andesite", "decoration"),
    ] {
        painted["regions"][5]["graph"]["nodes"][1]["pool"][0]["id"] = json!(id);
        let result = cache.map(open(&painted), &stop).unwrap();
        assert!(result.stats.painted > 0 && result.stats.reused_pages > 0);
        assert_eq!(
            roots,
            result
                .columns
                .iter()
                .enumerate()
                .filter_map(|(i, c)| c.2.then_some(i))
                .collect::<Vec<_>>()
        );
        let placements = result.details.unwrap();
        assert!(placements.contains(&Some(detail)));
        assert!(roots.iter().all(|&i| placements[i].is_none()));
    }
    let restored = cache.solve(open(&doc), &stop).unwrap();
    assert_eq!(restored.cells, expanded.cells);
    assert_eq!(restored.nature.unwrap().reeds, newer.reeds);
}

#[test]
fn cancellation_stale_references_and_tree_conflicts_do_not_publish_partial_candidates() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let valid = west();
    let initial = cache.solve(open(&valid), &stop).unwrap();
    let mut broken = valid.clone();
    broken["nature"]["bindings"][0]["mountain"] = json!(500);
    assert!(
        cache
            .map(open(&broken), &stop)
            .is_err_and(|e| e.contains("绑定"))
    );
    broken["nature"]["bindings"][0]["mountain"] = json!(1);
    broken["nature"]["bindings"][0]["origin"] = json!([50, 0]);
    assert!(
        cache
            .map(open(&broken), &stop)
            .is_err_and(|e| e.contains("越界"))
    );
    let mut duplicate = valid.clone();
    duplicate["nature"]["keep"] = json!([[0, 61, 12], [0, 62, 12]]);
    assert!(
        cache
            .map(open(&duplicate), &stop)
            .is_err_and(|e| e.contains("重复"))
    );
    let mut invalid = valid.clone();
    invalid["nature"]["sweep"] = path("cut", 50, 70, 0);
    invalid["nature"]["sweep"]["radius"] = json!(10);
    assert!(cache.map(open(&invalid), &stop).is_err());
    let cancelled = Stop::default();
    cancelled.cancel();
    assert!(
        cache
            .solve(open(&valid), &cancelled)
            .is_err_and(|e| e.contains("取消"))
    );
    let mut cells = initial.cells.clone();
    assert!(apply(prepare(&mut open(&valid)).unwrap(), &mut cells, &cancelled).is_err());
    let fresh = cache.solve(open(&valid), &stop).unwrap();
    assert_eq!(fresh.stats.reused_pages, 64);
    assert_eq!(fresh.cells, initial.cells);
    let mut altered = valid.clone();
    altered["nature"]["keep"] = json!([[-40, 66, -25]]);
    let pending = prepare(&mut open(&altered)).unwrap();
    assert!(protected(&pending, [-39, -25]));
    let actual = cache.map(open(&altered), &stop).unwrap().nature.unwrap();
    assert!(actual.pinned.is_empty());
    assert!(actual.conflicts[0].contains("保留树"));
    assert!(cache.blueprint(open(&altered), &stop).is_err());
    let mut leaking = valid.clone();
    leaking["regions"][3]["level"] = json!(119);
    let leak_map = cache.map(open(&leaking), &stop).unwrap();
    let marked = leak_map.nature.unwrap().risks;
    assert!(!marked.is_empty());
    assert_eq!(
        marked,
        leak_map
            .columns
            .iter()
            .enumerate()
            .filter_map(|(i, c)| c.4.then_some(i))
            .collect::<Vec<_>>()
    );
    for i in marked {
        let water = leak_map.columns[i].1.unwrap();
        assert!(
            sides(pos(i))
                .any(|j| leak_map.columns[j].0 < water && leak_map.columns[j].1 != Some(water))
        );
    }
    assert!(
        cache
            .blueprint(open(&leaking), &stop)
            .is_err_and(|e| e.contains("外泄"))
    );
}

#[test]
fn east_street_and_west_bank_share_a_mesh_and_editable_copy() {
    let mut doc: Value = serde_json::from_str(include_str!(
        "../../../../../contracts/world-city.example.json"
    ))
    .unwrap();
    let mut practice = west();
    for a in practice["regions"].as_array_mut().unwrap() {
        a["id"] = json!(a["id"].as_u64().unwrap() + 1);
        a["seed"] = a["id"].clone();
        doc["regions"].as_array_mut().unwrap().push(a.clone());
    }
    doc["nature"] = practice["nature"].clone();
    doc["nature"]["bindings"][0] = json!({"forest":4,"mountain":2,"origin":[-20,-49]});
    let stop = Stop::default();
    let cache = PlanCache::default();
    let initial = cache.solve(open(&doc), &stop).unwrap();
    let (pin, column) = initial
        .cells
        .iter()
        .enumerate()
        .filter(|(_, c)| c.tree)
        .min_by_key(|(i, _)| {
            let [x, z] = pos(*i);
            (x + 50).pow(2) + (z + 18).pow(2)
        })
        .unwrap();
    let [x, z] = pos(pin);
    doc["nature"]["keep"] = json!([[x, column.surface.unwrap().ground(), z]]);
    doc["regions"][1]["outer"] = rect(-52, -49, 22, 27);
    let moved = cache.solve(open(&doc), &stop).unwrap();
    let moved_report = moved.nature.as_ref().unwrap();
    assert_eq!(moved_report.pinned, [pin], "{:?}", moved_report.conflicts);
    assert_ne!(
        initial.nature.unwrap().reeds.len(),
        moved_report.reeds.len()
    );
    doc["regions"][4]["outer"] = rect(-55, 0, 23, 26);
    let enlarged = cache.solve(open(&doc), &stop).unwrap();
    let enlarged_report = enlarged.nature.as_ref().unwrap();
    assert!(enlarged_report.conflicts.is_empty());
    assert_eq!(enlarged_report.pinned, [pin]);
    assert_ne!(moved_report.reeds.len(), enlarged_report.reeds.len());
    let reopened = PlanCache::default().solve(open(&doc), &stop).unwrap();
    assert_eq!(reopened.cells, enlarged.cells);
    assert_eq!(
        reopened.nature.as_ref().unwrap().reeds,
        enlarged_report.reeds
    );
    assert!(cache.blueprint(open(&doc), &stop).unwrap().height <= 61);
    doc["regions"][1]["outer"] = rect(-20, -49, 22, 27);
    doc["nature"]["sweep"] = path("cut", -5, 71, -42);
    let first = cache.solve(open(&doc), &stop).unwrap();
    let report = first.nature.as_ref().unwrap();
    assert!(report.risks.is_empty());
    assert!(report.conflicts.is_empty(), "{:?}", report.conflicts);
    assert!(report.cut > 0);
    let map = serde_json::to_value(cache.map(open(&doc), &stop).unwrap()).unwrap();
    assert_eq!(map["city"]["valid"], true, "{}", map["city"]["issues"]);
    assert!(!map["city"]["buildings"].as_array().unwrap().is_empty());
    let mesh = serde_json::to_value(cache.mesh(open(&doc), &stop).unwrap()).unwrap();
    let copy = cache.blueprint(open(&doc), &stop).unwrap();
    assert!(copy.height <= 61);
    for name in [
        "minecraft:oak_planks",
        "minecraft:sugar_cane",
        "minecraft:oak_log",
    ] {
        let palette = copy
            .palette
            .iter()
            .position(|v| v.starts_with(name))
            .unwrap();
        assert_eq!(mesh["palette"][palette]["id"], name);
        assert!(mesh["palette"][palette]["count"].as_u64().unwrap() > 0);
    }
    for operation in report.changes.iter() {
        let [x, y, z] = operation.at;
        assert!(
            !copy
                .runs
                .iter()
                .any(|&[a, b, c, d, _]| i32::from(a) + copy.offset[0] == x
                    && i32::from(b) + copy.offset[2] == z
                    && (i32::from(c)..i32::from(c + d)).contains(&(y - copy.offset[1])))
        );
    }
}
