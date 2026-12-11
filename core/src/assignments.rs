use crate::announcements::{fetch_sakai_json, get_sakai_session_cookie};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssignmentAttachment {
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub mime_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssignmentItem {
    pub id: String,
    pub site_id: String,
    pub site_title: String,
    pub title: String,
    pub instructions_html: String,
    pub status: String, // "OPEN" | "CLOSED" | "DRAFT" | etc.
    pub open_time_ms: i64,
    pub due_time_ms: i64,
    pub close_time_ms: i64,
    pub submission_status: String, // e.g. "Sin entregar", "Enviado", "Calificado", or raw Sakai status
    pub submitted: bool,
    pub graded: bool,
    pub grade: Option<String>,
    pub max_grade: Option<String>,
    pub allow_resubmission: bool,
    pub web_url: String,
    #[serde(default)]
    pub attachments: Vec<AssignmentAttachment>,
    #[serde(default)]
    pub is_seen: bool,
}

fn extract_time_ms(obj: &serde_json::Map<String, Value>, key: &str) -> i64 {
    let Some(val) = obj.get(key) else {
        return 0;
    };
    if let Some(n) = val.as_i64() {
        return n;
    }
    if let Some(map) = val.as_object() {
        if let Some(n) = map.get("epochSecond").and_then(|v| v.as_i64()) {
            return n * 1000;
        }
        if let Some(n) = map.get("time").and_then(|v| v.as_i64()) {
            return n;
        }
    }
    if let Some(s) = val.as_str() {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
            return dt.timestamp_millis();
        }
    }
    0
}

fn parse_attachments(val: Option<&Value>) -> Vec<AssignmentAttachment> {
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
            .unwrap_or_else(|| url.rsplit('/').next().unwrap_or("adjunto").to_string());
        let mime_type = obj
            .get("type")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        out.push(AssignmentAttachment {
            name,
            url,
            mime_type,
        });
    }
    out
}

fn parse_assignments_json(
    raw: &str,
    fallback_site_id: Option<&str>,
    fallback_site_title: Option<&str>,
) -> Result<Vec<AssignmentItem>, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Error parseando JSON de tareas: {e}"))?;

    let collection = root
        .get("assignment_collection")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut items = Vec::with_capacity(collection.len());
    for entry in collection {
        let Some(obj) = entry.as_object() else {
            continue;
        };

        let id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("entityId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() {
            continue;
        }

        let site_id = obj
            .get("context")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("siteId").and_then(|v| v.as_str()))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or(fallback_site_id)
            .unwrap_or("")
            .to_string();

        let site_title = obj
            .get("siteTitle")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or(fallback_site_title)
            .unwrap_or(&site_id)
            .to_string();

        let title = obj
            .get("title")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("entityTitle").and_then(|v| v.as_str()))
            .unwrap_or("(Sin título)")
            .trim()
            .to_string();

        let instructions_html = obj
            .get("instructions")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let status = obj
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("OPEN")
            .trim()
            .to_uppercase();

        let open_time_ms = extract_time_ms(obj, "openTime");
        let due_time_ms = extract_time_ms(obj, "dueTime");
        let close_time_ms = extract_time_ms(obj, "closeTime");

        let allow_resubmission = obj
            .get("allowResubmission")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let max_grade = obj
            .get("gradeScaleMaxPoints")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        // Inspect student's own submission in `submissions[0]`.
        // Note: Sakai sets `submitted: true` even when status is "No ha empezado"!
        // The reliable indicator is `dateSubmittedEpochSeconds > 0` (or non-empty `dateSubmitted`).
        let mut submitted = false;
        let mut submission_status = String::new();

        if let Some(subs) = obj.get("submissions").and_then(|v| v.as_array()) {
            if let Some(sub) = subs.first().and_then(|v| v.as_object()) {
                let raw_st = sub
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let date_sub_epoch = sub
                    .get("dateSubmittedEpochSeconds")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let date_sub_str = sub
                    .get("dateSubmitted")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                submitted = date_sub_epoch > 0 || !date_sub_str.is_empty();
                submission_status = raw_st;
            }
        }
        let graded = false;
        let grade: Option<String> = None;

        // Direct Sakai entityURL for this assignment (redirects to the exact assignment submission view)
        let web_url = obj
            .get("entityURL")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                if !id.is_empty() {
                    format!("https://miaulario.unavarra.es/direct/assignment/{id}")
                } else if !site_id.is_empty() {
                    format!("https://miaulario.unavarra.es/portal/site/{site_id}")
                } else {
                    "https://miaulario.unavarra.es/portal".to_string()
                }
            });

        let attachments = parse_attachments(obj.get("attachments"));

        items.push(AssignmentItem {
            id,
            site_id,
            site_title,
            title,
            instructions_html,
            status,
            open_time_ms,
            due_time_ms,
            close_time_ms,
            submission_status,
            submitted,
            graded,
            grade,
            max_grade,
            allow_resubmission,
            web_url,
            attachments,
            is_seen: false,
        });
    }

    // Sort: upcoming/open due soonest first, then most recent past ones
    items.sort_by(|a, b| b.due_time_ms.cmp(&a.due_time_ms));
    Ok(items)
}

