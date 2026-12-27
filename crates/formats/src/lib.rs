//! Bounded world previews and an in-memory Bedrock structure codec.
mod legacy_java;
mod nbt;
pub mod structure;
pub mod world_index;
use flate2::read::{GzDecoder, ZlibDecoder};
use nbt::Tag;
use owf_world::{
    block::{BlockState, PropertyValue},
    grid::{SparseGrid, join, split},
};
use std::{
    collections::{BTreeSet, HashMap},
    io::Read,
};
use world_index::surface::Columns;
type Result<T> = std::result::Result<T, &'static str>;
pub const LIMIT: usize = 16 * 1024 * 1024;

/// Exact LE root from a verified SubChunk column. Ownership is shared when
/// stitching districts, but none of these bytes are needed by surface scans.
#[derive(Clone)]
pub struct BedrockEntity {
    pub kind: String,
    pub raw: std::sync::Arc<[u8]>,
    pub version: Option<i32>,
}

#[derive(Clone)]
pub struct Volume {
    pub source: &'static str,
    /// Streaming editor only. Keep history outside the current render window
    /// without growing the mesh bounds to include far-away edits.
    pub render_center: Option<[i32; 2]>,
    pub grid: SparseGrid<u16>,
    pub states: Vec<BlockState>,
    pub pages: BTreeSet<[i32; 3]>,
    /// Opaque block entities in imported blueprints cannot be changed or copied as bare blocks.
    pub entity_cells: BTreeSet<[i32; 3]>,
    /// Lossless Java block entity payloads keyed by absolute world coordinate.
    /// Never synthesize a bare shell if an entity has no supported payload.
    pub java_entities: std::collections::BTreeMap<[i32; 3], std::sync::Arc<[u8]>>,
    pub bedrock_entities: std::collections::BTreeMap<[i32; 3], BedrockEntity>,
    /// Original multilayer subchunks, retained on precise reads only.
    pub multi_layer: std::collections::BTreeMap<[i32; 3], std::sync::Arc<[u8]>>,
    /// Exact persistent state version by internal palette id. Zero means that
    /// the source is ambiguous and cannot authorize a native-state copy.
    pub bedrock_versions: std::collections::BTreeMap<u16, i32>,
    /// The lightweight preview flattens layers and skips reserved markers.
    /// Extraction must reject those exact positions unless they were excluded.
    pub extraction_losses: SparseGrid<&'static str>,
    pub known_pages: BTreeSet<[i32; 3]>,
    pub min: [i32; 3],
    pub max: [i32; 3],
    pub counts: Vec<u32>,
    pub secondary: usize,
    pub chunks: usize,
    ids: HashMap<BlockState, u16>,
}

