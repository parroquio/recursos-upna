use crate::announcements::fetch_sakai_json;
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
