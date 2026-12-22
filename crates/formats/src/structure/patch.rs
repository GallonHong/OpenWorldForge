//! Atomic preflight and copy-on-write patching for Bedrock `.mcstructure`.

use std::collections::{BTreeMap, BTreeSet};

use owf_world::block::BlockState;
use owf_world::grid::split;
use owf_world::tools::{IntentBatch, compare_coords};

use crate::structure::{
    BedrockPaletteEntry, BedrockStructure, CellValue, LayerTarget, NbtValue, StructureError,
    StructureWarning,
};

/// Desired state for one cell on a specific layer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CellTarget {
    /// Leave the cell completely unchanged.
    Keep,
    /// Write `-1` (unspecified / structure void slot).
    Unspecified,
    /// Write an explicit `minecraft:air` record (reusing unique plain air or appending).
    ExplicitAir,
    /// Reference an existing palette entry by index.
    ExistingPaletteIndex(usize),
    /// Reuse a uniquely matching raw Bedrock record, or append it to the palette.
    BedrockRecord(BedrockPaletteEntry),
    /// Resolve a generic `BlockState` strictly via unique existing palette match.
    /// Never guesses Java-to-Bedrock IDs.
    WorldState(BlockState),
}

/// Optional precondition checked against the existing cell before patching.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CellExpectation {
    Any,
    Unspecified,
    PaletteIndex(usize),
    BlockName(String),
    ExactRecord(BedrockPaletteEntry),
}

/// One atomic patch instruction targeting `(at, layer)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchEntry {
    pub at: [i32; 3],
    pub layer: LayerTarget,
    pub target: CellTarget,
    pub expected_old: Option<CellExpectation>,
}

/// Safety guards protecting complex Bedrock structure metadata during patching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtectionPolicy {
    /// Reject modifying primary blocks that own a `block_position_data` entry.
    pub protect_block_entities: bool,
    /// Reject modifying primary blocks where a secondary (e.g. waterlogged) layer is present.
    pub protect_secondary_layer: bool,
    /// Conservatively reject edits when unknown metadata in `palette.default` or
    /// non-numeric keys in `block_position_data` cannot be scoped safely.
    pub protect_unknown_metadata: bool,
}

impl Default for ProtectionPolicy {
    fn default() -> Self {
        Self {
            protect_block_entities: true,
            protect_secondary_layer: true,
            protect_unknown_metadata: true,
        }
    }
}

/// Options passed to [`BedrockStructure::preflight_patch`] and [`BedrockStructure::apply_patch`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PatchOptions {
    pub policy: ProtectionPolicy,
    pub max_ops: usize,
    pub max_palette_len: usize,
}

impl Default for PatchOptions {
    fn default() -> Self {
        Self {
            policy: ProtectionPolicy::default(),
            max_ops: 65_536,
            max_palette_len: 16_384,
        }
    }
}

/// Desired `block_entity_data` change for one coordinate.
///
/// Only touches the `"block_entity_data"` key inside
/// `structure.palette.default.block_position_data["{idx}"]`, preserving all
/// unknown sibling keys at that index verbatim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntityPatchTarget {
    /// Insert or replace `block_entity_data` with the ordered compound fields.
    SetBlockEntity(Vec<(String, NbtValue)>),
    /// Remove `block_entity_data` (and drop the index entry only if it becomes empty).
    RemoveBlockEntity,
}

/// One atomic block-entity patch instruction targeting `at`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntityPatchEntry {
    pub at: [i32; 3],
    pub target: EntityPatchTarget,
}

/// Structured audit report produced by preflight and apply operations.
///
/// `changed_coords` and `touched_pages` are normalized canonically by page
/// coordinate `[px, py, pz]` lexicographically, then `x + 16 * z + 256 * y`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PatchAudit {
    pub scanned: usize,
    pub changed: usize,
    pub skipped_unchanged: usize,
    pub added_palette_entries: usize,
    pub primary_changes: usize,
    pub secondary_changes: usize,
    pub entity_changes: usize,
    pub changed_coords: Vec<[i32; 3]>,
    pub touched_pages: Vec<[i32; 3]>,
    pub warnings: Vec<StructureWarning>,
}

