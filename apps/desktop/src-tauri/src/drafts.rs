//! Private, one-slot-per-project working copies. An untrusted frontend can
//! supply a key, never a path or file payload. Manual exports live elsewhere.
use crate::Workspace;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const NORMAL: usize = 18 * 1024 * 1024 + 8;
const WORLD: usize = owf_session::editing::streaming::MAX_ARCHIVE + 2 * 1024 * 1024 + 8;
const HEADER: usize = 2048;
const INVALID: &str = "草稿已损坏或格式不受支持，请使用其他工程副本";
const STALE: &str = "草稿已更新或丢弃，已保留当前磁盘内容，请刷新最近工程";
const DISK: &str = "本机草稿未保存，请检查磁盘空间及目录权限，或另存工程";
type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    key: String,
    name: String,
    revision: u32,
    stamp: u64,
    size: usize,
    checksum: String,
}
fn valid_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
fn valid_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= 128
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
}
fn location(dir: &Path, key: &str) -> Result<PathBuf> {
    if !valid_key(key) {
        return Err("本机草稿编号无效".into());
    }
    Ok(dir.join(format!("{key}.draft")))
}
fn directory(app: &tauri::AppHandle) -> Result<PathBuf> {
    // A dedicated WebView2 profile must not see or mutate another profile's
    // private drafts, including when the desktop suite runs in isolation.
    #[cfg(windows)]
    if let Some(profile) = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").map(PathBuf::from)
        && profile.is_absolute()
        && profile.is_dir()
    {
        return Ok(profile.join("project-drafts-v1"));
    }
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位本机草稿目录")?
        .join("project-drafts-v1"))
}
fn lock(dir: &Path) -> Result<File> {
    fs::create_dir_all(dir).map_err(|_| DISK)?;
    let meta = fs::symlink_metadata(dir).map_err(|_| DISK)?;
    let parent = dir.parent().ok_or(DISK)?.canonicalize().map_err(|_| DISK)?;
    if !meta.is_dir()
        || meta.is_symlink()
        || dir.canonicalize().map_err(|_| DISK)?.parent() != Some(parent.as_path())
    {
        return Err("本机草稿目录不能是链接".into());
    }
    let path = dir.join("writer.lock");
    if let Ok(info) = fs::symlink_metadata(&path)
        && !info.is_file()
    {
        return Err(DISK.into());
    }
    let file = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|_| DISK)?;
    file.lock().map_err(|_| DISK)?;
    Ok(file)
}
// FNV-1a guards against an accidentally truncated or corrupted body; actual
// project decoding/validation still runs on every reopen, including Java.
fn checksum(bytes: &[u8]) -> String {
    format!(
        "{:016x}",
        bytes
            .iter()
            .fold(14695981039346656037_u64, |h, b| (h ^ u64::from(*b))
                .wrapping_mul(1099511628211))
    )
}
fn check_bytes(bytes: &[u8]) -> Result<()> {
    if bytes.len() < 10 || !bytes.starts_with(b"OWE1") {
        return Err(INVALID.into());
    }
    let len = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let cap = if bytes.get(8..12) == Some(b"OWM1") {
        WORLD
    } else {
        NORMAL
    };
    if len == 0
        || len > cap - 2 * 1024 * 1024 - 8
        || 8 + len >= bytes.len()
        || bytes.len() > cap
        || bytes.len() - 8 - len > 2 * 1024 * 1024
    {
        return Err(INVALID.into());
    }
    Ok(())
}
fn header(dir: &Path, key: &str) -> Result<Option<(Entry, File)>> {
    let path = location(dir, key)?;
    let meta = match fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(DISK.into()),
    };
    if !meta.is_file() || meta.is_symlink() || meta.len() > (WORLD + HEADER + 8) as u64 {
        return Err(INVALID.into());
    }
    let mut file = File::open(path).map_err(|_| DISK)?;
    let mut head = [0u8; 8];
    file.read_exact(&mut head).map_err(|_| INVALID)?;
    let n = u32::from_le_bytes(head[4..].try_into().unwrap()) as usize;
    if &head[..4] != b"OWD1" || n > HEADER {
        return Err(INVALID.into());
    }
    let mut raw = vec![0; n];
    file.read_exact(&mut raw).map_err(|_| INVALID)?;
    let entry: Entry = serde_json::from_slice(&raw).map_err(|_| INVALID)?;
    if entry.key != key
        || !valid_name(&entry.name)
        || entry.stamp == 0
        || entry.stamp > 9_007_199_254_740_991
        || entry.size > WORLD
        || entry.size < 10
        || meta.len() != (entry.size + 8 + n) as u64
    {
        return Err(INVALID.into());
    }
    Ok(Some((entry, file)))
}
fn read(dir: &Path, key: &str, stamp: u64) -> Result<Vec<u8>> {
    let (meta, file) = header(dir, key)?.ok_or(STALE)?;
    if meta.stamp != stamp {
        return Err(STALE.into());
    }
    let mut bytes = Vec::with_capacity(meta.size);
    file.take((meta.size + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() != meta.size || checksum(&bytes) != meta.checksum {
        return Err(INVALID.into());
    }
    check_bytes(&bytes)?;
    Ok(bytes)
}
fn list(dir: &Path) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for path in fs::read_dir(dir).map_err(|_| DISK)? {
        let Ok(path) = path else {
            continue;
        };
        let name = path.file_name();
        let Some(key) = name.to_str().and_then(|n| n.strip_suffix(".draft")) else {
            continue;
        };
        if let Ok(Some((head, _))) = header(dir, key) {
            entries.push(head);
        }
    }
    entries.sort_by_key(|e| std::cmp::Reverse(e.stamp));
    Ok(entries)
}
fn discard(dir: &Path, key: &str, stamp: u64) -> Result<()> {
    let old = header(dir, key)?.ok_or(STALE)?.0;
    if old.stamp != stamp {
        return Err(STALE.into());
    }
    fs::remove_file(location(dir, key)?).map_err(|_| DISK.into())
}
fn write(
    dir: &Path,
    key: String,
    name: String,
    revision: u32,
    expected: Option<u64>,
    bytes: &[u8],
) -> Result<Entry> {
    check_bytes(bytes)?;
    if !valid_name(&name) {
        return Err("草稿名称无效".into());
    }
    let path = location(dir, &key)?;
    let old = header(dir, &key)?.map(|(meta, _)| meta);
    let sum = checksum(bytes);
    // If a response was lost after rename, a retry of the identical commit
    // returns its receipt without bumping time or duplicating a file.
    if let Some(ref prev) = old
        && prev.revision == revision
        && prev.checksum == sum
        && read(dir, &key, prev.stamp)? == bytes
    {
        return Ok(prev.clone());
    }
    if old.as_ref().map(|e| e.stamp) != expected
        || old.as_ref().is_some_and(|e| e.revision >= revision)
    {
        return Err(STALE.into());
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "本机时钟错误")?
        .as_millis() as u64;
    let stamp = now.max(expected.unwrap_or(0) + 1);
    let temp = dir.join(format!("{key}.partial"));
    let entry = Entry {
        key,
        name,
        revision,
        stamp,
        size: bytes.len(),
        checksum: sum,
    };
    let raw = serde_json::to_vec(&entry).map_err(|_| INVALID)?;
    if raw.len() > HEADER {
        return Err(INVALID.into());
    }
    // A killed writer can leave only its own uncommitted partial. The
    // previous complete draft stays readable until the final rename.
    if let Ok(info) = fs::symlink_metadata(&temp) {
        if !info.is_file() || info.is_symlink() {
            return Err(DISK.into());
        }
        fs::remove_file(&temp).map_err(|_| DISK)?;
    }
    let mut file = File::create_new(&temp).map_err(|_| DISK)?;
    let result = file
        .write_all(b"OWD1")
        .and_then(|_| file.write_all(&(raw.len() as u32).to_le_bytes()))
        .and_then(|_| file.write_all(&raw))
        .and_then(|_| file.write_all(bytes))
        .and_then(|_| file.sync_all());
    drop(file);
    if result.and_then(|_| fs::rename(&temp, &path)).is_err() {
        let _ = fs::remove_file(temp);
        return Err(DISK.into());
    }
    Ok(entry)
}

async fn access<T: Send + 'static>(
    app: tauri::AppHandle,
    task: impl FnOnce(&Path) -> Result<T> + Send + 'static,
) -> Result<T> {
    let dir = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock(&dir)?;
        task(&dir)
    })
    .await
    .map_err(|_| "本机草稿任务中断".to_owned())?
}
#[tauri::command]
pub async fn list_drafts(app: tauri::AppHandle) -> Result<Vec<Entry>> {
    access(app, list).await
}
#[tauri::command]
pub async fn read_draft(
    app: tauri::AppHandle,
    key: String,
    stamp: u64,
) -> Result<tauri::ipc::Response> {
    access(app, move |dir| read(dir, &key, stamp))
        .await
        .map(tauri::ipc::Response::new)
}
#[tauri::command]
pub async fn discard_draft(app: tauri::AppHandle, key: String, stamp: u64) -> Result<()> {
    access(app, move |dir| discard(dir, &key, stamp)).await
}
#[tauri::command]
pub async fn save_draft(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    revision: u32,
    key: String,
    name: String,
    expected: Option<u64>,
) -> Result<Entry> {
    // Never take the workspace lock while holding the file lock. The very
    // first commit holds the workspace while publishing its recovery record.
    let dir = directory(&app)?;
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = handle
            .lock()
            .map_err(|_| "工程暂不可用")?
            .as_ref()
            .ok_or("请先打开工程")?
            .committed_draft(token, revision)?;
        let _guard = lock(&dir)?;
        write(&dir, key, name, revision, expected, &bytes)
    })
    .await
    .map_err(|_| "本机草稿任务中断")?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FirstDraft {
    key: String,
    name: String,
}
impl FirstDraft {
    pub fn publish(
        self,
        app: &tauri::AppHandle,
        revision: u32,
        bytes: &[u8],
    ) -> std::result::Result<Entry, &'static str> {
        const FIRST_DISK: &str =
            "首次修改未生效，工程保持原状。请检查磁盘空间和目录权限后重试，已有预览可再次应用";
        let dir = directory(app).map_err(|_| FIRST_DISK)?;
        let _guard = lock(&dir).map_err(|_| FIRST_DISK)?;
        write(&dir, self.key, self.name, revision, None, bytes)
            .map_err(|e| if e == STALE { STALE } else { FIRST_DISK })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use owf_session::editing::{Action, Editor};
    use serde_json::json;

