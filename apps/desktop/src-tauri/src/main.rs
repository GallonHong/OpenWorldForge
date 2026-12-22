#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod resources;

#[tauri::command]
fn bootstrap() -> owf_session::Bootstrap {
    owf_session::bootstrap()
}

#[tauri::command]
async fn voxel_preview(
    request: tauri::ipc::Request<'_>,
) -> Result<owf_session::voxels::Preview, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("需要二进制预览请求".into());
    };
    if data.len() < 10 || data[0] != 1 {
        return Err("无法识别体素预览请求".into());
    }
    if data.len() > 16 * 1024 * 1024 + 9 {
        return Err("预览数据过大".into());
    }
    let low = i32::from_le_bytes(data[1..5].try_into().unwrap());
    let high = i32::from_le_bytes(data[5..9].try_into().unwrap());
    let input = data[9..].to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        owf_session::voxels::preview_range(&input, low, high)
    })
    .await
    .map_err(|_| "预览任务中断".to_owned())?
    .map_err(str::to_owned)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            voxel_preview,
            resources::installed_versions,
            resources::read_vanilla
        ])
        .run(tauri::generate_context!())
        .expect("OpenWorldForge desktop startup failed");
}
