#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod benchmark;
mod construction;
mod drafts;
mod extraction;
mod extraction_mcp;
mod generation;
mod panel_windows;
mod planning;
mod recognition;
mod resources;
mod streaming;
mod world_browser;
mod world_export;
mod world_plan;
mod world_sync;
use owf_session::editing::{Action, Editor};
use std::sync::{Arc, Mutex};
use tauri::Manager;
type Workspace = Arc<Mutex<Option<Editor>>>;

#[tauri::command]
fn bootstrap() -> owf_session::Bootstrap {
    owf_session::bootstrap()
}

#[tauri::command]
async fn create_project(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    token: Option<u64>,
    folder: Option<String>,
    intent: owf_session::project_origin::ProjectCreateIntent,
) -> Result<owf_session::voxels::Preview, String> {
    let handle = workspace.inner().clone();
    let dir = output_dir(&app, "Projects")?;
    tauri::async_runtime::spawn_blocking(move || {
        let prior = handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_ref()
            .map(Editor::token);
        if token.is_some() && token != prior {
            return Err("工程已经切换，请重新新建".to_owned());
        }
        let (editor, view) = Editor::create_project(intent)?;
        let checked = project_dir(&dir, folder.as_deref(), true)?;
        // A read-only file attribute isn't a reliable permission test on Windows.
        let probe = checked.join(format!(
            ".owf-create-{}-{}.tmp",
            std::process::id(),
            editor.token()
        ));
        let file = std::fs::File::create_new(&probe)
            .map_err(|_| "无法在工程目录创建文件，请检查权限或选择其他子目录")?;
        drop(file);
        std::fs::remove_file(probe).map_err(|_| "工程目录的试写文件无法清理")?;
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        if guard.as_ref().map(Editor::token) != prior {
            return Err("原工作区已变化，新建操作未替换当前工程".into());
        }
        *guard = Some(editor);
        Ok(view)
    })
    .await
    .map_err(|_| "新建工程中断")?
}
#[tauri::command]
async fn voxel_preview(
    workspace: tauri::State<'_, Workspace>,
    request: tauri::ipc::Request<'_>,
) -> Result<owf_session::voxels::Preview, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("需要二进制预览请求".into());
    };
    if data.len() < 10 || data[0] != 1 {
        return Err("无法识别体素预览请求".into());
    }
    let extra = if data[9..].starts_with(b"OWS1") {
        6 * 1024 * 1024 + 8
    } else {
        0
    };
    let limit = if data[9..].starts_with(b"OWE1") && data.get(17..21) == Some(b"OWM1") {
        owf_session::editing::streaming::MAX_ARCHIVE + 2 * 1024 * 1024 + 17
    } else {
        18 * 1024 * 1024 + 17 + extra
    };
    if data.len() > limit {
        return Err("预览数据过大".into());
    }
    let low = i32::from_le_bytes(data[1..5].try_into().unwrap());
    let high = i32::from_le_bytes(data[5..9].try_into().unwrap());
    let input = data[9..].to_vec();
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (editor, preview) = Editor::open(input, low, high)?;
        *handle.lock().map_err(|_| "工作区不可用")? = Some(editor);
        Ok::<_, &str>(preview)
    })
    .await
    .map_err(|_| "预览任务中断".to_owned())?
    .map_err(str::to_owned)
}

