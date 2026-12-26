use super::Workspace;

#[tauri::command]
pub(crate) async fn save_extraction(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要结构或清单字节".into());
    };
    let ext = match bytes.as_slice() {
        [0x50, 0x4b, 3, 4, ..] if bytes.len() <= 64 * 1024 * 1024 => "zip",
        [0x1f, 0x8b, 8, ..] if bytes.len() <= 16 * 1024 * 1024 => "schem",
        [10, 0, 0, ..] if bytes.len() <= 16 * 1024 * 1024 => "mcstructure",
        _ => return Err("提取文件头无效或体积超过上限".into()),
    };
    let dir = super::output_dir(&app, "Exports")?;
    let data = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let prefix = if ext == "mcstructure" {
            extraction::bedrock_copy_prefix(&data)
        } else {
            "extraction"
        };
        super::write_new(&dir, prefix, ext, &data)
    })
    .await
    .map_err(|_| "提取写出中断")?
}
use owf_session::editing::{extraction, selection::Spec};
#[tauri::command]
pub(crate) async fn extract_building(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    revision: u32,
    selection: Spec,
) -> Result<extraction::Snapshot, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_ref()
            .ok_or("请先打开方块场景")?
            .extract_building(token, revision, &selection)
    })
    .await
    .map_err(|_| "提取已中断")?
}
#[tauri::command]
pub(crate) async fn separate_buildings(
    points: Vec<[i32; 3]>,
    seeds: [[i32; 3]; 2],
) -> Result<extraction::Separation, String> {
    tauri::async_runtime::spawn_blocking(move || extraction::separate(points, seeds))
        .await
        .map_err(|_| "分析已中断")?
}
#[tauri::command]
pub(crate) async fn bedrock_building_copy(
    copy: extraction::BedrockCopy,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extraction::bedrock_copy(copy).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| "副本已中断")?
}
