//! Generic page-local palette and paletted page storage.
//!
//! Palette IDs are only meaningful within the [`Palette`] or [`PalettedPage`]
//! that issued them. Logical equality of [`PalettedPage`] compares the value
//! stored at each slot, never internal palette numbering.

use std::collections::{BTreeMap, HashMap};
use std::error::Error;
use std::fmt;
use std::hash::Hash;
use std::mem::size_of;

use crate::grid::PAGE_VOLUME;

/// Number of `u64` words required for the 4096-bit known-cell mask (`4096 / 64 == 64`).
pub const KNOWN_MASK_WORDS: usize = PAGE_VOLUME / 64;

fn expected_bit_width(palette_len: usize) -> u8 {
    if palette_len <= 1 {
        0
    } else {
        (palette_len - 1).ilog2() as u8 + 1
    }
}

/// Errors returned by [`PalettedPage::apply_batch`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BatchError {
    /// At least one update referenced a slot index outside `0..PAGE_VOLUME`.
    IndexOutOfBounds { index: u16 },
    /// Two updates in the same batch targeted the same slot with different values.
    ConflictingIndex { index: u16 },
}

impl fmt::Display for BatchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::IndexOutOfBounds { index } => write!(
                f,
                "batch update slot index {index} is out of range (expected 0..{PAGE_VOLUME})"
            ),
            Self::ConflictingIndex { index } => write!(
                f,
                "batch update contains conflicting target values for slot index {index}"
            ),
        }
    }
}

impl Error for BatchError {}

/// Errors returned when restoring a [`PalettedPage`] from an in-memory snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SnapshotError {
    /// The snapshot did not contain exactly `PAGE_VOLUME` (4096) slots.
    InvalidSlotCount { expected: usize, actual: usize },
    /// The snapshot palette exceeded `PAGE_VOLUME` (4096) entries.
    TooManyPaletteEntries { max: usize, actual: usize },
    /// Two entries in the snapshot palette were equal.
    DuplicatePaletteEntry { first_id: u16, duplicate_id: u16 },
    /// A slot referenced a palette ID greater than or equal to the palette length.
    DanglingPaletteId {
        slot: u16,
        id: u16,
        palette_len: usize,
    },
    /// The packed snapshot `bit_width` did not match the canonical width for its palette length.
    InvalidBitWidth {
        expected: u8,
        actual: u8,
        palette_len: usize,
    },
    /// The packed snapshot `known_mask` did not contain exactly [`KNOWN_MASK_WORDS`] words.
    InvalidKnownMaskLen { expected: usize, actual: usize },
    /// The packed snapshot `packed_indices` length did not match `KNOWN_MASK_WORDS * bit_width`.
    InvalidPackedDataLen { expected: usize, actual: usize },
}

impl fmt::Display for SnapshotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSlotCount { expected, actual } => {
                write!(
                    f,
                    "invalid snapshot slot count: expected {expected}, got {actual}"
                )
            }
            Self::TooManyPaletteEntries { max, actual } => {
                write!(
                    f,
                    "snapshot palette has too many entries: max {max}, got {actual}"
                )
            }
            Self::DuplicatePaletteEntry {
                first_id,
                duplicate_id,
            } => write!(
                f,
                "duplicate palette entry in snapshot at IDs {first_id} and {duplicate_id}"
            ),
            Self::DanglingPaletteId {
                slot,
                id,
                palette_len,
            } => write!(
                f,
                "slot {slot} references out-of-range palette ID {id} (palette len {palette_len})"
            ),
            Self::InvalidBitWidth {
                expected,
                actual,
                palette_len,
            } => write!(
                f,
                "invalid packed bit_width {actual} for palette len {palette_len} (expected {expected})"
            ),
            Self::InvalidKnownMaskLen { expected, actual } => write!(
                f,
                "invalid known_mask length: expected {expected} u64 words, got {actual}"
            ),
            Self::InvalidPackedDataLen { expected, actual } => write!(
                f,
                "invalid packed_indices length: expected {expected} u64 words, got {actual}"
            ),
        }
    }
}

impl Error for SnapshotError {}

