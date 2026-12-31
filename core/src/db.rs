use crate::crypto;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SCHEMA_SQL: &str = include_str!("../schema.sql");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserSettings {
    pub username: String,
    pub academic_year: i32,
    pub keep_session: bool,
    pub autostart: bool,
    #[serde(default = "default_true")]
    pub autostart_minimized: bool,
    pub minimize_to_tray: bool,
    pub notifications: bool,
    #[serde(default = "default_true")]
    pub notif_downloads: bool,
    #[serde(default = "default_true")]
    pub notif_mail: bool,
    #[serde(default = "default_true")]
    pub notif_announcements: bool,
    #[serde(default)]
    pub notif_announcements_general: bool,
    #[serde(default = "default_true")]
    pub notif_assignments: bool,
    #[serde(default = "default_true")]
    pub notif_due_soon: bool,
    #[serde(default = "default_true")]
    pub notif_internal_mail: bool,
    pub theme: String,
    #[serde(default = "default_ui_language")]
    pub ui_language: String,
    #[serde(default = "default_view_value")]
    pub default_view: String,
    pub download_dir: Option<String>,
    #[serde(default)]
    pub ask_download_location: bool,
    #[serde(default)]
    pub mail_first_name: String,
    #[serde(default)]
    pub mail_last_name: String,
    #[serde(default = "default_mail_domain")]
    pub mail_domain: String,
    #[serde(default)]
    pub mail_signature_enabled: bool,
    #[serde(default)]
    pub mail_signature: String,
}

fn default_true() -> bool {
    true
}

fn default_mail_domain() -> String {
    "e.unavarra.es".to_string()
}

fn default_ui_language() -> String {
    "es".to_string()
}

fn default_view_value() -> String {
    "files".to_string()
}

pub fn normalize_default_view(view: &str) -> &'static str {
    match view.trim().to_ascii_lowercase().as_str() {
        "schedule" => "schedule",
        "misitio" => "misitio",
        "mail" => "mail",
        "announcements" => "announcements",
        "assignments" => "assignments",
        _ => "files",
    }
}

pub fn normalize_ui_language(lang: &str) -> &'static str {
    match lang.trim().to_ascii_lowercase().as_str() {
        "eu" => "eu",
        "en" => "en",
        _ => "es",
    }
}

