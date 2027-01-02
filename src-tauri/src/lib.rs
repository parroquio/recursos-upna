mod printing;
mod updater;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::Datelike;
use recursos_upna_core::{
    announcements::{self, AnnouncementItem},
    assignments::{self, AssignmentItem},
    db::{self, Database, DocumentState, Language, MailDetail, MailFolder, MailSummary, Subject, SubjectPreference, UserSettings},
    internal_mail::{self, InternalMailFolder, InternalMailMessage},
    mail,
    schedule::{self, HiddenScheduleRule, ScheduleEvent},
    sites,
    webdav::{self, FolderDownloadSummary, FolderUploadSummary, WebDavItem},
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::SystemTime;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use updater::{JustUpdatedInfo, StartupAction, UpdateStatus};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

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
    /// Academic year resolved from roa.es for the current session
    cached_academic_year: Mutex<Option<i32>>,
    /// Live status of the silent GitHub auto-updater
    update_status: Mutex<UpdateStatus>,
    /// Populated once after the app starts on a newly updated version
    just_updated: Mutex<Option<JustUpdatedInfo>>,
    /// Guards against spawning the installer twice on exit
    update_spawned_on_exit: AtomicBool,
    /// Guards against running multiple full IMAP syncs concurrently
    mail_sync_in_progress: AtomicBool,
}

#[derive(Debug, Serialize)]
struct SessionState {
    logged_in: bool,
    settings: Option<UserSettings>,
    system_theme: String,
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

fn academic_year_for_date(year: i32, month: u32) -> i32 {
    if month >= 9 {
        year
    } else {
        year - 1
    }
}

async fn fetch_roa_academic_year() -> Option<i32> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;

    let resp = client.head("http://www.roa.es").send().await.ok()?;
    let date_hdr = resp.headers().get(reqwest::header::DATE)?.to_str().ok()?;
    let dt = chrono::DateTime::parse_from_rfc2822(date_hdr).ok()?;
    let spain = chrono::FixedOffset::east_opt(3600)?;
    let dt_es = dt.with_timezone(&spain);
    Some(academic_year_for_date(dt_es.year(), dt_es.month()))
}

async fn resolve_academic_year(state: &AppState) -> i32 {
    if let Ok(guard) = state.cached_academic_year.lock() {
        if let Some(y) = *guard {
            return y;
        }
    }
    if let Some(y) = fetch_roa_academic_year().await {
        if let Ok(mut guard) = state.cached_academic_year.lock() {
            *guard = Some(y);
        }
        return y;
    }
    let now = chrono::Local::now();
    academic_year_for_date(now.year(), now.month())
}

async fn resolve_subject_year(state: &AppState, subject: &Subject) -> i32 {
    if let Some(y) = subject.custom_year {
        return y;
    }
    resolve_academic_year(state).await
}

async fn resolve_subject_root(state: &AppState, subject: &Subject) -> String {
    if !subject.site_id.trim().is_empty() {
        return subject.site_id.trim().to_string();
    }
    let year = resolve_subject_year(state, subject).await;
    webdav::subject_root_segment(year, &subject.code, subject.language_code)
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(target_os = "windows")]
fn register_windows_aumid(app_data_dir: &Path) {
    #[link(name = "shell32")]
    extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegCreateKeyExW(
            hkey: isize,
            sub_key: *const u16,
            reserved: u32,
            class: *const u16,
            options: u32,
            sam_desired: u32,
            security_attributes: *const std::ffi::c_void,
            phk_result: *mut isize,
            lpdw_disposition: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: u32,
            dw_type: u32,
            lp_data: *const u8,
            cb_data: u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    const HKEY_CURRENT_USER: isize = -2147483647; // 0x80000001
    const KEY_WRITE: u32 = 0x20006;
    const REG_SZ: u32 = 1;
    const AUMID: &str = "com.recursosupna.app";

    // Use a content-hashed filename so Windows Action Center invalidates its IconUri cache
    // whenever the bundled app icon changes. notif-icon.png includes subtle multi-hue corner
    // pixels so Windows 11 does not classify the red+white logo as monochrome and invert it to cyan.
    let icon_bytes = include_bytes!("../icons/notif-icon.png");
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in icon_bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let icon_filename = format!("notif_icon_{hash:016x}.png");
    let icon_path = app_data_dir.join(&icon_filename);
    if !icon_path.exists() {
        let _ = std::fs::write(&icon_path, icon_bytes);
    }
    // Remove stale notification icon files
    if let Ok(entries) = std::fs::read_dir(app_data_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with("notif_icon")
                && name_str.ends_with(".png")
                && name_str != icon_filename
            {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    let _ = NOTIF_ICON_PATH.set(icon_path.clone());

    let aumid_w = to_wide_null(AUMID);
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(aumid_w.as_ptr());

        let subkey = to_wide_null(&format!(r"Software\Classes\AppUserModelId\{AUMID}"));
        let mut hkey: isize = 0;
        let rc = RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            std::ptr::null(),
            0,
            KEY_WRITE,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        );
        if rc == 0 && hkey != 0 {
            let name_k = to_wide_null("DisplayName");
            let name_v = to_wide_null("Recursos UPNA");
            let _ = RegSetValueExW(
                hkey,
                name_k.as_ptr(),
                0,
                REG_SZ,
                name_v.as_ptr() as *const u8,
                (name_v.len() * 2) as u32,
            );

            let icon_k = to_wide_null("IconUri");
            let icon_v = to_wide_null(&icon_path.to_string_lossy());
            let _ = RegSetValueExW(
                hkey,
                icon_k.as_ptr(),
                0,
                REG_SZ,
                icon_v.as_ptr() as *const u8,
                (icon_v.len() * 2) as u32,
            );

            let bg_k = to_wide_null("IconBackgroundColor");
            let bg_v = to_wide_null("0");
            let _ = RegSetValueExW(
                hkey,
                bg_k.as_ptr(),
                0,
                REG_SZ,
                bg_v.as_ptr() as *const u8,
                (bg_v.len() * 2) as u32,
            );

            let _ = RegCloseKey(hkey);
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum NotificationAction {
    OpenApp,
    OpenMailInbox,
    OpenMailMessage { folder: String, uid: u32 },
    OpenAnnouncements,
    OpenAnnouncement { id: String, site_id: String },
    OpenAssignments,
    OpenAssignment { id: String, site_id: String },
    OpenInternalMail {
        subject_id: i64,
        folder_uuid: String,
        message_id: Option<i64>,
    },
    RevealFile { path: String },
    OpenFolder { path: String },
}

#[cfg(target_os = "windows")]
static NOTIF_ICON_PATH: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
static ACTIVE_TOASTS: std::sync::OnceLock<
    Mutex<std::collections::VecDeque<windows::UI::Notifications::ToastNotification>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn bring_main_window_to_front(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn handle_notification_action(app: &AppHandle, action: &NotificationAction) {
    match action {
        NotificationAction::OpenApp => {
            bring_main_window_to_front(app);
        }
        NotificationAction::OpenMailInbox
        | NotificationAction::OpenMailMessage { .. }
        | NotificationAction::OpenAnnouncements
        | NotificationAction::OpenAnnouncement { .. }
        | NotificationAction::OpenAssignments
        | NotificationAction::OpenAssignment { .. }
        | NotificationAction::OpenInternalMail { .. } => {
            bring_main_window_to_front(app);
            let _ = app.emit("notification-action", action);
        }
        NotificationAction::RevealFile { path } => {
            #[cfg(target_os = "windows")]
            {
                let p = Path::new(path);
                if p.exists() {
                    let _ = std::process::Command::new("explorer.exe")
                        .arg(format!("/select,{}", path))
                        .spawn();
                } else if let Some(parent) = p.parent() {
                    let _ = std::process::Command::new("explorer.exe")
                        .arg(parent)
                        .spawn();
                }
            }
            #[cfg(target_os = "macos")]
            {
                let p = Path::new(path);
                if p.exists() {
                    let _ = std::process::Command::new("open")
                        .args(["-R", path])
                        .spawn();
                } else if let Some(parent) = p.parent() {
                    let _ = std::process::Command::new("open").arg(parent).spawn();
                }
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let p = Path::new(path);
                let target = if p.exists() {
                    p.parent().unwrap_or(p)
                } else {
                    p.parent().unwrap_or(Path::new("/"))
                };
                let _ = std::process::Command::new("xdg-open").arg(target).spawn();
            }
        }
        NotificationAction::OpenFolder { path } => {
            #[cfg(target_os = "windows")]
            {
                let _ = std::process::Command::new("explorer.exe")
                    .arg(path)
                    .spawn();
            }
            #[cfg(target_os = "macos")]
            {
                let _ = std::process::Command::new("open").arg(path).spawn();
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let _ = std::process::Command::new("xdg-open").arg(path).spawn();
            }
        }
    }
}

fn show_native_notification(
    app: &AppHandle,
    title: &str,
    body: &str,
    action: NotificationAction,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::core::{IInspectable, HSTRING};
        use windows::Data::Xml::Dom::XmlDocument;
        use windows::Foundation::TypedEventHandler;
        use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

        let logo_tag = NOTIF_ICON_PATH
            .get()
            .filter(|p| p.exists())
            .map(|p| {
                let uri = format!(
                    "file:///{}",
                    p.to_string_lossy().replace('\\', "/")
                );
                format!(
                    r#"<image placement="appLogoOverride" hint-crop="none" src="{}"/>"#,
                    xml_escape(&uri)
                )
            })
            .unwrap_or_default();

        let xml = format!(
            r#"<toast launch="open"><visual><binding template="ToastGeneric">{logo_tag}<text>{}</text><text>{}</text></binding></visual></toast>"#,
            xml_escape(title),
            xml_escape(body),
        );

        let doc = XmlDocument::new().map_err(|e| format!("Error creando XML de notificación: {e}"))?;
        doc.LoadXml(&HSTRING::from(&xml))
            .map_err(|e| format!("Error cargando XML de notificación: {e}"))?;

        let toast = ToastNotification::CreateToastNotification(&doc)
            .map_err(|e| format!("Error creando notificación: {e}"))?;

        let app_handle = app.clone();
        let act = action.clone();
        let _ = toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_sender, _args| {
                handle_notification_action(&app_handle, &act);
                Ok(())
            },
        ));

        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(
            "com.recursosupna.app",
        ))
        .map_err(|e| format!("Error obteniendo notificador de Windows: {e}"))?;

        notifier
            .Show(&toast)
            .map_err(|e| format!("Error enviando notificación: {e}"))?;

        // Keep recent ToastNotification COM objects alive so Activated callbacks fire on click
        let pool = ACTIVE_TOASTS.get_or_init(|| Mutex::new(std::collections::VecDeque::new()));
        if let Ok(mut guard) = pool.lock() {
            guard.push_back(toast);
            while guard.len() > 32 {
                guard.pop_front();
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        {
            static MAC_APP_INIT: std::sync::Once = std::sync::Once::new();
            MAC_APP_INIT.call_once(|| {
                let _ = notify_rust::set_application("com.recursosupna.app");
            });
        }

        let handle = notify_rust::Notification::new()
            .appname("Recursos UPNA")
            .summary(title)
            .body(body)
            .action("default", "Abrir")
            .show()
            .map_err(|e| format!("Error enviando notificación: {e}"))?;

        let app_handle = app.clone();
        std::thread::spawn(move || {
            handle.wait_for_action(|invoked| {
                if invoked != "__closed" {
                    handle_notification_action(&app_handle, &action);
                }
            });
        });

        Ok(())
    }
}

#[derive(Clone, Copy)]
enum NotificationKind {
    Downloads,
    Mail,
    Announcements,
    Assignments,
    DueSoon,
    InternalMail,
}

fn notify_category_if_enabled(
    app: &AppHandle,
    state: &AppState,
    kind: NotificationKind,
    title: &str,
    body: &str,
    action: NotificationAction,
) {
    let enabled = state
        .db
        .get_user_settings()
        .ok()
        .flatten()
        .map(|s| {
            s.notifications
                && match kind {
                    NotificationKind::Downloads => s.notif_downloads,
                    NotificationKind::Mail => s.notif_mail,
                    NotificationKind::Announcements => s.notif_announcements,
                    NotificationKind::Assignments => s.notif_assignments,
                    NotificationKind::DueSoon => s.notif_due_soon,
                    NotificationKind::InternalMail => s.notif_internal_mail,
                }
        })
        .unwrap_or(true);

    if enabled {
        let _ = show_native_notification(app, title, body, action);
    }
}

fn notify_if_enabled(
    app: &AppHandle,
    state: &AppState,
    title: &str,
    body: &str,
    action: NotificationAction,
) {
    notify_category_if_enabled(app, state, NotificationKind::Downloads, title, body, action);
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
fn get_session_state(app: AppHandle, state: State<'_, AppState>) -> Result<SessionState, String> {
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
        system_theme: get_os_app_theme(&app).to_string(),
    })
}

fn get_ui_lang(state: &AppState) -> &'static str {
    let lang = state
        .db
        .get_user_settings()
        .ok()
        .flatten()
        .map(|s| s.ui_language)
        .unwrap_or_else(|| "es".to_string());
    db::normalize_ui_language(&lang)
}

fn tray_labels(lang: &str) -> (&'static str, &'static str) {
    match db::normalize_ui_language(lang) {
        "eu" => ("Ireki Recursos UPNA", "Irten"),
        "en" => ("Open Recursos UPNA", "Quit"),
        _ => ("Abrir Recursos UPNA", "Salir"),
    }
}

fn update_tray_menu(app: &AppHandle, lang: &str) {
    let (show_label, quit_label) = tray_labels(lang);
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let (Ok(show_item), Ok(quit_item)) = (
            MenuItem::with_id(app, "show", show_label, true, None::<&str>),
            MenuItem::with_id(app, "quit", quit_label, true, None::<&str>),
        ) {
            if let Ok(menu) = Menu::with_items(app, &[&show_item, &quit_item]) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    }
}

#[tauri::command]
fn set_app_language(
    app: AppHandle,
    state: State<'_, AppState>,
    lang: String,
) -> Result<(), String> {
    let normalized = db::normalize_ui_language(&lang);
    let _ = state.db.update_ui_language(normalized);
    update_tray_menu(&app, normalized);
    Ok(())
}

#[tauri::command]
async fn login(
    app: AppHandle,
    state: State<'_, AppState>,
    username: String,
    password: String,
    keep_session: bool,
    verify_connection: bool,
    ui_language: Option<String>,
) -> Result<UserSettings, String> {
    let user = username.trim().to_string();
    if user.is_empty() || password.is_empty() {
        let msg = match ui_language.as_deref().map(db::normalize_ui_language).unwrap_or("es") {
            "eu" => "Sartu zure MiAulario erabiltzailea eta pasahitza.",
            "en" => "Enter your MiAulario username and password.",
            _ => "Introduce tu usuario y contraseña de MiAulario.",
        };
        return Err(msg.to_string());
    }

    if verify_connection {
        webdav::test_connection(&user, &password, None).await?;
    }

    let academic_year = resolve_academic_year(&state).await;
    let settings = state.db.save_login(
        &user,
        &password,
        academic_year,
        keep_session,
        ui_language.as_deref(),
    )?;

    if let Ok(mut guard) = state.session_creds.lock() {
        *guard = Some((user, password));
    }

    sync_autostart(&app, settings.autostart);
    update_tray_menu(&app, &settings.ui_language);
    Ok(settings)
}

#[derive(Debug, Serialize)]
struct AuthCheckPayload {
    status: String,
    message: Option<String>,
}

#[tauri::command]
async fn verify_stored_credentials(
    state: State<'_, AppState>,
) -> Result<AuthCheckPayload, String> {
    let (user, pass) = match get_active_credentials(&state) {
        Ok(creds) => creds,
        Err(_) => {
            return Ok(AuthCheckPayload {
                status: "invalid_credentials".to_string(),
                message: None,
            });
        }
    };

    match webdav::check_credentials(&user, &pass).await {
        webdav::AuthCheckResult::Valid => Ok(AuthCheckPayload {
            status: "ok".to_string(),
            message: None,
        }),
        webdav::AuthCheckResult::InvalidCredentials => Ok(AuthCheckPayload {
            status: "invalid_credentials".to_string(),
            message: None,
        }),
        webdav::AuthCheckResult::NetworkError(msg) => Ok(AuthCheckPayload {
            status: "network_error".to_string(),
            message: Some(msg),
        }),
    }
}

#[tauri::command]
async fn update_session_password(
    state: State<'_, AppState>,
    password: String,
) -> Result<(), String> {
    let lang = get_ui_lang(&state);
    if password.is_empty() {
        let msg = match lang {
            "eu" => "Sartu zure pasahitz berria.",
            "en" => "Enter your new password.",
            _ => "Introduce tu nueva contraseña.",
        };
        return Err(msg.to_string());
    }

    let user = state
        .db
        .get_user_settings()?
        .map(|s| s.username)
        .or_else(|| {
            state
                .session_creds
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|(u, _)| u.clone()))
        })
        .ok_or_else(|| "No hay usuario configurado.".to_string())?;

    webdav::test_connection(&user, &password, None).await?;
    state.db.update_password(&password)?;
    if let Ok(mut guard) = state.session_creds.lock() {
        *guard = Some((user, password));
    }
    Ok(())
}

