PRAGMA foreign_keys = ON;

-- Configuración de usuario, sesión y preferencias
CREATE TABLE IF NOT EXISTS user_config (
    id                  INTEGER PRIMARY KEY CHECK (id = 1),
    username            TEXT NOT NULL,
    password_encrypted  BLOB NOT NULL,
    academic_year       INTEGER NOT NULL DEFAULT 2026,
    keep_session        INTEGER NOT NULL DEFAULT 1,
    autostart           INTEGER NOT NULL DEFAULT 1,
    autostart_minimized INTEGER NOT NULL DEFAULT 1,
    minimize_to_tray    INTEGER NOT NULL DEFAULT 1,
    notifications       INTEGER NOT NULL DEFAULT 1,
    notif_downloads     INTEGER NOT NULL DEFAULT 1,
    notif_mail          INTEGER NOT NULL DEFAULT 1,
    notif_announcements INTEGER NOT NULL DEFAULT 1,
    notif_assignments   INTEGER NOT NULL DEFAULT 1,
    notif_due_soon      INTEGER NOT NULL DEFAULT 1,
    notif_internal_mail INTEGER NOT NULL DEFAULT 1,
    theme               TEXT NOT NULL DEFAULT 'system',
    ui_language         TEXT NOT NULL DEFAULT 'es',
    default_view        TEXT NOT NULL DEFAULT 'files',
    download_dir        TEXT,
    ask_download_location INTEGER NOT NULL DEFAULT 0,
    mail_first_name     TEXT NOT NULL DEFAULT '',
    mail_last_name      TEXT NOT NULL DEFAULT '',
    mail_domain         TEXT NOT NULL DEFAULT 'e.unavarra.es',
    mail_signature_enabled INTEGER NOT NULL DEFAULT 0,
    mail_signature      TEXT NOT NULL DEFAULT '',
    updated_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Catálogo de idiomas
CREATE TABLE IF NOT EXISTS languages (
    code                INTEGER PRIMARY KEY,
    name                TEXT NOT NULL UNIQUE
);

-- Asignaturas sincronizadas desde MiAulario (Sakai course_asig)
CREATE TABLE IF NOT EXISTS subjects (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    degree              TEXT NOT NULL,              -- Carrera / curso
    year_level          INTEGER NOT NULL,           -- Curso (1, 2, 3, 4...)
    code                TEXT NOT NULL,              -- Código de asignatura
    name                TEXT NOT NULL,              -- Nombre de la asignatura (shortDescription)
    language_code       INTEGER NOT NULL,           -- Idioma (FK a languages.code)
    is_enrolled         INTEGER NOT NULL DEFAULT 0, -- Visible en la barra lateral
    custom_year         INTEGER,                    -- Opcional: sobreescribe academic_year (4 dígitos)
    site_id             TEXT NOT NULL DEFAULT '',   -- ID exacto del sitio en MiAulario (ej. 2026_0_240106_1)
    sort_order          INTEGER NOT NULL DEFAULT 0, -- Orden personalizado por el usuario
    is_hidden           INTEGER NOT NULL DEFAULT 0, -- Oculta por el usuario
    FOREIGN KEY (language_code) REFERENCES languages(code) ON UPDATE CASCADE,
    UNIQUE (degree, code, language_code)
);

-- Parámetros IMAP/SMTP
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

-- Carpetas IMAP cacheadas
CREATE TABLE IF NOT EXISTS mail_folders (
    name                TEXT PRIMARY KEY,
    delimiter           TEXT,
    attributes          TEXT NOT NULL DEFAULT '',
    total_count         INTEGER NOT NULL DEFAULT 0,
    unread_count        INTEGER NOT NULL DEFAULT 0,
    synced_at           TEXT
);

-- Mensajes de correo cacheados en local
CREATE TABLE IF NOT EXISTS mail_messages (
    folder              TEXT NOT NULL,
    uid                 INTEGER NOT NULL,
    message_id          TEXT,
    subject             TEXT NOT NULL DEFAULT '',
    from_addr           TEXT NOT NULL DEFAULT '',
    to_addr             TEXT NOT NULL DEFAULT '',
    cc_addr             TEXT NOT NULL DEFAULT '',
    date_raw            TEXT,
    date_ts             INTEGER NOT NULL DEFAULT 0,
    snippet             TEXT NOT NULL DEFAULT '',
    is_seen             INTEGER NOT NULL DEFAULT 0,
    is_flagged          INTEGER NOT NULL DEFAULT 0,
    has_attachments     INTEGER NOT NULL DEFAULT 0,
    body_fetched        INTEGER NOT NULL DEFAULT 0,
    body_text           TEXT,
    body_html           TEXT,
    attachments_json    TEXT,
    PRIMARY KEY (folder, uid)
);

-- Anuncios de MiAulario (Sakai) cacheados en local
CREATE TABLE IF NOT EXISTS announcements (
    id                  TEXT PRIMARY KEY,
    site_id             TEXT NOT NULL DEFAULT '',
    site_title          TEXT NOT NULL DEFAULT '',
    title               TEXT NOT NULL DEFAULT '',
    body_html           TEXT NOT NULL DEFAULT '',
    author              TEXT NOT NULL DEFAULT '',
    created_on_ms       INTEGER NOT NULL DEFAULT 0,
    attachments_json    TEXT NOT NULL DEFAULT '[]',
    is_read             INTEGER NOT NULL DEFAULT 0,
    first_seen_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Tareas de MiAulario (Sakai) cacheadas en local
CREATE TABLE IF NOT EXISTS assignments (
    id                  TEXT PRIMARY KEY,
    site_id             TEXT NOT NULL DEFAULT '',
    site_title          TEXT NOT NULL DEFAULT '',
    title               TEXT NOT NULL DEFAULT '',
    instructions_html   TEXT NOT NULL DEFAULT '',
    status              TEXT NOT NULL DEFAULT 'OPEN',
    open_time_ms        INTEGER NOT NULL DEFAULT 0,
    due_time_ms         INTEGER NOT NULL DEFAULT 0,
    close_time_ms       INTEGER NOT NULL DEFAULT 0,
    submission_status   TEXT NOT NULL DEFAULT '',
    submitted           INTEGER NOT NULL DEFAULT 0,
    graded              INTEGER NOT NULL DEFAULT 0,
    grade               TEXT,
    max_grade           TEXT,
    allow_resubmission  INTEGER NOT NULL DEFAULT 0,
    web_url             TEXT NOT NULL DEFAULT '',
    attachments_json    TEXT NOT NULL DEFAULT '[]',
    is_seen             INTEGER NOT NULL DEFAULT 0,
    due_soon_notified   INTEGER NOT NULL DEFAULT 0,
    first_seen_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_subjects_degree_year ON subjects(degree, year_level);
CREATE INDEX IF NOT EXISTS idx_subjects_enrolled ON subjects(is_enrolled);
CREATE INDEX IF NOT EXISTS idx_mail_messages_folder_date ON mail_messages(folder, date_ts DESC, uid DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_date ON announcements(created_on_ms DESC);
CREATE INDEX IF NOT EXISTS idx_announcements_site ON announcements(site_id, created_on_ms DESC);
CREATE INDEX IF NOT EXISTS idx_assignments_due ON assignments(due_time_ms DESC);
CREATE INDEX IF NOT EXISTS idx_assignments_site ON assignments(site_id, due_time_ms DESC);

-- Carpetas de Correo interno de MiAulario (Sakai msgcntr) cacheadas por asignatura
CREATE TABLE IF NOT EXISTS internal_mail_folders (
    site_id             TEXT NOT NULL,
    type_uuid           TEXT NOT NULL,
    topic_id            INTEGER NOT NULL DEFAULT 0,
    title               TEXT NOT NULL DEFAULT '',
    messages_count      INTEGER NOT NULL DEFAULT 0,
    unread_count        INTEGER NOT NULL DEFAULT 0,
    sort_order          INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (site_id, type_uuid)
);

-- Mensajes de Correo interno de MiAulario cacheados por asignatura y carpeta
CREATE TABLE IF NOT EXISTS internal_mail_messages (
    site_id             TEXT NOT NULL,
    folder_uuid         TEXT NOT NULL,
    message_id          INTEGER NOT NULL,
    title               TEXT NOT NULL DEFAULT '',
    body_html           TEXT NOT NULL DEFAULT '',
    authored_by         TEXT NOT NULL DEFAULT '',
    recipients          TEXT NOT NULL DEFAULT '',
    created_on_ms       INTEGER NOT NULL DEFAULT 0,
    last_modified_ms    INTEGER NOT NULL DEFAULT 0,
    label               TEXT NOT NULL DEFAULT '',
    attachments_json    TEXT NOT NULL DEFAULT '[]',
    is_read             INTEGER NOT NULL DEFAULT 0,
    local_read          INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (site_id, folder_uuid, message_id)
);

CREATE INDEX IF NOT EXISTS idx_internal_mail_msgs_folder ON internal_mail_messages(site_id, folder_uuid, created_on_ms DESC, message_id DESC);

-- Horario de SIGMA cacheado por semana (lunes YYYY-MM-DD)
CREATE TABLE IF NOT EXISTS schedule_events (
    event_key           TEXT PRIMARY KEY,
    week_start          TEXT NOT NULL,
    date                TEXT NOT NULL,
    day_of_week         INTEGER NOT NULL,
    start_time          TEXT NOT NULL,
    end_time            TEXT NOT NULL,
    start_raw           TEXT NOT NULL,
    end_raw             TEXT NOT NULL,
    title               TEXT NOT NULL,
    aula                TEXT NOT NULL DEFAULT '',
    cod_asignatura      TEXT NOT NULL DEFAULT '',
    class_name          TEXT NOT NULL DEFAULT '',
    is_holiday          INTEGER NOT NULL DEFAULT 0,
    bloc_id             INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_schedule_events_week ON schedule_events(week_start, date, start_time);

-- Reglas de clases ocultas por el usuario (puntual o recurrente por asignatura+día+franja)
CREATE TABLE IF NOT EXISTS schedule_hidden_rules (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_type           TEXT NOT NULL, -- 'single' | 'recurring'
    event_key           TEXT NOT NULL DEFAULT '',
    cod_asignatura      TEXT NOT NULL DEFAULT '',
    title               TEXT NOT NULL DEFAULT '',
    day_of_week         INTEGER NOT NULL DEFAULT 0,
    start_time          TEXT NOT NULL DEFAULT '',
    end_time            TEXT NOT NULL DEFAULT '',
    date                TEXT NOT NULL DEFAULT '',
    aula                TEXT NOT NULL DEFAULT ''
);

-- Último documento abierto por asignatura (clave estable por site_id o código)
CREATE TABLE IF NOT EXISTS subject_last_opened (
    subject_key         TEXT PRIMARY KEY,
    rel_path            TEXT NOT NULL,
    file_name           TEXT NOT NULL DEFAULT '',
    opened_at_ms        INTEGER NOT NULL DEFAULT 0
);

-- Progreso de lectura de PDFs (página actual y porcentaje por documento)
CREATE TABLE IF NOT EXISTS pdf_reading_positions (
    doc_key             TEXT PRIMARY KEY,
    page                INTEGER NOT NULL,
    total_pages         INTEGER NOT NULL DEFAULT 0,
    progress_pct        INTEGER NOT NULL DEFAULT -1,
    updated_at_ms       INTEGER NOT NULL DEFAULT 0
);

-- Anotaciones locales de PDFs (marcadores, subrayados y notas por documento)
CREATE TABLE IF NOT EXISTS pdf_annotations (
    doc_key             TEXT PRIMARY KEY,
    data_json           TEXT NOT NULL DEFAULT '{}',
    updated_at_ms       INTEGER NOT NULL DEFAULT 0
);
