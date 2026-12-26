//! One continuous stroke enters the same history as other tools. A new
//! structure is a read-only snapshot and never marks that history saved.
use super::*;
use crate::build_strokes::{self, StrokeRequest};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaStructurePlan {
    pub min: [i32; 3],
    pub size: [u64; 3],
    pub data_version: i32,
    pub palette: Vec<String>,
    /// x + sizeX * (z + sizeZ * y) and palette index. Absent indices are air.
    pub cells: Vec<[u32; 2]>,
}

impl Editor {
    pub(super) fn build_patch(&mut self, stroke: &StrokeRequest) -> Result<Patch> {
        if let Some(m) = stroke.material.as_ref() {
            self.capability(m).require()?;
        }
        let guarded = self.guarded_materials();
        let locked = linked::reserved(&self.history)?;
        let region = self
            .history
            .protected
            .map(|[a, b]| Box3i::from_corners(a, b));
        let batch = build_strokes::plan_stroke(
            stroke,
            self.history.revision,
            |at| {
                if at[1] < self.low || at[1] > self.high {
                    return Err("笔划超出可见高度");
                }
                if region.is_some_and(|b| b.contains(at)) || locked.contains(&at) {
                    return Err("笔划触及保护区或锁定部件，整笔取消");
                }
                if guarded.contains(at) || self.live_entities.contains_key(&at) {
                    return Err("目标含方块实体、附加层或未指定主层，整笔取消");
                }
                tools::read(&self.current, at).ok_or("目标未载入或位于可写范围外")
            },
            || false,
        )
        .map_err(|err| {
            self.instance_conflict = err.at;
            err.reason
        })?;
        Ok(Patch::from_batch(batch))
    }

    pub fn check_project_format(&self, token: u64, platform: &str) -> Result<()> {
        if self.token != token || self.pending.is_some() {
            return Err("工程已变化或有待确认预览，请重新导出");
        }
        if self.project.as_ref().is_none_or(|p| p.platform != platform) {
            return Err("仅能导出当前自建工程的同平台结构");
        }
        Ok(())
    }

    fn structure_bounds(
        &mut self,
        token: u64,
        platform: &str,
        spec: Option<&selection::Spec>,
    ) -> std::result::Result<Box3i, String> {
        self.check_project_format(token, platform)?;
        let meta =
            project_origin::validate(self.project.as_ref().ok_or("没有自建工程")?)?.writable_bounds;
        let project = Box3i::from_corners(meta.min, meta.max);
        if let Some(spec) = spec {
            self.instance_conflict = None;
            let (b, sel) = self
                .chosen(spec)
                .map_err(|err| match self.instance_conflict {
                    Some(at) => format!("{at:?} {err}"),
                    None => err.to_owned(),
                })?;
            if !project.contains(b.min()) || !project.contains(b.max()) {
                return Err("选区超出工程范围".into());
            }
            if sel.len() as u128 != b.volume() {
                let at = b
                    .iter_canonical()
                    .take(sel.len() + 1)
                    .find(|&p| !sel.contains(p));
                return Err(format!(
                    "选区含孔洞 {:?}，请选完整长方体，避免覆盖未选格",
                    at.unwrap_or(b.min())
                ));
            }
            Ok(b)
        } else {
            Ok(project)
        }
    }

    pub fn project_bedrock(
        &mut self,
        token: u64,
        spec: Option<&selection::Spec>,
    ) -> std::result::Result<Vec<u8>, String> {
        let b = self.structure_bounds(token, "bedrock", spec)?;
        let guarded = self.guarded_materials();
        build_strokes::export_bedrock(
            b,
            |at| {
                if guarded.contains(at) || self.live_entities.contains_key(&at) {
                    return Err("方块实体、附加层或未指定格无法保真，请缩小选区");
                }
                tools::read(&self.current, at).ok_or("结构包含未知格")
            },
            || false,
        )
        .map_err(|e| e.to_string())
    }

    pub fn project_java(
        &mut self,
        token: u64,
        spec: Option<&selection::Spec>,
    ) -> std::result::Result<JavaStructurePlan, String> {
        let b = self.structure_bounds(token, "java", spec)?;
        b.check_scan_budget(1_000_000)
            .map_err(|_| "单个结构最多 1,000,000 格，请缩小选区")?;
        let guarded = self.guarded_materials();
        let min = b.min();
        let size = b.size();
        let mut ids = BTreeMap::<u16, u32>::new();
        let mut palette = vec![String::from("minecraft:air")];
        let mut cells = Vec::new();
        for at in b.iter_canonical() {
            if guarded.contains(at) || self.live_entities.contains_key(&at) {
                return Err(format!(
                    "{at:?} 方块实体、附加层或未指定格无法保真，请缩小选区"
                ));
            }
            let raw =
                tools::known(&self.current, at).ok_or_else(|| format!("{at:?} 结构包含未知格"))?;
            let state = &self.current.states[raw as usize];
            if state.id() == "minecraft:air" && state.properties().is_empty() {
                continue;
            }
            let id = if let Some(&id) = ids.get(&raw) {
                id
            } else {
                let valid = self.capability(&Material::from_state("java", state));
                if !valid.can_export || state.is_air() || palette.len() >= 8192 {
                    return Err(format!(
                        "{at:?} 无法导出 {state}，{}",
                        valid.reason.unwrap_or("请检查完整属性及调色板上限")
                    ));
                }
                let id = palette.len() as u32;
                palette.push(state.to_string());
                ids.insert(raw, id);
                id
            };
            let [x, y, z] = std::array::from_fn(|i| (at[i] - min[i]) as u32);
            let k = x + size[0] as u32 * (z + size[2] as u32 * y);
            cells.push([k, id]);
        }
        Ok(JavaStructurePlan {
            min,
            size,
            data_version: self.data_version,
            palette,
            cells,
        })
    }
}

impl Editor {
    pub fn rotate_build_material(&self, token: u64, material: &Material) -> Result<Material> {
        use crate::block_eligibility::bedrock_entry;
        use owf_world::tools::{Mirror, RotationY, transform_block_state};
        self.material_probe(token, material)?.require()?;
        let original = material.state()?;
        let rotate =
            |s: &BlockState| transform_block_state(s, RotationY::Deg90, Mirror::None, [0; 3]);
        let (mut state, warnings) = rotate(&original);
        if !warnings.is_empty() {
            let error = "该状态没有可无损旋转的方向，请在方块库调整";
            if self.platform() != "bedrock"
                || warnings.iter().any(|w| {
                    !matches!(
                        w.property.as_deref(),
                        Some("weirdo_direction" | "facing_direction" | "ground_sign_direction")
                    )
                })
            {
                return Err(error);
            }
            let row = bedrock_entry(material).ok_or(error)?;
            state = asset::transform_bedrock_entry(&row, RotationY::Deg90, Mirror::None)
                .and_then(|r| r.to_world_block_state())
                .ok_or(error)?;
        }
        if state == original {
            return Err("此材质没有可绕 Y 轴旋转的方向");
        }
        let result = Material::from_state(self.platform(), &state);
        self.capability(&result).require()?;
        Ok(result)
    }
}