/// Canonical in-memory snapshot of a [`PalettedPage`].
///
/// Palette entries are ordered by first occurrence when scanning slot indices
/// `0..PAGE_VOLUME` in ascending order, excluding unreferenced entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageSnapshot<T> {
    /// Canonical table of active distinct states.
    pub palette: Vec<T>,
    /// Exactly `PAGE_VOLUME` (4096) local palette indices (`None` for unknown cells).
    pub slots: Vec<Option<u16>>,
}

/// Bit-packed in-memory representation of a [`PalettedPage`].
///
/// # Bit Layout
///
/// - `known_mask`: [`KNOWN_MASK_WORDS`] (64) `u64` words storing 4096 bits,
///   LSB-first. Slot `i` is known iff `(known_mask[i / 64] >> (i % 64)) & 1 == 1`.
/// - `bit_width`: canonical width from [`Palette::bit_width`] (`0` when
///   `palette.len() <= 1`, otherwise `(palette.len() - 1).ilog2() as u8 + 1`,
///   up to `12`).
/// - `packed_indices`: contiguous LSB-first bitstream across `u64` boundaries,
///   containing exactly `KNOWN_MASK_WORDS * bit_width` words (`0` words when
///   `bit_width == 0`). A value crossing a `u64` boundary stores its low bits
///   in the high bits of `packed_indices[w]` and its high bits in the low bits
///   of `packed_indices[w + 1]`. Unknown slots are written as `0`.
///
/// Palette IDs are strictly local to this snapshot and must never be reused
/// across pages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackedPageSnapshot<T> {
    /// Canonical table of active distinct states.
    pub palette: Vec<T>,
    /// 4096-bit LSB-first known-slot bitmask (64 `u64` words).
    pub known_mask: Vec<u64>,
    /// Canonical bit width per packed index (`0..=12`).
    pub bit_width: u8,
    /// Tightly packed LSB-first local palette indices across `u64` boundaries.
    pub packed_indices: Vec<u64>,
}

impl<T> PackedPageSnapshot<T> {
    /// Returns the total byte size of the `known_mask` and `packed_indices`
    /// buffers (excluding the `palette` entries and `Vec` headers).
    pub fn index_byte_len(&self) -> usize {
        (self.known_mask.len() + self.packed_indices.len()) * size_of::<u64>()
    }
}

/// Error returned when a local slot index is outside `0..PAGE_VOLUME`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageIndexError {
    /// The invalid local slot index supplied by the caller.
    pub index: u16,
}

impl fmt::Display for PageIndexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "page slot index {} is out of range (expected 0..{PAGE_VOLUME})",
            self.index
        )
    }
}

impl Error for PageIndexError {}

/// Deduplicated bidirectional table mapping values of type `T` to local `u16` IDs.
///
/// # Examples
///
/// ```
/// use owf_world::palette::Palette;
///
/// let mut palette = Palette::new();
/// let air_id = palette.intern("minecraft:air").unwrap();
/// let stone_id = palette.intern("minecraft:stone_bricks").unwrap();
/// assert_eq!(palette.intern("minecraft:air"), Some(air_id));
/// assert_ne!(air_id, stone_id);
/// assert_eq!(palette.get(stone_id), Some(&"minecraft:stone_bricks"));
/// assert_eq!(palette.bit_width(), 1);
/// ```
#[derive(Debug, Clone)]
pub struct Palette<T> {
    entries: Vec<T>,
    lookup: HashMap<T, u16>,
}

impl<T> Default for Palette<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T: PartialEq> PartialEq for Palette<T> {
    fn eq(&self, other: &Self) -> bool {
        self.entries == other.entries
    }
}

impl<T: Eq> Eq for Palette<T> {}

impl<T> Palette<T> {
    /// Creates an empty palette.
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
            lookup: HashMap::new(),
        }
    }

    /// Returns the number of unique entries stored in the palette.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if the palette contains no entries.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Returns the entry associated with `id`, or `None` if `id` is unassigned.
    pub fn get(&self, id: u16) -> Option<&T> {
        self.entries.get(usize::from(id))
    }

    /// Returns all entries in ID order.
    pub fn entries(&self) -> &[T] {
        &self.entries
    }

    /// Returns the minimum bit width needed to encode every current palette ID.
    ///
    /// A palette with 0 or 1 entries requires `0` bits (uniform page); 2 entries
    /// require `1` bit; 3–4 entries require `2` bits; 4096 entries require `12`
    /// bits.
    pub fn bit_width(&self) -> u8 {
        expected_bit_width(self.entries.len())
    }
}

