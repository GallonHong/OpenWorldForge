//! Dual `.mcstructure` wrapper codec (`Plain` and `ZlibCompressed`).
//!
//! Preserves original input bytes verbatim when unmodified, including compressed
//! inputs. After modification, re-encodes preserving wrapper type, root names,
//! compression tag, and all unknown/extra fields.

use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;

use crate::structure::{
    NbtRoot, NbtValue, SUPPORTED_FORMAT_VERSION, StructureError, StructureLimits, StructureWrapper,
    ZLIB_COMPRESSION_TAG, palette, read_le_root, view, write_le_root,
};

fn read_i32_field(root: &NbtRoot, name: &str) -> Result<i32, StructureError> {
    match root.field(name) {
        Some(NbtValue::Int(v)) => Ok(*v),
        Some(NbtValue::Byte(v)) => Ok(i32::from(*v)),
        Some(_) => Err(StructureError::InvalidStructure {
            path: name.to_owned(),
            message: String::from("expected integer tag"),
        }),
        None => Err(StructureError::InvalidStructure {
            path: name.to_owned(),
            message: String::from("missing required field"),
        }),
    }
}

fn inflate_zlib_bounded(compressed: &[u8], limit: usize) -> Result<Vec<u8>, StructureError> {
    let mut decoder = ZlibDecoder::new(compressed);
    let mut out = Vec::new();
    let mut limited = (&mut decoder).take((limit as u64).saturating_add(1));
    limited
        .read_to_end(&mut out)
        .map_err(|e| StructureError::CompressionError {
            message: format!("zlib decode failed: {e}"),
        })?;
    if out.len() > limit {
        return Err(StructureError::InputTooLarge {
            kind: "decompressed structure",
            limit,
            actual: out.len(),
        });
    }
    let consumed = decoder.total_in() as usize;
    if consumed < compressed.len() {
        return Err(StructureError::TrailingBytes {
            count: compressed.len() - consumed,
        });
    }
    Ok(out)
}

fn deflate_zlib(raw: &[u8]) -> Result<Vec<u8>, StructureError> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(raw)
        .map_err(|e| StructureError::CompressionError {
            message: format!("zlib encode failed: {e}"),
        })?;
    encoder
        .finish()
        .map_err(|e| StructureError::CompressionError {
            message: format!("zlib finish failed: {e}"),
        })
}

/// Owned, validated in-memory handle for a Bedrock `.mcstructure` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BedrockStructure {
    pub(crate) original_bytes: Vec<u8>,
    pub(crate) wrapper: StructureWrapper,
    pub(crate) outer_root: NbtRoot,
    pub(crate) inner_root_name: String,
    pub(crate) structure_entries: Vec<(String, NbtValue)>,
    pub(crate) view: view::StructureView,
    pub(crate) palette: Vec<palette::BedrockPaletteEntry>,
    pub(crate) dirty: bool,
}

