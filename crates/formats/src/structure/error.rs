//! Limits, structured errors, warnings, and wrapper types for Bedrock `.mcstructure`.

use std::error::Error;
use std::fmt;

/// Resource limits enforced before allocating while reading, patching, or re-reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StructureLimits {
    /// Maximum allowed compressed or uncompressed input byte length.
    pub max_input_bytes: usize,
    /// Maximum allowed decompressed inner structure NBT byte length.
    pub max_decompressed_bytes: usize,
    /// Maximum allowed NBT compound/list nesting depth.
    pub max_nbt_depth: usize,
    /// Maximum allowed total NBT tags parsed from one root.
    pub max_nbt_tags: usize,
    /// Maximum allowed UTF-8 byte length of a single NBT string or key.
    pub max_string_bytes: usize,
    /// Maximum cumulative heap allocation budget tracked during NBT parsing.
    pub max_total_alloc_bytes: usize,
    /// Maximum structure voxel volume (`size_x * size_y * size_z`).
    pub max_volume: usize,
    /// Maximum side length along any axis.
    pub max_side: i32,
    /// Maximum number of entries in `block_palette`.
    pub max_palette_len: usize,
    /// Maximum number of patch operations accepted in one batch.
    pub max_patch_ops: usize,
}

impl Default for StructureLimits {
    fn default() -> Self {
        Self {
            max_input_bytes: 16 * 1024 * 1024,
            max_decompressed_bytes: 16 * 1024 * 1024,
            max_nbt_depth: 64,
            max_nbt_tags: 2_500_000,
            max_string_bytes: 65_536,
            max_total_alloc_bytes: 128 * 1024 * 1024,
            max_volume: 1_048_576,
            max_side: 512,
            max_palette_len: 16_384,
            max_patch_ops: 65_536,
        }
    }
}

/// Outer storage wrapper detected when opening a `.mcstructure` byte buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StructureWrapper {
    /// `structure` is an ordinary inline NBT Compound tag.
    Plain,
    /// `compression == 1` and `structure` is a ByteArray holding Zlib-compressed LE NBT.
    ZlibCompressed,
}

/// Non-fatal traceable warning emitted during structure inspection or patching.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StructureWarning {
    pub at: Option<[i32; 3]>,
    pub message: String,
}

impl StructureWarning {
    pub fn new(at: Option<[i32; 3]>, message: impl Into<String>) -> Self {
        Self {
            at,
            message: message.into(),
        }
    }
}

