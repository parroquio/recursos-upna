use crate::db::{MailAttachmentMeta, MailDetail, MailFolder, MailSummary};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::TryStreamExt;
use lettre::message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use mail_parser::{Address, Addr, MessageParser, MimeHeaders};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;

pub const IMAP_HOST: &str = "imap.unavarra.es";
pub const IMAP_PORT: u16 = 993;
pub const SMTP_HOST: &str = "smtp.unavarra.es";
pub const SMTP_PORT: u16 = 587;

type ImapSession = async_imap::Session<TlsStream<TcpStream>>;

pub struct SendMailRequest {
    pub from_name: Option<String>,
    pub from_email: String,
    pub to: String,
    pub cc: String,
    pub subject: String,
    pub body: String,
    pub in_reply_to: Option<String>,
    pub attachment_paths: Vec<String>,
}

pub struct ParsedBody {
    pub body_text: Option<String>,
    pub body_html: Option<String>,
    pub snippet: String,
    pub attachments: Vec<MailAttachmentMeta>,
}

pub fn build_sender_email(username: &str, domain: &str) -> String {
    let local = username.trim().split('@').next().unwrap_or("").trim();
    let dom = match domain.trim() {
        "unavarra.es" => "unavarra.es",
        _ => "e.unavarra.es",
    };
    format!("{local}@{dom}")
}

pub fn build_sender_display_name(first_name: &str, last_name: &str) -> Option<String> {
    let full = format!("{} {}", first_name.trim(), last_name.trim())
        .trim()
        .to_string();
    if full.is_empty() {
        None
    } else {
        Some(full)
    }
}

async fn connect_imap(username: &str, password: &str) -> Result<ImapSession, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let tls_config = rustls::ClientConfig::builder()
        .with_root_certificates(root_store)
        .with_no_client_auth();
    let connector = TlsConnector::from(Arc::new(tls_config));

    let tcp = tokio::time::timeout(
        Duration::from_secs(15),
        TcpStream::connect((IMAP_HOST, IMAP_PORT)),
    )
    .await
    .map_err(|_| format!("Tiempo de espera agotado conectando a {IMAP_HOST}:{IMAP_PORT}"))?
    .map_err(|e| format!("No se pudo conectar a {IMAP_HOST}:{IMAP_PORT}: {e}"))?;

    let server_name = rustls_pki_types::ServerName::try_from(IMAP_HOST)
        .map_err(|e| format!("Nombre de servidor IMAP inválido: {e}"))?
        .to_owned();

    let tls_stream = tokio::time::timeout(
        Duration::from_secs(15),
        connector.connect(server_name, tcp),
    )
    .await
    .map_err(|_| "Tiempo de espera agotado en handshake TLS IMAP".to_string())?
    .map_err(|e| format!("Error TLS conectando al servidor IMAP: {e}"))?;

    let client = async_imap::Client::new(tls_stream);
    let session = client
        .login(username, password)
        .await
        .map_err(|(e, _)| format!("Error de autenticación IMAP (revisa usuario/contraseña): {e}"))?;

    Ok(session)
}

fn format_addr(a: &Addr) -> String {
    match (&a.name, &a.address) {
        (Some(name), Some(addr)) if !name.trim().is_empty() => {
            format!("{} <{}>", name.trim(), addr.trim())
        }
        (_, Some(addr)) => addr.trim().to_string(),
        (Some(name), None) => name.trim().to_string(),
        _ => String::new(),
    }
}

fn format_address_list(addr: Option<&Address>) -> String {
    let Some(addr) = addr else {
        return String::new();
    };
    let mut parts = Vec::new();
    for item in addr.iter() {
        let s = format_addr(item);
        if !s.is_empty() {
            parts.push(s);
        }
    }
    parts.join(", ")
}

fn make_snippet(text: &str) -> String {
    let collapsed: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = collapsed.chars();
    let snippet: String = chars.by_ref().take(160).collect();
    if chars.next().is_some() {
        format!("{snippet}…")
    } else {
        snippet
    }
}

fn folder_priority(f: &MailFolder) -> (u8, String) {
    let lower = f.name.to_ascii_lowercase();
    let attrs = f.attributes.to_ascii_lowercase();
    let prio = if lower == "inbox" {
        0
    } else if attrs.contains("sent") || lower.contains("sent") || lower.contains("enviado") {
        1
    } else if attrs.contains("drafts") || lower.contains("draft") || lower.contains("borrador") {
        2
    } else if attrs.contains("junk") || lower.contains("spam") || lower.contains("junk") {
        3
    } else if attrs.contains("trash") || lower.contains("trash") || lower.contains("papelera") || lower.contains("deleted") {
        4
    } else if attrs.contains("archive") || lower.contains("archiv") {
        5
    } else {
        10
    };
    (prio, lower)
}

