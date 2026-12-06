const { invoke } = window.__TAURI__.core;

const state = {
  settings: null,
  languages: [],
  allSubjects: [],
  enrolledSubjects: [],
  activeSubject: null,
  activeView: "files",
  currentRelPath: "",
  currentItems: [],
  fileSort: { key: "name", dir: "asc" },
  activePreview: null,
  activeBlobUrls: [],
  imageZoomCleanup: null,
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

function copyTextToClipboard(text, toastMsg = "Copiado al portapapeles") {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => showToast(toastMsg, "success"))
      .catch(() => showToast("No se pudo copiar al portapapeles", "error"));
  }
}

function openPromptModal({
  title = "Acción",
  message = "",
  label = "Nombre",
  placeholder = "",
  defaultValue = "",
  confirmText = "Aceptar",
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

    modal.classList.remove("hidden");
    if (inputMode) {
      setTimeout(() => {
        inputEl.focus();
        inputEl.select();
      }, 20);
    } else {
      setTimeout(() => confirmBtn.focus(), 20);
    }

    const cleanup = (result) => {
      modal.classList.add("hidden");
      confirmBtn.style.background = "";
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      closeBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey);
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
  initNavHistory();
  initMailSyncListener();
  startInitialMailFullSync();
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
    !$("app-prompt-modal").classList.contains("hidden") ||
    !$("preview-modal").classList.contains("hidden") ||
    !$("mail-compose-modal").classList.contains("hidden") ||
    !$("app-updated-modal").classList.contains("hidden") ||
    !$("mail-onboarding-modal").classList.contains("hidden")
  );
}

