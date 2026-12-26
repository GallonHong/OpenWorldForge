use super::*;
use crate::editing::generation::Clock;
use owf_world::materials::EDGES;
use serde_json::{Value, json};

mod editable;

fn rect(x: i32, z: i32, w: i32, d: i32) -> Value {
    json!([[x, z], [x + w, z], [x + w, z + d], [x, z + d]])
}

fn area(id: u32, kind: &str, outer: Value) -> Value {
    json!({
        "id":id, "name":kind, "kind":kind, "enabled":true, "outer":outer,
        "holes":[], "boundary":"exact", "deviation":0, "feather":0,
        "seed":1898, "height":8, "level":64, "depth":7, "density":100
    })
}

fn brush(x: i32) -> Value {
    let mut a = area(1, "material", rect(x, -32, 16, 16));
    a["holes"] = json!([rect(x + 6, -26, 4, 4)]);
    a["graph"] = json!({
        "version":1, "enabled":true, "seed":1898, "minSlope":0, "bypass":false,
        "edges":EDGES, "pool":[{"id":"minecraft:andesite","weight":3}]
    });
    a
}

fn doc(areas: &[Value]) -> Document {
    serde_json::from_value(json!({"version":1, "seed":1898, "regions":areas})).unwrap()
}

#[test]
fn moved_brush_invalidates_only_old_and_new_pages_and_restores_lower_paint() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let render = |a: &Value| cache.solve(doc(std::slice::from_ref(a)), &stop).unwrap();
    let mut a = brush(-48);
    let initial = render(&a);
    assert_eq!(initial.stats.recomputed_pages, 64);
    assert_eq!(initial.stats.painted, 16 * 16 - 4 * 4);
    a["name"] = json!("改名不变更生成输入");
    assert_eq!(render(&a).stats.reused_pages, 64);
    a["graph"]["minSlope"] = json!(90);
    let empty = render(&a);
    assert_eq!(empty.stats.painted, 0);
    assert_eq!(empty.stats.recomputed_pages, 1);
    a["graph"]["bypass"] = json!(true);
    let restored = render(&a);
    assert_eq!(restored.cells, initial.cells);
    a["graph"]["bypass"] = json!(false);
    a["graph"]["edges"][3] = json!(["range", "palette"]);
    let rewired = render(&a);
    assert_eq!(rewired.cells, initial.cells);
    assert_eq!(rewired.stats.reused_pages, 64);
    let b = brush(32);
    let moved = render(&b);
    assert_eq!(moved.stats.recomputed_pages, 2);
    assert_eq!(moved.stats.reused_pages, 62);
    let cold = PlanCache::default()
        .solve(doc(std::slice::from_ref(&b)), &stop)
        .unwrap();
    assert_eq!(moved.cells, cold.cells);
    let mut top = b.clone();
    top["id"] = json!(2);
    top["graph"]["pool"][0]["id"] = json!("minecraft:mossy_cobblestone");
    let stack = |upper: &Value| {
        cache
            .solve(doc(&[b.clone(), upper.clone()]), &stop)
            .unwrap()
    };
    let layered = stack(&top);
    assert!(
        layered
            .cells
            .iter()
            .any(|c| c.material == Some("minecraft:mossy_cobblestone"))
    );
    top["graph"]["pool"][0]["weight"] = json!(0);
    let skipped = stack(&top);
    assert_eq!(skipped.cells, cold.cells);
    assert_eq!(skipped.diagnostics.len(), 1);
    top["graph"]["pool"] = json!([]);
    assert_eq!(stack(&top).cells, cold.cells);
    top["graph"]["enabled"] = json!(false);
    assert!(stack(&top).diagnostics.is_empty());
}

#[test]
fn moving_mountain_rechecks_neighbour_slopes_and_matches_an_uncached_window() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let mut a = area(1, "mountain", rect(-48, -32, 16, 16));
    let mut paint = brush(-48);
    paint["id"] = json!(2);
    paint["outer"] = rect(-64, -64, 128, 128);
    paint["holes"] = json!([]);
    paint["graph"]["minSlope"] = json!(65);
    let draft = |mountain: &Value| doc(&[mountain.clone(), paint.clone()]);
    cache.solve(draft(&a), &stop).unwrap();
    a["outer"] = rect(32, -32, 16, 16);
    let moved = cache.solve(draft(&a), &stop).unwrap();
    assert_eq!(moved.stats.recomputed_pages, 18);
    let cold = PlanCache::default().solve(draft(&a), &stop).unwrap();
    assert_eq!(moved.cells, cold.cells);
    let (compiled, _) = compile(draft(&a), &stop).unwrap();
    let whole = landscape::evaluate(
        ORIGIN,
        [SIDE; 2],
        &[compiled[0].terrain.unwrap()],
        |p| Ok((Some(river_valley(1898, p)), false)),
        |_, p| {
            let s = compiled[0].region.sample(p);
            LandscapeSample {
                inside: s.inside,
                weight: s.weight,
                distance: s.distance,
            }
        },
        || false,
    )
    .unwrap();
    for (c, w) in moved.cells.iter().zip(whole) {
        assert_eq!(c.surface, w.surface);
        assert_eq!(c.step, w.step);
    }
}

