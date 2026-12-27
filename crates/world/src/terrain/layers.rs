//! Ordered ground edits in world XZ. The source stays immutable. Heights are
//! rounded only after the entire stack, including samples in the tile apron.
use super::{Budget, HeightTile, MAX_SIDE, Surface, ToolError};
use crate::tools::Box3i;
mod trail;
pub use trail::Trail;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Blend {
    Set(f64),
    RaiseTo(f64),
    LowerTo(f64),
    Offset(f64),
}
impl Blend {
    fn apply(self, h: f64, weight: f64) -> f64 {
        let delta = match self {
            Self::Set(target) => target - h,
            Self::RaiseTo(target) => (target - h).max(0.0),
            Self::LowerTo(target) => (target - h).min(0.0),
            Self::Offset(amount) => amount,
        };
        h + weight * delta
    }
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Falloff {
    Linear,
    Smooth,
}

/// A round stamp, or a straight ridge segment with round ends.
/// Coordinates and radius are measured in blocks; strength is in [0,1].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stroke {
    start: [f64; 2],
    vector: [f64; 2],
    length_sq: f64,
    radius: f64,
    strength: f64,
    falloff: Falloff,
    blend: Blend,
}

fn invalid(reason: &str) -> ToolError {
    ToolError::InvalidParameter {
        message: reason.into(),
    }
}

fn segment_weight(
    start: [f64; 2],
    vector: [f64; 2],
    length_sq: f64,
    radius: f64,
    strength: f64,
    falloff: Falloff,
    [x, z]: [i32; 2],
) -> f64 {
    let dx = f64::from(x) - start[0];
    let dz = f64::from(z) - start[1];
    let [vx, vz] = vector;
    let t = if length_sq == 0.0 {
        0.0
    } else {
        ((dx * vx + dz * vz) / length_sq).clamp(0.0, 1.0)
    };
    let distance = (dx - t * vx).hypot(dz - t * vz);
    let w = (1.0 - distance / radius).max(0.0);
    strength
        * match falloff {
            Falloff::Linear => w,
            Falloff::Smooth => w * w * (3.0 - 2.0 * w),
        }
}

fn validate_segment(
    start: [f64; 2],
    end: [f64; 2],
    radius: f64,
    strength: f64,
) -> Result<([f64; 2], f64), ToolError> {
    if !start
        .into_iter()
        .chain(end)
        .all(|v| v.abs() <= 60_000_000.0)
    {
        return Err(invalid("coordinates must be finite"));
    }
    if !radius.is_finite()
        || radius <= 0.0
        || radius > 60_000_000.0
        || !(0.0..=1.0).contains(&strength)
    {
        return Err(invalid(
            "expected positive finite radius and strength in [0,1]",
        ));
    }
    let vector = [end[0] - start[0], end[1] - start[1]];
    let length_sq = vector[0] * vector[0] + vector[1] * vector[1];
    Ok((vector, length_sq))
}

impl Stroke {
    pub fn new(
        start: [i32; 2],
        end: [i32; 2],
        radius: f64,
        strength: f64,
        falloff: Falloff,
        blend: Blend,
    ) -> Result<Self, ToolError> {
        Self::new_f64(
            start.map(f64::from),
            end.map(f64::from),
            radius,
            strength,
            falloff,
            blend,
        )
    }

    pub fn new_f64(
        start: [f64; 2],
        end: [f64; 2],
        radius: f64,
        strength: f64,
        falloff: Falloff,
        blend: Blend,
    ) -> Result<Self, ToolError> {
        let (vector, length_sq) = validate_segment(start, end, radius, strength)?;
        let (Blend::Set(v) | Blend::RaiseTo(v) | Blend::LowerTo(v) | Blend::Offset(v)) = blend;
        if !v.is_finite() {
            return Err(invalid("height parameter must be finite"));
        }
        Ok(Self {
            start,
            vector,
            length_sq,
            radius,
            strength,
            falloff,
            blend,
        })
    }

