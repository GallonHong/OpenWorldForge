//! Field-level inheritance and symmetric road transitions on a block grid.
pub mod corridors;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Lock,
    Instance,
    Road,
    District,
    World,
    Variant,
    Master,
}

/// The outer Option means "inherit". For an optional field such as markings,
/// use T = Option<Material> so Some(None) explicitly suppresses markings.
#[derive(Clone, Debug)]
pub struct Field<T> {
    pub locked: Option<T>,
    pub instance: Option<T>,
    pub road: Option<T>,
    pub district: Option<T>,
    pub world: Option<T>,
    pub variant: Option<T>,
    pub master: T,
}
impl<T> Field<T> {
    pub fn resolve(&self) -> (Source, &T) {
        for (source, value) in [
            (Source::Lock, &self.locked),
            (Source::Instance, &self.instance),
            (Source::Road, &self.road),
            (Source::District, &self.district),
            (Source::World, &self.world),
            (Source::Variant, &self.variant),
        ] {
            if let Some(v) = value {
                return (source, v);
            }
        }
        (Source::Master, &self.master)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Section {
    pub left: u16,
    pub carriageway: u16,
    pub right: u16,
}
impl Section {
    pub fn width(self) -> u32 {
        u32::from(self.left) + u32::from(self.carriageway) + u32::from(self.right)
    }
    pub fn mirrored(self) -> Self {
        Self {
            left: self.right,
            right: self.left,
            ..self
        }
    }
    /// Column counted from the left inside edge of the guardrail.
    pub fn strip(self, column: u32) -> Option<Strip> {
        if column >= self.width() {
            None
        } else if column < u32::from(self.left) {
            Some(Strip::LeftWalk)
        } else if column < self.width() - u32::from(self.right) {
            Some(Strip::Road)
        } else {
            Some(Strip::RightWalk)
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Strip {
    LeftWalk,
    Road,
    RightWalk,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    North,
    South,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FitError {
    InvalidProfile,
    InsufficientWidth {
        required: u32,
        available: u32,
    },
    HalfBlockShift,
    ShortApproach {
        end: End,
        required: u16,
        available: u16,
    },
}
#[derive(Clone, Copy, Debug)]
pub struct Transition {
    outer: Section,
    inner: Section,
    run: u16,
}
impl Transition {
    /// Preserve both footways. Reject half-block changes of centerline instead
    /// of silently dropping one side. The minimum run comes from the preset.
    pub fn fit(
        outer: Section,
        opening: u32,
        min_carriageway: u16,
        min_run: u16,
        available: [u16; 2],
    ) -> Result<Self, FitError> {
        if min_carriageway == 0 || outer.carriageway < min_carriageway {
            return Err(FitError::InvalidProfile);
        }
        let required = u32::from(outer.left) + u32::from(outer.right) + u32::from(min_carriageway);
        if opening < required {
            return Err(FitError::InsufficientWidth {
                required,
                available: opening,
            });
        }
        let difference = outer.width().saturating_sub(opening);
        if !difference.is_multiple_of(2) {
            return Err(FitError::HalfBlockShift);
        }
        let difference = difference as u16; // bounded above by outer.carriageway - min_carriageway
        let run = if difference == 0 {
            0
        } else {
            min_run.max(difference / 2)
        };
        for (end, length) in [End::North, End::South].into_iter().zip(available) {
            if length < run {
                return Err(FitError::ShortApproach {
                    end,
                    required: run,
                    available: length,
                });
            }
        }
        Ok(Self {
            outer,
            inner: Section {
                carriageway: outer.carriageway - difference,
                ..outer
            },
            run,
        })
    }
    /// Distance outwards from either socket. Zero is the full bridge section.
    pub fn at(self, distance: u16) -> Section {
        if distance >= self.run {
            return self.outer;
        }
        let steps = u32::from((self.outer.carriageway - self.inner.carriageway) / 2);
        let run = u32::from(self.run);
        let recovered = (steps * u32::from(distance) + run / 2) / run;
        Section {
            carriageway: self.inner.carriageway + 2 * recovered as u16,
            ..self.inner
        }
    }
}

/// A degree-one spline through the two bridge sockets and the free ends of
/// their approaches. Longitudinal Z is monotone, so a bend cannot overwrite
/// a previous section. Each end may drift sideways by at most one per row.
#[derive(Clone, Copy, Debug)]
pub struct Alignment {
    pub sockets: [[i32; 3]; 2],
    pub ends: [[i32; 3]; 2],
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slice {
    pub center: [i32; 3],
    pub section: Section,
    /// Negative north of the deck, positive south of it.
    pub station: i32,
}
impl Alignment {
    pub fn sample(self, transition: Transition, budget: usize) -> Result<Vec<Slice>, FitError> {
        use crate::tools::{Budget, line};
        let [north, south] = self.sockets;
        let [a, b] = self.ends;
        if north[2] >= south[2]
            || a[2] > north[2]
            || south[2] > b[2]
            || a[2].abs_diff(b[2]) as usize >= budget
            || budget > 65536
        {
            return Err(FitError::InvalidProfile);
        }
        let mut rows = std::collections::BTreeMap::new();
        for (start, end) in [(a, north), (north, south), (south, b)] {
            let length = start[2].abs_diff(end[2]);
            if start[0].abs_diff(end[0]) > length || start[1].abs_diff(end[1]) > length {
                return Err(FitError::InvalidProfile);
            }
            for at in line(start, end, Budget::new(budget, budget))
                .map_err(|_| FitError::InvalidProfile)?
                .iter()
            {
                let station = at[2] - at[2].clamp(north[2], south[2]);
                let section = transition.at(station.unsigned_abs() as u16);
                let half = (section.width() / 2) as i32;
                if section.width().is_multiple_of(2)
                    || at[0].checked_sub(half).is_none()
                    || at[0].checked_add(half).is_none()
                {
                    return Err(FitError::InvalidProfile);
                }
                rows.insert(
                    at[2],
                    Slice {
                        center: at,
                        section,
                        station,
                    },
                );
            }
        }
        if rows
            .values()
            .map(|r| r.section.width() as usize)
            .sum::<usize>()
            > budget
        {
            return Err(FitError::InvalidProfile);
        }
        Ok(rows.into_values().collect())
    }
}
