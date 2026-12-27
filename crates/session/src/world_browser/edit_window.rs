//! Reuse a published window. Do not trust renderer meshes, paths, or a
//! previously extracted (potentially cropped) schematic as editable input.
use super::*;

impl Browser {
    pub fn editable_window(&self, token: u64, generation: u64, center: Coord) -> Result<Volume> {
        let (index, records) = {
            let guard = self.lock()?;
            let (_, index) = guard
                .active
                .as_ref()
                .filter(|(key, _)| *key == token)
                .ok_or(CANCELLED)?;
            let p = guard
                .published
                .as_ref()
                .filter(|p| p.generation == generation && p.center == center)
                .ok_or("定位已变化，请重新读取该处")?;
            let mut body = p.payload.as_slice();
            let mut records = Vec::with_capacity(p.records.len());
            for &(at, n) in &p.records {
                records.push((at, member(&mut body, n)?));
            }
            (index.clone(), records)
        };
        let cancelled = || !self.window_current(token, generation);
        let result = match index {
            Some(db) => db.window(center, cancelled)?,
            None => java_window(center, records, cancelled)?,
        };
        if cancelled() {
            return Err(CANCELLED);
        }
        if result
            .tiles
            .iter()
            .any(|tile| tile.diagnostic == Some(BedrockIndex::DUPLICATE_ENTITY))
        {
            return Err("该区域含冲突方块实体，保留浏览模式");
        }
        if result.volume.known_pages.is_empty() {
            return Err("该位置没有可编辑区块，请移到已读取的区域");
        }
        Ok(result.volume)
    }

    pub fn window_current(&self, token: u64, generation: u64) -> bool {
        self.lock().is_ok_and(|s| {
            s.active.as_ref().is_some_and(|(key, _)| *key == token)
                && s.published
                    .as_ref()
                    .is_some_and(|p| p.generation == generation)
        })
    }
}
