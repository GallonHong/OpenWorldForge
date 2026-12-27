use owf_session::recognition::{Action, Input, Review, View};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

fn ticket(generation: u64) -> Result<u64, String> {
    if !(1..=9_007_199_254_740_991).contains(&generation) {
        return Err("预检序号无效".into());
    }
    Ok(generation * 2)
}

#[tauri::command]
pub fn cancel_observation(studio: tauri::State<'_, Studio>, generation: u64) -> Result<(), String> {
    // Odd tickets are cancellations. An abort arriving before dispatch
    // invalidates that same request without cancelling a newer one.
    studio
        .observation
        .fetch_max(ticket(generation)? + 1, Ordering::AcqRel);
    Ok(())
}

/// A detached, read-only probe. This must not replace a studio session or
/// acquire a batch, a checkpoint or an MCP grant.
#[tauri::command]
pub async fn inspect_observation(
    studio: tauri::State<'_, Studio>,
    input: Input,
    generation: u64,
    selection: Option<Action>,
    confirm_selection: Option<bool>,
) -> Result<View, String> {
    if !input.history.is_empty() {
        return Err("只读预检不接受编辑动作".into());
    }
    let stamp = ticket(generation)?;
    let state = studio.inner().clone();
    if state.observation.fetch_max(stamp, Ordering::AcqRel) >= stamp {
        return Err("预检已过期".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _worker = state
            .observation_gate
            .lock()
            .map_err(|_| "预检服务不可用")?;
        let stale = || state.observation.load(Ordering::Acquire) != stamp;
        if stale() {
            return Err("预检已取消".into());
        }
        if let Some(mask) = selection {
            return Review::preview_selection(
                input,
                mask,
                confirm_selection.unwrap_or(false),
                stale,
            );
        }
        Review::open(input, stale).map(|r| r.view())
    })
    .await
    .map_err(|_| "预检任务中断".to_owned())?
}

#[derive(Default, Clone)]
pub struct Studio {
    observation: Arc<AtomicU64>,
    observation_gate: Arc<Mutex<()>>,
    active: Arc<Mutex<Option<String>>>,
    pub(crate) session: Arc<Mutex<Option<(String, Review)>>>,
}
#[tauri::command]
pub async fn inspect_district(
    studio: tauri::State<'_, Studio>,
    generation: u64,
    bounds: [[i32; 3]; 2],
    tiles: Vec<owf_session::district::ObservationTile>,
) -> Result<owf_session::district::Inspection, String> {
    let stamp = ticket(generation)?;
    let state = studio.inner().clone();
    if state.observation.fetch_max(stamp, Ordering::AcqRel) >= stamp {
        return Err("街区分析已过期".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _worker = state
            .observation_gate
            .lock()
            .map_err(|_| "预检服务不可用")?;
        owf_session::district::inspect(bounds, tiles, || {
            state.observation.load(Ordering::Acquire) != stamp
        })
    })
    .await
    .map_err(|_| "街区分析中断".to_owned())?
}
impl Studio {
    pub(crate) fn stale(&self, scope: &str) -> bool {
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
    redo_history: Option<Vec<Action>>,
    benchmark_source: Option<owf_session::recognition::benchmark::Source>,
) -> Result<View, String> {
    if scope.is_empty() || scope.len() > 100 {
        return Err("识别会话无效".into());
    }
    let state = studio.inner().clone();
    *state.active.lock().map_err(|_| "识别服务不可用")? = Some(scope.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let mut review = Review::open(input, || state.stale(&scope))?;
        if let Some(source) = benchmark_source {
            review.set_benchmark_source(source)?;
        }
        if let Some(revision) = restore_revision {
            review.restore_revision(revision)?;
        }
        if let Some(redo) = redo_history {
            review.restore_redo(redo, || state.stale(&scope))?;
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
pub async fn recognition_advice(
    studio: tauri::State<'_, Studio>,
    scope: String,
    revision: u32,
    target_id: Option<String>,
    candidate_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let state = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = state.session.lock().map_err(|_| "识别服务不可用")?;
        let (_, review) = lock
            .as_ref()
            .filter(|(key, _)| key == &scope)
            .ok_or("识别会话已切换")?;
        review.advice(
            revision,
            target_id.as_deref(),
            candidate_id.as_deref(),
            || state.stale(&scope),
        )
    })
    .await
    .map_err(|_| "观察任务中断".to_owned())?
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
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TraceSource {
    platform: String,
    dimension: String,
    source_group: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    restricted: Vec<(usize, String)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    stripped: Vec<(usize, String)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    entity_types: Vec<(usize, String)>,
}

#[tauri::command]
pub async fn save_mask_trace(
    app: tauri::AppHandle,
    studio: tauri::State<'_, Studio>,
    scope: String,
    revision: u32,
    candidate_id: String,
    source: TraceSource,
) -> Result<String, String> {
    if !matches!(source.platform.as_str(), "java" | "bedrock_dir" | "mcworld")
        || !matches!(source.dimension.as_str(), "overworld" | "nether" | "end")
        || source.source_group.len() != 64
        || !source.source_group.bytes().all(|b| b.is_ascii_hexdigit())
        || source.mode.as_deref().is_some_and(|m| {
            (source.platform == "java" && m != "lossless")
                || !matches!(m, "lossless" | "building" | "training")
        })
        || source.mode.is_none()
            && !(source.restricted.is_empty()
                && source.stripped.is_empty()
                && source.entity_types.is_empty())
    {
        return Err("无效的标注来源".into());
    }
    let dir = super::output_dir(&app, "Annotations")?;
    let state = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = state.session.lock().map_err(|_| "识别服务不可用")?;
        let (_, review) = lock
            .as_ref()
            .filter(|(key, _)| key == &scope)
            .ok_or("识别会话已切换")?;
        let trace = review.mask_trace(&candidate_id, revision, || state.stale(&scope))?;
        trace.check_migration(&source.restricted, &source.stripped, &source.entity_types)?;
        #[derive(serde::Serialize)]
        struct Export {
            source: TraceSource,
            #[serde(flatten)]
            trace: owf_session::recognition::MaskTrace,
        }
        let data = serde_json::to_vec(&Export { source, trace }).map_err(|_| "标注记录无法编码")?;
        if data.len() > 32 * 1024 * 1024 {
            return Err("标注记录超过 32 MiB，请缩小选区".into());
        }
        if state.stale(&scope) {
            return Err("会话已切换，取消导出".into());
        }
        super::write_new(&dir, "mask", "json", &data)
    })
    .await
    .map_err(|_| "标注写出中断".to_owned())?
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
