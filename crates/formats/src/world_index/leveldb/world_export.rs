//! Build an append-only WriteBatch for the last active WAL of a disposable
//! Bedrock copy. All existing tables, manifests and WAL prefixes stay intact.
use super::{
    BTreeMap, BTreeSet, Cache, MAX_SEQUENCE, MIB, Result, build, byte, log, masked_crc, take, uint,
};
use super::{Key, Location, Storage};
use crate::structure::{BedrockPaletteEntry, NbtRoot, read_le_root, write_le_root};
use crate::world_index::BedrockIndex;
type Page = [i32; 3];
type Files = BTreeMap<String, Vec<u8>>;
#[derive(Default)]
pub(super) struct Audit {
    sequence: u64,
    log: Option<(u64, String)>,
    ambiguous: bool,
    heights: BTreeSet<[i32; 2]>,
}
impl Audit {
    pub(super) fn new(sequence: u64) -> Self {
        Self {
            sequence,
            ..Default::default()
        }
    }
    pub(super) fn observe(&mut self, key: &[u8], sequence: u64) {
        self.sequence = self.sequence.max(sequence);
        if key.len() == 14 && key[8..12] == [0; 4] && key[12] == 47 {
            self.ambiguous = true;
        }
        if key.len() == 9 && matches!(key[8], 43 | 45 | 46) {
            self.heights.insert([
                i32::from_le_bytes(key[..4].try_into().unwrap()),
                i32::from_le_bytes(key[4..8].try_into().unwrap()),
            ]);
        }
    }
    pub(super) fn log(&mut self, id: u64, name: &str) {
        if self.log.as_ref().is_none_or(|(old, _)| id > *old) {
            self.log = Some((id, name.into()));
        }
    }
}
pub struct BedrockPatchSource {
    info: Audit,
    layers: BTreeMap<Page, PrimaryLayer>,
}
impl BedrockPatchSource {
    pub fn open(
        files: &Files,
        pages: &BTreeSet<Page>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Self> {
        if files.len() > 4096
            || files.values().any(|b| b.len() > 32 * MIB)
            || files.values().map(Vec::len).sum::<usize>() > 64 * MIB
        {
            return Err("基岩副本的活动数据库超出 64 MiB 补丁预算");
        }
        let mut info = Audit::default();
        let sizes = files
            .iter()
            .map(|(name, b)| (name.clone(), (0, b.len())))
            .collect();
        let entries = build(
            sizes,
            |name| files.get(name).cloned().ok_or("活动数据库缺少成员"),
            None,
            Some(&mut info),
            &cancelled,
        )?;
        Self::extract(info, &entries, pages, &cancelled)
    }
    /// The file is a private, writable spool. Source data are never opened by
    /// path. Reuse one active-record scan for both patching and authentication.
    pub fn open_staged(
        file: std::fs::File,
        files: BTreeMap<String, (u64, usize)>,
        pages: &BTreeSet<Page>,
        cancelled: impl Fn() -> bool,
    ) -> Result<(Self, BedrockIndex)> {
        let storage = Storage::new(file, &files)?;
        let mut info = Audit::default();
        let entries = build(
            files.clone(),
            |name| {
                let &(offset, len) = files.get(name).ok_or("基岩暂存缺少成员")?;
                storage.read(offset, len)
            },
            Some(storage.clone()),
            Some(&mut info),
            &cancelled,
        )?;
        let patch = Self::extract(info, &entries, pages, &cancelled)?;
        Ok((patch, BedrockIndex::from_entries(entries, &cancelled)?))
    }
    fn extract(
        info: Audit,
        entries: &[(Key, Location)],
        pages: &BTreeSet<Page>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Self> {
        if info.ambiguous {
            return Err("基岩主世界层键不唯一，不能追加补丁");
        }
        if info.log.is_none() {
            return Err("基岩来源缺少可追加的活动 WAL");
        }
        let mut cache = Cache::default();
        let mut layers = BTreeMap::new();
        let mut bytes = 0;
        for (k, v) in entries {
            let p = [k.at[0], i32::from(k.y), k.at[1]];
            if k.dimension != 0 || k.y > 127 || !pages.contains(&p) {
                continue;
            }
            if cancelled() {
                return Err("已取消世界导出");
            }
            let raw = cache.value(v)?;
            bytes += raw.len();
            if bytes > 16 * MIB || layers.len() >= 1024 {
                return Err("基岩补丁一次最多读取 1024 个子区块或 16 MiB");
            }
            layers.insert(p, PrimaryLayer::decode(raw, k.y as i8)?);
        }
        if layers.len() != pages.len() {
            return Err("修改涉及未生成或已删除的基岩子区块");
        }
        Ok(Self { info, layers })
    }
    pub fn layer_mut(&mut self, page: Page) -> Result<&mut PrimaryLayer> {
        self.layers.get_mut(&page).ok_or("缺少基岩原始存储层")
    }
    pub fn has_height_data(&self, chunk: [i32; 2]) -> bool {
        self.info.heights.contains(&chunk)
    }
    pub fn finish(self, files: &Files) -> Result<(String, Vec<u8>)> {
        let name = self.log_name()?.to_owned();
        let original = files.get(&name).ok_or("缺失 WAL 内容")?;
        Ok((name, self.append_batch(original.clone(), || false)?))
    }
    pub fn log_name(&self) -> Result<&str> {
        self.info
            .log
            .as_ref()
            .map(|(_, n)| n.as_str())
            .ok_or("缺失活动 WAL")
    }
    pub fn append_batch(
        self,
        mut output: Vec<u8>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<u8>> {
        let count = self.layers.len();
        if count == 0 || self.info.sequence > MAX_SEQUENCE - count as u64 {
            return Err("基岩 WAL 写入序号无效");
        }
        let mut batch = (self.info.sequence + 1).to_le_bytes().to_vec();
        batch.extend((count as u32).to_le_bytes());
        for ([x, y, z], layer) in self.layers {
            super::check(&cancelled)?;
            let raw = layer.encode()?;
            batch.extend([1, 10]);
            batch.extend(x.to_le_bytes());
            batch.extend(z.to_le_bytes());
            batch.extend([47, y as i8 as u8]);
            let mut len = raw.len();
            while len >= 128 {
                batch.push(len as u8 | 128);
                len >>= 7;
            }
            batch.push(len as u8);
            batch.extend(raw);
            if batch.len() > 16 * MIB {
                return Err("基岩补丁批次超过 16 MiB");
            }
        }
        if output.len() + batch.len() + 7 > 32 * MIB {
            return Err("追加后的 WAL 超过 32 MiB");
        }
        // Leave room for physical record headers and block padding without
        // doubling a nearly-full WAL's allocation.
        output.reserve_exact(batch.len() + 7 * (batch.len().div_ceil(32768 - 7) + 2));
        append(&mut output, &batch);
        if output.len() > 32 * MIB {
            return Err("追加后的 WAL 超过 32 MiB");
        }
        let mut found = false;
        log(&output, &cancelled, |record| {
            found = record == batch;
            Ok(())
        })?;
        if !found {
            return Err("基岩 WAL 存在不支持的日志填充或回读不一致");
        }
        Ok(output)
    }
}

fn append(output: &mut Vec<u8>, mut batch: &[u8]) {
    let mut first = true;
    while !batch.is_empty() {
        let remaining = 32768 - output.len() % 32768;
        if remaining < 7 {
            output.resize(output.len() + remaining, 0);
            continue;
        }
        let size = batch.len().min(remaining - 7);
        let kind = match (first, size == batch.len()) {
            (true, true) => 1,
            (true, false) => 2,
            (false, false) => 3,
            (false, true) => 4,
        };
        let pos = output.len();
        output.extend([0; 4]);
        output.extend((size as u16).to_le_bytes());
        output.push(kind);
        output.extend(&batch[..size]);
        let crc = masked_crc(&output[pos + 6..]).to_le_bytes();
        output[pos..pos + 4].copy_from_slice(&crc);
        batch = &batch[size..];
        first = false;
    }
}

pub struct PrimaryLayer {
    header: Vec<u8>,
    trailing: Vec<u8>,
    palette: Vec<BedrockPaletteEntry>,
    indices: Vec<u16>,
    bits: usize,
}
impl PrimaryLayer {
    fn decode(raw: &[u8], y: i8) -> Result<Self> {
        let mut rest = raw;
        let version = byte(&mut rest)?;
        if !matches!(version, 8 | 9)
            || !(1..=4).contains(&byte(&mut rest)?)
            || version == 9 && byte(&mut rest)? as i8 != y
        {
            return Err("基岩来源不是受支持的持久化 v8/v9 子区块");
        }
        let header = raw[..raw.len() - rest.len()].to_vec();
        let tag = byte(&mut rest)?;
        let bits = usize::from(tag >> 1);
        if tag & 1 != 0 || !matches!(bits, 0..=6 | 8 | 16) {
            return Err("不能导出网络调色板或未知位宽");
        }
        let mut indices = vec![0; 4096];
        let count = if let Some(per) = 32usize.checked_div(bits) {
            let words = take(&mut rest, 4096usize.div_ceil(per) * 4)?
                .as_chunks::<4>()
                .0;
            for (i, n) in indices.iter_mut().enumerate() {
                *n = ((u32::from_le_bytes(words[i / per]) >> ((i % per) * bits))
                    & ((1 << bits) - 1)) as u16;
            }
            uint(&mut rest)? as usize
        } else {
            1
        };
        if !(1..=4096).contains(&count)
            || count > 1 << bits
            || indices.iter().any(|&i| usize::from(i) >= count)
        {
            return Err("基岩调色板索引越界");
        }
        let mut palette = vec![];
        for _ in 0..count {
            let before = rest;
            crate::nbt::root_prefix(&mut rest, true)?;
            let bytes = &before[..before.len() - rest.len()];
            let root =
                read_le_root(bytes, Default::default()).map_err(|_| "无法保留基岩调色板字段")?;
            if !root.name.is_empty() || write_le_root(&root).as_deref() != Ok(bytes) {
                return Err("基岩调色板不能逐字节保留");
            }
            palette.push(
                BedrockPaletteEntry::from_raw_compound(root.entries)
                    .map_err(|_| "无效基岩调色板项")?,
            );
        }
        Ok(Self {
            header,
            trailing: rest.to_vec(),
            palette,
            indices,
            bits,
        })
    }
    pub fn palette(&self) -> &[BedrockPaletteEntry] {
        &self.palette
    }
    pub fn replace(&mut self, slot: usize, entry: BedrockPaletteEntry) -> Result<()> {
        let target = if let Some(i) = self.palette.iter().position(|p| *p == entry) {
            i
        } else {
            if self.palette.len() >= 4096 {
                return Err("基岩调色板已满");
            }
            self.palette.push(entry);
            self.palette.len() - 1
        };
        *self.indices.get_mut(slot).ok_or("基岩格越界")? = target as u16;
        Ok(())
    }
    fn encode(self) -> Result<Vec<u8>> {
        let bits = [0, 1, 2, 3, 4, 5, 6, 8, 16]
            .into_iter()
            .find(|&n| n >= self.bits && 1usize << n >= self.palette.len())
            .ok_or("基岩调色板过大")?;
        let mut bytes = self.header;
        bytes.push((bits * 2) as u8);
        if let Some(per) = 32usize.checked_div(bits) {
            for group in self.indices.chunks(per) {
                let word = group
                    .iter()
                    .enumerate()
                    .fold(0u32, |word, (i, &n)| word | (u32::from(n) << (bits * i)));
                bytes.extend(word.to_le_bytes());
            }
            bytes.extend((self.palette.len() as u32).to_le_bytes());
        }
        for p in &self.palette {
            bytes.extend(
                write_le_root(&NbtRoot {
                    name: String::new(),
                    entries: p.raw_fields().to_vec(),
                })
                .map_err(|_| "基岩调色板写入失败")?,
            );
        }
        bytes.extend(self.trailing);
        Ok(bytes)
    }
}
