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

/// Returns true if an announcement belongs to "General" (UPNA-wide / non-subject announcements).
pub fn is_general_announcement(item: &AnnouncementItem) -> bool {
    let title = item.site_title.trim();
    title.is_empty() || title.eq_ignore_ascii_case("general")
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

fn merge_set_cookies(
    jar: &mut std::collections::BTreeMap<String, String>,
    headers: &reqwest::header::HeaderMap,
) {
    for val in headers.get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = val.to_str() {
            if let Some(pair) = s.split(';').next() {
                if let Some((k, v)) = pair.trim().split_once('=') {
                    let name = k.trim();
                    let value = v.trim();
                    if !name.is_empty() && !value.is_empty() {
                        jar.insert(name.to_string(), value.to_string());
                    }
                }
            }
        }
    }
}

fn format_cookie_jar(jar: &std::collections::BTreeMap<String, String>) -> String {
    jar.iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Logs in through Sakai's standard `/portal/xlogin` form so Sakai initializes
/// the full portal session including `sakai.csrf.token` (required for file uploads
/// in Assignments; `/direct/session` leaves `sakai_csrf_token` empty).
async fn login_sakai_portal_xlogin(
    clean_user: &str,
    password: &str,
) -> Result<String, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Recursos-UPNA/2.5")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;

    let mut jar = std::collections::BTreeMap::<String, String>::new();

    // 1. Prime sticky-node cookies (e.g. SERVERID + initial SAKAISESSIONID)
    if let Ok(init_resp) = client
        .get("https://miaulario.unavarra.es/portal/xlogin")
        .send()
        .await
    {
        merge_set_cookies(&mut jar, init_resp.headers());
    }

    // 2. Submit xlogin credentials
    let mut post_req = client
        .post("https://miaulario.unavarra.es/portal/xlogin")
        .form(&[
            ("eid", clean_user),
            ("pw", password),
            ("submit", "Identificarse"),
        ]);
    if !jar.is_empty() {
        post_req = post_req.header(reqwest::header::COOKIE, format_cookie_jar(&jar));
    }

    let resp = post_req
        .send()
        .await
        .map_err(|e| format!("Error conectando con MiAulario: {e}"))?;

    let status = resp.status();
    merge_set_cookies(&mut jar, resp.headers());

    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("Credenciales incorrectas para MiAulario".to_string());
    }

    let loc = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_string();

    if !status.is_redirection() || loc.to_ascii_lowercase().contains("xlogin") {
        return Err("xlogin no redirigió al portal".to_string());
    }

    // 3. Touch the portal target once so Sakai initializes the portal session & CSRF token
    let portal_url = if loc.starts_with("http://") || loc.starts_with("https://") {
        loc
    } else if loc.starts_with('/') {
        format!("https://miaulario.unavarra.es{loc}")
    } else {
        "https://miaulario.unavarra.es/portal".to_string()
    };

    if !jar.is_empty() {
        if let Ok(portal_resp) = client
            .get(&portal_url)
            .header(reqwest::header::COOKIE, format_cookie_jar(&jar))
            .send()
            .await
        {
            merge_set_cookies(&mut jar, portal_resp.headers());
        }
    }

    if jar.is_empty() {
        return Err("MiAulario no devolvió cookie de sesión".to_string());
    }

    Ok(format_cookie_jar(&jar))
}

