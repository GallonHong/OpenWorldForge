//! Editable windows over an immutable world source. The browser authenticates
//! each window. The same Editor history, protection rules and mesh pipeline
//! handle every edit; changing the camera never creates a history entry.
use super::*;
use owf_world::grid::join;
use std::sync::Arc;
mod group_pages;
pub mod synchronize;
pub(crate) use group_pages::GroupPages;

type Point = [i32; 3];
type Chunk = [i32; 2];
const MAGIC_WORLD: &[u8; 4] = b"OWM1";
pub const MAX_ARCHIVE: usize = 64 * 1024 * 1024;
const PAGE_LIMIT: usize = 4096;

#[derive(Clone, Deserialize, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub source_id: String,
    pub name: String,
    pub bedrock: bool,
    pub data_version: i32,
}
impl Source {
    fn check(&self) -> Result<()> {
        if self.source_id.len() != 64
            || !self.source_id.bytes().all(|b| b.is_ascii_hexdigit())
            || self.name.is_empty()
            || self.name.len() > 1024
        {
            return Err("世界来源信息无效");
        }
        Ok(())
    }
    fn kind(&self) -> &'static str {
        if self.bedrock { "bedrock" } else { "java" }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub source: Source,
    pub center: Chunk,
    pub height: [i32; 2],
    pub backups: Vec<Chunk>,
    pub changed: Vec<(Point, String)>,
    // Reuse the palette for typed Java/Bedrock property values. The surface
    // scanner only needs block names, but precise selection needs full states.
    pub overrides: Vec<(Point, u32)>,
    pub palette: Vec<Brush>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OriginalEntity {
    slot: u16,
    kind: Option<String>,
    version: Option<i32>,
    data: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    at: Point,
    // Page-local state indices. Air stays index zero. Unknown pages are absent.
    palette: Vec<(Brush, Option<i32>)>,
    runs: Vec<[u16; 2]>,
    reserved: Vec<u16>,
    guarded: Vec<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    entities: Vec<OriginalEntity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    extra_layers: Vec<u8>,
}

fn near([x, _, z]: Point, center: Chunk) -> bool {
    x.abs_diff(center[0]) <= 1 && z.abs_diff(center[1]) <= 1
}
fn valid(center: Chunk) -> bool {
    center.into_iter().all(|c| c.unsigned_abs() <= 1_875_000)
}

impl Page {
    fn capture(base: &Volume, at: Point) -> Result<Self> {
        let mut palette = vec![];
        let mut map = BTreeMap::new();
        let mut runs: Vec<[u16; 2]> = Vec::new();
        if let Some(slots) = base.grid.slots(at) {
            for &raw in slots {
                let id = raw.unwrap_or(0);
                let value = if id == 0 {
                    0
                } else {
                    *map.entry(id).or_insert_with(|| {
                        palette.push((
                            tools::brush(&base.states[id as usize]),
                            base.bedrock_versions.get(&id).copied(),
                        ));
                        palette.len() as u16
                    })
                };
                if let Some(last) = runs.last_mut()
                    && last[1] == value
                {
                    last[0] += 1;
                } else {
                    runs.push([1, value]);
                }
            }
        } else {
            runs.push([4096, 0]);
        }
        let reserved = base
            .extraction_losses
            .slots(at)
            .map(|slots| {
                slots
                    .iter()
                    .enumerate()
                    .filter_map(|(i, v)| v.map(|_| i as u16))
                    .collect()
            })
            .unwrap_or_default();
        let guarded: Vec<u16> = base
            .entity_cells
            .iter()
            .filter_map(|p| {
                let (page, i) = split(*p);
                (at == page).then_some(i)
            })
            .collect();
        let mut entities = Vec::new();
        for &slot in &guarded {
            let site = join(at, slot).ok_or("备份实体坐标错误")?;
            if let Some(bytes) = base.java_entities.get(&site) {
                entities.push(OriginalEntity {
                    slot,
                    kind: None,
                    version: None,
                    data: bytes.to_vec(),
                });
            } else if let Some(entity) = base.bedrock_entities.get(&site) {
                entities.push(OriginalEntity {
                    slot,
                    kind: Some(entity.kind.clone()),
                    version: entity.version,
                    data: entity.raw.to_vec(),
                });
            }
        }
        Ok(Page {
            entities,
            extra_layers: base
                .multi_layer
                .get(&at)
                .map(|d| d.to_vec())
                .unwrap_or_default(),
            at,
            palette,
            runs,
            reserved,
            guarded,
        })
    }
    fn install(&self, volume: &mut Volume) -> Result<()> {
        let [x, y, z] = self.at;
        if !valid([x, z])
            || !(-128..=127).contains(&y)
            || self.palette.len() > 4096
            || self.runs.len() > 4096
            || self.reserved.len() > 4096
            || self.guarded.len() > 4096
            || self.entities.len() > self.guarded.len()
            || self.extra_layers.len() > 32 * 1024 * 1024
            || !volume.known_pages.insert(self.at)
        {
            return Err("工程备份页重复或超出预算");
        }
        let visible = volume.in_view(self.at);
        let mut ids = vec![0];
        for (entry, version) in &self.palette {
            let value = volume.register(entry.state()?)?;
            if value == 0 {
                return Err("备份调色板无效");
            }
            if let Some(v) = *version {
                volume
                    .bedrock_versions
                    .entry(value)
                    .and_modify(|old| {
                        if *old != v {
                            *old = 0;
                        }
                    })
                    .or_insert(v);
            }
            ids.push(value);
        }
        let mut slots = Box::new([None; 4096]);
        let mut start = 0;
        for &[count, id] in &self.runs {
            let end = start + count as usize;
            if end > 4096 || count == 0 {
                return Err("备份方块长度错误");
            }
            let value = *ids.get(id as usize).ok_or("备份方块编号越界")?;
            if value != 0 {
                slots[start..end].fill(Some(value));
                if visible {
                    volume.pages.insert(self.at);
                    volume.counts[value as usize] += u32::from(count);
                }
            }
            start = end;
        }
        if start != 4096 {
            return Err("备份页数据不完整");
        }
        volume.grid.replace_page(self.at, slots);
        for &i in &self.reserved {
            volume.extraction_losses.insert(
                join(self.at, i).ok_or("备份保护格无效")?,
                "来源含不支持的方块或附加层",
            );
        }
        for &i in &self.guarded {
            volume
                .entity_cells
                .insert(join(self.at, i).ok_or("备份实体坐标无效")?);
        }
        for entity in &self.entities {
            let p = join(self.at, entity.slot).ok_or("备份实体坐标错误")?;
            if !volume.entity_cells.contains(&p)
                || entity.data.is_empty()
                || entity.data.len() > 8 * 1024 * 1024
            {
                return Err("原始方块实体不完整");
            }
            match (&entity.kind, volume.source) {
                (Some(kind), "bedrock") if kind.len() <= 96 && entity.data.len() <= 65536 => {
                    let e = owf_formats::BedrockEntity {
                        kind: kind.clone(),
                        version: entity.version,
                        raw: entity.data.clone().into(),
                    };
                    if volume.bedrock_entities.insert(p, e).is_some() {
                        return Err("备份实体重复");
                    }
                }
                (None, "java") if entity.version.is_none() => {
                    if volume
                        .java_entities
                        .insert(p, entity.data.clone().into())
                        .is_some()
                    {
                        return Err("备份实体重复");
                    }
                }
                _ => return Err("备份实体的平台或版本无效"),
            }
        }
        if !self.extra_layers.is_empty() {
            if volume.source != "bedrock"
                || !matches!(
                    self.extra_layers.as_slice(),
                    [8, 2..=4, ..] | [9, 2..=4, _, ..]
                )
            {
                return Err("备份子区块附加层无效");
            }
            // Never infer layer occupancy merely from a protected slot. A
            // second layer can fill an otherwise empty primary location.
            let original = owf_formats::world_index::BedrockIndex::recovery_section(
                self.at,
                &self.extra_layers,
            )?;
            for slot in 0..4096 {
                let p = join(self.at, slot).ok_or("基岩备份页位置无效")?;
                let state = &volume.states[volume.grid.get(p).copied().unwrap_or(0) as usize];
                let decoded = &original.states[original.grid.get(p).copied().unwrap_or(0) as usize];
                let loss = original.extraction_losses.get(p);
                if state != decoded || loss.is_some() != volume.extraction_losses.get(p).is_some() {
                    return Err("基岩备份主层或保护记录与原始子区块不一致");
                }
                if let Some(&reason) = loss {
                    volume.extraction_losses.insert(p, reason);
                }
            }
            if visible {
                volume.secondary += original.secondary;
            }
            volume
                .multi_layer
                .insert(self.at, self.extra_layers.clone().into());
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(super) struct Document {
    pub(super) source: Source,
    center: Chunk,
    pages: BTreeMap<Point, Arc<Page>>,
    origins: Vec<Chunk>,
    cost: usize,
    binding: Option<[u64; 2]>,
    pending_scope: Option<[u64; 3]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    source: Source,
    center: Chunk,
    origins: Vec<Chunk>,
    pages: Vec<Page>,
}
#[derive(Serialize)]
struct Out<'a> {
    source: &'a Source,
    center: Chunk,
    origins: &'a [Chunk],
    pages: Vec<&'a Page>,
}

impl Document {
    fn new(source: Source, center: Chunk) -> Result<Self> {
        source.check()?;
        if !valid(center) {
            return Err("世界工程坐标越界");
        }
        Ok(Self {
            source,
            center,
            pages: BTreeMap::new(),
            origins: Vec::new(),
            cost: 0,
            binding: None,
            pending_scope: None,
        })
    }
    pub(super) fn decode(bytes: &[u8]) -> Result<Option<Self>> {
        let Some(payload) = bytes.strip_prefix(MAGIC_WORLD) else {
            return Ok(None);
        };
        if bytes.len() > MAX_ARCHIVE {
            return Err("世界工程备份超过预算");
        }
        let mut plain = Vec::new();
        let payload = if let Some(compressed) = payload.strip_prefix(&[1]) {
            use std::io::Read;
            let mut input = compressed;
            let decoder = flate2::bufread::ZlibDecoder::new(&mut input);
            decoder
                .take(MAX_ARCHIVE as u64 + 1)
                .read_to_end(&mut plain)
                .map_err(|_| "世界工程压缩数据损坏")?;
            if plain.len() > MAX_ARCHIVE || !input.is_empty() {
                return Err("世界工程备份超限或包含尾随数据");
            }
            plain.as_slice()
        } else {
            payload
        };
        let saved: Saved = serde_json::from_slice(payload).map_err(|_| "世界工程备份格式无效")?;
        let mut doc = Self::new(saved.source, saved.center)?;
        if saved.pages.is_empty()
            || saved.pages.len() > PAGE_LIMIT
            || saved.origins.len() > PAGE_LIMIT
            || saved.origins.iter().any(|&p| !valid(p))
        {
            return Err("世界工程备份数量无效");
        }
        let distinct: BTreeSet<_> = saved.origins.iter().copied().collect();
        if distinct.len() != saved.origins.len() || !distinct.contains(&saved.center) {
            return Err("世界工程备份中心无效");
        }
        for page in saved.pages {
            if !distinct.iter().any(|&center| near(page.at, center)) {
                return Err("备份页未关联修改区域");
            }
            if doc.pages.insert(page.at, Arc::new(page)).is_some() {
                return Err("重复的世界工程备份页");
            }
        }
        doc.cost = payload.len();
        doc.origins = saved.origins;
        Ok(Some(doc))
    }
    pub(super) fn backup(&mut self, base: &Volume, cells: &[Point]) -> Result<()> {
        if cells
            .iter()
            .any(|&at| !base.known_pages.contains(&split(at).0))
        {
            return Err("修改依赖未读取的原始方块");
        }
        // A previous group can have backed up just one section in this
        // column. On an actual visit capture every newly observed neighbour.
        if !self.origins.contains(&self.center) && self.origins.len() >= PAGE_LIMIT {
            return Err("世界备份区域已满");
        }
        // Capture neighbouring sections too, for seams, support and entrances.
        let mut extra = Vec::new();
        let mut cost = self.cost;
        for &at in &base.known_pages {
            if !near(at, self.center) || self.pages.contains_key(&at) {
                continue;
            }
            if self.pages.len() + extra.len() >= PAGE_LIMIT {
                return Err("世界备份预算已满，请先保存工程");
            }
            let page = Page::capture(base, at)?;
            cost += serde_json::to_vec(&page)
                .map_err(|_| "无法保存世界页")?
                .len()
                + 1;
            if cost > MAX_ARCHIVE - 65536 {
                return Err("修改区域备份超过 64 MiB，请先保存工程");
            }
            extra.push((at, Arc::new(page)));
        }
        self.cost = cost;
        self.pages.extend(extra);
        if !self.origins.contains(&self.center) {
            self.origins.push(self.center);
        }
        Ok(())
    }
    pub(super) fn encode(&self, base: &Volume) -> Result<Vec<u8>> {
        let mut doc = self.clone();
        if doc.pages.is_empty() {
            doc.backup(base, &[])?;
        }
        let mut bytes = MAGIC_WORLD.to_vec();
        serde_json::to_writer(
            &mut bytes,
            &Out {
                source: &doc.source,
                center: if doc.origins.contains(&self.center) {
                    self.center
                } else {
                    *doc.origins.last().ok_or("没有可恢复区块")?
                },
                origins: &doc.origins,
                pages: doc.pages.values().map(AsRef::as_ref).collect(),
            },
        )
        .map_err(|_| "无法保存世界工程")?;
        if bytes.len() > MAX_ARCHIVE {
            return Err("世界工程备份超出预算");
        }
        if bytes.len() >= 4096 {
            use std::io::Write;
            let mut packed = MAGIC_WORLD.to_vec();
            packed.push(1);
            let mut encoder = flate2::write::ZlibEncoder::new(packed, flate2::Compression::fast());
            encoder
                .write_all(&bytes[4..])
                .map_err(|_| "世界备份压缩失败")?;
            let packed = encoder.finish().map_err(|_| "世界备份压缩失败")?;
            if packed.len() < bytes.len() {
                return Ok(packed);
            }
        }
        Ok(bytes)
    }
    fn finish_window(&self, base: &mut Volume) -> Result<()> {
        base.render_center = Some(self.center);
        let mut columns = BTreeSet::new();
        base.min = [i32::MAX; 3];
        base.max = [i32::MIN; 3];
        for &page in base.known_pages.iter().filter(|&&p| near(p, self.center)) {
            let lo = join(page, 0).ok_or("所在区块坐标无效")?;
            let hi = join(page, 4095).ok_or("所在区块范围无效")?;
            for i in 0..3 {
                base.min[i] = base.min[i].min(lo[i]);
                base.max[i] = base.max[i].max(hi[i]);
            }
            columns.insert([page[0], page[2]]);
        }
        if columns.is_empty() || base.min[1].abs_diff(base.max[1]) >= 512 {
            return Err("当前没有可编辑的完整区域");
        }
        base.chunks = columns.len();
        Ok(())
    }
    pub(super) fn restore(&self) -> Result<Volume> {
        let mut base = Volume::new(self.source.kind());
        base.render_center = Some(self.center);
        for page in self.pages.values() {
            page.install(&mut base)?;
        }
        self.finish_window(&mut base)?;
        Ok(base)
    }
    pub(super) fn backup_columns(&self) -> BTreeSet<Chunk> {
        self.pages.keys().map(|p| [p[0], p[2]]).collect()
    }
    /// Check the complete original sections we actually retained, including
    /// unmodified supports and entity data in adjacent chunks. Unknown distant
    /// terrain is deliberately outside this certificate.
    pub(super) fn verify_baseline(
        &self,
        fresh: &Volume,
        center: Chunk,
        whole_window: bool,
    ) -> Result<()> {
        if fresh.source != self.source.kind() {
            return Err("世界平台不符");
        }
        for (&at, old) in &self.pages {
            if !(if whole_window {
                near(at, center)
            } else {
                [at[0], at[2]] == center
            }) {
                continue;
            }
            if !fresh.known_pages.contains(&at)
                || serde_json::to_vec(&Page::capture(fresh, at)?).map_err(|_| "无法读取来源页")?
                    != serde_json::to_vec(old.as_ref()).map_err(|_| "无法读取备份页")?
            {
                return Err(
                    "原存档已变化，当前工程已保留。修改区块或相邻依赖与备份不一致，请另行同步新版存档",
                );
            }
        }
        Ok(())
    }
    fn combine(&self, mut fresh: Volume) -> Result<Volume> {
        self.verify_baseline(&fresh, self.center, true)?;
        fresh.render_center = Some(self.center);
        for (&at, old) in &self.pages {
            if !near(at, self.center) {
                old.install(&mut fresh)?;
            }
        }
        self.finish_window(&mut fresh)?;
        Ok(fresh)
    }
    pub(super) fn status(&self, world: &Volume, effects: &[Effect]) -> Status {
        let positions = effects
            .iter()
            .flat_map(|e| &e.cells)
            .collect::<BTreeSet<_>>();
        let mut palette = Vec::new();
        let mut states = BTreeMap::new();
        let overrides = positions
            .iter()
            .map(|&&at| {
                let id = world.grid.get(at).copied().unwrap_or(0);
                let offset = *states.entry(id).or_insert_with(|| {
                    let offset = palette.len() as u32;
                    palette.push(tools::brush(&world.states[id as usize]));
                    offset
                });
                (at, offset)
            })
            .collect();
        Status {
            palette,
            overrides,
            height: [world.min[1], world.max[1]],
            source: self.source.clone(),
            center: self.center,
            backups: self.origins.clone(),
            changed: positions
                .into_iter()
                .map(|&at| {
                    let id = world.grid.get(at).copied().unwrap_or(0);
                    (at, world.states[id as usize].id().to_string())
                })
                .collect(),
        }
    }
}

impl Editor {
    pub fn verify_world_backup(
        &self,
        token: u64,
        center: Chunk,
        source: &Source,
        volume: &Volume,
    ) -> Result<()> {
        let doc = self.stream.as_ref().ok_or("尚未打开世界工程")?;
        if self.token != token
            || self.pending.is_some()
            || source != &doc.source
            || !doc.origins.contains(&center)
        {
            return Err("工程、来源或备份位置已变更，请重新关联");
        }
        doc.verify_baseline(volume, center, true)
    }

    /// Window replacement is atomic. A failed read, stale source, oversized
    /// mesh or invalid history cannot take away the previous usable scene.
    pub fn world_window(
        previous: Option<&mut Editor>,
        source: Source,
        center: Chunk,
        volume: Option<Volume>,
    ) -> Result<(Self, Preview)> {
        if !valid(center) {
            return Err("窗口坐标越界");
        }
        let (mut doc, history) = if let Some(old) = previous.as_deref() {
            if old.pending.is_some() {
                return Err("请先应用或取消预览");
            }
            let doc = old.stream.as_ref().ok_or("请先打开完整世界")?;
            if doc.source != source {
                return Err("世界来源已变化，工程仍使用原版本");
            }
            (doc.clone(), old.history.clone())
        } else {
            (Document::new(source, center)?, History::default())
        };
        doc.center = center;
        doc.binding = None;
        doc.pending_scope = None;
        let base = match volume {
            Some(fresh) => doc.combine(fresh)?,
            None => doc.restore()?,
        };
        let (low, high) = previous
            .as_deref()
            .map(|old| (old.low, old.high))
            .filter(|(low, high)| *low <= base.max[1] && *high >= base.min[1])
            .unwrap_or((i32::MIN, i32::MAX));
        let mut editor = Self::empty(base, history, low, high);
        editor.active_group = previous.as_deref().and_then(|old| old.active_group);
        editor.data_version = doc.source.data_version;
        editor.material_origin = materials::Origin::from_window(&editor.base);
        editor.stream = Some(doc);
        let (mut editor, mut view) = Self::from_source(editor)?;
        if let Some(old) = previous {
            editor.saved = old.saved;
            editor.assets = std::mem::take(&mut old.assets);
            editor.next_asset_id = old.next_asset_id;
            editor.clipboard = old.clipboard.take();
            if let Some(ref mut edit) = view.edit {
                edit.dirty = editor.saved != edit.revision;
                edit.assets = editor.list_assets();
                edit.clipboard = editor.clipboard.as_ref().map(|c| c.size);
                edit.clipboard_cells = editor.clipboard.as_ref().map(Snapshot::len);
            }
        }
        Ok((editor, view))
    }
}