    pub fn translate(&self, delta: [f64; 2]) -> Result<Self, ToolError> {
        let next_start = [self.start[0] + delta[0], self.start[1] + delta[1]];
        let next_end = [
            next_start[0] + self.vector[0],
            next_start[1] + self.vector[1],
        ];
        Self::new_f64(
            next_start,
            next_end,
            self.radius,
            self.strength,
            self.falloff,
            self.blend,
        )
    }

    pub fn start(&self) -> [f64; 2] {
        self.start
    }

    pub fn end(&self) -> [f64; 2] {
        [
            self.start[0] + self.vector[0],
            self.start[1] + self.vector[1],
        ]
    }

    pub fn radius(&self) -> f64 {
        self.radius
    }

    pub fn strength(&self) -> f64 {
        self.strength
    }

    pub fn falloff(&self) -> Falloff {
        self.falloff
    }

    pub fn blend(&self) -> Blend {
        self.blend
    }

    fn weight(&self, at: [i32; 2]) -> f64 {
        segment_weight(
            self.start,
            self.vector,
            self.length_sq,
            self.radius,
            self.strength,
            self.falloff,
            at,
        )
    }

    fn bounds_xz(&self) -> [i32; 4] {
        let end = self.end();
        let pad = self.radius.ceil() as i32;
        let min_x = self.start[0].min(end[0]).floor() as i32 - pad;
        let max_x = self.start[0].max(end[0]).ceil() as i32 + pad;
        let min_z = self.start[1].min(end[1]).floor() as i32 - pad;
        let max_z = self.start[1].max(end[1]).ceil() as i32 + pad;
        [min_x, min_z, max_x, max_z]
    }
}

/// Neighborhood smoothing brush evaluated in continuous precision over an expanded apron.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SmoothBrush {
    start: [f64; 2],
    vector: [f64; 2],
    length_sq: f64,
    radius: f64,
    strength: f64,
    falloff: Falloff,
    kernel_radius: usize,
    iterations: usize,
}

impl SmoothBrush {
    pub fn new(
        start: [f64; 2],
        end: [f64; 2],
        radius: f64,
        strength: f64,
        falloff: Falloff,
        kernel_radius: usize,
        iterations: usize,
    ) -> Result<Self, ToolError> {
        let (vector, length_sq) = validate_segment(start, end, radius, strength)?;
        if !(1..=4).contains(&kernel_radius) || !(1..=4).contains(&iterations) {
            return Err(invalid("smooth kernel radius and iterations must be 1..=4"));
        }
        Ok(Self {
            start,
            vector,
            length_sq,
            radius,
            strength,
            falloff,
            kernel_radius,
            iterations,
        })
    }

    pub fn translate(&self, delta: [f64; 2]) -> Result<Self, ToolError> {
        let next_start = [self.start[0] + delta[0], self.start[1] + delta[1]];
        let next_end = [
            next_start[0] + self.vector[0],
            next_start[1] + self.vector[1],
        ];
        Self::new(
            next_start,
            next_end,
            self.radius,
            self.strength,
            self.falloff,
            self.kernel_radius,
            self.iterations,
        )
    }

    pub fn padding(&self) -> usize {
        self.kernel_radius * self.iterations
    }

    fn weight(&self, at: [i32; 2]) -> f64 {
        segment_weight(
            self.start,
            self.vector,
            self.length_sq,
            self.radius,
            self.strength,
            self.falloff,
            at,
        )
    }

