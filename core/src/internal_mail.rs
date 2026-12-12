use crate::announcements::{download_sakai_url_bytes, fetch_sakai_json, get_sakai_session_cookie};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;

const MAX_INLINE_IMAGES: usize = 20;
const MAX_INLINE_IMAGE_BYTES: usize = 10 * 1024 * 1024; // 10 MB

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InternalMailFolder {
    pub site_id: String,
    pub type_uuid: String,
    pub topic_id: i64,
    pub title: String,
    pub messages_count: i64,
    pub unread_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InternalMailMessage {
    pub site_id: String,
    pub folder_uuid: String,
    pub message_id: i64,
    pub title: String,
    pub body_html: String,
    pub authored_by: String,
    pub recipients: String,
    pub created_on_ms: i64,
    pub last_modified_ms: i64,
    pub label: String,
    #[serde(default)]
    pub attachments: Vec<String>,
    #[serde(default)]
    pub is_read: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewInternalMailItem {
    pub subject_id: i64,
    pub subject_name: String,
    pub site_id: String,
    pub folder_uuid: String,
    pub message_id: i64,
    pub title: String,
    pub authored_by: String,
}

/// Checks `pvt_received` across the given `(subject_id, subject_name, site_id)` list
/// and returns newly arrived unread internal messages (without notifying on initial baseline).
pub async fn check_new_across_subjects(
    db: &crate::db::Database,
    username: &str,
    password: &str,
    subjects: &[(i64, String, String)],
) -> Vec<NewInternalMailItem> {
    let mut newly_found = Vec::new();

    for (subject_id, subject_name, site_id) in subjects {
        let clean_site = site_id.trim();
        if clean_site.is_empty() {
            continue;
        }
        let had_baseline = db.has_internal_mail_baseline(clean_site);
        let Ok(folders) = fetch_folders(username, password, clean_site).await else {
            continue;
        };
        if folders.is_empty() {
            continue;
        }
        let _ = db.replace_internal_mail_folders(clean_site, &folders);

        let Some(received) = folders
            .iter()
            .find(|f| f.title.trim().eq_ignore_ascii_case("pvt_received"))
        else {
            continue;
        };

        // Fast path: if we already have a baseline and Sakai reports 0 unread, no need to fetch messages
        if had_baseline && received.unread_count == 0 {
            continue;
        }

        let Ok(msgs) =
            fetch_folder_messages(username, password, clean_site, &received.type_uuid).await
        else {
            continue;
        };

        if let Ok(new_msgs) = db.replace_internal_mail_messages_and_diff(
            clean_site,
            &received.type_uuid,
            &msgs,
            !had_baseline,
        ) {
            for m in new_msgs {
                newly_found.push(NewInternalMailItem {
                    subject_id: *subject_id,
                    subject_name: subject_name.clone(),
                    site_id: clean_site.to_string(),
                    folder_uuid: received.type_uuid.clone(),
                    message_id: m.message_id,
                    title: m.title,
                    authored_by: m.authored_by,
                });
            }
        }
    }

    newly_found
}

fn parse_i64_flexible(val: Option<&Value>) -> i64 {
    let Some(v) = val else {
        return 0;
    };
    if let Some(n) = v.as_i64() {
        return n;
    }
    if let Some(n) = v.as_u64() {
        return n as i64;
    }
    if let Some(s) = v.as_str() {
        if let Ok(n) = s.trim().parse::<i64>() {
            return n;
        }
    }
    0
}

pub fn parse_folders_json(raw: &str, site_id: &str) -> Result<Vec<InternalMailFolder>, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Error parseando carpetas de Correo interno: {e}"))?;

    let collections = root
        .get("topic_collection")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut folders = Vec::new();
    for col in collections {
        let Some(topics) = col.get("topics").and_then(|v| v.as_array()) else {
            continue;
        };
        for t in topics {
            let Some(obj) = t.as_object() else {
                continue;
            };
            let type_uuid = obj
                .get("typeUuid")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if type_uuid.is_empty() {
                continue;
            }
            let topic_id = parse_i64_flexible(obj.get("topicId"));
            let title = obj
                .get("topicTitle")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let messages_count = parse_i64_flexible(obj.get("messagesCount"));
            let unread_count = parse_i64_flexible(obj.get("unreadMessagesCount"));

            folders.push(InternalMailFolder {
                site_id: site_id.to_string(),
                type_uuid,
                topic_id,
                title,
                messages_count,
                unread_count,
            });
        }
    }

    Ok(folders)
}

pub fn parse_messages_json(
    raw: &str,
    site_id: &str,
    folder_uuid: &str,
) -> Result<Vec<InternalMailMessage>, String> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|e| format!("Error parseando mensajes de Correo interno: {e}"))?;

    let collection = if let Some(arr) = root.get("forum_message_collection").and_then(|v| v.as_array()) {
        arr.clone()
    } else if let Some(arr) = root.as_array() {
        arr.clone()
    } else {
        Vec::new()
    };

    let mut messages = Vec::new();
    for entry in collection {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let message_id = parse_i64_flexible(obj.get("messageId"));
        if message_id <= 0 {
            continue;
        }
        let title = obj
            .get("title")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("entityTitle").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        let body_html = obj
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let authored_by = obj
            .get("authoredBy")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let recipients = obj
            .get("recipients")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let created_on_ms = parse_i64_flexible(obj.get("createdOn"));
        let last_modified_ms = parse_i64_flexible(obj.get("lastModified"));
        let label = obj
            .get("label")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let is_read = obj.get("read").and_then(|v| v.as_bool()).unwrap_or(false);
        let attachments = obj
            .get("attachments")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        messages.push(InternalMailMessage {
            site_id: site_id.to_string(),
            folder_uuid: folder_uuid.to_string(),
            message_id,
            title,
            body_html,
            authored_by,
            recipients,
            created_on_ms,
            last_modified_ms,
            label,
            attachments,
            is_read,
        });
    }

    messages.sort_by(|a, b| {
        b.created_on_ms
            .cmp(&a.created_on_ms)
            .then_with(|| b.message_id.cmp(&a.message_id))
    });

    Ok(messages)
}

