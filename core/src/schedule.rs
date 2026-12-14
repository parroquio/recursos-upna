use chrono::{Datelike, NaiveDate};
use reqwest::{header, Client, Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const SESSION_TTL: Duration = Duration::from_secs(20 * 60);
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Recursos-UPNA/2.6";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduleEvent {
    pub event_key: String,
    pub week_start: String,
    pub date: String,
    pub day_of_week: i32, // 1 = Monday .. 7 = Sunday
    pub start_time: String,
    pub end_time: String,
    pub start_raw: String,
    pub end_raw: String,
    pub title: String,
    pub aula: String,
    pub cod_asignatura: String,
    pub class_name: String,
    pub is_holiday: bool,
    pub bloc_id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HiddenScheduleRule {
    pub id: i64,
    pub rule_type: String, // "single" | "recurring"
    pub event_key: String,
    pub cod_asignatura: String,
    pub title: String,
    pub day_of_week: i32,
    pub start_time: String,
    pub end_time: String,
    pub date: String,
    pub aula: String,
}

#[derive(Debug, Clone)]
struct CachedSigmaSession {
    username: String,
    jar: HostCookieJar,
    ajax_action: String,
    created_at: Instant,
}

static SIGMA_SESSION_CACHE: OnceLock<Mutex<Option<CachedSigmaSession>>> = OnceLock::new();

fn session_cache() -> &'static Mutex<Option<CachedSigmaSession>> {
    SIGMA_SESSION_CACHE.get_or_init(|| Mutex::new(None))
}

pub fn clear_cached_session() {
    if let Ok(mut guard) = session_cache().lock() {
        *guard = None;
    }
}

fn normalize_username(username: &str) -> String {
    username
        .trim()
        .split('@')
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

/// Path-aware per-host cookie jar that persists across manual redirect hops.
/// Important for SIGMA because `/cosmos` and `/pds` on `academicos.unavarra.es`
/// each issue their own `JSESSIONID` with different `Path` attributes.
#[derive(Default, Clone, Debug)]
struct HostCookieJar {
    // host -> (path, name) -> value
    by_host: BTreeMap<String, BTreeMap<(String, String), String>>,
}

impl HostCookieJar {
    fn ingest(&mut self, url: &Url, headers: &header::HeaderMap) {
        let Some(host) = url.host_str() else {
            return;
        };
        let host_key = host.to_ascii_lowercase();
        let entry = self.by_host.entry(host_key).or_default();
        for val in headers.get_all(header::SET_COOKIE) {
            if let Ok(s) = val.to_str() {
                let mut parts = s.split(';');
                let Some(pair) = parts.next() else {
                    continue;
                };
                let Some((k, v)) = pair.trim().split_once('=') else {
                    continue;
                };
                let name = k.trim();
                let value = v.trim();
                if name.is_empty() {
                    continue;
                }
                let mut path = "/".to_string();
                for attr in parts {
                    let attr = attr.trim();
                    if let Some((ak, av)) = attr.split_once('=') {
                        if ak.trim().eq_ignore_ascii_case("path") {
                            let p = av.trim();
                            if !p.is_empty() {
                                path = p.to_string();
                            }
                        }
                    }
                }
                let key = (path, name.to_string());
                if value.is_empty() {
                    entry.remove(&key);
                } else {
                    entry.insert(key, value.to_string());
                }
            }
        }
    }

    fn header_for(&self, url: &Url) -> Option<String> {
        let host = url.host_str()?.to_ascii_lowercase();
        let map = self.by_host.get(&host)?;
        let req_path = url.path();
        // Match cookies whose path is a prefix of req_path; longest path wins for same cookie name.
        let mut matched: Vec<(&str, &str, &str)> = map
            .iter()
            .filter(|((cpath, _), _)| {
                cpath == "/"
                    || req_path == cpath.as_str()
                    || req_path.starts_with(cpath.as_str())
            })
            .map(|((cpath, name), val)| (cpath.as_str(), name.as_str(), val.as_str()))
            .collect();
        if matched.is_empty() {
            return None;
        }
        // Longest path first so `/pds` JSESSIONID takes precedence over `/`
        matched.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
        let mut seen_names = std::collections::BTreeSet::new();
        let mut pairs = Vec::new();
        for (_, name, val) in matched {
            if seen_names.insert(name) {
                pairs.push(format!("{name}={val}"));
            }
        }
        Some(pairs.join("; "))
    }

    fn has_host(&self, host: &str) -> bool {
        self.by_host
            .get(&host.to_ascii_lowercase())
            .map(|m| !m.is_empty())
            .unwrap_or(false)
    }
}

fn build_no_redirect_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Error creando cliente HTTP para SIGMA: {e}"))
}

fn decode_bytes_latin1_fallback(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

/// Executes an HTTP request (GET or POST with form) and manually follows 3xx redirects
/// while maintaining per-host cookies.
async fn send_following_redirects(
    client: &Client,
    jar: &mut HostCookieJar,
    method: Method,
    start_url: &str,
    form: Option<&[(String, String)]>,
    extra_headers: &[(&str, &str)],
) -> Result<(Url, reqwest::StatusCode, Vec<u8>), String> {
    let mut current_url =
        Url::parse(start_url).map_err(|e| format!("URL inválida ({start_url}): {e}"))?;
    let mut current_method = method;
    let mut pending_form: Option<Vec<(String, String)>> = form.map(|f| f.to_vec());

    for _hop in 0..16 {
        let mut req = client.request(current_method.clone(), current_url.clone());
        if let Some(cookie_hdr) = jar.header_for(&current_url) {
            req = req.header(header::COOKIE, cookie_hdr);
        }
        for (k, v) in extra_headers {
            req = req.header(*k, *v);
        }
        if let Some(ref f) = pending_form {
            req = req.form(f);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("Error de red conectando con {}: {e}", current_url.host_str().unwrap_or("SIGMA")))?;

        let status = resp.status();
        jar.ingest(&current_url, resp.headers());

        if status.is_redirection() {
            let Some(loc_hdr) = resp.headers().get(header::LOCATION) else {
                let bytes = resp.bytes().await.unwrap_or_default().to_vec();
                return Ok((current_url, status, bytes));
            };
            let loc_str = loc_hdr
                .to_str()
                .map_err(|_| "Cabecera Location inválida en redirección SIGMA".to_string())?
                .trim();
            current_url = current_url
                .join(loc_str)
                .map_err(|e| format!("Error resolviendo redirección ({loc_str}): {e}"))?;
            // Standard 301/302/303 redirect switches POST -> GET
            if status == reqwest::StatusCode::SEE_OTHER
                || status == reqwest::StatusCode::FOUND
                || status == reqwest::StatusCode::MOVED_PERMANENTLY
            {
                current_method = Method::GET;
                pending_form = None;
            }
            continue;
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Error leyendo respuesta HTTP: {e}"))?
            .to_vec();
        return Ok((current_url, status, bytes));
    }

    Err("Demasiadas redirecciones al conectar con SIGMA".to_string())
}

/// Decodes common HTML named & numeric entities (including Spanish accents and &middot;).
pub fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if ch == '&' {
            let rest = &input[i + 1..];
            if let Some(semi_pos) = rest.find(';') {
                if semi_pos > 0 && semi_pos <= 12 {
                    let entity = &rest[..semi_pos];
                    if let Some(decoded) = resolve_html_entity(entity) {
                        out.push_str(&decoded);
                        // advance iterator past ';'
                        let target_end = i + 1 + semi_pos;
                        while let Some(&(next_i, _)) = chars.peek() {
                            chars.next();
                            if next_i >= target_end {
                                break;
                            }
                        }
                        continue;
                    }
                }
            }
        }
        out.push(ch);
    }
    out
}

