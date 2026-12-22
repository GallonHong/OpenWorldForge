//! Closed 3D integer bounding boxes and canonical page-ordered iteration.

use crate::PAGE_EDGE;
use crate::grid::split;
use crate::tools::ToolError;

/// Closed integer bounding box `[min, max]` where both endpoints are inclusive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Box3i {
    min: [i32; 3],
    max: [i32; 3],
}

/// Portion of a [`Box3i`] intersected with a single `16 x 16 x 16` page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSlice {
    /// Page coordinate `[px, py, pz]`.
    pub page: [i32; 3],
    /// Closed world bounding box inside `page`.
    pub bounds: Box3i,
}

impl Box3i {
    /// Strictly constructs a closed box, rejecting inverted bounds (`min[i] > max[i]`).
    pub fn new(min: [i32; 3], max: [i32; 3]) -> Result<Self, ToolError> {
        for axis in 0..3 {
            if min[axis] > max[axis] {
                return Err(ToolError::InvertedBounds { min, max });
            }
        }
        Ok(Self { min, max })
    }

    /// Constructs a normalized closed box from two arbitrary corners.
    pub fn from_corners(a: [i32; 3], b: [i32; 3]) -> Self {
        Self {
            min: [a[0].min(b[0]), a[1].min(b[1]), a[2].min(b[2])],
            max: [a[0].max(b[0]), a[1].max(b[1]), a[2].max(b[2])],
        }
    }

    /// Returns a 1x1x1 box containing only `at`.
    pub const fn single(at: [i32; 3]) -> Self {
        Self { min: at, max: at }
    }

    /// Returns the inclusive minimum corner.
    pub const fn min(self) -> [i32; 3] {
        self.min
    }

    /// Returns the inclusive maximum corner.
    pub const fn max(self) -> [i32; 3] {
        self.max
    }

    /// Returns `true` if `at` lies within `[min, max]` inclusive.
    pub const fn contains(self, at: [i32; 3]) -> bool {
        at[0] >= self.min[0]
            && at[0] <= self.max[0]
            && at[1] >= self.min[1]
            && at[1] <= self.max[1]
            && at[2] >= self.min[2]
            && at[2] <= self.max[2]
    }

    /// Returns `true` if `self` and `other` share at least one voxel.
    pub const fn intersects(self, other: Self) -> bool {
        self.min[0] <= other.max[0]
            && self.max[0] >= other.min[0]
            && self.min[1] <= other.max[1]
            && self.max[1] >= other.min[1]
            && self.min[2] <= other.max[2]
            && self.max[2] >= other.min[2]
    }

    /// Returns the closed intersection, or `None` if disjoint.
    pub fn intersection(self, other: Self) -> Option<Self> {
        let min = [
            self.min[0].max(other.min[0]),
            self.min[1].max(other.min[1]),
            self.min[2].max(other.min[2]),
        ];
        let max = [
            self.max[0].min(other.max[0]),
            self.max[1].min(other.max[1]),
            self.max[2].min(other.max[2]),
        ];
        if min[0] <= max[0] && min[1] <= max[1] && min[2] <= max[2] {
            Some(Self { min, max })
        } else {
            None
        }
    }

    /// Returns the smallest closed box enclosing both `self` and `other`.
    pub fn union(self, other: Self) -> Self {
        Self {
            min: [
                self.min[0].min(other.min[0]),
                self.min[1].min(other.min[1]),
                self.min[2].min(other.min[2]),
            ],
            max: [
                self.max[0].max(other.max[0]),
                self.max[1].max(other.max[1]),
                self.max[2].max(other.max[2]),
            ],
        }
    }

