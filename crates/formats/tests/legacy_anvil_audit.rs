//! Optional, offline read-only comparison of two *matching* Java overworlds.
//! Set OWF_LEGACY_AUDIT_ROOT to the parent of legacy/region and converted/region.
//! cargo test --release --locked -p owf-formats --test legacy_anvil_audit -- --ignored --nocapture
//! Prints aggregate counts only. The conversion is a geometry reference, not a
//! source of truth for block entities, inventories or post-flattening defaults.
use owf_formats::{Volume, decode};
use owf_world::{block::BlockState, grid::join};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
};

type Coord = [i32; 2];
type Counts = BTreeMap<&'static str, usize>;

fn regions(world: &Path) -> BTreeMap<Coord, PathBuf> {
    assert!(world.join("level.dat").is_file(), "missing level.dat");
    let mut result = BTreeMap::new();
    for entry in fs::read_dir(world.join("region")).expect("cannot list region directory") {
        let entry = entry.expect("directory entry");
        let file = entry.file_name();
        let Some(name) = file.to_str() else { continue };
        let pieces: Vec<_> = name.split('.').collect();
        let ["r", x, z, "mca"] = pieces.as_slice() else {
            continue;
        };
        let coord = [
            x.parse().expect("invalid region X"),
            z.parse().expect("invalid region Z"),
        ];
        assert!(
            result.insert(coord, entry.path()).is_none(),
            "duplicate region"
        );
    }
    assert!(!result.is_empty(), "missing region files");
    result
}

// decode consumes the native length prefix, codec and payload, not sector
// padding. Resolve the same header index separately in both files: compaction
// can move every chunk even when its world coordinates are unchanged.
fn record(data: &[u8], slot: usize) -> Option<&[u8]> {
    let location = u32::from_be_bytes(data[slot * 4..slot * 4 + 4].try_into().unwrap());
    if location == 0 {
        return None;
    }
    let start = (location >> 8) as usize * 4096;
    let bytes = (location & 255) as usize * 4096;
    assert!(
        start >= 8192 && bytes != 0 && start + bytes <= data.len(),
        "invalid sector range"
    );
    let len = u32::from_be_bytes(data[start..start + 4].try_into().unwrap()) as usize;
    assert!((2..=bytes - 4).contains(&len), "invalid record length");
    Some(&data[start..start + 4 + len])
}

#[derive(Default)]
struct Side {
    chunks: usize,
    read: usize,
    occupied: usize,
    entity_cells: usize,
    errors: Counts,
}

impl Side {
    fn read(&mut self, record: Option<&[u8]>, at: Coord) -> Option<Volume> {
        let bytes = record?;
        self.chunks += 1;
        let world = match decode(bytes) {
            Ok(v) => v,
            Err(message) => {
                *self.errors.entry(message).or_default() += 1;
                return None;
            }
        };
        assert!(
            world.source == "java" && world.chunks == 1,
            "not a single Java chunk"
        );
        assert!(
            !world.known_pages.is_empty()
                && world.known_pages.iter().all(|&[x, _, z]| [x, z] == at),
            "decoded chunk does not match its region index"
        );
        self.read += 1;
        self.occupied += world
            .counts
            .iter()
            .skip(1)
            .map(|&n| n as usize)
            .sum::<usize>();
        self.entity_cells += world.entity_cells.len();
        Some(world)
    }
    fn report(&self, label: &str) {
        println!(
            "{label}: records={} readable={} occupied={} entity_cells={} errors={:?}",
            self.chunks, self.read, self.occupied, self.entity_cells, self.errors
        );
    }
}

