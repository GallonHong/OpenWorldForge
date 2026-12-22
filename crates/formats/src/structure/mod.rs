//! Lossless, bounded, copy-on-write Bedrock `.mcstructure` codec and safe patcher.
//!
//! Pure in-memory API: operates exclusively on `&[u8]` inputs and produces
//! independent `Vec<u8>` outputs without filesystem access. Does **not** guess
//! Java-to-Bedrock block ID mappings.

pub mod audit;
pub mod codec;
pub mod error;
pub mod nbt;
pub mod palette;
pub mod patch;
pub mod view;

pub use audit::{RoundtripReport, verify_patch_roundtrip, verify_patch_roundtrip_with_entities};

pub use codec::BedrockStructure;
pub use error::{StructureError, StructureLimits, StructureWarning, StructureWrapper};
pub use nbt::{NbtRoot, NbtValue, read_be_root, read_le_root, write_be_root, write_le_root};
pub use palette::BedrockPaletteEntry;
pub use patch::{
    CellExpectation, CellTarget, EntityPatchEntry, EntityPatchTarget, PatchAudit, PatchEntry,
    PatchOptions, ProtectionPolicy, entries_from_intent_batch,
};
pub use view::{CellLayers, CellValue, LayerTarget};

/// Format version currently supported by this codec.
pub const SUPPORTED_FORMAT_VERSION: i32 = 1;

/// Supported compression code when `structure` is stored as a ByteArray.
pub const ZLIB_COMPRESSION_TAG: i32 = 1;

/// Minimal handle reserved for the validated structure codec (expanded in M3–M8).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StructureMeta {
    pub wrapper: StructureWrapper,
    pub format_version: i32,
    pub size: [i32; 3],
    pub origin: [i32; 3],
}