pub async fn fetch_my_assignments(
    username: &str,
    password: &str,
) -> Result<Vec<AssignmentItem>, String> {
    let raw = fetch_sakai_json(username, password, "/assignment/my.json").await?;
    parse_assignments_json(&raw, None, None)
}

pub async fn fetch_site_assignments(
    username: &str,
    password: &str,
    site_id: &str,
    fallback_site_title: Option<&str>,
) -> Result<Vec<AssignmentItem>, String> {
    let path = format!("/assignment/site/{site_id}.json");
    let raw = fetch_sakai_json(username, password, &path).await?;
    parse_assignments_json(&raw, Some(site_id), fallback_site_title)
}

fn strip_state_reset_param(url: &str) -> String {
    let Some((base, query)) = url.split_once('?') else {
        return url.to_string();
    };
    let filtered: Vec<&str> = query
        .split('&')
        .filter(|p| {
            let lower = p.trim().to_ascii_lowercase();
            !lower.is_empty() && !lower.starts_with("sakai.state.reset=")
        })
        .collect();
    if filtered.is_empty() {
        base.to_string()
    } else {
        format!("{base}?{}", filtered.join("&"))
    }
}

/// Resolves `/direct/assignment/{id}` redirects (up to 3 hops) into a full
/// `/portal/site/{site_id}/tool/{placement}` URL so Sakai's ToolSession and multipart
/// file attachment uploads work properly (Sakai's `/portal/directtool/` wrapper or
/// `sakai.state.reset=true` drops attachment upload state on POST).
async fn resolve_portal_assignment_url(
    direct_url: &str,
    site_id: &str,
    cookie: &str,
) -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Recursos-UPNA/2.5")
        .build()
        .ok()?;

    let mut current = direct_url.to_string();
    let mut resolved_any = false;

    for _ in 0..3 {
        let resp = client
            .get(&current)
            .header(reqwest::header::COOKIE, cookie)
            .send()
            .await
            .ok()?;

        if !resp.status().is_redirection() {
            break;
        }

        let loc = resp
            .headers()
            .get(reqwest::header::LOCATION)?
            .to_str()
            .ok()?
            .trim();

        if loc.is_empty() {
            break;
        }

        let full_loc = if loc.starts_with("http://") || loc.starts_with("https://") {
            loc.to_string()
        } else if loc.starts_with('/') {
            format!("https://miaulario.unavarra.es{loc}")
        } else {
            break;
        };

        let lower = full_loc.to_ascii_lowercase();
        if lower.contains("/portal/login") || lower.contains("/portal/xlogin") || lower.contains("sso") {
            return None;
        }

        current = full_loc;
        resolved_any = true;
        if current.contains("/portal/site/") && current.contains("/tool/") {
            break;
        }
    }

    if !resolved_any {
        return None;
    }

    let clean_site = site_id.trim();
    let rewritten = if !clean_site.is_empty() && current.contains("/portal/directtool/") {
        current.replacen(
            "/portal/directtool/",
            &format!("/portal/site/{clean_site}/tool/"),
            1,
        )
    } else if !clean_site.is_empty() && current.contains("/portal/tool/") && !current.contains("/portal/site/") {
        current.replacen(
            "/portal/tool/",
            &format!("/portal/site/{clean_site}/tool/"),
            1,
        )
    } else {
        current
    };

    Some(strip_state_reset_param(&rewritten))
}

/// Resolves the assignment's full Sakai portal URL (`/portal/site/{site_id}/tool/{placement}?...`),
/// along with a fresh `JSESSIONID` cookie pair so an embedded WebView can open it already logged in
/// with working file attachment uploads.
pub async fn get_authenticated_assignment_web_session(
    username: &str,
    password: &str,
    site_id: &str,
    assignment_id: &str,
    fallback_url: &str,
) -> Result<(String, String), String> {
    let cookie = get_sakai_session_cookie(username, password, false).await?;

    let trimmed_fallback = fallback_url.trim();
    let direct_url = if trimmed_fallback.contains("/direct/assignment/")
        && (trimmed_fallback.starts_with("http://") || trimmed_fallback.starts_with("https://"))
    {
        trimmed_fallback.to_string()
    } else if !assignment_id.trim().is_empty() {
        format!(
            "https://miaulario.unavarra.es/direct/assignment/{}",
            assignment_id.trim()
        )
    } else if trimmed_fallback.starts_with("http://") || trimmed_fallback.starts_with("https://") {
        trimmed_fallback.to_string()
    } else if !site_id.is_empty() {
        format!("https://miaulario.unavarra.es/portal/site/{site_id}")
    } else {
        "https://miaulario.unavarra.es/portal".to_string()
    };

    let target_url = if direct_url.contains("/direct/assignment/") {
        resolve_portal_assignment_url(&direct_url, site_id, &cookie)
            .await
            .unwrap_or(direct_url)
    } else {
        direct_url
    };

    Ok((target_url, cookie))
}
