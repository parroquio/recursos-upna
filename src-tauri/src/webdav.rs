use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, CONTROLS};
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::time::Duration;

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

pub fn subject_root_segment(year: i32, subject_code: &str, language_code: i32) -> String {
    format!("{year}_0_{subject_code}_{language_code}")
}

pub fn build_webdav_url(
    year: i32,
    subject_code: &str,
    language_code: i32,
    rel_path: &str,
) -> String {
    let root = subject_root_segment(year, subject_code, language_code);
    let clean_rel = rel_path.trim_matches('/');
    if clean_rel.is_empty() {
        format!("{BASE_DAV_URL}/{root}/")
    } else {
        let encoded_segments: Vec<String> = clean_rel
            .split('/')
            .filter(|s| !s.is_empty())
            .map(|seg| utf8_percent_encode(seg, PATH_SEGMENT_ENCODE_SET).to_string())
            .collect();
        format!("{BASE_DAV_URL}/{root}/{}", encoded_segments.join("/"))
    }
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

/// Lists directory contents using WebDAV PROPFIND (Depth: 1).
pub async fn list_directory(
    username: &str,
    password: &str,
    year: i32,
    subject_code: &str,
    language_code: i32,
    rel_path: &str,
) -> Result<Vec<WebDavItem>, String> {
    let client = build_client()?;
    let mut url = build_webdav_url(year, subject_code, language_code, rel_path);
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
        return Err("Credenciales inválidas o sin permiso para esta asignatura (HTTP 401/403)".to_string());
    }
    if status.as_u16() == 404 {
        return Err(format!(
            "No se encontró la carpeta WebDAV ({}). Revisa el año académico, código o idioma.",
            subject_root_segment(year, subject_code, language_code)
        ));
    }
    if !status.is_success() && status.as_u16() != 207 {
        return Err(format!("Error del servidor WebDAV: HTTP {status}"));
    }

    let xml_text = resp
        .text()
        .await
        .map_err(|e| format!("Error leyendo respuesta XML: {e}"))?;

    let root_seg = subject_root_segment(year, subject_code, language_code);
    parse_propfind_xml(&xml_text, &root_seg, rel_path)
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
    let client = build_client()?;
    let url = build_webdav_url(year, subject_code, language_code, rel_path);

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
    let bytes =
        download_file_bytes(username, password, year, subject_code, language_code, rel_path)
            .await?;

    if let Some(parent) = dest_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Error creando carpeta destino: {e}"))?;
    }

    tokio::fs::write(dest_path, &bytes)
        .await
        .map_err(|e| format!("Error escribiendo archivo local: {e}"))?;

    Ok(bytes.len() as u64)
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
        tokio::fs::create_dir_all(dest_dir)
            .await
            .map_err(|e| format!("Error creando carpeta local: {e}"))?;

        let items = list_directory(
            username,
            password,
            year,
            subject_code,
            language_code,
            rel_path,
        )
        .await?;

        let mut files_downloaded = 0usize;
        let mut folders_created = 1usize;

        for item in items {
            let safe_name = sanitize_filename(&item.name);
            let child_dest: PathBuf = dest_dir.join(&safe_name);
            if item.is_dir {
                let sub = download_folder_recursive(
                    username,
                    password,
                    year,
                    subject_code,
                    language_code,
                    &item.rel_path,
                    &child_dest,
                )
                .await?;
                files_downloaded += sub.files_downloaded;
                folders_created += sub.folders_created;
            } else {
                download_file_to_path(
                    username,
                    password,
                    year,
                    subject_code,
                    language_code,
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
