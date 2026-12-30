/* ES module: global application state. */

import { t } from "./i18n.js";

const $ = (sel) => document.querySelector(sel);

export const state = {
  logs: [],          // все полученные записи (ограничиваем лимитом)
  maxLogs: 500,
  paused: false,
  wsConnected: null, // состояние live-канала (для перерисовки при смене языка)
  filters: { socket: "", changedOnly: false, search: "", kind: "" },
  scenarios: [],     // список сценариев (вкладка «Сценарии»)
  scenFilterSocket: "", // фильтр вкладки «Сценарии» по цели ("" = все цели, R-Q4)
  settingsMap: {},
  messagesData: [],
  targets: [],       // список целей (объекты settings)
  targetsByName: {}, // имя -> объект цели
  genAllFields: false, // режим генерации правил: false — только изменённые поля
  // --- Фича «Секции целей, drag-and-drop, массовые действия, сортировка» ---
  // Состав, типы и значения по умолчанию — нормативно: арх. §8.3, UX §15.3 п.1-7.
  sections: [],        // [{id, name, order_index, created_at}] в серверном порядке
  targetSelection: new Set(), // socket выбранных целей — единственный источник истины мультивыбора
  targetsSort: { key: null, dir: "asc" }, // клиентская сортировка колонок (BR-16, PD-10)
  targetDrafts: {},    // { [socket]: {url_match?, method?} } несохранённые inline-правки (И-9)
  busySockets: new Set(), // socket целей с запросом в полёте — guard от повторных drop/change
  massBusy: false,     // блокировка кнопок массовой панели на время операции (FR-M-18)
  renamingSectionId: null, // id секции в режиме inline-переименования — для приоритета Esc
  renamingTargetSocket: null, // socket цели в режиме inline-переименования — для приоритета Esc
  collapsedTargetSections: new Set(), // ключи свёрнутых групп целей ("none" / строка id)
  // --- Фича «Секции сценариев» (2.2.0, по аналогии с секциями целей) ---
  scenarioSections: [], // [{id, name, order_index, created_at}] в серверном порядке
  renamingScenarioSectionId: null, // id секции сценариев в режиме inline-переименования — для Esc
  collapsedScenarioSections: new Set(), // ключи свёрнутых групп ("none" / строка id)
  // 2.6.0: id выбранных сценариев для массового клонирования (источник истины).
  scenarioSelection: new Set(),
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
  if (name === "rules") name = "scenarios"; // вкладка «Правила» удалена (R-Q1)
  localStorage.setItem("wti_tab", name);
  // Уход с вкладки «Цели» снимает мультивыбор (FR-M-6, PD-07; UX §15.3 п.8).
  // targetDrafts намеренно НЕ очищается: черновики обязаны пережить переход
  // туда-обратно (UX §15.3 п.9, И-9 п.5).
  if (name !== "targets") state.targetSelection.clear();
  // 2.6.0: уход с вкладки «Сценарии» снимает мультивыбор (по аналогии с целями).
  if (name !== "scenarios") state.scenarioSelection.clear();
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === name;
    b.classList.toggle("bg-panel2", active);
    b.classList.toggle("text-white", active);
    b.classList.toggle("text-slate-400", !active);
  });
  $("#tab-traffic").classList.toggle("hidden", name !== "traffic");
  $("#tab-scenarios").classList.toggle("hidden", name !== "scenarios");
  $("#tab-targets").classList.toggle("hidden", name !== "targets");
  $("#tab-templates").classList.toggle("hidden", name !== "templates");
  $("#tab-help").classList.toggle("hidden", name !== "help");
  if (name === "traffic" && _tabCallbacks.traffic) _tabCallbacks.traffic();
  if (name === "scenarios" && _tabCallbacks.scenarios) _tabCallbacks.scenarios();
  if (name === "targets" && _tabCallbacks.targets) _tabCallbacks.targets();
  if (name === "templates" && _tabCallbacks.templates) _tabCallbacks.templates();
}

export function setWsStatus(connected) {
  state.wsConnected = connected;
  const dot = $("#wsDot");
  const label = $("#wsStatus");
  dot.className = `w-2.5 h-2.5 rounded-full ${connected ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`;
  // Состояние канала объясняем подсказкой на точке, а не постоянной подписью в шапке.
  dot.setAttribute("title", connected ? t("status.live") : t("status.reconnecting"));
  if (connected) {
    // Подключено — оставляем только зелёный индикатор, без текста (чище визуально).
    label.textContent = "";
    label.className = "hidden";
  } else {
    // Связь потеряна — подпись полезна: идёт автопереподключение.
    label.textContent = t("status.reconnecting");
    label.className = "text-red-400";
  }
}