fn resolve_html_entity(entity: &str) -> Option<String> {
    if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
        let code = u32::from_str_radix(hex, 16).ok()?;
        return char::from_u32(code).map(|c| c.to_string());
    }
    if let Some(dec) = entity.strip_prefix('#') {
        let code = dec.parse::<u32>().ok()?;
        return char::from_u32(code).map(|c| c.to_string());
    }
    let s = match entity {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => " ",
        "middot" => "·",
        "Aacute" => "Á",
        "Eacute" => "É",
        "Iacute" => "Í",
        "Oacute" => "Ó",
        "Uacute" => "Ú",
        "aacute" => "á",
        "eacute" => "é",
        "iacute" => "í",
        "oacute" => "ó",
        "uacute" => "ú",
        "Ntilde" => "Ñ",
        "ntilde" => "ñ",
        "Uuml" => "Ü",
        "uuml" => "ü",
        "Agrave" => "À",
        "Egrave" => "È",
        "Igrave" => "Ì",
        "Ograve" => "Ò",
        "Ugrave" => "Ù",
        "agrave" => "à",
        "egrave" => "è",
        "igrave" => "ì",
        "ograve" => "ò",
        "ugrave" => "ù",
        "Ccedil" => "Ç",
        "ccedil" => "ç",
        "ordm" => "º",
        "ordf" => "ª",
        "iquest" => "¿",
        "iexcl" => "¡",
        _ => return None,
    };
    Some(s.to_string())
}

/// Extracts an HTML attribute value (single or double quoted) from a tag string.
fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = attr_name.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(pos) = lower[search_from..].find(&needle) {
        let abs_pos = search_from + pos;
        // Ensure word boundary before attr_name
        if abs_pos > 0 {
            let prev = lower.as_bytes()[abs_pos - 1];
            if prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'-' {
                search_from = abs_pos + needle.len();
                continue;
            }
        }
        let after = &tag[abs_pos + needle.len()..];
        let trimmed = after.trim_start();
        if let Some(rest) = trimmed.strip_prefix('=') {
            let val_start = rest.trim_start();
            if let Some(q) = val_start.chars().next() {
                if q == '"' || q == '\'' {
                    let inner = &val_start[1..];
                    if let Some(end_q) = inner.find(q) {
                        return Some(decode_html_entities(&inner[..end_q]));
                    }
                } else {
                    let end = val_start
                        .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                        .unwrap_or(val_start.len());
                    return Some(decode_html_entities(&val_start[..end]));
                }
            }
        }
        search_from = abs_pos + needle.len();
    }
    None
}

/// Extracts all `<input ...>` tags inside a chunk of HTML and returns `(name, value)` pairs.
fn extract_inputs_map(html: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<input") {
        let start = pos + rel;
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        if let Some(name) = extract_attr(tag, "name") {
            let value = extract_attr(tag, "value").unwrap_or_default();
            map.entry(name).or_insert(value);
        }
        pos = start + end_rel + 1;
    }
    map
}

/// Extracts the `<form ...>...</form>` block matching an optional substring (e.g. `formulario1` or `SAMLResponse`).
fn extract_form_block<'a>(html: &'a str, must_contain: &str) -> Option<(String, &'a str)> {
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<form") {
        let start = pos + rel;
        let open_end_rel = html[start..].find('>')?;
        let open_tag = &html[start..=start + open_end_rel];
        let close_pos = lower[start + open_end_rel..]
            .find("</form>")
            .map(|p| start + open_end_rel + p + 7)
            .unwrap_or(html.len());
        let block = &html[start..close_pos];
        if must_contain.is_empty() || block.contains(must_contain) {
            let action = extract_attr(open_tag, "action").unwrap_or_default();
            return Some((action, block));
        }
        pos = close_pos;
    }
    None
}

/// Extracts `<option value="...">` values from a `<select ... name="...">` element.
/// Returns `(all_values, selected_value)`.
fn extract_select_options(html: &str, select_name: &str) -> (Vec<String>, Option<String>) {
    let lower = html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<select") {
        let start = pos + rel;
        let Some(open_end_rel) = html[start..].find('>') else {
            break;
        };
        let open_tag = &html[start..=start + open_end_rel];
        let close_pos = lower[start + open_end_rel..]
            .find("</select>")
            .map(|p| start + open_end_rel + p)
            .unwrap_or(html.len());

        let name = extract_attr(open_tag, "name").unwrap_or_default();
        let id = extract_attr(open_tag, "id").unwrap_or_default();
        if name.eq_ignore_ascii_case(select_name) || id.eq_ignore_ascii_case(select_name) {
            let inner = &html[start + open_end_rel + 1..close_pos];
            let inner_lower = inner.to_ascii_lowercase();
            let mut values = Vec::new();
            let mut selected = None;
            let mut opt_pos = 0;
            while let Some(opt_rel) = inner_lower[opt_pos..].find("<option") {
                let o_start = opt_pos + opt_rel;
                let Some(o_end_rel) = inner[o_start..].find('>') else {
                    break;
                };
                let o_tag = &inner[o_start..=o_start + o_end_rel];
                if let Some(val) = extract_attr(o_tag, "value") {
                    if o_tag.to_ascii_lowercase().contains("selected") && selected.is_none() {
                        selected = Some(val.clone());
                    }
                    values.push(val);
                }
                opt_pos = o_start + o_end_rel + 1;
            }
            return (values, selected);
        }
        pos = close_pos + 1;
    }
    (Vec::new(), None)
}

