//! Read-only file snapshots, wholly independent of the editable desktop workspace.
//! Binary request: u32 LE JSON length, UTF-8 metadata, then ordered raw members.
mod background;
mod district;
mod edit_window;
pub(crate) mod exposure;
mod extraction;
mod skyline;
use crate::voxels::{Preview, render_cached};
use owf_formats::{
    Volume,
    world_index::{BedrockIndex, chunk_to_region, java_window},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex},
};

type Coord = [i32; 2];
type Result<T> = std::result::Result<T, &'static str>;
const MIB: usize = 1024 * 1024;
const HEADER: usize = 256 * 1024;
pub const MAX_OPEN: usize = 64 * MIB + HEADER + 4;
pub const MAX_WINDOW: usize = 16 * MIB + HEADER + 4;
const CANCELLED: &str = "该只读请求已取消或过期";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    generation: u64,
    bedrock: bool,
    files: Vec<(String, usize)>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    generation: u64,
    token: u64,
    center: Coord,
    mesh: bool,
    #[serde(default)]
    profile: bool,
    #[serde(rename = "meshY")]
    mesh_y: Option<i32>,
    #[serde(rename = "keepOnEmpty", default)]
    keep_on_empty: bool,
    records: Vec<(Coord, usize)>,
    /// Extra Java records after the exact published-window byte prefix.
    /// An empty list requests a wider pull from a pinned Bedrock index.
    district: Option<Vec<(Coord, usize)>>,
    #[serde(rename = "prepareGroup", default)]
    prepare_group: bool,
    extract: Option<extraction::Request>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub token: u64,
    pub regions: Vec<Coord>,
    pub dimensions: Vec<i32>,
    pub index_bytes: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Surface {
    pub chunk_x: i32,
    pub chunk_z: i32,
    pub status: &'static str,
    pub diagnostic: Option<&'static str>,
    pub top: Vec<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_y: Option<Vec<i32>>,
    pub ids: Vec<u16>,
    /// Background-only, inclusive X-fast column runs. Missing means no 3D proxy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bands: Option<Vec<i32>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub token: u64,
    pub generation: u64,
    pub tiles: Vec<Surface>,
    pub palette: Vec<String>,
    pub preview: Option<Preview>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extraction: Option<std::result::Result<extraction::Extracted, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observation: Option<std::result::Result<extraction::Observation, String>>,
    pub mesh_error: Option<&'static str>,
}

// At most one bounded Java window is retained for an exact byte comparison.
// Bedrock is already pinned to an immutable index by the active source token.
struct Published {
    generation: u64,
    center: Coord,
    records: Vec<(Coord, usize)>,
    payload: Vec<u8>,
}

#[derive(Default)]
struct State {
    generation: u64,
    cancelled: u64,
    district_generation: u64,
    district_cancelled: bool,
    prepared: Option<crate::editing::streaming::GroupPages>,
    published: Option<Published>,
    active: Option<(u64, Option<Arc<BedrockIndex>>)>,
}

#[derive(Default, Clone)]
pub struct Browser(Arc<Mutex<State>>);

fn frame<T: DeserializeOwned>(data: &[u8], limit: usize) -> Result<(T, &[u8])> {
    if data.len() < 4 || data.len() > limit {
        return Err("世界请求长度超限");
    }
    let n = u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
    if n > HEADER || n > data.len() - 4 || data.len() - 4 - n > limit - HEADER - 4 {
        return Err("世界请求元数据或载荷超限");
    }
    Ok((
        serde_json::from_slice(&data[4..4 + n]).map_err(|_| "世界请求元数据无效")?,
        &data[4 + n..],
    ))
}
fn member(data: &mut &[u8], len: usize) -> Result<Vec<u8>> {
    let Some((head, tail)) = data.split_at_checked(len) else {
        return Err("世界请求数据被截断");
    };
    *data = tail;
    Ok(head.to_vec())
}

