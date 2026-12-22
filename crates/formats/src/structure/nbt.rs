//! Bounded, lossless, order-preserving little-endian NBT reader and writer.
//!
//! Preserves all 12 standard tag types, raw IEEE-754 bits for `Float`/`Double`,
//! element type IDs for empty lists, and exact insertion order inside compounds.

use std::collections::HashSet;

use crate::structure::{StructureError, StructureLimits};

/// A single owned NBT tag value preserving exact wire type and bit pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NbtValue {
    Byte(i8),
    Short(i16),
    Int(i32),
    Long(i64),
    /// Raw IEEE-754 `f32` bit pattern (`f32::to_bits`).
    Float(u32),
    /// Raw IEEE-754 `f64` bit pattern (`f64::to_bits`).
    Double(u64),
    ByteArray(Vec<i8>),
    String(String),
    List {
        elem_type: u8,
        items: Vec<NbtValue>,
    },
    /// Ordered list of unique key/value pairs inside a Compound tag.
    Compound(Vec<(String, NbtValue)>),
    IntArray(Vec<i32>),
    LongArray(Vec<i64>),
}

impl NbtValue {
    /// Returns the standard NBT wire tag ID (`1..=12`).
    pub const fn tag_id(&self) -> u8 {
        match self {
            Self::Byte(_) => 1,
            Self::Short(_) => 2,
            Self::Int(_) => 3,
            Self::Long(_) => 4,
            Self::Float(_) => 5,
            Self::Double(_) => 6,
            Self::ByteArray(_) => 7,
            Self::String(_) => 8,
            Self::List { .. } => 9,
            Self::Compound(_) => 10,
            Self::IntArray(_) => 11,
            Self::LongArray(_) => 12,
        }
    }

