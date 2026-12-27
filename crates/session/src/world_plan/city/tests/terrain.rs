//! Geometry checks against the unmodified terrain. No fixture for the generated
//! path: only the input relief is prescribed, and each run uses the city solver.
use super::*;

struct Trial {
    before: Vec<LandscapeColumn>,
    after: Vec<LandscapeColumn>,
    report: Report,
}

fn trial(
    style: &str,
    terrain: impl Fn(Point) -> Surface,
    protected: impl Fn(Point) -> bool,
) -> Trial {
    trial_on(example(), style, terrain, protected)
}
fn trial_on(
    mut source: Value,
    style: &str,
    terrain: impl Fn(Point) -> Surface,
    protected: impl Fn(Point) -> bool,
) -> Trial {
    source["regions"][0]["outer"] = json!([[-56, -42], [56, -42], [56, 42], [-56, 42]]);
    source["regions"][0]["holes"] = json!([]);
    source["city"]["width"] = json!(5);
    source["city"]["zones"][0]["style"] = json!(style);
    source["city"]["zones"][0]["landmarks"] = json!(true);
    let mut document = doc(&source);
    let city = document.city.take().unwrap();
    let stop = Stop::default();
    let (areas, _) = crate::world_plan::compile(document, &stop).unwrap();
    let before: Vec<_> = (0..SIDE * SIDE)
        .map(|i| LandscapeColumn {
            surface: Some(terrain(coord(i))),
            ..Default::default()
        })
        .collect();
    let mut after = before.clone();
    let report = plan(
        city,
        73451,
        &areas,
        &mut after,
        &protected,
        &mut FitCache::default(),
        &stop,
    )
    .unwrap();
    for (i, c) in after.iter().enumerate() {
        if protected(coord(i)) {
            assert_eq!(*c, before[i], "protected terrain changed");
        }
    }
    assert!(report.road_cells.iter().all(|&p| !protected(p)));
    assert!(report.writes.keys().all(|&p| !protected(xz(p))));
    assert!(
        report
            .lots
            .iter()
            .flat_map(|lot| &lot.cells)
            .all(|&p| !protected(p))
    );
    Trial {
        before,
        after,
        report,
    }
}

fn dry(y: i32) -> Surface {
    Surface::new(y, None).unwrap()
}
fn water(y: i32) -> Surface {
    Surface::new(44, Some(y)).unwrap()
}

impl Trial {
    fn ground(&self, p: Point) -> i32 {
        self.before[index(p).unwrap()].surface.unwrap().ground()
    }
    fn main(&self) -> &Street {
        assert!(
            self.report.valid,
            "{}",
            serde_json::to_string(&self.report.issues).unwrap()
        );
        self.report
            .streets
            .iter()
            .find(|s| s.tier == Some("main"))
            .expect("missing main street")
    }
    fn constructed(&self) -> owf_formats::Volume {
        let stop = Stop::default();
        let mut volume = crate::world_plan::nature::volume(&self.after, None, &stop).unwrap();
        self.report.construct(&mut volume, &stop).unwrap();
        volume
    }
    fn road_height(&self, p: Point) -> i32 {
        self.report.deck.get(&p).map_or_else(
            || self.after[index(p).unwrap()].surface.unwrap().ground(),
            |deck| deck.y,
        )
    }

    fn check_main(&self) -> owf_formats::Volume {
        let street = self.main();
        assert_eq!(street.width, 5);
        for pair in street.points.windows(2) {
            let [a, b] = [pair[0], pair[1]];
            assert_eq!(
                a[0].abs_diff(b[0]) + a[2].abs_diff(b[2]),
                1,
                "street must be face connected"
            );
            assert!(a[1].abs_diff(b[1]) <= 1, "unwalkable riser {a:?} -> {b:?}");
        }
        let world = self.constructed();
        for &[x, y, z] in &street.points {
            assert_eq!(self.road_height([x, z]), y);
            for dx in -2..=2 {
                for dz in -2..=2 {
                    assert!(
                        self.report.road_cells.contains(&[x + dx, z + dz]),
                        "incomplete road width"
                    );
                }
            }
        }
        // Independently traverse the finished surface by face-adjacent steps.
        // A line drawn across disconnected ramps cannot satisfy this test.
        let mut unvisited = self.report.road_cells.clone();
        let start = xz(street.points[0]);
        assert!(unvisited.remove(&start));
        let mut stack = vec![start];
        while let Some(p) = stack.pop() {
            let y = self.road_height(p);
            assert!(
                world.grid.get(xyz(p, y)).is_some(),
                "missing road surface at {p:?}"
            );
            assert!(
                (1..=2).all(|h| world.grid.get(xyz(p, y + h)).is_none()),
                "headroom obstructed at {p:?}"
            );
            for d in DIRS {
                let q = plus(p, d);
                if unvisited.contains(&q) && self.road_height(q).abs_diff(y) <= 1 {
                    unvisited.remove(&q);
                    stack.push(q);
                }
            }
        }
        assert!(
            unvisited.is_empty(),
            "{} isolated road or deck cells",
            unvisited.len()
        );
        world
    }
}

