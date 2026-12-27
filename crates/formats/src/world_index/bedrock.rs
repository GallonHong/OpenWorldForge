//! Persistent v8/v9 palettes only. Non-Overworld records are indexed by
//! dimension but never projected onto Overworld coordinates.
use super::leveldb::{self, Cache, Key, Location, byte, take, uint};
use super::surface::{Columns, Projection, SurfaceWindow};
use super::{Coord, RUNTIME, Result, UNSUPPORTED_SECTION, Volume, Window, check, window};
use crate::nbt::{Tag, root_prefix};
use std::collections::{BTreeMap, BTreeSet};

pub struct BedrockIndex {
    entries: Vec<(Key, Location)>,
    bytes: usize,
}

impl BedrockIndex {
    /// Recheck a single original section retained in a world project.
    /// Decode all layers with the same palette and overlap rules as window().
    pub fn recovery_section([x, y, z]: [i32; 3], raw: &[u8]) -> Result<Volume> {
        if x.checked_mul(16).is_none()
            || z.checked_mul(16).is_none()
            || !(-128..=127).contains(&y)
            || raw.len() > 32 * 1024 * 1024
            || !matches!(raw, [8 | 9, 2..=4, ..])
        {
            return Err("基岩备份子区块范围或存储层无效");
        }
        let mut world = Volume::new("bedrock");
        let key = Key {
            dimension: 0,
            at: [x, z],
            y: y as i16,
        };
        section(&mut world, &key, raw, None, &|| false, None)?;
        Ok(world)
    }

    pub const DUPLICATE_ENTITY: &'static str = "基岩方块实体坐标重复，仅可浏览，禁止提取此区块";
    /// Input keys are basenames under db/. Only active files named by the
    /// manifest and current/previous WAL generations can contribute records.
    pub fn open(files: BTreeMap<String, Vec<u8>>, cancelled: impl Fn() -> bool) -> Result<Self> {
        Self::from_entries(leveldb::open(files, &cancelled)?, &cancelled)
    }

