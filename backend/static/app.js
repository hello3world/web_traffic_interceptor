/* WebSocket Interceptor — клиентская логика (vanilla JS). */

// Цвета бейджей по типу трафика.
const KIND_BADGE = {
  ws: "bg-sky-500/15 text-sky-300 border-sky-500/40",
  http: "bg-orange-500/15 text-orange-300 border-orange-500/40",
};
const KIND_LABEL = { ws: "WS", http: "HTTP" };
// Палитра для целей (по имени) — циклически.
const NAME_PALETTE = [
  "bg-sky-500/15 text-sky-300 border-sky-500/40",
  "bg-violet-500/15 text-violet-300 border-violet-500/40",
  "bg-amber-500/15 text-amber-300 border-amber-500/40",
  "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  "bg-pink-500/15 text-pink-300 border-pink-500/40",
  "bg-teal-500/15 text-teal-300 border-teal-500/40",
];

const state = {
  logs: [],          // все полученные записи (ограничиваем лимитом)
  maxLogs: 500,
  paused: false,
  wsConnected: null, // состояние live-канала (для перерисовки при смене языка)
  filters: { socket: "", changedOnly: false, search: "", kind: "" },
  ruleSocket: "",    // выбранная цель во вкладке «Правила»
  rulesData: [],
  settingsMap: {},
  messagesData: [],
  targets: [],       // список целей (объекты settings)
  targetsByName: {}, // имя -> объект цели
  genAllFields: false, // режим генерации правил: false — только изменённые поля
};

// Цвет бейджа для имени цели (стабильно по индексу в списке).
function nameBadge(name) {
  const idx = state.targets.findIndex((t) => t.socket === name);
  if (idx >= 0) return NAME_PALETTE[idx % NAME_PALETTE.length];
  return "bg-slate-500/15 text-slate-300 border-slate-500/40";
}
function targetKind(name) {
  const t = state.targetsByName[name];
  return (t && t.kind) || "ws";
}

// Направления: для WS цели — «от клиента / от сервера», для HTTP — «запрос / ответ».
function dirLabel(dir, kind) {
  if (kind === "ws") {
    return { both: t("dir.wsBoth"), request: t("dir.wsRequest"), response: t("dir.wsResponse") }[dir] || dir;
  }
  return { both: t("dir.both"), request: t("dir.request"), response: t("dir.response") }[dir] || dir;
}
function dirOptions(kind) {
  if (kind === "ws") {
    return `<option value="both">${esc(t("dir.wsBoth"))}</option>
      <option value="request">${esc(t("dir.wsRequest"))}</option>
      <option value="response">${esc(t("dir.wsResponse"))}</option>`;
  }
  return `<option value="both">${esc(t("dir.both"))}</option>
      <option value="request">${esc(t("dir.request"))}</option>
      <option value="response">${esc(t("dir.response"))}</option>`;
}

// ---------------------------------------------------------------------------
// Утилиты
// ---------------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, html) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html !== undefined) n.innerHTML = html;
  return n;
};
const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function toast(msg, kind = "ok") {
  const colors = {
    ok: "border-emerald-500/50 text-emerald-300",
    err: "border-red-500/50 text-red-300",
    info: "border-sky-500/50 text-sky-300",
  };
  const t = el("div", `bg-panel border ${colors[kind]} rounded-md px-4 py-2 text-sm shadow-lg fade-in`, esc(msg));
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 3000);
}

// Кастомный confirm-диалог (вместо нативного browser confirm).
function confirmDialog(message) {
  return new Promise((resolve) => {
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
      resolve(result);
    };
    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
  });
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || res.statusText);
  }
  return res.status === 204 ? null : res.json();
}

function prettyJSON(str) {
  try {
    return JSON.stringify(JSON.parse(str), null, 2);
  } catch {
    return str ?? "";
  }
}

// Подсветка синтаксиса JSON: токенизация с сохранением пробелов.
function highlightJSON(text) {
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
function autoResize(ta) {
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
}

// Skeleton-заглушки для загрузки (X-5)
function skeletonRows(n = 3) {
  let html = "";
  for (let i = 0; i < n; i++) html += `<div class="skeleton h-10 w-full mb-2"></div>`;
  return html;
}

// ---------------------------------------------------------------------------
// Вкладки
// ---------------------------------------------------------------------------
function setTab(name) {
  // Совместимость со старыми значениями localStorage
  if (name === "logs") name = "traffic";
  if (name === "messages") name = "templates";
  localStorage.setItem("wti_tab", name);
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === name;
    b.classList.toggle("bg-panel2", active);
    b.classList.toggle("text-white", active);
    b.classList.toggle("text-slate-400", !active);
  });
  $("#tab-traffic").classList.toggle("hidden", name !== "traffic");
  $("#tab-targets").classList.toggle("hidden", name !== "targets");
  $("#tab-rules").classList.toggle("hidden", name !== "rules");
  $("#tab-templates").classList.toggle("hidden", name !== "templates");
  if (name === "traffic") renderTrafficRail();
  if (name === "targets") loadTargetsView();
  if (name === "rules") loadRules();
  if (name === "templates") loadMessages();
}

// ---------------------------------------------------------------------------
// ЛОГИ
// ---------------------------------------------------------------------------
function logMatchesFilters(log) {
  const f = state.filters;
  if (f.socket && log.socket !== f.socket) return false;
  if (f.kind && (log.kind || "ws") !== f.kind) return false;
  if (f.changedOnly && !log.changed) return false;
  if (f.search) {
    const hay = ((log.before_json || "") + (log.after_json || "") + log.socket + (log.url || "")).toLowerCase();
    if (!hay.includes(f.search.toLowerCase())) return false;
  }
  return true;
}

function renderLogs() {
  const list = $("#logList");
  list.innerHTML = "";
  const visible = state.logs.filter(logMatchesFilters);
  $("#logEmpty").classList.toggle("hidden", visible.length > 0);
  for (const log of visible) list.appendChild(logCard(log));
  if (!state.paused) window.scrollTo({ top: 0, behavior: "smooth" });
}

function appendLog(log) {
  state.logs.unshift(log);
  if (state.logs.length > state.maxLogs) state.logs.pop();
  scheduleRailUpdate();
  if (state.paused) return;
  if (!logMatchesFilters(log)) return;
  $("#logEmpty").classList.add("hidden");
  const list = $("#logList");
  list.insertBefore(logCard(log), list.firstChild);
}

