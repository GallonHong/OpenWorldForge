use owf_session::recognition::{Action, Input, Review, View};
use std::sync::{Arc, Mutex};

#[derive(Default, Clone)]
pub struct Studio {
    active: Arc<Mutex<Option<String>>>,
    session: Arc<Mutex<Option<(String, Review)>>>,
}
impl Studio {
    fn stale(&self, scope: &str) -> bool {
        !self
            .active
            .lock()
            .is_ok_and(|s| s.as_deref() == Some(scope))
    }
}
#[tauri::command]
pub async fn start_recognition(
    studio: tauri::State<'_, Studio>,
    scope: String,
    input: Input,
    restore_revision: Option<u32>,
) -> Result<View, String> {
    if scope.is_empty() || scope.len() > 100 {
        return Err("识别会话无效".into());
    }
    let state = studio.inner().clone();
    *state.active.lock().map_err(|_| "识别服务不可用")? = Some(scope.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let mut review = Review::open(input, || state.stale(&scope))?;
        if let Some(revision) = restore_revision {
            review.restore_revision(revision)?;
        }
        let mut lock = state.session.lock().map_err(|_| "识别服务不可用")?;
        if state.stale(&scope) {
            return Err("识别已取消".into());
        }
        let v = review.view();
        *lock = Some((scope, review));
        Ok(v)
    })
    .await
    .map_err(|_| "识别任务中断")?
}
#[tauri::command]
pub async fn review_candidates(
    studio: tauri::State<'_, Studio>,
    scope: String,
    revision: u32,
    action: Action,
) -> Result<View, String> {
    let state = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut lock = state.session.lock().map_err(|_| "识别服务不可用")?;
        let (_, review) = lock
            .as_mut()
            .filter(|(key, _)| key == &scope)
            .ok_or("识别会话已切换")?;
        review.apply(revision, action, || state.stale(&scope))
    })
    .await
    .map_err(|_| "复核任务中断")?
}
#[tauri::command]
pub fn end_recognition(studio: tauri::State<'_, Studio>, scope: String) {
    if let Ok(mut active) = studio.active.lock()
        && active.as_deref() == Some(&scope)
    {
        *active = None;
    }
    if let Ok(mut session) = studio.session.try_lock()
        && session.as_ref().is_some_and(|v| v.0 == scope)
    {
        *session = None;
    }
}
