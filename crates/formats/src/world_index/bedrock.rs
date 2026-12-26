//! Persistent v8/v9 palettes only. Non-Overworld records are indexed by
//! dimension but never projected onto Overworld coordinates.
use super::leveldb::{self, Cache, Key, Location, byte, take, uint};
use super::{Coord, RUNTIME, Result, UNSUPPORTED_SECTION, Volume, Window, check, window};
use crate::nbt::{Tag, root_prefix};
use std::collections::{BTreeMap, BTreeSet};

pub struct BedrockIndex {
    entries: BTreeMap<Key, Location>,
    bytes: usize,
}

impl BedrockIndex {
    /// Input keys are basenames under db/. Only active files named by the
    /// manifest and current/previous WAL generations can contribute records.
    pub fn open(files: BTreeMap<String, Vec<u8>>, cancelled: impl Fn() -> bool) -> Result<Self> {
        let entries = leveldb::open(files, &cancelled)?;
        let mut unique = BTreeSet::new();
        let mut bytes = std::mem::size_of::<Self>();
        for (key, loc) in &entries {
            check(&cancelled)?;
            if key.at.iter().any(|n| n.checked_mul(16).is_none()) {
                return Err("基岩区块坐标超出 i32 方块范围");
            }
            bytes += std::mem::size_of::<(Key, Location)>() + 32;
            if unique.insert(loc.bytes.as_ptr()) {
                bytes += loc.bytes.len() + 16
            }
        }
        Ok(Self { entries, bytes })
    }

    /// Retained compressed blocks, WAL payloads and estimated map overhead.
    /// Excludes temporary decompression buffers and caller-owned snapshots.
    pub fn approximate_bytes(&self) -> usize {
        self.bytes
    }
    pub fn coordinates(&self) -> Vec<Coord> {
        self.entries
            .keys()
            .filter(|k| k.dimension == 0)
            .map(|k| k.at)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
    pub fn dimensions(&self) -> Vec<i32> {
        self.entries
            .keys()
            .map(|k| k.dimension)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
    pub fn window(&self, center: Coord, cancelled: impl Fn() -> bool) -> Result<Window> {
        let mut cache = Cache::default();
        let mut budget = 32 * 1024 * 1024;
        window(center, "bedrock", &cancelled, |at, world| {
            let key = |y| Key {
                at,
                dimension: 0,
                y,
            };
            let mut found = false;
            for (index, (key, loc)) in self.entries.range(key(-128)..=key(129)).enumerate() {
                check(&cancelled)?;
                if key.y > 127 {
                    if !found {
                        return Err(super::NO_SECTIONS);
                    }
                    break;
                }
                if index >= 32 {
                    return Err("基岩区块超过 32 个子区块");
                }
                let data = cache.value(loc)?;
                if data.len() > budget {
                    return Err("基岩窗口子区块总量超过 32 MiB");
                }
                budget -= data.len();
                section(world, key, data, &cancelled)?;
                found = true;
            }
            if let Some(loc) = self.entries.get(&key(130)) {
                let mut data = cache.value(loc)?;
                budget = budget
                    .checked_sub(data.len())
                    .ok_or("基岩窗口实体超出读取预算")?;
                while !data.is_empty() {
                    check(&cancelled)?;
                    let root = root_prefix(&mut data, true)?;
                    let pos = [
                        root.field("x")?.number()?,
                        root.field("y")?.number()?,
                        root.field("z")?.number()?,
                    ];
                    if super::block_to_chunk([pos[0], pos[2]]) != at
                        || !world.entity_cells.insert(pos)
                        || world.entity_cells.len() > 8192
                    {
                        return Err("基岩方块实体坐标重复、越界或数量超限");
                    }
                }
            }
            world.chunks += usize::from(found);
            Ok(found)
        })
    }
}

fn section(
    world: &mut Volume,
    key: &Key,
    mut data: &[u8],
    cancelled: &impl Fn() -> bool,
) -> Result<()> {
    let version = byte(&mut data)?;
    if !matches!(version, 8 | 9) {
        return Err(UNSUPPORTED_SECTION);
    }
    let layers = byte(&mut data)?;
    if !(1..=4).contains(&layers) {
        return Err("基岩子区块存储层数无效");
    }
    if version == 9 && i16::from(byte(&mut data)? as i8) != key.y {
        return Err("SubChunk v9 高度与键不符");
    }
    let [x, z] = key.at;
    let y = i32::from(key.y);
    for layer in 0..layers {
        check(cancelled)?;
        let header = byte(&mut data)?;
        if header & 1 != 0 {
            return Err(RUNTIME);
        }
        let bits = usize::from(header >> 1);
        let (words, per_word, count) = match bits {
            0 => (&[][..], 1, 1),
            1..=6 | 8 | 16 => {
                let per = 32 / bits;
                let raw = take(&mut data, 4096usize.div_ceil(per) * 4)?;
                (raw, per, uint(&mut data)? as usize)
            }
            _ => return Err("基岩索引位宽无效"),
        };
        if !(1..=4096).contains(&count) || count > 1usize << bits {
            return Err("基岩调色板长度无效");
        }
        let mut entries = Vec::with_capacity(count);
        for i in 0..count {
            if i % 128 == 0 {
                check(cancelled)?
            }
            let entry = root_prefix(&mut data, true)?;
            if let Some(states) = entry.map()?.get("states")
                && states.map()?.len() > 128
            {
                return Err("基岩方块属性数量过多");
            }
            entries.push(entry);
        }
        let reserved = entries
            .iter()
            .map(|entry| Ok(entry.field("name")?.text()? == "minecraft:structure_void"))
            .collect::<Result<Vec<_>>>()?;
        let ids = world.palette(&Tag::List(entries), false)?;
        if bits == 0 && ids == [0] && !reserved[0] {
            continue;
        }
        for i in 0..4096 {
            let index = if bits == 0 {
                0
            } else {
                let off = i / per_word * 4;
                let word = u32::from_le_bytes(words[off..off + 4].try_into().unwrap());
                ((word >> ((i % per_word) * bits)) & ((1 << bits) - 1)) as usize
            };
            let id = *ids.get(index).ok_or("基岩调色板编号越界")?;
            if id == 0 && !reserved[index] {
                continue;
            }
            // Bedrock XZY: Y is fastest. This differs from OWF's page order.
            let at = [
                x * 16 + (i >> 8) as i32,
                y * 16 + (i & 15) as i32,
                z * 16 + ((i >> 4) & 15) as i32,
            ];
            if reserved[index] {
                world
                    .extraction_losses
                    .insert(at, "结构空位不能转换成显式空气");
                continue;
            }
            if layer > 0 {
                world
                    .extraction_losses
                    .insert(at, "基岩附加层尚不能无损提取");
            }
            if layer > 0 && world.grid.get(at).is_some() {
                world.secondary += 1
            } else {
                world.put(at, id)?
            }
        }
    }
    if !data.is_empty() {
        return Err("基岩子区块含尾随数据");
    }
    world.known_pages.insert([x, y, z]);
    Ok(())
}