impl Browser {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, State>> {
        self.0.lock().map_err(|_| "只读世界浏览会话不可用")
    }
    fn begin(&self, generation: u64, token: Option<u64>) -> Result<Option<Arc<BedrockIndex>>> {
        let mut state = self.lock()?;
        if generation <= state.generation
            || generation <= state.cancelled
            || generation > 9_007_199_254_740_991
        {
            return Err(CANCELLED);
        }
        let db = match token {
            Some(t) => state
                .active
                .as_ref()
                .filter(|(k, _)| *k == t)
                .ok_or("只读世界已关闭或切换")?
                .1
                .clone(),
            None => None,
        };
        state.prepared = None;
        state.generation = generation;
        Ok(db)
    }
    fn stale(&self, generation: u64) -> bool {
        !self
            .lock()
            .is_ok_and(|s| s.generation == generation && generation > s.cancelled)
    }
    pub fn cancel(&self, generation: u64) -> Result<()> {
        let mut s = self.lock()?;
        if generation == s.district_generation {
            s.district_cancelled = true;
            s.prepared = None;
            return Ok(());
        }
        s.cancelled = s.cancelled.max(generation);
        // A cancelled open may already have finished before its reply reached the webview.
        if s.active
            .as_ref()
            .is_some_and(|(token, _)| *token == generation)
        {
            s.published = None;
            s.prepared = None;
            s.active = None;
        }
        Ok(())
    }
    pub fn close(&self, token: u64) -> Result<()> {
        let mut s = self.lock()?;
        if s.active.as_ref().is_some_and(|(k, _)| *k == token) {
            s.published = None;
            s.active = None;
            s.prepared = None;
            s.cancelled = s.cancelled.max(s.generation);
        }
        Ok(())
    }
    pub fn open(&self, data: &[u8]) -> Result<Opened> {
        let (
            Open {
                generation,
                bedrock,
                files,
            },
            mut body,
        ) = frame(data, MAX_OPEN)?;
        if files.len() > 4096 || bedrock == files.is_empty() {
            return Err("世界平台或数据库文件清单无效");
        }
        self.begin(generation, None)?;
        let cancelled = || self.stale(generation);
        let mut source = BTreeMap::new();
        for (name, size) in files {
            if cancelled() {
                return Err(CANCELLED);
            }
            if size > 32 * MIB
                || name.is_empty()
                || name.len() > 128
                || name.contains(['/', '\\'])
                || source.contains_key(&name)
            {
                return Err("数据库成员名称、大小或唯一性无效");
            }
            source.insert(name, member(&mut body, size)?);
        }
        if !body.is_empty() {
            return Err("世界请求存在尾随字节");
        }
        let db = if bedrock {
            Some(Arc::new(BedrockIndex::open(source, cancelled)?))
        } else {
            None
        };
        let mut result = Opened {
            token: generation,
            regions: vec![],
            dimensions: vec![0],
            index_bytes: 0,
        };
        if let Some(index) = &db {
            result.index_bytes = index.approximate_bytes();
            result.dimensions = index.dimensions();
            result.regions = index
                .coordinates()
                .into_iter()
                .map(chunk_to_region)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
        }
        let mut current = self.lock()?;
        if current.generation != generation || generation <= current.cancelled {
            return Err(CANCELLED);
        }
        current.published = None;
        current.active = Some((generation, db));
        Ok(result)
    }