function logCard(log) {
  if (log.event === "connect" || log.event === "disconnect") return connCard(log);
  const kind = log.kind || "ws";
  const badge = nameBadge(log.socket);
  const kindCls = KIND_BADGE[kind] || KIND_BADGE.ws;
  const time = (log.ts || "").replace("T", " ").split(".")[0];
  const card = el("div", "bg-panel border border-edge rounded-lg overflow-hidden fade-in");

  // Метка направления для HTTP (request/response).
  const evtLabel = kind === "http"
    ? (log.event === "request" ? t("log.reqSuffix") : log.event === "response" ? t("log.respSuffix") : "")
    : "";

  const head = el("div", "flex items-center gap-2 px-3 py-2 cursor-pointer select-none hover:bg-panel2");
  head.innerHTML = `
    <span class="text-xs text-slate-500 tabular-nums">${esc(time)}</span>
    <span class="px-1.5 py-0.5 rounded border text-xs font-medium ${kindCls}">${esc(KIND_LABEL[kind] || kind)}${esc(evtLabel)}</span>
    <span class="px-2 py-0.5 rounded border text-xs font-medium ${badge}">${esc(log.socket)}</span>
    ${log.changed
      ? `<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-xs">${esc(t("log.changed"))}</span>`
      : `<span class="px-2 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs">${esc(t("log.unchanged"))}</span>`}
    <span class="ml-auto text-xs text-slate-500 truncate max-w-[40%]">${esc(log.url || "")}</span>
    <span class="text-slate-500 text-xs">▾</span>`;

  const body = el("div", "hidden border-t border-edge");
  if (log.changed && log.after_json) {
    body.appendChild(diffBlock(t("log.before"), log.before_json, "text-red-300"));
    body.appendChild(diffBlock(t("log.after"), log.after_json, "text-emerald-300"));
  } else {
    body.appendChild(diffBlock(t("log.message"), log.before_json || log.after_json, "text-slate-300"));
  }

  // «Подмена из сообщения»: создание шаблона из перехваченного кадра одним кликом (S2-1)
  const hasJson = !!(log.before_json || log.after_json);
  const isOverridable = kind === "ws" || log.event === "response";
  if (hasJson && isOverridable) {
    const btnBar = el("div", "px-3 py-2 border-t border-edge");
    const btn = el("button", "text-xs px-2 py-1 rounded bg-fuchsia-600/20 border border-fuchsia-500/50 text-fuchsia-300 hover:bg-fuchsia-600/30");
    btn.textContent = t("log.overrideFromMsg");
    btn.addEventListener("click", (e) => { e.stopPropagation(); overrideFromLog(log); });
    btnBar.appendChild(btn);
    body.appendChild(btnBar);
  }

  head.addEventListener("click", () => body.classList.toggle("hidden"));
  card.appendChild(head);
  card.appendChild(body);
  return card;
}

// Карточка события соединения (открытие/закрытие WS) — компактная строка.
function connCard(log) {
  const isOpen = log.event === "connect";
  const known = !!state.targetsByName[log.socket];
  const badge = nameBadge(log.socket);
  const time = (log.ts || "").replace("T", " ").split(".")[0];
  const card = el("div", "bg-panel/50 border border-dashed border-edge rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 fade-in");
  card.innerHTML = `
    <span class="text-xs text-slate-500 tabular-nums">${esc(time)}</span>
    <span>${isOpen ? "\uD83D\uDD0C" : "\u26D4"}</span>
    <span class="px-2 py-0.5 rounded border text-xs font-medium ${badge}">${esc(log.socket)}</span>
    <span class="text-xs ${isOpen ? "text-emerald-300" : "text-slate-400"}">${esc(isOpen ? t("conn.open") : t("conn.close"))}</span>
    ${known ? "" : `<span class="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs">${esc(t("conn.noRules"))}</span>`}
    <span class="ml-auto text-xs text-slate-400 font-mono truncate max-w-[50%]">${esc(log.url || "")}</span>`;
  // «↗ Создать цель» для нераспознанных соединений (S1-1)
  if (!known && log.url) {
    const btn = el("button", "text-xs px-2 py-0.5 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30");
    btn.textContent = t("conn.createTarget");
    btn.addEventListener("click", () => createTargetFromConn(log));
    card.appendChild(btn);
  }
  return card;
}

// Создать шаблон из перехваченного сообщения → открыть редактор (S2-1).
async function overrideFromLog(log) {
  const kind = log.kind || "ws";
  const jsonStr = log.before_json || log.after_json;
  if (!jsonStr) return;
  const name = `${log.socket} · ${(log.ts || "").replace("T", " ").split(".")[0]}`;
  const direction = kind === "http" ? "response" : "both";
  const msgKind = kind === "http" ? "http" : "websocket";
  try {
    const saved = await api("/api/messages", {
      method: "POST",
      body: JSON.stringify({
        name, socket: log.socket, raw_json: jsonStr, edited_json: jsonStr,
        kind: msgKind, direction,
      }),
    });
    toast(t("log.overrideCreated"));
    setTab("templates");
    loadMessageIntoEditor(saved);
  } catch (e) {
    toast(e.message, "err");
  }
}

// Создать цель из URL соединения (S1-1).
function createTargetFromConn(log) {
  const url = log.url || "";
  let urlMatch = url;
  let kind = "ws";
  try {
    const u = new URL(url);
    urlMatch = (u.pathname || "/") + (u.search || "");
    kind = u.protocol === "wss:" || u.protocol === "ws:" ? "ws" : "http";
  } catch { /* fallback to raw URL */ }
  setTab("targets");
  $("#newTargetForm").classList.remove("hidden");
  $("#ntUrl").value = urlMatch;
  $("#ntKind").value = kind;
  $("#ntMethodWrap").classList.toggle("hidden", kind !== "http");
  $("#ntMethodWrap").classList.toggle("flex", kind === "http");
  try {
    const u = new URL(url);
    $("#ntName").value = u.hostname || "";
  } catch {
    $("#ntName").value = log.socket || "";
  }
}

function diffBlock(title, json, cls) {
  const wrap = el("div", "px-3 py-2");
  wrap.appendChild(el("div", "text-xs text-slate-500 mb-1", esc(title)));
  const pre = el("pre", `text-xs ${cls} whitespace-pre-wrap break-all font-mono`);
  pre.textContent = prettyJSON(json);
  wrap.appendChild(pre);
  return wrap;
}

async function loadInitialLogs() {
  try {
    const logs = await api("/api/logs?limit=200");
    state.logs = logs;
    renderLogs();
    renderTrafficRail();
  } catch (e) {
    console.error(e);
  }
}

// ---------------------------------------------------------------------------
// WebSocket live-стрим
// ---------------------------------------------------------------------------
function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws/logs`);

  ws.onopen = () => setWsStatus(true);
  ws.onclose = () => {
    setWsStatus(false);
    setTimeout(connectWS, 2000); // авто-реконнект
  };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "log") appendLog(msg.data);
    } catch (e) {
      console.error(e);
    }
  };
}

function setWsStatus(connected) {
  state.wsConnected = connected;
  $("#wsDot").className = `w-2.5 h-2.5 rounded-full ${connected ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`;
  $("#wsStatus").textContent = connected ? t("status.live") : t("status.reconnecting");
  $("#wsStatus").className = connected ? "text-emerald-400" : "text-red-400";
}

// ---------------------------------------------------------------------------
// ТРАФИК: левая панель со статусами целей (client-side derived from state.logs)
// ---------------------------------------------------------------------------
function relativeTime(ts) {
  if (!ts) return "";
  const now = Date.now();
  const then = new Date(ts.replace(" ", "T") + "Z").getTime();
  const diff = Math.max(0, Math.floor((now - then) / 1000));
  if (diff < 5) return t("traffic.now");
  if (diff < 60) return t("traffic.secsAgo", { n: diff });
  if (diff < 3600) return t("traffic.minsAgo", { n: Math.floor(diff / 60) });
  return t("traffic.hoursAgo", { n: Math.floor(diff / 3600) });
}

function targetStatus(socket) {
  let msgCount = 0;
  let lastTs = null;
  let connected = false;
  for (const log of state.logs) {
    if (log.socket !== socket) continue;
    if (log.event === "connect") connected = true;
    else if (log.event === "disconnect") connected = false;
    else {
      msgCount++;
      if (!lastTs || log.ts > lastTs) lastTs = log.ts;
    }
  }
  return { connected, msgCount, lastTs };
}

let _railThrottle = null;
function scheduleRailUpdate() {
  if (_railThrottle) return;
  _railThrottle = setTimeout(() => {
    _railThrottle = null;
    const active = localStorage.getItem("wti_tab");
    if (active === "traffic") renderTrafficRail();
  }, 1000);
}

function renderTrafficRail() {
  const rail = $("#trafficRail");
  if (!rail) return;
  if (!state.targets.length) {
    rail.innerHTML = `<div class="text-xs text-slate-500 py-2">${esc(t("traffic.noTargets"))}</div>`;
    return;
  }
  rail.innerHTML = "";
  const allBtn = el("button", "w-full text-left px-2 py-1.5 rounded text-xs text-slate-400 hover:bg-panel2 hover:text-slate-200");
  allBtn.textContent = t("traffic.allTargetsRail");
  allBtn.addEventListener("click", () => {
    state.filters.socket = "";
    const flt = $("#fltSocket");
    if (flt) flt.value = "";
    renderLogs();
    renderTrafficRail();
  });
  rail.appendChild(allBtn);
  for (const tgt of state.targets) {
    const st = targetStatus(tgt.socket);
    const kindCls = KIND_BADGE[tgt.kind || "ws"] || KIND_BADGE.ws;
    const isActive = state.filters.socket === tgt.socket;
    const item = el("button", `w-full text-left px-2 py-1.5 rounded text-xs flex items-center gap-2 hover:bg-panel2 ${isActive ? "bg-panel2" : ""}`);
    item.innerHTML = `
      <span class="w-2 h-2 rounded-full ${st.connected ? "bg-emerald-500" : "bg-slate-600"}"></span>
      <span class="px-1 py-0.5 rounded border text-[10px] font-medium ${kindCls}">${esc(KIND_LABEL[tgt.kind || "ws"] || "WS")}</span>
      <span class="truncate flex-1 ${isActive ? "text-white" : "text-slate-300"}">${esc(tgt.socket)}</span>
      <span class="text-slate-500 text-[10px] tabular-nums">${st.msgCount > 0 ? st.msgCount : ""}</span>`;
    item.title = `${st.connected ? t("traffic.connected") : t("traffic.disconnected")} · ${st.msgCount} · ${st.lastTs ? relativeTime(st.lastTs) : ""}`;
    item.addEventListener("click", () => {
      state.filters.socket = tgt.socket;
      const flt = $("#fltSocket");
      if (flt) flt.value = tgt.socket;
      renderLogs();
      renderTrafficRail();
    });
    rail.appendChild(item);
  }
}

