use owf_session::world_browser::{Browser, MAX_OPEN, MAX_WINDOW, Opened, Snapshot};
mod stage;
pub use stage::DbStage;
use std::{collections::BTreeSet, sync::Mutex};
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
pub async fn world_db_stage(
    browser: State<'_, Browser>,
    stage: State<'_, DbStage>,
    request: Request<'_>,
) -> Result<Option<Opened>, String> {
    let input = bytes(request, 32 * 1024 * 1024 + 4096)?;
    let session = browser.inner().clone();
    let stage = stage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || stage.process(&session, &input))
        .await
        .map_err(|_| "基岩分段索引中断")?
        .map_err(str::to_owned)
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

// Serialize background decoding only. Interactive jobs never wait on this gate.
static SURFACE_GATE: Mutex<()> = Mutex::new(());
static CANCELLED_SURFACES: Mutex<BTreeSet<u64>> = Mutex::new(BTreeSet::new());

#[tauri::command]
pub async fn world_surface(
    browser: State<'_, Browser>,
    request: Request<'_>,
) -> Result<Snapshot, String> {
    let input = bytes(request, MAX_WINDOW)?;
    let session = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SURFACE_GATE.lock().map_err(|_| "后台地表通道不可用")?;
        session.surface(&input, |g| {
            CANCELLED_SURFACES
                .lock()
                .map_or(true, |set| set.contains(&g))
        })
    })
    .await
    .map_err(|_| "后台地表读取中断")?
    .map_err(str::to_owned)
}

#[tauri::command]
pub fn world_surface_cancel(generation: u64) -> Result<(), String> {
    let mut set = CANCELLED_SURFACES
        .lock()
        .map_err(|_| "后台地表通道不可用")?;
    set.insert(generation);
    while set.len() > 256 {
        set.pop_first();
    }
    Ok(())
}

#[tauri::command]
pub async fn world_surface_index(
    browser: State<'_, Browser>,
    token: u64,
) -> Result<Vec<[i32; 2]>, String> {
    let session = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || session.surface_index(token))
        .await
        .map_err(|_| "后台索引中断")?
        .map_err(str::to_owned)
}
