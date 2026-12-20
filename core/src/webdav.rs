use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, CONTROLS};
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

const BASE_DAV_URL: &str = "https://miaulario.unavarra.es/dav";

/// Percent-encode set for individual URL path segments.
const PATH_SEGMENT_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'`')
    .add(b'{')
    .add(b'}')
    .add(b'+');

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDavItem {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub size: u64,
    pub last_modified: Option<String>,
    pub content_type: Option<String>,
    pub extension: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderDownloadSummary {
    pub files_downloaded: usize,
    pub folders_created: usize,
    pub target_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderUploadSummary {
    pub files_uploaded: usize,
    pub folders_created: usize,
}

pub fn subject_root_segment(year: i32, subject_code: &str, language_code: i32) -> String {
    format!("{year}_0_{subject_code}_{language_code}")
}

pub fn misitio_root_segment(username: &str) -> String {
    let local = username.trim().split('@').next().unwrap_or("").trim();
    let clean = local.trim_start_matches('~');
    format!("~{clean}")
}

pub fn build_webdav_url_for_root(root_seg: &str, rel_path: &str) -> String {
    let clean_rel = rel_path.trim_matches('/');
    if clean_rel.is_empty() {
        format!("{BASE_DAV_URL}/{root_seg}/")
    } else {
        let encoded_segments: Vec<String> = clean_rel
            .split('/')
            .filter(|s| !s.is_empty())
            .map(|seg| utf8_percent_encode(seg, PATH_SEGMENT_ENCODE_SET).to_string())
            .collect();
        format!("{BASE_DAV_URL}/{root_seg}/{}", encoded_segments.join("/"))
    }
}

pub fn build_webdav_url(
    year: i32,
    subject_code: &str,
    language_code: i32,
    rel_path: &str,
) -> String {
    let root = subject_root_segment(year, subject_code, language_code);
    build_webdav_url_for_root(&root, rel_path)
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(45))
        .user_agent("Recursos-UPNA/0.1")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthCheckResult {
    Valid,
    InvalidCredentials,
    NetworkError(String),
}

/// Checks stored WebDAV credentials on startup, distinguishing auth failure (401/403)
/// from transient network or server errors.
pub async fn check_credentials(username: &str, password: &str) -> AuthCheckResult {
    let client = match Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("Recursos-UPNA/0.1")
        .build()
    {
        Ok(c) => c,
        Err(e) => return AuthCheckResult::NetworkError(e.to_string()),
    };

    let url = "https://miaulario.unavarra.es/dav/";
    let method = Method::from_bytes(b"PROPFIND").unwrap();

    let resp = match client
        .request(method, url)
        .basic_auth(username, Some(password))
        .header("Depth", "0")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return AuthCheckResult::NetworkError(e.to_string()),
    };

    let status = resp.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        AuthCheckResult::InvalidCredentials
    } else if status.is_success() || status.as_u16() == 207 || status.as_u16() == 404 {
        AuthCheckResult::Valid
    } else {
        AuthCheckResult::NetworkError(format!("HTTP {status}"))
    }
}

/// Tests WebDAV credentials against the server root or a specific subject URL.
pub async fn test_connection(
    username: &str,
    password: &str,
    test_url: Option<&str>,
) -> Result<(), String> {
    let client = build_client()?;
    let url = test_url.unwrap_or("https://miaulario.unavarra.es/dav/");
    let method = Method::from_bytes(b"PROPFIND").unwrap();

    let resp = client
        .request(method, url)
        .basic_auth(username, Some(password))
        .header("Depth", "0")
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con el servidor WebDAV: {e}"))?;

    let status = resp.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("Usuario o contraseña incorrectos (acceso denegado por MiAulario)".to_string());
    }
    // 207 Multi-Status, 200 OK, or 404 (authenticated on /dav/ root without a specific site)
    if status.is_success() || status.as_u16() == 207 || status.as_u16() == 404 {
        Ok(())
    } else {
        Err(format!("Respuesta inesperada del servidor: HTTP {status}"))
    }
}

