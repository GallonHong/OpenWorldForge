use super::{Workspace, output_dir, write_new};
use owf_session::block_eligibility::Material;
use owf_session::editing::{construction::JavaStructurePlan, selection::Spec};

#[tauri::command]
pub(crate) fn rotate_build_material(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    material: Material,
) -> Result<Material, String> {
    workspace
        .lock()
        .map_err(|_| "工作区不可用")?
        .as_ref()
        .ok_or("请先打开工程")?
        .rotate_build_material(token, &material)
        .map_err(str::to_owned)
}

#[tauri::command]
pub(crate) async fn project_java(
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    selection: Option<Spec>,
) -> Result<JavaStructurePlan, String> {
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle
            .lock()
            .map_err(|_| "工作区不可用")?
            .as_mut()
            .ok_or("请先新建工程")?
            .project_java(token, selection.as_ref())
    })
    .await
    .map_err(|_| "Java 结构快照中断")?
}

#[tauri::command]
pub(crate) async fn project_bedrock(
    app: tauri::AppHandle,
    workspace: tauri::State<'_, Workspace>,
    token: u64,
    selection: Option<Spec>,
    library: bool,
) -> Result<tauri::ipc::Response, String> {
    let dir = output_dir(&app, "Exports")?;
    let handle = workspace.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = handle.lock().map_err(|_| "工作区不可用")?;
        let editor = guard.as_mut().ok_or("请先新建工程")?;
        let bytes = editor.project_bedrock(token, selection.as_ref())?;
        let name = &editor.project().ok_or("无法定位工程")?.display_name;
        let path = write_new(&dir, name, "mcstructure", &bytes)?;
        // Keep large structures out of JSON. The optional library copy is the
        // exact snapshot verified and published above, never a second encoding.
        let mut frame = (path.len() as u32).to_le_bytes().to_vec();
        frame.extend_from_slice(path.as_bytes());
        if library {
            frame.extend_from_slice(&bytes);
        }
        Ok(tauri::ipc::Response::new(frame))
    })
    .await
    .map_err(|_| "基岩版结构导出中断")?
}
