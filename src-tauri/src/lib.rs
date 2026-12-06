mod crypto;
mod db;
mod webdav;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use db::{Database, Language, NewSubject, Subject, UserSettings};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use webdav::{FolderDownloadSummary, WebDavItem};

const MAX_INLINE_PREVIEW_BYTES: usize = 45 * 1024 * 1024; // 45 MB
const MAX_TEMP_CACHE_BYTES: u64 = 500 * 1024 * 1024; // 500 MB

fn get_temp_cache_root(app: &AppHandle, state: &AppState) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| state.db.app_data_dir().join("cache"))
        .join("temp_files")
}

fn collect_cache_files(dir: &Path, out: &mut Vec<(PathBuf, u64, SystemTime)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_cache_files(&path, out);
        } else if meta.is_file() {
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            out.push((path, meta.len(), mtime));
        }
    }
}

fn prune_empty_dirs(dir: &Path, root: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            prune_empty_dirs(&path, root);
        }
    }
    if dir != root {
        let _ = std::fs::remove_dir(dir);
    }
}

/// Keeps `cache_root` at or under `max_bytes` by deleting the oldest files first (by mtime).
/// Never deletes `keep_path` and gracefully skips any file currently locked by another app.
fn enforce_temp_cache_limit(cache_root: &Path, max_bytes: u64, keep_path: Option<&Path>) {
    let mut files = Vec::new();
    collect_cache_files(cache_root, &mut files);

    let mut total_bytes: u64 = files.iter().map(|(_, size, _)| *size).sum();
    if total_bytes <= max_bytes {
        return;
    }

    // Oldest modified first
    files.sort_by_key(|(_, _, mtime)| *mtime);

    for (path, size, _) in files {
        if total_bytes <= max_bytes {
            break;
        }
        if let Some(keep) = keep_path {
            if path == keep {
                continue;
            }
        }
        if std::fs::remove_file(&path).is_ok() {
            total_bytes = total_bytes.saturating_sub(size);
        }
    }

    prune_empty_dirs(cache_root, cache_root);
}

struct AppState {
    db: Database,
    /// In-memory credentials when keep_session is disabled or active during current run
    session_creds: Mutex<Option<(String, String)>>,
}

#[derive(Debug, Serialize)]
struct SessionState {
    logged_in: bool,
    settings: Option<UserSettings>,
}

#[derive(Debug, Serialize)]
struct PreviewPayload {
    local_path: String,
    file_name: String,
    extension: String,
    mime_type: String,
    size: u64,
    base64_data: Option<String>,
    too_large_for_inline: bool,
}

fn get_active_credentials(state: &AppState) -> Result<(String, String), String> {
    if let Ok(guard) = state.session_creds.lock() {
        if let Some(creds) = guard.as_ref() {
            return Ok(creds.clone());
        }
    }
    state
        .db
        .get_credentials()?
        .ok_or_else(|| "No hay sesión activa. Inicia sesión primero.".to_string())
}

fn resolve_subject_year(state: &AppState, subject: &Subject) -> Result<i32, String> {
    if let Some(y) = subject.custom_year {
        return Ok(y);
    }
    Ok(state
        .db
        .get_user_settings()?
        .map(|s| s.academic_year)
        .unwrap_or(2026))
}

fn notify_if_enabled(app: &AppHandle, state: &AppState, title: &str, body: &str) {
    let enabled = state
        .db
        .get_user_settings()
        .ok()
        .flatten()
        .map(|s| s.notifications)
        .unwrap_or(true);

    if enabled {
        let _ = app.notification().builder().title(title).body(body).show();
    }
}

fn sync_autostart(app: &AppHandle, enabled: bool) {
    let mgr = app.autolaunch();
    if enabled {
        let _ = mgr.enable();
    } else {
        let _ = mgr.disable();
    }
}

#[tauri::command]
fn get_session_state(state: State<'_, AppState>) -> Result<SessionState, String> {
    let settings = state.db.get_user_settings()?;
    let has_mem = state
        .session_creds
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);

    let logged_in = if has_mem {
        true
    } else if let Some(ref s) = settings {
        if s.keep_session {
            if let Ok(Some(creds)) = state.db.get_credentials() {
                if let Ok(mut guard) = state.session_creds.lock() {
                    *guard = Some(creds);
                }
                true
            } else {
                false
            }
        } else {
            false
        }
    } else {
        false
    };

    Ok(SessionState {
        logged_in,
        settings,
    })
}

