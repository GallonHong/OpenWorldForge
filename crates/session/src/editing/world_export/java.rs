//! Append changed Anvil records to a private copy. The old body, unknown
//! records, other header entries and timestamps remain byte-for-byte intact.
use super::{Change, Chunk, MIB, Plan, Result, check};
use crate::block_eligibility::{Material, evaluate};
use flate2::{
    Compression,
    bufread::{GzDecoder, ZlibDecoder},
    write::{GzEncoder, ZlibEncoder},
};
use owf_formats::{
    Volume,
    structure::{NbtRoot, NbtValue as N, read_be_root, write_be_root},
    world_index::{chunk_to_region, java_window},
};
use owf_world::block::BlockState;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::Path,
};

const SECTOR: usize = 4096;
const HEADER: usize = SECTOR * 2;
fn slot([cx, cz]: Chunk) -> usize {
    ((cx & 31) + 32 * (cz & 31)) as usize * 4
}
fn parse_header(file: &mut File) -> Result<([u8; HEADER], usize)> {
    let len = usize::try_from(file.metadata().map_err(|_| "不能读取区域大小")?.len())
        .map_err(|_| "区域太大")?;
    if len < HEADER || !len.is_multiple_of(SECTOR) || len / SECTOR > 0xffffff {
        return Err("Java 区域长度或扇区不完整".into());
    }
    let mut header = [0; HEADER];
    file.rewind()
        .and_then(|_| file.read_exact(&mut header))
        .map_err(|_| "Java 区域头截断")?;
    let mut used = vec![];
    for entry in header[..SECTOR].as_chunks::<4>().0 {
        let word = u32::from_be_bytes(*entry) as usize;
        if word == 0 {
            continue;
        }
        let from = word >> 8;
        let end = from + (word & 255);
        if from < 2 || end <= from || end > len / SECTOR {
            return Err("Java 区域扇区越界".into());
        }
        used.push((from, end));
    }
    used.sort_unstable();
    if used.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err("Java 区域扇区重叠".into());
    }
    Ok((header, len))
}
fn record(file: &mut File, header: &[u8], chunk: Chunk) -> Result<Vec<u8>> {
    let i = slot(chunk);
    let pos = u32::from_be_bytes(header[i..i + 4].try_into().unwrap()) as usize;
    if pos == 0 {
        return Err(format!("未生成的 Java 区块 {chunk:?} 不能导出修改"));
    }
    let mut bytes = vec![0; (pos & 255) * SECTOR];
    file.seek(SeekFrom::Start(((pos >> 8) * SECTOR) as u64))
        .and_then(|_| file.read_exact(&mut bytes))
        .map_err(|_| "区域记录截断")?;
    let size = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize + 4;
    if size < 6 || size > bytes.len() {
        return Err("Java 区块记录长度无效".into());
    }
    bytes.truncate(size);
    Ok(bytes)
}
fn decode(record: &[u8]) -> Result<NbtRoot> {
    let body = &record[5..];
    let mut reader: Box<dyn Read> = match record[4] {
        1 => Box::new(GzDecoder::new(body)),
        2 => Box::new(ZlibDecoder::new(body)),
        3 => Box::new(body),
        _ => return Err("不支持修改外部存储、LZ4 或未知压缩的 Java 区块".into()),
    };
    let mut bytes = vec![];
    reader
        .by_ref()
        .take((16 * MIB + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Java 区块解压失败")?;
    let root =
        read_be_root(&bytes, Default::default()).map_err(|_| "Java 区块 NBT 无法无损解析")?;
    if write_be_root(&root).map_err(|_| "Java 区块 NBT 无法重新编码")? != bytes {
        return Err("Java 区块含有不能原样保留的数据".into());
    }
    Ok(root)
}
fn encode(root: &NbtRoot, tag: u8) -> Result<Vec<u8>> {
    let bytes = write_be_root(root).map_err(|_| "Java 区块编码失败")?;
    let body = match tag {
        1 => {
            let mut w = GzEncoder::new(Vec::new(), Compression::default());
            w.write_all(&bytes).and_then(|_| w.finish())
        }
        2 => {
            let mut w = ZlibEncoder::new(Vec::new(), Compression::default());
            w.write_all(&bytes).and_then(|_| w.finish())
        }
        3 => Ok(bytes),
        _ => return Err("不支持原始区块压缩类型".into()),
    }
    .map_err(|_| "Java 区块压缩失败")?;
    if body.len() + 5 > 255 * SECTOR {
        return Err("目标区块需外部文件，不能写入普通区域记录".into());
    }
    let mut out = ((body.len() + 1) as u32).to_be_bytes().to_vec();
    out.push(tag);
    out.extend(body);
    Ok(out)
}
fn volume(chunk: Chunk, record: Vec<u8>, stop: &impl Fn() -> bool) -> Result<Volume> {
    let result = java_window(chunk, vec![(chunk, record)], stop)?;
    if result.tiles[4].status != "loaded" {
        return Err(format!("Java 区块 {chunk:?} 不能由原生读取器完整加载"));
    }
    Ok(result.volume)
}
fn bits(len: usize) -> usize {
    (len - 1)
        .checked_ilog2()
        .map_or(4, |b| (b as usize + 1).max(4))
}
fn palette_tag(state: &BlockState) -> N {
    let mut fields = vec![("Name".into(), N::String(state.id().into()))];
    if !state.properties().is_empty() {
        fields.push((
            "Properties".into(),
            N::Compound(
                state
                    .properties()
                    .iter()
                    .map(|(k, v)| (k.clone(), N::String(v.to_string())))
                    .collect(),
            ),
        ));
    }
    N::Compound(fields)
}
mod legacy;

fn allowed(state: &BlockState, version: i32) -> bool {
    if state.is_air() {
        return true;
    }
    let material = Material::from_state("java", state);
    if !evaluate(&material).export {
        return false;
    }
    version == 3465
        || (version <= 2730 && legacy::ordinary(state, version))
        || (state.properties().is_empty()
            && matches!(
                state.name(),
                "stone"
                    | "cobblestone"
                    | "dirt"
                    | "gold_block"
                    | "glass"
                    | "oak_planks"
                    | "bricks"
                    | "sandstone"
                    | "stone_bricks"
                    | "iron_block"
            ))
}
fn patch_states(bs: &mut N, changes: &[&Change], version: i32, nested: bool) -> Result<()> {
    let (palette_name, data_name) = if nested {
        ("Palette", "BlockStates")
    } else {
        ("palette", "data")
    };
    let dense = nested && version <= 2230;
    let old_words = match bs.field(data_name) {
        Some(N::LongArray(v)) => Some(v.clone()),
        None => None,
        _ => return Err("Java 方块索引类型无效".into()),
    };
    let Some(N::List {
        elem_type: 10,
        items: palette,
    }) = bs.field_mut(palette_name)
    else {
        return Err("Java 调色板缺失".into());
    };
    if !(1..=4096).contains(&palette.len()) {
        return Err("Java 调色板长度无效".into());
    }
    let width = bits(palette.len());
    let per = 64 / width;
    let mut values = [0usize; 4096];
    if let Some(words) = old_words {
        if words.len()
            != if dense {
                width * 64
            } else {
                4096usize.div_ceil(per)
            }
        {
            return Err(format!(
                "Java 数据版本 {version} 与实际索引布局不符，请保留工程并核对原存档"
            ));
        }
        for (i, v) in values.iter_mut().enumerate() {
            let (word, shift) = if dense {
                (i * width / 64, i * width % 64)
            } else {
                (i / per, i % per * width)
            };
            let mut value = (words[word] as u64) >> shift;
            if shift + width > 64 {
                value |= (words[word + 1] as u64) << (64 - shift);
            }
            *v = (value & ((1 << width) - 1)) as usize;
            if *v >= palette.len() {
                return Err("Java 方块索引越界".into());
            }
        }
    } else if palette.len() != 1 {
        return Err("Java 方块索引缺失".into());
    }
    for c in changes {
        if !allowed(&c.after, version) {
            return Err(format!(
                "格 {:?} 的目标 {} 缺少版本 {} 的安全导出依据",
                c.at, c.after, version
            ));
        }
        let (_, offset) = owf_world::grid::split(c.at);
        let tag = palette_tag(&c.after);
        let id = if let Some(pos) = palette.iter().position(|n| n == &tag) {
            pos
        } else {
            if palette.len() >= 4096 {
                return Err("Java 调色板不能继续扩展".into());
            }
            palette.push(tag);
            palette.len() - 1
        };
        values[usize::from(offset)] = id;
    }
    let width = bits(palette.len());
    let per = 64 / width;
    let mut words = vec![
        0i64;
        if dense {
            width * 64
        } else {
            4096usize.div_ceil(per)
        }
    ];
    for (i, v) in values.into_iter().enumerate() {
        let (word, shift) = if dense {
            (i * width / 64, i * width % 64)
        } else {
            (i / per, i % per * width)
        };
        words[word] |= (v as i64) << shift;
        if shift + width > 64 {
            words[word + 1] |= (v as i64) >> (64 - shift);
        }
    }
    let data = N::LongArray(words);
    if let Some(old) = bs.field_mut(data_name) {
        *old = data;
    } else if let N::Compound(fields) = bs {
        fields.push((data_name.into(), data));
    }
    Ok(())
}

fn update(root: &mut NbtRoot, changes: &[Change], source_version: i32) -> Result<()> {
    let version = match root.field("DataVersion") {
        Some(N::Int(v)) => *v,
        None if root.field("Level").is_some() => {
            return Err("旧版区块缺少独立 DataVersion，请保留工程并核对原始区块".into());
        }
        None => source_version,
        _ => return Err("Java 数据版本字段无效".into()),
    };
    if root.field("Level").is_some() {
        return legacy::update(root, changes, version, source_version);
    }
    if !(2860..=4189).contains(&version) || version != source_version {
        return Err(format!(
            "只允许与来源版本一致的现代 Java 主世界地形区块，当前 {version}"
        ));
    }
    if root
        .field("Status")
        .is_some_and(|v| !matches!(v,N::String(s) if s=="full"||s=="minecraft:full"))
    {
        return Err("旧版或尚未生成完毕的 Java 区块不能修改".into());
    }
    let mut by_y = BTreeMap::<i32, Vec<&Change>>::new();
    for c in changes {
        by_y.entry(c.at[1].div_euclid(16)).or_default().push(c);
    }
    let Some(N::List {
        elem_type: 10,
        items: sections,
    }) = root.field_mut("sections")
    else {
        return Err("仅支持含 sections 的 Java 存档".into());
    };
    for section in sections {
        let y = match section.field("Y") {
            Some(N::Byte(y)) => i32::from(*y),
            Some(N::Int(y)) => *y,
            _ => return Err("子区块 Y 无效".into()),
        };
        if let Some(rows) = by_y.remove(&y) {
            patch_states(
                section
                    .field_mut("block_states")
                    .ok_or("未读子区块不可生成")?,
                &rows,
                version,
                false,
            )?;
        }
        if let N::Compound(fields) = section {
            fields.retain(|(name, _)| !matches!(name.as_str(), "BlockLight" | "SkyLight"));
        }
    }
    if !by_y.is_empty() {
        return Err("修改涉及缺失的 Java 子区块".into());
    }
    // Modern Java re-primes absent standard maps and schedules lighting when
    // isLightOn is unset. Preserve extension keys rather than replacing the root.
    if let Some(h) = root.field_mut("Heightmaps") {
        invalidate_heightmaps(h)?;
    }
    root.entries.retain(|(name, _)| name != "isLightOn");
    Ok(())
}
fn invalidate_heightmaps(h: &mut N) -> Result<()> {
    let N::Compound(fields) = h else {
        return Err("未知高度图格式".into());
    };
    fields.retain(|(k, _)| {
        !matches!(
            k.as_str(),
            "WORLD_SURFACE"
                | "WORLD_SURFACE_WG"
                | "OCEAN_FLOOR"
                | "OCEAN_FLOOR_WG"
                | "MOTION_BLOCKING"
                | "MOTION_BLOCKING_NO_LEAVES"
        )
    });
    Ok(())
}
fn body_hash(file: &mut File, len: usize, stop: &impl Fn() -> bool) -> Result<[u8; 32]> {
    file.seek(SeekFrom::Start(HEADER as u64))
        .map_err(|_| "无法核对原始区域")?;
    let mut bounded = file.take((len - HEADER) as u64);
    let mut sha = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    while bounded.limit() > 0 {
        check(stop)?;
        let n = bounded.read(&mut buf).map_err(|_| "原始区域回读失败")?;
        if n == 0 {
            return Err("原始区域被截断".into());
        }
        sha.update(&buf[..n]);
    }
    Ok(sha.finalize().into())
}
fn region(plan: &Plan, path: &Path, chunks: &[Chunk], stop: &impl Fn() -> bool) -> Result<()> {
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| "源区域未包含在副本内")?;
    let (mut header, len) = parse_header(&mut file)?;
    let body = body_hash(&mut file, len, stop)?;
    let mut offset = len / SECTOR;
    for &chunk in chunks {
        check(stop)?;
        let original = record(&mut file, &header, chunk)?;
        if !plan.by_chunk.contains_key(&chunk) {
            let before = volume(chunk, original, stop)?;
            plan.originals.verify_baseline(&before, chunk, false)?;
            continue;
        }
        let mut root = decode(&original)?;
        let tag = original[4];
        let before = volume(chunk, original, stop)?;
        plan.originals.verify_baseline(&before, chunk, false)?;
        plan.verify_original(&before, chunk)?;
        update(&mut root, &plan.by_chunk[&chunk], plan.source.data_version)?;
        let next = encode(&root, tag)?;
        let count = next.len().div_ceil(SECTOR);
        let end = offset + count;
        if end > 0xffffff {
            return Err("Java 区域文件超出偏移上限".into());
        }
        let i = slot(chunk);
        header[i..i + 4].copy_from_slice(&(((offset << 8) | count) as u32).to_be_bytes());
        file.seek(SeekFrom::End(0))
            .and_then(|_| file.write_all(&next))
            .and_then(|_| file.set_len((end * SECTOR) as u64))
            .and_then(|_| file.seek(SeekFrom::Start(i as u64)))
            .and_then(|_| file.write_all(&header[i..i + 4]))
            .map_err(|_| "写入副本区域失败")?;
        let written = record(&mut file, &header, chunk)?;
        if written != next || decode(&written)? != root {
            return Err("Java 记录回读发现 NBT 变化".into());
        }
        let after = volume(chunk, written, stop)?;
        plan.verify_output(&before, &after, chunk)?;
        offset = end;
    }
    file.sync_all().map_err(|_| "Java 副本落盘失败")?;
    let (actual, actual_len) = parse_header(&mut file)?;
    if actual != header || actual_len != offset * SECTOR || body_hash(&mut file, len, stop)? != body
    {
        return Err("Java 副本中的未修改扇区与原件不一致".into());
    }
    Ok(())
}
pub(super) fn patch(plan: &Plan, folder: &Path, stop: &impl Fn() -> bool) -> Result<Vec<String>> {
    let modern = folder
        .join("dimensions/minecraft/overworld/region")
        .is_dir();
    let base = if modern {
        "dimensions/minecraft/overworld/region"
    } else {
        "region"
    };
    if folder.join("db").exists()
        || (!modern && !folder.join(base).is_dir())
        || (modern && folder.join("region").is_dir())
    {
        return Err("Java 主世界区域目录不唯一".into());
    }
    let mut regions = BTreeMap::<Chunk, Vec<Chunk>>::new();
    let mut columns = plan.originals.backup_columns();
    columns.extend(plan.by_chunk.keys().copied());
    for chunk in columns {
        regions
            .entry(chunk_to_region(chunk))
            .or_default()
            .push(chunk);
    }
    let mut edited = vec![];
    for ([x, z], chunks) in regions {
        let name = format!("{base}/r.{x}.{z}.mca");
        region(plan, &folder.join(&name), &chunks, stop)?;
        if chunks.iter().any(|p| plan.by_chunk.contains_key(p)) {
            edited.push(name);
        }
    }
    Ok(edited)
}
