/* WebSocket Interceptor — клиентская логика (vanilla JS). */

const SOCKETS = ["WS", "List WS", "Chip WS"];
const SOCKET_COLORS = {
  "WS": "bg-sky-500/15 text-sky-300 border-sky-500/40",
  "List WS": "bg-violet-500/15 text-violet-300 border-violet-500/40",
  "Chip WS": "bg-amber-500/15 text-amber-300 border-amber-500/40",
};

const state = {
  logs: [],          // все полученные записи (ограничиваем лимитом)
  maxLogs: 500,
  paused: false,
  filters: { socket: "", changedOnly: false, search: "" },
};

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

// ---------------------------------------------------------------------------
// Вкладки
// ---------------------------------------------------------------------------
function setTab(name) {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === name;
    b.classList.toggle("bg-panel2", active);
    b.classList.toggle("text-white", active);
    b.classList.toggle("text-slate-400", !active);
  });
  $("#tab-logs").classList.toggle("hidden", name !== "logs");
  $("#tab-rules").classList.toggle("hidden", name !== "rules");
  if (name === "rules") loadRules();
}

// ---------------------------------------------------------------------------
// ЛОГИ
// ---------------------------------------------------------------------------
function logMatchesFilters(log) {
  const f = state.filters;
  if (f.socket && log.socket !== f.socket) return false;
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
  if (!state.paused) window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
}

function appendLog(log) {
  state.logs.push(log);
  if (state.logs.length > state.maxLogs) state.logs.shift();
  if (state.paused) return;
  if (!logMatchesFilters(log)) return;
  $("#logEmpty").classList.add("hidden");
  const list = $("#logList");
  list.appendChild(logCard(log));
  window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
}

function logCard(log) {
  if (log.event === "connect" || log.event === "disconnect") return connCard(log);
  const badge = SOCKET_COLORS[log.socket] || "bg-slate-500/15 text-slate-300 border-slate-500/40";
  const time = (log.ts || "").replace("T", " ").split(".")[0];
  const card = el("div", "bg-panel border border-edge rounded-lg overflow-hidden fade-in");

  const head = el("div", "flex items-center gap-2 px-3 py-2 cursor-pointer select-none hover:bg-panel2");
  head.innerHTML = `
    <span class="text-xs text-slate-500 tabular-nums">${esc(time)}</span>
    <span class="px-2 py-0.5 rounded border text-xs font-medium ${badge}">${esc(log.socket)}</span>
    ${log.changed
      ? '<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-xs">✎ изменено</span>'
      : '<span class="px-2 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs">без изменений</span>'}
    <span class="ml-auto text-xs text-slate-500 truncate max-w-[40%]">${esc(log.url || "")}</span>
    <span class="text-slate-500 text-xs">▾</span>`;

  const body = el("div", "hidden border-t border-edge");
  if (log.changed && log.after_json) {
    body.appendChild(diffBlock("Было (backend)", log.before_json, "text-red-300"));
    body.appendChild(diffBlock("Стало (клиент)", log.after_json, "text-emerald-300"));
  } else {
    body.appendChild(diffBlock("Сообщение", log.before_json || log.after_json, "text-slate-300"));
  }

  head.addEventListener("click", () => body.classList.toggle("hidden"));
  card.appendChild(head);
  card.appendChild(body);
  return card;
}

// Карточка события соединения (открытие/закрытие WS) — компактная строка.
function connCard(log) {
  const isOpen = log.event === "connect";
  const known = SOCKETS.includes(log.socket);
  const badge = SOCKET_COLORS[log.socket] || "bg-slate-500/15 text-slate-300 border-slate-500/40";
  const time = (log.ts || "").replace("T", " ").split(".")[0];
  const card = el("div", "bg-panel/50 border border-dashed border-edge rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 fade-in");
  card.innerHTML = `
    <span class="text-xs text-slate-500 tabular-nums">${esc(time)}</span>
    <span>${isOpen ? "\uD83D\uDD0C" : "\u26D4"}</span>
    <span class="px-2 py-0.5 rounded border text-xs font-medium ${badge}">${esc(log.socket)}</span>
    <span class="text-xs ${isOpen ? "text-emerald-300" : "text-slate-400"}">${isOpen ? "соединение открыто" : "соединение закрыто"}</span>
    ${known ? "" : '<span class="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs">нет правил · задайте «URL содержит»</span>'}
    <span class="ml-auto text-xs text-slate-400 font-mono truncate max-w-[60%]">${esc(log.url || "")}</span>`;
  return card;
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
  $("#wsDot").className = `w-2.5 h-2.5 rounded-full ${connected ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`;
  $("#wsStatus").textContent = connected ? "в реальном времени" : "переподключение…";
  $("#wsStatus").className = connected ? "text-emerald-400" : "text-red-400";
}

