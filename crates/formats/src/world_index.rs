//! Read-only Overworld windows. Callers supply immutable file snapshots, never
//! paths. No chunk (including an all-air chunk) is published after a partial read.
mod bedrock;
mod leveldb;
pub(crate) mod surface;
pub use bedrock::BedrockIndex;
pub use leveldb::world_export::{BedrockPatchSource, PrimaryLayer};
pub use surface::{SurfaceTile, SurfaceWindow};

use crate::{LIMIT, Result, Volume, chunk};
use flate2::bufread::{GzDecoder, ZlibDecoder};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
};

type Coord = [i32; 2];
const CANCELLED: &str = "已取消世界读取";
pub(crate) const NEEDS_GRID: &str = "数字 ID 区块须结合完整窗口解析邻接";
const UNSUPPORTED_CODEC: &str = "不支持该 Java 压缩格式或外部区块";
const UNSUPPORTED_SECTION: &str = "仅支持基岩持久化 SubChunk v8/v9";
const NO_SECTIONS: &str = "已发现版本记录，但未找到可读取的子区块";
const RUNTIME: &str = "不支持网络运行时 ID 调色板";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tile {
    pub at: Coord,
    pub status: &'static str,
    pub diagnostic: Option<&'static str>,
}

pub struct Window {
    pub volume: Volume,
    pub tiles: Vec<Tile>,
}

/// Euclidean division, including the blocks immediately west/north of zero.
pub fn block_to_chunk(at: Coord) -> Coord {
    at.map(|x| x.div_euclid(16))
}
pub fn chunk_to_region(at: Coord) -> Coord {
    at.map(|x| x.div_euclid(32))
}

fn check(cancelled: &impl Fn() -> bool) -> Result<()> {
    if cancelled() { Err(CANCELLED) } else { Ok(()) }
}

fn positions(center: Coord) -> Result<Vec<Coord>> {
    let mut out = Vec::with_capacity(9);
    for dz in -1..=1 {
        for dx in -1..=1 {
            let at = [center[0].checked_add(dx), center[1].checked_add(dz)];
            let [Some(x), Some(z)] = at else {
                return Err("区块窗口坐标溢出");
            };
            if x.checked_mul(16).is_none() || z.checked_mul(16).is_none() {
                return Err("区块窗口超出方块坐标范围");
            }
            out.push([x, z]);
        }
    }
    Ok(out)
}

fn window(
    center: Coord,
    source: &'static str,
    cancelled: &impl Fn() -> bool,
    mut load: impl FnMut(Coord, &mut Volume) -> Result<bool>,
) -> Result<Window> {
    let mut volume = Volume::new(source);
    let mut tiles = Vec::with_capacity(9);
    for at in positions(center)? {
        check(cancelled)?;
        // At most two bounded windows are resident. A malformed later section
        // cannot leak earlier blocks, counts or palette entries into the map.
        let mut next = volume.clone();
        let (status, diagnostic) = match load(at, &mut next) {
            Ok(true) => {
                volume = next;
                ("loaded", None)
            }
            Ok(false) => ("ungenerated", None),
            Err(CANCELLED) => return Err(CANCELLED),
            Err(NEEDS_GRID) => return Err(NEEDS_GRID),
            Err(
                reason @ (UNSUPPORTED_CODEC
                | UNSUPPORTED_SECTION
                | NO_SECTIONS
                | RUNTIME
                | crate::legacy_java::UNSUPPORTED
                | "仅支持含 sections 的现代 Java 地形区块"),
            ) => ("unsupported", Some(reason)),
            Err(reason) => ("corrupted", Some(reason)),
        };
        tiles.push(Tile {
            at,
            status,
            diagnostic,
        });
    }
    check(cancelled)?;
    Ok(Window { volume, tiles })
}

