//! Discrete 3D voxel geometry generators producing composable [`Selection`]s.

use crate::tools::{Box3i, Budget, Selection, ToolError};

/// World coordinate axis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Axis {
    X,
    Y,
    Z,
}

impl Axis {
    pub(crate) const fn index(self) -> usize {
        match self {
            Self::X => 0,
            Self::Y => 1,
            Self::Z => 2,
        }
    }
}

/// Fill mode for volumetric shapes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShapeMode {
    /// Includes all voxels inside or on the boundary.
    Solid,
    /// Includes only voxels inside whose 6-neighborhood contains at least one outside voxel.
    Hollow,
}

const FACE_OFFSETS: [[i64; 3]; 6] = [
    [-1, 0, 0],
    [1, 0, 0],
    [0, -1, 0],
    [0, 1, 0],
    [0, 0, -1],
    [0, 0, 1],
];

fn checked_axis_span(
    center: i32,
    radius: u32,
    op: &'static str,
    at: [i32; 3],
) -> Result<(i32, i32), ToolError> {
    let r = i64::from(radius);
    let min = i64::from(center) - r;
    let max = i64::from(center) + r;
    let min_i32 =
        i32::try_from(min).map_err(|_| ToolError::CoordinateOverflow { operation: op, at })?;
    let max_i32 =
        i32::try_from(max).map_err(|_| ToolError::CoordinateOverflow { operation: op, at })?;
    Ok((min_i32, max_i32))
}

/// Generates a 26-connected discrete 3D Bresenham line between `start` and `end`.
///
/// Endpoints are canonicalized before stepping so `line(a, b) == line(b, a)`
/// for all inputs. Uses `i64` deltas to avoid overflow across `i32` extremes.
pub fn line(start: [i32; 3], end: [i32; 3], budget: Budget) -> Result<Selection, ToolError> {
    let (a, b) = if start <= end {
        (start, end)
    } else {
        (end, start)
    };

    let d = [
        (i64::from(b[0]) - i64::from(a[0])).unsigned_abs(),
        (i64::from(b[1]) - i64::from(a[1])).unsigned_abs(),
        (i64::from(b[2]) - i64::from(a[2])).unsigned_abs(),
    ];
    let step = [
        if b[0] >= a[0] { 1i32 } else { -1i32 },
        if b[1] >= a[1] { 1i32 } else { -1i32 },
        if b[2] >= a[2] { 1i32 } else { -1i32 },
    ];

    let major = if d[0] >= d[1] && d[0] >= d[2] {
        0
    } else if d[1] >= d[0] && d[1] >= d[2] {
        1
    } else {
        2
    };
    let steps = (d[major] as u128) + 1;
    if steps > budget.max_scanned as u128 {
        return Err(ToolError::ScanBudgetExceeded {
            limit: budget.max_scanned,
            requested: steps,
        });
    }
    if steps > budget.max_output as u128 {
        return Err(ToolError::OutputBudgetExceeded {
            limit: budget.max_output,
            requested: steps,
        });
    }

    let other1 = (major + 1) % 3;
    let other2 = (major + 2) % 3;
    let dm = d[major] as i128;
    let d1 = d[other1] as i128;
    let d2 = d[other2] as i128;

    let mut p1 = 2 * d1 - dm;
    let mut p2 = 2 * d2 - dm;
    let mut cur = a;

    let mut sel = Selection::empty();
    sel.insert(cur);

    for _ in 0..d[major] {
        cur[major] += step[major];
        if p1 >= 0 {
            cur[other1] += step[other1];
            p1 -= 2 * dm;
        }
        if p2 >= 0 {
            cur[other2] += step[other2];
            p2 -= 2 * dm;
        }
        p1 += 2 * d1;
        p2 += 2 * d2;
        sel.insert(cur);
    }

    Ok(sel)
}

/// Generates a solid or hollow sphere centered at `center` with exact integer
/// radius condition `dx² + dy² + dz² <= radius²`.
pub fn sphere(
    center: [i32; 3],
    radius: u32,
    mode: ShapeMode,
    budget: Budget,
) -> Result<Selection, ToolError> {
    let (min_x, max_x) = checked_axis_span(center[0], radius, "sphere", center)?;
    let (min_y, max_y) = checked_axis_span(center[1], radius, "sphere", center)?;
    let (min_z, max_z) = checked_axis_span(center[2], radius, "sphere", center)?;
    let bounds = Box3i::new([min_x, min_y, min_z], [max_x, max_y, max_z])?;
    bounds.check_scan_budget(budget.max_scanned)?;

    let r2 = i128::from(radius) * i128::from(radius);
    let inside = |dx: i128, dy: i128, dz: i128| dx * dx + dy * dy + dz * dz <= r2;

    let mut sel = Selection::empty();
    for at in bounds.iter_canonical() {
        let dx = i128::from(at[0]) - i128::from(center[0]);
        let dy = i128::from(at[1]) - i128::from(center[1]);
        let dz = i128::from(at[2]) - i128::from(center[2]);
        if !inside(dx, dy, dz) {
            continue;
        }
        if mode == ShapeMode::Hollow
            && FACE_OFFSETS.iter().all(|o| {
                inside(
                    dx + i128::from(o[0]),
                    dy + i128::from(o[1]),
                    dz + i128::from(o[2]),
                )
            })
        {
            continue;
        }
        sel.insert_checked(at, budget.max_output)?;
    }

    Ok(sel)
}

