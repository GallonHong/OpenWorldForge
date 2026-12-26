//! Read-only, seeded separation of adjacent buildings. Face distance is evidence,
//! not an assignment for tied or unreachable cells. A review may share a wall.
use crate::tools::{Budget, Connectivity, ToolError, flood::for_each_neighbor};
use std::collections::{BTreeMap, VecDeque};

pub type Point = [i32; 3];
pub const A: u8 = 1;
pub const B: u8 = 2;
pub const BOTH: u8 = A | B;
pub const UNDECIDED: u8 = 0;

#[derive(Debug, PartialEq, Eq)]
pub struct Partition {
    /// World position → suggested owner bits. 0 requires review.
    pub owners: BTreeMap<Point, u8>,
    /// Distances in face steps. None means disconnected from that seed.
    pub distances: BTreeMap<Point, [Option<u32>; 2]>,
    /// Edges of the proposed cut. Ends are ordered and each pair occurs once.
    pub edges: Vec<[Point; 2]>,
}

fn invalid(message: &str) -> ToolError {
    ToolError::InvalidParameter {
        message: message.into(),
    }
}

pub fn partition(
    points: &[Point],
    seeds: [Point; 2],
    budget: Budget,
    mut cancel: impl FnMut() -> bool,
) -> Result<Partition, ToolError> {
    if points.len() > budget.max_output {
        return Err(ToolError::OutputBudgetExceeded {
            limit: budget.max_output,
            requested: points.len() as u128,
        });
    }
    if seeds[0] == seeds[1] {
        return Err(invalid("两个主体种子重合"));
    }
    let mut distances: BTreeMap<_, [Option<u32>; 2]> = BTreeMap::new();
    let mut scanned = 0usize;
    let mut charge = || {
        if scanned >= budget.max_scanned {
            return Err(ToolError::ScanBudgetExceeded {
                limit: budget.max_scanned,
                requested: scanned as u128 + 1,
            });
        }
        if scanned.is_multiple_of(128) && cancel() {
            return Err(ToolError::Cancelled { scanned });
        }
        scanned += 1;
        Ok(())
    };
    for &p in points {
        charge()?;
        if distances.insert(p, [None, None]).is_some() {
            return Err(invalid("重复的方块坐标"));
        }
    }
    for (side, seed) in seeds.into_iter().enumerate() {
        distances
            .get_mut(&seed)
            .ok_or(invalid("请在两个主体的实心格上指定种子"))?[side] = Some(0);
        let mut queue = VecDeque::from([(seed, 0u32)]);
        while let Some((point, d)) = queue.pop_front() {
            charge()?;
            for_each_neighbor(point, Connectivity::Face6, |adjacent| {
                if let Some(row) = distances.get_mut(&adjacent)
                    && row[side].is_none()
                {
                    let next = d.checked_add(1).ok_or(invalid("邻接距离超出范围"))?;
                    row[side] = Some(next);
                    queue.push_back((adjacent, next));
                }
                Ok(())
            })?;
        }
    }
    let mut owners = BTreeMap::new();
    for (&at, &[a, b]) in &distances {
        let label = match (a, b) {
            (Some(x), Some(y)) if x == y => UNDECIDED,
            (Some(x), Some(y)) if x > y => B,
            (Some(_), _) => A,
            (None, Some(_)) => B,
            _ => UNDECIDED,
        };
        owners.insert(at, label);
    }
    let mut edges = Vec::new();
    for (&at, &owner) in &owners {
        charge()?;
        for_each_neighbor(at, Connectivity::Face6, |other| {
            if at < other && owners.get(&other).is_some_and(|o| *o != owner) {
                edges.push([at, other]);
            }
            Ok(())
        })?;
    }
    edges.sort_unstable();
    Ok(Partition {
        owners,
        distances,
        edges,
    })
}