impl<T: Eq + Hash> Palette<T> {
    /// Looks up the local ID for `value`, if it is already present.
    pub fn id_of(&self, value: &T) -> Option<u16> {
        self.lookup.get(value).copied()
    }
}

impl<T: Eq + Hash + Clone> Palette<T> {
    /// Inserts `value` if absent and returns its local `u16` ID.
    ///
    /// Returns `None` if the palette already holds `u16::MAX + 1` (65,536)
    /// distinct entries and `value` is not yet present.
    pub fn intern(&mut self, value: T) -> Option<u16> {
        if let Some(&id) = self.lookup.get(&value) {
            return Some(id);
        }
        let id = u16::try_from(self.entries.len()).ok()?;
        self.lookup.insert(value.clone(), id);
        self.entries.push(value);
        Some(id)
    }
}

/// Fixed-size `16 x 16 x 16` page storing deduplicated values via a local [`Palette`].
///
/// Missing slots are represented as `None`, distinct from any explicit value
/// such as `minecraft:air`. Equality compares the logical value of every slot,
/// ignoring palette ID assignment order and unreferenced palette entries.
///
/// # Examples
///
/// ```
/// use owf_world::block::BlockState;
/// use owf_world::grid::split;
/// use owf_world::palette::PalettedPage;
///
/// let mut page = PalettedPage::new();
/// let (_, index) = split([-1, 16, -17]);
/// assert_eq!(page.get(index), None);
///
/// let air = BlockState::air();
/// assert_eq!(page.insert(index, air.clone()).unwrap(), None);
/// assert_eq!(page.get(index), Some(&air));
///
/// assert_eq!(page.remove(index), Some(air));
/// assert!(page.is_empty());
/// ```
#[derive(Debug, Clone)]
pub struct PalettedPage<T> {
    palette: Palette<T>,
    ref_counts: Vec<u16>,
    active_states: usize,
    slots: Box<[Option<u16>]>,
    occupied: usize,
}

impl<T> Default for PalettedPage<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T: PartialEq> PartialEq for PalettedPage<T> {
    fn eq(&self, other: &Self) -> bool {
        if self.occupied != other.occupied {
            return false;
        }
        self.slots.iter().zip(&other.slots).all(|(a, b)| {
            let va = a.and_then(|id| self.palette.get(id));
            let vb = b.and_then(|id| other.palette.get(id));
            va == vb
        })
    }
}

impl<T: Eq> Eq for PalettedPage<T> {}

impl<T> PalettedPage<T> {
    /// Creates an empty paletted page with `PAGE_VOLUME` (4096) unset slots.
    pub fn new() -> Self {
        let mut slots = Vec::with_capacity(PAGE_VOLUME);
        slots.resize_with(PAGE_VOLUME, || None);
        Self {
            palette: Palette::new(),
            ref_counts: Vec::new(),
            active_states: 0,
            slots: slots.into_boxed_slice(),
            occupied: 0,
        }
    }

    /// Returns the number of occupied (known) slots in this page.
    pub fn len(&self) -> usize {
        self.occupied
    }

    /// Returns `true` if no slots in this page are occupied.
    pub fn is_empty(&self) -> bool {
        self.occupied == 0
    }

    /// Returns the number of distinct states currently referenced by at least
    /// one slot in this page.
    ///
    /// Unlike [`palette().len()`](Palette::len), this excludes retired entries
    /// that have not yet been reclaimed by [`compact`](Self::compact).
    pub fn active_state_count(&self) -> usize {
        self.active_states
    }

    /// Returns a shared reference to the page-local palette.
    ///
    /// Note that unreferenced entries may remain in the palette until
    /// [`compact`](Self::compact) is called (or triggered automatically at
    /// capacity). Use [`active_state_count`](Self::active_state_count) to query
    /// how many states are currently referenced by slots.
    pub fn palette(&self) -> &Palette<T> {
        &self.palette
    }

