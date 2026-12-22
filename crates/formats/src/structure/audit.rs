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
    verify_patch_roundtrip_with_entities(before, after_bytes, edited_coords, &[], limits)
}

/// Like [`verify_patch_roundtrip`], but allows `block_entity_data` changes at
/// `edited_entity_coords` while verifying that every untouched position and
/// every unknown sibling field inside edited positions remain identical.
pub fn verify_patch_roundtrip_with_entities(
    before: &BedrockStructure,
    after_bytes: &[u8],
    edited_coords: &[[i32; 3]],
    edited_entity_coords: &[[i32; 3]],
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

    // Preserve other named palettes as well as metadata within the default one.
    fn other_palettes(input: &BedrockStructure) -> Vec<&(String, NbtValue)> {
        match input.structure_field("palette") {
            Some(NbtValue::Compound(fields)) => {
                fields.iter().filter(|(k, _)| k != "default").collect()
            }
            _ => Vec::new(),
        }
    }
    if other_palettes(before) != other_palettes(&after) {
        return Err(StructureError::VerificationFailed {
            message: "non-default palette data changed".into(),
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

    // Compare non-block_palette fields in palette.default.
    let before_def_extra: Vec<_> = match before
        .structure_field("palette")
        .and_then(|p| p.field("default"))
    {
        Some(NbtValue::Compound(fields)) => fields
            .iter()
            .filter(|(k, _)| k != "block_palette" && k != "block_position_data")
            .collect(),
        _ => Vec::new(),
    };
    let after_def_extra: Vec<_> = match after
        .structure_field("palette")
        .and_then(|p| p.field("default"))
    {
        Some(NbtValue::Compound(fields)) => fields
            .iter()
            .filter(|(k, _)| k != "block_palette" && k != "block_position_data")
            .collect(),
        _ => Vec::new(),
    };
    if before_def_extra != after_def_extra {
        return Err(StructureError::VerificationFailed {
            message: String::from("palette.default metadata changed"),
        });
    }

    // Verify block_position_data: untouched indices verbatim; edited indices preserve sibling keys.
    let before_pd = before
        .structure_field("palette")
        .and_then(|p| p.field("default"))
        .and_then(|d| d.field("block_position_data"));
    let after_pd = after
        .structure_field("palette")
        .and_then(|p| p.field("default"))
        .and_then(|d| d.field("block_position_data"));
    if edited_entity_coords.is_empty() {
        if before_pd != after_pd {
            return Err(StructureError::VerificationFailed {
                message: String::from(
                    "palette.default metadata (e.g. block_position_data) changed",
                ),
            });
        }
    } else {
        let mut allowed_keys = BTreeSet::new();
        for &c in edited_entity_coords {
            let idx = before.world_to_index(c)?;
            allowed_keys.insert(idx.to_string());
        }
        fn pd_map(
            pd: Option<&NbtValue>,
        ) -> Result<std::collections::BTreeMap<&str, &NbtValue>, StructureError> {
            let mut m = std::collections::BTreeMap::new();
            if let Some(val) = pd {
                let NbtValue::Compound(entries) = val else {
                    return Err(StructureError::VerificationFailed {
                        message: String::from("block_position_data is not a Compound"),
                    });
                };
                for (k, v) in entries {
                    m.insert(k.as_str(), v);
                }
            }
            Ok(m)
        }
        fn siblings<'a>(entry: Option<&&'a NbtValue>) -> Vec<(&'a str, &'a NbtValue)> {
            match entry {
                Some(NbtValue::Compound(fields)) => fields
                    .iter()
                    .filter(|(k, _)| k != "block_entity_data")
                    .map(|(k, v)| (k.as_str(), v))
                    .collect(),
                _ => Vec::new(),
            }
        }
        let bm = pd_map(before_pd)?;
        let am = pd_map(after_pd)?;
        let mut all_keys = BTreeSet::new();
        all_keys.extend(bm.keys().copied());
        all_keys.extend(am.keys().copied());
        for key in all_keys {
            if !allowed_keys.contains(key) {
                if bm.get(key) != am.get(key) {
                    return Err(StructureError::VerificationFailed {
                        message: format!(
                            "untouched block_position_data entry '{key}' changed during roundtrip"
                        ),
                    });
                }
            } else if siblings(bm.get(key)) != siblings(am.get(key)) {
                return Err(StructureError::VerificationFailed {
                    message: format!(
                        "sibling fields in block_position_data['{key}'] changed during roundtrip"
                    ),
                });
            }
        }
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
