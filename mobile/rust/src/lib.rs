use chrono::Datelike;
use recursos_upna_core::{
    announcements,
    assignments,
    db::{self, Database, MailFolder, MailSummary, Subject, SubjectPreference, UserSettings},
    internal_mail,
    mail,
    schedule,
    sites,
    webdav,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;
use tokio::runtime::Runtime;

const MAX_TEMP_CACHE_BYTES: u64 = 500 * 1024 * 1024; // 500 MB

struct MobileState {
    db: Database,
    cache_dir: PathBuf,
    session_creds: Mutex<Option<(String, String)>>,
    cached_academic_year: Mutex<Option<i32>>,
    mail_sync_in_progress: AtomicBool,
}

static RUNTIME: OnceLock<Runtime> = OnceLock::new();
static STATE: OnceLock<MobileState> = OnceLock::new();

fn runtime() -> &'static Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("Failed to create Tokio runtime")
    })
}

fn state() -> Result<&'static MobileState, String> {
    STATE
        .get()
        .ok_or_else(|| "Mobile core not initialized. Call init first.".to_string())
}

fn get_active_credentials(st: &MobileState) -> Result<(String, String), String> {
    if let Ok(guard) = st.session_creds.lock() {
        if let Some(creds) = guard.as_ref() {
            return Ok(creds.clone());
        }
    }
    st.db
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

async fn resolve_academic_year(st: &MobileState) -> i32 {
    if let Ok(guard) = st.cached_academic_year.lock() {
        if let Some(y) = *guard {
            return y;
        }
    }
    if let Some(y) = fetch_roa_academic_year().await {
        if let Ok(mut guard) = st.cached_academic_year.lock() {
            *guard = Some(y);
        }
        return y;
    }
    let now = chrono::Local::now();
    academic_year_for_date(now.year(), now.month())
}

async fn resolve_subject_year(st: &MobileState, subject: &Subject) -> i32 {
    if let Some(y) = subject.custom_year {
        return y;
    }
    resolve_academic_year(st).await
}

async fn resolve_subject_root(st: &MobileState, subject: &Subject) -> String {
    if !subject.site_id.trim().is_empty() {
        return subject.site_id.trim().to_string();
    }
    let year = resolve_subject_year(st, subject).await;
    webdav::subject_root_segment(year, &subject.code, subject.language_code)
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

fn enforce_temp_cache_limit(cache_root: &Path, max_bytes: u64, keep_path: Option<&Path>) {
    let mut files = Vec::new();
    collect_cache_files(cache_root, &mut files);
    let mut total_bytes: u64 = files.iter().map(|(_, size, _)| *size).sum();
    if total_bytes <= max_bytes {
        return;
    }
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

fn resolve_mail_sender(st: &MobileState, user: &str) -> (Option<String>, String) {
    let settings = st.db.get_user_settings().ok().flatten();
    let domain = db::detect_mail_domain(user);
    let sender_email = mail::build_sender_email(user, domain);
    let sender_name = settings.as_ref().and_then(|s| {
        mail::build_sender_display_name(&s.mail_first_name, &s.mail_last_name)
    });
    (sender_name, sender_email)
}

#[derive(Debug, Serialize)]
struct PreviewPayload {
    local_path: String,
    file_name: String,
    extension: String,
    mime_type: String,
    size: u64,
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
struct MailCheckPayload {
    new_count: usize,
    unread_count: u32,
    latest_uid: Option<u32>,
    latest_subject: Option<String>,
    latest_from: Option<String>,
}

fn dispatch(cmd: &str, args: Value) -> Result<Value, String> {
    match cmd {
        "init" => {
            #[derive(Deserialize)]
            struct Args {
                app_data_dir: String,
                cache_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            if STATE.get().is_none() {
                let db = Database::open(Path::new(&a.app_data_dir))?;
                let _ = STATE.set(MobileState {
                    db,
                    cache_dir: PathBuf::from(&a.cache_dir).join("temp_files"),
                    session_creds: Mutex::new(None),
                    cached_academic_year: Mutex::new(None),
                    mail_sync_in_progress: AtomicBool::new(false),
                });
            }
            Ok(json!({ "ready": true }))
        }

        "get_session_state" => {
            let st = state()?;
            let settings = st.db.get_user_settings()?;
            let has_mem = st.session_creds.lock().map(|g| g.is_some()).unwrap_or(false);
            let logged_in = if has_mem {
                true
            } else if let Some(ref s) = settings {
                if s.keep_session {
                    if let Ok(Some(creds)) = st.db.get_credentials() {
                        if let Ok(mut guard) = st.session_creds.lock() {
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
            Ok(json!({ "logged_in": logged_in, "settings": settings }))
        }

        "login" => {
            #[derive(Deserialize)]
            struct Args {
                username: String,
                password: String,
                #[serde(default = "default_true")]
                keep_session: bool,
                #[serde(default = "default_true")]
                verify_connection: bool,
                ui_language: Option<String>,
            }
            fn default_true() -> bool { true }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let user = a.username.trim().to_string();
            if user.is_empty() || a.password.is_empty() {
                let msg = match a.ui_language.as_deref().map(db::normalize_ui_language).unwrap_or("es") {
                    "eu" => "Sartu zure MiAulario erabiltzailea eta pasahitza.",
                    "en" => "Enter your MiAulario username and password.",
                    _ => "Introduce tu usuario y contraseña de MiAulario.",
                };
                return Err(msg.to_string());
            }
            runtime().block_on(async {
                if a.verify_connection {
                    webdav::test_connection(&user, &a.password, None).await?;
                }
                let academic_year = resolve_academic_year(st).await;
                let settings = st.db.save_login(
                    &user,
                    &a.password,
                    academic_year,
                    a.keep_session,
                    a.ui_language.as_deref(),
                )?;
                if let Ok(mut guard) = st.session_creds.lock() {
                    *guard = Some((user, a.password));
                }
                serde_json::to_value(settings).map_err(|e| e.to_string())
            })
        }

        "logout" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(default)]
                clear_saved: bool,
            }
            let a: Args = serde_json::from_value(args).unwrap_or(Args { clear_saved: false });
            let st = state()?;
            if let Ok(mut guard) = st.session_creds.lock() {
                *guard = None;
            }
            announcements::clear_cached_session();
            schedule::clear_cached_session();
            if a.clear_saved {
                st.db.clear_session()?;
                let _ = st.db.clear_announcements_cache();
                let _ = st.db.clear_assignments_cache();
                let _ = st.db.clear_internal_mail_cache();
                let _ = st.db.clear_mail_cache();
                let _ = st.db.clear_schedule_cache();
            }
            Ok(json!(true))
        }

        "verify_stored_credentials" => {
            let st = state()?;
            let Ok((user, pass)) = get_active_credentials(st) else {
                return Ok(json!({ "status": "invalid_credentials", "message": null }));
            };
            let res = runtime().block_on(webdav::check_credentials(&user, &pass));
            match res {
                webdav::AuthCheckResult::Valid => Ok(json!({ "status": "ok", "message": null })),
                webdav::AuthCheckResult::InvalidCredentials => {
                    Ok(json!({ "status": "invalid_credentials", "message": null }))
                }
                webdav::AuthCheckResult::NetworkError(m) => {
                    Ok(json!({ "status": "network_error", "message": m }))
                }
            }
        }

        "update_session_password" => {
            #[derive(Deserialize)]
            struct Args {
                password: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            if a.password.is_empty() {
                return Err("Introduce tu nueva contraseña.".to_string());
            }
            let user = st
                .db
                .get_user_settings()?
                .map(|s| s.username)
                .or_else(|| st.session_creds.lock().ok().and_then(|g| g.as_ref().map(|(u, _)| u.clone())))
                .ok_or_else(|| "No hay usuario configurado.".to_string())?;
            runtime().block_on(webdav::test_connection(&user, &a.password, None))?;
            st.db.update_password(&a.password)?;
            if let Ok(mut guard) = st.session_creds.lock() {
                *guard = Some((user, a.password));
            }
            Ok(json!(true))
        }

        "save_settings" => {
            #[derive(Deserialize)]
            struct Args {
                settings: UserSettings,
                new_password: Option<String>,
            }
            let mut a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            a.settings.academic_year = runtime().block_on(resolve_academic_year(st));
            let updated = st.db.update_settings(&a.settings)?;
            if let Some(pw) = a.new_password {
                if !pw.is_empty() {
                    st.db.update_password(&pw)?;
                    if let Ok(mut guard) = st.session_creds.lock() {
                        *guard = Some((updated.username.clone(), pw));
                    }
                }
            }
            serde_json::to_value(updated).map_err(|e| e.to_string())
        }

        "set_app_language" => {
            #[derive(Deserialize)]
            struct Args {
                lang: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let _ = st.db.update_ui_language(&a.lang);
            Ok(json!(true))
        }

        "list_languages" => {
            let st = state()?;
            serde_json::to_value(st.db.list_languages()?).map_err(|e| e.to_string())
        }

        "list_subjects" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(default)]
                only_enrolled: bool,
            }
            let a: Args = serde_json::from_value(args).unwrap_or(Args { only_enrolled: false });
            let st = state()?;
            serde_json::to_value(st.db.list_subjects(a.only_enrolled)?).map_err(|e| e.to_string())
        }

        "sync_subjects" => {
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let fetched = runtime().block_on(sites::fetch_my_course_sites(&user, &pass))?;
            let synced = st.db.sync_sakai_sites(&fetched)?;
            serde_json::to_value(synced).map_err(|e| e.to_string())
        }

        "update_subject_preferences" => {
            #[derive(Deserialize)]
            struct Args {
                prefs: Vec<SubjectPreference>,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let updated = st.db.update_subject_preferences(&a.prefs)?;
            serde_json::to_value(updated).map_err(|e| e.to_string())
        }

        "set_subject_enrolled" => {
            #[derive(Deserialize)]
            struct Args {
                id: i64,
                enrolled: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            st.db.set_subject_enrolled(a.id, a.enrolled)?;
            Ok(json!(true))
        }

        "list_webdav_dir" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                rel_path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            runtime().block_on(async {
                let root = resolve_subject_root(st, &subject).await;
                let items = webdav::list_directory_for_root(&user, &pass, &root, &a.rel_path).await?;
                serde_json::to_value(items).map_err(|e| e.to_string())
            })
        }

        "preview_webdav_file" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                rel_path: String,
                file_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            runtime().block_on(async {
                let root = resolve_subject_root(st, &subject).await;
                let bytes = webdav::download_file_bytes_for_root(&user, &pass, &root, &a.rel_path).await?;
                let cache_dir = st.cache_dir.join(webdav::sanitize_filename(&subject.code));
                tokio::fs::create_dir_all(&cache_dir)
                    .await
                    .map_err(|e| format!("Error creando caché temporal: {e}"))?;
                let safe_name = webdav::sanitize_filename(&a.file_name);
                let local_path = cache_dir.join(&safe_name);
                tokio::fs::write(&local_path, &bytes)
                    .await
                    .map_err(|e| format!("Error guardando archivo temporal: {e}"))?;
                enforce_temp_cache_limit(&st.cache_dir, MAX_TEMP_CACHE_BYTES, Some(&local_path));

                let extension = local_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                let mime_type = mime_guess::from_path(&local_path)
                    .first_or_octet_stream()
                    .essence_str()
                    .to_string();

                serde_json::to_value(PreviewPayload {
                    local_path: local_path.to_string_lossy().to_string(),
                    file_name: a.file_name,
                    extension,
                    mime_type,
                    size: bytes.len() as u64,
                })
                .map_err(|e| e.to_string())
            })
        }

        "download_webdav_file" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                rel_path: String,
                file_name: String,
                dest_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let safe_name = webdav::sanitize_filename(&a.file_name);
            let dest_path = PathBuf::from(&a.dest_dir)
                .join(webdav::sanitize_filename(&subject.name))
                .join(&safe_name);
            runtime().block_on(async {
                let root = resolve_subject_root(st, &subject).await;
                webdav::download_file_to_path_for_root(&user, &pass, &root, &a.rel_path, &dest_path)
                    .await?;
                Ok(json!(dest_path.to_string_lossy().to_string()))
            })
        }

        "download_webdav_folder" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                rel_path: String,
                folder_name: String,
                dest_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let target_name = if a.folder_name.trim().is_empty() {
                webdav::sanitize_filename(&subject.name)
            } else {
                webdav::sanitize_filename(&a.folder_name)
            };
            let dest = PathBuf::from(&a.dest_dir).join(target_name);
            runtime().block_on(async {
                let root = resolve_subject_root(st, &subject).await;
                let summary =
                    webdav::download_folder_recursive_for_root(&user, &pass, &root, &a.rel_path, &dest)
                        .await?;
                serde_json::to_value(summary).map_err(|e| e.to_string())
            })
        }

        "misitio_list_dir" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            runtime().block_on(async {
                let items = webdav::list_directory_for_root(&user, &pass, &root, &a.rel_path).await?;
                serde_json::to_value(items).map_err(|e| e.to_string())
            })
        }

        "misitio_preview_file" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
                file_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            runtime().block_on(async {
                let bytes = webdav::download_file_bytes_for_root(&user, &pass, &root, &a.rel_path).await?;
                let cache_dir = st.cache_dir.join("_misitio");
                tokio::fs::create_dir_all(&cache_dir)
                    .await
                    .map_err(|e| format!("Error creando caché temporal: {e}"))?;
                let safe_name = webdav::sanitize_filename(&a.file_name);
                let local_path = cache_dir.join(&safe_name);
                tokio::fs::write(&local_path, &bytes)
                    .await
                    .map_err(|e| format!("Error guardando archivo temporal: {e}"))?;
                enforce_temp_cache_limit(&st.cache_dir, MAX_TEMP_CACHE_BYTES, Some(&local_path));
                let extension = local_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                let mime_type = mime_guess::from_path(&local_path)
                    .first_or_octet_stream()
                    .essence_str()
                    .to_string();
                serde_json::to_value(PreviewPayload {
                    local_path: local_path.to_string_lossy().to_string(),
                    file_name: a.file_name,
                    extension,
                    mime_type,
                    size: bytes.len() as u64,
                })
                .map_err(|e| e.to_string())
            })
        }

        "misitio_download_file" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
                file_name: String,
                dest_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            let safe_name = webdav::sanitize_filename(&a.file_name);
            let dest_path = PathBuf::from(&a.dest_dir).join("MiSitio").join(&safe_name);
            runtime().block_on(async {
                webdav::download_file_to_path_for_root(&user, &pass, &root, &a.rel_path, &dest_path).await?;
                Ok(json!(dest_path.to_string_lossy().to_string()))
            })
        }

        "misitio_download_folder" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
                folder_name: String,
                dest_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            let target_name = if a.folder_name.trim().is_empty() {
                "MiSitio".to_string()
            } else {
                webdav::sanitize_filename(&a.folder_name)
            };
            let dest = PathBuf::from(&a.dest_dir).join(target_name);
            runtime().block_on(async {
                let summary =
                    webdav::download_folder_recursive_for_root(&user, &pass, &root, &a.rel_path, &dest)
                        .await?;
                serde_json::to_value(summary).map_err(|e| e.to_string())
            })
        }

        "misitio_upload_files" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
                local_paths: Vec<String>,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            runtime().block_on(async {
                let mut count = 0usize;
                for p in a.local_paths {
                    webdav::upload_local_file_for_root(&user, &pass, &root, &a.rel_path, Path::new(&p)).await?;
                    count += 1;
                }
                Ok(json!(count))
            })
        }

        "misitio_upload_folder" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
                local_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            runtime().block_on(async {
                let summary = webdav::upload_local_folder_recursive_for_root(
                    &user,
                    &pass,
                    &root,
                    &a.rel_path,
                    Path::new(&a.local_dir),
                )
                .await?;
                serde_json::to_value(summary).map_err(|e| e.to_string())
            })
        }

        "misitio_create_folder" => {
            #[derive(Deserialize)]
            struct Args {
                parent_rel_path: String,
                folder_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            let clean_name = a.folder_name.trim().trim_matches('/');
            if clean_name.is_empty() {
                return Err("El nombre de la carpeta no puede estar vacío.".to_string());
            }
            let clean_parent = a.parent_rel_path.trim_matches('/');
            let target = if clean_parent.is_empty() {
                clean_name.to_string()
            } else {
                format!("{clean_parent}/{clean_name}")
            };
            runtime().block_on(webdav::create_folder_for_root(&user, &pass, &root, &target, false))?;
            Ok(json!(true))
        }

        "misitio_delete_item" => {
            #[derive(Deserialize)]
            struct Args {
                rel_path: String,
                is_dir: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            runtime().block_on(webdav::delete_item_for_root(&user, &pass, &root, &a.rel_path, a.is_dir))?;
            Ok(json!(true))
        }

        "misitio_rename_item" => {
            #[derive(Deserialize)]
            struct Args {
                old_rel_path: String,
                new_rel_path: String,
                is_dir: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let root = webdav::misitio_root_segment(&user);
            runtime().block_on(webdav::rename_item_for_root(
                &user,
                &pass,
                &root,
                &a.old_rel_path,
                &a.new_rel_path,
                a.is_dir,
            ))?;
            Ok(json!(true))
        }

        "mail_get_account_info" => {
            let st = state()?;
            let (user, _) = get_active_credentials(st)?;
            let (sender_name, sender_email) = resolve_mail_sender(st, &user);
            let sender_display = match &sender_name {
                Some(n) => format!("{n} <{sender_email}>"),
                None => sender_email.clone(),
            };
            serde_json::to_value(MailAccountInfo {
                sender_name,
                sender_email,
                sender_display,
                imap_host: mail::IMAP_HOST.to_string(),
                imap_port: mail::IMAP_PORT,
                smtp_host: mail::SMTP_HOST.to_string(),
                smtp_port: mail::SMTP_PORT,
            })
            .map_err(|e| e.to_string())
        }

        "mail_list_folders" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).unwrap_or(Args { refresh: false });
            let st = state()?;
            if !a.refresh {
                let cached = st.db.list_cached_mail_folders()?;
                if !cached.is_empty() {
                    return serde_json::to_value(cached).map_err(|e| e.to_string());
                }
            }
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(async {
                let folders = mail::list_folders(&user, &pass).await?;
                st.db.save_mail_folders(&folders)?;
                serde_json::to_value(folders).map_err(|e| e.to_string())
            })
        }

        "mail_list_messages" => {
            #[derive(Deserialize)]
            struct Args {
                folder: String,
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            if !a.refresh {
                let messages = st.db.list_all_cached_mail_messages(&a.folder)?;
                let folder_meta = st.db.get_cached_mail_folder(&a.folder).ok().flatten();
                let total_count = folder_meta
                    .as_ref()
                    .map(|f| f.total_count)
                    .unwrap_or(messages.len() as u32)
                    .max(messages.len() as u32);
                let unread_count = folder_meta
                    .as_ref()
                    .map(|f| f.unread_count)
                    .unwrap_or_else(|| messages.iter().filter(|m| !m.is_seen).count() as u32);
                return Ok(json!({
                    "messages": messages,
                    "total_count": total_count,
                    "unread_count": unread_count,
                    "has_more": false,
                }));
            }
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(async {
                let cached_uids = st.db.get_cached_uids_for_folder(&a.folder).unwrap_or_default();
                let stats = mail::sync_folder_complete(&user, &pass, &a.folder, &cached_uids, |batch, _, _| {
                    if !batch.is_empty() {
                        let _ = st.db.upsert_mail_summaries(&a.folder, &batch);
                    }
                })
                .await?;
                let _ = st.db.prune_folder_uids_not_in(&a.folder, &stats.server_uids);
                let _ = st.db.sync_mail_flags_from_server(&a.folder, &stats.server_flags);
                let _ = st.db.update_mail_folder_counts(&a.folder, stats.total_count, stats.unread_count);
                let messages = st.db.list_all_cached_mail_messages(&a.folder)?;
                Ok(json!({
                    "messages": messages,
                    "total_count": stats.total_count,
                    "unread_count": stats.unread_count,
                    "has_more": false,
                }))
            })
        }

        "mail_sync_all" => {
            let st = state()?;
            if st.mail_sync_in_progress.swap(true, Ordering::SeqCst) {
                return Ok(json!(true));
            }
            let res = (|| -> Result<Value, String> {
                let (user, pass) = get_active_credentials(st)?;
                runtime().block_on(async {
                    let _ = mail::sync_all_folders(
                        &user,
                        &pass,
                        |folder| st.db.get_cached_uids_for_folder(folder).unwrap_or_default(),
                        |folders| {
                            let _ = st.db.save_mail_folders(folders);
                        },
                        |folder, batch, _, _, _, _| {
                            if !batch.is_empty() {
                                let _ = st.db.upsert_mail_summaries(folder, &batch);
                            }
                        },
                        |folder, stats, _, _| {
                            let _ = st.db.prune_folder_uids_not_in(folder, &stats.server_uids);
                            let _ = st.db.sync_mail_flags_from_server(folder, &stats.server_flags);
                            let _ = st.db.update_mail_folder_counts(
                                folder,
                                stats.total_count,
                                stats.unread_count,
                            );
                        },
                    )
                    .await?;
                    Ok(json!(true))
                })
            })();
            st.mail_sync_in_progress.store(false, Ordering::SeqCst);
            res
        }

        "mail_get_message" => {
            #[derive(Deserialize)]
            struct Args {
                folder: String,
                uid: u32,
                #[serde(default = "default_true")]
                mark_seen: bool,
            }
            fn default_true() -> bool { true }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let cached = st.db.get_cached_mail_detail(&a.folder, a.uid)?;
            if let Some(mut detail) = cached.clone() {
                if detail.summary.body_fetched {
                    if a.mark_seen && !detail.summary.is_seen {
                        let _ = runtime().block_on(mail::set_message_flags(
                            &user,
                            &pass,
                            &a.folder,
                            a.uid,
                            Some(true),
                            None,
                        ));
                        let _ = st.db.update_mail_flags_cache(&a.folder, a.uid, Some(true), None);
                        detail.summary.is_seen = true;
                    }
                    return serde_json::to_value(detail).map_err(|e| e.to_string());
                }
            }
            runtime().block_on(async {
                let parsed = mail::fetch_message_body(&user, &pass, &a.folder, a.uid, a.mark_seen).await?;
                st.db.save_mail_body(
                    &a.folder,
                    a.uid,
                    parsed.body_text.as_deref(),
                    parsed.body_html.as_deref(),
                    &parsed.snippet,
                    &parsed.attachments,
                )?;
                if a.mark_seen {
                    let _ = st.db.update_mail_flags_cache(&a.folder, a.uid, Some(true), None);
                }
                if let Some(detail) = st.db.get_cached_mail_detail(&a.folder, a.uid)? {
                    return serde_json::to_value(detail).map_err(|e| e.to_string());
                }
                let fallback_summary = cached.map(|c| c.summary).unwrap_or(MailSummary {
                    folder: a.folder,
                    uid: a.uid,
                    message_id: None,
                    subject: "(Sin asunto)".to_string(),
                    from_addr: String::new(),
                    to_addr: String::new(),
                    cc_addr: String::new(),
                    date_raw: None,
                    date_ts: 0,
                    snippet: String::new(),
                    is_seen: a.mark_seen,
                    is_flagged: false,
                    has_attachments: false,
                    body_fetched: true,
                });
                let merged = mail::merge_cached_detail(fallback_summary, parsed);
                serde_json::to_value(merged).map_err(|e| e.to_string())
            })
        }

        "mail_set_flags_batch" => {
            #[derive(Deserialize)]
            struct Args {
                folder: String,
                uids: Vec<u32>,
                seen: Option<bool>,
                flagged: Option<bool>,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(mail::set_messages_flags(
                &user,
                &pass,
                &a.folder,
                &a.uids,
                a.seen,
                a.flagged,
            ))?;
            for &uid in &a.uids {
                let _ = st.db.update_mail_flags_cache(&a.folder, uid, a.seen, a.flagged);
            }
            Ok(json!(true))
        }

        "mail_delete_messages" => {
            #[derive(Deserialize)]
            struct Args {
                folder: String,
                uids: Vec<u32>,
                #[serde(default)]
                permanent: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let folders = st.db.list_cached_mail_folders().unwrap_or_default();
            let trash = find_special_folder(&folders, "trash");
            runtime().block_on(mail::delete_messages(
                &user,
                &pass,
                &a.folder,
                &a.uids,
                trash.as_deref(),
                a.permanent,
            ))?;
            st.db.delete_mails_from_cache(&a.folder, &a.uids)?;
            Ok(json!(true))
        }

        "mail_move_messages" => {
            #[derive(Deserialize)]
            struct Args {
                from_folder: String,
                to_folder: String,
                uids: Vec<u32>,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(mail::move_messages(
                &user,
                &pass,
                &a.from_folder,
                &a.to_folder,
                &a.uids,
            ))?;
            st.db.delete_mails_from_cache(&a.from_folder, &a.uids)?;
            Ok(json!(true))
        }

        "mail_create_folder" => {
            #[derive(Deserialize)]
            struct Args {
                folder_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(async {
                mail::create_folder(&user, &pass, &a.folder_name).await?;
                let folders = mail::list_folders(&user, &pass).await?;
                st.db.save_mail_folders(&folders)?;
                serde_json::to_value(folders).map_err(|e| e.to_string())
            })
        }

        "mail_rename_folder" => {
            #[derive(Deserialize)]
            struct Args {
                old_name: String,
                new_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(async {
                mail::rename_folder(&user, &pass, &a.old_name, &a.new_name).await?;
                let _ = st.db.rename_mail_folder_cache(&a.old_name, &a.new_name);
                let folders = mail::list_folders(&user, &pass).await?;
                st.db.save_mail_folders(&folders)?;
                serde_json::to_value(folders).map_err(|e| e.to_string())
            })
        }

        "mail_delete_folder" => {
            #[derive(Deserialize)]
            struct Args {
                folder_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(async {
                mail::delete_folder(&user, &pass, &a.folder_name).await?;
                let _ = st.db.delete_mail_folder_cache(&a.folder_name);
                let folders = mail::list_folders(&user, &pass).await?;
                st.db.save_mail_folders(&folders)?;
                serde_json::to_value(folders).map_err(|e| e.to_string())
            })
        }

        "mail_mark_folder_all_read" => {
            #[derive(Deserialize)]
            struct Args {
                folder: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(mail::mark_folder_all_read(&user, &pass, &a.folder))?;
            let _ = st.db.mark_folder_all_read_cache(&a.folder);
            Ok(json!(true))
        }

        "mail_download_attachment" => {
            #[derive(Deserialize)]
            struct Args {
                folder: String,
                uid: u32,
                attachment_index: usize,
                dest_dir: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            runtime().block_on(async {
                let (filename, bytes) = mail::fetch_attachment_bytes(
                    &user,
                    &pass,
                    &a.folder,
                    a.uid,
                    a.attachment_index,
                )
                .await?;
                let safe_name = filename.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
                let dir = PathBuf::from(&a.dest_dir);
                let _ = std::fs::create_dir_all(&dir);
                let dest = dir.join(&safe_name);
                std::fs::write(&dest, &bytes)
                    .map_err(|e| format!("Error guardando adjunto: {e}"))?;
                Ok(json!(dest.to_string_lossy().to_string()))
            })
        }

        "mail_send_message" => {
            #[derive(Deserialize)]
            struct Args {
                to: String,
                #[serde(default)]
                cc: String,
                subject: String,
                body: String,
                in_reply_to: Option<String>,
                #[serde(default)]
                attachment_paths: Vec<String>,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let (from_name, from_email) = resolve_mail_sender(st, &user);
            let folders = st.db.list_cached_mail_folders().unwrap_or_default();
            let sent = find_special_folder(&folders, "sent");
            runtime().block_on(mail::send_message(
                &user,
                &pass,
                mail::SendMailRequest {
                    from_name,
                    from_email,
                    to: a.to,
                    cc: a.cc,
                    subject: a.subject,
                    body: a.body,
                    in_reply_to: a.in_reply_to,
                    attachment_paths: a.attachment_paths,
                },
                sent.as_deref(),
            ))?;
            Ok(json!(true))
        }

        "mail_check_new" => {
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let last_uid = st.db.get_max_cached_uid("INBOX").unwrap_or(0);
            runtime().block_on(async {
                let (new_msgs, unread_count) =
                    mail::check_new_inbox_messages(&user, &pass, last_uid).await?;
                if !new_msgs.is_empty() {
                    let _ = st.db.upsert_mail_summaries("INBOX", &new_msgs);
                }
                let latest = new_msgs.first();
                let should_notify = last_uid > 0 && !new_msgs.is_empty();
                serde_json::to_value(MailCheckPayload {
                    new_count: if should_notify { new_msgs.len() } else { 0 },
                    unread_count,
                    latest_uid: latest.map(|m| m.uid),
                    latest_subject: latest.map(|m| m.subject.clone()),
                    latest_from: latest.map(|m| m.from_addr.clone()),
                })
                .map_err(|e| e.to_string())
            })
        }

        "announcements_list" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).unwrap_or(Args { refresh: false });
            let st = state()?;
            if a.refresh {
                let (user, pass) = get_active_credentials(st)?;
                let had_baseline = st.db.count_cached_announcements().unwrap_or(0) > 0;
                let fetched = runtime()
                    .block_on(announcements::fetch_user_announcements(&user, &pass, 100, 180))?;
                let _ = st.db.upsert_announcements(&fetched, !had_baseline);
            }
            let items = st.db.list_announcements(None)?;
            serde_json::to_value(items).map_err(|e| e.to_string())
        }

        "announcements_list_for_subject" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let site_id = runtime().block_on(resolve_subject_root(st, &subject));
            if a.refresh {
                let (user, pass) = get_active_credentials(st)?;
                let had_baseline = st.db.count_cached_announcements().unwrap_or(0) > 0;
                if let Ok(fetched) = runtime().block_on(announcements::fetch_site_announcements(
                    &user,
                    &pass,
                    &site_id,
                    Some(&subject.name),
                    100,
                    365,
                )) {
                    let _ = st.db.upsert_announcements(&fetched, !had_baseline);
                }
            }
            let items = st.db.list_announcements(Some(&site_id))?;
            Ok(json!({
                "site_id": site_id,
                "site_title": subject.name,
                "items": items,
            }))
        }

        "announcements_check_new" => {
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let had_baseline = st.db.count_cached_announcements().unwrap_or(0) > 0;
            let fetched = runtime()
                .block_on(announcements::fetch_user_announcements(&user, &pass, 60, 90))?;
            let newly_added = st.db.upsert_announcements(&fetched, !had_baseline)?;
            let allow_general = st
                .db
                .get_user_settings()
                .ok()
                .flatten()
                .map(|s| s.notif_announcements_general)
                .unwrap_or(false);
            let notifiable: Vec<&announcements::AnnouncementItem> = newly_added
                .iter()
                .filter(|a| allow_general || !announcements::is_general_announcement(a))
                .collect();
            let unread_count = st.db.count_unread_announcements().unwrap_or(0);
            let latest = notifiable.first().copied();
            Ok(json!({
                "new_count": if had_baseline { notifiable.len() } else { 0 },
                "unread_count": unread_count,
                "latest_id": latest.map(|a| a.id.clone()),
                "latest_site_id": latest.map(|a| a.site_id.clone()),
                "latest_site_title": latest.map(|a| a.site_title.clone()),
                "latest_title": latest.map(|a| a.title.clone()),
            }))
        }

        "announcements_mark_read" => {
            #[derive(Deserialize)]
            struct Args {
                id: String,
                #[serde(default = "default_true_val")]
                read: bool,
            }
            fn default_true_val() -> bool {
                true
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            st.db.mark_announcement_read(&a.id, a.read)?;
            let unread = st.db.count_unread_announcements()?;
            Ok(json!(unread))
        }

        "announcements_mark_all_read" => {
            #[derive(Deserialize)]
            struct Args {
                site_id: Option<String>,
            }
            let a: Args = serde_json::from_value(args).unwrap_or(Args { site_id: None });
            let st = state()?;
            st.db.mark_all_announcements_read(a.site_id.as_deref())?;
            let unread = st.db.count_unread_announcements()?;
            Ok(json!(unread))
        }

        "assignments_list" => {
            #[derive(Deserialize)]
            struct Args {
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).unwrap_or(Args { refresh: false });
            let st = state()?;
            if a.refresh {
                let (user, pass) = get_active_credentials(st)?;
                let had_baseline = st.db.count_cached_assignments().unwrap_or(0) > 0;
                let fetched = runtime().block_on(assignments::fetch_my_assignments(&user, &pass))?;
                let _ = st.db.upsert_assignments(&fetched, !had_baseline);
            }
            let items = st.db.list_assignments(None)?;
            serde_json::to_value(items).map_err(|e| e.to_string())
        }

        "assignments_list_for_subject" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let site_id = runtime().block_on(resolve_subject_root(st, &subject));
            if a.refresh {
                let (user, pass) = get_active_credentials(st)?;
                let had_baseline = st.db.count_cached_assignments().unwrap_or(0) > 0;
                if let Ok(fetched) = runtime().block_on(assignments::fetch_site_assignments(
                    &user,
                    &pass,
                    &site_id,
                    Some(&subject.name),
                )) {
                    let _ = st.db.upsert_assignments(&fetched, !had_baseline);
                }
            }
            let items = st.db.list_assignments(Some(&site_id))?;
            Ok(json!({
                "site_id": site_id,
                "site_title": subject.name,
                "items": items,
            }))
        }

        "assignments_check_new" => {
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let had_baseline = st.db.count_cached_assignments().unwrap_or(0) > 0;
            let fetched = runtime().block_on(assignments::fetch_my_assignments(&user, &pass))?;
            let newly_added = st.db.upsert_assignments(&fetched, !had_baseline)?;
            let due_soon = st.db.claim_due_soon_assignments().unwrap_or_default();
            let pending_count = st.db.count_pending_assignments().unwrap_or(0);
            let latest = newly_added.first();
            let due_latest = due_soon.first();
            Ok(json!({
                "new_count": if had_baseline { newly_added.len() } else { 0 },
                "pending_count": pending_count,
                "latest_id": latest.map(|a| a.id.clone()),
                "latest_site_title": latest.map(|a| a.site_title.clone()),
                "latest_title": latest.map(|a| a.title.clone()),
                "due_soon_count": due_soon.len(),
                "due_soon_latest_id": due_latest.map(|a| a.id.clone()),
                "due_soon_latest_site_title": due_latest.map(|a| a.site_title.clone()),
                "due_soon_latest_title": due_latest.map(|a| a.title.clone()),
            }))
        }

        "assignments_mark_seen" => {
            #[derive(Deserialize)]
            struct Args {
                id: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            st.db.mark_assignment_seen(&a.id)?;
            Ok(json!(true))
        }

        "assignment_portal_session" => {
            #[derive(Deserialize)]
            struct Args {
                site_id: String,
                assignment_id: String,
                #[serde(default)]
                fallback_url: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let (url, cookie) = runtime().block_on(
                assignments::get_authenticated_assignment_web_session(
                    &user,
                    &pass,
                    &a.site_id,
                    &a.assignment_id,
                    &a.fallback_url,
                ),
            )?;
            Ok(json!({
                "url": url,
                "cookie": cookie,
            }))
        }

        "download_sakai_attachment" => {
            #[derive(Deserialize)]
            struct Args {
                url: String,
                #[serde(default)]
                file_name: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let (bytes, resolved_name, content_type) = runtime().block_on(
                announcements::download_sakai_url_bytes(&user, &pass, &a.url, &a.file_name),
            )?;
            let cache_dir = st.cache_dir.join("sakai_attachments");
            std::fs::create_dir_all(&cache_dir)
                .map_err(|e| format!("Error creando caché temporal: {e}"))?;
            let safe_name = webdav::sanitize_filename(&resolved_name);
            let local_path = cache_dir.join(&safe_name);
            std::fs::write(&local_path, &bytes)
                .map_err(|e| format!("Error guardando adjunto: {e}"))?;
            enforce_temp_cache_limit(&st.cache_dir, MAX_TEMP_CACHE_BYTES, Some(&local_path));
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
            Ok(json!({
                "local_path": local_path.to_string_lossy().to_string(),
                "file_name": resolved_name,
                "extension": extension,
                "mime_type": mime_type,
                "size": bytes.len() as u64,
            }))
        }

        "internal_mail_list_folders" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let site_id = runtime().block_on(resolve_subject_root(st, &subject));
            if a.refresh {
                let (user, pass) = get_active_credentials(st)?;
                let fetched = runtime()
                    .block_on(internal_mail::fetch_folders(&user, &pass, &site_id))?;
                st.db.replace_internal_mail_folders(&site_id, &fetched)?;
            }
            let folders = st.db.list_internal_mail_folders(&site_id)?;
            Ok(json!({
                "site_id": site_id,
                "folders": folders,
            }))
        }

        "internal_mail_list_messages" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                folder_uuid: String,
                #[serde(default)]
                refresh: bool,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let site_id = runtime().block_on(resolve_subject_root(st, &subject));
            if a.refresh {
                let (user, pass) = get_active_credentials(st)?;
                let fetched = runtime().block_on(internal_mail::fetch_folder_messages(
                    &user,
                    &pass,
                    &site_id,
                    &a.folder_uuid,
                ))?;
                st.db
                    .replace_internal_mail_messages(&site_id, &a.folder_uuid, &fetched)?;
            }
            let msgs = st.db.list_internal_mail_messages(&site_id, &a.folder_uuid)?;
            serde_json::to_value(msgs).map_err(|e| e.to_string())
        }

        "internal_mail_get_message" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
                folder_uuid: String,
                message_id: i64,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let site_id = runtime().block_on(resolve_subject_root(st, &subject));
            let mut msg = st
                .db
                .get_internal_mail_message(&site_id, &a.folder_uuid, a.message_id)?
                .ok_or_else(|| "Mensaje no encontrado".to_string())?;

            if let Ok((user, pass)) = get_active_credentials(st) {
                if !msg.is_read {
                    let _ = runtime().block_on(internal_mail::mark_message_read_remote(
                        &user,
                        &pass,
                        &site_id,
                        a.message_id,
                    ));
                    let _ = st
                        .db
                        .mark_internal_mail_read(&site_id, &a.folder_uuid, a.message_id);
                    msg.is_read = true;
                }
                msg.body_html = runtime().block_on(internal_mail::inline_sakai_images(
                    &user,
                    &pass,
                    &msg.body_html,
                ));
            } else if !msg.is_read {
                let _ = st
                    .db
                    .mark_internal_mail_read(&site_id, &a.folder_uuid, a.message_id);
                msg.is_read = true;
            }

            serde_json::to_value(msg).map_err(|e| e.to_string())
        }

        "internal_mail_check_new" => {
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let enrolled = st.db.list_subjects(true)?;
            let mut targets = Vec::new();
            for s in enrolled {
                if s.is_hidden {
                    continue;
                }
                let site_id = runtime().block_on(resolve_subject_root(st, &s));
                if !site_id.is_empty() {
                    targets.push((s.id, s.name, site_id));
                }
            }
            let newly_found = runtime().block_on(internal_mail::check_new_across_subjects(
                &st.db, &user, &pass, &targets,
            ));
            let latest = newly_found.first();
            Ok(json!({
                "new_count": newly_found.len(),
                "latest_subject_id": latest.map(|m| m.subject_id),
                "latest_subject_name": latest.map(|m| m.subject_name.clone()),
                "latest_folder_uuid": latest.map(|m| m.folder_uuid.clone()),
                "latest_message_id": latest.map(|m| m.message_id),
                "latest_title": latest.map(|m| m.title.clone()),
                "latest_from": latest.map(|m| m.authored_by.clone()),
            }))
        }

        "get_subject_citas_url" => {
            #[derive(Deserialize)]
            struct Args {
                subject_id: i64,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let subject = st
                .db
                .get_subject(a.subject_id)?
                .ok_or_else(|| "Asignatura no encontrada".to_string())?;
            let url = runtime().block_on(async {
                let site_id = resolve_subject_root(st, &subject).await;
                sites::fetch_subject_citas_url(&user, &pass, &site_id).await
            })?;
            Ok(json!(url))
        }

        "citas_portal_session" => {
            #[derive(Deserialize)]
            struct Args {
                url: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let (url, cookie) = runtime()
                .block_on(sites::get_authenticated_citas_session(&user, &pass, &a.url))?;
            Ok(json!({
                "url": url,
                "cookie": cookie,
            }))
        }

        "get_schedule_week" => {
            #[derive(Deserialize)]
            struct Args {
                date: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let monday = schedule::normalize_week_start(&a.date)?;
            let week_start = monday.format("%Y-%m-%d").to_string();
            let events = st.db.get_schedule_week(&week_start)?;
            let hidden_rules = st.db.list_hidden_schedule_rules()?;
            Ok(json!({
                "week_start": week_start,
                "events": events,
                "hidden_rules": hidden_rules,
            }))
        }

        "sync_schedule_week" => {
            #[derive(Deserialize)]
            struct Args {
                date: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            let (user, pass) = get_active_credentials(st)?;
            let (week_start, events) =
                runtime().block_on(schedule::fetch_week_schedule(&user, &pass, &a.date))?;
            st.db.save_schedule_week(&week_start, &events)?;
            let hidden_rules = st.db.list_hidden_schedule_rules()?;
            Ok(json!({
                "week_start": week_start,
                "events": events,
                "hidden_rules": hidden_rules,
            }))
        }

        "list_hidden_schedule_rules" => {
            let st = state()?;
            let rules = st.db.list_hidden_schedule_rules()?;
            Ok(json!(rules))
        }

        "hide_schedule_class" => {
            #[derive(Deserialize)]
            struct Args {
                rule_type: String,
                event_key: String,
                cod_asignatura: String,
                title: String,
                day_of_week: i32,
                start_time: String,
                end_time: String,
                date: String,
                aula: String,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            st.db.add_hidden_schedule_rule(
                &a.rule_type,
                &a.event_key,
                &a.cod_asignatura,
                &a.title,
                a.day_of_week,
                &a.start_time,
                &a.end_time,
                &a.date,
                &a.aula,
            )?;
            let rules = st.db.list_hidden_schedule_rules()?;
            Ok(json!(rules))
        }

        "unhide_schedule_rule" => {
            #[derive(Deserialize)]
            struct Args {
                id: i64,
            }
            let a: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let st = state()?;
            st.db.remove_hidden_schedule_rule(a.id)?;
            let rules = st.db.list_hidden_schedule_rules()?;
            Ok(json!(rules))
        }

        _ => Err(format!("Unknown command: {cmd}")),
    }
}

#[no_mangle]
pub extern "C" fn rust_invoke(cmd_ptr: *const c_char, args_ptr: *const c_char) -> *mut c_char {
    let response = std::panic::catch_unwind(|| {
        let cmd = if cmd_ptr.is_null() {
            ""
        } else {
            unsafe { CStr::from_ptr(cmd_ptr) }.to_str().unwrap_or("")
        };
        let args_str = if args_ptr.is_null() {
            "{}"
        } else {
            unsafe { CStr::from_ptr(args_ptr) }.to_str().unwrap_or("{}")
        };
        let args_val: Value = serde_json::from_str(args_str).unwrap_or_else(|_| json!({}));
        match dispatch(cmd, args_val) {
            Ok(v) => json!({ "ok": v }).to_string(),
            Err(e) => json!({ "err": e }).to_string(),
        }
    })
    .unwrap_or_else(|_| json!({ "err": "Internal Rust panic" }).to_string());

    CString::new(response)
        .unwrap_or_else(|_| CString::new("{\"err\":\"Invalid UTF-8 response\"}").unwrap())
        .into_raw()
}

#[no_mangle]
pub extern "C" fn rust_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        unsafe {
            let _ = CString::from_raw(ptr);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mobile_ffi_init_and_subjects() {
        let tmp = std::env::temp_dir().join(format!("recursos_upna_mob_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let init_res = dispatch(
            "init",
            json!({
                "app_data_dir": tmp.to_string_lossy(),
                "cache_dir": tmp.join("cache").to_string_lossy(),
            }),
        )
        .expect("init should succeed");
        assert_eq!(init_res["ready"], true);

        let langs = dispatch("list_languages", json!({})).expect("list_languages");
        assert_eq!(langs.as_array().unwrap().len(), 3);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