    /// Translates both corners by `delta`, rejecting `i32` overflow/underflow.
    pub fn translate(self, delta: [i32; 3]) -> Result<Self, ToolError> {
        let mut min = [0i32; 3];
        let mut max = [0i32; 3];
        for axis in 0..3 {
            min[axis] =
                self.min[axis]
                    .checked_add(delta[axis])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Box3i::translate",
                        at: self.min,
                    })?;
            max[axis] =
                self.max[axis]
                    .checked_add(delta[axis])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Box3i::translate",
                        at: self.max,
                    })?;
        }
        Ok(Self { min, max })
    }

    /// Expands the box outward along all axes by non-negative `margin`.
    pub fn expand(self, margin: [i32; 3]) -> Result<Self, ToolError> {
        let mut min = [0i32; 3];
        let mut max = [0i32; 3];
        for axis in 0..3 {
            if margin[axis] < 0 {
                return Err(ToolError::InvalidParameter {
                    message: format!("expand margin must be >= 0, got {}", margin[axis]),
                });
            }
            min[axis] =
                self.min[axis]
                    .checked_sub(margin[axis])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Box3i::expand",
                        at: self.min,
                    })?;
            max[axis] =
                self.max[axis]
                    .checked_add(margin[axis])
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "Box3i::expand",
                        at: self.max,
                    })?;
        }
        Ok(Self { min, max })
    }

    /// Shrinks the box inward along all axes by non-negative `margin`.
    /// Returns `Ok(None)` if shrinking collapses any axis.
    pub fn shrink(self, margin: [i32; 3]) -> Result<Option<Self>, ToolError> {
        let mut min = [0i32; 3];
        let mut max = [0i32; 3];
        for axis in 0..3 {
            if margin[axis] < 0 {
                return Err(ToolError::InvalidParameter {
                    message: format!("shrink margin must be >= 0, got {}", margin[axis]),
                });
            }
            let Some(new_min) = self.min[axis].checked_add(margin[axis]) else {
                return Ok(None);
            };
            let Some(new_max) = self.max[axis].checked_sub(margin[axis]) else {
                return Ok(None);
            };
            if new_min > new_max {
                return Ok(None);
            }
            min[axis] = new_min;
            max[axis] = new_max;
        }
        Ok(Some(Self { min, max }))
    }

    /// Returns the voxel dimensions `[dx, dy, dz]` without overflowing `i32`.
    pub const fn size(self) -> [u64; 3] {
        [
            (self.max[0] as i64 - self.min[0] as i64) as u64 + 1,
            (self.max[1] as i64 - self.min[1] as i64) as u64 + 1,
            (self.max[2] as i64 - self.min[2] as i64) as u64 + 1,
        ]
    }

    /// Returns the exact voxel volume as `u128` (supports full `i32::MIN..=i32::MAX` range).
    pub const fn volume(self) -> u128 {
        let [dx, dy, dz] = self.size();
        (dx as u128) * (dy as u128) * (dz as u128)
    }

    /// Returns the inclusive `(min_page, max_page)` coordinates covered by `self`.
    pub fn page_bounds(self) -> ([i32; 3], [i32; 3]) {
        let (min_page, _) = split(self.min);
        let (max_page, _) = split(self.max);
        (min_page, max_page)
    }

    /// Fast pre-flight check ensuring `self.volume() <= limit`.
    pub fn check_scan_budget(self, limit: usize) -> Result<usize, ToolError> {
        let vol = self.volume();
        if vol > limit as u128 {
            return Err(ToolError::ScanBudgetExceeded {
                limit,
                requested: vol,
            });
        }
        Ok(vol as usize)
    }

    /// Iterates covered page coordinates `[px, py, pz]` in lexicographic order.
    pub fn pages(self) -> BoxPagesIter {
        let (min_page, max_page) = self.page_bounds();
        BoxPagesIter {
            min_page,
            max_page,
            cur: min_page,
            done: false,
        }
    }

    /// Iterates per-page clipped world bounding boxes in lexicographic page order.
    pub fn page_slices(self) -> impl Iterator<Item = PageSlice> {
        self.pages().map(move |page| {
            let pmin = [
                page[0] * PAGE_EDGE,
                page[1] * PAGE_EDGE,
                page[2] * PAGE_EDGE,
            ];
            let pmax = [
                pmin[0] + (PAGE_EDGE - 1),
                pmin[1] + (PAGE_EDGE - 1),
                pmin[2] + (PAGE_EDGE - 1),
            ];
            let page_box = Box3i {
                min: pmin,
                max: pmax,
            };
            PageSlice {
                page,
                bounds: self
                    .intersection(page_box)
                    .expect("covered page always intersects box"),
            }
        })
    }

    /// Iterates every world coordinate in `self` in canonical order:
    /// page coordinate `[px, py, pz]` lexicographically, then local index
    /// `x + 16 * z + 256 * y`.
    pub fn iter_canonical(self) -> BoxCoordsIter {
        let mut pages = self.pages();
        let first_page = pages.next();
        let mut iter = BoxCoordsIter {
            box_bounds: self,
            pages,
            cur_min: [0; 3],
            cur_max: [0; 3],
            cur: [0; 3],
            done: true,
        };
        if let Some(page) = first_page {
            iter.load_page(page);
        }
        iter
    }
}