/// Strips HTML tags for short diagnostic snippets in error messages.
fn html_preview_snippet(html: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    let mut in_script_or_style = false;
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() && out.len() < max_chars {
        if !in_tag && lower[i..].starts_with("<script") {
            in_script_or_style = true;
            in_tag = true;
            i += 1;
            continue;
        }
        if !in_tag && lower[i..].starts_with("<style") {
            in_script_or_style = true;
            in_tag = true;
            i += 1;
            continue;
        }
        if in_script_or_style && (lower[i..].starts_with("</script") || lower[i..].starts_with("</style")) {
            in_script_or_style = false;
            in_tag = true;
            i += 1;
            continue;
        }
        let ch = html[i..].chars().next().unwrap_or(' ');
        i += ch.len_utf8();
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag && !in_script_or_style {
            if ch.is_whitespace() {
                if !out.ends_with(' ') && !out.is_empty() {
                    out.push(' ');
                }
            } else {
                out.push(ch);
            }
        }
    }
    decode_html_entities(out.trim())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Parses SIGMA's `cosmos -> pds` JS bridge (`tmp += "/pds/control/..." + ...; <BODY onLoad="window.location=tmp;">`).
fn extract_sigma_uses_tmp_url(html: &str, current_url: &Url) -> Option<String> {
    if !html.contains("tmp +=") && !html.contains("tmp+=") {
        return None;
    }
    let scheme = current_url.scheme();
    let host = current_url.host_str().unwrap_or("academicos.unavarra.es");
    let port_str = current_url
        .port()
        .map(|p| p.to_string())
        .unwrap_or_default();

    let mut path_and_query = String::new();
    for line in html.lines() {
        let trimmed = line.trim();
        let rhs_opt = trimmed
            .strip_prefix("tmp +=")
            .or_else(|| trimmed.strip_prefix("tmp+="));
        let Some(rhs_raw) = rhs_opt else {
            continue;
        };
        let rhs = rhs_raw.trim().trim_end_matches(';').trim();
        for token in rhs.split('+') {
            let tok = token.trim();
            if (tok.starts_with('"') && tok.ends_with('"') && tok.len() >= 2)
                || (tok.starts_with('\'') && tok.ends_with('\'') && tok.len() >= 2)
            {
                path_and_query.push_str(&tok[1..tok.len() - 1]);
            } else if tok == "protocol" {
                path_and_query.push_str(scheme);
            } else if tok == "window.location.protocol" {
                path_and_query.push_str(scheme);
                path_and_query.push(':');
            } else if tok == "window.location.hostname" {
                path_and_query.push_str(host);
            } else if tok == "window.location.port" {
                path_and_query.push_str(&port_str);
            }
        }
    }

    if path_and_query.starts_with('/') {
        let origin = if port_str.is_empty() {
            format!("{scheme}://{host}")
        } else {
            format!("{scheme}://{host}:{port_str}")
        };
        Some(format!("{origin}{path_and_query}"))
    } else if path_and_query.starts_with("http://") || path_and_query.starts_with("https://") {
        Some(path_and_query)
    } else {
        None
    }
}

/// Extracts `Prefix?rnd=1234.0` from SIGMA JSP scripts (e.g. `PubliHoraAlumCalendario?rnd=722.0`).
fn extract_sigma_rnd_action(html: &str, prefix: &str, default_val: &str) -> String {
    if let Some(idx) = html.find(prefix) {
        let rest = &html[idx..];
        let end = rest
            .find(|c: char| c == '"' || c == '\'' || c == '<' || c == '>' || c.is_whitespace())
            .unwrap_or(rest.len());
        let cand = rest[..end].trim();
        if !cand.is_empty() {
            return cand.to_string();
        }
    }
    default_val.to_string()
}

/// Extracts a client-side redirect URL from `<meta http-equiv="refresh">` or JS `location` assignments.
fn extract_client_redirect(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();

    // 1. <meta http-equiv="refresh" content="0;url=...">
    if let Some(mpos) = lower.find("http-equiv") {
        let slice = &html[mpos..html.len().min(mpos + 400)];
        let slice_l = slice.to_ascii_lowercase();
        if slice_l.contains("refresh") {
            if let Some(url_idx) = slice_l.find("url=") {
                let rest = slice[url_idx + 4..].trim_start();
                let end = rest
                    .find(|c: char| c == '"' || c == '\'' || c == '>' || c.is_whitespace())
                    .unwrap_or(rest.len());
                let cand = decode_html_entities(&rest[..end]);
                if !cand.is_empty() {
                    return Some(cand);
                }
            }
        }
    }

    // 2. JS redirects like document.location.href = '...', window.location = '...', location.href = '...', location.replace('...')
    for needle in [
        "document.location.href",
        "window.location.href",
        "top.location.href",
        "self.location.href",
        "location.href",
        "window.location",
        "document.location",
        "location.replace(",
        "lanzarurlnaus(",
    ] {
        let mut search_from = 0;
        while let Some(pos) = lower[search_from..].find(needle) {
            let abs = search_from + pos;
            let after = &html[abs + needle.len()..];
            let trimmed = after.trim_start();
            let rest_opt = if needle.ends_with('(') {
                Some(trimmed)
            } else {
                trimmed.strip_prefix('=').map(|s| s.trim_start())
            };
            if let Some(val_start) = rest_opt {
                if let Some(q) = val_start.chars().next() {
                    if q == '\'' || q == '"' {
                        let inner = &val_start[1..];
                        if let Some(end_q) = inner.find(q) {
                            let cand = decode_html_entities(&inner[..end_q]);
                            if !cand.is_empty()
                                && !cand.starts_with("javascript:")
                                && !cand.starts_with('#')
                                && !cand.contains("salirSistema")
                                && !cand.contains("aplicacionesResponsive")
                            {
                                return Some(cand);
                            }
                        }
                    }
                }
            }
            search_from = abs + needle.len();
        }
    }

    None
}

/// Extracts the "Publicación horaria" tile URL (`javascript:lanzarUrlNaus('?@...')`)
/// from the NAUS home page on `academicos.unavarra.es/cosmos/Controlador/`.
fn extract_sigma_publi_naus_url(naus_html: &str) -> Option<String> {
    let lower = naus_html.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(rel) = lower[pos..].find("<a") {
        let start = pos + rel;
        let next_ch = lower.as_bytes().get(start + 2).copied().unwrap_or(b' ');
        if next_ch.is_ascii_alphanumeric() {
            pos = start + 2;
            continue;
        }
        let Some(open_end_rel) = naus_html[start..].find('>') else {
            break;
        };
        let open_tag = &naus_html[start..=start + open_end_rel];
        let close_pos = lower[start + open_end_rel..]
            .find("</a>")
            .map(|p| start + open_end_rel + p)
            .unwrap_or(naus_html.len());
        let inner = &naus_html[start + open_end_rel + 1..close_pos];
        let decoded_inner = decode_html_entities(inner).to_ascii_lowercase();

        if decoded_inner.contains("publicación horaria")
            || decoded_inner.contains("publicacion horaria")
        {
            if let Some(href) = extract_attr(open_tag, "href") {
                let href_trimmed = href.trim();
                let href_lower = href_trimmed.to_ascii_lowercase();
                if let Some(idx) = href_lower.find("lanzarurlnaus(") {
                    let after = href_trimmed[idx + "lanzarurlnaus(".len()..].trim_start();
                    if let Some(q) = after.chars().next() {
                        if q == '\'' || q == '"' {
                            let rest = &after[1..];
                            if let Some(end_q) = rest.find(q) {
                                let extracted = decode_html_entities(&rest[..end_q]);
                                if !extracted.is_empty() {
                                    return Some(extracted);
                                }
                            }
                        }
                    }
                } else if !href_trimmed.is_empty()
                    && !href_lower.starts_with("javascript:")
                    && !href_trimmed.starts_with('#')
                {
                    return Some(href_trimmed.to_string());
                }
            }
        }
        pos = close_pos + 1;
    }
    None
}

/// Extracts the "Tus Horarios" (`aplDestino=PUBLI`) URL from `portal.unavarra.es/group/estudiantes/servicios-sigma`.
fn extract_sigma_publi_url(portal_html: &str) -> Option<String> {
    let mut search_from = 0;
    while let Some(pos) = portal_html[search_from..].find("https://academicos.unavarra.es/cosmos/Controlador/") {
        let abs = search_from + pos;
        let rest = &portal_html[abs..];
        let end = rest
            .find(|c: char| c == '\'' || c == '"' || c == '<' || c == '>' || c == ')' || c.is_whitespace())
            .unwrap_or(rest.len());
        let candidate = decode_html_entities(&rest[..end]);
        if candidate.contains("aplDestino=PUBLI") {
            return Some(candidate);
        }
        search_from = abs + 20;
    }
    None
}

const SIGMA_DIRECT_LOGIN_URL: &str = "https://academicos.unavarra.es/cosmos/Controlador/?apl=Uninavs&idNav=inicio&NuevaSesionUsuario=true&NombreUsuarioAlumno=ALUMNO&idioma=es&pais=ES&gu=A";

/// Direct SIGMA login on `academicos.unavarra.es` (single-host, avoids `portal.unavarra.es`
/// `sso-cg` IP validation that fails on 5G CGNAT mobile data).
async fn acquire_sigma_publi_page_direct(
    client: &Client,
    jar: &mut HostCookieJar,
    clean_user: &str,
    password: &str,
) -> Result<(Url, String, Vec<String>), String> {
    // 1. Load SIGMA direct login page
    let (u1, _st1, b1) = send_following_redirects(
        client,
        jar,
        Method::GET,
        SIGMA_DIRECT_LOGIN_URL,
        None,
        &[],
    )
    .await?;
    let h1 = decode_bytes_latin1_fallback(&b1);

    let (form_action_raw, form_block) = extract_form_block(&h1, "idUsuario")
        .ok_or_else(|| "No se encontró el formulario de login directo en SIGMA.".to_string())?;
    let form_inputs = extract_inputs_map(form_block);
    let post_url = if form_action_raw.is_empty() {
        u1.to_string()
    } else {
        u1.join(&form_action_raw)
            .map(|u| u.to_string())
            .unwrap_or(form_action_raw)
    };

    let mut login_form: Vec<(String, String)> = Vec::new();
    for (k, v) in &form_inputs {
        if k == "idUsuario" || k == "password" {
            continue;
        }
        login_form.push((k.clone(), v.clone()));
    }
    login_form.push(("idUsuario".to_string(), clean_user.to_string()));
    login_form.push(("password".to_string(), password.to_string()));

    // 2. Submit credentials directly to academicos.unavarra.es
    let (u2, _st2, b2) = send_following_redirects(
        client,
        jar,
        Method::POST,
        &post_url,
        Some(&login_form),
        &[("Referer", u1.as_str())],
    )
    .await?;
    let h2 = decode_bytes_latin1_fallback(&b2);

    // 3. Locate the "Publicación horaria" tile on the NAUS home page
    let Some(publi_rel) = extract_sigma_publi_naus_url(&h2) else {
        if h2.contains("name=\"password\"") || h2.contains("name='password'") {
            return Err("Usuario o contraseña incorrectos en SIGMA.".to_string());
        }
        let snippet = html_preview_snippet(&h2, 140);
        return Err(format!(
            "No se encontró el acceso a Publicación horaria en SIGMA ({snippet})."
        ));
    };

    let publi_url = u2
        .join(&publi_rel)
        .map(|u| u.to_string())
        .unwrap_or(publi_rel);

    // 4. Open "Publicación horaria" (returns the cosmos -> pds JS handoff page)
    let (u3, _st3, b3) = send_following_redirects(
        client,
        jar,
        Method::GET,
        &publi_url,
        None,
        &[("Referer", u2.as_str())],
    )
    .await?;
    let h3 = decode_bytes_latin1_fallback(&b3);
    let trace = vec![format!("direct={}", u3.path())];
    Ok((u3, h3, trace))
}

/// Fallback SAML2 login via `portal.unavarra.es` -> `sso.unavarra.es` -> `servicios-sigma`.
async fn acquire_sigma_publi_page_saml(
    client: &Client,
    jar: &mut HostCookieJar,
    clean_user: &str,
    password: &str,
) -> Result<(Url, String, Vec<String>), String> {
    // 1. Start SAML2 login on portal.unavarra.es
    let saml_init_url = "https://portal.unavarra.es/c/portal/login?saveLastPath=false&redirect=%2Fgroup%2Festudiantes%2Fservicios-sigma&idpEntityId=https%3A%2F%2Fsso.unavarra.es%2FSAML2%2F";
    let (u1, _st1, b1) =
        send_following_redirects(client, jar, Method::GET, saml_init_url, None, &[]).await?;
    let h1 = decode_bytes_latin1_fallback(&b1);

    let (sso_action_raw, form1_block) = extract_form_block(&h1, "SAMLRequest")
        .ok_or_else(|| "No se pudo iniciar el login SAML2 en el Portal UPNA.".to_string())?;
    let inputs1 = extract_inputs_map(form1_block);
    let saml_request = inputs1
        .get("SAMLRequest")
        .cloned()
        .ok_or_else(|| "Falta SAMLRequest en la respuesta del Portal UPNA.".to_string())?;
    let relay_state = inputs1.get("RelayState").cloned().unwrap_or_default();
    let sso_url = if sso_action_raw.is_empty() {
        "https://sso.unavarra.es/SAML2/SSOService.php".to_string()
    } else {
        u1.join(&sso_action_raw)
            .map(|u| u.to_string())
            .unwrap_or(sso_action_raw)
    };

    // 2. POST SAMLRequest to sso.unavarra.es to get the adAS login form
    let form_to_sso = vec![
        ("RelayState".to_string(), relay_state),
        ("SAMLRequest".to_string(), saml_request),
    ];
    let (u2, _st2, b2) = send_following_redirects(
        client,
        jar,
        Method::POST,
        &sso_url,
        Some(&form_to_sso),
        &[],
    )
    .await?;
    let h2 = decode_bytes_latin1_fallback(&b2);

    // 3. Fill adAS login form (formulario1)
    let (adas_action_raw, adas_block) = extract_form_block(&h2, "adAS_username")
        .ok_or_else(|| "No se encontró el formulario de autenticación en sso.unavarra.es.".to_string())?;
    let adas_inputs = extract_inputs_map(adas_block);
    let adas_url = if adas_action_raw.is_empty() {
        u2.to_string()
    } else {
        u2.join(&adas_action_raw)
            .map(|u| u.to_string())
            .unwrap_or(adas_action_raw)
    };

    let mut login_form: Vec<(String, String)> = Vec::new();
    for (k, v) in &adas_inputs {
        if k == "adAS_username" || k == "adAS_password" || k == "adAS_submit" {
            continue;
        }
        login_form.push((k.clone(), v.clone()));
    }
    login_form.push(("adAS_username".to_string(), clean_user.to_string()));
    login_form.push(("adAS_password".to_string(), password.to_string()));
    login_form.push(("adAS_submit".to_string(), "Aceptar".to_string()));

    let (u3, _st3, b3) = send_following_redirects(
        client,
        jar,
        Method::POST,
        &adas_url,
        Some(&login_form),
        &[],
    )
    .await?;
    let h3 = decode_bytes_latin1_fallback(&b3);

    // 4. Extract SAMLResponse and POST back to portal.unavarra.es/c/portal/saml/acs
    let Some((acs_action_raw, acs_block)) = extract_form_block(&h3, "SAMLResponse") else {
        if h3.contains("adAS_password") {
            return Err("Usuario o contraseña incorrectos en SSO UPNA.".to_string());
        }
        return Err("No se recibió SAMLResponse desde sso.unavarra.es.".to_string());
    };
    let acs_inputs = extract_inputs_map(acs_block);
    let saml_response = acs_inputs
        .get("SAMLResponse")
        .cloned()
        .ok_or_else(|| "Falta SAMLResponse en la respuesta de SSO UPNA.".to_string())?;
    let acs_relay = acs_inputs.get("RelayState").cloned().unwrap_or_default();
    let acs_url = if acs_action_raw.is_empty() {
        "https://portal.unavarra.es/c/portal/saml/acs".to_string()
    } else {
        u3.join(&acs_action_raw)
            .map(|u| u.to_string())
            .unwrap_or(acs_action_raw)
    };

    let acs_form = vec![
        ("SAMLResponse".to_string(), saml_response),
        ("RelayState".to_string(), acs_relay),
    ];
    let (_u4, _st4, b4) = send_following_redirects(
        client,
        jar,
        Method::POST,
        &acs_url,
        Some(&acs_form),
        &[],
    )
    .await?;
    let mut portal_html = decode_bytes_latin1_fallback(&b4);

    // Ensure we are on servicios-sigma page
    let publi_url = match extract_sigma_publi_url(&portal_html) {
        Some(url) => url,
        None => {
            let (_u5, _st5, b5) = send_following_redirects(
                client,
                jar,
                Method::GET,
                "https://portal.unavarra.es/group/estudiantes/servicios-sigma",
                None,
                &[],
            )
            .await?;
            portal_html = decode_bytes_latin1_fallback(&b5);
            extract_sigma_publi_url(&portal_html).ok_or_else(|| {
                "No se encontró el enlace 'Tus Horarios' en el Portal de Servicios UPNA."
                    .to_string()
            })?
        }
    };

    // 5. Follow the one-time sso-cg link into academicos.unavarra.es
    let (u6, _st6, b6) =
        send_following_redirects(client, jar, Method::GET, &publi_url, None, &[]).await?;
    let sigma_html = decode_bytes_latin1_fallback(&b6);
    let trace = vec![format!("saml={}", u6.path())];
    Ok((u6, sigma_html, trace))
}

/// Authenticates against SIGMA (direct login on `academicos.unavarra.es`, with SAML2 fallback)
/// and initializes the `PubliHoraAlumCalendario` session for all enrolled subjects.
async fn login_sigma_and_init_calendar(
    username: &str,
    password: &str,
) -> Result<(HostCookieJar, String), String> {
    let clean_user = normalize_username(username);
    if clean_user.is_empty() || password.is_empty() {
        return Err("Faltan credenciales UPNA para acceder al horario.".to_string());
    }

    let client = build_no_redirect_client()?;
    let mut jar = HostCookieJar::default();

    let (mut sigma_url, mut sigma_html, mut trace) =
        match acquire_sigma_publi_page_direct(&client, &mut jar, &clean_user, password).await {
            Ok(res) => res,
            Err(direct_err) => {
                if direct_err.contains("Usuario o contraseña incorrectos") {
                    return Err(direct_err);
                }
                jar = HostCookieJar::default();
                acquire_sigma_publi_page_saml(&client, &mut jar, &clean_user, password)
                    .await
                    .map_err(|_| direct_err)?
            }
        };

    // Follow any intermediate SIGMA bridge pages (auto-submit forms, JS/meta redirects, or PubliHoraAlum link)
    for _bridge_hop in 0..6 {
        if sigma_html.contains("id=\"formu_Edi\"")
            || sigma_html.contains("name=\"formu_Edi\"")
            || sigma_html.contains("selecionarRangoHorarios")
        {
            break;
        }

        // 0) SIGMA cosmos -> pds JS handoff (`tmp += "/pds/control/PubliHoraAlum?...&token=..."`)
        if let Some(uses_url) = extract_sigma_uses_tmp_url(&sigma_html, &sigma_url) {
            if sigma_html.contains("Delete_JSESSIONID") {
                if let Some(host_map) = jar.by_host.get_mut("academicos.unavarra.es") {
                    host_map.retain(|(path, name), _| {
                        !(name.eq_ignore_ascii_case("JSESSIONID")
                            && (path == "/" || path.starts_with("/pds")))
                    });
                }
            }
            trace.push("uses_tmp->/pds/control/PubliHoraAlum".to_string());
            let (un, _stn, bn) = send_following_redirects(
                &client,
                &mut jar,
                Method::GET,
                &uses_url,
                None,
                &[("Referer", sigma_url.as_str())],
            )
            .await?;
            sigma_url = un;
            sigma_html = decode_bytes_latin1_fallback(&bn);
            trace.push(format!("landed={}", sigma_url.path()));
            continue;
        }

        // a) Check for an auto-submit <form> (common in SIGMA cosmos -> pds handoff)
        let mut followed = false;
        let lower_html = sigma_html.to_ascii_lowercase();
        let has_auto_submit = lower_html.contains(".submit()");
        if has_auto_submit {
            if let Some((action_raw, form_block)) = extract_form_block(&sigma_html, "") {
                if !action_raw.starts_with("javascript:") && !action_raw.is_empty() {
                    let inputs = extract_inputs_map(form_block);
                    let form_vec: Vec<(String, String)> = inputs.into_iter().collect();
                    let method = if form_block.to_ascii_lowercase().contains("method=\"get\"")
                        || form_block.to_ascii_lowercase().contains("method='get'")
                    {
                        Method::GET
                    } else {
                        Method::POST
                    };
                    if let Ok(next_u) = sigma_url.join(&action_raw) {
                        trace.push(format!("form->{}(n={})", next_u.path(), form_vec.len()));
                        let (un, _stn, bn) = send_following_redirects(
                            &client,
                            &mut jar,
                            method.clone(),
                            next_u.as_str(),
                            if method == Method::POST {
                                Some(&form_vec)
                            } else {
                                None
                            },
                            &[],
                        )
                        .await?;
                        sigma_url = un;
                        sigma_html = decode_bytes_latin1_fallback(&bn);
                        trace.push(format!("landed={}", sigma_url.path()));
                        followed = true;
                    }
                }
            }
        }
        if followed {
            continue;
        }

        // b) Check for meta refresh or JS location redirect
        if let Some(redir) = extract_client_redirect(&sigma_html) {
            if let Ok(next_u) = sigma_url.join(&redir) {
                if next_u != sigma_url {
                    trace.push(format!("redir->{}", next_u.path()));
                    let (un, _stn, bn) = send_following_redirects(
                        &client,
                        &mut jar,
                        Method::GET,
                        next_u.as_str(),
                        None,
                        &[],
                    )
                    .await?;
                    sigma_url = un;
                    sigma_html = decode_bytes_latin1_fallback(&bn);
                    trace.push(format!("landed={}", sigma_url.path()));
                    continue;
                }
            }
        }

        // c) Check for a direct PubliHoraAlum? link in the sidebar/menu
        if let Some(idx) = sigma_html.find("PubliHoraAlum?") {
            let rest = &sigma_html[idx..];
            let end = rest
                .find(|c: char| c == '"' || c == '\'' || c == '<' || c.is_whitespace())
                .unwrap_or(rest.len());
            let rel_link = decode_html_entities(&rest[..end]);
            let base = if sigma_url.path().contains("/pds/control/") {
                sigma_url.clone()
            } else {
                Url::parse("https://academicos.unavarra.es/pds/control/").unwrap_or_else(|_| sigma_url.clone())
            };
            if let Ok(next_u) = base.join(&rel_link) {
                trace.push(format!("publi->{}", next_u.path()));
                let (un, _stn, bn) = send_following_redirects(
                    &client,
                    &mut jar,
                    Method::GET,
                    next_u.as_str(),
                    None,
                    &[],
                )
                .await?;
                sigma_url = un;
                sigma_html = decode_bytes_latin1_fallback(&bn);
                trace.push(format!("landed={}", sigma_url.path()));
                continue;
            }
        }

        break;
    }

    let ajax_action: String;

    // 6. If we haven't already landed on the calendar, parse #formu_Edi and POST to PubliHoraAlumCalendario
    if !sigma_html.contains("selecionarRangoHorarios") {
        if !sigma_html.contains("formu_Edi") && !sigma_html.contains("asignaturas") {
            let snippet = html_preview_snippet(&sigma_html, 140);
            return Err(format!(
                "SIGMA no cargó el formulario de horarios (trace: {}, respuesta: {}).",
                trace.join(" | "),
                snippet
            ));
        }

        let (plan_opts, plan_sel) = extract_select_options(&sigma_html, "planDocente");
        let plan_docente = plan_sel
            .or_else(|| plan_opts.first().cloned())
            .unwrap_or_else(|| {
                let now = chrono::Local::now();
                let y = if now.month() >= 9 {
                    now.year()
                } else {
                    now.year() - 1
                };
                y.to_string()
            });

        let (_grupo_opts, grupo_sel) = extract_select_options(&sigma_html, "grupo");
        let grupo = grupo_sel.unwrap_or_else(|| "-1".to_string());

        let (asignaturas, _) = extract_select_options(&sigma_html, "asignaturas");

        let mut cal_form: Vec<(String, String)> = vec![
            ("planDocente".to_string(), plan_docente),
            ("trimestre".to_string(), "-2/-2".to_string()),
            ("grupo".to_string(), grupo),
            ("accesoSecretaria".to_string(), "N".to_string()),
        ];
        for cod in &asignaturas {
            let trimmed = cod.trim();
            if !trimmed.is_empty() {
                cal_form.push(("asignaturas".to_string(), trimmed.to_string()));
                cal_form.push((format!("asignatura{trimmed}"), trimmed.to_string()));
            }
        }

        let cal_action = extract_sigma_rnd_action(
            &sigma_html,
            "PubliHoraAlumCalendario?rnd=",
            "PubliHoraAlumCalendario?rnd=5341.0",
        );

        let cal_url = if sigma_url.path().contains("/pds/control/") {
            sigma_url
                .join(&cal_action)
                .map(|u| u.to_string())
                .unwrap_or_else(|_| {
                    format!("https://academicos.unavarra.es/pds/control/{cal_action}")
                })
        } else {
            format!("https://academicos.unavarra.es/pds/control/{cal_action}")
        };

        let (_u8, st8, b8) = send_following_redirects(
            &client,
            &mut jar,
            Method::POST,
            &cal_url,
            Some(&cal_form),
            &[("Referer", sigma_url.as_str())],
        )
        .await?;

        if !st8.is_success() {
            return Err(format!(
                "SIGMA devolvió HTTP {} al inicializar el calendario.",
                st8.as_u16()
            ));
        }
        let cal_html = decode_bytes_latin1_fallback(&b8);
        if !cal_html.contains("selecionarRangoHorarios") {
            let snippet = html_preview_snippet(&cal_html, 160);
            return Err(format!(
                "SIGMA no abrió el calendario tras enviar filtros ({snippet})."
            ));
        }
        ajax_action = extract_sigma_rnd_action(
            &cal_html,
            "[Ajax]selecionarRangoHorarios?rnd=",
            "[Ajax]selecionarRangoHorarios?rnd=7749.0",
        );
    } else {
        ajax_action = extract_sigma_rnd_action(
            &sigma_html,
            "[Ajax]selecionarRangoHorarios?rnd=",
            "[Ajax]selecionarRangoHorarios?rnd=7749.0",
        );
    }

    if !jar.has_host("academicos.unavarra.es") {
        return Err("No se obtuvo cookie de sesión de SIGMA (academicos.unavarra.es).".to_string());
    }

    if let Ok(mut guard) = session_cache().lock() {
        *guard = Some(CachedSigmaSession {
            username: clean_user,
            jar: jar.clone(),
            ajax_action: ajax_action.clone(),
            created_at: Instant::now(),
        });
    }

    Ok((jar, ajax_action))
}

async fn get_sigma_session(
    username: &str,
    password: &str,
    force_refresh: bool,
) -> Result<(HostCookieJar, String), String> {
    let clean_user = normalize_username(username);
    if !force_refresh {
        if let Ok(guard) = session_cache().lock() {
            if let Some(ref cached) = *guard {
                if cached.username == clean_user && cached.created_at.elapsed() < SESSION_TTL {
                    return Ok((cached.jar.clone(), cached.ajax_action.clone()));
                }
            }
        }
    }
    login_sigma_and_init_calendar(username, password).await
}

/// Normalizes any `"YYYY-MM-DD"` date string to the Monday of that week (`"YYYY-MM-DD"`).
pub fn normalize_week_start(date_str: &str) -> Result<NaiveDate, String> {
    let date = NaiveDate::parse_from_str(date_str.trim(), "%Y-%m-%d")
        .map_err(|e| format!("Fecha inválida ({date_str}): {e}"))?;
    let days_from_mon = date.weekday().num_days_from_monday() as i64;
    Ok(date - chrono::Duration::days(days_from_mon))
}

/// Parses SIGMA's `[Ajax]selecionarRangoHorarios` JSON array into `Vec<ScheduleEvent>`.
pub fn parse_sigma_events_json(raw: &str, week_start: &str) -> Result<Vec<ScheduleEvent>, String> {
    let val: Value = serde_json::from_str(raw.trim())
        .map_err(|e| format!("Respuesta JSON inválida de SIGMA: {e}"))?;

    if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
        return Err(format!("SIGMA error: {err}"));
    }

    let arr = val
        .as_array()
        .ok_or_else(|| "SIGMA no devolvió una lista de eventos.".to_string())?;

    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        // Skip the trailing {"mostrarMensaje": ...} element
        let Some(start_raw) = obj.get("start").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(end_raw) = obj.get("end").and_then(|v| v.as_str()) else {
            continue;
        };

        let title_raw = obj.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let title = decode_html_entities(title_raw).trim().to_string();
        if title.is_empty() {
            continue;
        }

        let aula_raw = obj.get("aula").and_then(|v| v.as_str()).unwrap_or("");
        let aula = decode_html_entities(aula_raw).trim().to_string();

        let class_name = obj
            .get("className")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let is_holiday = obj
            .get("festivoNoLectivo")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || class_name == "festiu"
            || class_name == "nolectiu"
            || class_name == "vacances";

        let cod_asignatura = match obj.get("codAsignatura") {
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::String(s)) => s.trim().to_string(),
            _ => String::new(),
        };

        let bloc_id = obj
            .get("blocID")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);

        // Parse "YYYY-MM-DD HH:MM:SS"
        let (date, start_time) = split_sigma_datetime(start_raw);
        let (_end_date, end_time) = split_sigma_datetime(end_raw);
        if date.is_empty() || start_time.is_empty() || end_time.is_empty() {
            continue;
        }

        let day_of_week = NaiveDate::parse_from_str(&date, "%Y-%m-%d")
            .map(|d| d.weekday().number_from_monday() as i32)
            .unwrap_or(1);

        let event_key = format!(
            "{}|{}|{}|{}|{}",
            start_raw.trim(),
            end_raw.trim(),
            cod_asignatura,
            bloc_id,
            aula
        );

        out.push(ScheduleEvent {
            event_key,
            week_start: week_start.to_string(),
            date,
            day_of_week,
            start_time,
            end_time,
            start_raw: start_raw.trim().to_string(),
            end_raw: end_raw.trim().to_string(),
            title,
            aula,
            cod_asignatura,
            class_name,
            is_holiday,
            bloc_id,
        });
    }

    out.sort_by(|a, b| {
        a.date
            .cmp(&b.date)
            .then_with(|| a.start_time.cmp(&b.start_time))
            .then_with(|| a.title.cmp(&b.title))
    });

    Ok(out)
}

