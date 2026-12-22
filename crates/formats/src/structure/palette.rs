//! Lossless Bedrock palette entries and unambiguous matching rules.
//!
//! Existing palette order, indices, duplicate entries, raw NBT property types,
//! `version`, and extra fields are always preserved verbatim.

use owf_world::block::{BlockState, PropertyValue};

use crate::structure::{BedrockStructure, NbtValue, StructureError};

/// Lossless owned representation of one entry in `palette.default.block_palette`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BedrockPaletteEntry {
    raw_fields: Vec<(String, NbtValue)>,
}

impl BedrockPaletteEntry {
    /// Constructs a validated Bedrock palette entry with `name`, `states`, and `version`.
    pub fn new(
        name: impl Into<String>,
        states: Vec<(String, NbtValue)>,
        version: i32,
    ) -> Result<Self, StructureError> {
        let name = name.into();
        if BlockState::new(&name).is_err() {
            return Err(StructureError::InvalidStructure {
                path: String::from("palette.entry.name"),
                message: format!("invalid namespaced block name '{name}'"),
            });
        }
        Ok(Self {
            raw_fields: vec![
                (String::from("name"), NbtValue::String(name)),
                (String::from("states"), NbtValue::Compound(states)),
                (String::from("version"), NbtValue::Int(version)),
            ],
        })
    }

    /// Wraps raw compound fields loaded from NBT without altering order or extra fields.
    pub fn from_raw_compound(raw_fields: Vec<(String, NbtValue)>) -> Result<Self, StructureError> {
        let has_name = raw_fields
            .iter()
            .any(|(k, v)| k == "name" && matches!(v, NbtValue::String(_)));
        if !has_name {
            return Err(StructureError::InvalidStructure {
                path: String::from("palette.entry"),
                message: String::from("missing string 'name' field"),
            });
        }
        Ok(Self { raw_fields })
    }

    /// Returns the raw ordered NBT fields preserved verbatim.
    pub fn raw_fields(&self) -> &[(String, NbtValue)] {
        &self.raw_fields
    }

    /// Returns the block's namespaced `name` string.
    pub fn name(&self) -> &str {
        self.raw_fields
            .iter()
            .find(|(k, _)| k == "name")
            .and_then(|(_, v)| match v {
                NbtValue::String(s) => Some(s.as_str()),
                _ => None,
            })
            .unwrap_or("")
    }

    /// Returns the optional `version` integer.
    pub fn version(&self) -> Option<i32> {
        self.raw_fields
            .iter()
            .find(|(k, _)| k == "version")
            .and_then(|(_, v)| match v {
                NbtValue::Int(n) => Some(*n),
                _ => None,
            })
    }

    /// Returns the raw `states` compound slice, if present.
    pub fn states(&self) -> Option<&[(String, NbtValue)]> {
        self.raw_fields
            .iter()
            .find(|(k, _)| k == "states")
            .and_then(|(_, v)| match v {
                NbtValue::Compound(entries) => Some(entries.as_slice()),
                _ => None,
            })
    }

    /// Converts this record to a generic [`BlockState`] if and only if all state
    /// tags map cleanly without losing type precision.
    pub fn to_world_block_state(&self) -> Option<BlockState> {
        let mut state = BlockState::new(self.name()).ok()?;
        if let Some(entries) = self.states() {
            for (k, v) in entries {
                let prop = match v {
                    NbtValue::Byte(b) if *b == 0 || *b == 1 => PropertyValue::Bool(*b == 1),
                    NbtValue::Byte(b) => PropertyValue::Int(i32::from(*b)),
                    NbtValue::Int(i) => PropertyValue::Int(*i),
                    NbtValue::String(s) => PropertyValue::String(s.clone()),
                    _ => return None,
                };
                state.set_property(k.clone(), prop).ok()?;
            }
        }
        Some(state)
    }

    /// Returns `true` if this entry represents `minecraft:air` with no extra state props.
    pub fn is_plain_air(&self) -> bool {
        self.name() == "minecraft:air" && self.states().is_none_or(<[_]>::is_empty)
    }
}

pub(crate) fn extract_palette_entries(
    structure_entries: &[(String, NbtValue)],
) -> Result<Vec<BedrockPaletteEntry>, StructureError> {
    let list = structure_entries
        .iter()
        .find(|(k, _)| k == "palette")
        .and_then(|(_, p)| p.field("default"))
        .and_then(|d| d.field("block_palette"))
        .ok_or_else(|| StructureError::InvalidStructure {
            path: String::from("structure.palette.default.block_palette"),
            message: String::from("missing block_palette"),
        })?;

    let NbtValue::List { items, .. } = list else {
        return Err(StructureError::InvalidStructure {
            path: String::from("structure.palette.default.block_palette"),
            message: String::from("expected TAG_List"),
        });
    };

    let mut out = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let NbtValue::Compound(fields) = item else {
            return Err(StructureError::InvalidStructure {
                path: format!("structure.palette.default.block_palette[{idx}]"),
                message: String::from("expected TAG_Compound"),
            });
        };
        out.push(BedrockPaletteEntry::from_raw_compound(fields.clone())?);
    }
    Ok(out)
}

impl BedrockStructure {
    /// Returns all palette entries in their exact original index order.
    pub fn palette(&self) -> &[BedrockPaletteEntry] {
        &self.palette
    }

    /// Returns the palette entry at `index`, if present.
    pub fn palette_entry(&self, index: usize) -> Option<&BedrockPaletteEntry> {
        self.palette.get(index)
    }

    /// Resolves a generic [`BlockState`] to a unique existing palette index.
    ///
    /// Never guesses Java-to-Bedrock mappings and never silently breaks ties
    /// across different versions, raw state types, or duplicate palette records.
    pub fn resolve_world_state_uniquely(
        &self,
        state: &BlockState,
        at: [i32; 3],
    ) -> Result<usize, StructureError> {
        let matches: Vec<usize> = self
            .palette
            .iter()
            .enumerate()
            .filter_map(|(idx, entry)| {
                entry
                    .to_world_block_state()
                    .is_some_and(|converted| &converted == state)
                    .then_some(idx)
            })
            .collect();

        match matches.as_slice() {
            [] => Err(StructureError::UnrepresentableState {
                at,
                state: state.to_string(),
            }),
            [only] => Ok(*only),
            _ => Err(StructureError::AmbiguousPaletteMatch {
                at,
                state: state.to_string(),
                candidates: matches,
            }),
        }
    }

    /// Resolves an exact raw [`BedrockPaletteEntry`] to all matching indices.
    pub fn find_exact_palette_matches(&self, record: &BedrockPaletteEntry) -> Vec<usize> {
        self.palette
            .iter()
            .enumerate()
            .filter_map(|(idx, entry)| (entry == record).then_some(idx))
            .collect()
    }
}
