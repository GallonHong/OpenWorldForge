//! Visibility for the read-only 3 x 3 window. Only the rendering pass sees this
//! mask. The original column heights, selection and source bytes are untouched.
use super::{CANCELLED, Coord, Result, Surface, Volume};
use owf_geometry::Kind;
use std::collections::VecDeque;

const SIDE: usize = 48;
const STRIDE: usize = SIDE * SIDE;
const BLOCKED: u8 = u8::MAX;
const COVERED: u8 = BLOCKED - 1;
// A short walk from a skylit column keeps overhangs, bridge undersides and
// entrances visible, without following a connected tunnel through the map.
const REACH: u8 = 12;

pub(crate) struct Exposure {
    origin: Coord,
    base: i32,
    height: usize,
    distance: Vec<u8>,
    open: Vec<i32>,
}

fn horizontal(col: usize) -> [Option<usize>; 4] {
    let x = col % SIDE;
    [
        (x > 0).then(|| col - 1),
        (x < SIDE - 1).then_some(col + 1),
        col.checked_sub(SIDE),
        (col < STRIDE - SIDE).then_some(col + SIDE),
    ]
}
impl Exposure {
    /// Recalculate open air from the committed/preview volume, not the read-only
    /// source tiles. A door or a roof can change exposure across a page seam.
    pub(crate) fn edited(volume: &mut Volume, center: Coord) -> Result<Self> {
        let bounds = (volume.min, volume.max);
        super::hide_markers(volume, &|| false)?;
        (volume.min, volume.max) = bounds;
        let columns: std::collections::BTreeSet<_> = volume
            .known_pages
            .iter()
            .filter(|&&p| volume.in_view(p))
            .map(|p| [p[0], p[2]])
            .collect();
        let mut tiles = Vec::with_capacity(columns.len());
        for [chunk_x, chunk_z] in columns {
            let mut tile = Surface {
                chunk_x,
                chunk_z,
                status: "loaded",
                diagnostic: None,
                ids: vec![],
                top: vec![],
                bands: None,
                open_y: None,
            };
            tile.scan(volume, &|| false)?;
            tiles.push(tile);
        }
        Self::build(volume, center, &mut tiles, || false)
    }
    pub(crate) fn into_columns(self) -> Vec<i32> {
        self.open
    }
    pub(super) fn build(
        volume: &Volume,
        center: Coord,
        tiles: &mut [Surface],
        cancelled: impl Fn() -> bool,
    ) -> Result<Self> {
        let origin = center.map(|c| (c - 1) * 16);
        let base = volume.min[1];
        let height = volume.max[1].abs_diff(base) as usize + 1;
        if height > 512 {
            return Err("只读高度超出预览预算");
        }
        let kinds = volume
            .states
            .iter()
            .map(owf_geometry::kind)
            .collect::<Vec<_>>();
        let mut distance = vec![BLOCKED; STRIDE * height];
        let mut open = vec![i32::MAX; STRIDE];
        // Fill sky columns first. Unknown chunks are never flood-fill seeds.
        for tile in tiles.iter().filter(|t| t.status == "loaded") {
            if cancelled() {
                return Err(CANCELLED);
            }
            let x0 = tile.chunk_x * 16;
            let z0 = tile.chunk_z * 16;
            // Check page availability once per height instead of repeatedly
            // searching two page trees for each of the 256 columns.
            let known = (0..height)
                .map(|h| {
                    let page = [tile.chunk_x, (base + h as i32).div_euclid(16), tile.chunk_z];
                    volume.known_pages.contains(&page) || volume.pages.contains(&page)
                })
                .collect::<Vec<_>>();
            for (i, &top) in tile.top.iter().enumerate() {
                let x = x0 + (i % 16) as i32;
                let z = z0 + (i / 16) as i32;
                let col = (x - origin[0]) as usize + (z - origin[1]) as usize * SIDE;
                let mut sky = true;
                open[col] = volume.max[1].saturating_add(1);
                for h in (0..height).rev() {
                    let y = base + h as i32;
                    let p = col + h * STRIDE;
                    if y <= top {
                        if !known[h] {
                            sky = false;
                            continue;
                        }
                        let id = volume.grid.get([x, y, z]).copied().unwrap_or(0);
                        if id != 0 && kinds[id as usize] == Kind::Solid {
                            sky = false;
                            continue;
                        }
                    }
                    if sky {
                        open[col] = y;
                    }
                    distance[p] = if sky { 0 } else { COVERED };
                }
            }
        }
        // Enqueue only the covered side of vertical skylight boundaries.
        let mut queue = VecDeque::new();
        for col in 0..STRIDE {
            if open[col] == i32::MAX {
                continue;
            }
            let neighbor = horizontal(col)
                .into_iter()
                .flatten()
                .map(|c| open[c])
                .min()
                .unwrap_or(open[col]);
            for y in neighbor..open[col] {
                let p = col + (y - base) as usize * STRIDE;
                if distance[p] == COVERED {
                    distance[p] = 1;
                    queue.push_back(p);
                }
            }
        }
        let mut visited = 0usize;
        while let Some(p) = queue.pop_front() {
            if visited.is_multiple_of(4096) && cancelled() {
                return Err(CANCELLED);
            }
            visited += 1;
            let d = distance[p];
            let col = p % STRIDE;
            open[col] = open[col].min(base + (p / STRIDE) as i32);
            if d == REACH {
                continue;
            }
            let mut step = |n: usize| {
                if distance[n] == COVERED {
                    distance[n] = d + 1;
                    queue.push_back(n);
                }
            };
            for adj in horizontal(col).into_iter().flatten() {
                step(p - col + adj);
            }
            if p >= STRIDE {
                step(p - STRIDE);
            }
            if p + STRIDE < height * STRIDE {
                step(p + STRIDE);
            }
        }
        for tile in tiles.iter_mut().filter(|t| t.status == "loaded") {
            let col = (tile.chunk_x * 16 - origin[0]) as usize
                + (tile.chunk_z * 16 - origin[1]) as usize * SIDE;
            tile.open_y = Some(
                (0..256)
                    .map(|i| open[col + i % 16 + i / 16 * SIDE])
                    .collect(),
            );
        }
        Ok(Self {
            origin,
            base,
            height,
            distance,
            open,
        })
    }