    /// Returns a shared reference to the value at local `index`, or `None` if
    /// unset or out of range.
    pub fn get(&self, index: u16) -> Option<&T> {
        self.try_get(index).ok().flatten()
    }

    /// Checked variant of [`get`](Self::get) that distinguishes out-of-range
    /// indices (`Err`) from valid unknown slots (`Ok(None)`).
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::palette::{PageIndexError, PalettedPage};
    ///
    /// let page: PalettedPage<u32> = PalettedPage::new();
    /// assert_eq!(page.try_get(0), Ok(None));
    /// assert_eq!(page.try_get(4096), Err(PageIndexError { index: 4096 }));
    /// ```
    pub fn try_get(&self, index: u16) -> Result<Option<&T>, PageIndexError> {
        let slot = self
            .slots
            .get(usize::from(index))
            .ok_or(PageIndexError { index })?;
        Ok(slot.and_then(|id| self.palette.get(id)))
    }
}

impl<T: Eq + Hash + Clone> PalettedPage<T> {
    /// Inserts or replaces the value at local `index`, returning the previous
    /// value if occupied.
    ///
    /// Returns [`PageIndexError`] if `index >= PAGE_VOLUME`. Writing an equal
    /// value to an already occupied slot leaves reference counts and active
    /// state counts unchanged. When the palette reaches `PAGE_VOLUME` entries
    /// and a brand-new value is inserted, [`compact`](Self::compact) runs
    /// automatically to reclaim unreferenced entries before interning.
    pub fn insert(&mut self, index: u16, value: T) -> Result<Option<T>, PageIndexError> {
        let idx = usize::from(index);
        if idx >= PAGE_VOLUME {
            return Err(PageIndexError { index });
        }

        // Fast path: writing the exact same state leaves counts and palette untouched.
        if let Some(old_id) = self.slots[idx]
            && let Some(existing) = self.palette.get(old_id)
            && *existing == value
        {
            return Ok(Some(existing.clone()));
        }

        let previous = if let Some(old_id) = self.slots[idx].take() {
            self.occupied -= 1;
            self.decrement_ref(old_id);
            self.palette.get(old_id).cloned()
        } else {
            None
        };

        let id = match self.palette.id_of(&value) {
            Some(existing) => {
                self.increment_ref(existing);
                existing
            }
            None => {
                if self.palette.len() >= PAGE_VOLUME {
                    self.compact();
                }
                let new_id = self
                    .palette
                    .intern(value)
                    .expect("compacted page has fewer than PAGE_VOLUME entries");
                self.ref_counts.push(1);
                self.active_states += 1;
                new_id
            }
        };

        self.slots[idx] = Some(id);
        self.occupied += 1;
        Ok(previous)
    }

    /// Removes and returns the value at local `index`, or `None` if unset or
    /// out of range.
    ///
    /// Unreferenced palette entries are retained until [`compact`](Self::compact)
    /// is called (or triggered automatically by [`insert`](Self::insert) at
    /// capacity).
    pub fn remove(&mut self, index: u16) -> Option<T> {
        self.try_remove(index).ok().flatten()
    }

    /// Checked variant of [`remove`](Self::remove) that distinguishes
    /// out-of-range indices (`Err`) from valid unknown slots (`Ok(None)`).
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::palette::{PageIndexError, PalettedPage};
    ///
    /// let mut page = PalettedPage::new();
    /// assert_eq!(page.try_remove(0), Ok(None));
    /// assert_eq!(page.try_remove(4096), Err(PageIndexError { index: 4096 }));
    /// page.insert(0, 42u32).unwrap();
    /// assert_eq!(page.try_remove(0), Ok(Some(42)));
    /// assert_eq!(page.active_state_count(), 0);
    /// ```
    pub fn try_remove(&mut self, index: u16) -> Result<Option<T>, PageIndexError> {
        let slot = self
            .slots
            .get_mut(usize::from(index))
            .ok_or(PageIndexError { index })?;
        let Some(id) = slot.take() else {
            return Ok(None);
        };
        self.occupied -= 1;
        self.decrement_ref(id);
        Ok(self.palette.get(id).cloned())
    }

