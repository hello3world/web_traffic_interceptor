/* ES module: log rendering, WS connection, traffic rail. */

import { state, setWsStatus } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import { $, el, esc, toast, prettyJSON, nameBadge, KIND_BADGE, KIND_LABEL, DEMO_BADGE, isDemoTarget } from "./utils.js";
import { loadTargets } from "./targets.js";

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

export function renderLogs() {
  const list = $("#logList");
  list.innerHTML = "";
  const visible = state.logs.filter(logMatchesFilters);
  $("#logEmpty").classList.toggle("hidden", visible.length > 0);
  renderDemoBanner();
  for (const log of visible) list.appendChild(logCard(log));
  if (!state.paused) window.scrollTo({ top: 0, behavior: "smooth" });
}

export function appendLog(log) {
  state.logs.unshift(log);
  if (state.logs.length > state.maxLogs) state.logs.pop();
  scheduleRailUpdate();
  if (state.paused) return;
  if (!logMatchesFilters(log)) return;
  $("#logEmpty").classList.add("hidden");
  const list = $("#logList");
  list.insertBefore(logCard(log), list.firstChild);
}

// ---------------------------------------------------------------------------
// Баннер пустого состояния (TASK-009): объясняет, что подменяется только
// трафик настроенных целей (нераспознанный — виден, но без изменений), и
// предлагает создать демо-цель одним кликом.
// Команда использует имя сервиса compose-сети (backend) — через прокси его
// резолвит контейнер mitmproxy, а не клиент, поэтому правка /etc/hosts
// не нужна.
// ---------------------------------------------------------------------------
export const DEMO_PROXY_CMD = "curl -x http://127.0.0.1:8887 http://backend:8000/api/demo/payload";

function buildDemoBanner() {
  const box = el("div", "mt-6 mx-auto max-w-xl text-left bg-panel border border-edge rounded-lg p-4 space-y-3 fade-in");
  box.id = "demoBanner";
  box.appendChild(el("div", "text-sm font-semibold text-slate-200", esc(t("demo.bannerTitle"))));
  box.appendChild(el("div", "text-xs text-slate-400 leading-relaxed", esc(t("demo.bannerText"))));
  box.appendChild(el("div", "text-xs text-slate-500", esc(t("demo.bannerCmd"))));
  box.appendChild(el("code", "block text-xs text-emerald-300 bg-panel2 border border-edge rounded px-3 py-2 font-mono whitespace-pre-wrap break-all", esc(DEMO_PROXY_CMD)));
  const btn = el("button", "text-sm px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white disabled:opacity-50");
  btn.textContent = t("demo.createBtn");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await api("/api/demo/target", { method: "POST" });
      toast(t("demo.created"));
      await loadTargets(); // обновляет rail и выпадающие списки
      renderLogs();        // демо-цель существует → баннер убирается
    } catch (e) {
      toast(e.message, "err");
      btn.disabled = false;
    }
  });
  box.appendChild(btn);
  return box;
}

function renderDemoBanner() {
  const box = $("#logEmpty");
  const old = $("#demoBanner");
  if (old) old.remove();
  // Баннер показывается, только когда логов нет вовсе (не «скрыты фильтром»)
  // и демо-цель ещё не создана. После создания баннер уходит.
  const demoExists = state.targets.some((tgt) => isDemoTarget(tgt.socket));
  if (state.logs.length > 0 || demoExists) return;
  box.appendChild(buildDemoBanner());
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
    <span class="text-xs text-slate-500 tabular-nums shrink-0 whitespace-nowrap">${esc(time)}</span>
    <span class="px-1.5 py-0.5 rounded border text-xs font-medium shrink-0 ${kindCls}">${esc(KIND_LABEL[kind] || kind)}${esc(evtLabel)}</span>
    <span class="px-2 py-0.5 rounded border text-xs font-medium truncate max-w-[260px] ${badge}" title="${esc(log.socket)}">${esc(log.socket)}</span>
    ${log.changed
      ? `<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-xs shrink-0">${esc(t("log.changed"))}</span>`
      : `<span class="px-2 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs shrink-0">${esc(t("log.unchanged"))}</span>`}
    <span class="ml-auto text-xs text-slate-500 truncate max-w-[40%]" title="${esc(log.url || "")}">${esc(log.url || "")}</span>
    <span class="text-slate-500 text-xs shrink-0">▾</span>`;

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
    <span class="text-xs text-slate-500 tabular-nums shrink-0 whitespace-nowrap">${esc(time)}</span>
    <span class="shrink-0">${isOpen ? "\uD83D\uDD0C" : "\u26D4"}</span>
    <span class="px-2 py-0.5 rounded border text-xs font-medium truncate max-w-[260px] ${badge}" title="${esc(log.socket)}">${esc(log.socket)}</span>
    <span class="text-xs shrink-0 ${isOpen ? "text-emerald-300" : "text-slate-400"}">${esc(isOpen ? t("conn.open") : t("conn.close"))}</span>
    ${known ? "" : `<span class="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs shrink-0">${esc(t("conn.noRules"))}</span>`}
    <span class="ml-auto text-xs text-slate-400 font-mono truncate max-w-[50%]" title="${esc(log.url || "")}">${esc(log.url || "")}</span>`;
  // «↗ Создать цель» для нераспознанных соединений (S1-1)
  if (!known && log.url) {
    const btn = el("button", "text-xs px-2 py-0.5 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30");
    btn.textContent = t("conn.createTarget");
    btn.addEventListener("click", () => {
      // Dispatch event for app.js to handle (avoids circular dependency with targets.js)
      document.dispatchEvent(new CustomEvent("wti:createTarget", { detail: log }));
    });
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
  const direction = "response";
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
    window.setTab("templates");
    window.loadMessageIntoEditor(saved);
  } catch (e) {
    toast(e.message, "err");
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

export async function loadInitialLogs() {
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
export function connectWS() {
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

// ---------------------------------------------------------------------------
// ТРАФИК: левая панель со статусами целей (client-side derived from state.logs)
// ---------------------------------------------------------------------------
export function relativeTime(ts) {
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

export function renderTrafficRail() {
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
      ${isDemoTarget(tgt.socket) ? `<span class="px-1 rounded border text-[10px] ${DEMO_BADGE}">${esc(t("demo.badge"))}</span>` : ""}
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
