//! Validated Bedrock structure coordinate view and dual-layer indexing.
//!
//! Bedrock `.mcstructure` linearizes coordinates in Z-fastest order:
//! `index = z + size_z * (y + size_y * x)`.

use owf_world::tools::Box3i;

use crate::structure::{BedrockStructure, NbtValue, StructureError, StructureLimits};

/// Target layer inside a Bedrock `.mcstructure`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LayerTarget {
    /// Primary block layer (`block_indices[0]`).
    Primary,
    /// Secondary/extra layer (`block_indices[1]`, e.g. waterlogged water).
    Secondary,
}

impl LayerTarget {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Primary => "primary",
            Self::Secondary => "secondary",
        }
    }

    pub const fn index(self) -> usize {
        match self {
            Self::Primary => 0,
            Self::Secondary => 1,
        }
    }
}

/// Raw cell value inside a single layer (`-1` vs palette entry index).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CellValue {
    /// `-1` in `block_indices` (unspecified / structure does not touch this cell).
    Unspecified,
    /// Index into `palette.default.block_palette`.
    Palette(usize),
}

/// Snapshot of both layers at a single world coordinate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CellLayers {
    pub primary: CellValue,
    /// `None` if the structure only contains 1 layer.
    pub secondary: Option<CellValue>,
}

/// Validated metadata and linear layer indices cached on [`BedrockStructure`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StructureView {
    pub size: [i32; 3],
    pub origin: [i32; 3],
    pub bounds: Box3i,
    pub volume: usize,
    pub palette_len: usize,
    pub layers: Vec<Vec<i32>>,
}

fn read_int_triple(value: &NbtValue, path: &str) -> Result<[i32; 3], StructureError> {
    let NbtValue::List { elem_type, items } = value else {
        return Err(StructureError::InvalidStructure {
            path: path.to_owned(),
            message: String::from("expected TAG_List of TAG_Int"),
        });
    };
    if *elem_type != 3 || items.len() != 3 {
        return Err(StructureError::InvalidStructure {
            path: path.to_owned(),
            message: format!(
                "expected 3 ints, got elem_type={elem_type} len={}",
                items.len()
            ),
        });
    }
    let mut out = [0i32; 3];
    for (axis, item) in items.iter().enumerate() {
        let NbtValue::Int(v) = item else {
            return Err(StructureError::InvalidStructure {
                path: path.to_owned(),
                message: String::from("expected TAG_Int element"),
            });
        };
        out[axis] = *v;
    }
    Ok(out)
}

