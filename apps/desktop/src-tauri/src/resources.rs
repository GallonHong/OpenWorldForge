//! Only release-version JARs in the standard launcher directory. Never run the archive.
use std::io::Read;
use std::path::{Path, PathBuf};

fn versions_dir() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let root = if cfg!(target_os = "windows") {
        PathBuf::from(std::env::var_os("APPDATA")?).join(".minecraft")
    } else if cfg!(target_os = "macos") {
        home?.join("Library/Application Support/minecraft")
    } else {
        home?.join(".minecraft")
    };
    root.join("versions").canonicalize().ok()
}

fn numeric_version(id: &str) -> Option<Vec<u32>> {
    if id.len() > 32 || !id.bytes().all(|b| b == b'.' || b.is_ascii_digit()) {
        return None;
    }
    let parts = id
        .split('.')
        .map(str::parse)
        .collect::<Result<Vec<u32>, _>>()
        .ok()?;
    (2..=4).contains(&parts.len()).then_some(parts)
}

fn jar_path(root: &Path, id: &str) -> Option<PathBuf> {
    numeric_version(id)?;
    let path = root.join(id).join(format!("{id}.jar"));
    let resolved = path.canonicalize().ok()?;
    if resolved != path || !resolved.is_file() {
        return None;
    }
    Some(resolved)
}

#[tauri::command]
pub fn installed_versions() -> Vec<String> {
    let Some(root) = versions_dir() else {
        return vec![];
    };
    let Ok(entries) = root.read_dir() else {
        return vec![];
    };
    let mut found = entries
        .flatten()
        .filter_map(|entry| {
            let id = entry.file_name().into_string().ok()?;
            let key = numeric_version(&id)?;
            jar_path(&root, &id)?;
            Some((key, id))
        })
        .collect::<Vec<_>>();
    found.sort_unstable_by(|a, b| b.cmp(a));
    found.into_iter().map(|(_, s)| s).collect()
}

#[tauri::command]
pub async fn read_vanilla(version: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = versions_dir()
            .and_then(|root| jar_path(&root, &version))
            .ok_or("本机版本不可用")?;
        const LIMIT: u64 = 96 * 1024 * 1024;
        let file = std::fs::File::open(path).map_err(|_| "无法读取该版本")?;
        let mut bytes = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "读取原版资源失败")?;
        if bytes.len() as u64 > LIMIT {
            return Err("客户端超过 96 MiB，请改用资源包");
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "读取任务中断")?
    .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions_are_numeric_not_paths() {
        assert!(numeric_version("1.21.10") > numeric_version("1.21.9"));
        for id in [
            "", "..", "1..2", "../1.2", "1.2/3", "C:/data", "1.2.jar", "1.20-mod",
        ] {
            assert_eq!(numeric_version(id), None);
        }
    }
}