/// Converts a read-only [`IntentBatch`] from `owf-world` into strict patch entries.
pub fn entries_from_intent_batch(batch: &IntentBatch, layer: LayerTarget) -> Vec<PatchEntry> {
    batch
        .intents
        .iter()
        .map(|intent| PatchEntry {
            at: intent.at,
            layer,
            target: CellTarget::WorldState(intent.state.clone()),
            expected_old: None,
        })
        .collect()
}

struct PatchPlan {
    writes: Vec<(usize, LayerTarget, i32)>,
    added_palette: Vec<BedrockPaletteEntry>,
    audit: PatchAudit,
}

struct EntityPatchPlan {
    writes: Vec<(usize, EntityPatchTarget)>,
    coords: Vec<[i32; 3]>,
    unknown_meta_reason: Option<String>,
}

impl BedrockStructure {
    /// Returns `block_entity_data` compound fields at `at`, if present.
    pub fn block_entity_data(
        &self,
        at: [i32; 3],
    ) -> Result<Option<&[(String, NbtValue)]>, StructureError> {
        let idx = self.world_to_index(at)?;
        let key = idx.to_string();
        Ok(self
            .structure_field("palette")
            .and_then(|p| p.field("default"))
            .and_then(|d| d.field("block_position_data"))
            .and_then(|pd| pd.field(&key))
            .and_then(|slot| slot.field("block_entity_data"))
            .and_then(|be| match be {
                NbtValue::Compound(fields) => Some(fields.as_slice()),
                _ => None,
            }))
    }

    /// Performs a read-only atomic preflight check and returns the projected [`PatchAudit`].
    pub fn preflight_patch<C>(
        &self,
        entries: &[PatchEntry],
        options: PatchOptions,
        is_cancelled: C,
    ) -> Result<PatchAudit, StructureError>
    where
        C: FnMut() -> bool,
    {
        Ok(self.plan_patch(entries, options, is_cancelled)?.audit)
    }

    /// Atomically validates `entries` and produces an independent patched `Vec<u8>`.
    ///
    /// Never mutates `self` or original bytes. When `audit.changed == 0`, returns
    /// the original bytes verbatim (including Zlib-compressed inputs).
    pub fn apply_patch<C>(
        &self,
        entries: &[PatchEntry],
        options: PatchOptions,
        is_cancelled: C,
    ) -> Result<(Vec<u8>, PatchAudit), StructureError>
    where
        C: FnMut() -> bool,
    {
        self.apply_patch_with_entities(entries, &[], options, is_cancelled)
    }

