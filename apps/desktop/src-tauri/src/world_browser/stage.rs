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
    Compressed(u64, String, usize, usize, usize, String),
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
        let (generation, name, offset, total, uncompressed) =
            match serde_json::from_slice(header).map_err(|_| INVALID)? {
                Header::Whole(g, name) => (g, name, 0, body.len(), None),
                Header::Part(g, name, offset, size)
                    if !name.starts_with('!')
                        && !body.is_empty()
                        && body.len() <= 4 * MIB
                        && size <= 32 * MIB
                        && offset <= size
                        && body.len() <= size - offset =>
                {
                    (g, name, offset, size, None)
                }
                Header::Compressed(g, name, offset, size, len, codec)
                    if codec == "zlib"
                        && !name.starts_with('!')
                        && !body.is_empty()
                        && body.len() < len
                        && len <= 4 * MIB
                        && size <= 32 * MIB
                        && offset <= size
                        && len <= size - offset =>
                {
                    (g, name, offset, size, Some(len))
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
        let len = uncompressed.unwrap_or(body.len());
        if name.starts_with('!')
            || snapshot.files.len() >= 4096
            || snapshot.files.contains_key(&name)
            || snapshot.size + len > 256 * MIB
        {
            return Err(INVALID);
        }
        let payload = uncompressed
            .map(|size| owf_session::world_browser::inflate_db_fragment(body, size))
            .transpose()?;
        let body = payload.as_deref().unwrap_or(body);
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

    #[test]
    fn compressed_and_plain_parts_share_one_original_offset_and_failed_streams_are_discarded() {
        use std::io::{Read, Seek};
        let stage = DbStage::default();
        let browser = Browser::default();
        let send = |header, body: &[u8]| stage.process(&browser, &packet(header, body));
        // Independent zlib stream for "wxyz" repeated 1024 times.
        let encoded = [
            120, 156, 237, 195, 129, 9, 0, 0, 8, 3, 160, 179, 87, 187, 190, 63, 66, 193, 204, 54,
            170, 170, 170, 234, 235, 7, 72, 41, 136, 106,
        ];
        send(json!([300, "!begin"]), &[]).unwrap();
        send(json!([300, "a.log", 0, 4100, 4096, "zlib"]), &encoded).unwrap();
        send(json!([300, "a.log", 4096, 4100]), b"tail").unwrap();
        {
            let mut state = stage.0.lock().unwrap();
            let temp = state.snapshot.as_mut().unwrap();
            assert_eq!(temp.files["a.log"], (0, 4100));
            temp.file.rewind().unwrap();
            let mut bytes = vec![];
            temp.file.read_to_end(&mut bytes).unwrap();
            assert_eq!(&bytes[..4096], b"wxyz".repeat(1024));
            assert_eq!(&bytes[4096..], b"tail");
        }
        let mut bad = encoded.to_vec();
        bad[6] ^= 1;
        let mut trailing = encoded.to_vec();
        trailing.push(0);
        for (i, (n, input)) in [
            (4095, &encoded[..]),
            (4097, &encoded[..]),
            (4096, &encoded[..encoded.len() - 1]),
            (4096, &bad),
            (4096, &trailing),
        ]
        .into_iter()
        .enumerate()
        {
            let g = 301 + i;
            send(json!([g, "!begin"]), &[]).unwrap();
            assert!(send(json!([g, "bad.log", 0, n, n, "zlib"]), input).is_err());
            assert!(send(json!([g, "!commit"]), &[]).is_err());
        }
        send(json!([310, "!begin"]), &[]).unwrap();
        for header in [
            json!([310, "a", 0, 4 * MIB + 1, 4 * MIB + 1, "zlib"]),
            json!([310, "a", 0, 32 * MIB + 1, 4096, "zlib"]),
            json!([310, "a", 0, 4096, 4096, "unknown"]),
            json!([310, "!commit", 0, 4096, 4096, "zlib"]),
        ] {
            assert!(send(header, &encoded).is_err());
        }
        send(json!([310, "!discard"]), &[]).unwrap();
        assert!(send(json!([310, "a", 0, 4096, 4096, "zlib"]), &encoded).is_err());
    }
}
