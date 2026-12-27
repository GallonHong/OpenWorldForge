//! Keep incoming world pages separate until the user has resolved the
//! three-way comparison. Only the editor can describe migration writes.
use super::Workspace;
use owf_session::{
    editing::streaming::{
        Source,
        synchronize::{Decision, Migration, Review},
    },
    voxels::Preview,
    world_browser::Browser,
};
use std::sync::{Arc, Mutex};
#[derive(Default, Clone)]
pub struct Staging(Arc<Mutex<Option<Pending>>>);
struct Pending {
    token: u64,
    browser: u64,
    generation: u64,
    migration: Migration,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Probe {
    token: u64,
    window_key: [u64; 2],
    center: [i32; 2],
    source: Option<Source>,
}
#[tauri::command]
pub async fn verify_world_backup(
    workspace: tauri::State<'_, Workspace>,
    browser: tauri::State<'_, Browser>,
    probe: Probe,
) -> Result<(), String> {
    let workspace = workspace.inner().clone();
    let browser = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let [id, generation] = probe.window_key;
        let volume = browser.editable_window(id, generation, probe.center)?;
        let guard = workspace.lock().map_err(|_| "编辑工程不可用")?;
        if !browser.window_current(id, generation) {
            return Err("重新关联的窗口已经变化");
        }
        guard.as_ref().ok_or("原工程已关闭")?.verify_world_backup(
            probe.token,
            probe.center,
            &probe.source.ok_or("未提供来源身份")?,
            &volume,
        )
    })
    .await
    .map_err(|_| "核验备份区块失败")?
    .map_err(str::to_owned)
}

#[tauri::command]
pub async fn compare_world_version(
    workspace: tauri::State<'_, Workspace>,
    browser: tauri::State<'_, Browser>,
    staging: tauri::State<'_, Staging>,
    probe: Probe,
) -> Result<Option<Review>, String> {
    let workspace = workspace.inner().clone();
    let browser = browser.inner().clone();
    let staging = staging.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let [id, generation] = probe.window_key;
        let volume = browser.editable_window(id, generation, probe.center)?;
        let mut stage = staging.0.lock().map_err(|_| "同步任务不可用")?;
        let guard = workspace.lock().map_err(|_| "编辑工程不可用")?;
        let old = guard
            .as_ref()
            .filter(|e| e.token() == probe.token)
            .ok_or("工程已变化，请重新同步")?;
        if !browser.window_current(id, generation) {
            return Err("同步窗口已经变化");
        }
        if let Some(source) = probe.source {
            *stage = Some(Pending {
                token: probe.token,
                browser: id,
                generation,
                migration: Migration::begin(old, probe.token, source)?,
            });
        }
        let plan = stage
            .as_mut()
            .filter(|s| s.token == probe.token && s.browser == id)
            .ok_or("未找到本次同步任务")?;
        plan.migration.capture(probe.center, volume)?;
        plan.generation = generation;
        if plan.migration.remaining() == 0 {
            Ok(Some(plan.migration.review(old)?))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|_| "对比新版存档失败")?
    .map_err(str::to_owned)
}
#[tauri::command]
pub async fn apply_world_version(
    workspace: tauri::State<'_, Workspace>,
    browser: tauri::State<'_, Browser>,
    staging: tauri::State<'_, Staging>,
    token: u64,
    window_key: [u64; 2],
    decisions: Vec<Decision>,
) -> Result<Preview, String> {
    let workspace = workspace.inner().clone();
    let browser = browser.inner().clone();
    let staging = staging.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut stage = staging.0.lock().map_err(|_| "同步任务不可用")?;
        let plan = stage
            .as_ref()
            .filter(|p| p.token == token && [p.browser, p.generation] == window_key)
            .ok_or("本次同步已过期")?;
        if !browser.window_current(plan.browser, plan.generation) {
            return Err("新版来源已切换");
        }
        let mut guard = workspace.lock().map_err(|_| "编辑工程不可用")?;
        let old = guard.as_ref().ok_or("原工程已关闭")?;
        let (mut next, view) = plan.migration.finish(old, &decisions)?;
        next.bind_world_window(Some(window_key));
        if !browser.window_current(plan.browser, plan.generation) {
            return Err("新版来源已切换");
        }
        *guard = Some(next);
        *stage = None;
        Ok(view)
    })
    .await
    .map_err(|_| "生成同步副本失败")?
    .map_err(str::to_owned)
}
#[tauri::command]
pub fn cancel_world_version(
    staging: tauri::State<'_, Staging>,
    token: u64,
    browser_id: u64,
) -> Result<(), String> {
    let mut stage = staging.0.lock().map_err(|_| "同步任务不可用")?;
    if stage
        .as_ref()
        .is_some_and(|s| s.token == token && s.browser == browser_id)
    {
        *stage = None;
    }
    Ok(())
}
