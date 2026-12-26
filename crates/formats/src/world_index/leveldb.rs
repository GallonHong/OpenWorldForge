//! Bounded in-memory counterpart of tools/arnis/bedrock-db.mjs. Follow
//! CURRENT + VersionEdit records and check masked CRC32C before indexing.
//! No lock acquisition, recovery, log replay to disk, or external file access.
mod table;
use super::{Result, check};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
    sync::Arc,
};

const MIB: usize = 1024 * 1024;
const MAX_FILES: usize = 4096;
const MAX_SEQUENCE: u64 = (1 << 56) - 1;
const MAX_RECORDS: usize = 2_000_000;
const MAX_KEYS: usize = 262_144;
const MAX_VALUE: usize = 2 * MIB;

pub(super) fn take<'a>(data: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (head, tail) = data.split_at_checked(n).ok_or("数据库记录截断")?;
    *data = tail;
    Ok(head)
}
pub(super) fn byte(data: &mut &[u8]) -> Result<u8> {
    Ok(take(data, 1)?[0])
}
pub(super) fn uint(data: &mut &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(take(data, 4)?.try_into().unwrap()))
}
fn long(data: &mut &[u8]) -> Result<u64> {
    Ok(u64::from_le_bytes(take(data, 8)?.try_into().unwrap()))
}
fn varint(data: &mut &[u8]) -> Result<u64> {
    let mut out = 0;
    for shift in (0..64).step_by(7) {
        let b = byte(data)?;
        if shift == 63 && b > 1 {
            return Err("LevelDB 变长整数溢出");
        }
        out |= u64::from(b & 127) << shift;
        if b < 128 {
            return Ok(out);
        }
    }
    Err("LevelDB 变长整数溢出")
}
fn length(data: &mut &[u8]) -> Result<usize> {
    usize::try_from(varint(data)?).map_err(|_| "LevelDB 长度溢出")
}
fn slice<'a>(data: &mut &'a [u8]) -> Result<&'a [u8]> {
    let n = length(data)?;
    take(data, n)
}

const CRC_TABLE: [u32; 256] = {
    let mut table = [0; 256];
    let mut i = 0;
    while i < 256 {
        let mut value = i as u32;
        let mut bit = 0;
        while bit < 8 {
            value = (value >> 1) ^ if value & 1 != 0 { 0x82f6_3b78 } else { 0 };
            bit += 1;
        }
        table[i] = value;
        i += 1;
    }
    table
};

fn checksum(bytes: &[u8], expected: u32) -> Result<()> {
    let mut crc = !0u32;
    for &b in bytes {
        crc = (crc >> 8) ^ CRC_TABLE[(crc as u8 ^ b) as usize];
    }
    if (!crc).rotate_right(15).wrapping_add(0xa282_ead8) != expected {
        return Err("LevelDB CRC32C 校验失败");
    }
    Ok(())
}

fn log(
    data: &[u8],
    cancelled: &impl Fn() -> bool,
    mut emit: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    let mut pending = None::<Vec<u8>>;
    for mut block in data.chunks(32768) {
        check(cancelled)?;
        while block.len() >= 7 {
            let crc = uint(&mut block)?;
            let size = u16::from_le_bytes(take(&mut block, 2)?.try_into().unwrap()) as usize;
            if crc == 0 && size == 0 && block[0] == 0 {
                break;
            }
            let record = take(&mut block, size + 1)?;
            checksum(record, crc)?;
            let body = &record[1..];
            match record[0] {
                1 if pending.is_none() => emit(body)?,
                2 if pending.is_none() => pending = Some(body.to_vec()),
                3 | 4 if pending.is_some() => {
                    let bytes = pending.as_mut().unwrap();
                    if bytes.len() + size > 16 * MIB {
                        return Err("LevelDB 日志分片超过 16 MiB");
                    }
                    bytes.extend_from_slice(body);
                    if record[0] == 4 {
                        emit(&pending.take().unwrap())?
                    }
                }
                _ => return Err("LevelDB 日志分片类型或顺序错误"),
            }
        }
        if block.iter().any(|&b| b != 0) {
            return Err("LevelDB 日志尾部截断");
        }
    }
    if pending.is_some() {
        return Err("LevelDB 日志缺少结束分片");
    }
    Ok(())
}

#[derive(Default)]
struct Manifest {
    tables: BTreeMap<u64, usize>,
    log: Option<u64>,
    previous: u64,
}