/// Lexicographic page-coordinate iterator over a [`Box3i`].
#[derive(Debug, Clone)]
pub struct BoxPagesIter {
    min_page: [i32; 3],
    max_page: [i32; 3],
    cur: [i32; 3],
    done: bool,
}

impl Iterator for BoxPagesIter {
    type Item = [i32; 3];

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        let out = self.cur;
        if self.cur[2] < self.max_page[2] {
            self.cur[2] += 1;
        } else {
            self.cur[2] = self.min_page[2];
            if self.cur[1] < self.max_page[1] {
                self.cur[1] += 1;
            } else {
                self.cur[1] = self.min_page[1];
                if self.cur[0] < self.max_page[0] {
                    self.cur[0] += 1;
                } else {
                    self.done = true;
                }
            }
        }
        Some(out)
    }
}

/// Zero-allocation canonical coordinate iterator over a [`Box3i`].
#[derive(Debug, Clone)]
pub struct BoxCoordsIter {
    box_bounds: Box3i,
    pages: BoxPagesIter,
    cur_min: [i32; 3],
    cur_max: [i32; 3],
    cur: [i32; 3],
    done: bool,
}

impl BoxCoordsIter {
    fn load_page(&mut self, page: [i32; 3]) {
        let pmin = [
            page[0] * PAGE_EDGE,
            page[1] * PAGE_EDGE,
            page[2] * PAGE_EDGE,
        ];
        let pmax = [
            pmin[0] + (PAGE_EDGE - 1),
            pmin[1] + (PAGE_EDGE - 1),
            pmin[2] + (PAGE_EDGE - 1),
        ];
        self.cur_min = [
            self.box_bounds.min[0].max(pmin[0]),
            self.box_bounds.min[1].max(pmin[1]),
            self.box_bounds.min[2].max(pmin[2]),
        ];
        self.cur_max = [
            self.box_bounds.max[0].min(pmax[0]),
            self.box_bounds.max[1].min(pmax[1]),
            self.box_bounds.max[2].min(pmax[2]),
        ];
        self.cur = self.cur_min;
        self.done = false;
    }
}

impl Iterator for BoxCoordsIter {
    type Item = [i32; 3];

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        let out = self.cur;
        // Advance in local index order: x fastest, then z, then y.
        if self.cur[0] < self.cur_max[0] {
            self.cur[0] += 1;
        } else {
            self.cur[0] = self.cur_min[0];
            if self.cur[2] < self.cur_max[2] {
                self.cur[2] += 1;
            } else {
                self.cur[2] = self.cur_min[2];
                if self.cur[1] < self.cur_max[1] {
                    self.cur[1] += 1;
                } else if let Some(next_page) = self.pages.next() {
                    self.load_page(next_page);
                } else {
                    self.done = true;
                }
            }
        }
        Some(out)
    }
}