/// Lists directory contents for any WebDAV root segment using PROPFIND (Depth: 1).
pub async fn list_directory_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
) -> Result<Vec<WebDavItem>, String> {
    let client = build_client()?;
    let mut url = build_webdav_url_for_root(root_seg, rel_path);
    if !url.ends_with('/') {
        url.push('/');
    }

    let propfind_body = r#"<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:resourcetype/>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:getcontenttype/>
  </D:prop>
</D:propfind>"#;

    let method = Method::from_bytes(b"PROPFIND").unwrap();
    let resp = client
        .request(method, &url)
        .basic_auth(username, Some(password))
        .header("Depth", "1")
        .header("Content-Type", "application/xml; charset=utf-8")
        .body(propfind_body)
        .send()
        .await
        .map_err(|e| format!("Error de red al listar WebDAV: {e}"))?;

    let status = resp.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err("Credenciales inválidas o sin permiso para esta carpeta (HTTP 401/403)".to_string());
    }
    if status.as_u16() == 404 {
        return Err(format!(
            "No se encontró la carpeta WebDAV ({root_seg})."
        ));
    }
    if !status.is_success() && status.as_u16() != 207 {
        return Err(format!("Error del servidor WebDAV: HTTP {status}"));
    }

    let xml_text = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo respuesta XML: {e}"))?;

    parse_propfind_xml(&xml_text, root_seg, rel_path)
}

/// Lists directory contents using WebDAV PROPFIND (Depth: 1).
pub async fn list_directory(
    username: &str,
    password: &str,
    year: i32,
    subject_code: &str,
    language_code: i32,
    rel_path: &str,
) -> Result<Vec<WebDavItem>, String> {
    let root_seg = subject_root_segment(year, subject_code, language_code);
    list_directory_for_root(username, password, &root_seg, rel_path).await
}

/// Downloads a single file for any WebDAV root segment and returns its raw bytes.
pub async fn download_file_bytes_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
) -> Result<Vec<u8>, String> {
    let client = build_client()?;
    let url = build_webdav_url_for_root(root_seg, rel_path);

    let resp = client
        .get(&url)
        .basic_auth(username, Some(password))
        .send()
        .await
        .map_err(|e| format!("Error descargando archivo: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("Error descargando archivo: HTTP {status}"));
    }

    resp.bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|e| format!("Error leyendo bytes del archivo: {e}"))
}

/// Downloads a byte range of a file from WebDAV.
/// Returns `(bytes, is_partial)` where `is_partial` is true when the server responded with HTTP 206.
pub async fn download_file_range_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
    range_header: &str,
) -> Result<(Vec<u8>, bool), String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Recursos-UPNA/0.1")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;
    let url = build_webdav_url_for_root(root_seg, rel_path);

    let resp = client
        .get(&url)
        .basic_auth(username, Some(password))
        .header("Range", range_header)
        .send()
        .await
        .map_err(|e| format!("Error descargando rango del archivo: {e}"))?;

    let status = resp.status();
    if status.as_u16() == 206 {
        let bytes = resp
            .bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| format!("Error leyendo rango: {e}"))?;
        Ok((bytes, true))
    } else if status.is_success() {
        let bytes = resp
            .bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| format!("Error leyendo archivo: {e}"))?;
        Ok((bytes, false))
    } else {
        Err(format!("Error descargando rango: HTTP {status}"))
    }
}

/// Downloads a single file and returns its raw bytes.
pub async fn download_file_bytes(
    username: &str,
    password: &str,
    year: i32,
    subject_code: &str,
    language_code: i32,
    rel_path: &str,
) -> Result<Vec<u8>, String> {
    let root_seg = subject_root_segment(year, subject_code, language_code);
    download_file_bytes_for_root(username, password, &root_seg, rel_path).await
}