impl Manifest {
    fn edit(&mut self, mut data: &[u8], cancelled: &impl Fn() -> bool) -> Result<()> {
        while !data.is_empty() {
            check(cancelled)?;
            match varint(&mut data)? {
                1 => {
                    if slice(&mut data)? != b"leveldb.BytewiseComparator" {
                        return Err("不支持该 LevelDB 比较器");
                    }
                }
                2 => self.log = Some(varint(&mut data)?),
                3 | 4 => {
                    varint(&mut data)?;
                }
                5 => {
                    varint(&mut data)?;
                    slice(&mut data)?;
                }
                6 => {
                    varint(&mut data)?;
                    self.tables.remove(&varint(&mut data)?);
                }
                7 => {
                    varint(&mut data)?;
                    let id = varint(&mut data)?;
                    let size = length(&mut data)?;
                    slice(&mut data)?;
                    slice(&mut data)?;
                    self.tables.insert(id, size);
                    if self.tables.len() > MAX_FILES {
                        return Err("LevelDB 清单活动表数量超限");
                    }
                }
                9 => self.previous = varint(&mut data)?,
                _ => return Err("不支持该 LevelDB MANIFEST 记录"),
            }
        }
        Ok(())
    }
}

fn digits(name: &str) -> Result<u64> {
    if name.is_empty() || !name.bytes().all(|b| b.is_ascii_digit()) {
        return Err("LevelDB 文件编号无效");
    }
    name.parse().map_err(|_| "LevelDB 文件编号溢出")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Key {
    pub dimension: i32,
    pub at: [i32; 2],
    pub y: i16,
}
impl Key {
    fn parse(key: &[u8]) -> Option<Self> {
        let (dimension, tag) = match key.len() {
            9 | 10 => (0, &key[8..]),
            13 | 14 => (
                i32::from_le_bytes(key[8..12].try_into().unwrap()),
                &key[12..],
            ),
            _ => return None,
        };
        // Preserve the two version-marker keys separately, beyond signed Y.
        // A generated column with no readable SubChunk is not ungenerated.
        let y = match tag {
            [47, height] => i16::from(*height as i8),
            [44] => 128,
            [118] => 129,
            [49] => 130, // BlockEntity records: concatenated little-endian NBT roots.
            _ => return None,
        };
        Some(Self {
            dimension,
            at: [
                i32::from_le_bytes(key[..4].try_into().unwrap()),
                i32::from_le_bytes(key[4..8].try_into().unwrap()),
            ],
            y,
        })
    }
}

// Store only the referenced compressed data blocks, not decoded voxels.
// Each WAL value has its own uncompressed backing slice.
pub(super) struct Location {
    pub bytes: Arc<[u8]>,
    codec: u8,
    range: Range<usize>,
}

#[derive(Default)]
pub(super) struct Cache {
    current: Option<Arc<[u8]>>,
    decoded: Vec<u8>,
    expanded: usize,
}

impl Cache {
    pub fn value<'a>(&'a mut self, loc: &'a Location) -> Result<&'a [u8]> {
        if loc.codec == 0 {
            return loc.bytes.get(loc.range.clone()).ok_or("未压缩记录越界");
        }
        if !self
            .current
            .as_ref()
            .is_some_and(|arc| Arc::ptr_eq(arc, &loc.bytes))
        {
            let out = table::expand(&loc.bytes, loc.codec)?;
            self.expanded += out.len();
            if self.expanded > 64 * MIB {
                return Err("基岩窗口累计解压超过 64 MiB");
            }
            self.decoded = out;
            self.current = Some(loc.bytes.clone());
        }
        self.decoded.get(loc.range.clone()).ok_or("压缩记录越界")
    }
}

#[derive(Default)]
struct Builder {
    latest: BTreeMap<Key, (u64, Option<Location>)>,
    comparisons: Cache,
    records: usize,
    expanded: usize,
}
impl Builder {
    fn add(
        &mut self,
        key: &[u8],
        seq: u64,
        kind: u8,
        value: &[u8],
        loc: impl FnOnce() -> Location,
    ) -> Result<()> {
        self.records += 1;
        if self.records > MAX_RECORDS {
            return Err("LevelDB 索引记录超过预算");
        }
        if seq > MAX_SEQUENCE || kind > 1 || (kind == 0 && !value.is_empty()) {
            return Err("LevelDB 记录序号或类型无效");
        }
        let Some(key) = Key::parse(key) else {
            return Ok(());
        };
        if value.len() > MAX_VALUE {
            return Err("SubChunk 记录超过 2 MiB");
        }
        if let Some((old, record)) = self.latest.get(&key) {
            if *old > seq || (*old == seq && record.is_none()) {
                return Ok(());
            }
            if *old == seq && kind == 1 {
                if self.comparisons.value(record.as_ref().unwrap())? != value {
                    return Err("同序号 SubChunk 内容冲突");
                }
                return Ok(());
            }
        }
        self.latest.insert(key, (seq, (kind == 1).then(loc)));
        if self.latest.len() > MAX_KEYS {
            return Err("SubChunk 索引数量超过预算");
        }
        Ok(())
    }

    fn batch(&mut self, mut data: &[u8], cancelled: &impl Fn() -> bool) -> Result<()> {
        let seq = long(&mut data)?;
        let count = uint(&mut data)?;
        for i in 0..count {
            if i % 256 == 0 {
                check(cancelled)?
            }
            let kind = byte(&mut data)?;
            let key = slice(&mut data)?;
            let value = if kind == 1 { slice(&mut data)? } else { &[] };
            let sequence = seq
                .checked_add(u64::from(i))
                .ok_or("LevelDB 日志序号溢出")?;
            self.add(key, sequence, kind, value, || Location {
                bytes: Arc::from(value),
                codec: 0,
                range: 0..value.len(),
            })?;
        }
        if !data.is_empty() {
            return Err("LevelDB 写入批次长度错误");
        }
        Ok(())
    }
}

pub(super) fn open(
    files: BTreeMap<String, Vec<u8>>,
    cancelled: &impl Fn() -> bool,
) -> Result<BTreeMap<Key, Location>> {
    check(cancelled)?;
    if files.len() > MAX_FILES
        || files.values().any(|v| v.len() > 32 * MIB)
        || files.values().map(Vec::len).sum::<usize>() > 64 * MIB
    {
        return Err("数据库超过 4096 文件、单项 32 MiB 或总量 64 MiB 预算");
    }
    let current = files.get("CURRENT").ok_or("缺少 LevelDB CURRENT")?;
    let name = std::str::from_utf8(current)
        .ok()
        .and_then(|s| s.strip_suffix('\n'))
        .ok_or("LevelDB CURRENT 格式无效")?;
    digits(
        name.strip_prefix("MANIFEST-")
            .ok_or("CURRENT 未指向有效清单")?,
    )?;
    let mut manifest = Manifest::default();
    log(
        files.get(name).ok_or("缺少 CURRENT 指向的 MANIFEST")?,
        cancelled,
        |edit| manifest.edit(edit, cancelled),
    )?;
    let log_number = manifest.log.ok_or("MANIFEST 缺少日志编号")?;
    let mut tables = BTreeSet::new();
    let mut logs = BTreeSet::new();
    let mut builder = Builder::default();
    for (name, bytes) in files {
        check(cancelled)?;
        if name.contains(['/', '\\', '\0']) || name == "." || name == ".." || name.len() > 255 {
            return Err("需要 db 目录内的文件名");
        }
        let Some((id, ext)) = name.rsplit_once('.') else {
            continue;
        };
        match ext {
            "ldb" | "sst" => {
                let id = digits(id)?;
                if !tables.insert(id) {
                    return Err("LevelDB 表编号重复");
                }
                if let Some(len) = manifest.tables.remove(&id) {
                    if len != bytes.len() {
                        return Err("活动表与 MANIFEST 长度不一致");
                    }
                    table::scan(&bytes, &mut builder, cancelled)?;
                }
            }
            "log" => {
                let id = digits(id)?;
                if id >= log_number || id == manifest.previous {
                    if !logs.insert(id) {
                        return Err("LevelDB 日志编号重复");
                    }
                    log(&bytes, cancelled, |batch| builder.batch(batch, cancelled))?;
                }
            }
            _ => {}
        }
    }
    if !manifest.tables.is_empty() {
        return Err("快照缺少 MANIFEST 中的活动表");
    }
    if [log_number, manifest.previous]
        .iter()
        .any(|&id| id != 0 && !logs.contains(&id))
    {
        return Err("快照缺少 MANIFEST 对应的活动日志");
    }
    Ok(builder
        .latest
        .into_iter()
        .filter_map(|(key, (_, value))| value.map(|v| (key, v)))
        .collect())
}
