//! A single disposable, app-owned copy. Only the current committed Editor
//! authorizes source changes. No selected source path is opened for writing.
use super::{Workspace, output_dir};
use owf_session::editing::world_export::{ExportRequest, Member, WorldCopy, WorldExport};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use tauri::{
    State,
    ipc::{InvokeBody, Request},
};

struct Active {
    job: u64,
    stage: Option<WorldExport>,
    cancel: Arc<AtomicBool>,
}
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);
fn with_job<T>(job: u64, act: impl FnOnce(&mut Active) -> Result<T, String>) -> Result<T, String> {
    let mut guard = ACTIVE.lock().map_err(|_| "导出状态不可用")?;
    let entry = guard
        .as_mut()
        .filter(|a| a.job == job)
        .ok_or("导出任务已过期")?;
    act(entry)
}
#[tauri::command]
pub async fn begin_world_export(
    app: tauri::AppHandle,
    workspace: State<'_, Workspace>,
    request: ExportRequest,
) -> Result<u64, String> {
    let root = output_dir(&app, "Exports")?;
    let workspace = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let stage = {
            let guard = workspace.lock().map_err(|_| "工作区不可用")?;
            WorldExport::begin(
                guard.as_ref().ok_or("请先打开完整世界工程")?,
                request,
                &root,
            )?
        };
        let mut slot = ACTIVE.lock().map_err(|_| "导出状态不可用")?;
        if slot.is_some() {
            return Err("已有世界副本正在处理".into());
        }
        let job = NEXT.fetch_add(1, Ordering::Relaxed);
        *slot = Some(Active {
            job,
            stage: Some(stage),
            cancel: Arc::new(AtomicBool::new(false)),
        });
        Ok(job)
    })
    .await
    .map_err(|_| "世界副本预检中断")?
}

#[tauri::command]
pub async fn world_export_part(request: Request<'_>) -> Result<(), String> {
    let bytes = match request.body() {
        InvokeBody::Raw(b) if (4..=4 * 1024 * 1024 + 16388).contains(&b.len()) => b.clone(),
        _ => return Err("无效的世界副本分段".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        if len > 16384 || len + 4 > bytes.len() {
            return Err("无效的副本成员头".into());
        }
        let member: Member =
            serde_json::from_slice(&bytes[4..4 + len]).map_err(|_| "无法解析世界成员清单")?;
        with_job(member.job, |active| {
            active
                .stage
                .as_mut()
                .ok_or("已结束源复制")?
                .append(member, &bytes[4 + len..])
        })
    })
    .await
    .map_err(|_| "复制世界成员时中断")?
}

#[tauri::command]
pub async fn finish_world_export(
    workspace: State<'_, Workspace>,
    job: u64,
) -> Result<WorldCopy, String> {
    let workspace = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (mut stage, cancel) = with_job(job, |a| {
            Ok((a.stage.take().ok_or("副本已在回读")?, a.cancel.clone()))
        })?;
        let ready = stage.prepare(&|| cancel.load(Ordering::Acquire));
        // Keep cancellation available while another editor command owns the
        // workspace. Only publication itself is serialized against cancellation.
        let workspace = workspace.lock().map_err(|_| "工作区不可用");
        let mut guard = ACTIVE.lock().map_err(|_| "导出状态不可用")?;
        if guard.as_ref().is_none_or(|a| a.job != job) || cancel.load(Ordering::Acquire) {
            return Err("已取消世界导出".into());
        }
        *guard = None;
        ready?;
        stage.publish(workspace?.as_ref().ok_or("完整世界工程已关闭")?)
    })
    .await
    .map_err(|_| "世界副本回读中断")?
}

#[tauri::command]
pub fn cancel_world_export(job: u64) -> Result<(), String> {
    let mut guard = ACTIVE.lock().map_err(|_| "导出状态不可用")?;
    if guard.as_ref().is_some_and(|a| a.job == job) {
        let entry = guard.take().unwrap();
        entry.cancel.store(true, Ordering::Release);
        drop(guard);
        drop(entry);
    }
    Ok(())
}
