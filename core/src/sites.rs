use crate::announcements::{fetch_sakai_json, get_sakai_session_cookie};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SakaiSite {
    pub site_id: String,
    pub name: String,
    pub code: String,
    pub language_code: i32,
    pub academic_year: Option<i32>,
}

/// Parses `YYYY_0_CODE_LANG` style UPNA site IDs into `(year, code, lang_code)`.
fn parse_upna_site_id(site_id: &str) -> (Option<i32>, String, i32) {
    let parts: Vec<&str> = site_id.split('_').collect();
    if parts.len() >= 4 {
        let year = parts[0].parse::<i32>().ok();
        let code = parts[2].trim().to_string();
        let lang = parts[3].parse::<i32>().unwrap_or(1);
        if !code.is_empty() {
            return (year, code, lang);
        }
    }
    (None, site_id.to_string(), 1)
}

/// Parses Sakai `/direct/site.json?_limit=200`, keeping only `type == "course_asig"`
/// and using `shortDescription` (falling back to `title`) as the subject name.
pub fn parse_course_sites_json(raw: &str) -> Result<Vec<SakaiSite>, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Error parseando JSON de sitios de MiAulario: {e}"))?;

    let collection = root
        .get("site_collection")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut sites = Vec::new();
    for entry in collection {
        let Some(obj) = entry.as_object() else {
            continue;
        };

        let site_type = obj
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if site_type != "course_asig" {
            continue;
        }

        let site_id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("entityId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        if site_id.is_empty() {
            continue;
        }

        let name = obj
            .get("shortDescription")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                obj.get("title")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                obj.get("entityTitle")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or(&site_id)
            .to_string();

        let (academic_year, code, language_code) = parse_upna_site_id(&site_id);

        sites.push(SakaiSite {
            site_id,
            name,
            code,
            language_code,
            academic_year,
        });
    }

    sites.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(sites)
}

pub async fn fetch_my_course_sites(
    username: &str,
    password: &str,
) -> Result<Vec<SakaiSite>, String> {
    let raw = fetch_sakai_json(username, password, "/site.json?_limit=200").await?;
    parse_course_sites_json(&raw)
}

fn is_citas_page(obj: &serde_json::Map<String, Value>) -> bool {
    if let Some(tools) = obj.get("tools").and_then(|v| v.as_array()) {
        for t in tools {
            if let Some(tid) = t.get("toolId").and_then(|v| v.as_str()) {
                if tid.trim().eq_ignore_ascii_case("sakai.signup") {
                    return true;
                }
            }
        }
    }
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    matches!(title.as_str(), "citas" | "hitzorduak" | "sign-up" | "signup")
}

pub fn parse_citas_url_from_pages_json(raw: &str, site_id: &str) -> Result<Option<String>, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Error parseando páginas del sitio: {e}"))?;

    let pages: Vec<Value> = if let Some(arr) = root.as_array() {
        arr.clone()
    } else if let Some(arr) = root.get("site_collection").and_then(|v| v.as_array()) {
        arr.clone()
    } else if let Some(arr) = root.get("pages").and_then(|v| v.as_array()) {
        arr.clone()
    } else {
        Vec::new()
    };

    for entry in pages {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        if !is_citas_page(obj) {
            continue;
        }
        if let Some(url) = obj.get("url").and_then(|v| v.as_str()) {
            let clean = url.trim();
            if clean.starts_with("http://") || clean.starts_with("https://") {
                return Ok(Some(clean.to_string()));
            }
        }
        if let Some(page_id) = obj.get("id").and_then(|v| v.as_str()) {
            let clean_id = page_id.trim();
            if !clean_id.is_empty() && !site_id.trim().is_empty() {
                return Ok(Some(format!(
                    "https://miaulario.unavarra.es/portal/site/{}/page/{}",
                    site_id.trim(),
                    clean_id
                )));
            }
        }
    }
    Ok(None)
}

pub async fn fetch_subject_citas_url(
    username: &str,
    password: &str,
    site_id: &str,
) -> Result<Option<String>, String> {
    let clean_site = site_id.trim();
    if clean_site.is_empty() {
        return Ok(None);
    }
    let path = format!("/site/{clean_site}/pages.json");
    let raw = fetch_sakai_json(username, password, &path).await?;
    parse_citas_url_from_pages_json(&raw, clean_site)
}

pub async fn get_authenticated_citas_session(
    username: &str,
    password: &str,
    url: &str,
) -> Result<(String, String), String> {
    let cookie = get_sakai_session_cookie(username, password, false).await?;
    Ok((url.trim().to_string(), cookie))
}