#[test]
fn invalid_graph_or_superseded_request_does_not_replace_the_cache() {
    let cache = PlanCache::default();
    let clock = Clock::default();
    let old = clock.begin(0, 1).unwrap();
    let valid = || doc(&[brush(-48)]);
    cache.map(valid(), &old).unwrap();
    let stop = clock.begin(0, 2).unwrap();
    assert!(cache.map(doc(&[brush(32)]), &old).is_err());
    let mut broken = brush(32);
    broken["graph"]["edges"].as_array_mut().unwrap().pop();
    assert!(
        cache
            .map(doc(&[broken.clone()]), &stop)
            .is_err_and(|e| e.contains("output"))
    );
    assert!(cache.blueprint(doc(&[broken]), &stop).is_err());
    assert_eq!(cache.map(valid(), &stop).unwrap().stats.reused_pages, 64);
    assert!(clock.begin(0, 1).is_err());
}

#[test]
fn map_mesh_and_java_copy_agree_on_ground_coordinates_and_material_counts() {
    check_material_outputs(|| doc(&[brush(-48)]));
}

fn check_material_outputs(draft: impl Fn() -> Document) {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let map = cache.map(draft(), &stop).unwrap();
    let mesh = serde_json::to_value(cache.mesh(draft(), &stop).unwrap()).unwrap();
    let copy = cache.blueprint(draft(), &stop).unwrap();
    let id = "minecraft:andesite";
    let index = copy.palette.iter().position(|s| s == id).unwrap();
    assert_eq!(mesh["palette"][index]["id"], id);
    assert_eq!(mesh["palette"][index]["count"], map.stats.painted);
    let mut painted = 0;
    for [x, z, y, count, palette] in copy.runs {
        if usize::from(palette) == index {
            let i = usize::from(x) + SIDE * usize::from(z);
            assert_eq!(count, 1);
            assert_eq!(map.materials[i], Some(id));
            assert_eq!(map.columns[i].0, copy.offset[1] + i32::from(y));
            painted += 1;
        }
    }
    assert_eq!(painted, 240);
    assert_eq!(painted, map.stats.painted);
}

#[test]
fn overlapping_forests_respect_clearing_and_road_intersection_across_pages() {
    let mut forest = area(1, "forest", rect(-64, -64, 128, 128));
    forest["holes"] = json!([rect(-40, 20, 8, 8)]);
    let overlay = area(2, "forest", rect(-56, 14, 40, 24));
    let east = area(3, "road", rect(-64, 14, 128, 4));
    let south = area(4, "road", rect(-34, -64, 4, 128));
    let draft = || doc(&[forest.clone(), overlay.clone(), east.clone(), south.clone()]);
    let cache = PlanCache::default();
    let stop = Stop::default();
    let planned = cache.solve(draft(), &stop).unwrap();
    let map = cache.map(draft(), &stop).unwrap();
    let grid = crate::landscape_mesh::volume(&planned.cells, || false).unwrap();
    let name = |p| grid.grid.get(p).map(|id| grid.states[*id as usize].name());
    let mut across = 0;
    for (i, c) in planned.cells.iter().enumerate() {
        let x = (i % SIDE) as i32 - 64;
        let z = (i / SIDE) as i32 - 64;
        let s = c.surface.unwrap();
        let clearing = (-40..-32).contains(&x) && (20..28).contains(&z);
        let road = (14..18).contains(&z) || (-34..-30).contains(&x);
        assert_eq!(map.roads[i], road);
        if road || clearing || s.water().is_some() {
            assert!(!c.tree);
            for y in s.ground() + 1..=grid.max[1] {
                assert!(!matches!(name([x, y, z]), Some("oak_log" | "oak_leaves")));
            }
        }
        if c.tree && x.rem_euclid(16) == 15 && x < 63 {
            let top = s.ground() + 3 + ((x ^ z) & 1);
            if name([x + 1, top, z]) == Some("oak_leaves") {
                across += 1;
            }
        }
    }
    assert!(across > 0);
}
