const { invoke } = window.__TAURI__.core;
const { t, getLocale, translateCatalogLang } = window.I18N;

const state = {
  settings: null,
  lastUpdateStatus: null,
  updateBannerDismissedVersion: null,
  languages: [],
  allSubjects: [],
  enrolledSubjects: [],
  activeSubject: null,
  activeView: "files",
  currentRelPath: "",
  currentItems: [],
  fileSort: { key: "name", dir: "asc" },
  selectedFiles: new Set(),
  lastSelectedFilePath: null,
  misitio: {
    loaded: false,
    relPath: "",
    items: [],
    sort: { key: "name", dir: "asc" },
    selectedPaths: new Set(),
    lastSelectedPath: null,
  },
  activePreview: null,
  activeBlobUrls: [],
  lastOpenedBySubject: {},
  pdfPositions: {},
  imageZoomCleanup: null,
  pdfViewerCleanup: null,
  navHistory: {
    entries: [],
    index: -1,
    restoring: false,
    seq: 0,
  },
  mail: {
    initialized: false,
    account: null,
    folders: [],
    activeFolder: "INBOX",
    messages: [],
    totalCount: 0,
    hasMore: false,
    loadingMore: false,
    renderChunkSize: 250,
    renderLimit: 250,
    fullSyncing: false,
    fullSyncDone: false,
    syncListenerBound: false,
    selectedUids: new Set(),
    lastSelectedUid: null,
    activeMessage: null,
    unreadOnly: false,
    composeAttachments: [],
    composeInReplyTo: null,
    pollTimer: null,
  },
  announcements: {
    initialized: false,
    items: [],
    activeId: null,
    siteFilter: "",
    hideGeneral: false,
    search: "",
    pollTimer: null,
    subjectSiteLabels: {},
  },
  assignments: {
    initialized: false,
    items: [],
    activeId: null,
    activeItem: null,
    siteFilter: "",
    statusFilter: "all",
    search: "",
    pollTimer: null,
    subjectSiteLabels: {},
  },
  internalMail: {
    subject: null,
    siteId: "",
    folders: [],
    activeFolderUuid: "",
    messages: [],
    activeMessageId: null,
    search: "",
  },
  citas: {
    subject: null,
    url: "",
    loadedUrl: "",
  },
  schedule: {
    mode: "week", // "day" | "week"
    selectedDate: null, // "YYYY-MM-DD"
    weekStart: "",
    events: [],
    hiddenRules: [],
    syncing: false,
    syncedWeeks: new Set(),
    pendingHideEvent: null,
    pickerOpen: false,
    pickerYear: null,
    pickerMonth: null, // 0..11
  },
};

// --- Helpers ---
function $(id) {
  return document.getElementById(id);
}

const modalCloseTimers = new WeakMap();

function isModalVisible(modal) {
  return !!modal && !modal.classList.contains("hidden") && !modal.classList.contains("closing");
}

function openModalAnimated(modal) {
  if (!modal) return;
  const pending = modalCloseTimers.get(modal);
  if (pending) {
    clearTimeout(pending.timer);
    modalCloseTimers.delete(modal);
  }
  modal.classList.remove("closing", "hidden");
  if (typeof hideEmbeddedAssignmentPortal === "function") {
    hideEmbeddedAssignmentPortal();
  }
}

function closeModalAnimated(modal, onClosed) {
  if (!modal) {
    if (onClosed) onClosed();
    return;
  }
  const pending = modalCloseTimers.get(modal);
  if (pending) {
    clearTimeout(pending.timer);
    modalCloseTimers.delete(modal);
  }
  if (modal.classList.contains("hidden")) {
    modal.classList.remove("closing");
    if (onClosed) onClosed();
    return;
  }
  const prefersReduced =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReduced) {
    modal.classList.remove("closing");
    modal.classList.add("hidden");
    if (onClosed) onClosed();
    if (typeof syncEmbeddedAssignmentBounds === "function") syncEmbeddedAssignmentBounds();
    return;
  }
  modal.classList.add("closing");
  const timer = setTimeout(() => {
    modalCloseTimers.delete(modal);
    modal.classList.add("hidden");
    modal.classList.remove("closing");
    if (onClosed) onClosed();
    if (typeof syncEmbeddedAssignmentBounds === "function") syncEmbeddedAssignmentBounds();
  }, 170);
  modalCloseTimers.set(modal, { timer, onClosed });
}

function syncOverlayStackHost(forceBody = false) {
  const stack = document.querySelector(".bottom-right-stack");
  if (!stack) return;
  const targetHost = forceBody ? document.body : document.fullscreenElement || document.body;
  if (stack.parentElement !== targetHost) {
    targetHost.appendChild(stack);
  }
}

document.addEventListener("fullscreenchange", () => syncOverlayStackHost());

function showToast(message, type = "info") {
  syncOverlayStackHost();
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("toast-container").appendChild(el);
  setTimeout(() => {
    el.classList.add("toast-leaving");
    setTimeout(() => el.remove(), 220);
  }, 3600);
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
  return d.toLocaleDateString(getLocale(), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function syncLoginLangButtons(lang) {
  document.querySelectorAll("#login-lang-picker .lang-seg-btn").forEach((btn) => {
    const active = btn.dataset.lang === lang;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function applyLanguage(lang, { syncBackend = false } = {}) {
  const normalized = window.I18N.setLang(lang);
  syncLoginLangButtons(normalized);
  const sel = $("set-language");
  if (sel) sel.value = normalized;

  if (syncBackend) {
    invoke("set_app_language", { lang: normalized }).catch(() => {});
  }

  // Re-render dynamic UI pieces that depend on current language
  if (state.allSubjects.length > 0 || state.languages.length > 0) {
    renderEnrolledSidebar();
    renderCatalogFilters();
    renderCatalogTable();
  }
  if (state.activeSubject) {
    $("active-subject-badge").textContent = `${state.activeSubject.code}`;
    renderBreadcrumbs();
    renderFilesTable();
  }
  if (state.misitio.loaded) {
    renderMisitioBreadcrumbs();
    renderMisitioTable();
  }
  if (state.mail.initialized) {
    renderMailFolders();
    const folderObj = state.mail.folders.find((f) => f.name === state.mail.activeFolder);
    $("mail-current-folder-title").textContent = folderObj
      ? getFolderDisplay(folderObj).label
      : state.mail.activeFolder;
    renderMailMessages();
    if (state.mail.activeMessage) {
      renderMailDetail(state.mail.activeMessage);
    }
    renderComposeAttachments();
  }
  if (state.lastUpdateStatus) {
    renderUpdateStatus(state.lastUpdateStatus);
  }
  if ($("set-mail-preview")) {
    updateMailSettingsPreview();
  }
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
  eye: `<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>`,
  externalLink: `<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>`,
  download: `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>`,
  copy: `<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`,
  folderPlus: `<path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>`,
  folderMove: `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><path d="M12 11v6"/><path d="m15 14-3 3-3-3"/>`,
  edit: `<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>`,
  refresh: `<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>`,
  reply: `<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>`,
  replyAll: `<polyline points="7 17 2 12 7 7"/><polyline points="12 17 7 12 12 7"/><path d="M22 18v-2a4 4 0 0 0-4-4H7"/>`,
  forward: `<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>`,
  checkSquare: `<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>`,
  zoomIn: `<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>`,
  zoomOut: `<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/>`,
  rotateCcw: `<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>`,
  rotateCw: `<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>`,
  chevronLeft: `<polyline points="15 18 9 12 15 6"/>`,
  chevronRight: `<polyline points="9 18 15 12 9 6"/>`,
  chevronUp: `<polyline points="18 15 12 9 6 15"/>`,
  chevronDown: `<polyline points="6 9 12 15 18 9"/>`,
  fitWidth: `<path d="M3 5v14"/><path d="M21 5v14"/><path d="m10 9-3 3 3 3"/><path d="m14 9 3 3-3 3"/><path d="M7 12h10"/>`,
  fitHeight: `<path d="M5 3h14"/><path d="M5 21h14"/><path d="m9 10 3-3 3 3"/><path d="m9 14 3 3 3-3"/><path d="M12 7v10"/>`,
  maximize: `<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>`,
  minimize: `<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>`,
  bookmark: `<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>`,
  bookmarkFilled: `<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" fill="currentColor"/>`,
  highlighter: `<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>`,
  stickyNote: `<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/>`,
  listUl: `<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r="1" fill="currentColor" stroke="none"/>`,
  listOl: `<line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>`,
  check: `<polyline points="20 6 9 17 4 12"/>`,
  minus: `<line x1="5" y1="12" x2="19" y2="12"/>`,
  undo: `<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>`,
  redo: `<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/>`,
  listTree: `<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>`,
  camera: `<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>`,
  clock: `<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>`,
  search: `<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>`,
  printer: `<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>`,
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

// ==========================================
// CUSTOM CONTEXT MENU & PROMPT MODAL
// ==========================================

function hideContextMenu() {
  const menu = $("custom-context-menu");
  if (!menu) return;
  menu.classList.add("hidden");
  menu.innerHTML = "";
}

function buildContextMenuNodes(container, items) {
  for (const item of items) {
    if (!item) continue;
    if (item.type === "separator") {
      const sep = document.createElement("div");
      sep.className = "context-menu-sep";
      container.appendChild(sep);
      continue;
    }
    if (item.type === "header") {
      const hdr = document.createElement("div");
      hdr.className = "context-menu-header";
      hdr.textContent = item.label || "";
      container.appendChild(hdr);
      continue;
    }

    if (item.submenu && item.submenu.length > 0) {
      const wrap = document.createElement("div");
      wrap.className = "context-menu-subwrap";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "context-menu-item";
      if (item.disabled) btn.disabled = true;
      btn.innerHTML = `
        <span class="context-menu-item-icon">${item.icon ? svgIcon(item.icon, 15) : ""}</span>
        <span class="context-menu-item-label">${escapeHtml(item.label)}</span>
        <span class="context-menu-item-arrow">▸</span>
      `;

      const sub = document.createElement("div");
      sub.className = "context-submenu";
      buildContextMenuNodes(sub, item.submenu);

      wrap.addEventListener("mouseenter", () => {
        const rect = wrap.getBoundingClientRect();
        sub.classList.remove("flip-left", "flip-up");
        if (rect.right + 230 > window.innerWidth) {
          sub.classList.add("flip-left");
        }
        if (rect.top + 280 > window.innerHeight) {
          sub.classList.add("flip-up");
        }
      });

      wrap.append(btn, sub);
      container.appendChild(wrap);
      continue;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "context-menu-item" + (item.danger ? " danger" : "");
    if (item.disabled) btn.disabled = true;
    btn.innerHTML = `
      <span class="context-menu-item-icon">${item.icon ? svgIcon(item.icon, 15) : ""}</span>
      <span class="context-menu-item-label">${escapeHtml(item.label)}</span>
    `;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideContextMenu();
      if (typeof item.action === "function") {
        item.action();
      }
    });
    container.appendChild(btn);
  }
}

function showContextMenu(x, y, items, headerText = null) {
  const menu = $("custom-context-menu");
  if (!menu) return;
  const fullItems = headerText
    ? [{ type: "header", label: headerText }, { type: "separator" }, ...items]
    : items;

  menu.innerHTML = "";
  buildContextMenuNodes(menu, fullItems);
  menu.classList.remove("hidden");

  // Position and clamp to viewport
  menu.style.left = "0px";
  menu.style.top = "0px";
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  let left = x;
  let top = y;
  if (left + rect.width > window.innerWidth - pad) {
    left = Math.max(pad, window.innerWidth - rect.width - pad);
  }
  if (top + rect.height > window.innerHeight - pad) {
    top = Math.max(pad, window.innerHeight - rect.height - pad);
  }
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function openCustomContextMenu(event, items, headerText = null) {
  event.preventDefault();
  event.stopPropagation();
  showContextMenu(event.clientX, event.clientY, items, headerText);
}

function copyTextToClipboard(text, toastMsg = null) {
  if (!text) return;
  const msg = toastMsg || t("common.copiedClipboard");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(msg, "success"))
      .catch(() => showToast(t("common.clipboardCopyError"), "error"));
  }
}

function openPromptModal({
  title = t("common.action"),
  message = "",
  label = t("common.name"),
  placeholder = "",
  defaultValue = "",
  confirmText = t("common.accept"),
  danger = false,
  inputMode = true,
} = {}) {
  return new Promise((resolve) => {
    const modal = $("app-prompt-modal");
    const form = $("app-prompt-form");
    const titleEl = $("prompt-modal-title");
    const msgEl = $("prompt-modal-message");
    const inputWrap = $("prompt-modal-input-wrap");
    const labelEl = $("prompt-modal-label");
    const inputEl = $("prompt-modal-input");
    const confirmBtn = $("btn-prompt-confirm");
    const cancelBtn = $("btn-prompt-cancel");
    const closeBtn = $("btn-prompt-close");

    titleEl.textContent = title;
    confirmBtn.textContent = confirmText;
    confirmBtn.className = danger ? "btn btn-primary" : "btn btn-primary";
    if (danger) {
      confirmBtn.style.background = "var(--danger)";
    } else {
      confirmBtn.style.background = "";
    }

    if (message) {
      msgEl.textContent = message;
      msgEl.classList.remove("hidden");
    } else {
      msgEl.classList.add("hidden");
    }

    if (inputMode) {
      inputWrap.classList.remove("hidden");
      labelEl.textContent = label;
      inputEl.placeholder = placeholder;
      inputEl.value = defaultValue;
      inputEl.required = true;
    } else {
      inputWrap.classList.add("hidden");
      inputEl.required = false;
    }

    openModalAnimated(modal);
    if (inputMode) {
      setTimeout(() => {
        inputEl.focus();
        inputEl.select();
      }, 20);
    } else {
      setTimeout(() => confirmBtn.focus(), 20);
    }

    const cleanup = (result) => {
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      closeBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey, true);
      closeModalAnimated(modal, () => {
        confirmBtn.style.background = "";
      });
      resolve(result);
    };

    const onSubmit = (e) => {
      e.preventDefault();
      if (inputMode) {
        const val = inputEl.value.trim();
        if (!val) return;
        cleanup(val);
      } else {
        cleanup(true);
      }
    };
    const onCancel = () => cleanup(inputMode ? null : false);
    const onBackdrop = (e) => {
      if (e.target === modal) onCancel();
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };

    form.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancel);
    closeBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey, true);
  });
}

// --- Auto-Updater UI ---
function renderUpdateStatus(status) {
  if (!status) return;
  state.lastUpdateStatus = status;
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
      statusEl.textContent = t("settings.updatesChecking");
      checkBtn.disabled = true;
      break;
    case "downloading":
      statusEl.textContent = t("settings.updatesDownloading", { version: status.available_version });
      checkBtn.disabled = true;
      break;
    case "ready":
      statusEl.textContent = t("settings.updatesReady", { version: status.available_version });
      applyBtn.classList.remove("hidden");
      break;
    case "up_to_date":
      statusEl.textContent = t("settings.updatesUpToDate", { version: status.current_version });
      break;
    case "error":
      statusEl.textContent = status.error || t("settings.updatesError");
      break;
    default:
      statusEl.textContent = t("settings.updatesDefault");
      break;
  }

  const topBanner = $("update-top-banner");
  const topBannerText = $("update-top-banner-text");
  if (topBanner && topBannerText) {
    if (
      status.state === "ready" &&
      status.available_version &&
      state.updateBannerDismissedVersion !== status.available_version
    ) {
      topBannerText.textContent = t("updateBanner.readyText", { version: status.available_version });
      topBanner.classList.remove("hidden");
    } else {
      topBanner.classList.add("hidden");
    }
  }
}

function formatMarkdownInline(text) {
  let out = escapeHtml(text);
  // Protect inline code spans first
  const codeSpans = [];
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  // Links [label](https://...)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" data-external-url="${url}">${label}</a>`;
  });
  // Bold (**text** or __text__)
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  // Italic (*text* or _text_)
  out = out.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/(^|[^_])_([^_]+)_(?!_)/g, "$1<em>$2</em>");
  // Strikethrough (~~text~~)
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // Restore code spans
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || "");
  return out;
}

function renderSimpleMarkdown(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const html = [];
  let inUl = false;
  let inOl = false;
  let paraLines = [];

  const flushPara = () => {
    if (paraLines.length > 0) {
      html.push(`<p>${paraLines.map(formatMarkdownInline).join("<br/>")}</p>`);
      paraLines = [];
    }
  };
  const closeLists = () => {
    if (inUl) {
      html.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      html.push("</ol>");
      inOl = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      closeLists();
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flushPara();
      closeLists();
      html.push("<hr/>");
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      closeLists();
      const level = headingMatch[1].length;
      html.push(`<h${level}>${formatMarkdownInline(headingMatch[2])}</h${level}>`);
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushPara();
      closeLists();
      html.push(`<blockquote>${formatMarkdownInline(quoteMatch[1])}</blockquote>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (inOl) {
        html.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        html.push("<ul>");
        inUl = true;
      }
      html.push(`<li>${formatMarkdownInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (inUl) {
        html.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        html.push("<ol>");
        inOl = true;
      }
      html.push(`<li>${formatMarkdownInline(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    paraLines.push(line);
  }

  flushPara();
  closeLists();
  return html.join("");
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
    notesText.innerHTML = renderSimpleMarkdown(cleanNotes);
    notesText.querySelectorAll("a[data-external-url]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const url = a.getAttribute("data-external-url");
        if (url) {
          invoke("open_external_url", { url }).catch(() => {});
        }
      });
    });
    notesWrap.classList.remove("hidden");
  } else {
    notesText.innerHTML = "";
    notesWrap.classList.add("hidden");
  }

  openModalAnimated(modal);
}

async function handleNotificationAction(payload) {
  if (!payload || !payload.kind) return;
  if (payload.kind === "open_mail_inbox") {
    switchView("mail");
    if (state.mail.initialized) {
      if (state.mail.activeFolder !== "INBOX") {
        await selectMailFolder("INBOX");
      } else {
        await loadMailMessages("INBOX", false);
      }
    } else {
      state.mail.pendingNotificationTarget = { folder: "INBOX", uid: null };
    }
  } else if (payload.kind === "open_mail_message") {
    const folder = payload.folder || "INBOX";
    const uid = Number(payload.uid);
    switchView("mail");
    if (!state.mail.initialized) {
      state.mail.pendingNotificationTarget = { folder, uid };
      return;
    }
    await openMailFromNotification(folder, uid);
  } else if (payload.kind === "open_announcements") {
    state.announcements.siteFilter = "";
    switchView("announcements");
    await loadAnnouncements(true);
  } else if (payload.kind === "open_announcement") {
    state.announcements.siteFilter = "";
    switchView("announcements");
    await loadAnnouncements(true);
    if (payload.id) {
      const found = state.announcements.items.find((a) => a.id === payload.id);
      if (found) {
        openAnnouncementDetail(found);
      }
    }
  } else if (payload.kind === "open_assignments") {
    state.assignments.siteFilter = "";
    switchView("assignments");
    await loadAssignments(true);
  } else if (payload.kind === "open_assignment") {
    state.assignments.siteFilter = "";
    switchView("assignments");
    await loadAssignments(true);
    if (payload.id) {
      const found = state.assignments.items.find((a) => a.id === payload.id);
      if (found) {
        openAssignmentDetail(found);
      }
    }
  } else if (payload.kind === "open_internal_mail") {
    const sub =
      state.enrolledSubjects.find((s) => s.id === payload.subject_id) ||
      state.allSubjects.find((s) => s.id === payload.subject_id);
    if (sub) {
      await openInternalMailForSubject(sub);
      if (payload.folder_uuid && payload.folder_uuid !== state.internalMail.activeFolderUuid) {
        await selectInternalMailFolder(payload.folder_uuid);
      }
      if (payload.message_id) {
        const target = state.internalMail.messages.find(
          (m) => m.message_id === payload.message_id
        );
        if (target) {
          await openInternalMailDetail(target);
        }
      }
    }
  }
}

async function openMailFromNotification(folder, uid) {
  if (state.mail.activeFolder !== folder) {
    await selectMailFolder(folder);
  } else {
    await loadMailMessages(folder, false);
  }
  if (!Number.isFinite(uid) || uid <= 0) return;
  let summary = state.mail.messages.find((m) => Number(m.uid) === uid);
  if (!summary) {
    await loadMailMessages(folder, true);
    summary = state.mail.messages.find((m) => Number(m.uid) === uid);
  }
  await openMailMessage(summary || { folder, uid, subject: "", from_addr: "", to_addr: "" });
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
      await window.__TAURI__.event.listen("notification-action", (event) => {
        handleNotificationAction(event.payload).catch(() => {});
      });
      await window.__TAURI__.event.listen("download-progress", (event) => {
        handleDownloadProgressEvent(event.payload);
      });
      await window.__TAURI__.event.listen("assignment-open-attachment", (event) => {
        const p = event.payload || {};
        if (p.url) {
          openSakaiAttachmentPreview(p.url, p.name || "").catch(() => {});
        }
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

function detectMailDomain(username) {
  const local = String(username || "").trim().split("@")[0].trim();
  return /^[^.\s]+\.\d{6}$/.test(local) ? "e.unavarra.es" : "unavarra.es";
}

function showPasswordExpiredModal() {
  const modal = $("password-expired-modal");
  if (!modal) return;
  $("reauth-username").value = state.settings?.username || "";
  $("reauth-password").value = "";
  $("reauth-error").classList.add("hidden");
  $("reauth-error").textContent = "";
  openModalAnimated(modal);
  setTimeout(() => $("reauth-password")?.focus(), 30);
}

async function checkStartupWebDavAuth() {
  try {
    const res = await invoke("verify_stored_credentials");
    if (res && res.status === "invalid_credentials") {
      showPasswordExpiredModal();
    }
  } catch (_) {
    // Ignore transient errors
  }
}

const RAIL_ORDER_STORAGE_KEY = "recursos_upna_rail_order";
const DEFAULT_RAIL_ORDER = ["misitio", "files", "announcements", "assignments", "mail", "catalog"];

function applySavedRailOrder() {
  const nav = $("rail-nav");
  if (!nav) return;
  let order = DEFAULT_RAIL_ORDER;
  try {
    const raw = window.localStorage?.getItem(RAIL_ORDER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        order = parsed;
      }
    }
  } catch (_) {}

  const buttons = new Map();
  nav.querySelectorAll(".rail-btn[data-view]").forEach((btn) => {
    buttons.set(btn.dataset.view, btn);
  });
  const ordered = [];
  for (const key of order) {
    if (buttons.has(key)) {
      ordered.push(buttons.get(key));
      buttons.delete(key);
    }
  }
  for (const remaining of buttons.values()) {
    ordered.push(remaining);
  }
  ordered.forEach((btn) => nav.appendChild(btn));
}

function saveCurrentRailOrder() {
  const nav = $("rail-nav");
  if (!nav) return;
  const order = Array.from(nav.querySelectorAll(".rail-btn[data-view]")).map((b) => b.dataset.view);
  try {
    window.localStorage?.setItem(RAIL_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch (_) {}
}

function initRailDragAndDrop() {
  const nav = $("rail-nav");
  if (!nav) return;

  const DRAG_THRESHOLD = 6;
  let activeDrag = null;
  let suppressClick = false;

  // Prevent accidental view switch right after a drag-drop
  nav.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        e.preventDefault();
        e.stopImmediatePropagation();
        suppressClick = false;
      }
    },
    true
  );

  const getButtons = () => Array.from(nav.querySelectorAll(".rail-btn[data-view]"));

  const animateSiblingFlip = (siblings, firstRects) => {
    siblings.forEach((el) => {
      const first = firstRects.get(el);
      if (!first) return;
      const last = el.getBoundingClientRect();
      const deltaY = first.top - last.top;
      if (Math.abs(deltaY) < 0.5) return;
      el.style.transition = "none";
      el.style.transform = `translateY(${deltaY}px)`;
      void el.offsetHeight;
      el.style.transition = "transform 0.2s cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.transform = "";
      const cleanup = () => {
        el.style.transition = "";
      };
      el.addEventListener("transitionend", cleanup, { once: true });
      setTimeout(cleanup, 240);
    });
  };

  const finishDrag = (cancelled = false) => {
    if (!activeDrag) return;
    const { btn, dragging, initialOrder } = activeDrag;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    activeDrag = null;

    if (!dragging) return;

    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 120);

    if (cancelled && initialOrder) {
      initialOrder.forEach((b) => nav.appendChild(b));
    }

    nav.classList.remove("rail-dragging");
    btn.style.transition = "transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.18s ease";
    btn.style.transform = "translateY(0) scale(1)";

    const finalize = () => {
      btn.classList.remove("dragging");
      btn.style.transition = "";
      btn.style.transform = "";
    };
    btn.addEventListener("transitionend", finalize, { once: true });
    setTimeout(finalize, 200);

    if (!cancelled) {
      saveCurrentRailOrder();
    }
  };

  const onPointerMove = (e) => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    const dy = e.clientY - activeDrag.startY;

    if (!activeDrag.dragging) {
      if (Math.abs(dy) < DRAG_THRESHOLD) return;
      activeDrag.dragging = true;
      activeDrag.btn.classList.add("dragging");
      nav.classList.add("rail-dragging");
    }

    e.preventDefault();
    const { btn } = activeDrag;

    const navRect = nav.getBoundingClientRect();
    const minOffset = navRect.top - activeDrag.originTop - 8;
    const maxOffset = navRect.bottom - (activeDrag.originTop + activeDrag.btnHeight) + 8;
    const clampedDy = Math.max(minOffset, Math.min(maxOffset, dy));
    btn.style.transform = `translateY(${clampedDy}px) scale(1.04)`;

    const btnCenterY = activeDrag.originTop + activeDrag.btnHeight / 2 + clampedDy;
    const siblings = getButtons().filter((b) => b !== btn);

    for (const sib of siblings) {
      const sibRect = sib.getBoundingClientRect();
      const sibMid = sibRect.top + sibRect.height / 2;
      const buttons = getButtons();
      const btnIdx = buttons.indexOf(btn);
      const sibIdx = buttons.indexOf(sib);

      if (btnIdx < sibIdx && btnCenterY > sibMid) {
        const firstRects = new Map(siblings.map((el) => [el, el.getBoundingClientRect()]));
        const prevTop = btn.offsetTop;
        nav.insertBefore(btn, sib.nextSibling);
        const shift = btn.offsetTop - prevTop;
        activeDrag.startY += shift;
        activeDrag.originTop += shift;
        const newDy = e.clientY - activeDrag.startY;
        btn.style.transform = `translateY(${newDy}px) scale(1.04)`;
        animateSiblingFlip(siblings, firstRects);
        break;
      } else if (btnIdx > sibIdx && btnCenterY < sibMid) {
        const firstRects = new Map(siblings.map((el) => [el, el.getBoundingClientRect()]));
        const prevTop = btn.offsetTop;
        nav.insertBefore(btn, sib);
        const shift = btn.offsetTop - prevTop;
        activeDrag.startY += shift;
        activeDrag.originTop += shift;
        const newDy = e.clientY - activeDrag.startY;
        btn.style.transform = `translateY(${newDy}px) scale(1.04)`;
        animateSiblingFlip(siblings, firstRects);
        break;
      }
    }
  };

  const onPointerUp = (e) => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    finishDrag(false);
  };

  const onPointerCancel = (e) => {
    if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
    finishDrag(true);
  };

  getButtons().forEach((btn) => {
    btn.removeAttribute("draggable");
    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const rect = btn.getBoundingClientRect();
      activeDrag = {
        btn,
        pointerId: e.pointerId,
        startY: e.clientY,
        originTop: rect.top,
        btnHeight: rect.height,
        dragging: false,
        initialOrder: getButtons(),
      };
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
    });
  });
}

// --- Initialization ---
async function init() {
  applyLanguage(window.I18N.getLang(), { syncBackend: false });
  applySavedRailOrder();
  bindEvents();
  initRailDragAndDrop();
  try {
    const session = await invoke("get_session_state");
    state.settings = session.settings;
    if (session.settings?.ui_language) {
      applyLanguage(session.settings.ui_language, { syncBackend: false });
    }
    await applyTheme(session.settings?.theme || "system", session.system_theme);
    if (session.settings) {
      $("login-username").value = session.settings.username || "";
    }

    if (session.logged_in) {
      await enterApp({ verifyAuth: true });
    } else {
      showLogin();
    }
    initUpdaterUi();
  } catch (err) {
    showLogin();
    showToast(t("common.initError", { err }), "error");
  }
}

function showLogin() {
  $("app-shell").classList.add("hidden");
  $("login-screen").classList.remove("hidden");
  const langPicker = $("login-lang-picker");
  if (langPicker) {
    // Show language selector on first login (when no user_config exists yet)
    langPicker.classList.toggle("hidden", Boolean(state.settings));
  }
}

async function syncSubjectsFromMiAulario(showFeedback = false) {
  try {
    const synced = await invoke("sync_subjects");
    if (Array.isArray(synced)) {
      state.allSubjects = synced;
      state.enrolledSubjects = synced.filter((s) => s.is_enrolled && !s.is_hidden);
      if (state.activeSubject) {
        const updated = state.enrolledSubjects.find(
          (s) =>
            (s.site_id && s.site_id === state.activeSubject.site_id) ||
            s.id === state.activeSubject.id
        );
        if (updated) state.activeSubject = updated;
      }
      renderEnrolledSidebar();
      if (showFeedback) {
        showToast(t("files.subjectsSynced", { count: state.enrolledSubjects.length }), "success");
      }
    }
  } catch (err) {
    if (showFeedback) {
      showToast(String(err), "error");
    }
  }
}

async function enterApp({ verifyAuth = false } = {}) {
  $("login-screen").classList.add("hidden");
  $("app-shell").classList.remove("hidden");
  await refreshAllData();
  const startView = ["files", "misitio", "announcements", "assignments", "mail"].includes(state.settings?.default_view)
    ? state.settings.default_view
    : "files";
  switchView(startView, { recordHistory: false });
  initNavHistory();
  initMailSyncListener();
  syncSubjectsFromMiAulario(false);
  startInitialMailFullSync();
  startMailBackgroundPolling();
  startAnnouncementsBackgroundPolling();
  startAssignmentsBackgroundPolling();
  if (verifyAuth) {
    checkStartupWebDavAuth();
  }
}

async function refreshAllData() {
  const [session, langs, allSubs, docState] = await Promise.all([
    invoke("get_session_state"),
    invoke("list_languages"),
    invoke("list_subjects", { onlyEnrolled: false }),
    invoke("get_document_state").catch(() => null),
  ]);

  if (docState && typeof docState === "object") {
    hydrateDocumentStateFromDb(docState);
  }

  state.settings = session.settings;
  state.languages = langs;
  state.allSubjects = allSubs;
  state.enrolledSubjects = allSubs.filter((s) => s.is_enrolled && !s.is_hidden);

  if (state.settings) {
    if (state.settings.ui_language && state.settings.ui_language !== window.I18N.getLang()) {
      applyLanguage(state.settings.ui_language, { syncBackend: false });
    }
    await applyTheme(state.settings.theme, session.system_theme);
    populateSettingsForm();
  }

  renderEnrolledSidebar();
  renderCatalogFilters();
  renderCatalogTable();
}

// --- Navigation History (Mouse Back / Forward & Shortcuts) ---
const MAX_NAV_HISTORY = 100;

function getCurrentNavSnapshot() {
  const view = state.activeView || "files";
  if (view === "files") {
    return {
      view: "files",
      subjectId: state.activeSubject ? state.activeSubject.id : null,
      relPath: state.activeSubject ? (state.currentRelPath || "") : "",
      mailFolder: null,
      mailUid: null,
    };
  }
  if (view === "misitio") {
    return {
      view: "misitio",
      subjectId: null,
      relPath: state.misitio.relPath || "",
      mailFolder: null,
      mailUid: null,
    };
  }
  if (view === "mail") {
    return {
      view: "mail",
      subjectId: null,
      relPath: "",
      mailFolder: state.mail.activeFolder || "INBOX",
      mailUid: state.mail.activeMessage ? state.mail.activeMessage.uid : null,
    };
  }
  return {
    view,
    subjectId: null,
    relPath: "",
    mailFolder: null,
    mailUid: null,
  };
}

function isSameNavEntry(a, b) {
  if (!a || !b) return false;
  return (
    a.view === b.view &&
    a.subjectId === b.subjectId &&
    a.relPath === b.relPath &&
    a.mailFolder === b.mailFolder &&
    a.mailUid === b.mailUid
  );
}

function resetNavHistory() {
  state.navHistory.entries = [];
  state.navHistory.index = -1;
  state.navHistory.restoring = false;
  state.navHistory.seq += 1;
}

function initNavHistory() {
  state.navHistory.entries = [getCurrentNavSnapshot()];
  state.navHistory.index = 0;
  state.navHistory.restoring = false;
}

function recordNavHistory(snapshot = getCurrentNavSnapshot()) {
  if (state.navHistory.restoring) return;
  if ($("app-shell").classList.contains("hidden")) return;

  const nav = state.navHistory;
  if (nav.entries.length === 0 || nav.index < 0) {
    nav.entries = [snapshot];
    nav.index = 0;
    return;
  }

  if (isSameNavEntry(nav.entries[nav.index], snapshot)) return;

  if (nav.index < nav.entries.length - 1) {
    nav.entries = nav.entries.slice(0, nav.index + 1);
  }
  nav.entries.push(snapshot);
  if (nav.entries.length > MAX_NAV_HISTORY) {
    nav.entries.shift();
  }
  nav.index = nav.entries.length - 1;
}

function isAnyBlockingModalOpen() {
  return (
    isModalVisible($("app-prompt-modal")) ||
    isModalVisible($("preview-modal")) ||
    isModalVisible($("mail-compose-modal")) ||
    isModalVisible($("app-updated-modal")) ||
    isModalVisible($("mail-onboarding-modal")) ||
    isModalVisible($("password-expired-modal"))
  );
}

function handleModalOnBack() {
  if (!$("custom-context-menu").classList.contains("hidden")) {
    hideContextMenu();
    return true;
  }
  if (isModalVisible($("password-expired-modal"))) {
    return true;
  }
  if (isModalVisible($("subjects-edit-modal"))) {
    closeSubjectsEditModal();
    return true;
  }
  if (isModalVisible($("app-prompt-modal"))) {
    $("btn-prompt-cancel")?.click();
    return true;
  }
  if (isModalVisible($("preview-modal"))) {
    closePreview();
    return true;
  }
  if (isModalVisible($("mail-compose-modal"))) {
    closeComposeModal();
    return true;
  }
  if (isModalVisible($("app-updated-modal"))) {
    closeModalAnimated($("app-updated-modal"));
    return true;
  }
  if (isModalVisible($("mail-onboarding-modal"))) {
    return true;
  }
  return false;
}

async function restoreNavEntry(entry) {
  if (!entry) return;
  switchView(entry.view, { recordHistory: false });

  if (entry.view === "files") {
    if (entry.subjectId == null) {
      state.activeSubject = null;
      state.currentRelPath = "";
      state.currentItems = [];
      renderEnrolledSidebar();
      $("files-workspace").classList.add("hidden");
      $("files-empty-state").classList.remove("hidden");
      return;
    }

    const sub =
      state.enrolledSubjects.find((s) => s.id === entry.subjectId) ||
      state.allSubjects.find((s) => s.id === entry.subjectId);
    if (!sub) {
      state.activeSubject = null;
      state.currentRelPath = "";
      state.currentItems = [];
      renderEnrolledSidebar();
      $("files-workspace").classList.add("hidden");
      $("files-empty-state").classList.remove("hidden");
      return;
    }

    const targetPath = entry.relPath || "";
    if (state.activeSubject?.id !== sub.id) {
      await selectSubject(sub, { recordHistory: false, initialRelPath: targetPath });
    } else if ((state.currentRelPath || "") !== targetPath) {
      await loadDirectory(targetPath, { recordHistory: false });
    }
    return;
  }

  if (entry.view === "misitio") {
    await loadMisitioDirectory(entry.relPath || "", { recordHistory: false });
    return;
  }

  if (entry.view === "mail") {
    await initMailView();
    const targetFolder = entry.mailFolder || "INBOX";
    if (state.mail.activeFolder !== targetFolder) {
      await selectMailFolder(targetFolder, { recordHistory: false });
    }

    if (entry.mailUid != null) {
      const sameActive =
        state.mail.activeMessage &&
        state.mail.activeMessage.uid === entry.mailUid &&
        state.mail.activeMessage.folder === targetFolder;
      if (!sameActive) {
        const msg = state.mail.messages.find(
          (m) => m.uid === entry.mailUid && m.folder === targetFolder
        );
        if (msg) {
          await openMailMessage(msg, { recordHistory: false });
        } else {
          state.mail.activeMessage = null;
          $("mail-reader-content").classList.add("hidden");
          $("mail-reader-empty").classList.remove("hidden");
          renderMailMessages();
        }
      }
    } else if (state.mail.activeMessage) {
      state.mail.activeMessage = null;
      $("mail-reader-content").classList.add("hidden");
      $("mail-reader-empty").classList.remove("hidden");
      renderMailMessages();
    }
  }
}

async function navigateHistory(delta) {
  if ($("app-shell").classList.contains("hidden")) return;
  if (delta < 0 && handleModalOnBack()) return;
  if (delta > 0 && isAnyBlockingModalOpen()) return;
  hideContextMenu();

  const nav = state.navHistory;
  const nextIdx = nav.index + delta;
  if (nextIdx < 0 || nextIdx >= nav.entries.length) return;

  nav.index = nextIdx;
  const mySeq = ++nav.seq;
  nav.restoring = true;
  try {
    await restoreNavEntry(nav.entries[nextIdx]);
  } finally {
    if (nav.seq === mySeq) {
      nav.restoring = false;
    }
  }
}

function attachMouseNavListeners(target) {
  if (!target) return;
  target.addEventListener(
    "mousedown",
    (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  target.addEventListener(
    "auxclick",
    (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  target.addEventListener(
    "mouseup",
    (e) => {
      if (e.button === 3) {
        e.preventDefault();
        e.stopPropagation();
        navigateHistory(-1);
      } else if (e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
        navigateHistory(1);
      }
    },
    true
  );
}

// --- View Switching ---
function switchView(viewName, { recordHistory = true } = {}) {
  state.activeView = viewName;
  document.querySelectorAll(".rail-btn[data-view]").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === viewName);
  });
  document.querySelectorAll(".view-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `view-${viewName}`);
  });
  if (recordHistory) {
    recordNavHistory();
  }
  if (viewName === "schedule") {
    initScheduleView();
  }
  if (viewName === "misitio") {
    if (!state.misitio.loaded) {
      loadMisitioDirectory(state.misitio.relPath || "", { recordHistory: false });
    }
  }
  if (viewName === "mail") {
    initMailView();
  }
  if (viewName === "announcements") {
    initAnnouncementsView();
  }
  if (viewName === "assignments") {
    initAssignmentsView();
    if (typeof syncEmbeddedAssignmentBounds === "function") {
      requestAnimationFrame(() => syncEmbeddedAssignmentBounds());
    }
  } else if (viewName === "citas") {
    if (typeof syncEmbeddedAssignmentBounds === "function") {
      requestAnimationFrame(() => syncEmbeddedAssignmentBounds());
    }
  } else if (typeof hideEmbeddedAssignmentPortal === "function") {
    hideEmbeddedAssignmentPortal();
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
      ${t("files.noEnrolledHtml")}
    </div>`;
    return;
  }

  for (const sub of items) {
    const el = document.createElement("div");
    el.className = "subject-item" + (state.activeSubject?.id === sub.id ? " active" : "");
    el.innerHTML = `
      <div class="subject-item-title" title="${escapeHtml(sub.name)}">${escapeHtml(sub.name)}</div>
      <div class="subject-item-meta">
        <span>${escapeHtml(sub.code)}</span>
      </div>
    `;
    el.addEventListener("click", () => selectSubject(sub));
    list.appendChild(el);
  }
}

const subjectCitasCache = new Map();
let activeSubjectCitasUrl = null;

async function refreshActiveSubjectCitas(sub) {
  const btn = $("btn-subject-citas");
  if (!btn || !sub) return;
  activeSubjectCitasUrl = null;
  btn.classList.add("hidden");

  const key = sub.site_id || String(sub.id);
  if (subjectCitasCache.has(key)) {
    const cached = subjectCitasCache.get(key);
    if (state.activeSubject?.id === sub.id && cached) {
      activeSubjectCitasUrl = cached;
      btn.classList.remove("hidden");
    }
    return;
  }

  try {
    const url = await invoke("get_subject_citas_url", { subjectId: sub.id });
    subjectCitasCache.set(key, url || null);
    if (state.activeSubject?.id === sub.id && url) {
      activeSubjectCitasUrl = url;
      btn.classList.remove("hidden");
    }
  } catch (_) {}
}

async function selectSubject(sub, { recordHistory = true, initialRelPath = "" } = {}) {
  state.activeSubject = sub;
  state.currentRelPath = initialRelPath;
  renderEnrolledSidebar();

  $("files-empty-state").classList.add("hidden");
  $("files-workspace").classList.remove("hidden");
  $("active-subject-name").textContent = sub.name;
  $("active-subject-badge").textContent = `${sub.code}`;
  refreshActiveSubjectCitas(sub);
  refreshActiveSubjectInternalMail(sub);

  if (recordHistory) {
    recordNavHistory();
  }
  await loadDirectory(initialRelPath, { recordHistory: false });
}

const SUBJECT_LAST_OPENED_STORAGE_KEY = "recursos_upna_last_opened_v1";
const SUBJECT_PDF_PAGES_STORAGE_KEY = "recursos_upna_pdf_pages_v1";
const SUBJECT_PDF_PAGES_MAX_ENTRIES = 1000;
let pdfPageCountFetchToken = 0;

function getStableSubjectKey(subjectOrId) {
  if (!subjectOrId) return "";
  let subj = null;
  if (typeof subjectOrId === "object") {
    subj = subjectOrId;
  } else {
    if (state.activeSubject && state.activeSubject.id === subjectOrId) {
      subj = state.activeSubject;
    } else {
      subj =
        state.allSubjects.find((s) => s.id === subjectOrId) ||
        state.enrolledSubjects.find((s) => s.id === subjectOrId) ||
        null;
    }
  }
  if (subj) {
    const siteId = (subj.site_id || "").trim();
    if (siteId) return siteId;
    if (subj.code) return `${subj.degree || ""}:${subj.code}:${subj.language_code ?? 0}`;
    if (subj.id != null) return String(subj.id);
  }
  return String(subjectOrId);
}

function hydrateDocumentStateFromDb(docState) {
  const nextLastOpened = {};
  if (docState?.last_opened && typeof docState.last_opened === "object") {
    for (const [key, entry] of Object.entries(docState.last_opened)) {
      if (entry && entry.rel_path) {
        nextLastOpened[key] = {
          relPath: entry.rel_path,
          name: entry.file_name || "",
          openedAt: entry.opened_at_ms || 0,
        };
      }
    }
  }
  state.lastOpenedBySubject = nextLastOpened;

  const nextPositions = {};
  if (docState?.pdf_positions && typeof docState.pdf_positions === "object") {
    for (const [key, entry] of Object.entries(docState.pdf_positions)) {
      if (entry && Number.isInteger(entry.page) && entry.page >= 1) {
        const rawPct = entry.progress_pct;
        const progressPct =
          typeof rawPct === "number" && Number.isFinite(rawPct) && rawPct >= 0
            ? Math.max(0, Math.min(100, Math.round(rawPct)))
            : null;
        nextPositions[key] = {
          page: entry.page,
          totalPages: entry.total_pages || 0,
          progressPct,
          updatedAt: entry.updated_at_ms || 0,
        };
      }
    }
  }
  state.pdfPositions = nextPositions;
}

function readLastOpenedMap() {
  try {
    const raw = localStorage.getItem(SUBJECT_LAST_OPENED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function getLastOpenedFile(subjectId) {
  if (!subjectId) return null;
  const stableKey = getStableSubjectKey(subjectId);
  if (stableKey && state.lastOpenedBySubject[stableKey]) {
    return state.lastOpenedBySubject[stableKey];
  }
  const map = readLastOpenedMap();
  return (stableKey && map[stableKey]) || map[String(subjectId)] || null;
}

function recordLastOpenedFile(subjectId, item) {
  if (!subjectId || !item || item.is_dir || !item.rel_path) return;
  const stableKey = getStableSubjectKey(subjectId);
  if (!stableKey) return;
  const openedAt = Date.now();
  const entry = {
    relPath: item.rel_path,
    name: item.name || "",
    openedAt,
  };
  state.lastOpenedBySubject[stableKey] = entry;
  try {
    const map = readLastOpenedMap();
    map[stableKey] = entry;
    localStorage.setItem(SUBJECT_LAST_OPENED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
  invoke("set_subject_last_opened", {
    subjectKey: stableKey,
    relPath: entry.relPath,
    fileName: entry.name,
    openedAtMs: openedAt,
  }).catch(() => {});
  if (state.activeSubject && getStableSubjectKey(state.activeSubject) === stableKey) {
    renderFilesTable();
  }
}

function readPdfPagesCacheMap() {
  try {
    const raw = localStorage.getItem(SUBJECT_PDF_PAGES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function buildPdfPageCacheKey(subjectId, relPath, size, lastModified) {
  const stableKey = getStableSubjectKey(subjectId);
  return `subj:${stableKey}:${relPath}:${size || 0}:${lastModified || ""}`;
}

function getCachedSubjectPdfPageCount(subjectId, relPath, size, lastModified) {
  if (!subjectId || !relPath) return null;
  const map = readPdfPagesCacheMap();
  const entry = map[buildPdfPageCacheKey(subjectId, relPath, size, lastModified)];
  const count = typeof entry === "number" ? entry : entry?.pages;
  return Number.isInteger(count) && count > 0 ? count : null;
}

function formatPdfPagesShort(count) {
  return t(count === 1 ? "files.pagesShortOne" : "files.pagesShortMany", { count });
}

function updatePdfPageBadgeInDom(relPath, count) {
  if (!relPath || !Number.isInteger(count) || count <= 0) return;
  const cells = document.querySelectorAll("#files-tbody .file-pages-cell");
  for (const cell of cells) {
    if (cell.dataset.pdfPagesPath === relPath) {
      cell.textContent = String(count);
    }
  }
}

function cacheSubjectPdfPageCount(subjectId, relPath, size, lastModified, count) {
  if (!subjectId || !relPath || !Number.isInteger(count) || count <= 0) return;
  try {
    const map = readPdfPagesCacheMap();
    const key = buildPdfPageCacheKey(subjectId, relPath, size, lastModified);
    map[key] = { pages: count, updatedAt: Date.now() };
    const keys = Object.keys(map);
    if (keys.length > SUBJECT_PDF_PAGES_MAX_ENTRIES) {
      keys
        .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
        .slice(0, keys.length - SUBJECT_PDF_PAGES_MAX_ENTRIES)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(SUBJECT_PDF_PAGES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
  if (state.activeSubject?.id === subjectId) {
    updatePdfPageBadgeInDom(relPath, count);
  }
}

function prefetchSubjectPdfPageCounts(subjectId, items) {
  const token = ++pdfPageCountFetchToken;
  if (!subjectId || !Array.isArray(items) || items.length === 0) return;

  const pending = items.filter((item) => {
    if (item.is_dir) return false;
    if ((item.extension || "").toLowerCase() !== "pdf") return false;
    return (
      getCachedSubjectPdfPageCount(subjectId, item.rel_path, item.size, item.last_modified) == null
    );
  });
  if (pending.length === 0) return;

  let cursor = 0;
  const concurrency = Math.min(3, pending.length);
  const runWorker = async () => {
    while (cursor < pending.length) {
      if (token !== pdfPageCountFetchToken || state.activeSubject?.id !== subjectId) return;
      const item = pending[cursor++];
      try {
        const count = await invoke("get_webdav_pdf_page_count", {
          subjectId,
          relPath: item.rel_path,
          fileName: item.name,
          fileSize: item.size,
        });
        if (token !== pdfPageCountFetchToken || state.activeSubject?.id !== subjectId) return;
        if (Number.isInteger(count) && count > 0) {
          cacheSubjectPdfPageCount(subjectId, item.rel_path, item.size, item.last_modified, count);
        }
      } catch {
        // Ignore individual PDF page count failures silently
      }
    }
  };

  for (let i = 0; i < concurrency; i++) {
    runWorker();
  }
}

async function loadDirectory(relPath, { recordHistory = true } = {}) {
  if (!state.activeSubject) return;
  const subjectId = state.activeSubject.id;
  state.currentRelPath = relPath;
  if (recordHistory) {
    recordNavHistory();
  }
  renderBreadcrumbs();

  setDelayedStatus("files-status", t("files.loadingFiles"));

  try {
    const items = await invoke("list_webdav_dir", {
      subjectId,
      relPath,
    });
    state.currentItems = items;
    state.selectedFiles.clear();
    state.lastSelectedFilePath = null;
    setDelayedStatus("files-status", "");
    renderFilesTable();
    prefetchSubjectPdfPageCounts(subjectId, items);
  } catch (err) {
    state.currentItems = [];
    state.selectedFiles.clear();
    state.lastSelectedFilePath = null;
    renderFilesTable();
    setDelayedStatus("files-status", String(err), { type: "error" });
  }
}

function renderBreadcrumbs() {
  const container = $("breadcrumbs");
  container.innerHTML = "";

  const rootBtn = document.createElement("button");
  rootBtn.className = "crumb-btn";
  rootBtn.textContent = t("files.rootCrumb");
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
    cmp = a.name.localeCompare(b.name, getLocale(), { sensitivity: "base", numeric: true });
  } else if (key === "progress") {
    const subj = state.activeSubject || null;
    const isPdfA = !a.is_dir && (a.extension || "").toLowerCase() === "pdf";
    const isPdfB = !b.is_dir && (b.extension || "").toLowerCase() === "pdf";
    const pa = isPdfA && subj ? getSubjectPdfProgress(subj, a) : -1;
    const pb = isPdfB && subj ? getSubjectPdfProgress(subj, b) : -1;
    cmp = pa - pb;
  } else if (key === "type") {
    const ta = a.is_dir ? "" : (a.extension || "").toLowerCase();
    const tb = b.is_dir ? "" : (b.extension || "").toLowerCase();
    cmp = ta.localeCompare(tb, getLocale(), { sensitivity: "base" });
  } else if (key === "size") {
    cmp = (a.size || 0) - (b.size || 0);
  } else if (key === "pages") {
    const sid = state.activeSubject?.id || null;
    const pa =
      sid && !a.is_dir && (a.extension || "").toLowerCase() === "pdf"
        ? getCachedSubjectPdfPageCount(sid, a.rel_path, a.size, a.last_modified) || 0
        : 0;
    const pb =
      sid && !b.is_dir && (b.extension || "").toLowerCase() === "pdf"
        ? getCachedSubjectPdfPageCount(sid, b.rel_path, b.size, b.last_modified) || 0
        : 0;
    cmp = pa - pb;
  } else if (key === "date") {
    const da = Date.parse(a.last_modified || "") || 0;
    const db = Date.parse(b.last_modified || "") || 0;
    cmp = da - db;
  }

  if (cmp === 0) {
    cmp = a.name.localeCompare(b.name, getLocale(), { sensitivity: "base", numeric: true });
  }
  return cmp * mult;
}

function selectPathRange(selectedSet, anchorPath, targetPath, visibleItems) {
  const anchor = anchorPath ?? targetPath;
  const anchorIdx = visibleItems.findIndex((x) => x.rel_path === anchor);
  const targetIdx = visibleItems.findIndex((x) => x.rel_path === targetPath);
  if (anchorIdx === -1 || targetIdx === -1) {
    selectedSet.add(targetPath);
    return;
  }
  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  for (let i = start; i <= end; i++) {
    selectedSet.add(visibleItems[i].rel_path);
  }
}

function getVisibleFiles() {
  const q = ($("file-search-input")?.value || "").toLowerCase().trim();
  return state.currentItems
    .filter((it) => it.name.toLowerCase().includes(q))
    .sort((a, b) => compareItems(a, b, state.fileSort.key, state.fileSort.dir));
}

function updateFilesSelectionUI(visible = null) {
  const selectAllEl = $("files-select-all");
  const bulkBar = $("files-bulk-bar");
  const bulkCount = $("files-bulk-count");
  if (!selectAllEl || !bulkBar || !bulkCount) return;

  const list = visible || getVisibleFiles();
  const visibleSelected = list.filter((it) => state.selectedFiles.has(it.rel_path)).length;
  const totalSelected = state.selectedFiles.size;

  if (list.length === 0) {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = false;
  } else if (visibleSelected === list.length) {
    selectAllEl.checked = true;
    selectAllEl.indeterminate = false;
  } else if (visibleSelected > 0) {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = true;
  } else {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = false;
  }

  if (totalSelected > 0) {
    bulkCount.textContent =
      totalSelected === 1
        ? t("mail.selectedCountOne", { count: totalSelected })
        : t("mail.selectedCountMany", { count: totalSelected });
    bulkBar.classList.remove("hidden");
  } else {
    bulkBar.classList.add("hidden");
  }
}

function selectAllVisibleFiles() {
  const list = getVisibleFiles();
  for (const it of list) state.selectedFiles.add(it.rel_path);
  if (list.length > 0) state.lastSelectedFilePath = list[list.length - 1].rel_path;
  renderFilesTable();
}

function clearFilesSelection() {
  state.selectedFiles.clear();
  state.lastSelectedFilePath = null;
  renderFilesTable();
}

async function downloadSelectedFiles() {
  if (!state.activeSubject || state.selectedFiles.size === 0) return;
  const selected = state.currentItems.filter((it) => state.selectedFiles.has(it.rel_path));
  if (selected.length === 0) return;
  try {
    await invoke("download_webdav_batch", {
      subjectId: state.activeSubject.id,
      items: selected.map((it) => ({
        rel_path: it.rel_path,
        name: it.name,
        is_dir: it.is_dir,
      })),
      askLocation: shouldAskDownloadLocation(),
    });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastDownloadError", { err }), "error");
    }
  }
}

function renderFilesTable() {
  updateFileSortHeaders();
  const tbody = $("files-tbody");
  tbody.innerHTML = "";
  const filtered = getVisibleFiles();
  updateFilesSelectionUI(filtered);

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="muted" style="text-align:center; padding: 28px;">
      ${escapeHtml(t("files.emptyFolder"))}
    </td></tr>`;
    return;
  }

  const activeSubjectId = state.activeSubject?.id || null;
  const lastOpened = activeSubjectId ? getLastOpenedFile(activeSubjectId) : null;

  for (const item of filtered) {
    const tr = document.createElement("tr");
    const isSelected = state.selectedFiles.has(item.rel_path);
    if (isSelected) tr.classList.add("row-selected");

    const selTd = document.createElement("td");
    selTd.className = "file-select-td";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = isSelected;
    chk.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        selectPathRange(state.selectedFiles, state.lastSelectedFilePath, item.rel_path, filtered);
      } else {
        if (chk.checked) state.selectedFiles.add(item.rel_path);
        else state.selectedFiles.delete(item.rel_path);
      }
      state.lastSelectedFilePath = item.rel_path;
      renderFilesTable();
    });
    selTd.appendChild(chk);

    tr.addEventListener("click", (e) => {
      if (e.target.closest("button") || e.target.closest("input")) return;
      if (e.shiftKey) {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        selectPathRange(state.selectedFiles, state.lastSelectedFilePath, item.rel_path, filtered);
        state.lastSelectedFilePath = item.rel_path;
        renderFilesTable();
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (state.selectedFiles.has(item.rel_path)) state.selectedFiles.delete(item.rel_path);
        else state.selectedFiles.add(item.rel_path);
        state.lastSelectedFilePath = item.rel_path;
        renderFilesTable();
      }
    });

    const nameTd = document.createElement("td");
    const nameWrap = document.createElement("div");
    nameWrap.className = "file-name-cell";
    const isPdfItem = !item.is_dir && (item.extension || "").toLowerCase() === "pdf";
    const cachedPages =
      isPdfItem && activeSubjectId
        ? getCachedSubjectPdfPageCount(activeSubjectId, item.rel_path, item.size, item.last_modified)
        : null;
    const isRecentlyOpened = !item.is_dir && lastOpened && lastOpened.relPath === item.rel_path;
    const recentBadgeHtml = isRecentlyOpened
      ? `<span class="file-recent-badge">${svgIcon("clock", 12)}<span>${escapeHtml(t("files.recentlyOpened"))}</span></span>`
      : "";
    nameWrap.innerHTML = `${getFileIcon(item)}<span class="file-name-text">${escapeHtml(item.name)}</span>${recentBadgeHtml}`;
    nameWrap.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (item.is_dir) {
        loadDirectory(item.rel_path);
      } else if (isMicrosoftFile(item)) {
        openExternalFile(item);
      } else {
        openPreview(item);
      }
    });
    nameTd.appendChild(nameWrap);

    const progressTd = document.createElement("td");
    progressTd.className = "file-progress-cell";
    if (isPdfItem && state.activeSubject) {
      const pct = getSubjectPdfProgress(state.activeSubject, item);
      if (pct <= 0) {
        progressTd.innerHTML = `<span class="file-progress-status">${escapeHtml(t("files.progressUnread"))}</span>`;
      } else if (pct >= 100) {
        progressTd.innerHTML = `<span class="file-progress-status">${escapeHtml(t("files.progressCompleted"))}</span>`;
      } else {
        progressTd.innerHTML = `<div class="file-progress-bar-wrap" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" title="${pct}%"><div class="file-progress-track"><div class="file-progress-fill" style="width: ${pct}%"></div></div><span class="file-progress-pct">${pct}%</span></div>`;
      }
    }

    const typeTd = document.createElement("td");
    typeTd.className = "muted";
    typeTd.textContent = item.is_dir
      ? t("files.typeFolder")
      : (item.extension || t("files.typeFile")).toUpperCase();

    const sizeTd = document.createElement("td");
    sizeTd.className = "muted";
    sizeTd.textContent = item.is_dir ? "—" : formatSize(item.size);

    const pagesTd = document.createElement("td");
    pagesTd.className = "muted file-pages-cell";
    if (isPdfItem) {
      pagesTd.dataset.pdfPagesPath = item.rel_path;
      pagesTd.textContent = cachedPages ? String(cachedPages) : "—";
    } else {
      pagesTd.textContent = "—";
    }

    const dateTd = document.createElement("td");
    dateTd.className = "muted";
    dateTd.textContent = formatDate(item.last_modified);

    const actTd = document.createElement("td");
    const acts = document.createElement("div");
    acts.className = "row-actions";

    if (item.is_dir) {
      const dlFolderBtn = document.createElement("button");
      dlFolderBtn.className = "btn btn-secondary btn-sm";
      dlFolderBtn.textContent = t("files.actionDownload");
      dlFolderBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadFolder(item.rel_path, item.name);
      });
      acts.appendChild(dlFolderBtn);
    } else {
      const msFile = isMicrosoftFile(item);
      const prevBtn = document.createElement("button");
      prevBtn.className = "btn btn-secondary btn-sm";
      prevBtn.textContent = msFile ? t("files.actionOpen") : t("files.actionView");
      if (msFile) {
        prevBtn.title = t("files.openInSystemAppTitle");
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
      dlBtn.textContent = t("files.actionSave");
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadFile(item.rel_path, item.name);
      });

      acts.appendChild(prevBtn);
      acts.appendChild(dlBtn);
    }

    actTd.appendChild(acts);
    tr.append(selTd, nameTd, progressTd, typeTd, sizeTd, pagesTd, dateTd, actTd);

    tr.addEventListener("contextmenu", (e) => {
      if (state.selectedFiles.has(item.rel_path) && state.selectedFiles.size > 1) {
        const count = state.selectedFiles.size;
        openCustomContextMenu(
          e,
          [
            {
              label: t("files.ctxDownloadSelected", { count }),
              icon: "download",
              action: downloadSelectedFiles,
            },
            { type: "separator" },
            { label: t("mail.selectAll"), icon: "checkSquare", action: selectAllVisibleFiles },
            { label: t("mail.clearSelection"), icon: "x", action: clearFilesSelection },
          ],
          t("files.ctxSelectedHeader", { count })
        );
        return;
      }
      if (item.is_dir) {
        openCustomContextMenu(
          e,
          [
            {
              label: t("files.ctxOpenFolder"),
              icon: "folder",
              action: () => loadDirectory(item.rel_path),
            },
            {
              label: t("files.ctxDownloadFolder"),
              icon: "download",
              action: () => downloadFolder(item.rel_path, item.name),
            },
            { type: "separator" },
            {
              label: t("files.ctxCopyName"),
              icon: "copy",
              action: () => copyTextToClipboard(item.name, t("files.toastNameCopied")),
            },
          ],
          item.name
        );
      } else {
        const msFile = isMicrosoftFile(item);
        const menuItems = msFile
          ? [
              {
                label: t("files.ctxOpenInApp"),
                icon: "externalLink",
                action: () => openExternalFile(item),
              },
              { type: "separator" },
              {
                label: t("files.ctxSaveAs"),
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, true),
              },
              {
                label: t("files.ctxSaveToDownloads"),
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, false),
              },
              { type: "separator" },
              {
                label: t("files.ctxCopyName"),
                icon: "copy",
                action: () => copyTextToClipboard(item.name, t("files.toastNameCopied")),
              },
            ]
          : [
              {
                label: t("files.ctxOpen"),
                icon: "eye",
                action: () => openPreview(item),
              },
              {
                label: t("files.ctxOpenInApp"),
                icon: "externalLink",
                action: () => openExternalFile(item),
              },
              { type: "separator" },
              {
                label: t("files.ctxSaveAs"),
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, true),
              },
              {
                label: t("files.ctxSaveToDownloads"),
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, false),
              },
              { type: "separator" },
              {
                label: t("files.ctxCopyName"),
                icon: "copy",
                action: () => copyTextToClipboard(item.name, t("files.toastNameCopied")),
              },
            ];
        openCustomContextMenu(e, menuItems, item.name);
      }
    });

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

let lastExternalOpenAction = null;

function closeExternalOpenModal() {
  closeModalAnimated($("external-open-modal"));
}

async function openWithDesktopAppModal(fileName, openFn) {
  const modal = $("external-open-modal");
  const iconEl = $("external-open-icon");
  const titleEl = $("external-open-title");
  const nameEl = $("external-open-filename");
  const statusEl = $("external-open-status");
  const retryBtn = $("btn-external-open-retry");

  lastExternalOpenAction = { fileName, openFn };
  if (nameEl) nameEl.textContent = fileName || "Documento";
  if (titleEl) titleEl.textContent = t("externalOpen.title");
  if (statusEl) statusEl.textContent = t("externalOpen.opening");
  if (iconEl) {
    iconEl.classList.remove("is-error");
    iconEl.classList.add("is-loading");
  }
  if (retryBtn) retryBtn.disabled = true;

  if (modal) openModalAnimated(modal);

  try {
    await openFn();
    if (iconEl) iconEl.classList.remove("is-loading", "is-error");
    if (titleEl) titleEl.textContent = t("externalOpen.title");
    if (statusEl) statusEl.textContent = t("externalOpen.opened");
  } catch (err) {
    if (iconEl) {
      iconEl.classList.remove("is-loading");
      iconEl.classList.add("is-error");
    }
    if (titleEl) titleEl.textContent = t("externalOpen.errorTitle");
    if (statusEl) statusEl.textContent = String(err);
  } finally {
    if (retryBtn) retryBtn.disabled = false;
  }
}

async function openExternalFile(item) {
  if (!state.activeSubject) return;
  const subjectId = state.activeSubject.id;
  recordLastOpenedFile(subjectId, item);
  await openWithDesktopAppModal(item.name, () =>
    invoke("open_webdav_file_external", {
      subjectId,
      relPath: item.rel_path,
      fileName: item.name,
    })
  );
}

// --- Downloads ---
function shouldAskDownloadLocation() {
  return Boolean(state.settings?.ask_download_location);
}

async function downloadFile(relPath, fileName, askLocation = shouldAskDownloadLocation()) {
  if (!state.activeSubject) return;
  try {
    await invoke("download_webdav_file", {
      subjectId: state.activeSubject.id,
      relPath,
      fileName,
      askLocation,
    });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastDownloadError", { err }), "error");
    }
  }
}

async function downloadFolder(relPath, folderName, askLocation = shouldAskDownloadLocation()) {
  if (!state.activeSubject) return;
  try {
    await invoke("download_webdav_folder", {
      subjectId: state.activeSubject.id,
      relPath,
      folderName,
      askLocation,
    });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastFolderDownloadError", { err }), "error");
    }
  }
}

// --- Integrated File Previewer ---
function setPreviewMeta({ extension = "", size = null, pageCount = null, isLoading = false, fileName = "" }) {
  const metaEl = $("preview-meta");
  if (!metaEl) return;
  const ext = (extension || "").toLowerCase();
  const isPdf = ext === "pdf" || (isLoading && fileName.toLowerCase().endsWith(".pdf"));

  if (isPdf) {
    metaEl.className = "preview-meta-muted";
    if (isLoading && size == null) {
      metaEl.textContent = t("preview.loading");
      return;
    }
    const sizeText = size != null ? formatSize(size) : "";
    if (pageCount != null && pageCount > 0) {
      const pagesText = t(pageCount === 1 ? "preview.pagesOne" : "preview.pagesMany", { count: pageCount });
      metaEl.textContent = sizeText ? `${pagesText} · ${sizeText}` : pagesText;
    } else {
      metaEl.textContent = sizeText;
    }
    return;
  }

  metaEl.className = "badge";
  if (isLoading) {
    metaEl.textContent = t("preview.loading");
    return;
  }
  metaEl.textContent = `${(extension || t("files.typeFile")).toUpperCase()} · ${formatSize(size)}`;
}

async function decompressFlateBytes(compressedBytes) {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const ds = new DecompressionStream("deflate");
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("latin1").decode(out);
  } catch {
    return null;
  }
}

function findPdfPagesCountInText(text, rootPagesObjNum = null) {
  if (rootPagesObjNum) {
    const objRe = new RegExp(`\\b${rootPagesObjNum}\\s+\\d+\\s+obj\\b([\\s\\S]{0,4000}?)\\bendobj\\b`, "g");
    let lastCount = null;
    let m;
    while ((m = objRe.exec(text)) !== null) {
      const countMatch = m[1].match(/\/Count\s+(\d+)/);
      if (countMatch) lastCount = parseInt(countMatch[1], 10);
    }
    if (lastCount != null && lastCount > 0) return lastCount;
  }

  // Look for /Type /Pages dictionaries without /Parent (root of page tree)
  const dictRe = /<<(?:[^<>]|<<[^>]*>>)*?\/Type\s*\/Pages\b(?:[^<>]|<<[^>]*>>)*?>>/g;
  let lastRootCount = null;
  let maxCount = null;
  let dm;
  while ((dm = dictRe.exec(text)) !== null) {
    const dict = dm[0];
    const countMatch = dict.match(/\/Count\s+(\d+)/);
    if (!countMatch) continue;
    const count = parseInt(countMatch[1], 10);
    if (!/\/Parent\b/.test(dict)) {
      lastRootCount = count;
    }
    if (maxCount == null || count > maxCount) {
      maxCount = count;
    }
  }
  if (lastRootCount != null && lastRootCount > 0) return lastRootCount;
  if (maxCount != null && maxCount > 0) return maxCount;
  return null;
}

async function getPdfPageCount(bytes) {
  try {
    const text = new TextDecoder("latin1").decode(bytes);

    // 1. Try finding /Catalog -> /Pages <obj> <gen> R
    const catalogRe = /<<(?:[^<>]|<<[^>]*>>)*?\/Type\s*\/Catalog\b(?:[^<>]|<<[^>]*>>)*?>>/g;
    let rootPagesObjNum = null;
    let cm;
    while ((cm = catalogRe.exec(text)) !== null) {
      const pagesRef = cm[0].match(/\/Pages\s+(\d+)\s+\d+\s+R/);
      if (pagesRef) rootPagesObjNum = pagesRef[1];
    }

    const directCount = findPdfPagesCountInText(text, rootPagesObjNum);
    if (directCount != null) return directCount;

    // 2. Check compressed object streams (/Type /ObjStm with /FlateDecode)
    const objStmRe = /<<(?:[^<>]|<<[^>]*>>)*?\/Type\s*\/ObjStm\b(?:[^<>]|<<[^>]*>>)*?>>\s*stream\r?\n/g;
    const decompressedTexts = [];
    let sm;
    while ((sm = objStmRe.exec(text)) !== null) {
      if (!/\/FlateDecode\b/.test(sm[0])) continue;
      const start = sm.index + sm[0].length;
      const end = text.indexOf("endstream", start);
      if (end === -1) continue;
      const decompressed = await decompressFlateBytes(bytes.subarray(start, end));
      if (decompressed) {
        decompressedTexts.push(decompressed);
        const stmCount = findPdfPagesCountInText(decompressed, null);
        if (stmCount != null) return stmCount;
      }
    }

    // 3. Fallback: count /Type /Page (not /Pages)
    const combined = [text, ...decompressedTexts].join("\n");
    const pageMatches = combined.match(/\/Type\s*\/Page(?![s\w])/g);
    if (pageMatches && pageMatches.length > 0) return pageMatches.length;
  } catch {
    // Ignore parse errors and omit page count
  }
  return null;
}

async function openPreview(item) {
  if (!state.activeSubject) return;
  const subjectId = state.activeSubject.id;
  recordLastOpenedFile(subjectId, item);
  revokePreviewBlobs();

  $("preview-filename").textContent = item.name;
  setPreviewPdfProgressVisible(false);
  setPreviewMeta({ extension: item.extension, size: item.size, fileName: item.name });
  $("preview-body").innerHTML = `<div class="empty-state"><p>${escapeHtml(t("preview.loading"))}</p></div>`;
  openModalAnimated($("preview-modal"));

  try {
    const payload = await invoke("preview_webdav_file", {
      subjectId,
      relPath: item.rel_path,
      fileName: item.name,
    });
    state.activePreview = {
      ...payload,
      relPath: item.rel_path,
      lastModified: item.last_modified || "",
    };
    await renderPreviewContent(payload);
  } catch (err) {
    $("preview-body").innerHTML = `<div class="empty-state">
      <h3>${escapeHtml(t("preview.loadError"))}</h3>
      <p>${escapeHtml(String(err))}</p>
    </div>`;
  }
}

async function renderPreviewContent(payload) {
  if (state.pdfViewerCleanup) {
    state.pdfViewerCleanup();
    state.pdfViewerCleanup = null;
  }
  state.pdfViewerActions = null;
  setPreviewPdfProgressVisible(false);
  if (state.imageZoomCleanup) {
    state.imageZoomCleanup();
    state.imageZoomCleanup = null;
  }
  const body = $("preview-body");
  body.innerHTML = "";
  const ext = (payload.extension || "").toLowerCase();

  if (payload.too_large_for_inline || !payload.base64_data) {
    body.innerHTML = `<div class="empty-state">
      <div class="empty-icon">${svgIcon("archive", 36)}</div>
      <h3>${escapeHtml(t("preview.tooLargeTitle"))}</h3>
      <p>${escapeHtml(t("preview.tooLargeDesc"))}</p>
    </div>`;
    return;
  }

  const bytes = base64ToUint8Array(payload.base64_data);
  const blob = new Blob([bytes], { type: payload.mime_type || "application/octet-stream" });
  const blobUrl = URL.createObjectURL(blob);
  state.activeBlobUrls.push(blobUrl);

  // 1. PDF (integrated PDF.js viewer)
  if (ext === "pdf") {
    await renderPdfPreview(body, bytes, blobUrl, payload);
    return;
  }

  // 2. Images (with interactive zoom & pan)
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) {
    renderZoomableImagePreview(body, blobUrl, payload);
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
    <h3>${escapeHtml(t("preview.unsupportedTitle", { ext: ext || t("preview.unsupportedUnknown") }))}</h3>
    <p>${escapeHtml(t("preview.unsupportedDesc"))}</p>
  </div>`;
}

const PDF_POSITIONS_STORAGE_KEY = "recursos_upna_pdf_positions_v1";
const PDF_POSITIONS_MAX_ENTRIES = 200;

function readPdfPositionsMap() {
  try {
    const raw = localStorage.getItem(PDF_POSITIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function getSavedPdfEntry(docKey, fallbackKey = null) {
  const lookup = (key) => {
    if (!key) return null;
    const dbEntry = state.pdfPositions[key];
    if (dbEntry && Number.isInteger(dbEntry.page) && dbEntry.page >= 1) {
      return dbEntry;
    }
    const map = readPdfPositionsMap();
    const entry = map[key];
    if (!entry) return null;
    if (typeof entry === "number" && Number.isInteger(entry) && entry >= 1) {
      return { page: entry, totalPages: 0, progressPct: null };
    }
    if (entry && Number.isInteger(entry.page) && entry.page >= 1) {
      const rawPct = entry.progressPct;
      const progressPct =
        typeof rawPct === "number" && Number.isFinite(rawPct) && rawPct >= 0
          ? Math.max(0, Math.min(100, Math.round(rawPct)))
          : null;
      return {
        page: entry.page,
        totalPages: Number.isInteger(entry.totalPages) ? entry.totalPages : 0,
        progressPct,
      };
    }
    return null;
  };
  return lookup(docKey) || (fallbackKey && fallbackKey !== docKey ? lookup(fallbackKey) : null);
}

function getSavedPdfPage(docKey, fallbackKey = null) {
  const entry = getSavedPdfEntry(docKey, fallbackKey);
  return entry ? entry.page : null;
}

function getSubjectPdfProgress(subject, item) {
  if (!subject || !item || item.is_dir) return 0;
  const primaryKey = `subj:${getStableSubjectKey(subject)}:${item.rel_path}`;
  const legacyKey = subject.id ? `subj:${subject.id}:${item.rel_path}` : null;
  const entry = getSavedPdfEntry(primaryKey, legacyKey);
  if (!entry) return 0;
  if (typeof entry.progressPct === "number" && Number.isFinite(entry.progressPct)) {
    return Math.max(0, Math.min(100, Math.round(entry.progressPct)));
  }
  const totalPages =
    entry.totalPages > 0
      ? entry.totalPages
      : subject.id
        ? getCachedSubjectPdfPageCount(subject.id, item.rel_path, item.size, item.last_modified) || 0
        : 0;
  if (totalPages === 1 && entry.page >= 1) return 100;
  if (totalPages > 1) {
    if (entry.page >= totalPages) return 100;
    if (entry.page <= 1) return 0;
    return Math.max(1, Math.min(99, Math.round(((entry.page - 1) / (totalPages - 1)) * 100)));
  }
  return entry.page > 1 ? 1 : 0;
}

function setPreviewPdfProgressVisible(visible) {
  const wrap = $("preview-pdf-progress");
  if (!wrap) return;
  wrap.classList.toggle("hidden", !visible);
  if (!visible) {
    const fill = $("preview-pdf-progress-fill");
    const pct = $("preview-pdf-progress-pct");
    if (fill) fill.style.width = "0%";
    if (pct) pct.textContent = "0%";
    wrap.setAttribute("aria-valuenow", "0");
  } else {
    wrap.setAttribute("aria-label", t("preview.pdfProgressAria"));
  }
}

function savePdfPage(docKey, page, totalPages = null, progressPct = null) {
  if (!docKey || !Number.isInteger(page) || page < 1) return;
  const now = Date.now();
  const safeTotal = Number.isInteger(totalPages) && totalPages > 0 ? totalPages : 0;
  const safePct =
    typeof progressPct === "number" && Number.isFinite(progressPct)
      ? Math.max(0, Math.min(100, Math.round(progressPct)))
      : null;
  const shouldDelete = page <= 1 && (safePct === null || safePct <= 0);
  if (shouldDelete) {
    delete state.pdfPositions[docKey];
    invoke("delete_pdf_reading_position", { docKey }).catch(() => {});
  } else {
    state.pdfPositions[docKey] = {
      page,
      totalPages: safeTotal,
      progressPct: safePct,
      updatedAt: now,
    };
    invoke("set_pdf_reading_position", {
      docKey,
      page,
      totalPages: safeTotal,
      progressPct: safePct,
      updatedAtMs: now,
    }).catch(() => {});
  }
  try {
    const map = readPdfPositionsMap();
    if (shouldDelete) {
      delete map[docKey];
    } else {
      map[docKey] = {
        page,
        totalPages: safeTotal,
        progressPct: safePct,
        updatedAt: now,
      };
      const keys = Object.keys(map);
      if (keys.length > PDF_POSITIONS_MAX_ENTRIES) {
        keys
          .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
          .slice(0, keys.length - PDF_POSITIONS_MAX_ENTRIES)
          .forEach((k) => delete map[k]);
      }
    }
    localStorage.setItem(PDF_POSITIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

let shutterAudioTemplate = null;

function playShutterSound() {
  try {
    if (!shutterAudioTemplate) {
      shutterAudioTemplate = new Audio("assets/shutter.mp3");
      shutterAudioTemplate.preload = "auto";
    }
    const snd = shutterAudioTemplate.cloneNode(true);
    snd.volume = 0.85;
    snd.play().catch(() => {});
  } catch {
    // ignore audio playback errors if audio device is unavailable
  }
}

function ensurePdfJs() {
  const lib = window.pdfjsLib;
  if (!lib) return null;
  if (!lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc = "vendor/pdfjs/pdf.worker.min.js";
  }
  return lib;
}

const PDF_ANNOTATIONS_STORAGE_KEY = "recursos_upna_pdf_annotations_v1";

const PDF_HIGHLIGHT_COLORS = [
  { id: "yellow", hex: "#fde047", labelKey: "preview.pdfColorYellow" },
  { id: "green", hex: "#86efac", labelKey: "preview.pdfColorGreen" },
  { id: "blue", hex: "#93c5fd", labelKey: "preview.pdfColorBlue" },
  { id: "pink", hex: "#f9a8d4", labelKey: "preview.pdfColorPink" },
  { id: "orange", hex: "#fdba74", labelKey: "preview.pdfColorOrange" },
];

const PDF_NOTE_COLORS = [
  { id: "yellow", hex: "#fef08a", labelKey: "preview.pdfColorYellow" },
  { id: "pink", hex: "#fbcfe8", labelKey: "preview.pdfColorPink" },
  { id: "blue", hex: "#bfdbfe", labelKey: "preview.pdfColorBlue" },
  { id: "green", hex: "#bbf7d0", labelKey: "preview.pdfColorGreen" },
  { id: "purple", hex: "#e9d5ff", labelKey: "preview.pdfColorPurple" },
  { id: "orange", hex: "#fed7aa", labelKey: "preview.pdfColorOrange" },
];

const PDF_NOTE_FONT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24];
const PDF_NOTE_DEFAULT_WIDTH = 280;
const PDF_NOTE_MIN_WIDTH = 140;
const PDF_NOTE_MAX_WIDTH = 640;

let cachedSystemFonts = null;
let systemFontsPromise = null;

async function loadSystemFonts() {
  if (cachedSystemFonts) return cachedSystemFonts;
  if (!systemFontsPromise) {
    systemFontsPromise = invoke("list_system_fonts")
      .then((list) => {
        const clean = Array.isArray(list)
          ? Array.from(new Set(list.map((f) => String(f || "").trim()).filter(Boolean)))
          : [];
        cachedSystemFonts = clean.length
          ? clean
          : ["Segoe UI", "Arial", "Calibri", "Cambria", "Consolas", "Georgia", "Times New Roman", "Verdana"];
        return cachedSystemFonts;
      })
      .catch(() => {
        cachedSystemFonts = [
          "Segoe UI",
          "Arial",
          "Calibri",
          "Cambria",
          "Consolas",
          "Georgia",
          "Times New Roman",
          "Verdana",
        ];
        return cachedSystemFonts;
      });
  }
  return systemFontsPromise;
}

function emptyPdfAnnotations() {
  return { bookmarks: [], highlights: [], notes: [] };
}

function normalizePdfAnnotationsData(raw) {
  const out = emptyPdfAnnotations();
  if (!raw || typeof raw !== "object") return out;
  if (Array.isArray(raw.bookmarks)) {
    const seen = new Set();
    for (const b of raw.bookmarks) {
      const page = Number(typeof b === "number" ? b : b?.page);
      if (Number.isInteger(page) && page >= 1 && !seen.has(page)) {
        seen.add(page);
        out.bookmarks.push({
          page,
          createdAt: Number(b?.createdAt) || Date.now(),
        });
      }
    }
    out.bookmarks.sort((a, b) => a.page - b.page);
  }
  if (Array.isArray(raw.highlights)) {
    for (const h of raw.highlights) {
      if (!h || typeof h !== "object") continue;
      const page = Number(h.page);
      const rects = Array.isArray(h.rects)
        ? h.rects
            .filter(
              (r) =>
                r &&
                Number.isFinite(r.x) &&
                Number.isFinite(r.y) &&
                Number.isFinite(r.w) &&
                Number.isFinite(r.h) &&
                r.w > 0 &&
                r.h > 0
            )
            .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }))
        : [];
      if (Number.isInteger(page) && page >= 1 && rects.length > 0) {
        out.highlights.push({
          id: String(h.id || `hl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
          page,
          color: typeof h.color === "string" && h.color ? h.color : "#fde047",
          text: String(h.text || "").slice(0, 600),
          rects,
          createdAt: Number(h.createdAt) || Date.now(),
        });
      }
    }
  }
  if (Array.isArray(raw.notes)) {
    for (const n of raw.notes) {
      if (!n || typeof n !== "object") continue;
      const page = Number(n.page);
      const x = Number(n.x);
      const y = Number(n.y);
      if (Number.isInteger(page) && page >= 1 && Number.isFinite(x) && Number.isFinite(y)) {
        const rawWidth = Number(n.width);
        const width =
          Number.isFinite(rawWidth) && rawWidth > 0
            ? Math.max(PDF_NOTE_MIN_WIDTH, Math.min(PDF_NOTE_MAX_WIDTH, Math.round(rawWidth)))
            : PDF_NOTE_DEFAULT_WIDTH;
        out.notes.push({
          id: String(n.id || `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
          page,
          x: Math.max(0.01, Math.min(0.95, x)),
          y: Math.max(0.01, Math.min(0.95, y)),
          width,
          color: PDF_NOTE_COLORS.some((c) => c.id === n.color) ? n.color : "yellow",
          html: sanitizeNoteHtml(String(n.html || "")),
          collapsed: Boolean(n.collapsed),
          createdAt: Number(n.createdAt) || Date.now(),
          updatedAt: Number(n.updatedAt) || Date.now(),
        });
      }
    }
  }
  return out;
}

function readLocalPdfAnnotationsMap() {
  try {
    const raw = localStorage.getItem(PDF_ANNOTATIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function loadPdfAnnotations(docKey, fallbackKey = null) {
  const keys = [docKey];
  if (fallbackKey && fallbackKey !== docKey) keys.push(fallbackKey);

  for (const key of keys) {
    if (!key) continue;
    try {
      const dbJson = await invoke("get_pdf_annotations", { docKey: key });
      if (dbJson) {
        return normalizePdfAnnotationsData(JSON.parse(dbJson));
      }
    } catch {
      // fall through to localStorage
    }
    const localMap = readLocalPdfAnnotationsMap();
    if (localMap[key]) {
      return normalizePdfAnnotationsData(localMap[key]);
    }
  }
  return emptyPdfAnnotations();
}

function savePdfAnnotations(docKey, data) {
  if (!docKey) return;
  const normalized = normalizePdfAnnotationsData(data);
  const now = Date.now();
  const jsonStr = JSON.stringify(normalized);
  invoke("set_pdf_annotations", {
    docKey,
    dataJson: jsonStr,
    updatedAtMs: now,
  }).catch(() => {});
  try {
    const map = readLocalPdfAnnotationsMap();
    map[docKey] = normalized;
    localStorage.setItem(PDF_ANNOTATIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function sanitizeNoteHtml(rawHtml) {
  if (!rawHtml) return "";
  const tpl = document.createElement("template");
  tpl.innerHTML = rawHtml;
  const allowedTags = new Set([
    "B",
    "STRONG",
    "I",
    "EM",
    "U",
    "S",
    "STRIKE",
    "SPAN",
    "FONT",
    "DIV",
    "P",
    "BR",
    "UL",
    "OL",
    "LI",
  ]);
  const allowedStyleProps = new Set([
    "font-family",
    "font-size",
    "color",
    "font-weight",
    "font-style",
    "text-decoration",
  ]);

  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return;
    if (node.nodeType !== Node.ELEMENT_NODE) {
      node.remove();
      return;
    }
    const tag = node.tagName.toUpperCase();
    if (!allowedTags.has(tag)) {
      const parent = node.parentNode;
      if (parent) {
        while (node.firstChild) {
          parent.insertBefore(node.firstChild, node);
        }
      }
      node.remove();
      return;
    }

    // Preserve only safe inline styles & font attributes
    const keptStyle = [];
    if (node.hasAttribute("style")) {
      const rawStyle = node.getAttribute("style") || "";
      for (const decl of rawStyle.split(";")) {
        const colon = decl.indexOf(":");
        if (colon === -1) continue;
        const prop = decl.slice(0, colon).trim().toLowerCase();
        const val = decl.slice(colon + 1).trim();
        if (
          allowedStyleProps.has(prop) &&
          val &&
          !/url\s*\(|expression\s*\(|javascript:/i.test(val)
        ) {
          keptStyle.push(`${prop}: ${val}`);
        }
      }
    }
    const fontFace = tag === "FONT" ? node.getAttribute("face") : null;
    const fontColor = tag === "FONT" ? node.getAttribute("color") : null;
    const fontSize = tag === "FONT" ? node.getAttribute("size") : null;

    for (const attr of Array.from(node.attributes)) {
      node.removeAttribute(attr.name);
    }
    if (keptStyle.length) node.setAttribute("style", keptStyle.join("; "));
    if (fontFace && !/[;{}]/.test(fontFace)) node.setAttribute("face", fontFace);
    if (fontColor && !/[;{}]/.test(fontColor)) node.setAttribute("color", fontColor);
    if (fontSize && /^[1-7]$/.test(fontSize)) node.setAttribute("size", fontSize);

    for (const child of Array.from(node.childNodes)) {
      cleanNode(child);
    }
  };

  for (const child of Array.from(tpl.content.childNodes)) {
    cleanNode(child);
  }
  return tpl.innerHTML;
}

function extractPlainTextFromHtml(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  return (div.textContent || "").replace(/\s+/g, " ").trim();
}

async function renderPdfPreview(body, bytes, blobUrl, payload) {
  if (state.pdfViewerCleanup) {
    state.pdfViewerCleanup();
    state.pdfViewerCleanup = null;
  }

  const pdfjsLib = ensurePdfJs();
  if (!pdfjsLib) {
    // Fallback to native iframe if PDF.js is unavailable
    const pageCount = await getPdfPageCount(bytes);
    setPreviewMeta({ extension: "pdf", size: payload.size, pageCount, fileName: payload.file_name });
    const iframe = document.createElement("iframe");
    iframe.className = "preview-iframe";
    iframe.src = `${blobUrl}#toolbar=0&navpanes=0`;
    body.appendChild(iframe);
    return;
  }

  const modal = $("preview-modal");
  const dialog = modal?.querySelector(".preview-dialog");
  if (modal) modal.classList.add("is-pdf-preview");
  if (dialog) dialog.classList.add("is-pdf-preview");

  const viewer = document.createElement("div");
  viewer.className = "pdf-viewer";

  const toolbar = document.createElement("div");
  toolbar.className = "pdf-toolbar";
  toolbar.innerHTML = `
    <div class="pdf-toolbar-group pdf-toolbar-nav">
      <button type="button" class="pdf-tool-btn" data-pdf-action="outline" title="${escapeHtml(t("preview.pdfSidebarToggle"))}" aria-label="${escapeHtml(t("preview.pdfSidebarToggle"))}" aria-expanded="false">
        ${svgIcon("listTree", 15)}
      </button>
      <span class="pdf-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="pdf-tool-btn" data-pdf-action="prev" title="${escapeHtml(t("preview.pdfPrevPage"))}" aria-label="${escapeHtml(t("preview.pdfPrevPage"))}">
        ${svgIcon("chevronLeft", 15)}
      </button>
      <div class="pdf-page-jump">
        <input type="text" inputmode="numeric" class="pdf-page-input" value="1" title="${escapeHtml(t("preview.pdfPageInputTitle"))}" aria-label="${escapeHtml(t("preview.pdfPageInputTitle"))}" />
        <span class="pdf-page-total">/ —</span>
      </div>
      <button type="button" class="pdf-tool-btn" data-pdf-action="next" title="${escapeHtml(t("preview.pdfNextPage"))}" aria-label="${escapeHtml(t("preview.pdfNextPage"))}">
        ${svgIcon("chevronRight", 15)}
      </button>
      <span class="pdf-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="pdf-tool-btn" data-pdf-action="bookmark" title="${escapeHtml(t("preview.pdfBookmarkPage"))}" aria-label="${escapeHtml(t("preview.pdfBookmarkPage"))}">
        ${svgIcon("bookmark", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="add-note" title="${escapeHtml(t("preview.pdfAddNote"))}" aria-label="${escapeHtml(t("preview.pdfAddNote"))}">
        ${svgIcon("stickyNote", 15)}
      </button>
      <span class="pdf-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="pdf-tool-btn" data-pdf-action="undo" disabled title="${escapeHtml(t("preview.pdfUndo"))}" aria-label="${escapeHtml(t("preview.pdfUndo"))}">
        ${svgIcon("undo", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="redo" disabled title="${escapeHtml(t("preview.pdfRedo"))}" aria-label="${escapeHtml(t("preview.pdfRedo"))}">
        ${svgIcon("redo", 15)}
      </button>
      <div class="preview-pdf-progress pdf-toolbar-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="${escapeHtml(t("preview.pdfProgressAria"))}">
        <div class="preview-pdf-progress-track">
          <div class="preview-pdf-progress-fill"></div>
        </div>
        <span class="preview-pdf-progress-pct">0%</span>
      </div>
    </div>

    <div class="pdf-toolbar-group pdf-toolbar-modes">
      <button type="button" class="pdf-tool-btn" data-pdf-action="search" title="${escapeHtml(t("preview.pdfSearch"))}" aria-label="${escapeHtml(t("preview.pdfSearch"))}">
        ${svgIcon("search", 15)}
      </button>
      <span class="pdf-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="pdf-tool-btn" data-pdf-action="zoom-out" title="${escapeHtml(t("preview.zoomOutTitle"))}" aria-label="${escapeHtml(t("preview.zoomOutTitle"))}">
        ${svgIcon("zoomOut", 15)}
      </button>
      <button type="button" class="pdf-zoom-level-btn" data-pdf-action="actual-size" title="${escapeHtml(t("preview.pdfActualSize"))}">100%</button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="zoom-in" title="${escapeHtml(t("preview.zoomInTitle"))}" aria-label="${escapeHtml(t("preview.zoomInTitle"))}">
        ${svgIcon("zoomIn", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="fit-width" title="${escapeHtml(t("preview.pdfFitWidth"))}" aria-label="${escapeHtml(t("preview.pdfFitWidth"))}">
        ${svgIcon("fitWidth", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="fit-height" title="${escapeHtml(t("preview.pdfFitHeight"))}" aria-label="${escapeHtml(t("preview.pdfFitHeight"))}">
        ${svgIcon("fitHeight", 15)}
      </button>
      <span class="pdf-toolbar-sep" aria-hidden="true"></span>
      <button type="button" class="pdf-tool-btn" data-pdf-action="capture" title="${escapeHtml(t("preview.pdfCapture"))}" aria-label="${escapeHtml(t("preview.pdfCapture"))}">
        ${svgIcon("camera", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="print" title="${escapeHtml(t("preview.pdfPrint"))}" aria-label="${escapeHtml(t("preview.pdfPrint"))}">
        ${svgIcon("printer", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="rotate" title="${escapeHtml(t("preview.pdfRotate"))}" aria-label="${escapeHtml(t("preview.pdfRotate"))}">
        ${svgIcon("rotateCw", 15)}
      </button>
      <span class="pdf-toolbar-sep pdf-fullscreen-only" aria-hidden="true"></span>
      <button type="button" class="pdf-tool-btn pdf-fullscreen-only" data-pdf-action="download" title="${escapeHtml(t("preview.download"))}" aria-label="${escapeHtml(t("preview.download"))}">
        ${svgIcon("download", 15)}
      </button>
      <button type="button" class="pdf-tool-btn pdf-fullscreen-only" data-pdf-action="open-system" title="${escapeHtml(t("preview.openSystemApp"))}" aria-label="${escapeHtml(t("preview.openSystemApp"))}">
        ${svgIcon("externalLink", 15)}
      </button>
      <button type="button" class="pdf-tool-btn" data-pdf-action="fullscreen" title="${escapeHtml(t("preview.pdfFullscreen"))}" aria-label="${escapeHtml(t("preview.pdfFullscreen"))}">
        ${svgIcon("maximize", 15)}
      </button>
      <button type="button" class="pdf-tool-btn pdf-fullscreen-only" data-pdf-action="close" title="${escapeHtml(t("common.closeEsc"))}" aria-label="${escapeHtml(t("common.closeEsc"))}">
        ${svgIcon("x", 15)}
      </button>
    </div>
  `;

  const noteFormatBar = document.createElement("div");
  noteFormatBar.className = "pdf-note-format-bar hidden";
  noteFormatBar.setAttribute("role", "toolbar");
  noteFormatBar.setAttribute("aria-label", t("preview.pdfNoteFormatBar"));
  noteFormatBar.innerHTML = `
    <div class="pdf-fmt-group">
      <select class="pdf-fmt-select pdf-fmt-font-select" data-fmt="fontName" title="${escapeHtml(t("preview.pdfNoteFont"))}" aria-label="${escapeHtml(t("preview.pdfNoteFont"))}">
        <option value="Segoe UI">Segoe UI</option>
      </select>
      <select class="pdf-fmt-select pdf-fmt-size-select" data-fmt="fontSize" title="${escapeHtml(t("preview.pdfNoteFontSize"))}" aria-label="${escapeHtml(t("preview.pdfNoteFontSize"))}">
        ${PDF_NOTE_FONT_SIZES.map((sz) => `<option value="${sz}"${sz === 13 ? " selected" : ""}>${sz} px</option>`).join("")}
      </select>
    </div>
    <span class="pdf-toolbar-sep" aria-hidden="true"></span>
    <div class="pdf-fmt-group">
      <button type="button" class="pdf-fmt-btn" data-fmt-cmd="bold" title="${escapeHtml(t("preview.pdfNoteBold"))}" aria-label="${escapeHtml(t("preview.pdfNoteBold"))}"><strong>B</strong></button>
      <button type="button" class="pdf-fmt-btn" data-fmt-cmd="italic" title="${escapeHtml(t("preview.pdfNoteItalic"))}" aria-label="${escapeHtml(t("preview.pdfNoteItalic"))}"><em>I</em></button>
      <button type="button" class="pdf-fmt-btn" data-fmt-cmd="underline" title="${escapeHtml(t("preview.pdfNoteUnderline"))}" aria-label="${escapeHtml(t("preview.pdfNoteUnderline"))}"><u>U</u></button>
      <button type="button" class="pdf-fmt-btn" data-fmt-cmd="strikeThrough" title="${escapeHtml(t("preview.pdfNoteStrike"))}" aria-label="${escapeHtml(t("preview.pdfNoteStrike"))}"><s>S</s></button>
      <label class="pdf-fmt-color-wrap" title="${escapeHtml(t("preview.pdfNoteTextColor"))}">
        <span class="pdf-fmt-color-letter">A</span>
        <input type="color" class="pdf-fmt-color-input" value="#1f2328" aria-label="${escapeHtml(t("preview.pdfNoteTextColor"))}" />
      </label>
    </div>
    <span class="pdf-toolbar-sep" aria-hidden="true"></span>
    <div class="pdf-fmt-group">
      <button type="button" class="pdf-fmt-btn" data-fmt-cmd="insertUnorderedList" title="${escapeHtml(t("preview.pdfNoteBullets"))}" aria-label="${escapeHtml(t("preview.pdfNoteBullets"))}">${svgIcon("listUl", 14)}</button>
      <button type="button" class="pdf-fmt-btn" data-fmt-cmd="insertOrderedList" title="${escapeHtml(t("preview.pdfNoteNumbered"))}" aria-label="${escapeHtml(t("preview.pdfNoteNumbered"))}">${svgIcon("listOl", 14)}</button>
    </div>
    <span class="pdf-toolbar-sep" aria-hidden="true"></span>
    <div class="pdf-fmt-swatches" role="group" aria-label="${escapeHtml(t("preview.pdfNoteColor"))}">
      ${PDF_NOTE_COLORS.map(
        (c) =>
          `<button type="button" class="pdf-color-swatch" data-note-swatch="${c.id}" style="background:${c.hex}" title="${escapeHtml(t(c.labelKey))}" aria-label="${escapeHtml(t(c.labelKey))}"></button>`
      ).join("")}
    </div>
    <span class="pdf-fmt-spacer"></span>
    <div class="pdf-fmt-group">
      <button type="button" class="pdf-fmt-btn is-danger" data-fmt-action="delete-note" title="${escapeHtml(t("preview.pdfNoteDelete"))}" aria-label="${escapeHtml(t("preview.pdfNoteDelete"))}">${svgIcon("trash", 14)}</button>
      <button type="button" class="pdf-fmt-btn" data-fmt-action="done-note" title="${escapeHtml(t("preview.pdfNoteDone"))}" aria-label="${escapeHtml(t("preview.pdfNoteDone"))}">${svgIcon("check", 14)}</button>
    </div>
  `;

  const searchBar = document.createElement("div");
  searchBar.className = "pdf-search-bar hidden";
  searchBar.innerHTML = `
    <span class="pdf-search-icon" aria-hidden="true">${svgIcon("search", 14)}</span>
    <input type="text" class="pdf-search-input" placeholder="${escapeHtml(t("preview.pdfSearchPlaceholder"))}" autocomplete="off" spellcheck="false" />
    <span class="pdf-search-count"></span>
    <button type="button" class="pdf-tool-btn pdf-search-prev" disabled title="${escapeHtml(t("preview.pdfSearchPrev"))}" aria-label="${escapeHtml(t("preview.pdfSearchPrev"))}">
      ${svgIcon("chevronUp", 14)}
    </button>
    <button type="button" class="pdf-tool-btn pdf-search-next" disabled title="${escapeHtml(t("preview.pdfSearchNext"))}" aria-label="${escapeHtml(t("preview.pdfSearchNext"))}">
      ${svgIcon("chevronDown", 14)}
    </button>
    <button type="button" class="pdf-tool-btn pdf-search-close" title="${escapeHtml(t("preview.pdfSearchClose"))}" aria-label="${escapeHtml(t("preview.pdfSearchClose"))}">
      ${svgIcon("x", 14)}
    </button>
  `;
  const searchInputEl = searchBar.querySelector(".pdf-search-input");
  const searchCountEl = searchBar.querySelector(".pdf-search-count");
  const searchPrevBtn = searchBar.querySelector(".pdf-search-prev");
  const searchNextBtn = searchBar.querySelector(".pdf-search-next");
  const searchCloseBtn = searchBar.querySelector(".pdf-search-close");

  const pdfBody = document.createElement("div");
  pdfBody.className = "pdf-body";

  const outlineSidebar = document.createElement("aside");
  outlineSidebar.className = "pdf-outline-sidebar hidden";
  outlineSidebar.setAttribute("aria-label", t("preview.pdfOutlineTitle"));
  outlineSidebar.innerHTML = `
    <div class="pdf-outline-header">
      <div class="pdf-sidebar-tabs" role="tablist">
        <button type="button" class="pdf-sidebar-tab is-active" data-sidebar-tab="outline" role="tab" aria-selected="true">
          ${escapeHtml(t("preview.pdfOutlineTitle"))}
        </button>
        <button type="button" class="pdf-sidebar-tab" data-sidebar-tab="annotations" role="tab" aria-selected="false">
          <span>${escapeHtml(t("preview.pdfAnnotationsTab"))}</span>
          <span class="pdf-sidebar-tab-badge">0</span>
        </button>
      </div>
      <button type="button" class="pdf-tool-btn pdf-outline-close" title="${escapeHtml(t("preview.pdfOutlineClose"))}" aria-label="${escapeHtml(t("preview.pdfOutlineClose"))}">
        ${svgIcon("x", 14)}
      </button>
    </div>
    <div class="pdf-sidebar-panel" data-sidebar-panel="outline">
      <div class="pdf-outline-tree" role="tree">
        <div class="pdf-sidebar-empty">${escapeHtml(t("preview.pdfOutlineUnavailable"))}</div>
      </div>
    </div>
    <div class="pdf-sidebar-panel hidden" data-sidebar-panel="annotations">
      <div class="pdf-annots-filters">
        <button type="button" class="pdf-annot-filter-btn is-active" data-annot-filter="all">${escapeHtml(t("preview.pdfFilterAll"))}</button>
        <button type="button" class="pdf-annot-filter-btn" data-annot-filter="bookmarks">${escapeHtml(t("preview.pdfFilterBookmarks"))}</button>
        <button type="button" class="pdf-annot-filter-btn" data-annot-filter="highlights">${escapeHtml(t("preview.pdfFilterHighlights"))}</button>
        <button type="button" class="pdf-annot-filter-btn" data-annot-filter="notes">${escapeHtml(t("preview.pdfFilterNotes"))}</button>
      </div>
      <div class="pdf-annots-list"></div>
    </div>
  `;
  const outlineTreeEl = outlineSidebar.querySelector(".pdf-outline-tree");
  const outlineCloseBtn = outlineSidebar.querySelector(".pdf-outline-close");
  const sidebarTabBtns = Array.from(outlineSidebar.querySelectorAll(".pdf-sidebar-tab"));
  const sidebarTabBadgeEl = outlineSidebar.querySelector(".pdf-sidebar-tab-badge");
  const sidebarPanelOutline = outlineSidebar.querySelector('[data-sidebar-panel="outline"]');
  const sidebarPanelAnnots = outlineSidebar.querySelector('[data-sidebar-panel="annotations"]');
  const annotFilterBtns = Array.from(outlineSidebar.querySelectorAll(".pdf-annot-filter-btn"));
  const annotsListEl = outlineSidebar.querySelector(".pdf-annots-list");

  const highlightPopover = document.createElement("div");
  highlightPopover.className = "pdf-highlight-popover hidden";

  const viewport = document.createElement("div");
  viewport.className = "pdf-viewport";
  viewport.innerHTML = `<div class="pdf-pages-container"><div class="empty-state"><p>${escapeHtml(t("preview.pdfRendering"))}</p></div></div>`;

  pdfBody.append(outlineSidebar, viewport);
  viewer.append(toolbar, noteFormatBar, searchBar, pdfBody, highlightPopover);
  body.appendChild(viewer);

  const pagesContainer = viewport.querySelector(".pdf-pages-container");
  const outlineBtn = toolbar.querySelector('[data-pdf-action="outline"]');
  const bookmarkBtn = toolbar.querySelector('[data-pdf-action="bookmark"]');
  const addNoteBtn = toolbar.querySelector('[data-pdf-action="add-note"]');
  const undoBtn = toolbar.querySelector('[data-pdf-action="undo"]');
  const redoBtn = toolbar.querySelector('[data-pdf-action="redo"]');
  const prevBtn = toolbar.querySelector('[data-pdf-action="prev"]');
  const nextBtn = toolbar.querySelector('[data-pdf-action="next"]');
  const pageInput = toolbar.querySelector(".pdf-page-input");
  const pageTotalEl = toolbar.querySelector(".pdf-page-total");
  const zoomLevelBtn = toolbar.querySelector(".pdf-zoom-level-btn");
  const searchBtn = toolbar.querySelector('[data-pdf-action="search"]');
  const fitWidthBtn = toolbar.querySelector('[data-pdf-action="fit-width"]');
  const fitHeightBtn = toolbar.querySelector('[data-pdf-action="fit-height"]');
  const captureBtn = toolbar.querySelector('[data-pdf-action="capture"]');
  const printBtn = toolbar.querySelector('[data-pdf-action="print"]');
  const fullscreenBtn = toolbar.querySelector('[data-pdf-action="fullscreen"]');

  const fmtFontSelect = noteFormatBar.querySelector('[data-fmt="fontName"]');
  const fmtSizeSelect = noteFormatBar.querySelector('[data-fmt="fontSize"]');
  const fmtColorInput = noteFormatBar.querySelector(".pdf-fmt-color-input");
  const fmtColorLetter = noteFormatBar.querySelector(".pdf-fmt-color-letter");
  const fmtCmdBtns = Array.from(noteFormatBar.querySelectorAll("[data-fmt-cmd]"));
  const fmtNoteSwatches = Array.from(noteFormatBar.querySelectorAll("[data-note-swatch]"));

  const MIN_SCALE = 0.25;
  const MAX_SCALE = 20.0;
  const MAX_CANVAS_DIM = 4096;
  const MAX_CANVAS_PIXELS = 12 * 1024 * 1024;
  const HD_TILE_MARGIN = 140;
  const HD_TILE_MAX_DIM = 6144;

  let destroyed = false;
  let pdfDoc = null;
  let numPages = 0;
  let currentPage = 1;
  let scale = 1.0;
  let defaultFitMode = "width"; // "width" | "height"
  let fitMode = "width"; // "width" | "height" | "custom"
  let rotation = 0; // 0 | 90 | 180 | 270
  let renderGeneration = 0;
  let pageSlots = [];
  let pageMeta = []; // { baseWidth, baseHeight } per page index (0-based)
  let activeRenderTasks = new Map(); // pageNum -> RenderTask
  let activeTileTasks = new Map(); // pageNum -> RenderTask (HiDPI viewport tile)
  let hdTileState = new Map(); // pageNum -> { gen, left, top, right, bottom }
  let hdTileTimer = null;
  let activeTextTasks = new Map(); // pageNum -> TextLayerRenderTask
  let renderedGeneration = new Map(); // pageNum -> generation (canvas rendered)
  let renderedHeavyGeneration = new Map(); // pageNum -> generation (text + links rendered)
  let inFlightCanvasGen = new Map(); // pageNum -> generation currently rendering canvas
  let inFlightHeavyGen = new Map(); // pageNum -> generation currently rendering text/links
  let isFastKeyScrolling = false;
  let hydrateHeavyTimer = null;
  let bgPrerenderTimer = null;
  let bgPrerenderToken = 0;
  let io = null;
  let ro = null;
  let scrollRaf = null;
  let resizeTimer = null;
  let ignoreScrollUntil = 0;
  let pendingScrollTargetPage = null;
  let pendingScrollFinishTimer = null;
  let docKey = null;
  let hasUserNavigated = false;
  let resumeCalloutEl = null;
  let resumeAutoHideTimer = null;
  let resumeSavedPage = null;
  let hasOutline = false;
  let outlineOpen = false;
  let activeSidebarTab = "outline"; // "outline" | "annotations"
  let activeAnnotFilter = "all"; // "all" | "bookmarks" | "highlights" | "notes"
  let outlineEntries = []; // { rowEl, pageEl, dest, pageNum }
  let maximizedByFullscreen = false;
  let isCapturing = false;

  // Local PDF Annotations state (bookmarks, highlights, sticky notes)
  let annotations = emptyPdfAnnotations();
  let undoStack = [];
  let redoStack = [];
  const MAX_ANNOT_HISTORY = 60;
  let noteEditSnapshotSaved = false;
  let activeHighlightColor = PDF_HIGHLIGHT_COLORS[0].hex;
  let activeNoteColor = PDF_NOTE_COLORS[0].id;
  let isPlacingNote = false;
  let activeNoteId = null;
  let savedNoteRange = null;
  let noteSaveTimer = null;
  let selectionPopoverTimer = null;
  let activePopoverMode = null; // null | "selection" | "highlight"
  let activePopoverHighlightId = null;

  const cloneAnnotations = (data) => JSON.parse(JSON.stringify(data));

  const syncUndoRedoUI = () => {
    if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
  };

  const pushUndoSnapshot = () => {
    undoStack.push(cloneAnnotations(annotations));
    if (undoStack.length > MAX_ANNOT_HISTORY) {
      undoStack.shift();
    }
    redoStack = [];
    syncUndoRedoUI();
  };

  const applyAnnotationsSnapshot = (snapshot) => {
    clearTimeout(noteSaveTimer);
    noteSaveTimer = null;
    if (activeNoteId) {
      activeNoteId = null;
      savedNoteRange = null;
      noteEditSnapshotSaved = false;
      noteFormatBar.classList.add("hidden");
    }
    hideHighlightPopover();
    annotations = normalizePdfAnnotationsData(snapshot);
    persistAnnotations();
    renderAllPagesAnnotations();
    renderAnnotationsSidebar();
    syncBookmarkBtnUI();
    syncUndoRedoUI();
  };

  const undoAnnotations = () => {
    if (undoStack.length === 0) return false;
    redoStack.push(cloneAnnotations(annotations));
    if (redoStack.length > MAX_ANNOT_HISTORY) redoStack.shift();
    const prev = undoStack.pop();
    applyAnnotationsSnapshot(prev);
    return true;
  };

  const redoAnnotations = () => {
    if (redoStack.length === 0) return false;
    undoStack.push(cloneAnnotations(annotations));
    if (undoStack.length > MAX_ANNOT_HISTORY) undoStack.shift();
    const next = redoStack.pop();
    applyAnnotationsSnapshot(next);
    return true;
  };

  const persistAnnotations = () => {
    if (!docKey) return;
    savePdfAnnotations(docKey, annotations);
  };

  const toUnrotatedNorm = (nx, ny, rot) => {
    const r = ((rot % 360) + 360) % 360;
    if (r === 90) return { x: ny, y: 1 - nx };
    if (r === 180) return { x: 1 - nx, y: 1 - ny };
    if (r === 270) return { x: 1 - ny, y: nx };
    return { x: nx, y: ny };
  };

  const fromUnrotatedNorm = (ux, uy, rot) => {
    const r = ((rot % 360) + 360) % 360;
    if (r === 90) return { x: 1 - uy, y: ux };
    if (r === 180) return { x: 1 - ux, y: 1 - uy };
    if (r === 270) return { x: uy, y: 1 - ux };
    return { x: ux, y: uy };
  };

  const rectToUnrotatedNorm = (rect, rot) => {
    const p1 = toUnrotatedNorm(rect.x, rect.y, rot);
    const p2 = toUnrotatedNorm(rect.x + rect.w, rect.y + rect.h, rot);
    const minX = Math.max(0, Math.min(1, Math.min(p1.x, p2.x)));
    const minY = Math.max(0, Math.min(1, Math.min(p1.y, p2.y)));
    const maxX = Math.max(0, Math.min(1, Math.max(p1.x, p2.x)));
    const maxY = Math.max(0, Math.min(1, Math.max(p1.y, p2.y)));
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  };

  const rectFromUnrotatedNorm = (rect, rot) => {
    const p1 = fromUnrotatedNorm(rect.x, rect.y, rot);
    const p2 = fromUnrotatedNorm(rect.x + rect.w, rect.y + rect.h, rot);
    const minX = Math.min(p1.x, p2.x);
    const minY = Math.min(p1.y, p2.y);
    const maxX = Math.max(p1.x, p2.x);
    const maxY = Math.max(p1.y, p2.y);
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  };

  const isPageBookmarked = (pageNum) =>
    annotations.bookmarks.some((b) => b.page === pageNum);

  const syncBookmarkBtnUI = () => {
    const bookmarked = isPageBookmarked(currentPage);
    bookmarkBtn.innerHTML = svgIcon(bookmarked ? "bookmarkFilled" : "bookmark", 15);
    bookmarkBtn.classList.toggle("is-active", bookmarked);
    const label = t(bookmarked ? "preview.pdfRemoveBookmark" : "preview.pdfBookmarkPage");
    bookmarkBtn.title = label;
    bookmarkBtn.setAttribute("aria-label", label);
  };

  const setPlacingNote = (placing) => {
    isPlacingNote = Boolean(placing);
    viewer.classList.toggle("is-placing-note", isPlacingNote);
    addNoteBtn.classList.toggle("is-active", isPlacingNote);
    if (isPlacingNote) {
      hideHighlightPopover();
      closeActiveNoteEditor();
      showToast(t("preview.pdfPlaceNoteHint"), "info");
    }
  };

  const setSidebarTab = (tab) => {
    activeSidebarTab = tab === "annotations" ? "annotations" : "outline";
    for (const btn of sidebarTabBtns) {
      const isAct = btn.dataset.sidebarTab === activeSidebarTab;
      btn.classList.toggle("is-active", isAct);
      btn.setAttribute("aria-selected", String(isAct));
    }
    sidebarPanelOutline.classList.toggle("hidden", activeSidebarTab !== "outline");
    sidebarPanelAnnots.classList.toggle("hidden", activeSidebarTab !== "annotations");
  };

  const hideHighlightPopover = () => {
    clearTimeout(selectionPopoverTimer);
    selectionPopoverTimer = null;
    activePopoverMode = null;
    activePopoverHighlightId = null;
    highlightPopover.classList.add("hidden");
    highlightPopover.innerHTML = "";
  };

  const positionPopoverAboveClientRect = (clientRect) => {
    const viewerRect = viewer.getBoundingClientRect();
    const centerX = clientRect.left + clientRect.width / 2 - viewerRect.left;
    const topY = clientRect.top - viewerRect.top - 8;
    const clampedX = Math.max(130, Math.min(viewerRect.width - 130, centerX));
    const clampedY = Math.max(toolbar.offsetHeight + 44, topY);
    highlightPopover.style.left = `${Math.round(clampedX)}px`;
    highlightPopover.style.top = `${Math.round(clampedY)}px`;
  };

  const getPdfSelectionData = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const commonEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;
    if (!commonEl || !viewer.contains(commonEl)) return null;
    if (commonEl.closest(".pdf-sticky-note")) return null;
    const textLayer = commonEl.closest(".pdf-text-layer");
    const slot = commonEl.closest(".pdf-page-slot");
    if (!textLayer || !slot) return null;
    const pageNum = parseInt(slot.dataset.page, 10);
    if (!pageNum) return null;

    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (!text) return null;

    const slotRect = slot.getBoundingClientRect();
    if (slotRect.width <= 0 || slotRect.height <= 0) return null;

    const rawClientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width >= 1.5 && r.height >= 2
    );
    if (!rawClientRects.length) return null;

    const normRects = [];
    for (const r of rawClientRects) {
      const left = Math.max(slotRect.left, r.left);
      const top = Math.max(slotRect.top, r.top);
      const right = Math.min(slotRect.right, r.right);
      const bottom = Math.min(slotRect.bottom, r.bottom);
      if (right - left < 1 || bottom - top < 1) continue;
      const rotRect = {
        x: (left - slotRect.left) / slotRect.width,
        y: (top - slotRect.top) / slotRect.height,
        w: (right - left) / slotRect.width,
        h: (bottom - top) / slotRect.height,
      };
      normRects.push(rectToUnrotatedNorm(rotRect, rotation));
    }
    if (!normRects.length) return null;

    return {
      pageNum,
      text,
      rects: normRects,
      boundingRect: range.getBoundingClientRect(),
    };
  };

  const createHighlightFromSelection = (colorHex = activeHighlightColor) => {
    const data = getPdfSelectionData();
    if (!data) return false;
    pushUndoSnapshot();
    activeHighlightColor = colorHex;
    const hl = {
      id: `hl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      page: data.pageNum,
      color: colorHex,
      text: data.text.slice(0, 600),
      rects: data.rects,
      createdAt: Date.now(),
    };
    annotations.highlights.push(hl);
    persistAnnotations();
    renderPageAnnotations(data.pageNum);
    renderAnnotationsSidebar();
    window.getSelection()?.removeAllRanges();
    hideHighlightPopover();
    return true;
  };

  const showSelectionHighlightPopover = () => {
    if (destroyed || isPlacingNote) return;
    const data = getPdfSelectionData();
    if (!data) {
      if (activePopoverMode === "selection") hideHighlightPopover();
      return;
    }
    activePopoverMode = "selection";
    activePopoverHighlightId = null;
    highlightPopover.innerHTML = `
      <button type="button" class="pdf-hl-pop-btn" data-hl-pop="apply">
        ${svgIcon("highlighter", 14)}
        <span>${escapeHtml(t("preview.pdfHighlightBtn"))}</span>
        <span class="pdf-hl-pop-kbd">Ctrl+U</span>
      </button>
      <span class="pdf-hl-pop-sep" aria-hidden="true"></span>
      ${PDF_HIGHLIGHT_COLORS.map(
        (c) =>
          `<button type="button" class="pdf-color-swatch${c.hex === activeHighlightColor ? " is-selected" : ""}" data-hl-color="${c.hex}" style="background:${c.hex}" title="${escapeHtml(t(c.labelKey))}" aria-label="${escapeHtml(t(c.labelKey))}"></button>`
      ).join("")}
    `;
    highlightPopover.classList.remove("hidden");
    positionPopoverAboveClientRect(data.boundingRect);
  };

  const showExistingHighlightPopover = (hl, anchorRect) => {
    activePopoverMode = "highlight";
    activePopoverHighlightId = hl.id;
    highlightPopover.innerHTML = `
      ${PDF_HIGHLIGHT_COLORS.map(
        (c) =>
          `<button type="button" class="pdf-color-swatch${c.hex === hl.color ? " is-selected" : ""}" data-hl-recolor="${c.hex}" style="background:${c.hex}" title="${escapeHtml(t(c.labelKey))}" aria-label="${escapeHtml(t(c.labelKey))}"></button>`
      ).join("")}
      <span class="pdf-hl-pop-sep" aria-hidden="true"></span>
      <button type="button" class="pdf-hl-pop-btn is-danger" data-hl-pop="delete" title="${escapeHtml(t("preview.pdfDeleteHighlight"))}">
        ${svgIcon("trash", 14)}
        <span>${escapeHtml(t("common.delete"))}</span>
      </button>
    `;
    highlightPopover.classList.remove("hidden");
    positionPopoverAboveClientRect(anchorRect);
  };

  const getActiveNoteObj = () =>
    activeNoteId ? annotations.notes.find((n) => n.id === activeNoteId) || null : null;

  const getActiveNoteEditorEl = () =>
    activeNoteId
      ? viewer.querySelector(`.pdf-sticky-note[data-note-id="${CSS.escape(activeNoteId)}"] .pdf-sticky-note-editor`)
      : null;

  const syncFormatBarState = () => {
    const note = getActiveNoteObj();
    if (!note) return;
    for (const sw of fmtNoteSwatches) {
      sw.classList.toggle("is-selected", sw.dataset.noteSwatch === note.color);
    }
    for (const btn of fmtCmdBtns) {
      const cmd = btn.dataset.fmtCmd;
      try {
        btn.classList.toggle("is-active", Boolean(document.queryCommandState(cmd)));
      } catch {
        btn.classList.remove("is-active");
      }
    }
    try {
      const rawFont = (document.queryCommandValue("fontName") || "").replace(/["']/g, "").split(",")[0].trim();
      if (rawFont) {
        const matchOpt = Array.from(fmtFontSelect.options).find(
          (opt) => opt.value.toLowerCase() === rawFont.toLowerCase()
        );
        if (matchOpt) fmtFontSelect.value = matchOpt.value;
      }
    } catch {
      // ignore queryCommandValue errors
    }
  };

  const openNoteEditor = (noteId, { focus = true } = {}) => {
    if (activeNoteId && activeNoteId !== noteId) {
      const prevEl = viewer.querySelector(
        `.pdf-sticky-note[data-note-id="${CSS.escape(activeNoteId)}"]`
      );
      if (prevEl) prevEl.classList.remove("is-editing");
    }
    activeNoteId = noteId;
    noteEditSnapshotSaved = false;
    const note = getActiveNoteObj();
    if (!note) {
      closeActiveNoteEditor();
      return;
    }
    if (note.collapsed) {
      note.collapsed = false;
      persistAnnotations();
      renderPageAnnotations(note.page);
    }
    const noteEl = viewer.querySelector(
      `.pdf-sticky-note[data-note-id="${CSS.escape(noteId)}"]`
    );
    if (noteEl) {
      noteEl.classList.add("is-editing");
      const editorEl = noteEl.querySelector(".pdf-sticky-note-editor");
      if (focus && editorEl && document.activeElement !== editorEl) {
        editorEl.focus();
      }
    }
    noteFormatBar.classList.remove("hidden");
    syncFormatBarState();
  };

  const flushActiveNoteContent = () => {
    clearTimeout(noteSaveTimer);
    noteSaveTimer = null;
    const note = getActiveNoteObj();
    const editorEl = getActiveNoteEditorEl();
    if (!note || !editorEl) return;
    note.html = sanitizeNoteHtml(editorEl.innerHTML);
    note.updatedAt = Date.now();
    persistAnnotations();
    renderAnnotationsSidebar();
  };

  const closeActiveNoteEditor = () => {
    if (!activeNoteId) {
      noteFormatBar.classList.add("hidden");
      return;
    }
    flushActiveNoteContent();
    const prevEl = viewer.querySelector(
      `.pdf-sticky-note[data-note-id="${CSS.escape(activeNoteId)}"]`
    );
    if (prevEl) {
      prevEl.classList.remove("is-editing");
      const editorEl = prevEl.querySelector(".pdf-sticky-note-editor");
      if (editorEl && document.activeElement === editorEl) {
        editorEl.blur();
      }
    }
    activeNoteId = null;
    savedNoteRange = null;
    noteEditSnapshotSaved = false;
    noteFormatBar.classList.add("hidden");
  };

  const deleteNoteById = (noteId) => {
    const idx = annotations.notes.findIndex((n) => n.id === noteId);
    if (idx === -1) return;
    pushUndoSnapshot();
    const pageNum = annotations.notes[idx].page;
    if (activeNoteId === noteId) {
      activeNoteId = null;
      savedNoteRange = null;
      noteEditSnapshotSaved = false;
      noteFormatBar.classList.add("hidden");
    }
    annotations.notes.splice(idx, 1);
    persistAnnotations();
    renderPageAnnotations(pageNum);
    renderAnnotationsSidebar();
  };

  const deleteHighlightById = (hlId) => {
    const idx = annotations.highlights.findIndex((h) => h.id === hlId);
    if (idx === -1) return;
    pushUndoSnapshot();
    const pageNum = annotations.highlights[idx].page;
    annotations.highlights.splice(idx, 1);
    persistAnnotations();
    renderPageAnnotations(pageNum);
    renderAnnotationsSidebar();
    if (activePopoverHighlightId === hlId) hideHighlightPopover();
  };

  const toggleBookmarkOnPage = (pageNum = currentPage) => {
    if (!pageNum || pageNum < 1 || pageNum > numPages) return;
    pushUndoSnapshot();
    const idx = annotations.bookmarks.findIndex((b) => b.page === pageNum);
    if (idx >= 0) {
      annotations.bookmarks.splice(idx, 1);
    } else {
      annotations.bookmarks.push({ page: pageNum, createdAt: Date.now() });
      annotations.bookmarks.sort((a, b) => a.page - b.page);
    }
    persistAnnotations();
    syncBookmarkBtnUI();
    renderPageAnnotations(pageNum);
    renderAnnotationsSidebar();
  };

  const createStickyNoteAt = (pageNum, clientX, clientY, customWidth = PDF_NOTE_DEFAULT_WIDTH) => {
    const slot = pageSlots[pageNum - 1];
    if (!slot) return;
    const slotRect = slot.getBoundingClientRect();
    if (slotRect.width <= 0 || slotRect.height <= 0) return;
    pushUndoSnapshot();
    const rotX = Math.max(0.02, Math.min(0.92, (clientX - slotRect.left) / slotRect.width));
    const rotY = Math.max(0.02, Math.min(0.92, (clientY - slotRect.top) / slotRect.height));
    const unrot = toUnrotatedNorm(rotX, rotY, rotation);
    const clampedWidth = Math.max(
      PDF_NOTE_MIN_WIDTH,
      Math.min(PDF_NOTE_MAX_WIDTH, Math.round(customWidth || PDF_NOTE_DEFAULT_WIDTH))
    );
    const note = {
      id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      page: pageNum,
      x: Math.max(0.01, Math.min(0.95, unrot.x)),
      y: Math.max(0.01, Math.min(0.95, unrot.y)),
      width: clampedWidth,
      color: activeNoteColor,
      html: "",
      collapsed: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    annotations.notes.push(note);
    persistAnnotations();
    setPlacingNote(false);
    renderPageAnnotations(pageNum);
    renderAnnotationsSidebar();
    requestAnimationFrame(() => openNoteEditor(note.id, { focus: true }));
  };

  const renderPageAnnotations = (pageNum) => {
    const slot = pageSlots[pageNum - 1];
    if (!slot) return;

    // 1. Bookmark ribbon
    let ribbon = slot.querySelector(".pdf-page-bookmark-ribbon");
    if (isPageBookmarked(pageNum)) {
      if (!ribbon) {
        ribbon = document.createElement("div");
        ribbon.className = "pdf-page-bookmark-ribbon";
        ribbon.innerHTML = svgIcon("bookmarkFilled", 12);
        slot.appendChild(ribbon);
      }
    } else if (ribbon) {
      ribbon.remove();
    }

    // 2. Highlights layer
    slot.querySelector(".pdf-highlights-layer")?.remove();
    const pageHighlights = annotations.highlights.filter((h) => h.page === pageNum);
    if (pageHighlights.length > 0) {
      const hlLayer = document.createElement("div");
      hlLayer.className = "pdf-highlights-layer";
      for (const hl of pageHighlights) {
        for (const uRect of hl.rects) {
          const r = rectFromUnrotatedNorm(uRect, rotation);
          const div = document.createElement("div");
          div.className = "pdf-highlight-rect";
          div.dataset.hlId = hl.id;
          div.style.left = `${(r.x * 100).toFixed(3)}%`;
          div.style.top = `${(r.y * 100).toFixed(3)}%`;
          div.style.width = `${(r.w * 100).toFixed(3)}%`;
          div.style.height = `${(r.h * 100).toFixed(3)}%`;
          div.style.backgroundColor = hl.color;
          div.addEventListener("click", (e) => {
            if (isPlacingNote) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) return;
            e.stopPropagation();
            showExistingHighlightPopover(hl, div.getBoundingClientRect());
          });
          hlLayer.appendChild(div);
        }
      }
      slot.appendChild(hlLayer);
    }

    // 3. Sticky notes layer
    slot.querySelector(".pdf-notes-layer")?.remove();
    const pageNotes = annotations.notes.filter((n) => n.page === pageNum);
    if (pageNotes.length > 0) {
      const notesLayer = document.createElement("div");
      notesLayer.className = "pdf-notes-layer";

      for (const note of pageNotes) {
        const pos = fromUnrotatedNorm(note.x, note.y, rotation);
        const noteEl = document.createElement("div");
        noteEl.className = "pdf-sticky-note";
        if (note.collapsed) noteEl.classList.add("is-collapsed");
        if (note.id === activeNoteId) noteEl.classList.add("is-editing");
        noteEl.dataset.noteId = note.id;
        noteEl.dataset.noteColor = note.color;
        noteEl.style.left = `${(pos.x * 100).toFixed(3)}%`;
        noteEl.style.top = `${(pos.y * 100).toFixed(3)}%`;
        if (!note.collapsed) {
          noteEl.style.width = `${note.width || PDF_NOTE_DEFAULT_WIDTH}px`;
        }

        const pinIcon = document.createElement("span");
        pinIcon.className = "pdf-sticky-note-pin-icon";
        pinIcon.innerHTML = svgIcon("stickyNote", 15);
        pinIcon.title = t("preview.pdfNoteExpand");

        const bar = document.createElement("div");
        bar.className = "pdf-sticky-note-bar";
        bar.innerHTML = `
          <span class="pdf-sticky-note-grip">${svgIcon("stickyNote", 11)} ${escapeHtml(t("preview.pdfNoteLabel"))}</span>
          <div class="pdf-sticky-note-actions">
            <button type="button" class="pdf-sticky-note-btn" data-note-act="collapse" title="${escapeHtml(t("preview.pdfNoteCollapse"))}" aria-label="${escapeHtml(t("preview.pdfNoteCollapse"))}">${svgIcon("minus", 11)}</button>
            <button type="button" class="pdf-sticky-note-btn" data-note-act="delete" title="${escapeHtml(t("preview.pdfNoteDelete"))}" aria-label="${escapeHtml(t("preview.pdfNoteDelete"))}">${svgIcon("x", 11)}</button>
          </div>
        `;

        const editor = document.createElement("div");
        editor.className = "pdf-sticky-note-editor";
        editor.contentEditable = "true";
        editor.spellcheck = true;
        editor.setAttribute("data-placeholder", t("preview.pdfNotePlaceholder"));
        editor.innerHTML = sanitizeNoteHtml(note.html);

        // Expand collapsed note on click
        noteEl.addEventListener("click", (e) => {
          e.stopPropagation();
          if (note.collapsed) {
            note.collapsed = false;
            persistAnnotations();
            renderPageAnnotations(note.page);
            requestAnimationFrame(() => openNoteEditor(note.id, { focus: true }));
          }
        });

        // Collapse / Delete buttons
        bar.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-note-act]");
          if (!btn) return;
          e.stopPropagation();
          const act = btn.dataset.noteAct;
          if (act === "delete") {
            deleteNoteById(note.id);
          } else if (act === "collapse") {
            if (activeNoteId === note.id) closeActiveNoteEditor();
            note.collapsed = true;
            persistAnnotations();
            renderPageAnnotations(note.page);
          }
        });

        // Dragging note by header bar
        bar.addEventListener("pointerdown", (e) => {
          if (e.target.closest("[data-note-act]")) return;
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const slotRect = slot.getBoundingClientRect();
          const noteRect = noteEl.getBoundingClientRect();
          const offsetX = e.clientX - noteRect.left;
          const offsetY = e.clientY - noteRect.top;
          let moved = false;

          const onMove = (ev) => {
            if (!moved) {
              moved = true;
              pushUndoSnapshot();
            }
            const nx = Math.max(
              0.01,
              Math.min(0.95, (ev.clientX - offsetX - slotRect.left) / slotRect.width)
            );
            const ny = Math.max(
              0.01,
              Math.min(0.95, (ev.clientY - offsetY - slotRect.top) / slotRect.height)
            );
            noteEl.style.left = `${(nx * 100).toFixed(3)}%`;
            noteEl.style.top = `${(ny * 100).toFixed(3)}%`;
            const unrot = toUnrotatedNorm(nx, ny, rotation);
            note.x = Math.max(0.01, Math.min(0.95, unrot.x));
            note.y = Math.max(0.01, Math.min(0.95, unrot.y));
          };

          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (moved) {
              note.updatedAt = Date.now();
              persistAnnotations();
            }
          };

          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });

        // Right-edge resize handle for adjusting post-it width freely
        const resizeHandle = document.createElement("div");
        resizeHandle.className = "pdf-sticky-note-resize-handle";
        resizeHandle.title = t("preview.pdfNoteResizeWidth");
        resizeHandle.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const startX = e.clientX;
          const startWidth = noteEl.getBoundingClientRect().width || note.width || PDF_NOTE_DEFAULT_WIDTH;
          let resized = false;

          const onMove = (ev) => {
            if (!resized && Math.abs(ev.clientX - startX) >= 2) {
              resized = true;
              pushUndoSnapshot();
            }
            const nextW = Math.max(
              PDF_NOTE_MIN_WIDTH,
              Math.min(PDF_NOTE_MAX_WIDTH, Math.round(startWidth + (ev.clientX - startX)))
            );
            noteEl.style.width = `${nextW}px`;
            note.width = nextW;
          };

          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (resized) {
              note.updatedAt = Date.now();
              persistAnnotations();
            }
          };

          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });

        // Editor focus, input, and selection tracking
        editor.addEventListener("focus", () => {
          hideHighlightPopover();
          openNoteEditor(note.id, { focus: false });
        });

        editor.addEventListener("input", () => {
          if (!noteEditSnapshotSaved) {
            noteEditSnapshotSaved = true;
            pushUndoSnapshot();
          }
          clearTimeout(noteSaveTimer);
          noteSaveTimer = setTimeout(() => {
            noteSaveTimer = null;
            note.html = sanitizeNoteHtml(editor.innerHTML);
            note.updatedAt = Date.now();
            persistAnnotations();
            renderAnnotationsSidebar();
          }, 250);
          syncFormatBarState();
        });

        const captureEditorSelection = () => {
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
            savedNoteRange = sel.getRangeAt(0).cloneRange();
            syncFormatBarState();
          }
        };
        editor.addEventListener("keyup", captureEditorSelection);
        editor.addEventListener("mouseup", captureEditorSelection);

        noteEl.append(pinIcon, bar, editor, resizeHandle);
        notesLayer.appendChild(noteEl);
      }

      slot.appendChild(notesLayer);
    }
  };

  const renderAllPagesAnnotations = () => {
    for (let p = 1; p <= numPages; p++) {
      renderPageAnnotations(p);
    }
  };

  const renderAnnotationsSidebar = () => {
    const bCount = annotations.bookmarks.length;
    const hCount = annotations.highlights.length;
    const nCount = annotations.notes.length;
    const total = bCount + hCount + nCount;
    sidebarTabBadgeEl.textContent = String(total);

    for (const btn of annotFilterBtns) {
      const f = btn.dataset.annotFilter;
      btn.classList.toggle("is-active", f === activeAnnotFilter);
      if (f === "all") btn.textContent = `${t("preview.pdfFilterAll")} (${total})`;
      else if (f === "bookmarks") btn.textContent = `${t("preview.pdfFilterBookmarks")} (${bCount})`;
      else if (f === "highlights") btn.textContent = `${t("preview.pdfFilterHighlights")} (${hCount})`;
      else if (f === "notes") btn.textContent = `${t("preview.pdfFilterNotes")} (${nCount})`;
    }

    const items = [];
    if (activeAnnotFilter === "all" || activeAnnotFilter === "bookmarks") {
      for (const b of annotations.bookmarks) {
        items.push({ type: "bookmark", page: b.page, createdAt: b.createdAt, data: b });
      }
    }
    if (activeAnnotFilter === "all" || activeAnnotFilter === "highlights") {
      for (const h of annotations.highlights) {
        items.push({ type: "highlight", page: h.page, createdAt: h.createdAt, data: h });
      }
    }
    if (activeAnnotFilter === "all" || activeAnnotFilter === "notes") {
      for (const n of annotations.notes) {
        items.push({ type: "note", page: n.page, createdAt: n.createdAt, data: n });
      }
    }

    items.sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);

    annotsListEl.innerHTML = "";
    if (items.length === 0) {
      annotsListEl.innerHTML = `<div class="pdf-sidebar-empty">${escapeHtml(t("preview.pdfAnnotationsEmpty"))}</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "pdf-annot-item";

      if (item.type === "bookmark") {
        row.innerHTML = `
          <span class="pdf-annot-item-icon is-bookmark">${svgIcon("bookmarkFilled", 13)}</span>
          <div class="pdf-annot-item-body">
            <div class="pdf-annot-item-meta">
              <span>${escapeHtml(t("preview.pdfBookmarkLabel"))}</span>
              <span>${escapeHtml(t("preview.pdfPageShort", { page: item.page }))}</span>
            </div>
          </div>
          <button type="button" class="pdf-annot-item-del" title="${escapeHtml(t("common.delete"))}" aria-label="${escapeHtml(t("common.delete"))}">${svgIcon("trash", 12)}</button>
        `;
        row.addEventListener("click", (e) => {
          if (e.target.closest(".pdf-annot-item-del")) {
            e.stopPropagation();
            toggleBookmarkOnPage(item.page);
            return;
          }
          goToPage(item.page);
        });
      } else if (item.type === "highlight") {
        const hl = item.data;
        row.innerHTML = `
          <span class="pdf-annot-item-icon"><span class="pdf-annot-item-swatch" style="background:${escapeHtml(hl.color)}"></span></span>
          <div class="pdf-annot-item-body">
            <div class="pdf-annot-item-meta">
              <span>${escapeHtml(t("preview.pdfHighlightLabel"))}</span>
              <span>${escapeHtml(t("preview.pdfPageShort", { page: item.page }))}</span>
            </div>
            <div class="pdf-annot-item-text">${escapeHtml(hl.text || "—")}</div>
          </div>
          <button type="button" class="pdf-annot-item-del" title="${escapeHtml(t("common.delete"))}" aria-label="${escapeHtml(t("common.delete"))}">${svgIcon("trash", 12)}</button>
        `;
        row.addEventListener("click", (e) => {
          if (e.target.closest(".pdf-annot-item-del")) {
            e.stopPropagation();
            deleteHighlightById(hl.id);
            return;
          }
          goToPage(item.page);
          setTimeout(() => {
            const rects = viewer.querySelectorAll(
              `.pdf-highlight-rect[data-hl-id="${CSS.escape(hl.id)}"]`
            );
            rects.forEach((r) => {
              r.classList.remove("is-pulsing");
              void r.offsetWidth;
              r.classList.add("is-pulsing");
            });
          }, 260);
        });
      } else if (item.type === "note") {
        const note = item.data;
        const colorObj = PDF_NOTE_COLORS.find((c) => c.id === note.color) || PDF_NOTE_COLORS[0];
        const previewText = extractPlainTextFromHtml(note.html) || t("preview.pdfNoteEmptyPreview");
        row.innerHTML = `
          <span class="pdf-annot-item-icon"><span class="pdf-annot-item-swatch" style="background:${colorObj.hex}"></span></span>
          <div class="pdf-annot-item-body">
            <div class="pdf-annot-item-meta">
              <span>${escapeHtml(t("preview.pdfNoteLabel"))}</span>
              <span>${escapeHtml(t("preview.pdfPageShort", { page: item.page }))}</span>
            </div>
            <div class="pdf-annot-item-text">${escapeHtml(previewText)}</div>
          </div>
          <button type="button" class="pdf-annot-item-del" title="${escapeHtml(t("common.delete"))}" aria-label="${escapeHtml(t("common.delete"))}">${svgIcon("trash", 12)}</button>
        `;
        row.addEventListener("click", (e) => {
          if (e.target.closest(".pdf-annot-item-del")) {
            e.stopPropagation();
            deleteNoteById(note.id);
            return;
          }
          goToPage(item.page);
          setTimeout(() => {
            openNoteEditor(note.id, { focus: true });
            const noteEl = viewer.querySelector(
              `.pdf-sticky-note[data-note-id="${CSS.escape(note.id)}"]`
            );
            if (noteEl) {
              noteEl.classList.remove("is-pulsing");
              void noteEl.offsetWidth;
              noteEl.classList.add("is-pulsing");
            }
          }, 260);
        });
      }

      frag.appendChild(row);
    }
    annotsListEl.appendChild(frag);
  };

  // Populate installed system fonts in the note format bar
  loadSystemFonts().then((fonts) => {
    if (destroyed) return;
    fmtFontSelect.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const fontName of fonts) {
      const opt = document.createElement("option");
      opt.value = fontName;
      opt.textContent = fontName;
      opt.style.fontFamily = `"${fontName}", sans-serif`;
      if (fontName === "Segoe UI Variable" || fontName === "Segoe UI") {
        opt.selected = true;
      }
      frag.appendChild(opt);
    }
    fmtFontSelect.appendChild(frag);
  });

  // Damped reading progress bar state
  const progressWrapEl = $("preview-pdf-progress");
  const progressFillEl = $("preview-pdf-progress-fill");
  const progressPctEl = $("preview-pdf-progress-pct");
  const toolbarProgressWrapEl = toolbar.querySelector(".pdf-toolbar-progress");
  const toolbarProgressFillEl = toolbarProgressWrapEl?.querySelector(".preview-pdf-progress-fill");
  const toolbarProgressPctEl = toolbarProgressWrapEl?.querySelector(".preview-pdf-progress-pct");
  let displayedProgressPct = 0;
  let targetProgressPct = 0;
  let progressRaf = null;
  let progressLastTs = 0;
  let progressSaveTimer = null;

  const paintProgressUI = (pct) => {
    const clamped = Math.max(0, Math.min(100, pct));
    const rounded = Math.round(clamped);
    const widthStr = `${clamped.toFixed(2)}%`;
    const pctText = `${rounded}%`;
    const ariaVal = String(rounded);
    if (progressFillEl) progressFillEl.style.width = widthStr;
    if (progressPctEl) progressPctEl.textContent = pctText;
    if (progressWrapEl) progressWrapEl.setAttribute("aria-valuenow", ariaVal);
    if (toolbarProgressFillEl) toolbarProgressFillEl.style.width = widthStr;
    if (toolbarProgressPctEl) toolbarProgressPctEl.textContent = pctText;
    if (toolbarProgressWrapEl) toolbarProgressWrapEl.setAttribute("aria-valuenow", ariaVal);
  };

  const computeScrollProgressPct = () => {
    if (!numPages || !pageSlots.length) return 0;
    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (maxScroll <= 1) return 100;
    return Math.max(0, Math.min(100, (viewport.scrollTop / maxScroll) * 100));
  };

  const stepProgressAnimation = (ts) => {
    progressRaf = null;
    if (destroyed) return;
    const dt = progressLastTs ? Math.min(0.05, Math.max(0.001, (ts - progressLastTs) / 1000)) : 0.016;
    progressLastTs = ts;
    const diff = targetProgressPct - displayedProgressPct;
    if (Math.abs(diff) <= 0.06) {
      displayedProgressPct = targetProgressPct;
      paintProgressUI(displayedProgressPct);
      progressLastTs = 0;
      return;
    }
    // Exponential damping so the bar & percentage glide 1% by 1% smoothly as you scroll
    const alpha = 1 - Math.exp(-dt * 11);
    displayedProgressPct += diff * alpha;
    paintProgressUI(displayedProgressPct);
    progressRaf = requestAnimationFrame(stepProgressAnimation);
  };

  const syncScrollProgress = (immediate = false) => {
    if (destroyed) return;
    targetProgressPct = computeScrollProgressPct();
    if (immediate) {
      if (progressRaf) {
        cancelAnimationFrame(progressRaf);
        progressRaf = null;
      }
      progressLastTs = 0;
      displayedProgressPct = targetProgressPct;
      paintProgressUI(displayedProgressPct);
      return;
    }
    if (!progressRaf) {
      progressLastTs = 0;
      progressRaf = requestAnimationFrame(stepProgressAnimation);
    }
  };

  // Custom PDF Search state
  let searchOpen = false;
  let searchQuery = "";
  let searchMatches = []; // { pageNum, pageMatchIdx }
  let searchActiveIndex = -1;
  let searchDebounceTimer = null;
  let searchRunToken = 0;
  let searchPageTexts = null; // Map<pageNum, string>

  const normalizeWithIndexMap = (str) => {
    let norm = "";
    const map = [];
    for (let i = 0; i < str.length; i++) {
      const stripped = str[i]
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      for (let j = 0; j < stripped.length; j++) {
        norm += stripped[j];
        map.push(i);
      }
    }
    return { norm, map };
  };

  const normalizeQuery = (q) =>
    (q || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

  const clearSlotHighlights = (slot) => {
    const textLayer = slot?.querySelector(".pdf-text-layer");
    if (!textLayer) return;
    const spans = textLayer.querySelectorAll("span");
    for (const span of spans) {
      if (span.dataset.origText !== undefined) {
        span.textContent = span.dataset.origText;
      }
    }
  };

  const applySearchHighlightsToSlot = (pageNum) => {
    const slot = pageSlots[pageNum - 1];
    if (!slot) return;
    const textLayer = slot.querySelector(".pdf-text-layer");
    if (!textLayer) return;

    const normQ = normalizeQuery(searchQuery);
    if (!searchOpen || !normQ) {
      clearSlotHighlights(slot);
      return;
    }

    const activeMatch =
      searchActiveIndex >= 0 && searchActiveIndex < searchMatches.length
        ? searchMatches[searchActiveIndex]
        : null;
    let pageMatchCounter = 0;
    const spans = textLayer.querySelectorAll("span");

    for (const span of spans) {
      if (span.dataset.origText === undefined) {
        span.dataset.origText = span.textContent || "";
      }
      const orig = span.dataset.origText;
      if (!orig) continue;
      const { norm, map } = normalizeWithIndexMap(orig);
      if (!norm.includes(normQ)) {
        if (span.querySelector("mark")) {
          span.textContent = orig;
        }
        continue;
      }

      const frag = document.createDocumentFragment();
      let cursor = 0;
      let pos = 0;
      while (pos <= norm.length - normQ.length) {
        const idx = norm.indexOf(normQ, pos);
        if (idx === -1) break;
        const origStart = map[idx];
        const origEnd = (map[idx + normQ.length - 1] ?? origStart) + 1;
        if (origStart > cursor) {
          frag.appendChild(document.createTextNode(orig.slice(cursor, origStart)));
        }
        const mark = document.createElement("mark");
        const isCurrent =
          activeMatch &&
          activeMatch.pageNum === pageNum &&
          activeMatch.pageMatchIdx === pageMatchCounter;
        mark.className = isCurrent ? "pdf-search-highlight is-current" : "pdf-search-highlight";
        mark.textContent = orig.slice(origStart, origEnd);
        frag.appendChild(mark);
        pageMatchCounter += 1;
        cursor = origEnd;
        pos = idx + normQ.length;
      }
      if (cursor < orig.length) {
        frag.appendChild(document.createTextNode(orig.slice(cursor)));
      }
      span.textContent = "";
      span.appendChild(frag);
    }
  };

  const refreshAllRenderedHighlights = () => {
    for (let p = 1; p <= numPages; p++) {
      applySearchHighlightsToSlot(p);
    }
  };

  const updateSearchUI = () => {
    const hasQuery = Boolean(normalizeQuery(searchQuery));
    const total = searchMatches.length;
    if (!hasQuery) {
      searchCountEl.textContent = "";
      searchCountEl.classList.remove("is-empty");
    } else if (total === 0) {
      searchCountEl.textContent = t("preview.pdfSearchNoResults");
      searchCountEl.classList.add("is-empty");
    } else {
      searchCountEl.textContent = `${searchActiveIndex + 1} / ${total}`;
      searchCountEl.classList.remove("is-empty");
    }
    searchPrevBtn.disabled = total === 0;
    searchNextBtn.disabled = total === 0;
    searchBtn.classList.toggle("is-active", searchOpen);
  };

  const ensureSearchTextsLoaded = async () => {
    if (searchPageTexts || !pdfDoc) return;
    const map = new Map();
    for (let p = 1; p <= numPages; p++) {
      if (destroyed) return;
      try {
        const page = await pdfDoc.getPage(p);
        if (destroyed) return;
        const tc = await page.getTextContent();
        const items = Array.isArray(tc?.items) ? tc.items : [];
        // Keep per-item array so match indices align with text layer spans
        map.set(p, items.map((it) => (typeof it?.str === "string" ? it.str : "")));
      } catch {
        map.set(p, []);
      }
    }
    if (!destroyed) {
      searchPageTexts = map;
    }
  };

  const goToSearchMatch = async (index) => {
    if (!searchMatches.length) return;
    const total = searchMatches.length;
    searchActiveIndex = ((index % total) + total) % total;
    updateSearchUI();
    const match = searchMatches[searchActiveIndex];
    if (!match) return;

    if (match.pageNum !== currentPage) {
      goToPage(match.pageNum, { behavior: "auto" });
    }
    await renderPage(match.pageNum, { forceHeavyLayers: true });
    if (destroyed) return;
    refreshAllRenderedHighlights();

    const slot = pageSlots[match.pageNum - 1];
    const currentMark = slot?.querySelector(".pdf-search-highlight.is-current");
    if (currentMark) {
      const markRect = currentMark.getBoundingClientRect();
      const vpRect = viewport.getBoundingClientRect();
      const targetTop =
        viewport.scrollTop + (markRect.top - vpRect.top) - Math.round(viewport.clientHeight * 0.42);
      viewport.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
    }
  };

  const runSearch = async (query, { jumpToNearest = true } = {}) => {
    const token = ++searchRunToken;
    searchQuery = query;
    const normQ = normalizeQuery(query);
    if (!normQ) {
      searchMatches = [];
      searchActiveIndex = -1;
      refreshAllRenderedHighlights();
      updateSearchUI();
      return;
    }

    await ensureSearchTextsLoaded();
    if (destroyed || token !== searchRunToken || !searchPageTexts) return;

    const matches = [];
    for (let p = 1; p <= numPages; p++) {
      const itemStrs = searchPageTexts.get(p) || [];
      let pageMatchIdx = 0;
      for (const str of itemStrs) {
        if (!str) continue;
        const { norm } = normalizeWithIndexMap(str);
        let pos = 0;
        while (pos <= norm.length - normQ.length) {
          const idx = norm.indexOf(normQ, pos);
          if (idx === -1) break;
          matches.push({ pageNum: p, pageMatchIdx });
          pageMatchIdx += 1;
          pos = idx + normQ.length;
        }
      }
    }

    searchMatches = matches;
    if (matches.length === 0) {
      searchActiveIndex = -1;
      refreshAllRenderedHighlights();
      updateSearchUI();
      return;
    }

    let initialIdx = 0;
    if (jumpToNearest) {
      const nearest = matches.findIndex((m) => m.pageNum >= currentPage);
      if (nearest !== -1) initialIdx = nearest;
    }
    await goToSearchMatch(initialIdx);
  };

  const openSearch = () => {
    if (destroyed || !pdfDoc) return;
    searchOpen = true;
    searchBar.classList.remove("hidden");
    updateSearchUI();
    requestAnimationFrame(() => {
      searchInputEl.focus();
      searchInputEl.select();
    });
    if (searchInputEl.value) {
      runSearch(searchInputEl.value, { jumpToNearest: true });
    }
  };

  const closeSearch = () => {
    searchOpen = false;
    searchBar.classList.add("hidden");
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
    searchMatches = [];
    searchActiveIndex = -1;
    refreshAllRenderedHighlights();
    updateSearchUI();
  };

  const triggerCaptureFlash = () => {
    const targetSlot = pageSlots[currentPage - 1];
    const host = targetSlot || viewport;
    if (!host) return;
    const flash = document.createElement("div");
    flash.className = "pdf-capture-flash";
    host.appendChild(flash);
    flash.addEventListener(
      "animationend",
      () => {
        flash.remove();
      },
      { once: true }
    );
    setTimeout(() => flash.remove(), 550);
  };

  const captureCurrentPageToClipboard = async () => {
    if (destroyed || !pdfDoc || isCapturing || currentPage < 1 || currentPage > numPages) return;
    if (
      !navigator.clipboard ||
      typeof navigator.clipboard.write !== "function" ||
      typeof ClipboardItem === "undefined"
    ) {
      showToast(
        t("preview.pdfCaptureError", { err: "El portapapeles de imágenes no está disponible" }),
        "error"
      );
      return;
    }

    isCapturing = true;
    const capturedPageNum = currentPage;
    captureBtn.disabled = true;
    captureBtn.classList.add("is-capturing");
    playShutterSound();
    triggerCaptureFlash();

    const renderPngBlob = async () => {
      const page = await pdfDoc.getPage(capturedPageNum);
      if (destroyed) throw new Error("Vista previa cerrada");

      const unscaled = page.getViewport({ scale: 1, rotation });
      const maxDim = Math.max(unscaled.width, unscaled.height) || 792;
      // High-resolution render (~2200px long edge, at least 2.5x scale)
      const captureScale = Math.max(2.5, Math.min(3.5, 2200 / maxDim));
      const vp = page.getViewport({ scale: captureScale, rotation });

      const offCanvas = document.createElement("canvas");
      offCanvas.width = Math.max(1, Math.round(vp.width));
      offCanvas.height = Math.max(1, Math.round(vp.height));
      const ctx = offCanvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, offCanvas.width, offCanvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (destroyed) {
        offCanvas.width = 0;
        offCanvas.height = 0;
        throw new Error("Vista previa cerrada");
      }

      const blob = await new Promise((resolve, reject) => {
        offCanvas.toBlob((b) => {
          if (b) resolve(b);
          else reject(new Error("No se pudo generar la imagen PNG"));
        }, "image/png");
      });

      offCanvas.width = 0;
      offCanvas.height = 0;
      return blob;
    };

    try {
      // Pass Promise directly to ClipboardItem so Chromium/WebView2 preserves user gesture activation
      await navigator.clipboard.write([new ClipboardItem({ "image/png": renderPngBlob() })]);
      if (!destroyed) {
        showToast(t("preview.pdfCaptureCopied", { page: capturedPageNum }), "success");
      }
    } catch (err) {
      if (!destroyed) {
        showToast(t("preview.pdfCaptureError", { err: String(err?.message || err) }), "error");
      }
    } finally {
      isCapturing = false;
      if (!destroyed) {
        captureBtn.disabled = false;
        captureBtn.classList.remove("is-capturing");
      }
    }
  };

  const printPdfDocument = () => {
    if (destroyed || !pdfDoc) return;
    openPdfPrintModal({
      pdfDoc,
      numPages,
      currentPage,
      rotation,
      fileName: payload?.file_name || $("preview-filename")?.textContent || "documento.pdf",
      pdfBytes: bytes,
    });
  };
  const appWindow = window.__TAURI__?.window?.getCurrentWindow?.();

  const restoreWindowFromFullscreen = async () => {
    if (!maximizedByFullscreen) return;
    maximizedByFullscreen = false;
    if (appWindow) {
      try {
        if (await appWindow.isMaximized()) {
          await appWindow.unmaximize();
        }
      } catch {
        // ignore
      }
    }
  };

  const clampScale = (s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

  const isFullscreenActive = () =>
    Boolean(
      (dialog && document.fullscreenElement === dialog) ||
      (modal && modal.classList.contains("is-fullscreen"))
    );

  const syncFullscreenBtn = () => {
    const active = isFullscreenActive();
    const label = t(active ? "preview.pdfExitFullscreen" : "preview.pdfFullscreen");
    fullscreenBtn.innerHTML = svgIcon(active ? "minimize" : "maximize", 15);
    fullscreenBtn.title = label;
    fullscreenBtn.setAttribute("aria-label", label);
    fullscreenBtn.classList.toggle("is-active", active);
  };

  const toggleFullscreen = async () => {
    if (!dialog || !modal) return;
    if (isFullscreenActive()) {
      modal.classList.remove("is-fullscreen");
      if (document.fullscreenElement === dialog) {
        try {
          await document.exitFullscreen();
        } catch {
          // ignore
        }
      }
      await restoreWindowFromFullscreen();
      syncFullscreenBtn();
      if (fitMode !== "custom") {
        requestAnimationFrame(() => applyFitMode(fitMode));
      } else if (pendingScrollTargetPage) {
        const resumePage = pendingScrollTargetPage;
        requestAnimationFrame(() => {
          if (!destroyed && pendingScrollTargetPage === resumePage) {
            viewport.scrollTo({ top: computePageTargetTop(resumePage), behavior: "smooth" });
          }
        });
      }
      requestAnimationFrame(() => positionResumeCallout());
      return;
    }

    // Use maximized window + full-viewport CSS mode so the Windows taskbar stays visible
    modal.classList.add("is-fullscreen");
    if (appWindow) {
      try {
        const wasMaximized = await appWindow.isMaximized();
        if (!wasMaximized) {
          maximizedByFullscreen = true;
          await appWindow.maximize();
        }
      } catch {
        maximizedByFullscreen = false;
      }
    }
    syncFullscreenBtn();
    if (fitMode !== "custom") {
      requestAnimationFrame(() => applyFitMode(fitMode));
    } else if (pendingScrollTargetPage) {
      const resumePage = pendingScrollTargetPage;
      requestAnimationFrame(() => {
        if (!destroyed && pendingScrollTargetPage === resumePage) {
          viewport.scrollTo({ top: computePageTargetTop(resumePage), behavior: "smooth" });
        }
      });
    }
    requestAnimationFrame(() => positionResumeCallout());
  };

  const updateToolbarUI = () => {
    if (document.activeElement !== pageInput) {
      pageInput.value = String(currentPage);
    }
    pageTotalEl.textContent = numPages > 0 ? `/ ${numPages}` : "/ —";
    prevBtn.disabled = currentPage <= 1;
    nextBtn.disabled = numPages <= 0 || currentPage >= numPages;
    zoomLevelBtn.textContent = `${Math.round(scale * 100)}%`;
    fitWidthBtn.classList.toggle("is-active", fitMode === "width");
    fitHeightBtn.classList.toggle("is-active", fitMode === "height");
    syncBookmarkBtnUI();
    syncFullscreenBtn();
  };

  const getEffectiveBaseSize = (pageNum) => {
    const meta = pageMeta[pageNum - 1] || pageMeta[0] || { baseWidth: 612, baseHeight: 792 };
    if (rotation % 180 === 90) {
      return { width: meta.baseHeight, height: meta.baseWidth };
    }
    return { width: meta.baseWidth, height: meta.baseHeight };
  };

  const computeFitScale = (mode) => {
    const availW = Math.max(240, viewport.clientWidth - 48);
    const availH = Math.max(240, viewport.clientHeight - 32);
    const base = getEffectiveBaseSize(currentPage);
    if (mode === "width") {
      return clampScale(availW / base.width);
    }
    if (mode === "height") {
      return clampScale(availH / base.height);
    }
    return scale;
  };

  const cancelAllRenders = () => {
    for (const task of activeRenderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // ignore cancel errors
      }
    }
    activeRenderTasks.clear();
    for (const task of activeTileTasks.values()) {
      try {
        task.cancel();
      } catch {
        // ignore cancel errors
      }
    }
    activeTileTasks.clear();
    for (const task of activeTextTasks.values()) {
      try {
        task.cancel();
      } catch {
        // ignore cancel errors
      }
    }
    activeTextTasks.clear();
    inFlightCanvasGen.clear();
    inFlightHeavyGen.clear();
  };

  const getPdfDocKey = () => {
    const ap = state.activePreview;
    if (ap?.isSakaiAttachment && ap.url) return `sakai:${ap.url}`;
    if (ap?.isMisitio && ap.relPath) return `misitio:${ap.relPath}`;
    if (ap?.relPath && state.activeSubject) {
      return `subj:${getStableSubjectKey(state.activeSubject)}:${ap.relPath}`;
    }
    if (pdfDoc?.fingerprints?.[0]) return `fp:${pdfDoc.fingerprints[0]}`;
    return `file:${payload?.file_name || ""}:${payload?.size || 0}`;
  };

  const getLegacyPdfDocKey = () => {
    const ap = state.activePreview;
    if (ap?.relPath && state.activeSubject?.id) {
      return `subj:${state.activeSubject.id}:${ap.relPath}`;
    }
    return null;
  };

  const positionResumeCallout = () => {
    if (!resumeCalloutEl || !resumeSavedPage || numPages <= 1) return;
    const vpTop = viewport.offsetTop;
    const vpH = viewport.clientHeight;
    if (vpH <= 0) return;
    const calloutH = resumeCalloutEl.offsetHeight || 56;
    const ratio = (resumeSavedPage - 1) / Math.max(1, numPages - 1);
    const trackPad = 18;
    const targetCenterY = vpTop + trackPad + ratio * Math.max(0, vpH - trackPad * 2);
    const minTop = vpTop + 12;
    const maxTop = Math.max(minTop, vpTop + vpH - calloutH - 12);
    const clampedTop = Math.min(maxTop, Math.max(minTop, Math.round(targetCenterY - calloutH / 2)));
    resumeCalloutEl.style.top = `${clampedTop}px`;
    const scrollbarW = Math.max(0, viewport.offsetWidth - viewport.clientWidth);
    resumeCalloutEl.style.right = `${scrollbarW + 14}px`;
  };

  const dismissResumeCallout = (immediate = false) => {
    clearTimeout(resumeAutoHideTimer);
    resumeAutoHideTimer = null;
    if (!resumeCalloutEl) return;
    const el = resumeCalloutEl;
    resumeCalloutEl = null;
    resumeSavedPage = null;
    if (immediate) {
      el.remove();
      return;
    }
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 220);
  };

  const showResumeCallout = (savedPage) => {
    if (destroyed || !savedPage || savedPage <= 1 || savedPage > numPages) return;
    dismissResumeCallout(true);
    resumeSavedPage = savedPage;

    const el = document.createElement("div");
    el.className = "pdf-resume-callout";
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.innerHTML = `
      <span class="pdf-resume-icon" aria-hidden="true">${svgIcon("bookmark", 15)}</span>
      <div class="pdf-resume-body">
        <span class="pdf-resume-title">${escapeHtml(t("preview.pdfResumeTitle"))}</span>
        <span class="pdf-resume-sub">${escapeHtml(t("preview.pdfResumeSubtitle", { page: savedPage, total: numPages }))}</span>
      </div>
      <button type="button" class="pdf-resume-close" title="${escapeHtml(t("preview.pdfResumeDismiss"))}" aria-label="${escapeHtml(t("preview.pdfResumeDismiss"))}">
        ${svgIcon("x", 13)}
      </button>
    `;

    const jumpToSaved = () => {
      const target = resumeSavedPage;
      dismissResumeCallout();
      if (target) goToPage(target);
    };

    el.addEventListener("click", (e) => {
      if (e.target.closest(".pdf-resume-close")) {
        e.stopPropagation();
        hasUserNavigated = true;
        dismissResumeCallout();
        return;
      }
      jumpToSaved();
    });

    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        jumpToSaved();
      } else if (e.key === "Escape") {
        e.stopPropagation();
        hasUserNavigated = true;
        dismissResumeCallout();
      }
    });

    const scheduleAutoHide = () => {
      clearTimeout(resumeAutoHideTimer);
      resumeAutoHideTimer = setTimeout(() => dismissResumeCallout(), 12000);
    };

    el.addEventListener("mouseenter", () => {
      clearTimeout(resumeAutoHideTimer);
      resumeAutoHideTimer = null;
    });
    el.addEventListener("mouseleave", scheduleAutoHide);

    viewer.appendChild(el);
    resumeCalloutEl = el;
    requestAnimationFrame(() => positionResumeCallout());
    scheduleAutoHide();
  };

  const resolveDestPageNumber = async (dest) => {
    if (destroyed || !pdfDoc || !dest) return null;
    try {
      const explicitDest = typeof dest === "string" ? await pdfDoc.getDestination(dest) : dest;
      if (!Array.isArray(explicitDest) || !explicitDest.length) return null;
      const destRef = explicitDest[0];
      let pageIndex = null;
      if (typeof destRef === "number") {
        pageIndex = destRef;
      } else if (destRef && typeof destRef === "object") {
        pageIndex = await pdfDoc.getPageIndex(destRef);
      }
      if (typeof pageIndex === "number" && pageIndex >= 0 && pageIndex < numPages) {
        return pageIndex + 1;
      }
    } catch {
      // ignore unresolvable destinations
    }
    return null;
  };

  const resolveAndGoToDest = async (dest) => {
    const targetPage = await resolveDestPageNumber(dest);
    if (targetPage) {
      goToPage(targetPage);
    }
  };

  const syncActiveOutlineItem = () => {
    if (!outlineEntries.length) return;
    let activeEntry = null;
    for (const entry of outlineEntries) {
      if (entry.pageNum !== null && entry.pageNum <= currentPage) {
        activeEntry = entry;
      }
    }
    for (const entry of outlineEntries) {
      entry.rowEl.classList.toggle("is-active", entry === activeEntry);
    }
    if (outlineOpen && activeEntry) {
      activeEntry.rowEl.scrollIntoView({ block: "nearest" });
    }
  };

  const setOutlineOpen = (open, preferredTab = null) => {
    outlineOpen = Boolean(open);
    if (outlineOpen) {
      if (preferredTab) {
        setSidebarTab(preferredTab);
      } else if (!hasOutline) {
        setSidebarTab("annotations");
      }
    }
    outlineSidebar.classList.toggle("hidden", !outlineOpen);
    outlineBtn.classList.toggle("is-active", outlineOpen);
    outlineBtn.setAttribute("aria-expanded", String(outlineOpen));
    if (outlineOpen && activeSidebarTab === "outline") {
      syncActiveOutlineItem();
    }
    if (fitMode === "width" || fitMode === "height") {
      requestAnimationFrame(() => applyFitMode(fitMode));
    }
    requestAnimationFrame(() => positionResumeCallout());
  };

  const toggleOutline = () => {
    setOutlineOpen(!outlineOpen);
  };

  const buildOutlineNodes = (items, depth = 0) => {
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const nodeEl = document.createElement("div");
      nodeEl.className = "pdf-outline-node";
      nodeEl.setAttribute("role", "treeitem");

      const children = Array.isArray(item.items) && item.items.length > 0 ? item.items : null;
      if (children && depth >= 1) {
        nodeEl.classList.add("is-collapsed");
      }

      const rowEl = document.createElement("div");
      rowEl.className = "pdf-outline-row";
      rowEl.style.setProperty("--outline-depth", String(Math.min(depth, 6)));

      if (children) {
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "pdf-outline-toggle";
        toggleBtn.innerHTML = svgIcon("chevronRight", 12);
        toggleBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          nodeEl.classList.toggle("is-collapsed");
        });
        rowEl.appendChild(toggleBtn);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "pdf-outline-spacer";
        rowEl.appendChild(spacer);
      }

      const labelEl = document.createElement("span");
      labelEl.className = "pdf-outline-label";
      const titleText = (item.title || "").trim() || "—";
      labelEl.textContent = titleText;
      labelEl.title = titleText;
      rowEl.appendChild(labelEl);

      const pageEl = document.createElement("span");
      pageEl.className = "pdf-outline-page";
      rowEl.appendChild(pageEl);

      const entry = { rowEl, pageEl, dest: item.dest || null, pageNum: null };
      outlineEntries.push(entry);

      rowEl.addEventListener("click", () => {
        if (entry.pageNum) {
          goToPage(entry.pageNum);
        } else if (item.dest) {
          resolveAndGoToDest(item.dest);
        } else if (item.url && /^(https?:|mailto:)/i.test(item.url)) {
          invoke("open_external_url", { url: item.url }).catch((err) =>
            showToast(String(err), "error")
          );
        }
      });

      nodeEl.appendChild(rowEl);

      if (children) {
        const childrenEl = document.createElement("div");
        childrenEl.className = "pdf-outline-children";
        childrenEl.setAttribute("role", "group");
        childrenEl.appendChild(buildOutlineNodes(children, depth + 1));
        nodeEl.appendChild(childrenEl);
      }

      frag.appendChild(nodeEl);
    }
    return frag;
  };

  const loadOutline = async () => {
    if (destroyed || !pdfDoc || typeof pdfDoc.getOutline !== "function") return;
    try {
      const outline = await pdfDoc.getOutline();
      if (destroyed || !Array.isArray(outline) || outline.length === 0) return;

      hasOutline = true;
      outlineEntries = [];
      outlineTreeEl.innerHTML = "";
      outlineTreeEl.appendChild(buildOutlineNodes(outline, 0));

      // Resolve page numbers in background so jumping and active highlight stay accurate
      for (const entry of outlineEntries) {
        if (destroyed) return;
        if (!entry.dest) continue;
        const pNum = await resolveDestPageNumber(entry.dest);
        if (destroyed) return;
        if (pNum) {
          entry.pageNum = pNum;
          entry.pageEl.textContent = String(pNum);
        }
      }
      syncActiveOutlineItem();
    } catch {
      // ignore outline parsing errors
    }
  };

  const handlePdfNamedAction = (action) => {
    if (action === "FirstPage") goToPage(1);
    else if (action === "LastPage") goToPage(numPages);
    else if (action === "NextPage") goToPage(currentPage + 1);
    else if (action === "PrevPage") goToPage(currentPage - 1);
  };

  const updateAllSlotDimensions = () => {
    for (let i = 0; i < pageSlots.length; i++) {
      const base = getEffectiveBaseSize(i + 1);
      const slot = pageSlots[i];
      slot.style.width = `${Math.round(base.width * scale)}px`;
      slot.style.height = `${Math.round(base.height * scale)}px`;
    }
  };

  const evictDistantPages = () => {
    const keepRadius = scale > 6 ? 2 : scale > 3.5 ? 4 : numPages <= 80 ? numPages : 35;
    if (keepRadius >= numPages) return;
    for (let i = 0; i < pageSlots.length; i++) {
      const pageNum = i + 1;
      if (Math.abs(pageNum - currentPage) > keepRadius) {
        const slot = pageSlots[i];
        const canvases = slot.querySelectorAll("canvas");
        if (canvases.length && !activeRenderTasks.has(pageNum) && !inFlightCanvasGen.has(pageNum)) {
          canvases.forEach((canvas) => {
            canvas.width = 0;
            canvas.height = 0;
            canvas.remove();
          });
          hdTileState.delete(pageNum);
          slot.querySelector(".pdf-text-layer")?.remove();
          slot.querySelector(".pdf-annotation-layer")?.remove();
          renderedGeneration.delete(pageNum);
          renderedHeavyGeneration.delete(pageNum);
        }
      }
    }
  };

  const renderPage = async (pageNum, { forceHeavyLayers = false, canvasOnly = false } = {}) => {
    if (destroyed || !pdfDoc || pageNum < 1 || pageNum > numPages) return;
    const gen = renderGeneration;
    const wantHeavy = !canvasOnly && (forceHeavyLayers || !isFastKeyScrolling);
    const canvasDone = renderedGeneration.get(pageNum) === gen;
    const heavyDone = renderedHeavyGeneration.get(pageNum) === gen;
    if (canvasDone && (!wantHeavy || heavyDone)) return;

    // Never cancel an already in-flight render of the same generation!
    if (!canvasDone && inFlightCanvasGen.get(pageNum) === gen) return;
    if (canvasDone && wantHeavy && !heavyDone && inFlightHeavyGen.get(pageNum) === gen) return;

    if (!canvasDone) {
      inFlightCanvasGen.set(pageNum, gen);
    } else if (wantHeavy) {
      inFlightHeavyGen.set(pageNum, gen);
    }

    try {
      const page = await pdfDoc.getPage(pageNum);
      if (destroyed || gen !== renderGeneration) return;

      const unscaled = page.getViewport({ scale: 1, rotation: 0 });
      pageMeta[pageNum - 1] = { baseWidth: unscaled.width, baseHeight: unscaled.height };

      const vp = page.getViewport({ scale, rotation });
      const slot = pageSlots[pageNum - 1];
      if (!slot) return;

      const cssW = Math.round(vp.width);
      const cssH = Math.round(vp.height);
      slot.style.width = `${cssW}px`;
      slot.style.height = `${cssH}px`;

      if (!canvasDone) {
        const baseDpr = Math.min(window.devicePixelRatio || 1, 2.0);
        const dimLimit = Math.min(
          MAX_CANVAS_DIM / Math.max(1, vp.width),
          MAX_CANVAS_DIM / Math.max(1, vp.height)
        );
        const areaLimit = Math.sqrt(
          MAX_CANVAS_PIXELS / Math.max(1, vp.width * vp.height)
        );
        const dpr = Math.max(0.05, Math.min(baseDpr, dimLimit, areaLimit));
        const canvas = document.createElement("canvas");
        canvas.className = "pdf-page-canvas";
        canvas.width = Math.max(1, Math.floor(vp.width * dpr));
        canvas.height = Math.max(1, Math.floor(vp.height * dpr));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;

        const ctx = canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({
          canvasContext: ctx,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
        });
        activeRenderTasks.set(pageNum, renderTask);

        await renderTask.promise;
        activeRenderTasks.delete(pageNum);
        if (inFlightCanvasGen.get(pageNum) === gen) {
          inFlightCanvasGen.delete(pageNum);
        }

        if (destroyed || gen !== renderGeneration) return;

        const oldCanvas = slot.querySelector(".pdf-page-canvas");
        if (oldCanvas) {
          oldCanvas.width = 0;
          oldCanvas.height = 0;
          oldCanvas.remove();
        }
        const staleTile = slot.querySelector(".pdf-hd-tile-canvas");
        if (staleTile) {
          staleTile.width = 0;
          staleTile.height = 0;
          staleTile.remove();
          hdTileState.delete(pageNum);
        }
        slot.querySelector(".pdf-text-layer")?.remove();
        slot.querySelector(".pdf-annotation-layer")?.remove();
        slot.appendChild(canvas);
        slot.classList.add("is-rendered");
        renderedGeneration.set(pageNum, gen);
        renderedHeavyGeneration.delete(pageNum);
        if (dpr < baseDpr * 0.98) {
          scheduleHdTiles(0);
        }
      }

      if (!wantHeavy || (isFastKeyScrolling && !forceHeavyLayers)) {
        return;
      }

      if (renderedHeavyGeneration.get(pageNum) === gen) return;
      inFlightHeavyGen.set(pageNum, gen);

      // Text selection layer
      if (typeof pdfjsLib.renderTextLayer === "function") {
        try {
          const textContent = await page.getTextContent();
          if (destroyed || gen !== renderGeneration) return;
          slot.querySelector(".pdf-text-layer")?.remove();
          const textLayerDiv = document.createElement("div");
          textLayerDiv.className = "pdf-text-layer textLayer";
          textLayerDiv.style.setProperty("--scale-factor", String(vp.scale));
          slot.appendChild(textLayerDiv);

          const textTask = pdfjsLib.renderTextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport: vp,
            textDivs: [],
          });
          activeTextTasks.set(pageNum, textTask);
          await textTask.promise;
          activeTextTasks.delete(pageNum);
          if (destroyed || gen !== renderGeneration) return;
          if (searchOpen && searchQuery) {
            applySearchHighlightsToSlot(pageNum);
          }
        } catch (textErr) {
          activeTextTasks.delete(pageNum);
          if (textErr && textErr.name === "RenderingCancelledException") return;
        }
      }

      // Clickable links annotation layer
      try {
        const annotations = await page.getAnnotations({ intent: "display" });
        if (destroyed || gen !== renderGeneration) return;
        slot.querySelector(".pdf-annotation-layer")?.remove();
        const linkAnnots = annotations.filter(
          (a) => a && a.subtype === "Link" && (a.url || a.unsafeUrl || a.dest || a.action)
        );
        if (linkAnnots.length > 0) {
          const annotLayerDiv = document.createElement("div");
          annotLayerDiv.className = "pdf-annotation-layer";
          for (const annot of linkAnnots) {
            if (!Array.isArray(annot.rect) || annot.rect.length < 4) continue;
            const rawRect = vp.convertToViewportRectangle(annot.rect);
            const [x1, y1, x2, y2] = pdfjsLib.Util.normalizeRect(rawRect);
            const w = x2 - x1;
            const h = y2 - y1;
            if (w <= 0 || h <= 0) continue;

            const linkEl = document.createElement("a");
            linkEl.className = "pdf-link-annotation";
            linkEl.style.left = `${x1}px`;
            linkEl.style.top = `${y1}px`;
            linkEl.style.width = `${w}px`;
            linkEl.style.height = `${h}px`;

            const rawUrl = annot.url || annot.unsafeUrl || "";
            if (rawUrl) {
              linkEl.href = rawUrl;
              linkEl.title = rawUrl;
              linkEl.rel = "noopener noreferrer";
              linkEl.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (/^(https?:|mailto:)/i.test(rawUrl)) {
                  invoke("open_external_url", { url: rawUrl }).catch((err) =>
                    showToast(String(err), "error")
                  );
                }
              });
            } else {
              linkEl.href = "#";
              linkEl.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (annot.dest) {
                  resolveAndGoToDest(annot.dest);
                } else if (annot.action) {
                  handlePdfNamedAction(annot.action);
                }
              });
            }
            annotLayerDiv.appendChild(linkEl);
          }
          slot.appendChild(annotLayerDiv);
        }
      } catch {
        // ignore annotation errors
      }

      renderedHeavyGeneration.set(pageNum, gen);
      if (inFlightHeavyGen.get(pageNum) === gen) {
        inFlightHeavyGen.delete(pageNum);
      }
    } catch (err) {
      activeRenderTasks.delete(pageNum);
      if (inFlightCanvasGen.get(pageNum) === gen) inFlightCanvasGen.delete(pageNum);
      if (inFlightHeavyGen.get(pageNum) === gen) inFlightHeavyGen.delete(pageNum);
      if (err && err.name === "RenderingCancelledException") return;
    } finally {
      if (inFlightCanvasGen.get(pageNum) === gen) inFlightCanvasGen.delete(pageNum);
      if (inFlightHeavyGen.get(pageNum) === gen) inFlightHeavyGen.delete(pageNum);
    }
  };

  const clearAllHdTiles = () => {
    clearTimeout(hdTileTimer);
    hdTileTimer = null;
    for (const task of activeTileTasks.values()) {
      try {
        task.cancel();
      } catch {
        // ignore
      }
    }
    activeTileTasks.clear();
    hdTileState.clear();
    for (const slot of pageSlots) {
      const tile = slot.querySelector(".pdf-hd-tile-canvas");
      if (tile) {
        tile.width = 0;
        tile.height = 0;
        tile.remove();
      }
    }
  };

  const renderHdTileForPage = async (pageNum, gen, tileLeft, tileTop, tileW, tileH) => {
    if (destroyed || !pdfDoc || gen !== renderGeneration) return;
    const prevTask = activeTileTasks.get(pageNum);
    if (prevTask) {
      try {
        prevTask.cancel();
      } catch {
        // ignore
      }
      activeTileTasks.delete(pageNum);
    }

    try {
      const page = await pdfDoc.getPage(pageNum);
      if (destroyed || gen !== renderGeneration) return;
      const slot = pageSlots[pageNum - 1];
      if (!slot) return;

      const vp = page.getViewport({ scale, rotation });
      const targetDpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const tileDpr = Math.max(
        0.5,
        Math.min(
          targetDpr,
          HD_TILE_MAX_DIM / Math.max(1, tileW),
          HD_TILE_MAX_DIM / Math.max(1, tileH)
        )
      );

      const canvas = document.createElement("canvas");
      canvas.className = "pdf-hd-tile-canvas";
      canvas.width = Math.max(1, Math.round(tileW * tileDpr));
      canvas.height = Math.max(1, Math.round(tileH * tileDpr));
      canvas.style.left = `${tileLeft}px`;
      canvas.style.top = `${tileTop}px`;
      canvas.style.width = `${tileW}px`;
      canvas.style.height = `${tileH}px`;

      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const renderTask = page.render({
        canvasContext: ctx,
        viewport: vp,
        transform: [tileDpr, 0, 0, tileDpr, -tileLeft * tileDpr, -tileTop * tileDpr],
      });
      activeTileTasks.set(pageNum, renderTask);

      await renderTask.promise;
      if (activeTileTasks.get(pageNum) === renderTask) {
        activeTileTasks.delete(pageNum);
      }
      if (destroyed || gen !== renderGeneration) {
        canvas.width = 0;
        canvas.height = 0;
        return;
      }

      const oldTile = slot.querySelector(".pdf-hd-tile-canvas");
      if (oldTile) {
        oldTile.width = 0;
        oldTile.height = 0;
        oldTile.remove();
      }
      const baseCanvas = slot.querySelector(".pdf-page-canvas");
      if (baseCanvas && baseCanvas.nextSibling) {
        slot.insertBefore(canvas, baseCanvas.nextSibling);
      } else {
        slot.appendChild(canvas);
      }
      hdTileState.set(pageNum, {
        gen,
        left: tileLeft,
        top: tileTop,
        right: tileLeft + tileW,
        bottom: tileTop + tileH,
      });
    } catch (err) {
      if (err?.name !== "RenderingCancelledException") {
        // ignore transient tile cancellation/render errors
      }
    }
  };

  const updateHdTilesForVisiblePages = () => {
    if (destroyed || !pdfDoc || !pageSlots.length) return;
    const gen = renderGeneration;
    const baseDpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const vpRect = viewport.getBoundingClientRect();
    if (vpRect.width <= 0 || vpRect.height <= 0) return;

    for (let i = 0; i < pageSlots.length; i++) {
      const pageNum = i + 1;
      const slot = pageSlots[i];
      const slotW = slot.offsetWidth;
      const slotH = slot.offsetHeight;
      if (slotW <= 0 || slotH <= 0) continue;

      const needsTile =
        slotW * baseDpr > MAX_CANVAS_DIM ||
        slotH * baseDpr > MAX_CANVAS_DIM ||
        slotW * slotH * baseDpr * baseDpr > MAX_CANVAS_PIXELS;

      if (!needsTile) {
        const oldTile = slot.querySelector(".pdf-hd-tile-canvas");
        if (oldTile) {
          oldTile.width = 0;
          oldTile.height = 0;
          oldTile.remove();
          hdTileState.delete(pageNum);
        }
        continue;
      }

      const slotRect = slot.getBoundingClientRect();
      const visLeft = Math.max(0, vpRect.left - slotRect.left);
      const visTop = Math.max(0, vpRect.top - slotRect.top);
      const visRight = Math.min(slotW, vpRect.right - slotRect.left);
      const visBottom = Math.min(slotH, vpRect.bottom - slotRect.top);

      if (visRight <= visLeft + 1 || visBottom <= visTop + 1) {
        const oldTile = slot.querySelector(".pdf-hd-tile-canvas");
        if (oldTile) {
          oldTile.width = 0;
          oldTile.height = 0;
          oldTile.remove();
          hdTileState.delete(pageNum);
        }
        continue;
      }

      const cached = hdTileState.get(pageNum);
      if (
        cached &&
        cached.gen === gen &&
        cached.left <= visLeft &&
        cached.top <= visTop &&
        cached.right >= visRight &&
        cached.bottom >= visBottom
      ) {
        continue;
      }

      const tileLeft = Math.max(0, Math.floor(visLeft - HD_TILE_MARGIN));
      const tileTop = Math.max(0, Math.floor(visTop - HD_TILE_MARGIN));
      const tileRight = Math.min(slotW, Math.ceil(visRight + HD_TILE_MARGIN));
      const tileBottom = Math.min(slotH, Math.ceil(visBottom + HD_TILE_MARGIN));
      const tileW = tileRight - tileLeft;
      const tileH = tileBottom - tileTop;
      if (tileW > 0 && tileH > 0) {
        renderHdTileForPage(pageNum, gen, tileLeft, tileTop, tileW, tileH);
      }
    }
  };

  const scheduleHdTiles = (delayMs = 80) => {
    if (destroyed || !pdfDoc) return;
    clearTimeout(hdTileTimer);
    hdTileTimer = setTimeout(() => {
      hdTileTimer = null;
      updateHdTilesForVisiblePages();
    }, delayMs);
  };

  const stopBackgroundPrerender = () => {
    bgPrerenderToken += 1;
    clearTimeout(bgPrerenderTimer);
    bgPrerenderTimer = null;
  };

  const startBackgroundPrerender = () => {
    stopBackgroundPrerender();
    if (destroyed || !pdfDoc || numPages <= 1) return;
    const token = bgPrerenderToken;
    const gen = renderGeneration;
    const maxRadius = scale > 6 ? 1 : scale > 3.5 ? 2 : numPages <= 80 ? numPages : 35;

    const pickNextPageToCache = () => {
      for (let dist = 1; dist <= maxRadius; dist++) {
        const forward = currentPage + dist;
        if (forward <= numPages && renderedGeneration.get(forward) !== gen && inFlightCanvasGen.get(forward) !== gen) {
          return forward;
        }
        const backward = currentPage - dist;
        if (backward >= 1 && renderedGeneration.get(backward) !== gen && inFlightCanvasGen.get(backward) !== gen) {
          return backward;
        }
      }
      return null;
    };

    const pump = async () => {
      bgPrerenderTimer = null;
      if (destroyed || token !== bgPrerenderToken || gen !== renderGeneration) return;
      if (isFastKeyScrolling || isPrinting || isCapturing) {
        bgPrerenderTimer = setTimeout(pump, 120);
        return;
      }
      const nextPage = pickNextPageToCache();
      if (!nextPage) return;
      await renderPage(nextPage, { canvasOnly: true });
      if (destroyed || token !== bgPrerenderToken || gen !== renderGeneration) return;
      bgPrerenderTimer = setTimeout(pump, 16);
    };

    bgPrerenderTimer = setTimeout(pump, 120);
  };

  const renderVisiblePages = (scrollTopOverride = null, lookaheadDir = 0) => {
    if (destroyed || !pageSlots.length) return;
    const baseTop = scrollTopOverride !== null ? scrollTopOverride : viewport.scrollTop;
    const padTop = lookaheadDir < 0 ? 3600 : 800;
    const padBottom = lookaheadDir > 0 ? 3600 : 800;
    const viewTop = baseTop - padTop;
    const viewBottom = baseTop + viewport.clientHeight + padBottom;
    for (let i = 0; i < pageSlots.length; i++) {
      const slot = pageSlots[i];
      const top = slot.offsetTop;
      const bottom = top + slot.offsetHeight;
      if (bottom >= viewTop && top <= viewBottom) {
        renderPage(i + 1);
      }
    }
  };

  const computePageTargetTop = (pageNum) => {
    const slot = pageSlots[pageNum - 1];
    if (!slot) return viewport.scrollTop;
    const topMargin =
      slot.offsetHeight <= viewport.clientHeight
        ? Math.floor((viewport.clientHeight - slot.offsetHeight) / 2)
        : 16;
    return Math.max(0, slot.offsetTop - topMargin);
  };

  const clearPendingScrollTarget = () => {
    pendingScrollTargetPage = null;
    clearTimeout(pendingScrollFinishTimer);
    pendingScrollFinishTimer = null;
  };

  const armPendingScrollTarget = (targetPage, durationMs = 2400) => {
    pendingScrollTargetPage = targetPage;
    ignoreScrollUntil = performance.now() + durationMs;
    clearTimeout(pendingScrollFinishTimer);
    pendingScrollFinishTimer = setTimeout(() => {
      pendingScrollFinishTimer = null;
      pendingScrollTargetPage = null;
    }, durationMs);
  };

  const applyScaleAndRerender = (nextScale, nextFitMode = "custom", { anchor = null, force = false } = {}) => {
    const clamped = clampScale(nextScale);
    if (!force && Math.abs(clamped - scale) < 1e-6 && nextFitMode === fitMode) {
      return;
    }
    const activePendingPage = pendingScrollTargetPage;
    const anchorClientX = anchor
      ? Math.max(0, Math.min(viewport.clientWidth, anchor.clientX))
      : viewport.clientWidth / 2;
    const anchorClientY = anchor
      ? Math.max(0, Math.min(viewport.clientHeight, anchor.clientY))
      : viewport.clientHeight / 2;

    let anchorSlot = pageSlots[currentPage - 1] || null;
    let relX = 0.5;
    let relY = 0;

    if (!activePendingPage && pageSlots.length > 0) {
      const oldVpRect = viewport.getBoundingClientRect();
      const scrollAnchorX = viewport.scrollLeft + anchorClientX;
      const scrollAnchorY = viewport.scrollTop + anchorClientY;

      let bestSlot = anchorSlot;
      let bestDist = Infinity;
      for (let i = 0; i < pageSlots.length; i++) {
        const s = pageSlots[i];
        const top = s.offsetTop;
        const bottom = top + s.offsetHeight;
        if (scrollAnchorY >= top && scrollAnchorY <= bottom) {
          bestSlot = s;
          break;
        }
        const center = top + s.offsetHeight / 2;
        const dist = Math.abs(center - scrollAnchorY);
        if (dist < bestDist) {
          bestDist = dist;
          bestSlot = s;
        }
      }
      anchorSlot = bestSlot;
      if (anchorSlot) {
        const oldSlotRect = anchorSlot.getBoundingClientRect();
        const oldSlotLeft = oldSlotRect.left - oldVpRect.left + viewport.scrollLeft;
        const oldSlotTop = oldSlotRect.top - oldVpRect.top + viewport.scrollTop;
        if (oldSlotRect.width > 0) {
          relX = (scrollAnchorX - oldSlotLeft) / oldSlotRect.width;
        }
        if (oldSlotRect.height > 0) {
          relY = (scrollAnchorY - oldSlotTop) / oldSlotRect.height;
        }
      }
    }

    scale = clamped;
    fitMode = nextFitMode;
    renderGeneration += 1;
    stopBackgroundPrerender();
    clearAllHdTiles();
    cancelAllRenders();
    renderedGeneration.clear();
    renderedHeavyGeneration.clear();

    updateAllSlotDimensions();
    renderAllPagesAnnotations();
    updateToolbarUI();

    if (activePendingPage) {
      const targetTop = computePageTargetTop(activePendingPage);
      currentPage = activePendingPage;
      armPendingScrollTarget(activePendingPage, 2400);
      viewport.scrollTo({ top: targetTop, behavior: "smooth" });
      renderPage(activePendingPage);
      renderVisiblePages(targetTop, targetTop >= viewport.scrollTop ? 1 : -1);
      syncScrollProgress();
      startBackgroundPrerender();
      return;
    }

    if (anchorSlot) {
      const newVpRect = viewport.getBoundingClientRect();
      const newSlotRect = anchorSlot.getBoundingClientRect();
      const newSlotLeft = newSlotRect.left - newVpRect.left + viewport.scrollLeft;
      const newSlotTop = newSlotRect.top - newVpRect.top + viewport.scrollTop;
      const targetLeft = Math.max(0, newSlotLeft + relX * newSlotRect.width - anchorClientX);
      const targetTop = Math.max(0, newSlotTop + relY * newSlotRect.height - anchorClientY);
      viewport.scrollLeft = targetLeft;
      viewport.scrollTop = targetTop;
    }
    renderVisiblePages();
    scheduleHdTiles(60);
    syncScrollProgress(true);
    startBackgroundPrerender();
  };

  const applyFitMode = (mode) => {
    if (!pdfDoc) return;
    const nextScale = computeFitScale(mode);
    applyScaleAndRerender(nextScale, mode);
  };

  let lastPageJumpAt = 0;
  let keyHoldKey = null;
  let keyHoldDir = 0;
  let keyHoldMode = "page"; // "page" | "line"
  let keyHoldDelayTimer = null;
  let keyHoldRaf = null;
  let keyHoldLastTs = 0;
  const KEY_HOLD_INITIAL_DELAY_MS = 210;

  const scheduleHydrateHeavyLayers = () => {
    clearTimeout(hydrateHeavyTimer);
    hydrateHeavyTimer = setTimeout(() => {
      hydrateHeavyTimer = null;
      if (destroyed || isFastKeyScrolling) return;
      renderVisiblePages();
      evictDistantPages();
      startBackgroundPrerender();
    }, 120);
  };

  const stopKeyHoldNav = () => {
    const wasFastScrolling = isFastKeyScrolling;
    keyHoldKey = null;
    keyHoldDir = 0;
    isFastKeyScrolling = false;
    if (keyHoldDelayTimer) {
      clearTimeout(keyHoldDelayTimer);
      keyHoldDelayTimer = null;
    }
    if (keyHoldRaf) {
      cancelAnimationFrame(keyHoldRaf);
      keyHoldRaf = null;
    }
    keyHoldLastTs = 0;
    if (wasFastScrolling && !destroyed) {
      updateCurrentPageFromScroll(true);
      syncScrollProgress();
      scheduleHydrateHeavyLayers();
    }
  };

  const goToPage = (pageNum, { behavior = "smooth", preloadDir = 0 } = {}) => {
    if (!numPages) return;
    const clamped = Math.min(numPages, Math.max(1, pageNum));
    const prevPage = currentPage;
    const dir = preloadDir || (clamped > prevPage ? 1 : clamped < prevPage ? -1 : 0);
    currentPage = clamped;
    hasUserNavigated = true;
    if (resumeCalloutEl) dismissResumeCallout();
    updateToolbarUI();
    syncActiveOutlineItem();

    const now = performance.now();
    const effectiveBehavior = behavior === "smooth" && now - lastPageJumpAt < 220 ? "auto" : behavior;
    lastPageJumpAt = now;

    const slot = pageSlots[clamped - 1];
    let targetTop = viewport.scrollTop;
    if (slot) {
      targetTop = computePageTargetTop(clamped);
      if (effectiveBehavior === "auto") {
        clearPendingScrollTarget();
        ignoreScrollUntil = now + 120;
        viewport.scrollTop = targetTop;
      } else {
        armPendingScrollTarget(clamped, 2400);
        viewport.scrollTo({
          top: targetTop,
          behavior: "smooth",
        });
      }
    }
    if (docKey) {
      const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      const targetPct =
        maxScroll <= 1
          ? 100
          : Math.round(Math.max(0, Math.min(100, (targetTop / maxScroll) * 100)));
      savePdfPage(docKey, currentPage, numPages, targetPct);
    }
    renderPage(clamped);
    if (dir !== 0) {
      const next1 = clamped + dir;
      const next2 = clamped + dir * 2;
      if (next1 >= 1 && next1 <= numPages) renderPage(next1);
      if (next2 >= 1 && next2 <= numPages) renderPage(next2);
    }
    renderVisiblePages(targetTop, dir);
    syncScrollProgress();
    evictDistantPages();
  };

  const stepKeyHoldScroll = (ts) => {
    keyHoldRaf = null;
    if (destroyed || !isModalVisible(modal) || keyHoldDir === 0 || !isFastKeyScrolling) {
      stopKeyHoldNav();
      return;
    }

    // Cap dt to 50ms so any frame hiccup NEVER causes a sudden burst jump
    const dt = keyHoldLastTs ? Math.min(0.05, Math.max(0.004, (ts - keyHoldLastTs) / 1000)) : 0.016;
    keyHoldLastTs = ts;

    const slot = pageSlots[currentPage - 1] || pageSlots[0];
    const slotH = Math.max(300, slot?.offsetHeight || viewport.clientHeight || 800);
    // ~4.0 pages/sec for Left/Right/PageUp/PageDown (2x faster), ~2.8 pages/sec for Up/Down
    const pxPerSec =
      keyHoldMode === "page"
        ? Math.max(1700, Math.min(4600, slotH * 4.0))
        : Math.max(1300, Math.min(3400, slotH * 2.8));

    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const nextTop = Math.max(0, Math.min(maxScroll, viewport.scrollTop + keyHoldDir * pxPerSec * dt));

    if (Math.abs(nextTop - viewport.scrollTop) < 0.25) {
      stopKeyHoldNav();
      return;
    }

    ignoreScrollUntil = 0;
    viewport.scrollTop = nextTop;
    updateCurrentPageFromScroll(true);
    syncScrollProgress();
    renderVisiblePages(nextTop, keyHoldDir);

    keyHoldRaf = requestAnimationFrame(stepKeyHoldScroll);
  };

  const startKeyHoldNav = (key, dir, mode = "page") => {
    stopKeyHoldNav();
    keyHoldKey = key;
    keyHoldDir = dir;
    keyHoldMode = mode;

    if (mode === "page") {
      goToPage(currentPage + dir, { preloadDir: dir });
    } else {
      clearPendingScrollTarget();
      ignoreScrollUntil = 0;
      const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      const nextTop = Math.max(0, Math.min(maxScroll, viewport.scrollTop + dir * 120));
      viewport.scrollTo({ top: nextTop, behavior: "smooth" });
    }

    keyHoldDelayTimer = setTimeout(() => {
      keyHoldDelayTimer = null;
      if (destroyed || !isModalVisible(modal) || keyHoldDir === 0) {
        stopKeyHoldNav();
        return;
      }
      isFastKeyScrolling = true;
      keyHoldLastTs = 0;
      clearPendingScrollTarget();
      ignoreScrollUntil = 0;
      // Pre-render ahead in scroll direction before starting continuous glide
      renderVisiblePages(viewport.scrollTop, keyHoldDir);
      keyHoldRaf = requestAnimationFrame(stepKeyHoldScroll);
    }, KEY_HOLD_INITIAL_DELAY_MS);
  };

  const zoomIn = () => applyScaleAndRerender(scale * 1.2, "custom");
  const zoomOut = () => applyScaleAndRerender(scale / 1.2, "custom");
  const setActualSize = () => applyScaleAndRerender(1.0, "custom");
  const rotateClockwise = () => {
    rotation = (rotation + 90) % 360;
    if (fitMode === "width" || fitMode === "height") {
      applyFitMode(fitMode);
    } else {
      applyScaleAndRerender(scale, "custom", { force: true });
    }
  };

  const updateCurrentPageFromScroll = (force = false) => {
    if (!pageSlots.length) return;
    if (!force && performance.now() < ignoreScrollUntil) return;
    const anchorY = viewport.scrollTop + viewport.clientHeight * 0.3;
    let bestPage = currentPage;
    let bestDist = Infinity;
    for (let i = 0; i < pageSlots.length; i++) {
      const slot = pageSlots[i];
      const top = slot.offsetTop;
      const bottom = top + slot.offsetHeight;
      if (anchorY >= top && anchorY <= bottom) {
        bestPage = i + 1;
        break;
      }
      const center = top + slot.offsetHeight / 2;
      const dist = Math.abs(center - anchorY);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = i + 1;
      }
    }
    if (bestPage !== currentPage) {
      currentPage = bestPage;
      hasUserNavigated = true;
      if (resumeCalloutEl) dismissResumeCallout();
      if (docKey) savePdfPage(docKey, currentPage, numPages, Math.round(computeScrollProgressPct()));
      updateToolbarUI();
      syncActiveOutlineItem();
      if (!isFastKeyScrolling) {
        evictDistantPages();
      }
    }
  };

  const scheduleProgressSave = () => {
    if (!docKey || !numPages || destroyed) return;
    clearTimeout(progressSaveTimer);
    progressSaveTimer = setTimeout(() => {
      progressSaveTimer = null;
      if (!destroyed && docKey && numPages && hasUserNavigated) {
        savePdfPage(docKey, currentPage, numPages, Math.round(computeScrollProgressPct()));
      }
    }, 250);
  };

  const onViewportScroll = () => {
    syncScrollProgress();
    scheduleHdTiles(80);
    if (pendingScrollTargetPage !== null) {
      const targetTop = computePageTargetTop(pendingScrollTargetPage);
      if (Math.abs(viewport.scrollTop - targetTop) <= 4) {
        clearPendingScrollTarget();
        ignoreScrollUntil = 0;
      } else {
        return;
      }
    }
    if (performance.now() >= ignoreScrollUntil && (viewport.scrollTop > 0 || hasUserNavigated)) {
      hasUserNavigated = true;
      scheduleProgressSave();
    }
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = null;
      updateCurrentPageFromScroll();
    });
  };

  const onViewportManualInteract = () => {
    if (pendingScrollTargetPage !== null) {
      clearPendingScrollTarget();
      ignoreScrollUntil = 0;
    }
  };

  const onViewportWheel = (e) => {
    if (!e.ctrlKey && !e.metaKey) {
      onViewportManualInteract();
      return;
    }
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const vpRect = viewport.getBoundingClientRect();
    applyScaleAndRerender(scale * factor, "custom", {
      anchor: {
        clientX: e.clientX - vpRect.left,
        clientY: e.clientY - vpRect.top,
      },
    });
  };

  const onToolbarClick = (e) => {
    const btn = e.target.closest("[data-pdf-action]");
    if (!btn) return;
    const action = btn.dataset.pdfAction;
    if (action === "outline") toggleOutline();
    else if (action === "bookmark") toggleBookmarkOnPage(currentPage);
    else if (action === "add-note") setPlacingNote(!isPlacingNote);
    else if (action === "undo") undoAnnotations();
    else if (action === "redo") redoAnnotations();
    else if (action === "prev") goToPage(currentPage - 1);
    else if (action === "next") goToPage(currentPage + 1);
    else if (action === "zoom-in") zoomIn();
    else if (action === "zoom-out") zoomOut();
    else if (action === "actual-size") setActualSize();
    else if (action === "search") {
      if (searchOpen) closeSearch();
      else openSearch();
    }
    else if (action === "fit-width") applyFitMode("width");
    else if (action === "fit-height") applyFitMode("height");
    else if (action === "capture") captureCurrentPageToClipboard();
    else if (action === "print") printPdfDocument();
    else if (action === "rotate") rotateClockwise();
    else if (action === "download") $("btn-preview-download")?.click();
    else if (action === "open-system") $("btn-preview-open-system")?.click();
    else if (action === "fullscreen") toggleFullscreen();
    else if (action === "close") closePreview();
  };

  // Sidebar tabs & annotation filter handlers
  for (const tabBtn of sidebarTabBtns) {
    tabBtn.addEventListener("click", () => {
      setSidebarTab(tabBtn.dataset.sidebarTab);
    });
  }
  for (const filterBtn of annotFilterBtns) {
    filterBtn.addEventListener("click", () => {
      activeAnnotFilter = filterBtn.dataset.annotFilter || "all";
      renderAnnotationsSidebar();
    });
  }

  // Floating highlight popover handler
  highlightPopover.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  highlightPopover.addEventListener("click", (e) => {
    e.stopPropagation();
    const applyBtn = e.target.closest('[data-hl-pop="apply"]');
    if (applyBtn) {
      createHighlightFromSelection(activeHighlightColor);
      return;
    }
    const colorSwatch = e.target.closest("[data-hl-color]");
    if (colorSwatch) {
      createHighlightFromSelection(colorSwatch.dataset.hlColor);
      return;
    }
    const recolorSwatch = e.target.closest("[data-hl-recolor]");
    if (recolorSwatch && activePopoverHighlightId) {
      const hl = annotations.highlights.find((h) => h.id === activePopoverHighlightId);
      if (hl) {
        pushUndoSnapshot();
        hl.color = recolorSwatch.dataset.hlRecolor;
        activeHighlightColor = hl.color;
        persistAnnotations();
        renderPageAnnotations(hl.page);
        renderAnnotationsSidebar();
      }
      hideHighlightPopover();
      return;
    }
    const delBtn = e.target.closest('[data-hl-pop="delete"]');
    if (delBtn && activePopoverHighlightId) {
      deleteHighlightById(activePopoverHighlightId);
    }
  });

  // Word-like Note Rich Text Format Bar handlers
  const restoreSavedNoteSelection = () => {
    const editorEl = getActiveNoteEditorEl();
    if (!editorEl) return null;
    editorEl.focus();
    if (savedNoteRange && editorEl.contains(savedNoteRange.commonAncestorContainer)) {
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(savedNoteRange);
      }
    }
    return editorEl;
  };

  noteFormatBar.addEventListener("mousedown", (e) => {
    if (e.target.closest("select, input")) return;
    e.preventDefault();
  });

  noteFormatBar.addEventListener("click", (e) => {
    const cmdBtn = e.target.closest("[data-fmt-cmd]");
    if (cmdBtn) {
      const editorEl = restoreSavedNoteSelection();
      if (!editorEl) return;
      try {
        document.execCommand(cmdBtn.dataset.fmtCmd, false, null);
      } catch {
        // ignore
      }
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && editorEl.contains(sel.anchorNode)) {
        savedNoteRange = sel.getRangeAt(0).cloneRange();
      }
      flushActiveNoteContent();
      syncFormatBarState();
      return;
    }

    const swatchBtn = e.target.closest("[data-note-swatch]");
    if (swatchBtn) {
      const note = getActiveNoteObj();
      if (!note) return;
      const nextColor = swatchBtn.dataset.noteSwatch;
      if (note.color !== nextColor) {
        pushUndoSnapshot();
      }
      note.color = nextColor;
      activeNoteColor = nextColor;
      note.updatedAt = Date.now();
      const noteEl = viewer.querySelector(
        `.pdf-sticky-note[data-note-id="${CSS.escape(note.id)}"]`
      );
      if (noteEl) noteEl.dataset.noteColor = nextColor;
      persistAnnotations();
      renderAnnotationsSidebar();
      syncFormatBarState();
      return;
    }

    const actBtn = e.target.closest("[data-fmt-action]");
    if (actBtn) {
      const act = actBtn.dataset.fmtAction;
      if (act === "delete-note" && activeNoteId) {
        deleteNoteById(activeNoteId);
      } else if (act === "done-note") {
        closeActiveNoteEditor();
      }
    }
  });

  fmtFontSelect.addEventListener("change", () => {
    const fontName = fmtFontSelect.value;
    const editorEl = restoreSavedNoteSelection();
    if (!editorEl || !fontName) return;
    try {
      document.execCommand("fontName", false, fontName);
    } catch {
      // ignore
    }
    flushActiveNoteContent();
    syncFormatBarState();
  });

  fmtSizeSelect.addEventListener("change", () => {
    const px = parseInt(fmtSizeSelect.value, 10);
    const editorEl = restoreSavedNoteSelection();
    if (!editorEl || !px) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      editorEl.style.fontSize = `${px}px`;
    } else {
      try {
        document.execCommand("fontSize", false, "7");
        const fonts = editorEl.querySelectorAll('font[size="7"]');
        for (const f of fonts) {
          const span = document.createElement("span");
          span.style.fontSize = `${px}px`;
          while (f.firstChild) span.appendChild(f.firstChild);
          f.replaceWith(span);
        }
      } catch {
        // ignore
      }
    }
    flushActiveNoteContent();
    syncFormatBarState();
  });

  fmtColorInput.addEventListener("input", () => {
    const color = fmtColorInput.value;
    if (fmtColorLetter) fmtColorLetter.style.borderBottomColor = color;
    const editorEl = restoreSavedNoteSelection();
    if (!editorEl || !color) return;
    try {
      document.execCommand("foreColor", false, color);
    } catch {
      // ignore
    }
    flushActiveNoteContent();
  });

  const onViewportPointerDownPlaceNote = (e) => {
    if (!isPlacingNote || e.button !== 0) return;
    const slot = e.target.closest(".pdf-page-slot");
    if (!slot) {
      setPlacingNote(false);
      return;
    }
    const pageNum = parseInt(slot.dataset.page, 10);
    if (!pageNum) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    const slotRect = slot.getBoundingClientRect();
    let previewEl = null;
    let dragged = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (!dragged && Math.abs(dx) >= 12) {
        dragged = true;
        previewEl = document.createElement("div");
        previewEl.className = "pdf-note-place-preview";
        previewEl.style.top = `${Math.max(4, startY - slotRect.top)}px`;
        previewEl.style.height = "64px";
        slot.appendChild(previewEl);
      }
      if (previewEl) {
        const leftClient = Math.min(startX, ev.clientX);
        const w = Math.max(PDF_NOTE_MIN_WIDTH, Math.min(PDF_NOTE_MAX_WIDTH, Math.abs(dx)));
        previewEl.style.left = `${Math.max(4, leftClient - slotRect.left)}px`;
        previewEl.style.width = `${w}px`;
      }
    };

    const onUp = (ev) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (previewEl) {
        previewEl.remove();
        previewEl = null;
      }
      const dx = ev.clientX - startX;
      const originX = dragged ? Math.min(startX, ev.clientX) : startX;
      const chosenWidth = dragged
        ? Math.max(PDF_NOTE_MIN_WIDTH, Math.min(PDF_NOTE_MAX_WIDTH, Math.abs(dx)))
        : PDF_NOTE_DEFAULT_WIDTH;
      createStickyNoteAt(pageNum, originX, startY, chosenWidth);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const findHighlightAtPoint = (slot, clientX, clientY) => {
    if (!slot) return null;
    const rects = slot.querySelectorAll(".pdf-highlight-rect");
    for (const rectEl of rects) {
      const b = rectEl.getBoundingClientRect();
      if (clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom) {
        const hlId = rectEl.dataset.hlId;
        const hl = annotations.highlights.find((h) => h.id === hlId);
        if (hl) return { hl, rect: b };
      }
    }
    return null;
  };

  const onViewportClick = (e) => {
    if (isPlacingNote) return;

    if (!e.target.closest(".pdf-sticky-note") && !e.target.closest(".pdf-note-format-bar")) {
      if (activeNoteId) closeActiveNoteEditor();
    }

    if (!e.target.closest(".pdf-highlight-popover") && !e.target.closest(".pdf-sticky-note")) {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        const slot = e.target.closest(".pdf-page-slot");
        const hit = findHighlightAtPoint(slot, e.clientX, e.clientY);
        if (hit) {
          e.stopPropagation();
          showExistingHighlightPopover(hit.hl, hit.rect);
          return;
        }
        hideHighlightPopover();
      }
    }
  };

  const scheduleSelectionPopoverCheck = () => {
    clearTimeout(selectionPopoverTimer);
    selectionPopoverTimer = setTimeout(() => {
      selectionPopoverTimer = null;
      showSelectionHighlightPopover();
    }, 30);
  };

  const onDocumentSelectionChange = () => {
    if (destroyed || !activeNoteId) return;
    const editorEl = getActiveNoteEditorEl();
    if (!editorEl) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorEl.contains(sel.anchorNode)) {
      savedNoteRange = sel.getRangeAt(0).cloneRange();
      syncFormatBarState();
    }
  };

  searchInputEl.addEventListener("input", () => {
    clearTimeout(searchDebounceTimer);
    const val = searchInputEl.value;
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      runSearch(val, { jumpToNearest: true });
    }, 140);
  });

  searchInputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (searchDebounceTimer) {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = null;
        runSearch(searchInputEl.value, { jumpToNearest: true });
      } else if (searchMatches.length > 0) {
        goToSearchMatch(searchActiveIndex + (e.shiftKey ? -1 : 1));
      } else if (searchInputEl.value) {
        runSearch(searchInputEl.value, { jumpToNearest: true });
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
    }
  });

  searchPrevBtn.addEventListener("click", () => {
    if (searchMatches.length > 0) goToSearchMatch(searchActiveIndex - 1);
  });
  searchNextBtn.addEventListener("click", () => {
    if (searchMatches.length > 0) goToSearchMatch(searchActiveIndex + 1);
  });
  searchCloseBtn.addEventListener("click", closeSearch);

  const commitPageInput = () => {
    const parsed = parseInt(pageInput.value.trim(), 10);
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= numPages) {
      goToPage(parsed, { behavior: "auto" });
    } else {
      pageInput.value = String(currentPage);
    }
  };

  pageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitPageInput();
      pageInput.blur();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      pageInput.value = String(currentPage);
      pageInput.blur();
    }
  });
  pageInput.addEventListener("blur", commitPageInput);
  pageInput.addEventListener("focus", () => pageInput.select());

  const onKeyDown = (e) => {
    if (!isModalVisible(modal)) return;
    if (isModalVisible($("pdf-print-modal"))) return;
    if (e.key === "Escape") {
      if (isPlacingNote) {
        e.preventDefault();
        e.stopPropagation();
        setPlacingNote(false);
        return;
      }
      if (activeNoteId) {
        e.preventDefault();
        e.stopPropagation();
        closeActiveNoteEditor();
        return;
      }
      if (activePopoverMode) {
        e.preventDefault();
        e.stopPropagation();
        hideHighlightPopover();
        return;
      }
      if (searchOpen) {
        e.preventDefault();
        e.stopPropagation();
        closeSearch();
        return;
      }
    }
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || document.activeElement?.isContentEditable) {
      return;
    }

    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomIn();
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomOut();
    } else if (e.key === "0") {
      e.preventDefault();
      applyFitMode(defaultFitMode);
    } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      if (e.repeat) return;
      startKeyHoldNav(e.key, -1, "page");
    } else if (e.key === "ArrowRight" || e.key === "PageDown") {
      e.preventDefault();
      if (e.repeat) return;
      startKeyHoldNav(e.key, 1, "page");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (e.repeat) return;
      startKeyHoldNav(e.key, -1, "line");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (e.repeat) return;
      startKeyHoldNav(e.key, 1, "line");
    } else if (e.key === "Home") {
      e.preventDefault();
      goToPage(1);
    } else if (e.key === "End") {
      e.preventDefault();
      goToPage(numPages);
    } else if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      rotateClockwise();
    } else if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      toggleFullscreen();
    } else if ((e.key === "o" || e.key === "O") && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      toggleOutline();
    }
  };

  const onFullscreenChange = () => {
    if (!isFullscreenActive()) {
      restoreWindowFromFullscreen();
    }
    syncFullscreenBtn();
    if (fitMode === "width" || fitMode === "height") {
      requestAnimationFrame(() => applyFitMode(fitMode));
    } else if (pendingScrollTargetPage) {
      const resumePage = pendingScrollTargetPage;
      requestAnimationFrame(() => {
        if (!destroyed && pendingScrollTargetPage === resumePage) {
          viewport.scrollTo({ top: computePageTargetTop(resumePage), behavior: "smooth" });
        }
      });
    }
    requestAnimationFrame(() => positionResumeCallout());
  };

  const flushCurrentPdfPosition = () => {
    if (!docKey || !numPages) return;
    const pct = Math.round(computeScrollProgressPct());
    if (hasUserNavigated) {
      savePdfPage(docKey, currentPage, numPages, pct);
    } else if (numPages === 1 && pct >= 100) {
      savePdfPage(docKey, 1, 1, 100);
    }
  };

  const onKeyUp = (e) => {
    if (keyHoldKey && e.key === keyHoldKey) {
      stopKeyHoldNav();
    }
  };

  const onWindowBlur = () => stopKeyHoldNav();

  const onOutlineCloseClick = () => setOutlineOpen(false);
  outlineCloseBtn.addEventListener("click", onOutlineCloseClick);
  toolbar.addEventListener("click", onToolbarClick);
  viewport.addEventListener("pointerdown", onViewportPointerDownPlaceNote);
  viewport.addEventListener("click", onViewportClick);
  viewport.addEventListener("mouseup", scheduleSelectionPopoverCheck);
  viewport.addEventListener("keyup", scheduleSelectionPopoverCheck);
  viewport.addEventListener("scroll", onViewportScroll, { passive: true });
  viewport.addEventListener("scroll", hideHighlightPopover, { passive: true });
  viewport.addEventListener("wheel", onViewportWheel, { passive: false });
  viewport.addEventListener("pointerdown", onViewportManualInteract, { passive: true });
  viewport.addEventListener("touchstart", onViewportManualInteract, { passive: true });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("beforeunload", flushCurrentPdfPosition);
  window.addEventListener("pagehide", flushCurrentPdfPosition);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("selectionchange", onDocumentSelectionChange);

  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => {
      if (destroyed || !pdfDoc) return;
      positionResumeCallout();
      syncScrollProgress();
      if (fitMode === "custom") {
        if (pendingScrollTargetPage) {
          viewport.scrollTo({ top: computePageTargetTop(pendingScrollTargetPage), behavior: "smooth" });
        }
        return;
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!destroyed && pdfDoc && (fitMode === "width" || fitMode === "height")) {
          applyFitMode(fitMode);
        }
      }, 90);
    });
    ro.observe(viewport);
  }

  state.pdfViewerActions = {
    openSearch,
    printPdf: printPdfDocument,
    capturePage: captureCurrentPageToClipboard,
    highlightSelection: () => createHighlightFromSelection(activeHighlightColor),
    undo: undoAnnotations,
    redo: redoAnnotations,
  };

  state.pdfViewerCleanup = () => {
    flushActiveNoteContent();
    flushCurrentPdfPosition();
    destroyed = true;
    state.pdfViewerActions = null;
    clearPendingScrollTarget();
    stopKeyHoldNav();
    stopBackgroundPrerender();
    dismissResumeCallout(true);
    closePdfPrintModal({ force: true });
    setPreviewPdfProgressVisible(false);
    clearTimeout(resizeTimer);
    clearTimeout(hydrateHeavyTimer);
    clearTimeout(searchDebounceTimer);
    clearTimeout(noteSaveTimer);
    clearTimeout(selectionPopoverTimer);
    clearTimeout(progressSaveTimer);
    clearAllHdTiles();
    if (progressRaf) {
      cancelAnimationFrame(progressRaf);
      progressRaf = null;
    }
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = null;
    }
    cancelAllRenders();
    if (io) {
      io.disconnect();
      io = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    outlineCloseBtn.removeEventListener("click", onOutlineCloseClick);
    toolbar.removeEventListener("click", onToolbarClick);
    viewport.removeEventListener("pointerdown", onViewportPointerDownPlaceNote);
    viewport.removeEventListener("click", onViewportClick);
    viewport.removeEventListener("mouseup", scheduleSelectionPopoverCheck);
    viewport.removeEventListener("keyup", scheduleSelectionPopoverCheck);
    viewport.removeEventListener("scroll", onViewportScroll);
    viewport.removeEventListener("scroll", hideHighlightPopover);
    viewport.removeEventListener("wheel", onViewportWheel);
    viewport.removeEventListener("pointerdown", onViewportManualInteract);
    viewport.removeEventListener("touchstart", onViewportManualInteract);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onWindowBlur);
    window.removeEventListener("beforeunload", flushCurrentPdfPosition);
    window.removeEventListener("pagehide", flushCurrentPdfPosition);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    document.removeEventListener("selectionchange", onDocumentSelectionChange);
    if (modal) {
      modal.classList.remove("is-fullscreen");
      modal.classList.remove("is-pdf-preview");
    }
    if (dialog) {
      dialog.classList.remove("is-pdf-preview");
    }
    restoreWindowFromFullscreen();
    syncOverlayStackHost(true);
    if (dialog && document.fullscreenElement === dialog) {
      document.exitFullscreen().catch(() => {});
    }
    if (pdfDoc) {
      pdfDoc.destroy().catch(() => {});
      pdfDoc = null;
    }
  };

  try {
    const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
    pdfDoc = await loadingTask.promise;
    if (destroyed) {
      pdfDoc.destroy().catch(() => {});
      return;
    }

    numPages = pdfDoc.numPages;
    docKey = getPdfDocKey();
    const savedPage = numPages > 1 ? getSavedPdfPage(docKey, getLegacyPdfDocKey()) : null;
    setPreviewMeta({ extension: "pdf", size: payload.size, pageCount: numPages, fileName: payload.file_name });
    setPreviewPdfProgressVisible(true);
    if (
      state.activeSubject?.id &&
      state.activePreview?.relPath &&
      !state.activePreview.isMisitio &&
      !state.activePreview.isSakaiAttachment &&
      typeof cacheSubjectPdfPageCount === "function"
    ) {
      cacheSubjectPdfPageCount(
        state.activeSubject.id,
        state.activePreview.relPath,
        payload.size,
        state.activePreview.lastModified || "",
        numPages
      );
    }

    const firstPage = await pdfDoc.getPage(1);
    if (destroyed) return;
    const firstVp = firstPage.getViewport({ scale: 1, rotation: 0 });
    pageMeta = Array.from({ length: numPages }, () => ({
      baseWidth: firstVp.width,
      baseHeight: firstVp.height,
    }));

    defaultFitMode = firstVp.width > firstVp.height ? "height" : "width";
    fitMode = defaultFitMode;
    scale = computeFitScale(fitMode);
    pagesContainer.innerHTML = "";
    pageSlots = [];

    const frag = document.createDocumentFragment();
    for (let p = 1; p <= numPages; p++) {
      const slot = document.createElement("div");
      slot.className = "pdf-page-slot";
      slot.dataset.page = String(p);
      slot.style.width = `${Math.round(firstVp.width * scale)}px`;
      slot.style.height = `${Math.round(firstVp.height * scale)}px`;
      frag.appendChild(slot);
      pageSlots.push(slot);
    }
    pagesContainer.appendChild(frag);
    updateToolbarUI();
    syncScrollProgress(true);

    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          if (destroyed) return;
          for (const entry of entries) {
            if (entry.isIntersecting) {
              const pNum = parseInt(entry.target.dataset.page, 10);
              if (pNum) renderPage(pNum);
            }
          }
        },
        { root: viewport, rootMargin: "600px 0px" }
      );
      pageSlots.forEach((slot) => io.observe(slot));
    }

    renderVisiblePages();
    startBackgroundPrerender();
    loadOutline();
    loadPdfAnnotations(docKey, getLegacyPdfDocKey()).then((loaded) => {
      if (destroyed) return;
      annotations = loaded;
      renderAllPagesAnnotations();
      renderAnnotationsSidebar();
      syncBookmarkBtnUI();
    });

    if (savedPage && savedPage > 1 && savedPage < numPages) {
      showResumeCallout(savedPage);
    } else if (savedPage && savedPage >= numPages) {
      // Closed on last page previously: keep it saved as 100% completed
      savePdfPage(docKey, numPages, numPages, 100);
    } else if (docKey && numPages === 1 && Math.round(computeScrollProgressPct()) >= 100) {
      savePdfPage(docKey, 1, 1, 100);
    }
  } catch (err) {
    if (destroyed) return;
    // Fallback to native iframe if PDF.js cannot parse this PDF
    if (state.pdfViewerCleanup) {
      state.pdfViewerCleanup();
      state.pdfViewerCleanup = null;
    }
    body.innerHTML = "";
    const pageCount = await getPdfPageCount(bytes);
    setPreviewMeta({ extension: "pdf", size: payload.size, pageCount, fileName: payload.file_name });
    const iframe = document.createElement("iframe");
    iframe.className = "preview-iframe";
    iframe.src = `${blobUrl}#toolbar=0&navpanes=0`;
    body.appendChild(iframe);
  }
}

function renderZoomableImagePreview(body, blobUrl, payload) {
  if (state.imageZoomCleanup) {
    state.imageZoomCleanup();
    state.imageZoomCleanup = null;
  }

  const stage = document.createElement("div");
  stage.className = "image-viewer-stage";

  const img = document.createElement("img");
  img.className = "image-viewer-img";
  img.src = blobUrl;
  img.alt = payload.file_name || t("preview.imageAlt");
  img.draggable = false;

  const controls = document.createElement("div");
  controls.className = "image-zoom-controls";
  controls.innerHTML = `
    <button type="button" class="zoom-btn" data-zoom="out" title="${escapeHtml(t("preview.zoomOutTitle"))}">${svgIcon("zoomOut", 15)}</button>
    <button type="button" class="zoom-level-btn" data-zoom="reset" title="${escapeHtml(t("preview.zoomResetTitle"))}">100%</button>
    <button type="button" class="zoom-btn" data-zoom="in" title="${escapeHtml(t("preview.zoomInTitle"))}">${svgIcon("zoomIn", 15)}</button>
    <button type="button" class="zoom-btn" data-zoom="reset" title="${escapeHtml(t("preview.zoomFitTitle"))}">${svgIcon("rotateCcw", 14)}</button>
  `;

  stage.append(img, controls);
  body.appendChild(stage);

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let isPanning = false;
  let panStartX = 0;
  let panStartY = 0;
  const MIN_SCALE = 0.25;
  const MAX_SCALE = 6;

  const levelBtn = controls.querySelector(".zoom-level-btn");

  const applyTransform = () => {
    if (scale <= 1) {
      tx = 0;
      ty = 0;
    }
    img.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    levelBtn.textContent = `${Math.round(scale * 100)}%`;
    stage.classList.toggle("is-zoomed", scale > 1);
  };

  const setZoom = (nextScale) => {
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
    applyTransform();
  };

  const zoomIn = () => setZoom(scale * 1.25);
  const zoomOut = () => setZoom(scale / 1.25);
  const resetZoom = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    applyTransform();
  };

  controls.addEventListener("click", (e) => {
    e.stopPropagation();
    const btn = e.target.closest("[data-zoom]");
    if (!btn) return;
    const action = btn.dataset.zoom;
    if (action === "in") zoomIn();
    else if (action === "out") zoomOut();
    else resetZoom();
  });

  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom(scale * factor);
    },
    { passive: false }
  );

  stage.addEventListener("dblclick", (e) => {
    if (e.target.closest(".image-zoom-controls")) return;
    if (scale > 1.05) {
      resetZoom();
    } else {
      setZoom(2.2);
    }
  });

  stage.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest(".image-zoom-controls")) return;
    if (scale <= 1) {
      zoomIn();
      return;
    }
    isPanning = true;
    panStartX = e.clientX - tx;
    panStartY = e.clientY - ty;
    stage.classList.add("is-panning");
  });

  const onMouseMove = (e) => {
    if (!isPanning) return;
    tx = e.clientX - panStartX;
    ty = e.clientY - panStartY;
    applyTransform();
  };

  const onMouseUp = () => {
    if (!isPanning) return;
    isPanning = false;
    stage.classList.remove("is-panning");
  };

  const onKeyDown = (e) => {
    if (!isModalVisible($("preview-modal"))) return;
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomIn();
    } else if (e.key === "-") {
      e.preventDefault();
      zoomOut();
    } else if (e.key === "0") {
      e.preventDefault();
      resetZoom();
    }
  };

  stage.addEventListener("contextmenu", (e) => {
    openCustomContextMenu(
      e,
      [
        { label: t("preview.ctxZoomIn"), icon: "zoomIn", action: zoomIn },
        { label: t("preview.ctxZoomOut"), icon: "zoomOut", action: zoomOut },
        { label: t("preview.ctxZoomReset"), icon: "rotateCcw", action: resetZoom },
        { type: "separator" },
        {
          label: t("files.ctxOpenInApp"),
          icon: "externalLink",
          action: () => {
            if (state.activePreview?.local_path) {
              const localPath = state.activePreview.local_path;
              const fname = state.activePreview.file_name || "Documento";
              openWithDesktopAppModal(fname, () => invoke("open_local_file", { path: localPath }));
            }
          },
        },
        {
          label: t("preview.ctxSaveImageAs"),
          icon: "download",
          action: () => {
            if (state.activePreview) {
              if (state.activePreview.isSakaiAttachment) {
                downloadSakaiAttachment(state.activePreview.url, state.activePreview.file_name, true);
              } else if (state.activePreview.isMisitio) {
                downloadMisitioFile(state.activePreview.relPath, state.activePreview.file_name, true);
              } else {
                downloadFile(state.activePreview.relPath, state.activePreview.file_name, true);
              }
            }
          },
        },
      ],
      payload.file_name
    );
  });

  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("keydown", onKeyDown);

  state.imageZoomCleanup = () => {
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("keydown", onKeyDown);
  };
}

function closePreview() {
  closePdfPrintModal({ force: true });
  const wasSubjectPreview = Boolean(state.activePreview && !state.activePreview.isMisitio && !state.activePreview.isSakaiAttachment);
  if (state.pdfViewerCleanup) {
    state.pdfViewerCleanup();
    state.pdfViewerCleanup = null;
  }
  state.pdfViewerActions = null;
  setPreviewPdfProgressVisible(false);
  if (state.imageZoomCleanup) {
    state.imageZoomCleanup();
    state.imageZoomCleanup = null;
  }
  state.activePreview = null;
  if (wasSubjectPreview && state.activeSubject) {
    renderFilesTable();
  }
  closeModalAnimated($("preview-modal"), () => {
    $("preview-body").innerHTML = "";
    revokePreviewBlobs();
  });
}

// ==========================================
// INTEGRATED CUSTOM PDF PRINT MODAL
// ==========================================
const PRINT_PREFS_STORAGE_KEY = "recursos_upna_print_prefs_v1";
const PRINT_PAPER_DIMENSIONS_MM = {
  A4: { w: 210, h: 297 },
  Letter: { w: 215.9, h: 279.4 },
  A3: { w: 297, h: 420 },
  A5: { w: 148, h: 210 },
  Legal: { w: 215.9, h: 355.6 },
};

const pdfPrintState = {
  initialized: false,
  ctx: null, // { pdfDoc, numPages, currentPage, rotation, fileName, pdfBytes }
  printers: [],
  selectedPrinterName: "",
  pagesMode: "all", // "all" | "current" | "custom"
  customPagesText: "",
  selectedPages: [],
  copies: 1,
  orientation: "auto", // "auto" | "portrait" | "landscape"
  colorMode: "color", // "color" | "grayscale"
  duplex: "none", // "none" | "long" | "short"
  paperSize: "A4",
  scaleMode: "fit", // "fit" | "actual"
  previewIndex: 0,
  previewToken: 0,
  activePreviewRenderTask: null,
  isPrinting: false,
  abortRequested: false,
  activeJobId: null,
};

function loadPrintPrefs() {
  try {
    const raw = localStorage.getItem(PRINT_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function savePrintPrefs() {
  try {
    localStorage.setItem(
      PRINT_PREFS_STORAGE_KEY,
      JSON.stringify({
        printerName: pdfPrintState.selectedPrinterName,
        orientation: pdfPrintState.orientation,
        colorMode: pdfPrintState.colorMode,
        duplex: pdfPrintState.duplex,
        paperSize: pdfPrintState.paperSize,
        scaleMode: pdfPrintState.scaleMode,
      })
    );
  } catch {
    // ignore storage errors
  }
}

function parsePrintPageRange(text, numPages) {
  const cleaned = String(text || "").trim();
  if (!cleaned) {
    return { pages: [], error: t("print.errorEmptyRange") };
  }
  const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) {
    return { pages: [], error: t("print.errorEmptyRange") };
  }
  const pageSet = new Set();
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n < 1 || n > numPages) {
        return { pages: [], error: t("print.errorPageBounds", { max: numPages }) };
      }
      pageSet.add(n);
    } else if (/^\d+\s*-\s*\d+$/.test(part)) {
      const [aStr, bStr] = part.split("-").map((s) => s.trim());
      const a = Number(aStr);
      const b = Number(bStr);
      if (a < 1 || b < 1 || a > numPages || b > numPages) {
        return { pages: [], error: t("print.errorPageBounds", { max: numPages }) };
      }
      if (a > b) {
        return { pages: [], error: t("print.errorInvalidRange") };
      }
      for (let p = a; p <= b; p++) pageSet.add(p);
    } else {
      return { pages: [], error: t("print.errorInvalidRange") };
    }
  }
  const pages = Array.from(pageSet).sort((a, b) => a - b);
  return { pages, error: null };
}

function formatPagesAsRanges(pages) {
  if (!pages.length) return "";
  const ranges = [];
  let start = pages[0];
  let prev = pages[0];
  for (let i = 1; i < pages.length; i++) {
    if (pages[i] === prev + 1) {
      prev = pages[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = pages[i];
      prev = pages[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(",");
}

function uint8ArrayToBase64(bytes) {
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(""));
}

async function compressBytesZlib(bytes) {
  if (typeof CompressionStream === "undefined") {
    return { base64: uint8ArrayToBase64(bytes), compressed: false };
  }
  try {
    const cs = new CompressionStream("deflate");
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const outBuf = await new Response(cs.readable).arrayBuffer();
    return { base64: uint8ArrayToBase64(new Uint8Array(outBuf)), compressed: true };
  } catch {
    return { base64: uint8ArrayToBase64(bytes), compressed: false };
  }
}

function getSelectedSystemPrinter() {
  return pdfPrintState.printers.find((p) => p.name === pdfPrintState.selectedPrinterName) || null;
}

function syncPrintSegmentedUI(groupId, attr, value) {
  const group = $(groupId);
  if (!group) return;
  group.querySelectorAll(".print-seg-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.getAttribute(attr) === value);
  });
}

function recomputePrintSelectedPages() {
  const ctx = pdfPrintState.ctx;
  const errorEl = $("print-pages-error");
  if (!ctx) {
    pdfPrintState.selectedPages = [];
    return false;
  }
  let pages = [];
  let error = null;
  if (pdfPrintState.pagesMode === "all") {
    pages = Array.from({ length: ctx.numPages }, (_, i) => i + 1);
  } else if (pdfPrintState.pagesMode === "current") {
    pages = [Math.min(ctx.numPages, Math.max(1, ctx.currentPage || 1))];
  } else {
    const parsed = parsePrintPageRange(pdfPrintState.customPagesText, ctx.numPages);
    pages = parsed.pages;
    error = parsed.error;
  }

  pdfPrintState.selectedPages = pages;
  if (pdfPrintState.previewIndex >= pages.length) {
    pdfPrintState.previewIndex = Math.max(0, pages.length - 1);
  }

  if (error) {
    errorEl.textContent = error;
    errorEl.classList.remove("hidden");
  } else {
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  }

  updatePrintSummaryAndButtons();
  return !error && pages.length > 0;
}

function updatePrintSummaryAndButtons() {
  const badge = $("pdf-print-summary-badge");
  const submitBtn = $("btn-print-submit");
  const prevBtn = $("btn-print-prev-page");
  const nextBtn = $("btn-print-next-page");
  const counterEl = $("pdf-print-preview-counter");

  const pageCount = pdfPrintState.selectedPages.length;
  const copies = Math.min(99, Math.max(1, Number(pdfPrintState.copies) || 1));
  const sheetsPerCopy = pdfPrintState.duplex !== "none" ? Math.ceil(pageCount / 2) : pageCount;
  const totalSheets = sheetsPerCopy * copies;

  if (pageCount > 0) {
    const pagesLabel = pageCount === 1 ? t("print.onePage") : t("print.manyPages", { count: pageCount });
    const sheetsLabel = totalSheets === 1 ? t("print.oneSheet") : t("print.manySheets", { count: totalSheets });
    badge.textContent = `${pagesLabel} · ${sheetsLabel}`;
    badge.classList.remove("hidden");
  } else {
    badge.textContent = "";
    badge.classList.add("hidden");
  }

  if (pageCount > 0) {
    counterEl.textContent = `${pdfPrintState.previewIndex + 1} / ${pageCount}`;
    prevBtn.disabled = pdfPrintState.previewIndex <= 0;
    nextBtn.disabled = pdfPrintState.previewIndex >= pageCount - 1;
  } else {
    counterEl.textContent = "0 / 0";
    prevBtn.disabled = true;
    nextBtn.disabled = true;
  }

  const hasPrinter = Boolean(getSelectedSystemPrinter());
  submitBtn.disabled = pdfPrintState.isPrinting || !hasPrinter || pageCount === 0;
}

function syncSelectedPrinterCapabilitiesUI() {
  const printer = getSelectedSystemPrinter();
  const statusWrap = $("print-printer-status");
  const statusText = $("print-printer-status-text");
  const duplexGroup = $("print-duplex-group");
  const duplexExtraBtns = duplexGroup
    ? duplexGroup.querySelectorAll('[data-duplex="long"], [data-duplex="short"]')
    : [];
  const duplexNoneBtn = duplexGroup?.querySelector('[data-duplex="none"]');
  const duplexHint = $("print-duplex-hint");
  const colorGroup = $("print-color-group");
  const colorBtn = colorGroup?.querySelector('[data-color="color"]');
  const colorHint = $("print-color-hint");

  statusWrap.className = "print-printer-status";

  if (!printer) {
    statusWrap.classList.add("status-offline");
    statusText.textContent = t("print.noPrintersFound");
    if (duplexNoneBtn) duplexNoneBtn.disabled = true;
    duplexExtraBtns.forEach((b) => { b.disabled = true; });
    duplexHint.classList.add("hidden");
    colorHint.classList.add("hidden");
    if (colorBtn) colorBtn.disabled = false;
    updatePrintSummaryAndButtons();
    return;
  }

  statusWrap.classList.add(`status-${printer.status || "unknown"}`);
  const statusMap = {
    ready: t("print.statusReady"),
    busy: t("print.statusBusy"),
    paused: t("print.statusPaused"),
    offline: t("print.statusOffline"),
    error: t("print.statusError"),
  };
  const parts = [statusMap[printer.status] || t("print.statusReady")];
  if (printer.is_default) parts.push(t("print.defaultBadge"));
  if (printer.is_virtual) parts.push(t("print.virtualBadge"));
  statusText.textContent = parts.join(" · ");

  // Duplex capability
  if (duplexNoneBtn) duplexNoneBtn.disabled = pdfPrintState.isPrinting;
  if (printer.supports_duplex) {
    duplexExtraBtns.forEach((b) => { b.disabled = pdfPrintState.isPrinting; });
    duplexHint.classList.add("hidden");
  } else {
    pdfPrintState.duplex = "none";
    duplexExtraBtns.forEach((b) => { b.disabled = true; });
    duplexHint.textContent = t("print.duplexUnsupported");
    duplexHint.classList.remove("hidden");
  }
  syncPrintSegmentedUI("print-duplex-group", "data-duplex", pdfPrintState.duplex);

  // Color capability
  if (printer.supports_color) {
    if (colorBtn) colorBtn.disabled = pdfPrintState.isPrinting;
    colorHint.classList.add("hidden");
  } else {
    pdfPrintState.colorMode = "grayscale";
    if (colorBtn) colorBtn.disabled = true;
    colorHint.textContent = t("print.colorUnsupported");
    colorHint.classList.remove("hidden");
  }
  syncPrintSegmentedUI("print-color-group", "data-color", pdfPrintState.colorMode);
  updatePrintSummaryAndButtons();
}

async function loadSystemPrintersIntoModal() {
  const select = $("print-printer-select");
  const refreshBtn = $("btn-print-refresh-printers");
  const statusWrap = $("print-printer-status");
  const statusText = $("print-printer-status-text");

  refreshBtn.classList.add("is-spinning");
  statusWrap.className = "print-printer-status";
  statusText.textContent = t("print.loadingPrinters");

  try {
    const printers = await invoke("list_system_printers");
    pdfPrintState.printers = Array.isArray(printers) ? printers : [];
    select.innerHTML = "";

    if (!pdfPrintState.printers.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = t("print.noPrintersFound");
      select.appendChild(opt);
      pdfPrintState.selectedPrinterName = "";
    } else {
      const prefs = loadPrintPrefs();
      const preferred =
        pdfPrintState.selectedPrinterName ||
        prefs.printerName ||
        "";
      const match =
        pdfPrintState.printers.find((p) => p.name === preferred) ||
        pdfPrintState.printers.find((p) => p.is_default) ||
        pdfPrintState.printers[0];

      pdfPrintState.selectedPrinterName = match.name;

      for (const p of pdfPrintState.printers) {
        const opt = document.createElement("option");
        opt.value = p.name;
        opt.textContent = p.is_default ? `${p.name} (${t("print.defaultBadge")})` : p.name;
        if (p.name === match.name) opt.selected = true;
        select.appendChild(opt);
      }
    }
  } catch (err) {
    pdfPrintState.printers = [];
    pdfPrintState.selectedPrinterName = "";
    select.innerHTML = `<option value="">${escapeHtml(t("print.noPrintersFound"))}</option>`;
    showToast(t("preview.pdfPrintError", { err: String(err?.message || err) }), "error");
  } finally {
    refreshBtn.classList.remove("is-spinning");
    syncSelectedPrinterCapabilitiesUI();
  }
}

async function renderPrintPreviewPage() {
  const ctx = pdfPrintState.ctx;
  const sheet = $("pdf-print-sheet");
  const canvas = $("pdf-print-preview-canvas");
  const loading = $("pdf-print-preview-loading");
  const metaEl = $("pdf-print-preview-meta");
  const stage = sheet?.parentElement;

  if (!ctx || !sheet || !canvas || !stage) return;

  const token = ++pdfPrintState.previewToken;
  if (pdfPrintState.activePreviewRenderTask) {
    try {
      pdfPrintState.activePreviewRenderTask.cancel();
    } catch {
      // ignore
    }
    pdfPrintState.activePreviewRenderTask = null;
  }

  if (!pdfPrintState.selectedPages.length) {
    const c2d = canvas.getContext("2d");
    canvas.width = 1;
    canvas.height = 1;
    c2d?.clearRect(0, 0, 1, 1);
    metaEl.textContent = "";
    loading.classList.add("hidden");
    return;
  }

  const pageNum = pdfPrintState.selectedPages[pdfPrintState.previewIndex] || pdfPrintState.selectedPages[0];
  loading.classList.remove("hidden");

  try {
    const page = await ctx.pdfDoc.getPage(pageNum);
    if (token !== pdfPrintState.previewToken) return;

    const baseVp = page.getViewport({ scale: 1.0, rotation: ctx.rotation || 0 });
    const pageIsLandscape = baseVp.width > baseVp.height;
    const sheetIsLandscape =
      pdfPrintState.orientation === "landscape" ||
      (pdfPrintState.orientation === "auto" && pageIsLandscape);

    const paperDims = PRINT_PAPER_DIMENSIONS_MM[pdfPrintState.paperSize] || PRINT_PAPER_DIMENSIONS_MM.A4;
    const sheetMmW = sheetIsLandscape ? paperDims.h : paperDims.w;
    const sheetMmH = sheetIsLandscape ? paperDims.w : paperDims.h;

    const stageRect = stage.getBoundingClientRect();
    const maxW = Math.max(160, stageRect.width - 44);
    const maxH = Math.max(160, stageRect.height - 44);
    const sheetAspect = sheetMmW / sheetMmH;
    let sheetPxW = maxW;
    let sheetPxH = sheetPxW / sheetAspect;
    if (sheetPxH > maxH) {
      sheetPxH = maxH;
      sheetPxW = sheetPxH * sheetAspect;
    }
    sheetPxW = Math.round(sheetPxW);
    sheetPxH = Math.round(sheetPxH);

    sheet.style.width = `${sheetPxW}px`;
    sheet.style.height = `${sheetPxH}px`;

    // Determine CSS display size of page inside the sheet
    let drawCssW = sheetPxW;
    let drawCssH = sheetPxH;
    if (pdfPrintState.scaleMode === "actual") {
      const pageMmW = (baseVp.width / 72) * 25.4;
      const pageMmH = (baseVp.height / 72) * 25.4;
      drawCssW = (pageMmW / sheetMmW) * sheetPxW;
      drawCssH = (pageMmH / sheetMmH) * sheetPxH;
      canvas.classList.add("is-actual-scale");
    } else {
      const fitScale = Math.min(sheetPxW / baseVp.width, sheetPxH / baseVp.height);
      drawCssW = baseVp.width * fitScale;
      drawCssH = baseVp.height * fitScale;
      canvas.classList.remove("is-actual-scale");
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const renderScale = Math.max(0.2, (drawCssW / baseVp.width) * dpr);
    const renderVp = page.getViewport({ scale: renderScale, rotation: ctx.rotation || 0 });

    canvas.width = Math.max(1, Math.round(renderVp.width));
    canvas.height = Math.max(1, Math.round(renderVp.height));
    canvas.style.width = `${Math.round(drawCssW)}px`;
    canvas.style.height = `${Math.round(drawCssH)}px`;
    canvas.classList.toggle("is-grayscale", pdfPrintState.colorMode === "grayscale");

    const c2d = canvas.getContext("2d", { alpha: false });
    c2d.fillStyle = "#ffffff";
    c2d.fillRect(0, 0, canvas.width, canvas.height);

    const task = page.render({ canvasContext: c2d, viewport: renderVp });
    pdfPrintState.activePreviewRenderTask = task;
    await task.promise;
    if (token !== pdfPrintState.previewToken) return;
    pdfPrintState.activePreviewRenderTask = null;

    const orientLabel = sheetIsLandscape ? t("print.orientLandscape") : t("print.orientPortrait");
    metaEl.textContent = `${t("print.pdfPageLabel", { page: pageNum })} · ${pdfPrintState.paperSize} · ${orientLabel}`;
  } catch (err) {
    if (err?.name !== "RenderingCancelledException" && token === pdfPrintState.previewToken) {
      metaEl.textContent = "";
    }
  } finally {
    if (token === pdfPrintState.previewToken) {
      loading.classList.add("hidden");
    }
  }
}

function setPrintModalBusy(busy, progressPct = 0, progressText = "") {
  pdfPrintState.isPrinting = busy;
  const wrap = $("print-progress-wrap");
  const fill = $("print-progress-fill");
  const textEl = $("print-progress-text");
  const controls = document.querySelector(".pdf-print-controls");

  if (busy) {
    wrap.classList.remove("hidden");
    fill.style.width = `${Math.min(100, Math.max(0, progressPct))}%`;
    textEl.textContent = progressText;
  } else {
    wrap.classList.add("hidden");
    fill.style.width = "0%";
    textEl.textContent = "";
  }

  if (controls) {
    controls.querySelectorAll("input, select, button").forEach((el) => {
      el.disabled = busy;
    });
  }
  if (!busy) {
    syncSelectedPrinterCapabilitiesUI();
  }
  updatePrintSummaryAndButtons();
}

async function executePdfPrintJob() {
  const ctx = pdfPrintState.ctx;
  const printer = getSelectedSystemPrinter();
  if (!ctx || !printer || pdfPrintState.isPrinting) return;
  if (!recomputePrintSelectedPages()) return;

  savePrintPrefs();

  const pages = [...pdfPrintState.selectedPages];
  const copies = Math.min(99, Math.max(1, Number(pdfPrintState.copies) || 1));
  const docTitle = ctx.fileName || "documento.pdf";

  pdfPrintState.abortRequested = false;
  pdfPrintState.activeJobId = null;

  try {
    const backend = await invoke("get_print_backend");

    if (backend === "cups") {
      setPrintModalBusy(true, 35, t("print.sendingToPrinter"));
      const isAll = pages.length === ctx.numPages;
      await invoke("print_pdf_cups", {
        req: {
          printer_name: printer.name,
          document_title: docTitle,
          copies,
          page_ranges: isAll ? null : formatPagesAsRanges(pages),
          orientation: pdfPrintState.orientation,
          color_mode: pdfPrintState.colorMode,
          duplex: pdfPrintState.duplex,
          paper_size: pdfPrintState.paperSize,
          scale_mode: pdfPrintState.scaleMode,
          pdf_base64: uint8ArrayToBase64(ctx.pdfBytes),
        },
      });
      setPrintModalBusy(false);
      showToast(t("print.successToast", { printer: printer.name }), "success");
      closePdfPrintModal({ force: true });
      return;
    }

    // Windows native GDI streaming print job
    let outputPath = null;
    if (printer.needs_output_file) {
      outputPath = await invoke("pick_print_output_file", { defaultName: docTitle });
      if (!outputPath) {
        return; // User cancelled Save dialog
      }
    }

    setPrintModalBusy(true, 2, t("print.startingJob"));

    const jobId = await invoke("print_job_start", {
      req: {
        printer_name: printer.name,
        document_title: docTitle,
        copies,
        orientation: pdfPrintState.orientation,
        color_mode: pdfPrintState.colorMode,
        duplex: pdfPrintState.duplex,
        paper_size: pdfPrintState.paperSize,
        scale_mode: pdfPrintState.scaleMode,
        output_path: outputPath,
      },
    });
    pdfPrintState.activeJobId = jobId;

    for (let i = 0; i < pages.length; i++) {
      if (pdfPrintState.abortRequested) {
        await invoke("print_job_cancel", { jobId }).catch(() => {});
        pdfPrintState.activeJobId = null;
        setPrintModalBusy(false);
        showToast(t("print.cancelledToast"), "info");
        return;
      }

      const pageNum = pages[i];
      const pct = Math.round(((i + 0.5) / pages.length) * 94);
      setPrintModalBusy(
        true,
        pct,
        t("print.printingPageProgress", { current: i + 1, total: pages.length })
      );

      const page = await ctx.pdfDoc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1.0, rotation: ctx.rotation || 0 });
      const targetScale = 250 / 72; // ~250 DPI crisp print output
      const maxDim = 2800;
      const longSide = Math.max(baseVp.width, baseVp.height, 1);
      const safeScale = Math.min(targetScale, maxDim / longSide);
      const vp = page.getViewport({ scale: safeScale, rotation: ctx.rotation || 0 });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const c2d = canvas.getContext("2d", { alpha: false });
      c2d.fillStyle = "#ffffff";
      c2d.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: c2d, viewport: vp }).promise;

      if (pdfPrintState.abortRequested) {
        canvas.width = 0;
        canvas.height = 0;
        await invoke("print_job_cancel", { jobId }).catch(() => {});
        pdfPrintState.activeJobId = null;
        setPrintModalBusy(false);
        showToast(t("print.cancelledToast"), "info");
        return;
      }

      const imgData = c2d.getImageData(0, 0, canvas.width, canvas.height);
      const payload = await compressBytesZlib(
        new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength)
      );
      const w = canvas.width;
      const h = canvas.height;
      canvas.width = 0;
      canvas.height = 0;

      await invoke("print_job_add_page", {
        req: {
          job_id: jobId,
          width: w,
          height: h,
          page_width_pt: baseVp.width,
          page_height_pt: baseVp.height,
          is_landscape: baseVp.width > baseVp.height,
          rgba_base64: payload.base64,
          compressed: payload.compressed,
        },
      });
    }

    setPrintModalBusy(true, 98, t("print.finishingJob"));
    await invoke("print_job_finish", { jobId });
    pdfPrintState.activeJobId = null;
    setPrintModalBusy(false);
    showToast(t("print.successToast", { printer: printer.name }), "success");
    closePdfPrintModal({ force: true });
  } catch (err) {
    if (pdfPrintState.activeJobId) {
      await invoke("print_job_cancel", { jobId: pdfPrintState.activeJobId }).catch(() => {});
      pdfPrintState.activeJobId = null;
    }
    setPrintModalBusy(false);
    if (!pdfPrintState.abortRequested) {
      showToast(t("preview.pdfPrintError", { err: String(err?.message || err) }), "error");
    }
  }
}

function initPdfPrintModalOnce() {
  if (pdfPrintState.initialized) return;
  pdfPrintState.initialized = true;

  const modal = $("pdf-print-modal");
  $("btn-print-close").addEventListener("click", () => closePdfPrintModal());
  $("btn-print-cancel").addEventListener("click", () => closePdfPrintModal());
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closePdfPrintModal();
  });

  $("btn-print-refresh-printers").addEventListener("click", () => {
    if (!pdfPrintState.isPrinting) loadSystemPrintersIntoModal();
  });

  $("print-printer-select").addEventListener("change", (e) => {
    pdfPrintState.selectedPrinterName = e.target.value;
    syncSelectedPrinterCapabilitiesUI();
    savePrintPrefs();
    renderPrintPreviewPage();
  });

  $("print-pages-mode-group").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pages-mode]");
    if (!btn || btn.disabled) return;
    pdfPrintState.pagesMode = btn.getAttribute("data-pages-mode");
    syncPrintSegmentedUI("print-pages-mode-group", "data-pages-mode", pdfPrintState.pagesMode);
    $("print-pages-custom-wrap").classList.toggle("hidden", pdfPrintState.pagesMode !== "custom");
    if (pdfPrintState.pagesMode === "custom") {
      if (!$("print-pages-custom").value.trim() && pdfPrintState.ctx) {
        $("print-pages-custom").value = `1-${pdfPrintState.ctx.numPages}`;
        pdfPrintState.customPagesText = $("print-pages-custom").value;
      }
      $("print-pages-custom").focus();
    }
    pdfPrintState.previewIndex = 0;
    recomputePrintSelectedPages();
    renderPrintPreviewPage();
  });

  $("print-pages-custom").addEventListener("input", (e) => {
    pdfPrintState.customPagesText = e.target.value;
    pdfPrintState.previewIndex = 0;
    recomputePrintSelectedPages();
    renderPrintPreviewPage();
  });

  const setCopies = (val) => {
    const n = Math.min(99, Math.max(1, Math.round(Number(val) || 1)));
    pdfPrintState.copies = n;
    $("print-copies").value = String(n);
    updatePrintSummaryAndButtons();
  };
  $("btn-print-copies-dec").addEventListener("click", () => setCopies(pdfPrintState.copies - 1));
  $("btn-print-copies-inc").addEventListener("click", () => setCopies(pdfPrintState.copies + 1));
  $("print-copies").addEventListener("input", (e) => {
    const parsed = parseInt(e.target.value, 10);
    if (!Number.isNaN(parsed)) {
      pdfPrintState.copies = Math.min(99, Math.max(1, parsed));
      updatePrintSummaryAndButtons();
    }
  });
  $("print-copies").addEventListener("blur", () => setCopies($("print-copies").value));

  $("print-paper-size").addEventListener("change", (e) => {
    pdfPrintState.paperSize = e.target.value;
    savePrintPrefs();
    renderPrintPreviewPage();
  });

  $("print-orientation-group").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-orientation]");
    if (!btn || btn.disabled) return;
    pdfPrintState.orientation = btn.getAttribute("data-orientation");
    syncPrintSegmentedUI("print-orientation-group", "data-orientation", pdfPrintState.orientation);
    savePrintPrefs();
    renderPrintPreviewPage();
  });

  $("print-color-group").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-color]");
    if (!btn || btn.disabled) return;
    pdfPrintState.colorMode = btn.getAttribute("data-color");
    syncPrintSegmentedUI("print-color-group", "data-color", pdfPrintState.colorMode);
    savePrintPrefs();
    renderPrintPreviewPage();
  });

  $("print-duplex-group").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-duplex]");
    if (!btn || btn.disabled) return;
    pdfPrintState.duplex = btn.getAttribute("data-duplex");
    syncPrintSegmentedUI("print-duplex-group", "data-duplex", pdfPrintState.duplex);
    savePrintPrefs();
    updatePrintSummaryAndButtons();
  });

  $("print-scale-group").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-scale]");
    if (!btn || btn.disabled) return;
    pdfPrintState.scaleMode = btn.getAttribute("data-scale");
    syncPrintSegmentedUI("print-scale-group", "data-scale", pdfPrintState.scaleMode);
    savePrintPrefs();
    renderPrintPreviewPage();
  });

  $("btn-print-prev-page").addEventListener("click", () => {
    if (pdfPrintState.previewIndex > 0) {
      pdfPrintState.previewIndex--;
      updatePrintSummaryAndButtons();
      renderPrintPreviewPage();
    }
  });
  $("btn-print-next-page").addEventListener("click", () => {
    if (pdfPrintState.previewIndex < pdfPrintState.selectedPages.length - 1) {
      pdfPrintState.previewIndex++;
      updatePrintSummaryAndButtons();
      renderPrintPreviewPage();
    }
  });

  $("btn-print-submit").addEventListener("click", () => {
    executePdfPrintJob();
  });

  window.addEventListener("resize", () => {
    if (isModalVisible($("pdf-print-modal"))) {
      renderPrintPreviewPage();
    }
  });
}

function openPdfPrintModal(ctx) {
  if (!ctx || !ctx.pdfDoc) return;
  initPdfPrintModalOnce();

  const prefs = loadPrintPrefs();
  pdfPrintState.ctx = ctx;
  pdfPrintState.pagesMode = "all";
  pdfPrintState.customPagesText = "";
  pdfPrintState.copies = 1;
  pdfPrintState.orientation = ["auto", "portrait", "landscape"].includes(prefs.orientation)
    ? prefs.orientation
    : "auto";
  pdfPrintState.colorMode = ["color", "grayscale"].includes(prefs.colorMode)
    ? prefs.colorMode
    : "color";
  pdfPrintState.duplex = ["none", "long", "short"].includes(prefs.duplex) ? prefs.duplex : "none";
  pdfPrintState.paperSize = PRINT_PAPER_DIMENSIONS_MM[prefs.paperSize] ? prefs.paperSize : "A4";
  pdfPrintState.scaleMode = ["fit", "actual"].includes(prefs.scaleMode) ? prefs.scaleMode : "fit";
  pdfPrintState.previewIndex = 0;
  pdfPrintState.abortRequested = false;

  $("pdf-print-filename").textContent = ctx.fileName || "documento.pdf";
  $("btn-print-pages-current").textContent = t("print.pagesCurrentNum", { page: ctx.currentPage || 1 });
  $("print-pages-custom").value = "";
  $("print-pages-custom-wrap").classList.add("hidden");
  $("print-copies").value = "1";
  $("print-paper-size").value = pdfPrintState.paperSize;

  syncPrintSegmentedUI("print-pages-mode-group", "data-pages-mode", "all");
  syncPrintSegmentedUI("print-orientation-group", "data-orientation", pdfPrintState.orientation);
  syncPrintSegmentedUI("print-color-group", "data-color", pdfPrintState.colorMode);
  syncPrintSegmentedUI("print-duplex-group", "data-duplex", pdfPrintState.duplex);
  syncPrintSegmentedUI("print-scale-group", "data-scale", pdfPrintState.scaleMode);

  setPrintModalBusy(false);
  recomputePrintSelectedPages();
  openModalAnimated($("pdf-print-modal"));
  loadSystemPrintersIntoModal();
  requestAnimationFrame(() => renderPrintPreviewPage());
}

function closePdfPrintModal({ force = false } = {}) {
  const modal = $("pdf-print-modal");
  if (!modal || !isModalVisible(modal)) return;

  if (pdfPrintState.isPrinting && !force) {
    pdfPrintState.abortRequested = true;
    return;
  }

  if (pdfPrintState.isPrinting && force) {
    pdfPrintState.abortRequested = true;
    if (pdfPrintState.activeJobId) {
      invoke("print_job_cancel", { jobId: pdfPrintState.activeJobId }).catch(() => {});
      pdfPrintState.activeJobId = null;
    }
    setPrintModalBusy(false);
  }

  pdfPrintState.previewToken++;
  if (pdfPrintState.activePreviewRenderTask) {
    try {
      pdfPrintState.activePreviewRenderTask.cancel();
    } catch {
      // ignore
    }
    pdfPrintState.activePreviewRenderTask = null;
  }
  pdfPrintState.ctx = null;
  closeModalAnimated(modal);
}

// --- Catalog ---
function renderCatalogFilters() {
  const degreeSel = $("catalog-degree-filter");
  const prevDeg = degreeSel.value;
  const degrees = [...new Set(state.allSubjects.map((s) => s.degree))].sort();
  degreeSel.innerHTML = `<option value="">${escapeHtml(t("catalog.degreePlaceholder"))}</option>`;
  degrees.forEach((d) => {
    const opt = document.createElement("option");
    opt.value = d;
    opt.textContent = d;
    degreeSel.appendChild(opt);
  });
  degreeSel.value = prevDeg;

  const yearSel = $("catalog-year-filter");
  const prevYear = yearSel.value;
  yearSel.innerHTML = `<option value="">${escapeHtml(t("catalog.yearPlaceholder"))}</option>`;
  for (let y = 1; y <= 6; y++) {
    const opt = document.createElement("option");
    opt.value = String(y);
    opt.textContent = t("catalog.yearOption", { year: y });
    yearSel.appendChild(opt);
  }
  yearSel.value = prevYear;

  const langSel = $("catalog-lang-filter");
  const prevLang = langSel.value;
  langSel.innerHTML = `<option value="">${escapeHtml(t("catalog.langPlaceholder"))}</option>`;
  state.languages.forEach((l) => {
    const opt = document.createElement("option");
    opt.value = String(l.code);
    opt.textContent = `${translateCatalogLang(l.code, l.name)} (${l.code})`;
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
      ${escapeHtml(t("catalog.noResults"))}
    </td></tr>`;
    return;
  }

  const MAX_VISIBLE = 250;
  const visible = list.slice(0, MAX_VISIBLE);
  const frag = document.createDocumentFragment();

  for (const s of visible) {
    const tr = document.createElement("tr");
    const langLabel = translateCatalogLang(s.language_code, s.language_name);
    tr.innerHTML = `
      <td><input type="checkbox" class="enroll-check" ${s.is_enrolled ? "checked" : ""} /></td>
      <td><strong>${escapeHtml(s.name)}</strong></td>
      <td class="muted">${escapeHtml(s.degree)}</td>
      <td>${escapeHtml(t("files.yearOrdinal", { year: s.year_level }))}</td>
      <td><code>${escapeHtml(s.code)}</code></td>
      <td><span class="badge">${escapeHtml(langLabel)}</span></td>
    `;

    tr.querySelector(".enroll-check").addEventListener("change", async (e) => {
      try {
        await invoke("set_subject_enrolled", { id: s.id, enrolled: e.target.checked });
        await refreshAllData();
      } catch (err) {
        showToast(t("catalog.updateError", { err }), "error");
      }
    });

    frag.appendChild(tr);
  }

  if (list.length > MAX_VISIBLE) {
    const infoTr = document.createElement("tr");
    infoTr.innerHTML = `<td colspan="6" class="muted" style="text-align:center; padding: 14px;">
      ${escapeHtml(t("catalog.truncatedInfo", { visible: MAX_VISIBLE, total: list.length.toLocaleString(getLocale()) }))}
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

function syncNotificationSubControls() {
  const masterOn = $("set-notifications")?.checked ?? true;
  const annOn = masterOn && ($("set-notif-announcements")?.checked ?? true);
  const pairs = [
    ["row-notif-announcements", "set-notif-announcements", masterOn],
    ["row-notif-announcements-general", "set-notif-announcements-general", annOn],
    ["row-notif-assignments", "set-notif-assignments", masterOn],
    ["row-notif-due-soon", "set-notif-due-soon", masterOn],
    ["row-notif-mail", "set-notif-mail", masterOn],
    ["row-notif-internal-mail", "set-notif-internal-mail", masterOn],
    ["row-notif-downloads", "set-notif-downloads", masterOn],
  ];
  for (const [rowId, checkId, enabled] of pairs) {
    const row = $(rowId);
    const chk = $(checkId);
    if (chk) chk.disabled = !enabled;
    if (row) row.classList.toggle("is-disabled", !enabled);
  }
}

function updateMailSettingsPreview() {
  const rawUser = ($("set-username").value || "").trim();
  const localPart = rawUser.split("@")[0].trim() || t("onboarding.userFallback");
  const domain = detectMailDomain(rawUser);
  const first = ($("set-mail-first-name").value || "").trim();
  const last = ($("set-mail-last-name").value || "").trim();
  const fullName = `${first} ${last}`.trim();
  const email = `${localPart}@${domain}`;
  $("set-mail-preview").textContent = fullName ? `${fullName} <${email}>` : email;
}

// --- Settings ---
let settingsSaveTimer = null;

function buildSettingsPayloadFromForm() {
  const username = $("set-username").value.trim();
  const autostartOn = $("set-autostart").checked;
  return {
    username,
    academic_year: state.settings?.academic_year || 2026,
    keep_session: $("set-keep-session").checked,
    autostart: autostartOn,
    autostart_minimized: autostartOn && $("set-autostart-minimized").checked,
    minimize_to_tray: $("set-tray").checked,
    notifications: $("set-notifications").checked,
    notif_downloads: $("set-notif-downloads")?.checked ?? true,
    notif_mail: $("set-notif-mail")?.checked ?? true,
    notif_announcements: $("set-notif-announcements")?.checked ?? true,
    notif_announcements_general: $("set-notif-announcements-general")?.checked ?? false,
    notif_assignments: $("set-notif-assignments")?.checked ?? true,
    notif_due_soon: $("set-notif-due-soon")?.checked ?? true,
    notif_internal_mail: $("set-notif-internal-mail")?.checked ?? true,
    theme: $("set-theme").value,
    ui_language: $("set-language").value,
    default_view: $("set-default-view").value || "files",
    download_dir: $("set-download-dir").value.trim() || null,
    ask_download_location: $("set-ask-download-location")?.checked ?? false,
    mail_first_name: $("set-mail-first-name").value.trim(),
    mail_last_name: $("set-mail-last-name").value.trim(),
    mail_domain: detectMailDomain(username),
    mail_signature_enabled: $("set-mail-signature-enabled").checked,
    mail_signature: $("set-mail-signature").value.trimEnd(),
  };
}

async function persistSettings({ newPassword = null, showPasswordToast = false } = {}) {
  if (!state.settings) return;
  if (settingsSaveTimer) {
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  try {
    const updated = await invoke("save_settings", {
      settings: buildSettingsPayloadFromForm(),
      newPassword: newPassword || null,
    });
    state.settings = updated;
    updateMailSettingsPreview();
    invoke("mail_get_account_info")
      .then((info) => {
        state.mail.account = info;
      })
      .catch(() => {});
    if (showPasswordToast) {
      showToast(t("settings.passwordUpdatedToast"), "success");
    }
  } catch (err) {
    showToast(String(err), "error");
  }
}

function scheduleSettingsAutoSave() {
  if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    settingsSaveTimer = null;
    persistSettings();
  }, 450);
}

function populateSettingsForm() {
  const s = state.settings;
  if (!s) return;
  $("set-username").value = s.username || "";
  $("set-new-password").value = "";
  $("set-download-dir").value = s.download_dir || "";
  if ($("set-ask-download-location")) {
    $("set-ask-download-location").checked = Boolean(s.ask_download_location);
  }
  $("set-mail-first-name").value = s.mail_first_name || "";
  $("set-mail-last-name").value = s.mail_last_name || "";
  $("set-mail-signature-enabled").checked = Boolean(s.mail_signature_enabled);
  $("set-mail-signature").value = s.mail_signature || "";
  $("set-keep-session").checked = s.keep_session;
  $("set-autostart").checked = s.autostart;
  $("set-autostart-minimized").checked = s.autostart_minimized ?? true;
  $("set-tray").checked = s.minimize_to_tray;
  $("set-notifications").checked = s.notifications;
  if ($("set-notif-downloads")) $("set-notif-downloads").checked = s.notif_downloads ?? true;
  if ($("set-notif-mail")) $("set-notif-mail").checked = s.notif_mail ?? true;
  if ($("set-notif-announcements")) $("set-notif-announcements").checked = s.notif_announcements ?? true;
  if ($("set-notif-announcements-general")) $("set-notif-announcements-general").checked = s.notif_announcements_general ?? false;
  if ($("set-notif-assignments")) $("set-notif-assignments").checked = s.notif_assignments ?? true;
  if ($("set-notif-due-soon")) $("set-notif-due-soon").checked = s.notif_due_soon ?? true;
  if ($("set-notif-internal-mail")) $("set-notif-internal-mail").checked = s.notif_internal_mail ?? true;
  syncNotificationSubControls();
  $("set-default-view").value = ["files", "misitio", "announcements", "assignments", "mail"].includes(s.default_view)
    ? s.default_view
    : "files";
  $("set-language").value = window.I18N.normalizeLang(s.ui_language || window.I18N.getLang());
  $("set-theme").value = s.theme || "system";
  syncAutostartDependentControls();
  syncMailSignatureControls();
  updateMailSettingsPreview();
}

function syncMailSignatureControls() {
  const enabled = $("set-mail-signature-enabled")?.checked;
  const wrap = $("field-mail-signature");
  const ta = $("set-mail-signature");
  if (wrap) wrap.style.opacity = enabled ? "1" : "0.55";
  if (ta) ta.disabled = !enabled;
}

// --- Events ---
function bindEvents() {
  // First-time login language picker
  document.querySelectorAll("#login-lang-picker .lang-seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyLanguage(btn.dataset.lang, { syncBackend: true });
    });
  });

  // Login
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("login-error");
    errBox.classList.add("hidden");
    const btn = $("login-submit");
    btn.disabled = true;
    btn.textContent = t("login.submitting");

    try {
      await invoke("login", {
        username: $("login-username").value,
        password: $("login-password").value,
        keepSession: true,
        verifyConnection: true,
        uiLanguage: window.I18N.getLang(),
      });
      $("login-password").value = "";
      await enterApp();
    } catch (err) {
      errBox.textContent = String(err);
      errBox.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = t("login.submit");
    }
  });

  // Rail navigation
  document.querySelectorAll(".rail-btn[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  $("btn-logout").addEventListener("click", async () => {
    stopMailBackgroundPolling();
    stopAnnouncementsBackgroundPolling();
    stopAssignmentsBackgroundPolling();
    await invoke("logout", { clearSaved: false });
    state.announcements.initialized = false;
    state.announcements.items = [];
    state.announcements.activeId = null;
    updateAnnouncementsRailBadge(0);
    state.assignments.initialized = false;
    state.assignments.items = [];
    state.assignments.activeId = null;
    state.assignments.activeItem = null;
    updateAssignmentsRailBadge(0);
    state.activeSubject = null;
    state.selectedFiles.clear();
    state.lastSelectedFilePath = null;
    state.misitio.loaded = false;
    state.misitio.relPath = "";
    state.misitio.items = [];
    state.misitio.selectedPaths.clear();
    state.misitio.lastSelectedPath = null;
    state.mail.initialized = false;
    state.mail.messages = [];
    state.mail.folders = [];
    state.mail.activeMessage = null;
    state.mail.selectedUids.clear();
    state.mail.lastSelectedUid = null;
    state.mail.hasMore = false;
    state.mail.totalCount = 0;
    setMailFullSyncingState(false);
    state.mail.fullSyncDone = false;
    state.mail.renderLimit = state.mail.renderChunkSize;
    state.schedule.weekStart = "";
    state.schedule.events = [];
    state.schedule.hiddenRules = [];
    state.schedule.syncedWeeks.clear();
    state.schedule.pendingHideEvent = null;
    resetNavHistory();
    updateMailRailBadge(0);
    showLogin();
  });

let editingSubjectsDraft = [];

function openSubjectsEditModal() {
  const modal = $("subjects-edit-modal");
  if (!modal) return;
  editingSubjectsDraft = state.allSubjects.map((s) => ({ ...s }));
  renderSubjectsEditList();
  modal.classList.remove("hidden");
}

function closeSubjectsEditModal() {
  $("subjects-edit-modal")?.classList.add("hidden");
}

const EYE_OPEN_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`;
const GRIP_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/></svg>`;

function renderSubjectsEditList() {
  const list = $("subjects-edit-list");
  if (!list) return;
  list.innerHTML = "";
  editingSubjectsDraft.forEach((sub, idx) => {
    const row = document.createElement("div");
    row.className = "subject-edit-row" + (sub.is_hidden ? " is-hidden-subject" : "");
    row.dataset.index = String(idx);
    row.innerHTML = `
      <span class="subject-edit-grip" aria-hidden="true">${GRIP_SVG}</span>
      <div class="subject-edit-info">
        <div class="subject-edit-name" title="${escapeHtml(sub.name)}">${escapeHtml(sub.name)}</div>
        <div class="subject-edit-code">${escapeHtml(sub.code)}</div>
      </div>
      <div class="subject-edit-controls">
        <button type="button" class="icon-btn btn-sub-toggle" title="${sub.is_hidden ? escapeHtml(t("files.showSubject")) : escapeHtml(t("files.hideSubject"))}">
          ${sub.is_hidden ? EYE_OFF_SVG : EYE_OPEN_SVG}
        </button>
      </div>
    `;
    row.querySelector(".btn-sub-toggle")?.addEventListener("click", (e) => {
      e.stopPropagation();
      editingSubjectsDraft[idx].is_hidden = !editingSubjectsDraft[idx].is_hidden;
      renderSubjectsEditList();
    });
    row.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest(".btn-sub-toggle")) return;
      e.preventDefault();
      row.setPointerCapture(e.pointerId);
      row.classList.add("is-dragging");

      let targetIdx = idx;
      let placeAfter = false;

      const clearMarkers = () => {
        list.querySelectorAll(".subject-edit-row").forEach((el) => {
          el.classList.remove("drop-before", "drop-after");
        });
      };

      const onMove = (ev) => {
        clearMarkers();
        const rows = Array.from(list.querySelectorAll(".subject-edit-row"));
        let bestRow = null;
        let bestDist = Infinity;
        for (const r of rows) {
          const rect = r.getBoundingClientRect();
          const mid = rect.top + rect.height / 2;
          const dist = Math.abs(ev.clientY - mid);
          if (dist < bestDist) {
            bestDist = dist;
            bestRow = r;
            placeAfter = ev.clientY > mid;
          }
        }
        if (bestRow) {
          targetIdx = Number(bestRow.dataset.index);
          bestRow.classList.add(placeAfter ? "drop-after" : "drop-before");
        }
      };

      const finish = () => {
        row.classList.remove("is-dragging");
        clearMarkers();
        row.removeEventListener("pointermove", onMove);
        row.removeEventListener("pointerup", onUp);
        row.removeEventListener("pointercancel", onCancel);
        let insertAt = targetIdx + (placeAfter ? 1 : 0);
        if (insertAt !== idx && insertAt !== idx + 1) {
          const [moved] = editingSubjectsDraft.splice(idx, 1);
          if (insertAt > idx) insertAt -= 1;
          editingSubjectsDraft.splice(insertAt, 0, moved);
          renderSubjectsEditList();
        }
      };

      const onUp = () => finish();
      const onCancel = () => {
        row.classList.remove("is-dragging");
        clearMarkers();
        row.removeEventListener("pointermove", onMove);
        row.removeEventListener("pointerup", onUp);
        row.removeEventListener("pointercancel", onCancel);
      };

      row.addEventListener("pointermove", onMove);
      row.addEventListener("pointerup", onUp);
      row.addEventListener("pointercancel", onCancel);
    });
    list.appendChild(row);
  });
}

async function saveSubjectsEditModal() {
  try {
    const prefs = editingSubjectsDraft.map((s, idx) => ({
      id: s.id,
      sort_order: idx,
      is_hidden: Boolean(s.is_hidden),
    }));
    const updated = await invoke("update_subject_preferences", { prefs });
    if (Array.isArray(updated)) {
      state.allSubjects = updated;
      state.enrolledSubjects = updated.filter((s) => s.is_enrolled && !s.is_hidden);
      renderEnrolledSidebar();
    }
    closeSubjectsEditModal();
  } catch (err) {
    showToast(String(err), "error");
  }
}

  $("btn-edit-subjects")?.addEventListener("click", openSubjectsEditModal);
  $("btn-edit-subjects-close")?.addEventListener("click", closeSubjectsEditModal);
  $("btn-edit-subjects-cancel")?.addEventListener("click", closeSubjectsEditModal);
  $("btn-edit-subjects-save")?.addEventListener("click", saveSubjectsEditModal);
  $("btn-goto-catalog").addEventListener("click", () => syncSubjectsFromMiAulario(true));
  $("btn-empty-add").addEventListener("click", () => syncSubjectsFromMiAulario(true));
  $("btn-subject-announcements")?.addEventListener("click", () => {
    if (state.activeSubject) {
      openAnnouncementsForSubject(state.activeSubject);
    }
  });
  $("btn-subject-assignments")?.addEventListener("click", () => {
    if (state.activeSubject) {
      openAssignmentsForSubject(state.activeSubject);
    }
  });
  $("btn-subject-citas")?.addEventListener("click", () => {
    if (!state.activeSubject || !activeSubjectCitasUrl) return;
    openCitasForSubject(state.activeSubject, activeSubjectCitasUrl);
  });
  $("btn-citas-back")?.addEventListener("click", () => {
    switchView("files");
  });
  $("btn-citas-refresh")?.addEventListener("click", () => {
    if (state.citas.subject && state.citas.url) {
      state.citas.loadedUrl = "";
      openCitasForSubject(state.citas.subject, state.citas.url, { forceReload: true });
    }
  });
  $("btn-subject-internal-mail")?.addEventListener("click", () => {
    if (state.activeSubject) {
      openInternalMailForSubject(state.activeSubject);
    }
  });
  $("btn-internal-mail-back")?.addEventListener("click", () => {
    switchView("files");
  });
  $("btn-internal-mail-refresh")?.addEventListener("click", () => {
    refreshInternalMailView();
  });
  $("internal-mail-search-input")?.addEventListener("input", (e) => {
    state.internalMail.search = (e.target.value || "").trim().toLowerCase();
    renderInternalMailList();
  });
  $("internal-mail-folder-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".status-pill[data-folder-uuid]");
    if (!btn) return;
    const uuid = btn.dataset.folderUuid || "";
    if (!uuid || uuid === state.internalMail.activeFolderUuid) return;
    selectInternalMailFolder(uuid);
  });
  $("btn-lightbox-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeImageLightbox();
  });
  $("image-lightbox-modal")?.addEventListener("click", (e) => {
    if (e.target === $("image-lightbox-modal")) {
      closeImageLightbox();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("image-lightbox-modal") && !$("image-lightbox-modal").classList.contains("hidden")) {
      closeImageLightbox();
    }
  });
  $("btn-assignments-refresh")?.addEventListener("click", () => loadAssignments(true));
  $("assignments-site-filter")?.addEventListener("change", (e) => {
    state.assignments.siteFilter = e.target.value || "";
    renderAssignmentsList();
  });
  $("assignments-search-input")?.addEventListener("input", (e) => {
    state.assignments.search = (e.target.value || "").trim().toLowerCase();
    renderAssignmentsList();
  });
  $("assignments-status-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".status-pill[data-status]");
    if (!btn) return;
    state.assignments.statusFilter = btn.dataset.status || "all";
    $("assignments-status-pills")
      .querySelectorAll(".status-pill")
      .forEach((p) => p.classList.toggle("active", p === btn));
    renderAssignmentsList();
  });
  if ($("assignment-submit-host") && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => syncEmbeddedAssignmentBounds());
    ro.observe($("assignment-submit-host"));
  }
  if ($("citas-portal-host") && typeof ResizeObserver !== "undefined") {
    const roCitas = new ResizeObserver(() => syncEmbeddedAssignmentBounds());
    roCitas.observe($("citas-portal-host"));
  }
  window.addEventListener("resize", () => syncEmbeddedAssignmentBounds());
  $("btn-announcements-refresh")?.addEventListener("click", () => loadAnnouncements(true));
  $("btn-announcements-mark-all")?.addEventListener("click", async () => {
    try {
      const siteId = state.announcements.siteFilter || null;
      const unread = await invoke("announcements_mark_all_read", { siteId });
      state.announcements.items.forEach((a) => {
        if (!siteId || a.site_id === siteId) a.is_read = true;
      });
      updateAnnouncementsRailBadge(unread);
      renderAnnouncementsList();
    } catch (err) {
      showToast(String(err), "error");
    }
  });
  $("announcements-site-filter")?.addEventListener("change", (e) => {
    state.announcements.siteFilter = e.target.value || "";
    renderAnnouncementsList();
  });
  const hideGeneralSwitch = $("chk-announcements-hide-general");
  if (hideGeneralSwitch) {
    const savedHide = localStorage.getItem("recursos_upna_hide_general_ann") === "1";
    state.announcements.hideGeneral = savedHide;
    hideGeneralSwitch.checked = savedHide;
    hideGeneralSwitch.addEventListener("change", () => {
      state.announcements.hideGeneral = Boolean(hideGeneralSwitch.checked);
      localStorage.setItem(
        "recursos_upna_hide_general_ann",
        state.announcements.hideGeneral ? "1" : "0"
      );
      renderAnnouncementsSiteFilter();
      renderAnnouncementsList();
    });
  }
  $("announcements-search-input")?.addEventListener("input", (e) => {
    state.announcements.search = (e.target.value || "").trim().toLowerCase();
    renderAnnouncementsList();
  });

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
  $("btn-refresh-dir").addEventListener("click", () =>
    loadDirectory(state.currentRelPath, { recordHistory: false })
  );
  $("btn-download-current-folder").addEventListener("click", () => {
    const folderName = state.currentRelPath
      ? state.currentRelPath.split("/").filter(Boolean).pop()
      : state.activeSubject?.name || "asignatura";
    downloadFolder(state.currentRelPath, folderName);
  });
  $("files-select-all")?.addEventListener("change", (e) => {
    if (e.target.checked) selectAllVisibleFiles();
    else clearFilesSelection();
  });
  $("btn-files-bulk-download")?.addEventListener("click", downloadSelectedFiles);
  $("btn-files-bulk-clear")?.addEventListener("click", clearFilesSelection);

  // Preview modal actions
  $("btn-preview-close").addEventListener("click", closePreview);
  $("preview-modal").addEventListener("click", (e) => {
    if (e.target === $("preview-modal")) closePreview();
  });
  $("btn-external-open-close")?.addEventListener("click", closeExternalOpenModal);
  $("external-open-modal")?.addEventListener("click", (e) => {
    if (e.target === $("external-open-modal")) closeExternalOpenModal();
  });
  $("btn-external-open-retry")?.addEventListener("click", () => {
    if (lastExternalOpenAction) {
      openWithDesktopAppModal(lastExternalOpenAction.fileName, lastExternalOpenAction.openFn);
    }
  });
  attachMouseNavListeners(window);

  document.addEventListener(
    "keydown",
    (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = (e.key || "").toLowerCase();
        if (key === "f") {
          // Always block WebView's native Ctrl+F find bar
          e.preventDefault();
          e.stopPropagation();
          if (isModalVisible($("preview-modal")) && state.pdfViewerActions?.openSearch) {
            state.pdfViewerActions.openSearch();
          }
          return;
        }
        if (key === "p") {
          // Always block WebView2's native print dialog across the entire app
          e.preventDefault();
          e.stopPropagation();
          if (
            isModalVisible($("preview-modal")) &&
            !isModalVisible($("pdf-print-modal")) &&
            state.pdfViewerActions?.printPdf
          ) {
            state.pdfViewerActions.printPdf();
          }
          return;
        }
        if (key === "u") {
          if (isModalVisible($("preview-modal")) && state.pdfViewerActions?.highlightSelection) {
            const active = document.activeElement;
            const isEditingNote = Boolean(active?.closest?.(".pdf-sticky-note-editor"));
            if (!isEditingNote) {
              const didHighlight = state.pdfViewerActions.highlightSelection();
              if (didHighlight) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
            }
          }
        }
        if (key === "z" || key === "y") {
          if (isModalVisible($("preview-modal")) && state.pdfViewerActions?.undo) {
            const active = document.activeElement;
            const tag = (active?.tagName || "").toLowerCase();
            const isEditable = tag === "input" || tag === "textarea" || Boolean(active?.isContentEditable);
            if (!isEditable) {
              const isRedo = key === "y" || (key === "z" && e.shiftKey);
              const didAct = isRedo
                ? state.pdfViewerActions.redo?.()
                : state.pdfViewerActions.undo?.();
              if (didAct) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
            }
          }
        }
      }
    },
    true
  );

  // Block WebView2's native window.print() dialog everywhere
  try {
    window.print = () => {
      if (
        isModalVisible($("preview-modal")) &&
        !isModalVisible($("pdf-print-modal")) &&
        state.pdfViewerActions?.printPdf
      ) {
        state.pdfViewerActions.printPdf();
      }
    };
  } catch {
    // ignore if non-writable
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "BrowserBack") {
      e.preventDefault();
      navigateHistory(-1);
      return;
    }
    if (e.key === "BrowserForward") {
      e.preventDefault();
      navigateHistory(1);
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const isEditable = tag === "input" || tag === "textarea" || document.activeElement?.isContentEditable;
      if (!isEditable) {
        e.preventDefault();
        navigateHistory(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
    }
    if (e.key === "Escape") {
      if (!$("custom-context-menu").classList.contains("hidden")) {
        hideContextMenu();
      } else if (isModalVisible($("pdf-print-modal"))) {
        closePdfPrintModal();
      } else if (isModalVisible($("external-open-modal"))) {
        closeExternalOpenModal();
      } else if (isModalVisible($("preview-modal"))) {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else if ($("preview-modal").classList.contains("is-fullscreen")) {
          $("preview-modal").classList.remove("is-fullscreen");
          document.dispatchEvent(new Event("fullscreenchange"));
        } else {
          closePreview();
        }
      } else if (isModalVisible($("mail-compose-modal"))) {
        closeComposeModal();
      } else if ($("view-files").classList.contains("active") && state.selectedFiles.size > 0) {
        clearFilesSelection();
      } else if ($("view-misitio").classList.contains("active") && state.misitio.selectedPaths.size > 0) {
        clearMisitioSelection();
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const isEditable = tag === "input" || tag === "textarea" || document.activeElement?.isContentEditable;
      if (!isEditable) {
        if ($("view-mail").classList.contains("active")) {
          e.preventDefault();
          selectAllVisibleMail();
        } else if ($("view-files").classList.contains("active") && state.activeSubject) {
          e.preventDefault();
          selectAllVisibleFiles();
        } else if ($("view-misitio").classList.contains("active")) {
          e.preventDefault();
          selectAllVisibleMisitio();
        }
      }
    }
  });

  // Global WebView context menu blocker + custom text menu fallback
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const target = e.target;
    const isInput =
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA") &&
      !["checkbox", "radio", "button", "submit"].includes((target.type || "").toLowerCase());

    if (isInput) {
      const hasSel = target.selectionStart !== target.selectionEnd;
      const selectedText = hasSel ? target.value.slice(target.selectionStart, target.selectionEnd) : "";
      showContextMenu(e.clientX, e.clientY, [
        {
          label: t("common.copy"),
          icon: "copy",
          disabled: !hasSel,
          action: () => copyTextToClipboard(selectedText, t("common.copiedText")),
        },
        {
          label: t("common.cut"),
          icon: "copy",
          disabled: !hasSel || target.readOnly || target.disabled,
          action: () => {
            if (!hasSel) return;
            copyTextToClipboard(selectedText, t("common.cutText"));
            const start = target.selectionStart;
            const end = target.selectionEnd;
            target.value = target.value.slice(0, start) + target.value.slice(end);
            target.setSelectionRange(start, start);
            target.dispatchEvent(new Event("input", { bubbles: true }));
          },
        },
        {
          label: t("common.paste"),
          icon: "fileText",
          disabled: target.readOnly || target.disabled,
          action: async () => {
            try {
              const clip = await navigator.clipboard.readText();
              const start = target.selectionStart ?? target.value.length;
              const end = target.selectionEnd ?? target.value.length;
              target.value = target.value.slice(0, start) + clip + target.value.slice(end);
              const pos = start + clip.length;
              target.setSelectionRange(pos, pos);
              target.dispatchEvent(new Event("input", { bubbles: true }));
            } catch (_) {
              showToast(t("common.clipboardReadError"), "error");
            }
          },
        },
        { type: "separator" },
        {
          label: t("common.selectAll"),
          icon: "checkSquare",
          action: () => {
            target.focus();
            target.select();
          },
        },
      ]);
      return;
    }

    const sel = window.getSelection()?.toString() || "";
    if (sel.trim()) {
      showContextMenu(e.clientX, e.clientY, [
        {
          label: t("common.copySelection"),
          icon: "copy",
          action: () => copyTextToClipboard(sel, t("common.copiedText")),
        },
      ]);
      return;
    }

    hideContextMenu();
  });

  document.addEventListener("click", (e) => {
    const menu = $("custom-context-menu");
    if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target)) {
      hideContextMenu();
    }
  });
  window.addEventListener("blur", hideContextMenu);
  window.addEventListener("resize", hideContextMenu);

  $("btn-preview-open-system").addEventListener("click", async () => {
    if (!state.activePreview) return;
    const localPath = state.activePreview.local_path;
    const fname = state.activePreview.file_name || "Documento";
    await openWithDesktopAppModal(fname, () => invoke("open_local_file", { path: localPath }));
  });

  $("btn-preview-download").addEventListener("click", () => {
    if (!state.activePreview) return;
    if (state.activePreview.isSakaiAttachment) {
      downloadSakaiAttachment(state.activePreview.url, state.activePreview.file_name);
    } else if (state.activePreview.isMisitio) {
      downloadMisitioFile(state.activePreview.relPath, state.activePreview.file_name);
    } else {
      downloadFile(state.activePreview.relPath, state.activePreview.file_name);
    }
  });

  // Catalog filters
  ["catalog-search", "catalog-degree-filter", "catalog-year-filter", "catalog-lang-filter"].forEach(
    (id) => $(id).addEventListener("input", renderCatalogTable)
  );

  // Password expired / changed modal
  $("btn-reauth-logout").addEventListener("click", () => {
    closeModalAnimated($("password-expired-modal"));
    $("btn-logout").click();
  });

  $("password-expired-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = $("reauth-error");
    errBox.classList.add("hidden");
    const submitBtn = $("btn-reauth-submit");
    const newPassword = $("reauth-password").value;
    submitBtn.disabled = true;
    submitBtn.textContent = t("auth.verifyingBtn");

    try {
      await invoke("update_session_password", { password: newPassword });
      $("reauth-password").value = "";
      closeModalAnimated($("password-expired-modal"));
      showToast(t("settings.passwordUpdatedToast"), "success");
      if (state.activeSubject) {
        loadDirectory(state.currentRelPath, { recordHistory: false });
      }
      startInitialMailFullSync();
    } catch (err) {
      errBox.textContent = String(err);
      errBox.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = t("auth.updatePasswordBtn");
    }
  });

  // Settings (auto-save without needing a Save button)
  $("btn-pick-download-dir").addEventListener("click", async () => {
    const folder = await invoke("pick_download_folder");
    if (folder) {
      $("set-download-dir").value = folder;
      persistSettings();
    }
  });

  $("set-ask-download-location")?.addEventListener("change", () => persistSettings());

  $("set-autostart").addEventListener("change", () => {
    syncAutostartDependentControls();
    persistSettings();
  });
  $("set-autostart-minimized").addEventListener("change", () => persistSettings());
  $("set-keep-session").addEventListener("change", () => persistSettings());
  $("set-tray").addEventListener("change", () => persistSettings());
  $("set-notifications").addEventListener("change", () => {
    syncNotificationSubControls();
    persistSettings();
  });
  for (const id of [
    "set-notif-announcements",
    "set-notif-announcements-general",
    "set-notif-assignments",
    "set-notif-due-soon",
    "set-notif-mail",
    "set-notif-internal-mail",
    "set-notif-downloads",
  ]) {
    $(id)?.addEventListener("change", () => {
      if (id === "set-notif-announcements") syncNotificationSubControls();
      persistSettings();
    });
  }

  $("set-mail-signature-enabled").addEventListener("change", () => {
    syncMailSignatureControls();
    persistSettings();
  });

  ["set-username", "set-mail-first-name", "set-mail-last-name"].forEach((id) => {
    $(id).addEventListener("input", () => {
      updateMailSettingsPreview();
      scheduleSettingsAutoSave();
    });
    $(id).addEventListener("change", () => {
      updateMailSettingsPreview();
      persistSettings();
    });
  });

  ["set-download-dir", "set-mail-signature"].forEach((id) => {
    $(id).addEventListener("input", scheduleSettingsAutoSave);
    $(id).addEventListener("change", () => persistSettings());
  });

  $("set-new-password").addEventListener("change", () => {
    const pw = $("set-new-password").value;
    if (pw) {
      $("set-new-password").value = "";
      persistSettings({ newPassword: pw, showPasswordToast: true });
    }
  });

  $("set-default-view").addEventListener("change", () => persistSettings());

  $("set-language").addEventListener("change", () => {
    applyLanguage($("set-language").value, { syncBackend: true });
    persistSettings();
  });

  $("set-theme").addEventListener("change", () => {
    applyTheme($("set-theme").value);
    persistSettings();
  });

  // Test notification button
  const testNotif = async () => {
    try {
      await invoke("send_test_notification");
      showToast(t("settings.notifSentToast"), "success");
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
        showToast(t("settings.toastUpdateReady", { version: status.available_version }), "success");
      } else if (status.state === "up_to_date") {
        showToast(t("settings.toastUpToDate"), "success");
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  });

  const applyUpdateNow = async () => {
    try {
      await invoke("restart_and_apply_update");
    } catch (err) {
      showToast(String(err), "error");
    }
  };
  $("btn-apply-update").addEventListener("click", applyUpdateNow);
  $("btn-top-apply-update").addEventListener("click", applyUpdateNow);
  $("btn-top-dismiss-update").addEventListener("click", () => {
    state.updateBannerDismissedVersion = state.lastUpdateStatus?.available_version || "__dismissed__";
    $("update-top-banner").classList.add("hidden");
  });

  $("btn-updated-close").addEventListener("click", () => {
    closeModalAnimated($("app-updated-modal"));
  });

  // Mail UI events
  bindWindowControls();
  bindMailEvents();
  bindMisitioEvents();
  bindScheduleEvents();
}

function bindWindowControls() {
  const appWindow = window.__TAURI__?.window?.getCurrentWindow?.();
  if (!appWindow) return;

  const minBtn = $("btn-win-minimize");
  const maxBtn = $("btn-win-maximize");
  const closeBtn = $("btn-win-close");

  const syncMaxState = async () => {
    if (!maxBtn) return;
    try {
      const maximized = await appWindow.isMaximized();
      maxBtn.classList.toggle("is-maximized", maximized);
      const label = maximized ? t("window.restore") : t("window.maximize");
      maxBtn.title = label;
      maxBtn.setAttribute("aria-label", label);
    } catch (_) {
      // Ignore if unsupported
    }
  };

  minBtn?.addEventListener("click", () => {
    appWindow.minimize().catch(() => {});
  });
  maxBtn?.addEventListener("click", async () => {
    try {
      await appWindow.toggleMaximize();
      await syncMaxState();
    } catch (_) {}
  });
  closeBtn?.addEventListener("click", () => {
    appWindow.close().catch(() => {});
  });

  window.addEventListener("resize", syncMaxState);
  syncMaxState();
}

// ==========================================
// MISITIO (PERSONAL CLOUD WEBDAV)
// ==========================================

async function loadMisitioDirectory(relPath, { recordHistory = true } = {}) {
  state.misitio.relPath = relPath;
  state.misitio.loaded = true;
  if (recordHistory) {
    recordNavHistory();
  }
  renderMisitioBreadcrumbs();

  setDelayedStatus("misitio-status", t("files.loadingFiles"));

  try {
    const items = await invoke("misitio_list_dir", { relPath });
    state.misitio.items = items;
    state.misitio.selectedPaths.clear();
    state.misitio.lastSelectedPath = null;
    setDelayedStatus("misitio-status", "");
    renderMisitioTable();
  } catch (err) {
    state.misitio.items = [];
    state.misitio.selectedPaths.clear();
    state.misitio.lastSelectedPath = null;
    renderMisitioTable();
    setDelayedStatus("misitio-status", String(err), { type: "error" });
  }
}

function renderMisitioBreadcrumbs() {
  const container = $("misitio-breadcrumbs");
  if (!container) return;
  container.innerHTML = "";

  const rootBtn = document.createElement("button");
  rootBtn.className = "crumb-btn";
  rootBtn.textContent = t("files.rootCrumb");
  rootBtn.addEventListener("click", () => loadMisitioDirectory(""));
  container.appendChild(rootBtn);

  const parts = state.misitio.relPath.split("/").filter(Boolean);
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
    btn.addEventListener("click", () => loadMisitioDirectory(targetPath));
    container.appendChild(btn);
  });
}

function updateMisitioSortHeaders() {
  document.querySelectorAll(".misitio-sort-th[data-misitio-sort]").forEach((th) => {
    const active = th.dataset.misitioSort === state.misitio.sort.key;
    th.classList.toggle("sort-active", active);
    const ind = th.querySelector(".sort-indicator");
    if (ind) {
      ind.textContent = active ? (state.misitio.sort.dir === "asc" ? "▲" : "▼") : "";
    }
  });
}

function getVisibleMisitioItems() {
  const q = ($("misitio-search-input")?.value || "").toLowerCase().trim();
  return state.misitio.items
    .filter((it) => it.name.toLowerCase().includes(q))
    .sort((a, b) => compareItems(a, b, state.misitio.sort.key, state.misitio.sort.dir));
}

function updateMisitioSelectionUI(visible = null) {
  const selectAllEl = $("misitio-select-all");
  const bulkBar = $("misitio-bulk-bar");
  const bulkCount = $("misitio-bulk-count");
  if (!selectAllEl || !bulkBar || !bulkCount) return;

  const list = visible || getVisibleMisitioItems();
  const visibleSelected = list.filter((it) => state.misitio.selectedPaths.has(it.rel_path)).length;
  const totalSelected = state.misitio.selectedPaths.size;

  if (list.length === 0) {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = false;
  } else if (visibleSelected === list.length) {
    selectAllEl.checked = true;
    selectAllEl.indeterminate = false;
  } else if (visibleSelected > 0) {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = true;
  } else {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = false;
  }

  if (totalSelected > 0) {
    bulkCount.textContent =
      totalSelected === 1
        ? t("mail.selectedCountOne", { count: totalSelected })
        : t("mail.selectedCountMany", { count: totalSelected });
    bulkBar.classList.remove("hidden");
  } else {
    bulkBar.classList.add("hidden");
  }
}

function selectAllVisibleMisitio() {
  const list = getVisibleMisitioItems();
  for (const it of list) state.misitio.selectedPaths.add(it.rel_path);
  if (list.length > 0) state.misitio.lastSelectedPath = list[list.length - 1].rel_path;
  renderMisitioTable();
}

function clearMisitioSelection() {
  state.misitio.selectedPaths.clear();
  state.misitio.lastSelectedPath = null;
  renderMisitioTable();
}

async function downloadSelectedMisitio() {
  if (state.misitio.selectedPaths.size === 0) return;
  const selected = state.misitio.items.filter((it) => state.misitio.selectedPaths.has(it.rel_path));
  if (selected.length === 0) return;
  try {
    await invoke("misitio_download_batch", {
      items: selected.map((it) => ({
        rel_path: it.rel_path,
        name: it.name,
        is_dir: it.is_dir,
      })),
      askLocation: shouldAskDownloadLocation(),
    });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastDownloadError", { err }), "error");
    }
  }
}

async function deleteSelectedMisitio() {
  if (state.misitio.selectedPaths.size === 0) return;
  const selected = state.misitio.items.filter((it) => state.misitio.selectedPaths.has(it.rel_path));
  if (selected.length === 0) return;

  const ok = await openPromptModal({
    title: t("misitio.confirmDeleteTitle"),
    message:
      selected.length === 1
        ? t("misitio.confirmDeleteMsg", { name: selected[0].name })
        : t("misitio.confirmDeleteManyMsg", { count: selected.length }),
    confirmText: t("misitio.ctxDelete"),
    danger: true,
    inputMode: false,
  });
  if (!ok) return;

  try {
    const deleted = await invoke("misitio_delete_batch", {
      items: selected.map((it) => ({
        rel_path: it.rel_path,
        name: it.name,
        is_dir: it.is_dir,
      })),
    });
    if (selected.length === 1) {
      showToast(t("misitio.deleted", { name: selected[0].name }), "success");
    } else {
      showToast(t("misitio.deletedMany", { count: deleted }), "success");
    }
    await loadMisitioDirectory(state.misitio.relPath, { recordHistory: false });
  } catch (err) {
    showToast(String(err), "error");
  }
}

function renderMisitioTable() {
  updateMisitioSortHeaders();
  const tbody = $("misitio-tbody");
  if (!tbody) return;
  tbody.innerHTML = "";
  const filtered = getVisibleMisitioItems();
  updateMisitioSelectionUI(filtered);

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center; padding: 28px;">
      ${escapeHtml(t("files.emptyFolder"))}
    </td></tr>`;
    return;
  }

  for (const item of filtered) {
    const tr = document.createElement("tr");
    const isSelected = state.misitio.selectedPaths.has(item.rel_path);
    if (isSelected) tr.classList.add("row-selected");

    const selTd = document.createElement("td");
    selTd.className = "file-select-td";
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = isSelected;
    chk.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.shiftKey) {
        selectPathRange(
          state.misitio.selectedPaths,
          state.misitio.lastSelectedPath,
          item.rel_path,
          filtered
        );
      } else {
        if (chk.checked) state.misitio.selectedPaths.add(item.rel_path);
        else state.misitio.selectedPaths.delete(item.rel_path);
      }
      state.misitio.lastSelectedPath = item.rel_path;
      renderMisitioTable();
    });
    selTd.appendChild(chk);

    tr.addEventListener("click", (e) => {
      if (e.target.closest("button") || e.target.closest("input")) return;
      if (e.shiftKey) {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        selectPathRange(
          state.misitio.selectedPaths,
          state.misitio.lastSelectedPath,
          item.rel_path,
          filtered
        );
        state.misitio.lastSelectedPath = item.rel_path;
        renderMisitioTable();
      } else if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (state.misitio.selectedPaths.has(item.rel_path)) {
          state.misitio.selectedPaths.delete(item.rel_path);
        } else {
          state.misitio.selectedPaths.add(item.rel_path);
        }
        state.misitio.lastSelectedPath = item.rel_path;
        renderMisitioTable();
      }
    });

    const nameTd = document.createElement("td");
    const nameWrap = document.createElement("div");
    nameWrap.className = "file-name-cell";
    nameWrap.innerHTML = `${getFileIcon(item)}<span>${escapeHtml(item.name)}</span>`;
    nameWrap.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (item.is_dir) {
        loadMisitioDirectory(item.rel_path);
      } else if (isMicrosoftFile(item)) {
        openMisitioExternalFile(item);
      } else {
        openMisitioPreview(item);
      }
    });
    nameTd.appendChild(nameWrap);

    const typeTd = document.createElement("td");
    typeTd.className = "muted";
    typeTd.textContent = item.is_dir
      ? t("files.typeFolder")
      : (item.extension || t("files.typeFile")).toUpperCase();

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
      const dlBtn = document.createElement("button");
      dlBtn.className = "btn btn-secondary btn-sm";
      dlBtn.textContent = t("files.actionDownload");
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadMisitioFolder(item.rel_path, item.name);
      });
      acts.appendChild(dlBtn);
    } else {
      const msFile = isMicrosoftFile(item);
      const prevBtn = document.createElement("button");
      prevBtn.className = "btn btn-secondary btn-sm";
      prevBtn.textContent = msFile ? t("files.actionOpen") : t("files.actionView");
      prevBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (msFile) {
          openMisitioExternalFile(item);
        } else {
          openMisitioPreview(item);
        }
      });

      const dlBtn = document.createElement("button");
      dlBtn.className = "btn btn-secondary btn-sm";
      dlBtn.textContent = t("files.actionSave");
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadMisitioFile(item.rel_path, item.name);
      });

      acts.append(prevBtn, dlBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.className = "btn btn-danger btn-sm";
    delBtn.title = t("misitio.ctxDelete");
    delBtn.innerHTML = svgIcon("trash", 14);
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      promptDeleteMisitioItem(item);
    });
    acts.appendChild(delBtn);

    actTd.appendChild(acts);
    tr.append(selTd, nameTd, typeTd, sizeTd, dateTd, actTd);

    tr.addEventListener("contextmenu", (e) => {
      if (state.misitio.selectedPaths.has(item.rel_path) && state.misitio.selectedPaths.size > 1) {
        const count = state.misitio.selectedPaths.size;
        openCustomContextMenu(
          e,
          [
            {
              label: t("files.ctxDownloadSelected", { count }),
              icon: "download",
              action: downloadSelectedMisitio,
            },
            {
              label: t("misitio.ctxDeleteSelected", { count }),
              icon: "trash",
              danger: true,
              action: deleteSelectedMisitio,
            },
            { type: "separator" },
            { label: t("mail.selectAll"), icon: "checkSquare", action: selectAllVisibleMisitio },
            { label: t("mail.clearSelection"), icon: "x", action: clearMisitioSelection },
          ],
          t("files.ctxSelectedHeader", { count })
        );
        return;
      }
      const menuItems = item.is_dir
        ? [
            { label: t("files.ctxOpenFolder"), icon: "folder", action: () => loadMisitioDirectory(item.rel_path) },
            { label: t("files.ctxDownloadFolder"), icon: "download", action: () => downloadMisitioFolder(item.rel_path, item.name) },
            { type: "separator" },
            { label: t("misitio.ctxRename"), icon: "edit", action: () => promptRenameMisitioItem(item) },
            { label: t("files.ctxCopyName"), icon: "copy", action: () => copyTextToClipboard(item.name, t("files.toastNameCopied")) },
            { type: "separator" },
            { label: t("misitio.ctxDelete"), icon: "trash", danger: true, action: () => promptDeleteMisitioItem(item) },
          ]
        : [
            ...(isMicrosoftFile(item)
              ? [{ label: t("files.ctxOpenInApp"), icon: "externalLink", action: () => openMisitioExternalFile(item) }]
              : [
                  { label: t("files.ctxOpen"), icon: "eye", action: () => openMisitioPreview(item) },
                  { label: t("files.ctxOpenInApp"), icon: "externalLink", action: () => openMisitioExternalFile(item) },
                ]),
            { type: "separator" },
            { label: t("files.ctxSaveAs"), icon: "download", action: () => downloadMisitioFile(item.rel_path, item.name, true) },
            { label: t("files.ctxSaveToDownloads"), icon: "download", action: () => downloadMisitioFile(item.rel_path, item.name, false) },
            { type: "separator" },
            { label: t("misitio.ctxRename"), icon: "edit", action: () => promptRenameMisitioItem(item) },
            { label: t("files.ctxCopyName"), icon: "copy", action: () => copyTextToClipboard(item.name, t("files.toastNameCopied")) },
            { type: "separator" },
            { label: t("misitio.ctxDelete"), icon: "trash", danger: true, action: () => promptDeleteMisitioItem(item) },
          ];
      openCustomContextMenu(e, menuItems, item.name);
    });

    tbody.appendChild(tr);
  }
}

async function openMisitioExternalFile(item) {
  await openWithDesktopAppModal(item.name, () =>
    invoke("misitio_open_file_external", { relPath: item.rel_path, fileName: item.name })
  );
}

async function openMisitioPreview(item) {
  revokePreviewBlobs();
  $("preview-filename").textContent = item.name;
  setPreviewMeta({ extension: item.extension, size: item.size, fileName: item.name });
  $("preview-body").innerHTML = `<div class="empty-state"><p>${escapeHtml(t("preview.loading"))}</p></div>`;
  openModalAnimated($("preview-modal"));

  try {
    const payload = await invoke("misitio_preview_file", {
      relPath: item.rel_path,
      fileName: item.name,
    });
    state.activePreview = { ...payload, relPath: item.rel_path, isMisitio: true };
    await renderPreviewContent(payload);
  } catch (err) {
    $("preview-body").innerHTML = `<div class="empty-state">
      <h3>${escapeHtml(t("preview.loadError"))}</h3>
      <p>${escapeHtml(String(err))}</p>
    </div>`;
  }
}

async function downloadMisitioFile(relPath, fileName, askLocation = shouldAskDownloadLocation()) {
  try {
    await invoke("misitio_download_file", { relPath, fileName, askLocation });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastDownloadError", { err }), "error");
    }
  }
}

async function downloadMisitioFolder(relPath, folderName, askLocation = shouldAskDownloadLocation()) {
  try {
    await invoke("misitio_download_folder", { relPath, folderName, askLocation });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastFolderDownloadError", { err }), "error");
    }
  }
}

async function uploadMisitioFiles() {
  const status = $("misitio-status");
  try {
    status.className = "status-bar";
    status.textContent = t("misitio.uploading");
    status.classList.remove("hidden");
    const count = await invoke("misitio_upload_files", { relPath: state.misitio.relPath });
    status.classList.add("hidden");
    if (count > 0) {
      showToast(t("misitio.uploadedFiles", { count }), "success");
      await loadMisitioDirectory(state.misitio.relPath, { recordHistory: false });
    }
  } catch (err) {
    status.classList.add("hidden");
    showToast(String(err), "error");
  }
}

async function uploadMisitioFolder() {
  const status = $("misitio-status");
  try {
    status.className = "status-bar";
    status.textContent = t("misitio.uploading");
    status.classList.remove("hidden");
    const summary = await invoke("misitio_upload_folder", { relPath: state.misitio.relPath });
    status.classList.add("hidden");
    if (summary && (summary.files_uploaded > 0 || summary.folders_created > 0)) {
      showToast(t("misitio.uploadedFolder", { files: summary.files_uploaded }), "success");
      await loadMisitioDirectory(state.misitio.relPath, { recordHistory: false });
    }
  } catch (err) {
    status.classList.add("hidden");
    showToast(String(err), "error");
  }
}

async function promptCreateMisitioFolder() {
  const name = await openPromptModal({
    title: t("misitio.promptNewFolderTitle"),
    label: t("misitio.promptNewFolderLabel"),
    placeholder: t("misitio.promptNewFolderPlaceholder"),
    confirmText: t("misitio.promptNewFolderConfirm"),
    inputMode: true,
  });
  if (!name) return;
  try {
    await invoke("misitio_create_folder", {
      parentRelPath: state.misitio.relPath,
      folderName: name,
    });
    showToast(t("misitio.folderCreated", { name }), "success");
    await loadMisitioDirectory(state.misitio.relPath, { recordHistory: false });
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function promptRenameMisitioItem(item) {
  const newName = await openPromptModal({
    title: t("misitio.promptRenameTitle"),
    label: t("misitio.promptRenameLabel"),
    defaultValue: item.name,
    confirmText: t("misitio.promptRenameConfirm"),
    inputMode: true,
  });
  if (!newName || newName === item.name) return;
  const parts = item.rel_path.split("/").filter(Boolean);
  parts.pop();
  const newRelPath = parts.length ? `${parts.join("/")}/${newName}` : newName;
  try {
    await invoke("misitio_rename_item", {
      oldRelPath: item.rel_path,
      newRelPath,
      isDir: item.is_dir,
    });
    showToast(t("misitio.renamed", { name: newName }), "success");
    await loadMisitioDirectory(state.misitio.relPath, { recordHistory: false });
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function promptDeleteMisitioItem(item) {
  const ok = await openPromptModal({
    title: t("misitio.confirmDeleteTitle"),
    message: t("misitio.confirmDeleteMsg", { name: item.name }),
    confirmText: t("misitio.ctxDelete"),
    danger: true,
    inputMode: false,
  });
  if (!ok) return;
  try {
    await invoke("misitio_delete_item", {
      relPath: item.rel_path,
      isDir: item.is_dir,
    });
    showToast(t("misitio.deleted", { name: item.name }), "success");
    await loadMisitioDirectory(state.misitio.relPath, { recordHistory: false });
  } catch (err) {
    showToast(String(err), "error");
  }
}

function bindMisitioEvents() {
  $("misitio-search-input")?.addEventListener("input", renderMisitioTable);
  $("misitio-select-all")?.addEventListener("change", (e) => {
    if (e.target.checked) selectAllVisibleMisitio();
    else clearMisitioSelection();
  });
  $("btn-misitio-bulk-download")?.addEventListener("click", downloadSelectedMisitio);
  $("btn-misitio-bulk-delete")?.addEventListener("click", deleteSelectedMisitio);
  $("btn-misitio-bulk-clear")?.addEventListener("click", clearMisitioSelection);
  document.querySelectorAll(".misitio-sort-th[data-misitio-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.misitioSort;
      if (state.misitio.sort.key === key) {
        state.misitio.sort.dir = state.misitio.sort.dir === "asc" ? "desc" : "asc";
      } else {
        state.misitio.sort.key = key;
        state.misitio.sort.dir = "asc";
      }
      renderMisitioTable();
    });
  });
  $("btn-misitio-refresh")?.addEventListener("click", () =>
    loadMisitioDirectory(state.misitio.relPath, { recordHistory: false })
  );
  $("btn-misitio-new-folder")?.addEventListener("click", promptCreateMisitioFolder);
  $("btn-misitio-upload-files")?.addEventListener("click", uploadMisitioFiles);
  $("btn-misitio-upload-folder")?.addEventListener("click", uploadMisitioFolder);
  $("btn-misitio-download-folder")?.addEventListener("click", () => {
    const folderName = state.misitio.relPath
      ? state.misitio.relPath.split("/").filter(Boolean).pop()
      : "MiSitio";
    downloadMisitioFolder(state.misitio.relPath, folderName);
  });
  $("misitio-table-wrap")?.addEventListener("contextmenu", (e) => {
    if (e.target.closest("tr")) return;
    openCustomContextMenu(e, [
      { label: t("misitio.newFolder"), icon: "folderPlus", action: promptCreateMisitioFolder },
      { label: t("misitio.uploadFiles"), icon: "file", action: uploadMisitioFiles },
      { label: t("misitio.uploadFolder"), icon: "folder", action: uploadMisitioFolder },
      { type: "separator" },
      { label: t("files.refresh"), icon: "refresh", action: () => loadMisitioDirectory(state.misitio.relPath, { recordHistory: false }) },
    ]);
  });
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
    return d.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(getLocale(), { day: "2-digit", month: "short" });
  }
  return d.toLocaleDateString(getLocale(), { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function extractDisplaySender(fromAddr) {
  if (!fromAddr) return t("mail.unknownSender");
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
  if (lower === "inbox") return { icon: svgIcon("inbox", 15), label: t("mail.folderInbox") };
  if (attrs.includes("sent") || lower.includes("sent") || lower.includes("enviado")) {
    return { icon: svgIcon("send", 15), label: t("mail.folderSent") };
  }
  if (attrs.includes("drafts") || lower.includes("draft") || lower.includes("borrador")) {
    return { icon: svgIcon("draft", 15), label: t("mail.folderDrafts") };
  }
  if (attrs.includes("junk") || lower.includes("spam") || lower.includes("junk")) {
    return { icon: svgIcon("spam", 15), label: t("mail.folderSpam") };
  }
  if (attrs.includes("trash") || lower.includes("trash") || lower.includes("papelera") || lower.includes("deleted")) {
    return { icon: svgIcon("trash", 15), label: t("mail.folderTrash") };
  }
  if (attrs.includes("archive") || lower.includes("archiv")) {
    return { icon: svgIcon("archive", 15), label: t("mail.folderArchive") };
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

const _delayedStatusTimers = new Map();

function setDelayedStatus(elId, message, { type = "info", delayMs = 2000, baseClass = "status-bar" } = {}) {
  const el = $(elId);
  if (!el) return;

  const existing = _delayedStatusTimers.get(elId);

  if (!message) {
    if (existing) {
      clearTimeout(existing.timer);
      _delayedStatusTimers.delete(elId);
    }
    el.classList.add("hidden");
    el.classList.remove("error");
    el.textContent = "";
    return;
  }

  if (type === "error" || delayMs <= 0) {
    if (existing) {
      clearTimeout(existing.timer);
      _delayedStatusTimers.delete(elId);
    }
    el.className = `${baseClass}${type === "error" ? " error" : ""}`;
    el.textContent = message;
    el.classList.remove("hidden");
    return;
  }

  // If already visible as an info status, update message immediately without resetting delay
  if (!el.classList.contains("hidden") && !el.classList.contains("error")) {
    el.textContent = message;
    return;
  }

  // If a timer is already pending, update the queued message while keeping the original start time
  if (existing) {
    existing.message = message;
    return;
  }

  const entry = { message, timer: null };
  entry.timer = setTimeout(() => {
    _delayedStatusTimers.delete(elId);
    const target = $(elId);
    if (!target) return;
    target.className = baseClass;
    target.textContent = entry.message;
    target.classList.remove("hidden");
  }, delayMs);
  _delayedStatusTimers.set(elId, entry);
}

let _mailFullSyncFooterTimer = null;
function setMailFullSyncingState(active) {
  const isActive = Boolean(active);
  const wasActive = Boolean(state.mail.fullSyncing);
  state.mail.fullSyncing = isActive;

  if (isActive) {
    if (!wasActive && !state.mail.fullSyncFooterVisible && !_mailFullSyncFooterTimer) {
      _mailFullSyncFooterTimer = setTimeout(() => {
        _mailFullSyncFooterTimer = null;
        if (state.mail.fullSyncing) {
          state.mail.fullSyncFooterVisible = true;
          renderMailLoadMoreFooter();
        }
      }, 2000);
    }
  } else {
    if (_mailFullSyncFooterTimer) {
      clearTimeout(_mailFullSyncFooterTimer);
      _mailFullSyncFooterTimer = null;
    }
    state.mail.fullSyncFooterVisible = false;
  }
}

function setMailStatus(message, type = "info") {
  setDelayedStatus("mail-status", message, { type, delayMs: 2000, baseClass: "status-bar" });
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

// --- Announcements (Sakai EntityBroker) ---
function updateAnnouncementsRailBadge(unreadCount) {
  const badge = $("rail-announcements-badge");
  if (!badge) return;
  const n = Number(unreadCount) || 0;
  if (n > 0) {
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

function startAnnouncementsBackgroundPolling() {
  stopAnnouncementsBackgroundPolling();
  const runCheck = async () => {
    try {
      const res = await invoke("announcements_check_new");
      updateAnnouncementsRailBadge(res?.unread_count || 0);
      if (res?.new_count > 0 && state.announcements.initialized) {
        await loadAnnouncements(false);
      }
    } catch (_) {
      // Ignore transient network errors during background polling
    }
  };
  setTimeout(runCheck, 8000);
  state.announcements.pollTimer = setInterval(runCheck, 90 * 1000);
}

function stopAnnouncementsBackgroundPolling() {
  if (state.announcements.pollTimer) {
    clearInterval(state.announcements.pollTimer);
    state.announcements.pollTimer = null;
  }
}

async function initAnnouncementsView() {
  if (!state.announcements.initialized) {
    state.announcements.initialized = true;
    await loadAnnouncements(false);
    loadAnnouncements(true).catch(() => {});
  } else {
    renderAnnouncementsSiteFilter();
    renderAnnouncementsList();
  }
}

async function loadAnnouncements(refresh = false) {
  const listEl = $("announcements-list");
  if (refresh && state.announcements.items.length === 0 && listEl) {
    listEl.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("announcements.loading"))}</div>`;
  }
  try {
    const items = await invoke("announcements_list", { refresh });
    state.announcements.items = Array.isArray(items) ? items : [];
    const unread = state.announcements.items.filter((a) => !a.is_read).length;
    updateAnnouncementsRailBadge(unread);
    renderAnnouncementsSiteFilter();
    renderAnnouncementsList();
  } catch (err) {
    if (refresh) {
      showToast(t("announcements.loadError", { err: String(err) }), "error");
    }
    renderAnnouncementsList();
  }
}

async function openAnnouncementsForSubject(subject) {
  if (!subject) return;
  switchView("announcements");
  const listEl = $("announcements-list");
  if (listEl) {
    listEl.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("announcements.loading"))}</div>`;
  }
  try {
    const res = await invoke("announcements_list_for_subject", {
      subjectId: subject.id,
      refresh: true,
    });
    if (res && res.site_id) {
      state.announcements.subjectSiteLabels[res.site_id] = res.site_title || subject.name;
      state.announcements.siteFilter = res.site_id;
    }
    await loadAnnouncements(false);
    const matching = state.announcements.items.filter(
      (a) => a.site_id === state.announcements.siteFilter
    );
    if (matching.length > 0) {
      openAnnouncementDetail(matching[0]);
    } else {
      $("announcement-reader-content").classList.add("hidden");
      $("announcement-reader-empty").classList.remove("hidden");
    }
  } catch (err) {
    showToast(t("announcements.loadError", { err: String(err) }), "error");
    await loadAnnouncements(false);
  }
}

function isGeneralAnnouncement(item) {
  const title = (item?.site_title || "").trim().toLowerCase();
  return !title || title === "general";
}

function renderAnnouncementsSiteFilter() {
  const sel = $("announcements-site-filter");
  if (!sel) return;
  const siteMap = new Map();
  for (const [sid, label] of Object.entries(state.announcements.subjectSiteLabels || {})) {
    if (sid) siteMap.set(sid, label || sid);
  }
  for (const item of state.announcements.items) {
    if (state.announcements.hideGeneral && isGeneralAnnouncement(item)) continue;
    if (item.site_id && !siteMap.has(item.site_id)) {
      siteMap.set(item.site_id, item.site_title || item.site_id);
    }
  }
  let current = state.announcements.siteFilter || "";
  if (current && !siteMap.has(current)) {
    current = "";
    state.announcements.siteFilter = "";
  }
  sel.innerHTML = `<option value="">${escapeHtml(t("announcements.allSubjects"))}</option>`;
  Array.from(siteMap.entries())
    .sort((a, b) => a[1].localeCompare(b[1]))
    .forEach(([sid, title]) => {
      const opt = document.createElement("option");
      opt.value = sid;
      opt.textContent = title;
      sel.appendChild(opt);
    });
  sel.value = current;
}

function formatAnnouncementDate(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(getLocale(), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderAnnouncementsList() {
  const listEl = $("announcements-list");
  if (!listEl) return;
  const siteFilter = state.announcements.siteFilter || "";
  const q = state.announcements.search || "";

  const filtered = state.announcements.items.filter((a) => {
    if (state.announcements.hideGeneral && isGeneralAnnouncement(a)) return false;
    if (siteFilter && a.site_id !== siteFilter) return false;
    if (q) {
      const hay = `${a.title} ${a.site_title} ${a.author}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="muted" style="padding: 24px 16px; text-align: center;">${escapeHtml(t("announcements.empty"))}</div>`;
    return;
  }

  listEl.innerHTML = "";
  for (const item of filtered) {
    const row = document.createElement("div");
    row.className =
      "announcement-item" +
      (!item.is_read ? " unread" : "") +
      (state.announcements.activeId === item.id ? " active" : "");

    row.innerHTML = `
      <div class="announcement-item-top">
        <span class="announcement-item-site">${escapeHtml(item.site_title || item.site_id || "MiAulario")}</span>
        <span class="announcement-item-date">${escapeHtml(formatAnnouncementDate(item.created_on_ms))}</span>
      </div>
      <div class="announcement-item-title-row">
        ${!item.is_read ? '<span class="announcement-unread-dot"></span>' : ""}
        <span class="announcement-item-title">${escapeHtml(item.title || "(Sin título)")}</span>
      </div>
      <div class="announcement-item-meta">${escapeHtml(item.author || "—")}</div>
    `;
    row.addEventListener("click", () => openAnnouncementDetail(item));
    listEl.appendChild(row);
  }
}

function openAnnouncementDetail(item) {
  if (!item) return;
  state.announcements.activeId = item.id;

  if (!item.is_read) {
    item.is_read = true;
    invoke("announcements_mark_read", { id: item.id, read: true })
      .then((unread) => updateAnnouncementsRailBadge(unread))
      .catch(() => {});
  }
  renderAnnouncementsList();

  $("announcement-reader-empty").classList.add("hidden");
  $("announcement-reader-content").classList.remove("hidden");

  $("announcement-detail-title").textContent = item.title || "(Sin título)";
  $("announcement-detail-site").textContent = item.site_title || item.site_id || "MiAulario";
  $("announcement-detail-author").textContent = item.author || "—";
  $("announcement-detail-date").textContent = formatAnnouncementDate(item.created_on_ms);

  const attBar = $("announcement-attachments-bar");
  const atts = Array.isArray(item.attachments) ? item.attachments : [];
  if (atts.length > 0) {
    attBar.innerHTML = "";
    atts.forEach((att) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mail-att-chip";
      btn.textContent = att.name || "Adjunto";
      btn.title = att.url;
      btn.addEventListener("click", () => {
        openSakaiAttachmentPreview(att.url, att.name || "");
      });
      attBar.appendChild(btn);
    });
    attBar.classList.remove("hidden");
  } else {
    attBar.innerHTML = "";
    attBar.classList.add("hidden");
  }

  const bodyContainer = $("announcement-body-container");
  bodyContainer.innerHTML = "";
  const iframe = document.createElement("iframe");
  iframe.className = "mail-html-iframe";
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.addEventListener("load", () => {
    const doc = iframe.contentDocument;
    if (!doc) return;
    attachMouseNavListeners(doc);
    doc.addEventListener("click", (e) => {
      const link = e.target.closest("a[href]");
      if (!link) return;
      const href = link.getAttribute("href")?.trim();
      if (href && (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))) {
        e.preventDefault();
        invoke("open_external_url", { url: href }).catch((err) =>
          showToast(String(err), "error")
        );
      }
    });
  });
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const textCol = isDark ? "#eaeaf0" : "#1f2026";
  const bgCol = isDark ? "#222228" : "#ffffff";
  const linkCol = isDark ? "#ff6b6b" : "#d42022";
  iframe.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, sans-serif; font-size: 14px; line-height: 1.55; color: ${textCol}; background: ${bgCol}; margin: 0; padding: 18px 22px; word-wrap: break-word; }
    a { color: ${linkCol}; }
    img { max-width: 100%; height: auto; }
  </style></head><body>${item.body_html || ""}</body></html>`;
  bodyContainer.appendChild(iframe);
}

// --- Internal Mail (Sakai Messages per subject) ---
const subjectInternalMailCache = new Map();

function translateInternalMailFolder(title) {
  const key = (title || "").trim().toLowerCase();
  if (key === "pvt_received") return t("internalMail.folderReceived");
  if (key === "pvt_sent") return t("internalMail.folderSent");
  if (key === "pvt_drafts") return t("internalMail.folderDrafts");
  if (key === "pvt_deleted") return t("internalMail.folderDeleted");
  if (key === "pvt_scheduler") return t("internalMail.folderScheduled");
  return title || t("internalMail.folderReceived");
}

function updateSubjectInternalMailButton(sub, folders) {
  const btn = $("btn-subject-internal-mail");
  const badge = $("btn-subject-internal-mail-badge");
  if (!btn || !sub) return;
  if (state.activeSubject?.id !== sub.id) return;

  if (!Array.isArray(folders) || folders.length === 0) {
    btn.classList.add("hidden");
    badge?.classList.add("hidden");
    return;
  }

  btn.classList.remove("hidden");
  const received = folders.find((f) => (f.title || "").toLowerCase() === "pvt_received");
  const unread = received ? Number(received.unread_count || 0) : 0;
  if (badge) {
    if (unread > 0) {
      badge.textContent = unread > 99 ? "99+" : String(unread);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }
}

async function refreshActiveSubjectInternalMail(sub) {
  const btn = $("btn-subject-internal-mail");
  const badge = $("btn-subject-internal-mail-badge");
  if (!btn || !sub) return;
  btn.classList.add("hidden");
  badge?.classList.add("hidden");

  const key = sub.site_id || String(sub.id);
  if (subjectInternalMailCache.has(key)) {
    updateSubjectInternalMailButton(sub, subjectInternalMailCache.get(key));
    return;
  }

  try {
    const cached = await invoke("internal_mail_list_folders", {
      subjectId: sub.id,
      refresh: false,
    });
    if (cached?.folders?.length) {
      updateSubjectInternalMailButton(sub, cached.folders);
    }
  } catch (_) {}

  try {
    const fresh = await invoke("internal_mail_list_folders", {
      subjectId: sub.id,
      refresh: true,
    });
    const folders = fresh?.folders || [];
    subjectInternalMailCache.set(key, folders);
    updateSubjectInternalMailButton(sub, folders);
  } catch (_) {}
}

function openImageLightbox(src) {
  const modal = $("image-lightbox-modal");
  const img = $("image-lightbox-img");
  if (!modal || !img || !src) return;
  img.src = src;
  modal.classList.remove("hidden");
}

function closeImageLightbox() {
  const modal = $("image-lightbox-modal");
  const img = $("image-lightbox-img");
  if (!modal) return;
  modal.classList.add("hidden");
  if (img) img.removeAttribute("src");
}

function formatInternalMailDate(ms) {
  const n = Number(ms || 0);
  if (!n) return "—";
  try {
    return new Date(n).toLocaleString(undefined, {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "—";
  }
}

async function openInternalMailForSubject(subject) {
  if (!subject) return;
  state.internalMail.subject = subject;
  state.internalMail.activeMessageId = null;
  state.internalMail.search = "";
  const searchEl = $("internal-mail-search-input");
  if (searchEl) searchEl.value = "";
  const subEl = $("internal-mail-subject-subtitle");
  if (subEl) subEl.textContent = subject.name || "";

  $("internal-mail-reader-empty")?.classList.remove("hidden");
  $("internal-mail-reader-content")?.classList.add("hidden");

  switchView("internal-mail");

  const listEl = $("internal-mail-list");
  if (listEl) {
    listEl.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("internalMail.loading"))}</div>`;
  }

  // 1. Instant load from SQLite cache
  try {
    const cached = await invoke("internal_mail_list_folders", {
      subjectId: subject.id,
      refresh: false,
    });
    if (state.internalMail.subject?.id !== subject.id) return;
    state.internalMail.siteId = cached?.site_id || "";
    state.internalMail.folders = cached?.folders || [];
    if (state.internalMail.folders.length > 0) {
      const def =
        state.internalMail.folders.find((f) => (f.title || "").toLowerCase() === "pvt_received") ||
        state.internalMail.folders[0];
      state.internalMail.activeFolderUuid = def.type_uuid;
      renderInternalMailFolderPills();
      await loadInternalMailMessages(def.type_uuid, false);
    }
  } catch (_) {}

  // 2. Refresh folders & active folder messages from MiAulario
  await refreshInternalMailView();
}

async function refreshInternalMailView() {
  const subject = state.internalMail.subject;
  if (!subject) return;
  try {
    const fresh = await invoke("internal_mail_list_folders", {
      subjectId: subject.id,
      refresh: true,
    });
    if (state.internalMail.subject?.id !== subject.id) return;
    state.internalMail.siteId = fresh?.site_id || "";
    state.internalMail.folders = fresh?.folders || [];
    const key = subject.site_id || String(subject.id);
    subjectInternalMailCache.set(key, state.internalMail.folders);
    updateSubjectInternalMailButton(subject, state.internalMail.folders);

    if (state.internalMail.folders.length === 0) {
      state.internalMail.activeFolderUuid = "";
      state.internalMail.messages = [];
      renderInternalMailFolderPills();
      renderInternalMailList();
      return;
    }

    const exists = state.internalMail.folders.some(
      (f) => f.type_uuid === state.internalMail.activeFolderUuid
    );
    if (!exists) {
      const def =
        state.internalMail.folders.find((f) => (f.title || "").toLowerCase() === "pvt_received") ||
        state.internalMail.folders[0];
      state.internalMail.activeFolderUuid = def.type_uuid;
    }
    renderInternalMailFolderPills();
    await loadInternalMailMessages(state.internalMail.activeFolderUuid, true);
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function selectInternalMailFolder(folderUuid) {
  state.internalMail.activeFolderUuid = folderUuid;
  state.internalMail.activeMessageId = null;
  $("internal-mail-reader-empty")?.classList.remove("hidden");
  $("internal-mail-reader-content")?.classList.add("hidden");
  renderInternalMailFolderPills();

  await loadInternalMailMessages(folderUuid, false);
  await loadInternalMailMessages(folderUuid, true);
}

async function loadInternalMailMessages(folderUuid, refresh) {
  const subject = state.internalMail.subject;
  if (!subject || !folderUuid) return;
  try {
    const msgs = await invoke("internal_mail_list_messages", {
      subjectId: subject.id,
      folderUuid,
      refresh,
    });
    if (
      state.internalMail.subject?.id !== subject.id ||
      state.internalMail.activeFolderUuid !== folderUuid
    ) {
      return;
    }
    state.internalMail.messages = Array.isArray(msgs) ? msgs : [];
    const folder = state.internalMail.folders.find((f) => f.type_uuid === folderUuid);
    if (folder) {
      folder.messages_count = state.internalMail.messages.length;
      folder.unread_count = state.internalMail.messages.filter((m) => !m.is_read).length;
      const key = subject.site_id || String(subject.id);
      subjectInternalMailCache.set(key, state.internalMail.folders);
      updateSubjectInternalMailButton(subject, state.internalMail.folders);
      renderInternalMailFolderPills();
    }
    renderInternalMailList();
  } catch (err) {
    if (refresh) showToast(String(err), "error");
  }
}

function renderInternalMailFolderPills() {
  const container = $("internal-mail-folder-pills");
  if (!container) return;
  container.innerHTML = "";
  for (const f of state.internalMail.folders) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "status-pill" + (f.type_uuid === state.internalMail.activeFolderUuid ? " active" : "");
    btn.dataset.folderUuid = f.type_uuid;
    const label = translateInternalMailFolder(f.title);
    const count = Number(f.messages_count || 0);
    const unread = Number(f.unread_count || 0);
    btn.textContent = unread > 0 ? `${label} (${unread}/${count})` : count > 0 ? `${label} (${count})` : label;
    container.appendChild(btn);
  }
}

function renderInternalMailList() {
  const listEl = $("internal-mail-list");
  if (!listEl) return;
  const q = state.internalMail.search;
  const filtered = state.internalMail.messages.filter((m) => {
    if (!q) return true;
    const hay = `${m.title || ""} ${m.authored_by || ""} ${m.recipients || ""}`.toLowerCase();
    return hay.includes(q);
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("internalMail.empty"))}</div>`;
    return;
  }

  listEl.innerHTML = "";
  for (const m of filtered) {
    const row = document.createElement("div");
    row.className =
      "mail-item" +
      (!m.is_read ? " unread" : "") +
      (m.message_id === state.internalMail.activeMessageId ? " active" : "");
    const title = m.title?.trim() || t("internalMail.noSubject");
    const attBadge =
      Array.isArray(m.attachments) && m.attachments.length > 0
        ? ` <span class="muted" title="${escapeHtml(m.attachments.join(", "))}">📎 ${m.attachments.length}</span>`
        : "";
    row.innerHTML = `
      <div class="mail-item-top">
        <span class="mail-item-sender">${!m.is_read ? '<span class="unread-dot"></span>' : ""}${escapeHtml(m.authored_by || "—")}</span>
        <span class="mail-item-date">${escapeHtml(formatInternalMailDate(m.created_on_ms))}</span>
      </div>
      <div class="mail-item-subject">${escapeHtml(title)}${attBadge}</div>
    `;
    row.addEventListener("click", () => openInternalMailDetail(m));
    listEl.appendChild(row);
  }
}

async function openInternalMailDetail(item) {
  const subject = state.internalMail.subject;
  if (!subject || !item) return;
  state.internalMail.activeMessageId = item.message_id;

  const wasUnread = !item.is_read;
  if (wasUnread) {
    item.is_read = true;
    const folder = state.internalMail.folders.find(
      (f) => f.type_uuid === state.internalMail.activeFolderUuid
    );
    if (folder) {
      folder.unread_count = state.internalMail.messages.filter((m) => !m.is_read).length;
      const key = subject.site_id || String(subject.id);
      subjectInternalMailCache.set(key, state.internalMail.folders);
      updateSubjectInternalMailButton(subject, state.internalMail.folders);
      renderInternalMailFolderPills();
    }
  }
  renderInternalMailList();

  $("internal-mail-reader-empty")?.classList.add("hidden");
  $("internal-mail-reader-content")?.classList.remove("hidden");

  const folderObj = state.internalMail.folders.find(
    (f) => f.type_uuid === state.internalMail.activeFolderUuid
  );
  $("internal-mail-detail-title").textContent = item.title?.trim() || t("internalMail.noSubject");
  $("internal-mail-detail-folder").textContent = folderObj
    ? translateInternalMailFolder(folderObj.title)
    : "";
  $("internal-mail-detail-from").textContent = item.authored_by || "—";
  const toRow = $("internal-mail-detail-to-row");
  if (item.recipients && item.recipients.trim()) {
    toRow?.classList.remove("hidden");
    $("internal-mail-detail-to").textContent = item.recipients;
  } else {
    toRow?.classList.add("hidden");
  }
  $("internal-mail-detail-date").textContent = formatInternalMailDate(item.created_on_ms);

  const attBar = $("internal-mail-attachments-bar");
  if (attBar) {
    attBar.innerHTML = "";
    if (Array.isArray(item.attachments) && item.attachments.length > 0) {
      attBar.classList.remove("hidden");
      const lbl = document.createElement("span");
      lbl.className = "muted";
      lbl.style.fontSize = "12px";
      lbl.textContent = t("internalMail.attachmentsLabel");
      attBar.appendChild(lbl);
      for (const name of item.attachments) {
        const chip = document.createElement("span");
        chip.className = "internal-mail-att-chip";
        chip.textContent = `📎 ${name}`;
        attBar.appendChild(chip);
      }
    } else {
      attBar.classList.add("hidden");
    }
  }

  const bodyContainer = $("internal-mail-body-container");
  if (!bodyContainer) return;
  bodyContainer.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("internalMail.loadingMessage"))}</div>`;

  let detail = item;
  try {
    detail = await invoke("internal_mail_get_message", {
      subjectId: subject.id,
      folderUuid: state.internalMail.activeFolderUuid,
      messageId: item.message_id,
    });
  } catch (_) {}

  if (state.internalMail.activeMessageId !== item.message_id) return;

  bodyContainer.innerHTML = "";
  const iframe = document.createElement("iframe");
  iframe.className = "mail-html-iframe";
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.addEventListener("load", () => {
    const doc = iframe.contentDocument;
    if (!doc) return;
    attachMouseNavListeners(doc);
    doc.addEventListener("click", (e) => {
      const img = e.target.closest("img");
      if (img && img.src) {
        e.preventDefault();
        openImageLightbox(img.src);
        return;
      }
      const link = e.target.closest("a[href]");
      if (!link) return;
      const href = link.getAttribute("href")?.trim();
      if (href && (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))) {
        e.preventDefault();
        invoke("open_external_url", { url: href }).catch((err) =>
          showToast(String(err), "error")
        );
      }
    });
  });

  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const textCol = isDark ? "#eaeaf0" : "#1f2026";
  const bgCol = isDark ? "#222228" : "#ffffff";
  const linkCol = isDark ? "#ff6b6b" : "#d42022";
  iframe.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html, body { max-width: 100%; overflow-x: hidden; box-sizing: border-box; }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
      font-size: 14px;
      line-height: 1.55;
      color: ${textCol};
      background: ${bgCol};
      margin: 0;
      padding: 18px 22px;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    a { color: ${linkCol}; word-break: break-all; }
    img { max-width: 100% !important; height: auto !important; border-radius: 6px; cursor: zoom-in; }
    table { max-width: 100% !important; width: auto !important; display: block; overflow-x: auto; }
    pre { max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }
  </style></head><body>${detail.body_html || ""}</body></html>`;
  bodyContainer.appendChild(iframe);
}

// --- Assignments (Sakai Tasks) ---
function updateAssignmentsRailBadge(pendingCount) {
  const badge = $("rail-assignments-badge");
  if (!badge) return;
  const n = Number(pendingCount) || 0;
  if (n > 0) {
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

function getAssignmentStatusInfo(item) {
  const now = Date.now();
  if (item.submitted) {
    return {
      key: "submitted",
      label: t("assignments.statusSubmitted"),
      cls: "assignment-badge-graded",
    };
  }
  const pastDue = item.due_time_ms > 0 ? item.due_time_ms <= now : item.status !== "OPEN";
  if (pastDue) {
    return {
      key: "closed",
      label: t("assignments.statusClosed"),
      cls: "assignment-badge-closed",
    };
  }
  return {
    key: "open",
    label: t("assignments.statusOpen"),
    cls: "assignment-badge-pending",
  };
}

function startAssignmentsBackgroundPolling() {
  stopAssignmentsBackgroundPolling();
  const runCheck = async () => {
    try {
      const res = await invoke("assignments_check_new");
      updateAssignmentsRailBadge(res?.pending_count || 0);
      if (res?.new_count > 0 && state.assignments.initialized) {
        await loadAssignments(false);
      }
    } catch (_) {}
    try {
      const newInternal = await invoke("internal_mail_check_new");
      if (newInternal > 0) {
        subjectInternalMailCache.clear();
        if (state.activeSubject) {
          refreshActiveSubjectInternalMail(state.activeSubject);
        }
        if (state.activeView === "internal-mail" && state.internalMail.subject) {
          await loadInternalMailMessages(state.internalMail.activeFolderUuid, false);
        }
      }
    } catch (_) {}
  };
  setTimeout(runCheck, 12000);
  state.assignments.pollTimer = setInterval(runCheck, 120 * 1000);
}

function stopAssignmentsBackgroundPolling() {
  if (state.assignments.pollTimer) {
    clearInterval(state.assignments.pollTimer);
    state.assignments.pollTimer = null;
  }
}

async function initAssignmentsView() {
  if (!state.assignments.initialized) {
    state.assignments.initialized = true;
    await loadAssignments(false);
    loadAssignments(true).catch(() => {});
  } else {
    renderAssignmentsSiteFilter();
    renderAssignmentsList();
  }
}

async function loadAssignments(refresh = false) {
  const listEl = $("assignments-list");
  if (refresh && state.assignments.items.length === 0 && listEl) {
    listEl.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("assignments.loading"))}</div>`;
  }
  try {
    const items = await invoke("assignments_list", { refresh });
    state.assignments.items = Array.isArray(items) ? items : [];
    const openCount = state.assignments.items.filter(
      (a) => getAssignmentStatusInfo(a).key === "open"
    ).length;
    updateAssignmentsRailBadge(openCount);
    renderAssignmentsSiteFilter();
    renderAssignmentsList();
  } catch (err) {
    if (refresh) {
      showToast(t("assignments.loadError", { err: String(err) }), "error");
    }
    renderAssignmentsList();
  }
}

async function openAssignmentsForSubject(subject) {
  if (!subject) return;
  switchView("assignments");
  const listEl = $("assignments-list");
  if (listEl) {
    listEl.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("assignments.loading"))}</div>`;
  }
  try {
    const res = await invoke("assignments_list_for_subject", {
      subjectId: subject.id,
      refresh: true,
    });
    if (res && res.site_id) {
      state.assignments.subjectSiteLabels[res.site_id] = res.site_title || subject.name;
      state.assignments.siteFilter = res.site_id;
    }
    await loadAssignments(false);
    const matching = state.assignments.items.filter(
      (a) => a.site_id === state.assignments.siteFilter
    );
    if (matching.length > 0) {
      openAssignmentDetail(matching[0]);
    } else {
      $("assignment-reader-content").classList.add("hidden");
      $("assignment-reader-empty").classList.remove("hidden");
      hideEmbeddedAssignmentPortal();
    }
  } catch (err) {
    showToast(t("assignments.loadError", { err: String(err) }), "error");
    await loadAssignments(false);
  }
}

function renderAssignmentsSiteFilter() {
  const sel = $("assignments-site-filter");
  if (!sel) return;
  const siteMap = new Map();
  for (const [sid, label] of Object.entries(state.assignments.subjectSiteLabels || {})) {
    if (sid) siteMap.set(sid, label || sid);
  }
  for (const item of state.assignments.items) {
    if (item.site_id && !siteMap.has(item.site_id)) {
      siteMap.set(item.site_id, item.site_title || item.site_id);
    }
  }
  const current = state.assignments.siteFilter || "";
  sel.innerHTML = `<option value="">${escapeHtml(t("assignments.allSubjects"))}</option>`;
  Array.from(siteMap.entries())
    .sort((a, b) => a[1].localeCompare(b[1]))
    .forEach(([sid, title]) => {
      const opt = document.createElement("option");
      opt.value = sid;
      opt.textContent = title;
      sel.appendChild(opt);
    });
  sel.value = current;
}

function renderAssignmentsList() {
  const listEl = $("assignments-list");
  if (!listEl) return;
  const siteFilter = state.assignments.siteFilter || "";
  const statusFilter = state.assignments.statusFilter || "all";
  const q = state.assignments.search || "";

  const filtered = state.assignments.items.filter((a) => {
    if (siteFilter && a.site_id !== siteFilter) return false;
    const st = getAssignmentStatusInfo(a);
    if (statusFilter !== "all" && st.key !== statusFilter) return false;
    if (q) {
      const hay = `${a.title} ${a.site_title}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="muted" style="padding: 24px 16px; text-align: center;">${escapeHtml(t("assignments.empty"))}</div>`;
    return;
  }

  listEl.innerHTML = "";
  for (const item of filtered) {
    const st = getAssignmentStatusInfo(item);
    const row = document.createElement("div");
    row.className =
      "announcement-item" +
      (st.key === "open" ? " unread" : "") +
      (state.assignments.activeId === item.id ? " active" : "");

    row.innerHTML = `
      <div class="announcement-item-top">
        <span class="announcement-item-site">${escapeHtml(item.site_title || "GENERAL")}</span>
        <span class="badge ${st.cls}" style="font-size: 10.5px; padding: 2px 7px;">${escapeHtml(st.label)}</span>
      </div>
      <div class="announcement-item-title-row">
        <span class="announcement-item-title">${escapeHtml(item.title || "(Sin título)")}</span>
      </div>
      <div class="announcement-item-meta">${escapeHtml(t("assignments.dueLabel"))} ${escapeHtml(formatAnnouncementDate(item.due_time_ms))}</div>
    `;
    row.addEventListener("click", () => openAssignmentDetail(item));
    listEl.appendChild(row);
  }
}

function openAssignmentDetail(item) {
  if (!item) return;
  const isNewAssignment = state.assignments.activeId !== item.id;
  if (isNewAssignment) {
    state.assignments.loadedPortalId = null;
  }
  state.assignments.activeId = item.id;
  state.assignments.activeItem = item;
  if (!item.is_seen) {
    item.is_seen = true;
    invoke("assignments_mark_seen", { id: item.id }).catch(() => {});
  }
  renderAssignmentsList();

  $("assignment-reader-empty").classList.add("hidden");
  $("assignment-reader-content").classList.remove("hidden");

  const st = getAssignmentStatusInfo(item);
  $("assignment-detail-title").textContent = item.title || "(Sin título)";
  $("assignment-detail-site").textContent = item.site_title || "GENERAL";
  const statusEl = $("assignment-detail-status-badge");
  statusEl.textContent = st.label;
  statusEl.className = `badge ${st.cls}`;
  $("assignment-detail-due").textContent = formatAnnouncementDate(item.due_time_ms);

  loadEmbeddedAssignmentPortal(item);
}

function hideEmbeddedAssignmentPortal() {
  invoke("hide_embedded_assignment_portal").catch(() => {});
}

function getFileExtensionFromNameOrUrl(name, url) {
  const candidate = (name || url?.split("?")[0]?.split("#")[0]?.split("/").pop() || "").trim();
  const dot = candidate.lastIndexOf(".");
  return dot > 0 && dot < candidate.length - 1 ? candidate.slice(dot + 1).toLowerCase() : "";
}

async function openSakaiAttachmentPreview(url, name = "") {
  if (!url) return;
  let displayName = name || url.split("/").pop()?.split("?")[0] || "Adjunto";
  try {
    displayName = decodeURIComponent(displayName);
  } catch (_) {}

  const ext = getFileExtensionFromNameOrUrl(displayName, url);
  if (MICROSOFT_EXTS.has(ext)) {
    await openWithDesktopAppModal(displayName, () =>
      invoke("open_sakai_attachment_external", {
        url,
        fileName: displayName,
      })
    );
    return;
  }

  revokePreviewBlobs();
  $("preview-filename").textContent = displayName;
  setPreviewMeta({ isLoading: true, fileName: displayName });
  $("preview-body").innerHTML = `<div class="empty-state"><p>${escapeHtml(t("preview.loading"))}</p></div>`;
  openModalAnimated($("preview-modal"));

  try {
    const payload = await invoke("preview_sakai_attachment", {
      url,
      fileName: displayName,
    });
    const resolvedExt = (payload.extension || "").toLowerCase();
    if (MICROSOFT_EXTS.has(resolvedExt)) {
      closePreview();
      const resolvedName = payload.file_name || displayName;
      await openWithDesktopAppModal(resolvedName, () =>
        invoke("open_local_file", { path: payload.local_path })
      );
      return;
    }
    state.activePreview = { ...payload, url, isSakaiAttachment: true };
    $("preview-filename").textContent = payload.file_name || displayName;
    setPreviewMeta({ extension: payload.extension, size: payload.size, fileName: payload.file_name || displayName });
    await renderPreviewContent(payload);
  } catch (err) {
    // Fallback: open in an authenticated MiAulario window so the user can view/download it directly
    closePreview();
    try {
      await invoke("open_authenticated_sakai_url", { url, title: displayName });
    } catch (fallbackErr) {
      showToast(String(fallbackErr || err), "error");
    }
  }
}

async function downloadSakaiAttachment(url, fileName, askLocation = shouldAskDownloadLocation()) {
  try {
    await invoke("download_sakai_attachment", {
      url,
      fileName: fileName || "adjunto",
      askLocation,
    });
  } catch (err) {
    if (!String(err).includes("cancelada")) {
      showToast(t("files.toastDownloadError", { err }), "error");
    }
  }
}

function hasAnyOpenModal() {
  return Boolean(document.querySelector(".modal-backdrop:not(.hidden), .modal-overlay:not(.hidden)"));
}

function syncEmbeddedAssignmentBounds() {
  if (hasAnyOpenModal()) {
    hideEmbeddedAssignmentPortal();
    return;
  }

  let host = null;
  if (state.activeView === "assignments") {
    const reader = $("assignment-reader-content");
    const submitHost = $("assignment-submit-host");
    if (
      Boolean(state.assignments.activeItem) &&
      state.assignments.loadedPortalId === state.assignments.activeId &&
      reader &&
      !reader.classList.contains("hidden") &&
      submitHost &&
      !submitHost.classList.contains("hidden")
    ) {
      host = submitHost;
    }
  } else if (state.activeView === "citas") {
    const citasHost = $("citas-portal-host");
    if (
      state.citas.loadedUrl &&
      state.citas.loadedUrl === state.citas.url &&
      citasHost &&
      !citasHost.classList.contains("hidden")
    ) {
      host = citasHost;
    }
  }

  if (!host) {
    hideEmbeddedAssignmentPortal();
    return;
  }
  const rect = host.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) {
    hideEmbeddedAssignmentPortal();
    return;
  }
  invoke("update_embedded_assignment_bounds", {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
    visible: true,
  }).catch(() => {});
}

function openCitasForSubject(subject, url, { forceReload = false } = {}) {
  if (!subject || !url) return;
  state.citas.subject = subject;
  state.citas.url = url;
  const subEl = $("citas-subject-subtitle");
  if (subEl) subEl.textContent = subject.name || "";

  switchView("citas");

  const hostEl = $("citas-portal-host");
  const loadingEl = $("citas-portal-loading");
  if (!hostEl) return;

  if (!forceReload && state.citas.loadedUrl === url) {
    loadingEl?.classList.add("hidden");
    requestAnimationFrame(() => syncEmbeddedAssignmentBounds());
    return;
  }

  if (loadingEl) {
    loadingEl.innerHTML = `<span class="muted">${escapeHtml(t("citas.loading"))}</span>`;
    loadingEl.classList.remove("hidden");
  }
  state.assignments.loadedPortalId = null;
  hideEmbeddedAssignmentPortal();

  const targetUrl = url;
  requestAnimationFrame(async () => {
    if (state.activeView !== "citas" || state.citas.url !== targetUrl) {
      return;
    }
    const rect = hostEl.getBoundingClientRect();
    try {
      await invoke("open_embedded_citas_portal", {
        url: targetUrl,
        x: Math.max(0, rect.left),
        y: Math.max(0, rect.top),
        width: Math.max(200, rect.width),
        height: Math.max(200, rect.height),
      });
      if (state.activeView === "citas" && state.citas.url === targetUrl) {
        state.citas.loadedUrl = targetUrl;
        loadingEl?.classList.add("hidden");
        syncEmbeddedAssignmentBounds();
      } else {
        hideEmbeddedAssignmentPortal();
      }
    } catch (err) {
      if (state.citas.url === targetUrl && loadingEl) {
        loadingEl.innerHTML = `<span class="muted">${escapeHtml(String(err))}</span>`;
        loadingEl.classList.remove("hidden");
      }
      showToast(String(err), "error");
    }
  });
}

function loadEmbeddedAssignmentPortal(item) {
  if (!item) return;
  const hostEl = $("assignment-submit-host");
  const loadingEl = $("assignment-submit-loading");
  if (!hostEl) return;

  if (state.assignments.loadedPortalId === item.id) {
    loadingEl?.classList.add("hidden");
    requestAnimationFrame(() => syncEmbeddedAssignmentBounds());
    return;
  }

  if (loadingEl) {
    loadingEl.innerHTML = `<span class="muted">${escapeHtml(t("assignments.loadingSubmit"))}</span>`;
    loadingEl.classList.remove("hidden");
  }
  state.citas.loadedUrl = "";
  hideEmbeddedAssignmentPortal();

  const targetId = item.id;
  requestAnimationFrame(async () => {
    if (state.activeView !== "assignments" || state.assignments.activeId !== targetId) {
      return;
    }
    const rect = hostEl.getBoundingClientRect();
    try {
      await invoke("open_embedded_assignment_portal", {
        siteId: item.site_id || "",
        assignmentId: item.id || "",
        fallbackUrl: item.web_url || "",
        x: Math.max(0, rect.left),
        y: Math.max(0, rect.top),
        width: Math.max(100, rect.width),
        height: Math.max(100, rect.height),
      });
      if (state.assignments.activeId === targetId) {
        state.assignments.loadedPortalId = targetId;
        loadingEl?.classList.add("hidden");
        syncEmbeddedAssignmentBounds();
      } else {
        hideEmbeddedAssignmentPortal();
      }
    } catch (err) {
      if (state.assignments.activeId === targetId && loadingEl) {
        loadingEl.innerHTML = `<span class="muted">${escapeHtml(String(err))}</span>`;
        loadingEl.classList.remove("hidden");
      }
    }
  });
}

function initMailSyncListener() {
  if (state.mail.syncListenerBound) return;
  if (!window.__TAURI__?.event?.listen) return;
  state.mail.syncListenerBound = true;

  window.__TAURI__.event
    .listen("mail-sync-progress", async (event) => {
      const p = event.payload || {};
      setMailFullSyncingState(Boolean(p.active));

      if (p.active) {
        const folderLabel = p.folder || t("rail.mail").toLowerCase();
        const progressDetail =
          p.folder_missing > 0
            ? ` (${p.folder_downloaded}/${p.folder_missing})`
            : p.folders_total > 1
              ? t("mail.syncFolderProgress", {
                  current: Math.min(p.folders_done + 1, p.folders_total),
                  total: p.folders_total,
                })
              : "";
        if (state.mail.initialized) {
          setMailStatus(t("mail.syncingFolder", { folder: folderLabel, detail: progressDetail }));
          await loadMailFolders(false);
          if (p.folder && p.folder === state.mail.activeFolder) {
            await loadMailMessages(state.mail.activeFolder, false);
          }
        }
      } else {
        state.mail.fullSyncDone = true;
        await loadMailFolders(false);
        if (state.mail.initialized) {
          if (p.error) {
            setMailStatus(p.error, "error");
          } else {
            setMailStatus("");
          }
          await loadMailMessages(state.mail.activeFolder, false);
        }
      }
    })
    .catch(() => {});
}

function startInitialMailFullSync() {
  if (state.mail.fullSyncing) return;
  setMailFullSyncingState(true);
  invoke("mail_sync_all")
    .then(() => {
      state.mail.fullSyncDone = true;
    })
    .catch(() => {
      // Silent in background if offline or IMAP temporarily unavailable
    })
    .finally(() => {
      setMailFullSyncingState(false);
    });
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
    const previewEl = $("onboard-mail-preview");
    const saveBtn = $("btn-onboard-save");

    const detectedDomain = detectMailDomain(state.settings?.username || "");

    const updateOnboardPreview = () => {
      const rawUser = (state.settings?.username || "").trim();
      const localPart = rawUser.split("@")[0].trim() || t("onboarding.userFallback");
      const f = firstInput.value.trim();
      const l = lastInput.value.trim();
      const fullName = `${f} ${l}`.trim();
      const email = `${localPart}@${detectedDomain}`;
      previewEl.textContent = fullName ? `${fullName} <${email}>` : email;
    };

    firstInput.value = first;
    lastInput.value = last;
    updateOnboardPreview();

    firstInput.addEventListener("input", updateOnboardPreview);
    lastInput.addEventListener("input", updateOnboardPreview);

    openModalAnimated(modal);
    firstInput.focus();

    const cleanup = () => {
      firstInput.removeEventListener("input", updateOnboardPreview);
      lastInput.removeEventListener("input", updateOnboardPreview);
      form.removeEventListener("submit", onSubmit);
    };

    const onSubmit = async (e) => {
      e.preventDefault();
      const newFirst = firstInput.value.trim();
      const newLast = lastInput.value.trim();
      if (!newFirst || !newLast) return;

      saveBtn.disabled = true;
      saveBtn.textContent = t("onboarding.saving");
      try {
        const updated = await invoke("save_settings", {
          settings: {
            ...state.settings,
            mail_first_name: newFirst,
            mail_last_name: newLast,
            mail_domain: detectedDomain,
          },
          newPassword: null,
        });
        state.settings = updated;
        $("set-mail-first-name").value = updated.mail_first_name || "";
        $("set-mail-last-name").value = updated.mail_last_name || "";
        updateMailSettingsPreview();
        closeModalAnimated(modal);
        cleanup();
        resolve();
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = t("onboarding.saveAndEnter");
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
    showToast(t("mail.toastLoadAccountError", { err }), "error");
  }

  // Load all cached folders & messages immediately from SQLite
  await loadMailFolders(false);
  await loadMailMessages(state.mail.activeFolder, false);

  if (state.mail.pendingNotificationTarget) {
    const target = state.mail.pendingNotificationTarget;
    state.mail.pendingNotificationTarget = null;
    openMailFromNotification(target.folder || "INBOX", target.uid).catch(() => {});
  }

  // If initial full sync hasn't finished yet, kick it off (guarded against duplicates in Rust)
  if (!state.mail.fullSyncDone) {
    startInitialMailFullSync();
  } else {
    loadMailFolders(true).catch(() => {});
    loadMailMessages(state.mail.activeFolder, true).catch(() => {});
  }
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

function isSystemMailFolder(folder) {
  const lower = (folder.name || "").toLowerCase();
  const attrs = (folder.attributes || "").toLowerCase();
  return (
    lower === "inbox" ||
    attrs.includes("sent") ||
    attrs.includes("drafts") ||
    attrs.includes("junk") ||
    attrs.includes("trash") ||
    lower.includes("sent") ||
    lower.includes("enviado") ||
    lower.includes("draft") ||
    lower.includes("borrador") ||
    lower.includes("spam") ||
    lower.includes("junk") ||
    lower.includes("trash") ||
    lower.includes("papelera") ||
    lower.includes("deleted")
  );
}

function isTrashFolder(folderName) {
  const f = state.mail.folders.find((x) => x.name === folderName);
  const lower = (folderName || "").toLowerCase();
  const attrs = (f?.attributes || "").toLowerCase();
  return attrs.includes("trash") || lower.includes("trash") || lower.includes("papelera") || lower.includes("deleted");
}

function renderMailFolders() {
  const container = $("mail-folder-list");
  container.innerHTML = "";

  if (!state.mail.folders.length) {
    container.innerHTML = `<div class="muted" style="padding: 12px; text-align: center;">${escapeHtml(t("mail.noSyncedFolders"))}</div>`;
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
    el.addEventListener("contextmenu", (e) => {
      const systemFolder = isSystemMailFolder(folder);
      const items = [
        {
          label: t("mail.ctxRefreshFolder"),
          icon: "refresh",
          action: async () => {
            if (state.mail.activeFolder !== folder.name) {
              await selectMailFolder(folder.name);
            } else {
              await loadMailMessages(folder.name, true);
            }
          },
        },
        {
          label: t("mail.ctxMarkAllRead"),
          icon: "mailOpen",
          action: () => markFolderAllRead(folder.name),
        },
        { type: "separator" },
        {
          label: t("mail.ctxNewFolder"),
          icon: "folderPlus",
          action: () => promptCreateMailFolder(),
        },
      ];
      if (!systemFolder) {
        items.push(
          {
            label: t("mail.ctxRenameFolder"),
            icon: "edit",
            action: () => promptRenameMailFolder(folder),
          },
          {
            label: t("mail.ctxDeleteFolder"),
            icon: "trash",
            danger: true,
            action: () => promptDeleteMailFolder(folder),
          }
        );
      }
      openCustomContextMenu(e, items, label);
    });
    container.appendChild(el);
  }
}

async function selectMailFolder(folderName, { recordHistory = true } = {}) {
  state.mail.activeFolder = folderName;
  state.mail.activeMessage = null;
  state.mail.selectedUids.clear();
  state.mail.lastSelectedUid = null;
  state.mail.hasMore = false;
  state.mail.loadingMore = false;
  state.mail.totalCount = 0;
  state.mail.renderLimit = state.mail.renderChunkSize;
  if (recordHistory) {
    recordNavHistory();
  }
  renderMailFolders();
  const folderObj = state.mail.folders.find((f) => f.name === folderName);
  $("mail-current-folder-title").textContent = folderObj
    ? getFolderDisplay(folderObj).label
    : folderName;

  $("mail-reader-content").classList.add("hidden");
  $("mail-reader-empty").classList.remove("hidden");
  $("mail-message-list").scrollTop = 0;

  await loadMailMessages(folderName, false);
  await loadMailMessages(folderName, true);
}

function mergeMailMessages(existing, incoming) {
  const byUid = new Map();
  for (const m of existing) {
    byUid.set(m.uid, m);
  }
  for (const m of incoming) {
    byUid.set(m.uid, m);
  }
  return Array.from(byUid.values()).sort(
    (a, b) => (b.date_ts || 0) - (a.date_ts || 0) || b.uid - a.uid
  );
}

async function loadMailMessages(folder, refresh) {
  const syncBtn = $("btn-mail-sync");
  if (refresh) {
    syncBtn.disabled = true;
    setMailStatus(t("mail.syncingImap"));
  }

  try {
    const res = await invoke("mail_list_messages", {
      folder,
      limit: null,
      offset: 0,
      refresh,
    });
    if (state.mail.activeFolder === folder) {
      const listEl = $("mail-message-list");
      const prevScrollTop = listEl ? listEl.scrollTop : 0;
      state.mail.messages = res.messages || [];
      state.mail.totalCount = res.total_count ?? state.mail.messages.length;
      state.mail.hasMore = false;
      // Drop any selected UIDs no longer in the list
      const validUids = new Set(state.mail.messages.map((m) => m.uid));
      for (const uid of Array.from(state.mail.selectedUids)) {
        if (!validUids.has(uid)) state.mail.selectedUids.delete(uid);
      }
      renderMailMessages();
      if (listEl && prevScrollTop > 0) {
        listEl.scrollTop = prevScrollTop;
      }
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
    if (refresh && !state.mail.fullSyncing) setMailStatus("");
  } catch (err) {
    if (refresh) {
      setMailStatus(String(err), "error");
    }
  } finally {
    if (refresh) syncBtn.disabled = false;
  }
}

function getVisibleMailMessages() {
  const q = ($("mail-search-input").value || "").toLowerCase().trim();
  return state.mail.messages.filter((m) => {
    if (state.mail.unreadOnly && m.is_seen) return false;
    if (!q) return true;
    return (
      (m.subject || "").toLowerCase().includes(q) ||
      (m.from_addr || "").toLowerCase().includes(q) ||
      (m.snippet || "").toLowerCase().includes(q)
    );
  });
}

function updateMailSelectionUI() {
  const selectAllEl = $("mail-select-all");
  const labelEl = $("mail-selection-label");
  const clearBtn = $("btn-mail-clear-selection");
  if (!selectAllEl || !labelEl || !clearBtn) return;

  const visible = getVisibleMailMessages();
  const visibleSelectedCount = visible.filter((m) => state.mail.selectedUids.has(m.uid)).length;
  const totalSelected = state.mail.selectedUids.size;

  if (visible.length === 0) {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = false;
  } else if (visibleSelectedCount === visible.length) {
    selectAllEl.checked = true;
    selectAllEl.indeterminate = false;
  } else if (visibleSelectedCount > 0) {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = true;
  } else {
    selectAllEl.checked = false;
    selectAllEl.indeterminate = false;
  }

  if (totalSelected > 0) {
    labelEl.textContent =
      totalSelected === 1
        ? t("mail.selectedCountOne", { count: totalSelected })
        : t("mail.selectedCountMany", { count: totalSelected });
    clearBtn.classList.remove("hidden");
  } else {
    labelEl.textContent = t("mail.selectAll");
    clearBtn.classList.add("hidden");
  }
}

function selectAllVisibleMail() {
  const visible = getVisibleMailMessages();
  for (const m of visible) {
    state.mail.selectedUids.add(m.uid);
  }
  if (visible.length > 0) {
    state.mail.lastSelectedUid = visible[visible.length - 1].uid;
  }
  renderMailMessages();
}

function clearMailSelection() {
  state.mail.selectedUids.clear();
  state.mail.lastSelectedUid = null;
  renderMailMessages();
}

function selectMailRange(targetUid, visibleList) {
  const anchorUid = state.mail.lastSelectedUid ?? state.mail.activeMessage?.uid ?? targetUid;
  const anchorIdx = visibleList.findIndex((x) => x.uid === anchorUid);
  const targetIdx = visibleList.findIndex((x) => x.uid === targetUid);
  if (anchorIdx === -1 || targetIdx === -1) {
    state.mail.selectedUids.add(targetUid);
    state.mail.lastSelectedUid = targetUid;
    return;
  }
  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  for (let i = start; i <= end; i++) {
    state.mail.selectedUids.add(visibleList[i].uid);
  }
}

function renderMailLoadMoreFooter(visibleTotal = null, renderedCount = null) {
  const listEl = $("mail-message-list");
  if (!listEl) return;
  const existing = listEl.querySelector(".mail-load-more-footer");
  if (existing) existing.remove();

  if (state.mail.messages.length === 0) return;

  const totalShown = visibleTotal ?? getVisibleMailMessages().length;
  const currentlyRendered = renderedCount ?? Math.min(totalShown, state.mail.renderLimit);

  const footer = document.createElement("div");
  footer.className = "mail-load-more-footer";

  if (state.mail.fullSyncing && state.mail.fullSyncFooterVisible) {
    footer.innerHTML = `<span class="mail-load-more-info">${escapeHtml(t("mail.syncAllFooter", { count: totalShown }))}</span>`;
  } else if (currentlyRendered < totalShown) {
    footer.innerHTML = `<span class="mail-load-more-info">${escapeHtml(t("mail.showingPartialFooter", { shown: currentlyRendered, total: totalShown }))}</span>`;
  } else if (totalShown > 0) {
    footer.innerHTML = `<span class="mail-load-more-info">${escapeHtml(t("mail.showingAllFooter", { total: totalShown }))}</span>`;
  }

  listEl.appendChild(footer);
}

function createMailItemNode(m, filtered) {
  const isActive =
    state.mail.activeMessage &&
    state.mail.activeMessage.folder === m.folder &&
    state.mail.activeMessage.uid === m.uid;
  const isSelected = state.mail.selectedUids.has(m.uid);

  const el = document.createElement("div");
  el.className =
    "mail-item" +
    (!m.is_seen ? " unread" : "") +
    (isActive ? " active" : "") +
    (isSelected ? " selected" : "");

  const sender = extractDisplaySender(m.from_addr);
  const shortDate = formatMailShortDate(m.date_raw, m.date_ts);

  el.innerHTML = `
    <div class="mail-item-check-wrap">
      <input type="checkbox" class="mail-item-check" ${isSelected ? "checked" : ""} title="${escapeHtml(t("mail.selectEmailTitle"))}" />
    </div>
    <div class="mail-item-content">
      <div class="mail-item-top">
        <span class="mail-item-from">${escapeHtml(sender)}</span>
        <span class="mail-item-date">${escapeHtml(shortDate)}</span>
      </div>
      <div class="mail-item-subject-row">
        <span class="mail-item-subject">${escapeHtml(m.subject || t("mail.noSubject"))}</span>
        <span class="mail-item-icons">
          ${m.has_attachments ? `<span title="${escapeHtml(t("mail.hasAttachmentsTitle"))}">${svgIcon("paperclip", 13)}</span>` : ""}
          ${m.is_flagged ? `<span class="flagged" title="${escapeHtml(t("mail.flaggedTitle"))}">${svgIcon("starFilled", 13)}</span>` : ""}
        </span>
      </div>
      ${m.snippet ? `<div class="mail-item-snippet">${escapeHtml(m.snippet)}</div>` : ""}
    </div>
  `;

  const checkEl = el.querySelector(".mail-item-check");
  checkEl.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.shiftKey) {
      selectMailRange(m.uid, filtered);
    } else {
      if (checkEl.checked) {
        state.mail.selectedUids.add(m.uid);
      } else {
        state.mail.selectedUids.delete(m.uid);
      }
      state.mail.lastSelectedUid = m.uid;
    }
    renderMailMessages();
  });

  el.addEventListener("click", (e) => {
    if (e.shiftKey) {
      e.preventDefault();
      selectMailRange(m.uid, filtered);
      renderMailMessages();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (state.mail.selectedUids.has(m.uid)) {
        state.mail.selectedUids.delete(m.uid);
      } else {
        state.mail.selectedUids.add(m.uid);
      }
      state.mail.lastSelectedUid = m.uid;
      renderMailMessages();
      return;
    }
    state.mail.selectedUids.clear();
    state.mail.lastSelectedUid = m.uid;
    openMailMessage(m);
  });

  el.addEventListener("contextmenu", (e) => {
    if (!state.mail.selectedUids.has(m.uid)) {
      state.mail.selectedUids.clear();
      state.mail.selectedUids.add(m.uid);
      state.mail.lastSelectedUid = m.uid;
      renderMailMessages();
    }
    const targetUids = Array.from(state.mail.selectedUids);
    const targets = state.mail.messages.filter((x) => targetUids.includes(x.uid));
    showMailItemContextMenu(e, m, targets);
  });

  return el;
}

function renderMailMessages() {
  const container = $("mail-message-list");
  container.innerHTML = "";

  const filtered = getVisibleMailMessages();
  updateMailSelectionUI();

  if (filtered.length === 0) {
    container.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">${escapeHtml(t("mail.emptyList"))}</div>`;
    return;
  }

  const end = Math.min(filtered.length, state.mail.renderLimit);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < end; i++) {
    frag.appendChild(createMailItemNode(filtered[i], filtered));
  }
  container.appendChild(frag);
  renderMailLoadMoreFooter(filtered.length, end);
}

function appendMoreRenderedMail() {
  const filtered = getVisibleMailMessages();
  const prevEnd = state.mail.renderLimit;
  if (prevEnd >= filtered.length) return;

  const nextEnd = Math.min(filtered.length, prevEnd + state.mail.renderChunkSize);
  state.mail.renderLimit = nextEnd;

  const container = $("mail-message-list");
  const existingFooter = container.querySelector(".mail-load-more-footer");
  const frag = document.createDocumentFragment();
  for (let i = prevEnd; i < nextEnd; i++) {
    frag.appendChild(createMailItemNode(filtered[i], filtered));
  }
  if (existingFooter) {
    container.insertBefore(frag, existingFooter);
  } else {
    container.appendChild(frag);
  }
  renderMailLoadMoreFooter(filtered.length, nextEnd);
}

function showMailItemContextMenu(e, clickedMsg, targets) {
  const count = targets.length;
  const uids = targets.map((t) => t.uid);
  const folder = state.mail.activeFolder;
  const anyUnread = targets.some((t) => !t.is_seen);
  const anyRead = targets.some((t) => t.is_seen);
  const anyUnflagged = targets.some((t) => !t.is_flagged);
  const anyFlagged = targets.some((t) => t.is_flagged);
  const inTrash = isTrashFolder(folder);
  const suffix = count > 1 ? ` (${count})` : "";

  const otherFolders = state.mail.folders.filter((f) => f.name !== folder);
  const moveSubmenu = otherFolders.map((f) => ({
    label: getFolderDisplay(f).label,
    icon: "folder",
    action: () => moveMailUids(uids, f.name),
  }));
  if (moveSubmenu.length > 0) {
    moveSubmenu.push({ type: "separator" });
  }
  moveSubmenu.push({
    label: t("mail.ctxNewFolder"),
    icon: "folderPlus",
    action: async () => {
      const created = await promptCreateMailFolder();
      if (created) {
        await moveMailUids(uids, created);
      }
    },
  });

  const items = [];

  if (count === 1) {
    items.push(
      {
        label: t("mail.reply"),
        icon: "reply",
        action: async () => {
          await openMailMessage(clickedMsg);
          $("btn-mail-reply").click();
        },
      },
      {
        label: t("mail.replyAllTitle"),
        icon: "replyAll",
        action: async () => {
          await openMailMessage(clickedMsg);
          $("btn-mail-reply-all").click();
        },
      },
      {
        label: t("mail.forward"),
        icon: "forward",
        action: async () => {
          await openMailMessage(clickedMsg);
          $("btn-mail-forward").click();
        },
      },
      { type: "separator" }
    );
  }

  if (anyUnread) {
    items.push({
      label: t("mail.ctxMarkRead", { suffix }),
      icon: "mailOpen",
      action: () => setMailFlagsForUids(uids, true, null),
    });
  }
  if (anyRead) {
    items.push({
      label: t("mail.ctxMarkUnread", { suffix }),
      icon: "mail",
      action: () => setMailFlagsForUids(uids, false, null),
    });
  }
  if (anyUnflagged) {
    items.push({
      label: t("mail.ctxFlag", { suffix }),
      icon: "star",
      action: () => setMailFlagsForUids(uids, null, true),
    });
  }
  if (anyFlagged) {
    items.push({
      label: t("mail.ctxUnflag", { suffix }),
      icon: "starFilled",
      action: () => setMailFlagsForUids(uids, null, false),
    });
  }

  items.push(
    { type: "separator" },
    {
      label: t("mail.ctxMoveToFolder", { suffix }),
      icon: "folderMove",
      submenu: moveSubmenu,
    },
    {
      label: t("mail.ctxCreateFolder"),
      icon: "folderPlus",
      action: () => promptCreateMailFolder(),
    },
    { type: "separator" },
    {
      label: t("mail.selectAll"),
      icon: "checkSquare",
      action: () => selectAllVisibleMail(),
    },
    {
      label: inTrash ? t("mail.ctxDeletePermanent", { suffix }) : t("mail.ctxDelete", { suffix }),
      icon: "trash",
      danger: true,
      action: () => deleteMailUids(uids, inTrash),
    }
  );

  const header = count > 1 ? t("mail.ctxSelectedHeader", { count }) : clickedMsg.subject || t("mail.noSubject");
  openCustomContextMenu(e, items, header);
}

async function setMailFlagsForUids(uids, seen, flagged) {
  if (!uids.length) return;
  const folder = state.mail.activeFolder;
  try {
    await invoke("mail_set_flags_batch", {
      folder,
      uids,
      seen,
      flagged,
    });

    let unreadDelta = 0;
    const uidSet = new Set(uids);
    for (const m of state.mail.messages) {
      if (!uidSet.has(m.uid)) continue;
      if (seen !== null && m.is_seen !== seen) {
        unreadDelta += seen ? -1 : 1;
        m.is_seen = seen;
      }
      if (flagged !== null) {
        m.is_flagged = flagged;
      }
    }

    if (
      state.mail.activeMessage &&
      state.mail.activeMessage.folder === folder &&
      uidSet.has(state.mail.activeMessage.uid)
    ) {
      if (seen !== null) state.mail.activeMessage.is_seen = seen;
      if (flagged !== null) state.mail.activeMessage.is_flagged = flagged;
      renderMailDetail(state.mail.activeMessage);
    }

    if (unreadDelta !== 0) {
      const fObj = state.mail.folders.find((f) => f.name === folder);
      if (fObj) {
        fObj.unread_count = Math.max(0, (fObj.unread_count || 0) + unreadDelta);
        renderMailFolders();
        if (folder.toLowerCase() === "inbox") {
          updateMailRailBadge(fObj.unread_count);
        }
      }
    }

    renderMailMessages();
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function deleteMailUids(uids, permanent = false) {
  if (!uids.length) return;
  const folder = state.mail.activeFolder;
  if (permanent) {
    const ok = await openPromptModal({
      title: t("mail.confirmDeletePermanentTitle"),
      message:
        uids.length === 1
          ? t("mail.confirmDeletePermanentOne")
          : t("mail.confirmDeletePermanentMany", { count: uids.length }),
      confirmText: t("mail.confirmDeleteBtn"),
      danger: true,
      inputMode: false,
    });
    if (!ok) return;
  }

  try {
    await invoke("mail_delete_messages", {
      folder,
      uids,
      permanent,
    });

    const uidSet = new Set(uids);
    let removedUnread = 0;
    for (const m of state.mail.messages) {
      if (uidSet.has(m.uid) && !m.is_seen) removedUnread += 1;
    }

    state.mail.messages = state.mail.messages.filter((x) => !uidSet.has(x.uid));
    state.mail.totalCount = Math.max(0, state.mail.totalCount - uids.length);
    for (const u of uids) state.mail.selectedUids.delete(u);

    if (
      state.mail.activeMessage &&
      state.mail.activeMessage.folder === folder &&
      uidSet.has(state.mail.activeMessage.uid)
    ) {
      state.mail.activeMessage = null;
      $("mail-reader-content").classList.add("hidden");
      $("mail-reader-empty").classList.remove("hidden");
    }

    const fObj = state.mail.folders.find((f) => f.name === folder);
    if (fObj) {
      fObj.total_count = Math.max(0, (fObj.total_count || 0) - uids.length);
      fObj.unread_count = Math.max(0, (fObj.unread_count || 0) - removedUnread);
      renderMailFolders();
      if (folder.toLowerCase() === "inbox") {
        updateMailRailBadge(fObj.unread_count);
      }
    }

    renderMailMessages();
    showToast(
      uids.length === 1 ? t("mail.toastDeletedOne") : t("mail.toastDeletedMany", { count: uids.length }),
      "success"
    );
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function moveMailUids(uids, targetFolder) {
  if (!uids.length || !targetFolder) return;
  const fromFolder = state.mail.activeFolder;
  if (fromFolder === targetFolder) return;

  try {
    await invoke("mail_move_messages", {
      fromFolder,
      toFolder: targetFolder,
      uids,
    });

    const uidSet = new Set(uids);
    let movedUnread = 0;
    for (const m of state.mail.messages) {
      if (uidSet.has(m.uid) && !m.is_seen) movedUnread += 1;
    }

    state.mail.messages = state.mail.messages.filter((x) => !uidSet.has(x.uid));
    state.mail.totalCount = Math.max(0, state.mail.totalCount - uids.length);
    for (const u of uids) state.mail.selectedUids.delete(u);

    if (
      state.mail.activeMessage &&
      state.mail.activeMessage.folder === fromFolder &&
      uidSet.has(state.mail.activeMessage.uid)
    ) {
      state.mail.activeMessage = null;
      $("mail-reader-content").classList.add("hidden");
      $("mail-reader-empty").classList.remove("hidden");
    }

    const srcObj = state.mail.folders.find((f) => f.name === fromFolder);
    if (srcObj) {
      srcObj.total_count = Math.max(0, (srcObj.total_count || 0) - uids.length);
      srcObj.unread_count = Math.max(0, (srcObj.unread_count || 0) - movedUnread);
    }
    const dstObj = state.mail.folders.find((f) => f.name === targetFolder);
    if (dstObj) {
      dstObj.total_count = (dstObj.total_count || 0) + uids.length;
      dstObj.unread_count = (dstObj.unread_count || 0) + movedUnread;
    }
    renderMailFolders();
    const inbox = state.mail.folders.find((f) => f.name.toLowerCase() === "inbox");
    if (inbox) updateMailRailBadge(inbox.unread_count || 0);

    renderMailMessages();
    const targetLabel = dstObj ? getFolderDisplay(dstObj).label : targetFolder;
    showToast(
      uids.length === 1
        ? t("mail.toastMovedOne", { folder: targetLabel })
        : t("mail.toastMovedMany", { count: uids.length, folder: targetLabel }),
      "success"
    );
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function promptCreateMailFolder() {
  const name = await openPromptModal({
    title: t("mail.promptCreateFolderTitle"),
    label: t("mail.promptCreateFolderLabel"),
    placeholder: t("mail.promptCreateFolderPlaceholder"),
    confirmText: t("mail.promptCreateFolderConfirm"),
    inputMode: true,
  });
  if (!name) return null;

  try {
    setMailStatus(t("mail.statusCreatingFolder", { name }));
    const folders = await invoke("mail_create_folder", { folderName: name });
    state.mail.folders = folders;
    renderMailFolders();
    setMailStatus("");
    showToast(t("mail.toastFolderCreated", { name }), "success");
    return name;
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
    return null;
  }
}

async function promptRenameMailFolder(folder) {
  const newName = await openPromptModal({
    title: t("mail.promptRenameFolderTitle"),
    label: t("mail.promptRenameFolderLabel"),
    defaultValue: folder.name,
    confirmText: t("mail.promptRenameFolderConfirm"),
    inputMode: true,
  });
  if (!newName || newName === folder.name) return;

  try {
    setMailStatus(t("mail.statusRenamingFolder", { name: folder.name }));
    const folders = await invoke("mail_rename_folder", {
      oldName: folder.name,
      newName,
    });
    state.mail.folders = folders;
    if (state.mail.activeFolder === folder.name) {
      state.mail.activeFolder = newName;
      $("mail-current-folder-title").textContent = newName;
    }
    renderMailFolders();
    setMailStatus("");
    showToast(t("mail.toastFolderRenamed", { name: newName }), "success");
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
  }
}

async function promptDeleteMailFolder(folder) {
  const ok = await openPromptModal({
    title: t("mail.promptDeleteFolderTitle"),
    message: t("mail.promptDeleteFolderMsg", { name: folder.name }),
    confirmText: t("mail.promptDeleteFolderConfirm"),
    danger: true,
    inputMode: false,
  });
  if (!ok) return;

  try {
    setMailStatus(t("mail.statusDeletingFolder", { name: folder.name }));
    const folders = await invoke("mail_delete_folder", { folderName: folder.name });
    state.mail.folders = folders;
    renderMailFolders();
    setMailStatus("");
    if (state.mail.activeFolder === folder.name) {
      await selectMailFolder("INBOX");
    }
    showToast(t("mail.toastFolderDeleted", { name: folder.name }), "success");
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
  }
}

async function markFolderAllRead(folderName) {
  try {
    setMailStatus(t("mail.statusMarkingAllRead"));
    await invoke("mail_mark_folder_all_read", { folder: folderName });
    if (state.mail.activeFolder === folderName) {
      for (const m of state.mail.messages) {
        m.is_seen = true;
      }
      if (state.mail.activeMessage && state.mail.activeMessage.folder === folderName) {
        state.mail.activeMessage.is_seen = true;
        renderMailDetail(state.mail.activeMessage);
      }
      renderMailMessages();
    }
    const fObj = state.mail.folders.find((f) => f.name === folderName);
    if (fObj) {
      fObj.unread_count = 0;
      renderMailFolders();
      if (folderName.toLowerCase() === "inbox") {
        updateMailRailBadge(0);
      }
    }
    setMailStatus("");
    showToast(t("mail.toastMarkedAllRead"), "success");
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
  }
}

async function openMailMessage(summary, { recordHistory = true } = {}) {
  $("mail-reader-empty").classList.add("hidden");
  $("mail-reader-content").classList.remove("hidden");

  $("mail-detail-subject").textContent = summary.subject || t("mail.noSubject");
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
  $("mail-body-container").innerHTML = `<div class="muted" style="padding: 24px;">${escapeHtml(t("mail.loadingMessage"))}</div>`;

  state.mail.activeMessage = summary;
  if (recordHistory) {
    recordNavHistory();
  }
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
  $("mail-detail-subject").textContent = detail.subject || t("mail.noSubject");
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
    ? `${svgIcon("mail", 14)}<span>${escapeHtml(t("mail.markUnread"))}</span>`
    : `${svgIcon("mailOpen", 14)}<span>${escapeHtml(t("mail.markRead"))}</span>`;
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
      btn.title = t("mail.downloadAttachmentTitle", { name: att.filename });
      btn.innerHTML = `${svgIcon("paperclip", 13)}<span>${escapeHtml(att.filename)}</span><span class="muted">(${formatSize(att.size)})</span>`;
      btn.addEventListener("click", async () => {
        try {
          await invoke("mail_download_attachment", {
            folder: detail.folder,
            uid: detail.uid,
            attachmentIndex: att.index,
            saveAs: shouldAskDownloadLocation(),
          });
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
      attachMouseNavListeners(doc);
      doc.addEventListener("click", (e) => {
        hideContextMenu();
        const link = e.target.closest("a[href]");
        if (!link) return;
        const href = link.getAttribute("href")?.trim();
        if (href && (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))) {
          e.preventDefault();
          invoke("open_external_url", { url: href }).catch((err) => showToast(String(err), "error"));
        }
      });
      doc.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const iframeRect = iframe.getBoundingClientRect();
        const x = iframeRect.left + e.clientX;
        const y = iframeRect.top + e.clientY;
        const link = e.target.closest("a[href]");
        const sel = doc.getSelection()?.toString() || "";
        const items = [];
        if (link) {
          const href = link.getAttribute("href")?.trim();
          if (href && (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))) {
            items.push(
              {
                label: t("mail.ctxOpenLinkBrowser"),
                icon: "externalLink",
                action: () =>
                  invoke("open_external_url", { url: href }).catch((err) =>
                    showToast(String(err), "error")
                  ),
              },
              {
                label: t("mail.ctxCopyLink"),
                icon: "copy",
                action: () => copyTextToClipboard(href, t("mail.toastLinkCopied")),
              }
            );
          }
        }
        if (sel.trim()) {
          if (items.length) items.push({ type: "separator" });
          items.push({
            label: t("common.copySelection"),
            icon: "copy",
            action: () => copyTextToClipboard(sel, t("common.copiedText")),
          });
        }
        if (items.length) {
          showContextMenu(x, y, items);
        } else {
          hideContextMenu();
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
  a { color: #e32526; }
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
    bodyContainer.innerHTML = `<div class="muted" style="padding: 24px;">${escapeHtml(t("mail.emptyBody"))}</div>`;
  }
}

function openComposeModal({ title = t("compose.newMail"), to = "", cc = "", subject = "", body = "", inReplyTo = null } = {}) {
  $("compose-title").textContent = title;
  $("compose-from-badge").textContent =
    state.mail.account?.sender_display || state.mail.account?.sender_email || "";
  $("compose-to").value = to;
  $("compose-cc").value = cc;
  $("compose-subject").value = subject;

  let initialBody = body || "";
  const sig = (state.settings?.mail_signature || "").trimEnd();
  if (state.settings?.mail_signature_enabled && sig.trim()) {
    const sigBlock = `\n\n--\n${sig}`;
    initialBody = initialBody ? `${sigBlock}${initialBody}` : sigBlock;
  }
  const bodyEl = $("compose-body");
  bodyEl.value = initialBody;

  state.mail.composeInReplyTo = inReplyTo;
  state.mail.composeAttachments = [];
  renderComposeAttachments();
  openModalAnimated($("mail-compose-modal"));
  if (!to) {
    $("compose-to").focus();
  } else {
    bodyEl.focus();
    bodyEl.setSelectionRange(0, 0);
  }
}

function closeComposeModal() {
  closeModalAnimated($("mail-compose-modal"));
}

function renderComposeAttachments() {
  const list = $("compose-attachments-list");
  list.innerHTML = "";
  state.mail.composeAttachments.forEach((fullPath, idx) => {
    const name = fullPath.split(/[\\/]/).pop() || fullPath;
    const tag = document.createElement("span");
    tag.className = "compose-att-tag";
    tag.innerHTML = `${svgIcon("paperclip", 12)}<span>${escapeHtml(name)}</span><button type="button" title="${escapeHtml(t("compose.removeAttachmentTitle"))}">${svgIcon("x", 12)}</button>`;
    tag.querySelector("button").addEventListener("click", () => {
      state.mail.composeAttachments.splice(idx, 1);
      renderComposeAttachments();
    });
    list.appendChild(tag);
  });
}

function bindMailEvents() {
  $("btn-mail-compose").addEventListener("click", () => openComposeModal());
  $("btn-mail-new-folder").addEventListener("click", () => promptCreateMailFolder());
  $("btn-mail-refresh-folders").addEventListener("click", () => loadMailFolders(true));
  $("btn-mail-sync").addEventListener("click", () => loadMailMessages(state.mail.activeFolder, true));
  $("mail-search-input").addEventListener("input", () => {
    state.mail.renderLimit = state.mail.renderChunkSize;
    renderMailMessages();
  });

  $("mail-folder-list").addEventListener("contextmenu", (e) => {
    if (e.target.closest(".mail-folder-item")) return;
    openCustomContextMenu(e, [
      {
        label: t("mail.ctxNewFolder"),
        icon: "folderPlus",
        action: () => promptCreateMailFolder(),
      },
      {
        label: t("mail.ctxSyncFolders"),
        icon: "refresh",
        action: () => loadMailFolders(true),
      },
    ]);
  });

  $("mail-select-all").addEventListener("change", (e) => {
    if (e.target.checked) {
      selectAllVisibleMail();
    } else {
      clearMailSelection();
    }
  });

  $("btn-mail-clear-selection").addEventListener("click", clearMailSelection);

  $("mail-message-list").addEventListener("scroll", () => {
    const el = $("mail-message-list");
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 400) {
      appendMoreRenderedMail();
    }
  });

  $("btn-mail-filter-unread").addEventListener("click", () => {
    state.mail.unreadOnly = !state.mail.unreadOnly;
    state.mail.renderLimit = state.mail.renderChunkSize;
    $("btn-mail-filter-unread").classList.toggle("btn-filter-active", state.mail.unreadOnly);
    renderMailMessages();
  });

  $("btn-mail-reply").addEventListener("click", () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    const replyTo = extractEmailAddress(m.from_addr);
    const subj = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
    const quote = `\n\n${t("mail.quoteHeader", { date: formatDate(m.date_raw), from: m.from_addr })}\n${m.body_text || ""}`;
    openComposeModal({
      title: t("mail.reply"),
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
    const quote = `\n\n${t("mail.quoteHeader", { date: formatDate(m.date_raw), from: m.from_addr })}\n${m.body_text || ""}`;
    openComposeModal({
      title: t("mail.replyAllTitle"),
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
    const fwdHeader = t("mail.forwardHeader", {
      from: m.from_addr,
      date: formatDate(m.date_raw),
      subject: m.subject,
      to: m.to_addr,
    });
    const body = `\n\n${fwdHeader}\n\n${m.body_text || ""}`;
    openComposeModal({
      title: t("mail.forward"),
      subject: subj,
      body,
    });
  });

  $("btn-mail-toggle-seen").addEventListener("click", async () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    await setMailFlagsForUids([m.uid], !m.is_seen, null);
  });

  $("btn-mail-toggle-flag").addEventListener("click", async () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    await setMailFlagsForUids([m.uid], null, !m.is_flagged);
  });

  $("btn-mail-delete").addEventListener("click", async () => {
    const m = state.mail.activeMessage;
    if (!m) return;
    await deleteMailUids([m.uid], isTrashFolder(m.folder));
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
    sendBtn.textContent = t("compose.sending");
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
      showToast(t("compose.sentToast"), "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = t("compose.send");
    }
  });
}

// ============================================================================
// SCHEDULE (SIGMA TIMETABLE)
// ============================================================================
const SCHEDULE_PALETTE = [
  { accent: "#e32526", bg: "rgba(227, 37, 38, 0.15)" },   // Rojo
  { accent: "#2563eb", bg: "rgba(37, 99, 235, 0.16)" },   // Azul cobalto
  { accent: "#10b981", bg: "rgba(16, 185, 129, 0.16)" },  // Esmeralda
  { accent: "#f59e0b", bg: "rgba(245, 158, 11, 0.17)" },  // Ámbar
  { accent: "#8b5cf6", bg: "rgba(139, 92, 246, 0.17)" },  // Violeta
  { accent: "#ec4899", bg: "rgba(236, 72, 153, 0.16)" },  // Rosa fucsia
  { accent: "#06b6d4", bg: "rgba(6, 182, 212, 0.16)" },   // Cian
  { accent: "#f97316", bg: "rgba(249, 115, 22, 0.16)" },  // Naranja
  { accent: "#84cc16", bg: "rgba(132, 204, 22, 0.16)" },  // Lima
  { accent: "#6366f1", bg: "rgba(99, 102, 241, 0.17)" },  // Índigo
  { accent: "#14b8a6", bg: "rgba(20, 184, 166, 0.16)" },  // Turquesa
  { accent: "#eab308", bg: "rgba(234, 179, 8, 0.17)" },   // Amarillo
  { accent: "#d946ef", bg: "rgba(217, 70, 239, 0.16)" },  // Magenta
  { accent: "#0ea5e9", bg: "rgba(14, 165, 233, 0.16)" },  // Azul cielo
];

function scheduleFormatIsoDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function scheduleParseIsoDate(iso) {
  const [y, m, d] = (iso || "").split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function scheduleAddDays(iso, delta) {
  const d = scheduleParseIsoDate(iso);
  d.setDate(d.getDate() + delta);
  return scheduleFormatIsoDate(d);
}

function scheduleNormalizeToWorkday(iso) {
  const d = scheduleParseIsoDate(iso);
  const dow = d.getDay(); // 0=Sun, 6=Sat
  if (dow === 6) d.setDate(d.getDate() + 2);
  else if (dow === 0) d.setDate(d.getDate() + 1);
  return scheduleFormatIsoDate(d);
}

function scheduleAddWorkdays(iso, delta) {
  const d = scheduleParseIsoDate(iso);
  const step = delta >= 0 ? 1 : -1;
  let remaining = Math.abs(delta);
  while (remaining > 0) {
    d.setDate(d.getDate() + step);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6) {
      remaining--;
    }
  }
  return scheduleFormatIsoDate(d);
}

function scheduleMondayOf(iso) {
  const d = scheduleParseIsoDate(iso);
  const dow = d.getDay(); // 0=Sun..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return scheduleFormatIsoDate(d);
}

function scheduleDayName(dow) {
  const keys = [
    "schedule.dayMon",
    "schedule.dayTue",
    "schedule.dayWed",
    "schedule.dayThu",
    "schedule.dayFri",
    "schedule.daySat",
    "schedule.daySun",
  ];
  return t(keys[Math.max(0, Math.min(6, (dow || 1) - 1))]);
}

function scheduleDayShortName(dow) {
  const keys = [
    "schedule.dayShortMon",
    "schedule.dayShortTue",
    "schedule.dayShortWed",
    "schedule.dayShortThu",
    "schedule.dayShortFri",
    "schedule.dayShortSat",
    "schedule.dayShortSun",
  ];
  return t(keys[Math.max(0, Math.min(6, (dow || 1) - 1))]);
}

function scheduleSubjectKey(ev) {
  return (ev.cod_asignatura || ev.title || "").trim().toUpperCase();
}

function scheduleColorForEvent(ev) {
  const key = scheduleSubjectKey(ev);
  const allKeys = new Set();
  for (const s of state.allSubjects || []) {
    const k = (s.code || s.name || "").trim().toUpperCase();
    if (k) allKeys.add(k);
  }
  for (const e of state.schedule.events || []) {
    if (!e.is_holiday) {
      const k = scheduleSubjectKey(e);
      if (k) allKeys.add(k);
    }
  }
  if (key) allKeys.add(key);
  const sorted = Array.from(allKeys).sort();
  const idx = sorted.indexOf(key);
  return SCHEDULE_PALETTE[(idx >= 0 ? idx : 0) % SCHEDULE_PALETTE.length];
}

function scheduleParseMinutes(hm) {
  const [h, m] = (hm || "08:00").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function scheduleEventMatchesRule(ev, rule) {
  if (rule.rule_type === "single") {
    return rule.event_key === ev.event_key;
  }
  const sameSubject = rule.cod_asignatura
    ? ev.cod_asignatura === rule.cod_asignatura
    : (ev.title || "").toLowerCase() === (rule.title || "").toLowerCase();
  return (
    sameSubject &&
    Number(ev.day_of_week) === Number(rule.day_of_week) &&
    ev.start_time === rule.start_time &&
    ev.end_time === rule.end_time
  );
}

function scheduleVisibleEvents() {
  const rules = state.schedule.hiddenRules || [];
  return (state.schedule.events || []).filter((ev) => {
    if (ev.is_holiday) return true;
    return !rules.some((r) => scheduleEventMatchesRule(ev, r));
  });
}

function scheduleFormatHumanDate(iso) {
  const d = scheduleParseIsoDate(iso);
  return d.toLocaleDateString(window.I18N?.getLocale?.() || "es-ES", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function setScheduleStatus(message, isError = false) {
  setDelayedStatus("schedule-status-banner", message, {
    type: isError ? "error" : "info",
    delayMs: 2000,
    baseClass: "schedule-status-banner",
  });
}

function updateScheduleHiddenButton() {
  const btn = $("btn-schedule-hidden");
  const label = $("schedule-hidden-label");
  if (!btn || !label) return;
  const count = (state.schedule.hiddenRules || []).length;
  if (count > 0) {
    label.textContent = t("schedule.hiddenCount", { count });
    btn.classList.remove("hidden");
  } else {
    btn.classList.add("hidden");
  }
}

async function initScheduleView() {
  if (!state.schedule.selectedDate) {
    state.schedule.selectedDate = scheduleNormalizeToWorkday(scheduleFormatIsoDate(new Date()));
  }
  await loadScheduleForDate(state.schedule.selectedDate, { forceSync: false });
}

async function loadScheduleForDate(dateIso, { forceSync = false } = {}) {
  state.schedule.selectedDate = dateIso;
  const targetWeek = scheduleMondayOf(dateIso);

  // 1. Load cached week immediately
  try {
    const cached = await invoke("get_schedule_week", { date: targetWeek });
    if (cached) {
      state.schedule.weekStart = cached.week_start || targetWeek;
      state.schedule.events = cached.events || [];
      state.schedule.hiddenRules = cached.hidden_rules || [];
      renderSchedule();
    }
  } catch (err) {
    console.warn("get_schedule_week failed:", err);
  }

  // 2. Sync from SIGMA if requested or not synced in this session yet
  if (forceSync || !state.schedule.syncedWeeks.has(targetWeek)) {
    state.schedule.syncing = true;
    setScheduleStatus(t("schedule.syncing"), false);
    try {
      const fresh = await invoke("sync_schedule_week", { date: targetWeek });
      state.schedule.syncedWeeks.add(targetWeek);
      if (scheduleMondayOf(state.schedule.selectedDate) === targetWeek) {
        state.schedule.weekStart = fresh.week_start || targetWeek;
        state.schedule.events = fresh.events || [];
        state.schedule.hiddenRules = fresh.hidden_rules || [];
        renderSchedule();
      }
      setScheduleStatus("", false);
    } catch (err) {
      setScheduleStatus(String(err), true);
    } finally {
      state.schedule.syncing = false;
    }
  } else {
    setScheduleStatus("", false);
  }
}

function layoutOverlappingDayEvents(dayEvents) {
  const sorted = [...dayEvents].sort((a, b) => {
    const sa = scheduleParseMinutes(a.start_time);
    const sb = scheduleParseMinutes(b.start_time);
    if (sa !== sb) return sa - sb;
    return scheduleParseMinutes(b.end_time) - scheduleParseMinutes(a.end_time);
  });

  const laidOut = [];
  let cluster = [];
  let clusterEnd = -1;

  const flushCluster = () => {
    if (!cluster.length) return;
    const cols = [];
    for (const ev of cluster) {
      const s = scheduleParseMinutes(ev.start_time);
      let placed = -1;
      for (let c = 0; c < cols.length; c++) {
        if (cols[c] <= s) {
          placed = c;
          cols[c] = scheduleParseMinutes(ev.end_time);
          break;
        }
      }
      if (placed === -1) {
        placed = cols.length;
        cols.push(scheduleParseMinutes(ev.end_time));
      }
      ev._col = placed;
    }
    const totalCols = Math.max(1, cols.length);
    for (const ev of cluster) {
      laidOut.push({ event: ev, col: ev._col, totalCols });
    }
    cluster = [];
    clusterEnd = -1;
  };

  for (const ev of sorted) {
    const s = scheduleParseMinutes(ev.start_time);
    const e = scheduleParseMinutes(ev.end_time);
    if (cluster.length && s >= clusterEnd) {
      flushCluster();
    }
    cluster.push(ev);
    clusterEnd = Math.max(clusterEnd, e);
  }
  flushCluster();
  return laidOut;
}

function renderSchedule() {
  const container = $("schedule-content");
  if (!container) return;

  updateScheduleHiddenButton();

  // Mode buttons
  $("btn-schedule-mode-day")?.classList.toggle("active", state.schedule.mode === "day");
  $("btn-schedule-mode-week")?.classList.toggle("active", state.schedule.mode === "week");

  const weekStart = state.schedule.weekStart || scheduleMondayOf(state.schedule.selectedDate || scheduleFormatIsoDate(new Date()));
  const selectedDate = state.schedule.selectedDate || weekStart;
  const visible = scheduleVisibleEvents();
  const locale = window.I18N?.getLocale?.() || "es-ES";

  // Header title
  const titleEl = $("schedule-range-title");
  if (titleEl) {
    if (state.schedule.mode === "day") {
      const d = scheduleParseIsoDate(selectedDate);
      const formatted = d.toLocaleDateString(locale, {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
      titleEl.textContent = formatted.charAt(0).toUpperCase() + formatted.slice(1);
    } else {
      const dMon = scheduleParseIsoDate(weekStart);
      const dFri = scheduleParseIsoDate(scheduleAddDays(weekStart, 4));
      const p1 = dMon.toLocaleDateString(locale, { day: "numeric", month: "short" });
      const p2 = dFri.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
      titleEl.textContent = `${p1} – ${p2}`;
    }
  }

  if (state.schedule.mode === "day") {
    renderScheduleDayView(container, weekStart, selectedDate, visible);
  } else {
    renderScheduleWeekView(container, weekStart, visible);
  }
}

function renderScheduleWeekView(container, weekStart, visible) {
  const todayIso = scheduleFormatIsoDate(new Date());
  const hasSaturday = visible.some((e) => !e.is_holiday && Number(e.day_of_week) === 6);
  const numDays = hasSaturday ? 6 : 5;
  const days = [];
  for (let i = 0; i < numDays; i++) {
    days.push({
      dow: i + 1,
      iso: scheduleAddDays(weekStart, i),
    });
  }

  const startHour = 8;
  const endHour = 21;
  const hourHeight = 56;

  let headerHtml = `<div class="schedule-week-header" style="--schedule-cols: ${numDays};"><div></div>`;
  for (const day of days) {
    const dObj = scheduleParseIsoDate(day.iso);
    const holidayEv = visible.find((e) => e.is_holiday && e.date === day.iso);
    const cls = [
      "schedule-week-header-cell",
      day.iso === todayIso ? "is-today" : "",
      holidayEv ? "is-holiday" : "",
    ]
      .filter(Boolean)
      .join(" ");
    headerHtml += `<div class="${cls}">
      <span>${escapeHtml(scheduleDayShortName(day.dow))}</span>
      <span class="schedule-week-header-daynum">${dObj.getDate()}</span>
      ${holidayEv ? `<span class="schedule-holiday-pill">${escapeHtml(t("schedule.holiday"))}</span>` : ""}
    </div>`;
  }
  headerHtml += `</div>`;

  let gutterHtml = `<div class="schedule-time-gutter">`;
  for (let h = startHour; h < endHour; h++) {
    gutterHtml += `<div class="schedule-time-label">${String(h).padStart(2, "0")}:00</div>`;
  }
  gutterHtml += `</div>`;

  let colsHtml = "";
  for (const day of days) {
    let slotsHtml = "";
    for (let h = startHour; h < endHour; h++) {
      slotsHtml += `<div class="schedule-hour-slot"></div>`;
    }
    const dayClasses = visible.filter((e) => !e.is_holiday && e.date === day.iso);
    const laidOut = layoutOverlappingDayEvents(dayClasses);
    let blocksHtml = "";
    for (const { event: ev, col, totalCols } of laidOut) {
      const sMin = Math.max(startHour * 60, scheduleParseMinutes(ev.start_time));
      const eMin = Math.min(endHour * 60, Math.max(sMin + 30, scheduleParseMinutes(ev.end_time)));
      const topPx = ((sMin - startHour * 60) / 60) * hourHeight + 2;
      const heightPx = Math.max(28, ((eMin - sMin) / 60) * hourHeight - 4);
      const widthPct = 100 / totalCols;
      const leftPct = col * widthPct;
      const color = scheduleColorForEvent(ev);
      const aulaText = ev.aula ? escapeHtml(ev.aula) : "";

      blocksHtml += `<div class="schedule-event-block" data-event-key="${escapeHtml(ev.event_key)}"
        style="top:${topPx}px;height:${heightPx}px;left:calc(${leftPct}% + 3px);width:calc(${widthPct}% - 6px);--ev-accent:${color.accent};--ev-bg:${color.bg};"
        title="${escapeHtml(ev.title)}${ev.aula ? " · " + escapeHtml(ev.aula) : ""}">
        <div class="schedule-event-title">${escapeHtml(ev.title)}</div>
        ${aulaText ? `<div class="schedule-event-aula">${aulaText}</div>` : ""}
      </div>`;
    }
    colsHtml += `<div class="schedule-day-col">${slotsHtml}${blocksHtml}</div>`;
  }

  container.innerHTML = `<div class="schedule-week-wrapper">
    ${headerHtml}
    <div class="schedule-week-body" style="--schedule-cols: ${numDays};">
      ${gutterHtml}
      ${colsHtml}
    </div>
  </div>`;

  container.querySelectorAll(".schedule-event-block[data-event-key]").forEach((el) => {
    el.addEventListener("click", () => {
      const key = el.getAttribute("data-event-key");
      const ev = state.schedule.events.find((x) => x.event_key === key);
      if (ev) openScheduleHideModal(ev);
    });
  });
}

function renderScheduleDayView(container, weekStart, selectedDate, visible) {
  const hasSaturday = visible.some((e) => !e.is_holiday && Number(e.day_of_week) === 6);
  const numDays = hasSaturday ? 6 : 5;
  let stripHtml = `<div class="schedule-day-strip">`;
  for (let i = 0; i < numDays; i++) {
    const iso = scheduleAddDays(weekStart, i);
    const dObj = scheduleParseIsoDate(iso);
    const active = iso === selectedDate ? "active" : "";
    stripHtml += `<button type="button" class="schedule-day-pill ${active}" data-day-iso="${iso}">
      <span class="schedule-day-pill-name">${escapeHtml(scheduleDayShortName(i + 1))}</span>
      <span class="schedule-day-pill-num">${dObj.getDate()}</span>
    </button>`;
  }
  stripHtml += `</div>`;

  const dayClasses = visible
    .filter((e) => !e.is_holiday && e.date === selectedDate)
    .sort((a, b) => scheduleParseMinutes(a.start_time) - scheduleParseMinutes(b.start_time));
  const holidayEv = visible.find((e) => e.is_holiday && e.date === selectedDate);

  let bodyHtml = "";
  if (holidayEv) {
    bodyHtml += `<div class="schedule-empty">${escapeHtml(t("schedule.holiday"))}</div>`;
  } else if (dayClasses.length === 0) {
    bodyHtml += `<div class="schedule-empty">${escapeHtml(t("schedule.emptyDay"))}</div>`;
  } else {
    bodyHtml += `<div class="schedule-day-list">`;
    for (const ev of dayClasses) {
      const color = scheduleColorForEvent(ev);
      bodyHtml += `<div class="schedule-day-card" data-event-key="${escapeHtml(ev.event_key)}" style="--ev-accent:${color.accent};">
        <div class="schedule-day-card-time">
          <span>${escapeHtml(ev.start_time)}</span>
          <span>${escapeHtml(ev.end_time)}</span>
        </div>
        <div class="schedule-day-card-body">
          <div class="schedule-day-card-title">${escapeHtml(ev.title)}</div>
          ${ev.aula ? `<div class="schedule-day-card-aula">${escapeHtml(ev.aula)}</div>` : ""}
        </div>
      </div>`;
    }
    bodyHtml += `</div>`;
  }

  container.innerHTML = `${stripHtml}${bodyHtml}`;

  container.querySelectorAll(".schedule-day-pill[data-day-iso]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.schedule.selectedDate = btn.getAttribute("data-day-iso");
      renderSchedule();
    });
  });

  container.querySelectorAll(".schedule-day-card[data-event-key]").forEach((el) => {
    el.addEventListener("click", () => {
      const key = el.getAttribute("data-event-key");
      const ev = state.schedule.events.find((x) => x.event_key === key);
      if (ev) openScheduleHideModal(ev);
    });
  });
}

function openScheduleHideModal(ev) {
  state.schedule.pendingHideEvent = ev;
  const modal = $("schedule-hide-modal");
  if (!modal) return;
  const dayLabel = scheduleDayName(ev.day_of_week).toLowerCase();
  const dateLabel = scheduleFormatHumanDate(ev.date);

  $("schedule-hide-summary").innerHTML = `
    <strong>${escapeHtml(ev.title)}</strong>
    ${ev.aula ? `<span class="muted">${escapeHtml(ev.aula)}</span>` : ""}
    <span class="muted">${escapeHtml(scheduleDayName(ev.day_of_week))} · ${escapeHtml(ev.start_time)} – ${escapeHtml(ev.end_time)}</span>
  `;

  $("btn-schedule-hide-single").textContent = t("schedule.hideOnlyThisDay", { date: dateLabel });
  $("btn-schedule-hide-recurring").textContent = t("schedule.hideAllRecurring", {
    title: ev.title,
    day: dayLabel,
    start: ev.start_time,
    end: ev.end_time,
  });

  openModalAnimated(modal);
}

function closeScheduleHideModal() {
  state.schedule.pendingHideEvent = null;
  closeModalAnimated($("schedule-hide-modal"));
}

async function applyHideScheduleClass(ruleType) {
  const ev = state.schedule.pendingHideEvent;
  if (!ev) return;
  try {
    const rules = await invoke("hide_schedule_class", {
      ruleType,
      eventKey: ev.event_key,
      codAsignatura: ev.cod_asignatura || "",
      title: ev.title,
      dayOfWeek: ev.day_of_week,
      startTime: ev.start_time,
      endTime: ev.end_time,
      date: ev.date,
      aula: ev.aula || "",
    });
    state.schedule.hiddenRules = rules || [];
    closeScheduleHideModal();
    renderSchedule();
    showToast(t("schedule.hiddenToast"), "success");
  } catch (err) {
    showToast(String(err), "error");
  }
}

function openScheduleHiddenModal() {
  const modal = $("schedule-hidden-modal");
  if (!modal) return;
  renderScheduleHiddenList();
  openModalAnimated(modal);
}

function closeScheduleHiddenModal() {
  closeModalAnimated($("schedule-hidden-modal"));
}

function renderScheduleHiddenList() {
  const listEl = $("schedule-hidden-list");
  if (!listEl) return;
  const rules = state.schedule.hiddenRules || [];
  if (rules.length === 0) {
    listEl.innerHTML = `<p class="muted" style="text-align:center; padding: 16px 0;">${escapeHtml(t("schedule.hiddenEmpty"))}</p>`;
    return;
  }
  listEl.innerHTML = rules
    .map((r) => {
      const meta =
        r.rule_type === "recurring"
          ? t("schedule.ruleRecurring", {
              day: scheduleDayName(r.day_of_week).toLowerCase(),
              start: r.start_time,
              end: r.end_time,
            })
          : t("schedule.ruleSingle", {
              date: scheduleFormatHumanDate(r.date),
              start: r.start_time,
              end: r.end_time,
            });
      return `<div class="schedule-hidden-row">
        <div class="schedule-hidden-row-info">
          <div class="schedule-hidden-row-title">${escapeHtml(r.title)}</div>
          <div class="schedule-hidden-row-meta">${escapeHtml(meta)}${r.aula ? " · " + escapeHtml(r.aula) : ""}</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-unhide-id="${r.id}">${escapeHtml(t("schedule.restore"))}</button>
      </div>`;
    })
    .join("");

  listEl.querySelectorAll("button[data-unhide-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.getAttribute("data-unhide-id"));
      try {
        const updated = await invoke("unhide_schedule_rule", { id });
        state.schedule.hiddenRules = updated || [];
        renderScheduleHiddenList();
        renderSchedule();
        showToast(t("schedule.restoredToast"), "success");
      } catch (err) {
        showToast(String(err), "error");
      }
    });
  });
}

function closeScheduleMonthPicker() {
  state.schedule.pickerOpen = false;
  $("schedule-month-popover")?.classList.add("hidden");
  $("btn-schedule-picker")?.setAttribute("aria-expanded", "false");
}

function toggleScheduleMonthPicker() {
  if (state.schedule.pickerOpen) {
    closeScheduleMonthPicker();
    return;
  }
  const ref = scheduleParseIsoDate(
    state.schedule.selectedDate || scheduleNormalizeToWorkday(scheduleFormatIsoDate(new Date()))
  );
  state.schedule.pickerYear = ref.getFullYear();
  state.schedule.pickerMonth = ref.getMonth();
  state.schedule.pickerOpen = true;
  $("btn-schedule-picker")?.setAttribute("aria-expanded", "true");
  renderScheduleMonthPicker();
  $("schedule-month-popover")?.classList.remove("hidden");
}

function renderScheduleMonthPicker() {
  const pop = $("schedule-month-popover");
  if (!pop || !state.schedule.pickerOpen) return;

  const year = state.schedule.pickerYear ?? new Date().getFullYear();
  const month = state.schedule.pickerMonth ?? new Date().getMonth();
  const locale = window.I18N?.getLocale?.() || "es-ES";
  const monthLabel = new Date(year, month, 1).toLocaleDateString(locale, {
    month: "long",
    year: "numeric",
  });

  const todayIso = scheduleFormatIsoDate(new Date());
  const selectedIso = state.schedule.selectedDate || todayIso;
  const selectedWeekStart = scheduleMondayOf(selectedIso);
  const isWeekMode = state.schedule.mode === "week";

  // Start grid on the Monday on or before the 1st of the month
  const firstOfMonth = new Date(year, month, 1);
  const firstDow = firstOfMonth.getDay(); // 0=Sun..6=Sat
  const offsetToMon = firstDow === 0 ? -6 : 1 - firstDow;
  const gridStart = new Date(year, month, 1 + offsetToMon);

  const weekdayLabels = [1, 2, 3, 4, 5, 6, 7].map((dow) =>
    scheduleDayShortName(dow).slice(0, 2)
  );

  let weeksHtml = "";
  for (let w = 0; w < 6; w++) {
    const rowStart = new Date(gridStart);
    rowStart.setDate(gridStart.getDate() + w * 7);
    const rowWeekIso = scheduleFormatIsoDate(rowStart);
    const rowSelectedCls =
      isWeekMode && rowWeekIso === selectedWeekStart ? " is-selected-week" : "";

    let daysHtml = "";
    for (let d = 0; d < 7; d++) {
      const cellDate = new Date(rowStart);
      cellDate.setDate(rowStart.getDate() + d);
      const cellIso = scheduleFormatIsoDate(cellDate);
      const isOutside = cellDate.getMonth() !== month;
      const isWeekend = d >= 5;
      const isToday = cellIso === todayIso;
      const isSelectedDay = !isWeekMode && cellIso === selectedIso;

      const cls = [
        "schedule-cal-day",
        isOutside ? "is-outside" : "",
        isWeekend ? "is-weekend" : "",
        isToday ? "is-today" : "",
        isSelectedDay ? "is-selected-day" : "",
      ]
        .filter(Boolean)
        .join(" ");

      daysHtml += `<button type="button" class="${cls}" data-pick-date="${cellIso}">${cellDate.getDate()}</button>`;
    }
    weeksHtml += `<div class="schedule-cal-week-row${rowSelectedCls}">${daysHtml}</div>`;
  }

  pop.innerHTML = `
    <div class="schedule-cal-header">
      <button type="button" class="icon-btn" id="btn-cal-prev-month" title="${escapeHtml(t("schedule.prev"))}">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      <span class="schedule-cal-month-label">${escapeHtml(monthLabel)}</span>
      <button type="button" class="icon-btn" id="btn-cal-next-month" title="${escapeHtml(t("schedule.next"))}">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
    </div>
    <div class="schedule-cal-weekdays">
      ${weekdayLabels.map((l) => `<span>${escapeHtml(l)}</span>`).join("")}
    </div>
    <div class="schedule-cal-weeks ${isWeekMode ? "week-mode" : "day-mode"}">
      ${weeksHtml}
    </div>
    <div class="schedule-cal-footer">
      <button type="button" class="btn btn-secondary btn-sm" id="btn-cal-today">${escapeHtml(t("schedule.today"))}</button>
    </div>
  `;

  $("btn-cal-prev-month")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const d = new Date(year, month - 1, 1);
    state.schedule.pickerYear = d.getFullYear();
    state.schedule.pickerMonth = d.getMonth();
    renderScheduleMonthPicker();
  });

  $("btn-cal-next-month")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const d = new Date(year, month + 1, 1);
    state.schedule.pickerYear = d.getFullYear();
    state.schedule.pickerMonth = d.getMonth();
    renderScheduleMonthPicker();
  });

  $("btn-cal-today")?.addEventListener("click", (e) => {
    e.stopPropagation();
    closeScheduleMonthPicker();
    loadScheduleForDate(scheduleNormalizeToWorkday(scheduleFormatIsoDate(new Date())), {
      forceSync: false,
    });
  });

  pop.querySelectorAll("button[data-pick-date]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const picked = btn.getAttribute("data-pick-date");
      if (!picked) return;
      closeScheduleMonthPicker();
      const target =
        state.schedule.mode === "week"
          ? scheduleMondayOf(picked)
          : scheduleNormalizeToWorkday(picked);
      loadScheduleForDate(target, { forceSync: false });
    });
  });
}

function bindScheduleEvents() {
  $("btn-schedule-picker")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleScheduleMonthPicker();
  });

  document.addEventListener("click", (e) => {
    if (!state.schedule.pickerOpen) return;
    const anchor = $("btn-schedule-picker")?.closest(".schedule-picker-anchor");
    if (anchor && !anchor.contains(e.target)) {
      closeScheduleMonthPicker();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.schedule.pickerOpen) {
      closeScheduleMonthPicker();
    }
  });
  $("btn-schedule-mode-day")?.addEventListener("click", () => {
    state.schedule.mode = "day";
    if (state.schedule.selectedDate) {
      state.schedule.selectedDate = scheduleNormalizeToWorkday(state.schedule.selectedDate);
    }
    renderSchedule();
  });
  $("btn-schedule-mode-week")?.addEventListener("click", () => {
    state.schedule.mode = "week";
    renderSchedule();
  });

  $("btn-schedule-today")?.addEventListener("click", () => {
    loadScheduleForDate(scheduleNormalizeToWorkday(scheduleFormatIsoDate(new Date())), {
      forceSync: false,
    });
  });

  $("btn-schedule-prev")?.addEventListener("click", () => {
    const cur = state.schedule.selectedDate || scheduleNormalizeToWorkday(scheduleFormatIsoDate(new Date()));
    const nextIso =
      state.schedule.mode === "day"
        ? scheduleAddWorkdays(cur, -1)
        : scheduleAddDays(cur, -7);
    loadScheduleForDate(nextIso, { forceSync: false });
  });

  $("btn-schedule-next")?.addEventListener("click", () => {
    const cur = state.schedule.selectedDate || scheduleNormalizeToWorkday(scheduleFormatIsoDate(new Date()));
    const nextIso =
      state.schedule.mode === "day"
        ? scheduleAddWorkdays(cur, 1)
        : scheduleAddDays(cur, 7);
    loadScheduleForDate(nextIso, { forceSync: false });
  });

  $("btn-schedule-refresh")?.addEventListener("click", () => {
    const cur = state.schedule.selectedDate || scheduleFormatIsoDate(new Date());
    loadScheduleForDate(cur, { forceSync: true });
  });

  $("btn-schedule-hidden")?.addEventListener("click", openScheduleHiddenModal);
  $("btn-schedule-hidden-close")?.addEventListener("click", closeScheduleHiddenModal);
  $("btn-schedule-hidden-done")?.addEventListener("click", closeScheduleHiddenModal);
  $("schedule-hidden-modal")?.addEventListener("click", (e) => {
    if (e.target === $("schedule-hidden-modal")) closeScheduleHiddenModal();
  });

  $("btn-schedule-hide-close")?.addEventListener("click", closeScheduleHideModal);
  $("btn-schedule-hide-cancel")?.addEventListener("click", closeScheduleHideModal);
  $("schedule-hide-modal")?.addEventListener("click", (e) => {
    if (e.target === $("schedule-hide-modal")) closeScheduleHideModal();
  });
  $("btn-schedule-hide-single")?.addEventListener("click", () => applyHideScheduleClass("single"));
  $("btn-schedule-hide-recurring")?.addEventListener("click", () => applyHideScheduleClass("recurring"));
}

// ============================================================================
// DOWNLOAD PROGRESS BAR (BOTTOM-RIGHT, EXPONENTIALLY DAMPED)
// ============================================================================
const activeDownloads = new Map();
let downloadAnimRaf = null;
let downloadAnimLastTs = 0;

function formatDownloadBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return u === 0 ? `${Math.round(val)} B` : `${val.toFixed(val >= 10 ? 1 : 2)} ${units[u]}`;
}

function removeDownloadCard(id) {
  const entry = activeDownloads.get(id);
  if (!entry || entry.removing) return;
  entry.removing = true;
  entry.el.classList.add("leaving");
  setTimeout(() => {
    entry.el.remove();
    activeDownloads.delete(id);
  }, 240);
}

function handleDownloadProgressEvent(payload) {
  if (!payload || !payload.id) return;
  syncOverlayStackHost();
  const container = $("download-progress-container");
  if (!container) return;

  const id = String(payload.id);
  let entry = activeDownloads.get(id);

  if (!entry) {
    const el = document.createElement("div");
    el.className = "download-card";
    el.innerHTML = `
      <div class="download-card-top">
        <span class="download-card-name"></span>
        <span class="download-card-pct"></span>
      </div>
      <div class="download-card-track">
        <div class="download-card-fill indeterminate"></div>
      </div>
      <div class="download-card-meta"></div>
    `;
    container.appendChild(el);
    requestAnimationFrame(() => el.classList.add("visible"));

    entry = {
      id,
      el,
      nameEl: el.querySelector(".download-card-name"),
      pctEl: el.querySelector(".download-card-pct"),
      fillEl: el.querySelector(".download-card-fill"),
      metaEl: el.querySelector(".download-card-meta"),
      displayPct: 0,
      targetPct: 0,
      indeterminate: true,
      status: "starting",
      doneAt: 0,
      removing: false,
    };
    activeDownloads.set(id, entry);
  }

  const name = payload.name || "Descarga";
  entry.nameEl.textContent = name;
  entry.nameEl.title = name;
  entry.status = payload.status || "downloading";

  const doneBytes = Number(payload.downloaded_bytes || 0);
  const totalBytes = payload.total_bytes != null ? Number(payload.total_bytes) : null;
  const filesDone = payload.files_done != null ? Number(payload.files_done) : null;
  const totalFiles = payload.total_files != null ? Number(payload.total_files) : null;

  if (entry.status === "completed") {
    entry.indeterminate = false;
    entry.targetPct = 100;
    entry.fillEl.classList.remove("indeterminate");
    entry.el.classList.remove("error");
    entry.el.classList.add("completed");
    if (!entry.doneAt) {
      entry.doneAt = performance.now();
    }
    const sizeTxt = doneBytes > 0 ? formatDownloadBytes(doneBytes) : "";
    if (totalFiles != null && totalFiles > 1) {
      entry.metaEl.textContent = `${totalFiles}/${totalFiles}${sizeTxt ? " · " + sizeTxt : ""}`;
    } else {
      entry.metaEl.textContent = sizeTxt;
    }
  } else if (entry.status === "error") {
    entry.indeterminate = false;
    entry.fillEl.classList.remove("indeterminate");
    entry.el.classList.remove("completed");
    entry.el.classList.add("error");
    entry.pctEl.textContent = "!";
    entry.metaEl.textContent = payload.error || "Error";
    if (!entry.doneAt) {
      entry.doneAt = performance.now();
    }
  } else {
    // Compute deterministic target percentage from bytes or file count
    let computedPct = null;
    if (totalBytes != null && totalBytes > 0) {
      computedPct = Math.max(0, Math.min(99.5, (doneBytes / totalBytes) * 100));
    } else if (totalFiles != null && totalFiles > 0 && filesDone != null) {
      computedPct = Math.max(0, Math.min(99.5, (filesDone / totalFiles) * 100));
    }

    if (computedPct !== null) {
      entry.indeterminate = false;
      entry.fillEl.classList.remove("indeterminate");
      entry.targetPct = Math.max(entry.targetPct, computedPct);
    } else {
      entry.indeterminate = true;
      entry.fillEl.classList.add("indeterminate");
      entry.pctEl.textContent = "…";
    }

    const parts = [];
    if (totalFiles != null && totalFiles > 1 && filesDone != null) {
      parts.push(`${filesDone}/${totalFiles}`);
    }
    if (totalBytes != null && totalBytes > 0) {
      parts.push(`${formatDownloadBytes(doneBytes)} / ${formatDownloadBytes(totalBytes)}`);
    } else if (doneBytes > 0) {
      parts.push(formatDownloadBytes(doneBytes));
    }
    entry.metaEl.textContent = parts.join(" · ");
  }

  ensureDownloadAnimLoop();
}

function ensureDownloadAnimLoop() {
  if (downloadAnimRaf !== null) return;
  downloadAnimLastTs = performance.now();
  downloadAnimRaf = requestAnimationFrame(stepDownloadAnimations);
}

function stepDownloadAnimations(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - downloadAnimLastTs) / 1000));
  downloadAnimLastTs = now;

  // Frame-rate independent exponential damping (smooth glide, zero overshoot)
  const dampingK = 7.5;
  const alpha = 1 - Math.exp(-dampingK * dt);

  let anyActive = false;

  for (const [id, entry] of activeDownloads.entries()) {
    if (entry.removing) continue;
    anyActive = true;

    if (!entry.indeterminate) {
      const diff = entry.targetPct - entry.displayPct;
      if (Math.abs(diff) < 0.08) {
        entry.displayPct = entry.targetPct;
      } else {
        entry.displayPct += diff * alpha;
      }
      const clamped = Math.max(0, Math.min(100, entry.displayPct));
      entry.fillEl.style.transform = `scaleX(${(clamped / 100).toFixed(4)})`;

      if (entry.status === "completed") {
        entry.pctEl.textContent = clamped >= 99.5 ? "✓ 100%" : `${Math.round(clamped)}%`;
      } else if (entry.status !== "error") {
        entry.pctEl.textContent = `${Math.round(clamped)}%`;
      }
    }

    if (entry.status === "completed" && entry.displayPct >= 99.5 && now - entry.doneAt >= 2200) {
      removeDownloadCard(id);
    } else if (entry.status === "error" && now - entry.doneAt >= 4000) {
      removeDownloadCard(id);
    }
  }

  if (anyActive) {
    downloadAnimRaf = requestAnimationFrame(stepDownloadAnimations);
  } else {
    downloadAnimRaf = null;
  }
}

window.addEventListener("DOMContentLoaded", init);