pub async fn fetch_folders(
    username: &str,
    password: &str,
    site_id: &str,
) -> Result<Vec<InternalMailFolder>, String> {
    let clean_site = site_id.trim();
    if clean_site.is_empty() {
        return Ok(Vec::new());
    }
    let path = format!("/topic/private/{clean_site}.json");
    match fetch_sakai_json(username, password, &path).await {
        Ok(raw) => parse_folders_json(&raw, clean_site),
        Err(e) => {
            if e.contains("HTTP 404") || e.contains("HTTP 403") {
                Ok(Vec::new())
            } else {
                Err(e)
            }
        }
    }
}

pub async fn fetch_folder_messages(
    username: &str,
    password: &str,
    site_id: &str,
    folder_uuid: &str,
) -> Result<Vec<InternalMailMessage>, String> {
    let clean_site = site_id.trim();
    let clean_uuid = folder_uuid.trim();
    if clean_site.is_empty() || clean_uuid.is_empty() {
        return Ok(Vec::new());
    }
    let path = format!("/forum_message/private/{clean_uuid}/site/{clean_site}.json");
    let raw = fetch_sakai_json(username, password, &path).await?;
    parse_messages_json(&raw, clean_site, clean_uuid)
}

/// Attempts to mark a private message as read in Sakai via
/// `POST /direct/forum_message/markread/{messageId}/site/{siteId}`.
/// Returns `Ok(true)` if Sakai accepted the request, `Ok(false)` otherwise.
pub async fn mark_message_read_remote(
    username: &str,
    password: &str,
    site_id: &str,
    message_id: i64,
) -> Result<bool, String> {
    let clean_site = site_id.trim();
    if clean_site.is_empty() || message_id <= 0 {
        return Ok(false);
    }

    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Recursos-UPNA/2.5")
        .build()
        .map_err(|e| format!("Error creando cliente HTTP: {e}"))?;

    let url = format!(
        "https://miaulario.unavarra.es/direct/forum_message/markread/{message_id}/site/{clean_site}"
    );

    let mut cookie = get_sakai_session_cookie(username, password, false).await?;
    for attempt in 0..2 {
        let resp = client
            .post(&url)
            .header(reqwest::header::COOKIE, &cookie)
            .body("")
            .send()
            .await
            .map_err(|e| format!("Error marcando mensaje como leído en MiAulario: {e}"))?;

        let status = resp.status();
        if (status == reqwest::StatusCode::UNAUTHORIZED
            || status == reqwest::StatusCode::FORBIDDEN)
            && attempt == 0
        {
            cookie = get_sakai_session_cookie(username, password, true).await?;
            continue;
        }
        return Ok(status.is_success());
    }

    Ok(false)
}