/// Streams a single file for any WebDAV root segment directly to `dest_path`,
/// invoking `on_progress(downloaded_bytes, total_bytes)` as chunks arrive.
pub async fn download_file_to_path_for_root_with_progress<F>(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
    dest_path: &Path,
    mut on_progress: F,
) -> Result<u64, String>
where
    F: FnMut(u64, Option<u64>) + Send,
{
    let client = build_client()?;
    let url = build_webdav_url_for_root(root_seg, rel_path);

    let mut resp = client
        .get(&url)
        .basic_auth(username, Some(password))
        .send()
        .await
        .map_err(|e| format!("Error descargando archivo: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("Error descargando archivo: HTTP {status}"));
    }

    let total = resp.content_length();
    on_progress(0, total);

    if let Some(parent) = dest_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Error creando carpeta destino: {e}"))?;
    }

    let mut file = tokio::fs::File::create(dest_path)
        .await
        .map_err(|e| format!("Error creando archivo local: {e}"))?;

    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Error leyendo bytes del archivo: {e}"))?
    {
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Error escribiendo archivo local: {e}"))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(35) {
            on_progress(downloaded, total);
            last_emit = Instant::now();
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Error guardando archivo local: {e}"))?;
    drop(file);
    touch_file_timestamps_now(dest_path);
    on_progress(downloaded, total.or(Some(downloaded)));

    Ok(downloaded)
}

/// Updates a file's creation (on Windows), modification, and access timestamps to the current time
/// so downloaded or re-downloaded files always appear at the top of the folder when sorted by date.
pub fn touch_file_timestamps_now(path: &Path) {
    let now = std::time::SystemTime::now();
    let Ok(file) = std::fs::OpenOptions::new().write(true).open(path) else {
        return;
    };
    let mut times = std::fs::FileTimes::new()
        .set_accessed(now)
        .set_modified(now);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::FileTimesExt;
        times = times.set_created(now);
    }
    let _ = file.set_times(times);
}

/// Downloads a single file for any WebDAV root segment directly to `dest_path`.
pub async fn download_file_to_path_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
    dest_path: &Path,
) -> Result<u64, String> {
    download_file_to_path_for_root_with_progress(
        username,
        password,
        root_seg,
        rel_path,
        dest_path,
        |_, _| {},
    )
    .await
}

/// Downloads a single file directly to `dest_path`.
pub async fn download_file_to_path(
    username: &str,
    password: &str,
    year: i32,
    subject_code: &str,
    language_code: i32,
    rel_path: &str,
    dest_path: &Path,
) -> Result<u64, String> {
    let root_seg = subject_root_segment(year, subject_code, language_code);
    download_file_to_path_for_root(username, password, &root_seg, rel_path, dest_path).await
}

#[derive(Debug, Clone)]
pub struct PlannedWebDavFile {
    pub rel_path: String,
    pub name: String,
    pub dest_path: PathBuf,
    pub size: u64,
}

#[derive(Debug, Clone, Default)]
pub struct PlannedWebDavPlan {
    pub dirs: Vec<PathBuf>,
    pub files: Vec<PlannedWebDavFile>,
    pub total_bytes: u64,
}

/// Recursively collects all directories and files under `rel_path` so folder/batch downloads
/// can report accurate total file count and byte progress.
pub fn plan_folder_download_for_root<'a>(
    username: &'a str,
    password: &'a str,
    root_seg: &'a str,
    rel_path: &'a str,
    dest_dir: &'a Path,
) -> Pin<Box<dyn Future<Output = Result<PlannedWebDavPlan, String>> + Send + 'a>> {
    Box::pin(async move {
        let mut plan = PlannedWebDavPlan::default();
        plan.dirs.push(dest_dir.to_path_buf());
        let items = list_directory_for_root(username, password, root_seg, rel_path).await?;
        for item in items {
            let safe_name = sanitize_filename(&item.name);
            let child_dest = dest_dir.join(&safe_name);
            if item.is_dir {
                let sub = plan_folder_download_for_root(
                    username,
                    password,
                    root_seg,
                    &item.rel_path,
                    &child_dest,
                )
                .await?;
                plan.dirs.extend(sub.dirs);
                plan.files.extend(sub.files);
                plan.total_bytes += sub.total_bytes;
            } else {
                let sz = item.size;
                plan.total_bytes += sz;
                plan.files.push(PlannedWebDavFile {
                    rel_path: item.rel_path,
                    name: item.name,
                    dest_path: child_dest,
                    size: sz,
                });
            }
        }
        Ok(plan)
    })
}