#[tauri::command]
fn block_snapshot() -> tauri::ipc::Response {
    tauri::ipc::Response::new(owf_session::editing::materials::SNAPSHOT.to_vec())
}
#[tauri::command]
async fn block_capabilities(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
) -> Result<owf_session::editing::materials::Catalog, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        guard
            .as_ref()
            .ok_or("请先打开工程")?
            .material_catalog(token)
            .map_err(str::to_owned)
    })
    .await
    .map_err(|_| "目录加载中断")?
}
#[tauri::command]
fn block_probe(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    material: owf_session::block_eligibility::Material,
) -> Result<owf_session::editing::materials::Capability, String> {
    workspace
        .lock()
        .map_err(|_| "工作区不可用")?
        .as_ref()
        .ok_or("请先打开工程")?
        .material_probe(token, &material)
        .map_err(str::to_owned)
}
#[tauri::command]
fn block_sample(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    at: [i32; 3],
) -> Result<owf_session::block_eligibility::Material, String> {
    workspace
        .lock()
        .map_err(|_| "工作区不可用")?
        .as_ref()
        .ok_or("请先打开工程")?
        .sample_material(token, at)
        .map_err(str::to_owned)
}
#[tauri::command]
async fn selection_probe(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    selection: owf_session::editing::selection::Spec,
) -> Result<owf_session::editing::selection::Measurement, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        guard
            .as_ref()
            .ok_or("请先打开方块场景")?
            .selection_probe(token, &selection)
    })
    .await
    .map_err(|_| "选区检查中断")?
}
#[tauri::command]
async fn bridge_probe(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    op: owf_session::editing::road::Request,
    line: Option<[[i32; 3]; 2]>,
) -> Result<owf_session::editing::crossing::Report, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_ref().ok_or("请先打开方块场景")?;
        editor.bridge_probe(token, &op, line)
    })
    .await
    .map_err(|_| "接驳检查中断".to_owned())?
}
#[tauri::command]
async fn street_feedback(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    op: owf_session::editing::district::Request,
) -> Result<owf_session::editing::terrain::Feedback, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先打开方块场景")?;
        editor.street_feedback(token, op)
    })
    .await
    .map_err(|_| "街道反馈中断".to_owned())?
}
#[tauri::command]
async fn terrain_feedback(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    op: owf_session::editing::terrain::TerrainAction,
) -> Result<owf_session::editing::terrain::Feedback, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先打开方块场景")?;
        editor.terrain_feedback(token, op)
    })
    .await
    .map_err(|_| "地形反馈中断".to_owned())?
}
#[derive(serde::Serialize)]
#[serde(untagged)]
enum Edited {
    Preview(owf_session::voxels::Preview),
    Saved {
        preview: owf_session::voxels::Preview,
        #[serde(rename = "firstDraft")]
        receipt: drafts::Entry,
    },
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn voxel_edit(
    app: tauri::AppHandle,
    mut draft: Option<drafts::FirstDraft>,
    browser: tauri::State<'_, owf_session::world_browser::Browser>,
    scope: Option<[u64; 3]>,
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    action: Action,
    material: Option<owf_session::block_eligibility::Material>,
) -> Result<Edited, String> {
    let handle = workspace.inner().clone();
    let browser = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先打开方块场景")?;
        let mut receipt = None;
        let mut publish = |revision, bytes: &[u8]| {
            let first = draft
                .take()
                .ok_or("首次修改缺少工作副本标识，请重新打开工程")?;
            receipt = Some(first.publish(&app, revision, bytes)?);
            Ok(())
        };
        let preview = editor
            .run_window_action_with_draft(
                token,
                action,
                material,
                &browser,
                scope,
                Some(&mut publish),
            )
            .map_err(|error| match editor.instance_conflict() {
                Some([x, y, z]) => format!("{error}（{x}, {y}, {z}）"),
                None => error.to_owned(),
            })?;
        Ok(match receipt {
            Some(receipt) => Edited::Saved { preview, receipt },
            None => Edited::Preview(preview),
        })
    })
    .await
    .map_err(|_| "编辑任务中断")?
}

