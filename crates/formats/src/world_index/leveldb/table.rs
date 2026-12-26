use super::{Arc, Block, Builder, Location, MIB, Result, check, checksum, length, take, uint};
use flate2::bufread::{DeflateDecoder, ZlibDecoder};
use std::io::Read;

const MAGIC: u64 = 0xdb47_7524_8b80_fb57;
const MAX_BLOCK: usize = 4 * MIB;

pub(super) fn expand(mut input: &[u8], codec: u8) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let max = (MAX_BLOCK + 1) as u64;
    match codec {
        0 => return Ok(input.to_vec()),
        2 => ZlibDecoder::new(&mut input).take(max).read_to_end(&mut out),
        4 => DeflateDecoder::new(&mut input)
            .take(max)
            .read_to_end(&mut out),
        _ => return Err("不支持的 LevelDB 压缩类型，仅支持 0、2、4"),
    }
    .map_err(|_| "LevelDB 数据块解压失败")?;
    if out.len() > MAX_BLOCK || !input.is_empty() {
        return Err("LevelDB 解压块过大或尾部异常");
    }
    Ok(out)
}

fn handle(input: &mut &[u8]) -> Result<(usize, usize)> {
    Ok((length(input)?, length(input)?))
}

fn block(file: &[u8], (offset, size): (usize, usize)) -> Result<(&[u8], u8)> {
    if size > MAX_BLOCK {
        return Err("LevelDB 数据块超过 4 MiB");
    }
    let record = file
        .get(offset..)
        .and_then(|b| b.get(..size + 5))
        .ok_or("SSTable 块偏移越界")?;
    let (payload, mut crc) = record.split_at(size + 1);
    checksum(payload, uint(&mut crc)?)?;
    Ok((&record[..size], record[size]))
}

fn entries(block: &[u8], mut emit: impl FnMut(&[u8], &[u8], usize) -> Result<()>) -> Result<()> {
    let end = block.len().checked_sub(4).ok_or("LevelDB 数据块截断")?;
    let count = uint(&mut &block[end..])? as usize;
    if count == 0 || count > end / 4 {
        return Err("LevelDB restart 表越界");
    }
    let (mut data, mut starts) = block[..end].split_at(end - count * 4);
    let total = data.len();
    let mut restart = uint(&mut starts)? as usize;
    if restart != 0 {
        return Err("LevelDB 首个 restart 偏移非零");
    }
    let mut key = Vec::new();
    while !data.is_empty() {
        let offset = total - data.len();
        let shared = length(&mut data)?;
        let suffix = length(&mut data)?;
        let size = length(&mut data)?;
        if shared > key.len() || suffix > 65536 - shared {
            return Err("LevelDB 键共享前缀或长度无效");
        }
        if offset > restart || (offset == restart && shared != 0) {
            return Err("LevelDB restart 未指向完整键");
        }
        if offset == restart {
            restart = if starts.is_empty() {
                total
            } else {
                uint(&mut starts)? as usize
            };
            if restart <= offset || restart > total {
                return Err("LevelDB restart 顺序或范围无效");
            }
        }
        key.truncate(shared);
        key.extend_from_slice(take(&mut data, suffix)?);
        let start = total - data.len();
        emit(&key, take(&mut data, size)?, start)?;
    }
    if !starts.is_empty() || restart != total {
        return Err("LevelDB restart 表不完整");
    }
    Ok(())
}

pub(super) fn scan(
    bytes: &[u8],
    file_offset: u64,
    builder: &mut Builder,
    cancelled: &impl Fn() -> bool,
) -> Result<()> {
    let (file, footer) = bytes
        .split_at_checked(bytes.len().checked_sub(48).ok_or("SSTable 文件截断")?)
        .unwrap();
    if u64::from_le_bytes(footer[40..].try_into().unwrap()) != MAGIC {
        return Err("SSTable 魔数无效");
    }
    let mut header = &footer[..40];
    let meta = handle(&mut header)?;
    let index = handle(&mut header)?;
    block(file, meta)?;
    let (raw, codec) = block(file, index)?;
    let lookup = expand(raw, codec)?;
    let mut end = 0;
    entries(&lookup, |_, mut value, _| {
        check(cancelled)?;
        let (offset, size) = handle(&mut value)?;
        // Some Bedrock writers pad the two varints to a 20-byte BlockHandle.
        if value.iter().any(|&b| b != 0) || offset < end {
            return Err("SSTable 数据块重复或顺序异常");
        }
        let (raw, codec) = block(file, (offset, size))?;
        end = offset + size + 5;
        if end > meta.0 || end > index.0 {
            return Err("SSTable 数据块与元数据重叠");
        }
        let decoded = expand(raw, codec)?;
        builder.expanded += decoded.len();
        if builder.expanded > 512 * MIB {
            return Err("LevelDB 索引扫描超过 512 MiB 解压预算");
        }
        let mut saved: Option<Arc<Block>> = None;
        let storage = builder.storage.clone();
        entries(&decoded, |key, value, start| {
            if builder.records.is_multiple_of(256) {
                check(cancelled)?
            }
            let split = key.len().checked_sub(8).ok_or("LevelDB 内部键缺少序号")?;
            let trailer = u64::from_le_bytes(key[split..].try_into().unwrap());
            builder.add(&key[..split], trailer >> 8, trailer as u8, value, || {
                Ok(Location {
                    block: saved
                        .get_or_insert_with(|| {
                            Arc::new(match &storage {
                                Some(file) => Block::Disk(
                                    file.clone(),
                                    file_offset + offset as u64,
                                    raw.len(),
                                ),
                                None => Block::Memory(raw.into()),
                            })
                        })
                        .clone(),
                    // expand() bounds every decoded block to 4 MiB.
                    range: start as u32..(start + value.len()) as u32,
                    codec,
                })
            })
        })
    })
}