    /// Accept only a host-owned, disposable read/write spool, never a source file.
    pub fn open_staged(
        file: std::fs::File,
        files: BTreeMap<String, (u64, usize)>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Self> {
        Self::from_entries(leveldb::open_staged(file, files, &cancelled)?, &cancelled)
    }

    pub(super) fn from_entries(
        entries: Vec<(Key, Location)>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Self> {
        let mut unique = BTreeSet::new();
        let mut bytes = std::mem::size_of::<Self>();
        for (key, loc) in &entries {
            check(cancelled)?;
            if key.at.iter().any(|n| n.checked_mul(16).is_none()) {
                return Err("基岩区块坐标超出 i32 方块范围");
            }
            bytes += std::mem::size_of::<(Key, Location)>();
            let (address, resident) = loc.resident();
            if unique.insert(address) {
                bytes += resident + 16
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
        let mut result = Vec::new();
        for (key, _) in &self.entries {
            if key.dimension == 0 && key.y != 130 && result.last() != Some(&key.at) {
                result.push(key.at);
            }
        }
        result
    }
    pub fn dimensions(&self) -> Vec<i32> {
        self.entries
            .iter()
            .map(|(k, _)| k.dimension)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
    pub fn window(&self, center: Coord, cancelled: impl Fn() -> bool) -> Result<Window> {
        self.read_window(center, cancelled, false, None)
    }

    /// Only for presentation. Never use this result as an extraction source.
    pub fn browse_window(&self, center: Coord, cancelled: impl Fn() -> bool) -> Result<Window> {
        self.read_window(center, cancelled, true, None)
    }

    /// Browser maps only. The compact result cannot be used for extraction.
    pub fn surface(
        &self,
        center: Coord,
        cancelled: impl Fn() -> bool,
        marker: fn(&str) -> bool,
    ) -> Result<SurfaceWindow> {
        let mut projection = Projection::new(marker);
        let window = self.read_window(center, cancelled, true, Some(&mut projection))?;
        Ok(projection.finish(window))
    }

    fn read_window(
        &self,
        center: Coord,
        cancelled: impl Fn() -> bool,
        browse: bool,
        mut projection: Option<&mut Projection>,
    ) -> Result<Window> {
        let mut cache = Cache::default();
        let mut budget = 32 * 1024 * 1024;
        let mut conflicts = BTreeSet::new();
        let mut retained_entities = 0;
        let mut retained_bytes = 0;
        let mut result = window(center, "bedrock", &cancelled, |at, world| {
            let mut columns = projection.as_deref_mut().map(Projection::start);
            let mut versions = (!browse).then(BTreeMap::new);
            let key = |y| Key {
                at,
                dimension: 0,
                y,
            };
            let mut found = false;
            let first = self.entries.partition_point(|(k, _)| *k < key(-128));
            let rest = &self.entries[first..];
            let column = &rest[..rest.partition_point(|(k, _)| *k <= key(130))];
            for (index, (key, loc)) in column.iter().enumerate() {
                check(&cancelled)?;
                if key.y == 130 {
                    break;
                }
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
                section(
                    world,
                    key,
                    data,
                    versions.as_mut(),
                    &cancelled,
                    columns.as_deref_mut(),
                )?;
                found = true;
            }
            if let Some((_, loc)) = column.last().filter(|(k, _)| k.y == 130) {
                let mut count = retained_entities;
                let mut bytes = retained_bytes;
                let mut duplicate = false;
                let mut data = cache.value(loc)?;
                budget = budget
                    .checked_sub(data.len())
                    .ok_or("基岩窗口实体超出读取预算")?;
                while !data.is_empty() {
                    check(&cancelled)?;
                    let before = data;
                    let root = root_prefix(&mut data, true)?;
                    let pos = [
                        root.field("x")?.number()?,
                        root.field("y")?.number()?,
                        root.field("z")?.number()?,
                    ];
                    count += 1;
                    if super::block_to_chunk([pos[0], pos[2]]) != at
                        || i8::try_from(pos[1].div_euclid(16)).is_err()
                        || count > 8192
                    {
                        return Err("基岩方块实体坐标越界或数量超限");
                    }
                    duplicate |= !world.entity_cells.insert(pos);
                    if let Some(versions) = &versions {
                        let raw = &before[..before.len() - data.len()];
                        if raw.len() > 64 * 1024 || bytes + raw.len() > 8 * 1024 * 1024 {
                            world
                                .extraction_losses
                                .insert(pos, "基岩实体数据超过保留预算");
                            continue;
                        }
                        bytes += raw.len();
                        let kind = root
                            .field("id")
                            .and_then(Tag::text)
                            .ok()
                            .filter(|s| {
                                s.len() <= 96
                                    && s.bytes()
                                        .all(|b| b.is_ascii_alphanumeric() || b"_:.-".contains(&b))
                            })
                            .unwrap_or_default();
                        let y = pos[1].div_euclid(16) as i16;
                        let version = world
                            .grid
                            .get(pos)
                            .and_then(|id| versions.get(&(y, *id)))
                            .copied()
                            .filter(|v| *v > 0);
                        world.bedrock_entities.insert(
                            pos,
                            crate::BedrockEntity {
                                kind: kind.into(),
                                raw: raw.into(),
                                version,
                            },
                        );
                    }
                }
                // Do not downgrade a truncated record, invalid coordinate or a
                // budget error following a duplicate. Count all roots, not cells.
                if duplicate {
                    if !browse {
                        return Err(Self::DUPLICATE_ENTITY);
                    }
                    conflicts.insert(at);
                }
                if found {
                    retained_entities = count;
                    retained_bytes = bytes;
                }
            }
            world.chunks += usize::from(found);
            Ok(found)
        })?;
        for tile in &mut result.tiles {
            if tile.status == "loaded" && conflicts.contains(&tile.at) {
                tile.diagnostic = Some(Self::DUPLICATE_ENTITY);
            }
        }
        Ok(result)
    }
}

fn section(
    world: &mut Volume,
    key: &Key,
    mut data: &[u8],
    mut versions: Option<&mut BTreeMap<(i16, u16), i32>>,
    cancelled: &impl Fn() -> bool,
    mut columns: Option<&mut Columns>,
) -> Result<()> {
    let original = data;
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
    // One occupancy mask per column in this single subchunk. Hidden markers
    // occupy their cell, structure_void does not. Later layers can fill gaps
    // but cannot displace a primary block at the same XYZ.
    let mut occupied = [0u16; 256];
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
        let entries = Tag::List(entries);
        let ids = world.palette(&entries, false)?;
        if layer == 0
            && let Some(map) = versions.as_mut()
        {
            for (&id, entry) in ids.iter().zip(entries.list()?) {
                let fields = entry.map()?;
                let version = match fields.get("version") {
                    Some(Tag::Int(v))
                        if *v > 0
                            && fields.len() == 3
                            && entry.field("states")?.map()?.values().all(|v| {
                                matches!(v, Tag::Int(_) | Tag::Byte(0 | 1) | Tag::Text(_))
                            }) =>
                    {
                        *v
                    }
                    _ => 0,
                };
                world
                    .bedrock_versions
                    .entry(id)
                    .and_modify(|old| {
                        if *old != version {
                            *old = 0
                        }
                    })
                    .or_insert(version);
                map.entry((key.y, id))
                    .and_modify(|v| {
                        if *v != version {
                            *v = 0
                        }
                    })
                    .or_insert(version);
            }
        }
        if bits == 0 && ids == [0] && !reserved[0] {
            continue;
        }
        let visible = columns.as_deref_mut().map(|col| col.visible(world, &ids));
        if bits == 0
            && layer == 0
            && let (Some(col), Some(shown)) = (columns.as_deref_mut(), visible.as_ref())
        {
            if ids[0] != 0 {
                occupied.fill(u16::MAX);
                Columns::include(world, y * 16)?;
                Columns::include(world, y * 16 + 15)?;
                if shown[0] {
                    for i in 0..256 {
                        col.offer(i, y * 16 + 15, ids[0]);
                    }
                }
            }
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
            if let (Some(col), Some(shown)) = (columns.as_deref_mut(), visible.as_ref()) {
                let slot = (i >> 8) + (i & 0xf0);
                let mask = 1u16 << (i & 15);
                if id != 0 && occupied[slot] & mask == 0 {
                    occupied[slot] |= mask;
                    let height = y * 16 + (i & 15) as i32;
                    Columns::include(world, height)?;
                    if shown[index] {
                        col.offer(slot, height, id);
                    }
                }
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
    if layers > 1 && versions.is_some() {
        world.multi_layer.insert([x, y, z], original.into());
    }
    world.known_pages.insert([x, y, z]);
    Ok(())
}