#[tauri::command]
fn logout(state: State<'_, AppState>, clear_saved: bool) -> Result<(), String> {
    if let Ok(mut guard) = state.session_creds.lock() {
        *guard = None;
    }
    announcements::clear_cached_session();
    schedule::clear_cached_session();
    if clear_saved {
        state.db.clear_session()?;
        let _ = state.db.clear_mail_cache();
        let _ = state.db.clear_announcements_cache();
        let _ = state.db.clear_assignments_cache();
        let _ = state.db.clear_internal_mail_cache();
        let _ = state.db.clear_schedule_cache();
    }
    Ok(())
}

#[tauri::command]
async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: UserSettings,
    new_password: Option<String>,
) -> Result<UserSettings, String> {
    settings.academic_year = resolve_academic_year(&state).await;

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
    update_tray_menu(&app, &updated.ui_language);
    Ok(updated)
}

#[tauri::command]
fn pick_download_folder(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().blocking_pick_folder();
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
fn get_print_backend() -> &'static str {
    printing::get_backend_kind()
}

#[tauri::command]
async fn list_system_printers() -> Result<Vec<printing::SystemPrinter>, String> {
    tauri::async_runtime::spawn_blocking(printing::list_system_printers)
        .await
        .map_err(|e| format!("Error listando impresoras: {e}"))?
}

#[tauri::command]
async fn pick_print_output_file(
    app: AppHandle,
    default_name: String,
) -> Result<Option<String>, String> {
    let safe_name = if default_name.to_lowercase().ends_with(".pdf") {
        default_name
    } else {
        format!("{default_name}.pdf")
    };
    let picked = app
        .dialog()
        .file()
        .add_filter("PDF", &["pdf"])
        .set_file_name(&safe_name)
        .blocking_save_file();
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
async fn print_job_start(req: printing::PrintJobStartRequest) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || printing::start_job(req))
        .await
        .map_err(|e| format!("Error iniciando impresión: {e}"))?
}

#[tauri::command]
async fn print_job_add_page(req: printing::PrintPageRequest) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || printing::add_page(req))
        .await
        .map_err(|e| format!("Error enviando página: {e}"))?
}

#[tauri::command]
async fn print_job_finish(job_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || printing::finish_job(&job_id))
        .await
        .map_err(|e| format!("Error finalizando impresión: {e}"))?
}

#[tauri::command]
async fn print_job_cancel(job_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || printing::cancel_job(&job_id))
        .await
        .map_err(|e| format!("Error cancelando impresión: {e}"))?
}

#[tauri::command]
async fn print_pdf_cups(req: printing::PrintCupsRequest) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || printing::print_cups(req))
        .await
        .map_err(|e| format!("Error al imprimir: {e}"))?
}

#[tauri::command]
fn list_languages(state: State<'_, AppState>) -> Result<Vec<Language>, String> {
    state.db.list_languages()
}

#[tauri::command]
fn list_subjects(
    state: State<'_, AppState>,
    only_enrolled: bool,
) -> Result<Vec<Subject>, String> {
    state.db.list_subjects(only_enrolled)
}

#[tauri::command]
async fn sync_subjects(state: State<'_, AppState>) -> Result<Vec<Subject>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let fetched = sites::fetch_my_course_sites(&user, &pass).await?;
    state.db.sync_sakai_sites(&fetched)
}

#[tauri::command]
fn update_subject_preferences(
    state: State<'_, AppState>,
    prefs: Vec<SubjectPreference>,
) -> Result<Vec<Subject>, String> {
    state.db.update_subject_preferences(&prefs)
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
async fn get_subject_webdav_url(
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
) -> Result<String, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let root = resolve_subject_root(&state, &subject).await;
    Ok(webdav::build_webdav_url_for_root(&root, &rel_path))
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
    let root = resolve_subject_root(&state, &subject).await;

    webdav::list_directory_for_root(&user, &pass, &root, &rel_path).await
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
    let root = resolve_subject_root(&state, &subject).await;

    let bytes = webdav::download_file_bytes_for_root(&user, &pass, &root, &rel_path).await?;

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

fn pdf_find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn pdf_rfind_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).rposition(|w| w == needle)
}

fn pdf_extract_uint_after(dict: &[u8], key: &[u8]) -> Option<u32> {
    let mut i = 0;
    while i + key.len() < dict.len() {
        if &dict[i..i + key.len()] == key {
            let after = i + key.len();
            if dict[after].is_ascii_whitespace() {
                let mut j = after;
                while j < dict.len() && dict[j].is_ascii_whitespace() {
                    j += 1;
                }
                let start = j;
                while j < dict.len() && dict[j].is_ascii_digit() {
                    j += 1;
                }
                if j > start {
                    if let Ok(s) = std::str::from_utf8(&dict[start..j]) {
                        if let Ok(val) = s.parse::<u32>() {
                            if val > 0 {
                                return Some(val);
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn pdf_contains_type(dict: &[u8], target: &[u8]) -> bool {
    let needle = b"/Type";
    let mut i = 0;
    while i + needle.len() < dict.len() {
        if &dict[i..i + needle.len()] == needle {
            let mut j = i + needle.len();
            while j < dict.len() && dict[j].is_ascii_whitespace() {
                j += 1;
            }
            if j + target.len() <= dict.len() && &dict[j..j + target.len()] == target {
                let after = j + target.len();
                if after >= dict.len()
                    || !(dict[after].is_ascii_alphanumeric() || dict[after] == b'_')
                {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn pdf_iter_dicts(bytes: &[u8]) -> Vec<&[u8]> {
    let mut dicts = Vec::new();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'<' && bytes[i + 1] == b'<' {
            let start = i;
            let mut depth = 1usize;
            i += 2;
            while i + 1 < bytes.len() && depth > 0 {
                if bytes[i] == b'<' && bytes[i + 1] == b'<' {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'>' && bytes[i + 1] == b'>' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
                if i - start > 8192 {
                    break;
                }
            }
            if depth == 0 {
                dicts.push(&bytes[start..i]);
            }
        } else {
            i += 1;
        }
    }
    dicts
}

fn pdf_find_pages_count_in_bytes(bytes: &[u8]) -> Option<u32> {
    // 1. Check linearization dictionary near start of file
    let head = &bytes[..bytes.len().min(4096)];
    for dict in pdf_iter_dicts(head) {
        if pdf_find_bytes(dict, b"/Linearized").is_some() {
            if let Some(n) = pdf_extract_uint_after(dict, b"/N") {
                return Some(n);
            }
        }
    }

    // 2. Look for /Type /Pages dictionaries
    let mut last_root_count: Option<u32> = None;
    let mut max_count: Option<u32> = None;
    for dict in pdf_iter_dicts(bytes) {
        if !pdf_contains_type(dict, b"/Pages") {
            continue;
        }
        if let Some(count) = pdf_extract_uint_after(dict, b"/Count") {
            if pdf_find_bytes(dict, b"/Parent").is_none() {
                last_root_count = Some(count);
            }
            max_count = Some(max_count.map_or(count, |m| m.max(count)));
        }
    }
    last_root_count.or(max_count)
}

fn parse_pdf_page_count(bytes: &[u8], allow_fallback_page_scan: bool) -> Option<u32> {
    use std::io::Read;

    if let Some(count) = pdf_find_pages_count_in_bytes(bytes) {
        return Some(count);
    }

    // Check compressed object streams (/Type /ObjStm with /FlateDecode)
    let mut decompressed_chunks: Vec<Vec<u8>> = Vec::new();
    let mut search_from = 0usize;
    let mut streams_checked = 0usize;
    while search_from < bytes.len() && streams_checked < 40 {
        let Some(rel_pos) = pdf_find_bytes(&bytes[search_from..], b"/ObjStm") else {
            break;
        };
        let pos = search_from + rel_pos;
        search_from = pos + 7;

        let dict_start = pdf_rfind_bytes(&bytes[..pos], b"<<").unwrap_or(pos.saturating_sub(256));
        let stream_window_end = bytes.len().min(pos + 512);
        let Some(stream_rel) = pdf_find_bytes(&bytes[pos..stream_window_end], b"stream") else {
            continue;
        };
        let header = &bytes[dict_start..pos + stream_rel];
        if pdf_find_bytes(header, b"/FlateDecode").is_none() {
            continue;
        }
        let mut data_start = pos + stream_rel + 6;
        if bytes.get(data_start) == Some(&b'\r') {
            data_start += 1;
        }
        if bytes.get(data_start) == Some(&b'\n') {
            data_start += 1;
        }
        if data_start >= bytes.len() {
            continue;
        }
        let Some(end_rel) = pdf_find_bytes(&bytes[data_start..], b"endstream") else {
            continue;
        };
        let compressed = &bytes[data_start..data_start + end_rel];
        streams_checked += 1;

        let mut decoder = flate2::read::ZlibDecoder::new(compressed);
        let mut out = Vec::new();
        if decoder.read_to_end(&mut out).is_ok() && !out.is_empty() {
            if let Some(count) = pdf_find_pages_count_in_bytes(&out) {
                return Some(count);
            }
            if allow_fallback_page_scan {
                decompressed_chunks.push(out);
            }
        }
    }

    if allow_fallback_page_scan {
        let mut page_count = 0u32;
        for src in std::iter::once(bytes).chain(decompressed_chunks.iter().map(|v| v.as_slice())) {
            for dict in pdf_iter_dicts(src) {
                if pdf_contains_type(dict, b"/Page") {
                    page_count = page_count.saturating_add(1);
                }
            }
        }
        if page_count > 0 {
            return Some(page_count);
        }
    }

    None
}

#[tauri::command]
fn get_document_state(state: State<'_, AppState>) -> Result<DocumentState, String> {
    state.db.get_document_state()
}

#[tauri::command]
fn set_subject_last_opened(
    state: State<'_, AppState>,
    subject_key: String,
    rel_path: String,
    file_name: String,
    opened_at_ms: i64,
) -> Result<(), String> {
    state
        .db
        .set_subject_last_opened(&subject_key, &rel_path, &file_name, opened_at_ms)
}

#[tauri::command]
fn set_pdf_reading_position(
    state: State<'_, AppState>,
    doc_key: String,
    page: i32,
    total_pages: i32,
    progress_pct: Option<i32>,
    updated_at_ms: i64,
) -> Result<(), String> {
    state.db.set_pdf_reading_position(
        &doc_key,
        page,
        total_pages,
        progress_pct,
        updated_at_ms,
    )
}

#[tauri::command]
fn delete_pdf_reading_position(
    state: State<'_, AppState>,
    doc_key: String,
) -> Result<(), String> {
    state.db.delete_pdf_reading_position(&doc_key)
}

#[tauri::command]
fn get_pdf_annotations(
    state: State<'_, AppState>,
    doc_key: String,
) -> Result<Option<String>, String> {
    state.db.get_pdf_annotations(&doc_key)
}

#[tauri::command]
fn set_pdf_annotations(
    state: State<'_, AppState>,
    doc_key: String,
    data_json: String,
    updated_at_ms: i64,
) -> Result<(), String> {
    state
        .db
        .set_pdf_annotations(&doc_key, &data_json, updated_at_ms)
}

#[tauri::command]
fn list_system_fonts() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        use std::collections::BTreeSet;
        use windows::Win32::Foundation::LPARAM;
        use windows::Win32::Graphics::Gdi::{
            EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW, TEXTMETRICW,
        };

        unsafe extern "system" fn enum_font_proc(
            lpelfe: *const LOGFONTW,
            _lpntme: *const TEXTMETRICW,
            _font_type: u32,
            lparam: LPARAM,
        ) -> i32 {
            if !lpelfe.is_null() && lparam.0 != 0 {
                let lf = &*lpelfe;
                let end = lf
                    .lfFaceName
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(lf.lfFaceName.len());
                let name = String::from_utf16_lossy(&lf.lfFaceName[..end]);
                let trimmed = name.trim();
                if !trimmed.is_empty() && !trimmed.starts_with('@') {
                    let set = &mut *(lparam.0 as *mut BTreeSet<String>);
                    set.insert(trimmed.to_string());
                }
            }
            1
        }

        let mut fonts = BTreeSet::<String>::new();
        unsafe {
            let hdc = GetDC(None);
            if !hdc.is_invalid() {
                let mut lf = LOGFONTW::default();
                lf.lfCharSet = DEFAULT_CHARSET;
                EnumFontFamiliesExW(
                    hdc,
                    &lf,
                    Some(enum_font_proc),
                    LPARAM(&mut fonts as *mut BTreeSet<String> as isize),
                    0,
                );
                let _ = ReleaseDC(None, hdc);
            }
        }
        if !fonts.is_empty() {
            return Ok(fonts.into_iter().collect());
        }
    }

    Ok(vec![
        "Arial".into(),
        "Calibri".into(),
        "Cambria".into(),
        "Comic Sans MS".into(),
        "Consolas".into(),
        "Courier New".into(),
        "Georgia".into(),
        "Segoe UI".into(),
        "Segoe UI Variable".into(),
        "Tahoma".into(),
        "Times New Roman".into(),
        "Trebuchet MS".into(),
        "Verdana".into(),
    ])
}

#[tauri::command]
async fn get_webdav_pdf_page_count(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: i64,
    rel_path: String,
    file_name: String,
    file_size: Option<u64>,
) -> Result<Option<u32>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;

    // 1. Check temp preview cache first (instant, zero network)
    let cache_root = get_temp_cache_root(&app, &state);
    let cache_path = cache_root
        .join(webdav::sanitize_filename(&subject.code))
        .join(webdav::sanitize_filename(&file_name));
    if let Ok(cached_bytes) = tokio::fs::read(&cache_path).await {
        if let Some(count) = parse_pdf_page_count(&cached_bytes, true) {
            return Ok(Some(count));
        }
    }

    let root = resolve_subject_root(&state, &subject).await;

    // 2. Fetch first 64 KB (linearized PDFs and small PDFs)
    let (head_bytes, is_partial) =
        webdav::download_file_range_for_root(&user, &pass, &root, &rel_path, "bytes=0-65535").await?;
    if let Some(count) = parse_pdf_page_count(&head_bytes, !is_partial) {
        return Ok(Some(count));
    }
    if !is_partial {
        return Ok(None);
    }

    // 3. Fetch last 131 KB (standard PDFs store root /Pages and xref near EOF)
    if let Ok((tail_bytes, _)) =
        webdav::download_file_range_for_root(&user, &pass, &root, &rel_path, "bytes=-131072").await
    {
        if let Some(count) = parse_pdf_page_count(&tail_bytes, false) {
            return Ok(Some(count));
        }
    }

    // 4. Fallback: full download for reasonably sized PDFs (<= 12 MB) when page tree is in middle
    let known_size = file_size.unwrap_or(0);
    if known_size == 0 || known_size <= 12 * 1024 * 1024 {
        if let Ok(full_bytes) =
            webdav::download_file_bytes_for_root(&user, &pass, &root, &rel_path).await
        {
            return Ok(parse_pdf_page_count(&full_bytes, true));
        }
    }

    Ok(None)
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
    let root = resolve_subject_root(&state, &subject).await;

    let bytes = webdav::download_file_bytes_for_root(&user, &pass, &root, &rel_path).await?;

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

static NEXT_DOWNLOAD_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn next_download_id() -> String {
    let n = NEXT_DOWNLOAD_ID.fetch_add(1, Ordering::Relaxed);
    format!("dl-{n}")
}

#[derive(Clone, Serialize)]
struct DownloadProgressEvent {
    id: String,
    name: String,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    files_done: Option<usize>,
    total_files: Option<usize>,
    status: String, // "starting" | "downloading" | "completed" | "error"
    error: Option<String>,
}

fn emit_download_progress(app: &AppHandle, ev: DownloadProgressEvent) {
    let _ = app.emit("download-progress", ev);
}

async fn run_tracked_file_download(
    app: &AppHandle,
    user: &str,
    pass: &str,
    root: &str,
    rel_path: &str,
    dest_path: &Path,
    display_name: &str,
) -> Result<u64, String> {
    let dl_id = next_download_id();
    emit_download_progress(
        app,
        DownloadProgressEvent {
            id: dl_id.clone(),
            name: display_name.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            files_done: None,
            total_files: None,
            status: "starting".to_string(),
            error: None,
        },
    );
    let app_prog = app.clone();
    let id_prog = dl_id.clone();
    let name_prog = display_name.to_string();
    let res = webdav::download_file_to_path_for_root_with_progress(
        user,
        pass,
        root,
        rel_path,
        dest_path,
        move |done, total| {
            emit_download_progress(
                &app_prog,
                DownloadProgressEvent {
                    id: id_prog.clone(),
                    name: name_prog.clone(),
                    downloaded_bytes: done,
                    total_bytes: total,
                    files_done: None,
                    total_files: None,
                    status: "downloading".to_string(),
                    error: None,
                },
            );
        },
    )
    .await;

    match res {
        Ok(written) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: written,
                    total_bytes: Some(written),
                    files_done: Some(1),
                    total_files: Some(1),
                    status: "completed".to_string(),
                    error: None,
                },
            );
            Ok(written)
        }
        Err(e) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some(e.clone()),
                },
            );
            Err(e)
        }
    }
}

async fn run_tracked_folder_download(
    app: &AppHandle,
    user: &str,
    pass: &str,
    root: &str,
    rel_path: &str,
    dest_dir: &Path,
    display_name: &str,
) -> Result<FolderDownloadSummary, String> {
    let dl_id = next_download_id();
    emit_download_progress(
        app,
        DownloadProgressEvent {
            id: dl_id.clone(),
            name: display_name.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            files_done: Some(0),
            total_files: None,
            status: "starting".to_string(),
            error: None,
        },
    );

    let plan = match webdav::plan_folder_download_for_root(user, pass, root, rel_path, dest_dir).await {
        Ok(p) => p,
        Err(e) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some(e.clone()),
                },
            );
            return Err(e);
        }
    };

    let app_prog = app.clone();
    let id_prog = dl_id.clone();
    let folder_label = display_name.to_string();
    let res = webdav::execute_planned_download_for_root(
        user,
        pass,
        root,
        &plan,
        dest_dir.to_string_lossy().to_string(),
        move |done, total, f_done, f_total, current_file| {
            let label = if current_file.is_empty() {
                folder_label.clone()
            } else {
                format!("{folder_label} · {current_file}")
            };
            emit_download_progress(
                &app_prog,
                DownloadProgressEvent {
                    id: id_prog.clone(),
                    name: label,
                    downloaded_bytes: done,
                    total_bytes: total,
                    files_done: Some(f_done),
                    total_files: Some(f_total),
                    status: "downloading".to_string(),
                    error: None,
                },
            );
        },
    )
    .await;

    match res {
        Ok(summary) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: plan.total_bytes.max(1),
                    total_bytes: Some(plan.total_bytes.max(1)),
                    files_done: Some(summary.files_downloaded),
                    total_files: Some(summary.files_downloaded),
                    status: "completed".to_string(),
                    error: None,
                },
            );
            Ok(summary)
        }
        Err(e) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some(e.clone()),
                },
            );
            Err(e)
        }
    }
}