impl Volume {
    pub fn new(source: &'static str) -> Self {
        Self {
            source,
            render_center: None,
            grid: SparseGrid::snapshotting(),
            states: vec![BlockState::air()],
            counts: vec![0],
            ids: HashMap::new(),
            pages: BTreeSet::new(),
            known_pages: BTreeSet::new(),
            java_entities: Default::default(),
            bedrock_entities: Default::default(),
            multi_layer: Default::default(),
            bedrock_versions: Default::default(),
            extraction_losses: SparseGrid::snapshotting(),
            entity_cells: BTreeSet::new(),
            min: [i32::MAX; 3],
            max: [i32::MIN; 3],
            secondary: 0,
            chunks: 0,
        }
    }
    pub fn register(&mut self, state: BlockState) -> Result<u16> {
        if state.is_air()
            || matches!(
                state.id(),
                "minecraft:cave_air" | "minecraft:void_air" | "minecraft:structure_void"
            )
        {
            return Ok(0);
        }
        if let Some(id) = self.ids.get(&state) {
            return Ok(*id);
        }
        if self.states.len() >= 8192 {
            return Err("方块状态过多");
        }
        let id = self.states.len() as u16;
        self.ids.insert(state.clone(), id);
        self.states.push(state);
        self.counts.push(0);
        Ok(id)
    }
    pub fn in_view(&self, page: [i32; 3]) -> bool {
        self.render_center
            .is_none_or(|[x, z]| page[0].abs_diff(x) <= 1 && page[2].abs_diff(z) <= 1)
    }
    pub fn put(&mut self, at: [i32; 3], id: u16) -> Result<()> {
        if id == 0 {
            return Ok(());
        }
        if id as usize >= self.states.len() {
            return Err("未知方块状态编号");
        }
        if !self.in_view(split(at).0) {
            self.grid.insert(at, id);
            return Ok(());
        }
        for (axis, value) in at.into_iter().enumerate() {
            self.min[axis] = self.min[axis].min(value);
            self.max[axis] = self.max[axis].max(value);
            if self.max[axis].abs_diff(self.min[axis]) >= 512 {
                return Err("预览跨度超过 512 格");
            }
        }
        self.pages.insert(split(at).0);
        if self.pages.len() > 640 {
            return Err("页数超过预览上限");
        }
        if let Some(old) = self.grid.insert(at, id).filter(|&old| old != 0) {
            self.counts[old as usize] -= 1;
        }
        self.counts[id as usize] += 1;
        Ok(())
    }
    fn palette(&mut self, list: &Tag, java: bool) -> Result<Vec<u16>> {
        let (name, props) = if java {
            ("Name", "Properties")
        } else {
            ("name", "states")
        };
        let entries = list.list()?;
        if entries.len() > 8192 {
            return Err("调色板过长");
        }
        entries
            .iter()
            .map(|entry| {
                let mut state = BlockState::new(entry.field(name)?.text()?)
                    .map_err(|_| "方块 ID 格式不支持")?;
                if let Some(values) = entry.map()?.get(props) {
                    for (&key, value) in values.map()? {
                        let property = match value {
                            Tag::Byte(b) if *b == 0 || *b == 1 => PropertyValue::Bool(*b == 1),
                            Tag::Int(_) | Tag::Byte(_) => PropertyValue::Int(value.number()?),
                            Tag::Text(_) => PropertyValue::String(value.text()?.to_owned()),
                            _ => return Err("不支持的方块属性类型"),
                        };
                        state
                            .set_property(key, property)
                            .map_err(|_| "无效的方块属性")?;
                    }
                }
                self.register(state)
            })
            .collect()
    }
}

fn inflate(input: impl Read) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "区块解压失败")?;
    if bytes.len() > LIMIT {
        return Err("解压后超过 16 MiB");
    }
    Ok(bytes)
}

fn triple(tag: &Tag) -> Result<[i32; 3]> {
    let mut values = tag.ints()?;
    if values.len() != 3 {
        return Err("坐标必须为三维");
    }
    Ok(std::array::from_fn(|_| values.next().unwrap()))
}

fn bedrock(data: &[u8]) -> Result<Volume> {
    let world = Volume::new("bedrock");
    let root = nbt::root(data, true)?;
    if root.field("format_version")?.number()? != 1 {
        return Err("仅支持基岩结构版本 1");
    }
    let size = triple(root.field("size")?)?;
    if size.iter().any(|v| !(1..=512).contains(v)) {
        return Err("结构边长必须为 1 到 512 格");
    }
    let n = size.into_iter().product::<i32>() as usize;
    if n > 1_048_576 {
        return Err("结构体积超过 1048576 格");
    }
    let origin = root
        .map()?
        .get("structure_world_origin")
        .map(triple)
        .transpose()?
        .unwrap_or([0; 3]);
    let structure = root.field("structure")?;
    let decoded;
    let structure = if let Tag::Bytes(bytes) = structure {
        if root.field("compression")?.number()? != 1 {
            return Err("不支持的结构压缩方式");
        }
        decoded = inflate(ZlibDecoder::new(*bytes))?;
        nbt::root(&decoded, true)?
    } else {
        // Keep the root alive while referencing its ordinary compound below.
        return read_structure(world, structure, n, size, origin);
    };
    read_structure(world, &structure, n, size, origin)
}