fn write_new(
    dir: &std::path::Path,
    stem: &str,
    extension: &str,
    bytes: &[u8],
) -> Result<String, String> {
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};
    std::fs::create_dir_all(dir).map_err(|_| "无法创建输出目录")?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间错误")?
        .as_millis();
    let mut unique = 0u32;
    let (path, mut file) = loop {
        let path = dir.join(format!("{stem}-{}.{extension}", stamp + u128::from(unique)));
        match std::fs::File::create_new(&path) {
            Ok(file) => break (path, file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && unique < 128 => unique += 1,
            Err(_) => return Err("无法新建副本，请检查文档目录的权限与剩余空间".into()),
        }
    };
    if file.write_all(bytes).and_then(|_| file.sync_all()).is_err() {
        drop(file);
        let _ = std::fs::remove_file(&path);
        return Err("副本写入失败".into());
    }
    Ok(path.display().to_string())
}
fn output_dir(app: &tauri::AppHandle, subdir: &str) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .document_dir()
        .map_err(|_| "无法定位文档目录")?
        .join("OpenWorldForge")
        .join(subdir))
}
fn project_dir(
    root: &std::path::Path,
    folder: Option<&str>,
    create: bool,
) -> Result<std::path::PathBuf, String> {
    if create {
        std::fs::create_dir_all(root).map_err(|_| "不能创建工程目录")?;
    }
    let Some(name) = folder.filter(|s| !s.is_empty()) else {
        return Ok(root.to_path_buf());
    };
    owf_session::project_origin::validate_name(name)
        .map_err(|_| "工程子目录只接受一个合法文件夹名")?;
    let output = root.join(name);
    if create
        && let Err(e) = std::fs::create_dir(&output)
        && e.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err("无法创建指定的工程子目录".into());
    }
    let info = std::fs::symlink_metadata(&output).map_err(|_| "无法读取工程目录信息")?;
    if !info.is_dir()
        || info.is_symlink()
        || output
            .canonicalize()
            .map_err(|_| "工程目录不可用")?
            .parent()
            != Some(
                root.canonicalize()
                    .map_err(|_| "工程根目录不可用")?
                    .as_path(),
            )
    {
        return Err("工程子目录不能是链接或指向工程根目录之外".into());
    }
    Ok(output)
}
#[tauri::command]
async fn read_recent_project(
    app: tauri::AppHandle,
    folder: String,
    file: String,
) -> Result<tauri::ipc::Response, String> {
    let root = output_dir(&app, "Projects")?;
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let (stem, stamp) = file
            .strip_suffix(".owfedit")
            .and_then(|s| s.rsplit_once('-'))
            .ok_or("工程副本名无效")?;
        owf_session::project_origin::validate_name(stem)?;
        if stamp.is_empty() || stamp.len() > 20 || !stamp.bytes().all(|c| c.is_ascii_digit()) {
            return Err("工程副本标识无效".to_owned());
        }
        let dir = project_dir(&root, Some(&folder), false)?;
        let path = dir.join(file);
        let info =
            std::fs::symlink_metadata(&path).map_err(|_| "找不到最近工程，请重新选择文件")?;
        if !info.is_file()
            || info.is_symlink()
            || path.canonicalize().map_err(|_| "工程不可用")?.parent()
                != Some(dir.canonicalize().map_err(|_| "工程目录不可用")?.as_path())
        {
            return Err("最近工程必须为原目录中的常规文件".into());
        }
        let mut data = Vec::new();
        const LIMIT: u64 = 66 * 1024 * 1024 + 8;
        std::fs::File::open(path)
            .map_err(|_| "工程副本不可读")?
            .take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|_| "读取工程副本失败")?;
        if data.len() as u64 > LIMIT
            || !data.starts_with(b"OWE1")
            || !matches!(data.get(8..12), Some(b"OWP1" | b"OWM1"))
        {
            return Err("该文件不是支持的新建工程副本，请重新打开".into());
        }
        Ok(tauri::ipc::Response::new(data))
    })
    .await
    .map_err(|_| "打开工程中断")?
}
#[tauri::command]
async fn save_copy(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    folder: Option<String>,
    name: Option<String>,
) -> Result<String, String> {
    let handle = workspace.inner().clone();
    let dir = output_dir(&app, "Projects")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先打开方块场景")?;
        let fallback = editor
            .project()
            .map_or("world", |p| p.display_name.as_str());
        let stem = name.as_deref().unwrap_or(fallback);
        owf_session::project_origin::validate_name(stem)
            .map_err(|_| "工程名称无效，请使用 1 到 64 个字，去掉路径和特殊字符")?;
        let bytes = editor.export(token)?;
        let dir = project_dir(&dir, folder.as_deref(), true)?;
        let path = write_new(&dir, stem, "owfedit", &bytes)?;
        editor.mark_saved();
        Ok(path)
    })
    .await
    .map_err(|_| "保存任务中断")?
}
#[tauri::command]
async fn export_structure(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    token: u64,
) -> Result<(String, usize), String> {
    let handle = workspace.inner().clone();
    let dir = output_dir(&app, "Exports")?;
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_ref().ok_or("请先打开基岩版结构")?;
        let (bytes, changed) = editor.export_structure(token)?;
        let path = write_new(&dir, "structure", "mcstructure", &bytes)?;
        Ok((path, changed))
    })
    .await
    .map_err(|_| "导出任务中断")?
}

#[tauri::command]
async fn schematic_delta(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
) -> Result<owf_session::editing::SchematicDelta, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_ref()
            .ok_or("没有蓝图")?
            .schematic_delta(token)
    })
    .await
    .map_err(|_| "获取蓝图差异失败")?
    .map_err(str::to_owned)
}

#[tauri::command]
async fn save_schematic(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("需要蓝图字节".into());
    };
    if data.len() < 26
        || data.len() > 16 * 1024 * 1024 + 8
        || !(data[8..].starts_with(&[0x1f, 0x8b, 8]) || data[8] == 10)
    {
        return Err("蓝图数据无效或超过 16 MiB".into());
    }
    let token = u64::from_le_bytes(data[..8].try_into().unwrap());
    let bytes = data[8..].to_vec();
    let handle = workspace.inner().clone();
    let dir = output_dir(&app, "Exports")?;
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_ref().ok_or("没有蓝图")?;
        let (name, extension) = if let Some(project) = editor.project() {
            editor.check_project_format(token, "java")?;
            (project.display_name.as_str(), "schem")
        } else {
            ("blueprint", editor.check_schematic(token)?)
        };
        if extension != "nbt" && bytes[0] == 10 {
            return Err("此蓝图须使用 Gzip 压缩".into());
        }
        write_new(&dir, name, extension, &bytes)
    })
    .await
    .map_err(|_| "蓝图写入中断")?
}