async fn run_tracked_batch_download(
    app: &AppHandle,
    user: &str,
    pass: &str,
    root: &str,
    items: &[BatchWebDavItem],
    base_dir: &Path,
    display_name: &str,
) -> Result<FolderDownloadSummary, String> {
    let dl_id = next_download_id();
    emit_download_progress(
        app,
        DownloadProgressEvent {
            id: dl_id.clone(),
            name: display_name.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            files_done: Some(0),
            total_files: None,
            status: "starting".to_string(),
            error: None,
        },
    );

    let mut plan = webdav::PlannedWebDavPlan::default();
    for item in items {
        let safe_name = webdav::sanitize_filename(&item.name);
        let target = base_dir.join(&safe_name);
        if item.is_dir {
            match webdav::plan_folder_download_for_root(user, pass, root, &item.rel_path, &target).await {
                Ok(sub) => {
                    plan.dirs.extend(sub.dirs);
                    plan.files.extend(sub.files);
                    plan.total_bytes += sub.total_bytes;
                }
                Err(e) => {
                    emit_download_progress(
                        app,
                        DownloadProgressEvent {
                            id: dl_id,
                            name: display_name.to_string(),
                            downloaded_bytes: 0,
                            total_bytes: None,
                            files_done: None,
                            total_files: None,
                            status: "error".to_string(),
                            error: Some(e.clone()),
                        },
                    );
                    return Err(e);
                }
            }
        } else {
            plan.files.push(webdav::PlannedWebDavFile {
                rel_path: item.rel_path.clone(),
                name: item.name.clone(),
                dest_path: target,
                size: 0,
            });
        }
    }

    let app_prog = app.clone();
    let id_prog = dl_id.clone();
    let batch_label = display_name.to_string();
    let res = webdav::execute_planned_download_for_root(
        user,
        pass,
        root,
        &plan,
        base_dir.to_string_lossy().to_string(),
        move |done, total, f_done, f_total, current_file| {
            let label = if current_file.is_empty() {
                batch_label.clone()
            } else {
                current_file.to_string()
            };
            emit_download_progress(
                &app_prog,
                DownloadProgressEvent {
                    id: id_prog.clone(),
                    name: label,
                    downloaded_bytes: done,
                    total_bytes: total,
                    files_done: Some(f_done),
                    total_files: Some(f_total),
                    status: "downloading".to_string(),
                    error: None,
                },
            );
        },
    )
    .await;

    match res {
        Ok(summary) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: plan.total_bytes.max(1),
                    total_bytes: Some(plan.total_bytes.max(1)),
                    files_done: Some(summary.files_downloaded),
                    total_files: Some(summary.files_downloaded),
                    status: "completed".to_string(),
                    error: None,
                },
            );
            Ok(summary)
        }
        Err(e) => {
            emit_download_progress(
                app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: display_name.to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some(e.clone()),
                },
            );
            Err(e)
        }
    }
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
    let root = resolve_subject_root(&state, &subject).await;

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
        base_dir.join(&safe_name)
    };

    run_tracked_file_download(&app, &user, &pass, &root, &rel_path, &dest_path, &file_name).await?;

    let dest_str = dest_path.to_string_lossy().to_string();
    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Deskarga osatuta",
            format!("{file_name} behar bezala gordeta."),
        ),
        "en" => (
            "Download completed",
            format!("{file_name} saved successfully."),
        ),
        _ => (
            "Descarga completada",
            format!("{file_name} guardado correctamente."),
        ),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::RevealFile {
            path: dest_str.clone(),
        },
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
    ask_location: Option<bool>,
) -> Result<FolderDownloadSummary, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let root = resolve_subject_root(&state, &subject).await;

    let base_dir: PathBuf = if ask_location.unwrap_or(false) {
        let picked = app.dialog().file().blocking_pick_folder();
        match picked {
            Some(fp) => fp
                .into_path()
                .map_err(|e| format!("Carpeta no válida: {e}"))?,
            None => return Err("Descarga cancelada".to_string()),
        }
    } else {
        state
            .db
            .get_user_settings()?
            .and_then(|s| s.download_dir)
            .filter(|d| !d.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().download_dir().ok())
            .unwrap_or_else(|| state.db.app_data_dir().join("downloads"))
    };

    let target_name = if folder_name.trim().is_empty() {
        webdav::sanitize_filename(&subject.name)
    } else {
        webdav::sanitize_filename(&folder_name)
    };
    let dest_dir = base_dir.join(&target_name);

    let summary = run_tracked_folder_download(
        &app,
        &user,
        &pass,
        &root,
        &rel_path,
        &dest_dir,
        &target_name,
    )
    .await?;

    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Karpeta deskargatuta",
            format!(
                "{} fitxategi deskargatuta hemen: {}",
                summary.files_downloaded, summary.target_path
            ),
        ),
        "en" => (
            "Folder downloaded",
            format!(
                "{} files downloaded to {}",
                summary.files_downloaded, summary.target_path
            ),
        ),
        _ => (
            "Carpeta descargada",
            format!(
                "{} archivos descargados en {}",
                summary.files_downloaded, summary.target_path
            ),
        ),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::OpenFolder {
            path: summary.target_path.clone(),
        },
    );

    Ok(summary)
}

#[tauri::command]
async fn misitio_list_dir(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<Vec<WebDavItem>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    webdav::list_directory_for_root(&user, &pass, &root, &rel_path).await
}

#[tauri::command]
async fn misitio_preview_file(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
    file_name: String,
) -> Result<PreviewPayload, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let bytes = webdav::download_file_bytes_for_root(&user, &pass, &root, &rel_path).await?;

    let cache_root = get_temp_cache_root(&app, &state);
    let cache_dir = cache_root.join("_misitio");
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
async fn misitio_open_file_external(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
    file_name: String,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let bytes = webdav::download_file_bytes_for_root(&user, &pass, &root, &rel_path).await?;

    let cache_root = get_temp_cache_root(&app, &state);
    let cache_dir = cache_root.join("_misitio");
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
async fn misitio_download_file(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
    file_name: String,
    ask_location: bool,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let safe_name = webdav::sanitize_filename(&file_name);

    let dest_path: PathBuf = if ask_location {
        let chosen = app
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .blocking_save_file();
        match chosen {
            Some(fp) => fp.into_path().map_err(|e| format!("Ruta no válida: {e}"))?,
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
        base_dir.join(&safe_name)
    };

    run_tracked_file_download(&app, &user, &pass, &root, &rel_path, &dest_path, &file_name).await?;

    let dest_str = dest_path.to_string_lossy().to_string();
    let (title, body) = match get_ui_lang(&state) {
        "eu" => ("Deskarga osatuta", format!("{file_name} behar bezala gordeta.")),
        "en" => ("Download completed", format!("{file_name} saved successfully.")),
        _ => ("Descarga completada", format!("{file_name} guardado correctamente.")),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::RevealFile {
            path: dest_str.clone(),
        },
    );
    Ok(dest_str)
}

#[tauri::command]
async fn misitio_download_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
    folder_name: String,
    ask_location: Option<bool>,
) -> Result<FolderDownloadSummary, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);

    let base_dir: PathBuf = if ask_location.unwrap_or(false) {
        let picked = app.dialog().file().blocking_pick_folder();
        match picked {
            Some(fp) => fp.into_path().map_err(|e| format!("Carpeta no válida: {e}"))?,
            None => return Err("Descarga cancelada".to_string()),
        }
    } else {
        state
            .db
            .get_user_settings()?
            .and_then(|s| s.download_dir)
            .filter(|d| !d.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().download_dir().ok())
            .unwrap_or_else(|| state.db.app_data_dir().join("downloads"))
    };

    let target_name = if folder_name.trim().is_empty() {
        "MiSitio".to_string()
    } else {
        webdav::sanitize_filename(&folder_name)
    };
    let dest_dir = base_dir.join(&target_name);
    let summary = run_tracked_folder_download(
        &app,
        &user,
        &pass,
        &root,
        &rel_path,
        &dest_dir,
        &target_name,
    )
    .await?;

    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Karpeta deskargatuta",
            format!("{} fitxategi deskargatuta hemen: {}", summary.files_downloaded, summary.target_path),
        ),
        "en" => (
            "Folder downloaded",
            format!("{} files downloaded to {}", summary.files_downloaded, summary.target_path),
        ),
        _ => (
            "Carpeta descargada",
            format!("{} archivos descargados en {}", summary.files_downloaded, summary.target_path),
        ),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::OpenFolder {
            path: summary.target_path.clone(),
        },
    );
    Ok(summary)
}

#[tauri::command]
async fn misitio_upload_files(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<usize, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let picked = app.dialog().file().blocking_pick_files();
    let Some(files) = picked else {
        return Ok(0);
    };
    let mut uploaded = 0usize;
    for fp in files {
        let local_path = fp.into_path().map_err(|e| format!("Ruta no válida: {e}"))?;
        webdav::upload_local_file_for_root(&user, &pass, &root, &rel_path, &local_path).await?;
        uploaded += 1;
    }
    Ok(uploaded)
}

#[tauri::command]
async fn misitio_upload_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<FolderUploadSummary, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let picked = app.dialog().file().blocking_pick_folder();
    let Some(fp) = picked else {
        return Ok(FolderUploadSummary {
            files_uploaded: 0,
            folders_created: 0,
        });
    };
    let local_dir = fp.into_path().map_err(|e| format!("Carpeta no válida: {e}"))?;
    webdav::upload_local_folder_recursive_for_root(&user, &pass, &root, &rel_path, &local_dir).await
}

#[tauri::command]
async fn misitio_create_folder(
    state: State<'_, AppState>,
    parent_rel_path: String,
    folder_name: String,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let clean_name = folder_name.trim().trim_matches('/');
    if clean_name.is_empty() {
        return Err("El nombre de la carpeta no puede estar vacío.".to_string());
    }
    let clean_parent = parent_rel_path.trim_matches('/');
    let target = if clean_parent.is_empty() {
        clean_name.to_string()
    } else {
        format!("{clean_parent}/{clean_name}")
    };
    webdav::create_folder_for_root(&user, &pass, &root, &target, false).await
}

#[tauri::command]
async fn misitio_delete_item(
    state: State<'_, AppState>,
    rel_path: String,
    is_dir: bool,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    webdav::delete_item_for_root(&user, &pass, &root, &rel_path, is_dir).await
}

#[tauri::command]
async fn misitio_rename_item(
    state: State<'_, AppState>,
    old_rel_path: String,
    new_rel_path: String,
    is_dir: bool,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    webdav::rename_item_for_root(&user, &pass, &root, &old_rel_path, &new_rel_path, is_dir).await
}

#[derive(Debug, serde::Deserialize)]
struct BatchWebDavItem {
    rel_path: String,
    name: String,
    is_dir: bool,
}

#[tauri::command]
async fn download_webdav_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    subject_id: i64,
    items: Vec<BatchWebDavItem>,
    ask_location: Option<bool>,
) -> Result<FolderDownloadSummary, String> {
    if items.is_empty() {
        return Err("No hay elementos seleccionados.".to_string());
    }
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let root = resolve_subject_root(&state, &subject).await;

    let base_dir: PathBuf = if ask_location.unwrap_or(false) {
        let picked = app.dialog().file().blocking_pick_folder();
        match picked {
            Some(fp) => fp.into_path().map_err(|e| format!("Carpeta no válida: {e}"))?,
            None => return Err("Descarga cancelada".to_string()),
        }
    } else {
        state
            .db
            .get_user_settings()?
            .and_then(|s| s.download_dir)
            .filter(|d| !d.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().download_dir().ok())
            .unwrap_or_else(|| state.db.app_data_dir().join("downloads"))
    };

    let summary = run_tracked_batch_download(
        &app,
        &user,
        &pass,
        &root,
        &items,
        &base_dir,
        &subject.name,
    )
    .await?;
    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Deskarga osatuta",
            format!("{} fitxategi deskargatuta hemen: {}", summary.files_downloaded, summary.target_path),
        ),
        "en" => (
            "Download completed",
            format!("{} files downloaded to {}", summary.files_downloaded, summary.target_path),
        ),
        _ => (
            "Descarga completada",
            format!("{} archivos descargados en {}", summary.files_downloaded, summary.target_path),
        ),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::OpenFolder {
            path: summary.target_path.clone(),
        },
    );
    Ok(summary)
}

