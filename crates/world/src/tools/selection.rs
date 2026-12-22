//! Compact paged-bitmap 3D voxel selection, boolean operations, and box shells.
//!
//! Internally stored as `BTreeMap<[i32; 3], Box<[u64; 64]>>` (512 bytes per touched
//! `16 x 16 x 16` page). Empty pages are never retained, and iteration is always
//! in canonical page-then-local order (`x + 16 * z + 256 * y`).

use std::collections::BTreeMap;

use crate::grid::{PAGE_VOLUME, join, split};
use crate::tools::{Box3i, Budget, ToolError};

const BITMAP_WORDS: usize = PAGE_VOLUME / 64;

fn word_and_bit(index: u16) -> (usize, u64) {
    let idx = usize::from(index);
    (idx / 64, 1u64 << (idx % 64))
}

fn page_count_bits(words: &[u64; BITMAP_WORDS]) -> usize {
    words.iter().map(|w| w.count_ones() as usize).sum()
}

/// Compact sparse set of world voxel coordinates `[x, y, z]`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Selection {
    pages: BTreeMap<[i32; 3], Box<[u64; BITMAP_WORDS]>>,
    len: usize,
}

impl Selection {
    /// Creates an empty selection with zero heap allocations.
    pub const fn empty() -> Self {
        Self {
            pages: BTreeMap::new(),
            len: 0,
        }
    }

    /// Returns `true` if the selection contains no coordinates.
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Returns the number of unique selected coordinates.
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Returns the number of distinct `16 x 16 x 16` pages containing at least one voxel.
    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    /// Returns `true` if `at` is contained in this selection.
    pub fn contains(&self, at: [i32; 3]) -> bool {
        let (page, idx) = split(at);
        let Some(words) = self.pages.get(&page) else {
            return false;
        };
        let (word, mask) = word_and_bit(idx);
        (words[word] & mask) != 0
    }

    /// Inserts `at` into the selection. Returns `true` if it was newly inserted.
    pub fn insert(&mut self, at: [i32; 3]) -> bool {
        let (page, idx) = split(at);
        let words = self
            .pages
            .entry(page)
            .or_insert_with(|| Box::new([0u64; BITMAP_WORDS]));
        let (word, mask) = word_and_bit(idx);
        if (words[word] & mask) != 0 {
            return false;
        }
        words[word] |= mask;
        self.len += 1;
        true
    }

    /// Inserts `at` while enforcing `max_output`. Returns `Ok(true)` if newly inserted.
    pub fn insert_checked(&mut self, at: [i32; 3], max_output: usize) -> Result<bool, ToolError> {
        if self.contains(at) {
            return Ok(false);
        }
        if self.len >= max_output {
            return Err(ToolError::OutputBudgetExceeded {
                limit: max_output,
                requested: (self.len as u128) + 1,
            });
        }
        Ok(self.insert(at))
    }

    /// Removes `at` from the selection, reclaiming the page bitmap if it becomes empty.
    pub fn remove(&mut self, at: [i32; 3]) -> bool {
        let (page, idx) = split(at);
        let Some(words) = self.pages.get_mut(&page) else {
            return false;
        };
        let (word, mask) = word_and_bit(idx);
        if (words[word] & mask) == 0 {
            return false;
        }
        words[word] &= !mask;
        self.len -= 1;
        if words.iter().all(|&w| w == 0) {
            self.pages.remove(&page);
        }
        true
    }

    /// Returns the tightest closed [`Box3i`] enclosing all selected coordinates, or `None` if empty.
    pub fn bounds(&self) -> Option<Box3i> {
        let mut iter = self.iter();
        let first = iter.next()?;
        let mut min = first;
        let mut max = first;
        for at in iter {
            for axis in 0..3 {
                min[axis] = min[axis].min(at[axis]);
                max[axis] = max[axis].max(at[axis]);
            }
        }
        Some(Box3i::from_corners(min, max))
    }