#[tauri::command]
async fn import_asset(
    workspace: tauri::State<'_, Workspace>,
    request: tauri::ipc::Request<'_>,
) -> Result<owf_session::editing::AssetMeta, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("需要二进制素材请求".into());
    };
    if data.len() < 12 || data[0] != 1 {
        return Err("无法识别素材导入请求".into());
    }
    if data.len() > 32 * 1024 * 1024 + 1024 {
        return Err("素材请求超过 32 MiB 上限".into());
    }
    let token = u64::from_le_bytes(data[1..9].try_into().unwrap());
    let name_len = u16::from_le_bytes(data[9..11].try_into().unwrap()) as usize;
    let rest = data.get(11..).ok_or("素材头不完整")?;
    let (name_bytes, payload) = rest.split_at_checked(name_len).ok_or("素材文件名不完整")?;
    let name = std::str::from_utf8(name_bytes)
        .map_err(|_| "素材文件名编码无效")?
        .to_owned();
    let payload = payload.to_vec();
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_mut()
            .ok_or("请先打开方块场景")?
            .import_asset(token, name, payload)
    })
    .await
    .map_err(|_| "素材导入任务中断")?
    .map_err(str::to_owned)
}

#[tauri::command]
async fn remove_asset(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    asset_id: u64,
) -> Result<owf_session::voxels::Preview, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_mut()
            .ok_or("请先打开方块场景")?
            .remove_asset(token, asset_id)
    })
    .await
    .map_err(|_| "移除素材任务中断")?
    .map_err(str::to_owned)
}

#[tauri::command]
async fn clear_assets(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
) -> Result<owf_session::voxels::Preview, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_mut()
            .ok_or("请先打开方块场景")?
            .clear_assets(token)
    })
    .await
    .map_err(|_| "清空素材任务中断")?
    .map_err(str::to_owned)
}

fn main() {
    tauri::Builder::default()
        .on_window_event(panel_windows::lifecycle)
        .manage(Workspace::default())
        .manage(extraction_mcp::Bridge::default())
        .manage(recognition::Studio::default())
        .manage(owf_session::editing::generation::Clock::default())
        .manage(owf_session::world_browser::Browser::default())
        .manage(world_browser::DbStage::default())
        .manage(world_sync::Staging::default())
        .manage(world_plan::Planner::default())
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            panel_windows::workspace_panel_bounds,
            construction::rotate_build_material,
            generation::district_report,
            world_plan::world_plan_map,
            world_plan::world_plan_mesh,
            world_plan::world_plan_copy,
            world_plan::world_plan_cancel,
            generation::district_cancel,
            construction::project_java,
            construction::project_bedrock,
            planning::suitability_report,
            planning::placement_report,
            world_browser::world_open,
            world_browser::world_db_stage,
            world_browser::world_surface,
            world_browser::world_surface_cancel,
            world_browser::world_surface_index,
            world_browser::world_window,
            world_browser::world_cancel,
            world_browser::world_close,
            streaming::edit_world_window,
            world_sync::verify_world_backup,
            world_sync::compare_world_version,
            world_sync::apply_world_version,
            world_sync::cancel_world_version,
            world_export::begin_world_export,
            world_export::world_export_part,
            world_export::finish_world_export,
            world_export::cancel_world_export,
            drafts::list_drafts,
            drafts::save_draft,
            drafts::read_draft,
            drafts::discard_draft,
            voxel_preview,
            create_project,
            read_recent_project,
            voxel_edit,
            terrain_feedback,
            street_feedback,
            block_snapshot,
            block_capabilities,
            block_probe,
            block_sample,
            selection_probe,
            extraction::extract_building,
            extraction::separate_buildings,
            extraction::bedrock_building_copy,
            extraction::save_extraction,
            extraction_mcp::extraction_mcp_open,
            extraction_mcp::extraction_mcp_close,
            extraction_mcp::extraction_mcp_reply,
            recognition::start_recognition,
            benchmark::review_benchmark,
            recognition::save_mask_trace,
            recognition::inspect_observation,
            recognition::inspect_district,
            recognition::cancel_observation,
            recognition::review_candidates,
            recognition::recognition_advice,
            recognition::end_recognition,
            bridge_probe,
            save_copy,
            export_structure,
            schematic_delta,
            save_schematic,
            import_asset,
            remove_asset,
            clear_assets,
            resources::installed_versions,
            resources::read_vanilla
        ])
        .run(tauri::generate_context!())
        .expect("OpenWorldForge desktop startup failed");
}