    /// Atomically validates block and `block_entity_data` patches together and
    /// produces an independent patched `Vec<u8>`.
    ///
    /// Sibling fields inside `block_position_data["{idx}"]` other than
    /// `"block_entity_data"` are always preserved verbatim.
    pub fn apply_patch_with_entities<C>(
        &self,
        entries: &[PatchEntry],
        entity_entries: &[EntityPatchEntry],
        options: PatchOptions,
        mut is_cancelled: C,
    ) -> Result<(Vec<u8>, PatchAudit), StructureError>
    where
        C: FnMut() -> bool,
    {
        let mut plan = self.plan_patch(entries, options, &mut is_cancelled)?;
        let EntityPatchPlan {
            writes: entity_writes,
            coords: entity_coords,
            unknown_meta_reason,
        } = self.plan_entity_patches(entity_entries, options, &mut is_cancelled)?;
        if options.policy.protect_unknown_metadata
            && !entity_writes.is_empty()
            && let Some(reason) = unknown_meta_reason
        {
            return Err(StructureError::ProtectedCell {
                at: entity_coords.first().copied(),
                reason: "unknown_metadata",
                message: reason,
            });
        }
        if plan.audit.changed == 0 && entity_writes.is_empty() {
            return Ok((self.original_bytes.clone(), plan.audit));
        }

        let mut new_structure = self.structure_entries.clone();
        if !plan.writes.is_empty() {
            let mut new_layers = self.view.layers.clone();
            for (idx, layer, raw_val) in plan.writes {
                new_layers[layer.index()][idx] = raw_val;
            }

            // Replace block_indices while preserving field order and layer count.
            if let Some((_, tag)) = new_structure.iter_mut().find(|(k, _)| k == "block_indices") {
                let items = new_layers
                    .into_iter()
                    .map(|layer_vec| NbtValue::List {
                        elem_type: 3,
                        items: layer_vec.into_iter().map(NbtValue::Int).collect(),
                    })
                    .collect();
                *tag = NbtValue::List {
                    elem_type: 9,
                    items,
                };
            }
        }

        // Append newly added palette records without reordering existing entries.
        if !plan.added_palette.is_empty()
            && let Some((_, palette_tag)) = new_structure.iter_mut().find(|(k, _)| k == "palette")
            && let Some(default_tag) = palette_tag.field_mut("default")
            && let Some(NbtValue::List { elem_type, items }) =
                default_tag.field_mut("block_palette")
        {
            *elem_type = 10;
            for entry in plan.added_palette {
                items.push(NbtValue::Compound(entry.raw_fields().to_vec()));
            }
        }

        if !entity_writes.is_empty() {
            let palette_tag = new_structure
                .iter_mut()
                .find(|(k, _)| k == "palette")
                .map(|(_, v)| v)
                .ok_or_else(|| StructureError::InvalidStructure {
                    path: String::from("structure.palette"),
                    message: String::from("missing palette compound"),
                })?;
            let default_tag = palette_tag.field_mut("default").ok_or_else(|| {
                StructureError::InvalidStructure {
                    path: String::from("structure.palette.default"),
                    message: String::from("missing default palette compound"),
                }
            })?;
            let NbtValue::Compound(default_fields) = default_tag else {
                return Err(StructureError::InvalidStructure {
                    path: String::from("structure.palette.default"),
                    message: String::from("expected compound"),
                });
            };
            if !default_fields
                .iter()
                .any(|(k, _)| k == "block_position_data")
            {
                default_fields.push((
                    String::from("block_position_data"),
                    NbtValue::Compound(Vec::new()),
                ));
            }
            let Some((_, NbtValue::Compound(pos_data))) = default_fields
                .iter_mut()
                .find(|(k, _)| k == "block_position_data")
            else {
                return Err(StructureError::InvalidStructure {
                    path: String::from("structure.palette.default.block_position_data"),
                    message: String::from("expected compound"),
                });
            };

            for (idx, target) in &entity_writes {
                let key = idx.to_string();
                match target {
                    EntityPatchTarget::SetBlockEntity(be_fields) => {
                        if let Some((_, slot_val)) = pos_data.iter_mut().find(|(k, _)| k == &key) {
                            let NbtValue::Compound(slot_fields) = slot_val else {
                                return Err(StructureError::InvalidStructure {
                                    path: format!("block_position_data.{key}"),
                                    message: String::from("expected compound"),
                                });
                            };
                            if let Some((_, existing)) = slot_fields
                                .iter_mut()
                                .find(|(k, _)| k == "block_entity_data")
                            {
                                *existing = NbtValue::Compound(be_fields.clone());
                            } else {
                                slot_fields.push((
                                    String::from("block_entity_data"),
                                    NbtValue::Compound(be_fields.clone()),
                                ));
                            }
                        } else {
                            pos_data.push((
                                key,
                                NbtValue::Compound(vec![(
                                    String::from("block_entity_data"),
                                    NbtValue::Compound(be_fields.clone()),
                                )]),
                            ));
                        }
                    }
                    EntityPatchTarget::RemoveBlockEntity => {
                        if let Some(pos) = pos_data.iter().position(|(k, _)| k == &key) {
                            let NbtValue::Compound(slot_fields) = &mut pos_data[pos].1 else {
                                return Err(StructureError::InvalidStructure {
                                    path: format!("block_position_data.{key}"),
                                    message: String::from("expected compound"),
                                });
                            };
                            slot_fields.retain(|(k, _)| k != "block_entity_data");
                            if slot_fields.is_empty() {
                                pos_data.remove(pos);
                            }
                        }
                    }
                }
            }
            plan.audit.entity_changes = entity_writes.len();
            plan.audit.changed += entity_writes.len();
            let mut changed_set: BTreeSet<[i32; 3]> =
                plan.audit.changed_coords.into_iter().collect();
            for c in entity_coords {
                changed_set.insert(c);
            }
            let mut changed_coords: Vec<[i32; 3]> = changed_set.into_iter().collect();
            changed_coords.sort_by(|a, b| compare_coords(*a, *b));
            let mut pages = BTreeSet::new();
            for &c in &changed_coords {
                pages.insert(split(c).0);
            }
            plan.audit.changed_coords = changed_coords;
            plan.audit.touched_pages = pages.into_iter().collect();
        }

        let encoded = self.encode_from_fields(&new_structure)?;
        Ok((encoded, plan.audit))
    }

