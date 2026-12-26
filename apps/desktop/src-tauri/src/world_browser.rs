use owf_session::world_browser::{Browser, MAX_OPEN, MAX_WINDOW, Opened, Snapshot};
use tauri::{
    State,
    ipc::{InvokeBody, Request},
};

fn bytes(request: Request<'_>, limit: usize) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(data) if data.len() <= limit => Ok(data.clone()),
        _ => Err("需要受限的二进制世界请求".into()),
    }
}
#[tauri::command]
pub async fn world_open(
    browser: State<'_, Browser>,
    request: Request<'_>,
) -> Result<Opened, String> {
    let input = bytes(request, MAX_OPEN)?;
    let session = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || session.open(&input))
        .await
        .map_err(|_| "世界索引任务中断")?
        .map_err(str::to_owned)
}
#[tauri::command]
pub async fn world_window(
    browser: State<'_, Browser>,
    request: Request<'_>,
) -> Result<Snapshot, String> {
    let input = bytes(request, MAX_WINDOW)?;
    let session = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || session.window(&input))
        .await
        .map_err(|_| "世界窗口任务中断")?
        .map_err(str::to_owned)
}
#[tauri::command]
pub fn world_cancel(browser: State<'_, Browser>, generation: u64) -> Result<(), String> {
    browser.cancel(generation).map_err(str::to_owned)
}
#[tauri::command]
pub fn world_close(browser: State<'_, Browser>, token: u64) -> Result<(), String> {
    browser.close(token).map_err(str::to_owned)
}