    fn bounds_xz(&self) -> [i32; 4] {
        let end = [
            self.start[0] + self.vector[0],
            self.start[1] + self.vector[1],
        ];
        let pad = self.radius.ceil() as i32 + self.padding() as i32;
        let min_x = self.start[0].min(end[0]).floor() as i32 - pad;
        let max_x = self.start[0].max(end[0]).ceil() as i32 + pad;
        let min_z = self.start[1].min(end[1]).floor() as i32 - pad;
        let max_z = self.start[1].max(end[1]).ceil() as i32 + pad;
        [min_x, min_z, max_x, max_z]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LayerOp<'a> {
    Stroke(Stroke),
    Smooth(SmoothBrush),
    Trail(Trail<'a>),
}

impl LayerOp<'_> {
    pub fn translate(&self, delta: [f64; 2]) -> Result<Self, ToolError> {
        match self {
            Self::Stroke(s) => s.translate(delta).map(Self::Stroke),
            Self::Smooth(s) => s.translate(delta).map(Self::Smooth),
            Self::Trail(t) => t.translate(delta).map(Self::Trail),
        }
    }

    pub fn apron_padding(&self) -> usize {
        match self {
            Self::Stroke(_) => 0,
            Self::Smooth(s) => s.padding(),
            Self::Trail(t) => t.brush().apron_padding(),
        }
    }

    pub fn bounds_xz(&self) -> [i32; 4] {
        match self {
            Self::Stroke(s) => s.bounds_xz(),
            Self::Smooth(s) => s.bounds_xz(),
            Self::Trail(t) => t.bounds_xz(),
        }
    }

    /// Exactly the influenced columns, including a smoothing kernel's read
    /// fringe. Used for availability checks before touching an imported world.
    pub fn dependencies(&self, budget: Budget) -> Result<Vec<[i32; 2]>, ToolError> {
        let [x0, z0, x1, z1] = self.bounds_xz();
        let bounds = Box3i::new([x0, 0, z0], [x1, 0, z1])?;
        let count = bounds.check_scan_budget(budget.max_scanned)?;
        let pitch = bounds.size()[0] as usize;
        let mut work = 16_777_216usize;
        let mask = match self {
            Self::Trail(t) => Some(t.weights(bounds, &mut work, &mut || false)?),
            _ => None,
        };
        let mut result = Vec::new();
        let mut seen = vec![false; count];
        let mut checks = 0usize;
        let pad = self.apron_padding() as i32;
        for z in z0..=z1 {
            for x in x0..=x1 {
                let at = [x, z];
                let i = (x - x0) as usize + (z - z0) as usize * pitch;
                let w = match self {
                    Self::Stroke(s) => s.weight(at),
                    Self::Smooth(s) => s.weight(at),
                    Self::Trail(_) => mask.as_ref().unwrap()[i],
                };
                if w <= 0.0 {
                    continue;
                }
                for pz in z - pad..=z + pad {
                    for px in x - pad..=x + pad {
                        checks += 1;
                        if checks > budget.max_scanned {
                            return Err(ToolError::ScanBudgetExceeded {
                                limit: budget.max_scanned,
                                requested: checks as u128,
                            });
                        }
                        let j = (px - x0) as usize + (pz - z0) as usize * pitch;
                        if !seen[j] {
                            if result.len() == budget.max_output {
                                return Err(ToolError::OutputBudgetExceeded {
                                    limit: budget.max_output,
                                    requested: result.len() as u128 + 1,
                                });
                            }
                            seen[j] = true;
                            result.push([px, pz]);
                        }
                    }
                }
            }
        }
        Ok(result)
    }
}

/// Binding space for a sculpting stroke.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StrokeSpace {
    World,
    Object(u64),
}

/// A named movable terrain shaping object (e.g., ridge spline or stamp).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TerrainObject {
    pub id: u64,
    pub stroke: Stroke,
    pub enabled: bool,
}

impl TerrainObject {
    pub fn anchor(&self) -> [f64; 2] {
        self.stroke.start()
    }

    pub fn translate(&mut self, delta: [f64; 2]) -> Result<(), ToolError> {
        self.stroke = self.stroke.translate(delta)?;
        Ok(())
    }

    pub fn set_endpoints(&mut self, start: [f64; 2], end: [f64; 2]) -> Result<(), ToolError> {
        self.stroke = Stroke::new_f64(
            start,
            end,
            self.stroke.radius(),
            self.stroke.strength(),
            self.stroke.falloff(),
            self.stroke.blend(),
        )?;
        Ok(())
    }
}

