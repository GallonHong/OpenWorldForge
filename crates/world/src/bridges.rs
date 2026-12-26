//! Geometric checks for a straight bridge over a known channel.
//! Only deck coordinates can be returned. Foundations are never inferred here.
use crate::tools::{Box3i, Budget, ToolError, Transform};

type Point = [i32; 3];
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Socket {
    pub at: Point,
    pub outward: Point,
    pub width: u16,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cell {
    Air,
    Water,
    Solid,
    Protected,
}
#[derive(Debug, PartialEq, Eq)]
pub enum BridgeError {
    InvalidDimensions,
    NoMatch(Point),
    Ambiguous(Point),
    Protected(Point),
    Obstructed(Point),
    ExpectedWater(Point),
    InsufficientClearance(Point),
    Tools(ToolError),
}
impl From<ToolError> for BridgeError {
    fn from(e: ToolError) -> Self {
        Self::Tools(e)
    }
}

impl Socket {
    /// Both ends use the same seam cell. A road must face into the bridge.
    pub fn match_road(&self, roads: &[Socket]) -> Result<usize, BridgeError> {
        if !matches!(self.outward, [1 | -1, 0, 0] | [0, 0, 1 | -1]) || self.width == 0 {
            return Err(BridgeError::InvalidDimensions);
        }
        let facing = self.outward.map(|v| -v);
        let mut matching = roads
            .iter()
            .enumerate()
            .filter(|(_, r)| r.at == self.at && r.outward == facing && r.width == self.width);
        let (index, _) = matching.next().ok_or(BridgeError::NoMatch(self.at))?;
        if matching.next().is_some() {
            return Err(BridgeError::Ambiguous(self.at));
        }
        Ok(index)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Span {
    pub center: Point,
    pub transform: Transform,
    pub width: u16,
    pub half_length: u16,
    pub water_y: i32,
    pub min_air: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeckCell {
    pub at: Point,
    /// Zero-based column in the original cross-section, before mirroring.
    pub column: u16,
}

impl Span {
    fn extents(self) -> Result<(i32, i32), BridgeError> {
        if self.width.is_multiple_of(2) || self.half_length == 0 {
            return Err(BridgeError::InvalidDimensions);
        }
        Ok((i32::from(self.width / 2), i32::from(self.half_length)))
    }
    pub fn sockets(self) -> Result<[Socket; 2], BridgeError> {
        let (_, length) = self.extents()?;
        let end = |sign: i32| -> Result<Socket, BridgeError> {
            Ok(Socket {
                at: self
                    .transform
                    .apply_to_world(self.center, [0, 0, sign * length])?,
                outward: self.transform.apply_relative([0, 0, sign])?,
                width: self.width,
            })
        };
        Ok([end(-1)?, end(1)?])
    }

    /// Input budget covers the entire channel including the water and deck.
    /// The caller marks preserved structures and manual edits as protected.
    pub fn inspect(
        self,
        budget: Budget,
        mut read: impl FnMut(Point) -> Option<Cell>,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<Vec<DeckCell>, BridgeError> {
        let (x, z) = self.extents()?;
        let center = self.transform.apply_to_world(self.center, [0; 3])?;
        let air = i64::from(center[1]) - i64::from(self.water_y) - 1;
        if air < i64::from(self.min_air) {
            return Err(BridgeError::InsufficientClearance(center));
        }
        let bounds = Box3i::new([-x, 0, -z], [x, 0, z])?;
        let scans = bounds.volume() * (air as u128 + 2);
        if scans > budget.max_scanned as u128 {
            return Err(ToolError::ScanBudgetExceeded {
                limit: budget.max_scanned,
                requested: scans,
            }
            .into());
        }
        if bounds.volume() > budget.max_output as u128 {
            return Err(ToolError::OutputBudgetExceeded {
                limit: budget.max_output,
                requested: bounds.volume(),
            }
            .into());
        }
        let mut result = Vec::with_capacity(bounds.volume() as usize);
        let mut scanned = 0;
        for local in bounds.iter_canonical() {
            let deck = self.transform.apply_to_world(self.center, local)?;
            for y in self.water_y..=deck[1] {
                if cancelled() {
                    return Err(ToolError::Cancelled { scanned }.into());
                }
                let at = [deck[0], y, deck[2]];
                let cell = read(at).ok_or(ToolError::UnknownBlock { at })?;
                scanned += 1;
                if cell == Cell::Protected {
                    return Err(BridgeError::Protected(at));
                }
                if y == self.water_y {
                    if cell != Cell::Water {
                        return Err(BridgeError::ExpectedWater(at));
                    }
                } else if cell == Cell::Water || (y < deck[1] && cell != Cell::Air) {
                    return Err(BridgeError::Obstructed(at));
                }
            }
            result.push(DeckCell {
                at: deck,
                column: (local[0] + x) as u16,
            });
        }
        Ok(result)
    }
}

/// Propagate side-by-side support through consecutive rows. A route can
/// step one block vertically, but a diagonal-only contact is not a path.
pub fn continuous_walks(
    rows: &[crate::roads::Slice],
    mut free: impl FnMut(Point) -> bool,
) -> Result<(), BridgeError> {
    use std::collections::BTreeSet;
    let mut previous: Option<Point> = None;
    let mut paths: [BTreeSet<i32>; 2] = Default::default();
    for row in rows {
        let [x, y, z] = row.center;
        if let Some(last) = previous
            && (last[1].abs_diff(y) > 1 || last[2].checked_add(1) != Some(z))
        {
            return Err(BridgeError::NoMatch(row.center));
        }
        let mut next: [BTreeSet<i32>; 2] = Default::default();
        let s = row.section;
        for c in 0..s.width() {
            let side = match s.strip(c) {
                Some(crate::roads::Strip::LeftWalk) => 0,
                Some(crate::roads::Strip::RightWalk) => 1,
                _ => continue,
            };
            let at = x
                .checked_add(c as i32 - (s.width() / 2) as i32)
                .ok_or(BridgeError::InvalidDimensions)?;
            if free([at, y, z]) {
                next[side].insert(at);
            }
        }
        for (side, set) in next.iter_mut().enumerate() {
            if previous.is_some() {
                let whole = std::mem::take(set);
                let mut frontier: Vec<_> = whole.intersection(&paths[side]).copied().collect();
                while let Some(v) = frontier.pop() {
                    if !set.insert(v) {
                        continue;
                    }
                    for p in [v.checked_sub(1), v.checked_add(1)].into_iter().flatten() {
                        if whole.contains(&p) && !set.contains(&p) {
                            frontier.push(p);
                        }
                    }
                }
            }
            if set.is_empty() {
                let edge = if side == 0 {
                    -(s.width() as i32 / 2)
                } else {
                    s.width() as i32 / 2
                };
                return Err(BridgeError::Obstructed([x.saturating_add(edge), y, z]));
            }
        }
        paths = next;
        previous = Some(row.center);
    }
    previous.ok_or(BridgeError::InvalidDimensions)?;
    Ok(())
}