    fn plan_entity_patches<C>(
        &self,
        entity_entries: &[EntityPatchEntry],
        options: PatchOptions,
        is_cancelled: &mut C,
    ) -> Result<EntityPatchPlan, StructureError>
    where
        C: FnMut() -> bool,
    {
        if entity_entries.is_empty() {
            return Ok(EntityPatchPlan {
                writes: Vec::new(),
                coords: Vec::new(),
                unknown_meta_reason: None,
            });
        }
        if entity_entries.len() > options.max_ops {
            return Err(StructureError::PatchLimitExceeded {
                limit: options.max_ops,
                actual: entity_entries.len(),
            });
        }
        let (_, unknown_meta_reason) = self.inspect_protection_metadata();
        let existing_pos_data = self
            .structure_field("palette")
            .and_then(|p| p.field("default"))
            .and_then(|d| d.field("block_position_data"));
        let mut dedup: BTreeMap<usize, &EntityPatchEntry> = BTreeMap::new();
        let mut writes = Vec::new();
        let mut coords = Vec::new();
        for (step, entry) in entity_entries.iter().enumerate() {
            if is_cancelled() {
                return Err(StructureError::Cancelled { processed: step });
            }
            let idx = self.world_to_index(entry.at)?;
            if let Some(prev) = dedup.get(&idx) {
                if prev.target != entry.target {
                    return Err(StructureError::ConflictingPatch {
                        at: entry.at,
                        layer: "block_entity_data",
                    });
                }
                continue;
            }
            dedup.insert(idx, entry);
            let key = idx.to_string();
            let current_be = existing_pos_data
                .and_then(|pd| pd.field(&key))
                .and_then(|slot| slot.field("block_entity_data"));
            if options.policy.protect_block_entities && current_be.is_some() {
                return Err(StructureError::ProtectedCell {
                    at: Some(entry.at),
                    reason: "block_entity",
                    message: format!(
                        "coordinate {:?} (index {idx}) has block_position_data",
                        entry.at
                    ),
                });
            }
            let unchanged = match (&entry.target, current_be) {
                (EntityPatchTarget::SetBlockEntity(fields), Some(NbtValue::Compound(old))) => {
                    fields == old
                }
                (EntityPatchTarget::RemoveBlockEntity, None) => true,
                _ => false,
            };
            if !unchanged {
                writes.push((idx, entry.target.clone()));
                coords.push(entry.at);
            }
        }
        Ok(EntityPatchPlan {
            writes,
            coords,
            unknown_meta_reason,
        })
    }

