//! A disposable projection for browser maps. Never return an incomplete Volume
//! to a caller: only the validated palette, diagnostics and top columns survive.
use super::{Tile, Window};
use crate::{Result, Volume};

pub struct SurfaceTile {
    pub tile: Tile,
    pub top: Vec<i32>,
    pub ids: Vec<u16>,
}
pub struct SurfaceWindow {
    pub tiles: Vec<SurfaceTile>,
    pub palette: Vec<String>,
}
pub(super) struct Projection {
    marker: fn(&str) -> bool,
    columns: Vec<Columns>,
}
impl Projection {
    pub(super) fn new(marker: fn(&str) -> bool) -> Self {
        Self {
            marker,
            columns: Vec::with_capacity(9),
        }
    }
    pub(super) fn start(&mut self) -> &mut Columns {
        self.columns.push(Columns {
            marker: self.marker,
            top: Vec::new(),
            ids: Vec::new(),
        });
        self.columns.last_mut().unwrap()
    }
    pub(super) fn finish(self, window: Window) -> SurfaceWindow {
        debug_assert_eq!(self.columns.len(), window.tiles.len());
        let tiles = window
            .tiles
            .into_iter()
            .zip(self.columns)
            .map(|(tile, mut col)| {
                if tile.status == "loaded" {
                    col.ensure();
                } else {
                    col.top.clear();
                    col.ids.clear();
                }
                SurfaceTile {
                    tile,
                    top: col.top,
                    ids: col.ids,
                }
            })
            .collect();
        SurfaceWindow {
            tiles,
            palette: window
                .volume
                .states
                .iter()
                .map(|state| state.id().to_owned())
                .collect(),
        }
    }
}

pub(crate) struct Columns {
    marker: fn(&str) -> bool,
    top: Vec<i32>,
    ids: Vec<u16>,
}
impl Columns {
    fn ensure(&mut self) {
        if self.top.is_empty() {
            self.top.resize(256, i32::MIN);
            self.ids.resize(256, 0);
        }
    }
    pub(crate) fn visible(&mut self, world: &Volume, ids: &[u16]) -> Vec<bool> {
        self.ensure();
        ids.iter()
            .map(|id| *id != 0 && !(self.marker)(world.states[usize::from(*id)].id()))
            .collect()
    }

    // The input is restricted to 3×3 chunks, each with at most 32 distinct
    // sections. The page cap (640) and horizontal span (512) cannot be reached.
    // Match Volume::put's vertical test, even for blocks hidden by the map.
    #[inline]
    pub(crate) fn include(world: &mut Volume, y: i32) -> Result<()> {
        world.min[1] = world.min[1].min(y);
        world.max[1] = world.max[1].max(y);
        if world.max[1].abs_diff(world.min[1]) >= 512 {
            return Err("预览跨度超过 512 格");
        }
        Ok(())
    }
    #[inline]
    pub(crate) fn offer(&mut self, slot: usize, y: i32, id: u16) {
        if self.ids[slot] == 0 || y > self.top[slot] {
            self.top[slot] = y;
            self.ids[slot] = id;
        }
    }
}
