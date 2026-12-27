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
    partial: Option<(String, usize, usize)>,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum Header {
    Whole(u64, String),
    Part(u64, String, usize, usize),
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
        let (generation, name, offset, total) =
            match serde_json::from_slice(header).map_err(|_| INVALID)? {
                Header::Whole(g, name) => (g, name, 0, body.len()),
                Header::Part(g, name, offset, size)
                    if !name.starts_with('!')
                        && !body.is_empty()
                        && body.len() <= 4 * MIB
                        && size <= 32 * MIB
                        && offset <= size
                        && body.len() <= size - offset =>
                {
                    (g, name, offset, size)
                }
                _ => return Err(INVALID),
            };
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
                partial: None,
            });
            return Ok(None);
        }
        if generation != pending.generation {
            return Err(STALE);
        }
        let mut snapshot = pending.snapshot.take().ok_or(STALE)?;
        match snapshot.partial.take() {
            Some((expected, next, size)) if name == expected && offset == next && size == total => {
            }
            None if offset == 0 => {}
            _ => return Err(INVALID),
        }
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
        snapshot.size += body.len();
        let next = offset + body.len();
        if next == total {
            snapshot
                .files
                .insert(name, ((snapshot.size - total) as u64, total));
        } else {
            snapshot.partial = Some((name, next, total));
        }
        pending.snapshot = Some(snapshot);
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    fn packet(header: Value, body: &[u8]) -> Vec<u8> {
        let head = serde_json::to_vec(&header).unwrap();
        let mut msg = (head.len() as u32).to_le_bytes().to_vec();
        msg.extend(head);
        msg.extend(body);
        msg
    }
    #[test]
    fn fragments_are_contiguous_and_never_publish_partial_members() {
        let stage = DbStage::default();
        let browser = Browser::default();
        let send = |header, body: &[u8]| stage.process(&browser, &packet(header, body));
        send(json!([100, "!begin"]), &[]).unwrap();
        send(json!([100, "CURRENT"]), b"first").unwrap();
        send(json!([100, "000001.log", 0, 7]), b"abc").unwrap();
        assert_eq!(
            stage
                .0
                .lock()
                .unwrap()
                .snapshot
                .as_ref()
                .unwrap()
                .files
                .len(),
            1
        );
        send(json!([100, "000001.log", 3, 7]), b"defg").unwrap();
        {
            let pending = stage.0.lock().unwrap();
            let snap = pending.snapshot.as_ref().unwrap();
            assert_eq!(snap.size, 12);
            assert_eq!(snap.files["000001.log"], (5, 7));
            assert!(snap.partial.is_none());
        }
        send(json!([100, "000002.log", 0, 9]), b"abc").unwrap();
        assert!(matches!(send(json!([100, "!commit"]), &[]), Err(INVALID)));
        for (i, tail) in [
            json!([101, "a", 1, 9]),
            json!([102, "a", 3, 8]),
            json!([103, "b", 3, 9]),
        ]
        .into_iter()
        .enumerate()
        {
            let n = 101 + i;
            send(json!([n, "!begin"]), &[]).unwrap();
            send(json!([n, "a", 0, 9]), b"abc").unwrap();
            assert!(matches!(send(tail, b"abc"), Err(INVALID)));
        }
        send(json!([104, "!begin"]), &[]).unwrap();
        send(json!([104, "a", 0, 6]), b"abc").unwrap();
        send(json!([104, "!discard"]), &[]).unwrap();
        assert!(matches!(send(json!([104, "a", 3, 6]), b"def"), Err(STALE)));
    }
}
