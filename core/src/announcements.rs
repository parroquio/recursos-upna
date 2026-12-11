use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const SAKAI_DIRECT_BASE: &str = "https://miaulario.unavarra.es/direct";
const SESSION_TTL: Duration = Duration::from_secs(20 * 60);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnouncementAttachment {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub mime_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnnouncementItem {
    pub id: String,
    pub site_id: String,
    pub site_title: String,
    pub title: String,
    pub body_html: String,
    pub author: String,
    pub created_on_ms: i64,
    #[serde(default)]
    pub attachments: Vec<AnnouncementAttachment>,
    #[serde(default)]
    pub is_read: bool,
}

#[derive(Debug, Clone)]
struct CachedSakaiSession {
    username: String,
    cookie_header: String,
    created_at: Instant,
}

static SAKAI_SESSION_CACHE: OnceLock<Mutex<Option<CachedSakaiSession>>> = OnceLock::new();

fn session_cache() -> &'static Mutex<Option<CachedSakaiSession>> {
    SAKAI_SESSION_CACHE.get_or_init(|| Mutex::new(None))
}

pub fn clear_cached_session() {
    if let Ok(mut guard) = session_cache().lock() {
        *guard = None;
    }
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent("Recursos-UPNA/2.5")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))
}

fn normalize_sakai_username(username: &str) -> String {
    username
        .trim()
        .split('@')
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

async fn login_sakai_session(
    client: &Client,
    username: &str,
    password: &str,
) -> Result<String, String> {
    let clean_user = normalize_sakai_username(username);
    if clean_user.is_empty() || password.is_empty() {
        return Err("Credenciales de MiAulario vacías".to_string());
    }

    let url = format!("{SAKAI_DIRECT_BASE}/session");
    let resp = client
        .post(&url)
        .form(&[("_username", clean_user.as_str()), ("_password", password)])
        .send()
        .await
        .map_err(|e| format!("Error conectando con MiAulario: {e}"))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("Credenciales incorrectas para MiAulario".to_string());
    }
    if !status.is_success() {
        return Err(format!("MiAulario devolvió HTTP {status} al iniciar sesión"));
    }

    let mut cookies: Vec<String> = Vec::new();
    for val in resp.headers().get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = val.to_str() {
            if let Some(pair) = s.split(';').next() {
                let p = pair.trim();
                if !p.is_empty() {
                    cookies.push(p.to_string());
                }
            }
        }
    }

    if cookies.is_empty() {
        // Fallback: some Sakai versions return the session ID as plain text body
        let body = resp.text().await.unwrap_or_default();
        let sid = body.trim();
        if !sid.is_empty() && !sid.contains('<') && sid.len() < 128 {
            cookies.push(format!("JSESSIONID={sid}"));
        }
    }

    if cookies.is_empty() {
        return Err("MiAulario no devolvió cookie de sesión".to_string());
    }

    let cookie_header = cookies.join("; ");
    if let Ok(mut guard) = session_cache().lock() {
        *guard = Some(CachedSakaiSession {
            username: clean_user,
            cookie_header: cookie_header.clone(),
            created_at: Instant::now(),
        });
    }
    Ok(cookie_header)
}

async fn get_or_login_cookie(
    client: &Client,
    username: &str,
    password: &str,
    force_refresh: bool,
) -> Result<String, String> {
    let clean_user = normalize_sakai_username(username);
    if !force_refresh {
        if let Ok(guard) = session_cache().lock() {
            if let Some(ref cached) = *guard {
                if cached.username == clean_user && cached.created_at.elapsed() < SESSION_TTL {
                    return Ok(cached.cookie_header.clone());
                }
            }
        }
    }
    login_sakai_session(client, username, password).await
}

fn parse_attachments(val: Option<&Value>) -> Vec<AnnouncementAttachment> {
    let Some(arr) = val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let url = obj
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if url.is_empty() {
            continue;
        }
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| {
                url.rsplit('/')
                    .next()
                    .unwrap_or("adjunto")
                    .to_string()
            });
        let mime_type = obj
            .get("type")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        out.push(AnnouncementAttachment {
            name,
            url,
            mime_type,
        });
    }
    out
}