impl BedrockStructure {
    /// Opens a `.mcstructure` buffer using explicit resource limits.
    pub fn from_bytes(input: &[u8], limits: StructureLimits) -> Result<Self, StructureError> {
        if input.is_empty() {
            return Err(StructureError::UnexpectedEof {
                offset: 0,
                needed: 1,
            });
        }
        if input.len() > limits.max_input_bytes {
            return Err(StructureError::InputTooLarge {
                kind: "input structure",
                limit: limits.max_input_bytes,
                actual: input.len(),
            });
        }

        let outer_root = read_le_root(input, limits)?;
        let format_version = read_i32_field(&outer_root, "format_version")?;
        if format_version != SUPPORTED_FORMAT_VERSION {
            return Err(StructureError::UnsupportedFormat {
                message: format!(
                    "expected format_version {SUPPORTED_FORMAT_VERSION}, got {format_version}"
                ),
            });
        }

        let structure_tag =
            outer_root
                .field("structure")
                .ok_or_else(|| StructureError::InvalidStructure {
                    path: String::from("structure"),
                    message: String::from("missing required structure tag"),
                })?;

        let (wrapper, inner_root_name, structure_entries) = match structure_tag {
            NbtValue::Compound(entries) => {
                (StructureWrapper::Plain, String::new(), entries.clone())
            }
            NbtValue::ByteArray(raw_i8) => {
                let compression = read_i32_field(&outer_root, "compression")?;
                if compression != ZLIB_COMPRESSION_TAG {
                    return Err(StructureError::UnsupportedFormat {
                        message: format!(
                            "expected compression tag {ZLIB_COMPRESSION_TAG}, got {compression}"
                        ),
                    });
                }
                let compressed: Vec<u8> = raw_i8.iter().map(|&b| b as u8).collect();
                let decompressed =
                    inflate_zlib_bounded(&compressed, limits.max_decompressed_bytes)?;
                let inner_root = read_le_root(&decompressed, limits)?;
                (
                    StructureWrapper::ZlibCompressed,
                    inner_root.name,
                    inner_root.entries,
                )
            }
            _ => {
                return Err(StructureError::InvalidStructure {
                    path: String::from("structure"),
                    message: String::from("expected Compound or ByteArray tag"),
                });
            }
        };

        let size_val =
            outer_root
                .field("size")
                .ok_or_else(|| StructureError::InvalidStructure {
                    path: String::from("size"),
                    message: String::from("missing required size field"),
                })?;
        let origin_val = outer_root.field("structure_world_origin");
        let parsed_view =
            view::parse_structure_view(size_val, origin_val, &structure_entries, limits)?;
        let parsed_palette = palette::extract_palette_entries(&structure_entries)?;

        Ok(Self {
            original_bytes: input.to_vec(),
            wrapper,
            outer_root,
            inner_root_name,
            structure_entries,
            view: parsed_view,
            palette: parsed_palette,
            dirty: false,
        })
    }

    /// Returns the detected outer wrapper format.
    pub const fn wrapper(&self) -> StructureWrapper {
        self.wrapper
    }

    /// Returns the outer NBT root name.
    pub fn root_name(&self) -> &str {
        &self.outer_root.name
    }

    /// Returns `true` if the structure has been modified since opening.
    pub const fn is_dirty(&self) -> bool {
        self.dirty
    }

    /// Serializes the structure to an independent `Vec<u8>`.
    ///
    /// When unmodified, returns the original bytes verbatim (including Zlib inputs).
    pub fn to_bytes(&self) -> Result<Vec<u8>, StructureError> {
        if !self.dirty {
            return Ok(self.original_bytes.clone());
        }
        self.encode_from_fields(&self.structure_entries)
    }

    /// Encodes a fresh byte buffer with replacement `structure_entries`,
    /// preserving outer root name, wrapper type, compression tag, and extra fields.
    pub(crate) fn encode_from_fields(
        &self,
        new_structure_entries: &[(String, NbtValue)],
    ) -> Result<Vec<u8>, StructureError> {
        let mut root = self.outer_root.clone();
        let new_structure_tag = match self.wrapper {
            StructureWrapper::Plain => NbtValue::Compound(new_structure_entries.to_vec()),
            StructureWrapper::ZlibCompressed => {
                let inner_root = NbtRoot {
                    name: self.inner_root_name.clone(),
                    entries: new_structure_entries.to_vec(),
                };
                let inner_bytes = write_le_root(&inner_root)?;
                let compressed = deflate_zlib(&inner_bytes)?;
                NbtValue::ByteArray(compressed.into_iter().map(|b| b as i8).collect())
            }
        };

        let slot = root
            .field_mut("structure")
            .ok_or_else(|| StructureError::InvalidStructure {
                path: String::from("structure"),
                message: String::from("missing structure slot during encode"),
            })?;
        *slot = new_structure_tag;
        write_le_root(&root)
    }

    /// Looks up a field in the decoded `structure` compound.
    pub fn structure_field(&self, key: &str) -> Option<&NbtValue> {
        self.structure_entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    /// Looks up a field in the outer root compound.
    pub fn root_field(&self, key: &str) -> Option<&NbtValue> {
        self.outer_root.field(key)
    }
}