#[tauri::command]
async fn login(
    app: AppHandle,
    state: State<'_, AppState>,
    username: String,
    password: String,
    academic_year: i32,
    keep_session: bool,
    verify_connection: bool,
) -> Result<UserSettings, String> {
    let user = username.trim().to_string();
    if user.is_empty() || password.is_empty() {
        return Err("Introduce tu usuario y contraseña de MiAulario.".to_string());
    }
    if !(2000..=2100).contains(&academic_year) {
        return Err("El año académico debe tener 4 dígitos (por ejemplo, 2026).".to_string());
    }

    if verify_connection {
        webdav::test_connection(&user, &password, None).await?;
    }

    let settings = state
        .db
        .save_login(&user, &password, academic_year, keep_session)?;

    if let Ok(mut guard) = state.session_creds.lock() {
        *guard = Some((user, password));
    }

    sync_autostart(&app, settings.autostart);
    Ok(settings)
}

#[tauri::command]
fn logout(state: State<'_, AppState>, clear_saved: bool) -> Result<(), String> {
    if let Ok(mut guard) = state.session_creds.lock() {
        *guard = None;
    }
    if clear_saved {
        state.db.clear_session()?;
    }
    Ok(())
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: UserSettings,
    new_password: Option<String>,
) -> Result<UserSettings, String> {
    if !(2000..=2100).contains(&settings.academic_year) {
        return Err("El año académico debe tener 4 dígitos (por ejemplo, 2026).".to_string());
    }

    let updated = state.db.update_settings(&settings)?;

    if let Some(pw) = new_password {
        if !pw.is_empty() {
            state.db.update_password(&pw)?;
            if let Ok(mut guard) = state.session_creds.lock() {
                *guard = Some((updated.username.clone(), pw));
            }
        }
    }

    sync_autostart(&app, updated.autostart);
    Ok(updated)
}

#[tauri::command]
fn pick_download_folder(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().blocking_pick_folder();
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
fn list_languages(state: State<'_, AppState>) -> Result<Vec<Language>, String> {
    state.db.list_languages()
}

#[tauri::command]
fn upsert_language(
    state: State<'_, AppState>,
    code: i32,
    name: String,
) -> Result<Vec<Language>, String> {
    state.db.upsert_language(code, &name)
}

#[tauri::command]
fn delete_language(state: State<'_, AppState>, code: i32) -> Result<Vec<Language>, String> {
    state.db.delete_language(code)
}

#[tauri::command]
fn list_subjects(
    state: State<'_, AppState>,
    only_enrolled: bool,
) -> Result<Vec<Subject>, String> {
    state.db.list_subjects(only_enrolled)
}

#[tauri::command]
fn add_subject(state: State<'_, AppState>, subject: NewSubject) -> Result<Subject, String> {
    state.db.add_subject(&subject)
}

#[tauri::command]
fn set_subject_enrolled(
    state: State<'_, AppState>,
    id: i64,
    enrolled: bool,
) -> Result<(), String> {
    state.db.set_subject_enrolled(id, enrolled)
}

#[tauri::command]
fn delete_subject(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    state.db.delete_subject(id)
}

#[tauri::command]
fn import_subjects_json(
    state: State<'_, AppState>,
    json_payload: String,
) -> Result<usize, String> {
    let items: Vec<NewSubject> =
        serde_json::from_str(&json_payload).map_err(|e| format!("JSON inválido: {e}"))?;
    state.db.bulk_upsert_subjects(&items)
}

#[tauri::command]
fn get_subject_webdav_url(
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
) -> Result<String, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let year = resolve_subject_year(&state, &subject)?;
    Ok(webdav::build_webdav_url(
        year,
        &subject.code,
        subject.language_code,
        &rel_path,
    ))
}

#[tauri::command]
async fn list_webdav_dir(
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
) -> Result<Vec<WebDavItem>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let year = resolve_subject_year(&state, &subject)?;

    webdav::list_directory(
        &user,
        &pass,
        year,
        &subject.code,
        subject.language_code,
        &rel_path,
    )
    .await
}