fn is_miaulario_image_url(src: &str) -> Option<String> {
    let trimmed = src.trim();
    if trimmed.is_empty() || trimmed.starts_with("data:") {
        return None;
    }
    let decoded = trimmed.replace("&amp;", "&");
    if decoded.starts_with("https://miaulario.unavarra.es/")
        || decoded.starts_with("http://miaulario.unavarra.es/")
    {
        return Some(decoded);
    }
    if decoded.starts_with("/access/") || decoded.starts_with("/direct/") {
        return Some(format!("https://miaulario.unavarra.es{decoded}"));
    }
    None
}

/// Extracts `(raw_src_value, resolved_https_url)` pairs from `<img ... src="...">` tags
/// that point to `miaulario.unavarra.es`.
fn extract_miaulario_img_srcs(html: &str) -> Vec<(String, String)> {
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut results = Vec::new();
    let mut pos = 0;

    while let Some(rel_img) = lower[pos..].find("<img") {
        let img_start = pos + rel_img;
        // Make sure `<img` is followed by whitespace or `/` or `>`
        let after_tag = img_start + 4;
        if after_tag < bytes.len()
            && !bytes[after_tag].is_ascii_whitespace()
            && bytes[after_tag] != b'/'
            && bytes[after_tag] != b'>'
        {
            pos = after_tag;
            continue;
        }
        let Some(rel_end) = lower[after_tag..].find('>') else {
            break;
        };
        let tag_end = after_tag + rel_end;
        let tag_lower = &lower[img_start..tag_end];
        let tag_orig = &html[img_start..tag_end];

        // Find `src=` attribute inside this `<img ...>` tag
        let mut attr_pos = 0;
        while let Some(rel_src) = tag_lower[attr_pos..].find("src") {
            let s_idx = attr_pos + rel_src;
            let prev_ok = s_idx == 0 || tag_lower.as_bytes()[s_idx - 1].is_ascii_whitespace();
            let mut eq_idx = s_idx + 3;
            while eq_idx < tag_lower.len() && tag_lower.as_bytes()[eq_idx].is_ascii_whitespace() {
                eq_idx += 1;
            }
            if prev_ok && eq_idx < tag_lower.len() && tag_lower.as_bytes()[eq_idx] == b'=' {
                let mut val_start = eq_idx + 1;
                while val_start < tag_orig.len()
                    && tag_orig.as_bytes()[val_start].is_ascii_whitespace()
                {
                    val_start += 1;
                }
                if val_start < tag_orig.len() {
                    let quote = tag_orig.as_bytes()[val_start];
                    let raw_src = if quote == b'"' || quote == b'\'' {
                        let inner_start = val_start + 1;
                        tag_orig[inner_start..]
                            .find(quote as char)
                            .map(|end| &tag_orig[inner_start..inner_start + end])
                    } else {
                        let end = tag_orig[val_start..]
                            .find(|c: char| c.is_ascii_whitespace())
                            .map(|e| val_start + e)
                            .unwrap_or(tag_orig.len());
                        Some(&tag_orig[val_start..end])
                    };
                    if let Some(raw) = raw_src {
                        if let Some(resolved) = is_miaulario_image_url(raw) {
                            results.push((raw.to_string(), resolved));
                        }
                    }
                }
                break;
            }
            attr_pos = s_idx + 3;
        }

        pos = tag_end + 1;
    }

    results
}