pub(crate) fn parse_structure_view(
    size_val: &NbtValue,
    origin_val: Option<&NbtValue>,
    structure_entries: &[(String, NbtValue)],
    limits: StructureLimits,
) -> Result<StructureView, StructureError> {
    let size = read_int_triple(size_val, "size")?;
    for (axis, &s) in size.iter().enumerate() {
        if s < 1 || s > limits.max_side {
            return Err(StructureError::InvalidStructure {
                path: format!("size[{axis}]"),
                message: format!("side length {s} outside 1..={}", limits.max_side),
            });
        }
    }

    let vol_u128 = (size[0] as u128) * (size[1] as u128) * (size[2] as u128);
    if vol_u128 > limits.max_volume as u128 {
        return Err(StructureError::NbtLimitExceeded {
            kind: "structure volume",
            limit: limits.max_volume,
            actual: vol_u128,
        });
    }
    let volume = vol_u128 as usize;

    let origin = match origin_val {
        Some(v) => read_int_triple(v, "structure_world_origin")?,
        None => [0, 0, 0],
    };

    let mut max_corner = [0i32; 3];
    for axis in 0..3 {
        let span = size[axis] - 1;
        max_corner[axis] =
            origin[axis]
                .checked_add(span)
                .ok_or(StructureError::CoordinateOverflow {
                    operation: "structure bounds",
                    at: origin,
                })?;
    }
    let bounds = Box3i::new(origin, max_corner).map_err(|_| StructureError::InvalidStructure {
        path: String::from("size"),
        message: String::from("computed bounds are inverted"),
    })?;

    let find = |key: &str| {
        structure_entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    };

    let palette_list = find("palette")
        .and_then(|p| p.field("default"))
        .and_then(|d| d.field("block_palette"))
        .ok_or_else(|| StructureError::InvalidStructure {
            path: String::from("structure.palette.default.block_palette"),
            message: String::from("missing block_palette"),
        })?;

    let palette_len = match palette_list {
        NbtValue::List { elem_type, items } => {
            if !items.is_empty() && *elem_type != 10 {
                return Err(StructureError::InvalidStructure {
                    path: String::from("structure.palette.default.block_palette"),
                    message: format!("expected list of compounds, got elem_type={elem_type}"),
                });
            }
            if items.len() > limits.max_palette_len {
                return Err(StructureError::NbtLimitExceeded {
                    kind: "palette length",
                    limit: limits.max_palette_len,
                    actual: items.len() as u128,
                });
            }
            for (idx, item) in items.iter().enumerate() {
                if !matches!(item, NbtValue::Compound(_)) {
                    return Err(StructureError::InvalidStructure {
                        path: format!("structure.palette.default.block_palette[{idx}]"),
                        message: String::from("palette entry must be a compound"),
                    });
                }
            }
            items.len()
        }
        _ => {
            return Err(StructureError::InvalidStructure {
                path: String::from("structure.palette.default.block_palette"),
                message: String::from("expected TAG_List"),
            });
        }
    };

    let block_indices_tag =
        find("block_indices").ok_or_else(|| StructureError::InvalidStructure {
            path: String::from("structure.block_indices"),
            message: String::from("missing block_indices"),
        })?;

    let NbtValue::List {
        elem_type: layers_elem,
        items: layer_items,
    } = block_indices_tag
    else {
        return Err(StructureError::InvalidStructure {
            path: String::from("structure.block_indices"),
            message: String::from("expected TAG_List"),
        });
    };

    if *layers_elem != 9 || !(1..=2).contains(&layer_items.len()) {
        return Err(StructureError::UnsupportedFormat {
            message: format!(
                "expected 1 or 2 block_indices layers (elem_type=9), got elem_type={layers_elem} len={}",
                layer_items.len()
            ),
        });
    }

    let mut layers = Vec::with_capacity(layer_items.len());
    for (layer_idx, layer_tag) in layer_items.iter().enumerate() {
        let NbtValue::List {
            elem_type,
            items: idx_items,
        } = layer_tag
        else {
            return Err(StructureError::InvalidStructure {
                path: format!("structure.block_indices[{layer_idx}]"),
                message: String::from("layer must be TAG_List of TAG_Int"),
            });
        };
        if *elem_type != 3 || idx_items.len() != volume {
            return Err(StructureError::InvalidStructure {
                path: format!("structure.block_indices[{layer_idx}]"),
                message: format!(
                    "expected {volume} TAG_Int entries, got elem_type={elem_type} len={}",
                    idx_items.len()
                ),
            });
        }
        let mut indices = Vec::with_capacity(volume);
        for (i, item) in idx_items.iter().enumerate() {
            let NbtValue::Int(raw) = item else {
                return Err(StructureError::InvalidStructure {
                    path: format!("structure.block_indices[{layer_idx}][{i}]"),
                    message: String::from("expected TAG_Int"),
                });
            };
            if *raw < -1 || (*raw >= 0 && (*raw as usize) >= palette_len) {
                return Err(StructureError::InvalidPaletteIndex {
                    index: *raw,
                    palette_len,
                    at: index_to_world_raw(origin, size, i).ok(),
                });
            }
            indices.push(*raw);
        }
        layers.push(indices);
    }

    Ok(StructureView {
        size,
        origin,
        bounds,
        volume,
        palette_len,
        layers,
    })
}

