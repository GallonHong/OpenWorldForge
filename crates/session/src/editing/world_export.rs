//! Export a full copy from the immutable input and a committed Editor revision.
//! The renderer can supply source members, never an output path or new block states.
mod bedrock;
mod java;
mod stage;
use super::{Editor, streaming::Source};
use owf_formats::Volume;
use owf_world::block::BlockState;
use owf_world::grid::split;
use sha2::{Digest, Sha256};
pub use stage::{ExportRequest, Member, WorldCopy, WorldExport};
use std::collections::{BTreeMap, BTreeSet};

type Point = [i32; 3];
type Chunk = [i32; 2];
type Result<T> = std::result::Result<T, String>;
const MIB: usize = 1024 * 1024;
struct Change {
    at: Point,
    before: BlockState,
    after: BlockState,
}
struct Plan {
    token: u64,
    revision: u32,
    source: Source,
    originals: super::streaming::Document,
    by_chunk: BTreeMap<Chunk, Vec<Change>>,
    pages: BTreeMap<Point, [u8; 32]>,
}

fn state(v: &Volume, at: Point) -> &BlockState {
    &v.states[usize::from(v.grid.get(at).copied().unwrap_or(0))]
}

fn page_digest(v: &Volume, at: Point) -> Result<[u8; 32]> {
    if !v.known_pages.contains(&at) {
        return Err(format!("源页 {at:?} 未完整读取"));
    }
    let mut hash = Sha256::new();
    if let Some(layers) = v.multi_layer.get(&at) {
        hash.update(layers);
    }
    let mut palette = BTreeMap::new();
    let slots = v.grid.slots(at);
    let losses = v.extraction_losses.slots(at);
    for index in 0..4096 {
        let id = slots.and_then(|s| s[index]).unwrap_or(0);
        let value = palette.entry(id).or_insert_with(|| {
            let s = &v.states[id as usize];
            let mut bytes = serde_json::to_vec(&super::tools::brush(s))
                .expect("typed brush has string field names");
            bytes.push(0);
            bytes
        });
        hash.update(value);
        let point = owf_world::grid::join(at, index as u16).ok_or("导出页坐标无效")?;
        if let Some(raw) = v.java_entities.get(&point) {
            hash.update(raw);
        }
        if let Some(entity) = v.bedrock_entities.get(&point) {
            hash.update(&entity.raw);
        }
        hash.update([
            u8::from(v.entity_cells.contains(&point)),
            u8::from(losses.is_some_and(|s| s[index].is_some())),
        ]);
    }
    Ok(hash.finalize().into())
}
impl Plan {
    fn from_editor(editor: &Editor, request: &ExportRequest) -> Result<Self> {
        let doc = editor.stream.as_ref().ok_or("请打开完整世界工程")?;
        if doc.source.source_id != request.source_id
            || editor.pending.is_some()
            || request.token != editor.token
            || request.revision != editor.history.revision
        {
            return Err("导出请求与当前工程、修订或来源不符，请先应用或取消预览".into());
        }
        if editor.effects[..editor.history.cursor]
            .iter()
            .any(|e| !e.secondary_water.is_empty() || !e.entity_writes.is_empty())
        {
            return Err("整图副本暂不支持替换方块实体或附加层，请另存工程".into());
        }
        let mut by_chunk = BTreeMap::<Chunk, Vec<Change>>::new();
        let mut pages = BTreeMap::new();
        for at in editor.net_changes(65536)? {
            let (p, _) = split(at);
            if editor.base.entity_cells.contains(&at)
                || editor.base.extraction_losses.get(at).is_some()
                || editor.live_entities.get(&at) != editor.base_entities.get(&at)
            {
                return Err(format!("修改点 {at:?} 包含实体、附加层或不可保留数据"));
            }
            let before = state(&editor.base, at).clone();
            let after = state(&editor.current, at).clone();
            if before == after {
                continue;
            }
            if before.namespace() != "minecraft" || after.namespace() != "minecraft" {
                return Err(format!("修改点 {at:?} 的非原版方块缺少导出依据"));
            }
            if crate::block_eligibility::unsafe_snapshot_block(before.name())
                || crate::block_eligibility::unsafe_snapshot_block(after.name())
            {
                return Err(format!("格 {at:?} 涉及命令或特殊用途方块，不能生成副本"));
            }
            if let std::collections::btree_map::Entry::Vacant(entry) = pages.entry(p) {
                entry.insert(page_digest(&editor.base, p)?);
            }
            by_chunk
                .entry([p[0], p[2]])
                .or_default()
                .push(Change { at, before, after });
        }
        Ok(Self {
            token: request.token,
            revision: request.revision,
            source: doc.source.clone(),
            originals: doc.clone(),
            by_chunk,
            pages,
        })
    }
    fn verify_original(&self, volume: &Volume, chunk: Chunk) -> Result<()> {
        let mut pages = BTreeSet::new();
        for c in &self.by_chunk[&chunk] {
            let page = split(c.at).0;
            if pages.insert(page) && page_digest(volume, page)? != self.pages[&page] {
                return Err(format!("来源页 {page:?} 已变化，不发布副本"));
            }
            if volume.entity_cells.contains(&c.at)
                || volume.extraction_losses.get(c.at).is_some()
                || state(volume, c.at) != &c.before
            {
                return Err(format!(
                    "修改点 {:?} 的原状态、实体或附加层与工程不符",
                    c.at
                ));
            }
        }
        Ok(())
    }
    fn verify_output(&self, before: &Volume, after: &Volume, chunk: Chunk) -> Result<()> {
        let changes: BTreeMap<_, _> = self.by_chunk[&chunk]
            .iter()
            .map(|c| (c.at, &c.after))
            .collect();
        if before.known_pages != after.known_pages
            || before.entity_cells != after.entity_cells
            || before.bedrock_entities.len() != after.bedrock_entities.len()
            || before.bedrock_entities.iter().any(|(at, v)| {
                after
                    .bedrock_entities
                    .get(at)
                    .is_none_or(|p| p.raw != v.raw)
            })
            || before.java_entities != after.java_entities
            || before.secondary != after.secondary
        {
            return Err(format!("区块 {chunk:?} 回读发现页、实体或附加层不一致"));
        }
        for &page in &before.known_pages {
            if [page[0], page[2]] != chunk {
                continue;
            }
            for i in 0..4096 {
                let at = owf_world::grid::join(page, i).ok_or("回读坐标越界")?;
                let expected = changes
                    .get(&at)
                    .copied()
                    .unwrap_or_else(|| state(before, at));
                let actual = state(after, at);
                if expected != actual
                    && (self.source.bedrock || expected.to_string() != actual.to_string())
                {
                    return Err(format!("新副本回读失败，格 {at:?} 不一致"));
                }
            }
        }
        Ok(())
    }
}
fn check(stop: &impl Fn() -> bool) -> Result<()> {
    if stop() {
        Err("已取消世界导出".into())
    } else {
        Ok(())
    }
}
