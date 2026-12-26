use super::*;

fn painted(vegetation: u8, decoration: u8) -> Value {
    let mut a = editable(-48);
    a["graph"]["nodes"][4]["pool"] = json!([
        {"id":"minecraft:grass_block","weight":3},
        {"id":"minecraft:andesite","weight":1}
    ]);
    a["graph"]["nodes"][5]["vegetation"] = json!(vegetation);
    a["graph"]["nodes"][5]["decoration"] = json!(decoration);
    a
}

#[test]
fn attachments_match_ground_support_map_mesh_and_copy_cell_for_cell() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let a = painted(100, 100);
    let map = cache.map(reopen(&a), &stop).unwrap();
    let details = map.details.unwrap();
    let plants = map.stats.plants.unwrap();
    let decorations = map.stats.decorations.unwrap();
    assert!(plants > 0 && decorations > 0);
    assert_eq!(plants + decorations, 240);
    for (i, &id) in map.materials.iter().enumerate() {
        assert_eq!(
            details[i],
            match id {
                Some("minecraft:grass_block") => Some("plant"),
                Some("minecraft:andesite") => Some("decoration"),
                None => None,
                _ => unreachable!(),
            }
        );
    }
    let mesh = serde_json::to_value(cache.mesh(reopen(&a), &stop).unwrap()).unwrap();
    let copy = cache.blueprint(reopen(&a), &stop).unwrap();
    for (key, id, count) in [
        ("plant", "minecraft:fern", plants),
        ("decoration", "minecraft:moss_carpet", decorations),
    ] {
        let index = copy.palette.iter().position(|s| s == id).unwrap();
        assert_eq!(mesh["palette"][index]["id"], id);
        assert_eq!(mesh["palette"][index]["count"], count);
        let mut found = 0;
        for &[x, z, y, height, state] in &copy.runs {
            if usize::from(state) == index {
                let i = usize::from(x) + SIDE * usize::from(z);
                assert_eq!(height, 1);
                assert_eq!(details[i], Some(key));
                assert_eq!(map.columns[i].0 + 1, copy.offset[1] + i32::from(y));
                found += 1;
            }
        }
        assert_eq!(found, count);
    }
}

#[test]
fn density_changes_are_local_monotone_and_reversible_without_affecting_trees() {
    let cache = PlanCache::default();
    let stop = Stop::default();
    let forest = area(2, "forest", rect(-64, -64, 64, 64));
    let road = area(3, "road", rect(-48, -32, 16, 3));
    let town = area(4, "reserve", rect(-48, -23, 16, 3));
    let draft = |v, d| doc(&[painted(v, d), forest.clone(), road.clone(), town.clone()]);
    let render = |v, d| cache.solve(draft(v, d), &stop).unwrap();
    let unmodified = render(0, 0);
    let dense = render(100, 100);
    let sparse = render(45, 23);
    assert!(dense.stats.plants > sparse.stats.plants && sparse.stats.plants.unwrap() > 0);
    assert_eq!(dense.stats.recomputed_pages, 1);
    assert_eq!(sparse.stats.reused_pages, 63);
    assert_eq!(dense.stats.trees, unmodified.stats.trees);
    assert!(dense.cells.iter().any(|c| c.tree && c.material.is_some()));
    for ((&c, &s), &original) in dense.cells.iter().zip(&sparse.cells).zip(&unmodified.cells) {
        assert_eq!(LandscapeColumn { detail: None, ..c }, original);
        if c.tree || c.road || c.reserved || c.material.is_none() {
            assert_eq!(c.detail, None);
        }
        if s.detail == Some(Detail::Plant) {
            assert_eq!(c.detail, s.detail);
        }
    }
    let cold = PlanCache::default().solve(draft(45, 23), &stop).unwrap();
    assert_eq!(sparse.cells, cold.cells);
    assert_eq!(render(0, 0).cells, unmodified.cells);
    let absent = serde_json::to_value(cache.map(reopen(&editable(-48)), &stop).unwrap()).unwrap();
    assert!(absent.get("details").is_none());
    assert!(
        absent["stats"].get("plants").is_none() && absent["stats"].get("decorations").is_none()
    );
    let mut no_soil = editable(-48);
    no_soil["graph"]["nodes"][5]["vegetation"] = json!(100);
    let bare = cache.map(reopen(&no_soil), &stop).unwrap();
    assert_eq!(bare.stats.plants, Some(0));
    assert_eq!(bare.stats.decorations, Some(0));
    assert!(bare.details.is_none());
}

#[test]
fn decorations_never_bleed_through_a_higher_paint_or_exceed_the_mesh_budget() {
    let stop = Stop::default();
    let cache = PlanCache::default();
    let original = painted(100, 100);
    let mut overlay = brush(-48);
    overlay["id"] = json!(2);
    let covered = cache
        .map(doc(&[original.clone(), overlay.clone()]), &stop)
        .unwrap();
    assert!(covered.details.is_none());
    overlay["graph"]["pool"] = json!([]);
    let uncovered = cache.map(doc(&[original, overlay]), &stop).unwrap();
    assert_eq!(
        uncovered.stats.plants.unwrap() + uncovered.stats.decorations.unwrap(),
        240
    );
    let valid = || reopen(&painted(0, 100));
    cache.map(valid(), &stop).unwrap();
    for (v, d) in [(101, 0), (0, 101)] {
        assert!(
            cache
                .map(reopen(&painted(v, d)), &stop)
                .is_err_and(|e| e.contains("ground") && e.contains("密度"))
        );
    }
    let mut huge = painted(0, 100);
    huge["outer"] = rect(-64, -64, 128, 128);
    huge["holes"] = json!([]);
    assert!(
        cache
            .map(reopen(&huge), &stop)
            .is_err_and(|e| e.contains("12,000"))
    );
    assert!(
        cache
            .blueprint(reopen(&huge), &stop)
            .is_err_and(|e| e.contains("12,000"))
    );
    assert_eq!(cache.map(valid(), &stop).unwrap().stats.reused_pages, 64);
}