/// Executes a pre-planned folder/batch download with cumulative byte & file progress.
pub async fn execute_planned_download_for_root<F>(
    username: &str,
    password: &str,
    root_seg: &str,
    plan: &PlannedWebDavPlan,
    target_path: String,
    mut on_progress: F,
) -> Result<FolderDownloadSummary, String>
where
    F: FnMut(u64, Option<u64>, usize, usize, &str) + Send,
{
    for dir in &plan.dirs {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| format!("Error creando carpeta local: {e}"))?;
    }

    let total_files = plan.files.len();
    let total_bytes_opt = if plan.total_bytes > 0 {
        Some(plan.total_bytes)
    } else {
        None
    };

    let mut completed_bytes: u64 = 0;
    let mut files_downloaded: usize = 0;

    on_progress(0, total_bytes_opt, 0, total_files, "");

    for planned in &plan.files {
        let base_bytes = completed_bytes;
        let current_name = planned.name.as_str();
        let written = download_file_to_path_for_root_with_progress(
            username,
            password,
            root_seg,
            &planned.rel_path,
            &planned.dest_path,
            |file_done, file_total| {
                let est_total = total_bytes_opt.map(|tb| {
                    if let Some(ft) = file_total {
                        tb.saturating_sub(planned.size).saturating_add(ft)
                    } else {
                        tb
                    }
                });
                on_progress(
                    base_bytes.saturating_add(file_done),
                    est_total,
                    files_downloaded,
                    total_files,
                    current_name,
                );
            },
        )
        .await?;
        completed_bytes = completed_bytes.saturating_add(written);
        files_downloaded += 1;
        on_progress(
            completed_bytes,
            total_bytes_opt.map(|tb| tb.max(completed_bytes)),
            files_downloaded,
            total_files,
            current_name,
        );
    }

    Ok(FolderDownloadSummary {
        files_downloaded,
        folders_created: plan.dirs.len(),
        target_path,
    })
}

/// Recursively downloads a WebDAV folder for any root segment into `dest_dir`.
pub fn download_folder_recursive_for_root<'a>(
    username: &'a str,
    password: &'a str,
    root_seg: &'a str,
    rel_path: &'a str,
    dest_dir: &'a Path,
) -> Pin<Box<dyn Future<Output = Result<FolderDownloadSummary, String>> + Send + 'a>> {
    Box::pin(async move {
        tokio::fs::create_dir_all(dest_dir)
            .await
            .map_err(|e| format!("Error creando carpeta local: {e}"))?;

        let items = list_directory_for_root(username, password, root_seg, rel_path).await?;

        let mut files_downloaded = 0usize;
        let mut folders_created = 1usize;

        for item in items {
            let safe_name = sanitize_filename(&item.name);
            let child_dest: PathBuf = dest_dir.join(&safe_name);
            if item.is_dir {
                let sub = download_folder_recursive_for_root(
                    username,
                    password,
                    root_seg,
                    &item.rel_path,
                    &child_dest,
                )
                .await?;
                files_downloaded += sub.files_downloaded;
                folders_created += sub.folders_created;
            } else {
                download_file_to_path_for_root(
                    username,
                    password,
                    root_seg,
                    &item.rel_path,
                    &child_dest,
                )
                .await?;
                files_downloaded += 1;
            }
        }

        Ok(FolderDownloadSummary {
            files_downloaded,
            folders_created,
            target_path: dest_dir.to_string_lossy().to_string(),
        })
    })
}