#[tauri::command]
async fn misitio_download_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<BatchWebDavItem>,
    ask_location: Option<bool>,
) -> Result<FolderDownloadSummary, String> {
    if items.is_empty() {
        return Err("No hay elementos seleccionados.".to_string());
    }
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);

    let base_dir: PathBuf = if ask_location.unwrap_or(false) {
        let picked = app.dialog().file().blocking_pick_folder();
        match picked {
            Some(fp) => fp.into_path().map_err(|e| format!("Carpeta no válida: {e}"))?,
            None => return Err("Descarga cancelada".to_string()),
        }
    } else {
        state
            .db
            .get_user_settings()?
            .and_then(|s| s.download_dir)
            .filter(|d| !d.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().download_dir().ok())
            .unwrap_or_else(|| state.db.app_data_dir().join("downloads"))
    };

    let summary = run_tracked_batch_download(
        &app,
        &user,
        &pass,
        &root,
        &items,
        &base_dir,
        "MiSitio",
    )
    .await?;
    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Deskarga osatuta",
            format!("{} fitxategi deskargatuta hemen: {}", summary.files_downloaded, summary.target_path),
        ),
        "en" => (
            "Download completed",
            format!("{} files downloaded to {}", summary.files_downloaded, summary.target_path),
        ),
        _ => (
            "Descarga completada",
            format!("{} archivos descargados en {}", summary.files_downloaded, summary.target_path),
        ),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::OpenFolder {
            path: summary.target_path.clone(),
        },
    );
    Ok(summary)
}

#[tauri::command]
async fn misitio_delete_batch(
    state: State<'_, AppState>,
    items: Vec<BatchWebDavItem>,
) -> Result<usize, String> {
    if items.is_empty() {
        return Ok(0);
    }
    let (user, pass) = get_active_credentials(&state)?;
    let root = webdav::misitio_root_segment(&user);
    let mut deleted = 0usize;
    for item in &items {
        webdav::delete_item_for_root(&user, &pass, &root, &item.rel_path, item.is_dir).await?;
        deleted += 1;
    }
    Ok(deleted)
}

#[tauri::command]
fn send_test_notification(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let body = match get_ui_lang(&state) {
        "eu" => "Sistemaren jakinarazpenak aktibatuta daude.",
        "en" => "System notifications are enabled.",
        _ => "Las notificaciones del sistema están activas.",
    };
    show_native_notification(&app, "Recursos UPNA", body, NotificationAction::OpenApp)
}

#[cfg(target_os = "windows")]
fn apply_windows_titlebar_color(window: &tauri::Window, is_dark: bool) {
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
    if let Some(window) = app.get_window("main") {
        let target = if is_dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        };
        let _ = window.set_theme(Some(target));
        #[cfg(target_os = "windows")]
        apply_windows_titlebar_color(&window, is_dark);

        let win_bytes: &[u8] = if is_dark {
            include_bytes!("../icons/icon-dark.png")
        } else {
            include_bytes!("../icons/icon-light.png")
        };
        if let Ok(icon) = Image::from_bytes(win_bytes) {
            let _ = window.set_icon(icon);
        }
    }

    if let Some(tray) = app.tray_by_id("main-tray") {
        let tray_bytes: &[u8] = if is_dark {
            include_bytes!("../icons/32x32-dark.png")
        } else {
            include_bytes!("../icons/32x32-light.png")
        };
        if let Ok(icon) = Image::from_bytes(tray_bytes) {
            let _ = tray.set_icon(Some(icon));
        }
    }
}

#[cfg(target_os = "windows")]
fn read_windows_apps_use_light_theme() -> Option<bool> {
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            hkey: isize,
            sub_key: *const u16,
            value: *const u16,
            flags: u32,
            pdw_type: *mut u32,
            pv_data: *mut u8,
            pcb_data: *mut u32,
        ) -> i32;
    }

    const HKEY_CURRENT_USER: isize = -2147483647;
    const RRF_RT_REG_DWORD: u32 = 0x0000_0010;

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let val_name = to_wide_null("AppsUseLightTheme");
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;

    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            val_name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            &mut data as *mut u32 as *mut u8,
            &mut size,
        )
    };
    if rc == 0 {
        Some(data != 0)
    } else {
        None
    }
}

fn get_os_app_theme(app: &AppHandle) -> &'static str {
    #[cfg(target_os = "windows")]
    {
        if let Some(is_light) = read_windows_apps_use_light_theme() {
            return if is_light { "light" } else { "dark" };
        }
    }
    let is_light = app
        .get_window("main")
        .and_then(|w| w.theme().ok())
        .map(|t| matches!(t, tauri::Theme::Light))
        .unwrap_or(false);
    if is_light { "light" } else { "dark" }
}

#[tauri::command]
fn get_system_theme(app: AppHandle) -> String {
    get_os_app_theme(&app).to_string()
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

#[derive(Debug, Serialize)]
struct MailAccountInfo {
    sender_name: Option<String>,
    sender_email: String,
    sender_display: String,
    imap_host: String,
    imap_port: u16,
    smtp_host: String,
    smtp_port: u16,
}

#[derive(Debug, Serialize)]
struct MailSyncResult {
    messages: Vec<MailSummary>,
    total_count: u32,
    unread_count: u32,
    has_more: bool,
}

#[derive(Debug, Serialize)]
struct MailCheckResult {
    new_count: usize,
    unread_count: u32,
}

fn find_special_folder(folders: &[MailFolder], kind: &str) -> Option<String> {
    for f in folders {
        let attrs = f.attributes.to_ascii_lowercase();
        if attrs.contains(kind) {
            return Some(f.name.clone());
        }
    }
    for f in folders {
        let lower = f.name.to_ascii_lowercase();
        let matched = match kind {
            "trash" => lower.contains("trash") || lower.contains("papelera") || lower.contains("deleted"),
            "sent" => lower.contains("sent") || lower.contains("enviado"),
            _ => false,
        };
        if matched {
            return Some(f.name.clone());
        }
    }
    None
}

fn resolve_mail_sender(state: &AppState, user: &str) -> (Option<String>, String) {
    let settings = state.db.get_user_settings().ok().flatten();
    let domain = db::detect_mail_domain(user);
    let sender_email = mail::build_sender_email(user, domain);
    let sender_name = settings.as_ref().and_then(|s| {
        mail::build_sender_display_name(&s.mail_first_name, &s.mail_last_name)
    });
    (sender_name, sender_email)
}

#[tauri::command]
fn mail_get_account_info(state: State<'_, AppState>) -> Result<MailAccountInfo, String> {
    let (user, _) = get_active_credentials(&state)?;
    let (sender_name, sender_email) = resolve_mail_sender(&state, &user);
    let sender_display = match &sender_name {
        Some(name) => format!("{name} <{sender_email}>"),
        None => sender_email.clone(),
    };

    Ok(MailAccountInfo {
        sender_name,
        sender_email,
        sender_display,
        imap_host: mail::IMAP_HOST.to_string(),
        imap_port: mail::IMAP_PORT,
        smtp_host: mail::SMTP_HOST.to_string(),
        smtp_port: mail::SMTP_PORT,
    })
}

#[tauri::command]
async fn mail_list_folders(
    state: State<'_, AppState>,
    refresh: bool,
) -> Result<Vec<MailFolder>, String> {
    if !refresh {
        let cached = state.db.list_cached_mail_folders()?;
        if !cached.is_empty() {
            return Ok(cached);
        }
    }
    let (user, pass) = get_active_credentials(&state)?;
    let folders = mail::list_folders(&user, &pass).await?;
    state.db.save_mail_folders(&folders)?;
    Ok(folders)
}

#[derive(Debug, Clone, Serialize)]
struct MailSyncProgress {
    active: bool,
    folder: String,
    folders_done: usize,
    folders_total: usize,
    folder_downloaded: usize,
    folder_missing: usize,
    total_downloaded: usize,
    error: Option<String>,
}

struct AtomicFlagReset<'a>(&'a AtomicBool);
impl<'a> Drop for AtomicFlagReset<'a> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
async fn mail_list_messages(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    limit: Option<usize>,
    offset: Option<usize>,
    refresh: bool,
) -> Result<MailSyncResult, String> {
    let lim_opt = limit.filter(|&l| l > 0);
    let off = offset.unwrap_or(0);

    if !refresh {
        let cached = match lim_opt {
            Some(lim) => state.db.list_cached_mail_messages(&folder, lim, off)?,
            None => state.db.list_all_cached_mail_messages(&folder)?,
        };
        if !cached.is_empty() {
            let folder_meta = state.db.get_cached_mail_folder(&folder).ok().flatten();
            let total_count = folder_meta
                .as_ref()
                .map(|f| f.total_count)
                .unwrap_or((off + cached.len()) as u32)
                .max((off + cached.len()) as u32);
            let unread_count = folder_meta
                .as_ref()
                .map(|f| f.unread_count)
                .unwrap_or_else(|| cached.iter().filter(|m| !m.is_seen).count() as u32);
            let has_more = match lim_opt {
                Some(_) => ((off + cached.len()) as u32) < total_count,
                None => false,
            };
            return Ok(MailSyncResult {
                messages: cached,
                total_count,
                unread_count,
                has_more,
            });
        }
    }

    let (user, pass) = get_active_credentials(&state)?;

    if let Some(lim) = lim_opt {
        let (summaries, total_count, unread_count) =
            mail::sync_folder_summaries(&user, &pass, &folder, lim, off).await?;

        state.db.upsert_mail_summaries(&folder, &summaries)?;
        let _ = state
            .db
            .update_mail_folder_counts(&folder, total_count, unread_count);

        let merged = state.db.list_cached_mail_messages(&folder, lim, off)?;
        let returned = if merged.is_empty() && !summaries.is_empty() {
            summaries
        } else {
            merged
        };
        let has_more = ((off + returned.len()) as u32) < total_count;
        return Ok(MailSyncResult {
            messages: returned,
            total_count,
            unread_count,
            has_more,
        });
    }

    // Full folder sync (no 50/200 cap)
    let cached_uids = state
        .db
        .get_cached_uids_for_folder(&folder)
        .unwrap_or_default();

    let stats = mail::sync_folder_complete(&user, &pass, &folder, &cached_uids, |batch, done, missing| {
        if !batch.is_empty() {
            let _ = state.db.upsert_mail_summaries(&folder, &batch);
            let _ = app.emit(
                "mail-sync-progress",
                MailSyncProgress {
                    active: true,
                    folder: folder.clone(),
                    folders_done: 0,
                    folders_total: 1,
                    folder_downloaded: done,
                    folder_missing: missing,
                    total_downloaded: done,
                    error: None,
                },
            );
        }
    })
    .await?;

    let _ = state.db.prune_folder_uids_not_in(&folder, &stats.server_uids);
    let _ = state
        .db
        .sync_mail_flags_from_server(&folder, &stats.server_flags);
    let _ = state
        .db
        .update_mail_folder_counts(&folder, stats.total_count, stats.unread_count);

    let all_messages = state.db.list_all_cached_mail_messages(&folder)?;
    Ok(MailSyncResult {
        messages: all_messages,
        total_count: stats.total_count,
        unread_count: stats.unread_count,
        has_more: false,
    })
}

#[tauri::command]
async fn mail_sync_all(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    if state
        .mail_sync_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(0);
    }
    let _guard = AtomicFlagReset(&state.mail_sync_in_progress);

    let (user, pass) = get_active_credentials(&state)?;
    let cumulative_downloaded = std::sync::atomic::AtomicUsize::new(0);

    let res = mail::sync_all_folders(
        &user,
        &pass,
        |folder| {
            state
                .db
                .get_cached_uids_for_folder(folder)
                .unwrap_or_default()
        },
        |folders| {
            let _ = state.db.save_mail_folders(folders);
            let _ = app.emit(
                "mail-sync-progress",
                MailSyncProgress {
                    active: true,
                    folder: folders.first().map(|f| f.name.clone()).unwrap_or_default(),
                    folders_done: 0,
                    folders_total: folders.len(),
                    folder_downloaded: 0,
                    folder_missing: 0,
                    total_downloaded: 0,
                    error: None,
                },
            );
        },
        |folder, batch, done, missing, folders_done, folders_total| {
            let total_dl = if !batch.is_empty() {
                let prev = cumulative_downloaded.fetch_add(batch.len(), Ordering::Relaxed);
                let _ = state.db.upsert_mail_summaries(folder, &batch);
                prev + batch.len()
            } else {
                cumulative_downloaded.load(Ordering::Relaxed)
            };
            let _ = app.emit(
                "mail-sync-progress",
                MailSyncProgress {
                    active: true,
                    folder: folder.to_string(),
                    folders_done,
                    folders_total,
                    folder_downloaded: done,
                    folder_missing: missing,
                    total_downloaded: total_dl,
                    error: None,
                },
            );
        },
        |folder, stats, folders_done, folders_total| {
            let _ = state.db.prune_folder_uids_not_in(folder, &stats.server_uids);
            let _ = state
                .db
                .sync_mail_flags_from_server(folder, &stats.server_flags);
            let _ = state
                .db
                .update_mail_folder_counts(folder, stats.total_count, stats.unread_count);
            let _ = app.emit(
                "mail-sync-progress",
                MailSyncProgress {
                    active: true,
                    folder: folder.to_string(),
                    folders_done,
                    folders_total,
                    folder_downloaded: stats.downloaded_count,
                    folder_missing: stats.downloaded_count,
                    total_downloaded: cumulative_downloaded.load(Ordering::Relaxed),
                    error: None,
                },
            );
        },
    )
    .await;

    match res {
        Ok(total) => {
            let _ = app.emit(
                "mail-sync-progress",
                MailSyncProgress {
                    active: false,
                    folder: String::new(),
                    folders_done: 0,
                    folders_total: 0,
                    folder_downloaded: 0,
                    folder_missing: 0,
                    total_downloaded: total,
                    error: None,
                },
            );
            Ok(total)
        }
        Err(err) => {
            let _ = app.emit(
                "mail-sync-progress",
                MailSyncProgress {
                    active: false,
                    folder: String::new(),
                    folders_done: 0,
                    folders_total: 0,
                    folder_downloaded: 0,
                    folder_missing: 0,
                    total_downloaded: cumulative_downloaded.load(Ordering::Relaxed),
                    error: Some(err.clone()),
                },
            );
            Err(err)
        }
    }
}

#[tauri::command]
async fn mail_get_message(
    state: State<'_, AppState>,
    folder: String,
    uid: u32,
    mark_seen: bool,
) -> Result<MailDetail, String> {
    let cached = state.db.get_cached_mail_detail(&folder, uid)?;
    if let Some(mut detail) = cached.clone() {
        if detail.summary.body_fetched {
            if mark_seen && !detail.summary.is_seen {
                let (user, pass) = get_active_credentials(&state)?;
                let _ = mail::set_message_flags(&user, &pass, &folder, uid, Some(true), None).await;
                let _ = state
                    .db
                    .update_mail_flags_cache(&folder, uid, Some(true), None);
                detail.summary.is_seen = true;
            }
            return Ok(detail);
        }
    }

    let (user, pass) = get_active_credentials(&state)?;
    let parsed = mail::fetch_message_body(&user, &pass, &folder, uid, mark_seen).await?;
    state.db.save_mail_body(
        &folder,
        uid,
        parsed.body_text.as_deref(),
        parsed.body_html.as_deref(),
        &parsed.snippet,
        &parsed.attachments,
    )?;
    if mark_seen {
        let _ = state
            .db
            .update_mail_flags_cache(&folder, uid, Some(true), None);
    }

    if let Some(detail) = state.db.get_cached_mail_detail(&folder, uid)? {
        return Ok(detail);
    }

    let fallback_summary = cached.map(|c| c.summary).unwrap_or(MailSummary {
        folder,
        uid,
        message_id: None,
        subject: "(Sin asunto)".to_string(),
        from_addr: String::new(),
        to_addr: String::new(),
        cc_addr: String::new(),
        date_raw: None,
        date_ts: 0,
        snippet: String::new(),
        is_seen: mark_seen,
        is_flagged: false,
        has_attachments: false,
        body_fetched: true,
    });
    Ok(mail::merge_cached_detail(fallback_summary, parsed))
}