// ---------------------------------------------------------------------------
// ПРАВИЛА и НАСТРОЙКИ
// ---------------------------------------------------------------------------
async function loadRules() {
  const panel = $("#socketsPanel");
  panel.innerHTML = '<div class="text-slate-500 text-sm">Загрузка…</div>';
  try {
    const [rules, settings] = await Promise.all([api("/api/rules"), api("/api/settings")]);
    const settingsMap = Object.fromEntries(settings.map((s) => [s.socket, s]));
    panel.innerHTML = "";
    for (const socket of SOCKETS) {
      panel.appendChild(socketCard(socket, settingsMap[socket], rules.filter((r) => r.socket === socket)));
    }
  } catch (e) {
    panel.innerHTML = `<div class="text-red-400 text-sm">Ошибка загрузки: ${esc(e.message)}</div>`;
  }
}

function socketCard(socket, setting, rules) {
  const badge = SOCKET_COLORS[socket];
  const card = el("div", "bg-panel border border-edge rounded-lg");

  // Заголовок + настройка URL
  const head = el("div", "flex flex-wrap items-center gap-3 px-4 py-3 border-b border-edge");
  head.innerHTML = `
    <span class="px-2 py-0.5 rounded border text-sm font-medium ${badge}">${esc(socket)}</span>
    <label class="flex items-center gap-2 text-sm text-slate-400">
      URL содержит:
      <input data-url="${esc(socket)}" value="${esc(setting?.url_match || "")}"
             class="bg-panel2 border border-edge rounded px-2 py-1 text-sm w-40 text-slate-200" />
    </label>
    <label class="flex items-center gap-2 text-sm text-slate-400 cursor-pointer">
      <input data-enabled="${esc(socket)}" type="checkbox" class="accent-emerald-500" ${setting?.enabled ? "checked" : ""} />
      активен
    </label>
    <button data-savesetting="${esc(socket)}" class="ml-auto text-sm px-3 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">Сохранить</button>`;
  card.appendChild(head);

  head.querySelector(`[data-savesetting="${cssEsc(socket)}"]`).addEventListener("click", async () => {
    const url_match = head.querySelector(`[data-url="${cssEsc(socket)}"]`).value.trim();
    const enabled = head.querySelector(`[data-enabled="${cssEsc(socket)}"]`).checked;
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, {
        method: "PUT",
        body: JSON.stringify({ url_match, enabled }),
      });
      toast(`Настройки «${socket}» сохранены`);
    } catch (e) {
      toast(e.message, "err");
    }
  });

  // Список правил
  const body = el("div", "p-4 space-y-2");
  if (rules.length === 0) body.appendChild(el("div", "text-slate-500 text-sm", "Правил пока нет."));
  for (const r of rules) body.appendChild(ruleRow(r));

  // Форма добавления
  body.appendChild(addRuleForm(socket));
  card.appendChild(body);
  return card;
}

