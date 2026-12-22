//! Directional [`BlockState`] transforms and linear array generation.

use std::collections::BTreeMap;

use crate::block::{BlockState, PropertyValue};
use crate::tools::{
    Budget, Clipboard, Intent, IntentBatch, Mirror, PasteOptions, RotationY, ToolError,
    ToolWarning, build_batch,
};

const HORIZONTAL_DIRS: [&str; 4] = ["north", "east", "south", "west"];
const VANILLA_RAILS: [&str; 4] = [
    "minecraft:rail",
    "minecraft:powered_rail",
    "minecraft:detector_rail",
    "minecraft:activator_rail",
];
const RAIL_SHAPES: [&str; 6] = [
    "north_south",
    "east_west",
    "south_east",
    "south_west",
    "north_west",
    "north_east",
];
const STAIR_SHAPES: [&str; 5] = [
    "straight",
    "inner_left",
    "inner_right",
    "outer_left",
    "outer_right",
];

fn transform_rail_shape(shape: &str, rotation: RotationY, mirror: Mirror) -> Option<&'static str> {
    if let Some(dir) = shape.strip_prefix("ascending_") {
        let mapped = transform_horizontal_dir(dir, rotation, mirror)?;
        return match mapped {
            "north" => Some("ascending_north"),
            "east" => Some("ascending_east"),
            "south" => Some("ascending_south"),
            "west" => Some("ascending_west"),
            _ => None,
        };
    }
    let (a, b) = shape.split_once('_')?;
    if !HORIZONTAL_DIRS.contains(&a) || !HORIZONTAL_DIRS.contains(&b) {
        return None;
    }
    let ma = transform_horizontal_dir(a, rotation, mirror)?;
    let mb = transform_horizontal_dir(b, rotation, mirror)?;
    RAIL_SHAPES.iter().copied().find(|cand| {
        let Some((c1, c2)) = cand.split_once('_') else {
            return false;
        };
        (c1 == ma && c2 == mb) || (c1 == mb && c2 == ma)
    })
}

fn transform_text_rotation(val: &str, rotation: RotationY, mirror: Mirror) -> Option<String> {
    if val.len() > 2 || (val.len() == 2 && val.starts_with('0')) {
        return None;
    }
    let n: u8 = val.parse().ok()?;
    if n > 15 {
        return None;
    }
    let mirrored = match mirror {
        Mirror::None => n,
        Mirror::X => (16 - n) % 16,
        Mirror::Z => (24 - n) % 16,
    };
    let rotated = (mirrored + 4 * (rotation as u8)) % 16;
    Some(rotated.to_string())
}

fn transform_orientation(val: &str, rotation: RotationY, mirror: Mirror) -> Option<String> {
    let mut parts = Vec::new();
    for seg in val.split('_') {
        if seg == "up" || seg == "down" {
            parts.push(seg);
        } else {
            parts.push(transform_horizontal_dir(seg, rotation, mirror)?);
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("_"))
}

fn transform_horizontal_dir(
    dir: &str,
    rotation: RotationY,
    mirror: Mirror,
) -> Option<&'static str> {
    let mirrored = match (mirror, dir) {
        (Mirror::X, "east") => "west",
        (Mirror::X, "west") => "east",
        (Mirror::Z, "north") => "south",
        (Mirror::Z, "south") => "north",
        (_, "north") => "north",
        (_, "east") => "east",
        (_, "south") => "south",
        (_, "west") => "west",
        _ => return None,
    };
    let idx = HORIZONTAL_DIRS.iter().position(|&d| d == mirrored)?;
    let rotated = (idx + rotation as usize) % 4;
    Some(HORIZONTAL_DIRS[rotated])
}

