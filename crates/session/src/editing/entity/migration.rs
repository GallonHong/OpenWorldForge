//! Policy shared by immutable Bedrock window extraction and sparse structure
//! encoding. Never infer an entity from a palette entry or copy a bare shell
//! without an explicit geometry-only request.
use super::*;
use owf_world::block::PropertyValue;

type Point = [i32; 3];
type Fields = Vec<(String, NbtValue)>;

#[derive(Debug, Copy, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    #[default]
    Lossless,
    Building,
    Training,
}

pub(crate) struct Transfer {
    pub raw: Option<Vec<u8>>,
    pub kind: String,
    pub stripped: Option<&'static str>,
    pub partner: Option<Point>,
}

pub(crate) fn shell(id: &str) -> Option<&'static str> {
    let name = id.strip_prefix("minecraft:")?;
    Some(match name {
        "chest" => "Chest",
        "trapped_chest" => "TrappedChest",
        "barrel" => "Barrel",
        "hopper" => "Hopper",
        "dispenser" => "Dispenser",
        "dropper" => "Dropper",
        "smoker" | "lit_smoker" => "Smoker",
        "furnace" | "lit_furnace" => "Furnace",
        "blast_furnace" | "lit_blast_furnace" => "BlastFurnace",
        "shulker_box" | "undyed_shulker_box" => "ShulkerBox",
        s if s.ends_with("_shulker_box") => "ShulkerBox",
        s if s.ends_with("_hanging_sign") => "HangingSign",
        s if s.ends_with("_sign") => "Sign",
        "standing_banner" | "wall_banner" => "Banner",
        "bed" => "Bed",
        "frame" | "glow_frame" => "ItemFrame",
        "suspicious_sand" | "suspicious_gravel" => "BrushableBlock",
        "jukebox" => "Jukebox",
        "flower_pot" => "FlowerPot",
        "cauldron" => "Cauldron",
        "chiseled_bookshelf" => "ChiseledBookshelf",
        _ => return None,
    })
}

pub(crate) fn bed_partner(state: &BlockState, at: Point) -> Result<Point, &'static str> {
    let Some(PropertyValue::Bool(head)) = state.property("head_piece_bit") else {
        return Err("床缺少床头状态");
    };
    let (dx, dz) = match state.property("direction") {
        Some(PropertyValue::Int(0)) => (0, 1),
        Some(PropertyValue::Int(1)) => (-1, 0),
        Some(PropertyValue::Int(2)) => (0, -1),
        Some(PropertyValue::Int(3)) => (1, 0),
        _ => return Err("床的朝向无效"),
    };
    let sign = if *head { -1 } else { 1 };
    Ok([
        at[0].checked_add(dx * sign).ok_or("床坐标越界")?,
        at[1],
        at[2].checked_add(dz * sign).ok_or("床坐标越界")?,
    ])
}

fn paired(fields: &Fields, state: &BlockState, at: Point) -> Result<Option<Point>, &'static str> {
    if ["pairx", "pairz", "pairlead"]
        .iter()
        .any(|key| find_field(fields, key).is_some())
    {
        let p = bedrock_is_double_chest(fields).ok_or("双箱配对字段无效")?;
        if p[0].abs_diff(at[0]).saturating_add(p[2].abs_diff(at[2])) != 1 {
            return Err("双箱另一半不相邻");
        }
        return Ok(Some(p));
    }
    if state.id() == "minecraft:bed" {
        return bed_partner(state, at).map(Some);
    }
    Ok(None)
}

// Only these fields can contribute visual data to a building copy. No
// arbitrary tags, player names, inventories, interaction state or ownership.
fn simplify(kind: &str, fields: &mut Fields) {
    fields.retain(|(k, v)| {
        if matches!(k.as_str(), "id" | "x" | "y" | "z") {
            return true;
        }
        match (kind, k.as_str()) {
            (_, "isMovable") | ("Chest" | "TrappedChest", "pairlead") => {
                matches!(v, NbtValue::Byte(0 | 1))
            }
            ("Chest" | "TrappedChest", "pairx" | "pairz") => matches!(v, NbtValue::Int(_)),
            ("ItemFrame", "ItemRotation") => {
                matches!(v,NbtValue::Float(bits) if f32::from_bits(*bits).is_finite())
            }
            ("ShulkerBox", "facing")
            | ("Bed", "color")
            | ("Banner", "Base" | "Type")
            | ("Cauldron", "CustomColor")
            | ("Sign" | "HangingSign", "IsWaxed") => {
                matches!(v, NbtValue::Byte(_) | NbtValue::Int(_))
            }
            ("Banner", "Patterns") => valid_patterns(v),
            ("Sign" | "HangingSign", "Text") => matches!(v, NbtValue::String(_)),
            ("Sign" | "HangingSign", "FrontText" | "BackText") => {
                matches!(v, NbtValue::Compound(_))
            }
            ("FlowerPot", "PlantBlock") => valid_plant(v),
            _ => false,
        }
    });
    for (name, v) in fields {
        if matches!(name.as_str(), "FrontText" | "BackText")
            && let NbtValue::Compound(row) = v
        {
            row.retain(|(k, v)| {
                matches!(
                    (k.as_str(), v),
                    ("Text", NbtValue::String(_))
                        | ("IgnoreLighting", NbtValue::Byte(_))
                        | ("SignTextColor", NbtValue::Int(_))
                )
            });
        }
    }
}

