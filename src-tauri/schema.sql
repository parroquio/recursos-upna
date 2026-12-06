PRAGMA foreign_keys = ON;

-- Configuración de usuario, sesión y preferencias
CREATE TABLE IF NOT EXISTS user_config (
    id                  INTEGER PRIMARY KEY CHECK (id = 1),
    username            TEXT NOT NULL,
    password_encrypted  BLOB NOT NULL,
    academic_year       INTEGER NOT NULL DEFAULT 2026,
    keep_session        INTEGER NOT NULL DEFAULT 1,
    autostart           INTEGER NOT NULL DEFAULT 1,
    minimize_to_tray    INTEGER NOT NULL DEFAULT 1,
    notifications       INTEGER NOT NULL DEFAULT 1,
    theme               TEXT NOT NULL DEFAULT 'system',
    download_dir        TEXT,
    updated_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Catálogo de idiomas (código usado en la plantilla WebDAV)
CREATE TABLE IF NOT EXISTS languages (
    code                INTEGER PRIMARY KEY,
    name                TEXT NOT NULL UNIQUE
);

-- Catálogo de asignaturas (se rellenará desde el PDF de titulaciones)
CREATE TABLE IF NOT EXISTS subjects (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    degree              TEXT NOT NULL,              -- Carrera
    year_level          INTEGER NOT NULL,           -- Curso (1, 2, 3, 4...)
    code                TEXT NOT NULL,              -- Código de asignatura
    name                TEXT NOT NULL,              -- Nombre de la asignatura
    language_code       INTEGER NOT NULL,           -- Idioma (FK a languages.code)
    is_enrolled         INTEGER NOT NULL DEFAULT 0, -- Visible en la barra lateral
    custom_year         INTEGER,                    -- Opcional: sobreescribe academic_year (4 dígitos)
    FOREIGN KEY (language_code) REFERENCES languages(code) ON UPDATE CASCADE,
    UNIQUE (degree, code, language_code)
);

-- Preparado para futuro cliente de correo IMAP/SMTP
CREATE TABLE IF NOT EXISTS mail_accounts (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    email               TEXT NOT NULL UNIQUE,
    imap_host           TEXT NOT NULL,
    imap_port           INTEGER NOT NULL DEFAULT 993,
    smtp_host           TEXT NOT NULL,
    smtp_port           INTEGER NOT NULL DEFAULT 587,
    password_encrypted  BLOB,
    use_tls             INTEGER NOT NULL DEFAULT 1,
    enabled             INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_subjects_degree_year ON subjects(degree, year_level);
CREATE INDEX IF NOT EXISTS idx_subjects_enrolled ON subjects(is_enrolled);