/// Generates an axis-aligned solid or hollow ellipsoid centered at `center`.
///
/// Any axis with radius `0` collapses cleanly to the center plane/line/point.
pub fn ellipsoid(
    center: [i32; 3],
    radii: [u32; 3],
    mode: ShapeMode,
    budget: Budget,
) -> Result<Selection, ToolError> {
    let (min_x, max_x) = checked_axis_span(center[0], radii[0], "ellipsoid", center)?;
    let (min_y, max_y) = checked_axis_span(center[1], radii[1], "ellipsoid", center)?;
    let (min_z, max_z) = checked_axis_span(center[2], radii[2], "ellipsoid", center)?;
    let bounds = Box3i::new([min_x, min_y, min_z], [max_x, max_y, max_z])?;
    bounds.check_scan_budget(budget.max_scanned)?;

    let inside = |d: [i128; 3]| -> Result<bool, ToolError> {
        let mut active_radii = [1i128; 3];
        for axis in 0..3 {
            if radii[axis] == 0 {
                if d[axis] != 0 {
                    return Ok(false);
                }
            } else {
                active_radii[axis] = i128::from(radii[axis]);
            }
        }
        // Normalize exact equation across active axes using cross-multiplied integer terms.
        let mut lhs = 0i128;
        let mut rhs = 1i128;
        for axis in 0..3 {
            if radii[axis] == 0 {
                continue;
            }
            let r2 = active_radii[axis] * active_radii[axis];
            rhs = rhs.checked_mul(r2).ok_or(ToolError::CoordinateOverflow {
                operation: "ellipsoid",
                at: center,
            })?;
        }
        for axis in 0..3 {
            if radii[axis] == 0 {
                continue;
            }
            let r2 = active_radii[axis] * active_radii[axis];
            let weight = rhs / r2;
            let term =
                (d[axis] * d[axis])
                    .checked_mul(weight)
                    .ok_or(ToolError::CoordinateOverflow {
                        operation: "ellipsoid",
                        at: center,
                    })?;
            lhs = lhs.checked_add(term).ok_or(ToolError::CoordinateOverflow {
                operation: "ellipsoid",
                at: center,
            })?;
        }
        Ok(lhs <= rhs)
    };

    let mut sel = Selection::empty();
    for at in bounds.iter_canonical() {
        let d = [
            i128::from(at[0]) - i128::from(center[0]),
            i128::from(at[1]) - i128::from(center[1]),
            i128::from(at[2]) - i128::from(center[2]),
        ];
        if !inside(d)? {
            continue;
        }
        if mode == ShapeMode::Hollow {
            let mut all_neighbors_inside = true;
            for o in FACE_OFFSETS {
                let nd = [
                    d[0] + i128::from(o[0]),
                    d[1] + i128::from(o[1]),
                    d[2] + i128::from(o[2]),
                ];
                if !inside(nd)? {
                    all_neighbors_inside = false;
                    break;
                }
            }
            if all_neighbors_inside {
                continue;
            }
        }
        sel.insert_checked(at, budget.max_output)?;
    }

    Ok(sel)
}

/// Generates a solid or hollow cylinder extending `height` layers along `axis`
/// starting from `center[axis]` (`center[axis]..=center[axis] + height - 1`).
///
/// - `height == 0` yields an empty selection.
/// - `radius == 0` yields a 1-voxel-wide column along `axis`.
pub fn cylinder(
    center: [i32; 3],
    axis: Axis,
    radius: u32,
    height: u32,
    mode: ShapeMode,
    budget: Budget,
) -> Result<Selection, ToolError> {
    if height == 0 {
        return Ok(Selection::empty());
    }

    let a_idx = axis.index();
    let u_idx = (a_idx + 1) % 3;
    let v_idx = (a_idx + 2) % 3;

    let mut min = [0i32; 3];
    let mut max = [0i32; 3];

    let max_a = i64::from(center[a_idx]) + i64::from(height) - 1;
    min[a_idx] = center[a_idx];
    max[a_idx] = i32::try_from(max_a).map_err(|_| ToolError::CoordinateOverflow {
        operation: "cylinder",
        at: center,
    })?;

    (min[u_idx], max[u_idx]) = checked_axis_span(center[u_idx], radius, "cylinder", center)?;
    (min[v_idx], max[v_idx]) = checked_axis_span(center[v_idx], radius, "cylinder", center)?;

    let bounds = Box3i::new(min, max)?;
    bounds.check_scan_budget(budget.max_scanned)?;

    let r2 = i128::from(radius) * i128::from(radius);
    let inside = |at: [i128; 3]| -> bool {
        if at[a_idx] < i128::from(min[a_idx]) || at[a_idx] > i128::from(max[a_idx]) {
            return false;
        }
        let du = at[u_idx] - i128::from(center[u_idx]);
        let dv = at[v_idx] - i128::from(center[v_idx]);
        du * du + dv * dv <= r2
    };

    let mut sel = Selection::empty();
    for at in bounds.iter_canonical() {
        let p = [i128::from(at[0]), i128::from(at[1]), i128::from(at[2])];
        if !inside(p) {
            continue;
        }
        if mode == ShapeMode::Hollow
            && FACE_OFFSETS.iter().all(|o| {
                inside([
                    p[0] + i128::from(o[0]),
                    p[1] + i128::from(o[1]),
                    p[2] + i128::from(o[2]),
                ])
            })
        {
            continue;
        }
        sel.insert_checked(at, budget.max_output)?;
    }

    Ok(sel)
}
