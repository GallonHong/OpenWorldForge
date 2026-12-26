//! Read-only desktop queries. Previews use voxel_edit and the ordinary
//! transaction path, never a patch supplied by the webview.
use super::Workspace;
use owf_session::editing::planning::{Report, Scope, Settings, Weights};

#[tauri::command]
pub(crate) async fn suitability_report(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    revision: u32,
    scope: Option<Scope>,
    weights: Weights,
    sample: bool,
) -> Result<Report, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        guard
            .as_ref()
            .ok_or("请先打开方块场景")?
            .suitability_report(token, revision, scope, &weights, sample)
            .map_err(str::to_owned)
    })
    .await
    .map_err(|_| "地形分析中断".to_owned())?
}

#[tauri::command]
pub(crate) async fn placement_report(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    revision: u32,
    scope: Scope,
    settings: Settings,
) -> Result<Report, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = handle.lock().map_err(|_| "工作区不可用")?;
        guard
            .as_ref()
            .ok_or("请先打开方块场景")?
            .placement_report(token, revision, scope, &settings)
            .map_err(str::to_owned)
    })
    .await
    .map_err(|_| "仓库规划中断".to_owned())?
}
