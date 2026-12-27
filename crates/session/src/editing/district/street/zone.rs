//! Fixed-area street seeds. The normal corridor solver owns all segments;
//! a polygon boundary, unknown bank or cliff cannot complete a block.
use super::*;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Layout {
    Block,
    Market,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Zone {
    pub outline: Vec<Xz>,
    pub layout: Layout,
}
impl Zone {
    pub(super) fn mask(&self) -> Result<BoundaryRegion> {
        if self.outline.len() > 256
            || self
                .outline
                .iter()
                .flatten()
                .any(|n| n.unsigned_abs() > 30_000_000)
        {
            return Err("街区轮廓超过 256 个控制点或坐标越界");
        }
        BoundaryRegion::new(self.outline.clone(), vec![], Boundary::Exact, 0, 0, 0)
            .map_err(|_| "街区轮廓未闭合、重复或自交")
    }
    pub(super) fn bounds(&self) -> Result<Bounds> {
        let mut min = [i32::MAX; 2];
        let mut max = [i32::MIN; 2];
        for p in &self.outline {
            for i in 0..2 {
                min[i] = min[i].min(p[i]);
                max[i] = max[i].max(p[i] - 1);
            }
        }
        if (0..2).any(|i| !(7..128).contains(&max[i].abs_diff(min[i]))) {
            return Err("请圈选 8 至 128 格宽、8 至 128 格深的街区");
        }
        Ok(Bounds { min, max })
    }
    pub(super) fn anchors(&self, facts: &Facts, width: u16) -> Result<Vec<Xz>> {
        let r = i32::from(width / 2);
        let mut viable = BTreeSet::new();
        for c in &facts.cells {
            let [x, z] = c.at;
            let Ok(s) = site::admission(facts, c.at) else {
                continue;
            };
            let fits = (-r..=r).all(|dx| {
                (-r..=r).all(|dz| {
                    site::admission(facts, [x + dx, z + dz])
                        .is_ok_and(|v| v.ground().abs_diff(s.ground()) <= 1)
                })
            });
            if fits {
                viable.insert(c.at);
            }
        }
        let Bounds {
            min: [x, z],
            max: [u, v],
        } = self.bounds()?;
        let pads = (r + 6).min((u - x).min(v - z) / 4);
        let near = |[a, b]: Xz| {
            viable
                .iter()
                .min_by_key(|&&[x, z]| x.abs_diff(a) + z.abs_diff(b))
                .copied()
                .ok_or("区域没有满足路宽的已知干地")
        };
        let anchors = match self.layout {
            Layout::Block => {
                let mut corners = vec![
                    near([x + pads, z + pads])?,
                    near([u - pads, z + pads])?,
                    near([u - pads, v - pads])?,
                    near([x + pads, v - pads])?,
                ];
                if corners.iter().copied().collect::<BTreeSet<_>>().len() != 4 {
                    return Err("区域过窄或被阻断，无法围合街区");
                }
                corners.push(corners[0]);
                corners
            }
            Layout::Market => {
                // Prefer the actual shoreline direction over the orientation
                // of the selection. A wide box can straddle a north/south bank.
                let mut shore_lo = [i32::MAX; 2];
                let mut shore_hi = [i32::MIN; 2];
                for &p in &viable {
                    if facts
                        .get(p)
                        .and_then(|f| f.distance_to_water)
                        .is_some_and(|d| d <= r as u32 + 2)
                    {
                        for i in 0..2 {
                            shore_lo[i] = shore_lo[i].min(p[i]);
                            shore_hi[i] = shore_hi[i].max(p[i]);
                        }
                    }
                }
                let span = [0, 1].map(|i| shore_hi[i].saturating_sub(shore_lo[i]));
                let tidal = span[0].max(span[1]) >= 6;
                let along = if tidal {
                    usize::from(span[1] > span[0])
                } else {
                    usize::from(v - z > u - x)
                };
                let edge = |a: i32| {
                    viable
                        .iter()
                        .min_by_key(|&&p| {
                            let water = facts.get(p).and_then(|f| f.distance_to_water).map_or(
                                (p[1 - along] - (if along == 0 { z + v } else { x + u }) / 2)
                                    .unsigned_abs()
                                    + 10,
                                |d| d.abs_diff(3),
                            );
                            (p[along].abs_diff(a) * 3 + water, p)
                        })
                        .copied()
                        .ok_or("沿岸市场缺少合适的临街地面")
                };
                let a = edge(if tidal {
                    shore_lo[along]
                } else if along == 0 {
                    x + r
                } else {
                    z + r
                })?;
                let b = edge(if tidal {
                    shore_hi[along]
                } else if along == 0 {
                    u - r
                } else {
                    v - r
                })?;
                if a[along].abs_diff(b[along]) < 6 {
                    return Err("区域没有足够长的临街地面");
                }
                vec![a, b]
            }
        };
        Ok(anchors)
    }
}
