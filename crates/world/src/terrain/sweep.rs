//! Local 3D terrain candidates, independent of the XZ height field. The caller
//! supplies an immutable underlying layer and the current live snapshot.
//! A changed spline replaces its old footprint instead of accumulating cuts.
use crate::{
    block::BlockState,
    tools::{
        Box3i, Budget, Intent, IntentBatch, Selection, ShapeMode, ToolError, build_batch, line,
        sphere,
    },
};

type Point = [i32; 3];
const MAX_SPAN: usize = 4096;
const MAX_SCANNED: usize = 4_194_304;
const MAX_OUTPUT: usize = 65_536;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Curve {
    Linear,
    /// Shape-preserving cubic Hermite interpolation between control points.
    Smooth,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Operation {
    /// Require this many consecutive air blocks centred vertically at every
    /// station after replacement. An even span has one more block above.
    Cut { clearance: u8 },
    /// Only fill air in the underlying layer. Existing solids keep their state.
    Fill(BlockState),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sweep {
    pub points: Vec<Point>,
    pub curve: Curve,
    pub radius: u8,
    pub operation: Operation,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sample {
    /// Exact original state with this one object omitted.
    pub base: BlockState,
    /// State in the live snapshot, including the previous sweep, if any.
    pub current: BlockState,
    /// Also mark block entities, fluids or other non-editable cells here.
    pub protected: bool,
}

fn invalid(message: impl Into<String>) -> ToolError {
    ToolError::InvalidParameter {
        message: message.into(),
    }
}

struct Work<F> {
    budget: Budget,
    scanned: usize,
    cancelled: F,
}

impl<F: FnMut() -> bool> Work<F> {
    fn charge(&mut self, count: usize) -> Result<(), ToolError> {
        if (self.cancelled)() {
            return Err(ToolError::Cancelled {
                scanned: self.scanned,
            });
        }
        let requested = self.scanned as u128 + count as u128;
        if requested > self.budget.max_scanned as u128 {
            return Err(ToolError::ScanBudgetExceeded {
                limit: self.budget.max_scanned,
                requested,
            });
        }
        self.scanned += count;
        Ok(())
    }
}

fn span(a: Point, b: Point) -> usize {
    (0..3).map(|i| a[i].abs_diff(b[i]) as usize).max().unwrap()
}

// A zero tangent at a reversal and the smaller adjacent difference elsewhere
// keep the cubic inside each local control box. Round the rational offset with
// ties toward +infinity, independent of path direction and world translation.
// n and all used differences are bounded by MAX_SPAN before interpolation.
fn hermite(points: &[Point], i: usize, t: i64, n: i64) -> Point {
    let tangent = |a: i64, b: i64| {
        if a.signum() == b.signum() {
            a.signum() * a.abs().min(b.abs())
        } else {
            0
        }
    };
    let u = n - t;
    let scale = n * n * n;
    std::array::from_fn(|axis| {
        let delta = |k: usize| i64::from(points[k + 1][axis]) - i64::from(points[k][axis]);
        let d = delta(i);
        let m0 = if i == 0 { d } else { tangent(delta(i - 1), d) };
        let m1 = if i + 2 == points.len() {
            d
        } else {
            tangent(d, delta(i + 1))
        };
        let numerator = d * t * t * (n + 2 * u) + m0 * t * u * u - m1 * t * t * u;
        points[i][axis] + (numerator + scale / 2).div_euclid(scale) as i32
    })
}

fn stations(path: &Sweep, work: &mut Work<impl FnMut() -> bool>) -> Result<Selection, ToolError> {
    let points = &path.points;
    if !(2..=64).contains(&points.len()) || !(1..=16).contains(&path.radius) {
        return Err(invalid("洞体需要 2 至 64 个控制点，半径为 1 至 16 格"));
    }
    match &path.operation {
        Operation::Cut { clearance } if !(1..=32).contains(clearance) => {
            return Err(invalid("洞体净空须为 1 至 32 格"));
        }
        Operation::Fill(block) if block.is_air() => return Err(invalid("填充方块不能是空气")),
        _ => {}
    }
    let mut length = 0;
    for i in 1..points.len() {
        if points[..i].contains(&points[i]) {
            return Err(invalid(format!("控制点 {} 与已有点重合", i + 1)));
        }
        let n = span(points[i - 1], points[i]);
        if n > MAX_SPAN - length {
            return Err(invalid("洞体路径超过 4096 格采样跨度"));
        }
        length += n;
    }
    let mut centers = Selection::empty();
    for (i, edge) in points.windows(2).enumerate() {
        let n = span(edge[0], edge[1]);
        let steps = if path.curve == Curve::Smooth { n } else { 1 };
        work.charge(steps)?;
        let mut start = edge[0];
        for t in 1..=steps {
            let end = if t == steps {
                edge[1]
            } else {
                hermite(points, i, t as i64, n as i64)
            };
            // A cubic may cross two voxel boundaries between samples.
            let count = span(start, end) + 1;
            work.charge(count)?;
            if count <= 2 {
                centers.insert_checked(start, work.budget.max_output)?;
                centers.insert_checked(end, work.budget.max_output)?;
            } else {
                for p in line(start, end, work.budget)?.iter() {
                    centers.insert_checked(p, work.budget.max_output)?;
                }
            }
            start = end;
        }
    }
    Ok(centers)
}

fn body(
    path: Option<&Sweep>,
    mut clearance: Option<&mut Selection>,
    work: &mut Work<impl FnMut() -> bool>,
) -> Result<Selection, ToolError> {
    let Some(path) = path else {
        return Ok(Selection::empty());
    };
    let centers = stations(path, work)?;
    let radius = usize::from(path.radius);
    work.charge((2 * radius + 1).pow(3))?;
    // One kernel, translated into a sparse bitmap; never scan the entire
    // bounding box separating two distant control points or old/new objects.
    let kernel = sphere(
        [0; 3],
        u32::from(path.radius),
        ShapeMode::Solid,
        work.budget,
    )?;
    let mut shape = Selection::empty();
    for center in centers.iter() {
        let origin = Box3i::single(center);
        if let (Some(required), Operation::Cut { clearance }) = (&mut clearance, &path.operation) {
            let height = i32::from(*clearance);
            work.charge(height as usize)?;
            for y in 0..height {
                let at = origin.translate([0, y - (height - 1) / 2, 0])?.min();
                required.insert_checked(at, work.budget.max_output)?;
            }
        }
        work.charge(kernel.len())?;
        for delta in kernel.iter() {
            shape.insert_checked(origin.translate(delta)?.min(), work.budget.max_output)?;
        }
    }
    Ok(shape)
}

fn projected<'a>(
    path: Option<&'a Sweep>,
    base: &'a BlockState,
    air: &'a BlockState,
) -> &'a BlockState {
    match path.map(|s| &s.operation) {
        Some(Operation::Cut { .. }) => air,
        Some(Operation::Fill(state)) if base.is_air() => state,
        _ => base,
    }
}

/// Evaluate creation (no `before`), movement/replacement, or removal (no
/// `after`). No world writes. The caller must still validate the source revision
/// and permissions before committing any returned candidate. Unknown, protected,
/// stale or obstructed samples fail the entire batch, including restoration.
///
/// Scan budget includes curve and kernel construction, translated samples and
/// live reads. Output budget limits both unique checked cells and intents.
/// Hard local limits are 4,194,304 scan units and 65,536 checked cells.
pub fn preview(
    before: Option<&Sweep>,
    after: Option<&Sweep>,
    budget: Budget,
    mut read: impl FnMut(Point) -> Result<Option<Sample>, ToolError>,
    cancelled: impl FnMut() -> bool,
) -> Result<IntentBatch, ToolError> {
    let budget = Budget::new(
        budget.max_scanned.min(MAX_SCANNED),
        budget.max_output.min(MAX_OUTPUT),
    );
    let mut work = Work {
        budget,
        scanned: 0,
        cancelled,
    };
    work.charge(0)?;
    let mut clearance = Selection::empty();
    let old = body(before, None, &mut work)?;
    let new = body(after, Some(&mut clearance), &mut work)?;
    let both = old.union(&new, budget.max_output)?;
    let checked = both.union(&clearance, budget.max_output)?;
    let air = BlockState::air();
    let mut intents = Vec::new();
    for at in checked.iter() {
        work.charge(1)?;
        let sample = read(at)?.ok_or(ToolError::UnknownBlock { at })?;
        if sample.protected {
            return Err(invalid(format!("洞体涉及受保护格 {at:?}")));
        }
        let expected = projected(before.filter(|_| old.contains(at)), &sample.base, &air);
        if &sample.current != expected {
            return Err(ToolError::ConflictingIntent { at });
        }
        let target = projected(after.filter(|_| new.contains(at)), &sample.base, &air);
        if clearance.contains(at) && !target.is_air() {
            return Err(invalid(format!("洞体净空不足 {at:?}")));
        }
        if target != &sample.current {
            intents.push(Intent {
                at,
                state: target.clone(),
            });
        }
    }
    work.charge(0)?;
    let unchanged = both.len() - intents.len();
    let batch = build_batch(intents, work.scanned, both.len(), unchanged, Vec::new());
    work.charge(0)?;
    Ok(batch)
}
