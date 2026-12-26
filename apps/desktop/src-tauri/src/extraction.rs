use super::Workspace;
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