pub async fn list_folders(username: &str, password: &str) -> Result<Vec<MailFolder>, String> {
    let mut session = connect_imap(username, password).await?;

    let list_stream = session
        .list(Some(""), Some("*"))
        .await
        .map_err(|e| format!("Error listando carpetas IMAP: {e}"))?;
    let names: Vec<_> = list_stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo carpetas IMAP: {e}"))?;

    let mut folders = Vec::new();
    for item in names {
        let attrs: Vec<String> = item
            .attributes()
            .iter()
            .map(|a| format!("{a:?}"))
            .collect();
        let attr_str = attrs.join(" ");
        if attr_str.to_ascii_lowercase().contains("noselect") {
            continue;
        }
        let name = item.name().to_string();
        let delimiter = item.delimiter().map(|d| d.to_string());

        let (total_count, unread_count) = match session.status(&name, "(MESSAGES UNSEEN)").await {
            Ok(st) => (st.exists, st.unseen.unwrap_or(0)),
            Err(_) => (0, 0),
        };

        folders.push(MailFolder {
            name,
            delimiter,
            attributes: attr_str,
            total_count,
            unread_count,
        });
    }

    let _ = session.logout().await;
    folders.sort_by_key(folder_priority);
    Ok(folders)
}

pub async fn sync_folder_summaries(
    username: &str,
    password: &str,
    folder: &str,
    limit: usize,
    offset: usize,
) -> Result<(Vec<MailSummary>, u32, u32), String> {
    let mut session = connect_imap(username, password).await?;

    let mailbox = session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    let total = mailbox.exists;
    if total == 0 {
        let _ = session.logout().await;
        return Ok((Vec::new(), 0, 0));
    }

    let off = offset as u32;
    if off >= total {
        let unread_count = match session.uid_search("UNSEEN").await {
            Ok(set) => set.len() as u32,
            Err(_) => 0,
        };
        let _ = session.logout().await;
        return Ok((Vec::new(), total, unread_count));
    }

    let end = total - off;
    let count = (limit.max(1) as u32).min(end);
    let start = end.saturating_sub(count) + 1;
    let seq_set = format!("{start}:{end}");

    let query = "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM TO CC DATE CONTENT-TYPE)])";
    let fetch_stream = session
        .fetch(&seq_set, query)
        .await
        .map_err(|e| format!("Error descargando cabeceras de '{folder}': {e}"))?;

    let fetches: Vec<_> = fetch_stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo mensajes de '{folder}': {e}"))?;

    let parser = MessageParser::default();
    let mut summaries = Vec::with_capacity(fetches.len());

    for msg in &fetches {
        if let Some(summary) = parse_summary_from_fetch(folder, msg, &parser) {
            summaries.push(summary);
        }
    }

    let unread_count = match session.uid_search("UNSEEN").await {
        Ok(set) => set.len() as u32,
        Err(_) => summaries.iter().filter(|m| !m.is_seen).count() as u32,
    };

    let _ = session.logout().await;
    summaries.sort_by(|a, b| b.date_ts.cmp(&a.date_ts).then_with(|| b.uid.cmp(&a.uid)));
    Ok((summaries, total, unread_count))
}

