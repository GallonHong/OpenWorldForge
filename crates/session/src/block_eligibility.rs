//! Same-format material checks. Catalog identity comes exclusively from the loaded
//! bridge tables. A cross-edition conversion is neither needed nor sufficient here.
//! The editor must still check project version, permissions and destination cells.
use crate::editing::bridge::{default_bedrock_version, tables};
use owf_formats::structure::{BedrockPaletteEntry, NbtValue};
use owf_world::block::{BlockState, PropertyValue};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Material {
    pub platform: String,
    pub version: String,
    pub id: String,
    pub properties: BTreeMap<String, Value>,
    pub target_format: String,
}

fn profile(platform: &str) -> Option<(&'static str, &'static str)> {
    match platform {
        "java" => Some(("1.20.1", "schem")),
        "bedrock" => Some(("1.20.0", "mcstructure")),
        _ => None,
    }
}

impl Material {
    fn new(platform: &str, id: &str, properties: BTreeMap<String, Value>) -> Self {
        let (version, format) = profile(platform).unwrap_or_default();
        Self {
            platform: platform.into(),
            id: id.into(),
            version: version.into(),
            properties,
            target_format: format.into(),
        }
    }

    /// For the pinned snapshot only. Never infer an imported project's version here.
    pub fn from_state(platform: &str, state: &BlockState) -> Self {
        Self::new(
            platform,
            state.id(),
            state
                .properties()
                .iter()
                .map(|(k, v)| {
                    let value = match v {
                        PropertyValue::Bool(b) => Value::from(*b),
                        PropertyValue::Int(i) => Value::from(*i),
                        PropertyValue::String(s) => Value::from(s.as_str()),
                    };
                    (k.clone(), value)
                })
                .collect(),
        )
    }

    /// Decode without coercion or normalization. Decoding does not authorize a write.
    pub fn state(&self) -> Result<BlockState, &'static str> {
        if self.id.len() > 256 || self.properties.len() > 64 {
            return Err("方块状态过大");
        }
        let mut state = BlockState::new(&self.id).map_err(|_| "无效方块 ID")?;
        for (k, v) in &self.properties {
            if k.len() > 256 || v.as_str().is_some_and(|s| s.len() > 256) {
                return Err("方块属性过长");
            }
            let value = match v {
                Value::Bool(b) => PropertyValue::Bool(*b),
                Value::String(s) => PropertyValue::String(s.clone()),
                Value::Number(n) => PropertyValue::Int(
                    n.as_i64()
                        .and_then(|i| i.try_into().ok())
                        .ok_or("方块属性必须是 32 位整数")?,
                ),
                _ => return Err("方块属性只能是布尔值、整数或文本"),
            };
            state
                .set_property(k.clone(), value)
                .map_err(|_| "无效属性名")?;
        }
        Ok(state)
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub browse: bool,
    pub sample: bool,
    pub place: bool,
    pub export: bool,
    pub reason: Option<&'static str>,
}

impl Verdict {
    fn restricted(sample: bool, reason: &'static str) -> Self {
        Self {
            browse: true,
            sample,
            place: false,
            export: false,
            reason: Some(reason),
        }
    }
}

fn row_entry(index: usize) -> Option<BedrockPaletteEntry> {
    let (id, row) = tables().bedrock_palette.get(index)?;
    BedrockPaletteEntry::new(id.clone(), row.clone(), default_bedrock_version()).ok()
}

/// Bedrock has no declared default. Prefer upright stairs and bottom slabs;
/// otherwise take the first row. Never combine independent property defaults.
pub fn default_material(platform: &str, id: &str) -> Option<Material> {
    let t = tables();
    match platform {
        "java" => {
            let spec = t.java.get(id.strip_prefix("minecraft:")?)?;
            Some(Material::new(
                platform,
                id,
                spec.fields
                    .iter()
                    .map(|f| (f.name.clone(), Value::from(f.default.as_str())))
                    .collect(),
            ))
        }
        "bedrock" => {
            let rows = t.bedrock_rows.get(id)?;
            let first = *rows.first()?;
            let index = if id.ends_with("_stairs") || id.contains("_slab") {
                rows.iter()
                    .copied()
                    .find(|&ix| {
                        t.bedrock_palette[ix].1.iter().any(|(name, value)| {
                            matches!(name.as_str(), "upside_down_bit" | "top_slot_bit")
                                && *value == NbtValue::Byte(0)
                        })
                    })
                    .unwrap_or(first)
            } else {
                first
            };
            Some(Material::from_state(
                platform,
                &row_entry(index)?.to_world_block_state()?,
            ))
        }
        _ => None,
    }
}