    pub(crate) fn visible(&self, [x, y, z]: [i32; 3], face: usize, kind: Kind) -> bool {
        let x = (x - self.origin[0]) as usize;
        let z = (z - self.origin[1]) as usize;
        let col = x + z * SIDE;
        let h = (y - self.base) as usize;
        let cell = h * STRIDE + col;
        if kind != Kind::Solid && self.distance[cell] <= REACH {
            return true;
        }
        let next = match face {
            0 if x > 0 => cell - 1,
            1 if x < SIDE - 1 => cell + 1,
            2 if h > 0 => cell - STRIDE,
            3 if h + 1 == self.height => return true,
            3 => cell + STRIDE,
            4 if z > 0 => cell - SIDE,
            5 if z < SIDE - 1 => cell + SIDE,
            _ => return y >= self.open[col].saturating_sub(2),
        };
        if self.open[next % STRIDE] == i32::MAX {
            return y >= self.open[col].saturating_sub(2);
        }
        self.distance[next] <= REACH
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_world::block::BlockState;
    use std::collections::BTreeSet;

    fn window(world: &Volume, center: Coord) -> Vec<Surface> {
        let mut tiles = vec![];
        for x in center[0] - 1..=center[0] + 1 {
            let mut tile = Surface {
                chunk_x: x,
                chunk_z: 0,
                status: "loaded",
                diagnostic: None,
                top: vec![],
                ids: vec![],
                open_y: None,
                bands: None,
            };
            tile.scan(world, &|| false).unwrap();
            tiles.push(tile);
        }
        tiles
    }
    #[test]
    fn open_air_reaches_under_bridges_and_across_negative_page_seams_but_not_into_sealed_stations()
    {
        let mut world = Volume::new("demo");
        let rock = world
            .register(BlockState::new("minecraft:stone").unwrap())
            .unwrap();
        for x in -16..32 {
            for z in 0..16 {
                world.put([x, -2, z], rock).unwrap();
                if (-4..=3).contains(&x) {
                    world.put([x, 4, z], rock).unwrap();
                }
                if x >= 8 {
                    world.put([x, 5, z], rock).unwrap();
                    if z != 8 {
                        world.put([x, 0, z], rock).unwrap();
                    }
                }
            }
        }
        for x in 12..=16 {
            for z in 1..=5 {
                for y in 1..5 {
                    if x == 12 || x == 16 || z == 1 || z == 5 {
                        world.put([x, y, z], rock).unwrap();
                    }
                }
            }
        }
        let mut tiles = window(&world, [0, 0]);
        let exposure = Exposure::build(&world, [0, 0], &mut tiles, || false).unwrap();
        assert!(exposure.visible([0, -2, 8], 3, Kind::Solid));
        assert!(exposure.visible([-1, 4, 8], 2, Kind::Solid));
        assert_eq!(tiles[1].top[8 * 16], 4);
        assert_eq!(tiles[1].open_y.as_ref().unwrap()[8 * 16], -1);
        assert!(exposure.visible([8, -2, 8], 3, Kind::Solid));
        assert!(!exposure.visible([14, 0, 3], 3, Kind::Solid));
        assert!(!exposure.visible([23, -2, 8], 3, Kind::Solid));
        assert!(exposure.visible([14, 5, 3], 3, Kind::Solid));
        let top = tiles[1].top.clone();
        let surface = crate::voxels::render_filtered(
            world.clone(),
            i32::MIN,
            i32::MAX,
            &[],
            &BTreeSet::new(),
            false,
            |p, f, k| exposure.visible(p, f, k),
        )
        .unwrap();
        let underground =
            crate::voxels::render_cached(world.clone(), -21, 2, &[], &BTreeSet::new(), false)
                .unwrap();
        let json = serde_json::to_value(underground).unwrap();
        assert_eq!(json["max"][1], 2);
        assert_eq!(serde_json::to_value(surface).unwrap()["max"][1], 5);
        assert_eq!(top, window(&world, [0, 0])[1].top);
        assert_eq!(world.grid.get([14, 5, 3]), Some(&rock));
        assert!(Exposure::build(&world, [0, 0], &mut tiles, || true).is_err());
    }
}