    /// Iterates covered page coordinates `[px, py, pz]` in lexicographic order.
    pub fn pages(&self) -> impl Iterator<Item = [i32; 3]> + '_ {
        self.pages.keys().copied()
    }

    /// Iterates all selected world coordinates in canonical page-then-local order.
    pub fn iter(&self) -> SelectionIter<'_> {
        let mut pages = self.pages.iter();
        let current = pages.next().map(|(&page, words)| (page, words.as_slice()));
        SelectionIter {
            pages,
            cur_page: current.map(|(p, _)| p).unwrap_or([0; 3]),
            cur_words: current.map(|(_, w)| w).unwrap_or(&[]),
            word_idx: 0,
            word_bits: current.and_then(|(_, w)| w.first().copied()).unwrap_or(0),
        }
    }

    /// Builds a selection containing every voxel in `bounds` after pre-checking `budget`.
    pub fn from_box(bounds: Box3i, budget: Budget) -> Result<Self, ToolError> {
        let vol = bounds.check_scan_budget(budget.max_scanned)?;
        if vol > budget.max_output {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: vol as u128,
            });
        }
        let mut sel = Self::empty();
        for at in bounds.iter_canonical() {
            sel.insert(at);
        }
        Ok(sel)
    }

    /// Builds a deduplicated selection from an arbitrary coordinate iterator.
    pub fn from_coords<I>(coords: I, budget: Budget) -> Result<Self, ToolError>
    where
        I: IntoIterator<Item = [i32; 3]>,
    {
        let mut sel = Self::empty();
        let mut scanned = 0usize;
        for at in coords {
            scanned += 1;
            if scanned > budget.max_scanned {
                return Err(ToolError::ScanBudgetExceeded {
                    limit: budget.max_scanned,
                    requested: scanned as u128,
                });
            }
            sel.insert_checked(at, budget.max_output)?;
        }
        Ok(sel)
    }

    /// Returns the union (`self ∪ other`) bounded by `max_output`.
    pub fn union(&self, other: &Self, max_output: usize) -> Result<Self, ToolError> {
        let mut pages = BTreeMap::new();
        let mut total = 0usize;
        for (&page, words) in &self.pages {
            let mut merged = **words;
            if let Some(other_words) = other.pages.get(&page) {
                for (dst, src) in merged.iter_mut().zip(other_words.iter()) {
                    *dst |= *src;
                }
            }
            total += page_count_bits(&merged);
            if total > max_output {
                return Err(ToolError::OutputBudgetExceeded {
                    limit: max_output,
                    requested: total as u128,
                });
            }
            pages.insert(page, Box::new(merged));
        }
        for (&page, words) in &other.pages {
            if pages.contains_key(&page) {
                continue;
            }
            total += page_count_bits(words);
            if total > max_output {
                return Err(ToolError::OutputBudgetExceeded {
                    limit: max_output,
                    requested: total as u128,
                });
            }
            pages.insert(page, words.clone());
        }
        Ok(Self { pages, len: total })
    }

    /// Returns the intersection (`self ∩ other`).
    pub fn intersection(&self, other: &Self) -> Self {
        let (small, large) = if self.pages.len() <= other.pages.len() {
            (self, other)
        } else {
            (other, self)
        };
        let mut pages = BTreeMap::new();
        let mut total = 0usize;
        for (&page, s_words) in &small.pages {
            let Some(l_words) = large.pages.get(&page) else {
                continue;
            };
            let mut out = [0u64; BITMAP_WORDS];
            let mut count = 0usize;
            for i in 0..BITMAP_WORDS {
                let w = s_words[i] & l_words[i];
                out[i] = w;
                count += w.count_ones() as usize;
            }
            if count > 0 {
                pages.insert(page, Box::new(out));
                total += count;
            }
        }
        Self { pages, len: total }
    }

    /// Returns the set difference (`self \ other`).
    pub fn difference(&self, other: &Self) -> Self {
        let mut pages = BTreeMap::new();
        let mut total = 0usize;
        for (&page, a_words) in &self.pages {
            let mut out = **a_words;
            if let Some(b_words) = other.pages.get(&page) {
                for i in 0..BITMAP_WORDS {
                    out[i] &= !b_words[i];
                }
            }
            let count = page_count_bits(&out);
            if count > 0 {
                pages.insert(page, Box::new(out));
                total += count;
            }
        }
        Self { pages, len: total }
    }

    /// Returns the symmetric difference (`self △ other`) bounded by `max_output`.
    pub fn symmetric_difference(&self, other: &Self, max_output: usize) -> Result<Self, ToolError> {
        let mut pages = BTreeMap::new();
        let mut total = 0usize;
        for (&page, a_words) in &self.pages {
            let mut out = **a_words;
            if let Some(b_words) = other.pages.get(&page) {
                for i in 0..BITMAP_WORDS {
                    out[i] ^= b_words[i];
                }
            }
            let count = page_count_bits(&out);
            if count > 0 {
                total += count;
                if total > max_output {
                    return Err(ToolError::OutputBudgetExceeded {
                        limit: max_output,
                        requested: total as u128,
                    });
                }
                pages.insert(page, Box::new(out));
            }
        }
        for (&page, b_words) in &other.pages {
            if self.pages.contains_key(&page) {
                continue;
            }
            let count = page_count_bits(b_words);
            if count > 0 {
                total += count;
                if total > max_output {
                    return Err(ToolError::OutputBudgetExceeded {
                        limit: max_output,
                        requested: total as u128,
                    });
                }
                pages.insert(page, b_words.clone());
            }
        }
        Ok(Self { pages, len: total })
    }

    /// Builds a hollow box shell of given `thickness` around all 6 faces of `bounds`.
    ///
    /// - `thickness == 0` produces an empty selection.
    /// - If `thickness` exceeds half the span of any axis (or size is `1`), the
    ///   interior collapses and the entire `bounds` is returned.
    pub fn box_shell(bounds: Box3i, thickness: u32, budget: Budget) -> Result<Self, ToolError> {
        if thickness == 0 {
            return Ok(Self::empty());
        }
        let t = i32::try_from(thickness).unwrap_or(i32::MAX);
        let inner = bounds.shrink([t, t, t])?;
        let out_vol = bounds.volume() - inner.map_or(0, Box3i::volume);
        if out_vol > budget.max_output as u128 {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: out_vol,
            });
        }
        let mut sel = Self::empty();
        let mut scanned = 0usize;
        for at in bounds.iter_canonical() {
            scanned += 1;
            if scanned > budget.max_scanned {
                return Err(ToolError::ScanBudgetExceeded {
                    limit: budget.max_scanned,
                    requested: scanned as u128,
                });
            }
            if !inner.is_some_and(|ib| ib.contains(at)) {
                sel.insert(at);
            }
        }
        Ok(sel)
    }

    /// Builds the four vertical walls of `bounds` (open top and bottom) with `thickness`.
    ///
    /// - `thickness == 0` produces an empty selection.
    /// - If `thickness` exceeds half the X or Z span, the entire `bounds` is returned.
    pub fn box_walls(bounds: Box3i, thickness: u32, budget: Budget) -> Result<Self, ToolError> {
        if thickness == 0 {
            return Ok(Self::empty());
        }
        let t = i32::try_from(thickness).unwrap_or(i32::MAX);
        let inner = bounds.shrink([t, 0, t])?;
        let out_vol = bounds.volume() - inner.map_or(0, Box3i::volume);
        if out_vol > budget.max_output as u128 {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: out_vol,
            });
        }
        let mut sel = Self::empty();
        let mut scanned = 0usize;
        for at in bounds.iter_canonical() {
            scanned += 1;
            if scanned > budget.max_scanned {
                return Err(ToolError::ScanBudgetExceeded {
                    limit: budget.max_scanned,
                    requested: scanned as u128,
                });
            }
            if !inner.is_some_and(|ib| ib.contains(at)) {
                sel.insert(at);
            }
        }
        Ok(sel)
    }

    /// Builds the 12 wireframe edges of `bounds` with `thickness`.
    ///
    /// A voxel belongs to the outline iff it lies within `thickness` voxels of at
    /// least two pairs of opposite box faces.
    /// - `thickness == 0` produces an empty selection.
    /// - If `thickness` exceeds half the span of two or more axes (or size is `1`),
    ///   the entire `bounds` is returned.
    pub fn box_outline(bounds: Box3i, thickness: u32, budget: Budget) -> Result<Self, ToolError> {
        if thickness == 0 {
            return Ok(Self::empty());
        }
        let t = u64::from(thickness);
        let min = bounds.min();
        let max = bounds.max();
        let is_edge = |at: [i32; 3]| -> bool {
            let mut near_axes = 0u8;
            for axis in 0..3 {
                let d_min = (at[axis] as i64 - min[axis] as i64) as u64;
                let d_max = (max[axis] as i64 - at[axis] as i64) as u64;
                if d_min < t || d_max < t {
                    near_axes += 1;
                }
            }
            near_axes >= 2
        };

        // Pre-flight upper bound using the three axis-aligned inner slabs.
        let size = bounds.size();
        let interior_x = size[0].saturating_sub(2 * t) as u128;
        let interior_y = size[1].saturating_sub(2 * t) as u128;
        let interior_z = size[2].saturating_sub(2 * t) as u128;
        let edge_x = (size[0] as u128) - interior_x;
        let edge_y = (size[1] as u128) - interior_y;
        let edge_z = (size[2] as u128) - interior_z;
        let exact_outline = edge_x * edge_y * (size[2] as u128)
            + edge_x * interior_y * edge_z
            + interior_x * edge_y * edge_z;
        if exact_outline > budget.max_output as u128 {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: exact_outline,
            });
        }

        let mut sel = Self::empty();
        let mut scanned = 0usize;
        for at in bounds.iter_canonical() {
            scanned += 1;
            if scanned > budget.max_scanned {
                return Err(ToolError::ScanBudgetExceeded {
                    limit: budget.max_scanned,
                    requested: scanned as u128,
                });
            }
            if is_edge(at) {
                sel.insert(at);
            }
        }
        Ok(sel)
    }
}

/// Canonical page-then-local iterator over a [`Selection`].
pub struct SelectionIter<'a> {
    pages: std::collections::btree_map::Iter<'a, [i32; 3], Box<[u64; BITMAP_WORDS]>>,
    cur_page: [i32; 3],
    cur_words: &'a [u64],
    word_idx: usize,
    word_bits: u64,
}

impl Iterator for SelectionIter<'_> {
    type Item = [i32; 3];

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.word_bits != 0 {
                let bit = self.word_bits.trailing_zeros() as usize;
                self.word_bits &= self.word_bits - 1;
                let local_idx = (self.word_idx * 64 + bit) as u16;
                return join(self.cur_page, local_idx);
            }
            self.word_idx += 1;
            if self.word_idx < self.cur_words.len() {
                self.word_bits = self.cur_words[self.word_idx];
                continue;
            }
            let (&next_page, next_words) = self.pages.next()?;
            self.cur_page = next_page;
            self.cur_words = next_words.as_slice();
            self.word_idx = 0;
            self.word_bits = self.cur_words[0];
        }
    }
}
