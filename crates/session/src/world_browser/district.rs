//! A district pull has its own generation. The interactive 3x3 window, its
//! byte comparison and its tile cache remain available after success or failure.
use super::*;
use crate::editing::streaming::GroupPages;
use owf_world::tools::Box3i;

impl Browser {
    /// Called with the workspace already locked. Only a successful preview
    /// keeps its receipt for a subsequent commit; it is never serialized.
    pub(crate) fn with_group_pages<T>(
        &self,
        [token, window, generation]: [u64; 3],
        keep: bool,
        f: impl FnOnce(&GroupPages) -> Result<T>,
    ) -> Result<T> {
        let mut s = self.lock()?;
        if s.district_generation != generation
            || s.district_cancelled
            || !s.active.as_ref().is_some_and(|(k, _)| *k == token)
            || !s.published.as_ref().is_some_and(|p| p.generation == window)
        {
            return Err("分组来源或窗口已改变，请取消预览后重新选择");
        }
        let pages = s.prepared.as_ref().ok_or("分组补读已失效，请重新操作")?;
        let result = f(pages);
        if result.is_ok() && !keep {
            s.prepared = None;
        }
        result
    }

    pub(super) fn district(&self, query: Query, mut body: &[u8]) -> Result<Snapshot> {
        let Query {
            generation,
            token,
            center,
            mesh,
            records,
            district,
            extract,
            prepare_group,
            ..
        } = query;
        let req = extract.ok_or("街区读取需要提取选区")?;
        if prepare_group && !req.group_request() {
            return Err("分组必须核对完整原始选区");
        }
        let extra = district.ok_or("街区读取缺少区块清单")?;
        let [min, max] = req.bounds;
        let bounds = Box3i::new(min, max).map_err(|_| "街区选区坐标倒置")?;
        if mesh
            || records.len() > 9
            || extra.len() > 81
            || bounds.volume() > 65_536
            || min[1].abs_diff(max[1]) >= 512
            || [0, 2].into_iter().any(|k| {
                min[k].abs_diff(max[k]) >= 128
                    || min[k].unsigned_abs() > 30_000_000
                    || max[k].unsigned_abs() > 30_000_000
            })
        {
            return Err("街区选区或记录超出范围，水平各轴最多 128 格，高 512 格，总计 65,536 格");
        }
        let (db, view) = {
            let mut s = self.lock()?;
            if generation <= s.generation.max(s.cancelled).max(s.district_generation)
                || generation > 9_007_199_254_740_991
            {
                return Err(CANCELLED);
            }
            let db = s
                .active
                .as_ref()
                .filter(|(k, _)| *k == token)
                .ok_or("只读世界已关闭或切换")?
                .1
                .clone();
            if !s.published.as_ref().is_some_and(|v| {
                v.generation == req.generation
                    && v.center == center
                    && v.records == records
                    && body.starts_with(&v.payload)
            }) {
                return Err("窗口或原始来源已变化，请刷新后重新提取");
            }
            s.prepared = None;
            s.district_generation = generation;
            s.district_cancelled = false;
            (db, s.generation)
        };
        let cancelled = || {
            !self.lock().is_ok_and(|s| {
                s.generation == view
                    && s.district_generation == generation
                    && !s.district_cancelled
                    && s.active.as_ref().is_some_and(|(k, _)| *k == token)
            })
        };
        let lo = [min[0].div_euclid(16), min[2].div_euclid(16)];
        let hi = [max[0].div_euclid(16), max[2].div_euclid(16)];
        if db.is_some() && (!extra.is_empty() || !body.is_empty()) {
            return Err("基岩街区不接受 Java 记录");
        }
        let mut slots = BTreeMap::new();
        let prefix = records.len();
        for (i, (at, length)) in records.into_iter().chain(extra).enumerate() {
            let selected = (0..2).all(|k| (lo[k]..=hi[k]).contains(&at[k]));
            if i >= prefix && (!selected || (0..2).all(|k| at[k].abs_diff(center[k]) <= 1)) {
                return Err("街区补读记录重复或越界");
            }
            let (slot, tail) = body.split_at_checked(length).ok_or("街区区块记录被截断")?;
            body = tail;
            if selected && slots.insert(at, slot).is_some() {
                return Err("街区区块重复");
            }
        }
        if !body.is_empty() {
            return Err("街区区块记录有尾随数据");
        }
        let mut combined = Volume::new(if db.is_some() { "bedrock" } else { "java" });
        let mut group = prepare_group.then(|| GroupPages::new(bounds, combined.source));
        // At most nine disjoint windows. Only the selection survives each pass.
        for z in (lo[1]..=hi[1]).step_by(3) {
            for x in (lo[0]..=hi[0]).step_by(3) {
                if cancelled() {
                    return Err(CANCELLED);
                }
                let middle = [x + 1, z + 1];
                let window = if let Some(index) = &db {
                    index.window(middle, cancelled)?
                } else {
                    let mut inputs = Vec::new();
                    for cz in z..=(z + 2).min(hi[1]) {
                        for cx in x..=(x + 2).min(hi[0]) {
                            if let Some(bytes) = slots.remove(&[cx, cz]) {
                                inputs.push(([cx, cz], bytes.to_vec()));
                            }
                        }
                    }
                    java_window(middle, inputs, cancelled)?
                };
                let region =
                    Box3i::new([16 * x, min[1], 16 * z], [16 * x + 47, max[1], 16 * z + 47])
                        .map_err(|_| "街区范围无效")?
                        .intersection(bounds)
                        .ok_or("街区与选区不相交")?;
                merge(&mut combined, &window.volume, region, &cancelled)?;
                if let Some(group) = &mut group {
                    if window
                        .tiles
                        .iter()
                        .any(|tile| tile.diagnostic == Some(BedrockIndex::DUPLICATE_ENTITY))
                    {
                        return Err("区域内存在冲突方块实体，无法安全分组");
                    }
                    group.include(&window.volume, region, &cancelled)?;
                }
            }
        }
        // Resolve all holes, paired entities, local NBT origins and the aggregate
        // selection budget exactly once, even when a pair crosses a window seam.
        let result = req.evaluate(&combined, None, cancelled);
        if cancelled() {
            return Err(CANCELLED);
        }
        if let Some(pages) = group
            && matches!(result.observation, Some(Ok(_)))
        {
            let mut s = self.lock()?;
            if s.generation != view
                || s.district_generation != generation
                || s.district_cancelled
                || !s.active.as_ref().is_some_and(|(k, _)| *k == token)
            {
                return Err(CANCELLED);
            }
            s.prepared = Some(pages);
        }
        Ok(Snapshot {
            token,
            generation,
            tiles: vec![],
            palette: vec![],
            preview: None,
            extraction: result.extraction,
            observation: result.observation,
            mesh_error: None,
        })
    }
}

