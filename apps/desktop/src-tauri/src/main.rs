#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[tauri::command]
fn bootstrap() -> owf_session::Bootstrap {
    owf_session::bootstrap()
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![bootstrap])
        .run(tauri::generate_context!())
        .expect("OpenWorldForge desktop startup failed");
}
