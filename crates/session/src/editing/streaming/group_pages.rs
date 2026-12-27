//! Cross-window group actions reuse the browser's decoded original sections.
//! The client supplies neither voxel states nor permission to overwrite an edit.
use super::*;
use crate::world_browser::Browser;

pub(crate) struct GroupPages {
    bounds: Box3i,
    source: &'static str,
    pages: BTreeMap<Point, Arc<Page>>,
    bytes: usize,
}
impl GroupPages {
    pub(crate) fn new(bounds: Box3i, source: &'static str) -> Self {
        Self {
            bounds,
            source,
            pages: BTreeMap::new(),
            bytes: 0,
        }
    }
    pub(crate) fn include(
        &mut self,
        volume: &Volume,
        region: Box3i,
        cancelled: &impl Fn() -> bool,
    ) -> Result<()> {
        for slice in region.page_slices() {
            if cancelled() {
                return Err("跨区块分组已取消");
            }
            let at = slice.page;
            if !volume.known_pages.contains(&at) {
                return Err("选区含未读取的页，无法分组");
            }
            if self.pages.len() >= 128 {
                return Err("分组补读超过 128 页，请缩小范围");
            }
            let page = Page::capture(volume, at)?;
            self.bytes += serde_json::to_vec(&page)
                .map_err(|_| "分组原始页无法读取")?
                .len()
                + 1;
            if self.bytes > 16 * 1024 * 1024 {
                return Err("分组原始页超过 16 MiB，请缩小范围");
            }
            if self.pages.insert(at, Arc::new(page)).is_some() {
                return Err("分组重复读取原始页");
            }
        }
        Ok(())
    }

    fn stage(&self, editor: &Editor, mut doc: Document) -> Result<(Volume, Volume, Document)> {
        if self.source != doc.source.kind() {
            return Err("分组来源平台不一致");
        }
        let mut base = editor.base.clone();
        let mut current = editor.current.clone();
        for (&at, page) in &self.pages {
            if base.known_pages.contains(&at) {
                // Compare against immutable originals, never the player's edits.
                let old = Page::capture(&base, at)?;
                if serde_json::to_vec(&old).map_err(|_| "无法比对原始页")?
                    != serde_json::to_vec(page.as_ref()).map_err(|_| "无法比对来源页")?
                {
                    return Err("原始区块已经变化，工程修改已保留，请重新关联存档");
                }
                continue;
            }
            if near(at, doc.center) || doc.pages.contains_key(&at) {
                return Err("当前窗口缺少原始页，请先重新定位");
            }
            page.install(&mut base)?;
            page.install(&mut current)?;
        }
        // Track the real extra columns so backup validation and offline history
        // replay can locate them; never change the foreground camera.
        let center = doc.center;
        let extra: BTreeSet<_> = self
            .pages
            .keys()
            .filter(|&&at| !near(at, center) && !doc.pages.contains_key(&at))
            .map(|p| [p[0], p[2]])
            .collect();
        for column in extra {
            doc.center = column;
            doc.backup(&base, &[])?;
        }
        doc.center = center;
        doc.backup(&base, &[])?;
        doc.pending_scope = None;
        Ok((base, current, doc))
    }
}

impl Editor {
    pub fn bind_world_window(&mut self, key: Option<[u64; 2]>) {
        if let Some(doc) = &mut self.stream {
            doc.binding = key;
        }
    }

    fn group_box(&self, action: &Action) -> Result<Box3i> {
        use groups::Operation;
        let owners;
        let (points, motion) = match action {
            Action::Group {
                op:
                    Operation::Start { cells }
                    | Operation::Add { cells, .. }
                    | Operation::Remove { cells, .. },
            } => (cells, None),
            Action::Group {
                op:
                    Operation::Transform {
                        id,
                        cells,
                        delta,
                        rotation,
                        ..
                    },
            } => {
                let points = if let Some(id) = id {
                    owners = groups::summaries(&self.history)?;
                    &owners
                        .iter()
                        .find(|o| o.id == *id)
                        .ok_or("原组已变化")?
                        .cells
                } else {
                    cells
                };
                (points, Some((*delta, *rotation)))
            }
            _ => return Err("补读仅用于选区成组和分组变换"),
        };
        if points.len() > MAX_CELLS {
            return Err("组成员过多，请缩小选区");
        }
        let b = points
            .iter()
            .map(|&at| Box3i::from_corners(at, at))
            .reduce(Box3i::union)
            .ok_or("请选择分组成员")?;
        b.check_scan_budget(MAX_CELLS)
            .map_err(|_| "组外框超过 65,536 格")?;
        if let Some((delta, rotation)) = motion {
            let target = b.translate(delta).map_err(|_| "目标越界")?.min();
            let (_, foot) = tools::Orientation::group_rotation(rotation).placement(
                b.size().map(|n| n as i32),
                target,
                false,
            )?;
            Ok(b.union(foot))
        } else {
            Ok(b)
        }
    }

    pub fn run_window_action(
        &mut self,
        token: u64,
        action: Action,
        material: Option<Material>,
        browser: &Browser,
        scope: Option<[u64; 3]>,
    ) -> Result<Preview> {
        self.run_window_action_with_draft(token, action, material, browser, scope, None)
    }

    pub fn run_window_action_with_draft(
        &mut self,
        token: u64,
        action: Action,
        material: Option<Material>,
        browser: &Browser,
        scope: Option<[u64; 3]>,
        first_write: Option<&mut FirstWrite<'_>>,
    ) -> Result<Preview> {
        if self.token() != token {
            return Err("工作区已变化，请重新选择");
        }
        let commit = matches!(action, Action::Commit);
        let pending = self.stream.as_ref().and_then(|d| d.pending_scope);
        let Some(key) = scope.or(if commit { pending } else { None }) else {
            let result = self.run_checked(token, action, material, true, first_write)?;
            if self.pending.is_none()
                && let Some(doc) = &mut self.stream
            {
                doc.pending_scope = None;
            }
            return Ok(result);
        };
        let doc = self
            .stream
            .as_ref()
            .filter(|d| d.binding == Some([key[0], key[1]]))
            .ok_or("分组来源与编辑窗口不一致，请重新定位")?
            .clone();
        if commit && (pending != Some(key) || self.pending.is_none()) {
            return Err("分组预览凭证已失效");
        }
        let preview = matches!(
            &action,
            Action::Group {
                op: groups::Operation::Transform { .. }
            }
        );
        browser.with_group_pages(key, preview, |pages| {
            if !commit && self.group_box(&action)? != pages.bounds {
                return Err("分组范围已改变，请重新核对");
            }
            let (base, current, doc) = pages.stage(self, doc)?;
            // Keep the main workspace unchanged until the existing command
            // validator, mesher, protection and backup checks all succeed.
            let original = (
                std::mem::replace(&mut self.base, base),
                std::mem::replace(&mut self.current, current),
                self.stream.replace(doc),
            );
            let mut result = self.run_checked(token, action, material, true, first_write);
            if preview || result.is_err() {
                (self.base, self.current, self.stream) = original;
                if let Ok(reply) = &mut result
                    && let Some(doc) = &mut self.stream
                {
                    doc.pending_scope = Some(key);
                    // A preview must never advertise its temporary columns
                    // as offline backups before the explicit commit.
                    if let Some(project) =
                        reply.edit.as_mut().and_then(|e| e.world_project.as_mut())
                    {
                        project.backups.clone_from(&doc.origins);
                    }
                }
            }
            result
        })
    }
}
