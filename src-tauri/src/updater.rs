use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const GITHUB_OWNER: &str = "parroquio";
pub const GITHUB_REPO: &str = "recursos-upna";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateStateFile {
    pub last_seen_version: Option<String>,
    pub pending_version: Option<String>,
    pub pending_installer_path: Option<String>,
    pub pending_release_notes: Option<String>,
    pub pending_release_url: Option<String>,
    pub attempted_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct JustUpdatedInfo {
    pub previous_version: String,
    pub current_version: String,
    pub release_notes: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateStatus {
    pub current_version: String,
    pub state: String, // "idle" | "checking" | "downloading" | "ready" | "up_to_date" | "error"
    pub available_version: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: Option<String>,
    pub error: Option<String>,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self {
            current_version: CURRENT_VERSION.to_string(),
            state: "idle".to_string(),
            available_version: None,
            release_notes: None,
            release_url: None,
            error: None,
        }
    }
}

pub enum StartupAction {
    Continue(Option<JustUpdatedInfo>),
    ExitForUpdate,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

pub fn updates_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("updates")
}

fn state_file_path(app_data_dir: &Path) -> PathBuf {
    updates_dir(app_data_dir).join("state.json")
}

pub fn load_state(app_data_dir: &Path) -> UpdateStateFile {
    let path = state_file_path(app_data_dir);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_state(app_data_dir: &Path, state: &UpdateStateFile) {
    let dir = updates_dir(app_data_dir);
    let _ = std::fs::create_dir_all(&dir);
    let path = state_file_path(app_data_dir);
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(path, json);
    }
}

pub fn normalize_version(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_platform = trimmed
        .strip_prefix("desktop-")
        .or_else(|| trimmed.strip_prefix("android-"))
        .unwrap_or(trimmed);
    without_platform
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string()
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = normalize_version(raw);
    let core = clean.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_semver(candidate), parse_semver(current)) {
        (Some(c), Some(cur)) => c > cur,
        _ => false,
    }
}

fn cleanup_installer_files(app_data_dir: &Path, keep_path: Option<&Path>) {
    let dir = updates_dir(app_data_dir);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.file_name().and_then(|n| n.to_str()) == Some("state.json") {
            continue;
        }
        if let Some(keep) = keep_path {
            if path == keep {
                continue;
            }
        }
        if path.is_file() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Runs right at application startup.
/// - If a downloaded update is pending and hasn't been attempted yet, launches it silently
///   with relaunch=true and returns `StartupAction::ExitForUpdate`.
/// - If the app version increased since `last_seen_version`, cleans up installers and returns
///   `JustUpdatedInfo` so the UI can show "Se ha actualizado la app".
pub fn handle_startup(app_data_dir: &Path) -> StartupAction {
    let mut state = load_state(app_data_dir);
    let current = CURRENT_VERSION.to_string();

    // 1. Check if we have a pending installer for a version newer than current
    if let (Some(pending_ver), Some(installer_str)) = (
        state.pending_version.clone(),
        state.pending_installer_path.clone(),
    ) {
        let installer_path = PathBuf::from(&installer_str);
        if is_newer(&pending_ver, &current)
            && installer_path.exists()
            && state.attempted_version.as_deref() != Some(pending_ver.as_str())
        {
            if spawn_installer(&installer_path, true).is_ok() {
                state.attempted_version = Some(pending_ver);
                save_state(app_data_dir, &state);
                return StartupAction::ExitForUpdate;
            }
        }
    }

    // 2. Check if we just upgraded from a previous version
    if let Some(prev) = state.last_seen_version.clone() {
        if is_newer(&current, &prev) {
            let release_notes = if state.pending_version.as_deref().map(normalize_version)
                == Some(normalize_version(&current))
            {
                extract_changelog_notes(state.pending_release_notes.clone())
            } else {
                None
            };

            state.last_seen_version = Some(current.clone());
            state.pending_version = None;
            state.pending_installer_path = None;
            state.pending_release_notes = None;
            state.pending_release_url = None;
            state.attempted_version = None;
            save_state(app_data_dir, &state);
            cleanup_installer_files(app_data_dir, None);

            return StartupAction::Continue(Some(JustUpdatedInfo {
                previous_version: prev,
                current_version: current,
                release_notes,
            }));
        }
    } else {
        // First time tracking version on this installation
        state.last_seen_version = Some(current.clone());
        save_state(app_data_dir, &state);
    }

    // If pending_version is no longer newer (e.g. user manually installed newer version), clean it up
    if let Some(pending_ver) = state.pending_version.clone() {
        if !is_newer(&pending_ver, &current) {
            state.pending_version = None;
            state.pending_installer_path = None;
            state.pending_release_notes = None;
            state.pending_release_url = None;
            state.attempted_version = None;
            save_state(app_data_dir, &state);
            cleanup_installer_files(app_data_dir, None);
        }
    }

    StartupAction::Continue(None)
}

/// Called on manual app close / tray quit (or when the user clicks "Reiniciar y actualizar ahora").
/// Does not mark `attempted_version` so that if UAC is dismissed or interrupted,
/// `handle_startup` can still apply the update on the next PC/app startup.
/// Returns `true` if a silent installer process was launched.
pub fn apply_pending_update_if_ready(app_data_dir: &Path, relaunch: bool) -> bool {
    let state = load_state(app_data_dir);
    let (Some(pending_ver), Some(installer_str)) = (
        state.pending_version.clone(),
        state.pending_installer_path.clone(),
    ) else {
        return false;
    };

    if !is_newer(&pending_ver, CURRENT_VERSION) {
        return false;
    }

    let installer_path = PathBuf::from(&installer_str);
    if !installer_path.exists() {
        return false;
    }

    spawn_installer(&installer_path, relaunch).is_ok()
}

/// Checks if a downloaded update is already staged on disk and ready to apply.
pub fn get_staged_status(app_data_dir: &Path) -> Option<UpdateStatus> {
    let state = load_state(app_data_dir);
    let pending_ver = state.pending_version?;
    let installer_str = state.pending_installer_path?;
    if is_newer(&pending_ver, CURRENT_VERSION) && PathBuf::from(&installer_str).exists() {
        return Some(UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "ready".to_string(),
            available_version: Some(pending_ver),
            release_notes: state.pending_release_notes,
            release_url: state.pending_release_url,
            error: None,
        });
    }
    None
}