#[tauri::command]
async fn mail_set_flags(
    state: State<'_, AppState>,
    folder: String,
    uid: u32,
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::set_message_flags(&user, &pass, &folder, uid, seen, flagged).await?;
    state
        .db
        .update_mail_flags_cache(&folder, uid, seen, flagged)?;
    Ok(())
}

#[tauri::command]
async fn mail_set_flags_batch(
    state: State<'_, AppState>,
    folder: String,
    uids: Vec<u32>,
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::set_messages_flags(&user, &pass, &folder, &uids, seen, flagged).await?;
    state
        .db
        .update_mail_flags_cache_batch(&folder, &uids, seen, flagged)?;
    Ok(())
}

#[tauri::command]
async fn mail_delete_message(
    state: State<'_, AppState>,
    folder: String,
    uid: u32,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let folders = state.db.list_cached_mail_folders().unwrap_or_default();
    let trash = find_special_folder(&folders, "trash");
    mail::delete_message(&user, &pass, &folder, uid, trash.as_deref()).await?;
    state.db.delete_mail_from_cache(&folder, uid)?;
    Ok(())
}

#[tauri::command]
async fn mail_delete_messages(
    state: State<'_, AppState>,
    folder: String,
    uids: Vec<u32>,
    permanent: Option<bool>,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let folders = state.db.list_cached_mail_folders().unwrap_or_default();
    let trash = find_special_folder(&folders, "trash");
    mail::delete_messages(
        &user,
        &pass,
        &folder,
        &uids,
        trash.as_deref(),
        permanent.unwrap_or(false),
    )
    .await?;
    state.db.delete_mails_from_cache(&folder, &uids)?;
    Ok(())
}

#[tauri::command]
async fn mail_move_messages(
    state: State<'_, AppState>,
    from_folder: String,
    to_folder: String,
    uids: Vec<u32>,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::move_messages(&user, &pass, &from_folder, &to_folder, &uids).await?;
    state.db.delete_mails_from_cache(&from_folder, &uids)?;
    Ok(())
}

#[tauri::command]
async fn mail_create_folder(
    state: State<'_, AppState>,
    folder_name: String,
) -> Result<Vec<MailFolder>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::create_folder(&user, &pass, &folder_name).await?;
    let folders = mail::list_folders(&user, &pass).await?;
    state.db.save_mail_folders(&folders)?;
    Ok(folders)
}

#[tauri::command]
async fn mail_rename_folder(
    state: State<'_, AppState>,
    old_name: String,
    new_name: String,
) -> Result<Vec<MailFolder>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::rename_folder(&user, &pass, &old_name, &new_name).await?;
    let _ = state.db.rename_mail_folder_cache(&old_name, &new_name);
    let folders = mail::list_folders(&user, &pass).await?;
    state.db.save_mail_folders(&folders)?;
    Ok(folders)
}

#[tauri::command]
async fn mail_delete_folder(
    state: State<'_, AppState>,
    folder_name: String,
) -> Result<Vec<MailFolder>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::delete_folder(&user, &pass, &folder_name).await?;
    let _ = state.db.delete_mail_folder_cache(&folder_name);
    let folders = mail::list_folders(&user, &pass).await?;
    state.db.save_mail_folders(&folders)?;
    Ok(folders)
}

#[tauri::command]
async fn mail_mark_folder_all_read(
    state: State<'_, AppState>,
    folder: String,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    mail::mark_folder_all_read(&user, &pass, &folder).await?;
    let _ = state.db.mark_folder_all_read_cache(&folder);
    Ok(())
}

#[tauri::command]
async fn mail_download_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    uid: u32,
    attachment_index: usize,
    save_as: bool,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let dl_id = next_download_id();
    emit_download_progress(
        &app,
        DownloadProgressEvent {
            id: dl_id.clone(),
            name: "Adjunto".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            files_done: None,
            total_files: None,
            status: "starting".to_string(),
            error: None,
        },
    );
    let (filename, bytes) = match mail::fetch_attachment_bytes(&user, &pass, &folder, uid, attachment_index).await {
        Ok(v) => v,
        Err(e) => {
            emit_download_progress(
                &app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: "Adjunto".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some(e.clone()),
                },
            );
            return Err(e);
        }
    };

    let safe_name = filename
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");

    let dest_path = if save_as {
        let picked = app
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .blocking_save_file();
        let Some(fp) = picked else {
            emit_download_progress(
                &app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: safe_name,
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some("Descarga cancelada".to_string()),
                },
            );
            return Err("Descarga cancelada por el usuario.".to_string());
        };
        fp.into_path()
            .map_err(|e| format!("Ruta de destino inválida: {e}"))?
    } else {
        let base_dir = state
            .db
            .get_user_settings()?
            .and_then(|s| s.download_dir)
            .filter(|d| !d.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| app.path().download_dir().ok())
            .unwrap_or_else(|| state.db.app_data_dir().join("downloads"));
        let _ = std::fs::create_dir_all(&base_dir);
        base_dir.join(&safe_name)
    };

    std::fs::write(&dest_path, &bytes)
        .map_err(|e| format!("Error guardando adjunto '{}': {e}", dest_path.display()))?;
    webdav::touch_file_timestamps_now(&dest_path);
    emit_download_progress(
        &app,
        DownloadProgressEvent {
            id: dl_id,
            name: safe_name.clone(),
            downloaded_bytes: bytes.len() as u64,
            total_bytes: Some(bytes.len() as u64),
            files_done: Some(1),
            total_files: Some(1),
            status: "completed".to_string(),
            error: None,
        },
    );

    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Eranskina deskargatuta",
            format!("{safe_name} behar bezala gordeta."),
        ),
        "en" => (
            "Attachment downloaded",
            format!("{safe_name} saved successfully."),
        ),
        _ => (
            "Adjunto descargado",
            format!("{safe_name} guardado correctamente."),
        ),
    };
    let dest_str = dest_path.to_string_lossy().to_string();
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::RevealFile {
            path: dest_str.clone(),
        },
    );

    Ok(dest_str)
}

#[tauri::command]
fn mail_pick_attachments(app: AppHandle) -> Result<Vec<String>, String> {
    let picked = app.dialog().file().blocking_pick_files();
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string())
        .collect())
}

#[tauri::command]
async fn mail_send_message(
    state: State<'_, AppState>,
    to: String,
    cc: String,
    subject: String,
    body: String,
    in_reply_to: Option<String>,
    attachment_paths: Vec<String>,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (from_name, from_email) = resolve_mail_sender(&state, &user);

    let folders = state.db.list_cached_mail_folders().unwrap_or_default();
    let sent = find_special_folder(&folders, "sent");

    mail::send_message(
        &user,
        &pass,
        mail::SendMailRequest {
            from_name,
            from_email,
            to,
            cc,
            subject,
            body,
            in_reply_to,
            attachment_paths,
        },
        sent.as_deref(),
    )
    .await
}

#[derive(Debug, Serialize)]
struct AnnouncementsCheckResult {
    new_count: usize,
    unread_count: usize,
}

#[derive(Debug, Serialize)]
struct SubjectAnnouncementsResult {
    site_id: String,
    site_title: String,
    items: Vec<AnnouncementItem>,
}

#[tauri::command]
async fn announcements_list(
    state: State<'_, AppState>,
    refresh: bool,
) -> Result<Vec<AnnouncementItem>, String> {
    if refresh {
        let (user, pass) = get_active_credentials(&state)?;
        let had_baseline = state.db.count_cached_announcements().unwrap_or(0) > 0;
        let fetched = announcements::fetch_user_announcements(&user, &pass, 100, 180).await?;
        let _ = state.db.upsert_announcements(&fetched, !had_baseline);
    }
    state.db.list_announcements(None)
}

#[tauri::command]
async fn announcements_list_for_subject(
    state: State<'_, AppState>,
    subject_id: i64,
    refresh: bool,
) -> Result<SubjectAnnouncementsResult, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let site_id = resolve_subject_root(&state, &subject).await;

    if refresh {
        let (user, pass) = get_active_credentials(&state)?;
        let had_baseline = state.db.count_cached_announcements().unwrap_or(0) > 0;
        if let Ok(fetched) = announcements::fetch_site_announcements(
            &user,
            &pass,
            &site_id,
            Some(&subject.name),
            100,
            365,
        )
        .await
        {
            let _ = state.db.upsert_announcements(&fetched, !had_baseline);
        }
    }

    let items = state.db.list_announcements(Some(&site_id))?;
    Ok(SubjectAnnouncementsResult {
        site_id,
        site_title: subject.name,
        items,
    })
}

#[tauri::command]
async fn announcements_check_new(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AnnouncementsCheckResult, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let had_baseline = state.db.count_cached_announcements().unwrap_or(0) > 0;
    let fetched = announcements::fetch_user_announcements(&user, &pass, 60, 90).await?;
    let newly_added = state.db.upsert_announcements(&fetched, !had_baseline)?;

    let allow_general = state
        .db
        .get_user_settings()
        .ok()
        .flatten()
        .map(|s| s.notif_announcements_general)
        .unwrap_or(false);

    let notifiable: Vec<&AnnouncementItem> = newly_added
        .iter()
        .filter(|a| allow_general || !announcements::is_general_announcement(a))
        .collect();

    if had_baseline && !notifiable.is_empty() {
        let lang = get_ui_lang(&state);
        if notifiable.len() == 1 {
            let a = notifiable[0];
            let (title, body) = match lang {
                "eu" => (
                    format!("Iragarki berria: {}", a.site_title),
                    a.title.clone(),
                ),
                "en" => (
                    format!("New announcement: {}", a.site_title),
                    a.title.clone(),
                ),
                _ => (
                    format!("Nuevo anuncio: {}", a.site_title),
                    a.title.clone(),
                ),
            };
            notify_category_if_enabled(
                &app,
                &state,
                NotificationKind::Announcements,
                &title,
                &body,
                NotificationAction::OpenAnnouncement {
                    id: a.id.clone(),
                    site_id: a.site_id.clone(),
                },
            );
        } else {
            let (title, body) = match lang {
                "eu" => (
                    "Iragarki berriak MiAularion",
                    format!("{} iragarki berri dituzu.", notifiable.len()),
                ),
                "en" => (
                    "New announcements in MiAulario",
                    format!("You have {} new announcements.", notifiable.len()),
                ),
                _ => (
                    "Nuevos anuncios en MiAulario",
                    format!("Tienes {} anuncios nuevos.", notifiable.len()),
                ),
            };
            notify_category_if_enabled(
                &app,
                &state,
                NotificationKind::Announcements,
                title,
                &body,
                NotificationAction::OpenAnnouncements,
            );
        }
    }

    let unread_count = state.db.count_unread_announcements().unwrap_or(0);
    Ok(AnnouncementsCheckResult {
        new_count: if had_baseline { notifiable.len() } else { 0 },
        unread_count,
    })
}

#[tauri::command]
fn announcements_mark_read(
    state: State<'_, AppState>,
    id: String,
    read: bool,
) -> Result<usize, String> {
    state.db.mark_announcement_read(&id, read)?;
    state.db.count_unread_announcements()
}

#[tauri::command]
fn announcements_mark_all_read(
    state: State<'_, AppState>,
    site_id: Option<String>,
) -> Result<usize, String> {
    state.db.mark_all_announcements_read(site_id.as_deref())?;
    state.db.count_unread_announcements()
}

#[derive(Debug, Serialize)]
struct AssignmentsCheckResult {
    new_count: usize,
    pending_count: usize,
}

#[derive(Debug, Serialize)]
struct SubjectAssignmentsResult {
    site_id: String,
    site_title: String,
    items: Vec<AssignmentItem>,
}

#[tauri::command]
async fn assignments_list(
    state: State<'_, AppState>,
    refresh: bool,
) -> Result<Vec<AssignmentItem>, String> {
    if refresh {
        let (user, pass) = get_active_credentials(&state)?;
        let had_baseline = state.db.count_cached_assignments().unwrap_or(0) > 0;
        let fetched = assignments::fetch_my_assignments(&user, &pass).await?;
        let _ = state.db.upsert_assignments(&fetched, !had_baseline);
    }
    state.db.list_assignments(None)
}

#[tauri::command]
async fn assignments_list_for_subject(
    state: State<'_, AppState>,
    subject_id: i64,
    refresh: bool,
) -> Result<SubjectAssignmentsResult, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let site_id = resolve_subject_root(&state, &subject).await;

    if refresh {
        let (user, pass) = get_active_credentials(&state)?;
        let had_baseline = state.db.count_cached_assignments().unwrap_or(0) > 0;
        if let Ok(fetched) = assignments::fetch_site_assignments(
            &user,
            &pass,
            &site_id,
            Some(&subject.name),
        )
        .await
        {
            let _ = state.db.upsert_assignments(&fetched, !had_baseline);
        }
    }

    let items = state.db.list_assignments(Some(&site_id))?;
    Ok(SubjectAssignmentsResult {
        site_id,
        site_title: subject.name,
        items,
    })
}

#[tauri::command]
async fn assignments_check_new(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AssignmentsCheckResult, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let had_baseline = state.db.count_cached_assignments().unwrap_or(0) > 0;
    let fetched = assignments::fetch_my_assignments(&user, &pass).await?;
    let newly_added = state.db.upsert_assignments(&fetched, !had_baseline)?;

    if had_baseline && !newly_added.is_empty() {
        let lang = get_ui_lang(&state);
        if newly_added.len() == 1 {
            let a = &newly_added[0];
            let (title, body) = match lang {
                "eu" => (format!("Zeregin berria: {}", a.site_title), a.title.clone()),
                "en" => (format!("New assignment: {}", a.site_title), a.title.clone()),
                _ => (format!("Nueva tarea: {}", a.site_title), a.title.clone()),
            };
            notify_category_if_enabled(
                &app,
                &state,
                NotificationKind::Assignments,
                &title,
                &body,
                NotificationAction::OpenAssignment {
                    id: a.id.clone(),
                    site_id: a.site_id.clone(),
                },
            );
        } else {
            let (title, body) = match lang {
                "eu" => (
                    "Zeregin berriak MiAularion",
                    format!("{} zeregin berri dituzu.", newly_added.len()),
                ),
                "en" => (
                    "New assignments in MiAulario",
                    format!("You have {} new assignments.", newly_added.len()),
                ),
                _ => (
                    "Nuevas tareas en MiAulario",
                    format!("Tienes {} tareas nuevas.", newly_added.len()),
                ),
            };
            notify_category_if_enabled(
                &app,
                &state,
                NotificationKind::Assignments,
                title,
                &body,
                NotificationAction::OpenAssignments,
            );
        }
    }

    // Remind about unsubmitted assignments closing within the next 24 hours (once per assignment)
    if let Ok(due_soon) = state.db.claim_due_soon_assignments() {
        if !due_soon.is_empty() {
            let lang = get_ui_lang(&state);
            if due_soon.len() == 1 {
                let a = &due_soon[0];
                let (title, body) = match lang {
                    "eu" => (
                        format!("24 h baino gutxiago: {}", a.site_title),
                        format!("{} — oraindik entregatu gabe", a.title),
                    ),
                    "en" => (
                        format!("Due in less than 24h: {}", a.site_title),
                        format!("{} — not submitted yet", a.title),
                    ),
                    _ => (
                        format!("Cierra en menos de 24 h: {}", a.site_title),
                        format!("{} — pendiente de entrega", a.title),
                    ),
                };
                notify_category_if_enabled(
                    &app,
                    &state,
                    NotificationKind::DueSoon,
                    &title,
                    &body,
                    NotificationAction::OpenAssignment {
                        id: a.id.clone(),
                        site_id: a.site_id.clone(),
                    },
                );
            } else {
                let (title, body) = match lang {
                    "eu" => (
                        "24 h baino gutxiago zereginak ixteko",
                        format!("{} zeregin dituzu entregatu gabe 24 ordu baino gutxiagoan ixteko.", due_soon.len()),
                    ),
                    "en" => (
                        "Assignments closing within 24h",
                        format!("You have {} unsubmitted assignments closing in less than 24 hours.", due_soon.len()),
                    ),
                    _ => (
                        "Tareas que cierran en menos de 24 h",
                        format!("Tienes {} tareas sin entregar que cierran en menos de 24 horas.", due_soon.len()),
                    ),
                };
                notify_category_if_enabled(
                    &app,
                    &state,
                    NotificationKind::DueSoon,
                    title,
                    &body,
                    NotificationAction::OpenAssignments,
                );
            }
        }
    }

    let pending_count = state.db.count_pending_assignments().unwrap_or(0);
    Ok(AssignmentsCheckResult {
        new_count: if had_baseline { newly_added.len() } else { 0 },
        pending_count,
    })
}