    /// Looks up a field inside a compound value without altering order.
    pub fn field(&self, key: &str) -> Option<&NbtValue> {
        match self {
            Self::Compound(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    /// Looks up a mutable field inside a compound value without altering order.
    pub fn field_mut(&mut self, key: &str) -> Option<&mut NbtValue> {
        match self {
            Self::Compound(entries) => entries.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

/// Owned named root NBT Compound tag.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NbtRoot {
    pub name: String,
    pub entries: Vec<(String, NbtValue)>,
}

impl NbtRoot {
    pub fn field(&self, key: &str) -> Option<&NbtValue> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    pub fn field_mut(&mut self, key: &str) -> Option<&mut NbtValue> {
        self.entries
            .iter_mut()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }
}

struct Reader<'a> {
    data: &'a [u8],
    offset: usize,
    little: bool,
    limits: StructureLimits,
    tags_read: usize,
    alloc_bytes: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], StructureError> {
        let Some((head, tail)) = self.data.split_at_checked(n) else {
            return Err(StructureError::UnexpectedEof {
                offset: self.offset,
                needed: n,
            });
        };
        self.data = tail;
        self.offset += n;
        Ok(head)
    }

    fn charge_alloc(&mut self, bytes: usize) -> Result<(), StructureError> {
        let next = self
            .alloc_bytes
            .checked_add(bytes)
            .ok_or(StructureError::NbtLimitExceeded {
                kind: "allocation",
                limit: self.limits.max_total_alloc_bytes,
                actual: (self.alloc_bytes as u128) + (bytes as u128),
            })?;
        if next > self.limits.max_total_alloc_bytes {
            return Err(StructureError::NbtLimitExceeded {
                kind: "allocation",
                limit: self.limits.max_total_alloc_bytes,
                actual: next as u128,
            });
        }
        self.alloc_bytes = next;
        Ok(())
    }

    fn charge_tag(&mut self) -> Result<(), StructureError> {
        self.tags_read += 1;
        if self.tags_read > self.limits.max_nbt_tags {
            return Err(StructureError::NbtLimitExceeded {
                kind: "tag count",
                limit: self.limits.max_nbt_tags,
                actual: self.tags_read as u128,
            });
        }
        Ok(())
    }

    fn read_u8(&mut self) -> Result<u8, StructureError> {
        Ok(self.take(1)?[0])
    }

    fn read_i16(&mut self) -> Result<i16, StructureError> {
        let raw = self.take(2)?.try_into().unwrap();
        Ok(if self.little {
            i16::from_le_bytes(raw)
        } else {
            i16::from_be_bytes(raw)
        })
    }

    fn read_i32(&mut self) -> Result<i32, StructureError> {
        let raw = self.take(4)?.try_into().unwrap();
        Ok(if self.little {
            i32::from_le_bytes(raw)
        } else {
            i32::from_be_bytes(raw)
        })
    }

    fn read_i64(&mut self) -> Result<i64, StructureError> {
        let raw = self.take(8)?.try_into().unwrap();
        Ok(if self.little {
            i64::from_le_bytes(raw)
        } else {
            i64::from_be_bytes(raw)
        })
    }

    fn read_u32(&mut self) -> Result<u32, StructureError> {
        let raw = self.take(4)?.try_into().unwrap();
        Ok(if self.little {
            u32::from_le_bytes(raw)
        } else {
            u32::from_be_bytes(raw)
        })
    }

    fn read_u64(&mut self) -> Result<u64, StructureError> {
        let raw = self.take(8)?.try_into().unwrap();
        Ok(if self.little {
            u64::from_le_bytes(raw)
        } else {
            u64::from_be_bytes(raw)
        })
    }

    fn read_len(&mut self, what: &str) -> Result<usize, StructureError> {
        let off = self.offset;
        let raw = self.read_i32()?;
        usize::try_from(raw).map_err(|_| StructureError::MalformedNbt {
            offset: off,
            message: format!("negative {what} length {raw}"),
        })
    }

    fn read_string(&mut self) -> Result<String, StructureError> {
        let len_off = self.offset;
        let raw = self.take(2)?.try_into().unwrap();
        let len = (if self.little {
            u16::from_le_bytes(raw)
        } else {
            u16::from_be_bytes(raw)
        }) as usize;
        if len > self.limits.max_string_bytes {
            return Err(StructureError::NbtLimitExceeded {
                kind: "string length",
                limit: self.limits.max_string_bytes,
                actual: len as u128,
            });
        }
        self.charge_alloc(len)?;
        let bytes = self.take(len)?;
        std::str::from_utf8(bytes)
            .map(ToOwned::to_owned)
            .map_err(|_| StructureError::MalformedNbt {
                offset: len_off,
                message: String::from("invalid UTF-8 string"),
            })
    }

    fn read_value(
        &mut self,
        tag_id: u8,
        depth: usize,
        path: &str,
    ) -> Result<NbtValue, StructureError> {
        if depth > self.limits.max_nbt_depth {
            return Err(StructureError::NbtLimitExceeded {
                kind: "nesting depth",
                limit: self.limits.max_nbt_depth,
                actual: depth as u128,
            });
        }
        self.charge_tag()?;

        match tag_id {
            1 => Ok(NbtValue::Byte(self.read_u8()? as i8)),
            2 => Ok(NbtValue::Short(self.read_i16()?)),
            3 => Ok(NbtValue::Int(self.read_i32()?)),
            4 => Ok(NbtValue::Long(self.read_i64()?)),
            5 => Ok(NbtValue::Float(self.read_u32()?)),
            6 => Ok(NbtValue::Double(self.read_u64()?)),
            7 => {
                let n = self.read_len("byte array")?;
                if n > self.data.len() {
                    return Err(StructureError::UnexpectedEof {
                        offset: self.offset,
                        needed: n,
                    });
                }
                self.charge_alloc(n)?;
                let raw = self.take(n)?;
                Ok(NbtValue::ByteArray(raw.iter().map(|&b| b as i8).collect()))
            }
            8 => Ok(NbtValue::String(self.read_string()?)),
            9 => {
                let elem_off = self.offset;
                let elem_type = self.read_u8()?;
                let count = self.read_len("list")?;
                if elem_type > 12 {
                    return Err(StructureError::UnknownTagId {
                        offset: elem_off,
                        tag_id: elem_type,
                    });
                }
                if elem_type == 0 && count > 0 {
                    return Err(StructureError::MalformedNbt {
                        offset: elem_off,
                        message: format!("non-empty TAG_End list (len {count})"),
                    });
                }
                if count > self.data.len() {
                    return Err(StructureError::UnexpectedEof {
                        offset: self.offset,
                        needed: count,
                    });
                }
                if count > self.limits.max_nbt_tags {
                    return Err(StructureError::NbtLimitExceeded {
                        kind: "tag count",
                        limit: self.limits.max_nbt_tags,
                        actual: count as u128,
                    });
                }
                let list_bytes = count.checked_mul(std::mem::size_of::<NbtValue>()).ok_or(
                    StructureError::NbtLimitExceeded {
                        kind: "allocation",
                        limit: self.limits.max_total_alloc_bytes,
                        actual: (count as u128) * (std::mem::size_of::<NbtValue>() as u128),
                    },
                )?;
                self.charge_alloc(list_bytes)?;
                let mut items = Vec::with_capacity(count);
                for idx in 0..count {
                    let child_path = format!("{path}[{idx}]");
                    items.push(self.read_value(elem_type, depth + 1, &child_path)?);
                }
                Ok(NbtValue::List { elem_type, items })
            }
            10 => {
                let mut entries = Vec::new();
                let mut seen = HashSet::new();
                loop {
                    let tag_off = self.offset;
                    let child_type = self.read_u8()?;
                    if child_type == 0 {
                        break;
                    }
                    if child_type > 12 {
                        return Err(StructureError::UnknownTagId {
                            offset: tag_off,
                            tag_id: child_type,
                        });
                    }
                    let key = self.read_string()?;
                    if !seen.insert(key.clone()) {
                        return Err(StructureError::DuplicateCompoundKey {
                            path: path.to_owned(),
                            key,
                        });
                    }
                    let child_path = if path.is_empty() {
                        key.clone()
                    } else {
                        format!("{path}.{key}")
                    };
                    let val = self.read_value(child_type, depth + 1, &child_path)?;
                    self.charge_alloc(std::mem::size_of::<(String, NbtValue)>())?;
                    entries.push((key, val));
                }
                Ok(NbtValue::Compound(entries))
            }
            11 => {
                let n = self.read_len("int array")?;
                let bytes = n.checked_mul(4).ok_or(StructureError::NbtLimitExceeded {
                    kind: "allocation",
                    limit: self.limits.max_total_alloc_bytes,
                    actual: (n as u128) * 4,
                })?;
                if bytes > self.data.len() {
                    return Err(StructureError::UnexpectedEof {
                        offset: self.offset,
                        needed: bytes,
                    });
                }
                self.charge_alloc(bytes)?;
                let raw = self.take(bytes)?;
                let arr = raw
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|c| {
                        if self.little {
                            i32::from_le_bytes(*c)
                        } else {
                            i32::from_be_bytes(*c)
                        }
                    })
                    .collect();
                Ok(NbtValue::IntArray(arr))
            }
            12 => {
                let n = self.read_len("long array")?;
                let bytes = n.checked_mul(8).ok_or(StructureError::NbtLimitExceeded {
                    kind: "allocation",
                    limit: self.limits.max_total_alloc_bytes,
                    actual: (n as u128) * 8,
                })?;
                if bytes > self.data.len() {
                    return Err(StructureError::UnexpectedEof {
                        offset: self.offset,
                        needed: bytes,
                    });
                }
                self.charge_alloc(bytes)?;
                let raw = self.take(bytes)?;
                let arr = raw
                    .as_chunks::<8>()
                    .0
                    .iter()
                    .map(|c| {
                        if self.little {
                            i64::from_le_bytes(*c)
                        } else {
                            i64::from_be_bytes(*c)
                        }
                    })
                    .collect();
                Ok(NbtValue::LongArray(arr))
            }
            other => Err(StructureError::UnknownTagId {
                offset: self.offset.saturating_sub(1),
                tag_id: other,
            }),
        }
    }
}

fn read_root_endian(
    bytes: &[u8],
    limits: StructureLimits,
    little: bool,
) -> Result<NbtRoot, StructureError> {
    let mut reader = Reader {
        data: bytes,
        offset: 0,
        little,
        limits,
        tags_read: 0,
        alloc_bytes: 0,
    };
    let root_tag = reader.read_u8()?;
    if root_tag != 10 {
        return Err(StructureError::MalformedNbt {
            offset: 0,
            message: format!("expected root TAG_Compound (10), got {root_tag}"),
        });
    }
    let name = reader.read_string()?;
    let value = reader.read_value(10, 0, "")?;
    if !reader.data.is_empty() {
        return Err(StructureError::TrailingBytes {
            count: reader.data.len(),
        });
    }
    let NbtValue::Compound(entries) = value else {
        unreachable!("root tag 10 always decodes to Compound");
    };
    Ok(NbtRoot { name, entries })
}

/// Reads a single bounded, little-endian named root compound tag.
pub fn read_le_root(bytes: &[u8], limits: StructureLimits) -> Result<NbtRoot, StructureError> {
    read_root_endian(bytes, limits, true)
}

/// Reads a single bounded, big-endian named root compound tag (Java NBT).
pub fn read_be_root(bytes: &[u8], limits: StructureLimits) -> Result<NbtRoot, StructureError> {
    read_root_endian(bytes, limits, false)
}

fn write_string(out: &mut Vec<u8>, s: &str, little: bool) -> Result<(), StructureError> {
    let len = u16::try_from(s.len()).map_err(|_| StructureError::MalformedNbt {
        offset: out.len(),
        message: format!("string length {} exceeds u16::MAX", s.len()),
    })?;
    out.extend_from_slice(&if little {
        len.to_le_bytes()
    } else {
        len.to_be_bytes()
    });
    out.extend_from_slice(s.as_bytes());
    Ok(())
}

fn write_len(out: &mut Vec<u8>, len: usize, little: bool) -> Result<(), StructureError> {
    let raw = i32::try_from(len).map_err(|_| StructureError::MalformedNbt {
        offset: out.len(),
        message: format!("array/list length {len} exceeds i32::MAX"),
    })?;
    out.extend_from_slice(&if little {
        raw.to_le_bytes()
    } else {
        raw.to_be_bytes()
    });
    Ok(())
}

fn write_payload(out: &mut Vec<u8>, value: &NbtValue, little: bool) -> Result<(), StructureError> {
    match value {
        NbtValue::Byte(v) => out.push(*v as u8),
        NbtValue::Short(v) => out.extend_from_slice(&if little {
            v.to_le_bytes()
        } else {
            v.to_be_bytes()
        }),
        NbtValue::Int(v) => out.extend_from_slice(&if little {
            v.to_le_bytes()
        } else {
            v.to_be_bytes()
        }),
        NbtValue::Long(v) => out.extend_from_slice(&if little {
            v.to_le_bytes()
        } else {
            v.to_be_bytes()
        }),
        NbtValue::Float(bits) => out.extend_from_slice(&if little {
            bits.to_le_bytes()
        } else {
            bits.to_be_bytes()
        }),
        NbtValue::Double(bits) => out.extend_from_slice(&if little {
            bits.to_le_bytes()
        } else {
            bits.to_be_bytes()
        }),
        NbtValue::ByteArray(arr) => {
            write_len(out, arr.len(), little)?;
            for &b in arr {
                out.push(b as u8);
            }
        }
        NbtValue::String(s) => write_string(out, s, little)?,
        NbtValue::List { elem_type, items } => {
            out.push(*elem_type);
            write_len(out, items.len(), little)?;
            for item in items {
                if item.tag_id() != *elem_type {
                    return Err(StructureError::MalformedNbt {
                        offset: out.len(),
                        message: format!(
                            "list element tag {} does not match declared element type {}",
                            item.tag_id(),
                            elem_type
                        ),
                    });
                }
                write_payload(out, item, little)?;
            }
        }
        NbtValue::Compound(entries) => write_compound_entries(out, entries, little)?,
        NbtValue::IntArray(arr) => {
            write_len(out, arr.len(), little)?;
            for &v in arr {
                out.extend_from_slice(&if little {
                    v.to_le_bytes()
                } else {
                    v.to_be_bytes()
                });
            }
        }
        NbtValue::LongArray(arr) => {
            write_len(out, arr.len(), little)?;
            for &v in arr {
                out.extend_from_slice(&if little {
                    v.to_le_bytes()
                } else {
                    v.to_be_bytes()
                });
            }
        }
    }
    Ok(())
}

fn write_compound_entries(
    out: &mut Vec<u8>,
    entries: &[(String, NbtValue)],
    little: bool,
) -> Result<(), StructureError> {
    let mut seen = HashSet::with_capacity(entries.len());
    for (k, v) in entries {
        if !seen.insert(k.as_str()) {
            return Err(StructureError::DuplicateCompoundKey {
                path: String::new(),
                key: k.clone(),
            });
        }
        out.push(v.tag_id());
        write_string(out, k, little)?;
        write_payload(out, v, little)?;
    }
    out.push(0);
    Ok(())
}

/// Serializes an [`NbtRoot`] back to lossless little-endian NBT bytes.
pub fn write_le_root(root: &NbtRoot) -> Result<Vec<u8>, StructureError> {
    let mut out = Vec::new();
    out.push(10);
    write_string(&mut out, &root.name, true)?;
    write_compound_entries(&mut out, &root.entries, true)?;
    Ok(out)
}

/// Serializes an [`NbtRoot`] back to lossless big-endian NBT bytes (Java NBT).
pub fn write_be_root(root: &NbtRoot) -> Result<Vec<u8>, StructureError> {
    let mut out = Vec::new();
    out.push(10);
    write_string(&mut out, &root.name, false)?;
    write_compound_entries(&mut out, &root.entries, false)?;
    Ok(out)
}