/// Fetches any authenticated `miaulario.unavarra.es` `<img src="...">` URLs inside `html`
/// using the active Sakai session and replaces them with `data:<mime>;base64,...` URIs
/// so they display reliably in both Desktop WebView and Android WebView.
pub async fn inline_sakai_images(username: &str, password: &str, html: &str) -> String {
    let pairs = extract_miaulario_img_srcs(html);
    if pairs.is_empty() {
        return html.to_string();
    }

    let mut replacements: HashMap<String, String> = HashMap::new();
    for (raw_src, resolved_url) in pairs.into_iter().take(MAX_INLINE_IMAGES) {
        if replacements.contains_key(&raw_src) {
            continue;
        }
        let Ok((bytes, _name, ct)) =
            download_sakai_url_bytes(username, password, &resolved_url, "image").await
        else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_INLINE_IMAGE_BYTES {
            continue;
        }
        let mime = ct
            .filter(|m| m.to_ascii_lowercase().starts_with("image/"))
            .or_else(|| {
                let g = mime_guess::from_path(&resolved_url).first_or_octet_stream();
                let s = g.essence_str().to_string();
                if s.starts_with("image/") {
                    Some(s)
                } else {
                    None
                }
            });
        let Some(mime) = mime else {
            continue;
        };
        let data_uri = format!("data:{mime};base64,{}", B64.encode(&bytes));
        replacements.insert(raw_src, data_uri);
    }

    if replacements.is_empty() {
        return html.to_string();
    }

    let mut out = html.to_string();
    for (raw_src, data_uri) in replacements {
        out = out.replace(&raw_src, &data_uri);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_folders_json() {
        let sample = r#"{
            "entityPrefix": "topic",
            "topic_collection": [{
                "forumTitle": "Messages",
                "topics": [
                    {"topicId": 8958717, "topicTitle": "pvt_received", "typeUuid": "38c85e5c-5271-4090-8017-34161cd9e600", "messagesCount": 3, "unreadMessagesCount": 1},
                    {"topicId": 8958718, "topicTitle": "pvt_sent", "typeUuid": "45e168a0-b4bd-4345-b874-38441178e785", "messagesCount": 2, "unreadMessagesCount": 0}
                ]
            }]
        }"#;
        let folders = parse_folders_json(sample, "2026_0_240305_1").unwrap();
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0].title, "pvt_received");
        assert_eq!(folders[0].unread_count, 1);
        assert_eq!(folders[1].title, "pvt_sent");
    }

    #[test]
    fn test_parse_messages_json() {
        let sample = r#"{
            "entityPrefix": "forum_message",
            "forum_message_collection": [{
                "attachments": ["p2_ej1.asm", "p2_ej2.asm"],
                "authoredBy": "Iglesias Olloqui, Javier (iglesias.180520)",
                "body": "<p>Hola</p>",
                "createdOn": "1794163098000",
                "lastModified": "1794163098000",
                "label": "pvt_priority_normal",
                "messageId": 4973301,
                "recipients": "Zubiate Orzanco, Pablo (pablo.zubiate)",
                "title": "Retraso en entrega",
                "read": false
            }]
        }"#;
        let msgs = parse_messages_json(sample, "2026_0_240306_1", "uuid-1").unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].message_id, 4973301);
        assert_eq!(msgs[0].created_on_ms, 1794163098000);
        assert!(!msgs[0].is_read);
        assert_eq!(msgs[0].attachments, vec!["p2_ej1.asm", "p2_ej2.asm"]);
    }

    #[test]
    fn test_extract_miaulario_img_srcs() {
        let html = r#"<p><img alt="" height="334" src="https://miaulario.unavarra.es/access/content/group/2026_0_240306_1/student-uploads/test.png" width="492" /></p><p>prueba</p>"#;
        let pairs = extract_miaulario_img_srcs(html);
        assert_eq!(pairs.len(), 1);
        assert_eq!(
            pairs[0].1,
            "https://miaulario.unavarra.es/access/content/group/2026_0_240306_1/student-uploads/test.png"
        );
    }
}
