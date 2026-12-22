//! 3D world coordinate paging conversion.
//!
//! Each page covers a `16 x 16 x 16` block cube (`PAGE_VOLUME == 4096`).
//! World coordinates use signed 32-bit integers `[x, y, z]` and split into
//! floor-divided page coordinates plus a local slot index ordered as
//! `x + 16 * z + 256 * y`.

use crate::{PAGE_EDGE, page_offset};

const PAGE_EDGE_USIZE: usize = PAGE_EDGE as usize;
const PAGE_EDGE_U16: u16 = PAGE_EDGE as u16;
const PAGE_LAYER_I32: i32 = PAGE_EDGE * PAGE_EDGE;
const PAGE_LAYER_U16: u16 = PAGE_EDGE_U16 * PAGE_EDGE_U16;

/// Number of block positions in a single `16 x 16 x 16` page.
pub const PAGE_VOLUME: usize = PAGE_EDGE_USIZE * PAGE_EDGE_USIZE * PAGE_EDGE_USIZE;

/// Splits a world block coordinate `[x, y, z]` into `(page, local_index)`.
///
/// Negative coordinates are divided with Euclidean (floor) division via
/// [`page_offset`]. The returned index follows `x + 16 * z + 256 * y` and is
/// always in `0..4096`.
///
/// # Examples
///
/// ```
/// use owf_world::grid::split;
///
/// assert_eq!(split([-1, 16, -17]), ([-1, 1, -2], 255));
/// assert_eq!(split([0, 0, 0]), ([0, 0, 0], 0));
/// ```
pub fn split(at: [i32; 3]) -> ([i32; 3], u16) {
    let (px, lx) = page_offset(at[0]);
    let (py, ly) = page_offset(at[1]);
    let (pz, lz) = page_offset(at[2]);
    let index = (lx + PAGE_EDGE * lz + PAGE_LAYER_I32 * ly) as u16;
    ([px, py, pz], index)
}

/// Reconstructs a world block coordinate `[x, y, z]` from `(page, local_index)`.
///
/// Returns `None` if `index >= PAGE_VOLUME` (4096) or if any resulting axis
/// would overflow or underflow `i32`.
///
/// # Examples
///
/// ```
/// use owf_world::grid::join;
///
/// assert_eq!(join([-1, 1, -2], 255), Some([-1, 16, -17]));
/// assert_eq!(join([0, 0, 0], 4096), None);
/// ```
pub fn join(page: [i32; 3], index: u16) -> Option<[i32; 3]> {
    if usize::from(index) >= PAGE_VOLUME {
        return None;
    }

    let lx = i32::from(index % PAGE_EDGE_U16);
    let lz = i32::from((index / PAGE_EDGE_U16) % PAGE_EDGE_U16);
    let ly = i32::from(index / PAGE_LAYER_U16);

    let x = page[0].checked_mul(PAGE_EDGE)?.checked_add(lx)?;
    let y = page[1].checked_mul(PAGE_EDGE)?.checked_add(ly)?;
    let z = page[2].checked_mul(PAGE_EDGE)?.checked_add(lz)?;

    Some([x, y, z])
}
