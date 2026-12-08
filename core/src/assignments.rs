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

        // Inspect student's own submission if included in `submissions` array
        let mut submitted = false;
        let mut graded = false;
        let mut grade: Option<String> = None;
        let mut submission_status = String::new();

        if let Some(subs) = obj.get("submissions").and_then(|v| v.as_array()) {
            if let Some(sub) = subs.first().and_then(|v| v.as_object()) {
                let raw_st = sub
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let is_user_sub = sub
                    .get("userSubmission")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let sub_submitted = sub
                    .get("submitted")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let sub_time = extract_time_ms(sub, "dateSubmitted");
                submitted = sub_submitted || is_user_sub || sub_time > 0;

                graded = sub
                    .get("graded")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                    || sub
                        .get("gradeReleased")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);

                let g = sub
                    .get("grade")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if g.is_some() {
                    grade = g;
                    graded = true;
                }
                submission_status = raw_st;
            }
        }

        // Direct portal URL to open this assignment in MiAulario
        let web_url = if !site_id.is_empty() {
            format!("https://miaulario.unavarra.es/portal/site/{site_id}/tool-reset/sakai.assignment.grades?assignmentReference=/assignment/a/{site_id}/{id}")
        } else {
            obj.get("entityURL")
                .and_then(|v| v.as_str())
                .unwrap_or("https://miaulario.unavarra.es/portal")
                .to_string()
        };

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

/// Resolves the official Sakai deepLink URL for an assignment (falling back to site portal URL),
/// along with a fresh `JSESSIONID` cookie pair so an embedded WebView can open it already logged in.
pub async fn get_authenticated_assignment_web_session(
    username: &str,
    password: &str,
    site_id: &str,
    assignment_id: &str,
    fallback_url: &str,
) -> Result<(String, String), String> {
    let cookie = get_sakai_session_cookie(username, password, false).await?;

    // Try Sakai's official deepLink endpoint first
    let mut target_url = fallback_url.to_string();
    if !site_id.is_empty() && !assignment_id.is_empty() {
        let dl_path = format!(
            "/assignment/deepLink/assignment/a/{site_id}/{assignment_id}.json"
        );
        if let Ok(raw) = fetch_sakai_json(username, password, &dl_path).await {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let candidate = val
                    .get("data")
                    .and_then(|d| d.get("assignmentUrl"))
                    .and_then(|u| u.as_str())
                    .or_else(|| val.get("assignmentUrl").and_then(|u| u.as_str()))
                    .or_else(|| val.as_str());
                if let Some(u) = candidate {
                    let clean = u.trim();
                    if clean.starts_with("http://") || clean.starts_with("https://") {
                        target_url = clean.to_string();
                    }
                }
            }
        }
    }

    if target_url.is_empty() {
        target_url = if !site_id.is_empty() {
            format!("https://miaulario.unavarra.es/portal/site/{site_id}")
        } else {
            "https://miaulario.unavarra.es/portal".to_string()
        };
    }

    Ok((target_url, cookie))
}
