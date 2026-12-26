//! Initial contents of a bounded, locally created project.
//! OWP1 lives in OWE1's existing source field. The editor owns history and
//! file I/O. The working plane is metadata and never becomes voxel geometry.
use crate::block_eligibility::{Material, default_material, evaluate};
use owf_formats::Volume;
use owf_world::tools::Box3i;
use serde::{Deserialize, Serialize};

pub const JAVA_SOURCE: &str = "project_java";
pub const BEDROCK_SOURCE: &str = "project_bedrock";
const MAGIC: &[u8; 4] = b"OWP1";
const MAX_SOURCE_BYTES: usize = 16 * 1024;
const MAX_CELLS: usize = 4_194_304;
// Keep the initial fill within the editor's work budget and Volume::put's page limit.
const MAX_SURFACE_CELLS: usize = 2_097_152;
const MAX_SURFACE_PAGES: usize = 640;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectCreateIntent {
    pub display_name: String,
    pub template_id: String,
    pub platform: String,
    pub version: String,
    pub origin: [i32; 3],
    pub size: [i32; 3],
    pub plane_y: i32,
    pub surface_block: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_thickness: Option<i32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct WritableBounds {
    pub min: [i32; 3],
    pub max: [i32; 3],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectEstimate {
    pub writable_bounds: WritableBounds,
    pub estimated_cells: usize,
    /// All pages intersecting the writable box, including unallocated air.
    pub estimated_pages: usize,
    pub surface_cells: usize,
    pub surface_pages: usize,
}

pub fn validate_name(name: &str) -> Result<(), &'static str> {
    if name.is_empty() || name.chars().count() > 64 || name.trim() != name {
        return Err("displayName 须为 1 到 64 个字符，首尾不能有空白");
    }
    if name.ends_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
    {
        return Err("displayName 不能以点结尾或包含路径及文件名非法字符");
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| suffix.chars().count() == 1 && "123456789¹²³".contains(suffix))
    {
        return Err("displayName 不能使用系统保留设备名");
    }
    Ok(())
}

fn page_count(bounds: Box3i) -> usize {
    let (min, max) = bounds.page_bounds();
    // Axes have already been bounded to 512 cells.
    Box3i::from_corners(min, max).volume() as usize
}

struct Plan {
    source: &'static str,
    estimate: ProjectEstimate,
    surface: Option<(Box3i, Material)>,
}

fn plan(intent: &ProjectCreateIntent) -> Result<Plan, &'static str> {
    validate_name(&intent.display_name)?;
    let source = match intent.platform.as_str() {
        "java" => JAVA_SOURCE,
        "bedrock" => BEDROCK_SOURCE,
        _ => return Err("platform 仅支持 java 和 bedrock"),
    };
    // Resolve the platform version from the same catalog as the hotbar.
    let reference = default_material(
        &intent.platform,
        intent.surface_block.as_deref().unwrap_or("minecraft:air"),
    )
    .ok_or("surfaceBlock 必须是当前平台目录中的完整方块 ID")?;
    if intent.version != reference.version {
        return Err("version 与平台对应的离线目录版本不符");
    }
    let filled = intent.surface_block.is_some();
    match intent.template_id.as_str() {
        "blank_world" if filled => return Err("surfaceBlock 空白工程不能带地表"),
        "superflat" if !filled => return Err("surfaceBlock 超平坦工程需要地表方块"),
        "blank_world" | "superflat" | "building_workbench" => {}
        _ => return Err("templateId 不受支持"),
    }
    let mut max = intent.origin;
    for (axis, end) in max.iter_mut().enumerate() {
        let size = intent.size[axis];
        if !(1..=512).contains(&size) {
            return Err("size 三轴尺寸各须为 1 到 512 格");
        }
        *end = end.checked_add(size - 1).ok_or(
            [
                "max.X 超出 i32 范围",
                "max.Y 超出 i32 范围",
                "max.Z 超出 i32 范围",
            ][axis],
        )?;
    }
    let bounds = Box3i::new(intent.origin, max).map_err(|_| "origin 与 size 边界不合法")?;
    let estimated_cells = bounds
        .check_scan_budget(MAX_CELLS)
        .map_err(|_| "size 工程体积超过 4,194,304 格")?;
    if !(intent.origin[1]..=max[1]).contains(&intent.plane_y) {
        return Err("planeY 工作平面必须位于可写边界内");
    }
    let thickness = intent.surface_thickness.unwrap_or(i32::from(filled));
    let surface = if filled {
        if thickness <= 0 || thickness > intent.plane_y - intent.origin[1] {
            return Err("surfaceThickness 地表厚度必须为正且全部位于工作平面下方的可写范围内");
        }
        if reference.id == "minecraft:air" || !evaluate(&reference).place {
            return Err("surfaceBlock 必须是可放置的非空气方块");
        }
        let mut low = intent.origin;
        let mut high = max;
        low[1] = intent.plane_y - thickness;
        high[1] = intent.plane_y - 1;
        let layer = Box3i::new(low, high).map_err(|_| "surfaceThickness 地表范围无效")?;
        let cells = layer
            .check_scan_budget(MAX_SURFACE_CELLS)
            .map_err(|_| "surfaceThickness 地表超过 2,097,152 格")?;
        if page_count(layer) > MAX_SURFACE_PAGES {
            return Err("surfaceBlock 地表超过 640 个非空页");
        }
        if cells > 12000 && owf_geometry::kind(&reference.state()?) == owf_geometry::Kind::Partial {
            return Err("surfaceBlock 异形地表超过 12,000 格");
        }
        Some((layer, reference))
    } else {
        if thickness != 0 {
            return Err("surfaceThickness 无地表时厚度须为零");
        }
        None
    };
    Ok(Plan {
        source,
        estimate: ProjectEstimate {
            writable_bounds: WritableBounds {
                min: intent.origin,
                max,
            },
            estimated_cells,
            estimated_pages: page_count(bounds),
            surface_pages: surface.as_ref().map_or(0, |(layer, _)| page_count(*layer)),
            surface_cells: surface
                .as_ref()
                .map_or(0, |(layer, _)| layer.volume() as usize),
        },
        surface,
    })
}