    fn scratch(tag: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!(
            "owf-editor-draft-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&folder).unwrap();
        folder
    }
    fn paint(e: &mut Editor, x: i32) {
        let a:Action=serde_json::from_value(json!({"action":"preview","stroke":{"min":[x,67,4],"max":[x,67,4],"brush":{"id":"minecraft:glass"}}})).unwrap();
        e.run(e.token(), a).unwrap();
    }

    #[test]
    fn committed_only_retry_compare_replace_and_discard_leave_manual_copy_untouched() {
        let dir = scratch("swap");
        let guard = lock(&dir).unwrap();
        let key = "2".repeat(64);
        let name = "新街".to_string();
        let mut e = Editor::open(vec![0], i32::MIN, i32::MAX).unwrap().0;
        assert!(e.committed_draft(e.token(), 0).is_err());
        paint(&mut e, 0);
        e.run(e.token(), Action::Commit).unwrap();
        let old = e.export(e.token()).unwrap();
        let path = dir.join("manual.owfedit");
        fs::write(&path, &old).unwrap();
        let first = write(&dir, key.clone(), name.clone(), 1, None, &old).unwrap();
        assert_eq!(
            write(&dir, key.clone(), name.clone(), 1, None, &old)
                .unwrap()
                .stamp,
            first.stamp
        );
        let t = e.token();
        paint(&mut e, 1);
        assert!(e.export(e.token()).is_err());
        assert!(e.committed_draft(t, 1).is_err());
        assert!(e.committed_draft(e.token(), 2).is_err());
        assert_eq!(e.committed_draft(e.token(), 1).unwrap(), old);
        e.run(e.token(), Action::Commit).unwrap();
        let next = e.committed_draft(e.token(), 2).unwrap();
        let partial = dir.join(format!("{key}.partial"));
        fs::create_dir(&partial).unwrap();
        assert!(write(&dir, key.clone(), name.clone(), 2, Some(first.stamp), &next).is_err());
        assert_eq!(read(&dir, &key, first.stamp).unwrap(), old);
        fs::remove_dir(&partial).unwrap();
        let saved = write(&dir, key.clone(), name.clone(), 2, Some(first.stamp), &next).unwrap();
        assert_eq!(list(&dir).unwrap().len(), 1);
        assert!(write(&dir, key.clone(), name.clone(), 1, Some(first.stamp), &old).is_err());
        assert!(read(&dir, &key, first.stamp).is_err());
        assert!(discard(&dir, &key, first.stamp).is_err());
        let bytes = read(&dir, &key, saved.stamp).unwrap();
        let (_, view) = Editor::open(bytes, i32::MIN, i32::MAX).unwrap();
        assert_eq!(view.edit.unwrap().revision, 2);
        discard(&dir, &key, saved.stamp).unwrap();
        assert!(write(&dir, key, name, 2, Some(first.stamp), &next).is_err());
        assert!(list(&dir).unwrap().is_empty());
        assert_eq!(fs::read(&path).unwrap(), old);
        drop(guard);
        fs::remove_file(path).unwrap();
        fs::remove_file(dir.join("writer.lock")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn empty_new_project_and_bounded_names_under_private_directory() {
        let dir = scratch("empty");
        let guard = lock(&dir).unwrap();
        let key = "a".repeat(64);
        let intent=serde_json::from_value(json!({"displayName":"新镇","templateId":"blank_world","platform":"java",
            "version":"1.20.1","origin":[0,64,0],"size":[16,16,16],"planeY":64,"surfaceBlock":null})).unwrap();
        let e = Editor::create_project(intent).unwrap().0;
        let bytes = e.committed_draft(e.token(), 0).unwrap();
        assert!(write(&dir, "../manual".into(), "新镇".into(), 0, None, &bytes).is_err());
        assert!(write(&dir, key.clone(), "a/b".into(), 0, None, &bytes).is_err());
        let saved = write(&dir, key.clone(), "新镇".into(), 0, None, &bytes).unwrap();
        let (restored, _) =
            Editor::open(read(&dir, &key, saved.stamp).unwrap(), i32::MIN, i32::MAX).unwrap();
        assert!(restored.project().is_some());
        let path = location(&dir, &key).unwrap();
        let mut corrupted = fs::read(&path).unwrap();
        *corrupted.last_mut().unwrap() ^= 1;
        fs::write(&path, corrupted).unwrap();
        assert!(read(&dir, &key, saved.stamp).is_err());
        discard(&dir, &key, saved.stamp).unwrap();
        drop(guard);
        fs::remove_file(dir.join("writer.lock")).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
