const { invoke } = window.__TAURI__.core;

const state = {
  settings: null,
  languages: [],
  allSubjects: [],
  enrolledSubjects: [],
  activeSubject: null,
  currentRelPath: "",
  currentItems: [],
  fileSort: { key: "name", dir: "asc" },
  activePreview: null,
  activeBlobUrls: [],
  mail: {
    initialized: false,
    account: null,
    folders: [],
    activeFolder: "INBOX",
    messages: [],
    activeMessage: null,
    unreadOnly: false,
    composeAttachments: [],
    composeInReplyTo: null,
    pollTimer: null,
  },
};

// --- Helpers ---
function $(id) {
  return document.getElementById(id);
}

function showToast(message, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("toast-container").appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function formatSize(bytes) {
  if (!bytes || bytes === 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let val = bytes;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDate(raw) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString("es-ES", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const SVG_ICONS = {
  folder: `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>`,
  file: `<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>`,
  fileText: `<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/>`,
  fileSheet: `<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="M8 13h2"/><path d="M8 17h2"/><path d="M14 13h2"/><path d="M14 17h2"/>`,
  fileSlide: `<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>`,
  video: `<rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9"/>`,
  audio: `<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>`,
  image: `<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>`,
  archive: `<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>`,
  inbox: `<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>`,
  send: `<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>`,
  draft: `<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>`,
  spam: `<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>`,
  trash: `<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>`,
  paperclip: `<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>`,
  star: `<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>`,
  starFilled: `<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/>`,
  mail: `<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>`,
  mailOpen: `<path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/>`,
  x: `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`,
};

function svgIcon(name, size = 16, cls = "") {
  const path = SVG_ICONS[name] || SVG_ICONS.file;
  const classAttr = cls ? ` class="${cls}"` : "";
  return `<svg${classAttr} viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
}

function getFileIconMeta(item) {
  if (item.is_dir) return { name: "folder", cls: "icon-folder" };
  const ext = (item.extension || "").toLowerCase();
  if (ext === "pdf") return { name: "fileText", cls: "icon-pdf" };
  if (["doc", "docx", "odt", "rtf"].includes(ext)) return { name: "fileText", cls: "icon-doc" };
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return { name: "fileSheet", cls: "icon-sheet" };
  if (["ppt", "pptx", "odp"].includes(ext)) return { name: "fileSlide", cls: "icon-slide" };
  if (["mp4", "webm", "mov", "mkv", "avi"].includes(ext)) return { name: "video", cls: "icon-video" };
  if (["mp3", "wav", "ogg", "m4a", "flac"].includes(ext)) return { name: "audio", cls: "icon-audio" };
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) return { name: "image", cls: "icon-image" };
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return { name: "archive", cls: "icon-archive" };
  return { name: "file", cls: "" };
}

function getFileIcon(item) {
  const { name, cls } = getFileIconMeta(item);
  return `<span class="file-icon ${cls}">${svgIcon(name, 17)}</span>`;
}

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const systemColorScheme = window.matchMedia("(prefers-color-scheme: dark)");

async function applyTheme(theme, osThemeHint) {
  state.currentTheme = theme || "system";
  let effective = state.currentTheme;
  if (effective !== "light" && effective !== "dark") {
    if (osThemeHint === "light" || osThemeHint === "dark") {
      effective = osThemeHint;
    } else {
      try {
        effective = await invoke("get_system_theme");
      } catch (_) {
        effective = systemColorScheme.matches ? "dark" : "light";
      }
    }
  }
  document.documentElement.setAttribute("data-theme", effective);
  invoke("set_window_theme", { effectiveTheme: effective }).catch(() => {});
}

systemColorScheme.addEventListener("change", () => {
  if (!state.currentTheme || state.currentTheme === "system") {
    applyTheme("system");
  }
});

function revokePreviewBlobs() {
  for (const url of state.activeBlobUrls) {
    URL.revokeObjectURL(url);
  }
  state.activeBlobUrls = [];
}

// --- Auto-Updater UI ---
function renderUpdateStatus(status) {
  if (!status) return;
  const verEl = $("set-update-version");
  const statusEl = $("set-update-status");
  const checkBtn = $("btn-check-updates");
  const applyBtn = $("btn-apply-update");
  if (!verEl || !statusEl || !checkBtn || !applyBtn) return;

  verEl.textContent = `v${status.current_version}`;
  applyBtn.classList.add("hidden");
  checkBtn.disabled = false;

  switch (status.state) {
    case "checking":
      statusEl.textContent = "Buscando nuevas versiones en GitHub...";
      checkBtn.disabled = true;
      break;
    case "downloading":
      statusEl.textContent = `Nueva versión v${status.available_version} encontrada. Descargando silenciosamente en segundo plano...`;
      checkBtn.disabled = true;
      break;
    case "ready":
      statusEl.textContent = `Actualización v${status.available_version} descargada y lista. Se instalará automáticamente en el próximo reinicio.`;
      applyBtn.classList.remove("hidden");
      break;
    case "up_to_date":
      statusEl.textContent = `Tienes la última versión instalada (v${status.current_version}).`;
      break;
    case "error":
      statusEl.textContent = status.error || "No se pudo comprobar si hay actualizaciones.";
      break;
    default:
      statusEl.textContent = "Las actualizaciones se descargan silenciosamente en segundo plano y se aplican al reiniciar.";
      break;
  }
}

function showJustUpdatedModal(info) {
  if (!info) return;
  const modal = $("app-updated-modal");
  $("updated-prev-version").textContent = `v${info.previous_version}`;
  $("updated-new-version").textContent = `v${info.current_version}`;

  const notesWrap = $("updated-notes-wrap");
  const notesText = $("updated-notes-text");
  const cleanNotes = (info.release_notes || "").trim();
  if (cleanNotes) {
    notesText.textContent = cleanNotes;
    notesWrap.classList.remove("hidden");
  } else {
    notesWrap.classList.add("hidden");
  }

  modal.classList.remove("hidden");
}

async function initUpdaterUi() {
  try {
    const status = await invoke("get_update_status");
    renderUpdateStatus(status);
  } catch (_) {}

  try {
    if (window.__TAURI__?.event?.listen) {
      await window.__TAURI__.event.listen("update-status-changed", (event) => {
        renderUpdateStatus(event.payload);
      });
    }
  } catch (_) {}

  try {
    const justUpdated = await invoke("consume_just_updated");
    if (justUpdated) {
      showJustUpdatedModal(justUpdated);
    }
  } catch (_) {}
}

// --- Initialization ---
async function init() {
  bindEvents();
  try {
    const session = await invoke("get_session_state");
    state.settings = session.settings;
    await applyTheme(session.settings?.theme || "system", session.system_theme);
    if (session.settings) {
      $("login-username").value = session.settings.username || "";
    }

    if (session.logged_in) {
      await enterApp();
    } else {
      showLogin();
    }
    initUpdaterUi();
  } catch (err) {
    showLogin();
    showToast(`Error iniciando aplicación: ${err}`, "error");
  }
}

function showLogin() {
  $("app-shell").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
}

async function enterApp() {
  $("login-screen").classList.add("hidden");
  $("app-shell").classList.remove("hidden");
  await refreshAllData();
  startMailBackgroundPolling();
}

async function refreshAllData() {
  const [session, langs, allSubs] = await Promise.all([
    invoke("get_session_state"),
    invoke("list_languages"),
    invoke("list_subjects", { onlyEnrolled: false }),
  ]);

  state.settings = session.settings;
  state.languages = langs;
  state.allSubjects = allSubs;
  state.enrolledSubjects = allSubs.filter((s) => s.is_enrolled);

  if (state.settings) {
    await applyTheme(state.settings.theme, session.system_theme);
    populateSettingsForm();
  }

  renderEnrolledSidebar();
  renderCatalogFilters();
  renderCatalogTable();
}

// --- View Switching ---
function switchView(viewName) {
  document.querySelectorAll(".rail-btn[data-view]").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === viewName);
  });
  document.querySelectorAll(".view-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `view-${viewName}`);
  });
  if (viewName === "mail") {
    initMailView();
  }
}

// --- Enrolled Subjects Sidebar ---
function renderEnrolledSidebar() {
  const filter = ($("sidebar-subject-filter").value || "").toLowerCase().trim();
  const list = $("enrolled-subjects-list");
  list.innerHTML = "";

  const items = state.enrolledSubjects.filter(
    (s) =>
      s.name.toLowerCase().includes(filter) ||
      s.code.toLowerCase().includes(filter) ||
      s.degree.toLowerCase().includes(filter)
  );

  if (items.length === 0) {
    list.innerHTML = `<div class="muted" style="padding: 12px; text-align: center;">
      No tienes asignaturas activas.<br/>Pulsa <strong>+</strong> o ve a <strong>Asignaturas</strong> para añadirlas.
    </div>`;
    return;
  }

  for (const sub of items) {
    const el = document.createElement("div");
    el.className = "subject-item" + (state.activeSubject?.id === sub.id ? " active" : "");
    el.innerHTML = `
      <div class="subject-item-title" title="${sub.name}">${sub.name}</div>
      <div class="subject-item-meta">
        <span>${sub.year_level}º · ${sub.language_name}</span>
      </div>
    `;
    el.addEventListener("click", () => selectSubject(sub));
    list.appendChild(el);
  }
}

async function selectSubject(sub) {
  state.activeSubject = sub;
  state.currentRelPath = "";
  renderEnrolledSidebar();

  $("files-empty-state").classList.add("hidden");
  $("files-workspace").classList.remove("hidden");
  $("active-subject-name").textContent = sub.name;
  $("active-subject-badge").textContent = `${sub.degree} · ${sub.year_level}º · ${sub.language_name}`;

  await loadDirectory("");
}

async function loadDirectory(relPath) {
  if (!state.activeSubject) return;
  state.currentRelPath = relPath;
  renderBreadcrumbs();

  const status = $("files-status");
  status.className = "status-bar";
  status.textContent = "Cargando archivos...";
  status.classList.remove("hidden");

  try {
    const items = await invoke("list_webdav_dir", {
      subjectId: state.activeSubject.id,
      relPath,
    });
    state.currentItems = items;
    status.classList.add("hidden");
    renderFilesTable();
  } catch (err) {
    state.currentItems = [];
    renderFilesTable();
    status.className = "status-bar error";
    status.textContent = String(err);
    status.classList.remove("hidden");
  }
}

function renderBreadcrumbs() {
  const container = $("breadcrumbs");
  container.innerHTML = "";

  const rootBtn = document.createElement("button");
  rootBtn.className = "crumb-btn";
  rootBtn.textContent = "Raíz";
  rootBtn.addEventListener("click", () => loadDirectory(""));
  container.appendChild(rootBtn);

  const parts = state.currentRelPath.split("/").filter(Boolean);
  let acc = "";
  parts.forEach((part) => {
    acc = acc ? `${acc}/${part}` : part;
    const targetPath = acc;

    const sep = document.createElement("span");
    sep.className = "crumb-sep";
    sep.textContent = "/";
    container.appendChild(sep);

    const btn = document.createElement("button");
    btn.className = "crumb-btn";
    btn.textContent = part;
    btn.addEventListener("click", () => loadDirectory(targetPath));
    container.appendChild(btn);
  });
}

function updateFileSortHeaders() {
  document.querySelectorAll(".sortable-th[data-sort]").forEach((th) => {
    const active = th.dataset.sort === state.fileSort.key;
    th.classList.toggle("sort-active", active);
    const ind = th.querySelector(".sort-indicator");
    if (ind) {
      ind.textContent = active ? (state.fileSort.dir === "asc" ? "▲" : "▼") : "";
    }
  });
}

function compareItems(a, b, key, dir) {
  // Keep folders grouped before files
  if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;

  const mult = dir === "asc" ? 1 : -1;
  let cmp = 0;

  if (key === "name") {
    cmp = a.name.localeCompare(b.name, "es", { sensitivity: "base", numeric: true });
  } else if (key === "type") {
    const ta = a.is_dir ? "" : (a.extension || "").toLowerCase();
    const tb = b.is_dir ? "" : (b.extension || "").toLowerCase();
    cmp = ta.localeCompare(tb, "es", { sensitivity: "base" });
  } else if (key === "size") {
    cmp = (a.size || 0) - (b.size || 0);
  } else if (key === "date") {
    const da = Date.parse(a.last_modified || "") || 0;
    const db = Date.parse(b.last_modified || "") || 0;
    cmp = da - db;
  }

  if (cmp === 0) {
    cmp = a.name.localeCompare(b.name, "es", { sensitivity: "base", numeric: true });
  }
  return cmp * mult;
}

function renderFilesTable() {
  updateFileSortHeaders();
  const tbody = $("files-tbody");
  tbody.innerHTML = "";
  const q = ($("file-search-input").value || "").toLowerCase().trim();

  const filtered = state.currentItems
    .filter((it) => it.name.toLowerCase().includes(q))
    .sort((a, b) => compareItems(a, b, state.fileSort.key, state.fileSort.dir));

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center; padding: 28px;">
      No hay archivos en esta carpeta.
    </td></tr>`;
    return;
  }

  for (const item of filtered) {
    const tr = document.createElement("tr");

    const nameTd = document.createElement("td");
    const nameWrap = document.createElement("div");
    nameWrap.className = "file-name-cell";
    nameWrap.innerHTML = `${getFileIcon(item)}<span>${item.name}</span>`;
    nameWrap.addEventListener("click", () => {
      if (item.is_dir) {
        loadDirectory(item.rel_path);
      } else if (isMicrosoftFile(item)) {
        openExternalFile(item);
      } else {
        openPreview(item);
      }
    });
    nameTd.appendChild(nameWrap);

    const typeTd = document.createElement("td");
    typeTd.className = "muted";
    typeTd.textContent = item.is_dir ? "Carpeta" : (item.extension || "archivo").toUpperCase();

    const sizeTd = document.createElement("td");
    sizeTd.className = "muted";
    sizeTd.textContent = item.is_dir ? "—" : formatSize(item.size);

    const dateTd = document.createElement("td");
    dateTd.className = "muted";
    dateTd.textContent = formatDate(item.last_modified);

    const actTd = document.createElement("td");
    const acts = document.createElement("div");
    acts.className = "row-actions";

    if (item.is_dir) {
      const dlFolderBtn = document.createElement("button");
      dlFolderBtn.className = "btn btn-secondary btn-sm";
      dlFolderBtn.textContent = "Descargar";
      dlFolderBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadFolder(item.rel_path, item.name);
      });
      acts.appendChild(dlFolderBtn);
    } else {
      const msFile = isMicrosoftFile(item);
      const prevBtn = document.createElement("button");
      prevBtn.className = "btn btn-secondary btn-sm";
      prevBtn.textContent = msFile ? "Abrir" : "Ver";
      if (msFile) {
        prevBtn.title = "Abrir en la aplicación del sistema";
      }
      prevBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (msFile) {
          openExternalFile(item);
        } else {
          openPreview(item);
        }
      });

      const dlBtn = document.createElement("button");
      dlBtn.className = "btn btn-secondary btn-sm";
      dlBtn.textContent = "Guardar";
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadFile(item.rel_path, item.name, true);
      });

      acts.appendChild(prevBtn);
      acts.appendChild(dlBtn);
    }

    actTd.appendChild(acts);
    tr.append(nameTd, typeTd, sizeTd, dateTd, actTd);
    tbody.appendChild(tr);
  }
}