#[tauri::command]
fn assignments_mark_seen(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.mark_assignment_seen(&id)
}

const SAKAI_CLEAN_ASSIGNMENT_JS: &str = r#"
(function() {
  if (!location.hostname.includes('miaulario.unavarra.es')) return;

  function isAttachmentOrExternalHref(href) {
    try {
      var u = new URL(href, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      var host = u.hostname.toLowerCase();
      if (!host.endsWith('unavarra.es') && !host.endsWith('rediris.es')) return true;
      var path = u.pathname.toLowerCase();
      if (path.startsWith('/access/') || path.indexOf('/attachment/') !== -1) return true;
      return false;
    } catch (_) {
      return false;
    }
  }

  if (!window.__recursosUpnaLinkFix) {
    window.__recursosUpnaLinkFix = true;
    document.addEventListener('click', function(ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var rawHref = (a.getAttribute('href') || '').trim();
      if (!rawHref || rawHref.startsWith('#') || rawHref.toLowerCase().startsWith('javascript:')) return;
      var target = (a.getAttribute('target') || '').trim().toLowerCase();
      var opensNewWin = Boolean(target && target !== '_self' && target !== '_parent' && target !== '_top');
      if (opensNewWin || a.hasAttribute('download') || isAttachmentOrExternalHref(a.href)) {
        ev.preventDefault();
        ev.stopPropagation();
        try {
          window.top.location.href = a.href;
        } catch (_) {
          location.href = a.href;
        }
      }
    }, true);

    var origOpen = window.open;
    window.open = function(url) {
      if (typeof url === 'string' && url && isAttachmentOrExternalHref(url)) {
        try {
          window.top.location.href = new URL(url, location.href).href;
        } catch (_) {
          location.href = url;
        }
        return null;
      }
      return origOpen ? origOpen.apply(window, arguments) : null;
    };
  }

  if (!location.pathname.includes('/portal/')) return;
  function applyCleanSakai() {
    if (document.getElementById('recursos-upna-clean-sakai')) return true;
    var root = document.head || document.documentElement;
    if (!root) return false;
    var st = document.createElement('style');
    st.id = 'recursos-upna-clean-sakai';
    st.textContent = [
      '#mastHead, .Mrphs-topHeader, .Mrphs-mainHeader, .Mrphs-headerLogo,',
      'header.portal-header, .portal-header, #logoWrapper, #topnav_container, .portal-pasystem,',
      'aside#portal-nav-sidebar, #portal-nav-sidebar, .portal-nav-sidebar, .sakai-sitesAndToolsNav,',
      '#siteNavWrapper, .Mrphs-sitesNav, .Mrphs-siteHierarchy, #linkNav,',
      '#toolMenuWrap, #toolMenu, .Mrphs-toolsNav__menuitem, .Mrphs-skipNav, #skipNav,',
      'footer.portal-footer, .portal-footer, .Mrphs-portalFooter, #footer, .Mrphs-footer,',
      'nav.portal-mobilebar, .portal-mobilebar, #portalChat, .Mrphs-portalChat,',
      '#roleSwitch, .Mrphs-roleSwitch, .portal-role-switch,',
      '.Mrphs-toolTitleNav, .Mrphs-toolTitleNav__button_container, .Mrphs-toolTitleNav__link--help, .Mrphs-toolTitleNav__link--directurl {',
      '  display: none !important;',
      '}',
      'html, body {',
      '  overflow: auto !important;',
      '  overflow-x: hidden !important;',
      '  height: auto !important;',
      '  min-height: 100% !important;',
      '}',
      '#pageBody, .portal-container, .Mrphs-portalWrapper {',
      '  display: block !important;',
      '  grid-template-columns: 1fr !important;',
      '  overflow: visible !important;',
      '  margin: 0 !important;',
      '  padding: 0 !important;',
      '  height: auto !important;',
      '  max-height: none !important;',
      '  min-height: 100% !important;',
      '}',
      '.portal-main-container, .Mrphs-pagebody, #content, .Mrphs-container, .Mrphs-pageColumns--single, .Mrphs-mainContent, main {',
      '  overflow: visible !important;',
      '  height: auto !important;',
      '  max-height: none !important;',
      '  margin: 0 !important;',
      '  padding: 6px 12px !important;',
      '  max-width: 100% !important;',
      '  width: 100% !important;',
      '  left: 0 !important;',
      '}',
      '.portletBody { padding: 8px 10px !important; }',
      'html:focus, body:focus, #pageBody:focus, main:focus, .Mrphs-pagebody:focus, .portletBody:focus {',
      '  outline: none !important;',
      '  box-shadow: none !important;',
      '}'
    ].join('\n');
    root.appendChild(st);
    return true;
  }

  function cleanForms() {
    try {
      var forms = document.querySelectorAll('form[action]');
      for (var i = 0; i < forms.length; i++) {
        var act = forms[i].getAttribute('action') || '';
        if (act.indexOf('sakai.state.reset=') !== -1 || act.indexOf('sakai_action=doView_submission') !== -1) {
          forms[i].setAttribute(
            'action',
            act
              .replace(/([?&])sakai\.state\.reset=[^&]*&?/gi, '$1')
              .replace(/([?&])sakai_action=doView_submission&?/gi, '$1')
              .replace(/[?&]$/, '')
          );
        }
      }
    } catch (_) {}
  }

  // Inject CSS immediately at document_start before first paint (no flash of UPNA header/sidebar)
  if (!applyCleanSakai()) {
    try {
      var obs = new MutationObserver(function() {
        if (applyCleanSakai()) obs.disconnect();
      });
      obs.observe(document, { childList: true, subtree: true });
    } catch (_) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      applyCleanSakai();
      cleanForms();
    });
  } else {
    applyCleanSakai();
    cleanForms();
  }
})();
"#;

#[derive(Debug, Clone, Serialize)]
struct AssignmentAttachmentOpenPayload {
    url: String,
    name: String,
}

fn is_sakai_attachment_url(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if !host.contains("miaulario.unavarra.es") {
        return false;
    }
    let path = url.path().to_ascii_lowercase();
    if path.starts_with("/access/") {
        return true;
    }
    if path.contains("/attachment/") {
        return true;
    }
    if let Some(last) = path.rsplit('/').next() {
        if let Some((_, ext)) = last.rsplit_once('.') {
            let ext = ext.to_ascii_lowercase();
            if matches!(
                ext.as_str(),
                "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx"
                    | "odt" | "ods" | "odp" | "rtf" | "txt" | "csv" | "md"
                    | "zip" | "rar" | "7z" | "tar" | "gz"
                    | "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp"
                    | "mp3" | "wav" | "ogg" | "mp4" | "webm" | "mov"
                    | "py" | "java" | "c" | "cpp" | "h" | "rs" | "js" | "ts" | "json" | "xml" | "sql"
            ) {
                return true;
            }
        }
    }
    false
}

fn is_upna_or_sso_host(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host.is_empty()
        || host.ends_with("unavarra.es")
        || host.ends_with("rediris.es")
        || host == "localhost"
}

fn extract_filename_from_url(url: &tauri::Url) -> String {
    url.path_segments()
        .and_then(|mut s| s.next_back())
        .map(|seg| {
            percent_encoding::percent_decode_str(seg)
                .decode_utf8_lossy()
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "adjunto".to_string())
}

fn emit_open_sakai_attachment(app: &AppHandle, url: &tauri::Url) {
    let payload = AssignmentAttachmentOpenPayload {
        url: url.as_str().to_string(),
        name: extract_filename_from_url(url),
    };
    let _ = app.emit_to("main", "assignment-open-attachment", payload);
}

#[tauri::command]
async fn preview_sakai_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    file_name: String,
) -> Result<PreviewPayload, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (bytes, resolved_name, content_type) =
        announcements::download_sakai_url_bytes(&user, &pass, &url, &file_name).await?;

    let cache_root = get_temp_cache_root(&app, &state);
    let cache_dir = cache_root.join("sakai_attachments");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| format!("Error creando caché temporal: {e}"))?;

    let safe_name = webdav::sanitize_filename(&resolved_name);
    let local_path = cache_dir.join(&safe_name);
    tokio::fs::write(&local_path, &bytes)
        .await
        .map_err(|e| format!("Error guardando adjunto en caché temporal: {e}"))?;

    enforce_temp_cache_limit(&cache_root, MAX_TEMP_CACHE_BYTES, Some(&local_path));

    let extension = local_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mime_type = content_type
        .filter(|m| !m.is_empty() && m != "application/octet-stream")
        .unwrap_or_else(|| {
            mime_guess::from_path(&local_path)
                .first_or_octet_stream()
                .essence_str()
                .to_string()
        });

    let size = bytes.len() as u64;
    let too_large_for_inline = bytes.len() > MAX_INLINE_PREVIEW_BYTES;
    let base64_data = if too_large_for_inline {
        None
    } else {
        Some(B64.encode(&bytes))
    };

    Ok(PreviewPayload {
        local_path: local_path.to_string_lossy().to_string(),
        file_name: resolved_name,
        extension,
        mime_type,
        size,
        base64_data,
        too_large_for_inline,
    })
}

#[tauri::command]
async fn download_sakai_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    file_name: String,
    ask_location: bool,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let dl_id = next_download_id();
    emit_download_progress(
        &app,
        DownloadProgressEvent {
            id: dl_id.clone(),
            name: file_name.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            files_done: None,
            total_files: None,
            status: "starting".to_string(),
            error: None,
        },
    );
    let (bytes, resolved_name, _) = match announcements::download_sakai_url_bytes(&user, &pass, &url, &file_name).await {
        Ok(v) => v,
        Err(e) => {
            emit_download_progress(
                &app,
                DownloadProgressEvent {
                    id: dl_id,
                    name: file_name,
                    downloaded_bytes: 0,
                    total_bytes: None,
                    files_done: None,
                    total_files: None,
                    status: "error".to_string(),
                    error: Some(e.clone()),
                },
            );
            return Err(e);
        }
    };

    let safe_name = webdav::sanitize_filename(&resolved_name);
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
            None => {
                emit_download_progress(
                    &app,
                    DownloadProgressEvent {
                        id: dl_id,
                        name: resolved_name,
                        downloaded_bytes: 0,
                        total_bytes: None,
                        files_done: None,
                        total_files: None,
                        status: "error".to_string(),
                        error: Some("Descarga cancelada".to_string()),
                    },
                );
                return Err("Descarga cancelada".to_string());
            }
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
        base_dir.join(&safe_name)
    };

    if let Some(parent) = dest_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Error creando carpeta de destino: {e}"))?;
    }
    tokio::fs::write(&dest_path, &bytes)
        .await
        .map_err(|e| format!("Error guardando archivo: {e}"))?;
    webdav::touch_file_timestamps_now(&dest_path);
    emit_download_progress(
        &app,
        DownloadProgressEvent {
            id: dl_id,
            name: resolved_name.clone(),
            downloaded_bytes: bytes.len() as u64,
            total_bytes: Some(bytes.len() as u64),
            files_done: Some(1),
            total_files: Some(1),
            status: "completed".to_string(),
            error: None,
        },
    );

    let dest_str = dest_path.to_string_lossy().to_string();
    let (title, body) = match get_ui_lang(&state) {
        "eu" => (
            "Deskarga osatuta",
            format!("{resolved_name} behar bezala gordeta."),
        ),
        "en" => (
            "Download completed",
            format!("{resolved_name} saved successfully."),
        ),
        _ => (
            "Descarga completada",
            format!("{resolved_name} guardado correctamente."),
        ),
    };
    notify_if_enabled(
        &app,
        &state,
        title,
        &body,
        NotificationAction::RevealFile {
            path: dest_str.clone(),
        },
    );
    Ok(dest_str)
}

#[tauri::command]
async fn open_sakai_attachment_external(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    file_name: String,
) -> Result<String, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (bytes, resolved_name, _) =
        announcements::download_sakai_url_bytes(&user, &pass, &url, &file_name).await?;

    let cache_root = get_temp_cache_root(&app, &state);
    let cache_dir = cache_root.join("sakai_attachments");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|e| format!("Error creando caché temporal: {e}"))?;

    let safe_name = webdav::sanitize_filename(&resolved_name);
    let local_path = cache_dir.join(&safe_name);
    tokio::fs::write(&local_path, &bytes)
        .await
        .map_err(|e| format!("Error guardando adjunto en caché temporal: {e}"))?;

    enforce_temp_cache_limit(&cache_root, MAX_TEMP_CACHE_BYTES, Some(&local_path));

    let path_str = local_path.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|e| format!("No se pudo abrir con la aplicación de escritorio: {e}"))?;

    Ok(resolved_name)
}

#[tauri::command]
async fn open_authenticated_sakai_url(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    title: String,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let cookie_header = announcements::get_sakai_session_cookie(&user, &pass, false).await?;
    let win_title = if title.trim().is_empty() {
        "MiAulario".to_string()
    } else {
        format!("MiAulario — {}", title.trim())
    };
    open_sakai_portal_window(&app, "sakai-resource", &win_title, &url, &cookie_header, None)
}