/// Sorted by full ID, with one selectable representative per ID.
pub fn catalog(platform: &str) -> Vec<Material> {
    let t = tables();
    match platform {
        "java" => t
            .java
            .keys()
            .filter_map(|k| default_material(platform, &format!("minecraft:{k}")))
            .collect(),
        "bedrock" => t
            .bedrock_rows
            .keys()
            .filter_map(|k| default_material(platform, k))
            .collect(),
        _ => Vec::new(),
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogStats {
    pub ids: usize,
    pub states: usize,
    pub placeable_ids: usize,
    pub exportable_ids: usize,
}

/// The construction policy applies per ID. Count each once, regardless of orientation.
pub fn catalog_stats(platform: &str) -> CatalogStats {
    let t = tables();
    let states = match platform {
        "java" => t
            .java
            .values()
            .map(|s| s.fields.iter().map(|f| f.values.len()).product::<usize>())
            .sum(),
        "bedrock" => t.bedrock_palette.len(),
        _ => 0,
    };
    let entries = catalog(platform);
    let mut stats = CatalogStats {
        ids: entries.len(),
        states,
        placeable_ids: 0,
        exportable_ids: 0,
    };
    for m in &entries {
        let verdict = evaluate(m);
        stats.placeable_ids += usize::from(verdict.place);
        stats.exportable_ids += usize::from(verdict.export);
    }
    stats
}

fn matches_nbt(v: &Value, expected: &NbtValue) -> bool {
    match expected {
        NbtValue::Byte(b @ (0 | 1)) => v.as_bool() == Some(*b == 1),
        NbtValue::Int(i) => v.as_i64() == Some(i64::from(*i)),
        NbtValue::String(s) => v.as_str() == Some(s.as_str()),
        _ => false,
    }
}

// None is a Java match, Some is the exact Bedrock palette row.
fn validate(m: &Material, partial: bool) -> Result<Option<usize>, &'static str> {
    let (version, format) = profile(&m.platform).ok_or("未知方块平台")?;
    if m.version != version {
        return Err("没有此版本的已验证方块目录");
    }
    if m.target_format != format {
        return Err("选材平台与目标格式不匹配");
    }
    let id =
        m.id.strip_prefix("minecraft:")
            .ok_or("需要目录中的完整 minecraft: 方块 ID")?;
    let t = tables();
    if m.platform == "java" {
        let spec = t.java.get(id).ok_or("Java 目录中没有此方块")?;
        if m.properties.len() > spec.fields.len() {
            return Err("Java 方块包含未知属性");
        }
        for (key, value) in &m.properties {
            let field = spec
                .fields
                .iter()
                .find(|f| f.name == *key)
                .ok_or("Java 方块包含未知属性")?;
            let text = value.as_str().ok_or("Java 方块属性必须是文本")?;
            if !field.values.iter().any(|s| s == text) {
                return Err("Java 方块属性值不在目录中");
            }
        }
        if !partial && m.properties.len() != spec.fields.len() {
            return Err("缺少 Java 方块属性");
        }
        Ok(None)
    } else {
        let rows = t.bedrock_rows.get(&m.id).ok_or("基岩版目录中没有此方块")?;
        let matched = rows.iter().copied().find(|&index| {
            let row = &t.bedrock_palette[index].1;
            (partial || row.len() == m.properties.len())
                && m.properties.len() <= row.len()
                && m.properties
                    .iter()
                    .all(|(key, v)| row.iter().any(|(name, n)| name == key && matches_nbt(v, n)))
        });
        matched
            .map(Some)
            .ok_or("基岩版属性缺失、类型或组合与原生调色板不符")
    }
}

pub fn evaluate(m: &Material) -> Verdict {
    evaluate_source(m, false, false)
}

pub fn evaluate_source(m: &Material, has_entity: bool, has_extra_layer: bool) -> Verdict {
    if has_entity {
        return Verdict::restricted(false, "方块实体或附加数据不能由单方块选材保留");
    }
    if has_extra_layer {
        return Verdict::restricted(false, "附加层不能由单方块选材保留");
    }
    check(m, false).0
}

/// Legacy brushes may omit properties. Never synthesize omitted values or
/// authorize export of an incomplete record on the strength of this check.
pub fn evaluate_legacy(state: &BlockState, platform: &str) -> Verdict {
    check(&Material::from_state(platform, state), true).0
}

pub fn bedrock_entry(m: &Material) -> Option<BedrockPaletteEntry> {
    let (verdict, row) = check(m, false);
    if !verdict.export {
        return None;
    }
    row_entry(row?)
}

/// A native gate in a sparse snapshot is a single, entity-free cell. A copy
/// preserves its authored wall bit and direction verbatim. This says nothing
/// about placement, neighbour updates or a new orientation in another scene.
pub(crate) fn snapshot_entry(m: &Material) -> Option<BedrockPaletteEntry> {
    if m.id == "minecraft:fence_gate" || m.id.ends_with("_fence_gate") {
        let row = validate(m, false).ok()??;
        if m.properties.len() != 3
            || !matches!(
                m.properties.get("direction").and_then(Value::as_i64),
                Some(0..=3)
            )
            || !["in_wall_bit", "open_bit"]
                .iter()
                .all(|k| m.properties.get(*k).is_some_and(Value::is_boolean))
        {
            return None;
        }
        row_entry(row)
    } else {
        bedrock_entry(m)
    }
}

fn check(m: &Material, partial: bool) -> (Verdict, Option<usize>) {
    let row = match validate(m, partial) {
        Ok(row) => row,
        Err(reason) => return (Verdict::restricted(false, reason), None),
    };
    let id = m.id.trim_start_matches("minecraft:");
    if let Some(reason) = restriction(id) {
        return (Verdict::restricted(false, reason), None);
    }
    let export = !partial || validate(m, false).is_ok();
    (
        Verdict {
            browse: true,
            sample: true,
            place: true,
            export,
            reason: (!export).then_some("旧笔刷属性不完整，导出须另行预检"),
        },
        row,
    )
}

// A positive construction subset. Membership of the mapping table alone does
// not authorize creation of a block entity, a second cell or a dynamic block.
pub(crate) fn unsafe_snapshot_block(id: &str) -> bool {
    id.starts_with("infested_")
        || matches!(
            id,
            "command_block"
                | "chain_command_block"
                | "repeating_command_block"
                | "structure_block"
                | "structure_void"
                | "jigsaw"
                | "barrier"
                | "tnt"
                | "fire"
                | "soul_fire"
                | "lava"
                | "flowing_lava"
                | "portal"
                | "nether_portal"
                | "end_portal"
                | "end_gateway"
                | "spawner"
                | "mob_spawner"
        )
}
fn restriction(id: &str) -> Option<&'static str> {
    if unsafe_snapshot_block(id) {
        return Some("危险或特殊用途方块仅可查看");
    }
    if id.ends_with("_door")
        || id.ends_with("_bed")
        || matches!(
            id,
            "bed"
                | "double_plant"
                | "tall_grass"
                | "sunflower"
                | "peony"
                | "rose_bush"
                | "large_fern"
                | "lilac"
                | "pitcher_plant"
                | "pitcher_crop"
                | "small_dripleaf"
                | "small_dripleaf_block"
                | "piston"
                | "sticky_piston"
                | "piston_head"
                | "moving_piston"
        )
    {
        return Some("多格构件需要配对放置");
    }
    if [
        "chest",
        "_sign",
        "_banner",
        "shulker_box",
        "furnace",
        "_skull",
        "_head",
        "_campfire",
    ]
    .iter()
    .any(|suffix| id.ends_with(suffix))
        || id.starts_with("potted_")
        || matches!(
            id,
            "barrel"
                | "beacon"
                | "beehive"
                | "bee_nest"
                | "bell"
                | "brewing_stand"
                | "campfire"
                | "chiseled_bookshelf"
                | "conduit"
                | "decorated_pot"
                | "dispenser"
                | "dropper"
                | "enchanting_table"
                | "flower_pot"
                | "hopper"
                | "jukebox"
                | "lectern"
                | "noteblock"
                | "skull"
                | "smoker"
                | "suspicious_gravel"
                | "suspicious_sand"
        )
    {
        return Some("需要保留方块实体数据");
    }
    if [
        "_planks",
        "_wood",
        "_log",
        "_hyphae",
        "_stairs",
        "_slab",
        "_wool",
        "_glass",
        "_glass_pane",
        "_concrete",
        "_terracotta",
        "_carpet",
        "_bricks",
        "_tiles",
        "_sandstone",
        "_deepslate",
        "_blackstone",
        "_basalt",
        "_cobblestone",
        "_granite",
        "_andesite",
        "_diorite",
        "_copper",
        "_copper_block",
        "_ore",
        "_leaves",
        "_fence",
        "_trapdoor",
        "_froglight",
    ]
    .iter()
    .any(|s| id.ends_with(s))
        || matches!(
            id,
            "air"
                | "stone"
                | "stonebrick"
                | "smooth_stone"
                | "cobblestone"
                | "brick_block"
                | "bricks"
                | "mud_bricks"
                | "granite"
                | "andesite"
                | "diorite"
                | "sandstone"
                | "deepslate"
                | "calcite"
                | "dripstone_block"
                | "tuff"
                | "basalt"
                | "blackstone"
                | "netherrack"
                | "nether_brick"
                | "end_stone"
                | "obsidian"
                | "crying_obsidian"
                | "prismarine"
                | "dark_prismarine"
                | "purpur_block"
                | "purpur_pillar"
                | "quartz_block"
                | "quartz_pillar"
                | "chiseled_quartz_block"
                | "smooth_quartz"
                | "bone_block"
                | "stone_block_slab2"
                | "stone_block_slab3"
                | "stone_block_slab4"
                | "double_stone_block_slab2"
                | "double_stone_block_slab3"
                | "double_stone_block_slab4"
                | "wood"
                | "planks"
                | "crimson_stem"
                | "warped_stem"
                | "stripped_crimson_stem"
                | "stripped_warped_stem"
                | "bamboo_block"
                | "stripped_bamboo_block"
                | "bamboo_mosaic"
                | "bookshelf"
                | "crafting_table"
                | "leaves"
                | "leaves2"
                | "trapdoor"
                | "glass"
                | "glass_pane"
                | "concrete"
                | "terracotta"
                | "hardened_clay"
                | "stained_hardened_clay"
                | "clay"
                | "dirt"
                | "coarse_dirt"
                | "grass"
                | "grass_block"
                | "sand"
                | "red_sand"
                | "gravel"
                | "mud"
                | "packed_mud"
                | "moss_block"
                | "water"
                | "snow_block"
                | "snow"
                | "snow_layer"
                | "ice"
                | "blue_ice"
                | "packed_ice"
                | "gold_block"
                | "iron_block"
                | "diamond_block"
                | "emerald_block"
                | "coal_block"
                | "copper_block"
                | "netherite_block"
                | "lapis_block"
                | "amethyst_block"
                | "raw_iron_block"
                | "raw_gold_block"
                | "ancient_debris"
                | "glowstone"
                | "sea_lantern"
                | "shroomlight"
                | "lantern"
                | "soul_lantern"
                | "iron_bars"
                | "chain"
        )
    {
        return None;
    }
    Some("此方块的单格放置或邻接规则尚未验证")
}