/// Structured, locatable error returned by the Bedrock structure codec and patcher.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StructureError {
    /// Input or decompressed buffer exceeded configured byte limit.
    InputTooLarge {
        kind: &'static str,
        limit: usize,
        actual: usize,
    },
    /// Input ended unexpectedly at the given offset.
    UnexpectedEof { offset: usize, needed: usize },
    /// Trailing unread bytes remained after the root compound or compressed stream.
    TrailingBytes { count: usize },
    /// Malformed or unsupported NBT data.
    MalformedNbt { offset: usize, message: String },
    /// Unknown NBT tag type ID.
    UnknownTagId { offset: usize, tag_id: u8 },
    /// Duplicate key inside an NBT compound.
    DuplicateCompoundKey { path: String, key: String },
    /// Resource budget exceeded while parsing NBT.
    NbtLimitExceeded {
        kind: &'static str,
        limit: usize,
        actual: u128,
    },
    /// Zlib compression or decompression error.
    CompressionError { message: String },
    /// Unsupported structure format version or compression tag.
    UnsupportedFormat { message: String },
    /// Missing required structure field or unexpected tag type.
    InvalidStructure { path: String, message: String },
    /// Coordinate or size arithmetic overflowed `i32` / `usize`.
    CoordinateOverflow {
        operation: &'static str,
        at: [i32; 3],
    },
    /// World coordinate lies outside the structure bounds.
    OutOfBounds {
        at: [i32; 3],
        min: [i32; 3],
        max: [i32; 3],
    },
    /// Requested layer does not exist in this structure.
    LayerNotPresent { layer: &'static str },
    /// Palette index referenced by `block_indices` or patch is out of range.
    InvalidPaletteIndex {
        index: i32,
        palette_len: usize,
        at: Option<[i32; 3]>,
    },
    /// A generic `BlockState` cannot be uniquely mapped to a Bedrock palette record.
    UnrepresentableState { at: [i32; 3], state: String },
    /// Multiple Bedrock palette entries match the same `BlockState` (version/type/duplicate).
    AmbiguousPaletteMatch {
        at: [i32; 3],
        state: String,
        candidates: Vec<usize>,
    },
    /// Duplicate patch entries targeted the same `(at, layer)` with conflicting states.
    ConflictingPatch { at: [i32; 3], layer: &'static str },
    /// Existing cell state did not match `expected_old`.
    ExpectationMismatch {
        at: [i32; 3],
        layer: &'static str,
        message: String,
    },
    /// Blocked by default protection policy (block entity, secondary layer, or unknown metadata).
    ProtectedCell {
        at: Option<[i32; 3]>,
        reason: &'static str,
        message: String,
    },
    /// Patch operation count exceeded `max_ops`.
    PatchLimitExceeded { limit: usize, actual: usize },
    /// Caller cancelled preflight/apply operation.
    Cancelled { processed: usize },
    /// Roundtrip verification failed.
    VerificationFailed { message: String },
}

impl fmt::Display for StructureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InputTooLarge {
                kind,
                limit,
                actual,
            } => write!(f, "{kind} exceeds limit ({actual} > {limit} bytes)"),
            Self::UnexpectedEof { offset, needed } => {
                write!(
                    f,
                    "unexpected EOF at offset {offset} (needed {needed} bytes)"
                )
            }
            Self::TrailingBytes { count } => {
                write!(f, "unexpected trailing data: {count} extra bytes")
            }
            Self::MalformedNbt { offset, message } => {
                write!(f, "malformed NBT at offset {offset}: {message}")
            }
            Self::UnknownTagId { offset, tag_id } => {
                write!(f, "unknown NBT tag id {tag_id} at offset {offset}")
            }
            Self::DuplicateCompoundKey { path, key } => {
                write!(f, "duplicate NBT compound key '{key}' at {path}")
            }
            Self::NbtLimitExceeded {
                kind,
                limit,
                actual,
            } => write!(f, "NBT {kind} limit exceeded ({actual} > {limit})"),
            Self::CompressionError { message } => write!(f, "compression error: {message}"),
            Self::UnsupportedFormat { message } => write!(f, "unsupported format: {message}"),
            Self::InvalidStructure { path, message } => {
                write!(f, "invalid structure field '{path}': {message}")
            }
            Self::CoordinateOverflow { operation, at } => {
                write!(f, "coordinate overflow in {operation} at {at:?}")
            }
            Self::OutOfBounds { at, min, max } => {
                write!(
                    f,
                    "coordinate {at:?} outside structure bounds {min:?}..={max:?}"
                )
            }
            Self::LayerNotPresent { layer } => {
                write!(f, "structure layer '{layer}' is not present")
            }
            Self::InvalidPaletteIndex {
                index,
                palette_len,
                at,
            } => write!(
                f,
                "palette index {index} out of range (len {palette_len}) at {at:?}"
            ),
            Self::UnrepresentableState { at, state } => {
                write!(
                    f,
                    "state '{state}' cannot be represented in Bedrock palette at {at:?}"
                )
            }
            Self::AmbiguousPaletteMatch {
                at,
                state,
                candidates,
            } => write!(
                f,
                "ambiguous Bedrock palette match for '{state}' at {at:?}: indices {candidates:?}"
            ),
            Self::ConflictingPatch { at, layer } => {
                write!(f, "conflicting patch entries for {at:?} on layer '{layer}'")
            }
            Self::ExpectationMismatch { at, layer, message } => {
                write!(
                    f,
                    "expectation mismatch at {at:?} on layer '{layer}': {message}"
                )
            }
            Self::ProtectedCell {
                at,
                reason,
                message,
            } => write!(f, "protected ({reason}) at {at:?}: {message}"),
            Self::PatchLimitExceeded { limit, actual } => {
                write!(f, "patch op limit exceeded ({actual} > {limit})")
            }
            Self::Cancelled { processed } => {
                write!(f, "operation cancelled after {processed} entries")
            }
            Self::VerificationFailed { message } => {
                write!(f, "roundtrip verification failed: {message}")
            }
        }
    }
}

impl Error for StructureError {}
