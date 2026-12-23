//! Ordered ground edits in world XZ. The source stays immutable. Heights are
//! rounded only after the entire stack, including samples in the tile apron.
use super::{Budget, HeightTile, Surface, ToolError};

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
#[derive(Clone, Copy, Debug)]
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

impl Stroke {
    pub fn new(
        start: [i32; 2],
        end: [i32; 2],
        radius: f64,
        strength: f64,
        falloff: Falloff,
        blend: Blend,
    ) -> Result<Self, ToolError> {
        if !radius.is_finite() || radius <= 0.0 || !(0.0..=1.0).contains(&strength) {
            return Err(invalid(
                "expected positive finite radius and strength in [0,1]",
            ));
        }
        let (Blend::Set(v) | Blend::RaiseTo(v) | Blend::LowerTo(v) | Blend::Offset(v)) = blend;
        if !v.is_finite() {
            return Err(invalid("height parameter must be finite"));
        }
        let start = start.map(f64::from);
        let end = end.map(f64::from);
        let vector = [end[0] - start[0], end[1] - start[1]];
        let length_sq = vector[0] * vector[0] + vector[1] * vector[1];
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

    fn weight(&self, [x, z]: [i32; 2]) -> f64 {
        let dx = f64::from(x) - self.start[0];
        let dz = f64::from(z) - self.start[1];
        let [vx, vz] = self.vector;
        let t = if self.length_sq == 0.0 {
            0.0
        } else {
            ((dx * vx + dz * vz) / self.length_sq).clamp(0.0, 1.0)
        };
        let distance = (dx - t * vx).hypot(dz - t * vz);
        let w = (1.0 - distance / self.radius).max(0.0);
        self.strength
            * match self.falloff {
                Falloff::Linear => w,
                Falloff::Smooth => w * w * (3.0 - 2.0 * w),
            }
    }
}

/// One ordered pass. Callers can inspect sub-block heights before materialization.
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
