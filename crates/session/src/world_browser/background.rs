//! Background reads share the immutable database only. They never advance the
//! interaction clock, replace the published window or invalidate extraction.
use super::*;
use owf_formats::world_index::{SurfaceWindow, java_surface};

impl Browser {
    /// The host supplies an anonymous temporary file and validated index of
    /// member byte ranges. The original world is never opened for writing.
    pub fn open_staged(
        &self,
        generation: u64,
        file: std::fs::File,
        files: BTreeMap<String, (u64, usize)>,
    ) -> Result<Opened> {
        self.begin(generation, None)?;
        let index = Arc::new(BedrockIndex::open_staged(file, files, || {
            self.stale(generation)
        })?);
        let opened = Opened {
            token: generation,
            dimensions: index.dimensions(),
            regions: index
                .coordinates()
                .into_iter()
                .map(chunk_to_region)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect(),
            index_bytes: index.approximate_bytes(),
        };
        let mut state = self.lock()?;
        if generation != state.generation || generation <= state.cancelled {
            return Err(CANCELLED);
        }
        state.published = None;
        state.active = Some((generation, Some(index)));
        Ok(opened)
    }

    fn surface_source(&self, token: u64) -> Result<Option<Arc<BedrockIndex>>> {
        self.lock()?
            .active
            .as_ref()
            .filter(|(t, _)| *t == token)
            .map(|(_, db)| db.clone())
            .ok_or("只读世界已关闭或切换")
    }

    pub fn surface_index(&self, token: u64) -> Result<Vec<Coord>> {
        let index = self
            .surface_source(token)?
            .ok_or("Java 区块索引由区域头提供")?;
        let chunks = index.coordinates();
        self.surface_source(token)?;
        Ok(chunks)
    }

    pub fn surface(&self, data: &[u8], stopped: impl Fn(u64) -> bool) -> Result<Snapshot> {
        self.read_surface(data, stopped, true)
    }
    fn read_surface(
        &self,
        data: &[u8],
        stopped: impl Fn(u64) -> bool,
        columns: bool,
    ) -> Result<Snapshot> {
        let (query, mut body) = frame::<Query>(data, MAX_WINDOW)?;
        let Query {
            generation,
            token,
            center,
            records,
            ..
        } = query;
        if query.mesh
            || query.keep_on_empty
            || query.mesh_y.is_some()
            || query.extract.is_some()
            || query.district.is_some()
            || generation == 0
            || generation > 9_007_199_254_740_991
            || records.len() > 9
            || center.iter().any(|n| n.unsigned_abs() > 1_875_000)
        {
            return Err("后台地表请求只接受一个只读窗口");
        }
        let db = self.surface_source(token)?;
        let cancelled = || {
            stopped(generation)
                || !self
                    .lock()
                    .is_ok_and(|s| s.active.as_ref().is_some_and(|(t, _)| *t == token))
        };
        let projected = |read: SurfaceWindow| {
            let tiles = read
                .tiles
                .into_iter()
                .map(|row| Surface {
                    chunk_x: row.tile.at[0],
                    chunk_z: row.tile.at[1],
                    status: row.tile.status,
                    diagnostic: row.tile.diagnostic,
                    top: row.top,
                    ids: row.ids,
                    open_y: None,
                    bands: None,
                })
                .collect();
            if cancelled() {
                return Err(CANCELLED);
            }
            Ok(Snapshot {
                token,
                generation,
                tiles,
                palette: read.palette,
                preview: None,
                extraction: None,
                observation: None,
                mesh_error: None,
            })
        };
        let direct = columns && !query.profile;
        let window = if let Some(index) = db {
            if !records.is_empty() || !body.is_empty() {
                return Err("基岩窗口不接受 Java 记录");
            }
            if direct {
                return projected(index.surface(center, cancelled, marker)?);
            }
            index.browse_window(center, cancelled)?
        } else {
            let mut inputs = Vec::with_capacity(records.len());
            for (at, size) in records {
                if cancelled() {
                    return Err(CANCELLED);
                }
                inputs.push((at, member(&mut body, size)?));
            }
            if !body.is_empty() {
                return Err("区块记录有尾随数据");
            }
            if direct && let Some(surface) = java_surface(center, &inputs, cancelled, marker)? {
                return projected(surface);
            }
            java_window(center, inputs, cancelled)?
        };
        let mut tiles = Vec::with_capacity(9);
        for tile in window.tiles {
            if cancelled() {
                return Err(CANCELLED);
            }
            let mut s = Surface {
                chunk_x: tile.at[0],
                chunk_z: tile.at[1],
                status: tile.status,
                diagnostic: tile.diagnostic,
                top: vec![],
                ids: vec![],
                open_y: None,
                bands: None,
            };
            if s.status == "loaded" {
                s.scan(&window.volume, &cancelled)?;
                if query.profile {
                    s.bands = skyline::profile(&window.volume, tile.at, &cancelled)?;
                }
            }
            tiles.push(s);
        }
        let palette = window
            .volume
            .states
            .iter()
            .map(|s| s.id().to_owned())
            .collect();
        if cancelled() {
            return Err(CANCELLED);
        }
        Ok(Snapshot {
            token,
            generation,
            tiles,
            palette,
            preview: None,
            extraction: None,
            observation: None,
            mesh_error: None,
        })
    }
}