fn parse_summary_from_fetch(
    folder: &str,
    msg: &async_imap::types::Fetch,
    parser: &MessageParser,
) -> Option<MailSummary> {
    let uid = msg.uid?;

    let mut is_seen = false;
    let mut is_flagged = false;
    for flag in msg.flags() {
        match flag {
            async_imap::types::Flag::Seen => is_seen = true,
            async_imap::types::Flag::Flagged => is_flagged = true,
            _ => {}
        }
    }

    let raw_header = msg.header().or_else(|| msg.body()).unwrap_or(&[]);
    let parsed = parser.parse_headers(raw_header);

    let (message_id, subject, from_addr, to_addr, cc_addr, date_raw, date_ts, has_attachments) =
        if let Some(p) = parsed {
            let msg_id = p.message_id().map(|s| s.to_string());
            let subj = p
                .subject()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "(Sin asunto)".to_string());
            let from = format_address_list(p.from());
            let to = format_address_list(p.to());
            let cc = format_address_list(p.cc());
            let (d_raw, d_ts) = if let Some(dt) = p.date() {
                let ts = dt.to_timestamp();
                let iso = chrono::DateTime::from_timestamp(ts, 0)
                    .map(|c| c.to_rfc3339())
                    .unwrap_or_else(|| dt.to_rfc3339());
                (Some(iso), ts)
            } else if let Some(idt) = msg.internal_date() {
                (Some(idt.to_rfc3339()), idt.timestamp())
            } else {
                (None, 0)
            };

            let has_att = p
                .content_type()
                .map(|ct| {
                    ct.c_type.eq_ignore_ascii_case("multipart")
                        && ct
                            .c_subtype
                            .as_deref()
                            .map(|s| s.eq_ignore_ascii_case("mixed"))
                            .unwrap_or(false)
                })
                .unwrap_or(false);

            (msg_id, subj, from, to, cc, d_raw, d_ts, has_att)
        } else {
            let (d_raw, d_ts) = if let Some(idt) = msg.internal_date() {
                (Some(idt.to_rfc3339()), idt.timestamp())
            } else {
                (None, 0)
            };
            (
                None,
                "(Sin asunto)".to_string(),
                String::new(),
                String::new(),
                String::new(),
                d_raw,
                d_ts,
                false,
            )
        };

    Some(MailSummary {
        folder: folder.to_string(),
        uid,
        message_id,
        subject,
        from_addr,
        to_addr,
        cc_addr,
        date_raw,
        date_ts,
        snippet: String::new(),
        is_seen,
        is_flagged,
        has_attachments,
        body_fetched: false,
    })
}

fn format_uid_set_compact(uids: &[u32]) -> String {
    if uids.is_empty() {
        return String::new();
    }
    let mut sorted = uids.to_vec();
    sorted.sort_unstable();
    sorted.dedup();

    let mut parts = Vec::new();
    let mut range_start = sorted[0];
    let mut range_end = sorted[0];

    for &uid in &sorted[1..] {
        if uid == range_end + 1 {
            range_end = uid;
        } else {
            if range_start == range_end {
                parts.push(range_start.to_string());
            } else {
                parts.push(format!("{range_start}:{range_end}"));
            }
            range_start = uid;
            range_end = uid;
        }
    }
    if range_start == range_end {
        parts.push(range_start.to_string());
    } else {
        parts.push(format!("{range_start}:{range_end}"));
    }
    parts.join(",")
}

pub struct FolderSyncStats {
    pub total_count: u32,
    pub unread_count: u32,
    pub server_uids: std::collections::HashSet<u32>,
    pub server_flags: Vec<(u32, bool, bool)>,
    pub downloaded_count: usize,
}

async fn sync_folder_on_session<F>(
    session: &mut ImapSession,
    folder: &str,
    cached_uids: &std::collections::HashSet<u32>,
    mut on_batch: F,
) -> Result<FolderSyncStats, String>
where
    F: FnMut(Vec<MailSummary>, usize, usize),
{
    let mailbox = session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    let total = mailbox.exists;
    if total == 0 {
        return Ok(FolderSyncStats {
            total_count: 0,
            unread_count: 0,
            server_uids: std::collections::HashSet::new(),
            server_flags: Vec::new(),
            downloaded_count: 0,
        });
    }

    // Fetch all UIDs and FLAGS in a single lightweight pass
    let meta_stream = session
        .fetch("1:*", "(UID FLAGS)")
        .await
        .map_err(|e| format!("Error consultando UIDs de '{folder}': {e}"))?;
    let meta_fetches: Vec<_> = meta_stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo UIDs de '{folder}': {e}"))?;

    let mut server_uids = std::collections::HashSet::with_capacity(meta_fetches.len());
    let mut server_flags = Vec::with_capacity(meta_fetches.len());
    let mut missing_uids = Vec::new();
    let mut unread_count: u32 = 0;

    for m in &meta_fetches {
        let Some(uid) = m.uid else {
            continue;
        };
        let mut is_seen = false;
        let mut is_flagged = false;
        for flag in m.flags() {
            match flag {
                async_imap::types::Flag::Seen => is_seen = true,
                async_imap::types::Flag::Flagged => is_flagged = true,
                _ => {}
            }
        }
        if !is_seen {
            unread_count += 1;
        }
        server_uids.insert(uid);
        server_flags.push((uid, is_seen, is_flagged));
        if !cached_uids.contains(&uid) {
            missing_uids.push(uid);
        }
    }

    // Download newest missing messages first in batches of 200
    missing_uids.sort_unstable_by(|a, b| b.cmp(a));
    let total_missing = missing_uids.len();
    let mut downloaded_count = 0usize;
    let parser = MessageParser::default();
    let header_query = "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM TO CC DATE CONTENT-TYPE)])";

    for chunk in missing_uids.chunks(200) {
        let uid_set = format_uid_set_compact(chunk);
        if uid_set.is_empty() {
            continue;
        }
        let fetch_stream = session
            .uid_fetch(&uid_set, header_query)
            .await
            .map_err(|e| format!("Error descargando cabeceras de '{folder}': {e}"))?;
        let fetches: Vec<_> = fetch_stream
            .try_collect()
            .await
            .map_err(|e| format!("Error leyendo mensajes de '{folder}': {e}"))?;

        let mut batch = Vec::with_capacity(fetches.len());
        for msg in &fetches {
            if let Some(summary) = parse_summary_from_fetch(folder, msg, &parser) {
                batch.push(summary);
            }
        }
        downloaded_count += batch.len();
        on_batch(batch, downloaded_count, total_missing);
    }

    Ok(FolderSyncStats {
        total_count: server_uids.len() as u32,
        unread_count,
        server_uids,
        server_flags,
        downloaded_count,
    })
}

