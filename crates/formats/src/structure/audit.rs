//! Independent roundtrip comparator and preview-subset cross-check.

use std::collections::BTreeSet;

use crate::decode;
use crate::structure::{
    BedrockStructure, CellValue, LayerTarget, NbtValue, StructureError, StructureLimits,
};

/// Result summary returned by [`verify_patch_roundtrip`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoundtripReport {
    /// Total cells checked as untouched across all layers.
    pub untouched_cells_checked: usize,
    /// Original palette prefix length verified unchanged.
    pub preserved_palette_prefix: usize,
    /// Visible non-air primary/secondary cells cross-checked against `owf_formats::decode`.
    pub preview_checked_cells: usize,
}

/// Independently re-opens `after_bytes` and verifies that every untouched cell,
/// both layers, original palette prefix, `entities`, `block_position_data`, and
/// all unknown root/structure/palette fields were preserved verbatim.
///
/// Also cross-checks the visible subset against the existing lossy preview
/// adapter [`owf_formats::decode`](crate::decode). That check is supplemental
/// and does not replace the full NBT comparison above.
pub fn verify_patch_roundtrip(
    before: &BedrockStructure,
    after_bytes: &[u8],
    edited_coords: &[[i32; 3]],
    limits: StructureLimits,
) -> Result<RoundtripReport, StructureError> {
    let after = BedrockStructure::from_bytes(after_bytes, limits)?;

    if after.wrapper() != before.wrapper() {
        return Err(StructureError::VerificationFailed {
            message: format!(
                "wrapper changed from {:?} to {:?}",
                before.wrapper(),
                after.wrapper()
            ),
        });
    }
    if after.root_name() != before.root_name() || after.inner_root_name != before.inner_root_name {
        return Err(StructureError::VerificationFailed {
            message: String::from("NBT root name changed during roundtrip"),
        });
    }
    if after.size() != before.size() || after.origin() != before.origin() {
        return Err(StructureError::VerificationFailed {
            message: String::from("structure size or origin changed during roundtrip"),
        });
    }
    if after.layer_count() != before.layer_count() {
        return Err(StructureError::VerificationFailed {
            message: format!(
                "layer count changed from {} to {}",
                before.layer_count(),
                after.layer_count()
            ),
        });
    }

    // Compare outer root fields except `structure` (preserving exact order & values).
    let before_outer: Vec<_> = before
        .outer_root
        .entries
        .iter()
        .filter(|(k, _)| k != "structure")
        .collect();
    let after_outer: Vec<_> = after
        .outer_root
        .entries
        .iter()
        .filter(|(k, _)| k != "structure")
        .collect();
    if before_outer != after_outer {
        return Err(StructureError::VerificationFailed {
            message: String::from("outer root metadata or field order changed"),
        });
    }

    // Compare inner structure fields except `block_indices` and `palette`.
    let before_inner: Vec<_> = before
        .structure_entries
        .iter()
        .filter(|(k, _)| k != "block_indices" && k != "palette")
        .collect();
    let after_inner: Vec<_> = after
        .structure_entries
        .iter()
        .filter(|(k, _)| k != "block_indices" && k != "palette")
        .collect();
    if before_inner != after_inner {
        return Err(StructureError::VerificationFailed {
            message: String::from("inner structure entities or unknown fields changed"),
        });
    }

    // Compare original palette prefix without reordering.
    if after.palette().len() < before.palette().len() {
        return Err(StructureError::VerificationFailed {
            message: String::from("palette shrunk during patch"),
        });
    }
    let preserved_palette_prefix = before.palette().len();
    if &after.palette()[..preserved_palette_prefix] != before.palette() {
        return Err(StructureError::VerificationFailed {
            message: String::from("original palette prefix changed or was reordered"),
        });
    }

    // Compare non-default sibling palettes under structure.palette.
    let before_pal_siblings: Vec<_> = match before.structure_field("palette") {
        Some(NbtValue::Compound(entries)) => {
            entries.iter().filter(|(k, _)| k != "default").collect()
        }
        _ => Vec::new(),
    };
    let after_pal_siblings: Vec<_> = match after.structure_field("palette") {
        Some(NbtValue::Compound(entries)) => {
            entries.iter().filter(|(k, _)| k != "default").collect()
        }
        _ => Vec::new(),
    };
    if before_pal_siblings != after_pal_siblings {
        return Err(StructureError::VerificationFailed {
            message: String::from("non-default sibling palettes in structure.palette changed"),
        });
    }

    // Compare non-block_palette fields in palette.default (including block_position_data).
    let before_def_extra: Vec<_> = match before
        .structure_field("palette")
        .and_then(|p| p.field("default"))
    {
        Some(NbtValue::Compound(fields)) => fields
            .iter()
            .filter(|(k, _)| k != "block_palette")
            .collect(),
        _ => Vec::new(),
    };
    let after_def_extra: Vec<_> = match after
        .structure_field("palette")
        .and_then(|p| p.field("default"))
    {
        Some(NbtValue::Compound(fields)) => fields
            .iter()
            .filter(|(k, _)| k != "block_palette")
            .collect(),
        _ => Vec::new(),
    };
    if before_def_extra != after_def_extra {
        return Err(StructureError::VerificationFailed {
            message: String::from("palette.default metadata (e.g. block_position_data) changed"),
        });
    }

    // Verify every untouched cell on every layer.
    let edited_set: BTreeSet<[i32; 3]> = edited_coords.iter().copied().collect();
    let mut untouched_cells_checked = 0usize;
    for idx in 0..before.volume() {
        let at = before.index_to_world(idx)?;
        if edited_set.contains(&at) {
            continue;
        }
        let b_cell = before.get_cell(at)?;
        let a_cell = after.get_cell(at)?;
        if b_cell != a_cell {
            return Err(StructureError::VerificationFailed {
                message: format!("untouched cell {at:?} changed from {b_cell:?} to {a_cell:?}"),
            });
        }
        untouched_cells_checked += 1;
    }

    // Supplemental check: cross-validate visible subset via existing lossy preview decoder.
    let mut preview_checked_cells = 0usize;
    match decode(after_bytes) {
        Ok(preview) => {
            for idx in 0..after.volume() {
                let at = after.index_to_world(idx)?;
                let primary = after.get_layer(at, LayerTarget::Primary)?;
                if let CellValue::Palette(pidx) = primary
                    && let Some(entry) = after.palette_entry(pidx)
                    && let Some(expected_state) = entry.to_world_block_state()
                    && !expected_state.is_air()
                    && !matches!(
                        expected_state.id(),
                        "minecraft:cave_air" | "minecraft:void_air" | "minecraft:structure_void"
                    )
                {
                    let preview_id = preview.grid.get(at).copied().unwrap_or(0);
                    let preview_state = preview.states.get(preview_id as usize);
                    if preview_state != Some(&expected_state) {
                        return Err(StructureError::VerificationFailed {
                            message: format!(
                                "preview mismatch at {at:?}: expected {expected_state}, got {preview_state:?}"
                            ),
                        });
                    }
                    preview_checked_cells += 1;
                }
            }
        }
        Err(msg) => {
            if decode(&before.original_bytes).is_ok()
                && after.palette().len() <= 8192
                && after
                    .palette()
                    .iter()
                    .all(|e| e.to_world_block_state().is_some())
            {
                return Err(StructureError::VerificationFailed {
                    message: format!("preview decoder rejected patched bytes: {msg}"),
                });
            }
        }
    }

    Ok(RoundtripReport {
        untouched_cells_checked,
        preserved_palette_prefix,
        preview_checked_cells,
    })
}
