#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod resources;
use owf_session::editing::{Action, Editor};
use std::sync::{Arc, Mutex};
use tauri::Manager;
type Workspace = Arc<Mutex<Option<Editor>>>;

#[tauri::command]
fn bootstrap() -> owf_session::Bootstrap {
    owf_session::bootstrap()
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
    if data.len() > 18 * 1024 * 1024 + 17 + extra {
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
async fn voxel_edit(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    action: Action,
    material: Option<owf_session::block_eligibility::Material>,
) -> Result<owf_session::voxels::Preview, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先打开方块场景")?;
        editor
            .run_interactive(token, action, material)
            .map_err(|error| match editor.instance_conflict() {
                Some([x, y, z]) => format!("{error}（{x}, {y}, {z}）"),
                None => error.to_owned(),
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
    let path = dir.join(format!("{stem}-{stamp}.{extension}"));
    let mut file = std::fs::File::create_new(&path).map_err(|_| "无法新建副本")?;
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
#[tauri::command]
async fn save_copy(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    token: u64,
) -> Result<String, String> {
    let handle = workspace.inner().clone();
    let dir = output_dir(&app, "Projects")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先打开方块场景")?;
        let path = write_new(&dir, "world", "owfedit", &editor.export(token)?)?;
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
        let extension = guard.as_ref().ok_or("没有蓝图")?.check_schematic(token)?;
        if extension != "nbt" && bytes[0] == 10 {
            return Err("此蓝图须使用 Gzip 压缩".into());
        }
        write_new(&dir, "blueprint", extension, &bytes)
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
        .manage(Workspace::default())
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            voxel_preview,
            voxel_edit,
            block_snapshot,
            block_capabilities,
            block_probe,
            block_sample,
            selection_probe,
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