const MICROSOFT_EXTS = new Set([
  "doc", "docx", "docm", "dot", "dotx",
  "xls", "xlsx", "xlsm", "xlsb", "xlt", "xltx",
  "ppt", "pptx", "pptm", "pps", "ppsx", "pot", "potx",
  "odt", "ods", "odp", "rtf",
]);

function isMicrosoftFile(item) {
  return MICROSOFT_EXTS.has((item.extension || "").toLowerCase());
}

async function openExternalFile(item) {
  if (!state.activeSubject) return;
  try {
    showToast(`Abriendo ${item.name} en la aplicación del sistema...`);
    await invoke("open_webdav_file_external", {
      subjectId: state.activeSubject.id,
      relPath: item.rel_path,
      fileName: item.name,
    });
  } catch (err) {
    showToast(`No se pudo abrir ${item.name}: ${err}`, "error");
  }
}

// --- Downloads ---
async function downloadFile(relPath, fileName, askLocation = true) {
  if (!state.activeSubject) return;
  try {
    showToast(`Descargando ${fileName}...`);
    const dest = await invoke("download_webdav_file", {
      subjectId: state.activeSubject.id,
      relPath,
      fileName,
      askLocation,
    });
    showToast(`Guardado en ${dest}`, "success");
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(`Error al descargar: ${err}`, "error");
    }
  }
}