// Group comparisons by shape, not by colour or wood species. Keep an exact
// state comparison alongside this intentionally coarse diagnostic.
fn family(s: &BlockState) -> &'static str {
    let name = s.name();
    if s.is_air() {
        return "air";
    }
    if s.namespace() != "minecraft" {
        return "unmapped";
    }
    if name.ends_with("_wall_head") || name.ends_with("_wall_skull") {
        return "wall_head";
    }
    if name.ends_with("_head") || name.ends_with("_skull") {
        return "standing_head";
    }
    for suffix in [
        "trapdoor",
        "door",
        "stairs",
        "slab",
        "fence_gate",
        "fence",
        "wall",
        "glass_pane",
        "glass",
        "bed",
        "sign",
        "banner",
        "rail",
        "log",
        "wood",
        "leaves",
        "planks",
        "carpet",
        "wool",
        "concrete",
        "terracotta",
        "pressure_plate",
        "button",
        "torch",
        "chest",
        "shulker_box",
        "flower_pot",
    ] {
        if name == suffix
            || name
                .strip_suffix(suffix)
                .is_some_and(|prefix| prefix.ends_with('_'))
        {
            return suffix;
        }
    }
    match name {
        "light" | "barrier" | "structure_void" => "marker",
        "water" | "lava" => "fluid",
        "stone" | "cobblestone" | "andesite" | "diorite" | "granite" | "stone_bricks"
        | "sandstone" => "masonry",
        "grass_block" | "dirt" | "sand" | "gravel" | "clay" | "podzol" => "terrain",
        "poppy" | "fern" | "tall_grass" | "grass" | "short_grass" | "dandelion" | "sugar_cane" => {
            "plant"
        }
        _ if name.starts_with("potted_") => "flower_pot",
        _ => "other",
    }
}

#[derive(Default)]
struct Comparison {
    paired: usize,
    only_legacy: usize,
    only_modern: usize,
    matched: usize,
    properties: usize,
    changed: usize,
    loss_legacy: Counts,
    loss_modern: Counts,
    loss_reference: Counts,
    changed_shapes: BTreeMap<(&'static str, &'static str), usize>,
    changed_ids: BTreeMap<(String, String), usize>,
    unknown_reference: BTreeMap<(u16, u8, &'static str), usize>,
    unguarded_unknown: usize,
    legacy_only_sections: usize,
    modern_only_sections: usize,
    property_groups: Counts,
    property_fields: Counts,
}

impl Comparison {
    fn compare(&mut self, old: &Volume, new: &Volume) {
        self.paired += 1;
        let mut pairs = HashMap::<(u16, u16), usize>::new();
        for &page in old.known_pages.union(&new.known_pages) {
            self.legacy_only_sections += usize::from(!new.known_pages.contains(&page));
            self.modern_only_sections += usize::from(!old.known_pages.contains(&page));
            for slot in 0..4096 {
                let p = join(page, slot).expect("invalid page");
                let a = old.grid.get(p).copied().unwrap_or(0);
                let b = new.grid.get(p).copied().unwrap_or(0);
                if let Some(&reason) = old.extraction_losses.get(p) {
                    *self.loss_legacy.entry(reason).or_default() += 1;
                    *self
                        .loss_reference
                        .entry(family(&new.states[b as usize]))
                        .or_default() += 1;
                } else if a != 0 && old.states[a as usize].namespace() == "owf" {
                    self.unguarded_unknown += 1;
                }
                if let Some(&reason) = new.extraction_losses.get(p) {
                    *self.loss_modern.entry(reason).or_default() += 1;
                }
                if a != 0 || b != 0 {
                    *pairs.entry((a, b)).or_default() += 1;
                }
            }
        }
        for ((a, b), count) in pairs {
            let (first, second) = (&old.states[a as usize], &new.states[b as usize]);
            if let Some(key) = first.id().strip_prefix("owf:legacy_") {
                let (id, data) = key.split_once('_').expect("unknown marker lacks metadata");
                let id = id.parse::<u16>().expect("invalid numeric legacy ID");
                let data = data.parse::<u8>().expect("invalid numeric metadata");
                assert!(id < 4096 && data <= 15);
                *self
                    .unknown_reference
                    .entry((id, data, family(second)))
                    .or_default() += count;
            }
            match (a, b) {
                (0, _) => self.only_modern += count,
                (_, 0) => self.only_legacy += count,
                _ if first == second => self.matched += count,
                _ if first.id() == second.id() => {
                    self.properties += count;
                    *self.property_groups.entry(family(first)).or_default() += count;
                    // A cell can differ in several fields. Report only known
                    // Java state keys, never any NBT values or names from files.
                    for field in [
                        "facing",
                        "half",
                        "type",
                        "axis",
                        "shape",
                        "north",
                        "south",
                        "east",
                        "west",
                        "up",
                        "hinge",
                        "part",
                        "open",
                        "powered",
                        "waterlogged",
                        "level",
                        "rotation",
                        "age",
                        "distance",
                        "persistent",
                        "snowy",
                    ] {
                        if first.property(field) != second.property(field) {
                            *self.property_fields.entry(field).or_default() += count;
                        }
                    }
                }
                _ => {
                    self.changed += count;
                    let label = |s: &BlockState| {
                        if s.namespace() == "minecraft" {
                            s.name().to_owned()
                        } else {
                            "<unmapped>".to_owned()
                        }
                    };
                    *self
                        .changed_ids
                        .entry((label(first), label(second)))
                        .or_default() += count;
                    *self
                        .changed_shapes
                        .entry((family(first), family(second)))
                        .or_default() += count;
                }
            }
        }
    }