fn read_structure(
    mut world: Volume,
    structure: &Tag,
    n: usize,
    size: [i32; 3],
    origin: [i32; 3],
) -> Result<Volume> {
    let palette = world.palette(
        structure
            .field("palette")?
            .field("default")?
            .field("block_palette")?,
        false,
    )?;
    let layers = structure.field("block_indices")?.list()?;
    if !(1..=2).contains(&layers.len()) {
        return Err("不支持的结构层数");
    }
    let mut has_known_air = false;
    for (layer, tag) in layers.iter().enumerate() {
        let indices = tag.ints()?;
        if indices.len() != n {
            return Err("索引长度与结构体积不符");
        }
        for (i, index) in indices.enumerate() {
            if index == -1 {
                continue;
            }
            let id = *palette
                .get(index as usize)
                .ok_or("结构引用了不存在的调色板编号")?;
            let i = i as i32;
            let local = [i / size[2] / size[1], i / size[2] % size[1], i % size[2]];
            let mut at = origin;
            for axis in 0..3 {
                at[axis] = at[axis].checked_add(local[axis]).ok_or("结构坐标溢出")?;
            }
            if id == 0 {
                if layer == 0 {
                    has_known_air = true;
                    world.grid.insert(at, 0);
                }
                continue;
            }
            if layer > 0 && world.grid.get(at).is_some_and(|v| *v != 0) {
                world.secondary += 1;
                continue;
            }
            world.put(at, id)?;
        }
    }
    if world.pages.is_empty() && has_known_air {
        // Deleting the last block still leaves a meaningful, editable structure extent.
        world.min = origin;
        for i in 0..3 {
            world.max[i] = origin[i].checked_add(size[i] - 1).ok_or("结构坐标溢出")?;
        }
    }
    Ok(world)
}

// The preview NBT reader intentionally skips scalar and array types. Decode
// only chunks containing block entities through the bounded, typed codec too.
fn java_entities(world: &mut Volume, bytes: &[u8], chunk: [i32; 2], retain: bool) -> Result<()> {
    use structure::{NbtRoot, NbtValue as N, read_be_root, write_be_root};
    let root = read_be_root(bytes, Default::default()).map_err(|_| "无法保留 Java 区块实体数据")?;
    let Some(N::List { items, .. }) = root.field("block_entities") else {
        return Err("Java 方块实体列表无效");
    };
    for item in items {
        let coord = |k| match item.field(k) {
            Some(N::Int(n)) => Ok(*n),
            _ => Err("方块实体坐标无效"),
        };
        let at = [coord("x")?, coord("y")?, coord("z")?];
        if world_index::block_to_chunk([at[0], at[2]]) != chunk
            || !world.entity_cells.insert(at)
            || world.entity_cells.len() > 8192
        {
            return Err("方块实体坐标重复、越界或数量超限");
        }
        let (N::Compound(fields), Some(N::String(id))) = (item, item.field("id")) else {
            continue;
        };
        let data = fields
            .iter()
            .filter(|(k, _)| !matches!(k.as_str(), "x" | "y" | "z" | "id"))
            .cloned()
            .collect();
        let wrapped = NbtRoot {
            name: String::new(),
            entries: vec![
                ("Id".into(), N::String(id.clone())),
                ("Data".into(), N::Compound(data)),
            ],
        };
        let raw = write_be_root(&wrapped).map_err(|_| "无法保留 Java 方块实体")?;
        if retain {
            world.java_entities.insert(at, raw.into());
        }
    }
    Ok(())
}

fn chunk(
    world: &mut Volume,
    bytes: &[u8],
    seen: &mut BTreeSet<[i32; 2]>,
    mut columns: Option<&mut Columns>,
) -> Result<Vec<[i32; 3]>> {
    let root = nbt::root(bytes, false)?;
    let fields = root.map()?;
    if let Some(level) = fields.get("Level") {
        if ["sections", "xPos", "zPos", "block_entities"]
            .iter()
            .any(|k| fields.contains_key(k))
        {
            return Err("Java 区块同时含有新旧格式字段");
        }
        if let Some(Tag::Int(version)) = fields.get("DataVersion")
            && *version > 1343
            && let Some(Tag::List(sections)) = level.map()?.get("Sections")
            && sections
                .iter()
                .any(|s| s.map().is_ok_and(|m| m.contains_key("Palette")))
        {
            return flattened_chunk(world, level, sections, seen, columns);
        }
        if columns.is_some() {
            return Err(world_index::NEEDS_GRID);
        }
        return legacy_java::read(world, &root, level, seen);
    }
    let x = root.field("xPos")?.number()?;
    let z = root.field("zPos")?.number()?;
    if !seen.insert([x, z]) {
        return Err("重复区块坐标");
    }
    world.chunks += 1;
    if let Some(list) = root.map()?.get("block_entities")
        && !list.list()?.is_empty()
    {
        java_entities(world, bytes, [x, z], columns.is_none())?;
    }
    let sections = root
        .map()?
        .get("sections")
        .ok_or("仅支持含 sections 的现代 Java 地形区块")?
        .list()?;
    if sections.len() > 32 {
        return Err("区块高度超过 512 格");
    }
    let mut heights = BTreeSet::new();
    for section in sections {
        let Some(blocks) = section.map()?.get("block_states") else {
            continue;
        };
        let y = section.field("Y")?.number()?;
        if !heights.insert(y) {
            return Err("区块包含重复子区块");
        }
        world.known_pages.insert([x, y, z]);
        palette_section(
            world,
            [x, y, z],
            blocks.field("palette")?,
            blocks.map()?.get("data"),
            false,
            columns.as_deref_mut(),
        )?;
    }
    Ok(Vec::new())
}

