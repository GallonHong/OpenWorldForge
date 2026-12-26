//! Read-only gesture planning and verified exports. The editor owns the source
//! snapshot, permissions, active material platform, history and final commit.
mod bedrock;
pub use bedrock::export_bedrock;
pub(crate) use bedrock::export_sparse_bedrock;

use crate::block_eligibility::{Material, evaluate};
use owf_world::block::BlockState;
use owf_world::tools::{
    BatchOp, Box3i, Budget, IntentBatch, Selection, ToolError, apply_operation_cancellable, line,
};
use serde::{Deserialize, Serialize};
use std::fmt;

type Point = [i32; 3];
const MAX_CELLS: usize = 65_536;
// Bound the total work even if two distant samples alternate repeatedly.
const MAX_INTERPOLATED: usize = 2_097_152;
const BUDGET: Budget = Budget::new(MAX_CELLS, MAX_CELLS);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BuildMode {
    Place,
    Erase,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StrokeRequest {
    pub mode: BuildMode,
    /// Target cells after applying the picked face offset, before interpolation.
    pub samples: Vec<Point>,
    /// 0=X, 1=Y, 2=Z. The first target fixes this component for the whole stroke.
    pub axis: usize,
    pub material: Option<Material>,
    pub revision: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct BuildError {
    pub at: Option<Point>,
    pub reason: &'static str,
}

impl BuildError {
    fn new(reason: &'static str) -> Self {
        Self { at: None, reason }
    }
    fn at(at: Point, reason: &'static str) -> Self {
        Self {
            at: Some(at),
            reason,
        }
    }
    fn cancelled() -> Self {
        Self::new("操作已取消")
    }
}
impl fmt::Display for BuildError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(at) = self.at {
            write!(f, "{at:?} ")?;
        }
        f.write_str(self.reason)
    }
}
impl std::error::Error for BuildError {}

fn target(req: &StrokeRequest) -> Result<BlockState, BuildError> {
    match (req.mode, &req.material) {
        (BuildMode::Erase, None) => Ok(BlockState::air()),
        (BuildMode::Erase, Some(_)) => Err(BuildError::new("擦除操作不接受替换材质")),
        (BuildMode::Place, None) => Err(BuildError::new("放置操作缺少完整选材")),
        (BuildMode::Place, Some(material)) => {
            let verdict = evaluate(material);
            if !verdict.place {
                return Err(BuildError::new(verdict.reason.unwrap_or("此材质不可放置")));
            }
            let state = material.state().map_err(BuildError::new)?;
            if state.is_air() {
                return Err(BuildError::new("放置材质不能是空气"));
            }
            Ok(state)
        }
    }
}

fn candidates(
    req: &StrokeRequest,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<Selection, BuildError> {
    if req.axis >= 3 {
        return Err(BuildError::new("起笔面法线轴无效"));
    }
    let &start = req
        .samples
        .first()
        .ok_or(BuildError::new("笔划没有采样点"))?;
    if req.samples.len() > MAX_CELLS {
        return Err(BuildError::new("采样点超过 65,536 个"));
    }
    let mut bounds = Box3i::single(start);
    let mut previous = start;
    let mut selection = Selection::empty();
    selection.insert(start);
    let mut remaining = MAX_INTERPOLATED;
    for &at in &req.samples[1..] {
        if cancelled() {
            return Err(BuildError::cancelled());
        }
        if at[req.axis] != start[req.axis] {
            return Err(BuildError::at(at, "采样点离开起笔平面"));
        }
        if previous == at {
            continue;
        }
        bounds = bounds.union(Box3i::single(at));
        if bounds.volume() > MAX_CELLS as u128 {
            return Err(BuildError::at(at, "笔划外包盒超过 65,536 格"));
        }
        let segment = line(previous, at, Budget::new(remaining, MAX_CELLS))
            .map_err(|_| BuildError::at(at, "笔划插值超过工作预算"))?;
        remaining -= segment.len();
        for p in segment.iter() {
            selection.insert(p);
        }
        previous = at;
    }
    Ok(selection)
}

/// Read a single revision, once per distinct cell in canonical page order.
/// The callback must reject unknown/out-of-bounds, protected or managed cells.
/// Errors discard the entire candidate, including earlier successful reads.
pub fn plan_stroke(
    request: &StrokeRequest,
    revision: u32,
    mut read: impl FnMut(Point) -> Result<BlockState, &'static str>,
    mut cancelled: impl FnMut() -> bool,
) -> Result<IntentBatch, BuildError> {
    if cancelled() {
        return Err(BuildError::cancelled());
    }
    if request.revision != revision {
        return Err(BuildError::new("工程修订已变化，请重新起笔"));
    }
    let op = BatchOp::Set(target(request)?);
    let selection = candidates(request, &mut cancelled)?;
    let mut rejection = None;
    let result = apply_operation_cancellable(
        &selection,
        &op,
        BUDGET,
        |at| {
            let current = read(at).and_then(|state| {
                if request.mode == BuildMode::Place && !state.is_air() {
                    Err("目标已占用，不能覆盖")
                } else {
                    Ok(state)
                }
            });
            match current {
                Ok(state) => Some(state),
                Err(reason) => {
                    rejection = Some(BuildError::at(at, reason));
                    None
                }
            }
        },
        &mut cancelled,
    );
    if let Some(error) = rejection {
        return Err(error);
    }
    let batch = result.map_err(|err| match err {
        ToolError::Cancelled { .. } => BuildError::cancelled(),
        _ => BuildError::new("笔划超过单次操作预算"),
    })?;
    if cancelled() {
        return Err(BuildError::cancelled());
    }
    if batch.is_empty() {
        return Err(BuildError::new("笔划未改变任何方块"));
    }
    Ok(batch)
}
