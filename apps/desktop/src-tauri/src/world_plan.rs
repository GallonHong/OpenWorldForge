//! Planning runs against the seeded river valley, never the open workspace.
use owf_session::{
    editing::generation::Clock,
    world_plan::{self, Document},
};
use tauri::State;

// Independent from the district task clock. A superseding request cancels older work.
#[derive(Default)]
pub(crate) struct Planner(pub Clock);

#[tauri::command]
pub(crate) async fn world_plan_map(
    planner: State<'_, Planner>,
    generation: u64,
    doc: Document,
) -> Result<world_plan::Map, String> {
    let stop = planner.0.begin(0, generation)?;
    tauri::async_runtime::spawn_blocking(move || world_plan::map(doc, &stop))
        .await
        .map_err(|_| "地表计算中断")?
}

#[tauri::command]
pub(crate) async fn world_plan_mesh(
    planner: State<'_, Planner>,
    generation: u64,
    doc: Document,
) -> Result<owf_session::voxels::Preview, String> {
    let stop = planner.0.begin(0, generation)?;
    tauri::async_runtime::spawn_blocking(move || world_plan::mesh(doc, &stop))
        .await
        .map_err(|_| "地形网格生成中断")?
}

#[tauri::command]
pub(crate) async fn world_plan_copy(
    planner: State<'_, Planner>,
    generation: u64,
    doc: Document,
) -> Result<world_plan::Blueprint, String> {
    let stop = planner.0.begin(0, generation)?;
    tauri::async_runtime::spawn_blocking(move || world_plan::blueprint(doc, &stop))
        .await
        .map_err(|_| "规划副本生成中断")?
}

#[tauri::command]
pub(crate) fn world_plan_cancel(
    planner: State<'_, Planner>,
    generation: u64,
) -> Result<(), String> {
    planner.0.cancel(0, generation).map_err(str::to_string)
}