async function downloadFolder(relPath, folderName) {
  if (!state.activeSubject) return;
  try {
    showToast(`Descargando carpeta ${folderName || state.activeSubject.name}...`);
    const summary = await invoke("download_webdav_folder", {
      subjectId: state.activeSubject.id,
      relPath,
      folderName,
    });
    showToast(
      `Carpeta descargada (${summary.files_downloaded} archivos)`,
      "success"
    );
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(`Error descargando carpeta: ${err}`, "error");
    }
  }
}

// --- Integrated File Previewer ---
async function openPreview(item) {
  if (!state.activeSubject) return;
  revokePreviewBlobs();

  $("preview-filename").textContent = item.name;
  $("preview-meta").textContent = `${(item.extension || "archivo").toUpperCase()} · ${formatSize(item.size)}`;
  $("preview-body").innerHTML = `<div class="empty-state"><p>Cargando vista previa...</p></div>`;
  $("preview-modal").classList.remove("hidden");

  try {
    const payload = await invoke("preview_webdav_file", {
      subjectId: state.activeSubject.id,
      relPath: item.rel_path,
      fileName: item.name,
    });
    state.activePreview = { ...payload, relPath: item.rel_path };
    await renderPreviewContent(payload);
  } catch (err) {
    $("preview-body").innerHTML = `<div class="empty-state">
      <h3>No se pudo cargar la vista previa</h3>
      <p>${err}</p>
    </div>`;
  }
}

async function renderPreviewContent(payload) {
  const body = $("preview-body");
  body.innerHTML = "";
  const ext = (payload.extension || "").toLowerCase();

  if (payload.too_large_for_inline || !payload.base64_data) {
    body.innerHTML = `<div class="empty-state">
      <div class="empty-icon">${svgIcon("archive", 36)}</div>
      <h3>Archivo demasiado grande para vista previa rápida</h3>
      <p>El archivo ya está descargado en caché local. Puedes abrirlo directamente con la aplicación de tu sistema.</p>
    </div>`;
    return;
  }

  const bytes = base64ToUint8Array(payload.base64_data);
  const blob = new Blob([bytes], { type: payload.mime_type || "application/octet-stream" });
  const blobUrl = URL.createObjectURL(blob);
  state.activeBlobUrls.push(blobUrl);

  // 1. PDF
  if (ext === "pdf") {
    const iframe = document.createElement("iframe");
    iframe.className = "preview-iframe";
    iframe.src = blobUrl;
    body.appendChild(iframe);
    return;
  }

  // 2. Images
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) {
    body.innerHTML = `<div class="preview-media-wrap"><img src="${blobUrl}" alt="${payload.file_name}" /></div>`;
    return;
  }

  // 3. Video
  if (["mp4", "webm", "ogg", "mov"].includes(ext)) {
    body.innerHTML = `<div class="preview-media-wrap">
      <video controls autoplay src="${blobUrl}"></video>
    </div>`;
    return;
  }

  // 4. Audio
  if (["mp3", "wav", "m4a", "flac", "aac"].includes(ext)) {
    body.innerHTML = `<div class="preview-media-wrap">
      <div class="empty-icon">${svgIcon("audio", 36)}</div>
      <h3>${payload.file_name}</h3>
      <audio controls autoplay src="${blobUrl}"></audio>
    </div>`;
    return;
  }

  // 5. Plain text / code / CSV
  const textExts = [
    "txt", "md", "csv", "json", "xml", "html", "css", "js", "ts", "py", "rs",
    "c", "cpp", "h", "java", "sql", "sh", "bat", "ps1", "yml", "yaml", "toml", "log",
  ];
  if (textExts.includes(ext) || (payload.mime_type || "").startsWith("text/")) {
    const text = new TextDecoder("utf-8").decode(bytes);
    const pre = document.createElement("pre");
    pre.className = "preview-text";
    pre.textContent = text;
    body.appendChild(pre);
    return;
  }

  // Fallback
  body.innerHTML = `<div class="empty-state">
    <div class="empty-icon">${svgIcon("file", 36)}</div>
    <h3>Formato .${ext || "desconocido"} sin visor integrado</h3>
    <p>Puedes abrir este archivo directamente con la aplicación predeterminada de tu ordenador o descargarlo.</p>
  </div>`;
}