#[cfg(test)]
#[path = "../../tests/fixtures/warehouse.rs"]
mod fixture;
#[cfg(test)]
#[path = "../../../formats/tests/fixtures/leveldb.rs"]
mod log_fixture;
#[cfg(test)]
mod surface_tests;

#[cfg(test)]
mod tests {
    use super::{
        Browser,
        fixture::{frame, warehouse},
    };
    use serde_json::json;
    use std::cell::Cell;

    #[test]
    fn scanning_never_supersedes_a_foreground_jump_or_the_verified_extraction_window() {
        let browser = Browser::default();
        browser
            .open(&frame(
                json!({"generation":1,"bedrock":false,"files":[]}),
                &[],
            ))
            .unwrap();
        let (records, bytes) = warehouse();
        let window = |generation| {
            frame(
                json!({"token":1,"generation":generation,"center":[0,32],"mesh":false,"records":records}),
                &bytes,
            )
        };
        let first = browser.window(&window(2)).unwrap();
        let moved = Cell::new(false);
        let result = browser
            .surface(&window(100), |g| {
                assert_eq!(g, 100);
                if !moved.replace(true) {
                    browser.window(&window(3)).unwrap();
                }
                false
            })
            .unwrap();
        assert_eq!(result.tiles[4].top, first.tiles[4].top);
        assert_eq!(result.palette, first.palette);
        assert!(result.preview.is_none() && result.extraction.is_none());
        assert!(result.tiles.iter().all(|tile| tile.bands.is_none()));
        let profile = frame(
            json!({"token":1,"generation":103,"center":[0,32],"mesh":false,"records":records,"profile":true}),
            &bytes,
        );
        assert!(browser.window(&profile).is_err());
        let layered = browser.surface(&profile, |_| false).unwrap();
        assert_eq!(layered.tiles[4].top, first.tiles[4].top);
        assert!(
            layered.tiles[4]
                .bands
                .as_ref()
                .is_some_and(|v| !v.is_empty())
        );
        assert!(layered.preview.is_none());
        assert!(browser.surface(&window(101), |_| true).is_err());
        let req = frame(
            json!({"token":1,"generation":4,"center":[0,32],"mesh":false,"records":records,
            "extract":{"generation":3,"bounds":[[-2,64,510],[2,65,514]],"subtract":[]}}),
            &bytes,
        );
        assert!(browser.surface(&req, |_| false).is_err());
        assert!(browser.window(&req).unwrap().extraction.unwrap().is_ok());
        let last = frame(
            json!({"token":1,"generation":102,"mesh":false,"center":[1875000,-1875000],"records":[]}),
            &[],
        );
        assert_eq!(browser.surface(&last, |_| false).unwrap().tiles.len(), 9);
        browser.close(1).unwrap();
        assert!(browser.surface(&last, |_| false).is_err());
    }
}