fn inflate_record(
    mut decoder: impl Read,
    remaining: &mut usize,
    cancelled: &impl Fn() -> bool,
) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut scratch = [0; 16384];
    loop {
        check(cancelled)?;
        let n = decoder
            .read(&mut scratch)
            .map_err(|_| "Java 区块解压失败")?;
        if n == 0 {
            break;
        }
        if bytes.len() + n > LIMIT || n > *remaining {
            return Err("Java 区块超过解压预算");
        }
        *remaining -= n;
        bytes.extend_from_slice(&scratch[..n]);
    }
    Ok(bytes)
}

/// Records contain the exact Anvil length prefix + compression tag + payload,
/// excluding sector padding. Missing slots are absent, broken slots use vec![].
pub fn java_window(
    center: Coord,
    records: Vec<(Coord, Vec<u8>)>,
    cancelled: impl Fn() -> bool,
) -> Result<Window> {
    java_window_impl(center, &records, cancelled, None)
}

/// None requests the original, neighbor-aware decoder for the entire window.
/// The caller retains the same immutable bytes for that fallback.
pub fn java_surface(
    center: Coord,
    records: &[(Coord, Vec<u8>)],
    cancelled: impl Fn() -> bool,
    marker: fn(&str) -> bool,
) -> Result<Option<SurfaceWindow>> {
    let mut projection = surface::Projection::new(marker);
    match java_window_impl(center, records, cancelled, Some(&mut projection)) {
        Ok(window) => Ok(Some(projection.finish(window))),
        Err(NEEDS_GRID) => Ok(None),
        Err(reason) => Err(reason),
    }
}

fn java_window_impl(
    center: Coord,
    records: &[(Coord, Vec<u8>)],
    cancelled: impl Fn() -> bool,
    mut projection: Option<&mut surface::Projection>,
) -> Result<Window> {
    check(&cancelled)?;
    if records.len() > 9 || records.iter().map(|(_, bytes)| bytes.len()).sum::<usize>() > LIMIT {
        return Err("Java 窗口超过 9 区块或 16 MiB");
    }
    let mut slots = BTreeMap::new();
    let allowed = positions(center)?;
    for (at, bytes) in records {
        if !allowed.contains(at) || slots.insert(*at, bytes).is_some() {
            return Err("Java 窗口区块重复或越界");
        }
    }
    let mut remaining = 32usize * 1024 * 1024;
    let mut neighbours = Vec::new();
    let mut result = window(center, "java", &cancelled, |at, world| {
        let columns = projection.as_deref_mut().map(surface::Projection::start);
        let Some(record) = slots.get(&at) else {
            return Ok(false);
        };
        if record.len() < 6
            || record.len() > 255 * 4096
            || u32::from_be_bytes(record[..4].try_into().unwrap()) as usize != record.len() - 4
        {
            return Err("Java 区块长度或扇区边界无效");
        }
        let mut input = &record[5..];
        let data = match record[4] {
            1 => inflate_record(GzDecoder::new(&mut input), &mut remaining, &cancelled)?,
            2 => inflate_record(ZlibDecoder::new(&mut input), &mut remaining, &cancelled)?,
            3 => {
                remaining = remaining
                    .checked_sub(input.len())
                    .ok_or("Java 窗口解压超过 32 MiB")?;
                std::mem::take(&mut input).to_vec()
            }
            _ => return Err(UNSUPPORTED_CODEC),
        };
        if !input.is_empty() {
            return Err("Java 压缩区块存在尾随数据");
        }
        let mut seen = BTreeSet::new();
        let pending = chunk(world, &data, &mut seen, columns)?;
        if !seen.contains(&at) {
            return Err("Java 区块 xPos/zPos 与区域索引不符");
        }
        if !world.known_pages.iter().any(|&[x, _, z]| [x, z] == at) {
            return Err("区块不含可识别的方块数据");
        }
        neighbours.extend(pending);
        Ok(true)
    })?;
    check(&cancelled)?;
    crate::legacy_java::resolve(&mut result.volume, neighbours)?;
    check(&cancelled)?;
    Ok(result)
}