/// Detects the UPNA mail domain from the username:
/// - `[lastname].[6 digits]` -> student (`e.unavarra.es`)
/// - otherwise (`name.lastname`, `name`, `lastname`, etc.) -> staff/faculty (`unavarra.es`)
pub fn detect_mail_domain(username: &str) -> &'static str {
    let local = username.trim().split('@').next().unwrap_or("").trim();
    if let Some((prefix, suffix)) = local.rsplit_once('.') {
        if !prefix.is_empty()
            && !prefix.contains(char::is_whitespace)
            && suffix.len() == 6
            && suffix.chars().all(|c| c.is_ascii_digit())
        {
            return "e.unavarra.es";
        }
    }
    "unavarra.es"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Language {
    pub code: i32,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Subject {
    pub id: i64,
    pub degree: String,
    pub year_level: i32,
    pub code: String,
    pub name: String,
    pub language_code: i32,
    pub language_name: String,
    pub is_enrolled: bool,
    pub custom_year: Option<i32>,
    #[serde(default)]
    pub site_id: String,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default)]
    pub is_hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubjectLastOpened {
    pub subject_key: String,
    pub rel_path: String,
    pub file_name: String,
    pub opened_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfReadingPosition {
    pub doc_key: String,
    pub page: i32,
    pub total_pages: i32,
    pub progress_pct: Option<i32>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DocumentState {
    pub last_opened: std::collections::HashMap<String, SubjectLastOpened>,
    pub pdf_positions: std::collections::HashMap<String, PdfReadingPosition>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SubjectPreference {
    pub id: i64,
    pub sort_order: i32,
    pub is_hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailFolder {
    pub name: String,
    pub delimiter: Option<String>,
    pub attributes: String,
    pub total_count: u32,
    pub unread_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailAttachmentMeta {
    pub index: usize,
    pub filename: String,
    pub content_type: String,
    pub size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailSummary {
    pub folder: String,
    pub uid: u32,
    pub message_id: Option<String>,
    pub subject: String,
    pub from_addr: String,
    pub to_addr: String,
    pub cc_addr: String,
    pub date_raw: Option<String>,
    pub date_ts: i64,
    pub snippet: String,
    pub is_seen: bool,
    pub is_flagged: bool,
    pub has_attachments: bool,
    pub body_fetched: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailDetail {
    #[serde(flatten)]
    pub summary: MailSummary,
    pub body_text: Option<String>,
    pub body_html: Option<String>,
    pub attachments: Vec<MailAttachmentMeta>,
}

pub struct Database {
    conn: Mutex<Connection>,
    app_data_dir: PathBuf,
}

impl Database {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(app_data_dir)
            .map_err(|e| format!("Error creando directorio de datos: {e}"))?;

        let db_path = app_data_dir.join("recursos_upna.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Error abriendo base de datos SQLite: {e}"))?;

        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("Error inicializando esquema SQLite: {e}"))?;

        // Lightweight migration for existing databases
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN autostart_minimized INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN mail_first_name TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN mail_last_name TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN mail_domain TEXT NOT NULL DEFAULT 'e.unavarra.es'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN mail_signature_enabled INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN mail_signature TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN ui_language TEXT NOT NULL DEFAULT 'es'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN default_view TEXT NOT NULL DEFAULT 'files'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_downloads INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_mail INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE pdf_reading_positions ADD COLUMN progress_pct INTEGER NOT NULL DEFAULT -1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_announcements INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_announcements_general INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_assignments INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_due_soon INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN notif_internal_mail INTEGER NOT NULL DEFAULT 1",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE user_config ADD COLUMN ask_download_location INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE assignments ADD COLUMN due_soon_notified INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE subjects ADD COLUMN site_id TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE subjects ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE subjects ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0",
            [],
        );

        // Seed default languages if table is empty (required by FK on subjects.language_code)
        let lang_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM languages", [], |r| r.get(0))
            .unwrap_or(0);

        if lang_count == 0 {
            let defaults = [(1, "Castellano"), (2, "Euskera"), (3, "Inglés")];
            for (code, name) in defaults {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO languages (code, name) VALUES (?1, ?2)",
                    params![code, name],
                );
            }
        }

        Ok(Self {
            conn: Mutex::new(conn),
            app_data_dir: app_data_dir.to_path_buf(),
        })
    }

    pub fn app_data_dir(&self) -> &Path {
        &self.app_data_dir
    }

    pub fn get_user_settings(&self) -> Result<Option<UserSettings>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT username, academic_year, keep_session, autostart, autostart_minimized,
                    minimize_to_tray, notifications, theme, ui_language, default_view, download_dir,
                    mail_first_name, mail_last_name, mail_domain,
                    mail_signature_enabled, mail_signature,
                    notif_downloads, notif_mail, notif_announcements, notif_announcements_general,
                    notif_assignments, notif_due_soon, notif_internal_mail, ask_download_location
             FROM user_config WHERE id = 1",
            [],
            |row| {
                let username: String = row.get(0)?;
                let detected_domain = detect_mail_domain(&username).to_string();
                Ok(UserSettings {
                    username,
                    academic_year: row.get(1)?,
                    keep_session: row.get::<_, i32>(2)? != 0,
                    autostart: row.get::<_, i32>(3)? != 0,
                    autostart_minimized: row.get::<_, i32>(4)? != 0,
                    minimize_to_tray: row.get::<_, i32>(5)? != 0,
                    notifications: row.get::<_, i32>(6)? != 0,
                    notif_downloads: row.get::<_, i32>(16)? != 0,
                    notif_mail: row.get::<_, i32>(17)? != 0,
                    notif_announcements: row.get::<_, i32>(18)? != 0,
                    notif_announcements_general: row.get::<_, i32>(19)? != 0,
                    notif_assignments: row.get::<_, i32>(20)? != 0,
                    notif_due_soon: row.get::<_, i32>(21)? != 0,
                    notif_internal_mail: row.get::<_, i32>(22)? != 0,
                    theme: row.get(7)?,
                    ui_language: normalize_ui_language(&row.get::<_, String>(8)?).to_string(),
                    default_view: normalize_default_view(&row.get::<_, String>(9)?).to_string(),
                    download_dir: row.get(10)?,
                    ask_download_location: row.get::<_, i32>(23)? != 0,
                    mail_first_name: row.get(11)?,
                    mail_last_name: row.get(12)?,
                    mail_domain: detected_domain,
                    mail_signature_enabled: row.get::<_, i32>(14)? != 0,
                    mail_signature: row.get(15)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Error leyendo configuración: {e}"))
    }

    pub fn get_credentials(&self) -> Result<Option<(String, String)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let row: Option<(String, Vec<u8>)> = conn
            .query_row(
                "SELECT username, password_encrypted FROM user_config WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("Error leyendo credenciales: {e}"))?;

        match row {
            Some((username, enc)) => {
                let password = crypto::decrypt_secret(&self.app_data_dir, &enc)?;
                Ok(Some((username, password)))
            }
            None => Ok(None),
        }
    }

    pub fn save_login(
        &self,
        username: &str,
        password: &str,
        academic_year: i32,
        keep_session: bool,
        ui_language: Option<&str>,
    ) -> Result<UserSettings, String> {
        let encrypted = crypto::encrypt_secret(&self.app_data_dir, password)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let lang = ui_language.map(normalize_ui_language);
        let mail_domain = detect_mail_domain(username);

        if let Some(lang_code) = lang {
            conn.execute(
                "INSERT INTO user_config (id, username, password_encrypted, academic_year, keep_session, ui_language, mail_domain)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET
                    username = excluded.username,
                    password_encrypted = excluded.password_encrypted,
                    academic_year = excluded.academic_year,
                    keep_session = excluded.keep_session,
                    ui_language = excluded.ui_language,
                    mail_domain = excluded.mail_domain,
                    updated_at = CURRENT_TIMESTAMP",
                params![username, encrypted, academic_year, keep_session as i32, lang_code, mail_domain],
            )
            .map_err(|e| format!("Error guardando credenciales: {e}"))?;
        } else {
            conn.execute(
                "INSERT INTO user_config (id, username, password_encrypted, academic_year, keep_session, mail_domain)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                    username = excluded.username,
                    password_encrypted = excluded.password_encrypted,
                    academic_year = excluded.academic_year,
                    keep_session = excluded.keep_session,
                    mail_domain = excluded.mail_domain,
                    updated_at = CURRENT_TIMESTAMP",
                params![username, encrypted, academic_year, keep_session as i32, mail_domain],
            )
            .map_err(|e| format!("Error guardando credenciales: {e}"))?;
        }

        drop(conn);
        self.get_user_settings()?
            .ok_or_else(|| "Error recuperando configuración guardada".to_string())
    }

    pub fn update_ui_language(&self, lang: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let normalized = normalize_ui_language(lang);
        conn.execute(
            "UPDATE user_config SET ui_language = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = 1",
            params![normalized],
        )
        .map_err(|e| format!("Error actualizando idioma: {e}"))?;
        Ok(())
    }

    pub fn update_settings(&self, settings: &UserSettings) -> Result<UserSettings, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let domain = detect_mail_domain(&settings.username);
        let ui_lang = normalize_ui_language(&settings.ui_language);
        let def_view = normalize_default_view(&settings.default_view);
        conn.execute(
            "UPDATE user_config SET
                username = ?1,
                academic_year = ?2,
                keep_session = ?3,
                autostart = ?4,
                autostart_minimized = ?5,
                minimize_to_tray = ?6,
                notifications = ?7,
                theme = ?8,
                ui_language = ?9,
                default_view = ?10,
                download_dir = ?11,
                mail_first_name = ?12,
                mail_last_name = ?13,
                mail_domain = ?14,
                mail_signature_enabled = ?15,
                mail_signature = ?16,
                notif_downloads = ?17,
                notif_mail = ?18,
                notif_announcements = ?19,
                notif_announcements_general = ?20,
                notif_assignments = ?21,
                notif_due_soon = ?22,
                notif_internal_mail = ?23,
                ask_download_location = ?24,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = 1",
            params![
                settings.username,
                settings.academic_year,
                settings.keep_session as i32,
                settings.autostart as i32,
                settings.autostart_minimized as i32,
                settings.minimize_to_tray as i32,
                settings.notifications as i32,
                settings.theme,
                ui_lang,
                def_view,
                settings.download_dir,
                settings.mail_first_name.trim(),
                settings.mail_last_name.trim(),
                domain,
                settings.mail_signature_enabled as i32,
                settings.mail_signature.trim_end(),
                settings.notif_downloads as i32,
                settings.notif_mail as i32,
                settings.notif_announcements as i32,
                settings.notif_announcements_general as i32,
                settings.notif_assignments as i32,
                settings.notif_due_soon as i32,
                settings.notif_internal_mail as i32,
                settings.ask_download_location as i32,
            ],
        )
        .map_err(|e| format!("Error actualizando ajustes: {e}"))?;

        drop(conn);
        self.get_user_settings()?
            .ok_or_else(|| "No existe configuración de usuario".to_string())
    }

    pub fn update_password(&self, new_password: &str) -> Result<(), String> {
        let encrypted = crypto::encrypt_secret(&self.app_data_dir, new_password)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE user_config SET password_encrypted = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = 1",
            params![encrypted],
        )
        .map_err(|e| format!("Error actualizando contraseña: {e}"))?;
        Ok(())
    }

    pub fn clear_session(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM user_config WHERE id = 1", [])
            .map_err(|e| format!("Error cerrando sesión: {e}"))?;
        Ok(())
    }

    pub fn list_languages(&self) -> Result<Vec<Language>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT code, name FROM languages ORDER BY code ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Language {
                    code: r.get(0)?,
                    name: r.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut langs = Vec::new();
        for row in rows {
            langs.push(row.map_err(|e| e.to_string())?);
        }
        Ok(langs)
    }

    pub fn list_subjects(&self, only_enrolled: bool) -> Result<Vec<Subject>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let query = if only_enrolled {
            "SELECT s.id, s.degree, s.year_level, s.code, s.name, s.language_code,
                    COALESCE(l.name, 'Idioma ' || s.language_code), s.is_enrolled, s.custom_year, s.site_id,
                    s.sort_order, s.is_hidden
             FROM subjects s
             LEFT JOIN languages l ON l.code = s.language_code
             WHERE s.is_enrolled = 1 AND s.is_hidden = 0
             ORDER BY s.sort_order ASC, s.name COLLATE NOCASE ASC"
        } else {
            "SELECT s.id, s.degree, s.year_level, s.code, s.name, s.language_code,
                    COALESCE(l.name, 'Idioma ' || s.language_code), s.is_enrolled, s.custom_year, s.site_id,
                    s.sort_order, s.is_hidden
             FROM subjects s
             LEFT JOIN languages l ON l.code = s.language_code
             ORDER BY s.sort_order ASC, s.name COLLATE NOCASE ASC"
        };

        let mut stmt = conn.prepare(query).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Subject {
                    id: r.get(0)?,
                    degree: r.get(1)?,
                    year_level: r.get(2)?,
                    code: r.get(3)?,
                    name: r.get(4)?,
                    language_code: r.get(5)?,
                    language_name: r.get(6)?,
                    is_enrolled: r.get::<_, i32>(7)? != 0,
                    custom_year: r.get(8)?,
                    site_id: r.get::<_, String>(9).unwrap_or_default(),
                    sort_order: r.get::<_, i32>(10).unwrap_or(0),
                    is_hidden: r.get::<_, i32>(11).unwrap_or(0) != 0,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_subject(&self, id: i64) -> Result<Option<Subject>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT s.id, s.degree, s.year_level, s.code, s.name, s.language_code,
                    COALESCE(l.name, 'Idioma ' || s.language_code), s.is_enrolled, s.custom_year, s.site_id,
                    s.sort_order, s.is_hidden
             FROM subjects s
             LEFT JOIN languages l ON l.code = s.language_code
             WHERE s.id = ?1",
            params![id],
            |r| {
                Ok(Subject {
                    id: r.get(0)?,
                    degree: r.get(1)?,
                    year_level: r.get(2)?,
                    code: r.get(3)?,
                    name: r.get(4)?,
                    language_code: r.get(5)?,
                    language_name: r.get(6)?,
                    is_enrolled: r.get::<_, i32>(7)? != 0,
                    custom_year: r.get(8)?,
                    site_id: r.get::<_, String>(9).unwrap_or_default(),
                    sort_order: r.get::<_, i32>(10).unwrap_or(0),
                    is_hidden: r.get::<_, i32>(11).unwrap_or(0) != 0,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Error leyendo asignatura: {e}"))
    }

    /// Replaces the local subject cache with the user's live `course_asig` sites from MiAulario,
    /// preserving any custom `sort_order` and `is_hidden` preferences per `site_id`.
    pub fn sync_sakai_sites(&self, sites: &[crate::sites::SakaiSite]) -> Result<Vec<Subject>, String> {
        if !sites.is_empty() {
            let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut prefs: std::collections::HashMap<String, (i32, i32)> =
                std::collections::HashMap::new();
            let mut max_order: i32 = -1;
            {
                let mut stmt = conn
                    .prepare("SELECT site_id, sort_order, is_hidden FROM subjects WHERE site_id != ''")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i32>(1)?,
                            r.get::<_, i32>(2)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                for row in rows.flatten() {
                    if row.1 > max_order {
                        max_order = row.1;
                    }
                    prefs.insert(row.0, (row.1, row.2));
                }
            }

            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM subjects", [])
                .map_err(|e| format!("Error limpiando asignaturas cacheadas: {e}"))?;
            for site in sites {
                let (sort_order, is_hidden) = match prefs.get(&site.site_id) {
                    Some(&(ord, hid)) => (ord, hid),
                    None => {
                        max_order += 1;
                        (max_order, 0)
                    }
                };
                let lang_name = match site.language_code {
                    1 => "Castellano".to_string(),
                    2 => "Euskera".to_string(),
                    3 => "Inglés".to_string(),
                    n => format!("Idioma {n}"),
                };
                tx.execute(
                    "INSERT OR IGNORE INTO languages (code, name) VALUES (?1, ?2)",
                    params![site.language_code, lang_name],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "INSERT INTO subjects (degree, year_level, code, name, language_code, is_enrolled, custom_year, site_id, sort_order, is_hidden)
                     VALUES (?1, 0, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8)
                     ON CONFLICT(degree, code, language_code) DO UPDATE SET
                        name = excluded.name,
                        is_enrolled = 1,
                        custom_year = excluded.custom_year,
                        site_id = excluded.site_id,
                        sort_order = excluded.sort_order,
                        is_hidden = excluded.is_hidden",
                    params![
                        site.site_id,
                        site.code,
                        site.name,
                        site.language_code,
                        site.academic_year,
                        site.site_id,
                        sort_order,
                        is_hidden,
                    ],
                )
                .map_err(|e| format!("Error guardando asignatura {}: {e}", site.name))?;
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        self.list_subjects(false)
    }

    pub fn update_subject_preferences(&self, prefs: &[SubjectPreference]) -> Result<Vec<Subject>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for p in prefs {
            tx.execute(
                "UPDATE subjects SET sort_order = ?1, is_hidden = ?2 WHERE id = ?3",
                params![p.sort_order, p.is_hidden as i32, p.id],
            )
            .map_err(|e| format!("Error actualizando preferencias de asignatura: {e}"))?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);
        self.list_subjects(false)
    }

    pub fn set_subject_enrolled(&self, id: i64, enrolled: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE subjects SET is_enrolled = ?1 WHERE id = ?2",
            params![enrolled as i32, id],
        )
        .map_err(|e| format!("Error actualizando matrícula: {e}"))?;
        Ok(())
    }

    // --- Mail cache helpers ---

    pub fn save_mail_folders(&self, folders: &[MailFolder]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM mail_folders", [])
            .map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO mail_folders (name, delimiter, attributes, total_count, unread_count, synced_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP)",
                )
                .map_err(|e| e.to_string())?;
            for f in folders {
                stmt.execute(params![
                    f.name,
                    f.delimiter,
                    f.attributes,
                    f.total_count as i64,
                    f.unread_count as i64,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_cached_mail_folders(&self) -> Result<Vec<MailFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT name, delimiter, attributes, total_count, unread_count
                 FROM mail_folders",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(MailFolder {
                    name: r.get(0)?,
                    delimiter: r.get(1)?,
                    attributes: r.get(2)?,
                    total_count: r.get::<_, i64>(3)?.max(0) as u32,
                    unread_count: r.get::<_, i64>(4)?.max(0) as u32,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_cached_mail_folder(&self, folder: &str) -> Result<Option<MailFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT name, delimiter, attributes, total_count, unread_count
             FROM mail_folders WHERE name = ?1",
            params![folder],
            |r| {
                Ok(MailFolder {
                    name: r.get(0)?,
                    delimiter: r.get(1)?,
                    attributes: r.get(2)?,
                    total_count: r.get::<_, i64>(3)?.max(0) as u32,
                    unread_count: r.get::<_, i64>(4)?.max(0) as u32,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn update_mail_folder_counts(
        &self,
        folder: &str,
        total_count: u32,
        unread_count: u32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE mail_folders
             SET total_count = ?1, unread_count = ?2, synced_at = CURRENT_TIMESTAMP
             WHERE name = ?3",
            params![total_count as i64, unread_count as i64, folder],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_mail_summaries(
        &self,
        folder: &str,
        items: &[MailSummary],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO mail_messages (
                        folder, uid, message_id, subject, from_addr, to_addr, cc_addr,
                        date_raw, date_ts, snippet, is_seen, is_flagged, has_attachments
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                     ON CONFLICT(folder, uid) DO UPDATE SET
                        message_id = COALESCE(excluded.message_id, mail_messages.message_id),
                        subject = excluded.subject,
                        from_addr = excluded.from_addr,
                        to_addr = excluded.to_addr,
                        cc_addr = excluded.cc_addr,
                        date_raw = COALESCE(excluded.date_raw, mail_messages.date_raw),
                        date_ts = excluded.date_ts,
                        snippet = CASE
                            WHEN mail_messages.body_fetched = 1 AND length(mail_messages.snippet) > 0
                            THEN mail_messages.snippet
                            ELSE excluded.snippet
                        END,
                        is_seen = excluded.is_seen,
                        is_flagged = excluded.is_flagged,
                        has_attachments = CASE
                            WHEN mail_messages.body_fetched = 1 THEN mail_messages.has_attachments
                            ELSE excluded.has_attachments
                        END",
                )
                .map_err(|e| e.to_string())?;
            for m in items {
                stmt.execute(params![
                    folder,
                    m.uid as i64,
                    m.message_id,
                    m.subject,
                    m.from_addr,
                    m.to_addr,
                    m.cc_addr,
                    m.date_raw,
                    m.date_ts,
                    m.snippet,
                    m.is_seen as i32,
                    m.is_flagged as i32,
                    m.has_attachments as i32,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_cached_mail_messages(
        &self,
        folder: &str,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<MailSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT folder, uid, message_id, subject, from_addr, to_addr, cc_addr,
                        date_raw, date_ts, snippet, is_seen, is_flagged, has_attachments, body_fetched
                 FROM mail_messages
                 WHERE folder = ?1
                 ORDER BY date_ts DESC, uid DESC
                 LIMIT ?2 OFFSET ?3",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![folder, limit as i64, offset as i64], |r| {
                Ok(MailSummary {
                    folder: r.get(0)?,
                    uid: r.get::<_, i64>(1)?.max(0) as u32,
                    message_id: r.get(2)?,
                    subject: r.get(3)?,
                    from_addr: r.get(4)?,
                    to_addr: r.get(5)?,
                    cc_addr: r.get(6)?,
                    date_raw: r.get(7)?,
                    date_ts: r.get(8)?,
                    snippet: r.get(9)?,
                    is_seen: r.get::<_, i32>(10)? != 0,
                    is_flagged: r.get::<_, i32>(11)? != 0,
                    has_attachments: r.get::<_, i32>(12)? != 0,
                    body_fetched: r.get::<_, i32>(13)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn list_all_cached_mail_messages(&self, folder: &str) -> Result<Vec<MailSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT folder, uid, message_id, subject, from_addr, to_addr, cc_addr,
                        date_raw, date_ts, snippet, is_seen, is_flagged, has_attachments, body_fetched
                 FROM mail_messages
                 WHERE folder = ?1
                 ORDER BY date_ts DESC, uid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![folder], |r| {
                Ok(MailSummary {
                    folder: r.get(0)?,
                    uid: r.get::<_, i64>(1)?.max(0) as u32,
                    message_id: r.get(2)?,
                    subject: r.get(3)?,
                    from_addr: r.get(4)?,
                    to_addr: r.get(5)?,
                    cc_addr: r.get(6)?,
                    date_raw: r.get(7)?,
                    date_ts: r.get(8)?,
                    snippet: r.get(9)?,
                    is_seen: r.get::<_, i32>(10)? != 0,
                    is_flagged: r.get::<_, i32>(11)? != 0,
                    has_attachments: r.get::<_, i32>(12)? != 0,
                    body_fetched: r.get::<_, i32>(13)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_cached_uids_for_folder(
        &self,
        folder: &str,
    ) -> Result<std::collections::HashSet<u32>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT uid FROM mail_messages WHERE folder = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![folder], |r| Ok(r.get::<_, i64>(0)?.max(0) as u32))
            .map_err(|e| e.to_string())?;
        let mut out = std::collections::HashSet::new();
        for row in rows {
            out.insert(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn prune_folder_uids_not_in(
        &self,
        folder: &str,
        valid_uids: &std::collections::HashSet<u32>,
    ) -> Result<(), String> {
        let existing = self.get_cached_uids_for_folder(folder)?;
        let stale: Vec<u32> = existing
            .into_iter()
            .filter(|uid| !valid_uids.contains(uid))
            .collect();
        if stale.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("DELETE FROM mail_messages WHERE folder = ?1 AND uid = ?2")
                .map_err(|e| e.to_string())?;
            for uid in stale {
                stmt.execute(params![folder, uid as i64])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn sync_mail_flags_from_server(
        &self,
        folder: &str,
        flags: &[(u32, bool, bool)],
    ) -> Result<(), String> {
        if flags.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "UPDATE mail_messages
                     SET is_seen = ?1, is_flagged = ?2
                     WHERE folder = ?3 AND uid = ?4
                       AND (is_seen != ?1 OR is_flagged != ?2)",
                )
                .map_err(|e| e.to_string())?;
            for &(uid, is_seen, is_flagged) in flags {
                stmt.execute(params![is_seen as i32, is_flagged as i32, folder, uid as i64])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_cached_mail_detail(
        &self,
        folder: &str,
        uid: u32,
    ) -> Result<Option<MailDetail>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT folder, uid, message_id, subject, from_addr, to_addr, cc_addr,
                    date_raw, date_ts, snippet, is_seen, is_flagged, has_attachments, body_fetched,
                    body_text, body_html, attachments_json
             FROM mail_messages
             WHERE folder = ?1 AND uid = ?2",
            params![folder, uid as i64],
            |r| {
                let att_json: Option<String> = r.get(16)?;
                let attachments: Vec<MailAttachmentMeta> = att_json
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_default();
                Ok(MailDetail {
                    summary: MailSummary {
                        folder: r.get(0)?,
                        uid: r.get::<_, i64>(1)?.max(0) as u32,
                        message_id: r.get(2)?,
                        subject: r.get(3)?,
                        from_addr: r.get(4)?,
                        to_addr: r.get(5)?,
                        cc_addr: r.get(6)?,
                        date_raw: r.get(7)?,
                        date_ts: r.get(8)?,
                        snippet: r.get(9)?,
                        is_seen: r.get::<_, i32>(10)? != 0,
                        is_flagged: r.get::<_, i32>(11)? != 0,
                        has_attachments: r.get::<_, i32>(12)? != 0,
                        body_fetched: r.get::<_, i32>(13)? != 0,
                    },
                    body_text: r.get(14)?,
                    body_html: r.get(15)?,
                    attachments,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn save_mail_body(
        &self,
        folder: &str,
        uid: u32,
        body_text: Option<&str>,
        body_html: Option<&str>,
        snippet: &str,
        attachments: &[MailAttachmentMeta],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let att_json = serde_json::to_string(attachments).unwrap_or_else(|_| "[]".to_string());
        let has_att = (!attachments.is_empty()) as i32;
        conn.execute(
            "UPDATE mail_messages
             SET body_fetched = 1,
                 body_text = ?1,
                 body_html = ?2,
                 snippet = ?3,
                 attachments_json = ?4,
                 has_attachments = ?5
             WHERE folder = ?6 AND uid = ?7",
            params![
                body_text,
                body_html,
                snippet,
                att_json,
                has_att,
                folder,
                uid as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_mail_flags_cache_batch(
        &self,
        folder: &str,
        uids: &[u32],
        is_seen: Option<bool>,
        is_flagged: Option<bool>,
    ) -> Result<(), String> {
        if uids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for &uid in uids {
            if let Some(seen) = is_seen {
                tx.execute(
                    "UPDATE mail_messages SET is_seen = ?1 WHERE folder = ?2 AND uid = ?3",
                    params![seen as i32, folder, uid as i64],
                )
                .map_err(|e| e.to_string())?;
            }
            if let Some(flagged) = is_flagged {
                tx.execute(
                    "UPDATE mail_messages SET is_flagged = ?1 WHERE folder = ?2 AND uid = ?3",
                    params![flagged as i32, folder, uid as i64],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_mail_flags_cache(
        &self,
        folder: &str,
        uid: u32,
        is_seen: Option<bool>,
        is_flagged: Option<bool>,
    ) -> Result<(), String> {
        self.update_mail_flags_cache_batch(folder, &[uid], is_seen, is_flagged)
    }

    pub fn delete_mails_from_cache(&self, folder: &str, uids: &[u32]) -> Result<(), String> {
        if uids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for &uid in uids {
            tx.execute(
                "DELETE FROM mail_messages WHERE folder = ?1 AND uid = ?2",
                params![folder, uid as i64],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_mail_from_cache(&self, folder: &str, uid: u32) -> Result<(), String> {
        self.delete_mails_from_cache(folder, &[uid])
    }

    pub fn rename_mail_folder_cache(&self, old_name: &str, new_name: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE mail_messages SET folder = ?1 WHERE folder = ?2",
            params![new_name, old_name],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE mail_folders SET name = ?1 WHERE name = ?2",
            params![new_name, old_name],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_mail_folder_cache(&self, folder: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM mail_messages WHERE folder = ?1", params![folder])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM mail_folders WHERE name = ?1", params![folder])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mark_folder_all_read_cache(&self, folder: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE mail_messages SET is_seen = 1 WHERE folder = ?1",
            params![folder],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE mail_folders SET unread_count = 0 WHERE name = ?1",
            params![folder],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_max_cached_uid(&self, folder: &str) -> Result<u32, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let max_uid: Option<i64> = conn
            .query_row(
                "SELECT MAX(uid) FROM mail_messages WHERE folder = ?1",
                params![folder],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(max_uid.unwrap_or(0).max(0) as u32)
    }

    pub fn clear_mail_cache(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM mail_messages", []);
        let _ = conn.execute("DELETE FROM mail_folders", []);
        Ok(())
    }

    // --- Announcements Cache ---

    pub fn count_cached_announcements(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM announcements", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(cnt.max(0) as usize)
    }

    pub fn count_unread_announcements(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM announcements WHERE is_read = 0",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(cnt.max(0) as usize)
    }

    /// Upserts announcements into SQLite.
    /// - If `mark_initial_as_read` is true (e.g. very first sync), newly inserted rows start as read
    ///   so we don't flood the user with 50 unread badges/notifications on first launch.
    /// - Returns the newly inserted announcements (not previously in SQLite).
    pub fn upsert_announcements(
        &self,
        items: &[crate::announcements::AnnouncementItem],
        mark_initial_as_read: bool,
    ) -> Result<Vec<crate::announcements::AnnouncementItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut newly_added = Vec::new();

        for item in items {
            let (resolved_site_id, resolved_site_title) =
                Self::resolve_site_title_locked(&conn, &item.site_id, &item.id);
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM announcements WHERE id = ?1",
                    params![item.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let att_json = serde_json::to_string(&item.attachments).unwrap_or_else(|_| "[]".to_string());

            if exists.is_some() {
                conn.execute(
                    "UPDATE announcements
                     SET site_id = CASE WHEN ?2 != '' THEN ?2 ELSE site_id END,
                         site_title = CASE WHEN ?3 != '' THEN ?3 ELSE site_title END,
                         title = ?4,
                         body_html = ?5,
                         author = ?6,
                         created_on_ms = ?7,
                         attachments_json = ?8
                     WHERE id = ?1",
                    params![
                        item.id,
                        resolved_site_id,
                        resolved_site_title,
                        item.title,
                        item.body_html,
                        item.author,
                        item.created_on_ms,
                        att_json,
                    ],
                )
                .map_err(|e| e.to_string())?;
            } else {
                let initial_read = if mark_initial_as_read { 1i64 } else { 0i64 };
                conn.execute(
                    "INSERT INTO announcements (
                        id, site_id, site_title, title, body_html, author,
                        created_on_ms, attachments_json, is_read
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        item.id,
                        resolved_site_id,
                        resolved_site_title,
                        item.title,
                        item.body_html,
                        item.author,
                        item.created_on_ms,
                        att_json,
                        initial_read,
                    ],
                )
                .map_err(|e| e.to_string())?;
                let mut cloned = item.clone();
                cloned.site_id = resolved_site_id;
                cloned.site_title = resolved_site_title;
                cloned.is_read = mark_initial_as_read;
                newly_added.push(cloned);
            }
        }

        Ok(newly_added)
    }

    /// Resolves a Sakai site_id (e.g. `2026_0_240305_1`) to the matching subject name in SQLite.
    /// Returns `"General"` if no subject in the database matches.
    fn resolve_site_title_locked(conn: &Connection, site_id: &str, announcement_id: &str) -> (String, String) {
        let effective_site_id = if !site_id.is_empty() && !site_id.starts_with('~') && site_id.contains('_') {
            site_id.to_string()
        } else if let Some((prefix, _)) = announcement_id.split_once(':') {
            let p = prefix.trim();
            if !p.is_empty() && !p.starts_with('~') {
                p.to_string()
            } else {
                site_id.to_string()
            }
        } else {
            site_id.to_string()
        };

        if !effective_site_id.is_empty() {
            if let Ok(Some(name)) = conn
                .query_row(
                    "SELECT name FROM subjects WHERE site_id = ?1 LIMIT 1",
                    params![effective_site_id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
            {
                return (effective_site_id, name);
            }
        }

        let parts: Vec<&str> = effective_site_id.split('_').collect();
        if parts.len() >= 4 {
            let code = parts[2];
            if let Ok(lang_code) = parts[3].parse::<i32>() {
                if let Ok(Some(name)) = conn
                    .query_row(
                        "SELECT name FROM subjects WHERE code = ?1 AND language_code = ?2 ORDER BY is_enrolled DESC, id ASC LIMIT 1",
                        params![code, lang_code],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                {
                    return (effective_site_id, name);
                }
            }
            if let Ok(Some(name)) = conn
                .query_row(
                    "SELECT name FROM subjects WHERE code = ?1 ORDER BY is_enrolled DESC, id ASC LIMIT 1",
                    params![code],
                    |r| r.get::<_, String>(0),
                )
                .optional()
            {
                return (effective_site_id, name);
            }
        }

        (effective_site_id, "GENERAL".to_string())
    }

    pub fn list_announcements(
        &self,
        site_id: Option<&str>,
    ) -> Result<Vec<crate::announcements::AnnouncementItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        let query = if site_id.is_some() {
            "SELECT id, site_id, site_title, title, body_html, author, created_on_ms, attachments_json, is_read
             FROM announcements WHERE site_id = ?1 ORDER BY created_on_ms DESC"
        } else {
            "SELECT id, site_id, site_title, title, body_html, author, created_on_ms, attachments_json, is_read
             FROM announcements ORDER BY created_on_ms DESC"
        };
        let mut stmt = conn.prepare(query).map_err(|e| e.to_string())?;

        let map_row = |r: &rusqlite::Row| -> rusqlite::Result<crate::announcements::AnnouncementItem> {
            let id: String = r.get(0)?;
            let raw_site_id: String = r.get(1)?;
            let att_raw: String = r.get(7)?;
            let attachments = serde_json::from_str(&att_raw).unwrap_or_default();
            let (resolved_site_id, resolved_title) =
                Self::resolve_site_title_locked(&conn, &raw_site_id, &id);
            Ok(crate::announcements::AnnouncementItem {
                id,
                site_id: resolved_site_id,
                site_title: resolved_title,
                title: r.get(3)?,
                body_html: r.get(4)?,
                author: r.get(5)?,
                created_on_ms: r.get(6)?,
                attachments,
                is_read: r.get::<_, i64>(8)? != 0,
            })
        };

        if let Some(sid) = site_id {
            let rows = stmt
                .query_map(params![sid], map_row)
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let rows = stmt.query_map([], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    pub fn mark_announcement_read(&self, id: &str, read: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE announcements SET is_read = ?2 WHERE id = ?1",
            params![id, if read { 1i64 } else { 0i64 }],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mark_all_announcements_read(&self, site_id: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(sid) = site_id {
            conn.execute(
                "UPDATE announcements SET is_read = 1 WHERE site_id = ?1",
                params![sid],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute("UPDATE announcements SET is_read = 1", [])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn clear_announcements_cache(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM announcements", []);
        Ok(())
    }

    // --- Assignments Cache ---

    pub fn count_cached_assignments(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM assignments", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(cnt.max(0) as usize)
    }

    pub fn count_pending_assignments(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        let cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM assignments
                 WHERE submitted = 0 AND ((due_time_ms > 0 AND due_time_ms > ?1) OR (due_time_ms = 0 AND status = 'OPEN'))",
                params![now_ms],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(cnt.max(0) as usize)
    }

    pub fn upsert_assignments(
        &self,
        items: &[crate::assignments::AssignmentItem],
        mark_initial_as_seen: bool,
    ) -> Result<Vec<crate::assignments::AssignmentItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut newly_added = Vec::new();

        for item in items {
            let (resolved_site_id, resolved_site_title) =
                Self::resolve_site_title_locked(&conn, &item.site_id, &item.id);
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM assignments WHERE id = ?1",
                    params![item.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let att_json = serde_json::to_string(&item.attachments).unwrap_or_else(|_| "[]".to_string());

            if exists.is_some() {
                conn.execute(
                    "UPDATE assignments
                     SET site_id = CASE WHEN ?2 != '' THEN ?2 ELSE site_id END,
                         site_title = CASE WHEN ?3 != '' THEN ?3 ELSE site_title END,
                         title = ?4,
                         instructions_html = ?5,
                         status = ?6,
                         open_time_ms = ?7,
                         due_time_ms = ?8,
                         close_time_ms = ?9,
                         submission_status = ?10,
                         submitted = ?11,
                         graded = ?12,
                         grade = ?13,
                         max_grade = ?14,
                         allow_resubmission = ?15,
                         web_url = ?16,
                         attachments_json = ?17
                     WHERE id = ?1",
                    params![
                        item.id,
                        resolved_site_id,
                        resolved_site_title,
                        item.title,
                        item.instructions_html,
                        item.status,
                        item.open_time_ms,
                        item.due_time_ms,
                        item.close_time_ms,
                        item.submission_status,
                        if item.submitted { 1i64 } else { 0i64 },
                        if item.graded { 1i64 } else { 0i64 },
                        item.grade,
                        item.max_grade,
                        if item.allow_resubmission { 1i64 } else { 0i64 },
                        item.web_url,
                        att_json,
                    ],
                )
                .map_err(|e| e.to_string())?;
            } else {
                let initial_seen = if mark_initial_as_seen { 1i64 } else { 0i64 };
                conn.execute(
                    "INSERT INTO assignments (
                        id, site_id, site_title, title, instructions_html, status,
                        open_time_ms, due_time_ms, close_time_ms, submission_status,
                        submitted, graded, grade, max_grade, allow_resubmission,
                        web_url, attachments_json, is_seen
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                    params![
                        item.id,
                        resolved_site_id,
                        resolved_site_title,
                        item.title,
                        item.instructions_html,
                        item.status,
                        item.open_time_ms,
                        item.due_time_ms,
                        item.close_time_ms,
                        item.submission_status,
                        if item.submitted { 1i64 } else { 0i64 },
                        if item.graded { 1i64 } else { 0i64 },
                        item.grade,
                        item.max_grade,
                        if item.allow_resubmission { 1i64 } else { 0i64 },
                        item.web_url,
                        att_json,
                        initial_seen,
                    ],
                )
                .map_err(|e| e.to_string())?;
                let mut cloned = item.clone();
                cloned.site_id = resolved_site_id;
                cloned.site_title = resolved_site_title;
                cloned.is_seen = mark_initial_as_seen;
                newly_added.push(cloned);
            }
        }

        Ok(newly_added)
    }

    pub fn list_assignments(
        &self,
        site_id: Option<&str>,
    ) -> Result<Vec<crate::assignments::AssignmentItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        let query = if site_id.is_some() {
            "SELECT id, site_id, site_title, title, instructions_html, status,
                    open_time_ms, due_time_ms, close_time_ms, submission_status,
                    submitted, graded, grade, max_grade, allow_resubmission,
                    web_url, attachments_json, is_seen
             FROM assignments WHERE site_id = ?1 ORDER BY due_time_ms DESC"
        } else {
            "SELECT id, site_id, site_title, title, instructions_html, status,
                    open_time_ms, due_time_ms, close_time_ms, submission_status,
                    submitted, graded, grade, max_grade, allow_resubmission,
                    web_url, attachments_json, is_seen
             FROM assignments ORDER BY due_time_ms DESC"
        };
        let mut stmt = conn.prepare(query).map_err(|e| e.to_string())?;

        let map_row = |r: &rusqlite::Row| -> rusqlite::Result<crate::assignments::AssignmentItem> {
            let id: String = r.get(0)?;
            let raw_site_id: String = r.get(1)?;
            let att_raw: String = r.get(16)?;
            let attachments = serde_json::from_str(&att_raw).unwrap_or_default();
            let (resolved_site_id, resolved_title) =
                Self::resolve_site_title_locked(&conn, &raw_site_id, &id);
            Ok(crate::assignments::AssignmentItem {
                id,
                site_id: resolved_site_id,
                site_title: resolved_title,
                title: r.get(3)?,
                instructions_html: r.get(4)?,
                status: r.get(5)?,
                open_time_ms: r.get(6)?,
                due_time_ms: r.get(7)?,
                close_time_ms: r.get(8)?,
                submission_status: r.get(9)?,
                submitted: r.get::<_, i64>(10)? != 0,
                graded: r.get::<_, i64>(11)? != 0,
                grade: r.get(12)?,
                max_grade: r.get(13)?,
                allow_resubmission: r.get::<_, i64>(14)? != 0,
                web_url: r.get(15)?,
                attachments,
                is_seen: r.get::<_, i64>(17)? != 0,
            })
        };

        if let Some(sid) = site_id {
            let rows = stmt.query_map(params![sid], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let rows = stmt.query_map([], map_row).map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    pub fn mark_assignment_seen(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE assignments SET is_seen = 1 WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Returns unsubmitted assignments whose `due_time_ms` is within the next 24 hours
    /// and that have not yet triggered a 24h due-soon reminder, atomically marking them notified.
    pub fn claim_due_soon_assignments(&self) -> Result<Vec<crate::assignments::AssignmentItem>, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        let cutoff_ms = now_ms + 24 * 60 * 60 * 1000;

        let mut items = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, site_id, site_title, title, instructions_html, status,
                            open_time_ms, due_time_ms, close_time_ms, submission_status,
                            submitted, graded, grade, max_grade, allow_resubmission,
                            web_url, attachments_json, is_seen
                     FROM assignments
                     WHERE submitted = 0
                       AND due_time_ms > ?1
                       AND due_time_ms <= ?2
                       AND due_soon_notified = 0
                     ORDER BY due_time_ms ASC",
                )
                .map_err(|e| e.to_string())?;

            let rows = stmt
                .query_map(params![now_ms, cutoff_ms], |r| {
                    let id: String = r.get(0)?;
                    let raw_site_id: String = r.get(1)?;
                    let att_raw: String = r.get(16)?;
                    let attachments = serde_json::from_str(&att_raw).unwrap_or_default();
                    let (resolved_site_id, resolved_title) =
                        Self::resolve_site_title_locked(&conn, &raw_site_id, &id);
                    Ok(crate::assignments::AssignmentItem {
                        id,
                        site_id: resolved_site_id,
                        site_title: resolved_title,
                        title: r.get(3)?,
                        instructions_html: r.get(4)?,
                        status: r.get(5)?,
                        open_time_ms: r.get(6)?,
                        due_time_ms: r.get(7)?,
                        close_time_ms: r.get(8)?,
                        submission_status: r.get(9)?,
                        submitted: r.get::<_, i64>(10)? != 0,
                        graded: r.get::<_, i64>(11)? != 0,
                        grade: r.get(12)?,
                        max_grade: r.get(13)?,
                        allow_resubmission: r.get::<_, i64>(14)? != 0,
                        web_url: r.get(15)?,
                        attachments,
                        is_seen: r.get::<_, i64>(17)? != 0,
                    })
                })
                .map_err(|e| e.to_string())?;

            for row in rows {
                items.push(row.map_err(|e| e.to_string())?);
            }
        }

        if !items.is_empty() {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            for item in &items {
                tx.execute(
                    "UPDATE assignments SET due_soon_notified = 1 WHERE id = ?1",
                    params![item.id],
                )
                .map_err(|e| e.to_string())?;
            }
            tx.commit().map_err(|e| e.to_string())?;
        }

        Ok(items)
    }

    pub fn clear_assignments_cache(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM assignments", []);
        Ok(())
    }

    pub fn replace_internal_mail_folders(
        &self,
        site_id: &str,
        folders: &[crate::internal_mail::InternalMailFolder],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM internal_mail_folders WHERE site_id = ?1",
            params![site_id],
        )
        .map_err(|e| e.to_string())?;

        for (idx, f) in folders.iter().enumerate() {
            tx.execute(
                "INSERT INTO internal_mail_folders
                    (site_id, type_uuid, topic_id, title, messages_count, unread_count, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    site_id,
                    f.type_uuid,
                    f.topic_id,
                    f.title,
                    f.messages_count,
                    f.unread_count,
                    idx as i64
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_internal_mail_folders(
        &self,
        site_id: &str,
    ) -> Result<Vec<crate::internal_mail::InternalMailFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT site_id, type_uuid, topic_id, title, messages_count, unread_count
                 FROM internal_mail_folders
                 WHERE site_id = ?1
                 ORDER BY sort_order ASC, topic_id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![site_id], |r| {
                Ok(crate::internal_mail::InternalMailFolder {
                    site_id: r.get(0)?,
                    type_uuid: r.get(1)?,
                    topic_id: r.get(2)?,
                    title: r.get(3)?,
                    messages_count: r.get(4)?,
                    unread_count: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn replace_internal_mail_messages(
        &self,
        site_id: &str,
        folder_uuid: &str,
        msgs: &[crate::internal_mail::InternalMailMessage],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        tx.execute(
            "DELETE FROM internal_mail_messages WHERE site_id = ?1 AND folder_uuid = ?2",
            params![site_id, folder_uuid],
        )
        .map_err(|e| e.to_string())?;

        let mut unread_count: i64 = 0;
        for m in msgs {
            if !m.is_read {
                unread_count += 1;
            }
            let att_json = serde_json::to_string(&m.attachments).unwrap_or_else(|_| "[]".to_string());
            tx.execute(
                "INSERT INTO internal_mail_messages
                    (site_id, folder_uuid, message_id, title, body_html, authored_by, recipients,
                     created_on_ms, last_modified_ms, label, attachments_json, is_read, local_read)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0)",
                params![
                    site_id,
                    folder_uuid,
                    m.message_id,
                    m.title,
                    m.body_html,
                    m.authored_by,
                    m.recipients,
                    m.created_on_ms,
                    m.last_modified_ms,
                    m.label,
                    att_json,
                    if m.is_read { 1i64 } else { 0i64 },
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        let _ = tx.execute(
            "UPDATE internal_mail_folders
             SET messages_count = ?3, unread_count = ?4
             WHERE site_id = ?1 AND type_uuid = ?2",
            params![site_id, folder_uuid, msgs.len() as i64, unread_count],
        );

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_internal_mail_messages(
        &self,
        site_id: &str,
        folder_uuid: &str,
    ) -> Result<Vec<crate::internal_mail::InternalMailMessage>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT site_id, folder_uuid, message_id, title, body_html, authored_by, recipients,
                        created_on_ms, last_modified_ms, label, attachments_json, is_read, local_read
                 FROM internal_mail_messages
                 WHERE site_id = ?1 AND folder_uuid = ?2
                 ORDER BY created_on_ms DESC, message_id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![site_id, folder_uuid], |r| {
                let att_raw: String = r.get(10)?;
                let attachments: Vec<String> = serde_json::from_str(&att_raw).unwrap_or_default();
                let is_read = r.get::<_, i64>(11)? != 0;
                Ok(crate::internal_mail::InternalMailMessage {
                    site_id: r.get(0)?,
                    folder_uuid: r.get(1)?,
                    message_id: r.get(2)?,
                    title: r.get(3)?,
                    body_html: r.get(4)?,
                    authored_by: r.get(5)?,
                    recipients: r.get(6)?,
                    created_on_ms: r.get(7)?,
                    last_modified_ms: r.get(8)?,
                    label: r.get(9)?,
                    attachments,
                    is_read,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_internal_mail_message(
        &self,
        site_id: &str,
        folder_uuid: &str,
        message_id: i64,
    ) -> Result<Option<crate::internal_mail::InternalMailMessage>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT site_id, folder_uuid, message_id, title, body_html, authored_by, recipients,
                    created_on_ms, last_modified_ms, label, attachments_json, is_read, local_read
             FROM internal_mail_messages
             WHERE site_id = ?1 AND folder_uuid = ?2 AND message_id = ?3",
            params![site_id, folder_uuid, message_id],
            |r| {
                let att_raw: String = r.get(10)?;
                let attachments: Vec<String> = serde_json::from_str(&att_raw).unwrap_or_default();
                let is_read = r.get::<_, i64>(11)? != 0;
                Ok(crate::internal_mail::InternalMailMessage {
                    site_id: r.get(0)?,
                    folder_uuid: r.get(1)?,
                    message_id: r.get(2)?,
                    title: r.get(3)?,
                    body_html: r.get(4)?,
                    authored_by: r.get(5)?,
                    recipients: r.get(6)?,
                    created_on_ms: r.get(7)?,
                    last_modified_ms: r.get(8)?,
                    label: r.get(9)?,
                    attachments,
                    is_read,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn mark_internal_mail_read(
        &self,
        site_id: &str,
        folder_uuid: &str,
        message_id: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE internal_mail_messages
             SET is_read = 1, local_read = 0
             WHERE site_id = ?1 AND folder_uuid = ?2 AND message_id = ?3",
            params![site_id, folder_uuid, message_id],
        )
        .map_err(|e| e.to_string())?;
        let unread: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM internal_mail_messages
                 WHERE site_id = ?1 AND folder_uuid = ?2 AND is_read = 0",
                params![site_id, folder_uuid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let _ = conn.execute(
            "UPDATE internal_mail_folders SET unread_count = ?3 WHERE site_id = ?1 AND type_uuid = ?2",
            params![site_id, folder_uuid, unread],
        );
        Ok(())
    }

    pub fn has_internal_mail_baseline(&self, site_id: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        let cnt: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM internal_mail_folders WHERE site_id = ?1",
                params![site_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        cnt > 0
    }

    /// Replaces cached messages for `(site_id, folder_uuid)` and returns newly discovered
    /// unread messages (empty when `is_baseline_seed` is true).
    pub fn replace_internal_mail_messages_and_diff(
        &self,
        site_id: &str,
        folder_uuid: &str,
        msgs: &[crate::internal_mail::InternalMailMessage],
        is_baseline_seed: bool,
    ) -> Result<Vec<crate::internal_mail::InternalMailMessage>, String> {
        let existing_ids: std::collections::HashSet<i64> = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT message_id FROM internal_mail_messages
                     WHERE site_id = ?1 AND folder_uuid = ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![site_id, folder_uuid], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };

        self.replace_internal_mail_messages(site_id, folder_uuid, msgs)?;

        if is_baseline_seed {
            return Ok(Vec::new());
        }

        let newly_unread = msgs
            .iter()
            .filter(|m| !m.is_read && !existing_ids.contains(&m.message_id))
            .cloned()
            .collect();
        Ok(newly_unread)
    }

    pub fn clear_internal_mail_cache(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM internal_mail_messages", []);
        let _ = conn.execute("DELETE FROM internal_mail_folders", []);
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Horario (SIGMA)
    // -------------------------------------------------------------------------

    pub fn save_schedule_week(
        &self,
        week_start: &str,
        events: &[crate::schedule::ScheduleEvent],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        tx.execute(
            "DELETE FROM schedule_events WHERE week_start = ?1",
            params![week_start],
        )
        .map_err(|e| e.to_string())?;

        for ev in events {
            tx.execute(
                "INSERT OR REPLACE INTO schedule_events
                 (event_key, week_start, date, day_of_week, start_time, end_time, start_raw, end_raw,
                  title, aula, cod_asignatura, class_name, is_holiday, bloc_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    ev.event_key,
                    week_start,
                    ev.date,
                    ev.day_of_week,
                    ev.start_time,
                    ev.end_time,
                    ev.start_raw,
                    ev.end_raw,
                    ev.title,
                    ev.aula,
                    ev.cod_asignatura,
                    ev.class_name,
                    if ev.is_holiday { 1 } else { 0 },
                    ev.bloc_id,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_schedule_week(
        &self,
        week_start: &str,
    ) -> Result<Vec<crate::schedule::ScheduleEvent>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT event_key, week_start, date, day_of_week, start_time, end_time,
                        start_raw, end_raw, title, aula, cod_asignatura, class_name,
                        is_holiday, bloc_id
                 FROM schedule_events
                 WHERE week_start = ?1
                 ORDER BY date ASC, start_time ASC, title ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![week_start], |row| {
                Ok(crate::schedule::ScheduleEvent {
                    event_key: row.get(0)?,
                    week_start: row.get(1)?,
                    date: row.get(2)?,
                    day_of_week: row.get(3)?,
                    start_time: row.get(4)?,
                    end_time: row.get(5)?,
                    start_raw: row.get(6)?,
                    end_raw: row.get(7)?,
                    title: row.get(8)?,
                    aula: row.get(9)?,
                    cod_asignatura: row.get(10)?,
                    class_name: row.get(11)?,
                    is_holiday: row.get::<_, i32>(12)? != 0,
                    bloc_id: row.get(13)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn list_hidden_schedule_rules(
        &self,
    ) -> Result<Vec<crate::schedule::HiddenScheduleRule>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, rule_type, event_key, cod_asignatura, title,
                        day_of_week, start_time, end_time, date, aula
                 FROM schedule_hidden_rules
                 ORDER BY id DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(crate::schedule::HiddenScheduleRule {
                    id: row.get(0)?,
                    rule_type: row.get(1)?,
                    event_key: row.get(2)?,
                    cod_asignatura: row.get(3)?,
                    title: row.get(4)?,
                    day_of_week: row.get(5)?,
                    start_time: row.get(6)?,
                    end_time: row.get(7)?,
                    date: row.get(8)?,
                    aula: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_hidden_schedule_rule(
        &self,
        rule_type: &str,
        event_key: &str,
        cod_asignatura: &str,
        title: &str,
        day_of_week: i32,
        start_time: &str,
        end_time: &str,
        date: &str,
        aula: &str,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let normalized_type = if rule_type.eq_ignore_ascii_case("recurring") {
            "recurring"
        } else {
            "single"
        };

        // Avoid duplicate rules
        if normalized_type == "single" {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM schedule_hidden_rules
                     WHERE rule_type = 'single' AND event_key = ?1",
                    params![event_key],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                return Ok(id);
            }
        } else {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM schedule_hidden_rules
                     WHERE rule_type = 'recurring'
                       AND cod_asignatura = ?1
                       AND title = ?2
                       AND day_of_week = ?3
                       AND start_time = ?4
                       AND end_time = ?5",
                    params![cod_asignatura, title, day_of_week, start_time, end_time],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                return Ok(id);
            }
        }

        conn.execute(
            "INSERT INTO schedule_hidden_rules
             (rule_type, event_key, cod_asignatura, title, day_of_week, start_time, end_time, date, aula)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                normalized_type,
                if normalized_type == "single" { event_key } else { "" },
                cod_asignatura,
                title,
                day_of_week,
                start_time,
                end_time,
                date,
                aula,
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(conn.last_insert_rowid())
    }

    pub fn remove_hidden_schedule_rule(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM schedule_hidden_rules WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_schedule_cache(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute("DELETE FROM schedule_events", []);
        Ok(())
    }

    pub fn get_document_state(&self) -> Result<DocumentState, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut last_opened = std::collections::HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT subject_key, rel_path, file_name, opened_at_ms FROM subject_last_opened",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(SubjectLastOpened {
                        subject_key: r.get(0)?,
                        rel_path: r.get(1)?,
                        file_name: r.get(2)?,
                        opened_at_ms: r.get(3)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                last_opened.insert(row.subject_key.clone(), row);
            }
        }

        let mut pdf_positions = std::collections::HashMap::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT doc_key, page, total_pages, progress_pct, updated_at_ms FROM pdf_reading_positions",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let raw_pct: i32 = r.get(3).unwrap_or(-1);
                    Ok(PdfReadingPosition {
                        doc_key: r.get(0)?,
                        page: r.get(1)?,
                        total_pages: r.get(2)?,
                        progress_pct: if raw_pct >= 0 {
                            Some(raw_pct.clamp(0, 100))
                        } else {
                            None
                        },
                        updated_at_ms: r.get(4)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                pdf_positions.insert(row.doc_key.clone(), row);
            }
        }

        Ok(DocumentState {
            last_opened,
            pdf_positions,
        })
    }

    pub fn set_subject_last_opened(
        &self,
        subject_key: &str,
        rel_path: &str,
        file_name: &str,
        opened_at_ms: i64,
    ) -> Result<(), String> {
        let key = subject_key.trim();
        if key.is_empty() || rel_path.trim().is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO subject_last_opened (subject_key, rel_path, file_name, opened_at_ms)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(subject_key) DO UPDATE SET
                rel_path = excluded.rel_path,
                file_name = excluded.file_name,
                opened_at_ms = excluded.opened_at_ms",
            params![key, rel_path, file_name, opened_at_ms],
        )
        .map_err(|e| format!("Error guardando último documento abierto: {e}"))?;
        Ok(())
    }

    pub fn set_pdf_reading_position(
        &self,
        doc_key: &str,
        page: i32,
        total_pages: i32,
        progress_pct: Option<i32>,
        updated_at_ms: i64,
    ) -> Result<(), String> {
        let key = doc_key.trim();
        if key.is_empty() || page < 1 {
            return Ok(());
        }
        let stored_pct = progress_pct.map(|p| p.clamp(0, 100)).unwrap_or(-1);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO pdf_reading_positions (doc_key, page, total_pages, progress_pct, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(doc_key) DO UPDATE SET
                page = excluded.page,
                total_pages = excluded.total_pages,
                progress_pct = excluded.progress_pct,
                updated_at_ms = excluded.updated_at_ms",
            params![key, page, total_pages, stored_pct, updated_at_ms],
        )
        .map_err(|e| format!("Error guardando posición de PDF: {e}"))?;
        // Keep the table bounded to the 500 most recently updated entries
        let _ = conn.execute(
            "DELETE FROM pdf_reading_positions
             WHERE doc_key NOT IN (
                 SELECT doc_key FROM pdf_reading_positions
                 ORDER BY updated_at_ms DESC
                 LIMIT 500
             )",
            [],
        );
        Ok(())
    }

    pub fn delete_pdf_reading_position(&self, doc_key: &str) -> Result<(), String> {
        let key = doc_key.trim();
        if key.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM pdf_reading_positions WHERE doc_key = ?1",
            params![key],
        )
        .map_err(|e| format!("Error eliminando posición de PDF: {e}"))?;
        Ok(())
    }

    pub fn get_pdf_annotations(&self, doc_key: &str) -> Result<Option<String>, String> {
        let key = doc_key.trim();
        if key.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT data_json FROM pdf_annotations WHERE doc_key = ?1",
            params![key],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("Error leyendo anotaciones de PDF: {e}"))
    }

    pub fn set_pdf_annotations(
        &self,
        doc_key: &str,
        data_json: &str,
        updated_at_ms: i64,
    ) -> Result<(), String> {
        let key = doc_key.trim();
        if key.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO pdf_annotations (doc_key, data_json, updated_at_ms)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(doc_key) DO UPDATE SET
                data_json = excluded.data_json,
                updated_at_ms = excluded.updated_at_ms",
            params![key, data_json, updated_at_ms],
        )
        .map_err(|e| format!("Error guardando anotaciones de PDF: {e}"))?;
        Ok(())
    }

    pub fn delete_pdf_annotations(&self, doc_key: &str) -> Result<(), String> {
        let key = doc_key.trim();
        if key.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM pdf_annotations WHERE doc_key = ?1",
            params![key],
        )
        .map_err(|e| format!("Error eliminando anotaciones de PDF: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sync_sakai_sites_and_resolve_title() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "recursos_upna_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);

        let db = Database::open(&tmp_dir).expect("Database::open should succeed");
        let raw_json = r#"{
            "site_collection": [
                {
                    "id": "2026_0_240106_1",
                    "type": "course_asig",
                    "shortDescription": "Estructura de Computadores",
                    "title": "2026_0_240106_1"
                },
                {
                    "id": "upna_general",
                    "type": "project",
                    "shortDescription": "General UPNA"
                }
            ]
        }"#;
        let parsed = crate::sites::parse_course_sites_json(raw_json).expect("parse should succeed");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].site_id, "2026_0_240106_1");
        assert_eq!(parsed[0].name, "Estructura de Computadores");

        let synced = db.sync_sakai_sites(&parsed).expect("sync should succeed");
        assert_eq!(synced.len(), 1);
        assert_eq!(synced[0].site_id, "2026_0_240106_1");
        assert_eq!(synced[0].name, "Estructura de Computadores");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_detect_mail_domain() {
        assert_eq!(detect_mail_domain("garcia.123456"), "e.unavarra.es");
        assert_eq!(detect_mail_domain("iglesias.000123"), "e.unavarra.es");
        assert_eq!(detect_mail_domain("garcia.123456@e.unavarra.es"), "e.unavarra.es");
        assert_eq!(detect_mail_domain("juan.perez"), "unavarra.es");
        assert_eq!(detect_mail_domain("jperez"), "unavarra.es");
        assert_eq!(detect_mail_domain("perez"), "unavarra.es");
        assert_eq!(detect_mail_domain("garcia.12345"), "unavarra.es");
        assert_eq!(detect_mail_domain("garcia.1234567"), "unavarra.es");
        assert_eq!(detect_mail_domain(".123456"), "unavarra.es");
    }

    #[test]
    fn test_document_state_persists_across_reopen_and_subject_resync() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "recursos_upna_docstate_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);

        let raw_json = r#"{
            "site_collection": [
                {
                    "id": "2026_0_240106_1",
                    "type": "course_asig",
                    "shortDescription": "Estructura de Computadores",
                    "title": "2026_0_240106_1"
                }
            ]
        }"#;
        let parsed = crate::sites::parse_course_sites_json(raw_json).expect("parse should succeed");

        {
            let db = Database::open(&tmp_dir).expect("Database::open should succeed");
            let synced1 = db.sync_sakai_sites(&parsed).expect("first sync should succeed");
            let first_id = synced1[0].id;

            db.set_subject_last_opened("2026_0_240106_1", "Tema1/apuntes.pdf", "apuntes.pdf", 1700000000000)
                .expect("set_subject_last_opened should succeed");
            db.set_pdf_reading_position(
                "subj:2026_0_240106_1:Tema1/apuntes.pdf",
                14,
                30,
                Some(47),
                1700000001000,
            )
            .expect("set_pdf_reading_position should succeed");

            // Simulate restart + subject resync (which changes subjects.id)
            let synced2 = db.sync_sakai_sites(&parsed).expect("second sync should succeed");
            assert_ne!(synced2[0].id, first_id);
        }

        // Reopen database from disk (simulates app restart / PC reboot)
        let db = Database::open(&tmp_dir).expect("Database::open reopen should succeed");
        let doc_state = db.get_document_state().expect("get_document_state should succeed");

        let last = doc_state
            .last_opened
            .get("2026_0_240106_1")
            .expect("last opened entry should persist");
        assert_eq!(last.rel_path, "Tema1/apuntes.pdf");
        assert_eq!(last.file_name, "apuntes.pdf");

        let pos = doc_state
            .pdf_positions
            .get("subj:2026_0_240106_1:Tema1/apuntes.pdf")
            .expect("pdf position should persist");
        assert_eq!(pos.page, 14);
        assert_eq!(pos.total_pages, 30);
        assert_eq!(pos.progress_pct, Some(47));

        db.delete_pdf_reading_position("subj:2026_0_240106_1:Tema1/apuntes.pdf")
            .expect("delete should succeed");
        let after_del = db.get_document_state().expect("get_document_state should succeed");
        assert!(!after_del.pdf_positions.contains_key("subj:2026_0_240106_1:Tema1/apuntes.pdf"));

        let sample_annots = r#"{"bookmarks":[{"page":3}],"highlights":[],"notes":[{"id":"n1","page":3,"x":0.2,"y":0.3,"color":"yellow","html":"<b>Hola</b>"}]}"#;
        db.set_pdf_annotations("subj:2026_0_240106_1:Tema1/apuntes.pdf", sample_annots, 1700000002000)
            .expect("set_pdf_annotations should succeed");
        let loaded_annots = db
            .get_pdf_annotations("subj:2026_0_240106_1:Tema1/apuntes.pdf")
            .expect("get_pdf_annotations should succeed");
        assert_eq!(loaded_annots.as_deref(), Some(sample_annots));

        db.delete_pdf_annotations("subj:2026_0_240106_1:Tema1/apuntes.pdf")
            .expect("delete_pdf_annotations should succeed");
        let after_del_annots = db
            .get_pdf_annotations("subj:2026_0_240106_1:Tema1/apuntes.pdf")
            .expect("get_pdf_annotations after delete should succeed");
        assert!(after_del_annots.is_none());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