pub async fn sync_folder_complete<F>(
    username: &str,
    password: &str,
    folder: &str,
    cached_uids: &std::collections::HashSet<u32>,
    on_batch: F,
) -> Result<FolderSyncStats, String>
where
    F: FnMut(Vec<MailSummary>, usize, usize),
{
    let mut session = connect_imap(username, password).await?;
    let res = sync_folder_on_session(&mut session, folder, cached_uids, on_batch).await;
    let _ = session.logout().await;
    res
}

pub async fn sync_all_folders<G, B, D>(
    username: &str,
    password: &str,
    mut get_cached_uids: G,
    mut on_folders: impl FnMut(&[MailFolder]),
    mut on_batch: B,
    mut on_folder_done: D,
) -> Result<usize, String>
where
    G: FnMut(&str) -> std::collections::HashSet<u32>,
    B: FnMut(&str, Vec<MailSummary>, usize, usize, usize, usize),
    D: FnMut(&str, FolderSyncStats, usize, usize),
{
    let mut session = connect_imap(username, password).await?;

    let list_stream = session
        .list(Some(""), Some("*"))
        .await
        .map_err(|e| format!("Error listando carpetas IMAP: {e}"))?;
    let names: Vec<_> = list_stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo carpetas IMAP: {e}"))?;

    let mut folders = Vec::new();
    for item in names {
        let attrs: Vec<String> = item
            .attributes()
            .iter()
            .map(|a| format!("{a:?}"))
            .collect();
        let attr_str = attrs.join(" ");
        if attr_str.to_ascii_lowercase().contains("noselect") {
            continue;
        }
        let name = item.name().to_string();
        let delimiter = item.delimiter().map(|d| d.to_string());
        let (total_count, unread_count) = match session.status(&name, "(MESSAGES UNSEEN)").await {
            Ok(st) => (st.exists, st.unseen.unwrap_or(0)),
            Err(_) => (0, 0),
        };
        folders.push(MailFolder {
            name,
            delimiter,
            attributes: attr_str,
            total_count,
            unread_count,
        });
    }

    folders.sort_by_key(folder_priority);
    on_folders(&folders);

    let total_folders = folders.len();
    let mut total_downloaded = 0usize;

    for (idx, f) in folders.iter().enumerate() {
        let cached_uids = get_cached_uids(&f.name);
        let folder_name = f.name.clone();
        match sync_folder_on_session(&mut session, &folder_name, &cached_uids, |batch, done, missing| {
            on_batch(&folder_name, batch, done, missing, idx, total_folders);
        })
        .await
        {
            Ok(stats) => {
                total_downloaded += stats.downloaded_count;
                on_folder_done(&folder_name, stats, idx + 1, total_folders);
            }
            Err(_) => {
                // Skip unreadable/virtual folders without aborting the rest
            }
        }
    }

    let _ = session.logout().await;
    Ok(total_downloaded)
}

