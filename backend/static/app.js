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
  ruleSocket: SOCKETS[0],  // выбранный сокет во вкладке «Правила»
  rulesData: [],
  settingsMap: {},
  messagesData: [],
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
  $("#tab-messages").classList.toggle("hidden", name !== "messages");
  if (name === "rules") loadRules();
  if (name === "messages") loadMessages();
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
    const [rules, settings, messages] = await Promise.all([
      api("/api/rules"),
      api("/api/settings"),
      api("/api/messages"),
    ]);
    state.rulesData = rules;
    state.settingsMap = Object.fromEntries(settings.map((s) => [s.socket, s]));
    state.messagesData = messages;
    renderRulesForSocket();
  } catch (e) {
    panel.innerHTML = `<div class="text-red-400 text-sm">Ошибка загрузки: ${esc(e.message)}</div>`;
  }
}

// Показать настройки и правила только выбранного сокета + список сообщений.
function renderRulesForSocket() {
  const socket = state.ruleSocket;
  const panel = $("#socketsPanel");
  panel.innerHTML = "";
  panel.appendChild(
    socketCard(
      socket,
      state.settingsMap[socket],
      state.rulesData.filter((r) => r.socket === socket)
    )
  );

  // Список сохранённых сообщений для этого сокета.
  const sel = $("#ruleMsgSelect");
  const msgs = state.messagesData.filter((m) => m.socket === socket);
  sel.innerHTML =
    '<option value="">— сохранённое сообщение —</option>' +
    msgs.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("");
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
    toast("Не удалось разобрать сообщение: " + e.message, "err");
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
    const res = await api(`/api/messages/${m.id}/generate-rules`, { method: "POST" });
    if (res.created > 0) toast(`Создано/обновлено правил: ${res.created}`);
    else toast("Изменений не найдено — правила не созданы", "info");
    loadRules();  // обновить список правил выбранного сокета
  } catch (e) {
    toast(e.message, "err");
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
  const t = rule.rule_type;
  let tag, descr;
  if (t === "set_key") {
    tag = "set_key";
    descr = `ключ <b class="text-slate-200">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (t === "set_path") {
    tag = "set_path";
    descr = `путь <b class="text-slate-200 font-mono">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else {
    tag = "replace";
    descr = `значение <b class="text-slate-200">${esc(rule.match_value)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  }
  row.innerHTML = `
    <span class="px-1.5 py-0.5 rounded bg-slate-700/50 text-slate-300 text-xs">${tag}</span>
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
// СООБЩЕНИЯ (вставка сырого кадра → поля → правка → CRUD → правила по пути)
// ---------------------------------------------------------------------------
const editor = {
  raw: null,        // исходный распарсенный объект
  current: null,    // редактируемая глубокая копия
  rawFlat: null,    // кэш плоской карты исходника
  editingId: null,  // id, если редактируем сохранённое сообщение
};

// Разбор пути "chains[0].tempChip" → ["chains", 0, "tempChip"] (как в аддоне).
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
  countEl.textContent = n ? `изменено полей: ${n}` : "нет изменений";
}

function applyFieldEdit(ed, path, type, rawStr, input, countEl) {
  let value;
  if (type === "boolean") value = rawStr === "true";
  else if (type === "number") {
    const n = Number(rawStr);
    value = rawStr.trim() !== "" && !Number.isNaN(n) ? n : rawStr;
  } else value = rawStr;
  setByPath(ed.current, path, value);
  const changed = String((ed.rawFlat || {})[path]) !== String(value);
  input.classList.toggle("border-emerald-500", changed);
  input.classList.toggle("text-emerald-300", changed);
  input.classList.toggle("border-edge", !changed);
  setCountLabel(ed, countEl);
}

function renderFieldsInto(ed, container, countEl) {
  container.innerHTML = "";
  if (!ed.current) return;
  const rawFlat = ed.rawFlat || {};
  const curFlat = flatten(ed.current);
  const paths = Object.keys(curFlat);
  if (!paths.length) {
    container.appendChild(el("div", "text-slate-500 text-sm", "В сообщении нет полей."));
  }
  for (const path of paths) {
    const val = curFlat[path];
    const type = inferType(val);
    const changed = String(rawFlat[path]) !== String(val);
    const row = el("div", "flex items-center gap-2");
    const label = el(
      "span",
      `font-mono text-xs truncate flex-1 min-w-0 ${changed ? "text-emerald-300" : "text-slate-400"}`,
      esc(path)
    );
    label.title = path;
    row.appendChild(label);

    let input;
    if (type === "boolean") {
      input = el("select", "bg-panel2 border border-edge rounded px-2 py-1 text-xs w-40 text-slate-200");
      input.innerHTML = `<option value="true">true</option><option value="false">false</option>`;
      input.value = val ? "true" : "false";
    } else {
      input = el(
        "input",
        `bg-panel2 border rounded px-2 py-1 text-xs w-40 ${changed ? "border-emerald-500 text-emerald-300" : "border-edge text-slate-200"}`
      );
      input.value = val === null ? "null" : String(val);
    }
    input.addEventListener("input", () => applyFieldEdit(ed, path, type, input.value, input, countEl));
    input.addEventListener("change", () => applyFieldEdit(ed, path, type, input.value, input, countEl));
    row.appendChild(input);
    container.appendChild(row);
  }
  setCountLabel(ed, countEl);
}

// Тонкая обёртка для вкладки «Сообщения».
function renderFields() {
  if (!editor.current) {
    $("#msgActions").classList.add("hidden");
    return;
  }
  renderFieldsInto(editor, $("#msgFields"), $("#msgChangedCount"));
  $("#msgActions").classList.remove("hidden");
}

function msgParse() {
  const txt = $("#msgRaw").value.trim();
  if (!txt) {
    toast("Вставьте JSON-сообщение", "err");
    return;
  }
  let obj;
  try {
    obj = JSON.parse(txt);
  } catch (e) {
    toast("Некорректный JSON: " + e.message, "err");
    return;
  }
  editor.raw = obj;
  editor.current = JSON.parse(JSON.stringify(obj));
  editor.rawFlat = flatten(obj);
  renderFields();
  toast("Разложено на поля");
}

function msgNew() {
  editor.raw = editor.current = editor.rawFlat = null;
  editor.editingId = null;
  $("#msgName").value = "";
  $("#msgSocket").value = "";
  $("#msgRaw").value = "";
  $("#msgFields").innerHTML = "";
  $("#msgActions").classList.add("hidden");
  $("#msgChangedCount").textContent = "";
}

async function saveMessage() {
  if (!editor.current) {
    toast("Сначала разложите сообщение на поля", "err");
    return null;
  }
  const name = $("#msgName").value.trim();
  const socket = $("#msgSocket").value;
  if (!name) {
    toast("Укажите название сообщения", "err");
    return null;
  }
  const payload = {
    name,
    socket: socket || null,
    raw_json: JSON.stringify(editor.raw),
    edited_json: JSON.stringify(editor.current),
  };
  try {
    let saved;
    if (editor.editingId) {
      saved = await api(`/api/messages/${editor.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      saved = await api("/api/messages", { method: "POST", body: JSON.stringify(payload) });
      editor.editingId = saved.id;
    }
    toast("Сообщение сохранено");
    loadMessages();
    return saved.id;
  } catch (e) {
    toast(e.message, "err");
    return null;
  }
}

async function genRulesForId(id) {
  try {
    const res = await api(`/api/messages/${id}/generate-rules`, { method: "POST" });
    if (res.created > 0) toast(`Создано/обновлено правил: ${res.created}`);
    else toast("Изменений не найдено — правила не созданы", "info");
  } catch (e) {
    toast(e.message, "err");
  }
}

async function genRulesFromEditor() {
  if (!$("#msgSocket").value) {
    toast("Для генерации правил выберите сокет", "err");
    return;
  }
  const id = await saveMessage();
  if (id) await genRulesForId(id);
}

function loadMessageIntoEditor(m) {
  editor.editingId = m.id;
  editor.raw = JSON.parse(m.raw_json);
  editor.current = JSON.parse(m.edited_json);
  editor.rawFlat = flatten(editor.raw);
  $("#msgName").value = m.name;
  $("#msgSocket").value = m.socket || "";
  $("#msgRaw").value = prettyJSON(m.raw_json);
  renderFields();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function msgCard(m) {
  const card = el("div", "bg-panel2 border border-edge rounded-md px-3 py-2 text-sm");
  const badge = SOCKET_COLORS[m.socket] || "bg-slate-600/20 text-slate-400 border-slate-600/40";
  card.innerHTML = `
    <div class="flex items-center gap-2">
      <span class="font-medium text-slate-200 truncate">${esc(m.name)}</span>
      <span class="px-1.5 py-0.5 rounded border text-xs ${badge}">${esc(m.socket || "— сокет —")}</span>
      <span class="ml-auto flex gap-1">
        <button data-load="${m.id}" class="px-2 py-0.5 rounded bg-panel border border-edge hover:border-sky-500 hover:text-sky-300 text-xs">Открыть</button>
        <button data-gen="${m.id}" class="px-2 py-0.5 rounded bg-panel border border-edge hover:border-emerald-500 hover:text-emerald-300 text-xs">⚙ Правила</button>
        <button data-del="${m.id}" class="px-2 py-0.5 rounded text-red-400/80 hover:text-red-400 text-xs">✕</button>
      </span>
    </div>`;
  card.querySelector(`[data-load="${m.id}"]`).addEventListener("click", () => loadMessageIntoEditor(m));
  card.querySelector(`[data-gen="${m.id}"]`).addEventListener("click", () => genRulesForId(m.id));
  card.querySelector(`[data-del="${m.id}"]`).addEventListener("click", async () => {
    if (!confirm(`Удалить сообщение «${m.name}»?`)) return;
    try {
      await api(`/api/messages/${m.id}`, { method: "DELETE" });
      if (editor.editingId === m.id) msgNew();
      toast("Сообщение удалено");
      loadMessages();
    } catch (e) {
      toast(e.message, "err");
    }
  });
  return card;
}

async function loadMessages() {
  const list = $("#msgList");
  list.innerHTML = '<div class="text-slate-500 text-sm">Загрузка…</div>';
  try {
    const msgs = await api("/api/messages");
    list.innerHTML = "";
    if (!msgs.length) {
      list.appendChild(el("div", "text-slate-500 text-sm", "Пока нет сохранённых сообщений."));
      return;
    }
    for (const m of msgs) list.appendChild(msgCard(m));
  } catch (e) {
    list.innerHTML = `<div class="text-red-400 text-sm">Ошибка загрузки: ${esc(e.message)}</div>`;
  }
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

  // Вкладка «Сообщения»
  $("#msgParse").addEventListener("click", msgParse);
  $("#msgNew").addEventListener("click", msgNew);
  $("#msgSave").addEventListener("click", saveMessage);
  $("#msgGen").addEventListener("click", genRulesFromEditor);

  // Вкладка «Правила»: выбор сокета и подтягивание сообщений
  $("#ruleSocket").value = state.ruleSocket;
  $("#ruleSocket").addEventListener("change", (e) => {
    state.ruleSocket = e.target.value;
    renderRulesForSocket();
  });
  $("#ruleMsgSelect").addEventListener("change", (e) => {
    if (e.target.value) loadRuleMessage(e.target.value);
    else $("#ruleMsgEditor").classList.add("hidden");
  });
  $("#ruleMsgGen").addEventListener("click", ruleMsgGenerate);
  $("#ruleMsgClose").addEventListener("click", () => {
    $("#ruleMsgEditor").classList.add("hidden");
    $("#ruleMsgSelect").value = "";
  });

  loadInitialLogs();
  connectWS();
}

document.addEventListener("DOMContentLoaded", init);