// Flattened Anvil (Level.Sections). A section containing only light data
// does not prove that every block is air. Preserve that distinction for tools.
fn flattened_chunk(
    world: &mut Volume,
    level: &Tag,
    sections: &[Tag],
    seen: &mut BTreeSet<[i32; 2]>,
    mut columns: Option<&mut Columns>,
) -> Result<Vec<[i32; 3]>> {
    let (Tag::Int(x), Tag::Int(z)) = (level.field("xPos")?, level.field("zPos")?) else {
        return Err("Java 区块坐标无效");
    };
    let (x, z) = (*x, *z);
    if !seen.insert([x, z]) || sections.len() > 32 {
        return Err("区块坐标重复或高度超限");
    }
    let mut ys = BTreeSet::new();
    for section in sections {
        let fields = section.map()?;
        if fields.contains_key("Blocks")
            || fields.contains_key("block_states")
            || fields.contains_key("Data")
        {
            return Err("Java 子区块混用了多种方块格式");
        }
        let Some(palette) = fields.get("Palette") else {
            if fields.contains_key("BlockStates") {
                return Err("Java 子区块缺少调色板");
            }
            continue;
        };
        let y = section.field("Y")?.number()?;
        if !(0..16).contains(&y) || !ys.insert(y) || join([x, y, z], 4095).is_none() {
            return Err("Java 子区块高度重复或超出范围");
        }
        world.known_pages.insert([x, y, z]);
        palette_section(
            world,
            [x, y, z],
            palette,
            fields.get("BlockStates"),
            true,
            columns.as_deref_mut(),
        )?;
    }
    if let Some(entities) = level.map()?.get("TileEntities") {
        for entity in entities.list()? {
            let [a, b, c] = ["x", "y", "z"].map(|k| entity.field(k).and_then(Tag::number));
            let at = [a?, b?, c?];
            if world_index::block_to_chunk([at[0], at[2]]) != [x, z]
                || !(0..256).contains(&at[1])
                || world.entity_cells.len() >= 8192
                || !world.entity_cells.insert(at)
            {
                return Err("Java 方块实体坐标重复、越界或数量超限");
            }
            // Old payloads need an explicit version conversion before exchange.
            world
                .extraction_losses
                .insert(at, "旧版方块实体仅供几何复核");
        }
    }
    world.chunks += 1;
    Ok(Vec::new())
}