/// Recursively downloads a WebDAV folder into `dest_dir`.
pub fn download_folder_recursive<'a>(
    username: &'a str,
    password: &'a str,
    year: i32,
    subject_code: &'a str,
    language_code: i32,
    rel_path: &'a str,
    dest_dir: &'a Path,
) -> Pin<Box<dyn Future<Output = Result<FolderDownloadSummary, String>> + Send + 'a>> {
    Box::pin(async move {
        let root_seg = subject_root_segment(year, subject_code, language_code);
        download_folder_recursive_for_root(username, password, &root_seg, rel_path, dest_dir).await
    })
}

fn build_upload_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(300))
        .user_agent("Recursos-UPNA/2.1")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))
}

/// Creates a directory on WebDAV using MKCOL.
pub async fn create_folder_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
    allow_existing: bool,
) -> Result<(), String> {
    let client = build_client()?;
    let mut url = build_webdav_url_for_root(root_seg, rel_path);
    if !url.ends_with('/') {
        url.push('/');
    }
    let method = Method::from_bytes(b"MKCOL").unwrap();
    let resp = client
        .request(method, &url)
        .basic_auth(username, Some(password))
        .send()
        .await
        .map_err(|e| format!("Error creando carpeta en WebDAV: {e}"))?;

    let status = resp.status();
    if status.is_success() || (allow_existing && status.as_u16() == 405) {
        Ok(())
    } else if status.as_u16() == 405 {
        Err("Ya existe una carpeta con ese nombre.".to_string())
    } else {
        Err(format!("Error creando carpeta: HTTP {status}"))
    }
}

/// Uploads raw bytes to a WebDAV file path using PUT.
pub async fn upload_file_bytes_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let client = build_upload_client()?;
    let url = build_webdav_url_for_root(root_seg, rel_path);
    let resp = client
        .put(&url)
        .basic_auth(username, Some(password))
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("Error subiendo archivo: {e}"))?;

    let status = resp.status();
    if status.is_success() {
        Ok(())
    } else {
        Err(format!("Error subiendo archivo: HTTP {status}"))
    }
}

/// Uploads a local file to `dest_dir_rel/<file_name>` on WebDAV.
pub async fn upload_local_file_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    dest_dir_rel: &str,
    local_path: &Path,
) -> Result<String, String> {
    let file_name = local_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Nombre de archivo inválido.".to_string())?
        .to_string();
    let bytes = tokio::fs::read(local_path)
        .await
        .map_err(|e| format!("Error leyendo archivo local '{file_name}': {e}"))?;
    let clean_dir = dest_dir_rel.trim_matches('/');
    let rel_path = if clean_dir.is_empty() {
        file_name.clone()
    } else {
        format!("{clean_dir}/{file_name}")
    };
    upload_file_bytes_for_root(username, password, root_seg, &rel_path, bytes).await?;
    Ok(file_name)
}

/// Recursively uploads a local directory into `dest_parent_rel/<dir_name>` on WebDAV.
pub fn upload_local_folder_recursive_for_root<'a>(
    username: &'a str,
    password: &'a str,
    root_seg: &'a str,
    dest_parent_rel: &'a str,
    local_dir: &'a Path,
) -> Pin<Box<dyn Future<Output = Result<FolderUploadSummary, String>> + Send + 'a>> {
    Box::pin(async move {
        let dir_name = local_dir
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "Nombre de carpeta inválido.".to_string())?;
        let clean_parent = dest_parent_rel.trim_matches('/');
        let target_rel = if clean_parent.is_empty() {
            dir_name.to_string()
        } else {
            format!("{clean_parent}/{dir_name}")
        };

        create_folder_for_root(username, password, root_seg, &target_rel, true).await?;

        let mut files_uploaded = 0usize;
        let mut folders_created = 1usize;

        let mut read_dir = tokio::fs::read_dir(local_dir)
            .await
            .map_err(|e| format!("Error leyendo carpeta local: {e}"))?;

        while let Some(entry) = read_dir
            .next_entry()
            .await
            .map_err(|e| format!("Error recorriendo carpeta local: {e}"))?
        {
            let path = entry.path();
            let meta = entry
                .metadata()
                .await
                .map_err(|e| format!("Error leyendo metadatos: {e}"))?;
            if meta.is_dir() {
                let sub = upload_local_folder_recursive_for_root(
                    username,
                    password,
                    root_seg,
                    &target_rel,
                    &path,
                )
                .await?;
                files_uploaded += sub.files_uploaded;
                folders_created += sub.folders_created;
            } else if meta.is_file() {
                upload_local_file_for_root(username, password, root_seg, &target_rel, &path).await?;
                files_uploaded += 1;
            }
        }

        Ok(FolderUploadSummary {
            files_uploaded,
            folders_created,
        })
    })
}