function ruleRow(rule) {
  const row = el("div", "flex flex-wrap items-center gap-2 bg-panel2 border border-edge rounded-md px-3 py-2 text-sm");
  const isSetKey = rule.rule_type === "set_key";
  const descr = isSetKey
    ? `ключ <b class="text-slate-200">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`
    : `значение <b class="text-slate-200">${esc(rule.match_value)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  row.innerHTML = `
    <span class="px-1.5 py-0.5 rounded bg-slate-700/50 text-slate-300 text-xs">${isSetKey ? "set_key" : "replace"}</span>
    <span>${descr}</span>
    <span class="text-xs text-slate-500">(${esc(rule.value_type)})</span>
    <label class="flex items-center gap-1 ml-auto text-xs text-slate-400 cursor-pointer">
      <input type="checkbox" class="accent-emerald-500" ${rule.enabled ? "checked" : ""} data-toggle="${rule.id}" /> вкл
    </label>
    <button data-del="${rule.id}" class="text-red-400/80 hover:text-red-400 px-1">✕</button>`;

  row.querySelector(`[data-toggle="${rule.id}"]`).addEventListener("change", async (e) => {
    try {
      await api(`/api/rules/${rule.id}`, { method: "PUT", body: JSON.stringify({ enabled: e.target.checked }) });
      toast(e.target.checked ? "Правило включено" : "Правило выключено");
    } catch (err) {
      toast(err.message, "err");
    }
  });
  row.querySelector(`[data-del="${rule.id}"]`).addEventListener("click", async () => {
    try {
      await api(`/api/rules/${rule.id}`, { method: "DELETE" });
      row.remove();
      toast("Правило удалено");
    } catch (err) {
      toast(err.message, "err");
    }
  });
  return row;
}

function addRuleForm(socket) {
  const form = el("form", "flex flex-wrap items-end gap-2 pt-3 mt-2 border-t border-edge");
  form.innerHTML = `
    <div>
      <label class="block text-xs text-slate-500 mb-1">Тип</label>
      <select name="rule_type" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
        <option value="set_key">set_key (по ключу)</option>
        <option value="replace_value">replace (по значению)</option>
      </select>
    </div>
    <div>
      <label class="block text-xs text-slate-500 mb-1" data-lbl>Ключ</label>
      <input name="match" placeholder="temp" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm w-32" />
    </div>
    <div>
      <label class="block text-xs text-slate-500 mb-1">Новое значение</label>
      <input name="new_value" placeholder="110" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm w-32" />
    </div>
    <div>
      <label class="block text-xs text-slate-500 mb-1">Тип значения</label>
      <select name="value_type" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
        <option value="string">string</option>
        <option value="number">number</option>
        <option value="boolean">boolean</option>
        <option value="json">json</option>
      </select>
    </div>
    <button type="submit" class="px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-sm">+ Добавить</button>`;

  const typeSel = form.querySelector('[name="rule_type"]');
  const lbl = form.querySelector("[data-lbl]");
  typeSel.addEventListener("change", () => {
    lbl.textContent = typeSel.value === "set_key" ? "Ключ" : "Искомое значение";
    form.querySelector('[name="match"]').placeholder = typeSel.value === "set_key" ? "temp" : "online";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const ruleType = fd.get("rule_type");
    const match = fd.get("match").trim();
    const payload = {
      socket,
      rule_type: ruleType,
      match_key: ruleType === "set_key" ? match : null,
      match_value: ruleType === "replace_value" ? match : null,
      new_value: fd.get("new_value"),
      value_type: fd.get("value_type"),
      enabled: true,
    };
    if (!match || payload.new_value === "") {
      toast("Заполните поля правила", "err");
      return;
    }
    try {
      await api("/api/rules", { method: "POST", body: JSON.stringify(payload) });
      toast("Правило добавлено");
      loadRules();
    } catch (err) {
      toast(err.message, "err");
    }
  });
  return form;
}

// CSS.escape fallback для селекторов с пробелами (напр. "List WS")
function cssEsc(s) {
  return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// Инициализация
// ---------------------------------------------------------------------------
function init() {
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.addEventListener("click", () => setTab(b.dataset.tab))
  );
  setTab("logs");

  $("#fltSocket").addEventListener("change", (e) => { state.filters.socket = e.target.value; renderLogs(); });
  $("#fltChanged").addEventListener("change", (e) => { state.filters.changedOnly = e.target.checked; renderLogs(); });
  $("#fltSearch").addEventListener("input", (e) => { state.filters.search = e.target.value; renderLogs(); });

  $("#btnPause").addEventListener("click", () => {
    state.paused = !state.paused;
    $("#btnPause").innerHTML = state.paused ? "▶ Продолжить" : "⏸ Пауза";
    $("#btnPause").classList.toggle("border-amber-500", state.paused);
    $("#btnPause").classList.toggle("text-amber-300", state.paused);
    if (!state.paused) renderLogs();
  });

  $("#btnClear").addEventListener("click", async () => {
    if (!confirm("Очистить все логи? Действие необратимо.")) return;
    try {
      await api("/api/logs", { method: "DELETE" });
      state.logs = [];
      renderLogs();
      toast("Логи очищены");
    } catch (e) {
      toast(e.message, "err");
    }
  });

  loadInitialLogs();
  connectWS();
}

document.addEventListener("DOMContentLoaded", init);