pub(crate) fn world_to_index_raw(
    origin: [i32; 3],
    size: [i32; 3],
    at: [i32; 3],
) -> Result<usize, StructureError> {
    let max_corner = [
        origin[0]
            .checked_add(size[0] - 1)
            .ok_or(StructureError::CoordinateOverflow {
                operation: "world_to_index",
                at,
            })?,
        origin[1]
            .checked_add(size[1] - 1)
            .ok_or(StructureError::CoordinateOverflow {
                operation: "world_to_index",
                at,
            })?,
        origin[2]
            .checked_add(size[2] - 1)
            .ok_or(StructureError::CoordinateOverflow {
                operation: "world_to_index",
                at,
            })?,
    ];
    for axis in 0..3 {
        if at[axis] < origin[axis] || at[axis] > max_corner[axis] {
            return Err(StructureError::OutOfBounds {
                at,
                min: origin,
                max: max_corner,
            });
        }
    }
    let lx = (i64::from(at[0]) - i64::from(origin[0])) as usize;
    let ly = (i64::from(at[1]) - i64::from(origin[1])) as usize;
    let lz = (i64::from(at[2]) - i64::from(origin[2])) as usize;
    let sy = size[1] as usize;
    let sz = size[2] as usize;
    Ok(lz + sz * (ly + sy * lx))
}

pub(crate) fn index_to_world_raw(
    origin: [i32; 3],
    size: [i32; 3],
    index: usize,
) -> Result<[i32; 3], StructureError> {
    let sy = size[1] as usize;
    let sz = size[2] as usize;
    let vol = (size[0] as usize)
        .checked_mul(sy)
        .and_then(|v| v.checked_mul(sz))
        .ok_or(StructureError::CoordinateOverflow {
            operation: "index_to_world",
            at: origin,
        })?;
    if index >= vol {
        return Err(StructureError::InvalidStructure {
            path: String::from("index"),
            message: format!("linear index {index} out of bounds (volume {vol})"),
        });
    }
    let lz = (index % sz) as i32;
    let rem = index / sz;
    let ly = (rem % sy) as i32;
    let lx = (rem / sy) as i32;
    Ok([origin[0] + lx, origin[1] + ly, origin[2] + lz])
}

impl BedrockStructure {
    /// Returns the structure dimensions `[size_x, size_y, size_z]`.
    pub const fn size(&self) -> [i32; 3] {
        self.view.size
    }

    /// Returns the world origin `[ox, oy, oz]`.
    pub const fn origin(&self) -> [i32; 3] {
        self.view.origin
    }

    /// Returns the closed world bounding box covered by this structure.
    pub const fn bounds(&self) -> Box3i {
        self.view.bounds
    }

    /// Returns the number of `block_indices` layers (`1` or `2`).
    pub fn layer_count(&self) -> usize {
        self.view.layers.len()
    }

    /// Returns the total voxel volume (`size_x * size_y * size_z`).
    pub const fn volume(&self) -> usize {
        self.view.volume
    }

    /// Converts a world coordinate to the Bedrock Z-fastest linear index.
    pub fn world_to_index(&self, at: [i32; 3]) -> Result<usize, StructureError> {
        world_to_index_raw(self.view.origin, self.view.size, at)
    }

    /// Converts a Bedrock Z-fastest linear index back to a world coordinate.
    pub fn index_to_world(&self, index: usize) -> Result<[i32; 3], StructureError> {
        index_to_world_raw(self.view.origin, self.view.size, index)
    }

    /// Queries both layers at `at`.
    pub fn get_cell(&self, at: [i32; 3]) -> Result<CellLayers, StructureError> {
        let idx = self.world_to_index(at)?;
        let to_val = |raw: i32| {
            if raw == -1 {
                CellValue::Unspecified
            } else {
                CellValue::Palette(raw as usize)
            }
        };
        let primary = to_val(self.view.layers[0][idx]);
        let secondary = self.view.layers.get(1).map(|l| to_val(l[idx]));
        Ok(CellLayers { primary, secondary })
    }

    /// Queries a single layer at `at`.
    pub fn get_layer(&self, at: [i32; 3], layer: LayerTarget) -> Result<CellValue, StructureError> {
        let cells = self.get_cell(at)?;
        match layer {
            LayerTarget::Primary => Ok(cells.primary),
            LayerTarget::Secondary => cells
                .secondary
                .ok_or(StructureError::LayerNotPresent { layer: "secondary" }),
        }
    }
}
