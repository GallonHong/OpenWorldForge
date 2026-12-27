use super::{Editor, MIB, Plan, Result, bedrock, check, java};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportRequest {
    pub token: u64,
    pub revision: u32,
    pub source_id: String,
    pub files: usize,
    pub bytes: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub job: u64,
    pub path: String,
    pub size: u64,
    pub offset: u64,
    pub checksum: String,
}
#[derive(Debug, Serialize)]
pub struct WorldCopy {
    pub path: String,
    pub files: usize,
    pub changed: usize,
    pub regions: usize,
    pub bedrock: bool,
}
struct Input {
    file: File,
    path: String,
    size: u64,
    offset: u64,
    sha: Sha256,
}
pub struct WorldExport {
    plan: Plan,
    root: PathBuf,
    work: PathBuf,
    files: usize,
    bytes: u64,
    names: BTreeSet<String>,
    hashes: BTreeMap<String, [u8; 32]>,
    input: Option<Input>,
    prepared: bool,
    started: bool,
    total: u64,
    regions: usize,
}
impl Drop for WorldExport {
    fn drop(&mut self) {
        self.input.take();
        let _ = fs::remove_dir_all(&self.work);
    }
}

fn safe(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && path.split('/').count() <= 64
        && path.split('/').all(|part| {
            let head = part
                .split('.')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_uppercase();
            !part.is_empty()
                && !part.ends_with([' ', '.'])
                && !part.contains(['\\', ':', '<', '>', '"', '|', '?', '*'])
                && !part.chars().any(char::is_control)
                && !matches!(
                    head.as_str(),
                    "NUL" | "CON" | "PRN" | "AUX" | "CONOUT$" | "CONIN$"
                )
                && !((head.starts_with("LPT") || head.starts_with("COM"))
                    && head.chars().count() == 4
                    && head.ends_with(|c: char| c.is_numeric()))
        })
}
fn allocate(root: &Path, prefix: &str) -> Result<PathBuf> {
    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_nanos();
    for i in 0..128 {
        let dir = root.join(format!("{prefix}-{t}-{i}"));
        match fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("不能新建独立副本目录，请检查文档目录权限与空间".into()),
        }
    }
    Err("不能取得独立副本名称".into())
}
fn hash_reader(mut input: impl Read, stop: &impl Fn() -> bool) -> Result<[u8; 32]> {
    let mut sha = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        check(stop)?;
        let n = input.read(&mut buffer).map_err(|_| "副本成员回读失败")?;
        if n == 0 {
            break;
        }
        sha.update(&buffer[..n]);
    }
    Ok(sha.finalize().into())
}
fn verify_files(
    folder: &Path,
    hashes: &BTreeMap<String, [u8; 32]>,
    stop: &impl Fn() -> bool,
) -> Result<()> {
    for (name, hash) in hashes {
        let path = folder.join(name);
        let meta = fs::symlink_metadata(&path).map_err(|_| "暂存成员丢失")?;
        if !meta.is_file()
            || hash_reader(File::open(&path).map_err(|_| "无法复核暂存成员")?, stop)? != *hash
        {
            return Err(format!("副本内容校验失败：{name}"));
        }
    }
    Ok(())
}
pub(super) fn copy_checked(
    from: &mut impl Read,
    to: &mut impl Write,
    stop: &impl Fn() -> bool,
) -> Result<u64> {
    let mut buffer = vec![0; 256 * 1024];
    let mut copied = 0u64;
    loop {
        check(stop)?;
        let n = from.read(&mut buffer).map_err(|_| "读取暂存成员失败")?;
        if n == 0 {
            return Ok(copied);
        }
        to.write_all(&buffer[..n])
            .map_err(|_| "副本写入失败，请检查磁盘剩余空间")?;
        copied += n as u64;
    }
}
fn package(
    folder: &Path,
    target: &Path,
    hashes: &BTreeMap<String, [u8; 32]>,
    stop: &impl Fn() -> bool,
) -> Result<()> {
    let out = File::create_new(target).map_err(|_| "无法新建基岩副本")?;
    let mut zip = zip::ZipWriter::new(out);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for key in hashes.keys() {
        check(stop)?;
        zip.start_file(key.as_str(), options)
            .map_err(|_| "写入基岩归档清单失败")?;
        let mut input = File::open(folder.join(key)).map_err(|_| "读取基岩副本失败")?;
        copy_checked(&mut input, &mut zip, stop)?;
    }
    zip.finish()
        .map_err(|_| "封装基岩副本失败")?
        .sync_all()
        .map_err(|_| "写入基岩副本失败")?;
    let file = File::open(target).map_err(|_| "无法回读基岩副本")?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "基岩归档回读失败")?;
    if archive.len() != hashes.len() {
        return Err("基岩副本清单数量不同".into());
    }
    for (name, expected) in hashes {
        let entry = archive.by_name(name).map_err(|_| "基岩副本缺少成员")?;
        if hash_reader(entry, stop)? != *expected {
            return Err(format!("基岩副本回读不一致：{name}"));
        }
    }
    Ok(())
}
impl WorldExport {
    pub fn begin(editor: &Editor, request: ExportRequest, root: &Path) -> Result<Self> {
        if request.files == 0 || request.files > 65536 || request.bytes > 64 * 1024 * 1024 * 1024 {
            return Err("独立副本超过 65,536 个文件或 64 GiB".into());
        }
        let plan = Plan::from_editor(editor, &request)?;
        if plan.source.bedrock && request.bytes > 256 * MIB as u64 {
            return Err("基岩副本展开后超过 256 MiB".into());
        }
        for parent in root.ancestors() {
            if parent.join("level.dat").exists()
                || fs::symlink_metadata(parent).is_ok_and(|m| m.is_symlink())
            {
                return Err("拒绝将副本写入已有世界或链接目录".into());
            }
        }
        fs::create_dir_all(root).map_err(|_| "不能建立导出目录")?;
        let root = root.canonicalize().map_err(|_| "无法核验导出目录")?;
        let required = if plan.source.bedrock {
            if plan.by_chunk.is_empty() {
                request.bytes * 2 + 16 * MIB as u64
            } else {
                request.bytes * 5 + 96 * MIB as u64
            }
        } else {
            request.bytes + 16 * MIB as u64 + (plan.by_chunk.len() as u64) * MIB as u64
        };
        if fs2::available_space(&root).map_err(|_| "不能预检导出空间")? < required {
            return Err("独立副本可用空间不足".into());
        }
        let work = allocate(&root, ".owf-copy")?;
        let stage = Self {
            plan,
            root,
            work,
            files: request.files,
            bytes: request.bytes,
            names: BTreeSet::new(),
            hashes: BTreeMap::new(),
            input: None,
            prepared: false,
            started: false,
            total: request.bytes,
            regions: 0,
        };
        fs::create_dir(stage.folder()).map_err(|_| "不能建立副本暂存区")?;
        Ok(stage)
    }
    fn folder(&self) -> PathBuf {
        self.work.join("data")
    }
    pub fn append(&mut self, member: Member, data: &[u8]) -> Result<()> {
        if self.started
            || !safe(&member.path)
            || data.len() > 4 * MIB
            || member.size > 64 * 1024 * 1024 * 1024
            || data.is_empty() && member.size != 0
        {
            return Err("副本分段路径、长度或阶段无效".into());
        }
        if checksum(data) != member.checksum {
            return Err("副本分段摘要不一致".into());
        }
        if self.input.is_none() {
            if member.offset != 0
                || member.size > self.bytes
                || self.hashes.len() >= self.files
                || !self.names.insert(member.path.to_lowercase())
            {
                return Err("副本成员重复、乱序或超出清单".into());
            }
            let target = self.folder().join(&member.path);
            let parent = target.parent().ok_or("无效副本路径")?;
            fs::create_dir_all(parent).map_err(|_| "副本目录冲突")?;
            if !parent
                .canonicalize()
                .is_ok_and(|p| p.starts_with(self.folder()))
            {
                return Err("副本成员离开暂存区".into());
            }
            let file = File::create_new(target).map_err(|_| "副本文件冲突或目录不可写")?;
            self.input = Some(Input {
                file,
                path: member.path.clone(),
                size: member.size,
                offset: 0,
                sha: Sha256::new(),
            });
        }
        let input = self.input.as_mut().unwrap();
        if input.path != member.path
            || input.size != member.size
            || input.offset != member.offset
            || data.len() as u64 > input.size - input.offset
        {
            return Err("副本成员偏移、长度或名称不符".into());
        }
        input
            .file
            .write_all(data)
            .map_err(|_| "写入副本中断，请检查剩余空间")?;
        input.sha.update(data);
        input.offset += data.len() as u64;
        if input.size == input.offset {
            let input = self.input.take().unwrap();
            input.file.sync_all().map_err(|_| "副本成员落盘失败")?;
            self.bytes -= input.size;
            self.hashes.insert(input.path, input.sha.finalize().into());
        }
        Ok(())
    }
    pub fn prepare(&mut self, stop: &impl Fn() -> bool) -> Result<()> {
        if self.started
            || self.input.is_some()
            || self.files != self.hashes.len()
            || self.bytes != 0
            || !self.hashes.contains_key("level.dat")
        {
            return Err("世界副本清单未完成或重复发布".into());
        }
        let folder = self.folder();
        self.started = true;
        verify_files(&folder, &self.hashes, stop)?;
        let edited = if self.plan.source.bedrock {
            bedrock::patch(&self.plan, &folder, 256 * MIB as u64 - self.total, stop)?
        } else {
            java::patch(&self.plan, &folder, stop)?
        };
        self.regions = edited.len();
        for name in edited {
            let hash = self
                .hashes
                .get_mut(&name)
                .ok_or("补丁不能创建原世界中不存在的成员")?;
            *hash = hash_reader(
                File::open(folder.join(&name)).map_err(|_| "修改成员回读失败")?,
                stop,
            )?;
        }
        verify_files(&folder, &self.hashes, stop)?;
        if self.plan.source.bedrock {
            package(&folder, &self.work.join("copy.mcworld"), &self.hashes, stop)?;
        }
        check(stop)?;
        self.prepared = true;
        Ok(())
    }
    pub fn publish(self, editor: &Editor) -> Result<WorldCopy> {
        if !self.prepared
            || editor.pending.is_some()
            || editor.token != self.plan.token
            || editor.history.revision != self.plan.revision
        {
            return Err("核验期间工程发生变化，不发布副本".into());
        }
        let container = allocate(&self.root, "World")?;
        let (source, path) = if self.plan.source.bedrock {
            (
                self.work.join("copy.mcworld"),
                container.join("copy.mcworld"),
            )
        } else {
            (self.folder(), container.join("Java"))
        };
        if fs::rename(source, &path).is_err() {
            let _ = fs::remove_dir(container);
            return Err("发布世界副本失败".into());
        }
        Ok(WorldCopy {
            path: path.display().to_string(),
            files: self.files,
            bedrock: self.plan.source.bedrock,
            regions: self.regions,
            changed: self.plan.by_chunk.values().map(Vec::len).sum(),
        })
    }
}
fn checksum(data: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(64);
    for byte in Sha256::digest(data) {
        write!(&mut out, "{byte:02x}").unwrap();
    }
    out
}