    /// Rebuilds the local palette in ascending slot-index first-seen order with
    /// only currently referenced entries, remaps all occupied slots, and clears
    /// retired entries. Returns the number of reclaimed palette entries.
    pub fn compact(&mut self) -> usize {
        let old_len = self.palette.len();
        let old_palette = std::mem::take(&mut self.palette);
        let mut new_palette = Palette::new();
        let mut new_ref_counts = Vec::new();

        for slot in &mut self.slots {
            if let Some(old_id) = *slot {
                let value = old_palette
                    .get(old_id)
                    .expect("slot references valid palette entry")
                    .clone();
                let new_id = new_palette
                    .intern(value)
                    .expect("compacted page fits in u16 palette");
                let new_idx = usize::from(new_id);
                if new_idx == new_ref_counts.len() {
                    new_ref_counts.push(1);
                } else {
                    new_ref_counts[new_idx] += 1;
                }
                *slot = Some(new_id);
            }
        }

        let reclaimed = old_len - new_palette.len();
        self.palette = new_palette;
        self.ref_counts = new_ref_counts;
        self.active_states = self.palette.len();
        reclaimed
    }

    fn increment_ref(&mut self, id: u16) {
        let count = &mut self.ref_counts[usize::from(id)];
        if *count == 0 {
            self.active_states += 1;
        }
        *count += 1;
    }

    fn decrement_ref(&mut self, id: u16) {
        let count = &mut self.ref_counts[usize::from(id)];
        debug_assert!(*count > 0, "palette entry refcount underflow");
        *count -= 1;
        if *count == 0 {
            self.active_states -= 1;
        }
    }

    /// Atomically applies a batch of `(local_index, target_state)` updates.
    ///
    /// Duplicate entries targeting the same slot with equal values are
    /// deduplicated. If any index is out of bounds (`>= PAGE_VOLUME`) or two
    /// entries target the same slot with different values, the entire batch is
    /// rejected with no modifications. Returns the number of slots whose state
    /// actually changed.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::palette::PalettedPage;
    ///
    /// let mut page = PalettedPage::new();
    /// let changed = page.apply_batch([(0, Some(1u32)), (0, Some(1)), (1, None)])?;
    /// assert_eq!(changed, 1);
    /// assert_eq!(page.get(0), Some(&1));
    /// assert_eq!(page.get(1), None);
    /// # Ok::<(), owf_world::palette::BatchError>(())
    /// ```
    pub fn apply_batch<I>(&mut self, updates: I) -> Result<usize, BatchError>
    where
        I: IntoIterator<Item = (u16, Option<T>)>,
    {
        let mut plan: BTreeMap<u16, Option<T>> = BTreeMap::new();
        for (index, target) in updates {
            if usize::from(index) >= PAGE_VOLUME {
                return Err(BatchError::IndexOutOfBounds { index });
            }
            if let Some(existing) = plan.get(&index) {
                if *existing != target {
                    return Err(BatchError::ConflictingIndex { index });
                }
            } else {
                plan.insert(index, target);
            }
        }

        let mut changed = 0usize;
        for (index, target) in plan {
            let current = self.slots[usize::from(index)].and_then(|id| self.palette.get(id));
            if current == target.as_ref() {
                continue;
            }
            match target {
                Some(value) => {
                    let _ = self.insert(index, value);
                }
                None => {
                    let _ = self.try_remove(index);
                }
            }
            changed += 1;
        }

        Ok(changed)
    }

    /// Exports a canonical in-memory [`PageSnapshot`] of this page without
    /// mutating it.
    ///
    /// Active palette entries are ordered by first occurrence while scanning
    /// slot indices `0..PAGE_VOLUME` in ascending order; retired entries are
    /// omitted and unknown slots do not occupy palette capacity.
    pub fn to_snapshot(&self) -> PageSnapshot<T> {
        let mut palette = Vec::new();
        let mut lookup: HashMap<&T, u16> = HashMap::new();
        let mut slots = Vec::with_capacity(PAGE_VOLUME);

        for slot in &self.slots {
            match slot.and_then(|id| self.palette.get(id)) {
                None => slots.push(None),
                Some(value) => {
                    let id = if let Some(&existing) = lookup.get(value) {
                        existing
                    } else {
                        let new_id = u16::try_from(palette.len())
                            .expect("active page has at most PAGE_VOLUME entries");
                        lookup.insert(value, new_id);
                        palette.push(value.clone());
                        new_id
                    };
                    slots.push(Some(id));
                }
            }
        }

        PageSnapshot { palette, slots }
    }

