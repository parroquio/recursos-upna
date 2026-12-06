use crate::crypto;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SCHEMA_SQL: &str = include_str!("../schema.sql");
const SEED_SUBJECTS_JSON: &str = include_str!("../seed_subjects.json");

#[derive(Debug, Deserialize)]
struct SeedSubject {
    degree: String,
    year_level: i32,
    code: String,
    name: String,
    language_code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserSettings {
    pub username: String,
    pub academic_year: i32,
    pub keep_session: bool,
    pub autostart: bool,
    pub minimize_to_tray: bool,
    pub notifications: bool,
    pub theme: String,
    pub download_dir: Option<String>,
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
}

#[derive(Debug, Clone, Deserialize)]
pub struct NewSubject {
    pub degree: String,
    pub year_level: i32,
    pub code: String,
    pub name: String,
    pub language_code: i32,
    pub is_enrolled: Option<bool>,
    pub custom_year: Option<i32>,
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
        let mut conn = Connection::open(&db_path)
            .map_err(|e| format!("Error abriendo base de datos SQLite: {e}"))?;

        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("Error inicializando esquema SQLite: {e}"))?;

        // Seed default languages if table is empty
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

        // Seed full UPNA catalog (Grados y Másteres) if not yet populated
        let subj_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0))
            .unwrap_or(0);

        if subj_count < 100 {
            let seed_items: Vec<SeedSubject> = serde_json::from_str(SEED_SUBJECTS_JSON)
                .map_err(|e| format!("Error leyendo catálogo integrado de asignaturas: {e}"))?;
            let tx = conn
                .transaction()
                .map_err(|e| format!("Error iniciando transacción de catálogo: {e}"))?;
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT OR IGNORE INTO subjects (degree, year_level, code, name, language_code, is_enrolled)
                         VALUES (?1, ?2, ?3, ?4, ?5, 0)",
                    )
                    .map_err(|e| format!("Error preparando inserción de catálogo: {e}"))?;
                for item in &seed_items {
                    stmt.execute(params![
                        item.degree,
                        item.year_level,
                        item.code,
                        item.name,
                        item.language_code,
                    ])
                    .map_err(|e| format!("Error insertando asignatura {}: {e}", item.code))?;
                }
            }
            tx.commit()
                .map_err(|e| format!("Error confirmando transacción de catálogo: {e}"))?;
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
            "SELECT username, academic_year, keep_session, autostart, minimize_to_tray,
                    notifications, theme, download_dir
             FROM user_config WHERE id = 1",
            [],
            |row| {
                Ok(UserSettings {
                    username: row.get(0)?,
                    academic_year: row.get(1)?,
                    keep_session: row.get::<_, i32>(2)? != 0,
                    autostart: row.get::<_, i32>(3)? != 0,
                    minimize_to_tray: row.get::<_, i32>(4)? != 0,
                    notifications: row.get::<_, i32>(5)? != 0,
                    theme: row.get(6)?,
                    download_dir: row.get(7)?,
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
    ) -> Result<UserSettings, String> {
        let encrypted = crypto::encrypt_secret(&self.app_data_dir, password)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;

        conn.execute(
            "INSERT INTO user_config (id, username, password_encrypted, academic_year, keep_session)
             VALUES (1, ?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET
                username = excluded.username,
                password_encrypted = excluded.password_encrypted,
                academic_year = excluded.academic_year,
                keep_session = excluded.keep_session,
                updated_at = CURRENT_TIMESTAMP",
            params![username, encrypted, academic_year, keep_session as i32],
        )
        .map_err(|e| format!("Error guardando credenciales: {e}"))?;

        drop(conn);
        self.get_user_settings()?
            .ok_or_else(|| "Error recuperando configuración guardada".to_string())
    }

    pub fn update_settings(&self, settings: &UserSettings) -> Result<UserSettings, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE user_config SET
                username = ?1,
                academic_year = ?2,
                keep_session = ?3,
                autostart = ?4,
                minimize_to_tray = ?5,
                notifications = ?6,
                theme = ?7,
                download_dir = ?8,
                updated_at = CURRENT_TIMESTAMP
             WHERE id = 1",
            params![
                settings.username,
                settings.academic_year,
                settings.keep_session as i32,
                settings.autostart as i32,
                settings.minimize_to_tray as i32,
                settings.notifications as i32,
                settings.theme,
                settings.download_dir,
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

    pub fn upsert_language(&self, code: i32, name: &str) -> Result<Vec<Language>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO languages (code, name) VALUES (?1, ?2)
             ON CONFLICT(code) DO UPDATE SET name = excluded.name",
            params![code, name.trim()],
        )
        .map_err(|e| format!("Error guardando idioma: {e}"))?;
        drop(conn);
        self.list_languages()
    }

    pub fn delete_language(&self, code: i32) -> Result<Vec<Language>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM languages WHERE code = ?1", params![code])
            .map_err(|e| format!("No se puede eliminar idioma en uso: {e}"))?;
        drop(conn);
        self.list_languages()
    }

    pub fn list_subjects(&self, only_enrolled: bool) -> Result<Vec<Subject>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let query = if only_enrolled {
            "SELECT s.id, s.degree, s.year_level, s.code, s.name, s.language_code,
                    COALESCE(l.name, 'Idioma ' || s.language_code), s.is_enrolled, s.custom_year
             FROM subjects s
             LEFT JOIN languages l ON l.code = s.language_code
             WHERE s.is_enrolled = 1
             ORDER BY s.year_level ASC, s.name ASC"
        } else {
            "SELECT s.id, s.degree, s.year_level, s.code, s.name, s.language_code,
                    COALESCE(l.name, 'Idioma ' || s.language_code), s.is_enrolled, s.custom_year
             FROM subjects s
             LEFT JOIN languages l ON l.code = s.language_code
             ORDER BY s.degree ASC, s.year_level ASC, s.name ASC"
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
                    COALESCE(l.name, 'Idioma ' || s.language_code), s.is_enrolled, s.custom_year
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
                })
            },
        )
        .optional()
        .map_err(|e| format!("Error leyendo asignatura: {e}"))
    }

    pub fn add_subject(&self, item: &NewSubject) -> Result<Subject, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO subjects (degree, year_level, code, name, language_code, is_enrolled, custom_year)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(degree, code, language_code) DO UPDATE SET
                year_level = excluded.year_level,
                name = excluded.name,
                is_enrolled = excluded.is_enrolled,
                custom_year = excluded.custom_year",
            params![
                item.degree.trim(),
                item.year_level,
                item.code.trim(),
                item.name.trim(),
                item.language_code,
                item.is_enrolled.unwrap_or(true) as i32,
                item.custom_year,
            ],
        )
        .map_err(|e| format!("Error guardando asignatura: {e}"))?;

        let id: i64 = conn
            .query_row(
                "SELECT id FROM subjects WHERE degree = ?1 AND code = ?2 AND language_code = ?3",
                params![item.degree.trim(), item.code.trim(), item.language_code],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        drop(conn);
        self.get_subject(id)?
            .ok_or_else(|| "Asignatura no encontrada tras guardar".to_string())
    }

    pub fn bulk_upsert_subjects(&self, items: &[NewSubject]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        for item in items {
            tx.execute(
                "INSERT INTO subjects (degree, year_level, code, name, language_code, is_enrolled, custom_year)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(degree, code, language_code) DO UPDATE SET
                    year_level = excluded.year_level,
                    name = excluded.name",
                params![
                    item.degree.trim(),
                    item.year_level,
                    item.code.trim(),
                    item.name.trim(),
                    item.language_code,
                    item.is_enrolled.unwrap_or(false) as i32,
                    item.custom_year,
                ],
            )
            .map_err(|e| format!("Error importando asignatura {}: {e}", item.code))?;
            count += 1;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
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

    pub fn delete_subject(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM subjects WHERE id = ?1", params![id])
            .map_err(|e| format!("Error eliminando asignatura: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_seed_catalog_loads_cleanly() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "recursos_upna_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);

        let db = Database::open(&tmp_dir).expect("Database::open should succeed");
        let subjects = db.list_subjects(false).expect("list_subjects should succeed");
        assert_eq!(subjects.len(), 3501, "Expected 3501 seeded UPNA subjects");
        assert!(
            subjects.iter().all(|s| s.language_code == 1),
            "All seeded subjects should default to language_code = 1"
        );

        let mut degrees: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for s in &subjects {
            degrees.insert(&s.degree);
        }
        assert_eq!(degrees.len(), 95, "Expected 95 UPNA degrees (Grados + Másteres)");

        // Re-opening must be idempotent
        drop(db);
        let db2 = Database::open(&tmp_dir).expect("Re-opening DB should succeed");
        let subjects2 = db2.list_subjects(false).expect("list_subjects 2 should succeed");
        assert_eq!(subjects2.len(), 3501);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