    fn plan_patch<C>(
        &self,
        entries: &[PatchEntry],
        options: PatchOptions,
        mut is_cancelled: C,
    ) -> Result<PatchPlan, StructureError>
    where
        C: FnMut() -> bool,
    {
        if entries.len() > options.max_ops {
            return Err(StructureError::PatchLimitExceeded {
                limit: options.max_ops,
                actual: entries.len(),
            });
        }

        let (block_entity_indices, unknown_meta_reason) = self.inspect_protection_metadata();
        let mut dedup: BTreeMap<(usize, u8), &PatchEntry> = BTreeMap::new();
        let mut added_palette: Vec<BedrockPaletteEntry> = Vec::new();
        let mut writes: Vec<(usize, LayerTarget, i32)> = Vec::new();
        let mut changed_coord_set: BTreeSet<[i32; 3]> = BTreeSet::new();
        let mut primary_changes = 0usize;
        let mut secondary_changes = 0usize;
        let mut skipped_unchanged = 0usize;
        let mut warnings = Vec::new();

        for (step, entry) in entries.iter().enumerate() {
            if is_cancelled() {
                return Err(StructureError::Cancelled { processed: step });
            }

            let idx = self.world_to_index(entry.at)?;
            let current = self.get_layer(entry.at, entry.layer)?;

            // Check duplicate (index, layer) conflicts.
            let key = (idx, entry.layer.index() as u8);
            if let Some(prev) = dedup.get(&key) {
                if prev.target != entry.target || prev.expected_old != entry.expected_old {
                    return Err(StructureError::ConflictingPatch {
                        at: entry.at,
                        layer: entry.layer.as_str(),
                    });
                }
                continue;
            }
            dedup.insert(key, entry);

            // Check expected_old precondition.
            if let Some(expect) = &entry.expected_old {
                self.check_expectation(entry.at, entry.layer, current, expect)?;
            }

            let old_raw = match current {
                CellValue::Unspecified => -1,
                CellValue::Palette(i) => i as i32,
            };

            let new_raw = match &entry.target {
                CellTarget::Keep => old_raw,
                CellTarget::Unspecified => -1,
                CellTarget::ExplicitAir => self.resolve_or_append_air(
                    entry.at,
                    &mut added_palette,
                    options.max_palette_len,
                )? as i32,
                CellTarget::ExistingPaletteIndex(pidx) => {
                    if *pidx >= self.palette.len() {
                        return Err(StructureError::InvalidPaletteIndex {
                            index: *pidx as i32,
                            palette_len: self.palette.len(),
                            at: Some(entry.at),
                        });
                    }
                    *pidx as i32
                }
                CellTarget::BedrockRecord(record) => self.resolve_or_append_record(
                    entry.at,
                    record,
                    &mut added_palette,
                    options.max_palette_len,
                )? as i32,
                CellTarget::WorldState(state) => {
                    self.resolve_world_state_uniquely(state, entry.at)? as i32
                }
            };

            if new_raw == old_raw {
                skipped_unchanged += 1;
                continue;
            }

            if options.policy.protect_unknown_metadata
                && let Some(reason) = &unknown_meta_reason
            {
                return Err(StructureError::ProtectedCell {
                    at: Some(entry.at),
                    reason: "unknown_metadata",
                    message: reason.clone(),
                });
            }
            if options.policy.protect_block_entities && block_entity_indices.contains(&idx) {
                return Err(StructureError::ProtectedCell {
                    at: Some(entry.at),
                    reason: "block_entity",
                    message: format!(
                        "coordinate {:?} (index {idx}) has block_position_data",
                        entry.at
                    ),
                });
            }
            if options.policy.protect_secondary_layer {
                match entry.layer {
                    LayerTarget::Secondary => {
                        return Err(StructureError::ProtectedCell {
                            at: Some(entry.at),
                            reason: "secondary_layer",
                            message: String::from(
                                "modifying secondary/waterlogged layer requires disabling protect_secondary_layer",
                            ),
                        });
                    }
                    LayerTarget::Primary => {
                        if let Some(sec_layer) = self.view.layers.get(1)
                            && sec_layer[idx] != -1
                        {
                            return Err(StructureError::ProtectedCell {
                                at: Some(entry.at),
                                reason: "secondary_layer",
                                message: format!(
                                    "primary cell {:?} has non-empty secondary layer (palette {})",
                                    entry.at, sec_layer[idx]
                                ),
                            });
                        }
                    }
                }
            }

            writes.push((idx, entry.layer, new_raw));
            changed_coord_set.insert(entry.at);
            match entry.layer {
                LayerTarget::Primary => primary_changes += 1,
                LayerTarget::Secondary => secondary_changes += 1,
            }
        }

        if !writes.is_empty() {
            warnings.push(StructureWarning::new(
                None,
                "patch generated against independent copy; source bytes remain unchanged",
            ));
        }

        let mut changed_coords: Vec<[i32; 3]> = changed_coord_set.into_iter().collect();
        changed_coords.sort_by(|a, b| compare_coords(*a, *b));
        let mut page_set = BTreeSet::new();
        for &c in &changed_coords {
            page_set.insert(split(c).0);
        }
        let touched_pages: Vec<[i32; 3]> = page_set.into_iter().collect();
        let changed = primary_changes + secondary_changes;

        let added_palette_entries = added_palette.len();
        Ok(PatchPlan {
            writes,
            added_palette,
            audit: PatchAudit {
                scanned: dedup.len(),
                changed,
                skipped_unchanged,
                added_palette_entries,
                primary_changes,
                secondary_changes,
                entity_changes: 0,
                changed_coords,
                touched_pages,
                warnings,
            },
        })
    }