/// Deletes a file or folder on WebDAV using DELETE.
pub async fn delete_item_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    rel_path: &str,
    is_dir: bool,
) -> Result<(), String> {
    let client = build_client()?;
    let mut url = build_webdav_url_for_root(root_seg, rel_path);
    if is_dir && !url.ends_with('/') {
        url.push('/');
    }
    let resp = client
        .delete(&url)
        .basic_auth(username, Some(password))
        .send()
        .await
        .map_err(|e| format!("Error eliminando elemento: {e}"))?;

    let status = resp.status();
    if status.is_success() || status.as_u16() == 404 {
        Ok(())
    } else {
        Err(format!("Error eliminando elemento: HTTP {status}"))
    }
}

/// Renames / moves a file or folder on WebDAV using MOVE.
pub async fn rename_item_for_root(
    username: &str,
    password: &str,
    root_seg: &str,
    old_rel_path: &str,
    new_rel_path: &str,
    is_dir: bool,
) -> Result<(), String> {
    let client = build_client()?;
    let mut src_url = build_webdav_url_for_root(root_seg, old_rel_path);
    let mut dst_url = build_webdav_url_for_root(root_seg, new_rel_path);
    if is_dir {
        if !src_url.ends_with('/') {
            src_url.push('/');
        }
        if !dst_url.ends_with('/') {
            dst_url.push('/');
        }
    }
    let method = Method::from_bytes(b"MOVE").unwrap();
    let resp = client
        .request(method, &src_url)
        .basic_auth(username, Some(password))
        .header("Destination", &dst_url)
        .header("Overwrite", "F")
        .send()
        .await
        .map_err(|e| format!("Error renombrando elemento: {e}"))?;

    let status = resp.status();
    if status.is_success() {
        Ok(())
    } else if status.as_u16() == 412 {
        Err("Ya existe un elemento con ese nombre.".to_string())
    } else {
        Err(format!("Error renombrando elemento: HTTP {status}"))
    }
}

pub fn sanitize_filename(name: &str) -> String {
    let sanitized: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .collect();
    let trimmed = sanitized.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "archivo".to_string()
    } else {
        trimmed.to_string()
    }
}

fn local_tag_name(raw: &[u8]) -> String {
    let s = String::from_utf8_lossy(raw);
    match s.rsplit_once(':') {
        Some((_, local)) => local.to_ascii_lowercase(),
        None => s.to_ascii_lowercase(),
    }
}

fn extract_rel_path(href: &str, root_segment: &str) -> Option<String> {
    // Strip scheme + host if full URL
    let path_part = if let Some(idx) = href.find("://") {
        let rest = &href[idx + 3..];
        match rest.find('/') {
            Some(slash) => &rest[slash..],
            None => "/",
        }
    } else {
        href
    };

    let decoded = percent_decode_str(path_part)
        .decode_utf8_lossy()
        .to_string();

    let marker = format!("/dav/{root_segment}");
    if let Some(pos) = decoded.find(&marker) {
        let after = &decoded[pos + marker.len()..];
        return Some(after.trim_matches('/').to_string());
    }

    // Fallback: match just /{root_segment}
    let alt_marker = format!("/{root_segment}");
    if let Some(pos) = decoded.find(&alt_marker) {
        let after = &decoded[pos + alt_marker.len()..];
        return Some(after.trim_matches('/').to_string());
    }

    None
}