fn open_sakai_portal_window(
    app: &AppHandle,
    label: &str,
    win_title: &str,
    target_url: &str,
    cookie_header: &str,
    init_script: Option<&str>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let _ = cookie_header;
        let win = if let Some(existing) = app.get_webview_window(label) {
            let _ = existing.set_title(win_title);
            let _ = existing.show();
            let _ = existing.unminimize();
            existing
        } else {
            let blank_url: tauri::Url = "about:blank"
                .parse()
                .map_err(|e| format!("URL inválida: {e}"))?;
            let nav_app = app.clone();
            let nw_app = app.clone();
            let intercept_attachments = label != "sakai-resource";
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                label,
                tauri::WebviewUrl::External(blank_url),
            )
            .title(win_title)
            .inner_size(1120.0, 780.0)
            .center()
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                let scheme = url.scheme();
                if scheme != "http" && scheme != "https" {
                    return true;
                }
                if intercept_attachments && is_sakai_attachment_url(url) {
                    emit_open_sakai_attachment(&nav_app, url);
                    return false;
                }
                if !is_upna_or_sso_host(url) {
                    let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
                    return false;
                }
                true
            })
            .on_new_window(move |url, _features| {
                if intercept_attachments && is_sakai_attachment_url(&url) {
                    emit_open_sakai_attachment(&nw_app, &url);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                if !is_upna_or_sso_host(&url) {
                    let _ = nw_app.opener().open_url(url.as_str(), None::<&str>);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                tauri::webview::NewWindowResponse::Allow
            });
            if let Some(js) = init_script {
                builder = builder.initialization_script(js);
            }
            builder
                .build()
                .map_err(|e| format!("Error abriendo ventana de MiAulario: {e}"))?
        };

        let target_clone = target_url.to_string();
        let cookie_clone = cookie_header.to_string();
        let _ = win.with_webview(move |webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
            use windows_core::{Interface, HSTRING};
            unsafe {
                if let Ok(core) = webview.controller().CoreWebView2() {
                    if let Ok(core2) = core.cast::<ICoreWebView2_2>() {
                        if let Ok(mgr) = core2.CookieManager() {
                            for pair in cookie_clone.split(';') {
                                if let Some((k, v)) = pair.trim().split_once('=') {
                                    let name = k.trim();
                                    let val = v.trim();
                                    if !name.is_empty() && !val.is_empty() {
                                        let h_name = HSTRING::from(name);
                                        let h_domain = HSTRING::from("miaulario.unavarra.es");
                                        let h_path = HSTRING::from("/");
                                        if let Ok(cookie) = mgr.CreateCookie(
                                            &h_name,
                                            &HSTRING::from(val),
                                            &h_domain,
                                            &h_path,
                                        ) {
                                            let _ = cookie.SetIsSecure(true);
                                            if name.eq_ignore_ascii_case("JSESSIONID")
                                                || name.eq_ignore_ascii_case("SAKAISESSIONID")
                                            {
                                                let _ = cookie.SetIsHttpOnly(true);
                                            }
                                            let _ = mgr.AddOrUpdateCookie(&cookie);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let _ = core.Navigate(&HSTRING::from(&target_clone));
                }
            }
        });
        let _ = win.set_focus();
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = cookie_header;
        let parsed: tauri::Url = target_url
            .parse()
            .map_err(|e| format!("URL inválida: {e}"))?;
        let win = if let Some(existing) = app.get_webview_window(label) {
            let _ = existing.set_title(win_title);
            let _ = existing.navigate(parsed);
            let _ = existing.show();
            let _ = existing.unminimize();
            existing
        } else {
            let nav_app = app.clone();
            let nw_app = app.clone();
            let intercept_attachments = label != "sakai-resource";
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                label,
                tauri::WebviewUrl::External(parsed),
            )
            .title(win_title)
            .inner_size(1120.0, 780.0)
            .center()
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                let scheme = url.scheme();
                if scheme != "http" && scheme != "https" {
                    return true;
                }
                if intercept_attachments && is_sakai_attachment_url(url) {
                    emit_open_sakai_attachment(&nav_app, url);
                    return false;
                }
                if !is_upna_or_sso_host(url) {
                    let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
                    return false;
                }
                true
            })
            .on_new_window(move |url, _features| {
                if intercept_attachments && is_sakai_attachment_url(&url) {
                    emit_open_sakai_attachment(&nw_app, &url);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                if !is_upna_or_sso_host(&url) {
                    let _ = nw_app.opener().open_url(url.as_str(), None::<&str>);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                tauri::webview::NewWindowResponse::Allow
            });
            if let Some(js) = init_script {
                builder = builder.initialization_script(js);
            }
            builder
                .build()
                .map_err(|e| format!("Error abriendo ventana de MiAulario: {e}"))?
        };
        let _ = win.set_focus();
        Ok(())
    }
}

#[tauri::command]
async fn open_assignment_portal(
    app: AppHandle,
    state: State<'_, AppState>,
    site_id: String,
    assignment_id: String,
    fallback_url: String,
    title: String,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (target_url, cookie_header) = assignments::get_authenticated_assignment_web_session(
        &user,
        &pass,
        &site_id,
        &assignment_id,
        &fallback_url,
    )
    .await?;

    let win_title = if title.trim().is_empty() {
        "MiAulario — Entregar tarea".to_string()
    } else {
        format!("MiAulario — {}", title.trim())
    };

    open_sakai_portal_window(
        &app,
        "assignment-submit",
        &win_title,
        &target_url,
        &cookie_header,
        Some(SAKAI_CLEAN_ASSIGNMENT_JS),
    )
}

const EMBEDDED_ASSIGNMENT_LABEL: &str = "assignment-embedded";

fn open_embedded_sakai_webview(
    app: &AppHandle,
    target_url: &str,
    cookie_header: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let pos = tauri::LogicalPosition::new(x.max(0.0), y.max(0.0));
    let size = tauri::LogicalSize::new(width.max(100.0), height.max(100.0));

    #[cfg(target_os = "windows")]
    {
        let webview = if let Some(existing) = app.get_webview(EMBEDDED_ASSIGNMENT_LABEL) {
            let _ = existing.set_position(pos);
            let _ = existing.set_size(size);
            let _ = existing.show();
            existing
        } else {
            let main_win = app
                .get_window("main")
                .ok_or_else(|| "Ventana principal no encontrada".to_string())?;
            let blank_url: tauri::Url = "about:blank"
                .parse()
                .map_err(|e| format!("URL inválida: {e}"))?;
            let nav_app = app.clone();
            let nw_app = app.clone();
            let dl_app = app.clone();
            let builder = tauri::webview::WebviewBuilder::new(
                EMBEDDED_ASSIGNMENT_LABEL,
                tauri::WebviewUrl::External(blank_url),
            )
            .focused(false)
            .initialization_script(SAKAI_CLEAN_ASSIGNMENT_JS)
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                let scheme = url.scheme();
                if scheme != "http" && scheme != "https" {
                    return true;
                }
                if is_sakai_attachment_url(url) {
                    emit_open_sakai_attachment(&nav_app, url);
                    return false;
                }
                if !is_upna_or_sso_host(url) {
                    let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
                    return false;
                }
                true
            })
            .on_new_window(move |url, _features| {
                if is_sakai_attachment_url(&url) {
                    emit_open_sakai_attachment(&nw_app, &url);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                if !is_upna_or_sso_host(&url) {
                    let _ = nw_app.opener().open_url(url.as_str(), None::<&str>);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                tauri::webview::NewWindowResponse::Allow
            })
            .on_download(move |_wv, event| {
                if let tauri::webview::DownloadEvent::Requested { url, .. } = event {
                    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
                    if host.contains("miaulario.unavarra.es") {
                        emit_open_sakai_attachment(&dl_app, &url);
                        return false;
                    }
                }
                true
            });
            main_win
                .add_child(builder, pos, size)
                .map_err(|e| format!("Error creando WebView embebido: {e}"))?
        };

        let target_clone = target_url.to_string();
        let cookie_clone = cookie_header.to_string();
        let _ = webview.with_webview(move |wv| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
            use windows_core::{Interface, HSTRING};
            unsafe {
                if let Ok(core) = wv.controller().CoreWebView2() {
                    if let Ok(core2) = core.cast::<ICoreWebView2_2>() {
                        if let Ok(mgr) = core2.CookieManager() {
                            for pair in cookie_clone.split(';') {
                                if let Some((k, v)) = pair.trim().split_once('=') {
                                    let name = k.trim();
                                    let val = v.trim();
                                    if !name.is_empty() && !val.is_empty() {
                                        let h_name = HSTRING::from(name);
                                        let h_domain = HSTRING::from("miaulario.unavarra.es");
                                        let h_path = HSTRING::from("/");
                                        if let Ok(cookie) = mgr.CreateCookie(
                                            &h_name,
                                            &HSTRING::from(val),
                                            &h_domain,
                                            &h_path,
                                        ) {
                                            let _ = cookie.SetIsSecure(true);
                                            if name.eq_ignore_ascii_case("JSESSIONID")
                                                || name.eq_ignore_ascii_case("SAKAISESSIONID")
                                            {
                                                let _ = cookie.SetIsHttpOnly(true);
                                            }
                                            let _ = mgr.AddOrUpdateCookie(&cookie);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    let _ = core.Navigate(&HSTRING::from(&target_clone));
                }
            }
        });
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = cookie_header;
        let parsed: tauri::Url = target_url
            .parse()
            .map_err(|e| format!("URL inválida: {e}"))?;
        if let Some(existing) = app.get_webview(EMBEDDED_ASSIGNMENT_LABEL) {
            let _ = existing.set_position(pos);
            let _ = existing.set_size(size);
            let _ = existing.navigate(parsed);
            let _ = existing.show();
        } else {
            let main_win = app
                .get_window("main")
                .ok_or_else(|| "Ventana principal no encontrada".to_string())?;
            let nav_app = app.clone();
            let nw_app = app.clone();
            let dl_app = app.clone();
            let builder = tauri::webview::WebviewBuilder::new(
                EMBEDDED_ASSIGNMENT_LABEL,
                tauri::WebviewUrl::External(parsed),
            )
            .focused(false)
            .initialization_script(SAKAI_CLEAN_ASSIGNMENT_JS)
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                let scheme = url.scheme();
                if scheme != "http" && scheme != "https" {
                    return true;
                }
                if is_sakai_attachment_url(url) {
                    emit_open_sakai_attachment(&nav_app, url);
                    return false;
                }
                if !is_upna_or_sso_host(url) {
                    let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
                    return false;
                }
                true
            })
            .on_new_window(move |url, _features| {
                if is_sakai_attachment_url(&url) {
                    emit_open_sakai_attachment(&nw_app, &url);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                if !is_upna_or_sso_host(&url) {
                    let _ = nw_app.opener().open_url(url.as_str(), None::<&str>);
                    return tauri::webview::NewWindowResponse::Deny;
                }
                tauri::webview::NewWindowResponse::Allow
            })
            .on_download(move |_wv, event| {
                if let tauri::webview::DownloadEvent::Requested { url, .. } = event {
                    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
                    if host.contains("miaulario.unavarra.es") {
                        emit_open_sakai_attachment(&dl_app, &url);
                        return false;
                    }
                }
                true
            });
            main_win
                .add_child(builder, pos, size)
                .map_err(|e| format!("Error creando WebView embebido: {e}"))?;
        }
        Ok(())
    }
}

#[tauri::command]
async fn open_embedded_assignment_portal(
    app: AppHandle,
    state: State<'_, AppState>,
    site_id: String,
    assignment_id: String,
    fallback_url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (target_url, cookie_header) = assignments::get_authenticated_assignment_web_session(
        &user,
        &pass,
        &site_id,
        &assignment_id,
        &fallback_url,
    )
    .await?;

    open_embedded_sakai_webview(&app, &target_url, &cookie_header, x, y, width, height)
}

#[tauri::command]
async fn open_embedded_citas_portal(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (target_url, cookie_header) = sites::get_authenticated_citas_session(&user, &pass, &url).await?;
    open_embedded_sakai_webview(&app, &target_url, &cookie_header, x, y, width, height)
}

#[tauri::command]
fn update_embedded_assignment_bounds(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    if let Some(wv) = app.get_webview(EMBEDDED_ASSIGNMENT_LABEL) {
        if visible && width > 10.0 && height > 10.0 {
            let _ = wv.set_position(tauri::LogicalPosition::new(x.max(0.0), y.max(0.0)));
            let _ = wv.set_size(tauri::LogicalSize::new(width, height));
            let _ = wv.show();
        } else {
            let _ = wv.hide();
        }
    }
    Ok(())
}

#[tauri::command]
fn hide_embedded_assignment_portal(app: AppHandle) -> Result<(), String> {
    if let Some(wv) = app.get_webview(EMBEDDED_ASSIGNMENT_LABEL) {
        let _ = wv.hide();
    }
    Ok(())
}

#[derive(Debug, Serialize)]
struct InternalMailFoldersPayload {
    site_id: String,
    folders: Vec<InternalMailFolder>,
}

#[tauri::command]
async fn internal_mail_list_folders(
    state: State<'_, AppState>,
    subject_id: i64,
    refresh: bool,
) -> Result<InternalMailFoldersPayload, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let site_id = resolve_subject_root(&state, &subject).await;

    if refresh {
        let (user, pass) = get_active_credentials(&state)?;
        let fetched = internal_mail::fetch_folders(&user, &pass, &site_id).await?;
        state.db.replace_internal_mail_folders(&site_id, &fetched)?;
    }

    let folders = state.db.list_internal_mail_folders(&site_id)?;
    Ok(InternalMailFoldersPayload { site_id, folders })
}

#[tauri::command]
async fn internal_mail_list_messages(
    state: State<'_, AppState>,
    subject_id: i64,
    folder_uuid: String,
    refresh: bool,
) -> Result<Vec<InternalMailMessage>, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let site_id = resolve_subject_root(&state, &subject).await;

    if refresh {
        let (user, pass) = get_active_credentials(&state)?;
        let fetched =
            internal_mail::fetch_folder_messages(&user, &pass, &site_id, &folder_uuid).await?;
        state
            .db
            .replace_internal_mail_messages(&site_id, &folder_uuid, &fetched)?;
    }

    state.db.list_internal_mail_messages(&site_id, &folder_uuid)
}

#[tauri::command]
async fn internal_mail_get_message(
    state: State<'_, AppState>,
    subject_id: i64,
    folder_uuid: String,
    message_id: i64,
) -> Result<InternalMailMessage, String> {
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let site_id = resolve_subject_root(&state, &subject).await;

    let mut msg = state
        .db
        .get_internal_mail_message(&site_id, &folder_uuid, message_id)?
        .ok_or_else(|| "Mensaje no encontrado".to_string())?;

    if let Ok((user, pass)) = get_active_credentials(&state) {
        if !msg.is_read {
            let _ = internal_mail::mark_message_read_remote(&user, &pass, &site_id, message_id).await;
            let _ = state
                .db
                .mark_internal_mail_read(&site_id, &folder_uuid, message_id);
            msg.is_read = true;
        }
        msg.body_html = internal_mail::inline_sakai_images(&user, &pass, &msg.body_html).await;
    } else if !msg.is_read {
        let _ = state
            .db
            .mark_internal_mail_read(&site_id, &folder_uuid, message_id);
        msg.is_read = true;
    }

    Ok(msg)
}

#[tauri::command]
async fn internal_mail_check_new(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let enrolled = state.db.list_subjects(true)?;
    let mut targets = Vec::new();
    for s in enrolled {
        if s.is_hidden {
            continue;
        }
        let site_id = resolve_subject_root(&state, &s).await;
        if !site_id.is_empty() {
            targets.push((s.id, s.name, site_id));
        }
    }

    let newly_found =
        internal_mail::check_new_across_subjects(&state.db, &user, &pass, &targets).await;

    if !newly_found.is_empty() {
        let lang = get_ui_lang(&state);
        if newly_found.len() == 1 {
            let m = &newly_found[0];
            let subj = if m.title.trim().is_empty() {
                match lang {
                    "eu" => "(Gairik gabe)",
                    "en" => "(No subject)",
                    _ => "(Sin asunto)",
                }
            } else {
                m.title.trim()
            };
            let (title, body) = match lang {
                "eu" => (
                    format!("Barne posta berria · {}", m.subject_name),
                    format!("{} — {}", subj, m.authored_by),
                ),
                "en" => (
                    format!("New internal mail · {}", m.subject_name),
                    format!("{} — {}", subj, m.authored_by),
                ),
                _ => (
                    format!("Nuevo correo interno · {}", m.subject_name),
                    format!("{} — {}", subj, m.authored_by),
                ),
            };
            notify_category_if_enabled(
                &app,
                &state,
                NotificationKind::InternalMail,
                &title,
                &body,
                NotificationAction::OpenInternalMail {
                    subject_id: m.subject_id,
                    folder_uuid: m.folder_uuid.clone(),
                    message_id: Some(m.message_id),
                },
            );
        } else {
            let first = &newly_found[0];
            let (title, body) = match lang {
                "eu" => (
                    "Barne postako mezu berriak",
                    format!("{} mezu berri dituzu barne postan.", newly_found.len()),
                ),
                "en" => (
                    "New internal mail messages",
                    format!("You have {} new internal mail messages.", newly_found.len()),
                ),
                _ => (
                    "Nuevos mensajes de correo interno",
                    format!("Tienes {} mensajes nuevos en correo interno.", newly_found.len()),
                ),
            };
            notify_category_if_enabled(
                &app,
                &state,
                NotificationKind::InternalMail,
                title,
                &body,
                NotificationAction::OpenInternalMail {
                    subject_id: first.subject_id,
                    folder_uuid: first.folder_uuid.clone(),
                    message_id: None,
                },
            );
        }
    }

    Ok(newly_found.len())
}

#[tauri::command]
async fn get_subject_citas_url(
    state: State<'_, AppState>,
    subject_id: i64,
) -> Result<Option<String>, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let subject = state
        .db
        .get_subject(subject_id)?
        .ok_or_else(|| "Asignatura no encontrada".to_string())?;
    let site_id = resolve_subject_root(&state, &subject).await;
    sites::fetch_subject_citas_url(&user, &pass, &site_id).await
}

#[tauri::command]
async fn open_citas_portal(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    title: String,
) -> Result<(), String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (target_url, cookie_header) = sites::get_authenticated_citas_session(&user, &pass, &url).await?;
    let win_title = if title.trim().is_empty() {
        "MiAulario — Citas".to_string()
    } else {
        format!("MiAulario — Citas ({})", title.trim())
    };
    open_sakai_portal_window(&app, "citas-portal", &win_title, &target_url, &cookie_header, None)
}

#[tauri::command]
async fn mail_check_new(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MailCheckResult, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let last_uid = state.db.get_max_cached_uid("INBOX").unwrap_or(0);
    let (new_msgs, unread_count) = mail::check_new_inbox_messages(&user, &pass, last_uid).await?;

    if !new_msgs.is_empty() {
        let _ = state.db.upsert_mail_summaries("INBOX", &new_msgs);
        // Only notify if we already had a baseline cache (avoid spamming on first sync)
        if last_uid > 0 {
            let lang = get_ui_lang(&state);
            if new_msgs.len() == 1 {
                let m = &new_msgs[0];
                let (title, body) = match lang {
                    "eu" => (
                        format!("Mezu berria: {}", m.subject),
                        format!("Nork: {}", m.from_addr),
                    ),
                    "en" => (
                        format!("New email: {}", m.subject),
                        format!("From: {}", m.from_addr),
                    ),
                    _ => (
                        format!("Nuevo correo: {}", m.subject),
                        format!("De: {}", m.from_addr),
                    ),
                };
                notify_category_if_enabled(
                    &app,
                    &state,
                    NotificationKind::Mail,
                    &title,
                    &body,
                    NotificationAction::OpenMailMessage {
                        folder: "INBOX".to_string(),
                        uid: m.uid,
                    },
                );
            } else {
                let (title, body) = match lang {
                    "eu" => (
                        "Unibertsitateko mezu berriak",
                        format!("{} mezu berri dituzu sarrera-ontzian.", new_msgs.len()),
                    ),
                    "en" => (
                        "New university emails",
                        format!("You have {} new emails in your inbox.", new_msgs.len()),
                    ),
                    _ => (
                        "Nuevos correos universitarios",
                        format!("Tienes {} correos nuevos en la bandeja de entrada.", new_msgs.len()),
                    ),
                };
                notify_category_if_enabled(
                    &app,
                    &state,
                    NotificationKind::Mail,
                    title,
                    &body,
                    NotificationAction::OpenMailInbox,
                );
            }
        }
    }

    Ok(MailCheckResult {
        new_count: new_msgs.len(),
        unread_count,
    })
}

fn setup_tray(app: &tauri::App, lang: &str) -> Result<(), Box<dyn std::error::Error>> {
    let (show_label, quit_label) = tray_labels(lang);
    let show_item = MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("Recursos UPNA")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                bring_main_window_to_front(app);
            }
            "quit" => {
                spawn_pending_update_if_ready(app, false);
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
                bring_main_window_to_front(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

#[tauri::command]
fn get_update_status(state: State<'_, AppState>) -> UpdateStatus {
    state.update_status.lock().unwrap().clone()
}

#[tauri::command]
fn consume_just_updated(state: State<'_, AppState>) -> Option<JustUpdatedInfo> {
    state.just_updated.lock().unwrap().take()
}

#[tauri::command]
async fn check_for_updates(app: AppHandle, state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    let data_dir = state.db.app_data_dir().to_path_buf();
    let app_clone = app.clone();
    let status = updater::check_and_download_update(&data_dir, move |st| {
        if let Some(s) = app_clone.try_state::<AppState>() {
            *s.update_status.lock().unwrap() = st.clone();
        }
        let _ = app_clone.emit("update-status-changed", &st);
    })
    .await;
    Ok(status)
}

#[derive(Serialize)]
struct ScheduleWeekPayload {
    week_start: String,
    events: Vec<ScheduleEvent>,
    hidden_rules: Vec<HiddenScheduleRule>,
}

#[tauri::command]
fn get_schedule_week(state: State<'_, AppState>, date: String) -> Result<ScheduleWeekPayload, String> {
    let monday = schedule::normalize_week_start(&date)?;
    let week_start = monday.format("%Y-%m-%d").to_string();
    let events = state.db.get_schedule_week(&week_start)?;
    let hidden_rules = state.db.list_hidden_schedule_rules()?;
    Ok(ScheduleWeekPayload {
        week_start,
        events,
        hidden_rules,
    })
}

#[tauri::command]
async fn sync_schedule_week(
    state: State<'_, AppState>,
    date: String,
) -> Result<ScheduleWeekPayload, String> {
    let (user, pass) = get_active_credentials(&state)?;
    let (week_start, events) = schedule::fetch_week_schedule(&user, &pass, &date).await?;
    state.db.save_schedule_week(&week_start, &events)?;
    let hidden_rules = state.db.list_hidden_schedule_rules()?;
    Ok(ScheduleWeekPayload {
        week_start,
        events,
        hidden_rules,
    })
}

#[tauri::command]
fn list_hidden_schedule_rules(
    state: State<'_, AppState>,
) -> Result<Vec<HiddenScheduleRule>, String> {
    state.db.list_hidden_schedule_rules()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn hide_schedule_class(
    state: State<'_, AppState>,
    rule_type: String,
    event_key: String,
    cod_asignatura: String,
    title: String,
    day_of_week: i32,
    start_time: String,
    end_time: String,
    date: String,
    aula: String,
) -> Result<Vec<HiddenScheduleRule>, String> {
    state.db.add_hidden_schedule_rule(
        &rule_type,
        &event_key,
        &cod_asignatura,
        &title,
        day_of_week,
        &start_time,
        &end_time,
        &date,
        &aula,
    )?;
    state.db.list_hidden_schedule_rules()
}

#[tauri::command]
fn unhide_schedule_rule(
    state: State<'_, AppState>,
    id: i64,
) -> Result<Vec<HiddenScheduleRule>, String> {
    state.db.remove_hidden_schedule_rule(id)?;
    state.db.list_hidden_schedule_rules()
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:")) {
        return Err("Esquema de URL no permitido.".to_string());
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| format!("No se pudo abrir el enlace: {e}"))
}

fn spawn_pending_update_if_ready(app: &AppHandle, relaunch: bool) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    if state.update_spawned_on_exit.swap(true, Ordering::SeqCst) {
        return false;
    }
    if updater::apply_pending_update_if_ready(state.db.app_data_dir(), relaunch) {
        true
    } else {
        state.update_spawned_on_exit.store(false, Ordering::SeqCst);
        false
    }
}

#[tauri::command]
fn restart_and_apply_update(app: AppHandle, _state: State<'_, AppState>) -> Result<(), String> {
    if spawn_pending_update_if_ready(&app, true) {
        app.exit(0);
        Ok(())
    } else {
        Err("No hay ninguna actualización descargada lista para instalar.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|a| a == "--minimized") {
                bring_main_window_to_front(app);
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("No se pudo resolver el directorio de datos");

            let just_updated = match updater::handle_startup(&app_data_dir) {
                StartupAction::ExitForUpdate => {
                    std::process::exit(0);
                }
                StartupAction::Continue(info) => info,
            };

            let initial_update_status =
                updater::get_staged_status(&app_data_dir).unwrap_or_default();

            #[cfg(target_os = "windows")]
            register_windows_aumid(&app_data_dir);

            let db = Database::open(&app_data_dir).expect("Error abriendo SQLite");

            // Sync autostart & initial window titlebar theme
            let saved_settings = db.get_user_settings().ok().flatten();
            let saved_theme = saved_settings
                .as_ref()
                .map(|s| {
                    sync_autostart(app.handle(), s.autostart);
                    s.theme.clone()
                })
                .unwrap_or_else(|| "system".to_string());

            let launched_minimized = std::env::args().any(|a| a == "--minimized");
            let should_hide_on_start = launched_minimized
                && saved_settings
                    .as_ref()
                    .map(|s| s.autostart && s.autostart_minimized)
                    .unwrap_or(false);

            let initial_effective = match saved_theme.as_str() {
                "light" => "light",
                "dark" => "dark",
                _ => get_os_app_theme(app.handle()),
            };
            let saved_lang = saved_settings
                .as_ref()
                .map(|s| s.ui_language.clone())
                .unwrap_or_else(|| "es".to_string());

            app.manage(AppState {
                db,
                session_creds: Mutex::new(None),
                cached_academic_year: Mutex::new(None),
                update_status: Mutex::new(initial_update_status),
                just_updated: Mutex::new(just_updated),
                update_spawned_on_exit: AtomicBool::new(false),
                mail_sync_in_progress: AtomicBool::new(false),
            });

            setup_tray(app, &saved_lang)?;
            sync_window_theme(app.handle(), initial_effective);
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
                let _ = window.set_shadow(true);
                let _ = window.with_webview(|webview| {
                    use webview2_com::Microsoft::Web::WebView2::Win32::{
                        ICoreWebView2Settings7,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_BOOKMARKS,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_FIT_PAGE,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_FULL_SCREEN,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_MORE_SETTINGS,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PAGE_LAYOUT,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PAGE_SELECTOR,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PRINT,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_ROTATE,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE_AS,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SEARCH,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_ZOOM_IN,
                        COREWEBVIEW2_PDF_TOOLBAR_ITEMS_ZOOM_OUT,
                    };
                    use windows_core::Interface;
                    unsafe {
                        if let Ok(core) = webview.controller().CoreWebView2() {
                            if let Ok(settings) = core.Settings() {
                                if let Ok(settings7) = settings.cast::<ICoreWebView2Settings7>() {
                                    let all_items = COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PRINT
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE_AS
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_ZOOM_IN
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_ZOOM_OUT
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_ROTATE
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_FIT_PAGE
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PAGE_LAYOUT
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_BOOKMARKS
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PAGE_SELECTOR
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SEARCH
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_FULL_SCREEN
                                        | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_MORE_SETTINGS;
                                    let _ = settings7.SetHiddenPdfToolbarItems(all_items);
                                }
                            }
                        }
                    }
                });
            }
            if should_hide_on_start {
                if let Some(window) = app.get_window("main") {
                    let _ = window.hide();
                }
            }

            // Silent background update checker (5s after start, then every 3 hours)
            let bg_handle = app.handle().clone();
            let bg_data_dir = app_data_dir.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                loop {
                    let emit_handle = bg_handle.clone();
                    let _ = updater::check_and_download_update(&bg_data_dir, move |st| {
                        if let Some(s) = emit_handle.try_state::<AppState>() {
                            *s.update_status.lock().unwrap() = st.clone();
                        }
                        let _ = emit_handle.emit("update-status-changed", &st);
                    })
                    .await;
                    tokio::time::sleep(std::time::Duration::from_secs(3 * 60 * 60)).await;
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Only intercept close for the main window; secondary windows (e.g. assignment-submit)
                // must close and destroy cleanly.
                if window.label() != "main" {
                    return;
                }
                let app_handle = window.app_handle();
                let has_pending_update = window
                    .try_state::<AppState>()
                    .and_then(|s| updater::get_staged_status(s.db.app_data_dir()))
                    .is_some();

                if has_pending_update {
                    // Apply staged update and exit so the installer can replace the binary cleanly
                    if spawn_pending_update_if_ready(app_handle, false) {
                        api.prevent_close();
                        app_handle.exit(0);
                        return;
                    }
                }

                let minimize = window
                    .try_state::<AppState>()
                    .and_then(|s| s.db.get_user_settings().ok().flatten())
                    .map(|s| s.minimize_to_tray)
                    .unwrap_or(true);

                if minimize {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    spawn_pending_update_if_ready(app_handle, false);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_session_state,
            open_external_url,
            login,
            logout,
            verify_stored_credentials,
            update_session_password,
            save_settings,
            pick_download_folder,
            get_print_backend,
            list_system_printers,
            pick_print_output_file,
            print_job_start,
            print_job_add_page,
            print_job_finish,
            print_job_cancel,
            print_pdf_cups,
            list_languages,
            list_subjects,
            sync_subjects,
            update_subject_preferences,
            set_subject_enrolled,
            get_subject_webdav_url,
            list_webdav_dir,
            preview_webdav_file,
            get_webdav_pdf_page_count,
            get_document_state,
            set_subject_last_opened,
            set_pdf_reading_position,
            delete_pdf_reading_position,
            get_pdf_annotations,
            set_pdf_annotations,
            list_system_fonts,
            open_webdav_file_external,
            open_local_file,
            download_webdav_file,
            download_webdav_folder,
            download_webdav_batch,
            misitio_list_dir,
            misitio_preview_file,
            misitio_open_file_external,
            misitio_download_file,
            misitio_download_folder,
            misitio_download_batch,
            misitio_upload_files,
            misitio_upload_folder,
            misitio_create_folder,
            misitio_delete_item,
            misitio_delete_batch,
            misitio_rename_item,
            send_test_notification,
            get_system_theme,
            set_window_theme,
            set_app_language,
            get_database_path,
            mail_get_account_info,
            mail_list_folders,
            mail_list_messages,
            mail_sync_all,
            mail_get_message,
            mail_set_flags,
            mail_set_flags_batch,
            mail_delete_message,
            mail_delete_messages,
            mail_move_messages,
            mail_create_folder,
            mail_rename_folder,
            mail_delete_folder,
            mail_mark_folder_all_read,
            mail_download_attachment,
            mail_pick_attachments,
            mail_send_message,
            mail_check_new,
            announcements_list,
            announcements_list_for_subject,
            announcements_check_new,
            announcements_mark_read,
            announcements_mark_all_read,
            assignments_list,
            assignments_list_for_subject,
            assignments_check_new,
            assignments_mark_seen,
            open_assignment_portal,
            open_embedded_assignment_portal,
            update_embedded_assignment_bounds,
            hide_embedded_assignment_portal,
            preview_sakai_attachment,
            open_sakai_attachment_external,
            download_sakai_attachment,
            open_authenticated_sakai_url,
            get_subject_citas_url,
            open_citas_portal,
            open_embedded_citas_portal,
            internal_mail_list_folders,
            internal_mail_list_messages,
            internal_mail_get_message,
            internal_mail_check_new,
            get_schedule_week,
            sync_schedule_week,
            list_hidden_schedule_rules,
            hide_schedule_class,
            unhide_schedule_rule,
            get_update_status,
            consume_just_updated,
            check_for_updates,
            restart_and_apply_update,
        ])
        .build(tauri::generate_context!())
        .expect("Error construyendo Recursos UPNA");

    app.run(|_app_handle, _event| {
        // Do not spawn the installer on RunEvent::Exit (e.g. Windows shutdown/restart),
        // because Windows terminates child processes during shutdown and would block
        // the pending update from running cleanly on next startup via handle_startup().
    });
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

    #[test]
    fn test_academic_year_for_date_boundaries() {
        assert_eq!(academic_year_for_date(2026, 8), 2025);
        assert_eq!(academic_year_for_date(2026, 9), 2026);
        assert_eq!(academic_year_for_date(2026, 12), 2026);
        assert_eq!(academic_year_for_date(2027, 8), 2026);
        assert_eq!(academic_year_for_date(2027, 9), 2027);
        assert_eq!(academic_year_for_date(2028, 8), 2027);
    }
}