// ---------------------------------------------------------------------------
// ПРАВИЛА и НАСТРОЙКИ
// ---------------------------------------------------------------------------
// Загрузить цели (settings) и заполнить все выпадающие списки.
async function loadTargets() {
  try {
    const targets = await api("/api/settings");
    state.targets = targets;
    state.targetsByName = Object.fromEntries(targets.map((t) => [t.socket, t]));
    state.settingsMap = state.targetsByName;
    if (!state.ruleSocket || !state.targetsByName[state.ruleSocket]) {
      state.ruleSocket = targets.length ? targets[0].socket : "";
    }
    fillTargetSelects();
    renderTrafficRail();
  } catch (e) {
    console.error(e);
  }
}

function targetOption(t) {
  const tag = KIND_LABEL[t.kind || "ws"] || "WS";
  return `<option value="${esc(t.socket)}">${esc(t.socket)} · ${tag}</option>`;
}

function fillTargetSelects() {
  const opts = state.targets.map(targetOption).join("");
  const flt = $("#fltSocket");
  if (flt) { const v = flt.value; flt.innerHTML = `<option value="">${esc(t("logs.allTargets"))}</option>` + opts; flt.value = v; }
  const rule = $("#ruleSocket");
  if (rule) { rule.innerHTML = opts; rule.value = state.ruleSocket; }
  const msg = $("#msgSocket");
  if (msg) { const v = msg.value; msg.innerHTML = `<option value="">${esc(t("tpl.targetOpt"))}</option>` + opts; msg.value = v; }
}

