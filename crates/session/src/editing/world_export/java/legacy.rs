//! Preserve the original Level wrapper, entities, ticks, biomes, and unknown
//! records. Do not upgrade a chunk or guess a missing section while exporting.
use super::{BTreeMap, BlockState, Change, N, NbtRoot, Result, patch_states};
use owf_world::grid::split;
use std::sync::OnceLock;

// Use the exact checked-in Archivox-derived table used by the 1.12 reader.
// Only invert unique, stateless, non-emissive opaque construction blocks.
fn reversible() -> &'static BTreeMap<&'static str, Option<u16>> {
    const SOLIDS: &[u16] = &[
        1, 3, 4, 5, 24, 35, 41, 42, 45, 48, 49, 57, 80, 82, 87, 98, 112, 121, 133, 155, 159, 168,
        172, 173, 179, 201, 206, 215, 251,
    ];
    static VALUES: OnceLock<BTreeMap<&'static str, Option<u16>>> = OnceLock::new();
    VALUES.get_or_init(|| {
        let mut out = BTreeMap::new();
        for row in include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../formats/src/legacy_java/states.tsv"
        ))
        .lines()
        {
            let mut fields = row.split('\t');
            let code = fields.next().unwrap().parse::<u16>().unwrap();
            let name = fields.next().unwrap();
            if fields.next().is_some() || !SOLIDS.contains(&(code >> 4)) {
                continue;
            }
            out.entry(name)
                .and_modify(|v| *v = None)
                .or_insert(Some(code));
        }
        out
    })
}
fn key(state: &BlockState) -> Option<u16> {
    if !state.properties().is_empty() {
        return None;
    }
    reversible().get(state.id()).copied().flatten()
}
pub(super) fn ordinary(state: &BlockState, version: i32) -> bool {
    if key(state).is_some() {
        return true;
    }
    // Numeric IDs are never inferred from this list. Require a full validated
    // state for blocks with properties, even when they are the old material.
    let introduced = match state.name() {
        "grass_block" | "podzol" | "mycelium" | "oak_log" | "spruce_log" | "birch_log"
        | "jungle_log" | "acacia_log" | "dark_oak_log" => 1519,
        "blackstone"
        | "polished_blackstone"
        | "polished_blackstone_bricks"
        | "crimson_planks"
        | "warped_planks" => 2566,
        "deepslate" | "cobbled_deepslate" | "polished_deepslate" | "deepslate_bricks"
        | "deepslate_tiles" | "calcite" | "tuff" => 2724,
        _ => return false,
    };
    version >= introduced && super::evaluate(&super::Material::from_state("java", state)).export
}

fn bytes<'a>(section: &'a mut N, name: &str, size: usize) -> Result<&'a mut [i8]> {
    match section.field_mut(name) {
        Some(N::ByteArray(data)) if data.len() == size => Ok(data),
        _ => Err(format!("1.12 子区块 {name} 长度无效，不能重建原记录")),
    }
}
fn numeric(section: &mut N, edits: &[&Change]) -> Result<()> {
    for c in edits {
        let (Some(old), Some(new)) = (key(&c.before), key(&c.after)) else {
            return Err(format!(
                "格 {:?} 缺少唯一的 1.12 不透明整块映射，已保留工程，请改用可逆的基础建材",
                c.at
            ));
        };
        let i = usize::from(split(c.at).1);
        let shift = 4 * (i & 1);
        let high = if section.field("Add").is_some() {
            (bytes(section, "Add", 2048)?[i / 2] as u8 >> shift) & 15
        } else {
            0
        };
        let low = bytes(section, "Blocks", 4096)?[i] as u8;
        let meta = bytes(section, "Data", 2048)?[i / 2] as u8;
        if high != 0 || u16::from(low) != old >> 4 || u16::from((meta >> shift) & 15) != old & 15 {
            return Err(format!("格 {:?} 的旧数字 ID、附加值或扩展编号不唯一", c.at));
        }
        bytes(section, "Blocks", 4096)?[i] = (new >> 4) as i8;
        bytes(section, "Data", 2048)?[i / 2] =
            ((meta & !(15 << shift)) | (((new & 15) as u8) << shift)) as i8;
    }
    Ok(())
}

pub(super) fn update(
    root: &mut NbtRoot,
    changes: &[Change],
    version: i32,
    source_version: i32,
) -> Result<()> {
    let numeric_format = matches!(version, 1139 | 1241 | 1343);
    let palette_format = matches!(version, 1519..=2230 | 2566..=2730);
    if version > source_version || !(numeric_format || palette_format) {
        return Err(format!(
            "未确认 Java 区块版本 {version} 与存档版本 {source_version} 的位布局，请保留工程并核验区块来源"
        ));
    }
    let level = root.field_mut("Level").ok_or("缺少旧版区块 Level")?;
    let complete = match level.field("Status") {
        Some(N::String(status)) => matches!(
            status.as_str(),
            "full" | "minecraft:full" | "postprocessed" | "fullchunk"
        ),
        None => true,
        _ => false,
    };
    if !complete
        || level
            .field("TerrainPopulated")
            .is_some_and(|v| !matches!(v, N::Byte(1)))
    {
        return Err("旧版 Java 区块尚未生成完毕，请先在原版本完成生成".into());
    }
    let mut by_y = BTreeMap::<i32, Vec<&Change>>::new();
    let mut relight = false;
    for change in changes {
        if !numeric_format {
            let opaque = ordinary(&change.before, version);
            if !(opaque
                || change.before.is_air()
                || (change.before.name() == "glass" && change.before.properties().is_empty()))
            {
                return Err(format!(
                    "格 {:?} 原方块 {} 缺少旧版安全替换依据，保留工程",
                    change.at, change.before
                ));
            }
            if !opaque || !ordinary(&change.after, version) {
                if version < 1952 {
                    return Err(format!(
                        "格 {:?} 涉及旧版高度或遮光变化，1.13 仅支持不透明整块互换",
                        change.at
                    ));
                }
                relight = true;
            }
        }
        by_y.entry(change.at[1].div_euclid(16))
            .or_default()
            .push(change);
    }
    let Some(N::List {
        elem_type: 10,
        items: sections,
    }) = level.field_mut("Sections")
    else {
        return Err("旧版 Java 缺少 Sections，不能另建区块".into());
    };
    for section in sections {
        let y = match section.field("Y") {
            Some(N::Byte(y)) => i32::from(*y),
            Some(N::Int(y)) => *y,
            _ => return Err("旧版 Java 子区块 Y 无效".into()),
        };
        if let Some(rows) = by_y.remove(&y) {
            if numeric_format {
                numeric(section, &rows)?;
            } else {
                if section.field("Add").is_some() {
                    return Err("旧版调色板和扩展数字 ID 同时存在，不能判定应当改写的记录".into());
                }
                patch_states(section, &rows, version, true)?;
            }
        }
        if relight && let N::Compound(fields) = section {
            fields.retain(|(k, _)| !matches!(k.as_str(), "SkyLight" | "BlockLight"));
        }
    }
    if !by_y.is_empty() {
        return Err("缺少已核验的旧版子区块，不能用空气填充".into());
    }
    if relight {
        if level.field("HeightMap").is_some() || level.field("LightPopulated").is_some() {
            return Err("区块混用新旧高度或光照记录，请保留工程".into());
        }
        if let Some(h) = level.field_mut("Heightmaps") {
            super::invalidate_heightmaps(h)?;
        }
        if let N::Compound(fields) = level {
            fields.retain(|(k, _)| k != "isLightOn");
        }
    }
    Ok(())
}