fn parse_full_message(raw: &[u8]) -> Result<ParsedBody, String> {
    let parsed = MessageParser::default()
        .parse(raw)
        .ok_or_else(|| "No se pudo interpretar el mensaje MIME".to_string())?;

    let body_text = parsed.body_text(0).map(|c| c.into_owned());
    let mut body_html = parsed.body_html(0).map(|c| c.into_owned());

    let mut attachments = Vec::new();
    for (idx, part) in parsed.attachments().enumerate() {
        let filename = part
            .attachment_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("adjunto_{}", idx + 1));
        let content_type = part
            .content_type()
            .map(|ct| match &ct.c_subtype {
                Some(sub) => format!("{}/{}", ct.c_type, sub),
                None => ct.c_type.to_string(),
            })
            .unwrap_or_else(|| "application/octet-stream".to_string());
        let bytes = part.contents();

        // Inline CID image substitution for HTML emails
        if let (Some(html), Some(cid)) = (body_html.as_mut(), part.content_id()) {
            if content_type.starts_with("image/") && bytes.len() <= 2 * 1024 * 1024 {
                let clean_cid = cid.trim().trim_matches(|c| c == '<' || c == '>');
                let target = format!("cid:{clean_cid}");
                if html.contains(&target) {
                    let data_uri = format!("data:{content_type};base64,{}", B64.encode(bytes));
                    *html = html.replace(&target, &data_uri);
                }
            }
        }

        attachments.push(MailAttachmentMeta {
            index: idx,
            filename,
            content_type,
            size: bytes.len(),
        });
    }

    let snippet = if let Some(ref txt) = body_text {
        make_snippet(txt)
    } else if let Some(ref html) = body_html {
        // Basic tag strip for snippet
        let mut plain = String::with_capacity(html.len().min(512));
        let mut in_tag = false;
        for ch in html.chars() {
            match ch {
                '<' => in_tag = true,
                '>' => {
                    in_tag = false;
                    plain.push(' ');
                }
                _ if !in_tag => plain.push(ch),
                _ => {}
            }
            if plain.len() > 400 {
                break;
            }
        }
        make_snippet(&plain)
    } else {
        String::new()
    };

    Ok(ParsedBody {
        body_text,
        body_html,
        snippet,
        attachments,
    })
}

pub async fn fetch_message_body(
    username: &str,
    password: &str,
    folder: &str,
    uid: u32,
    mark_seen: bool,
) -> Result<ParsedBody, String> {
    let mut session = connect_imap(username, password).await?;
    session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    let stream = session
        .uid_fetch(uid.to_string(), "BODY.PEEK[]")
        .await
        .map_err(|e| format!("Error descargando mensaje UID {uid}: {e}"))?;
    let fetches: Vec<_> = stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo mensaje UID {uid}: {e}"))?;

    let raw = fetches
        .first()
        .and_then(|f| f.body())
        .ok_or_else(|| "El servidor no devolvió contenido para este mensaje.".to_string())?;

    let parsed = parse_full_message(raw)?;

    if mark_seen {
        if let Ok(st) = session
            .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Seen)")
            .await
        {
            let _: Result<Vec<_>, _> = st.try_collect().await;
        }
    }

    let _ = session.logout().await;
    Ok(parsed)
}

pub async fn fetch_attachment_bytes(
    username: &str,
    password: &str,
    folder: &str,
    uid: u32,
    attachment_index: usize,
) -> Result<(String, Vec<u8>), String> {
    let mut session = connect_imap(username, password).await?;
    session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    let stream = session
        .uid_fetch(uid.to_string(), "BODY.PEEK[]")
        .await
        .map_err(|e| format!("Error descargando adjunto del mensaje {uid}: {e}"))?;
    let fetches: Vec<_> = stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo adjunto: {e}"))?;

    let raw = fetches
        .first()
        .and_then(|f| f.body())
        .ok_or_else(|| "Mensaje no encontrado en el servidor.".to_string())?;

    let parsed = MessageParser::default()
        .parse(raw)
        .ok_or_else(|| "No se pudo interpretar el mensaje MIME.".to_string())?;

    let part = parsed
        .attachment(attachment_index)
        .ok_or_else(|| "Adjunto no encontrado en el mensaje.".to_string())?;

    let filename = part
        .attachment_name()
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("adjunto_{}", attachment_index + 1));
    let bytes = part.contents().to_vec();

    let _ = session.logout().await;
    Ok((filename, bytes))
}

fn format_uid_set(uids: &[u32]) -> String {
    uids.iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",")
}

