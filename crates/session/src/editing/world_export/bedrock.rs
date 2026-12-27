//! Only the last active log in a private snapshot may change. Never recover,
//! lock, recompact or even open a LevelDB writer against the selected source.
use super::super::materials::plain_bedrock;
use super::{Chunk, MIB, Plan, Result, check};
use crate::block_eligibility::{Material, bedrock_entry};
use owf_formats::{
    Volume,
    structure::BedrockPaletteEntry,
    world_index::{BedrockIndex, BedrockPatchSource, PrimaryLayer},
};
use owf_world::block::BlockState;
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};

type Files = BTreeMap<String, Vec<u8>>;
fn database(dir: &Path) -> Result<Files> {
    let mut files = Files::new();
    let mut bytes = 0;
    for item in fs::read_dir(dir).map_err(|_| "基岩副本缺少 db 目录")? {
        let item = item.map_err(|_| "读取基岩副本目录失败")?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| "无效的数据库成员名")?;
        if name != "CURRENT"
            && !name.starts_with("MANIFEST-")
            && !name.rsplit_once('.').is_some_and(|(n, ext)| {
                n.bytes().all(|c| c.is_ascii_digit()) && matches!(ext, "log" | "ldb" | "sst")
            })
        {
            continue;
        }
        let meta = fs::symlink_metadata(item.path()).map_err(|_| "无法读取数据库成员")?;
        bytes += meta.len();
        if !meta.is_file()
            || meta.len() > 32 * MIB as u64
            || bytes > 64 * MIB as u64
            || files.len() >= 4096
        {
            return Err(
                "基岩副本修改限 4096 个数据库文件、单文件 32 MiB、合计 64 MiB；请保留编辑工程"
                    .into(),
            );
        }
        files.insert(
            name,
            fs::read(item.path()).map_err(|_| "读取副本数据库成员失败")?,
        );
    }
    Ok(files)
}
fn read(index: &BedrockIndex, chunk: Chunk, stop: &impl Fn() -> bool) -> Result<Volume> {
    let window = index.window(chunk, stop)?;
    if window.tiles[4].status != "loaded" || window.tiles[4].diagnostic.is_some() {
        return Err(format!("不能完整核对基岩区块 {chunk:?}"));
    }
    Ok(window.volume)
}
fn entry(layer: &PrimaryLayer, state: &BlockState) -> Result<BedrockPaletteEntry> {
    let mut matches = layer
        .palette()
        .iter()
        .filter(|item| item.to_world_block_state().as_ref() == Some(state));
    if let Some(existing) = matches.next() {
        if matches.next().is_some() {
            return Err("同一基岩状态对应多条原始记录，不能唯一写出".into());
        }
        return Ok(existing.clone());
    }
    let Some(version) = layer
        .palette()
        .first()
        .and_then(|p| p.version())
        .filter(|&v| v > 0)
    else {
        return Err("基岩子区块缺少明确方块版本".into());
    };
    if layer
        .palette()
        .iter()
        .any(|item| item.version() != Some(version))
    {
        return Err("基岩子区块版本混合，不能推断新状态".into());
    }
    if plain_bedrock(state) {
        return BedrockPaletteEntry::new(state.id(), vec![], version)
            .map_err(|_| "基础状态编码失败".into());
    }
    bedrock_entry(&Material::from_state("bedrock", state))
        .filter(|p| p.version() == Some(version))
        .ok_or_else(|| format!("基岩状态 {state} 没有匹配此版本的完整原生记录"))
}
fn opaque(state: &BlockState) -> bool {
    matches!(
        state.name(),
        "stone"
            | "cobblestone"
            | "dirt"
            | "gold_block"
            | "iron_block"
            | "diamond_block"
            | "stonebrick"
            | "stone_bricks"
            | "brick_block"
            | "planks"
            | "oak_planks"
            | "deepslate"
            | "sandstone"
    )
}
pub(super) fn patch(plan: &Plan, folder: &Path, stop: &impl Fn() -> bool) -> Result<Vec<String>> {
    let dir = folder.join("db");
    if !dir.join("CURRENT").is_file() || folder.join("region").exists() {
        return Err("基岩目录与工程不符".into());
    }
    if plan.by_chunk.is_empty() {
        return Ok(vec![]);
    }
    let original = database(&dir)?;
    let before = BedrockIndex::open(original.clone(), stop)?;
    let pages = plan.pages.keys().copied().collect();
    let mut source = BedrockPatchSource::open(&original, &pages, stop)?;
    for (&chunk, changes) in &plan.by_chunk {
        check(stop)?;
        let volume = read(&before, chunk, stop)?;
        plan.verify_original(&volume, chunk)?;
        for c in changes {
            if source.has_height_data(chunk) && !(opaque(&c.before) && opaque(&c.after)) {
                return Err(format!(
                    "格 {:?} 可能改变基岩高度或遮光记录，当前只能保留工程",
                    c.at
                ));
            }
            let [x, y, z] = c.at;
            let layer = source.layer_mut(c.at.map(|n| n.div_euclid(16)))?;
            let target = entry(layer, &c.after)?;
            layer.replace(
                (((x & 15) << 8) + ((z & 15) << 4) + (y & 15)) as usize,
                target,
            )?;
        }
    }
    let (name, bytes) = source.finish(&original)?;
    let old = &original[&name];
    let mut file = OpenOptions::new()
        .append(true)
        .open(dir.join(&name))
        .map_err(|_| "不能打开副本活动日志")?;
    file.write_all(&bytes[old.len()..])
        .and_then(|_| file.sync_all())
        .map_err(|_| "基岩补丁写入失败")?;
    drop(file);
    let updated = database(&dir)?;
    if updated.get(&name) != Some(&bytes) || !bytes.starts_with(old) {
        return Err("基岩副本活动日志未保留原数据".into());
    }
    let after = BedrockIndex::open(updated, stop)?;
    if before.coordinates() != after.coordinates() || before.dimensions() != after.dimensions() {
        return Err("基岩区块或维度清单发生意外变化".into());
    }
    for &chunk in plan.by_chunk.keys() {
        check(stop)?;
        plan.verify_output(
            &read(&before, chunk, stop)?,
            &read(&after, chunk, stop)?,
            chunk,
        )?;
    }
    Ok(vec![format!("db/{name}")])
}
