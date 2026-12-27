//! Bind the existing editing workspace to a verified, read-only browser window.
//! No path or voxel list from the webview grants permission to modify a source.
use super::Workspace;
use owf_session::{
    editing::{Editor, streaming::Source},
    voxels::Preview,
    world_browser::Browser,
};

#[tauri::command]
pub async fn edit_world_window(
    workspace: tauri::State<'_, Workspace>,
    browser: tauri::State<'_, Browser>,
    token: Option<u64>,
    window_key: Option<[u64; 2]>,
    center: [i32; 2],
    source: Source,
    resume: bool,
) -> Result<Preview, String> {
    let workspace = workspace.inner().clone();
    let browser = browser.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let volume = window_key
            .map(|[id, generation]| browser.editable_window(id, generation, center))
            .transpose()?;
        let mut guard = workspace.lock().map_err(|_| "工作区不可用")?;
        if token.is_some() && guard.as_ref().map(Editor::token) != token {
            return Err("原工程已变化，请重新定位");
        }
        if window_key.is_some_and(|[id, generation]| !browser.window_current(id, generation)) {
            return Err("世界窗口已切换");
        }
        let previous = if resume {
            Some(
                guard
                    .as_mut()
                    .filter(|ed| Some(ed.token()) == token)
                    .ok_or("原工程已关闭或变化")?,
            )
        } else {
            None
        };
        let (mut editor, preview) = Editor::world_window(previous, source, center, volume)?;
        editor.bind_world_window(window_key);
        *guard = Some(editor);
        Ok::<_, &'static str>(preview)
    })
    .await
    .map_err(|_| "世界编辑窗口加载中断")?
    .map_err(str::to_owned)
}