function handleModalOnBack() {
  if (!$("custom-context-menu").classList.contains("hidden")) {
    hideContextMenu();
    return true;
  }
  if (!$("app-prompt-modal").classList.contains("hidden")) {
    $("btn-prompt-cancel")?.click();
    return true;
  }
  if (!$("preview-modal").classList.contains("hidden")) {
    closePreview();
    return true;
  }
  if (!$("mail-compose-modal").classList.contains("hidden")) {
    closeComposeModal();
    return true;
  }
  if (!$("app-updated-modal").classList.contains("hidden")) {
    $("app-updated-modal").classList.add("hidden");
    return true;
  }
  if (!$("mail-onboarding-modal").classList.contains("hidden")) {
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

async function selectSubject(sub, { recordHistory = true, initialRelPath = "" } = {}) {
  state.activeSubject = sub;
  state.currentRelPath = initialRelPath;
  renderEnrolledSidebar();

  $("files-empty-state").classList.add("hidden");
  $("files-workspace").classList.remove("hidden");
  $("active-subject-name").textContent = sub.name;
  $("active-subject-badge").textContent = `${sub.degree} · ${sub.year_level}º · ${sub.language_name}`;

  if (recordHistory) {
    recordNavHistory();
  }
  await loadDirectory(initialRelPath, { recordHistory: false });
}

async function loadDirectory(relPath, { recordHistory = true } = {}) {
  if (!state.activeSubject) return;
  state.currentRelPath = relPath;
  if (recordHistory) {
    recordNavHistory();
  }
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

    tr.addEventListener("contextmenu", (e) => {
      if (item.is_dir) {
        openCustomContextMenu(
          e,
          [
            {
              label: "Abrir carpeta",
              icon: "folder",
              action: () => loadDirectory(item.rel_path),
            },
            {
              label: "Descargar carpeta...",
              icon: "download",
              action: () => downloadFolder(item.rel_path, item.name),
            },
            { type: "separator" },
            {
              label: "Copiar nombre",
              icon: "copy",
              action: () => copyTextToClipboard(item.name, "Nombre copiado"),
            },
          ],
          item.name
        );
      } else {
        const msFile = isMicrosoftFile(item);
        const menuItems = msFile
          ? [
              {
                label: "Abrir en la aplicación",
                icon: "externalLink",
                action: () => openExternalFile(item),
              },
              { type: "separator" },
              {
                label: "Guardar archivo como...",
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, true),
              },
              {
                label: "Guardar en carpeta de descargas",
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, false),
              },
              { type: "separator" },
              {
                label: "Copiar nombre",
                icon: "copy",
                action: () => copyTextToClipboard(item.name, "Nombre copiado"),
              },
            ]
          : [
              {
                label: "Abrir",
                icon: "eye",
                action: () => openPreview(item),
              },
              {
                label: "Abrir en la aplicación",
                icon: "externalLink",
                action: () => openExternalFile(item),
              },
              { type: "separator" },
              {
                label: "Guardar archivo como...",
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, true),
              },
              {
                label: "Guardar en carpeta de descargas",
                icon: "download",
                action: () => downloadFile(item.rel_path, item.name, false),
              },
              { type: "separator" },
              {
                label: "Copiar nombre",
                icon: "copy",
                action: () => copyTextToClipboard(item.name, "Nombre copiado"),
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
    <h3>Formato .${ext || "desconocido"} sin visor integrado</h3>
    <p>Puedes abrir este archivo directamente con la aplicación predeterminada de tu ordenador o descargarlo.</p>
  </div>`;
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
  img.alt = payload.file_name || "Imagen";
  img.draggable = false;

  const controls = document.createElement("div");
  controls.className = "image-zoom-controls";
  controls.innerHTML = `
    <button type="button" class="zoom-btn" data-zoom="out" title="Alejar (-)">${svgIcon("zoomOut", 15)}</button>
    <button type="button" class="zoom-level-btn" data-zoom="reset" title="Restablecer zoom (0)">100%</button>
    <button type="button" class="zoom-btn" data-zoom="in" title="Acercar (+)">${svgIcon("zoomIn", 15)}</button>
    <button type="button" class="zoom-btn" data-zoom="reset" title="Ajustar a la ventana (0)">${svgIcon("rotateCcw", 14)}</button>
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
    if ($("preview-modal").classList.contains("hidden")) return;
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
        { label: "Acercar (+)", icon: "zoomIn", action: zoomIn },
        { label: "Alejar (-)", icon: "zoomOut", action: zoomOut },
        { label: "Restablecer zoom (100%)", icon: "rotateCcw", action: resetZoom },
        { type: "separator" },
        {
          label: "Abrir en la aplicación",
          icon: "externalLink",
          action: () => {
            if (state.activePreview?.local_path) {
              invoke("open_local_file", { path: state.activePreview.local_path }).catch((err) =>
                showToast(String(err), "error")
              );
            }
          },
        },
        {
          label: "Guardar imagen como...",
          icon: "download",
          action: () => {
            if (state.activePreview) {
              downloadFile(state.activePreview.relPath, state.activePreview.file_name, true);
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
  if (state.imageZoomCleanup) {
    state.imageZoomCleanup();
    state.imageZoomCleanup = null;
  }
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
  $("set-mail-signature-enabled").checked = Boolean(s.mail_signature_enabled);
  $("set-mail-signature").value = s.mail_signature || "";
  $("set-keep-session").checked = s.keep_session;
  $("set-autostart").checked = s.autostart;
  $("set-autostart-minimized").checked = s.autostart_minimized ?? true;
  $("set-tray").checked = s.minimize_to_tray;
  $("set-notifications").checked = s.notifications;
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
    state.mail.selectedUids.clear();
    state.mail.lastSelectedUid = null;
    state.mail.hasMore = false;
    state.mail.totalCount = 0;
    state.mail.fullSyncing = false;
    state.mail.fullSyncDone = false;
    state.mail.renderLimit = state.mail.renderChunkSize;
    resetNavHistory();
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
  $("btn-refresh-dir").addEventListener("click", () =>
    loadDirectory(state.currentRelPath, { recordHistory: false })
  );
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
  attachMouseNavListeners(window);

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
      } else if (!$("preview-modal").classList.contains("hidden")) {
        closePreview();
      } else if (!$("mail-compose-modal").classList.contains("hidden")) {
        closeComposeModal();
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const isEditable = tag === "input" || tag === "textarea" || document.activeElement?.isContentEditable;
      if (!isEditable && $("view-mail").classList.contains("active")) {
        e.preventDefault();
        selectAllVisibleMail();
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
          label: "Copiar",
          icon: "copy",
          disabled: !hasSel,
          action: () => copyTextToClipboard(selectedText, "Texto copiado"),
        },
        {
          label: "Cortar",
          icon: "copy",
          disabled: !hasSel || target.readOnly || target.disabled,
          action: () => {
            if (!hasSel) return;
            copyTextToClipboard(selectedText, "Texto cortado");
            const start = target.selectionStart;
            const end = target.selectionEnd;
            target.value = target.value.slice(0, start) + target.value.slice(end);
            target.setSelectionRange(start, start);
            target.dispatchEvent(new Event("input", { bubbles: true }));
          },
        },
        {
          label: "Pegar",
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
              showToast("No se pudo leer el portapapeles", "error");
            }
          },
        },
        { type: "separator" },
        {
          label: "Seleccionar todo",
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
          label: "Copiar selección",
          icon: "copy",
          action: () => copyTextToClipboard(sel, "Texto copiado"),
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

  $("set-mail-signature-enabled").addEventListener("change", syncMailSignatureControls);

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
          mail_signature_enabled: $("set-mail-signature-enabled").checked,
          mail_signature: $("set-mail-signature").value.trimEnd(),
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

function initMailSyncListener() {
  if (state.mail.syncListenerBound) return;
  if (!window.__TAURI__?.event?.listen) return;
  state.mail.syncListenerBound = true;

  window.__TAURI__.event
    .listen("mail-sync-progress", async (event) => {
      const p = event.payload || {};
      state.mail.fullSyncing = Boolean(p.active);

      if (p.active) {
        const folderLabel = p.folder || "correo";
        const progressDetail =
          p.folder_missing > 0
            ? ` (${p.folder_downloaded}/${p.folder_missing})`
            : p.folders_total > 1
              ? ` (carpeta ${Math.min(p.folders_done + 1, p.folders_total)}/${p.folders_total})`
              : "";
        if (state.mail.initialized) {
          setMailStatus(`Descargando correos de ${folderLabel}${progressDetail}...`);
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
  state.mail.fullSyncing = true;
  invoke("mail_sync_all")
    .then(() => {
      state.mail.fullSyncDone = true;
    })
    .catch(() => {
      // Silent in background if offline or IMAP temporarily unavailable
    })
    .finally(() => {
      state.mail.fullSyncing = false;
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

  // Load all cached folders & messages immediately from SQLite
  await loadMailFolders(false);
  await loadMailMessages(state.mail.activeFolder, false);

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
    el.addEventListener("contextmenu", (e) => {
      const systemFolder = isSystemMailFolder(folder);
      const items = [
        {
          label: "Actualizar carpeta",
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
          label: "Marcar todo como leído",
          icon: "mailOpen",
          action: () => markFolderAllRead(folder.name),
        },
        { type: "separator" },
        {
          label: "Nueva carpeta...",
          icon: "folderPlus",
          action: () => promptCreateMailFolder(),
        },
      ];
      if (!systemFolder) {
        items.push(
          {
            label: "Renombrar carpeta...",
            icon: "edit",
            action: () => promptRenameMailFolder(folder),
          },
          {
            label: "Eliminar carpeta",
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
    setMailStatus("Sincronizando correos con imap.unavarra.es...");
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
    labelEl.textContent = `${totalSelected} seleccionado${totalSelected === 1 ? "" : "s"}`;
    clearBtn.classList.remove("hidden");
  } else {
    labelEl.textContent = "Seleccionar todos";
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

  if (state.mail.fullSyncing) {
    footer.innerHTML = `<span class="mail-load-more-info">Sincronizando todos los correos... (${totalShown} cargados)</span>`;
  } else if (currentlyRendered < totalShown) {
    footer.innerHTML = `<span class="mail-load-more-info">Mostrando ${currentlyRendered} de ${totalShown} correos — sigue bajando para ver el resto</span>`;
  } else if (totalShown > 0) {
    footer.innerHTML = `<span class="mail-load-more-info">Mostrando todos los correos (${totalShown})</span>`;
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
      <input type="checkbox" class="mail-item-check" ${isSelected ? "checked" : ""} title="Seleccionar correo" />
    </div>
    <div class="mail-item-content">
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
    container.innerHTML = `<div class="muted" style="padding: 20px; text-align: center;">No hay correos que mostrar.</div>`;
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
    label: "Nueva carpeta...",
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
        label: "Responder",
        icon: "reply",
        action: async () => {
          await openMailMessage(clickedMsg);
          $("btn-mail-reply").click();
        },
      },
      {
        label: "Responder a todos",
        icon: "replyAll",
        action: async () => {
          await openMailMessage(clickedMsg);
          $("btn-mail-reply-all").click();
        },
      },
      {
        label: "Reenviar",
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
      label: `Marcar como leído${suffix}`,
      icon: "mailOpen",
      action: () => setMailFlagsForUids(uids, true, null),
    });
  }
  if (anyRead) {
    items.push({
      label: `Marcar como no leído${suffix}`,
      icon: "mail",
      action: () => setMailFlagsForUids(uids, false, null),
    });
  }
  if (anyUnflagged) {
    items.push({
      label: `Destacar${suffix}`,
      icon: "star",
      action: () => setMailFlagsForUids(uids, null, true),
    });
  }
  if (anyFlagged) {
    items.push({
      label: `Quitar destacado${suffix}`,
      icon: "starFilled",
      action: () => setMailFlagsForUids(uids, null, false),
    });
  }

  items.push(
    { type: "separator" },
    {
      label: `Mover a carpeta${suffix}`,
      icon: "folderMove",
      submenu: moveSubmenu,
    },
    {
      label: "Crear carpeta...",
      icon: "folderPlus",
      action: () => promptCreateMailFolder(),
    },
    { type: "separator" },
    {
      label: "Seleccionar todos",
      icon: "checkSquare",
      action: () => selectAllVisibleMail(),
    },
    {
      label: inTrash ? `Eliminar definitivamente${suffix}` : `Eliminar${suffix}`,
      icon: "trash",
      danger: true,
      action: () => deleteMailUids(uids, inTrash),
    }
  );

  const header = count > 1 ? `${count} correos seleccionados` : clickedMsg.subject || "(Sin asunto)";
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
      title: "Eliminar definitivamente",
      message:
        uids.length === 1
          ? "¿Seguro que quieres eliminar este correo permanentemente? Esta acción no se puede deshacer."
          : `¿Seguro que quieres eliminar estos ${uids.length} correos permanentemente? Esta acción no se puede deshacer.`,
      confirmText: "Eliminar",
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
      uids.length === 1 ? "Correo eliminado" : `${uids.length} correos eliminados`,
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
        ? `Correo movido a ${targetLabel}`
        : `${uids.length} correos movidos a ${targetLabel}`,
      "success"
    );
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function promptCreateMailFolder() {
  const name = await openPromptModal({
    title: "Nueva carpeta de correo",
    label: "Nombre de la carpeta",
    placeholder: "Ej: Universidad, Proyectos...",
    confirmText: "Crear carpeta",
    inputMode: true,
  });
  if (!name) return null;

  try {
    setMailStatus(`Creando carpeta '${name}'...`);
    const folders = await invoke("mail_create_folder", { folderName: name });
    state.mail.folders = folders;
    renderMailFolders();
    setMailStatus("");
    showToast(`Carpeta '${name}' creada`, "success");
    return name;
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
    return null;
  }
}

async function promptRenameMailFolder(folder) {
  const newName = await openPromptModal({
    title: "Renombrar carpeta",
    label: "Nuevo nombre",
    defaultValue: folder.name,
    confirmText: "Renombrar",
    inputMode: true,
  });
  if (!newName || newName === folder.name) return;

  try {
    setMailStatus(`Renombrando carpeta '${folder.name}'...`);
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
    showToast(`Carpeta renombrada a '${newName}'`, "success");
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
  }
}

async function promptDeleteMailFolder(folder) {
  const ok = await openPromptModal({
    title: "Eliminar carpeta",
    message: `¿Seguro que quieres eliminar la carpeta '${folder.name}' y su contenido del servidor? Esta acción no se puede deshacer.`,
    confirmText: "Eliminar carpeta",
    danger: true,
    inputMode: false,
  });
  if (!ok) return;

  try {
    setMailStatus(`Eliminando carpeta '${folder.name}'...`);
    const folders = await invoke("mail_delete_folder", { folderName: folder.name });
    state.mail.folders = folders;
    renderMailFolders();
    setMailStatus("");
    if (state.mail.activeFolder === folder.name) {
      await selectMailFolder("INBOX");
    }
    showToast(`Carpeta '${folder.name}' eliminada`, "success");
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
  }
}

async function markFolderAllRead(folderName) {
  try {
    setMailStatus("Marcando correos como leídos...");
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
    showToast("Todos los correos marcados como leídos", "success");
  } catch (err) {
    setMailStatus("");
    showToast(String(err), "error");
  }
}

async function openMailMessage(summary, { recordHistory = true } = {}) {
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
                label: "Abrir enlace en el navegador",
                icon: "externalLink",
                action: () =>
                  invoke("open_external_url", { url: href }).catch((err) =>
                    showToast(String(err), "error")
                  ),
              },
              {
                label: "Copiar enlace",
                icon: "copy",
                action: () => copyTextToClipboard(href, "Enlace copiado"),
              }
            );
          }
        }
        if (sel.trim()) {
          if (items.length) items.push({ type: "separator" });
          items.push({
            label: "Copiar selección",
            icon: "copy",
            action: () => copyTextToClipboard(sel, "Texto copiado"),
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
  $("mail-compose-modal").classList.remove("hidden");
  if (!to) {
    $("compose-to").focus();
  } else {
    bodyEl.focus();
    bodyEl.setSelectionRange(0, 0);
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
        label: "Nueva carpeta...",
        icon: "folderPlus",
        action: () => promptCreateMailFolder(),
      },
      {
        label: "Sincronizar carpetas",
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