/// An ordered terrain layer entry bound either to world space or to a movable object.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LayerNode<'a> {
    pub op: LayerOp<'a>,
    pub space: StrokeSpace,
    pub enabled: bool,
}

/// Resolve enabled objects and layers into world-space continuous operations.
/// Object-bound operations store coordinates relative to the object's anchor (`start`).
pub fn resolve_ops<'a>(
    objects: &[TerrainObject],
    layers: &[LayerNode<'a>],
) -> Result<Vec<LayerOp<'a>>, ToolError> {
    let mut ops = Vec::with_capacity(objects.len() + layers.len());
    for obj in objects {
        if obj.enabled {
            ops.push(LayerOp::Stroke(obj.stroke));
        }
    }
    for layer in layers {
        if !layer.enabled {
            continue;
        }
        match layer.space {
            StrokeSpace::World => ops.push(layer.op),
            StrokeSpace::Object(object_id) => {
                let parent = objects
                    .iter()
                    .find(|o| o.id == object_id)
                    .ok_or_else(|| invalid("stroke references missing terrain object"))?;
                ops.push(layer.op.translate(parent.anchor())?);
            }
        }
    }
    Ok(ops)
}

/// Computes the union XZ bounds `[min_x, min_z, max_x, max_z]` covering two operation stacks,
/// plus a 1-cell border so both old and new footprints and slope neighbors are recomputed.
pub fn affected_xz_bounds(ops_before: &[LayerOp], ops_after: &[LayerOp]) -> Option<[i32; 4]> {
    let mut bounds: Option<[i32; 4]> = None;
    for op in ops_before.iter().chain(ops_after.iter()) {
        let [x0, z0, x1, z1] = op.bounds_xz();
        bounds = Some(match bounds {
            None => [x0 - 1, z0 - 1, x1 + 1, z1 + 1],
            Some([bx0, bz0, bx1, bz1]) => [
                bx0.min(x0 - 1),
                bz0.min(z0 - 1),
                bx1.max(x1 + 1),
                bz1.max(z1 + 1),
            ],
        });
    }
    bounds
}

/// Equal prefix and suffix lengths. Duplicating or reordering a brush can
/// change the output even when both lists contain the same distinct brushes.
pub fn unchanged_ends(ops_before: &[LayerOp], ops_after: &[LayerOp]) -> (usize, usize) {
    let max_prefix = ops_before.len().min(ops_after.len());
    let mut prefix = 0;
    while prefix < max_prefix && ops_before[prefix] == ops_after[prefix] {
        prefix += 1;
    }

    let rem_before = ops_before.len() - prefix;
    let rem_after = ops_after.len() - prefix;
    let max_suffix = rem_before.min(rem_after);
    let mut suffix = 0;
    while suffix < max_suffix
        && ops_before[ops_before.len() - 1 - suffix] == ops_after[ops_after.len() - 1 - suffix]
    {
        suffix += 1;
    }

    (prefix, suffix)
}

/// Computes disjoint, deterministically sorted XZ regions `[min_x, min_z, max_x, max_z]`
/// that can actually change between `ops_before` and `ops_after`.
///
/// Unlike `affected_xz_bounds`, gaps between disjoint footprints (such as moving a ridge 32 blocks
/// west) are NOT merged together. Downstream smoothing filters in the unchanged suffix propagate
/// only where their bounds intersect an already-changed region.
pub fn changed_xz_regions(ops_before: &[LayerOp], ops_after: &[LayerOp]) -> Vec<[i32; 4]> {
    let (prefix, suffix) = unchanged_ends(ops_before, ops_after);
    let before_mid = &ops_before[prefix..ops_before.len() - suffix];
    let after_mid = &ops_after[prefix..ops_after.len() - suffix];
    let mut regions: Vec<[i32; 4]> = before_mid
        .iter()
        .chain(after_mid.iter())
        .map(LayerOp::bounds_xz)
        .collect();

    if regions.is_empty() {
        return Vec::new();
    }

    let suffix_ops = &ops_after[ops_after.len() - suffix..];
    for op in suffix_ops {
        if op.apron_padding() != 0 {
            let s = op.bounds_xz();
            let pad = op.apron_padding() as i32;
            let mut extra = Vec::new();
            for &r in &regions {
                let ix0 = r[0].max(s[0]);
                let iz0 = r[1].max(s[1]);
                let ix1 = r[2].min(s[2]);
                let iz1 = r[3].min(s[3]);
                if ix0 <= ix1 && iz0 <= iz1 {
                    extra.push([
                        ix0.saturating_sub(pad).max(s[0]),
                        iz0.saturating_sub(pad).max(s[1]),
                        ix1.saturating_add(pad).min(s[2]),
                        iz1.saturating_add(pad).min(s[3]),
                    ]);
                }
            }
            regions.extend(extra);
            merge_adjacent_regions(&mut regions);
        }
    }

    merge_adjacent_regions(&mut regions);
    regions.sort_unstable();
    regions
}

