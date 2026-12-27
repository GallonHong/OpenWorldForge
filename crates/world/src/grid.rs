//! 3D world coordinate paging conversion and generic sparse paged storage.
//!
//! Each page covers a `16 x 16 x 16` block cube (`PAGE_VOLUME == 4096`).
//! World coordinates use signed 32-bit integers `[x, y, z]` and split into
//! floor-divided page coordinates plus a local slot index ordered as
//! `x + 16 * z + 256 * y`.

use std::collections::HashMap;
use std::sync::Arc;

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

#[derive(Debug, Clone, PartialEq, Eq)]
struct Page<T> {
    slots: Box<[Option<T>]>,
    occupied: usize,
}

impl<T> Page<T> {
    fn new() -> Self {
        let mut slots = Vec::with_capacity(PAGE_VOLUME);
        slots.resize_with(PAGE_VOLUME, || None);
        Self {
            slots: slots.into_boxed_slice(),
            occupied: 0,
        }
    }
}

/// Generic sparse 3D container organized into `16 x 16 x 16` pages.
///
/// Pages are allocated on demand upon [`insert`](Self::insert) and
/// automatically reclaimed when their last entry is removed. Missing cells
/// return `None`, keeping unknown/unpopulated positions distinct from any
/// caller-defined explicit value such as air (`Some(&0u8)`).
///
/// # Examples
///
/// ```
/// use owf_world::grid::SparseGrid;
///
/// let mut grid = SparseGrid::new();
/// assert_eq!(grid.get([0, 0, 0]), None);
///
/// // Explicit air is stored as a normal value and differs from a missing cell.
/// assert_eq!(grid.insert([0, 0, 0], 0u8), None);
/// assert_eq!(grid.get([0, 0, 0]), Some(&0u8));
///
/// // Replacing returns the previous value.
/// assert_eq!(grid.insert([0, 0, 0], 4u8), Some(0u8));
/// assert_eq!(grid.get([0, 0, 0]), Some(&4u8));
///
/// // Removing returns the previous value and reclaims the page once empty.
/// assert_eq!(grid.remove([0, 0, 0]), Some(4u8));
/// assert_eq!(grid.get([0, 0, 0]), None);
/// ```
#[derive(Debug)]
pub struct SparseGrid<T> {
    pages: HashMap<[i32; 3], Arc<Page<T>>>,
    // Only snapshotting() installs a copy-on-write function. Ordinary grids
    // can still own and return values that do not implement Clone.
    detach: Option<Detach<T>>,
}
type Detach<T> = fn(&mut Arc<Page<T>>) -> &mut Page<T>;

impl<T: PartialEq> PartialEq for SparseGrid<T> {
    fn eq(&self, other: &Self) -> bool {
        self.pages == other.pages
    }
}
impl<T: Eq> Eq for SparseGrid<T> {}

impl<T: Clone> Clone for SparseGrid<T> {
    fn clone(&self) -> Self {
        let pages = if self.detach.is_some() {
            self.pages.clone()
        } else {
            self.pages
                .iter()
                .map(|(&key, p)| (key, Arc::new((**p).clone())))
                .collect()
        };
        Self {
            pages,
            detach: self.detach,
        }
    }
}
impl<T: Clone> SparseGrid<T> {
    /// Snapshot clones initially share pages. Only writing a shared page
    /// copies its slots. Used for editor history, mesh and candidate volumes.
    pub fn snapshotting() -> Self {
        Self {
            pages: HashMap::new(),
            detach: Some(Arc::make_mut),
        }
    }
}

fn writable<T>(page: &mut Arc<Page<T>>, detach: Option<Detach<T>>) -> &mut Page<T> {
    match detach {
        Some(copy) => copy(page),
        None => Arc::get_mut(page).expect("ordinary grids never share their pages"),
    }
}

impl<T> Default for SparseGrid<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> SparseGrid<T> {
    /// Borrow one complete page for streaming, without a hash lookup per voxel.
    pub fn slots(&self, page: [i32; 3]) -> Option<&[Option<T>]> {
        self.pages.get(&page).map(|p| p.slots.as_ref())
    }

    /// Import one validated page. Missing entries remain unknown.
    pub fn replace_page(&mut self, page: [i32; 3], slots: Box<[Option<T>; PAGE_VOLUME]>) {
        let occupied = slots.iter().flatten().count();
        if occupied == 0 {
            self.pages.remove(&page);
        } else {
            self.pages.insert(page, Arc::new(Page { slots, occupied }));
        }
    }
    /// Creates an empty sparse grid with no allocated pages.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::grid::SparseGrid;
    ///
    /// let grid: SparseGrid<u32> = SparseGrid::new();
    /// assert_eq!(grid.get([0, 0, 0]), None);
    /// ```
    pub fn new() -> Self {
        Self {
            pages: HashMap::new(),
            detach: None,
        }
    }

    /// Returns a shared reference to the value at `at`, or `None` if unset.
    ///
    /// Reading from an unallocated page does not allocate memory.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::grid::SparseGrid;
    ///
    /// let mut grid = SparseGrid::new();
    /// assert_eq!(grid.get([-1, 16, -17]), None);
    /// grid.insert([-1, 16, -17], "stone");
    /// assert_eq!(grid.get([-1, 16, -17]), Some(&"stone"));
    /// ```
    pub fn get(&self, at: [i32; 3]) -> Option<&T> {
        let (page_coord, index) = split(at);
        let page = self.pages.get(&page_coord)?;
        page.slots[usize::from(index)].as_ref()
    }

