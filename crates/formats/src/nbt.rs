//! Bounded NBT reader for the two preview adapters. Large arrays borrow the input.
use super::Result;
use std::collections::BTreeMap;

pub enum Tag<'a> {
    Byte(i8),
    Int(i32),
    Text(&'a [u8]),
    Map(BTreeMap<&'a str, Tag<'a>>),
    List(Vec<Tag<'a>>),
    Ints(&'a [u8]),
    Longs(&'a [u8]),
    Bytes(&'a [u8]),
    Other,
}

impl<'a> Tag<'a> {
    pub fn map(&self) -> Result<&BTreeMap<&'a str, Tag<'a>>> {
        match self {
            Self::Map(m) => Ok(m),
            _ => Err("缺少 NBT 复合标签"),
        }
    }
    pub fn field(&self, name: &str) -> Result<&Self> {
        self.map()?.get(name).ok_or("缺少必要的区块或结构字段")
    }
    pub fn number(&self) -> Result<i32> {
        match self {
            Self::Byte(b) => Ok(i32::from(*b)),
            Self::Int(i) => Ok(*i),
            _ => Err("预期整数标签"),
        }
    }
    pub fn text(&self) -> Result<&str> {
        match self {
            Self::Text(b) => std::str::from_utf8(b).map_err(|_| "方块名称编码错误"),
            _ => Err("预期字符串标签"),
        }
    }
    pub fn list(&self) -> Result<&[Self]> {
        match self {
            Self::List(l) => Ok(l),
            _ => Err("预期列表标签"),
        }
    }
    pub fn ints(&self) -> Result<impl ExactSizeIterator<Item = i32> + '_> {
        match self {
            Self::Ints(data) => Ok(data
                .as_chunks::<4>()
                .0
                .iter()
                .map(|chunk| i32::from_le_bytes(*chunk))),
            _ => Err("预期基岩版整数列表"),
        }
    }
}

struct Reader<'a> {
    data: &'a [u8],
    little: bool,
    remaining: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (slice, rest) = self.data.split_at_checked(n).ok_or("NBT 数据不完整")?;
        self.data = rest;
        Ok(slice)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn int(&mut self) -> Result<i32> {
        let b = self.take(4)?.try_into().unwrap();
        Ok(if self.little {
            i32::from_le_bytes(b)
        } else {
            i32::from_be_bytes(b)
        })
    }
    fn string(&mut self) -> Result<&'a [u8]> {
        let b = self.take(2)?.try_into().unwrap();
        let len = if self.little {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        };
        self.take(len.into())
    }
    fn len(&mut self) -> Result<usize> {
        usize::try_from(self.int()?).map_err(|_| "NBT 长度为负")
    }
    fn array(&mut self, count: usize, stride: usize) -> Result<&'a [u8]> {
        self.take(count.checked_mul(stride).ok_or("NBT 数组过长")?)
    }
    fn read(&mut self, kind: u8, depth: usize) -> Result<Tag<'a>> {
        if depth > 40 || self.remaining == 0 {
            return Err("NBT 嵌套过深或标签过多");
        }
        self.remaining -= 1;
        Ok(match kind {
            1 => Tag::Byte(self.byte()? as i8),
            2 => {
                self.take(2)?;
                Tag::Other
            }
            3 => Tag::Int(self.int()?),
            4 | 6 => {
                self.take(8)?;
                Tag::Other
            }
            5 => {
                self.take(4)?;
                Tag::Other
            }
            7 => {
                let n = self.len()?;
                Tag::Bytes(self.take(n)?)
            }
            8 => Tag::Text(self.string()?),
            9 => {
                let elem = self.byte()?;
                let n = self.len()?;
                if elem == 3 && self.little {
                    Tag::Ints(self.array(n, 4)?)
                } else {
                    if n > self.remaining || n > self.data.len() {
                        return Err("NBT 列表过长");
                    }
                    let mut tags = Vec::new();
                    for _ in 0..n {
                        tags.push(self.read(elem, depth + 1)?);
                    }
                    Tag::List(tags)
                }
            }
            10 => {
                let mut values = BTreeMap::new();
                loop {
                    let t = self.byte()?;
                    if t == 0 {
                        break;
                    }
                    let key =
                        std::str::from_utf8(self.string()?).map_err(|_| "NBT 键名编码错误")?;
                    if values.insert(key, self.read(t, depth + 1)?).is_some() {
                        return Err("NBT 出现重复字段");
                    }
                }
                Tag::Map(values)
            }
            11 => {
                let n = self.len()?;
                Tag::Ints(self.array(n, 4)?)
            }
            12 => {
                let n = self.len()?;
                Tag::Longs(self.array(n, 8)?)
            }
            _ => return Err("不支持的 NBT 标签"),
        })
    }
}

pub(super) fn root_prefix<'a>(data: &mut &'a [u8], little: bool) -> Result<Tag<'a>> {
    let mut reader = Reader {
        data,
        little,
        remaining: 250_000,
    };
    if reader.byte()? != 10 {
        return Err("不是可识别的 Minecraft NBT 文件");
    }
    reader.string()?;
    let result = reader.read(10, 0)?;
    *data = reader.data;
    Ok(result)
}

pub fn root(mut data: &[u8], little: bool) -> Result<Tag<'_>> {
    let result = root_prefix(&mut data, little)?;
    if !data.is_empty() {
        return Err("NBT 结尾存在多余数据");
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_lengths_and_depth_are_bounded() {
        for bytes in [
            vec![10, 0, 0, 7, 0, 0, 255, 255, 255, 255],
            vec![10, 0, 0, 9, 0, 0, 10, 127, 255, 255, 255],
            vec![10, 0, 0, 1, 0, 0, 1, 1, 0, 0, 2, 0],
            [10, 0, 0].repeat(50),
        ] {
            for little in [true, false] {
                assert!(root(&bytes, little).is_err());
            }
        }
    }
}