async function loadRules() {
  const panel = $("#socketsPanel");
  panel.innerHTML = skeletonRows(3);
  try {
    const [rules, messages] = await Promise.all([
      api("/api/rules"),
      api("/api/messages"),
    ]);
    await loadTargets();
    state.rulesData = rules;
    state.messagesData = messages;
    renderRulesForSocket();
  } catch (e) {
    panel.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadRules()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}

// Показать настройки и правила только выбранной цели + список сообщений.
function renderRulesForSocket() {
  const socket = state.ruleSocket;
  const panel = $("#socketsPanel");
  panel.innerHTML = "";
  if (!socket) {
    panel.appendChild(el("div", "text-slate-500 text-sm", t("rules.noTargets")));
    $("#ruleMsgEditor").classList.add("hidden");
    return;
  }
  panel.appendChild(
    rulesCard(
      socket,
      state.rulesData.filter((r) => r.socket === socket)
    )
  );

  // Список сохранённых сообщений для этой цели.
  // Баг-фикс: показываем и шаблоны без цели (socket=null) — они видны в
  // «Шаблонах», но раньше пропадали из этого списка.
  const sel = $("#ruleMsgSelect");
  const exact = state.messagesData.filter((m) => m.socket === socket);
  const unassigned = state.messagesData.filter((m) => !m.socket);
  sel.innerHTML =
    `<option value="">${esc(t("rules.savedTemplateOpt"))}</option>` +
    exact.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("") +
    unassigned.map((m) => `<option value="${m.id}">${esc(m.name)} (${esc(t("rules.noTargetTag"))})</option>`).join("");
  sel.value = "";
  $("#ruleMsgEditor").classList.add("hidden");
}

// --- Редактор полей подтянутого сообщения во вкладке «Правила» ---
const ruleEditor = { msg: null, raw: null, current: null, rawFlat: null };

function loadRuleMessage(id) {
  const m = state.messagesData.find((x) => String(x.id) === String(id));
  if (!m) {
    $("#ruleMsgEditor").classList.add("hidden");
    return;
  }
  try {
    ruleEditor.msg = m;
    ruleEditor.raw = JSON.parse(m.raw_json);
    ruleEditor.current = JSON.parse(m.edited_json);
    ruleEditor.rawFlat = flatten(ruleEditor.raw);
  } catch (e) {
    toast(t("gen.parseFail", { err: e.message }), "err");
    return;
  }
  $("#ruleMsgTitle").textContent = m.name;
  renderFieldsInto(ruleEditor, $("#ruleMsgFields"), $("#ruleMsgCount"));
  $("#ruleMsgEditor").classList.remove("hidden");
}

async function ruleMsgGenerate() {
  const m = ruleEditor.msg;
  if (!m) return;
  try {
    // Сохраняем отредактированные поля обратно в сообщение, затем генерим правила.
    await api(`/api/messages/${m.id}`, {
      method: "PUT",
      body: JSON.stringify({ edited_json: JSON.stringify(ruleEditor.current) }),
    });
    // Шаблон целиком → правила (all=true): правило создаётся даже без правок.
    const res = await api(`/api/messages/${m.id}/generate-rules?all=${state.genAllFields}`, { method: "POST" });
    if (res.created > 0) toast(t("gen.created", { n: res.created }));
    else toast(t("gen.noChanges"), "info");
    loadRules();  // обновить список правил выбранного сокета
  } catch (e) {
    toast(e.message, "err");
  }
}

// Создать правило set_body: тело направления заменяется целиком указанным JSON.
// Так можно вернуть больше элементов массива / новые поля, которых нет в живом ответе.
async function createBodyRule(socket, direction, obj) {
  if (!socket) {
    toast(t("gen.selectTarget"), "err");
    return false;
  }
  try {
    await api("/api/rules", {
      method: "POST",
      body: JSON.stringify({
        socket,
        rule_type: "set_body",
        match_key: null,
        match_value: null,
        new_value: JSON.stringify(obj),
        value_type: "json",
        direction: direction || "both",
        enabled: true,
      }),
    });
    toast(t("rule.bodyAdded"));
    return true;
  } catch (e) {
    toast(e.message, "err");
    return false;
  }
}

// Вкладка «Правила»: заменить всё тело по подтянутому шаблону.
async function ruleMsgBody() {
  const m = ruleEditor.msg;
  if (!m) return;
  try {
    await api(`/api/messages/${m.id}`, {
      method: "PUT",
      body: JSON.stringify({ edited_json: JSON.stringify(ruleEditor.current) }),
    });
    if (await createBodyRule(m.socket, m.direction, ruleEditor.current)) loadRules();
  } catch (e) {
    toast(e.message, "err");
  }
}

// --- Вкладка «Цели»: строка таблицы цели (управление настройками) ---
function targetRow(setting, rules) {
  const socket = setting.socket;
  const kind = setting.kind || "ws";
  const isEnabled = !!setting.enabled;
  const badge = nameBadge(socket);
  const kindCls = KIND_BADGE[kind] || KIND_BADGE.ws;
  const tr = el("tr", "border-b border-edge/50 hover:bg-panel2/30 transition-colors");

  const methods = ["", "GET", "POST", "PUT", "PATCH", "DELETE"];

  tr.innerHTML = `
    <td class="px-3 py-2.5 align-top">
      <span class="px-1.5 py-0.5 rounded border text-xs font-medium ${kindCls}">${esc(KIND_LABEL[kind] || kind)}</span>
    </td>
    <td class="px-3 py-2.5 align-top">
      <span class="px-2 py-0.5 rounded border text-sm font-medium ${badge}">${esc(socket)}</span>
      ${!isEnabled ? `<div class="text-[10px] text-amber-300/80 mt-1">${esc(t("rules.subOffTag"))}</div>` : ""}
    </td>
    <td class="px-3 py-2.5 align-top">
      <input data-url="${esc(socket)}" value="${esc(setting.url_match || "")}" placeholder="/api/…"
             class="bg-panel2 border border-edge rounded px-2 py-1 text-sm w-44 text-slate-200" />
    </td>
    <td class="px-3 py-2.5 align-top">
      ${kind === "http"
        ? `<select data-method="${esc(socket)}" class="bg-panel2 border border-edge rounded px-2 py-1 text-sm text-slate-200">
             ${methods.map((mm) => `<option value="${mm}" ${(setting.method || "") === mm ? "selected" : ""}>${mm || esc(t("rules.any"))}</option>`).join("")}
           </select>`
        : `<span class="text-slate-600 text-sm">—</span>`}
    </td>
    <td class="px-3 py-2.5 align-top text-sm text-slate-400 tabular-nums">${rules.length}</td>
    <td class="px-3 py-2.5 align-top">
      <div class="flex items-center gap-1.5 flex-wrap">
        ${isEnabled
          ? `<button data-toggleenabled="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30" title="${esc(t("rules.disableSub"))}">⏸</button>`
          : `<button data-toggleenabled="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30" title="${esc(t("rules.enableSub"))}">▶</button>`}
        <button data-openrules="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("targets.openRules"))}</button>
        <button data-savesetting="${esc(socket)}" disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rules.saveTarget"))}</button>
        <button data-deltarget="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-red-500 hover:text-red-400" title="${esc(t("rules.delTargetTitle"))}">✕</button>
      </div>
    </td>`;

  // Кнопка «Сохранить» — неактивна, пока есть несохранённые изменения.
  const saveBtn = tr.querySelector(`[data-savesetting="${cssEsc(socket)}"]`);
  const urlInput = tr.querySelector(`[data-url="${cssEsc(socket)}"]`);
  const methodSel = tr.querySelector(`[data-method="${cssEsc(socket)}"]`);
  const origUrl = urlInput.value;
  const origMethod = methodSel ? methodSel.value : "";
  function syncSaveBtn() {
    const changed = urlInput.value !== origUrl || (methodSel && methodSel.value !== origMethod);
    saveBtn.disabled = !changed;
  }
  urlInput.addEventListener("input", syncSaveBtn);
  if (methodSel) methodSel.addEventListener("change", syncSaveBtn);

  saveBtn.addEventListener("click", async () => {
    if (!(await confirmDialog(t("rules.saveTargetConfirm")))) return;
    const url_match = urlInput.value.trim();
    const body = { url_match };
    if (kind === "http") {
      body.method = methodSel && methodSel.value ? methodSel.value : null;
    }
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      toast(t("rules.settingsSaved", { name: socket }));
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  tr.querySelector(`[data-toggleenabled="${cssEsc(socket)}"]`).addEventListener("click", async () => {
    const confirmMsg = isEnabled
      ? t("rules.disableConfirm", { name: socket })
      : t("rules.enableConfirm", { name: socket });
    if (!(await confirmDialog(confirmMsg))) return;
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, {
        method: "PUT",
        body: JSON.stringify({ enabled: !isEnabled }),
      });
      toast(isEnabled
        ? t("rules.subDisabled", { name: socket })
        : t("rules.subEnabled", { name: socket }));
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  tr.querySelector(`[data-deltarget="${cssEsc(socket)}"]`).addEventListener("click", async () => {
    if (!(await confirmDialog(t("rules.delTargetConfirm", { name: socket })))) return;
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, { method: "DELETE" });
      state.ruleSocket = "";
      toast(t("rules.targetDeleted", { name: socket }));
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  tr.querySelector(`[data-openrules="${cssEsc(socket)}"]`).addEventListener("click", () => {
    state.ruleSocket = socket;
    setTab("rules");
  });

  return tr;
}

// --- Проверка конфликта: set_body перекрывает set_path (X-2) ---
function isOverridden(rule, allRules) {
  if (rule.rule_type !== "set_path" || !rule.enabled) return false;
  const dirsOverlap = (d1, d2) => d1 === "both" || d2 === "both" || d1 === d2;
  return allRules.some(r =>
    r.rule_type === "set_body" && r.enabled && r.socket === rule.socket && dirsOverlap(r.direction, rule.direction)
  );
}

// --- Вкладка «Правила»: карточка со списком правил и формой добавления ---
function rulesCard(socket, rules) {
  const setting = state.settingsMap[socket];
  const kind = (setting && setting.kind) || "ws";
  const card = el("div", "bg-panel border border-edge rounded-lg");
  const content = el("div", "p-4 space-y-2");

  // Конфликт set_body → set_path (X-2)
  const overriddenRules = rules.filter(r => isOverridden(r, rules));
  if (overriddenRules.length > 0) {
    const banner = el("div", "flex flex-wrap items-center gap-2 bg-amber-500/10 border border-amber-500/40 rounded-md px-3 py-2 text-sm");
    banner.innerHTML = `
      <span class="text-amber-300" title="${esc(t("rule.conflictHint"))}">${esc(t("rule.conflictWarning"))}</span>
      <button data-disableoverridden class="ml-auto text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30">${esc(t("rule.disableOverridden"))}</button>`;
    banner.querySelector("[data-disableoverridden]").addEventListener("click", async () => {
      try {
        await Promise.all(overriddenRules.map(r =>
          api(`/api/rules/${r.id}`, { method: "PUT", body: JSON.stringify({ enabled: false }) })
        ));
        toast(t("rule.overriddenDisabled"));
        loadRules();
      } catch (e) {
        toast(e.message, "err");
      }
    });
    content.appendChild(banner);
  }

  // Массовые действия (X-4)
  if (rules.length > 0) {
    const bulkBar = el("div", "flex items-center gap-2 pb-2 border-b border-edge");
    bulkBar.innerHTML = `
      <label class="flex items-center gap-1 text-xs text-slate-400 cursor-pointer">
        <input type="checkbox" class="accent-emerald-500 rule-select-all" /> ${esc(t("rule.selectAll"))}
      </label>
      <button data-bulk-enable disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rule.bulkEnable"))}</button>
      <button data-bulk-disable disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-amber-500 hover:text-amber-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rule.bulkDisable"))}</button>
      <button data-bulk-delete disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-red-500 hover:text-red-400 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rule.bulkDelete"))}</button>
      <span data-sel-count class="ml-auto text-xs text-emerald-300/90 tabular-nums hidden"></span>`;

    // Счётчик выбранных правил и активность кнопок массовых действий.
    function updateSelCount() {
      const n = content.querySelectorAll(".rule-select-chk:checked").length;
      const cnt = bulkBar.querySelector("[data-sel-count]");
      const hasSel = n > 0;
      bulkBar.querySelector("[data-bulk-enable]").disabled = !hasSel;
      bulkBar.querySelector("[data-bulk-disable]").disabled = !hasSel;
      bulkBar.querySelector("[data-bulk-delete]").disabled = !hasSel;
      if (hasSel) { cnt.textContent = t("rule.selectedCount", { n }); cnt.classList.remove("hidden"); }
      else cnt.classList.add("hidden");
    }
    content.addEventListener("change", (e) => {
      if (e.target.classList && e.target.classList.contains("rule-select-chk")) updateSelCount();
    });

    const selectAllChk = bulkBar.querySelector(".rule-select-all");
    selectAllChk.addEventListener("change", () => {
      content.querySelectorAll(".rule-select-chk").forEach(chk => { chk.checked = selectAllChk.checked; });
      updateSelCount();
    });

    function getSelectedIds() {
      return Array.from(content.querySelectorAll(".rule-select-chk:checked")).map(chk => Number(chk.dataset.ruleId));
    }

    bulkBar.querySelector("[data-bulk-enable]").addEventListener("click", async () => {
      const ids = getSelectedIds();
      if (!ids.length) return;
      try {
        await Promise.all(ids.map(id =>
          api(`/api/rules/${id}`, { method: "PUT", body: JSON.stringify({ enabled: true }) })
        ));
        toast(t("rule.bulkEnabled", { n: ids.length }));
        loadRules();
      } catch (e) { toast(e.message, "err"); }
    });

    bulkBar.querySelector("[data-bulk-disable]").addEventListener("click", async () => {
      const ids = getSelectedIds();
      if (!ids.length) return;
      try {
        await Promise.all(ids.map(id =>
          api(`/api/rules/${id}`, { method: "PUT", body: JSON.stringify({ enabled: false }) })
        ));
        toast(t("rule.bulkDisabled", { n: ids.length }));
        loadRules();
      } catch (e) { toast(e.message, "err"); }
    });

    bulkBar.querySelector("[data-bulk-delete]").addEventListener("click", async () => {
      const ids = getSelectedIds();
      if (!ids.length) return;
      if (!(await confirmDialog(t("rule.bulkDeleteConfirm", { n: ids.length })))) return;
      try {
        await Promise.all(ids.map(id =>
          api(`/api/rules/${id}`, { method: "DELETE" })
        ));
        toast(t("rule.bulkDeleted", { n: ids.length }));
        loadRules();
      } catch (e) { toast(e.message, "err"); }
    });

    content.appendChild(bulkBar);
  }

  if (rules.length === 0) {
    const emptyDiv = el("div", "text-slate-500 text-sm space-y-1");
    emptyDiv.innerHTML = `<div>${esc(t("empty.noRules"))}</div><div class="text-xs text-slate-600">${esc(t("empty.noRulesHint"))}</div>`;
    content.appendChild(emptyDiv);
  } else {
    // Заголовок столбца «Статус» над переключателем вкл/выкл.
    const header = el("div", "flex items-center px-3 pb-1 text-[10px] uppercase tracking-wider text-slate-500");
    header.innerHTML = `<div class="ml-auto flex items-center gap-1">
      <span class="w-12 text-center">${esc(t("rule.statusCol"))}</span>
      <span class="w-7"></span>
      <span class="w-7"></span>
    </div>`;
    content.appendChild(header);
  }
  for (const r of rules) content.appendChild(ruleRow(r, isOverridden(r, rules)));
  content.appendChild(addRuleForm(socket, kind));
  card.appendChild(content);
  return card;
}

// --- Вкладка «Цели»: загрузка и отрисовка всех целей в виде таблицы ---
async function loadTargetsView() {
  const panel = $("#targetsPanel");
  if (!panel) return;
  panel.innerHTML = skeletonRows(2);
  try {
    await loadTargets();
    const rules = await api("/api/rules");
    state.rulesData = rules;
    panel.innerHTML = "";
    if (!state.targets.length) {
      panel.innerHTML = `<div class="text-slate-500 text-sm space-y-1"><div>${esc(t("empty.noTargets"))}</div><div class="text-xs text-slate-600">${esc(t("empty.noTargetsHint"))}</div></div>`;
      return;
    }
    const wrap = el("div", "bg-panel border border-edge rounded-lg overflow-x-auto");
    const table = el("table", "w-full text-sm");
    const thead = el("thead");
    thead.innerHTML = `<tr class="border-b border-edge text-left text-xs uppercase tracking-wider text-slate-500">
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colType"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colName"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colUrl"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colMethod"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colRules"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colActions"))}</th>
    </tr>`;
    const tbody = el("tbody");
    for (const tgt of state.targets) {
      const tgtRules = rules.filter((r) => r.socket === tgt.socket);
      tbody.appendChild(targetRow(tgt, tgtRules));
    }
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    panel.appendChild(wrap);
  } catch (e) {
    panel.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadTargetsView()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}

// Панель настроек правила (режим просмотра) — открывается по клику на строку.
function ruleDetailView(rule) {
  const kind = targetKind(rule.socket);
  const wrap = el("div", "text-xs space-y-2");
  const rows = [];
  rows.push([t("rule.detailType"), `<code class="text-slate-200">${esc(rule.rule_type)}</code>`]);
  rows.push([t("rule.detailDirection"), `<span class="text-slate-200">${esc(dirLabel(rule.direction || "both", kind))}</span>`]);
  if (rule.rule_type === "set_key" || rule.rule_type === "set_path") {
    rows.push([t("rule.detailMatchKey"), `<code class="text-slate-200">${esc(rule.match_key)}</code>`]);
  } else if (rule.rule_type === "replace_value") {
    rows.push([t("rule.detailMatchValue"), `<code class="text-slate-200">${esc(rule.match_value)}</code>`]);
  }
  if (rule.rule_type !== "set_body") {
    rows.push([t("rule.detailNewValue"), `<code class="text-emerald-300">${esc(rule.new_value)}</code>`]);
  }
  rows.push([t("rule.detailValueType"), `<span class="text-slate-200">${esc(rule.value_type)}</span>`]);
  rows.push([t("rule.detailEnabled"), rule.enabled
    ? `<span class="text-emerald-300">${esc(t("rule.yes"))}</span>`
    : `<span class="text-slate-400">${esc(t("rule.no"))}</span>`]);
  if (rule.match_count > 0) {
    const last = rule.last_match_at ? " · " + esc(relativeTime(rule.last_match_at)) : "";
    rows.push([t("rule.detailMatches"), `<span class="text-slate-200">${rule.match_count}${last}</span>`]);
  }
  let html = `<div class="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1">`;
  for (const [k, v] of rows) html += `<div class="text-slate-500">${esc(k)}</div><div>${v}</div>`;
  html += `</div>`;
  if (rule.rule_type === "set_body") {
    html += `<div><div class="text-slate-500 mb-1">${esc(t("rule.detailBody"))}</div>` +
      `<pre class="bg-panel border border-edge rounded p-2 overflow-auto max-h-64 text-[11px] leading-relaxed">${highlightJSON(prettyJSON(String(rule.new_value || "")))}</pre></div>`;
  }
  wrap.innerHTML = html;
  return wrap;
}

function ruleRow(rule, overridden) {
  const kind = targetKind(rule.socket);
  const wrap = el("div", "");
  const row = el("div", "flex flex-wrap items-center gap-2 bg-panel2 border border-edge rounded-md px-3 py-2 text-sm cursor-pointer hover:border-slate-500 transition-colors");
  const rt = rule.rule_type;
  let tag, descr;
  if (rt === "set_key") {
    tag = "set_key";
    descr = `ключ <b class="text-slate-200">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (rt === "set_path") {
    tag = "set_path";
    descr = `путь <b class="text-slate-200 font-mono">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (rt === "set_body") {
    tag = "set_body";
    // Pretty-print set_body preview (Phase 6)
    const pretty = prettyJSON(String(rule.new_value || ""));
    const firstLine = pretty.split("\n")[0];
    const short = firstLine.length > 80 ? firstLine.slice(0, 80) + "…" : firstLine;
    descr = `${esc(t("rule.bodyDescr"))} <code class="text-emerald-300 font-mono text-xs bg-slate-900/50 rounded px-1.5 py-0.5" title="${esc(pretty)}">${esc(short)}</code>`;
  } else {
    tag = "replace";
    descr = `значение <b class="text-slate-200">${esc(rule.match_value)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  }
  const dir = rule.direction || "both";
  const dirBadge = `<span class="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/40 text-xs">${esc(dirLabel(dir, kind))}</span>`;
  // Конфликт-бейдж (X-2)
  const conflictBadge = overridden
    ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs" title="${esc(t("rule.conflictHint"))}">${esc(t("rule.overridden"))}</span>`
    : "";
  // Диагностика (S4-1): статус правила на основе match_count
  let statusBadge = "";
  if (!rule.enabled) {
    statusBadge = `<span class="px-1.5 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs">${esc(t("rule.disabledBadge"))}</span>`;
  } else if (overridden) {
    // перекрытые правила не показывают счётчик совпадений
  } else if (rule.match_count > 0) {
    const lastMatch = rule.last_match_at ? relativeTime(rule.last_match_at) : "";
    statusBadge = `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-xs">● ${rule.match_count} ${esc(t("rule.matches"))}${lastMatch ? " · " + esc(lastMatch) : ""}</span>`;
  } else {
    const hasTraffic = state.logs.some(l => l.socket === rule.socket && l.event !== "connect" && l.event !== "disconnect");
    if (hasTraffic) {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs" title="${esc(t("rule.whyUnchanged"))}">${esc(t("rule.noMatches"))}</span>`;
    } else {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs">${esc(t("rule.activeBadge"))}</span>`;
    }
  }
  row.innerHTML = `
    <input type="checkbox" class="accent-emerald-500 rule-select-chk" data-rule-id="${rule.id}" />
    <span class="px-1.5 py-0.5 rounded bg-slate-700/50 text-slate-300 text-xs">${tag}</span>
    ${dirBadge}
    <span>${descr}</span>
    <span class="text-xs text-slate-500">(${esc(rule.value_type)})</span>
    ${conflictBadge}
    ${statusBadge}
    <div class="ml-auto flex items-center gap-1">
      <label class="flex items-center gap-1 text-xs text-slate-400 cursor-pointer w-12 justify-center">
        <input type="checkbox" class="accent-emerald-500" ${rule.enabled ? "checked" : ""} data-toggle="${rule.id}" /> ${esc(t("rule.on"))}
      </label>
      <button data-edit="${rule.id}" class="w-7 text-center text-sky-400/80 hover:text-sky-300 px-1" title="${esc(t("rule.editTitle"))}">✎</button>
      <button data-del="${rule.id}" class="w-7 text-center text-red-400/80 hover:text-red-400 px-1">✕</button>
    </div>`;

  // Детали правила: просмотр настроек (клик по строке) и редактирование (✎).
  const detail = el("div", "hidden bg-base/60 border border-edge rounded-md px-3 py-2");
  function showDetail(mode) {
    detail.innerHTML = "";
    detail.appendChild(mode === "edit"
      ? ruleForm(rule.socket, kind, rule, () => detail.classList.add("hidden"))
      : ruleDetailView(rule));
    detail.classList.remove("hidden");
  }
  row.addEventListener("click", (e) => {
    if (e.target.closest("input,button,select,label,a")) return;
    if (detail.classList.contains("hidden")) showDetail("view");
    else detail.classList.add("hidden");
  });
  row.querySelector(`[data-edit="${rule.id}"]`).addEventListener("click", (e) => {
    e.stopPropagation();
    showDetail("edit");
  });

  row.querySelector(`[data-toggle="${rule.id}"]`).addEventListener("change", async (e) => {
    try {
      await api(`/api/rules/${rule.id}`, { method: "PUT", body: JSON.stringify({ enabled: e.target.checked }) });
      toast(e.target.checked ? t("rule.enabled") : t("rule.disabled"));
    } catch (err) {
      toast(err.message, "err");
    }
  });
  row.querySelector(`[data-del="${rule.id}"]`).addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!(await confirmDialog(t("rule.deleteConfirm")))) return;
    try {
      await api(`/api/rules/${rule.id}`, { method: "DELETE" });
      wrap.remove();
      toast(t("rule.deleted"));
    } catch (err) {
      toast(err.message, "err");
    }
  });

  wrap.appendChild(row);
  wrap.appendChild(detail);
  return wrap;
}

function ruleForm(socket, kind = "ws", editRule = null, onCancel = null) {
  const isEdit = !!editRule;
  const form = el("form", isEdit ? "space-y-2" : "space-y-2 pt-3 mt-2 border-t border-edge");
  form.innerHTML = `
    <div class="flex flex-wrap items-end gap-2">
      <div>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.type"))}</label>
        <select name="rule_type" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
          <option value="set_body">${esc(t("form.setBodyOpt"))}</option>
          <option value="set_path">${esc(t("form.setPathOpt"))}</option>
          <option value="set_key">${esc(t("form.setKeyOpt"))}</option>
          <option value="replace_value">${esc(t("form.replaceOpt"))}</option>
        </select>
      </div>
      <div>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.direction"))}</label>
        <select name="direction" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
          ${dirOptions(kind)}
        </select>
      </div>
      <button type="button" data-adv-toggle class="text-xs text-slate-500 hover:text-slate-300 px-1 py-1.5">${esc(t("form.advanced"))}</button>
      <div data-vtwrap class="hidden">
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.valueType"))}</label>
        <select name="value_type" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
          <option value="string">string</option>
          <option value="number">number</option>
          <option value="boolean">boolean</option>
          <option value="json">json</option>
        </select>
      </div>
      <button type="submit" class="px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-sm">${esc(isEdit ? t("form.saveEdit") : t("form.add"))}</button>
      ${isEdit ? `<button type="button" data-cancel class="px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-slate-500 text-sm text-slate-300">${esc(t("form.cancel"))}</button>` : ""}
    </div>
    <div data-fieldsrow class="hidden flex flex-wrap items-end gap-2">
      <div>
        <label class="block text-xs text-slate-500 mb-1" data-lbl>${esc(t("form.path"))}</label>
        <input name="match" placeholder="${esc(t("form.pathPh"))}" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm w-44" />
      </div>
      <div>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.newValue"))}</label>
        <input name="new_value" placeholder="online" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm w-44" />
      </div>
    </div>
    <div data-bodywrap class="w-full">
      <label class="block text-xs text-slate-500 mb-1">${esc(t("form.bodyJson"))}</label>
      <div class="json-editor-wrap">
        <pre aria-hidden="true"></pre>
        <textarea name="body_value" spellcheck="false" data-i18n-ph="form.bodyPh" placeholder='{"status":"online"}'></textarea>
      </div>
    </div>`;

  const typeSel = form.querySelector('[name="rule_type"]');
  const dirSel = form.querySelector('[name="direction"]');
  const lbl = form.querySelector("[data-lbl]");
  const fieldsRow = form.querySelector("[data-fieldsrow]");
  const bodyWrap = form.querySelector("[data-bodywrap]");
  const vtWrap = form.querySelector("[data-vtwrap]");
  const advToggle = form.querySelector("[data-adv-toggle]");
  const bodyTa = form.querySelector('[name="body_value"]');
  const bodyPre = form.querySelector(".json-editor-wrap pre");

  // Подсветка JSON + авторастягивание по содержимому.
  function syncBodyHighlight() {
    bodyPre.innerHTML = highlightJSON(bodyTa.value) + "\n";
    autoResize(bodyTa);
  }
  bodyTa.addEventListener("input", syncBodyHighlight);

  // «Дополнительно» показывает только тип значения; при редактировании открыто сразу.
  let advOpen = isEdit;
  function syncVtWrap() {
    vtWrap.classList.toggle("hidden", !advOpen || typeSel.value === "set_body");
  }
  advToggle.addEventListener("click", () => {
    advOpen = !advOpen;
    syncVtWrap();
    advToggle.textContent = advOpen ? t("form.advancedOpen") : t("form.advanced");
  });
  advToggle.textContent = advOpen ? t("form.advancedOpen") : t("form.advanced");

  function syncFormType() {
    const rt = typeSel.value;
    if (rt === "set_body") {
      fieldsRow.classList.add("hidden");
      bodyWrap.classList.remove("hidden");
    } else {
      fieldsRow.classList.remove("hidden");
      bodyWrap.classList.add("hidden");
      if (rt === "set_key") {
        lbl.textContent = t("form.key");
        form.querySelector('[name="match"]').placeholder = "status";
      } else if (rt === "set_path") {
        lbl.textContent = t("form.path");
        form.querySelector('[name="match"]').placeholder = t("form.pathPh");
      } else {
        lbl.textContent = t("form.searchValue");
        form.querySelector('[name="match"]').placeholder = "online";
      }
    }
    syncVtWrap();
  }
  typeSel.addEventListener("change", syncFormType);

  // Предзаполнение при редактировании правила.
  if (isEdit) {
    typeSel.value = editRule.rule_type;
    dirSel.value = editRule.direction || "both";
    form.querySelector('[name="value_type"]').value = editRule.value_type || "string";
    if (editRule.rule_type === "set_body") {
      bodyTa.value = prettyJSON(String(editRule.new_value || ""));
    } else {
      form.querySelector('[name="match"]').value =
        editRule.rule_type === "replace_value" ? (editRule.match_value || "") : (editRule.match_key || "");
      form.querySelector('[name="new_value"]').value = editRule.new_value || "";
    }
  }
  syncFormType(); // инициализация: по умолчанию set_body (тело целиком)
  syncBodyHighlight();

  if (isEdit && onCancel) {
    form.querySelector("[data-cancel]").addEventListener("click", onCancel);
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn.disabled) return; // защита от двойного клика
    const fd = new FormData(form);
    const ruleType = fd.get("rule_type");
    const direction = fd.get("direction") || "both";
    const keepEnabled = isEdit ? !!editRule.enabled : true;
    let payload;
    if (ruleType === "set_body") {
      const bodyStr = (fd.get("body_value") || "").trim();
      if (!bodyStr) { toast(t("rule.fillFields"), "err"); return; }
      try { JSON.parse(bodyStr); } catch (err) {
        toast(t("rule.badJson", { err: err.message }), "err"); return;
      }
      payload = {
        socket, rule_type: "set_body", match_key: null, match_value: null,
        new_value: bodyStr, value_type: "json", direction, enabled: keepEnabled,
      };
    } else {
      const match = (fd.get("match") || "").trim();
      const newVal = fd.get("new_value");
      if (!match || newVal === "") { toast(t("rule.fillFields"), "err"); return; }
      payload = {
        socket, rule_type: ruleType,
        match_key: ruleType === "set_key" || ruleType === "set_path" ? match : null,
        match_value: ruleType === "replace_value" ? match : null,
        new_value: newVal, value_type: fd.get("value_type") || "string", direction, enabled: keepEnabled,
      };
    }
    submitBtn.disabled = true;
    try {
      if (isEdit) {
        await api(`/api/rules/${editRule.id}`, { method: "PUT", body: JSON.stringify(payload) });
        toast(t("rule.updated"));
      } else {
        await api("/api/rules", { method: "POST", body: JSON.stringify(payload) });
        toast(t("rule.added"));
      }
      loadRules();
    } catch (err) {
      toast(err.message, "err");
      submitBtn.disabled = false;
    }
  });
  return form;
}

// Форма добавления правила (внизу списка).
function addRuleForm(socket, kind = "ws") {
  return ruleForm(socket, kind, null, null);
}

// CSS.escape fallback для селекторов с пробелами (напр. "List WS")
function cssEsc(s) {
  return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// СООБЩЕНИЯ (вставка сырого кадра → поля → правка → CRUD → правила по пути)
// ---------------------------------------------------------------------------
const editor = {
  raw: null,        // исходный распарсенный объект
  current: null,    // редактируемая глубокая копия
  rawFlat: null,    // кэш плоской карты исходника
  editingId: null,  // id, если редактируем сохранённое сообщение
};

// Разбор пути "items[0].value" → ["items", 0, "value"] (как в аддоне).
function parsePath(path) {
  const tokens = [];
  const re = /([^.\[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(path))) {
    tokens.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  }
  return tokens;
}

function setByPath(obj, path, value) {
  const tokens = parsePath(path);
  let cur = obj;
  for (let i = 0; i < tokens.length - 1; i++) cur = cur[tokens[i]];
  cur[tokens[tokens.length - 1]] = value;
}

// Плоская карта {path: скаляр}. Формат путей совпадает с backend _flatten.
function flatten(obj, prefix = "", out = {}) {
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

function inferType(v) {
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "number") return "number";
  return "string";
}

// Общий редактор полей: работает над любым объектом-редактором
// { current, rawFlat } — используется во вкладках «Сообщения» и «Правила».
function countChanged(ed) {
  const rawFlat = ed.rawFlat || {};
  const curFlat = flatten(ed.current);
  let n = 0;
  for (const p of Object.keys(curFlat)) {
    if (String(rawFlat[p]) !== String(curFlat[p])) n++;
  }
  return n;
}

function setCountLabel(ed, countEl) {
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

function applyFieldEdit(ed, path, type, rawStr, input, countEl, diffHint, keySpan) {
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

function renderFieldsInto(ed, container, countEl) {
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

// --- Редактор шаблонов: два JSON-поля (исходный и изменённый) вместо дерева полей ---
function syncTplHighlight(ta, pre) {
  pre.innerHTML = highlightJSON(ta.value) + "\n";
  autoResize(ta);
}
function setTplEditorValue(ta, val) {
  ta.value = val;
  const pre = ta.closest(".json-editor-wrap").querySelector("pre");
  syncTplHighlight(ta, pre);
}
// Живой счётчик изменённых полей (разница исходного и изменённого JSON).
function updateTplChangedCount() {
  const cnt = $("#msgChangedCount");
  if (!cnt) return;
  try {
    const rawStr = $("#msgRaw").value.trim();
    const edStr = $("#msgEdited").value.trim();
    if (!rawStr || !edStr) { cnt.textContent = ""; return; }
    const rawFlat = flatten(JSON.parse(rawStr));
    const curFlat = flatten(JSON.parse(edStr));
    let n = 0;
    for (const p of Object.keys(curFlat)) {
      if (String(rawFlat[p]) !== String(curFlat[p])) n++;
    }
    cnt.textContent = n ? t("fields.changedCount", { n }) : t("fields.noChanges");
  } catch { cnt.textContent = ""; }
}

function msgNew() {
  editor.raw = editor.current = editor.rawFlat = null;
  editor.editingId = null;
  $("#msgName").value = "";
  $("#msgSocket").value = "";
  $("#msgDirection").value = "both";
  setTplEditorValue($("#msgRaw"), "");
  setTplEditorValue($("#msgEdited"), "");
  $("#msgChangedCount").textContent = "";
}

async function saveMessage() {
  const rawStr = $("#msgRaw").value.trim();
  let edStr = $("#msgEdited").value.trim();
  if (!rawStr && !edStr) {
    toast(t("tpl.pasteJson"), "err");
    return null;
  }
  // Если изменённый JSON не заполнен — используем исходный (подмена без правок).
  if (!edStr) edStr = rawStr;
  let rawObj, edObj;
  try {
    rawObj = rawStr ? JSON.parse(rawStr) : JSON.parse(edStr);
    edObj = JSON.parse(edStr);
  } catch (e) {
    toast(t("tpl.badJson", { err: e.message }), "err");
    return null;
  }
  editor.raw = rawObj;
  editor.current = edObj;
  editor.rawFlat = flatten(rawObj);
  const name = $("#msgName").value.trim();
  const socket = $("#msgSocket").value;
  if (!name) {
    toast(t("tpl.enterName"), "err");
    return null;
  }
  const kind = socket && targetKind(socket) === "http" ? "http" : "websocket";
  const payload = {
    name,
    socket: socket || null,
    raw_json: JSON.stringify(rawObj),
    edited_json: JSON.stringify(edObj),
    kind,
    direction: $("#msgDirection").value || "both",
  };
  try {
    let saved;
    if (editor.editingId) {
      saved = await api(`/api/messages/${editor.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      saved = await api("/api/messages", { method: "POST", body: JSON.stringify(payload) });
      editor.editingId = saved.id;
    }
    toast(t("tpl.saved"));
    loadMessages();
    msgNew();
    return saved.id;
  } catch (e) {
    toast(e.message, "err");
    return null;
  }
}

async function genRulesForId(id) {
  try {
    // Шаблон целиком → правила (all=true): правило создаётся даже без правок.
    const res = await api(`/api/messages/${id}/generate-rules?all=${state.genAllFields}`, { method: "POST" });
    if (res.created > 0) toast(t("gen.created", { n: res.created }));
    else toast(t("gen.noChanges"), "info");
  } catch (e) {
    toast(e.message, "err");
  }
}

async function genRulesFromEditor() {
  if (!$("#msgSocket").value) {
    toast(t("gen.selectTarget"), "err");
    return;
  }
  const id = await saveMessage();
  if (id) await genRulesForId(id);
}

// Вкладка «Сообщения»: сохранить шаблон и создать правило полной подмены тела.
async function bodyRuleFromEditor() {
  const socket = $("#msgSocket").value;
  if (!socket) {
    toast(t("gen.selectTarget"), "err");
    return;
  }
  const id = await saveMessage();
  if (id) await createBodyRule(socket, $("#msgDirection").value || "both", editor.current);
}

function loadMessageIntoEditor(m) {
  editor.editingId = m.id;
  editor.raw = JSON.parse(m.raw_json);
  editor.current = JSON.parse(m.edited_json);
  editor.rawFlat = flatten(editor.raw);
  $("#msgName").value = m.name;
  $("#msgSocket").value = m.socket || "";
  // Обновить dropdown направлений в зависимости от типа цели.
  const kind = m.socket ? targetKind(m.socket) : "ws";
  const dirSel = $("#msgDirection");
  dirSel.innerHTML = dirOptions(kind);
  dirSel.value = m.direction || "both";
  setTplEditorValue($("#msgRaw"), prettyJSON(m.raw_json));
  setTplEditorValue($("#msgEdited"), prettyJSON(m.edited_json));
  updateTplChangedCount();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function msgCard(m) {
  const card = el("div", "bg-panel2 border border-edge rounded-md px-3 py-2 text-sm");
  const badge = nameBadge(m.socket);
  const mkind = m.kind === "http" ? "http" : "ws";
  const kindCls = KIND_BADGE[mkind];
  const dirText = dirLabel(m.direction || "both", mkind === "http" ? "http" : "ws");
  const dirColor = mkind === "http"
    ? "bg-orange-500/15 text-orange-300 border-orange-500/40"
    : "bg-sky-500/15 text-sky-300 border-sky-500/40";
  const dirTag = `<span class="px-1.5 py-0.5 rounded border text-xs ${dirColor}">${esc(dirText)}</span>`;
  card.innerHTML = `
    <div class="flex items-center gap-2">
      <span class="font-medium text-slate-200 truncate">${esc(m.name)}</span>
      <span class="px-1.5 py-0.5 rounded border text-xs ${kindCls}">${esc(KIND_LABEL[mkind])}</span>
      ${dirTag}
      <span class="px-1.5 py-0.5 rounded border text-xs ${badge}">${esc(m.socket || t("tpl.targetOpt"))}</span>
      <span class="ml-auto flex gap-1">
        <button data-load="${m.id}" class="px-2 py-0.5 rounded bg-panel border border-edge hover:border-sky-500 hover:text-sky-300 text-xs">${esc(t("tpl.open"))}</button>
        <button data-del="${m.id}" class="px-2 py-0.5 rounded text-red-400/80 hover:text-red-400 text-xs">✕</button>
      </span>
    </div>`;
  card.querySelector(`[data-load="${m.id}"]`).addEventListener("click", () => loadMessageIntoEditor(m));
  card.querySelector(`[data-del="${m.id}"]`).addEventListener("click", async () => {
    if (!(await confirmDialog(t("tpl.delConfirm", { name: m.name })))) return;
    try {
      await api(`/api/messages/${m.id}`, { method: "DELETE" });
      if (editor.editingId === m.id) msgNew();
      toast(t("tpl.deleted"));
      loadMessages();
    } catch (e) {
      toast(e.message, "err");
    }
  });
  return card;
}

async function loadMessages() {
  const list = $("#msgList");
  const delAllBtn = $("#delAllTpls");
  list.innerHTML = skeletonRows(3);
  try {
    const msgs = await api("/api/messages");
    list.innerHTML = "";
    if (!msgs.length) {
      list.appendChild(el("div", "text-slate-500 text-sm", t("tpl.empty")));
      if (delAllBtn) delAllBtn.classList.add("hidden");
      return;
    }
    for (const m of msgs) list.appendChild(msgCard(m));
    if (delAllBtn) {
      delAllBtn.classList.remove("hidden");
      delAllBtn.onclick = async () => {
        if (!(await confirmDialog(t("tpl.deleteAllConfirm", { n: msgs.length })))) return;
        delAllBtn.disabled = true;
        try {
          for (const m of msgs) await api(`/api/messages/${m.id}`, { method: "DELETE" });
          if (editor.editingId) { msgNew(); editor.editingId = null; }
          toast(t("tpl.allDeleted"));
          loadMessages();
        } catch (e) {
          toast(e.message, "err");
        } finally {
          delAllBtn.disabled = false;
        }
      };
    }
  } catch (e) {
    list.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadMessages()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}

// ---------------------------------------------------------------------------
// Инициализация
// ---------------------------------------------------------------------------
function init() {
  applyStaticI18n();
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.addEventListener("click", () => setTab(b.dataset.tab))
  );
  setTab(localStorage.getItem("wti_tab") || "traffic");  // восстанавливаем вкладку

  // Переключатель языка (RU/EN) — настройка хранится в localStorage (i18n.js).
  const langBtn = $("#langToggle");
  if (langBtn) langBtn.addEventListener("click", toggleLang);

  // Перерисовать динамический контент после смены языка.
  window.__onLangChange = () => {
    if (state.wsConnected !== null) setWsStatus(state.wsConnected);
    $("#btnPause").innerHTML = state.paused ? t("logs.resume") : t("logs.pause");
    renderLogs();
    const active = localStorage.getItem("wti_tab") || "traffic";
    if (active === "traffic") renderTrafficRail();
    if (active === "targets") loadTargetsView();
    if (active === "rules") loadRules();
    if (active === "templates") loadMessages();
  };

  $("#fltSocket").addEventListener("change", (e) => { state.filters.socket = e.target.value; renderLogs(); });
  $("#fltKind").addEventListener("change", (e) => { state.filters.kind = e.target.value; renderLogs(); });
  $("#fltChanged").addEventListener("change", (e) => { state.filters.changedOnly = e.target.checked; renderLogs(); });
  $("#fltSearch").addEventListener("input", (e) => { state.filters.search = e.target.value; renderLogs(); });

  $("#btnPause").addEventListener("click", () => {
    state.paused = !state.paused;
    $("#btnPause").innerHTML = state.paused ? t("logs.resume") : t("logs.pause");
    $("#btnPause").classList.toggle("border-amber-500", state.paused);
    $("#btnPause").classList.toggle("text-amber-300", state.paused);
    if (!state.paused) renderLogs();
  });

  $("#btnClear").addEventListener("click", async () => {
    if (!(await confirmDialog(t("logs.clearConfirm")))) return;
    try {
      await api("/api/logs", { method: "DELETE" });
      state.logs = [];
      renderLogs();
      renderTrafficRail();
      toast(t("logs.cleared"));
    } catch (e) {
      toast(e.message, "err");
    }
  });

  // Вкладка «Сообщения»
  $("#msgNew").addEventListener("click", msgNew);
  $("#msgSave").addEventListener("click", saveMessage);
  $("#msgGen").addEventListener("click", genRulesFromEditor);
  $("#msgBody").addEventListener("click", bodyRuleFromEditor);

  // Подсветка JSON и живой счётчик изменений в редакторе шаблонов.
  ["#msgRaw", "#msgEdited"].forEach((sel) => {
    const ta = $(sel);
    const pre = ta.closest(".json-editor-wrap").querySelector("pre");
    ta.addEventListener("input", () => { syncTplHighlight(ta, pre); updateTplChangedCount(); });
  });
  $("#msgCopy").addEventListener("click", () => {
    setTplEditorValue($("#msgEdited"), $("#msgRaw").value);
    updateTplChangedCount();
  });

  // Динамическое обновление dropdown направлений в зависимости от типа цели (WS/HTTP).
  $("#msgSocket").addEventListener("change", (e) => {
    const socket = e.target.value;
    const kind = socket ? targetKind(socket) : "ws";
    const dirSel = $("#msgDirection");
    const curDir = dirSel.value;
    dirSel.innerHTML = dirOptions(kind);
    // Восстановить предыдущее значение, если оно доступно в новом списке.
    if ([...dirSel.options].some(o => o.value === curDir)) dirSel.value = curDir;
    else dirSel.value = "both";
  });

  // Режим генерации правил: только изменённые поля (по умолчанию) или все поля шаблона.
  document.querySelectorAll(".gen-all-chk").forEach((c) =>
    c.addEventListener("change", (e) => {
      state.genAllFields = e.target.checked;
      document.querySelectorAll(".gen-all-chk").forEach((x) => (x.checked = state.genAllFields));
    })
  );

  // Вкладка «Правила»: выбор цели и подтягивание сообщений
  $("#ruleSocket").addEventListener("change", (e) => {
    state.ruleSocket = e.target.value;
    renderRulesForSocket();
  });
  $("#ruleMsgSelect").addEventListener("change", (e) => {
    if (e.target.value) loadRuleMessage(e.target.value);
    else $("#ruleMsgEditor").classList.add("hidden");
  });
  $("#ruleMsgGen").addEventListener("click", ruleMsgGenerate);
  $("#ruleMsgBody").addEventListener("click", ruleMsgBody);
  $("#ruleMsgClose").addEventListener("click", () => {
    $("#ruleMsgEditor").classList.add("hidden");
    $("#ruleMsgSelect").value = "";
  });

  // Форма добавления цели
  $("#btnNewTarget").addEventListener("click", () => {
    $("#newTargetForm").classList.toggle("hidden");
  });
  $("#ntKind").addEventListener("change", (e) => {
    $("#ntMethodWrap").classList.toggle("hidden", e.target.value !== "http");
    $("#ntMethodWrap").classList.toggle("flex", e.target.value === "http");
  });
  $("#ntAdd").addEventListener("click", async () => {
    const socket = $("#ntName").value.trim();
    const url_match = $("#ntUrl").value.trim();
    const kind = $("#ntKind").value;
    const method = kind === "http" && $("#ntMethod").value ? $("#ntMethod").value : null;
    if (!socket || !url_match) {
      toast(t("rules.enterNameUrl"), "err");
      return;
    }
    try {
      await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ socket, url_match, enabled: true, kind, method }),
      });
      $("#ntName").value = "";
      $("#ntUrl").value = "";
      $("#newTargetForm").classList.add("hidden");
      state.ruleSocket = socket;
      toast(t("rules.targetCreated", { name: socket }));
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  // Горячие клавиши (X-8)
  document.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    const inInput = tag === "input" || tag === "textarea" || tag === "select";
    // "/" — фокус на поиск логов
    if (e.key === "/" && !inInput) {
      e.preventDefault();
      setTab("traffic");
      const search = $("#fltSearch");
      if (search) search.focus();
    }
    // Esc — закрыть редакторы/модальные окна
    if (e.key === "Escape") {
      const ruleEd = $("#ruleMsgEditor");
      if (ruleEd && !ruleEd.classList.contains("hidden")) {
        ruleEd.classList.add("hidden");
        $("#ruleMsgSelect").value = "";
        return;
      }
      const ntForm = $("#newTargetForm");
      if (ntForm && !ntForm.classList.contains("hidden")) {
        ntForm.classList.add("hidden");
        return;
      }
    }
    // Cmd/Ctrl+Enter — отправить активную форму
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      const activeTab = localStorage.getItem("wti_tab") || "traffic";
      if (activeTab === "rules") {
        const f = document.querySelector("#socketsPanel form");
        if (f) { e.preventDefault(); f.requestSubmit(); }
      } else if (activeTab === "targets") {
        const ntForm = $("#newTargetForm");
        if (ntForm && !ntForm.classList.contains("hidden")) {
          e.preventDefault();
          $("#ntAdd").click();
        }
      }
    }
  });

  loadTargets();
  loadInitialLogs();
  connectWS();
}

document.addEventListener("DOMContentLoaded", init);
