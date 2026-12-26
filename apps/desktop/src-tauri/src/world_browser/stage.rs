//! One bounded, disposable snapshot per host. No caller-supplied paths.
use super::{Browser, Opened};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::Write,
    sync::{Arc, Mutex},
};

const IO: &str = "无法建立基岩临时快照，请检查磁盘空间";
const STALE: &str = "基岩分段读取已过期";
const INVALID: &str = "基岩分段请求无效";
const MIB: usize = 1024 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default, Clone)]
pub struct DbStage(Arc<Mutex<Pending>>);

#[derive(Default)]
struct Pending {
    generation: u64,
    snapshot: Option<Snapshot>,
}

struct Snapshot {
    file: File,
    size: usize,
    files: BTreeMap<String, (u64, usize)>,
}

fn scratch(generation: u64) -> Result<File> {
    let mut opts = OpenOptions::new();
    opts.create_new(true).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(0).custom_flags(0x04000000); // FILE_FLAG_DELETE_ON_CLOSE
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let name = format!("owf-world-{}-{generation}.tmp", std::process::id());
    let path = std::env::temp_dir().join(name);
    let file = opts.open(&path).map_err(|_| IO)?;
    #[cfg(not(windows))]
    std::fs::remove_file(path).map_err(|_| IO)?;
    Ok(file)
}

impl DbStage {
    pub(super) fn process(&self, browser: &Browser, bytes: &[u8]) -> Result<Option<Opened>> {
        let (prefix, rest) = bytes.split_at_checked(4).ok_or(INVALID)?;
        let len = u32::from_le_bytes(prefix.try_into().unwrap()) as usize;
        let (header, body) = rest.split_at_checked(len).ok_or(INVALID)?;
        if len > 4092 || body.len() > 32 * MIB {
            return Err(INVALID);
        }
        let (generation, name): (u64, String) =
            serde_json::from_slice(header).map_err(|_| INVALID)?;
        if generation == 0
            || generation > 9_007_199_254_740_991
            || name.is_empty()
            || name.len() > 128
            || name.contains(['/', '\\', '\0'])
            || (name.starts_with('!') && !body.is_empty())
        {
            return Err(INVALID);
        }
        let mut pending = self.0.lock().map_err(|_| IO)?;
        if name == "!discard" {
            if generation >= pending.generation {
                pending.generation = generation;
                pending.snapshot = None;
            }
            return Ok(None);
        }
        if name == "!begin" {
            if generation <= pending.generation {
                return Err(STALE);
            }
            pending.generation = generation;
            pending.snapshot = None;
            pending.snapshot = Some(Snapshot {
                file: scratch(generation)?,
                size: 0,
                files: BTreeMap::new(),
            });
            return Ok(None);
        }
        if generation != pending.generation {
            return Err(STALE);
        }
        let mut snapshot = pending.snapshot.take().ok_or(STALE)?;
        if name == "!commit" {
            drop(pending);
            snapshot.file.flush().map_err(|_| IO)?;
            return browser
                .open_staged(generation, snapshot.file, snapshot.files)
                .map(Some);
        }
        if name.starts_with('!')
            || snapshot.files.len() >= 4096
            || snapshot.files.contains_key(&name)
            || snapshot.size + body.len() > 256 * MIB
        {
            return Err(INVALID);
        }
        snapshot.file.write_all(body).map_err(|_| IO)?;
        snapshot
            .files
            .insert(name, (snapshot.size as u64, body.len()));
        snapshot.size += body.len();
        pending.snapshot = Some(snapshot);
        Ok(None)
    }
}