async fn is_sakai_cookie_authenticated(client: &Client, cookie_header: &str) -> bool {
    let Ok(resp) = client
        .get(format!("{SAKAI_DIRECT_BASE}/session/current.json"))
        .header(reqwest::header::COOKIE, cookie_header)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    else {
        return false;
    };
    if !resp.status().is_success() {
        return false;
    }
    let Ok(text) = resp.text().await else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    val.get("userId")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

fn html_unescape_basic(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

fn extract_attr_value(tag: &str, attr: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = format!("{}=", attr.to_ascii_lowercase());
    let mut search_from = 0;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let pos = search_from + rel;
        let prev_ok = pos == 0
            || lower.as_bytes()[pos - 1].is_ascii_whitespace()
            || lower.as_bytes()[pos - 1] == b'<';
        let after = pos + needle.len();
        if prev_ok && after < tag.len() {
            let rest = &tag[after..];
            let first = rest.as_bytes()[0];
            if first == b'"' || first == b'\'' {
                let quote = first as char;
                if let Some(end) = rest[1..].find(quote) {
                    return Some(html_unescape_basic(&rest[1..1 + end]));
                }
            } else {
                let end = rest
                    .find(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
                    .unwrap_or(rest.len());
                return Some(html_unescape_basic(&rest[..end]));
            }
        }
        search_from = after;
    }
    None
}

fn extract_input_value_by_name(html: &str, target_name: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut idx = 0;
    while let Some(rel) = lower[idx..].find("<input") {
        let start = idx + rel;
        let end = html[start..].find('>')? + start + 1;
        let tag = &html[start..end];
        if let Some(name) = extract_attr_value(tag, "name") {
            if name.eq_ignore_ascii_case(target_name) {
                return extract_attr_value(tag, "value");
            }
        }
        idx = end;
    }
    None
}

fn extract_form_action_containing(html: &str, marker: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let marker_lower = marker.to_ascii_lowercase();
    let mut idx = 0;
    while let Some(rel) = lower[idx..].find("<form") {
        let start = idx + rel;
        let tag_end = html[start..].find('>')? + start + 1;
        let form_end = lower[tag_end..]
            .find("</form>")
            .map(|p| tag_end + p)
            .unwrap_or(html.len());
        let body = &lower[start..form_end];
        if body.contains(&marker_lower) {
            let tag = &html[start..tag_end];
            if let Some(action) = extract_attr_value(tag, "action") {
                if !action.trim().is_empty() {
                    return Some(action.trim().to_string());
                }
            }
        }
        idx = tag_end;
    }
    None
}

fn resolve_redirect_url(current_url: &str, loc: &str) -> Option<String> {
    let trimmed = loc.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return Some(trimmed.to_string());
    }
    let parsed = reqwest::Url::parse(current_url).ok()?;
    parsed.join(trimmed).ok().map(|u| u.to_string())
}

fn host_jar_for_url<'a>(
    url: &str,
    miaulario_jar: &'a mut std::collections::BTreeMap<String, String>,
    sso_jar: &'a mut std::collections::BTreeMap<String, String>,
) -> Option<&'a mut std::collections::BTreeMap<String, String>> {
    let host = reqwest::Url::parse(url)
        .ok()?
        .host_str()?
        .to_ascii_lowercase();
    if host.contains("miaulario.unavarra.es") {
        Some(miaulario_jar)
    } else if host.contains("sso.unavarra.es") {
        Some(sso_jar)
    } else {
        None
    }
}