fn split_sigma_datetime(s: &str) -> (String, String) {
    let trimmed = s.trim();
    let mut parts = trimmed.split_whitespace();
    let date = parts.next().unwrap_or("").to_string();
    let time_full = parts.next().unwrap_or("");
    let time_hm = if time_full.len() >= 5 {
        time_full[..5].to_string()
    } else {
        time_full.to_string()
    };
    (date, time_hm)
}

/// Fetches all SIGMA timetable events for the week containing `date_str` (`"YYYY-MM-DD"`).
pub async fn fetch_week_schedule(
    username: &str,
    password: &str,
    date_str: &str,
) -> Result<(String, Vec<ScheduleEvent>), String> {
    let monday = normalize_week_start(date_str)?;
    let week_start = monday.format("%Y-%m-%d").to_string();

    let start_dt = monday
        .and_hms_opt(0, 0, 0)
        .ok_or_else(|| "Error calculando timestamp de inicio de semana".to_string())?
        .and_utc();
    let start_ts = start_dt.timestamp();
    // SIGMA FullCalendar requests Monday 00:00 UTC -> Saturday 00:00 UTC (5 days)
    let end_ts = start_ts + 5 * 86_400;

    let client = build_no_redirect_client()?;

    for attempt in 0..2 {
        let (mut jar, ajax_action) = get_sigma_session(username, password, attempt > 0).await?;
        let sep = if ajax_action.contains('?') { '&' } else { '?' };
        let url = format!(
            "https://academicos.unavarra.es/pds/control/{ajax_action}{sep}start={start_ts}&end={end_ts}"
        );

        let (_u, status, bytes) = send_following_redirects(
            &client,
            &mut jar,
            Method::GET,
            &url,
            None,
            &[
                ("X-Requested-With", "XMLHttpRequest"),
                ("Accept", "application/json, text/javascript, */*; q=0.01"),
                (
                    "Referer",
                    "https://academicos.unavarra.es/pds/control/PubliHoraAlumCalendario",
                ),
            ],
        )
        .await?;

        let body = decode_bytes_latin1_fallback(&bytes);

        if status.is_success() && body.trim_start().starts_with('[') {
            match parse_sigma_events_json(&body, &week_start) {
                Ok(events) => return Ok((week_start, events)),
                Err(e) if attempt == 0 => {
                    clear_cached_session();
                    let _ = e;
                    continue;
                }
                Err(e) => return Err(e),
            }
        }

        // Session expired or SIGMA returned an error object / HTML timeout page -> retry once
        if attempt == 0 {
            clear_cached_session();
            continue;
        }

        if let Ok(v) = serde_json::from_str::<Value>(body.trim()) {
            if let Some(err) = v.get("error").and_then(|e| e.as_str()) {
                return Err(format!("SIGMA devolvió un error: {err}"));
            }
        }
        let snippet = html_preview_snippet(&body, 140);
        return Err(format!(
            "No se pudo obtener el horario de SIGMA (HTTP {}: {}).",
            status.as_u16(),
            snippet
        ));
    }

    Err("No se pudo obtener el horario de SIGMA.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_decode_html_entities() {
        assert_eq!(decode_html_entities("F&Iacute;SICA"), "FÍSICA");
        assert_eq!(
            decode_html_entities("INGENIER&Iacute;A DEL SOFTWARE"),
            "INGENIERÍA DEL SOFTWARE"
        );
        assert_eq!(decode_html_entities("MATEM&Aacute;TICAS I"), "MATEMÁTICAS I");
        assert_eq!(decode_html_entities("D&iacute;a festivo - "), "Día festivo - ");
        assert_eq!(
            decode_html_entities("&middot; MAR&Iacute;A JOS&Eacute; ASIAIN OLLO"),
            "· MARÍA JOSÉ ASIAIN OLLO"
        );
    }

    #[test]
    fn test_parse_sigma_events_json() {
        let sample = r#"[
          {
            "title": "F&Iacute;SICA",
            "aula": "A-322 - Piso 3 Aulario",
            "codAsignatura": 240107,
            "blocID": -535220487,
            "start": "2026-12-11 12:00:00",
            "end": "2026-12-11 14:00:00",
            "className": "assig10",
            "festivoNoLectivo": false
          },
          {
            "title": "D&iacute;a festivo - ",
            "start": "2026-12-08 08:00:00",
            "end": "2026-12-08 21:00:00",
            "className": "festiu",
            "festivoNoLectivo": true
          },
          {
            "mostrarMensaje": false
          }
        ]"#;

        let events = parse_sigma_events_json(sample, "2026-12-07").expect("parse ok");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].date, "2026-12-08");
        assert_eq!(events[0].day_of_week, 2); // Tuesday
        assert!(events[0].is_holiday);

        assert_eq!(events[1].title, "FÍSICA");
        assert_eq!(events[1].aula, "A-322 - Piso 3 Aulario");
        assert_eq!(events[1].start_time, "12:00");
        assert_eq!(events[1].end_time, "14:00");
        assert_eq!(events[1].day_of_week, 5); // Friday
        assert!(!events[1].is_holiday);
    }

    #[test]
    fn test_normalize_week_start() {
        assert_eq!(
            normalize_week_start("2026-12-13").unwrap().to_string(),
            "2026-12-07"
        );
        assert_eq!(
            normalize_week_start("2026-12-14").unwrap().to_string(),
            "2026-12-14"
        );
    }

    #[test]
    fn test_extract_sigma_uses_tmp_url() {
        let bridge_html = r#"
        <HTML><head><SCRIPT language="JavaScript">
            var tmp = window.location.protocol+"//"+window.location.hostname+":"+window.location.port;
            var protocol = window.location.protocol;
            protocol = protocol.substring(0,protocol.length-1);
            tmp += "/pds/control/PubliHoraAlum?idusuario=00000000A"+"&USESCargarNavegacion=true&idUsuario="+"00000000A&";
            tmp += "token=abcdef0123456789&protocol="+protocol+"&hostname="+window.location.hostname+"&port="+window.location.port;
        </SCRIPT></head><BODY onLoad="window.location=tmp;"></BODY></HTML>
        "#;
        let base = Url::parse("https://academicos.unavarra.es/cosmos/Controlador/?apl=Uninavs").unwrap();
        let extracted = extract_sigma_uses_tmp_url(bridge_html, &base).expect("should extract tmp url");
        assert_eq!(
            extracted,
            "https://academicos.unavarra.es/pds/control/PubliHoraAlum?idusuario=00000000A&USESCargarNavegacion=true&idUsuario=00000000A&token=abcdef0123456789&protocol=https&hostname=academicos.unavarra.es&port="
        );
    }

    #[test]
    fn test_extract_direct_login_form_and_naus_publi_tile() {
        let login_html = r#"
        <form method="post" action="/cosmos/Controlador/?@aaaa=@bbbb&@cccc=@dddd" class="form-horizontal" name="formu">
            <input type="text" id="idUsuario" name="idUsuario" value="">
            <input type="password" id="password" name="password" value="">
        </form>
        "#;
        let (action, block) = extract_form_block(login_html, "idUsuario").expect("formu");
        assert_eq!(action, "/cosmos/Controlador/?@aaaa=@bbbb&@cccc=@dddd");
        let inputs = extract_inputs_map(block);
        assert!(inputs.contains_key("idUsuario"));
        assert!(inputs.contains_key("password"));

        let naus_html = r#"
        <div class="col-md-3">
            <a class="shortcut-tiles tiles-info" href="javascript:lanzarUrlNaus('?@1111=@2222')">
                <div class="tiles-footer">Expediente</div>
            </a>
            <a class="shortcut-tiles tiles-green" href="javascript:lanzarUrlNaus('?@3333=@4444&@5555=@6666')">
                <div class="tiles-body"><i class="fa fa-calendar"></i></div>
                <div class="tiles-footer">Publicaci&oacute;n horaria</div>
            </a>
        </div>
        "#;
        let publi_rel = extract_sigma_publi_naus_url(naus_html).expect("publi tile");
        assert_eq!(publi_rel, "?@3333=@4444&@5555=@6666");
    }
}