    /// Reconstructs a [`PalettedPage`] from an in-memory [`PageSnapshot`].
    ///
    /// Rejects wrong slot counts, palettes exceeding `PAGE_VOLUME`, duplicate
    /// palette entries, and dangling slot IDs without panicking.
    pub fn from_snapshot(snapshot: PageSnapshot<T>) -> Result<Self, SnapshotError> {
        if snapshot.slots.len() != PAGE_VOLUME {
            return Err(SnapshotError::InvalidSlotCount {
                expected: PAGE_VOLUME,
                actual: snapshot.slots.len(),
            });
        }
        if snapshot.palette.len() > PAGE_VOLUME {
            return Err(SnapshotError::TooManyPaletteEntries {
                max: PAGE_VOLUME,
                actual: snapshot.palette.len(),
            });
        }

        let mut palette = Palette::new();
        for (raw_id, entry) in snapshot.palette.into_iter().enumerate() {
            let expected_id = raw_id as u16;
            if let Some(first_id) = palette.id_of(&entry) {
                return Err(SnapshotError::DuplicatePaletteEntry {
                    first_id,
                    duplicate_id: expected_id,
                });
            }
            palette
                .intern(entry)
                .expect("palette length already bounded by PAGE_VOLUME");
        }

        let palette_len = palette.len();
        let mut ref_counts = vec![0u16; palette_len];
        let mut slots = Vec::with_capacity(PAGE_VOLUME);
        let mut occupied = 0usize;

        for (slot_idx, slot) in snapshot.slots.into_iter().enumerate() {
            match slot {
                None => slots.push(None),
                Some(id) => {
                    if usize::from(id) >= palette_len {
                        return Err(SnapshotError::DanglingPaletteId {
                            slot: slot_idx as u16,
                            id,
                            palette_len,
                        });
                    }
                    ref_counts[usize::from(id)] += 1;
                    occupied += 1;
                    slots.push(Some(id));
                }
            }
        }

        let active_states = ref_counts.iter().filter(|&&c| c > 0).count();

        Ok(Self {
            palette,
            ref_counts,
            active_states,
            slots: slots.into_boxed_slice(),
            occupied,
        })
    }

    /// Exports a bit-packed in-memory [`PackedPageSnapshot`] using the
    /// canonical slot-order palette and [`Palette::bit_width`].
    pub fn to_packed_snapshot(&self) -> PackedPageSnapshot<T> {
        let snapshot = self.to_snapshot();
        let bit_width = expected_bit_width(snapshot.palette.len());
        let width = usize::from(bit_width);
        let mut known_mask = vec![0u64; KNOWN_MASK_WORDS];
        let mut packed_indices = vec![0u64; KNOWN_MASK_WORDS * width];

        for (i, slot) in snapshot.slots.iter().enumerate() {
            let Some(id) = *slot else {
                continue;
            };
            known_mask[i / 64] |= 1u64 << (i % 64);
            if width > 0 {
                let value = u64::from(id);
                let bit_pos = i * width;
                let word_idx = bit_pos / 64;
                let bit_offset = bit_pos % 64;
                packed_indices[word_idx] |= value << bit_offset;
                if bit_offset + width > 64 {
                    packed_indices[word_idx + 1] |= value >> (64 - bit_offset);
                }
            }
        }

        PackedPageSnapshot {
            palette: snapshot.palette,
            known_mask,
            bit_width,
            packed_indices,
        }
    }

