//! Only the desktop host creates this anonymous temporary snapshot. A window
//! requests one compressed block at a time. No source paths enter the codec.
use super::{Arc, BTreeMap, MAX_FILES, MIB, Result, table};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    sync::Mutex,
};

const IO: &str = "无法读取或保存基岩临时快照";
const MAX_SOURCE: u64 = 256 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct Storage(Arc<Mutex<File>>);

impl Storage {
    pub(super) fn new(file: File, files: &BTreeMap<String, (u64, usize)>) -> Result<Self> {
        let len = file.metadata().map_err(|_| IO)?.len();
        if files.len() > MAX_FILES
            || len > MAX_SOURCE
            || files.values().any(|&(start, size)| {
                size > 32 * MIB || start.checked_add(size as u64).is_none_or(|end| end > len)
            })
        {
            return Err("基岩分段快照超限或偏移无效");
        }
        let mut ranges: Vec<_> = files.values().copied().collect();
        ranges.sort_unstable();
        let mut end = 0;
        for (start, size) in ranges {
            if start != end {
                return Err("快照文件重叠或缺失");
            }
            end += size as u64;
        }
        if end != len {
            return Err("快照存在尾随数据");
        }
        Ok(Self(Arc::new(Mutex::new(file))))
    }

    pub(super) fn read(&self, offset: u64, size: usize) -> Result<Vec<u8>> {
        let mut file = self.0.lock().map_err(|_| IO)?;
        let mut data = vec![0; size];
        file.seek(SeekFrom::Start(offset))
            .and_then(|_| file.read_exact(&mut data))
            .map_err(|_| IO)?;
        Ok(data)
    }
}

pub(super) enum Block {
    Memory(Box<[u8]>),
    Disk(Storage, u64, usize),
}
impl Block {
    pub(super) fn resident(&self) -> usize {
        std::mem::size_of::<Self>()
            + match self {
                Self::Memory(bytes) => bytes.len(),
                Self::Disk(..) => 0,
            }
    }
    pub(super) fn decode(&self, codec: u8) -> Result<Vec<u8>> {
        match self {
            Self::Memory(bytes) => table::expand(bytes, codec),
            Self::Disk(storage, offset, size) => {
                let data = storage.read(*offset, *size)?;
                if codec == 0 {
                    Ok(data)
                } else {
                    table::expand(&data, codec)
                }
            }
        }
    }
    pub(super) fn wal(storage: Option<Storage>, value: &[u8], at: Option<u64>) -> Result<Self> {
        let Some(storage) = storage else {
            return Ok(Self::Memory(value.into()));
        };
        if let Some(offset) = at {
            return Ok(Self::Disk(storage, offset, value.len()));
        }
        // Fragmented WAL batches have no contiguous on-disk span. Append only
        // the selected values to our own scratch file (at most one extra copy).
        let offset = {
            let mut file = storage.0.lock().map_err(|_| IO)?;
            let start = file.seek(SeekFrom::End(0)).map_err(|_| IO)?;
            if start + value.len() as u64 > MAX_SOURCE * 2 {
                return Err("基岩临时快照空间超限");
            }
            file.write_all(value).map_err(|_| IO)?;
            start
        };
        Ok(Self::Disk(storage, offset, value.len()))
    }
}