fn parse_propfind_xml(
    xml: &str,
    root_segment: &str,
    requested_rel_path: &str,
) -> Result<Vec<WebDavItem>, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut items = Vec::new();
    let mut in_response = false;
    let mut in_resourcetype = false;
    let mut current_tag = String::new();

    let mut href = String::new();
    let mut displayname = String::new();
    let mut is_dir = false;
    let mut size: u64 = 0;
    let mut last_modified: Option<String> = None;
    let mut content_type: Option<String> = None;

    let req_norm = requested_rel_path.trim_matches('/').to_string();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = local_tag_name(e.name().as_ref());
                if tag == "response" {
                    in_response = true;
                    href.clear();
                    displayname.clear();
                    is_dir = false;
                    size = 0;
                    last_modified = None;
                    content_type = None;
                } else if in_response {
                    if tag == "resourcetype" {
                        in_resourcetype = true;
                    } else if in_resourcetype && tag == "collection" {
                        is_dir = true;
                    }
                    current_tag = tag;
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = local_tag_name(e.name().as_ref());
                if in_response && in_resourcetype && tag == "collection" {
                    is_dir = true;
                }
            }
            Ok(Event::Text(e)) => {
                if in_response {
                    let text = e.unescape().unwrap_or_default().trim().to_string();
                    if !text.is_empty() {
                        match current_tag.as_str() {
                            "href" => href.push_str(&text),
                            "displayname" => displayname.push_str(&text),
                            "getcontentlength" => {
                                if let Ok(v) = text.parse::<u64>() {
                                    size = v;
                                }
                            }
                            "getlastmodified" => last_modified = Some(text),
                            "getcontenttype" => content_type = Some(text),
                            _ => {}
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = local_tag_name(e.name().as_ref());
                if tag == "resourcetype" {
                    in_resourcetype = false;
                } else if tag == "response" && in_response {
                    in_response = false;
                    if let Some(rel) = extract_rel_path(&href, root_segment) {
                        // Skip the directory itself
                        if rel != req_norm {
                            let name = if !displayname.is_empty() {
                                displayname.clone()
                            } else {
                                rel.rsplit('/').next().unwrap_or(&rel).to_string()
                            };

                            if !name.is_empty() {
                                let extension = if is_dir {
                                    String::new()
                                } else {
                                    Path::new(&name)
                                        .extension()
                                        .and_then(|s| s.to_str())
                                        .map(|s| s.to_ascii_lowercase())
                                        .unwrap_or_default()
                                };

                                items.push(WebDavItem {
                                    name,
                                    rel_path: rel,
                                    is_dir,
                                    size,
                                    last_modified: last_modified.clone(),
                                    content_type: content_type.clone(),
                                    extension,
                                });
                            }
                        }
                    }
                }
                current_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Error parseando respuesta WebDAV XML: {e}")),
            _ => {}
        }
    }

    // Sort: directories first, then alphabetically (case-insensitive)
    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_touch_file_timestamps_now_updates_created_and_modified() {
        let tmp_path = std::env::temp_dir().join(format!(
            "recursos_upna_touch_test_{}.txt",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(&tmp_path, b"old content").expect("write should succeed");

        // Backdate created & modified by 1 hour
        let old_time = std::time::SystemTime::now() - Duration::from_secs(3600);
        {
            let file = std::fs::OpenOptions::new()
                .write(true)
                .open(&tmp_path)
                .expect("open should succeed");
            let mut times = std::fs::FileTimes::new().set_modified(old_time);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::fs::FileTimesExt;
                times = times.set_created(old_time);
            }
            file.set_times(times).expect("backdate should succeed");
        }

        let before_touch = std::time::SystemTime::now() - Duration::from_secs(2);
        touch_file_timestamps_now(&tmp_path);

        let meta = std::fs::metadata(&tmp_path).expect("metadata should succeed");
        let modified = meta.modified().expect("modified should exist");
        assert!(modified >= before_touch, "modified time should be updated to now");
        #[cfg(target_os = "windows")]
        {
            let created = meta.created().expect("created should exist");
            assert!(created >= before_touch, "created time should be updated to now on Windows");
        }

        let _ = std::fs::remove_file(&tmp_path);
    }
}