    /// Reconstructs a [`PalettedPage`] from a [`PackedPageSnapshot`].
    ///
    /// Rejects malformed palette lengths, mask lengths, bit widths, packed data
    /// lengths, duplicate palette entries, and out-of-range decoded IDs without
    /// panicking.
    pub fn from_packed_snapshot(packed: PackedPageSnapshot<T>) -> Result<Self, SnapshotError> {
        let palette_len = packed.palette.len();
        if palette_len > PAGE_VOLUME {
            return Err(SnapshotError::TooManyPaletteEntries {
                max: PAGE_VOLUME,
                actual: palette_len,
            });
        }
        if packed.known_mask.len() != KNOWN_MASK_WORDS {
            return Err(SnapshotError::InvalidKnownMaskLen {
                expected: KNOWN_MASK_WORDS,
                actual: packed.known_mask.len(),
            });
        }
        let expected_bits = expected_bit_width(palette_len);
        if packed.bit_width != expected_bits {
            return Err(SnapshotError::InvalidBitWidth {
                expected: expected_bits,
                actual: packed.bit_width,
                palette_len,
            });
        }
        let width = usize::from(expected_bits);
        let expected_words = KNOWN_MASK_WORDS * width;
        if packed.packed_indices.len() != expected_words {
            return Err(SnapshotError::InvalidPackedDataLen {
                expected: expected_words,
                actual: packed.packed_indices.len(),
            });
        }

        let mask = if width == 0 {
            0u64
        } else {
            (1u64 << width) - 1
        };
        let mut slots = Vec::with_capacity(PAGE_VOLUME);

        for i in 0..PAGE_VOLUME {
            let known = (packed.known_mask[i / 64] >> (i % 64)) & 1 == 1;
            if !known {
                slots.push(None);
                continue;
            }
            let id = if width == 0 {
                0u16
            } else {
                let bit_pos = i * width;
                let word_idx = bit_pos / 64;
                let bit_offset = bit_pos % 64;
                let mut raw = packed.packed_indices[word_idx] >> bit_offset;
                if bit_offset + width > 64 {
                    raw |= packed.packed_indices[word_idx + 1] << (64 - bit_offset);
                }
                (raw & mask) as u16
            };
            if usize::from(id) >= palette_len {
                return Err(SnapshotError::DanglingPaletteId {
                    slot: i as u16,
                    id,
                    palette_len,
                });
            }
            slots.push(Some(id));
        }

        Self::from_snapshot(PageSnapshot {
            palette: packed.palette,
            slots,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{Palette, PalettedPage};
    use crate::grid::PAGE_VOLUME;

    #[test]
    fn palette_bit_width_matches_power_of_two_boundaries() {
        let mut palette = Palette::new();
        for (target_len, expected_bits) in [
            (0, 0),
            (1, 0),
            (2, 1),
            (3, 2),
            (4, 2),
            (5, 3),
            (16, 4),
            (17, 5),
            (4096, 12),
        ] {
            while palette.len() < target_len {
                let next = palette.len() as u32;
                assert!(palette.intern(next).is_some());
            }
            assert_eq!(palette.bit_width(), expected_bits, "len={target_len}");
        }
    }

    #[test]
    fn compact_reclaims_unused_entries_and_preserves_values() {
        let mut page = PalettedPage::new();
        page.insert(0, 10u32).unwrap();
        page.insert(1, 20u32).unwrap();
        page.insert(2, 30u32).unwrap();
        assert_eq!(page.palette().len(), 3);

        assert_eq!(page.remove(1), Some(20));
        assert_eq!(page.palette().len(), 3);

        assert_eq!(page.compact(), 1);
        assert_eq!(page.palette().len(), 2);
        assert_eq!(page.get(0), Some(&10));
        assert_eq!(page.get(1), None);
        assert_eq!(page.get(2), Some(&30));
        assert_eq!(page.compact(), 0);
    }

    #[test]
    fn insert_auto_compacts_at_page_volume_capacity() {
        let mut page = PalettedPage::new();
        for i in 0..PAGE_VOLUME {
            assert_eq!(page.insert(i as u16, i as u32).unwrap(), None);
        }
        assert_eq!(page.len(), PAGE_VOLUME);
        assert_eq!(page.palette().len(), PAGE_VOLUME);
        assert_eq!(page.palette().bit_width(), 12);

        // Overwriting slot 0 with a brand-new value must auto-compact first.
        assert_eq!(page.insert(0, 99_999u32).unwrap(), Some(0));
        assert_eq!(page.get(0), Some(&99_999));
        assert_eq!(page.palette().len(), PAGE_VOLUME);
        assert_eq!(page.active_state_count(), PAGE_VOLUME);
        assert_eq!(page.len(), PAGE_VOLUME);
    }

    #[test]
    fn refcounts_track_active_states_and_reactivate_retired_entries() {
        let mut page = PalettedPage::new();
        assert_eq!(page.active_state_count(), 0);
        assert_eq!(page.palette().len(), 0);

        page.insert(0, 1u32).unwrap();
        page.insert(1, 1u32).unwrap();
        page.insert(2, 2u32).unwrap();
        assert_eq!(page.active_state_count(), 2);
        assert_eq!(page.palette().len(), 2);

        // Same-value overwrite keeps counts unchanged.
        assert_eq!(page.insert(0, 1u32), Ok(Some(1)));
        assert_eq!(page.active_state_count(), 2);
        assert_eq!(page.len(), 3);

        // Removing the sole reference to `2` retires it without shrinking palette len.
        assert_eq!(page.try_remove(2), Ok(Some(2)));
        assert_eq!(page.active_state_count(), 1);
        assert_eq!(page.palette().len(), 2);

        // Reinserting retired `2` reuses its existing palette entry and reactivates it.
        assert_eq!(page.insert(3, 2u32), Ok(None));
        assert_eq!(page.active_state_count(), 2);
        assert_eq!(page.palette().len(), 2);
    }

    #[test]
    fn try_get_and_try_remove_distinguish_bounds_error_from_unknown() {
        let mut page: PalettedPage<u32> = PalettedPage::new();
        assert_eq!(page.try_get(0), Ok(None));
        assert_eq!(page.try_get(4095), Ok(None));
        assert!(page.try_get(4096).is_err());
        assert!(page.try_get(u16::MAX).is_err());

        assert_eq!(page.try_remove(0), Ok(None));
        assert!(page.try_remove(4096).is_err());
        assert!(page.try_remove(u16::MAX).is_err());
        assert_eq!(page.palette().len(), 0);
    }

    #[test]
    fn batch_is_atomic_deduplicates_and_rejects_conflicts() {
        let mut page = PalettedPage::new();
        page.insert(0, 10u32).unwrap();

        // Empty batch is a no-op.
        assert_eq!(page.apply_batch(Vec::<(u16, Option<u32>)>::new()), Ok(0));

        // Out-of-bounds rejects entire batch without mutation.
        assert_eq!(
            page.apply_batch([(1, Some(20)), (4096, Some(30))]),
            Err(super::BatchError::IndexOutOfBounds { index: 4096 })
        );
        assert_eq!(page.len(), 1);
        assert_eq!(page.get(1), None);

        // Conflicting updates for the same index reject entire batch without mutation.
        assert_eq!(
            page.apply_batch([(1, Some(20)), (2, Some(30)), (1, Some(21))]),
            Err(super::BatchError::ConflictingIndex { index: 1 })
        );
        assert_eq!(page.len(), 1);
        assert_eq!(page.get(1), None);
        assert_eq!(page.get(2), None);

        // Duplicate identical updates deduplicate; unchanged existing value is not counted.
        let changed = page
            .apply_batch([(0, Some(10)), (1, Some(20)), (1, Some(20)), (2, None)])
            .unwrap();
        assert_eq!(changed, 1);
        assert_eq!(page.len(), 2);
        assert_eq!(page.get(0), Some(&10));
        assert_eq!(page.get(1), Some(&20));
    }

    #[test]
    fn packed_snapshot_roundtrips_cross_word_bit_widths() {
        for palette_len in [0usize, 1, 2, 4, 8, 32, 256, 2048, 4096] {
            let mut page = PalettedPage::new();
            if palette_len > 0 {
                for i in 0..PAGE_VOLUME {
                    let value = (i % palette_len) as u32;
                    page.insert(i as u16, value).unwrap();
                }
            }

            let snap = page.to_snapshot();
            let packed = page.to_packed_snapshot();
            assert_eq!(packed.palette, snap.palette);

            let restored = PalettedPage::from_packed_snapshot(packed).unwrap();
            assert_eq!(restored, page);
            assert_eq!(restored.to_snapshot(), snap);
        }
    }
}