/// Transforms directional block-state properties (`axis`, `pillar_axis`,
/// `horizontal_axis`, `facing`, `horizontal_facing`, vanilla rail `shape`,
/// stair `shape`, door `hinge`, double-chest `type`, Java text `rotation`,
/// vanilla `orientation`, and 4-way connection keys `north/east/south/west`)
/// matching `mirror` followed by clockwise `rotation`.
///
/// Unknown numeric or unrecognized directional properties are preserved unchanged
/// and reported via traceable [`ToolWarning`]s when the transform is non-identity.
pub fn transform_block_state(
    state: &BlockState,
    rotation: RotationY,
    mirror: Mirror,
    at: [i32; 3],
) -> (BlockState, Vec<ToolWarning>) {
    if rotation == RotationY::Deg0 && mirror == Mirror::None {
        return (state.clone(), Vec::new());
    }

    let mut warnings = Vec::new();
    let mut out = BlockState::new(state.id()).expect("validated BlockState id");
    let mut connections: BTreeMap<&'static str, PropertyValue> = BTreeMap::new();
    let swaps_xz = matches!(rotation, RotationY::Deg90 | RotationY::Deg270);
    let reflects = mirror != Mirror::None;

    for (key, value) in state.properties() {
        if HORIZONTAL_DIRS.contains(&key.as_str()) {
            let new_key =
                transform_horizontal_dir(key, rotation, mirror).expect("horizontal direction key");
            connections.insert(new_key, value.clone());
            continue;
        }

        match key.as_str() {
            "axis" | "pillar_axis" => {
                match value {
                    PropertyValue::String(s) if s == "x" && swaps_xz => {
                        out.set_property(key.clone(), "z").expect("valid key");
                    }
                    PropertyValue::String(s) if s == "z" && swaps_xz => {
                        out.set_property(key.clone(), "x").expect("valid key");
                    }
                    PropertyValue::String(s) if matches!(s.as_str(), "x" | "y" | "z") => {
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                    _ => {
                        warnings.push(ToolWarning::new(
                        Some(at),
                        Some(key.clone()),
                        format!("unrecognized {key} value '{value}' preserved without transformation"),
                    ));
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                }
            }
            "horizontal_axis" => match value {
                PropertyValue::String(s) if s == "x" && swaps_xz => {
                    out.set_property(key.clone(), "z").expect("valid key");
                }
                PropertyValue::String(s) if s == "z" && swaps_xz => {
                    out.set_property(key.clone(), "x").expect("valid key");
                }
                PropertyValue::String(s) if matches!(s.as_str(), "x" | "z") => {
                    out.set_property(key.clone(), value.clone())
                        .expect("valid key");
                }
                _ => {
                    warnings.push(ToolWarning::new(
                        Some(at),
                        Some(key.clone()),
                        format!(
                            "unrecognized horizontal_axis value '{value}' preserved without transformation"
                        ),
                    ));
                    out.set_property(key.clone(), value.clone())
                        .expect("valid key");
                }
            },
            "facing" => {
                match value {
                    PropertyValue::String(s) if s == "up" || s == "down" => {
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                    PropertyValue::String(s) => {
                        if let Some(mapped) = transform_horizontal_dir(s, rotation, mirror) {
                            out.set_property(key.clone(), mapped).expect("valid key");
                        } else {
                            warnings.push(ToolWarning::new(
                            Some(at),
                            Some(key.clone()),
                            format!("unrecognized facing value '{s}' preserved without transformation"),
                        ));
                            out.set_property(key.clone(), value.clone())
                                .expect("valid key");
                        }
                    }
                    _ => {
                        warnings.push(ToolWarning::new(
                            Some(at),
                            Some(key.clone()),
                            format!("non-string facing value '{value}' preserved without guessing"),
                        ));
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                }
            }
            "horizontal_facing" => match value {
                PropertyValue::String(s) => {
                    if let Some(mapped) = transform_horizontal_dir(s, rotation, mirror) {
                        out.set_property(key.clone(), mapped).expect("valid key");
                    } else {
                        warnings.push(ToolWarning::new(
                            Some(at),
                            Some(key.clone()),
                            format!(
                                "unrecognized horizontal_facing value '{s}' preserved without transformation"
                            ),
                        ));
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                }
                _ => {
                    warnings.push(ToolWarning::new(
                        Some(at),
                        Some(key.clone()),
                        format!(
                            "non-string horizontal_facing value '{value}' preserved without guessing"
                        ),
                    ));
                    out.set_property(key.clone(), value.clone())
                        .expect("valid key");
                }
            },
            "shape" => {
                if VANILLA_RAILS.contains(&state.id()) {
                    match value {
                        PropertyValue::String(s) => {
                            if let Some(mapped) = transform_rail_shape(s, rotation, mirror) {
                                out.set_property(key.clone(), mapped).expect("valid key");
                            } else {
                                warnings.push(ToolWarning::new(
                                    Some(at),
                                    Some(key.clone()),
                                    format!(
                                        "unrecognized rail shape '{s}' on '{}' preserved without transformation",
                                        state.id()
                                    ),
                                ));
                                out.set_property(key.clone(), value.clone())
                                    .expect("valid key");
                            }
                        }
                        _ => {
                            warnings.push(ToolWarning::new(
                                Some(at),
                                Some(key.clone()),
                                format!(
                                    "non-string rail shape '{value}' on '{}' preserved without guessing",
                                    state.id()
                                ),
                            ));
                            out.set_property(key.clone(), value.clone())
                                .expect("valid key");
                        }
                    }
                } else {
                    match value {
                        PropertyValue::String(s) if STAIR_SHAPES.contains(&s.as_str()) => {
                            let mapped = if reflects {
                                match s.as_str() {
                                    "inner_left" => "inner_right",
                                    "inner_right" => "inner_left",
                                    "outer_left" => "outer_right",
                                    "outer_right" => "outer_left",
                                    other => other,
                                }
                            } else {
                                s.as_str()
                            };
                            out.set_property(key.clone(), mapped).expect("valid key");
                        }
                        PropertyValue::String(s) => {
                            warnings.push(ToolWarning::new(
                                Some(at),
                                Some(key.clone()),
                                format!(
                                    "unrecognized shape '{s}' on '{}' preserved without transformation",
                                    state.id()
                                ),
                            ));
                            out.set_property(key.clone(), value.clone())
                                .expect("valid key");
                        }
                        _ => {
                            warnings.push(ToolWarning::new(
                                Some(at),
                                Some(key.clone()),
                                format!(
                                    "non-string shape '{value}' on '{}' preserved without guessing",
                                    state.id()
                                ),
                            ));
                            out.set_property(key.clone(), value.clone())
                                .expect("valid key");
                        }
                    }
                }
            }
            "hinge" => match value {
                PropertyValue::String(s) if reflects => {
                    let mapped = match s.as_str() {
                        "left" => "right",
                        "right" => "left",
                        other => other,
                    };
                    out.set_property(key.clone(), mapped).expect("valid key");
                }
                _ => {
                    out.set_property(key.clone(), value.clone())
                        .expect("valid key");
                }
            },
            "type" if matches!(state.id(), "minecraft:chest" | "minecraft:trapped_chest") => {
                match value {
                    PropertyValue::String(s) if reflects => {
                        let mapped = match s.as_str() {
                            "left" => "right",
                            "right" => "left",
                            other => other,
                        };
                        out.set_property(key.clone(), mapped).expect("valid key");
                    }
                    _ => {
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                }
            }
            "rotation" => match value {
                PropertyValue::String(s) if state.id().starts_with("minecraft:") => {
                    if let Some(mapped) = transform_text_rotation(s, rotation, mirror) {
                        out.set_property(key.clone(), mapped).expect("valid key");
                    } else {
                        warnings.push(ToolWarning::new(
                            Some(at),
                            Some(key.clone()),
                            format!(
                                "unsupported rotation value '{s}' on '{}' preserved without guessing",
                                state.id()
                            ),
                        ));
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                }
                _ => {
                    warnings.push(ToolWarning::new(
                        Some(at),
                        Some(key.clone()),
                        format!(
                            "numeric/unsupported directional property '{key}={value}' preserved without guessing"
                        ),
                    ));
                    out.set_property(key.clone(), value.clone())
                        .expect("valid key");
                }
            },
            "orientation" => match value {
                PropertyValue::String(s) if state.id().starts_with("minecraft:") => {
                    if let Some(mapped) = transform_orientation(s, rotation, mirror) {
                        out.set_property(key.clone(), mapped).expect("valid key");
                    } else {
                        warnings.push(ToolWarning::new(
                            Some(at),
                            Some(key.clone()),
                            format!(
                                "unrecognized orientation '{s}' on '{}' preserved without guessing",
                                state.id()
                            ),
                        ));
                        out.set_property(key.clone(), value.clone())
                            .expect("valid key");
                    }
                }
                _ => {
                    warnings.push(ToolWarning::new(
                        Some(at),
                        Some(key.clone()),
                        format!(
                            "unsupported orientation property '{key}={value}' preserved without guessing"
                        ),
                    ));
                    out.set_property(key.clone(), value.clone())
                        .expect("valid key");
                }
            },
            "facing_direction"
            | "cardinal_direction"
            | "weirdo_direction"
            | "direction"
            | "minecraft:cardinal_direction"
            | "minecraft:facing_direction" => {
                warnings.push(ToolWarning::new(
                    Some(at),
                    Some(key.clone()),
                    format!(
                        "numeric/unsupported directional property '{key}={value}' preserved without guessing"
                    ),
                ));
                out.set_property(key.clone(), value.clone())
                    .expect("valid key");
            }
            _ => {
                // Slabs (`type`/`half`) and non-directional properties remain unchanged.
                out.set_property(key.clone(), value.clone())
                    .expect("valid key");
            }
        }
    }

    for (k, v) in connections {
        out.set_property(k, v).expect("valid direction key");
    }

    (out, warnings)
}

/// Policy for overlapping cells generated by [`linear_array`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ArrayOverlapPolicy {
    /// Rejects the entire array with [`ToolError::ConflictingIntent`] if two
    /// instances write different states to the same coordinate.
    Reject,
    /// Keeps the state written by the earliest instance.
    KeepFirst,
    /// Keeps the state written by the latest instance.
    KeepLast,
}

/// Repeats `clipboard` `count` times starting at `base_anchor`, advancing by `step`
/// each repetition.
///
/// Validates `count >= 1`, checks coordinate overflow on every step, enforces
/// `overlap` policy, rejects out-of-bounds/unknown destinations, and returns a
/// deduplicated canonical [`IntentBatch`] with touched pages and warnings.
#[allow(clippy::too_many_arguments)]
pub fn linear_array<F>(
    clipboard: &Clipboard,
    base_anchor: [i32; 3],
    count: usize,
    step: [i32; 3],
    options: PasteOptions,
    overlap: ArrayOverlapPolicy,
    budget: Budget,
    read: F,
) -> Result<IntentBatch, ToolError>
where
    F: FnMut([i32; 3]) -> Option<BlockState>,
{
    linear_array_cancellable(
        clipboard,
        base_anchor,
        count,
        step,
        options,
        overlap,
        budget,
        read,
        || false,
    )
}

/// Cancellation is checked during expansion and output collection.
#[allow(clippy::too_many_arguments)]
pub fn linear_array_cancellable<F>(
    clipboard: &Clipboard,
    base_anchor: [i32; 3],
    count: usize,
    step: [i32; 3],
    options: PasteOptions,
    overlap: ArrayOverlapPolicy,
    budget: Budget,
    mut read: F,
    mut is_cancelled: impl FnMut() -> bool,
) -> Result<IntentBatch, ToolError>
where
    F: FnMut([i32; 3]) -> Option<BlockState>,
{
    if count == 0 {
        return Err(ToolError::InvalidParameter {
            message: String::from("linear_array count must be >= 1"),
        });
    }
    let total_entries = (clipboard.entries.len() as u128) * (count as u128);
    if total_entries == 0 {
        return Ok(IntentBatch::default());
    }
    if total_entries > budget.max_scanned as u128 {
        return Err(ToolError::ScanBudgetExceeded {
            limit: budget.max_scanned,
            requested: total_entries,
        });
    }

    let mut planned: BTreeMap<[i32; 3], BlockState> = BTreeMap::new();
    let mut originals: BTreeMap<[i32; 3], BlockState> = BTreeMap::new();
    let mut warnings = Vec::new();
    let mut scanned = 0usize;

    for i in 0..count {
        let mut anchor = [0i32; 3];
        for axis in 0..3 {
            let delta = (i as i128).checked_mul(i128::from(step[axis])).ok_or(
                ToolError::CoordinateOverflow {
                    operation: "linear_array",
                    at: base_anchor,
                },
            )?;
            let next = i128::from(base_anchor[axis]).checked_add(delta).ok_or(
                ToolError::CoordinateOverflow {
                    operation: "linear_array",
                    at: base_anchor,
                },
            )?;
            anchor[axis] = i32::try_from(next).map_err(|_| ToolError::CoordinateOverflow {
                operation: "linear_array",
                at: base_anchor,
            })?;
        }

        for entry in &clipboard.entries {
            if is_cancelled() {
                return Err(ToolError::Cancelled { scanned });
            }
            if !options.include_air && entry.state.is_air() {
                continue;
            }
            scanned += 1;
            let dst = options.transform.apply_to_world(anchor, entry.offset)?;
            if let Some(bounds) = options.bounds
                && !bounds.contains(dst)
            {
                return Err(ToolError::OutOfBounds { at: dst, bounds });
            }

            let current = if let Some(orig) = originals.get(&dst) {
                orig.clone()
            } else {
                let Some(loaded) = read(dst) else {
                    return Err(ToolError::UnknownBlock { at: dst });
                };
                originals.insert(dst, loaded.clone());
                loaded
            };
            if options.only_into_air && !current.is_air() {
                continue;
            }

            let (transformed, mut entry_warnings) = transform_block_state(
                &entry.state,
                options.transform.rotation,
                options.transform.mirror,
                dst,
            );
            warnings.append(&mut entry_warnings);

            if let Some(existing) = planned.get(&dst) {
                match overlap {
                    ArrayOverlapPolicy::Reject => {
                        if existing != &transformed {
                            return Err(ToolError::ConflictingIntent { at: dst });
                        }
                    }
                    ArrayOverlapPolicy::KeepFirst => {}
                    ArrayOverlapPolicy::KeepLast => {
                        planned.insert(dst, transformed);
                    }
                }
            } else {
                planned.insert(dst, transformed);
            }
        }
    }

    let mut intents = Vec::new();
    let mut matched = 0usize;
    let mut unchanged = 0usize;
    for (at, next_state) in planned {
        if is_cancelled() {
            return Err(ToolError::Cancelled { scanned });
        }
        matched += 1;
        let orig = originals.get(&at).expect("recorded original");
        if *orig == next_state {
            unchanged += 1;
            continue;
        }
        if intents.len() >= budget.max_output {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: (intents.len() as u128) + 1,
            });
        }
        intents.push(Intent {
            at,
            state: next_state,
        });
    }

    Ok(build_batch(intents, scanned, matched, unchanged, warnings))
}