/// Logs in through UPNA's SAML2 SSO (`miaulario.unavarra.es/portal/login` -> `sso.unavarra.es`
/// -> SAMLResponse POST back to MiAulario) so Sakai executes its full `UsageSessionService.login`
/// and populates `sakai.csrf.token` (required for assignment file uploads).
async fn login_sakai_saml_sso(clean_user: &str, password: &str) -> Result<String, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Recursos-UPNA/4.2")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;

    let mut miaulario_jar = std::collections::BTreeMap::<String, String>::new();
    let mut sso_jar = std::collections::BTreeMap::<String, String>::new();

    // 1. Follow redirects from /portal/login until we reach the sso.unavarra.es login form
    let mut current_url = "https://miaulario.unavarra.es/portal/login".to_string();
    let mut sso_html = String::new();
    for _ in 0..8 {
        let mut req = client.get(&current_url);
        if let Some(jar) = host_jar_for_url(&current_url, &mut miaulario_jar, &mut sso_jar) {
            if !jar.is_empty() {
                req = req.header(reqwest::header::COOKIE, format_cookie_jar(jar));
            }
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Error conectando con SSO: {e}"))?;
        if let Some(jar) = host_jar_for_url(&current_url, &mut miaulario_jar, &mut sso_jar) {
            merge_set_cookies(jar, resp.headers());
        }
        if resp.status().is_redirection() {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Redirección SSO sin cabecera Location".to_string())?;
            current_url = resolve_redirect_url(&current_url, loc)
                .ok_or_else(|| "URL de redirección SSO inválida".to_string())?;
            continue;
        }
        if !resp.status().is_success() {
            return Err(format!("SSO devolvió HTTP {}", resp.status()));
        }
        sso_html = resp
            .text()
            .await
            .map_err(|e| format!("Error leyendo formulario SSO: {e}"))?;
        break;
    }

    if !current_url.contains("sso.unavarra.es") || sso_html.is_empty() {
        return Err("No se llegó al formulario de sso.unavarra.es".to_string());
    }

    let request_id = extract_input_value_by_name(&sso_html, "adAS_request_id")
        .ok_or_else(|| "No se encontró adAS_request_id en SSO".to_string())?;
    let mode = extract_input_value_by_name(&sso_html, "adAS_mode")
        .unwrap_or_else(|| "authn".to_string());
    let post_url = extract_form_action_containing(&sso_html, "adAS_username")
        .and_then(|a| resolve_redirect_url(&current_url, &a))
        .unwrap_or_else(|| current_url.clone());

    // 2. Submit credentials to sso.unavarra.es
    let mut post_req = client.post(&post_url).form(&[
        ("adAS_mode", mode.as_str()),
        ("adAS_request_id", request_id.as_str()),
        ("adAS_username", clean_user),
        ("adAS_password", password),
        ("adAS_submit", "Aceptar"),
    ]);
    if !sso_jar.is_empty() {
        post_req = post_req.header(reqwest::header::COOKIE, format_cookie_jar(&sso_jar));
    }
    let sso_resp = post_req
        .send()
        .await
        .map_err(|e| format!("Error enviando credenciales a SSO: {e}"))?;
    merge_set_cookies(&mut sso_jar, sso_resp.headers());

    let mut saml_html = if sso_resp.status().is_redirection() {
        let mut next_url = sso_resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|loc| resolve_redirect_url(&post_url, loc))
            .ok_or_else(|| "Redirección tras login SSO inválida".to_string())?;
        let mut body = String::new();
        for _ in 0..6 {
            let mut req = client.get(&next_url);
            if let Some(jar) = host_jar_for_url(&next_url, &mut miaulario_jar, &mut sso_jar) {
                if !jar.is_empty() {
                    req = req.header(reqwest::header::COOKIE, format_cookie_jar(jar));
                }
            }
            let r = req
                .send()
                .await
                .map_err(|e| format!("Error siguiendo redirección SSO: {e}"))?;
            if let Some(jar) = host_jar_for_url(&next_url, &mut miaulario_jar, &mut sso_jar) {
                merge_set_cookies(jar, r.headers());
            }
            if r.status().is_redirection() {
                if let Some(loc) = r
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|l| resolve_redirect_url(&next_url, l))
                {
                    next_url = loc;
                    continue;
                }
            }
            body = r.text().await.unwrap_or_default();
            break;
        }
        body
    } else {
        sso_resp.text().await.unwrap_or_default()
    };

    // 3. Submit SAMLResponse form back to MiAulario (if HTTP-POST binding was returned)
    if let Some(saml_response) = extract_input_value_by_name(&saml_html, "SAMLResponse") {
        let acs_url = extract_form_action_containing(&saml_html, "SAMLResponse")
            .and_then(|a| resolve_redirect_url(&post_url, &a))
            .ok_or_else(|| "No se encontró URL ACS para SAMLResponse".to_string())?;
        let relay_state = extract_input_value_by_name(&saml_html, "RelayState");

        let mut form_fields: Vec<(&str, String)> = vec![("SAMLResponse", saml_response)];
        if let Some(rs) = relay_state {
            form_fields.push(("RelayState", rs));
        }

        let mut acs_req = client.post(&acs_url).form(&form_fields);
        if let Some(jar) = host_jar_for_url(&acs_url, &mut miaulario_jar, &mut sso_jar) {
            if !jar.is_empty() {
                acs_req = acs_req.header(reqwest::header::COOKIE, format_cookie_jar(jar));
            }
        }
        let acs_resp = acs_req
            .send()
            .await
            .map_err(|e| format!("Error completando SAMLResponse en MiAulario: {e}"))?;
        if let Some(jar) = host_jar_for_url(&acs_url, &mut miaulario_jar, &mut sso_jar) {
            merge_set_cookies(jar, acs_resp.headers());
        }

        // Follow redirects back into /portal so Sakai finalizes the portal session + CSRF token
        if acs_resp.status().is_redirection() {
            if let Some(mut next_url) = acs_resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|l| resolve_redirect_url(&acs_url, l))
            {
                for _ in 0..8 {
                    let mut req = client.get(&next_url);
                    if let Some(jar) = host_jar_for_url(&next_url, &mut miaulario_jar, &mut sso_jar) {
                        if !jar.is_empty() {
                            req = req.header(reqwest::header::COOKIE, format_cookie_jar(jar));
                        }
                    }
                    let r = req
                        .send()
                        .await
                        .map_err(|e| format!("Error siguiendo redirección al portal: {e}"))?;
                    if let Some(jar) = host_jar_for_url(&next_url, &mut miaulario_jar, &mut sso_jar) {
                        merge_set_cookies(jar, r.headers());
                    }
                    if r.status().is_redirection() {
                        if let Some(loc) = r
                            .headers()
                            .get(reqwest::header::LOCATION)
                            .and_then(|v| v.to_str().ok())
                            .and_then(|l| resolve_redirect_url(&next_url, l))
                        {
                            next_url = loc;
                            continue;
                        }
                    }
                    break;
                }
            }
        } else {
            saml_html = acs_resp.text().await.unwrap_or_default();
            let _ = saml_html;
        }
    }

    if miaulario_jar.is_empty() {
        return Err("MiAulario no devolvió cookies tras SSO".to_string());
    }

    Ok(format_cookie_jar(&miaulario_jar))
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

    // 1. Prefer UPNA SAML2 SSO login so Sakai runs full UsageSessionService.login
    //    and populates `sakai.csrf.token` (required for assignment file uploads).
    if let Ok(cookie_header) = login_sakai_saml_sso(&clean_user, password).await {
        if is_sakai_cookie_authenticated(client, &cookie_header).await {
            if let Ok(mut guard) = session_cache().lock() {
                *guard = Some(CachedSakaiSession {
                    username: clean_user,
                    cookie_header: cookie_header.clone(),
                    created_at: Instant::now(),
                });
            }
            return Ok(cookie_header);
        }
    }

    // 2. Try /portal/xlogin (for non-SSO / local Sakai accounts)
    if let Ok(cookie_header) = login_sakai_portal_xlogin(&clean_user, password).await {
        if is_sakai_cookie_authenticated(client, &cookie_header).await {
            if let Ok(mut guard) = session_cache().lock() {
                *guard = Some(CachedSakaiSession {
                    username: clean_user,
                    cookie_header: cookie_header.clone(),
                    created_at: Instant::now(),
                });
            }
            return Ok(cookie_header);
        }
    }

    // 2. Fallback to /direct/session (always works), then touch /portal to initialize portal CSRF state.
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

    let mut jar = std::collections::BTreeMap::<String, String>::new();
    merge_set_cookies(&mut jar, resp.headers());

    if jar.is_empty() {
        // Fallback: some Sakai versions return the session ID as plain text body
        let body = resp.text().await.unwrap_or_default();
        let sid = body.trim();
        if !sid.is_empty() && !sid.contains('<') && sid.len() < 128 {
            jar.insert("JSESSIONID".to_string(), sid.to_string());
        }
    }

    if jar.is_empty() {
        return Err("MiAulario no devolvió cookie de sesión".to_string());
    }

    // Touch /portal with the authenticated session so Sakai's portal initializes sakai.csrf.token
    if let Ok(portal_resp) = client
        .get("https://miaulario.unavarra.es/portal")
        .header(reqwest::header::COOKIE, format_cookie_jar(&jar))
        .send()
        .await
    {
        merge_set_cookies(&mut jar, portal_resp.headers());
    }

    let cookie_header = format_cookie_jar(&jar);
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
