/* ES module: global application state. */

import { t } from "./i18n.js";

const $ = (sel) => document.querySelector(sel);

export const state = {
  logs: [],          // все полученные записи (ограничиваем лимитом)
  maxLogs: 500,
  paused: false,
  wsConnected: null, // состояние live-канала (для перерисовки при смене языка)
  filters: { socket: "", changedOnly: false, search: "", kind: "" },
  ruleSocket: "",    // выбранная цель во вкладке «Правила»
  rulesData: [],
  scenarios: [],     // список сценариев (вкладка «Сценарии»)
  settingsMap: {},
  messagesData: [],
  targets: [],       // список целей (объекты settings)
  targetsByName: {}, // имя -> объект цели
  genAllFields: false, // режим генерации правил: false — только изменённые поля
};

// Registry for tab render callbacks (set by app.js to avoid circular deps).
const _tabCallbacks = {};

export function registerTabCallbacks(callbacks) {
  Object.assign(_tabCallbacks, callbacks);
}

// ---------------------------------------------------------------------------
// Вкладки
// ---------------------------------------------------------------------------
export function setTab(name) {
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
  $("#tab-scenarios").classList.toggle("hidden", name !== "scenarios");
  $("#tab-targets").classList.toggle("hidden", name !== "targets");
  $("#tab-rules").classList.toggle("hidden", name !== "rules");
  $("#tab-templates").classList.toggle("hidden", name !== "templates");
  $("#tab-help").classList.toggle("hidden", name !== "help");
  if (name === "traffic" && _tabCallbacks.traffic) _tabCallbacks.traffic();
  if (name === "scenarios" && _tabCallbacks.scenarios) _tabCallbacks.scenarios();
  if (name === "targets" && _tabCallbacks.targets) _tabCallbacks.targets();
  if (name === "rules" && _tabCallbacks.rules) _tabCallbacks.rules();
  if (name === "templates" && _tabCallbacks.templates) _tabCallbacks.templates();
}

export function setWsStatus(connected) {
  state.wsConnected = connected;
  $("#wsDot").className = `w-2.5 h-2.5 rounded-full ${connected ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`;
  $("#wsStatus").textContent = connected ? t("status.live") : t("status.reconnecting");
  $("#wsStatus").className = connected ? "text-emerald-400" : "text-red-400";
}
