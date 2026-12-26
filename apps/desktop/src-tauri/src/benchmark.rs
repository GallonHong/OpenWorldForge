//! Local annotation metrics only. File selection and JSON parsing happen in
//! the UI. No path, source blocks, asset writes or project capabilities here.
use super::recognition::Studio;
use owf_session::recognition::benchmark::{Report, Request};

#[derive(serde::Serialize)]
pub(crate) struct Reply {
    #[serde(flatten)]
    report: Report,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[tauri::command]
pub(crate) async fn review_benchmark(
    app: tauri::AppHandle,
    studio: tauri::State<'_, Studio>,
    scope: String,
    revision: u32,
    request: Request,
) -> Result<Reply, String> {
    let state = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let save = request.save;
        let lock = state.session.lock().map_err(|_| "识别服务不可用")?;
        let (_, review) = lock
            .as_ref()
            .filter(|(k, _)| k == &scope)
            .ok_or("识别会话已切换")?;
        let report = review.benchmark(revision, request)?;
        let bytes = serde_json::to_vec(&report).map_err(|_| "基准记录无法编码")?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err("基准文件超过 4 MiB".into());
        }
        if state.stale(&scope) {
            return Err("识别会话已切换".into());
        }
        let path = if save {
            let dir = super::output_dir(&app, "Benchmarks")?;
            Some(super::write_new(&dir, "benchmark", "json", &bytes)?)
        } else {
            None
        };
        Ok(Reply { report, path })
    })
    .await
    .map_err(|_| "基准记录处理已中断".to_owned())?
}
