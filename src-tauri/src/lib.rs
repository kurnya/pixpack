mod bgremove;
mod convert;
mod drive;
mod fsops;
mod upscale;

use fsops::Scan;

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())? }
}

#[tauri::command]
async fn scan_project(root: String) -> Result<Scan, String> {
    blocking(move || fsops::scan(&root)).await
}
#[tauri::command]
async fn make_dir(path: String) -> Result<(), String> {
    blocking(move || fsops::make_dir(&path)).await
}
#[tauri::command]
async fn rename_path(from: String, to: String) -> Result<(), String> {
    blocking(move || fsops::rename(&from, &to)).await
}
#[tauri::command]
async fn move_paths(items: Vec<String>, to_dir: String) -> Result<Vec<String>, String> {
    blocking(move || fsops::move_paths(&items, &to_dir)).await
}
#[tauri::command]
async fn copy_files(srcs: Vec<String>, to_dir: String) -> Result<Vec<String>, String> {
    blocking(move || fsops::copy_files(&srcs, &to_dir)).await
}
#[tauri::command]
async fn relocate_dir(from: String, to: String) -> Result<(), String> {
    blocking(move || fsops::relocate_dir(&from, &to)).await
}
#[tauri::command]
async fn trash_paths(paths: Vec<String>) -> Result<(), String> {
    blocking(move || fsops::trash_paths(&paths)).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(bgremove::EngineState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            convert::convert_files,
            bgremove::models_list,
            bgremove::model_download,
            bgremove::model_remove,
            bgremove::remove_backgrounds,
            upscale::upscale_engine,
            upscale::upscale_download,
            upscale::upscale_remove,
            upscale::upscale_files,
            upscale::cancel_work,
            drive::drive_status,
            drive::drive_setup,
            drive::drive_cancel,
            scan_project,
            make_dir,
            rename_path,
            move_paths,
            copy_files,
            relocate_dir,
            trash_paths
        ])
        .run(tauri::generate_context!())
        .expect("gagal menjalankan Pixpack");
}