pub async fn set_messages_flags(
    username: &str,
    password: &str,
    folder: &str,
    uids: &[u32],
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<(), String> {
    if uids.is_empty() {
        return Ok(());
    }
    let uid_set = format_uid_set(uids);
    let mut session = connect_imap(username, password).await?;
    session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    if let Some(s) = seen {
        let query = if s {
            "+FLAGS.SILENT (\\Seen)"
        } else {
            "-FLAGS.SILENT (\\Seen)"
        };
        let st = session
            .uid_store(&uid_set, query)
            .await
            .map_err(|e| format!("Error actualizando estado leído: {e}"))?;
        let _: Vec<_> = st.try_collect().await.map_err(|e| e.to_string())?;
    }

    if let Some(f) = flagged {
        let query = if f {
            "+FLAGS.SILENT (\\Flagged)"
        } else {
            "-FLAGS.SILENT (\\Flagged)"
        };
        let st = session
            .uid_store(&uid_set, query)
            .await
            .map_err(|e| format!("Error actualizando destacado: {e}"))?;
        let _: Vec<_> = st.try_collect().await.map_err(|e| e.to_string())?;
    }

    let _ = session.logout().await;
    Ok(())
}

pub async fn set_message_flags(
    username: &str,
    password: &str,
    folder: &str,
    uid: u32,
    seen: Option<bool>,
    flagged: Option<bool>,
) -> Result<(), String> {
    set_messages_flags(username, password, folder, &[uid], seen, flagged).await
}

pub async fn delete_messages(
    username: &str,
    password: &str,
    folder: &str,
    uids: &[u32],
    trash_folder: Option<&str>,
    permanent: bool,
) -> Result<(), String> {
    if uids.is_empty() {
        return Ok(());
    }
    let uid_set = format_uid_set(uids);
    let mut session = connect_imap(username, password).await?;
    session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    let should_move_to_trash = !permanent
        && trash_folder
            .map(|t| !t.eq_ignore_ascii_case(folder))
            .unwrap_or(false);

    if should_move_to_trash {
        if let Some(trash) = trash_folder {
            let _ = session.uid_copy(&uid_set, trash).await;
        }
    }

    let st = session
        .uid_store(&uid_set, "+FLAGS.SILENT (\\Deleted)")
        .await
        .map_err(|e| format!("Error marcando mensajes como eliminados: {e}"))?;
    let _: Vec<_> = st.try_collect().await.map_err(|e| e.to_string())?;

    let exp = session
        .expunge()
        .await
        .map_err(|e| format!("Error purgando mensajes eliminados: {e}"))?;
    let _: Vec<_> = exp.try_collect().await.map_err(|e| e.to_string())?;

    let _ = session.logout().await;
    Ok(())
}

pub async fn delete_message(
    username: &str,
    password: &str,
    folder: &str,
    uid: u32,
    trash_folder: Option<&str>,
) -> Result<(), String> {
    delete_messages(username, password, folder, &[uid], trash_folder, false).await
}

pub async fn move_messages(
    username: &str,
    password: &str,
    from_folder: &str,
    to_folder: &str,
    uids: &[u32],
) -> Result<(), String> {
    if uids.is_empty() || from_folder.eq_ignore_ascii_case(to_folder) {
        return Ok(());
    }
    let uid_set = format_uid_set(uids);
    let mut session = connect_imap(username, password).await?;
    session
        .select(from_folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{from_folder}': {e}"))?;

    session
        .uid_copy(&uid_set, to_folder)
        .await
        .map_err(|e| format!("No se pudieron copiar los correos a '{to_folder}': {e}"))?;

    let st = session
        .uid_store(&uid_set, "+FLAGS.SILENT (\\Deleted)")
        .await
        .map_err(|e| format!("Error moviendo correos: {e}"))?;
    let _: Vec<_> = st.try_collect().await.map_err(|e| e.to_string())?;

    let exp = session
        .expunge()
        .await
        .map_err(|e| format!("Error completando movimiento de correos: {e}"))?;
    let _: Vec<_> = exp.try_collect().await.map_err(|e| e.to_string())?;

    let _ = session.logout().await;
    Ok(())
}

pub async fn create_folder(
    username: &str,
    password: &str,
    folder_name: &str,
) -> Result<(), String> {
    let clean = folder_name.trim();
    if clean.is_empty() {
        return Err("El nombre de la carpeta no puede estar vacío.".to_string());
    }
    let mut session = connect_imap(username, password).await?;
    session
        .create(clean)
        .await
        .map_err(|e| format!("No se pudo crear la carpeta '{clean}': {e}"))?;
    let _ = session.subscribe(clean).await;
    let _ = session.logout().await;
    Ok(())
}

pub async fn rename_folder(
    username: &str,
    password: &str,
    old_name: &str,
    new_name: &str,
) -> Result<(), String> {
    let clean_new = new_name.trim();
    if clean_new.is_empty() {
        return Err("El nuevo nombre de la carpeta no puede estar vacío.".to_string());
    }
    let mut session = connect_imap(username, password).await?;
    session
        .rename(old_name, clean_new)
        .await
        .map_err(|e| format!("No se pudo renombrar la carpeta '{old_name}': {e}"))?;
    let _ = session.unsubscribe(old_name).await;
    let _ = session.subscribe(clean_new).await;
    let _ = session.logout().await;
    Ok(())
}

pub async fn delete_folder(
    username: &str,
    password: &str,
    folder_name: &str,
) -> Result<(), String> {
    if folder_name.eq_ignore_ascii_case("INBOX") {
        return Err("No se puede eliminar la Bandeja de entrada.".to_string());
    }
    let mut session = connect_imap(username, password).await?;
    let _ = session.unsubscribe(folder_name).await;
    session
        .delete(folder_name)
        .await
        .map_err(|e| format!("No se pudo eliminar la carpeta '{folder_name}': {e}"))?;
    let _ = session.logout().await;
    Ok(())
}

pub async fn mark_folder_all_read(
    username: &str,
    password: &str,
    folder: &str,
) -> Result<(), String> {
    let mut session = connect_imap(username, password).await?;
    session
        .select(folder)
        .await
        .map_err(|e| format!("No se pudo abrir la carpeta '{folder}': {e}"))?;

    let unseen = session
        .uid_search("UNSEEN")
        .await
        .map_err(|e| format!("Error buscando correos sin leer en '{folder}': {e}"))?;

    if !unseen.is_empty() {
        let mut uids: Vec<u32> = unseen.into_iter().collect();
        uids.sort_unstable();
        for chunk in uids.chunks(200) {
            let uid_set = format_uid_set(chunk);
            let st = session
                .uid_store(&uid_set, "+FLAGS.SILENT (\\Seen)")
                .await
                .map_err(|e| format!("Error marcando correos como leídos: {e}"))?;
            let _: Vec<_> = st.try_collect().await.map_err(|e| e.to_string())?;
        }
    }

    let _ = session.logout().await;
    Ok(())
}

pub async fn check_new_inbox_messages(
    username: &str,
    password: &str,
    last_known_uid: u32,
) -> Result<(Vec<MailSummary>, u32), String> {
    let mut session = connect_imap(username, password).await?;
    session
        .select("INBOX")
        .await
        .map_err(|e| format!("No se pudo abrir INBOX: {e}"))?;

    let unseen_uids = session
        .uid_search("UNSEEN")
        .await
        .map_err(|e| format!("Error buscando correos no leídos: {e}"))?;

    let total_unseen = unseen_uids.len() as u32;
    let mut new_uids: Vec<u32> = unseen_uids
        .into_iter()
        .filter(|&u| u > last_known_uid)
        .collect();
    new_uids.sort_unstable();

    if new_uids.is_empty() {
        let _ = session.logout().await;
        return Ok((Vec::new(), total_unseen));
    }

    // Fetch up to 10 newest unseen messages
    let slice = if new_uids.len() > 10 {
        &new_uids[new_uids.len() - 10..]
    } else {
        &new_uids[..]
    };
    let uid_list = slice
        .iter()
        .map(|u| u.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let query = "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID SUBJECT FROM TO CC DATE CONTENT-TYPE)])";
    let stream = session
        .uid_fetch(&uid_list, query)
        .await
        .map_err(|e| format!("Error descargando nuevos correos: {e}"))?;
    let fetches: Vec<_> = stream
        .try_collect()
        .await
        .map_err(|e| format!("Error leyendo nuevos correos: {e}"))?;

    let parser = MessageParser::default();
    let mut new_msgs = Vec::new();
    for msg in &fetches {
        let Some(uid) = msg.uid else { continue };
        let raw_header = msg.header().or_else(|| msg.body()).unwrap_or(&[]);
        if let Some(p) = parser.parse_headers(raw_header) {
            let subject = p
                .subject()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "(Sin asunto)".to_string());
            let from_addr = format_address_list(p.from());
            let to_addr = format_address_list(p.to());
            let cc_addr = format_address_list(p.cc());
            let (date_raw, date_ts) = if let Some(dt) = p.date() {
                let ts = dt.to_timestamp();
                let iso = chrono::DateTime::from_timestamp(ts, 0)
                    .map(|c| c.to_rfc3339())
                    .unwrap_or_else(|| dt.to_rfc3339());
                (Some(iso), ts)
            } else {
                (None, chrono::Utc::now().timestamp())
            };

            new_msgs.push(MailSummary {
                folder: "INBOX".to_string(),
                uid,
                message_id: p.message_id().map(|s| s.to_string()),
                subject,
                from_addr,
                to_addr,
                cc_addr,
                date_raw,
                date_ts,
                snippet: String::new(),
                is_seen: false,
                is_flagged: false,
                has_attachments: false,
                body_fetched: false,
            });
        }
    }

    let _ = session.logout().await;
    Ok((new_msgs, total_unseen))
}

fn parse_mailboxes(raw: &str) -> Result<Vec<Mailbox>, String> {
    let mut list = Vec::new();
    for part in raw.split(|c| c == ',' || c == ';') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mb: Mailbox = trimmed
            .parse()
            .map_err(|e| format!("Dirección de correo inválida '{trimmed}': {e}"))?;
        list.push(mb);
    }
    Ok(list)
}

pub async fn send_message(
    username: &str,
    password: &str,
    req: SendMailRequest,
    sent_folder: Option<&str>,
) -> Result<(), String> {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let from_addr: lettre::Address = req
        .from_email
        .trim()
        .parse()
        .map_err(|e| format!("Dirección de remitente inválida '{}': {e}", req.from_email))?;
    let from_mb = Mailbox::new(
        req.from_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from),
        from_addr,
    );

    let to_list = parse_mailboxes(&req.to)?;
    if to_list.is_empty() {
        return Err("Debes indicar al menos un destinatario en 'Para'.".to_string());
    }
    let cc_list = parse_mailboxes(&req.cc)?;

    let mut builder = Message::builder()
        .from(from_mb)
        .subject(req.subject.trim());

    for mb in to_list {
        builder = builder.to(mb);
    }
    for mb in cc_list {
        builder = builder.cc(mb);
    }
    if let Some(reply_id) = req.in_reply_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        builder = builder.in_reply_to(reply_id.to_string());
    }

    let email = if req.attachment_paths.is_empty() {
        builder
            .header(ContentType::TEXT_PLAIN)
            .body(req.body)
            .map_err(|e| format!("Error construyendo el correo: {e}"))?
    } else {
        let mut mixed = MultiPart::mixed().singlepart(SinglePart::plain(req.body));
        for path_str in &req.attachment_paths {
            let p = Path::new(path_str);
            let filename = p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "adjunto".to_string());
            let bytes = std::fs::read(p)
                .map_err(|e| format!("No se pudo leer el adjunto '{filename}': {e}"))?;
            let mime = mime_guess::from_path(p)
                .first_or_octet_stream()
                .essence_str()
                .to_string();
            let ct = ContentType::parse(&mime).unwrap_or(ContentType::parse("application/octet-stream").unwrap());
            mixed = mixed.singlepart(Attachment::new(filename).body(bytes, ct));
        }
        builder
            .multipart(mixed)
            .map_err(|e| format!("Error construyendo el correo con adjuntos: {e}"))?
    };

    let creds = Credentials::new(username.to_string(), password.to_string());
    let mailer: AsyncSmtpTransport<Tokio1Executor> =
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(SMTP_HOST)
            .map_err(|e| format!("Error configurando servidor SMTP ({SMTP_HOST}): {e}"))?
            .port(SMTP_PORT)
            .credentials(creds)
            .timeout(Some(Duration::from_secs(20)))
            .build();

    mailer
        .send(email.clone())
        .await
        .map_err(|e| format!("Error enviando correo vía SMTP ({SMTP_HOST}:{SMTP_PORT}): {e}"))?;

    // Best-effort: save a copy in IMAP Sent folder
    if let Some(sent_name) = sent_folder {
        let raw_bytes = email.formatted();
        if let Ok(mut session) = connect_imap(username, password).await {
            let _ = session.append(sent_name, Some("(\\Seen)"), None, &raw_bytes).await;
            let _ = session.logout().await;
        }
    }

    Ok(())
}

pub fn merge_cached_detail(summary: MailSummary, parsed: ParsedBody) -> MailDetail {
    let mut s = summary;
    s.snippet = parsed.snippet;
    s.has_attachments = !parsed.attachments.is_empty();
    s.body_fetched = true;
    MailDetail {
        summary: s,
        body_text: parsed.body_text,
        body_html: parsed.body_html,
        attachments: parsed.attachments,
    }
}