    pub fn window(&self, data: &[u8]) -> Result<Snapshot> {
        let (query, mut body) = frame::<Query>(data, MAX_WINDOW)?;
        if query.profile {
            return Err("分层简模仅用于后台浏览");
        }
        if (query.mesh_y.is_some() || query.keep_on_empty) && !query.mesh {
            return Err("高度层仅用于只读三维预览");
        }
        if query.district.is_some() {
            return self.district(query, body);
        }
        if query.prepare_group {
            return Err("分组补读需要街区选区");
        }
        let Query {
            generation,
            token,
            center,
            mesh,
            mesh_y,
            keep_on_empty,
            records,
            extract,
            ..
        } = query;
        if records.len() > 9 || center.iter().any(|n| n.unsigned_abs() > 1_875_000) {
            return Err("只读窗口坐标或区块数量越界");
        }
        let db = self.begin(generation, Some(token))?;
        let cancelled = || self.stale(generation);
        if let Some(req) = &extract
            && (mesh
                || !self.lock()?.published.as_ref().is_some_and(|v| {
                    v.generation == req.generation
                        && v.center == center
                        && v.records == records
                        && v.payload == body
                }))
        {
            return Err("窗口或原始来源已变化，请刷新后重新提取");
        }
        let payload = body;
        let result = if let Some(index) = db {
            if !records.is_empty() || !body.is_empty() {
                return Err("基岩窗口不接受 Java 记录");
            }
            if extract.is_some() {
                index.window(center, cancelled)?
            } else {
                index.browse_window(center, cancelled)?
            }
        } else {
            let mut inputs = Vec::new();
            for &(at, size) in &records {
                if cancelled() {
                    return Err(CANCELLED);
                }
                inputs.push((at, member(&mut body, size)?));
            }
            if !body.is_empty() {
                return Err("区块记录有尾随数据");
            }
            java_window(center, inputs, cancelled)?
        };
        let mut volume = result.volume;
        let extraction::Reply {
            extraction,
            observation,
        } = extract
            .map(|req| {
                let [lo, hi] = req.bounds;
                let conflict = result.tiles.iter().any(|t| {
                    t.diagnostic == Some(BedrockIndex::DUPLICATE_ENTITY)
                        && (lo[0].div_euclid(16)..=hi[0].div_euclid(16)).contains(&t.at[0])
                        && (lo[2].div_euclid(16)..=hi[2].div_euclid(16)).contains(&t.at[1])
                });
                req.evaluate(
                    &volume,
                    conflict.then_some(BedrockIndex::DUPLICATE_ENTITY),
                    cancelled,
                )
            })
            .unwrap_or_default();
        let mut tiles = Vec::with_capacity(9);
        for tile in result.tiles {
            if cancelled() {
                return Err(CANCELLED);
            }
            let mut surface = Surface {
                chunk_x: tile.at[0],
                chunk_z: tile.at[1],
                status: tile.status,
                diagnostic: tile.diagnostic,
                top: vec![],
                open_y: None,
                bands: None,
                ids: vec![],
            };
            if tile.status == "loaded" {
                surface.scan(&volume, &cancelled)?;
            }
            tiles.push(surface);
        }
        let palette = volume.states.iter().map(|s| s.id().to_owned()).collect();
        // Only the transient viewing mesh may drop marker cells. The raw
        // records, extraction/observation above and known sections stay intact.
        if mesh {
            hide_markers(&mut volume, &cancelled)?;
        }
        let (preview, mesh_error) = if mesh && !volume.pages.is_empty() {
            let visibility = exposure::Exposure::build(&volume, center, &mut tiles, cancelled)?;
            let rendered = match mesh_y {
                Some(y) => render_cached(
                    volume,
                    y.saturating_sub(23),
                    y,
                    &[],
                    &BTreeSet::new(),
                    false,
                ),
                None => crate::voxels::render_filtered(
                    volume,
                    i32::MIN,
                    i32::MAX,
                    &[],
                    &BTreeSet::new(),
                    false,
                    |at, face, kind| visibility.visible(at, face, kind),
                ),
            };
            match rendered {
                Ok(v) => (Some(v), None),
                Err(reason) => (None, Some(reason)),
            }
        } else {
            (None, None)
        };
        let mut current = self.lock()?;
        if current.generation != generation || generation <= current.cancelled {
            return Err(CANCELLED);
        }
        if extraction.is_none()
            && observation.is_none()
            && ((mesh_y.is_none() && !keep_on_empty) || preview.is_some())
        {
            current.published = Some(Published {
                generation,
                center,
                records,
                payload: payload.to_vec(),
            });
        }
        Ok(Snapshot {
            extraction,
            observation,
            token,
            generation,
            tiles,
            palette,
            preview,
            mesh_error,
        })
    }
}

