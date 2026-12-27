//! A gesture is one mask, even for smoothing and self-intersections. Each
//! segment competes for the maximum brush weight, never for an extra pass.
use super::{Box3i, Falloff, LayerOp, SmoothBrush, Stroke, ToolError, invalid, segment_weight};

#[derive(Clone, Copy, Debug, PartialEq)]
enum Brush {
    Height(Stroke),
    Smooth(SmoothBrush),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trail<'a> {
    points: &'a [[f64; 2]],
    delta: [f64; 2],
    brush: Brush,
}

impl<'a> Trail<'a> {
    pub fn new(op: LayerOp<'_>, points: &'a [[f64; 2]]) -> Result<Self, ToolError> {
        let brush = match op {
            LayerOp::Stroke(s) => Brush::Height(s),
            LayerOp::Smooth(s) => Brush::Smooth(s),
            LayerOp::Trail(_) => return Err(invalid("nested terrain trail")),
        };
        let trail = Self {
            brush,
            points,
            delta: [0.0; 2],
        };
        if !(1..=4096).contains(&points.len()) || trail.params().0 > 512.0 {
            return Err(invalid("invalid terrain trail budget"));
        }
        trail.translate([0.0; 2])
    }

    pub(super) fn translate(&self, by: [f64; 2]) -> Result<Self, ToolError> {
        let delta = [self.delta[0] + by[0], self.delta[1] + by[1]];
        if !self
            .points
            .iter()
            .all(|p| (0..2).all(|i| (p[i] + delta[i]).abs() <= 60_000_000.0))
        {
            return Err(invalid("invalid terrain sample"));
        }
        Ok(Self { delta, ..*self })
    }

    pub(super) fn brush(&self) -> LayerOp<'static> {
        match self.brush {
            Brush::Height(s) => LayerOp::Stroke(s),
            Brush::Smooth(s) => LayerOp::Smooth(s),
        }
    }

    fn params(&self) -> (f64, f64, Falloff) {
        match self.brush {
            Brush::Height(s) => (s.radius, s.strength, s.falloff),
            Brush::Smooth(s) => (s.radius, s.strength, s.falloff),
        }
    }

    fn moved(&self, p: [f64; 2]) -> [f64; 2] {
        [p[0] + self.delta[0], p[1] + self.delta[1]]
    }

    pub(super) fn bounds_xz(&self) -> [i32; 4] {
        let pad = self.params().0.ceil() as i32 + self.brush().apron_padding() as i32;
        let mut b = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        for &p in self.points {
            let p = self.moved(p);
            for i in 0..2 {
                b[i] = b[i].min(p[i].floor() as i32 - pad);
                b[i + 2] = b[i + 2].max(p[i].ceil() as i32 + pad);
            }
        }
        b
    }

    pub(super) fn weights(
        &self,
        bounds: Box3i,
        remaining: &mut usize,
        cancelled: &mut impl FnMut() -> bool,
    ) -> Result<Vec<f64>, ToolError> {
        let [x0, _, z0] = bounds.min();
        let [x1, _, z1] = bounds.max();
        let pitch = bounds.size()[0] as usize;
        let mut mask = vec![0.0f64; bounds.volume() as usize];
        let (radius, strength, falloff) = self.params();
        let mut a = self.moved(self.points[0]);
        for &p in &self.points[usize::from(self.points.len() > 1)..] {
            let b = self.moved(p);
            let dx = b[0] - a[0];
            let dz = b[1] - a[1];
            let len = dx * dx + dz * dz;
            let left = x0.max((a[0].min(b[0]) - radius).ceil() as i32);
            let right = x1.min((a[0].max(b[0]) + radius).floor() as i32);
            let top = z0.max((a[1].min(b[1]) - radius).ceil() as i32);
            let bottom = z1.min((a[1].max(b[1]) + radius).floor() as i32);
            if left <= right && top <= bottom {
                let cost = (right - left + 1) as usize * (bottom - top + 1) as usize;
                *remaining = remaining
                    .checked_sub(cost)
                    .ok_or(ToolError::ScanBudgetExceeded {
                        limit: 16_777_216,
                        requested: (16_777_216 - *remaining + cost) as u128,
                    })?;
                for z in top..=bottom {
                    if cancelled() {
                        return Err(ToolError::Cancelled {
                            scanned: 16_777_216 - *remaining,
                        });
                    }
                    for x in left..=right {
                        let i = (x - x0) as usize + (z - z0) as usize * pitch;
                        mask[i] = mask[i].max(segment_weight(
                            a,
                            [dx, dz],
                            len,
                            radius,
                            strength,
                            falloff,
                            [x, z],
                        ));
                    }
                }
            }
            a = b;
        }
        Ok(mask)
    }
}