fn rects_touch_or_overlap(a: [i32; 4], b: [i32; 4]) -> bool {
    a[0] <= b[2].saturating_add(1)
        && b[0] <= a[2].saturating_add(1)
        && a[1] <= b[3].saturating_add(1)
        && b[1] <= a[3].saturating_add(1)
}

fn merge_adjacent_regions(regions: &mut Vec<[i32; 4]>) {
    let mut merged_any = true;
    while merged_any {
        merged_any = false;
        let mut i = 0;
        while i < regions.len() {
            let mut j = i + 1;
            while j < regions.len() {
                if rects_touch_or_overlap(regions[i], regions[j]) {
                    let b = regions.swap_remove(j);
                    regions[i] = [
                        regions[i][0].min(b[0]),
                        regions[i][1].min(b[1]),
                        regions[i][2].max(b[2]),
                        regions[i][3].max(b[3]),
                    ];
                    merged_any = true;
                } else {
                    j += 1;
                }
            }
            i += 1;
        }
    }
}

/// One ordered pass for stroke-only callers. Callers can inspect sub-block heights before materialization.
pub fn height(base: i32, at: [i32; 2], layers: &[Stroke]) -> Result<f64, ToolError> {
    let mut h = f64::from(base);
    for layer in layers {
        let w = layer.weight(at);
        if w > 0.0 {
            h = layer.blend.apply(h, w);
            if !h.is_finite() {
                return Err(invalid("non-finite height"));
            }
        }
    }
    Ok(h)
}

/// Evaluate continuous `f64` height for an arbitrary stack (including smoothing filters) at `at`.
pub fn eval_ops_at(
    at: [i32; 2],
    ops: &[LayerOp],
    mut read: impl FnMut([i32; 2]) -> Result<Option<Surface>, ToolError>,
) -> Result<Option<f64>, ToolError> {
    let total_pad: usize = ops.iter().map(LayerOp::apron_padding).sum();
    if total_pad == 0 && !ops.iter().any(|op| matches!(op, LayerOp::Trail(_))) {
        let Some(base) = read(at)? else {
            return Ok(None);
        };
        let mut h = f64::from(base.ground());
        for op in ops {
            if let LayerOp::Stroke(stroke) = op {
                let w = stroke.weight(at);
                if w > 0.0 {
                    h = stroke.blend.apply(h, w);
                    if !h.is_finite() {
                        return Err(invalid("non-finite height"));
                    }
                }
            }
        }
        return Ok(Some(h));
    }

    let side = 1 + 2 * total_pad;
    let budget = Budget::new(side * side + 16, 1);
    let heights =
        eval_continuous_grid(at, [1, 1], total_pad, budget, ops, &mut read, &mut || false)?;
    Ok(heights[total_pad + total_pad * side].map(|(h, _)| h))
}

type ColumnSample = Option<(f64, Option<i32>)>;