fn select_asset_for_platform(assets: &[GitHubAsset]) -> Option<&GitHubAsset> {
    #[cfg(target_os = "windows")]
    {
        assets
            .iter()
            .find(|a| {
                let lower = a.name.to_lowercase();
                lower.ends_with("x64-setup.exe") || lower.ends_with("-setup.exe")
            })
            .or_else(|| assets.iter().find(|a| a.name.to_lowercase().ends_with(".exe")))
    }

    #[cfg(target_os = "macos")]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".dmg"))
    }

    #[cfg(target_os = "linux")]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".appimage"))
            .or_else(|| assets.iter().find(|a| a.name.to_lowercase().ends_with(".deb")))
    }
}

/// Checks GitHub Releases for a newer version and downloads it silently in the background.
pub async fn check_and_download_update(
    app_data_dir: &Path,
    on_status: impl Fn(UpdateStatus),
) -> UpdateStatus {
    let checking = UpdateStatus {
        current_version: CURRENT_VERSION.to_string(),
        state: "checking".to_string(),
        ..Default::default()
    };
    on_status(checking);

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(format!("recursos-upna/{CURRENT_VERSION}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                error: Some(format!("Error iniciando cliente HTTP: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    let url = format!(
        "https://api.github.com/repos/{GITHUB_OWNER}/{GITHUB_REPO}/releases?per_page=20"
    );

    let resp = match client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                error: Some(format!("No se pudo conectar con GitHub: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    if !resp.status().is_success() {
        let code = resp.status();
        let msg = if code == reqwest::StatusCode::NOT_FOUND {
            "No hay actualizaciones disponibles. ¡Vas tan rápido que ni GitHub te pilla! 🚀".to_string()
        } else {
            format!("GitHub devolvió HTTP {code}")
        };
        let st = UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "error".to_string(),
            error: Some(msg),
            ..Default::default()
        };
        on_status(st.clone());
        return st;
    }

    let raw_body = match resp.text().await {
        Ok(t) => t,
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                error: Some(format!("Error leyendo respuesta de GitHub: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    let releases: Vec<GitHubRelease> = match serde_json::from_str(&raw_body) {
        Ok(r) => r,
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                error: Some(format!("Error parseando releases de GitHub: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    // Pick the newest non-draft, non-prerelease Desktop release that has a compatible asset
    let Some(release) = releases
        .into_iter()
        .filter(|r| {
            !r.draft
                && !r.prerelease
                && !r.tag_name.to_lowercase().starts_with("android-")
                && select_asset_for_platform(&r.assets).is_some()
        })
        .max_by_key(|r| parse_semver(&r.tag_name))
    else {
        let st = UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "up_to_date".to_string(),
            ..Default::default()
        };
        on_status(st.clone());
        return st;
    };

    let latest_version = normalize_version(&release.tag_name);
    if !is_newer(&latest_version, CURRENT_VERSION) {
        let st = UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "up_to_date".to_string(),
            ..Default::default()
        };
        on_status(st.clone());
        return st;
    }

    // Already downloaded and ready on disk?
    let mut saved = load_state(app_data_dir);
    if saved.pending_version.as_deref() == Some(latest_version.as_str()) {
        if let Some(ref p) = saved.pending_installer_path {
            if PathBuf::from(p).exists() {
                let st = UpdateStatus {
                    current_version: CURRENT_VERSION.to_string(),
                    state: "ready".to_string(),
                    available_version: Some(latest_version),
                    release_notes: extract_changelog_notes(saved.pending_release_notes.clone()),
                    release_url: saved.pending_release_url.clone(),
                    error: None,
                };
                on_status(st.clone());
                return st;
            }
        }
    }

    let Some(asset) = select_asset_for_platform(&release.assets) else {
        let st = UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "error".to_string(),
            available_version: Some(latest_version),
            release_notes: extract_changelog_notes(release.body),
            release_url: release.html_url,
            error: Some("No se encontró instalador compatible en este release.".to_string()),
        };
        on_status(st.clone());
        return st;
    };

    let clean_notes = extract_changelog_notes(release.body);

    let downloading = UpdateStatus {
        current_version: CURRENT_VERSION.to_string(),
        state: "downloading".to_string(),
        available_version: Some(latest_version.clone()),
        release_notes: clean_notes.clone(),
        release_url: release.html_url.clone(),
        error: None,
    };
    on_status(downloading);

    // Download with generous timeout for installer binary
    let dl_client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .user_agent(format!("recursos-upna/{CURRENT_VERSION}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                available_version: Some(latest_version),
                error: Some(format!("Error iniciando descarga: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    let dl_resp = match dl_client.get(&asset.browser_download_url).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                available_version: Some(latest_version),
                error: Some(format!("Error descargando instalador (HTTP {})", r.status())),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                available_version: Some(latest_version),
                error: Some(format!("Error descargando instalador: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    let bytes = match dl_resp.bytes().await {
        Ok(b) if !b.is_empty() => b,
        Ok(_) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                available_version: Some(latest_version),
                error: Some("El archivo descargado está vacío.".to_string()),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
        Err(e) => {
            let st = UpdateStatus {
                current_version: CURRENT_VERSION.to_string(),
                state: "error".to_string(),
                available_version: Some(latest_version),
                error: Some(format!("Descarga interrumpida: {e}")),
                ..Default::default()
            };
            on_status(st.clone());
            return st;
        }
    };

    let dir = updates_dir(app_data_dir);
    let _ = std::fs::create_dir_all(&dir);
    let safe_name = asset
        .name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let final_path = dir.join(&safe_name);
    let part_path = dir.join(format!("{safe_name}.part"));

    if let Err(e) = std::fs::write(&part_path, &bytes) {
        let st = UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "error".to_string(),
            available_version: Some(latest_version),
            error: Some(format!("No se pudo guardar el instalador: {e}")),
            ..Default::default()
        };
        on_status(st.clone());
        return st;
    }

    if let Err(e) = std::fs::rename(&part_path, &final_path) {
        let _ = std::fs::remove_file(&part_path);
        let st = UpdateStatus {
            current_version: CURRENT_VERSION.to_string(),
            state: "error".to_string(),
            available_version: Some(latest_version),
            error: Some(format!("No se pudo finalizar el instalador: {e}")),
            ..Default::default()
        };
        on_status(st.clone());
        return st;
    }

    cleanup_installer_files(app_data_dir, Some(&final_path));

    saved.pending_version = Some(latest_version.clone());
    saved.pending_installer_path = Some(final_path.to_string_lossy().to_string());
    saved.pending_release_notes = clean_notes.clone();
    saved.pending_release_url = release.html_url.clone();
    saved.attempted_version = None;
    save_state(app_data_dir, &saved);

    let ready = UpdateStatus {
        current_version: CURRENT_VERSION.to_string(),
        state: "ready".to_string(),
        available_version: Some(latest_version),
        release_notes: clean_notes,
        release_url: release.html_url,
        error: None,
    };
    on_status(ready.clone());
    ready
}

/// Extracts only the inner changelog from a `<details><summary>Changelog</summary>...</details>`
/// block if present; otherwise returns the trimmed body as-is.
pub fn extract_changelog_notes(body: Option<String>) -> Option<String> {
    let raw = body?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if let Some(summary_start) = lower.find("<summary>changelog</summary>") {
        let content_start = summary_start + "<summary>changelog</summary>".len();
        if let Some(rel_end) = lower[content_start..].find("</details>") {
            let inner = trimmed[content_start..content_start + rel_end].trim();
            if !inner.is_empty() {
                return Some(inner.to_string());
            }
        }
    }
    Some(trimmed.to_string())
}

#[cfg(target_os = "windows")]
fn ps_escape(s: &str) -> String {
    s.replace('\'', "''")
}

#[cfg(target_os = "windows")]
fn strip_verbatim_prefix(p: &str) -> String {
    p.strip_prefix(r"\\?\").unwrap_or(p).to_string()
}

#[cfg(target_os = "windows")]
fn spawn_installer(installer_path: &Path, relaunch: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;

    let current_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let current_exe_str = strip_verbatim_prefix(&current_exe.to_string_lossy());
    let installer_str = strip_verbatim_prefix(&installer_path.to_string_lossy());
    let pid = std::process::id();

    let is_program_files = current_exe_str.to_lowercase().contains("program files");
    let scope_flag = if is_program_files {
        "/ALLUSERS"
    } else {
        "/CURRENTUSER"
    };
    let verb_arg = if is_program_files { " -Verb RunAs" } else { "" };

    let exe_dir = current_exe
        .parent()
        .map(|p| strip_verbatim_prefix(&p.to_string_lossy()))
        .unwrap_or_default();

    let script_path = installer_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("apply_update.ps1");

    let relaunch_block = if relaunch {
        format!(
            "  Start-Sleep -Milliseconds 800\r\n\
             \x20 if (Test-Path '{exe}') {{\r\n\
             \x20   Log \"Relaunching {exe}\"\r\n\
             \x20   Start-Process -FilePath '{exe}' -WorkingDirectory '{dir}'\r\n\
             \x20 }} else {{\r\n\
             \x20   Log \"Executable not found for relaunch: {exe}\"\r\n\
             \x20 }}\r\n",
            exe = ps_escape(&current_exe_str),
            dir = ps_escape(&exe_dir),
        )
    } else {
        String::new()
    };

    let ps_script = format!(
        "$ErrorActionPreference = 'Stop'\r\n\
         $logPath = Join-Path $env:TEMP 'recursos-upna-updater.log'\r\n\
         function Log($msg) {{\r\n\
         \x20 $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'\r\n\
         \x20 \"[$ts] $msg\" | Out-File -FilePath $logPath -Append -Encoding utf8\r\n\
         }}\r\n\
         try {{\r\n\
         \x20 Log \"Updater started (pid={pid}, scope={scope_flag}, relaunch={relaunch})\"\r\n\
         \x20 Wait-Process -Id {pid} -Timeout 15 -ErrorAction SilentlyContinue\r\n\
         \x20 Start-Sleep -Milliseconds 500\r\n\
         \x20 Log \"Launching installer: {installer}\"\r\n\
         \x20 $proc = Start-Process -FilePath '{installer}' -ArgumentList '/S','/UPDATE','{scope_flag}'{verb_arg} -PassThru -Wait\r\n\
         \x20 Log \"Installer finished (exit=$($proc.ExitCode))\"\r\n\
         {relaunch_block}\
         }} catch {{\r\n\
         \x20 Log (\"ERROR: \" + ($_ | Out-String).Trim())\r\n\
         }}\r\n",
        installer = ps_escape(&installer_str),
    );

    std::fs::write(&script_path, &ps_script)
        .map_err(|e| format!("Error escribiendo script de actualización: {e}"))?;

    std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &strip_verbatim_prefix(&script_path.to_string_lossy()),
        ])
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .map_err(|e| format!("Error ejecutando instalador silencioso: {e}"))?;

    Ok(())
}

#[cfg(target_os = "linux")]
fn spawn_installer(installer_path: &Path, relaunch: bool) -> Result<(), String> {
    let Ok(appimage) = std::env::var("APPIMAGE") else {
        return Err("Auto-actualización silenciosa en Linux requiere AppImage".to_string());
    };
    let pid = std::process::id();
    let src = installer_path.to_string_lossy();
    let relaunch_part = if relaunch {
        format!(" && \"{appimage}\" >/dev/null 2>&1 &")
    } else {
        String::new()
    };
    let cmd = format!(
        "while kill -0 {pid} 2>/dev/null; do sleep 0.2; done; \
         chmod +x \"{src}\" && mv -f \"{src}\" \"{appimage}\"{relaunch_part}"
    );
    std::process::Command::new("sh")
        .args(["-c", &cmd])
        .spawn()
        .map_err(|e| format!("Error aplicando AppImage: {e}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn spawn_installer(installer_path: &Path, _relaunch: bool) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(installer_path)
        .spawn()
        .map_err(|e| format!("Error abriendo DMG: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_comparison() {
        assert!(is_newer("v1.0.2", "1.0.1"));
        assert!(is_newer("1.1.0", "1.0.9"));
        assert!(is_newer("2.0.0", "1.9.9"));
        assert!(!is_newer("v1.0.1", "1.0.1"));
        assert!(!is_newer("1.0.0", "1.0.1"));
    }

    #[test]
    fn test_startup_detects_just_updated_and_cleans_up() {
        let tmp = std::env::temp_dir().join(format!(
            "recursos_upna_updater_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let dir = updates_dir(&tmp);
        std::fs::create_dir_all(&dir).unwrap();

        let fake_installer = dir.join("old-setup.exe");
        std::fs::write(&fake_installer, b"binary").unwrap();

        save_state(
            &tmp,
            &UpdateStateFile {
                last_seen_version: Some("0.9.0".to_string()),
                pending_version: Some(CURRENT_VERSION.to_string()),
                pending_installer_path: Some(fake_installer.to_string_lossy().to_string()),
                pending_release_notes: Some("Mejoras y correcciones".to_string()),
                pending_release_url: None,
                attempted_version: Some(CURRENT_VERSION.to_string()),
            },
        );

        match handle_startup(&tmp) {
            StartupAction::Continue(Some(info)) => {
                assert_eq!(info.previous_version, "0.9.0");
                assert_eq!(info.current_version, CURRENT_VERSION);
                assert_eq!(info.release_notes.as_deref(), Some("Mejoras y correcciones"));
            }
            _ => panic!("Expected JustUpdatedInfo"),
        }

        assert!(!fake_installer.exists(), "Old installer should be cleaned up");
        let after = load_state(&tmp);
        assert_eq!(after.last_seen_version.as_deref(), Some(CURRENT_VERSION));
        assert!(after.pending_version.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_extract_changelog_notes() {
        let full_body = Some(
            "### Descargas (v4.1.2)\n\n| Plataforma | Descarga |\n|---|---|\n| Windows | exe |\n\n<details>\n<summary>Changelog</summary>\n\n* Mejora A\n* Corrección B\n\n</details>\n"
                .to_string(),
        );
        assert_eq!(
            extract_changelog_notes(full_body).as_deref(),
            Some("* Mejora A\n* Corrección B")
        );

        let plain_body = Some("* Solo notas simples".to_string());
        assert_eq!(
            extract_changelog_notes(plain_body).as_deref(),
            Some("* Solo notas simples")
        );
        assert_eq!(extract_changelog_notes(Some("   ".to_string())), None);
        assert_eq!(extract_changelog_notes(None), None);
    }
}