#[tauri::command]
async fn preview_webdav_file(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
    file_name: String,
) -> Result<PreviewPayload, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let year = resolve_subject_year(&state, &subject)?;

    let bytes = webdav::download_file_bytes(
        &user,
        &pass,
        year,
        &subject.code,
        subject.language_code,
        &rel_path,
    )
    .await?;

    let cache_root = get_temp_cache_root(&app, &state);
    let cache_dir = cache_root.join(webdav::sanitize_filename(&subject.code));

    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| format!("Error creando caché temporal: {e}"))?;

    let safe_name = webdav::sanitize_filename(&file_name);
    let local_path = cache_dir.join(&safe_name);
    tokio::fs::write(&local_path, &bytes)
        .await
        .map_err(|e| format!("Error guardando archivo en caché temporal: {e}"))?;

    enforce_temp_cache_limit(&cache_root, MAX_TEMP_CACHE_BYTES, Some(&local_path));

    let extension = local_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mime_type = mime_guess::from_path(&local_path)
        .first_or_octet_stream()
        .essence_str()
        .to_string();

    let size = bytes.len() as u64;
    let too_large_for_inline = bytes.len() > MAX_INLINE_PREVIEW_BYTES;
    let base64_data = if too_large_for_inline {
        None
    } else {
        Some(B64.encode(&bytes))
    };

    Ok(PreviewPayload {
        local_path: local_path.to_string_lossy().to_string(),
        file_name,
        extension,
        mime_type,
        size,
        base64_data,
        too_large_for_inline,
    })
}

#[tauri::command]
async fn open_webdav_file_external(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
    file_name: String,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let year = resolve_subject_year(&state, &subject)?;

    let bytes = webdav::download_file_bytes(
        &user,
        &pass,
        year,
        &subject.code,
        subject.language_code,
        &rel_path,
    )
    .await?;

    let cache_root = get_temp_cache_root(&app, &state);
    let cache_dir = cache_root.join(webdav::sanitize_filename(&subject.code));

    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| format!("Error creando carpeta temporal: {e}"))?;

    let safe_name = webdav::sanitize_filename(&file_name);
    let local_path = cache_dir.join(&safe_name);
    tokio::fs::write(&local_path, &bytes)
        .await
        .map_err(|e| format!("Error guardando archivo temporal: {e}"))?;

    enforce_temp_cache_limit(&cache_root, MAX_TEMP_CACHE_BYTES, Some(&local_path));

    let path_str = local_path.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|e| format!("No se pudo abrir con la aplicación del sistema: {e}"))?;

    Ok(path_str)
}

#[tauri::command]
fn open_local_file(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(&path, None::<&str>)
        .map_err(|e| format!("No se pudo abrir con la aplicación del sistema: {e}"))
}

#[tauri::command]
async fn download_webdav_file(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
    file_name: String,
    ask_location: bool,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let year = resolve_subject_year(&state, &subject)?;

    let safe_name = webdav::sanitize_filename(&file_name);

    let dest_path: PathBuf = if ask_location {
        let chosen = app
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .blocking_save_file();
        match chosen {
            Some(fp) => fp
                .into_path()
                .map_err(|e| format!("Ruta no válida: {e}"))?,
            None => return Err("Descarga cancelada".to_string()),
        }
    } else {
        let base_dir = state
            .db
            .get_user_settings()?
            .and_then(|s| s.download_dir)
            .filter(|d| !d.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().download_dir().ok())
            .unwrap_or_else(|| state.db.app_data_dir().join("downloads"));
        base_dir
            .join(webdav::sanitize_filename(&subject.name))
            .join(&safe_name)
    };

    webdav::download_file_to_path(
        &user,
        &pass,
        year,
        &subject.code,
        subject.language_code,
        &rel_path,
        &dest_path,
    )
    .await?;

    let dest_str = dest_path.to_string_lossy().to_string();
    notify_if_enabled(
        &app,
        &state,
        "Descarga completada",
        &format!("{file_name} guardado correctamente."),
    );

    Ok(dest_str)
}

#[tauri::command]
async fn download_webdav_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
    folder_name: String,
) -> Result<FolderDownloadSummary, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let year = resolve_subject_year(&state, &subject)?;

    let picked = app.dialog().file().blocking_pick_folder();
    let base_dir: PathBuf = match picked {
        Some(fp) => fp
            .into_path()
            .map_err(|e| format!("Carpeta no válida: {e}"))?,
        None => return Err("Descarga cancelada".to_string()),
    };

    let target_name = if folder_name.trim().is_empty() {
        webdav::sanitize_filename(&subject.name)
    } else {
        webdav::sanitize_filename(&folder_name)
    };
    let dest_dir = base_dir.join(target_name);

    let summary = webdav::download_folder_recursive(
        &user,
        &pass,
        year,
        &subject.code,
        subject.language_code,
        &rel_path,
        &dest_dir,
    )
    .await?;

    notify_if_enabled(
        &app,
        &state,
        "Carpeta descargada",
        &format!(
            "{} archivos descargados en {}",
            summary.files_downloaded, summary.target_path
        ),
    );

    Ok(summary)
}