fn merge(
    target: &mut Volume,
    source: &Volume,
    bounds: Box3i,
    cancelled: &impl Fn() -> bool,
) -> Result<()> {
    let mut palette = BTreeMap::new();
    let mut retained: usize = target
        .bedrock_entities
        .values()
        .map(|be| be.raw.len())
        .sum();
    for slice in bounds.page_slices() {
        if cancelled() {
            return Err(CANCELLED);
        }
        if !source.known_pages.contains(&slice.page) {
            return Err("街区选区包含未生成、未载入或损坏的页，请缩小范围或补齐来源");
        }
        if !target.known_pages.insert(slice.page) {
            return Err("街区重复读取同一页");
        }
        for at in slice.bounds.iter_canonical() {
            if let Some(&id) = source.grid.get(at).filter(|&&i| i != 0) {
                let mapped = match palette.entry(id) {
                    std::collections::btree_map::Entry::Occupied(v) => *v.get(),
                    std::collections::btree_map::Entry::Vacant(v) => {
                        let local = target.register(source.states[usize::from(id)].clone())?;
                        if let Some(&version) = source.bedrock_versions.get(&id) {
                            target
                                .bedrock_versions
                                .entry(local)
                                .and_modify(|old| {
                                    if *old != version {
                                        *old = 0
                                    }
                                })
                                .or_insert(version);
                        }
                        *v.insert(local)
                    }
                };
                target.put(at, mapped)?;
            }
            if let Some(reason) = source.extraction_losses.get(at) {
                target.extraction_losses.insert(at, *reason);
            }
            if source.entity_cells.contains(&at) {
                target.entity_cells.insert(at);
            }
            if let Some(data) = source.java_entities.get(&at) {
                target.java_entities.insert(at, data.clone());
            }
            if let Some(data) = source.bedrock_entities.get(&at) {
                retained += data.raw.len();
                if retained > crate::editing::entity::MAX_TOTAL_ENTITY_BYTES
                    || target.bedrock_entities.len() >= 8192
                {
                    return Err("街区基岩方块实体超过 8 MiB 或 8192 个");
                }
                target.bedrock_entities.insert(at, data.clone());
            }
        }
    }
    Ok(())
}
