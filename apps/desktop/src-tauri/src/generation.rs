use super::Workspace;
use owf_session::editing::{
    generation::{Clock, Settings},
    planning::Report,
};

#[tauri::command]
pub(crate) async fn district_report(
    workspace: tauri::State<'_, Workspace>,
    clock: tauri::State<'_, Clock>,
    token: u64,
    revision: u32,
    generation: u64,
    settings: Settings,
) -> Result<Report, String> {
    let handle = workspace.inner().clone();
    let ticket = clock.begin(token, generation)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        guard
            .as_mut()
            .ok_or("请先打开工程")?
            .district_report(token, revision, generation, settings, ticket)
    })
    .await
    .map_err(|_| "街区求值中断")?
    .map_err(str::to_owned)
}

#[tauri::command]
pub(crate) fn district_cancel(
    clock: tauri::State<'_, Clock>,
    token: u64,
    generation: u64,
) -> Result<(), String> {
    clock.cancel(token, generation).map_err(str::to_owned)
}