fn valid_patterns(value: &NbtValue) -> bool {
    let NbtValue::List { items, .. } = value else {
        return false;
    };
    items.len() <= 64
        && items.iter().all(|v| {
            let NbtValue::Compound(row) = v else {
                return false;
            };
            row.len() == 2
                && get_str(row, "Pattern").is_some_and(|s| s.len() <= 64)
                && matches!(get_int(row, "Color"), Some(0..=15))
        })
}

fn valid_plant(value: &NbtValue) -> bool {
    let NbtValue::Compound(data) = value else {
        return false;
    };
    get_str(data,"name").is_some_and(|n|n.starts_with("minecraft:") && n.len()<=128)
    && data.iter().all(|(k,v)|match k.as_str(){
        "name"=>true,"version"=>matches!(v,NbtValue::Int(_)),
        "states"=>matches!(v,NbtValue::Compound(s) if s.iter().all(|(_,v)|matches!(v,NbtValue::String(_)|NbtValue::Byte(_)|NbtValue::Int(_)))),
        _=>false
    })
}

fn valid_item(v: &NbtValue) -> bool {
    let NbtValue::Compound(row) = v else {
        return false;
    };
    get_str(row, "Name").is_some_and(|s| !s.is_empty())
        && matches!(get_int(row, "Count"), Some(1..=127))
}

fn validate_extra(kind: &str, fields: &Fields) -> bool {
    let optional = |name, check: fn(&NbtValue) -> bool| find_field(fields, name).is_none_or(check);
    match kind {
        "Bed" => matches!(get_int(fields, "color"), Some(0..=15)),
        "Banner" => {
            matches!(get_int(fields, "Base"), Some(0..=15)) && optional("Patterns", valid_patterns)
        }
        "FlowerPot" => optional("PlantBlock", valid_plant),
        // Native shelves use six position-ordered records, including empty
        // placeholders with no stack Count. They do not use container Slot.
        "ChiseledBookshelf" => optional("Items", |v| {
            let NbtValue::List { items, .. } = v else {
                return false;
            };
            items.len() <= 6
                && items.iter().all(|i| {
                    valid_item(i)
                        || matches!(i,NbtValue::Compound(row)
                if get_str(row,"Name").is_some() && find_field(row,"Count").is_none())
                })
        }),
        "ItemFrame" => {
            optional("Item", valid_item)
                && optional(
                    "ItemRotation",
                    |v| matches!(v,NbtValue::Float(n) if f32::from_bits(*n).is_finite()),
                )
        }
        "BrushableBlock" => {
            optional("type", |v| matches!(v, NbtValue::String(_)))
                && optional("brush_count", |v| matches!(v, NbtValue::Int(0..)))
                && optional("item", valid_item)
                && optional("Item", valid_item)
        }
        "Jukebox" => optional("RecordItem", valid_item),
        "Cauldron" => {
            optional("PotionType", |v| matches!(v, NbtValue::Short(_)))
                && optional("PotionId", |v| matches!(v, NbtValue::Short(_)))
                && optional("IsSplash", |v| matches!(v, NbtValue::Byte(0 | 1)))
        }
        _ => false,
    }
}

pub(crate) fn prepare(
    mode: Mode,
    state: &BlockState,
    at: Point,
    raw: Option<&[u8]>,
) -> Result<Option<Transfer>, &'static str> {
    let Some(expected) = shell(state.id()) else {
        return if raw.is_some()
            || expected_java_entity_id(state.id()).is_some()
            || is_dangerous_entity_id(state.id())
        {
            Err("缺少可无损迁移的方块实体")
        } else {
            Ok(None)
        };
    };
    let Some(raw) = raw else {
        if mode != Mode::Training {
            return Err("缺少可无损迁移的方块实体");
        }
        return Ok(Some(Transfer {
            raw: None,
            kind: expected.into(),
            stripped: Some("训练几何：缺少源实体"),
            partner: if expected == "Bed" {
                Some(bed_partner(state, at)?)
            } else {
                None
            },
        }));
    };
    let mut root = read_le_root(raw, entity_limits()).map_err(|_| "基岩实体 NBT 损坏或超限")?;
    if !root.name.is_empty() || ["x","y","z"].into_iter().zip(at).any(|(key,value)|
        !matches!(find_field(&root.entries,key),Some(NbtValue::Int(n)) if *n==value)) {
        return Err("基岩实体原点与方块不一致");
    }
    let kind = get_str(&root.entries, "id")
        .ok_or("基岩实体缺少类型")?
        .to_owned();
    if kind != expected && !(expected == "TrappedChest" && kind == "Chest") {
        return Err("基岩方块与实体类型不匹配");
    }
    let verdict = validate_bedrock_entity(&root.entries);
    if matches!(verdict, EntityVerdict::SafetyBlocked(_)) {
        return Err("该方块实体受安全限制，禁止迁移");
    }
    let partner = paired(&root.entries, state, at)?;
    let (raw, stripped) = match mode {
        Mode::Lossless => {
            if !matches!(verdict, EntityVerdict::Allow) && !validate_extra(&kind, &root.entries) {
                return Err("基岩方块实体内容不支持无损迁移");
            }
            (Some(raw.to_vec()), None)
        }
        Mode::Building => {
            simplify(&kind, &mut root.entries);
            let bytes = write_le_root(&root).map_err(|_| "基岩建筑实体编码失败")?;
            (
                Some(bytes),
                Some("建筑副本：仅保留安全外观和配对，省略库存与运行数据"),
            )
        }
        Mode::Training => (None, Some("训练几何：不含方块实体、库存或配对数据")),
    };
    Ok(Some(Transfer {
        raw,
        kind,
        stripped,
        partner,
    }))
}