    /// Inserts `value` at `at`, allocating the page on demand.
    ///
    /// Returns the previous value if the cell was already occupied, or `None`
    /// otherwise.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::grid::SparseGrid;
    ///
    /// let mut grid = SparseGrid::new();
    /// assert_eq!(grid.insert([1, 2, 3], 10), None);
    /// assert_eq!(grid.insert([1, 2, 3], 20), Some(10));
    /// assert_eq!(grid.get([1, 2, 3]), Some(&20));
    /// ```
    pub fn insert(&mut self, at: [i32; 3], value: T) -> Option<T> {
        let (page_coord, index) = split(at);
        let page = self
            .pages
            .entry(page_coord)
            .or_insert_with(|| Arc::new(Page::new()));
        let page = writable(page, self.detach);
        let slot = &mut page.slots[usize::from(index)];
        let previous = slot.replace(value);
        if previous.is_none() {
            page.occupied += 1;
        }
        previous
    }

    /// Removes and returns the value at `at`, or `None` if unset.
    ///
    /// Removing from an unallocated page does not allocate memory. When the
    /// last value in a page is removed, the empty page is immediately
    /// reclaimed.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::grid::SparseGrid;
    ///
    /// let mut grid = SparseGrid::new();
    /// grid.insert([0, 0, 0], 7);
    /// assert_eq!(grid.remove([0, 0, 0]), Some(7));
    /// assert_eq!(grid.remove([0, 0, 0]), None);
    /// ```
    pub fn remove(&mut self, at: [i32; 3]) -> Option<T> {
        let (page_coord, index) = split(at);
        let page = self.pages.get_mut(&page_coord)?;
        page.slots[usize::from(index)].as_ref()?;
        let page = writable(page, self.detach);
        let previous = page.slots[usize::from(index)].take()?;
        page.occupied -= 1;
        if page.occupied == 0 {
            self.pages.remove(&page_coord);
        }
        Some(previous)
    }

    #[cfg(test)]
    fn page_count(&self) -> usize {
        self.pages.len()
    }
}

#[cfg(test)]
mod tests {
    use super::SparseGrid;

    #[test]
    fn get_and_remove_on_missing_page_do_not_allocate() {
        let mut grid: SparseGrid<u8> = SparseGrid::new();
        assert_eq!(grid.page_count(), 0);

        assert_eq!(grid.get([0, 0, 0]), None);
        assert_eq!(grid.get([-1, 16, -17]), None);
        assert_eq!(grid.page_count(), 0);

        assert_eq!(grid.remove([0, 0, 0]), None);
        assert_eq!(grid.remove([-100, 50, -200]), None);
        assert_eq!(grid.page_count(), 0);
    }

    #[test]
    fn insert_allocates_one_page_per_distinct_page_coord() {
        let mut grid = SparseGrid::new();
        assert_eq!(grid.page_count(), 0);

        grid.insert([0, 0, 0], 1u8);
        grid.insert([15, 15, 15], 2u8);
        assert_eq!(grid.page_count(), 1);

        grid.insert([16, 0, 0], 3u8);
        assert_eq!(grid.page_count(), 2);

        grid.insert([-1, 0, 0], 4u8);
        assert_eq!(grid.page_count(), 3);
    }

    #[test]
    fn replace_does_not_inflate_occupied_count_or_leak_page() {
        let mut grid = SparseGrid::new();
        assert_eq!(grid.insert([3, 4, 5], 1u8), None);
        assert_eq!(grid.insert([3, 4, 5], 2u8), Some(1u8));
        assert_eq!(grid.insert([3, 4, 5], 3u8), Some(2u8));
        assert_eq!(grid.page_count(), 1);

        assert_eq!(grid.remove([3, 4, 5]), Some(3u8));
        assert_eq!(grid.page_count(), 0);
    }

    #[test]
    fn remove_last_entry_reclaims_empty_page() {
        let mut grid = SparseGrid::new();
        grid.insert([-1, 16, -17], 1u8);
        grid.insert([-2, 16, -17], 2u8);
        grid.insert([0, 0, 0], 3u8);
        assert_eq!(grid.page_count(), 2);

        // Removing a non-existent slot leaves occupied count and pages untouched.
        assert_eq!(grid.remove([-3, 16, -17]), None);
        assert_eq!(grid.page_count(), 2);

        // Removing one of two entries keeps the page alive.
        assert_eq!(grid.remove([-1, 16, -17]), Some(1u8));
        assert_eq!(grid.page_count(), 2);

        // Removing the last entry reclaims that page without affecting others.
        assert_eq!(grid.remove([-2, 16, -17]), Some(2u8));
        assert_eq!(grid.page_count(), 1);
        assert_eq!(grid.get([0, 0, 0]), Some(&3u8));

        // Removing the final entry across the grid leaves zero allocated pages.
        assert_eq!(grid.remove([0, 0, 0]), Some(3u8));
        assert_eq!(grid.page_count(), 0);
    }
}