fn extract_real_site_id(
    obj: &serde_json::Map<String, Value>,
    id: &str,
    fallback_site_id: Option<&str>,
) -> String {
    // 1. Check id prefix before ':' (Sakai format: "<siteId>:main:<uuid>")
    if let Some((prefix, _)) = id.split_once(':') {
        let p = prefix.trim();
        if !p.is_empty() && !p.starts_with('~') {
            return p.to_string();
        }
    }
    // 2. Check channel path (e.g. "/announcement/channel/<siteId>/main")
    if let Some(ch) = obj.get("channel").and_then(|v| v.as_str()) {
        let parts: Vec<&str> = ch.split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() >= 3 && parts[0] == "announcement" && parts[1] == "channel" {
            let candidate = parts[2].trim();
            if !candidate.is_empty() && !candidate.starts_with('~') {
                return candidate.to_string();
            }
        }
    }
    // 3. Fallback to siteId field or caller fallback
    obj.get("siteId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .or(fallback_site_id)
        .unwrap_or("")
        .to_string()
}

fn parse_announcements_json(
    raw: &str,
    fallback_site_id: Option<&str>,
    fallback_site_title: Option<&str>,
) -> Result<Vec<AnnouncementItem>, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Error parseando JSON de anuncios: {e}"))?;
    let Some(collection) = root
        .get("announcement_collection")
        .and_then(|v| v.as_array())
    else {
        return Ok(Vec::new());
    };

    let mut items = Vec::with_capacity(collection.len());
    for entry in collection {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("entityId").and_then(|v| v.as_str()))
            .or_else(|| obj.get("announcementId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() {
            continue;
        }

        let site_id = extract_real_site_id(obj, &id, fallback_site_id);

        let raw_site_title = obj
            .get("siteTitle")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("home"));

        let site_title = raw_site_title
            .or(fallback_site_title)
            .unwrap_or("")
            .to_string();

        let title = obj
            .get("title")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("entityTitle").and_then(|v| v.as_str()))
            .unwrap_or("(Sin título)")
            .trim()
            .to_string();

        let body_html = obj
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let author = obj
            .get("createdByDisplayName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let created_on_ms = obj
            .get("createdOn")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        let attachments = parse_attachments(obj.get("attachments"));

        items.push(AnnouncementItem {
            id,
            site_id,
            site_title,
            title,
            body_html,
            author,
            created_on_ms,
            attachments,
            is_read: false,
        });
    }

    items.sort_by(|a, b| b.created_on_ms.cmp(&a.created_on_ms));
    Ok(items)
}

async fn fetch_json_authenticated(
    client: &Client,
    username: &str,
    password: &str,
    url: &str,
) -> Result<String, String> {
    let mut cookie = get_or_login_cookie(client, username, password, false).await?;

    for attempt in 0..2 {
        let resp = client
            .get(url)
            .header(reqwest::header::COOKIE, &cookie)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| format!("Error consultando anuncios en MiAulario: {e}"))?;

        let status = resp.status();
        if (status == reqwest::StatusCode::UNAUTHORIZED
            || status == reqwest::StatusCode::FORBIDDEN)
            && attempt == 0
        {
            cookie = get_or_login_cookie(client, username, password, true).await?;
            continue;
        }
        if !status.is_success() {
            return Err(format!("MiAulario devolvió HTTP {status} al obtener anuncios"));
        }

        return resp
            .text()
            .await
            .map_err(|e| format!("Error leyendo respuesta de anuncios: {e}"));
    }

    Err("No se pudo autenticar con MiAulario".to_string())
}

pub async fn get_sakai_session_cookie(
    username: &str,
    password: &str,
    force_refresh: bool,
) -> Result<String, String> {
    let client = build_client()?;
    get_or_login_cookie(&client, username, password, force_refresh).await
}

pub async fn fetch_sakai_json(
    username: &str,
    password: &str,
    path_and_query: &str,
) -> Result<String, String> {
    let client = build_client()?;
    let url = format!("{SAKAI_DIRECT_BASE}{path_and_query}");
    fetch_json_authenticated(&client, username, password, &url).await
}

pub async fn fetch_user_announcements(
    username: &str,
    password: &str,
    max_items: usize,
    days: usize,
) -> Result<Vec<AnnouncementItem>, String> {
    let client = build_client()?;
    let url = format!("{SAKAI_DIRECT_BASE}/announcement/user.json?n={max_items}&d={days}");
    let raw = fetch_json_authenticated(&client, username, password, &url).await?;
    parse_announcements_json(&raw, None, None)
}