    fn inspect_protection_metadata(&self) -> (BTreeSet<usize>, Option<String>) {
        let mut entity_indices = BTreeSet::new();
        let mut unknown_reason = None;

        if let Some(NbtValue::Compound(palette_entries)) = self.structure_field("palette") {
            for (pal_key, pal_val) in palette_entries {
                if pal_key != "default" {
                    unknown_reason = Some(format!(
                        "unrecognized palette '{pal_key}' in structure.palette"
                    ));
                    continue;
                }
                if let NbtValue::Compound(default_fields) = pal_val {
                    for (k, v) in default_fields {
                        if k == "block_palette" {
                            continue;
                        }
                        if k == "block_position_data" {
                            if let NbtValue::Compound(entries) = v {
                                for (pos_key, _) in entries {
                                    match pos_key.parse::<usize>() {
                                        Ok(idx) if idx < self.view.volume => {
                                            entity_indices.insert(idx);
                                        }
                                        _ => {
                                            unknown_reason = Some(format!(
                                                "non-numeric or out-of-range block_position_data key '{pos_key}'"
                                            ));
                                        }
                                    }
                                }
                            } else {
                                unknown_reason =
                                    Some(String::from("block_position_data is not a Compound tag"));
                            }
                        } else {
                            unknown_reason = Some(format!(
                                "unrecognized metadata field '{k}' in palette.default"
                            ));
                        }
                    }
                }
            }
        }

        (entity_indices, unknown_reason)
    }

    fn check_expectation(
        &self,
        at: [i32; 3],
        layer: LayerTarget,
        current: CellValue,
        expect: &CellExpectation,
    ) -> Result<(), StructureError> {
        let ok = match expect {
            CellExpectation::Any => true,
            CellExpectation::Unspecified => current == CellValue::Unspecified,
            CellExpectation::PaletteIndex(i) => current == CellValue::Palette(*i),
            CellExpectation::BlockName(name) => match current {
                CellValue::Palette(i) => self.palette.get(i).is_some_and(|e| e.name() == name),
                CellValue::Unspecified => false,
            },
            CellExpectation::ExactRecord(record) => match current {
                CellValue::Palette(i) => self.palette.get(i).is_some_and(|e| e == record),
                CellValue::Unspecified => false,
            },
        };
        if ok {
            Ok(())
        } else {
            Err(StructureError::ExpectationMismatch {
                at,
                layer: layer.as_str(),
                message: format!("current cell {current:?} did not match {expect:?}"),
            })
        }
    }

    fn resolve_or_append_air(
        &self,
        at: [i32; 3],
        added: &mut Vec<BedrockPaletteEntry>,
        max_palette_len: usize,
    ) -> Result<usize, StructureError> {
        let mut matches: Vec<usize> = self
            .palette
            .iter()
            .enumerate()
            .filter_map(|(i, e)| e.is_plain_air().then_some(i))
            .collect();
        for (offset, e) in added.iter().enumerate() {
            if e.is_plain_air() {
                matches.push(self.palette.len() + offset);
            }
        }
        match matches.as_slice() {
            [only] => Ok(*only),
            [] => {
                let version = self
                    .palette
                    .first()
                    .and_then(BedrockPaletteEntry::version)
                    .unwrap_or(18_090_528);
                let air = BedrockPaletteEntry::new("minecraft:air", Vec::new(), version)?;
                let total = self.palette.len() + added.len();
                if total >= max_palette_len {
                    return Err(StructureError::NbtLimitExceeded {
                        kind: "palette length",
                        limit: max_palette_len,
                        actual: (total as u128) + 1,
                    });
                }
                added.push(air);
                Ok(total)
            }
            _ => Err(StructureError::AmbiguousPaletteMatch {
                at,
                state: String::from("minecraft:air"),
                candidates: matches,
            }),
        }
    }

    fn resolve_or_append_record(
        &self,
        at: [i32; 3],
        record: &BedrockPaletteEntry,
        added: &mut Vec<BedrockPaletteEntry>,
        max_palette_len: usize,
    ) -> Result<usize, StructureError> {
        // An appended record was already checked against the original palette.
        // Repeated writes can reuse it without rescanning every original entry.
        if let Some(offset) = added.iter().position(|e| e == record) {
            return Ok(self.palette.len() + offset);
        }
        let matches = self.find_exact_palette_matches(record);
        match matches.as_slice() {
            [only] => Ok(*only),
            [] => {
                let total = self.palette.len() + added.len();
                if total >= max_palette_len {
                    return Err(StructureError::NbtLimitExceeded {
                        kind: "palette length",
                        limit: max_palette_len,
                        actual: (total as u128) + 1,
                    });
                }
                added.push(record.clone());
                Ok(total)
            }
            _ => Err(StructureError::AmbiguousPaletteMatch {
                at,
                state: record.name().to_owned(),
                candidates: matches,
            }),
        }
    }
}