    fn report(&self) {
        println!(
            "legacy_only_sections={} modern_only_sections={} unguarded_unknown={}",
            self.legacy_only_sections, self.modern_only_sections, self.unguarded_unknown
        );
        println!(
            "paired={} legacy_only={} modern_only={} exact={} property_only={} changed_id={}",
            self.paired,
            self.only_legacy,
            self.only_modern,
            self.matched,
            self.properties,
            self.changed
        );
        println!(
            "properties_by_shape={:?} id_changes_by_shape={:?}",
            self.property_groups, self.changed_shapes
        );
        println!("changed_property_fields={:?}", self.property_fields);
        let mut ranked = self.changed_ids.iter().collect::<Vec<_>>();
        ranked.sort_by_key(|(_, n)| std::cmp::Reverse(**n));
        println!(
            "most_common_id_changes={:?}",
            &ranked[..ranked.len().min(20)]
        );
        println!(
            "legacy_losses={:?} modern_losses={:?}",
            self.loss_legacy, self.loss_modern
        );
        println!(
            "loss_reference_shapes={:?} unknown_reference_shapes={:?}",
            self.loss_reference, self.unknown_reference
        );
    }
}

#[test]
#[ignore = "requires two private local worlds under OWF_LEGACY_AUDIT_ROOT"]
fn compare_anvil_geometry() {
    let root = PathBuf::from(
        std::env::var_os("OWF_LEGACY_AUDIT_ROOT").expect("set OWF_LEGACY_AUDIT_ROOT"),
    );
    let old = regions(&root.join("legacy"));
    let new = regions(&root.join("converted"));
    assert!(old.keys().eq(new.keys()), "region sets differ");
    let mut legacy = Side::default();
    let mut modern = Side::default();
    let mut comparison = Comparison::default();
    for (&[rx, rz], source) in &old {
        let a = fs::read(source).expect("cannot read legacy region");
        let b = fs::read(new.get(&[rx, rz]).unwrap()).expect("cannot read converted region");
        assert!(
            a.len() >= 8192 && b.len() >= 8192,
            "truncated region header"
        );
        for slot in 0..1024 {
            let coord = [rx * 32 + (slot % 32) as i32, rz * 32 + (slot / 32) as i32];
            let first = legacy.read(record(&a, slot), coord);
            let second = modern.read(record(&b, slot), coord);
            if let (Some(x), Some(y)) = (first, second) {
                comparison.compare(&x, &y)
            }
        }
    }
    println!("regions={}", old.len());
    legacy.report("legacy");
    modern.report("modern");
    comparison.report();
    assert!(legacy.chunks > 0);
    assert_eq!(legacy.read, legacy.chunks, "legacy chunks failed to decode");
    assert_eq!(modern.read, modern.chunks, "modern chunks failed to decode");
    assert_eq!(comparison.paired, legacy.chunks, "missing modern records");
    assert_eq!(comparison.paired, modern.chunks, "missing legacy records");
    assert_eq!(
        comparison.only_legacy, 0,
        "unexpected legacy-only occupancy"
    );
    assert_eq!(
        comparison.only_modern, 0,
        "legacy reader lost occupied voxels"
    );
    assert_eq!(legacy.occupied, modern.occupied);
    assert_eq!(
        comparison.unguarded_unknown, 0,
        "unknown legacy states must not migrate silently"
    );
    assert_eq!(
        legacy.occupied,
        comparison.matched + comparison.properties + comparison.changed
    );
}