pub async fn fetch_site_announcements(
    username: &str,
    password: &str,
    site_id: &str,
    fallback_site_title: Option<&str>,
    max_items: usize,
    days: usize,
) -> Result<Vec<AnnouncementItem>, String> {
    let client = build_client()?;
    let url = format!(
        "{SAKAI_DIRECT_BASE}/announcement/site/{site_id}.json?n={max_items}&d={days}"
    );
    let raw = fetch_json_authenticated(&client, username, password, &url).await?;
    parse_announcements_json(&raw, Some(site_id), fallback_site_title)
}

fn parse_content_disposition_filename(header_val: &str) -> Option<String> {
    // Handle RFC 5987 filename*=UTF-8''... first
    for part in header_val.split(';') {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            let val = trimmed[10..].trim().trim_matches('"');
            let encoded = val.split("''").nth(1).unwrap_or(val);
            let decoded = percent_encoding::percent_decode_str(encoded)
                .decode_utf8_lossy()
                .trim()
                .to_string();
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }
    for part in header_val.split(';') {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename=") {
            let val = trimmed[9..].trim().trim_matches('"').trim_matches('\'');
            let decoded = percent_encoding::percent_decode_str(val)
                .decode_utf8_lossy()
                .trim()
                .to_string();
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }
    None
}

fn filename_from_url(url: &str) -> Option<String> {
    let without_query = url.split('?').next().unwrap_or(url);
    let without_frag = without_query.split('#').next().unwrap_or(without_query);
    let seg = without_frag.rsplit('/').next()?.trim();
    if seg.is_empty() {
        return None;
    }
    let decoded = percent_encoding::percent_decode_str(seg)
        .decode_utf8_lossy()
        .trim()
        .to_string();
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

/// Downloads an authenticated Sakai resource/attachment URL using the active Sakai session cookie.
/// Retries once with a fresh login if the session expired or redirected to a login page.
/// Returns `(bytes, resolved_filename, content_type)`.
pub async fn download_sakai_url_bytes(
    username: &str,
    password: &str,
    url: &str,
    fallback_name: &str,
) -> Result<(Vec<u8>, String, Option<String>), String> {
    let trimmed_url = url.trim();
    if !(trimmed_url.starts_with("http://") || trimmed_url.starts_with("https://")) {
        return Err("URL de adjunto inválida".to_string());
    }

    let client = Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent("Recursos-UPNA/2.5")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;

    let mut cookie = get_or_login_cookie(&client, username, password, false).await?;

    for attempt in 0..2 {
        let resp = client
            .get(trimmed_url)
            .header(reqwest::header::COOKIE, &cookie)
            .send()
            .await
            .map_err(|e| format!("Error descargando adjunto de MiAulario: {e}"))?;

        let status = resp.status();
        let final_url = resp.url().as_str().to_ascii_lowercase();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or(s).trim().to_string());

        let redirected_to_login = final_url.contains("/portal/login")
            || final_url.contains("/portal/xlogin")
            || final_url.contains("cas/login")
            || final_url.contains("sso");

        if (status == reqwest::StatusCode::UNAUTHORIZED
            || status == reqwest::StatusCode::FORBIDDEN
            || redirected_to_login)
            && attempt == 0
        {
            cookie = get_or_login_cookie(&client, username, password, true).await?;
            continue;
        }

        if redirected_to_login {
            return Err("MiAulario solicitó iniciar sesión para descargar el adjunto.".to_string());
        }
        if !status.is_success() {
            return Err(format!(
                "MiAulario devolvió HTTP {status} al descargar el adjunto"
            ));
        }

        let cd_name = resp
            .headers()
            .get(reqwest::header::CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_disposition_filename);

        let resolved_name = cd_name
            .or_else(|| {
                let f = fallback_name.trim();
                if f.is_empty() {
                    None
                } else {
                    Some(f.to_string())
                }
            })
            .or_else(|| filename_from_url(trimmed_url))
            .unwrap_or_else(|| "adjunto".to_string());

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Error leyendo contenido del adjunto: {e}"))?
            .to_vec();

        return Ok((bytes, resolved_name, content_type));
    }

    Err("No se pudo autenticar con MiAulario para descargar el adjunto.".to_string())
}