// Count each longitudinal station once even when stair-stepping across the grid.
fn stations(main: &Street) -> BTreeMap<i32, i32> {
    let mut rows = BTreeMap::<_, Vec<_>>::new();
    for &[x, _, z] in &main.points {
        rows.entry(x).or_default().push(z);
    }
    rows.into_iter()
        .map(|(x, mut zs)| {
            zs.sort_unstable();
            (x, zs[zs.len() / 2])
        })
        .collect()
}
fn bend(x: i32) -> i32 {
    (8.0 * (f64::from(x) / 12.0).sin()).round() as i32
}
fn bank(x: i32, offset: i32) -> i32 {
    bend(x) - 16 + offset
}

#[test]
fn joint_routes_survive_translated_banks_mirrored_slopes_and_inland_land() {
    let mut snapshots = vec![];
    for case in ["shore", "translated", "slope", "mirrored", "flat"] {
        let grade = matches!(case, "slope" | "mirrored");
        let style = if grade { "hillside" } else { "waterfront" };
        let sample = trial_on(
            joint_cases::sample(),
            style,
            |[x, z]| match case {
                "slope" => dry(64 + (z - bend(x)).div_euclid(4)),
                "mirrored" => dry(64 + (z + bend(x)).div_euclid(4)),
                "flat" => dry(50),
                _ if z < bank(x, if case == "translated" { 8 } else { 0 }) => water(49),
                _ => dry(50),
            },
            |_| false,
        );
        let v = serde_json::to_value(&sample.report).unwrap();
        assert!(
            sample.report.valid,
            "{case}: {}",
            v["joint"]["alternatives"]
        );
        let volume = sample.check_main();
        let proof = sample.report.joint.as_ref().unwrap();
        joint::verify_final(proof, &volume, &Stop::default()).unwrap();
        let wharf = sample
            .report
            .streets
            .iter()
            .find(|s| s.tier == Some("pier"));
        let review = &v["joint"];
        let choice = review["alternatives"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["id"] == review["selected"])
            .unwrap();
        let metrics = &choice["metrics"];
        println!(
            "P1-56 {case} {} {} {metrics}",
            choice["strategy"], review["digest"]
        );
        assert_eq!(metrics["protectedChanges"], 0);
        assert_eq!(metrics["unrelatedChanges"], 0);
        let waterside = review["relations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == "waterside")
            .unwrap();
        if matches!(case, "shore" | "translated") {
            assert!(wharf.is_some(), "no pier on {case}");
            assert_eq!(waterside["status"], "met");
        } else {
            assert!(wharf.is_none(), "{case} has no water");
            assert_eq!(waterside["status"], "unknown");
        }
        let main = stations(sample.main());
        snapshots.push((
            main,
            review["digest"].clone(),
            review["objects"][0]["origin"].clone(),
        ));
    }
    for i in [0, 2] {
        assert_ne!(
            snapshots[i].0,
            snapshots[i + 1].0,
            "authored changes must alter the road"
        );
        assert_ne!(snapshots[i].1, snapshots[i + 1].1);
    }
    assert_ne!(
        snapshots[0].2, snapshots[1].2,
        "the market must respond to a shifted bank"
    );
}

#[test]
fn joint_search_cannot_widen_a_protected_gap_or_overpaint_its_border() {
    let gap = |[x, z]: Point| x.abs() <= 3 && !(-1..3).contains(&z);
    let sample = trial_on(joint_cases::sample(), "hillside", |_| dry(50), gap);
    if !sample.report.valid {
        assert!(sample.report.writes.is_empty() && sample.report.road_cells.is_empty());
        assert!(!sample.report.issues.is_empty());
    } else {
        assert!(
            !sample
                .report
                .streets
                .iter()
                .filter(|s| s.tier == Some("main"))
                .any(|s| s.points.iter().any(|p| p[0] < -3) && s.points.iter().any(|p| p[0] > 3))
        );
    }
}

#[test]
fn main_street_follows_a_translated_s_bend_not_a_fixed_wave() {
    let follow = |offset| {
        let sample = trial(
            "waterfront",
            |[x, z]| {
                if z < bank(x, offset) {
                    water(49)
                } else {
                    dry(50)
                }
            },
            |_| false,
        );
        sample.check_main();
        let route = stations(sample.main());
        let near = route
            .iter()
            .filter(|&(&x, &z)| (4..=11).contains(&(z - bank(x, offset))))
            .count();
        println!("S-bank offset={offset} matched={near}/{}", route.len());
        assert!(
            near * 5 >= route.len() * 4,
            "at least 80% must stay within 4–11 cells of the real bank"
        );
        route
    };
    let first = follow(0);
    let shifted = follow(8);
    let mut motion = first
        .iter()
        .filter_map(|(&x, &z)| shifted.get(&x).map(|&other| other - z))
        .collect::<Vec<_>>();
    motion.sort_unstable();
    assert!(
        motion.len() >= 70,
        "not enough shared longitudinal stations: {}",
        motion.len()
    );
    let median = motion[motion.len() / 2];
    println!("S-bank common={} median shift={median}", motion.len());
    assert!(
        (5..=11).contains(&median),
        "moving the shore 8 cells must move the road"
    );
}

#[test]
fn mirror_terraces_keep_the_main_road_on_grade_with_less_work_than_a_chord() {
    for sign in [1, -1] {
        let sample = trial(
            "hillside",
            |[x, z]| dry(64 + (z - sign * bend(x)).div_euclid(4)),
            |_| false,
        );
        sample.check_main();
        let main = sample.main();
        let rows = stations(main);
        assert!(rows.len() >= 80, "hillside route too short: {}", rows.len());
        let (x0, z0) = rows.first_key_value().map(|(&x, &z)| (x, z)).unwrap();
        let (x1, z1) = rows.last_key_value().map(|(&x, &z)| (x, z)).unwrap();
        let y0 = sample.road_height([x0, z0]);
        let y1 = sample.road_height([x1, z1]);
        let mut slope = 0;
        let mut direct = 0;
        let mut work = 0;
        let mut direct_work = 0;
        let mut footprint = BTreeSet::new();
        for &[x, _, z] in &main.points {
            for dx in -2..=2 {
                for dz in -2..=2 {
                    footprint.insert([x + dx, z + dz]);
                }
            }
        }
        let all_work = footprint
            .into_iter()
            .map(|p| {
                let change = sample.road_height(p).abs_diff(sample.ground(p));
                assert!(change <= 4, "deep cut or fill at {p:?}");
                change
            })
            .sum::<u32>();
        let mut last = None;
        let mut high = Vec::new();
        let mut low = Vec::new();
        for (&x, &z) in &rows {
            let u = f64::from(x - x0) / f64::from(x1 - x0);
            let interpolate = |a, b| a + (u * f64::from(b - a)).round() as i32;
            let line_z = interpolate(z0, z1);
            let y = sample.ground([x, z]);
            let line_y = sample.ground([x, line_z]);
            if let Some((previous, straight)) = last {
                slope += y.abs_diff(previous);
                direct += line_y.abs_diff(straight);
            }
            last = Some((y, line_y));
            if bend(x) >= 5 {
                high.push(sign * z)
            }
            if bend(x) <= -5 {
                low.push(sign * z)
            }
            for dz in -2..=2 {
                let p = [x, z + dz];
                let grade = sample.after[index(p).unwrap()].surface.unwrap().ground();
                work += grade.abs_diff(sample.ground(p));
                direct_work += interpolate(y0, y1).abs_diff(sample.ground([x, line_z + dz]));
            }
        }
        let average = |v: &[i32]| v.iter().sum::<i32>() as f64 / v.len() as f64;
        let response = average(&high) - average(&low);
        println!(
            "terraces mirror={sign} crest-vs-trough={response:.1} climb={slope}/{direct} cut+fill={work}/{direct_work} including bends={all_work}"
        );
        assert!(response >= 6.0, "street must follow the mirrored relief");
        assert!(
            slope < direct,
            "route must traverse fewer terrain steps than the direct chord"
        );
        assert!(
            work < direct_work && all_work < direct_work,
            "even including bends and end caps the road must need less cut/fill than the chord"
        );
        let mut lots = sample
            .report
            .lots
            .iter()
            .map(|lot| sample.ground(lot.frontage[lot.frontage.len() / 2]))
            .collect::<Vec<_>>();
        lots.sort_unstable();
        let lookout = sample
            .report
            .places
            .iter()
            .find(|p| p.kind == "lookout")
            .expect("missing lookout");
        let h = sample.ground(xz(lookout.at));
        assert!(
            h >= lots[lots.len() * 3 / 4],
            "lookout below upper quartile: {h} vs {lots:?}"
        );
    }
}

#[test]
fn only_a_full_width_opening_in_the_protected_strip_allows_passage() {
    for (gap, start) in [(4, -9), (5, -9), (5, 3)] {
        let closed = |[x, z]: Point| x.abs() <= 3 && !(start..start + gap).contains(&z);
        let sample = trial("hillside", |[_, _]| dry(50), closed);
        if gap < 5 {
            assert!(
                !sample
                    .report
                    .streets
                    .iter()
                    .filter(|s| s.tier == Some("main"))
                    .any(|s| {
                        s.points.iter().any(|p| p[0] < -3) && s.points.iter().any(|p| p[0] > 3)
                    }),
                "a five-wide street squeezed through four cells"
            );
            continue;
        }
        sample.check_main();
        let rows = stations(sample.main());
        println!(
            "gate width={gap} start={start} stations={} crossing={:?}",
            rows.len(),
            rows.get(&0)
        );
        assert!(
            rows.contains_key(&-35) && rows.contains_key(&35),
            "main road must connect both sides of the unique opening"
        );
        for x in -3..=3 {
            assert_eq!(rows.get(&x), Some(&(start + 2)));
        }
    }
}

#[test]
fn wharf_requires_a_continuous_same_level_water_apron_and_walkable_approach() {
    for case in ["sea", "canal", "split"] {
        let sample = trial(
            "waterfront",
            |[_, z]| match case {
                "canal" if (-3..0).contains(&z) => water(49),
                "split" if z < 0 => water(48 + z.rem_euclid(2)),
                "sea" if z < 0 => water(49),
                _ => dry(50),
            },
            |_| false,
        );
        let world = sample.check_main();
        let main = sample.main();
        let pier = sample
            .report
            .streets
            .iter()
            .find(|s| s.tier == Some("pier"));
        println!(
            "water={case} pier={} deck cells={}",
            pier.is_some(),
            sample.report.deck.len()
        );
        if case != "sea" {
            assert!(pier.is_none() && sample.report.deck.is_empty());
            assert!(
                !sample
                    .report
                    .places
                    .iter()
                    .any(|p| matches!(p.kind, "fishMarket" | "pier"))
            );
            continue;
        }
        let pier = pier.expect("a broad, level bank must get a pier");
        assert!(main.points.iter().any(|p| xz(*p) == xz(pier.points[0])));
        for pair in pier.points.windows(2) {
            let [a, b] = [pair[0], pair[1]];
            assert_eq!(a[0].abs_diff(b[0]) + a[2].abs_diff(b[2]), 1);
            assert!(a[1].abs_diff(b[1]) <= 1);
        }
        let &[x, y, z] = pier.points.last().unwrap();
        assert!(
            pier.points
                .iter()
                .rev()
                .take_while(|&&p| sample.before[index(xz(p)).unwrap()]
                    .surface
                    .unwrap()
                    .water()
                    == Some(49))
                .count()
                >= 4
        );
        for dx in -2..=2 {
            let p = [x + dx, z];
            assert_eq!(
                sample.before[index(p).unwrap()].surface.unwrap().water(),
                Some(49)
            );
            assert_eq!(sample.report.deck[&p].y, y);
            assert!(y > 49 && world.grid.get(xyz(p, y)).is_some());
            let water_id = world.grid.get(xyz(p, 49)).unwrap();
            assert_eq!(world.states[*water_id as usize].name(), "water");
        }
    }
}
