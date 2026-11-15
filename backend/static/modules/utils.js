/* ES module: shared utilities, constants, and helpers. */

import { state } from "./state.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
// Цвета бейджей по типу трафика.
export const KIND_BADGE = {
  ws: "bg-sky-500/15 text-sky-300 border-sky-500/40",
  http: "bg-orange-500/15 text-orange-300 border-orange-500/40",
};
export const KIND_LABEL = { ws: "WS", http: "HTTP" };
// Пометка демо-объектов (TASK-009): демо-цель создаётся с префиксом [DEMO]
// в имени, чтобы её не приняли за боевую.
export const DEMO_PREFIX = "[DEMO]";
export const DEMO_BADGE = "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/40";
export function isDemoTarget(socket) {
  return String(socket || "").startsWith(DEMO_PREFIX);
}
// Палитра для целей (по имени) — циклически.
export const NAME_PALETTE = [
  "bg-sky-500/15 text-sky-300 border-sky-500/40",
  "bg-violet-500/15 text-violet-300 border-violet-500/40",
  "bg-amber-500/15 text-amber-300 border-amber-500/40",
  "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  "bg-pink-500/15 text-pink-300 border-pink-500/40",
  "bg-teal-500/15 text-teal-300 border-teal-500/40",
];

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
export const $ = (sel) => document.querySelector(sel);
export const el = (tag, cls, html) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html !== undefined) n.innerHTML = html;
  return n;
};
export const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// CSS.escape fallback для селекторов с пробелами (напр. "List WS")
export function cssEsc(s) {
  return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

// Кнопка-глиф (↑ ↓ ✎ ✕ + ✓) для строк таблиц и панелей.
// Единственная на весь проект: перенесена из scenarios.js, чтобы все модули фичи
// использовали одни и те же классы (UX §15.4 п.1, P6; арх. §8.1, И-9 п.5).
// Label передаётся ЯВНЫМ параметром и t() здесь НЕ вызывается: utils.js не
// импортирует i18n.js и работает с имплицитным глобальным `t` (долг Д-8).
export function iconBtn(text, title, { disabled = false, cls = "text-slate-400 hover:text-slate-200", ariaLabel = null } = {}) {
  const b = el("button", `w-7 text-center px-1 ${cls} disabled:opacity-40 disabled:cursor-not-allowed`, text);
  b.type = "button";
  b.title = title;
  // `title` не является надёжным доступным именем (UX §12.2.1) → дублируем
  // его в aria-label; опция ariaLabel позволяет задать отдельный текст.
  b.setAttribute("aria-label", ariaLabel || title);
  b.disabled = disabled;
  return b;
}

// ---------------------------------------------------------------------------
// Badge / label helpers
// ---------------------------------------------------------------------------
// Цвет бейджа для имени цели (стабильно по индексу в списке).
export function nameBadge(name) {
  const idx = state.targets.findIndex((t) => t.socket === name);
  if (idx >= 0) return NAME_PALETTE[idx % NAME_PALETTE.length];
  return "bg-slate-500/15 text-slate-300 border-slate-500/40";
}

export function targetKind(name) {
  const t = state.targetsByName[name];
  return (t && t.kind) || "ws";
}

// Направления: для WS цели — «от клиента / от сервера», для HTTP — «запрос / ответ».
export function dirLabel(dir, kind) {
  if (kind === "ws") {
    return { request: t("dir.wsRequest"), response: t("dir.wsResponse") }[dir] || dir;
  }
  return { request: t("dir.request"), response: t("dir.response") }[dir] || dir;
}

export function dirOptions(kind) {
  if (kind === "ws") {
    return `<option value="request">${esc(t("dir.wsRequest"))}</option>
      <option value="response">${esc(t("dir.wsResponse"))}</option>`;
  }
  return `<option value="request">${esc(t("dir.request"))}</option>
      <option value="response">${esc(t("dir.response"))}</option>`;
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------
export function toast(msg, kind = "ok") {
  const colors = {
    ok: "border-emerald-500/50 text-emerald-300",
    err: "border-red-500/50 text-red-300",
    info: "border-sky-500/50 text-sky-300",
    // warn — янтарный: предупреждение о поведении системы, не ошибка
    // (уведомления о пересечениях целей, требования §5.1/A6).
    warn: "border-amber-500/50 text-amber-300",
  };
  const tEl = el("div", `bg-panel border ${colors[kind]} rounded-md px-4 py-2 text-sm shadow-lg fade-in`, esc(msg));
  $("#toasts").appendChild(tEl);
  setTimeout(() => tEl.remove(), 3000);
}

// Кастомный confirm-диалог (вместо нативного browser confirm).
export function confirmDialog(message) {
  return new Promise((resolve) => {
    // Запоминаем, кто вызвал диалог, чтобы вернуть ему фокус после закрытия
    // (AC-87, NFR-4, И-9 п.6; минимальный diff — арх. §8.8). Без этого фокус
    // проваливается в <body>. Сигнатура и порядок вызовов не меняются.
    const previouslyFocused = document.activeElement;
    const overlay = $("#confirmOverlay");
    const msgEl = $("#confirmMsg");
    const okBtn = $("#confirmOk");
    const cancelBtn = $("#confirmCancel");
    msgEl.textContent = message;
    overlay.classList.add("show");
    const cleanup = (result) => {
      overlay.classList.remove("show");
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      overlay.onclick = null;
      // Фокус возвращается только если вызвавший элемент всё ещё в DOM;
      // если он удалён (isConnected === false) — фокус не трогаем.
      if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus();
      resolve(result);
    };
    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
  });
}

export function prettyJSON(str) {
  try {
    return JSON.stringify(JSON.parse(str), null, 2);
  } catch {
    return str ?? "";
  }
}

// Подсветка синтаксиса JSON: токенизация с сохранением пробелов.
export function highlightJSON(text) {
  if (!text) return "";
  const escHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b(true|false)\b|\b(null)\b/g;
  let result = "", last = 0, m;
  while ((m = re.exec(text)) !== null) {
    result += escHtml(text.slice(last, m.index));
    if (m[1] !== undefined) {
      if (m[2] !== undefined) {
        result += `<span class="tok-key">${escHtml(m[1])}</span>${escHtml(m[2])}`;
      } else {
        result += `<span class="tok-str">${escHtml(m[1])}</span>`;
      }
    } else if (m[3] !== undefined) {
      result += `<span class="tok-num">${escHtml(m[3])}</span>`;
    } else if (m[4] !== undefined) {
      result += `<span class="tok-bool">${escHtml(m[4])}</span>`;
    } else if (m[5] !== undefined) {
      result += `<span class="tok-null">${escHtml(m[5])}</span>`;
    }
    last = re.lastIndex;
  }
  result += escHtml(text.slice(last));
  return result;
}

// Авторастягивание textarea по содержимому.
export function autoResize(ta) {
  // Элемент вне DOM или скрыт (display:none) → scrollHeight = 0: высоту не
  // трогаем, иначе редактор «схлопывается» до min-height до первого ввода.
  if (!ta.isConnected || ta.getClientRects().length === 0) return;
  // Схлопывание в auto заставляет браузер проскроллить textarea к каретке —
  // сохраняем скролл textarea и окна, чтобы каретка не «прилипала» к низу.
  const taTop = ta.scrollTop;
  const taLeft = ta.scrollLeft;
  const winX = window.scrollX;
  const winY = window.scrollY;
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
  ta.scrollTop = taTop;
  ta.scrollLeft = taLeft;
  window.scrollTo(winX, winY);
}

// Skeleton-заглушки для загрузки (X-5)
export function skeletonRows(n = 3) {
  let html = "";
  for (let i = 0; i < n; i++) html += `<div class="skeleton h-10 w-full mb-2"></div>`;
  return html;
}

// ---------------------------------------------------------------------------
// Path / flatten helpers (shared between templates & rules)
// ---------------------------------------------------------------------------
// Разбор пути "items[0].value" → ["items", 0, "value"] (как в аддоне).
export function parsePath(path) {
  const tokens = [];
  const re = /([^.\[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(path))) {
    tokens.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  }
  return tokens;
}

export function setByPath(obj, path, value) {
  const tokens = parsePath(path);
  let cur = obj;
  for (let i = 0; i < tokens.length - 1; i++) cur = cur[tokens[i]];
  cur[tokens[tokens.length - 1]] = value;
}

// Плоская карта {path: скаляр}. Формат путей совпадает с backend _flatten.
export function flatten(obj, prefix = "", out = {}) {
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => {
      const p = `${prefix}[${i}]`;
      if (v && typeof v === "object") flatten(v, p, out);
      else out[p] = v;
    });
  } else if (obj && typeof obj === "object") {
    for (const k of Object.keys(obj)) {
      const p = prefix ? `${prefix}.${k}` : k;
      const v = obj[k];
      if (v && typeof v === "object") flatten(v, p, out);
      else out[p] = v;
    }
  } else if (prefix) {
    out[prefix] = obj;
  }
  return out;
}

export function inferType(v) {
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") return "number";
  return "string";
}

// ---------------------------------------------------------------------------
// Field editor (shared between templates & scenario rules)
// ---------------------------------------------------------------------------
export const editor = {
  raw: null,        // исходный распарсенный объект
  current: null,    // редактируемая глубокая копия
  rawFlat: null,    // кэш плоской карты исходника
  editingId: null,  // id, если редактируем сохранённое сообщение
};

export const ruleEditor = { msg: null, raw: null, current: null, rawFlat: null };

// Общий редактор полей: работает над любым объектом-редактором
// { current, rawFlat } — используется во вкладке «Шаблоны» и в редакторе сценария.
export function countChanged(ed) {
  const rawFlat = ed.rawFlat || {};
  const curFlat = flatten(ed.current);
  let n = 0;
  for (const p of Object.keys(curFlat)) {
    if (String(rawFlat[p]) !== String(curFlat[p])) n++;
  }
  return n;
}

export function setCountLabel(ed, countEl) {
  if (!countEl) return;
  const n = countChanged(ed);
  countEl.textContent = n ? t("fields.changedCount", { n }) : t("fields.noChanges");
}

// --- Дерево JSON: сворачиваемое, с подсветкой типов и inline-редактированием ---
function _treeTypeClass(v) {
  if (v === null || v === undefined) return "text-slate-500";
  if (typeof v === "boolean") return "text-violet-300";
  if (typeof v === "number") return "text-sky-300";
  return "text-amber-300";
}

export function applyFieldEdit(ed, path, type, rawStr, input, countEl, diffHint, keySpan) {
  let value;
  if (type === "boolean") value = rawStr === "true";
  else if (type === "number") {
    const n = Number(rawStr);
    value = rawStr.trim() !== "" && !Number.isNaN(n) ? n : rawStr;
  } else value = rawStr;
  setByPath(ed.current, path, value);
  const changed = String((ed.rawFlat || {})[path]) !== String(value);
  if (input.tagName === "SELECT") {
    input.classList.toggle("border-emerald-500", changed);
    input.classList.toggle("text-emerald-300", changed);
    input.classList.toggle("border-edge", !changed);
  } else {
    input.classList.toggle("border-emerald-500", changed);
    input.classList.toggle("text-emerald-300", changed);
    input.classList.toggle("border-transparent", !changed);
  }
  if (diffHint) diffHint.textContent = changed ? `← ${String((ed.rawFlat || {})[path])}` : "";
  if (keySpan) {
    keySpan.classList.toggle("text-emerald-300", changed);
    keySpan.classList.toggle("text-slate-400", !changed);
  }
  setCountLabel(ed, countEl);
}

export function renderFieldsInto(ed, container, countEl) {
  container.innerHTML = "";
  if (!ed.current) return;
  const rawFlat = ed.rawFlat || {};
  const curFlat = flatten(ed.current);
  if (!Object.keys(curFlat).length) {
    container.appendChild(el("div", "text-slate-500 text-sm", t("fields.none")));
    return;
  }

  // Тулбар: поиск по пути + развернуть/свернуть всё
  const toolbar = el("div", "flex items-center gap-2 mb-2 flex-wrap");
  const search = el("input", "bg-panel2 border border-edge rounded px-2 py-1 text-xs w-44 text-slate-200");
  search.placeholder = t("tree.searchPh");
  const expandAll = el("button", "text-xs text-slate-400 hover:text-slate-200 px-2 py-1 border border-edge rounded", t("tree.expandAll"));
  const collapseAll = el("button", "text-xs text-slate-400 hover:text-slate-200 px-2 py-1 border border-edge rounded", t("tree.collapseAll"));
  toolbar.append(search, expandAll, collapseAll);
  container.appendChild(toolbar);

  const treeWrap = el("div", "text-xs font-mono tree-wrap");
  container.appendChild(treeWrap);
  let collapsibles = [];

  function buildNode(value, path, keyLabel, parent) {
    const q = search.value.trim().toLowerCase();
    const isObj = value && typeof value === "object";

    if (isObj) {
      const isArray = Array.isArray(value);
      const childWrap = el("div", "pl-4 border-l border-edge/40");
      let anyShown = false;
      if (isArray) {
        value.forEach((v, i) => { if (buildNode(v, `${path}[${i}]`, `[${i}]`, childWrap)) anyShown = true; });
      } else {
        for (const k of Object.keys(value)) {
          const childPath = path ? `${path}.${k}` : k;
          if (buildNode(value[k], childPath, k, childWrap)) anyShown = true;
        }
      }
      const selfMatch = !q || keyLabel.toLowerCase().includes(q) || path.toLowerCase().includes(q);
      if (!selfMatch && !anyShown) return false;

      const count = isArray ? value.length : Object.keys(value).length;
      const row = el("div", "flex items-center gap-1 leading-5");
      const toggle = el("span", "cursor-pointer select-none text-slate-500 w-3 text-center inline-block hover:text-slate-300", "▼");
      const labelEl = el("span", "text-slate-300", esc(keyLabel));
      const summary = el("span", "text-slate-600", isArray ? `[${count}]` : `{${count}}`);
      row.append(toggle, labelEl, summary);
      toggle.addEventListener("click", () => {
        const hidden = childWrap.classList.toggle("hidden");
        toggle.textContent = hidden ? "▸" : "▼";
      });
      collapsibles.push({ toggle, childWrap });
      parent.appendChild(row);
      parent.appendChild(childWrap);
      return true;
    } else {
      // лист
      const selfMatch = !q || path.toLowerCase().includes(q) || keyLabel.toLowerCase().includes(q);
      if (!selfMatch) return false;
      const orig = rawFlat[path];
      const changed = String(orig) !== String(value);
      const type = inferType(value);
      const row = el("div", "flex items-center gap-1.5 leading-5 pl-4 leaf-row rounded px-1 -mx-1 hover:bg-panel2/40");
      const keySpan = el("span", `select-none ${changed ? "text-emerald-300" : "text-slate-400"}`, esc(keyLabel));
      keySpan.title = path;
      let input;
      if (type === "boolean") {
        input = el("select", `bg-panel2 border rounded px-1 py-0.5 text-xs w-24 ${changed ? "border-emerald-500 text-emerald-300" : "border-edge"}`);
        input.innerHTML = `<option value="true">true</option><option value="false">false</option>`;
        input.value = value ? "true" : "false";
      } else {
        input = el("input", `bg-transparent border-b w-32 outline-none focus:border-sky-500 ${changed ? "border-emerald-500 text-emerald-300" : `border-transparent ${_treeTypeClass(value)}`}`);
        input.value = value === null ? "null" : String(value);
      }
      const diffHint = el("span", "text-slate-600 text-[10px] whitespace-nowrap", changed ? `← ${String(orig)}` : "");
      const handler = () => applyFieldEdit(ed, path, type, input.value, input, countEl, diffHint, keySpan);
      input.addEventListener("input", handler);
      input.addEventListener("change", handler);
      row.append(keySpan, input, diffHint);
      parent.appendChild(row);
      return true;
    }
  }

  function renderTree() {
    treeWrap.innerHTML = "";
    collapsibles = [];
    if (ed.current && typeof ed.current === "object") {
      if (Array.isArray(ed.current)) {
        ed.current.forEach((v, i) => buildNode(v, `[${i}]`, `[${i}]`, treeWrap));
      } else {
        for (const k of Object.keys(ed.current)) buildNode(ed.current[k], k, k, treeWrap);
      }
    } else {
      buildNode(ed.current, "", "value", treeWrap);
    }
  }
  renderTree();
  search.addEventListener("input", renderTree);
  expandAll.addEventListener("click", () => collapsibles.forEach(({ toggle, childWrap }) => { toggle.textContent = "▼"; childWrap.classList.remove("hidden"); }));
  collapseAll.addEventListener("click", () => collapsibles.forEach(({ toggle, childWrap }) => { toggle.textContent = "▸"; childWrap.classList.add("hidden"); }));
  setCountLabel(ed, countEl);
}

// ---------------------------------------------------------------------------
// Template editor highlight helpers
// ---------------------------------------------------------------------------
export function syncTplHighlight(ta, pre) {
  pre.innerHTML = highlightJSON(ta.value) + "\n";
  autoResize(ta);
}

export function setTplEditorValue(ta, val) {
  ta.value = val;
  const pre = ta.closest(".json-editor-wrap").querySelector("pre");
  syncTplHighlight(ta, pre);
}