function closePreview() {
  $("preview-modal").classList.add("hidden");
  $("preview-body").innerHTML = "";
  state.activePreview = null;
  revokePreviewBlobs();
}

// --- Catalog ---
function renderCatalogFilters() {
  const degreeSel = $("catalog-degree-filter");
  const prevDeg = degreeSel.value;
  const degrees = [...new Set(state.allSubjects.map((s) => s.degree))].sort();
  degreeSel.innerHTML = `<option value="">Seleccionar grado o máster...</option>`;
  degrees.forEach((d) => {
    const opt = document.createElement("option");
    opt.value = d;
    opt.textContent = d;
    degreeSel.appendChild(opt);
  });
  degreeSel.value = prevDeg;

  const langSel = $("catalog-lang-filter");
  const prevLang = langSel.value;
  langSel.innerHTML = `<option value="">Todos los idiomas</option>`;
  state.languages.forEach((l) => {
    const opt = document.createElement("option");
    opt.value = String(l.code);
    opt.textContent = `${l.name} (${l.code})`;
    langSel.appendChild(opt);
  });
  langSel.value = prevLang;
}

function renderCatalogTable() {
  const tbody = $("catalog-tbody");
  const tableWrap = $("catalog-table-wrap");
  const promptEl = $("catalog-prompt");
  tbody.innerHTML = "";

  const q = ($("catalog-search").value || "").toLowerCase().trim();
  const deg = $("catalog-degree-filter").value;
  const yr = $("catalog-year-filter").value;
  const lg = $("catalog-lang-filter").value;

  const hasFilter = Boolean(q || deg || yr || lg);
  if (!hasFilter) {
    tableWrap.classList.add("hidden");
    promptEl.classList.remove("hidden");
    return;
  }

  promptEl.classList.add("hidden");
  tableWrap.classList.remove("hidden");

  const list = state.allSubjects.filter((s) => {
    if (deg && s.degree !== deg) return false;
    if (yr && String(s.year_level) !== yr) return false;
    if (lg && String(s.language_code) !== lg) return false;
    if (
      q &&
      !s.name.toLowerCase().includes(q) &&
      !s.code.toLowerCase().includes(q) &&
      !s.degree.toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center; padding: 28px;">
      No se encontraron asignaturas con ese código, nombre o filtro.
    </td></tr>`;
    return;
  }

  const MAX_VISIBLE = 250;
  const visible = list.slice(0, MAX_VISIBLE);
  const frag = document.createDocumentFragment();

  for (const s of visible) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><input type="checkbox" class="enroll-check" ${s.is_enrolled ? "checked" : ""} /></td>
      <td><strong>${s.name}</strong></td>
      <td class="muted">${s.degree}</td>
      <td>${s.year_level}º</td>
      <td><code>${s.code}</code></td>
      <td><span class="badge">${s.language_name}</span></td>
    `;

    tr.querySelector(".enroll-check").addEventListener("change", async (e) => {
      try {
        await invoke("set_subject_enrolled", { id: s.id, enrolled: e.target.checked });
        await refreshAllData();
      } catch (err) {
        showToast(`Error actualizando asignatura: ${err}`, "error");
      }
    });

    frag.appendChild(tr);
  }

  if (list.length > MAX_VISIBLE) {
    const infoTr = document.createElement("tr");
    infoTr.innerHTML = `<td colspan="6" class="muted" style="text-align:center; padding: 14px;">
      Mostrando ${MAX_VISIBLE} de ${list.length.toLocaleString("es-ES")} asignaturas. Usa el buscador o los filtros de carrera/curso para acotar los resultados.
    </td>`;
    frag.appendChild(infoTr);
  }

  tbody.appendChild(frag);
}

function syncAutostartDependentControls() {
  const autostartOn = $("set-autostart").checked;
  const subCheck = $("set-autostart-minimized");
  const subRow = $("row-autostart-minimized");
  subCheck.disabled = !autostartOn;
  if (!autostartOn) {
    subCheck.checked = false;
  }
  subRow.classList.toggle("is-disabled", !autostartOn);
}

function updateMailSettingsPreview() {
  const rawUser = ($("set-username").value || "").trim();
  const localPart = rawUser.split("@")[0].trim() || "usuario";
  const domain = $("set-mail-domain").value || "e.unavarra.es";
  const first = ($("set-mail-first-name").value || "").trim();
  const last = ($("set-mail-last-name").value || "").trim();
  const fullName = `${first} ${last}`.trim();
  const email = `${localPart}@${domain}`;
  $("set-mail-preview").textContent = fullName ? `${fullName} <${email}>` : email;
}

// --- Settings ---
function populateSettingsForm() {
  const s = state.settings;
  if (!s) return;
  $("set-username").value = s.username || "";
  $("set-new-password").value = "";
  $("set-download-dir").value = s.download_dir || "";
  $("set-mail-first-name").value = s.mail_first_name || "";
  $("set-mail-last-name").value = s.mail_last_name || "";
  $("set-mail-domain").value = s.mail_domain === "unavarra.es" ? "unavarra.es" : "e.unavarra.es";
  $("set-keep-session").checked = s.keep_session;
  $("set-autostart").checked = s.autostart;
  $("set-autostart-minimized").checked = s.autostart_minimized ?? true;
  $("set-tray").checked = s.minimize_to_tray;
  $("set-notifications").checked = s.notifications;
  $("set-theme").value = s.theme || "system";
  syncAutostartDependentControls();
  updateMailSettingsPreview();
}

// --- Events ---
function bindEvents() {
  // Login
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("login-error");
    errBox.classList.add("hidden");
    const btn = $("login-submit");
    btn.disabled = true;
    btn.textContent = "Iniciando sesión...";

    try {
      await invoke("login", {
        username: $("login-username").value,
        password: $("login-password").value,
        keepSession: true,
        verifyConnection: true,
      });
      $("login-password").value = "";
      await enterApp();
    } catch (err) {
      errBox.textContent = String(err);
      errBox.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Iniciar sesión";
    }
  });

  // Rail navigation
  document.querySelectorAll(".rail-btn[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  $("btn-logout").addEventListener("click", async () => {
    stopMailBackgroundPolling();
    await invoke("logout", { clearSaved: false });
    state.activeSubject = null;
    state.mail.initialized = false;
    state.mail.messages = [];
    state.mail.folders = [];
    state.mail.activeMessage = null;
    updateMailRailBadge(0);
    showLogin();
  });

  $("btn-goto-catalog").addEventListener("click", () => switchView("catalog"));
  $("btn-empty-add").addEventListener("click", () => switchView("catalog"));

  // Sidebar & files filtering + column sorting
  $("sidebar-subject-filter").addEventListener("input", renderEnrolledSidebar);
  $("file-search-input").addEventListener("input", renderFilesTable);
  document.querySelectorAll(".sortable-th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      if (state.fileSort.key === key) {
        state.fileSort.dir = state.fileSort.dir === "asc" ? "desc" : "asc";
      } else {
        state.fileSort.key = key;
        state.fileSort.dir = "asc";
      }
      renderFilesTable();
    });
  });
  $("btn-refresh-dir").addEventListener("click", () => loadDirectory(state.currentRelPath));
  $("btn-download-current-folder").addEventListener("click", () => {
    const folderName = state.currentRelPath
      ? state.currentRelPath.split("/").filter(Boolean).pop()
      : state.activeSubject?.name || "asignatura";
    downloadFolder(state.currentRelPath, folderName);
  });

  // Preview modal actions
  $("btn-preview-close").addEventListener("click", closePreview);
  $("preview-modal").addEventListener("click", (e) => {
    if (e.target === $("preview-modal")) closePreview();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("preview-modal").classList.contains("hidden")) {
        closePreview();
      } else if (!$("mail-compose-modal").classList.contains("hidden")) {
        closeComposeModal();
      }
    }
  });

  $("btn-preview-open-system").addEventListener("click", async () => {
    if (!state.activePreview) return;
    try {
      await invoke("open_local_file", { path: state.activePreview.local_path });
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("btn-preview-download").addEventListener("click", () => {
    if (!state.activePreview) return;
    downloadFile(state.activePreview.relPath, state.activePreview.file_name, true);
  });

  // Catalog filters
  ["catalog-search", "catalog-degree-filter", "catalog-year-filter", "catalog-lang-filter"].forEach(
    (id) => $(id).addEventListener("input", renderCatalogTable)
  );

  // Settings
  $("btn-pick-download-dir").addEventListener("click", async () => {
    const folder = await invoke("pick_download_folder");
    if (folder) $("set-download-dir").value = folder;
  });

  $("set-autostart").addEventListener("change", syncAutostartDependentControls);
  ["set-username", "set-mail-first-name", "set-mail-last-name", "set-mail-domain"].forEach((id) => {
    $(id).addEventListener("input", updateMailSettingsPreview);
    $(id).addEventListener("change", updateMailSettingsPreview);
  });

  $("btn-save-settings").addEventListener("click", async () => {
    try {
      const autostartOn = $("set-autostart").checked;
      const updated = await invoke("save_settings", {
        settings: {
          username: $("set-username").value.trim(),
          academic_year: state.settings?.academic_year || 2026,
          keep_session: $("set-keep-session").checked,
          autostart: autostartOn,
          autostart_minimized: autostartOn && $("set-autostart-minimized").checked,
          minimize_to_tray: $("set-tray").checked,
          notifications: $("set-notifications").checked,
          theme: $("set-theme").value,
          download_dir: $("set-download-dir").value.trim() || null,
          mail_first_name: $("set-mail-first-name").value.trim(),
          mail_last_name: $("set-mail-last-name").value.trim(),
          mail_domain: $("set-mail-domain").value,
        },
        newPassword: $("set-new-password").value || null,
      });
      state.settings = updated;
      applyTheme(updated.theme);
      $("set-new-password").value = "";
      updateMailSettingsPreview();
      invoke("mail_get_account_info")
        .then((info) => {
          state.mail.account = info;
        })
        .catch(() => {});
      showToast("Ajustes guardados correctamente", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("set-theme").addEventListener("change", () => {
    applyTheme($("set-theme").value);
  });

  // Test notification button
  const testNotif = async () => {
    try {
      await invoke("send_test_notification");
      showToast("Notificación enviada", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };
  $("btn-test-notif-settings").addEventListener("click", testNotif);

  $("btn-check-updates").addEventListener("click", async () => {
    try {
      const status = await invoke("check_for_updates");
      renderUpdateStatus(status);
      if (status.state === "ready") {
        showToast(`Actualización v${status.available_version} descargada y lista para el próximo reinicio`, "success");
      } else if (status.state === "up_to_date") {
        showToast("Ya tienes la última versión instalada", "success");
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("btn-apply-update").addEventListener("click", async () => {
    try {
      await invoke("restart_and_apply_update");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("btn-updated-close").addEventListener("click", () => {
    $("app-updated-modal").classList.add("hidden");
  });

  // Mail UI events
  bindMailEvents();
}

// ==========================================
// MAIL CLIENT (IMAP / SMTP)
// ==========================================

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMailShortDate(raw, ts) {
  let d = null;
  if (raw) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  }
  if (!d && ts) {
    d = new Date(ts * 1000);
  }
  if (!d || Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString("es-ES", { day: "2-digit", month: "short" });
  }
  return d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function extractDisplaySender(fromAddr) {
  if (!fromAddr) return "(Desconocido)";
  const match = fromAddr.match(/^(.+?)\s*<[^>]+>$/);
  if (match && match[1].trim()) {
    return match[1].trim().replace(/^["']|["']$/g, "");
  }
  return fromAddr.trim();
}

function extractEmailAddress(addrStr) {
  if (!addrStr) return "";
  const match = addrStr.match(/<([^>]+)>/);
  return (match ? match[1] : addrStr).trim();
}

function getFolderDisplay(folder) {
  const lower = folder.name.toLowerCase();
  const attrs = (folder.attributes || "").toLowerCase();
  if (lower === "inbox") return { icon: svgIcon("inbox", 15), label: "Bandeja de entrada" };
  if (attrs.includes("sent") || lower.includes("sent") || lower.includes("enviado")) {
    return { icon: svgIcon("send", 15), label: "Enviados" };
  }
  if (attrs.includes("drafts") || lower.includes("draft") || lower.includes("borrador")) {
    return { icon: svgIcon("draft", 15), label: "Borradores" };
  }
  if (attrs.includes("junk") || lower.includes("spam") || lower.includes("junk")) {
    return { icon: svgIcon("spam", 15), label: "Spam" };
  }
  if (attrs.includes("trash") || lower.includes("trash") || lower.includes("papelera") || lower.includes("deleted")) {
    return { icon: svgIcon("trash", 15), label: "Papelera" };
  }
  if (attrs.includes("archive") || lower.includes("archiv")) {
    return { icon: svgIcon("archive", 15), label: "Archivo" };
  }
  return { icon: svgIcon("folder", 15), label: folder.name };
}

function updateMailRailBadge(unreadCount) {
  const badge = $("rail-mail-badge");
  if (!badge) return;
  if (unreadCount > 0) {
    badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

function setMailStatus(message, type = "info") {
  const el = $("mail-status");
  if (!message) {
    el.classList.add("hidden");
    return;
  }
  el.className = `status-bar${type === "error" ? " error" : ""}`;
  el.textContent = message;
  el.classList.remove("hidden");
}

function startMailBackgroundPolling() {
  stopMailBackgroundPolling();
  const runCheck = async () => {
    try {
      const res = await invoke("mail_check_new");
      updateMailRailBadge(res.unread_count || 0);
      if (res.new_count > 0 && state.mail.initialized && state.mail.activeFolder === "INBOX") {
        await loadMailMessages("INBOX", false);
      }
    } catch (_) {
      // Silent in background if offline or IMAP temporarily unavailable
    }
  };
  setTimeout(runCheck, 8000);
  state.mail.pollTimer = setInterval(runCheck, 120000);
}

function stopMailBackgroundPolling() {
  if (state.mail.pollTimer) {
    clearInterval(state.mail.pollTimer);
    state.mail.pollTimer = null;
  }
}

function ensureMailProfileConfigured() {
  const first = (state.settings?.mail_first_name || "").trim();
  const last = (state.settings?.mail_last_name || "").trim();
  if (first && last) return Promise.resolve();

  return new Promise((resolve) => {
    const modal = $("mail-onboarding-modal");
    const form = $("mail-onboarding-form");
    const firstInput = $("onboard-first-name");
    const lastInput = $("onboard-last-name");
    const roleRadios = Array.from(form.querySelectorAll('input[name="onboard-role"]'));
    const previewEl = $("onboard-mail-preview");
    const saveBtn = $("btn-onboard-save");

    const getSelectedDomain = () => {
      const checked = roleRadios.find((r) => r.checked);
      return checked ? checked.value : "e.unavarra.es";
    };

    const updateOnboardPreview = () => {
      const rawUser = (state.settings?.username || "").trim();
      const localPart = rawUser.split("@")[0].trim() || "usuario";
      const domain = getSelectedDomain();
      const f = firstInput.value.trim();
      const l = lastInput.value.trim();
      const fullName = `${f} ${l}`.trim();
      const email = `${localPart}@${domain}`;
      previewEl.textContent = fullName ? `${fullName} <${email}>` : email;
    };

    firstInput.value = first;
    lastInput.value = last;
    const initialDomain = state.settings?.mail_domain === "unavarra.es" ? "unavarra.es" : "e.unavarra.es";
    roleRadios.forEach((r) => {
      r.checked = r.value === initialDomain;
    });
    updateOnboardPreview();

    firstInput.addEventListener("input", updateOnboardPreview);
    lastInput.addEventListener("input", updateOnboardPreview);
    roleRadios.forEach((r) => r.addEventListener("change", updateOnboardPreview));

    modal.classList.remove("hidden");
    firstInput.focus();

    const cleanup = () => {
      firstInput.removeEventListener("input", updateOnboardPreview);
      lastInput.removeEventListener("input", updateOnboardPreview);
      roleRadios.forEach((r) => r.removeEventListener("change", updateOnboardPreview));
      form.removeEventListener("submit", onSubmit);
    };

    const onSubmit = async (e) => {
      e.preventDefault();
      const newFirst = firstInput.value.trim();
      const newLast = lastInput.value.trim();
      const newDomain = getSelectedDomain();
      if (!newFirst || !newLast) return;

      saveBtn.disabled = true;
      saveBtn.textContent = "Guardando...";
      try {
        const updated = await invoke("save_settings", {
          settings: {
            ...state.settings,
            mail_first_name: newFirst,
            mail_last_name: newLast,
            mail_domain: newDomain,
          },
          newPassword: null,
        });
        state.settings = updated;
        $("set-mail-first-name").value = updated.mail_first_name || "";
        $("set-mail-last-name").value = updated.mail_last_name || "";
        $("set-mail-domain").value = updated.mail_domain === "unavarra.es" ? "unavarra.es" : "e.unavarra.es";
        updateMailSettingsPreview();
        modal.classList.add("hidden");
        cleanup();
        resolve();
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Guardar y entrar al correo";
      }
    };

    form.addEventListener("submit", onSubmit);
  });
}

async function initMailView() {
  if (state.mail.initialized) return;
  await ensureMailProfileConfigured();
  state.mail.initialized = true;

  try {
    const info = await invoke("mail_get_account_info");
    state.mail.account = info;
  } catch (err) {
    showToast(`No se pudo cargar la cuenta de correo: ${err}`, "error");
  }

  // Load cached folders & INBOX first, then sync with IMAP
  await loadMailFolders(false);
  await loadMailMessages(state.mail.activeFolder, false);

  // Background refresh from IMAP server
  loadMailFolders(true).catch(() => {});
  loadMailMessages(state.mail.activeFolder, true).catch(() => {});
}

async function loadMailFolders(refresh) {
  try {
    const folders = await invoke("mail_list_folders", { refresh });
    state.mail.folders = folders;
    renderMailFolders();
    const inbox = folders.find((f) => f.name.toLowerCase() === "inbox");
    if (inbox) {
      updateMailRailBadge(inbox.unread_count || 0);
    }
  } catch (err) {
    if (refresh) {
      setMailStatus(String(err), "error");
    }
  }
}

function renderMailFolders() {
  const container = $("mail-folder-list");
  container.innerHTML = "";

  if (!state.mail.folders.length) {
    container.innerHTML = `<div class="muted" style="padding: 12px; text-align: center;">Sin carpetas sincronizadas</div>`;
    return;
  }

  for (const folder of state.mail.folders) {
    const { icon, label } = getFolderDisplay(folder);
    const el = document.createElement("div");
    el.className = "mail-folder-item" + (state.mail.activeFolder === folder.name ? " active" : "");
    el.title = folder.name;
    el.innerHTML = `
      <div class="mail-folder-left">
        <span class="mail-folder-icon">${icon}</span>
        <span class="mail-folder-name">${escapeHtml(label)}</span>
      </div>
      ${folder.unread_count > 0 ? `<span class="mail-folder-unread">${folder.unread_count}</span>` : ""}
    `;
    el.addEventListener("click", () => selectMailFolder(folder.name));
    container.appendChild(el);
  }
}

async function selectMailFolder(folderName) {
  state.mail.activeFolder = folderName;
  state.mail.activeMessage = null;
  renderMailFolders();
  const folderObj = state.mail.folders.find((f) => f.name === folderName);
  $("mail-current-folder-title").textContent = folderObj
    ? getFolderDisplay(folderObj).label
    : folderName;

  $("mail-reader-content").classList.add("hidden");
  $("mail-reader-empty").classList.remove("hidden");

  await loadMailMessages(folderName, false);
  await loadMailMessages(folderName, true);
}

async function loadMailMessages(folder, refresh) {
  const syncBtn = $("btn-mail-sync");
  if (refresh) {
    syncBtn.disabled = true;
    setMailStatus("Sincronizando correos con imap.unavarra.es...");
  }

  try {
    const res = await invoke("mail_list_messages", {
      folder,
      limit: 60,
      refresh,
    });
    if (state.mail.activeFolder === folder) {
      state.mail.messages = res.messages || [];
      renderMailMessages();
    }
    const fObj = state.mail.folders.find((f) => f.name === folder);
    if (fObj) {
      fObj.total_count = res.total_count;
      fObj.unread_count = res.unread_count;
      renderMailFolders();
    }
    if (folder.toLowerCase() === "inbox") {
      updateMailRailBadge(res.unread_count || 0);
    }
    if (refresh) setMailStatus("");
  } catch (err) {
    if (refresh) {
      setMailStatus(String(err), "error");
    }
  } finally {
    if (refresh) syncBtn.disabled = false;
  }
}

function renderMailMessages() {
  const container = $("mail-message-list");
  container.innerHTML = "";

  const q = ($("mail-search-input").value || "").toLowerCase().trim();
  const filtered = state.mail.messages.filter((m) => {
    if (state.mail.unreadOnly && m.is_seen) return false;
    if (!q) return true;
    return (
      (m.subject || "").toLowerCase().includes(q) ||
      (m.from_addr || "").toLowerCase().includes(q) ||
      (m.snippet || "").toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">No hay correos que mostrar.</div>`;
    return;
  }

  for (const m of filtered) {
    const isActive =
      state.mail.activeMessage &&
      state.mail.activeMessage.folder === m.folder &&
      state.mail.activeMessage.uid === m.uid;

    const el = document.createElement("div");
    el.className =
      "mail-item" +
      (!m.is_seen ? " unread" : "") +
      (isActive ? " active" : "");

    const sender = extractDisplaySender(m.from_addr);
    const shortDate = formatMailShortDate(m.date_raw, m.date_ts);

    el.innerHTML = `
      <div class="mail-item-top">
        <span class="mail-item-from">${escapeHtml(sender)}</span>
        <span class="mail-item-date">${escapeHtml(shortDate)}</span>
      </div>
      <div class="mail-item-subject-row">
        <span class="mail-item-subject">${escapeHtml(m.subject || "(Sin asunto)")}</span>
        <span class="mail-item-icons">
          ${m.has_attachments ? `<span title="Tiene adjuntos">${svgIcon("paperclip", 13)}</span>` : ""}
          ${m.is_flagged ? `<span class="flagged" title="Destacado">${svgIcon("starFilled", 13)}</span>` : ""}
        </span>
      </div>
      ${m.snippet ? `<div class="mail-item-snippet">${escapeHtml(m.snippet)}</div>` : ""}
    `;
    el.addEventListener("click", () => openMailMessage(m));
    container.appendChild(el);
  }
}

async function openMailMessage(summary) {
  $("mail-reader-empty").classList.add("hidden");
  $("mail-reader-content").classList.remove("hidden");

  $("mail-detail-subject").textContent = summary.subject || "(Sin asunto)";
  $("mail-detail-from").textContent = summary.from_addr || "—";
  $("mail-detail-to").textContent = summary.to_addr || "—";
  if (summary.cc_addr) {
    $("mail-detail-cc").textContent = summary.cc_addr;
    $("mail-detail-cc-row").classList.remove("hidden");
  } else {
    $("mail-detail-cc-row").classList.add("hidden");
  }
  $("mail-detail-date").textContent = formatDate(summary.date_raw);
  $("mail-attachments-bar").classList.add("hidden");
  $("mail-body-container").innerHTML = `<div class="muted" style="padding: 24px;">Cargando mensaje...</div>`;

  state.mail.activeMessage = summary;
  renderMailMessages();

  try {
    const detail = await invoke("mail_get_message", {
      folder: summary.folder,
      uid: summary.uid,
      markSeen: true,
    });
    state.mail.activeMessage = detail;

    // Update local list entry
    const idx = state.mail.messages.findIndex(
      (m) => m.folder === detail.folder && m.uid === detail.uid
    );
    if (idx !== -1) {
      const wasUnread = !state.mail.messages[idx].is_seen;
      state.mail.messages[idx] = {
        ...state.mail.messages[idx],
        is_seen: detail.is_seen,
        is_flagged: detail.is_flagged,
        snippet: detail.snippet || state.mail.messages[idx].snippet,
        has_attachments: detail.has_attachments,
        body_fetched: true,
      };
      if (wasUnread && detail.is_seen) {
        const fObj = state.mail.folders.find((f) => f.name === detail.folder);
        if (fObj && fObj.unread_count > 0) {
          fObj.unread_count -= 1;
          renderMailFolders();
          if (detail.folder.toLowerCase() === "inbox") {
            updateMailRailBadge(fObj.unread_count);
          }
        }
      }
    }

    renderMailMessages();
    renderMailDetail(detail);
  } catch (err) {
    $("mail-body-container").innerHTML = `<div class="status-bar error" style="margin: 16px;">${escapeHtml(String(err))}</div>`;
  }
}

function renderMailDetail(detail) {
  $("mail-detail-subject").textContent = detail.subject || "(Sin asunto)";
  $("mail-detail-from").textContent = detail.from_addr || "—";
  $("mail-detail-to").textContent = detail.to_addr || "—";
  if (detail.cc_addr) {
    $("mail-detail-cc").textContent = detail.cc_addr;
    $("mail-detail-cc-row").classList.remove("hidden");
  } else {
    $("mail-detail-cc-row").classList.add("hidden");
  }
  $("mail-detail-date").textContent = formatDate(detail.date_raw);

  $("btn-mail-toggle-seen").innerHTML = detail.is_seen
    ? `${svgIcon("mail", 14)}<span>No leído</span>`
    : `${svgIcon("mailOpen", 14)}<span>Leído</span>`;
  $("btn-mail-toggle-flag").innerHTML = detail.is_flagged
    ? `<span class="flagged">${svgIcon("starFilled", 14)}</span>`
    : svgIcon("star", 14);

  // Attachments
  const attBar = $("mail-attachments-bar");
  attBar.innerHTML = "";
  if (detail.attachments && detail.attachments.length > 0) {
    attBar.classList.remove("hidden");
    for (const att of detail.attachments) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mail-attachment-chip";
      btn.title = `Descargar ${att.filename}`;
      btn.innerHTML = `${svgIcon("paperclip", 13)}<span>${escapeHtml(att.filename)}</span><span class="muted">(${formatSize(att.size)})</span>`;
      btn.addEventListener("click", async () => {
        try {
          showToast(`Descargando ${att.filename}...`);
          const savedPath = await invoke("mail_download_attachment", {
            folder: detail.folder,
            uid: detail.uid,
            attachmentIndex: att.index,
            saveAs: false,
          });
          showToast(`Guardado en: ${savedPath}`, "success");
        } catch (err) {
          showToast(String(err), "error");
        }
      });
      attBar.appendChild(btn);
    }
  } else {
    attBar.classList.add("hidden");
  }

  // Body (HTML rendered inside sandboxed iframe to block scripts/XSS)
  const bodyContainer = $("mail-body-container");
  bodyContainer.innerHTML = "";
  if (detail.body_html) {
    const iframe = document.createElement("iframe");
    iframe.className = "mail-html-iframe";
    iframe.setAttribute("sandbox", "allow-same-origin");
    iframe.addEventListener("load", () => {
      const doc = iframe.contentDocument;
      if (!doc) return;
      doc.addEventListener("click", (e) => {
        const link = e.target.closest("a[href]");
        if (!link) return;
        const href = link.getAttribute("href")?.trim();
        if (href && (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))) {
          e.preventDefault();
          invoke("open_external_url", { url: href }).catch((err) => showToast(String(err), "error"));
        }
      });
    });
    const wrappedHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<base target="_blank">
<style>
  body {
    font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
    font-size: 14px;
    line-height: 1.55;
    color: #1f2328;
    background: #ffffff;
    margin: 18px 22px;
    word-break: break-word;
  }
  img { max-width: 100%; height: auto; }
  pre { overflow-x: auto; }
  a { color: #c02a22; }
</style>
</head>
<body>${detail.body_html}</body>
</html>`;
    iframe.srcdoc = wrappedHtml;
    bodyContainer.appendChild(iframe);
  } else if (detail.body_text) {
    const pre = document.createElement("div");
    pre.className = "mail-plain-body";
    pre.textContent = detail.body_text;
    bodyContainer.appendChild(pre);
  } else {
    bodyContainer.innerHTML = `<div class="muted" style="padding: 24px;">Este correo no contiene cuerpo de texto.</div>`;
  }
}

function openComposeModal({ title = "Nuevo correo", to = "", cc = "", subject = "", body = "", inReplyTo = null } = {}) {
  $("compose-title").textContent = title;
  $("compose-from-badge").textContent =
    state.mail.account?.sender_display || state.mail.account?.sender_email || "";
  $("compose-to").value = to;
  $("compose-cc").value = cc;
  $("compose-subject").value = subject;
  $("compose-body").value = body;
  state.mail.composeInReplyTo = inReplyTo;
  state.mail.composeAttachments = [];
  renderComposeAttachments();
  $("mail-compose-modal").classList.remove("hidden");
  if (!to) {
    $("compose-to").focus();
  } else {
    $("compose-body").focus();
  }
}

function closeComposeModal() {
  $("mail-compose-modal").classList.add("hidden");
}

function renderComposeAttachments() {
  const list = $("compose-attachments-list");
  list.innerHTML = "";
  state.mail.composeAttachments.forEach((fullPath, idx) => {
    const name = fullPath.split(/[\\/]/).pop() || fullPath;
    const tag = document.createElement("span");
    tag.className = "compose-att-tag";
    tag.innerHTML = `${svgIcon("paperclip", 12)}<span>${escapeHtml(name)}</span><button type="button" title="Quitar">${svgIcon("x", 12)}</button>`;
    tag.querySelector("button").addEventListener("click", () => {
      state.mail.composeAttachments.splice(idx, 1);
      renderComposeAttachments();
    });
    list.appendChild(tag);
  });
}

function bindMailEvents() {
  $("btn-mail-compose").addEventListener("click", () => openComposeModal());
  $("btn-mail-refresh-folders").addEventListener("click", () => loadMailFolders(true));
  $("btn-mail-sync").addEventListener("click", () => loadMailMessages(state.mail.activeFolder, true));
  $("mail-search-input").addEventListener("input", renderMailMessages);

  $("btn-mail-filter-unread").addEventListener("click", () => {
    state.mail.unreadOnly = !state.mail.unreadOnly;
    $("btn-mail-filter-unread").classList.toggle("btn-filter-active", state.mail.unreadOnly);
    renderMailMessages();
  });

  $("btn-mail-reply").addEventListener("click", () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    const replyTo = extractEmailAddress(m.from_addr);
    const subj = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
    const quote = `\n\n--- El ${formatDate(m.date_raw)}, ${m.from_addr} escribió ---\n${m.body_text || ""}`;
    openComposeModal({
      title: "Responder",
      to: replyTo,
      subject: subj,
      body: quote,
      inReplyTo: m.message_id || null,
    });
  });

  $("btn-mail-reply-all").addEventListener("click", () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    const myEmail = (state.mail.account?.sender_email || "").toLowerCase();
    const toList = [extractEmailAddress(m.from_addr)];
    const ccCandidates = `${m.to_addr || ""}, ${m.cc_addr || ""}`
      .split(",")
      .map((s) => extractEmailAddress(s))
      .filter((addr) => addr && addr.toLowerCase() !== myEmail && !toList.includes(addr));
    const subj = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
    const quote = `\n\n--- El ${formatDate(m.date_raw)}, ${m.from_addr} escribió ---\n${m.body_text || ""}`;
    openComposeModal({
      title: "Responder a todos",
      to: toList.join(", "),
      cc: ccCandidates.join(", "),
      subject: subj,
      body: quote,
      inReplyTo: m.message_id || null,
    });
  });

  $("btn-mail-forward").addEventListener("click", () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    const subj = /^fwd:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`;
    const body = `\n\n---------- Mensaje reenviado ----------\nDe: ${m.from_addr}\nFecha: ${formatDate(m.date_raw)}\nAsunto: ${m.subject}\nPara: ${m.to_addr}\n\n${m.body_text || ""}`;
    openComposeModal({
      title: "Reenviar",
      subject: subj,
      body,
    });
  });

  $("btn-mail-toggle-seen").addEventListener("click", async () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    const nextSeen = !m.is_seen;
    try {
      await invoke("mail_set_flags", {
        folder: m.folder,
        uid: m.uid,
        seen: nextSeen,
        flagged: null,
      });
      m.is_seen = nextSeen;
      const item = state.mail.messages.find((x) => x.folder === m.folder && x.uid === m.uid);
      if (item) item.is_seen = nextSeen;
      renderMailDetail(m);
      renderMailMessages();
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("btn-mail-toggle-flag").addEventListener("click", async () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    const nextFlag = !m.is_flagged;
    try {
      await invoke("mail_set_flags", {
        folder: m.folder,
        uid: m.uid,
        seen: null,
        flagged: nextFlag,
      });
      m.is_flagged = nextFlag;
      const item = state.mail.messages.find((x) => x.folder === m.folder && x.uid === m.uid);
      if (item) item.is_flagged = nextFlag;
      renderMailDetail(m);
      renderMailMessages();
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("btn-mail-delete").addEventListener("click", async () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    try {
      await invoke("mail_delete_message", { folder: m.folder, uid: m.uid });
      state.mail.messages = state.mail.messages.filter(
        (x) => !(x.folder === m.folder && x.uid === m.uid)
      );
      state.mail.activeMessage = null;
      $("mail-reader-content").classList.add("hidden");
      $("mail-reader-empty").classList.remove("hidden");
      renderMailMessages();
      showToast("Correo eliminado", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  // Compose modal events
  $("btn-compose-close").addEventListener("click", closeComposeModal);
  $("btn-compose-cancel").addEventListener("click", closeComposeModal);
  $("mail-compose-modal").addEventListener("click", (e) => {
    if (e.target === $("mail-compose-modal")) closeComposeModal();
  });

  $("btn-compose-attach").addEventListener("click", async () => {
    try {
      const files = await invoke("mail_pick_attachments");
      if (files && files.length) {
        state.mail.composeAttachments.push(...files);
        renderComposeAttachments();
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("mail-compose-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const sendBtn = $("btn-compose-send");
    sendBtn.disabled = true;
    sendBtn.textContent = "Enviando...";
    try {
      await invoke("mail_send_message", {
        to: $("compose-to").value.trim(),
        cc: $("compose-cc").value.trim(),
        subject: $("compose-subject").value.trim(),
        body: $("compose-body").value,
        inReplyTo: state.mail.composeInReplyTo,
        attachmentPaths: state.mail.composeAttachments,
      });
      closeComposeModal();
      showToast("Correo enviado correctamente", "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = "Enviar correo";
    }
  });
}

window.addEventListener("DOMContentLoaded", init);