fn eval_continuous_grid(
    origin: [i32; 2],
    size: [usize; 2],
    pad: usize,
    budget: Budget,
    ops: &[LayerOp],
    read: &mut impl FnMut([i32; 2]) -> Result<Option<Surface>, ToolError>,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<Vec<ColumnSample>, ToolError> {
    let [width, depth] = size;
    if !size.into_iter().all(|n| (1..=MAX_SIDE).contains(&n)) {
        return Err(invalid("terrain dimensions must be 1..=512"));
    }
    let min = [origin[0], 0, origin[1]];
    let max = Box3i::single(min)
        .translate([width as i32 - 1, 0, depth as i32 - 1])?
        .max();
    let bounds = Box3i::new(min, max)?;
    if bounds.volume() > budget.max_output as u128 {
        return Err(ToolError::OutputBudgetExceeded {
            limit: budget.max_output,
            requested: bounds.volume(),
        });
    }

    let pad_i32 = i32::try_from(pad).map_err(|_| invalid("smooth apron overflow"))?;
    let outer = bounds.expand([pad_i32, 0, pad_i32])?;
    let count = outer.check_scan_budget(budget.max_scanned)?;
    let pitch = width + 2 * pad;
    let height_rows = depth + 2 * pad;

    let mut grid: Vec<Option<(f64, Option<i32>)>> = Vec::with_capacity(count);
    for wz in outer.min()[2]..=outer.max()[2] {
        for wx in outer.min()[0]..=outer.max()[0] {
            if cancelled() {
                return Err(ToolError::Cancelled {
                    scanned: grid.len(),
                });
            }
            let surf = read([wx, wz])?;
            grid.push(surf.map(|s| (f64::from(s.ground()), s.water())));
        }
    }

    let x0 = outer.min()[0];
    let z0 = outer.min()[2];
    let mut margin = 0usize;
    let mut trail_budget = 16_777_216usize;

    for op in ops {
        if cancelled() {
            return Err(ToolError::Cancelled { scanned: count });
        }
        let (op, mask) = match op {
            LayerOp::Trail(t) => (
                t.brush(),
                Some(t.weights(outer, &mut trail_budget, cancelled)?),
            ),
            _ => (*op, None),
        };
        match op {
            LayerOp::Trail(_) => unreachable!("trail contains a single brush"),
            LayerOp::Stroke(stroke) => {
                for dz in margin..(height_rows - margin) {
                    let wz = z0 + dz as i32;
                    for dx in margin..(pitch - margin) {
                        let wx = x0 + dx as i32;
                        let idx = dx + dz * pitch;
                        if let Some((h, water)) = grid[idx] {
                            let w = mask
                                .as_ref()
                                .map_or_else(|| stroke.weight([wx, wz]), |m| m[idx]);
                            if w > 0.0 {
                                let next_h = stroke.blend.apply(h, w);
                                if !next_h.is_finite() {
                                    return Err(invalid("non-finite height"));
                                }
                                grid[idx] = Some((next_h, water));
                            }
                        }
                    }
                }
            }
            LayerOp::Smooth(smooth) => {
                let kr = smooth.kernel_radius as isize;
                for _ in 0..smooth.iterations {
                    margin += smooth.kernel_radius;
                    let mut next = grid.clone();
                    for dz in margin..(height_rows - margin) {
                        let wz = z0 + dz as i32;
                        for dx in margin..(pitch - margin) {
                            let wx = x0 + dx as i32;
                            let idx = dx + dz * pitch;
                            let Some((center_h, water)) = grid[idx] else {
                                continue;
                            };
                            let w = mask
                                .as_ref()
                                .map_or_else(|| smooth.weight([wx, wz]), |m| m[idx]);
                            if w <= 0.0 {
                                continue;
                            }
                            let mut weighted_sum = 0.0;
                            let mut weight_total = 0.0;
                            for oz in -kr..=kr {
                                for ox in -kr..=kr {
                                    let dist_sq = (ox * ox + oz * oz) as f64;
                                    if dist_sq > (kr * kr) as f64 {
                                        continue;
                                    }
                                    let nx = (dx as isize + ox) as usize;
                                    let nz = (dz as isize + oz) as usize;
                                    if let Some((nh, _)) = grid[nx + nz * pitch] {
                                        let kw = 1.0 / (1.0 + dist_sq.sqrt());
                                        weighted_sum += nh * kw;
                                        weight_total += kw;
                                    }
                                }
                            }
                            if weight_total > 0.0 {
                                let avg = weighted_sum / weight_total;
                                let smoothed = center_h + w * (avg - center_h);
                                if !smoothed.is_finite() {
                                    return Err(invalid("non-finite smoothed height"));
                                }
                                next[idx] = Some((smoothed, water));
                            }
                        }
                    }
                    grid = next;
                }
            }
        }
    }

    Ok(grid)
}

/// Preserve an existing water plane only where it is above the final ground.
/// A dry input never implicitly floods. Hydrology is a separate operation.
pub fn sample(
    origin: [i32; 2],
    size: [usize; 2],
    budget: Budget,
    layers: &[Stroke],
    mut read: impl FnMut([i32; 2]) -> Result<Option<Surface>, ToolError>,
    cancelled: impl FnMut() -> bool,
) -> Result<HeightTile, ToolError> {
    HeightTile::sample(
        origin,
        size,
        budget,
        |at| {
            let Some(base) = read(at)? else {
                return Ok(None);
            };
            let y = height(base.ground(), at, layers)?.round();
            if !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&y) {
                return Err(invalid("quantized ground outside i32"));
            }
            let ground = y as i32;
            Surface::new(ground, base.water().filter(|level| *level > ground)).map(Some)
        },
        cancelled,
    )
}