fn palette_section(
    world: &mut Volume,
    page: [i32; 3],
    entries: &Tag,
    data: Option<&Tag>,
    allow_dense: bool,
    mut columns: Option<&mut Columns>,
) -> Result<()> {
    let palette = world.palette(entries, true)?;
    let reserved = entries
        .list()?
        .iter()
        .map(|item| Ok(item.field("Name")?.text()? == "minecraft:structure_void"))
        .collect::<Result<Vec<_>>>()?;
    if palette.is_empty() || palette.len() > 4096 {
        return Err("无效的子区块调色板");
    }
    let bits = (palette.len() - 1)
        .checked_ilog2()
        .map_or(4, |v| (v + 1).max(4)) as usize;
    let per_word = 64 / bits;
    let mut dense = false;
    let packed = if palette.len() == 1 && data.is_none() {
        None
    } else {
        let Some(Tag::Longs(words)) = data else {
            return Err("缺少方块索引数组");
        };
        if words.len() != 4096_usize.div_ceil(per_word) * 8 {
            // 1.13–1.15 pack across consecutive 64-bit words. Later
            // encoders pad each word. Inspect each chunk independently.
            if !allow_dense || words.len() != 4096 * bits / 8 {
                return Err("Java 方块索引长度错误");
            }
            dense = true;
        }
        Some(*words)
    };
    if palette == [0] && !reserved[0] && packed.is_none() {
        return Ok(());
    }
    let visible = columns.as_deref_mut().map(|c| c.visible(world, &palette));
    let base = join(page, 0).map(|p| p[1]);
    if let (Some(col), Some(shown), None) = (columns.as_deref_mut(), visible.as_ref(), packed) {
        let y = base.ok_or("区块坐标越界")?;
        if palette[0] != 0 {
            Columns::include(world, y)?;
            Columns::include(world, y + 15)?;
            if shown[0] {
                for i in 0..256 {
                    col.offer(i, y + 15, palette[0]);
                }
            }
        }
        return Ok(());
    }
    for i in 0..4096 {
        let index = if let Some(words) = packed {
            let (index, offset) = if dense {
                (i * bits / 64, i * bits % 64)
            } else {
                (i / per_word, (i % per_word) * bits)
            };
            let word = |n: usize| u64::from_be_bytes(words[8 * n..8 * n + 8].try_into().unwrap());
            let mut value = word(index) >> offset;
            if offset + bits > 64 {
                value |= word(index + 1) << (64 - offset);
            }
            (value & ((1 << bits) - 1)) as usize
        } else {
            0
        };
        let id = *palette.get(index).ok_or("子区块调色板编号越界")?;
        if let (Some(col), Some(shown)) = (columns.as_deref_mut(), visible.as_ref()) {
            if id != 0 || reserved[index] {
                let y = base.ok_or("区块坐标越界")? + (i >> 8) as i32;
                if id != 0 {
                    Columns::include(world, y)?;
                    if shown[index] {
                        col.offer(i & 255, y, id);
                    }
                }
            }
            continue;
        }
        if reserved[index] {
            let at = join(page, i as u16).ok_or("区块坐标越界")?;
            world
                .extraction_losses
                .insert(at, "结构空位不能转换成显式空气");
        }
        if id != 0 {
            world.put(join(page, i as u16).ok_or("区块坐标越界")?, id)?;
        }
    }
    Ok(())
}

/// A raw mcstructure, or up to nine length-prefixed Anvil records, without sector padding.
pub fn decode(mut input: &[u8]) -> Result<Volume> {
    if input.is_empty() || input.len() > LIMIT {
        return Err("文件为空或预览数据超过 16 MiB");
    }
    if input[0] == 10 {
        return bedrock(input);
    }
    let mut world = Volume::new("java");
    let mut seen = BTreeSet::new();
    let mut neighbours = Vec::new();
    let mut total = 0;
    while !input.is_empty() {
        if world.chunks >= 9 || input.len() < 5 {
            return Err("区块数量或长度错误");
        }
        let len = u32::from_be_bytes(input[..4].try_into().unwrap()) as usize;
        let (record, next) = input[4..].split_at_checked(len).ok_or("区块数据不完整")?;
        let (&codec, bytes) = record.split_first().ok_or("区块数据为空")?;
        let decoded;
        let data = match codec {
            1 | 2 => {
                decoded = if codec == 1 {
                    inflate(GzDecoder::new(bytes))?
                } else {
                    inflate(ZlibDecoder::new(bytes))?
                };
                &decoded[..]
            }
            3 => bytes,
            _ => return Err("仅支持 Gzip、Zlib 或未压缩的 Java 内置区块"),
        };
        total += data.len();
        if total > 32 * 1024 * 1024 {
            return Err("区域解压后超过 32 MiB");
        }
        neighbours.extend(chunk(&mut world, data, &mut seen, None)?);
        input = next;
    }
    legacy_java::resolve(&mut world, neighbours)?;
    Ok(world)
}