#[tauri::command]
fn send_test_notification(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let _ = state;
    app.notification()
        .builder()
        .title("Recursos UPNA")
        .body("Las notificaciones del sistema están activas y listas para WebDAV y correo.")
        .show()
        .map_err(|e| format!("Error enviando notificación: {e}"))
}

#[cfg(target_os = "windows")]
fn apply_windows_titlebar_color(window: &tauri::WebviewWindow, is_dark: bool) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut std::ffi::c_void,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_CAPTION_COLOR: u32 = 35;

    if let Ok(hwnd) = window.hwnd() {
        let dark_val: u32 = if is_dark { 1 } else { 0 };
        // COLORREF is 0x00BBGGRR — matches --bg-main (#222228 dark, #ffffff light)
        let caption_color: u32 = if is_dark { 0x00282222 } else { 0x00FFFFFF };
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd.0 as *mut std::ffi::c_void,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_val as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd.0 as *mut std::ffi::c_void,
                DWMWA_CAPTION_COLOR,
                &caption_color as *const u32 as *const std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

fn sync_window_theme(app: &AppHandle, effective_theme: &str) {
    let is_dark = effective_theme != "light";
    if let Some(window) = app.get_webview_window("main") {
        let target = if is_dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        };
        let _ = window.set_theme(Some(target));
        #[cfg(target_os = "windows")]
        apply_windows_titlebar_color(&window, is_dark);
    }
}

#[tauri::command]
fn set_window_theme(app: AppHandle, effective_theme: String) -> Result<(), String> {
    sync_window_theme(&app, &effective_theme);
    Ok(())
}

#[tauri::command]
fn get_database_path(state: State<'_, AppState>) -> String {
    state
        .db
        .app_data_dir()
        .join("recursos_upna.db")
        .to_string_lossy()
        .to_string()
}

fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "Abrir Recursos UPNA", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("Recursos UPNA")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("No se pudo resolver el directorio de datos");

            let db = Database::open(&app_data_dir).expect("Error abriendo SQLite");

            // Sync autostart & initial window titlebar theme
            let saved_theme = db
                .get_user_settings()
                .ok()
                .flatten()
                .map(|s| {
                    sync_autostart(app.handle(), s.autostart);
                    s.theme
                })
                .unwrap_or_else(|| "system".to_string());

            let initial_effective = match saved_theme.as_str() {
                "light" => "light",
                "dark" => "dark",
                _ => {
                    let is_light = app
                        .get_webview_window("main")
                        .and_then(|w| w.theme().ok())
                        .map(|t| matches!(t, tauri::Theme::Light))
                        .unwrap_or(false);
                    if is_light { "light" } else { "dark" }
                }
            };
            sync_window_theme(app.handle(), initial_effective);

            app.manage(AppState {
                db,
                session_creds: Mutex::new(None),
            });

            setup_tray(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let minimize = window
                    .try_state::<AppState>()
                    .and_then(|s| s.db.get_user_settings().ok().flatten())
                    .map(|s| s.minimize_to_tray)
                    .unwrap_or(true);

                if minimize {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_session_state,
            login,
            logout,
            save_settings,
            pick_download_folder,
            list_languages,
            upsert_language,
            delete_language,
            list_subjects,
            add_subject,
            set_subject_enrolled,
            delete_subject,
            import_subjects_json,
            get_subject_webdav_url,
            list_webdav_dir,
            preview_webdav_file,
            open_webdav_file_external,
            open_local_file,
            download_webdav_file,
            download_webdav_folder,
            send_test_notification,
            set_window_theme,
            get_database_path,
        ])
        .run(tauri::generate_context!())
        .expect("Error ejecutando Recursos UPNA");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_temp_cache_evicts_oldest_over_limit() {
        let tmp_root = std::env::temp_dir().join(format!(
            "recursos_upna_cache_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_root);
        let sub = tmp_root.join("240101");
        std::fs::create_dir_all(&sub).unwrap();

        let f1 = sub.join("oldest.docx");
        let f2 = sub.join("middle.xlsx");
        let f3 = sub.join("newest.pptx");

        std::fs::write(&f1, vec![1u8; 400]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        std::fs::write(&f2, vec![2u8; 400]).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        std::fs::write(&f3, vec![3u8; 400]).unwrap();

        // Total is 1200 bytes; cap at 850 bytes -> oldest (f1) must be deleted, f2 & f3 kept
        enforce_temp_cache_limit(&tmp_root, 850, Some(&f3));

        assert!(!f1.exists(), "Oldest file should have been evicted");
        assert!(f2.exists(), "Middle file should remain under limit");
        assert!(f3.exists(), "Newest / kept file should remain");

        let _ = std::fs::remove_dir_all(&tmp_root);
    }
}