/// Evaluates an arbitrary layer stack (strokes + smoothing + object/world spaces) over an expanded
/// apron and quantizes once into a `HeightTile`.
pub fn sample_ops(
    origin: [i32; 2],
    size: [usize; 2],
    budget: Budget,
    ops: &[LayerOp],
    mut read: impl FnMut([i32; 2]) -> Result<Option<Surface>, ToolError>,
    mut cancelled: impl FnMut() -> bool,
) -> Result<HeightTile, ToolError> {
    let smooth_pad: usize = ops.iter().map(LayerOp::apron_padding).sum();
    if smooth_pad == 0 && !ops.iter().any(|op| matches!(op, LayerOp::Trail(_))) {
        return HeightTile::sample(
            origin,
            size,
            budget,
            |at| {
                let Some(base) = read(at)? else {
                    return Ok(None);
                };
                let mut h = f64::from(base.ground());
                for op in ops {
                    if let LayerOp::Stroke(stroke) = op {
                        let w = stroke.weight(at);
                        if w > 0.0 {
                            h = stroke.blend.apply(h, w);
                            if !h.is_finite() {
                                return Err(invalid("non-finite height"));
                            }
                        }
                    }
                }
                let y = h.round();
                if !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&y) {
                    return Err(invalid("quantized ground outside i32"));
                }
                let ground = y as i32;
                Surface::new(ground, base.water().filter(|level| *level > ground)).map(Some)
            },
            cancelled,
        );
    }

    // Read core + 1-cell border (for HeightTile::max_step) + smooth_pad (for neighborhood filters).
    let total_pad = 1 + smooth_pad;
    let grid = eval_continuous_grid(
        origin,
        size,
        total_pad,
        budget,
        ops,
        &mut read,
        &mut cancelled,
    )?;
    let pitch = size[0] + 2 * total_pad;
    let x0 = origin[0] - total_pad as i32;
    let z0 = origin[1] - total_pad as i32;

    HeightTile::sample(
        origin,
        size,
        budget,
        |[wx, wz]| {
            let dx = usize::try_from(wx - x0).map_err(|_| invalid("apron x out of range"))?;
            let dz = usize::try_from(wz - z0).map_err(|_| invalid("apron z out of range"))?;
            let Some((h, water)) = grid[dx + dz * pitch] else {
                return Ok(None);
            };
            let y = h.round();
            if !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&y) {
                return Err(invalid("quantized ground outside i32"));
            }
            let ground = y as i32;
            Surface::new(ground, water.filter(|level| *level > ground)).map(Some)
        },
        cancelled,
    )
}
