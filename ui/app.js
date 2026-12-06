const { invoke } = window.__TAURI__.core;

const state = {
  settings: null,
  languages: [],
  allSubjects: [],
  enrolledSubjects: [],
  activeSubject: null,
  currentRelPath: "",
  currentItems: [],
  activePreview: null,
  activeBlobUrls: [],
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

function getFileIcon(item) {
  if (item.is_dir) return "📁";
  const ext = (item.extension || "").toLowerCase();
  if (ext === "pdf") return "📕";
  if (["doc", "docx", "odt"].includes(ext)) return "📘";
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return "📗";
  if (["ppt", "pptx", "odp"].includes(ext)) return "📙";
  if (["mp4", "webm", "mov", "mkv", "avi"].includes(ext)) return "🎬";
  if (["mp3", "wav", "ogg", "m4a", "flac"].includes(ext)) return "🎵";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) return "🖼️";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "🗜️";
  return "📄";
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

function resolveEffectiveTheme(theme) {
  if (theme === "light" || theme === "dark") return theme;
  return systemColorScheme.matches ? "dark" : "light";
}

function applyTheme(theme) {
  state.currentTheme = theme || "system";
  const effective = resolveEffectiveTheme(state.currentTheme);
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

// --- Initialization ---
async function init() {
  bindEvents();
  try {
    const session = await invoke("get_session_state");
    state.settings = session.settings;
    applyTheme(session.settings?.theme || "system");
    if (session.settings) {
      $("login-username").value = session.settings.username || "";
      $("login-year").value = session.settings.academic_year || 2026;
      $("login-keep-session").checked = session.settings.keep_session;
    }

    if (session.logged_in) {
      await enterApp();
    } else {
      showLogin();
    }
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
}

async function refreshAllData() {
  const [session, langs, allSubs, dbPath] = await Promise.all([
    invoke("get_session_state"),
    invoke("list_languages"),
    invoke("list_subjects", { onlyEnrolled: false }),
    invoke("get_database_path"),
  ]);

  state.settings = session.settings;
  state.languages = langs;
  state.allSubjects = allSubs;
  state.enrolledSubjects = allSubs.filter((s) => s.is_enrolled);

  if (state.settings) {
    applyTheme(state.settings.theme);
    populateSettingsForm();
  }
  $("db-path-label").textContent = dbPath;

  renderLanguages();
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
      No tienes asignaturas activas.<br/>Pulsa <strong>+</strong> o ve al <strong>Catálogo</strong> para añadirlas.
    </div>`;
    return;
  }

  for (const sub of items) {
    const el = document.createElement("div");
    el.className = "subject-item" + (state.activeSubject?.id === sub.id ? " active" : "");
    el.innerHTML = `
      <div class="subject-item-title" title="${sub.name}">${sub.name}</div>
      <div class="subject-item-meta">
        <span class="badge">${sub.code}</span>
        <span>${sub.year_level}º</span>
        <span>· ${sub.language_name}</span>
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
  status.textContent = "Conectando con WebDAV...";
  status.classList.remove("hidden");

  try {
    const url = await invoke("get_subject_webdav_url", {
      subjectId: state.activeSubject.id,
      relPath,
    });
    $("active-webdav-url").textContent = url;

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

function renderFilesTable() {
  const tbody = $("files-tbody");
  tbody.innerHTML = "";
  const q = ($("file-search-input").value || "").toLowerCase().trim();

  const filtered = state.currentItems.filter((it) => it.name.toLowerCase().includes(q));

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
    nameWrap.innerHTML = `<span class="file-icon">${getFileIcon(item)}</span><span>${item.name}</span>`;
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
      <div class="empty-icon">📦</div>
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
      <div class="empty-icon">🎵</div>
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
    <div class="empty-icon">📄</div>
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

  // Also update modal language select
  const subLangSel = $("sub-lang");
  subLangSel.innerHTML = "";
  state.languages.forEach((l) => {
    const opt = document.createElement("option");
    opt.value = String(l.code);
    opt.textContent = `${l.name} (${l.code})`;
    subLangSel.appendChild(opt);
  });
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
    tbody.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center; padding: 28px;">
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
      <td><span class="badge">${s.language_name} (${s.language_code})</span></td>
      <td style="text-align: right;"><button class="btn btn-danger btn-sm del-sub-btn">Eliminar</button></td>
    `;

    tr.querySelector(".enroll-check").addEventListener("change", async (e) => {
      try {
        await invoke("set_subject_enrolled", { id: s.id, enrolled: e.target.checked });
        await refreshAllData();
      } catch (err) {
        showToast(`Error actualizando asignatura: ${err}`, "error");
      }
    });

    tr.querySelector(".del-sub-btn").addEventListener("click", async () => {
      try {
        await invoke("delete_subject", { id: s.id });
        if (state.activeSubject?.id === s.id) {
          state.activeSubject = null;
          $("files-workspace").classList.add("hidden");
          $("files-empty-state").classList.remove("hidden");
        }
        await refreshAllData();
        showToast("Asignatura eliminada");
      } catch (err) {
        showToast(`Error eliminando: ${err}`, "error");
      }
    });

    frag.appendChild(tr);
  }

  if (list.length > MAX_VISIBLE) {
    const infoTr = document.createElement("tr");
    infoTr.innerHTML = `<td colspan="7" class="muted" style="text-align:center; padding: 14px;">
      Mostrando ${MAX_VISIBLE} de ${list.length.toLocaleString("es-ES")} asignaturas. Usa el buscador o los filtros de carrera/curso para acotar los resultados.
    </td>`;
    frag.appendChild(infoTr);
  }

  tbody.appendChild(frag);
}

// --- Settings & Languages ---
function populateSettingsForm() {
  const s = state.settings;
  if (!s) return;
  $("set-username").value = s.username || "";
  $("set-new-password").value = "";
  $("set-year").value = s.academic_year || 2026;
  $("set-download-dir").value = s.download_dir || "";
  $("set-keep-session").checked = s.keep_session;
  $("set-autostart").checked = s.autostart;
  $("set-tray").checked = s.minimize_to_tray;
  $("set-notifications").checked = s.notifications;
  $("set-theme").value = s.theme || "system";
}

function renderLanguages() {
  const host = $("languages-list");
  host.innerHTML = "";
  for (const lang of state.languages) {
    const chip = document.createElement("div");
    chip.className = "lang-chip";
    chip.innerHTML = `<strong>${lang.code}</strong> <span>${lang.name}</span> <button title="Eliminar">✕</button>`;
    chip.querySelector("button").addEventListener("click", async () => {
      try {
        await invoke("delete_language", { code: lang.code });
        await refreshAllData();
        showToast("Idioma eliminado");
      } catch (err) {
        showToast(String(err), "error");
      }
    });
    host.appendChild(chip);
  }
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
        academicYear: parseInt($("login-year").value, 10),
        keepSession: $("login-keep-session").checked,
        verifyConnection: $("login-verify").checked,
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
    await invoke("logout", { clearSaved: false });
    state.activeSubject = null;
    showLogin();
  });

  $("btn-goto-catalog").addEventListener("click", () => switchView("catalog"));
  $("btn-empty-add").addEventListener("click", () => switchView("catalog"));

  // Sidebar & files filtering
  $("sidebar-subject-filter").addEventListener("input", renderEnrolledSidebar);
  $("file-search-input").addEventListener("input", renderFilesTable);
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
    if (e.key === "Escape" && !$("preview-modal").classList.contains("hidden")) {
      closePreview();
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

  // Add subject modal
  $("btn-open-add-subject").addEventListener("click", () =>
    $("subject-modal").classList.remove("hidden")
  );
  $("btn-close-subject-modal").addEventListener("click", () =>
    $("subject-modal").classList.add("hidden")
  );
  $("btn-cancel-subject-modal").addEventListener("click", () =>
    $("subject-modal").classList.add("hidden")
  );

  $("add-subject-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const customYrRaw = $("sub-custom-year").value.trim();
    try {
      await invoke("add_subject", {
        subject: {
          name: $("sub-name").value,
          degree: $("sub-degree").value,
          year_level: parseInt($("sub-year-level").value, 10),
          code: $("sub-code").value,
          language_code: parseInt($("sub-lang").value, 10),
          is_enrolled: $("sub-enrolled").checked,
          custom_year: customYrRaw ? parseInt(customYrRaw, 10) : null,
        },
      });
      $("add-subject-form").reset();
      $("sub-enrolled").checked = true;
      $("subject-modal").classList.add("hidden");
      await refreshAllData();
      showToast("Asignatura guardada", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  // Import JSON modal
  $("btn-open-import-modal").addEventListener("click", () =>
    $("import-modal").classList.remove("hidden")
  );
  $("btn-close-import-modal").addEventListener("click", () =>
    $("import-modal").classList.add("hidden")
  );
  $("btn-cancel-import-modal").addEventListener("click", () =>
    $("import-modal").classList.add("hidden")
  );

  $("btn-run-import").addEventListener("click", async () => {
    try {
      const count = await invoke("import_subjects_json", {
        jsonPayload: $("import-json-input").value,
      });
      $("import-modal").classList.add("hidden");
      $("import-json-input").value = "";
      await refreshAllData();
      showToast(`${count} asignaturas importadas correctamente`, "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  // Settings
  $("btn-pick-download-dir").addEventListener("click", async () => {
    const folder = await invoke("pick_download_folder");
    if (folder) $("set-download-dir").value = folder;
  });

  $("btn-save-settings").addEventListener("click", async () => {
    try {
      const updated = await invoke("save_settings", {
        settings: {
          username: $("set-username").value.trim(),
          academic_year: parseInt($("set-year").value, 10),
          keep_session: $("set-keep-session").checked,
          autostart: $("set-autostart").checked,
          minimize_to_tray: $("set-tray").checked,
          notifications: $("set-notifications").checked,
          theme: $("set-theme").value,
          download_dir: $("set-download-dir").value.trim() || null,
        },
        newPassword: $("set-new-password").value || null,
      });
      state.settings = updated;
      applyTheme(updated.theme);
      $("set-new-password").value = "";
      showToast("Ajustes guardados correctamente", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  $("btn-add-lang").addEventListener("click", async () => {
    const code = parseInt($("lang-code-input").value, 10);
    const name = $("lang-name-input").value.trim();
    if (Number.isNaN(code) || !name) {
      showToast("Indica un código numérico y un nombre", "error");
      return;
    }
    try {
      await invoke("upsert_language", { code, name });
      $("lang-code-input").value = "";
      $("lang-name-input").value = "";
      await refreshAllData();
      showToast("Idioma guardado", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  // Test notification buttons
  const testNotif = async () => {
    try {
      await invoke("send_test_notification");
      showToast("Notificación enviada", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };
  $("btn-test-notif-mail").addEventListener("click", testNotif);
  $("btn-test-notif-settings").addEventListener("click", testNotif);
}

window.addEventListener("DOMContentLoaded", init);