pub fn validate(intent: &ProjectCreateIntent) -> Result<ProjectEstimate, &'static str> {
    Ok(plan(intent)?.estimate)
}

pub fn is_project(world: &Volume) -> bool {
    matches!(world.source, JAVA_SOURCE | BEDROCK_SOURCE)
}

/// A missing sparse cell is known air only in the explicit project box.
/// Entity protection and edit permissions are checked separately by the editor.
pub fn contains(world: &Volume, at: [i32; 3]) -> bool {
    is_project(world) && Box3i::new(world.min, world.max).is_ok_and(|b| b.contains(at))
}

pub fn build_volume(
    intent: &ProjectCreateIntent,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Volume, &'static str> {
    if cancelled() {
        return Err("已取消新建工程");
    }
    let plan = plan(intent)?;
    let mut world = Volume::new(plan.source);
    world.min = plan.estimate.writable_bounds.min;
    world.max = plan.estimate.writable_bounds.max;
    if let Some((layer, material)) = plan.surface {
        let id = world.register(material.state()?)?;
        for slice in layer.page_slices() {
            if cancelled() {
                return Err("已取消新建工程");
            }
            for at in slice.bounds.iter_canonical() {
                world.put(at, id)?;
            }
        }
    }
    if cancelled() {
        return Err("已取消新建工程");
    }
    Ok(world)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    intent: ProjectCreateIntent,
    // Keep the exact typed initial state. A change in catalog defaults must
    // never silently substitute a different layer when replaying old history.
    surface: Option<Material>,
}

pub fn is_source(source: &[u8]) -> bool {
    source.starts_with(MAGIC)
}

pub fn encode_source(intent: &ProjectCreateIntent) -> Result<Vec<u8>, &'static str> {
    let surface = plan(intent)?.surface.map(|(_, m)| m);
    let mut bytes = MAGIC.to_vec();
    serde_json::to_writer(
        &mut bytes,
        &Source {
            intent: intent.clone(),
            surface,
        },
    )
    .map_err(|_| "工程初始数据序列化失败")?;
    if bytes.len() > MAX_SOURCE_BYTES {
        return Err("工程初始数据过大");
    }
    Ok(bytes)
}

pub fn decode_source(bytes: &[u8]) -> Result<ProjectCreateIntent, &'static str> {
    if bytes.len() > MAX_SOURCE_BYTES {
        return Err("工程初始数据过大");
    }
    let raw = bytes.strip_prefix(MAGIC).ok_or("工程初始数据标识无效")?;
    let source: Source = serde_json::from_slice(raw).map_err(|_| "工程初始数据格式无效")?;
    if plan(&source.intent)?.surface.map(|(_, m)| m) != source.surface {
        return Err("工程初始地表状态与指定版本不一致");
    }
    Ok(source.intent)
}
