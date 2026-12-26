//! Java 1.12 Anvil. The original NBT is read only. Do not forward old block
//! entities to a modern schematic without a version-aware migration.
//! Registry and stair rules adapted from Archivox 2.0.2 (Apache-2.0).
//! See THIRD_PARTY.md and tools/platform-bridge/generate-legacy-java.mjs.
use super::{BlockState, PropertyValue, Result, Tag, Volume, join, split, world_index};
use std::{
    collections::{BTreeSet, HashMap},
    sync::OnceLock,
};

pub(super) const UNSUPPORTED: &str = "旧版 Java 目前支持 1.12、1.12.1、1.12.2 的数字 ID 区块";
const UNKNOWN: &str = "旧版方块编号或附加值未识别";
const ENTITY: &str = "旧版方块实体仅供几何复核";
const CONNECT: &str = "旧版连接状态需复核";
const DYNAMIC: &str = "旧版动态状态需复核";
type Pos = [i32; 3];

fn registry() -> &'static [Option<BlockState>] {
    static TABLE: OnceLock<Vec<Option<BlockState>>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut values = vec![None; 4096];
        // The table is build input, never supplied by a map. Strings, properties
        // and domains are validated by the offline generator against the catalog.
        for row in include_str!("legacy_java/states.tsv").lines() {
            let mut cols = row.split('\t');
            let key: usize = cols.next().unwrap().parse().unwrap();
            let mut state = BlockState::new(cols.next().unwrap()).unwrap();
            for kv in cols {
                let (k, v) = kv.split_once('=').unwrap();
                assert!(state.set_property(k, v).unwrap().is_none());
            }
            assert!(values[key].replace(state).is_none());
        }
        values
    })
}

fn bytes<'a>(v: &Tag<'a>, len: usize) -> Result<&'a [u8]> {
    match v {
        Tag::Bytes(b) if b.len() == len => Ok(b),
        _ => Err("旧版 Java 的 Blocks 须 4096 字节，Data 和可选 Add 须各 2048 字节"),
    }
}

fn nibble(bytes: &[u8], i: usize) -> u16 {
    u16::from((bytes[i / 2] >> ((i & 1) * 4)) & 15)
}

fn property<'a>(state: &'a BlockState, name: &str) -> Option<&'a str> {
    match state.property(name) {
        Some(PropertyValue::String(value)) => Some(value),
        _ => None,
    }
}
fn set(state: &mut BlockState, k: &str, v: &str) -> Result<()> {
    state.set_property(k, v).map_err(|_| "旧版方块属性无效")?;
    Ok(())
}

#[derive(Clone, Copy)]
struct Entry {
    slot: u16,
    loss: Option<&'static str>,
    neighbours: bool,
}

fn translate(world: &mut Volume, key: u16) -> Result<Entry> {
    let mut loss = None;
    let id = key >> 4;
    let state = if let Some(Some(state)) = registry().get(usize::from(key)) {
        state.clone()
    } else {
        loss = Some(UNKNOWN);
        BlockState::new(format!("owf:legacy_{}_{}", id, key & 15)).map_err(|_| UNKNOWN)?
    };
    let name = state.id();
    let neighbours = (id == 175 && key & 8 != 0)
        || name.ends_with("_stairs")
        || name.ends_with("_door")
        || name.ends_with("_fence")
        || name.ends_with("_pane")
        || name.ends_with("_wall")
        || name == "minecraft:iron_bars";
    if loss.is_none() {
        loss = match id {
            217 => Some("结构空位不能转换成显式空气"),
            26 | 140 | 144 | 176 | 177 => Some(ENTITY),
            18 | 55 | 106 | 132 | 161 | 175 => Some(DYNAMIC),
            _ if neighbours => Some(CONNECT),
            _ => None,
        };
    }
    Ok(Entry {
        slot: world.register(state)?,
        loss,
        neighbours,
    })
}

pub(super) fn read(
    world: &mut Volume,
    root: &Tag,
    level: &Tag,
    seen: &mut BTreeSet<[i32; 2]>,
) -> Result<Vec<Pos>> {
    if !matches!(
        root.map()?.get("DataVersion"),
        Some(Tag::Int(1139 | 1241 | 1343))
    ) {
        return Err(UNSUPPORTED);
    }
    let (Tag::Int(x), Tag::Int(z)) = (level.field("xPos")?, level.field("zPos")?) else {
        return Err("旧版 Java 区块坐标无效");
    };
    let (x, z) = (*x, *z);
    if !seen.insert([x, z]) {
        return Err("重复区块坐标");
    }
    let sections = level.field("Sections")?.list()?;
    if sections.len() > 16 {
        return Err("旧版 Java 高度超过 256 格");
    }
    let mut cache = HashMap::<u16, Entry>::new();
    let mut pending = vec![];
    for section in sections {
        let fields = section.map()?;
        if fields.contains_key("Palette")
            || fields.contains_key("BlockStates")
            || fields.contains_key("block_states")
        {
            return Err(UNSUPPORTED);
        }
        let y = section.field("Y")?.number()?;
        let page = [x, y, z];
        if !(0..16).contains(&y) || join(page, 4095).is_none() {
            return Err("旧版子区块坐标越界");
        }
        if !world.known_pages.insert(page) {
            return Err("区块包含重复子区块");
        }
        let blocks = bytes(section.field("Blocks")?, 4096)?;
        let data = bytes(section.field("Data")?, 2048)?;
        let add = fields.get("Add").map(|v| bytes(v, 2048)).transpose()?;
        for (i, &lo) in blocks.iter().enumerate() {
            let hi = add.map_or(0, |buf| nibble(buf, i));
            let key = (hi << 12) | (u16::from(lo) << 4) | nibble(data, i);
            if key == 0 {
                continue;
            }
            let entry = match cache.get(&key) {
                Some(&entry) => entry,
                None => {
                    let v = translate(world, key)?;
                    cache.insert(key, v);
                    v
                }
            };
            let at = join(page, i as u16).ok_or("旧版方块坐标越界")?;
            if let Some(reason) = entry.loss {
                world.extraction_losses.insert(at, reason);
            }
            if entry.neighbours {
                pending.push(at);
            }
            world.put(at, entry.slot)?;
        }
    }
    if let Some(tags) = level.map()?.get("TileEntities") {
        for item in tags.list()? {
            let coord = |k| match item.field(k)? {
                Tag::Int(n) => Ok(*n),
                _ => Err("旧版方块实体坐标无效"),
            };
            let p = [coord("x")?, coord("y")?, coord("z")?];
            if !(0..256).contains(&p[1])
                || world_index::block_to_chunk([p[0], p[2]]) != [x, z]
                || world.entity_cells.len() >= 8192
                || !world.entity_cells.insert(p)
            {
                return Err("旧版方块实体坐标重复、越界或数量超限");
            }
            // Retain only visual properties. No inventory, commands, profiles,
            // URLs, sign text, etc. are read into the portable asset format.
            world.extraction_losses.insert(p, ENTITY);
            entities::visual(world, p, item)?;
        }
    }
    world.chunks += 1;
    Ok(pending)
}
mod entities;
mod neighbours;
pub(super) use neighbours::resolve;