fn marker(id: &str) -> bool {
    matches!(
        id,
        "minecraft:barrier" | "minecraft:light" | "minecraft:light_block"
    )
}

// Remove before sky traversal and mesh culling, otherwise invisible solids
// still seal caves and hide the adjacent face. Recompute visible bounds for
// both the outdoor mesh and the user-selected underground slice.
fn hide_markers(volume: &mut Volume, cancelled: &impl Fn() -> bool) -> Result<()> {
    let hidden: Vec<_> = volume
        .states
        .iter()
        .map(|state| marker(state.id()))
        .collect();
    if !hidden.contains(&true) {
        return Ok(());
    }
    let pages = std::mem::take(&mut volume.pages);
    volume.min = [i32::MAX; 3];
    volume.max = [i32::MIN; 3];
    for page in pages {
        if cancelled() {
            return Err(CANCELLED);
        }
        let mut visible = false;
        for slot in 0..4096 {
            let at = owf_world::grid::join(page, slot).ok_or("页坐标无效")?;
            let Some(&id) = volume.grid.get(at).filter(|&&id| id != 0) else {
                continue;
            };
            if hidden[id as usize] {
                volume.grid.remove(at);
                volume.counts[id as usize] -= 1;
            } else {
                visible = true;
                for (axis, value) in at.into_iter().enumerate() {
                    volume.min[axis] = volume.min[axis].min(value);
                    volume.max[axis] = volume.max[axis].max(value);
                }
            }
        }
        if visible {
            volume.pages.insert(page);
        }
    }
    Ok(())
}

impl Surface {
    fn scan(&mut self, volume: &Volume, cancelled: &impl Fn() -> bool) -> Result<()> {
        self.top = vec![i32::MIN; 256];
        self.ids = vec![0; 256];
        let mut remaining = 256;
        for &[px, py, pz] in volume.pages.iter().rev() {
            if cancelled() {
                return Err(CANCELLED);
            }
            if px != self.chunk_x || pz != self.chunk_z {
                continue;
            }
            for i in 0..256 {
                if self.ids[i] != 0 {
                    continue;
                }
                let x = px * 16 + (i % 16) as i32;
                let z = pz * 16 + (i / 16) as i32;
                for y in (py * 16..=py * 16 + 15).rev() {
                    if let Some(&id) = volume.grid.get([x, y, z]).filter(|&&id| id != 0)
                        && !marker(volume.states[id as usize].id())
                    {
                        self.ids[i] = id;
                        self.top[i] = y;
                        remaining -= 1;
                        break;
                    }
                }
            }
            if remaining == 0 {
                break;
            }
        }
        Ok(())
    }
}

/// Decode one transport fragment only. The spool stores the exact original
/// bytes; archive, manifest, checksum and LevelDB checks remain mandatory.
pub fn inflate_db_fragment(input: &[u8], size: usize) -> Result<Vec<u8>> {
    use flate2::{Decompress, FlushDecompress, Status};
    const INVALID: &str = "基岩快照压缩分片损坏、超限或长度不符";
    if size == 0 || size > 4 * MIB || input.is_empty() || input.len() >= size {
        return Err(INVALID);
    }
    let mut decoder = Decompress::new(true);
    let mut bytes = vec![0; size + 1];
    let status = decoder
        .decompress(input, &mut bytes, FlushDecompress::Finish)
        .map_err(|_| INVALID)?;
    if status != Status::StreamEnd
        || decoder.total_in() != input.len() as u64
        || decoder.total_out() != size as u64
    {
        return Err(INVALID);
    }
    bytes.truncate(size);
    Ok(bytes)
}
