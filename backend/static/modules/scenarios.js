/* ES module: вкладка «Сценарии» — экран S1 (список) и механика toggle (UX §4, §6),
 * экран S2 — модал-редактор сценария: создание/правка/whole-document сохранение
 * с черновиком правил и dirty-guard (UX §5, TASK-08). */

import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import {
  $, el, esc, toast, nameBadge, confirmDialog, prettyJSON, dirLabel, dirOptions,
  KIND_BADGE, KIND_LABEL, skeletonRows, iconBtn,
  ruleEditor, renderFieldsInto, flatten,
} from "./utils.js";
import { loadTargets } from "./targets.js";
import { ruleForm, readRuleFormFields, ruleFormDraftError } from "./ruleForm.js";
import {
  normalizeDraftRule, mergeDraftEdit, draftOverriddenRules, isDraftOverridden,
  hasTrafficForSocket, ruleBadgeState, templateMessageOptions, ruleFormDraft,
} from "./rulesCore.js";
import { loadScenarioSections } from "./scenarioSectionsApi.js";
import { orderSectionsTree } from "./scenarioSectionsCore.js";
import { sectionOptionsHtml } from "./sectionTreeUi.js";
import {
  initScenarioSections, renderScenarioGroups, scenarioDragHandleHtml,
  appendScenarioKbdHint, deferScenarioRerenderIfDragging, exitScenarioSectionRenameMode,
  syncScenarioSectionParentSelect,
} from "./scenarioSections.js";
import {
  initScenariosMass, scenarioSelectCheckbox, syncScenarioSelectionUI,
  pruneScenarioSelectionState,
} from "./scenariosMass.js";

// DI (паттерн targetsRename.js): scenarioSections.js НЕ импортирует этот модуль,
// функции представления инжектируются здесь на уровне модуля (hoisted). Ребро
// графа ровно одно: scenarios.js → scenarioSections.js (2.2.0, секции сценариев).
initScenarioSections({
  loadScenariosView,
  rerenderScenariosList: renderScenariosList,
  renderScenarioCard: scenarioRow,
  openScenarioEditor,
});
// 2.6.0: мультивыбор и клонирование сценариев (образец targetsMass.js).
initScenariosMass({ loadScenariosView });

// Переходные бейджи «применяется…» после активации (UX §6.1.2): id → таймер.
const applyingTimers = new Map();
// Запросы toggle в полёте (оптимистичный pending, UX §6.1): id → целевой статус.
const pendingToggles = new Map();

// ---------------------------------------------------------------------------
// Компонент Switch (UX §6.3): нативный checkbox + Tailwind peer-стили.
// Состояния: off / on / pending (disabled + пульсация) / disabled.
// Переиспользуемая фабрика (список строк и шапка редактора — TASK-08).
// ---------------------------------------------------------------------------
export function scenarioSwitch({ checked = false, pending = false, disabled = false, title = "", ariaLabel = "", onChange = null } = {}) {
  // Зона клика 44×28px ≥ 36×28 (UX §6.3); трек 36×20 центрирован внутри.
  const label = el("label", "relative inline-flex items-center justify-center w-11 h-7 select-none " +
    (disabled ? "opacity-40 cursor-not-allowed" : "cursor-pointer"));
  if (title) label.title = title;

  // Реальный checkbox: фокус с клавиатуры, переключение пробелом (UX §8).
  const input = el("input");
  input.type = "checkbox";
  input.className = "peer sr-only";
  input.checked = checked;
  input.disabled = disabled || pending;
  if (ariaLabel) input.setAttribute("aria-label", ariaLabel);

  // Трек: OFF — slate, ON — emerald; клавиатурный фокус виден на треке.
  const track = el("span", "relative w-9 h-5 rounded-full border transition-colors duration-150 " +
    "bg-slate-600/40 border-edge peer-checked:bg-emerald-600/80 peer-checked:border-emerald-500 " +
    "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-sky-500" +
    (pending ? " opacity-60 animate-pulse" : ""));

  // Ползунок 14px: OFF — слева (2px от трека), ON — сдвиг translate-x-4 (16px).
  const knob = el("span", "pointer-events-none absolute top-1/2 left-[7px] -translate-y-1/2 w-3.5 h-3.5 rounded-full " +
    "bg-slate-300 transition-transform duration-150 peer-checked:translate-x-4 peer-checked:bg-white");

  label.append(input, track, knob);
  label.switchInput = input; // доступ к чекбоксу (шапка редактора, TASK-08)

  // Клик по тумблеру не всплывает до строки (не открывает редактор, UX §4.4).
  label.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("change", (e) => {
    e.stopPropagation();
    if (onChange) onChange(e.target.checked);
  });
  return label;
}

// ---------------------------------------------------------------------------
// Статус-бейдж сценария: active / inactive / applying (переходный, UX §6.1.2).
// ---------------------------------------------------------------------------
function statusBadge(s) {
  if (s.status === "active") {
    if (applyingTimers.has(s.id)) {
      return el("span", "px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs whitespace-nowrap", esc(t("scen.applying")));
    }
    return el("span", "px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-xs whitespace-nowrap", esc(t("scen.statusActive")));
  }
  return el("span", "px-1.5 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs whitespace-nowrap", esc(t("scen.statusInactive")));
}

// ---------------------------------------------------------------------------
// Строка сценария (компонент ScenarioRow, UX §4.4)
// ---------------------------------------------------------------------------
function scenarioRow(s) {
  const active = s.status === "active";
  const pendingTarget = pendingToggles.get(s.id); // undefined | "active" | "inactive"
  // Активная строка выделена рамкой (UX §4.4); порядок строк не меняется.
  const row = el("div", `bg-panel2 border ${active ? "border-emerald-500/40" : "border-edge"} rounded-md px-3 py-2 cursor-pointer hover:border-slate-500 transition-colors`);
  row.dataset.scenId = String(s.id); // якорь DnD и возврата фокуса (2.2.0)

  // 2.6.1: карточка сценария — ОДНА строка: слева выбор/статус/имя/описание,
  // справа бейджи, счётчик правил и контролы (тумблер ✎ ✕) в конце строки.
  // Описание усекается (`flex-1 min-w-0 truncate`), поэтому строка не переносится.
  const line = el("div", "flex items-center gap-2 min-w-0");
  // 2.6.0: чекбокс мультивыбора (клик не открывает редактор и не запускает DnD).
  line.appendChild(scenarioSelectCheckbox(s));
  // Ручка ⠿ — только при наличии секций: плоский список остаётся прежним.
  if (state.scenarioSections.length > 0) {
    line.insertAdjacentHTML("beforeend", scenarioDragHandleHtml(s));
  }
  line.appendChild(statusBadge(s));
  const name = el("span", "text-sm font-medium text-white truncate max-w-[220px] min-w-0");
  name.textContent = s.name; // безопасный рендер пользовательского текста (арх. §11)
  name.title = s.name;
  line.appendChild(name);

  // Описание — в той же строке, усекается; без него распорка держит правую
  // группу у правого края.
  if (s.description) {
    const desc = el("div", "flex-1 min-w-0 text-xs text-slate-500 truncate");
    desc.textContent = s.description; // безопасный рендер (арх. §11)
    desc.title = s.description;
    line.appendChild(desc);
  } else {
    line.appendChild(el("div", "flex-1"));
  }

  const right = el("span", "ml-auto flex items-center gap-2 min-w-0");
  const tgt = state.targetsByName[s.socket];
  if (tgt) {
    const kind = tgt.kind || "ws";
    const tBadge = el("span", `px-2 py-0.5 rounded border text-xs font-medium truncate max-w-[160px] min-w-0 ${nameBadge(s.socket)}`);
    tBadge.textContent = s.socket;
    tBadge.title = s.socket;
    const kBadge = el("span", `px-1.5 py-0.5 rounded border text-xs shrink-0 ${KIND_BADGE[kind] || KIND_BADGE.ws}`);
    kBadge.textContent = KIND_LABEL[kind] || "WS";
    right.append(tBadge, kBadge);
  } else {
    // Зарезервировано (PR-05): в норме недостижимо — удаление цели каскадно
    // удаляет её сценарии (R-Q3); бейдж без QA-покрытия.
    const miss = el("span", "px-1.5 py-0.5 rounded border text-xs bg-amber-500/15 text-amber-300 border-amber-500/40");
    miss.textContent = t("scen.targetMissing");
    miss.title = s.socket;
    right.appendChild(miss);
  }
  right.appendChild(el("span", "text-xs text-slate-500 whitespace-nowrap shrink-0", esc(t("scen.rulesCount", { n: s.rules_count }))));
  line.appendChild(right);

  const controls = el("div", "flex items-center gap-1 shrink-0");
  // Тумблер отражает статус; при запросе в полёте — целевое положение + pending.
  const checked = pendingTarget ? pendingTarget === "active" : active;
  controls.appendChild(scenarioSwitch({
    checked,
    pending: !!pendingTarget,
    title: t(checked ? "scen.deactivateTitle" : "scen.activateTitle"),
    ariaLabel: `${s.name} — ${t(checked ? "scen.deactivateTitle" : "scen.activateTitle")}`,
    onChange: (wantActive) => toggleScenario(s, wantActive),
  }));

  const editBtn = el("button", "w-7 text-center text-sky-400/80 hover:text-sky-300 px-1", "✎");
  editBtn.title = t("scen.editTitle");
  editBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openScenarioEditor(s.id);
  });

  const delBtn = el("button", "w-7 text-center text-red-400/80 hover:text-red-400 px-1", "✕");
  delBtn.title = t("scen.deleteTitle");
  delBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    deleteScenario(s);
  });

  controls.append(editBtn, delBtn);
  line.appendChild(controls);
  row.appendChild(line);

  // Клик по телу строки (вне контролов) → редактор (паттерн ruleRow, UX §4.4).
  row.addEventListener("click", (e) => {
    if (e.target.closest("input,button,select,label,a,[data-scen-drag-handle]")) return;
    openScenarioEditor(s.id);
  });
  return row;
}

// ---------------------------------------------------------------------------
// Механика activate/deactivate (UX §6.1)
// ---------------------------------------------------------------------------
async function toggleScenario(s, wantActive) {
  // Оптимистичный pending: чекбокс уже переключён пользовелем — фиксируем
  // целевое положение, блокируем контрол до ответа и перерисовываем строку.
  pendingToggles.set(s.id, wantActive ? "active" : "inactive");
  rerenderScenarioViews(s.id);
  try {
    const res = await api(`/api/scenarios/${s.id}/${wantActive ? "activate" : "deactivate"}`, { method: "POST" });
    s.status = res && res.status ? res.status : (wantActive ? "active" : "inactive");
    if (s.status === "active") {
      // Тост обязательно с подсказкой о задержке применения 2–3 с (риск R7).
      toast(t("scen.activated", { name: s.name }));
      // Переходный бейдж «применяется…» ~3 с (локальный setTimeout, без polling).
      const prev = applyingTimers.get(s.id);
      if (prev) clearTimeout(prev);
      applyingTimers.set(s.id, setTimeout(() => {
        applyingTimers.delete(s.id);
        rerenderScenarioViews(s.id);
      }, 3000));
    } else {
      toast(t("scen.deactivated", { name: s.name }), "info");
      const prev = applyingTimers.get(s.id);
      if (prev) { clearTimeout(prev); applyingTimers.delete(s.id); }
    }
  } catch (e) {
    // Ошибка: статус в данных не менялся — откат положения тумблера (UX §6.1.4).
    toast(e.message, "err");
    if (e.status === 404) {
      // Список устарел (сценарий удалён вне UI) — перезагрузка (UX §6.1.6).
      pendingToggles.delete(s.id);
      loadScenariosView();
      return;
    }
  }
  pendingToggles.delete(s.id);
  rerenderScenarioViews(s.id); // banner ≥2 активных пересчитывается после каждого toggle
}

// Удаление сценария: только через confirmDialog (UX F4).
async function deleteScenario(s) {
  if (!(await confirmDialog(t("scen.deleteConfirm", { name: s.name })))) return;
  try {
    await api(`/api/scenarios/${s.id}`, { method: "DELETE" });
    const timer = applyingTimers.get(s.id);
    if (timer) { clearTimeout(timer); applyingTimers.delete(s.id); }
    // 2.6.0: удалённый сценарий убирается из выбора до перезагрузки списка.
    state.scenarioSelection.delete(s.id);
    toast(t("scen.deleted", { name: s.name }));
    loadScenariosView(); // после успеха список перезагружается
  } catch (e) {
    toast(e.message, "err");
  }
}

// ---------------------------------------------------------------------------
// Banner ≥ 2 активных сценариев (UX §4.3): янтарный паттерн rule.conflictWarning.
// ---------------------------------------------------------------------------
function renderBanner(activeCount) {
  const wrap = $("#scenBannerWrap");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (activeCount < 2) return;
  const banner = el("div", "flex flex-wrap items-center gap-2 bg-amber-500/10 border border-amber-500/40 rounded-md px-3 py-2 text-sm mb-4");
  banner.appendChild(el("span", "text-amber-300", `⚠ ${esc(t("scen.activeBanner", { n: activeCount }))}`));
  wrap.appendChild(banner);
}

// ---------------------------------------------------------------------------
// Отрисовка списка из state.scenarios (без запроса; порядок = порядок API).
// ---------------------------------------------------------------------------
export function renderScenariosList() {
  const panel = $("#scenariosPanel");
  if (!panel) return;
  // R6: перерисовка во время drag запрещена — флаг исполнится в dragend.
  if (deferScenarioRerenderIfDragging()) return;
  // Фильтр по цели (R-Q4): «→ Сценарии» из таблицы целей ставит
  // state.scenFilterSocket; пустое значение — все сценарии.
  const filter = state.scenFilterSocket || "";
  const items = filter
    ? (state.scenarios || []).filter((s) => s.socket === filter)
    : (state.scenarios || []);
  renderBanner(items.filter((s) => s.status === "active").length);
  panel.innerHTML = "";
  const card = el("div", "bg-panel border border-edge rounded-lg p-4");
  if (!items.length) {
    const empty = el("div", "text-center text-slate-500 py-20");
    if (filter) {
      // Цель выбрана, но сценариев у неё нет — empty state фильтра + сброс.
      empty.innerHTML = `<div class="text-4xl mb-2">🎬</div>
        <div>${esc(t("scen.filterEmpty", { name: filter }))}</div>`;
      const clear = el("button", "mt-4 px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300 text-sm", esc(t("scen.filterClear")));
      clear.addEventListener("click", () => {
        state.scenFilterSocket = "";
        const sel = $("#scenFilterSocket");
        if (sel) sel.value = "";
        renderScenariosList();
      });
      empty.appendChild(clear);
    } else {
      // Empty state (UX §4.5): иконка + заголовок + подсказка + CTA.
      empty.innerHTML = `<div class="text-4xl mb-2">🎬</div>
        <div>${esc(t("empty.noScenarios"))}</div>
        <div class="text-xs text-slate-600 mt-1">${esc(t("empty.noScenariosHint"))}</div>`;
      const cta = el("button", "mt-4 px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-sm", esc(t("scen.new")));
      cta.addEventListener("click", () => openScenarioEditor(null));
      empty.appendChild(cta);
    }
    card.appendChild(empty);
  } else if (state.scenarioSections.length > 0) {
    // Группировка по секциям (2.2.0): N+1 групп, карточки — те же scenarioRow.
    renderScenarioGroups(card, items);
  } else {
    const list = el("div", "space-y-2");
    for (const s of items) list.appendChild(scenarioRow(s));
    card.appendChild(list);
  }
  panel.appendChild(card);
  // Клавиатурная подсказка — одна на список, только когда есть ручки ⠿.
  if (state.scenarioSections.length > 0 && items.length) appendScenarioKbdHint(panel);
  // 2.6.0: панель массовых действий — первым ребёнком панели, до карточки.
  syncScenarioSelectionUI();
}

// ---------------------------------------------------------------------------
// Экран S1: загрузка списка и состояния loading/empty/error/data (UX §4.5).
// ---------------------------------------------------------------------------
export async function loadScenariosView() {
  const panel = $("#scenariosPanel");
  if (!panel) return;
  // R6: даже загрузка заменяет панель скелетоном — во время drag откладывается.
  if (deferScenarioRerenderIfDragging()) return;
  renderBanner(0);
  const card = el("div", "bg-panel border border-edge rounded-lg p-4");
  card.innerHTML = skeletonRows(3); // loading: skeleton внутри панельного контейнера
  panel.innerHTML = "";
  panel.appendChild(card);
  try {
    await loadTargets(); // свежие цели для nameBadge/KIND_BADGE и #scenFilterSocket
    // Шаблоны нужны редактору сценария («+ из шаблона», R-Q6) — грузятся вместе
    // со списком, чтобы панель не зависела от посещения вкладки «Шаблоны».
    const [scenarios, messages, sections] = await Promise.all([
      api("/api/scenarios"),
      api("/api/messages"),
      loadScenarioSections(),
    ]);
    state.scenarios = scenarios;
    state.messagesData = messages;
    state.scenarioSections = sections;
    // 2.6.0: выбор чистится от исчезнувших сценариев (перезагрузка списка).
    pruneScenarioSelectionState(scenarios);
    // 2.4.0: селект родителя в форме секции синхронизируется после загрузки
    // (выбор сохраняется, если секция ещё существует — как в targets.js).
    syncScenarioSectionParentSelect();
    // Полная перерисовка из сети: режим переименования не переживает её.
    exitScenarioSectionRenameMode();
    renderScenariosList();
  } catch (e) {
    state.scenarios = [];
    pruneScenarioSelectionState([]);
    renderBanner(0);
    card.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadScenariosView()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
  // Открытый модал редактора перерисовывается при смене языка: весь текст —
  // i18n-ключи, черновик сохранён в состоянии editor (UX §12.2 п.7).
  if (editor.open) buildModal();
}

// ===========================================================================
// Экран S2: модал-редактор сценария (UX §5, TASK-08).
// Один модал на режимы new/edit: Общие + Цель + черновик правил преобразования,
// whole-document сохранение, dirty-guard, горячие клавиши, фокус-ловушка.
// ===========================================================================

// Классы полей форм модала (UX §5.3).
const FIELD_CLS = "bg-panel border border-edge rounded px-2 py-1.5 text-sm text-slate-200 w-full";

// Состояние редактора (локальный черновик; порядок rules = order_index).
const editor = {
  open: false,          // модал открыт
  id: null,             // null = режим new
  originalName: "",     // имя на момент открытия (заголовок edit-режима)
  status: "inactive",   // статус сценария (edit-режим)
  name: "",
  description: "",
  socket: "",           // "" = цель не выбрана
  sectionId: null,      // секция сценария (null = «Без секции», 2.2.0)
  rules: [],            // черновик правил (объекты в формате ruleForm-payload)
  dirty: false,         // есть несохранённые изменения (UX §5.8)
  saving: false,        // запрос сохранения в полёте (UX §5.9)
  editingRule: null,    // правило черновика, раскрытое в форме правки (ссылка)
  addFormOpen: false,   // раскрыта форма добавления правила
  tplOpen: false,       // раскрыта панель «+ из шаблона» (R-Q6)
  tplMsgId: "",         // id выбранного шаблона ("" = не выбран)
};
let overlayEl = null;        // оверлей модала (создаётся один раз, паттерн #confirmOverlay)
let confirmingClose = false; // guard от повторного confirm (Esc поверх диалога)

// ---------------------------------------------------------------------------
// Оверлей и каркас модала
// ---------------------------------------------------------------------------
function ensureOverlay() {
  if (overlayEl) return;
  // Паттерн #confirmOverlay (UX §5.1): тёмный оверлей + blur; z-40 — ниже
  // тостов (z-50) и confirm-диалога (z-100). Панель крупнее confirm (UX §5.2).
  overlayEl = el("div", "fixed inset-0 z-40 hidden items-center justify-center p-4");
  overlayEl.style.background = "rgba(0,0,0,0.55)";
  overlayEl.style.backdropFilter = "blur(4px)";
  const panel = el("div", "bg-panel2 border border-edge rounded-xl shadow-[0_20px_60px_rgba(0,0,0,0.5)] " +
    "max-w-3xl w-full max-h-[85vh] flex flex-col fade-in");
  panel.dataset.scenPanel = "1";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  overlayEl.appendChild(panel);
  document.body.appendChild(overlayEl);
  // Клик вне панели = попытка закрыть с dirty-guard (UX §5.6/§5.8).
  overlayEl.addEventListener("click", (e) => {
    if (e.target === overlayEl) tryCloseEditor();
  });
}

// ---------------------------------------------------------------------------
// Открытие/закрытие
// ---------------------------------------------------------------------------
// id — открыть существующий сценарий (клик по строке/✎); null — «+ Новый».
// prefill — опциональный объект предзаполнения { name?, socket?, draftRules? }:
// задел UX §11.1 «Create scenario from event» (Phase 3); в MVP из UI не вызывается.
export async function openScenarioEditor(id = null, prefill = null) {
  if (editor.open) return;
  ensureOverlay();
  if (id == null) {
    resetEditor();
    // Prefill-задел (UX §11.1): имя/цель/черновик правил из будущего источника.
    if (prefill && typeof prefill === "object") {
      if (prefill.name) editor.name = String(prefill.name);
      if (prefill.socket) editor.socket = String(prefill.socket);
      if (prefill.sectionId != null) editor.sectionId = Number(prefill.sectionId);
      if (Array.isArray(prefill.draftRules)) editor.rules = prefill.draftRules.map(normalizeDraftRule);
    }
    showEditor();
    // Режим new: фокус на поле имени (UX §8).
    const nameInput = overlayEl.querySelector("[data-scen-name]");
    if (nameInput) nameInput.focus();
    return;
  }
  // Режим edit: модал не открывать до ответа GET (UX §5.9); ошибка → тост,
  // модал не открывается, список остаётся как был.
  let detail;
  try {
    detail = await api(`/api/scenarios/${id}`);
  } catch (e) {
    toast(e.message, "err");
    return;
  }
  if (editor.open) return; // защита от гонки (модал открыли, пока шёл запрос)
  resetEditor();
  editor.id = detail.id;
  editor.originalName = detail.name;
  editor.name = detail.name;
  editor.description = detail.description || "";
  editor.socket = detail.socket;
  editor.sectionId = detail.section_id ?? null;
  editor.status = detail.status || "inactive";
  editor.rules = rulesFromDetail(detail);
  showEditor();
  // Режим edit: фокус на кнопке закрытия (UX §8, PR-04).
  const closeBtn = overlayEl.querySelector("[data-scen-close]");
  if (closeBtn) closeBtn.focus();
}

function resetEditor() {
  Object.assign(editor, {
    open: false, id: null, originalName: "", status: "inactive",
    name: "", description: "", socket: "", sectionId: null, rules: [],
    dirty: false, saving: false, editingRule: null, addFormOpen: false,
    tplOpen: false, tplMsgId: "",
  });
}

// Правила сценария → черновик: порядок order_index, диагностика сохраняется
// (normalizeDraftRule из rulesCore.js). Единый источник для открытия редактора
// и пересинхронизации после generate-rules.
function rulesFromDetail(detail) {
  return [...(detail.rules || [])]
    .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
    .map(normalizeDraftRule);
}

function showEditor() {
  editor.open = true;
  overlayEl.classList.remove("hidden");
  overlayEl.classList.add("flex");
  document.addEventListener("keydown", onEditorKeydown);
  buildModal();
}

function closeEditor() {
  if (!editor.open && overlayEl && overlayEl.classList.contains("hidden")) {
    resetEditor();
    return;
  }
  editor.open = false;
  document.removeEventListener("keydown", onEditorKeydown);
  if (overlayEl) {
    overlayEl.classList.add("hidden");
    overlayEl.classList.remove("flex");
  }
  resetEditor();
}

// Любая попытка закрыть модал (✕ / Отмена / Esc / клик по оверлею) — с
// dirty-guard (UX §5.8): «Отмена» = остаться, «Подтвердить» = потерять черновик.
async function tryCloseEditor(afterClose = null) {
  if (!editor.open || confirmingClose) return;
  if (editor.dirty) {
    confirmingClose = true;
    let ok = false;
    try {
      ok = await confirmDialog(t("scen.unsavedConfirm"));
    } finally {
      confirmingClose = false;
    }
    if (!ok) return;
  }
  closeEditor();
  if (afterClose) afterClose();
}

// «↗ Создать цель» (UX §5.4): закрыть модал (с guard) и перейти на вкладку
// «Цели» — паттерн conn.createTarget из traffic.js (событие wti:createTarget).
function goToTargets() {
  tryCloseEditor(() => {
    document.dispatchEvent(new CustomEvent("wti:createTarget", { detail: {} }));
  });
}

// ---------------------------------------------------------------------------
// Горячие клавиши и фокус (UX §5.6, §5.8, §8)
// ---------------------------------------------------------------------------
function onEditorKeydown(e) {
  if (!editor.open) return;
  if (e.key === "Escape") {
    e.preventDefault();
    tryCloseEditor();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    saveScenario();
    return;
  }
  if (e.key === "Tab") trapEditorFocus(e);
}

// Простая фокус-ловушка: Tab не уходит за пределы панели модала (UX §8).
function trapEditorFocus(e) {
  const panel = overlayEl && overlayEl.querySelector("[data-scen-panel]");
  if (!panel) return;
  const focusables = Array.from(
    panel.querySelectorAll('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')
  ).filter((n) => !n.disabled && n.offsetParent !== null);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// ---------------------------------------------------------------------------
// Построение панели модала (полная перестройка из состояния editor:
// открытие, смена языка, структурные изменения)
// ---------------------------------------------------------------------------
function buildModal() {
  if (!overlayEl) return;
  const panel = overlayEl.querySelector("[data-scen-panel]");
  panel.innerHTML = "";
  panel.append(buildHeader(), buildBody(), buildFooter());
  renderTargetHint();
  // Секция правил рисуется СРАЗУ: buildBody только создаёт пустые контейнеры.
  // Без этого черновик не виден до первого клика («+ Добавить», смена цели),
  // а при смене языка открытый редактор терял список правил. В 2.0.0 редактор
  // сценария — единственное место, где правила видны и правятся.
  renderRulesSection();
}

// --- Шапка: заголовок, статус-бейдж + тумблер (edit-режим), ✕ ---
function buildHeader() {
  const header = el("div", "flex items-center gap-3 px-5 py-3 border-b border-edge");
  header.dataset.scenHeader = "1";
  renderHeaderInto(header);
  return header;
}

function renderHeaderInto(header) {
  header.innerHTML = "";
  const title = el("h2", "text-base font-semibold text-white truncate");
  title.textContent = editor.id == null
    ? t("scen.editorNew")
    : t("scen.editorEdit", { name: editor.originalName || editor.name });
  header.appendChild(title);

  if (editor.id != null) {
    // Статус — из данных списка (единый источник со строкой списка).
    const item = (state.scenarios || []).find((s) => s.id === editor.id);
    const status = item ? item.status : editor.status;
    header.appendChild(statusBadge({ id: editor.id, status }));
    const pendingTarget = pendingToggles.get(editor.id);
    const checked = pendingTarget ? pendingTarget === "active" : status === "active";
    // Тумблер в шапке — тот же Switch (TASK-07); при dirty заблокирован:
    // активация применяется только к сохранённому состоянию (UX §5.8).
    header.appendChild(scenarioSwitch({
      checked,
      pending: !!pendingTarget,
      disabled: editor.dirty,
      title: editor.dirty ? t("scen.saveToActivate") : t(checked ? "scen.deactivateTitle" : "scen.activateTitle"),
      ariaLabel: `${editor.originalName || editor.name} — ${t(checked ? "scen.deactivateTitle" : "scen.activateTitle")}`,
      onChange: (wantActive) => {
        const it = (state.scenarios || []).find((s) => s.id === editor.id);
        if (it) toggleScenario(it, wantActive);
      },
    }));
  }

  const closeBtn = el("button", "ml-auto w-7 text-center text-slate-400 hover:text-white px-1", "✕");
  closeBtn.dataset.scenClose = "1";
  closeBtn.type = "button";
  closeBtn.title = t("scen.closeTitle");
  closeBtn.addEventListener("click", () => tryCloseEditor());
  header.appendChild(closeBtn);
}

function renderEditorHeader() {
  if (!editor.open || !overlayEl) return;
  const header = overlayEl.querySelector("[data-scen-header]");
  if (header) renderHeaderInto(header);
}

// --- Тело модала: секции Общие / Цель / Правила преобразования ---
function buildBody() {
  const body = el("div", "overflow-y-auto p-5 space-y-5");

  // --- Секция «Общие» (UX §5.3): имя* + описание ---
  const general = el("div");
  general.appendChild(sectionCaption(t("scen.general")));
  const grid = el("div", "grid grid-cols-[120px_1fr] gap-3 items-center mt-2");

  const nameLbl = el("label", "text-xs text-slate-500");
  nameLbl.textContent = `${t("scen.name")} *`;
  nameLbl.setAttribute("for", "scenName");
  const nameWrap = el("div");
  const nameInput = el("input", FIELD_CLS);
  nameInput.id = "scenName";
  nameInput.dataset.scenName = "1";
  nameInput.placeholder = t("scen.namePh");
  nameInput.value = editor.name;
  const nameErr = el("div", "hidden text-xs text-red-400 mt-1");
  nameErr.dataset.nameErr = "1";
  nameWrap.append(nameInput, nameErr);
  nameInput.addEventListener("input", () => {
    editor.name = nameInput.value;
    clearInlineError(nameInput, nameErr);
    markDirty();
  });

  const descLbl = el("label", "text-xs text-slate-500");
  descLbl.textContent = t("scen.description");
  descLbl.setAttribute("for", "scenDesc");
  const descTa = el("textarea", FIELD_CLS);
  descTa.id = "scenDesc";
  descTa.rows = 2;
  descTa.placeholder = t("scen.descriptionPh");
  descTa.value = editor.description;
  descTa.addEventListener("input", () => {
    editor.description = descTa.value;
    markDirty();
  });

  grid.append(nameLbl, nameWrap, descLbl, descTa);
  general.appendChild(grid);
  body.appendChild(general);

  // --- Секция «Цель» (UX §5.4) ---
  const targetSec = el("div");
  targetSec.appendChild(sectionCaption(t("scen.targetLabel")));
  if (!state.targets.length) {
    // Ветка «целей нет»: пояснение + ссылка на вкладку «Цели».
    targetSec.appendChild(el("div", "mt-2 text-sm text-slate-500", esc(t("scen.noTargets"))));
    const goBtn = el("button", "mt-2 text-sm px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300", esc(t("scen.goToTargets")));
    goBtn.type = "button";
    goBtn.addEventListener("click", goToTargets);
    targetSec.appendChild(goBtn);
  } else {
    // Формат опций — targetOption из targets.js: {socket} · {WS|HTTP}.
    const sel = el("select", "mt-2 " + FIELD_CLS);
    sel.dataset.scenTarget = "1";
    sel.innerHTML = `<option value="">${esc(t("scen.targetOpt"))}</option>` +
      state.targets.map((tg) =>
        `<option value="${esc(tg.socket)}">${esc(tg.socket)} · ${esc(KIND_LABEL[tg.kind || "ws"] || "WS")}</option>`
      ).join("");
    sel.value = editor.socket;
    const hint = el("div", "text-xs text-slate-600 mt-1");
    hint.dataset.targetHint = "1";
    const err = el("div", "hidden text-xs text-red-400 mt-1");
    err.dataset.targetErr = "1";
    sel.addEventListener("change", () => {
      editor.socket = sel.value;
      clearInlineError(sel, err);
      markDirty();
      renderTargetHint();
      // Смена цели обновляет опции направления в открытой форме правила
      // (UX §5.4, паттерн #msgSocket из app.js) и подписи в строках черновика.
      syncDraftFormDirections();
      renderRulesList();
      // Опции селекта шаблонов зависят от цели — выбор сбрасывается.
      resetTemplateSelection();
    });
    targetSec.append(sel, hint, err);
  }
  body.appendChild(targetSec);

  // --- Селект «Секция» (2.2.0): только при наличии секций; клавиатурный
  // эквивалент drag&drop (scen.section.dragKbdHint). Паттерн селекта цели. ---
  if (state.scenarioSections.length > 0) {
    const secSec = el("div");
    secSec.appendChild(sectionCaption(t("targets.section.colName")));
    const secSel = el("select", "mt-2 " + FIELD_CLS);
    secSel.dataset.scenSection = "1";
    // 2.4.0: опции — дерево секций DFS с отступом по глубине.
    secSel.innerHTML = sectionOptionsHtml(orderSectionsTree(state.scenarioSections), editor.sectionId, t("targets.section.noneOption"));
    const wanted = editor.sectionId == null ? "" : String(editor.sectionId);
    secSel.value = wanted;
    // Секцию удалили, пока модал открыт (другая вкладка) — fallback «Без секции».
    if (secSel.value !== wanted) editor.sectionId = null;
    const secTitle = t("scen.section.selectTitle", { name: editor.name || "—" });
    secSel.title = secTitle;
    secSel.setAttribute("aria-label", secTitle);
    secSel.addEventListener("change", () => {
      editor.sectionId = secSel.value === "" ? null : Number(secSel.value);
      markDirty();
    });
    secSec.appendChild(secSel);
    body.appendChild(secSec);
  }

  // --- Секция «Правила преобразования» (UX §5.5) ---
  const rulesSec = el("div");
  rulesSec.appendChild(sectionCaption(t("scen.rulesSection")));
  rulesSec.appendChild(el("div", "text-xs text-slate-600 mt-1", esc(t("scen.orderTitle"))));
  const listWrap = el("div", "mt-2 space-y-2");
  listWrap.dataset.scenRules = "1";
  const bannerWrap = el("div");
  bannerWrap.dataset.scenConflict = "1";
  const btnRow = el("div", "mt-2 flex flex-wrap items-center gap-2");
  const addBtn = el("button", "text-sm px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300", esc(t("scen.addRule")));
  addBtn.type = "button";
  addBtn.addEventListener("click", () => {
    editor.addFormOpen = true;
    editor.editingRule = null; // одна форма правила за раз
    editor.tplOpen = false;
    renderRulesSection();
    const typeSel = overlayEl.querySelector('[data-scen-addform] [name="rule_type"]');
    if (typeSel) typeSel.focus();
  });
  // «+ из шаблона» (R-Q6): генерация set_path/set_body внутри ЭТОГО сценария.
  const tplBtn = el("button", "text-sm px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300", esc(t("scen.fromTemplate")));
  tplBtn.type = "button";
  tplBtn.addEventListener("click", () => {
    editor.tplOpen = !editor.tplOpen;
    if (editor.tplOpen) { editor.addFormOpen = false; editor.editingRule = null; }
    renderRulesSection();
  });
  btnRow.append(addBtn, tplBtn);
  const addFormWrap = el("div");
  addFormWrap.dataset.scenAddform = "1";
  const tplWrap = el("div");
  tplWrap.dataset.scenTpl = "1";
  rulesSec.append(listWrap, bannerWrap, btnRow, addFormWrap, tplWrap);
  body.appendChild(rulesSec);

  return body;
}

// Подпись секции — паттерн заголовков rules.js (UX §1).
function sectionCaption(text) {
  return el("div", "text-[10px] uppercase tracking-wider text-slate-500", esc(text));
}

// --- Футер (UX §5.6): dirty-индикатор, Отмена, Сохранить ---
function buildFooter() {
  const footer = el("div", "flex items-center gap-3 px-5 py-3 border-t border-edge");
  footer.dataset.scenFooter = "1";
  renderFooterInto(footer);
  return footer;
}

function renderFooterInto(footer) {
  footer.innerHTML = "";
  const dirty = el("span", "text-xs text-amber-300" + (editor.dirty ? "" : " hidden"), esc(t("scen.dirty")));
  dirty.dataset.scenDirty = "1";
  const right = el("div", "ml-auto flex items-center gap-2");
  const cancelBtn = el("button", "px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-slate-500 text-sm text-slate-300", esc(t("common.cancel")));
  cancelBtn.type = "button";
  cancelBtn.addEventListener("click", () => tryCloseEditor());
  // «Сохранить» disabled на время запроса; label — scen.saving (UX §5.6/§5.7).
  const saveBtn = el("button", "px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-sm disabled:opacity-60 disabled:cursor-not-allowed",
    esc(editor.saving ? t("scen.saving") : t("scen.save")));
  saveBtn.type = "button";
  saveBtn.dataset.scenSave = "1";
  saveBtn.disabled = editor.saving;
  saveBtn.addEventListener("click", saveScenario);
  right.append(cancelBtn, saveBtn);
  footer.append(dirty, right);
}

function renderFooter() {
  if (!editor.open || !overlayEl) return;
  const footer = overlayEl.querySelector("[data-scen-footer]");
  if (footer) renderFooterInto(footer);
}

// ---------------------------------------------------------------------------
// Dirty-состояние и инлайн-ошибки (UX §5.7, §5.8)
// ---------------------------------------------------------------------------
function markDirty() {
  if (editor.dirty) return;
  editor.dirty = true;
  const dirtyEl = overlayEl && overlayEl.querySelector("[data-scen-dirty]");
  if (dirtyEl) dirtyEl.classList.remove("hidden");
  renderEditorHeader(); // тумблер в шапке блокируется при dirty (UX §5.8)
}

function showInlineError(input, errEl, msg) {
  input.classList.remove("border-edge");
  input.classList.add("border-red-500");
  errEl.textContent = msg; // i18n-текст, безопасный рендер
  errEl.classList.remove("hidden");
  input.focus();
}

function clearInlineError(input, errEl) {
  input.classList.remove("border-red-500");
  input.classList.add("border-edge");
  errEl.textContent = "";
  errEl.classList.add("hidden");
}

// ---------------------------------------------------------------------------
// Черновик правил: строки, banner конфликта, формы ruleForm (UX §5.5)
// ---------------------------------------------------------------------------
// Тип выбранной цели (для подписей направлений); без цели — подписи WS.
function currentKind() {
  const tg = state.targetsByName[editor.socket];
  return (tg && tg.kind) || "ws";
}

// Подсказка под селектом цели: url_match выбранной цели (+ метод для HTTP) —
// помогает убедиться, что выбрана правильная цель (UX §5.4).
function renderTargetHint() {
  const hint = overlayEl && overlayEl.querySelector("[data-target-hint]");
  if (!hint) return;
  const tg = state.targetsByName[editor.socket];
  if (!tg) {
    hint.textContent = "";
    return;
  }
  let url = tg.url_match || "";
  if ((tg.kind || "ws") === "http" && tg.method) url += ` · ${tg.method}`;
  hint.textContent = t("scen.targetHint", { url });
}

function renderRulesSection() {
  if (!editor.open || !overlayEl) return;
  renderRulesList();
  renderConflictBanner();
  renderAddForm();
  renderTemplatePanel();
}

// Список черновика: номер, тег типа, направление, описатель, вкл, ↑/↓, ✎, ✕.
function renderRulesList() {
  const listWrap = overlayEl.querySelector("[data-scen-rules]");
  if (!listWrap) return;
  listWrap.innerHTML = "";
  const kind = currentKind();
  // Трафик по цели сценария — один расчёт на список (бейдж «нет совпадений»).
  const hasTraffic = hasTrafficForSocket(state.logs, editor.socket);
  if (!editor.rules.length) {
    // Пустой черновик — текст, не блокировка: сохранение без правил допустимо.
    const empty = el("div", "text-slate-500 text-sm space-y-1");
    empty.innerHTML = `<div>${esc(t("scen.noRulesYet"))}</div>` +
      `<div class="text-xs text-slate-600">${esc(t("scen.emptyRulesHint"))}</div>`;
    listWrap.appendChild(empty);
    return;
  }
  editor.rules.forEach((rule, i) => {
    listWrap.appendChild(draftRuleRow(rule, i, kind, hasTraffic));
    if (editor.editingRule === rule) {
      // Форма правки под строкой (паттерн detail из rules.js).
      const wrap = el("div", "bg-base/60 border border-edge rounded-md px-3 py-2");
      wrap.appendChild(draftRuleEditForm(rule));
      listWrap.appendChild(wrap);
    }
  });
}

// Строка правила черновика — компактная версия ruleRow (UX §5.5) плюс
// диагностика match_count/last_match_at и бейдж перекрытия (R-Q6б).
function draftRuleRow(rule, index, kind, hasTraffic) {
  const row = el("div", "flex flex-wrap items-center gap-2 bg-panel border border-edge rounded-md px-3 py-2 text-sm");
  // Порядковый номер в квадратике (порядок = порядок применения).
  row.appendChild(el("span", "w-6 h-6 flex items-center justify-center rounded border border-edge bg-panel2 text-xs text-slate-600 tabular-nums shrink-0", String(index + 1)));
  // Тег типа (replace_value отображается как replace — формат ruleRow).
  const tag = rule.rule_type === "replace_value" ? "replace" : rule.rule_type;
  row.appendChild(el("span", "px-1.5 py-0.5 rounded bg-slate-700/50 text-slate-300 text-xs", esc(tag)));
  // Направление (бейдж dirLabel).
  row.appendChild(el("span", "px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/40 text-xs whitespace-nowrap",
    esc(dirLabel(rule.direction || "response", kind))));
  // Описатель преобразования + тип значения в скобках.
  row.appendChild(ruleDescriptor(rule));
  row.appendChild(el("span", "text-xs text-slate-500", `(${esc(rule.value_type || "string")})`));

  // Бейджи конфликта и диагностики — паритет с ruleRow вкладки «Правила».
  const overridden = isDraftOverridden(rule, editor.rules);
  if (overridden) {
    const cb = el("span", "px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs whitespace-nowrap", esc(t("rule.overridden")));
    cb.title = t("rule.conflictHint");
    row.appendChild(cb);
  }
  const badge = draftRuleBadge(rule, overridden, hasTraffic);
  if (badge) row.appendChild(badge);

  const controls = el("div", "ml-auto flex items-center gap-1");
  // Чекбокс «вкл» (rule.on): бейджи строк и banner пересчитываются.
  const onLbl = el("label", "flex items-center gap-1 text-xs text-slate-400 cursor-pointer px-1");
  const onChk = el("input");
  onChk.type = "checkbox";
  onChk.className = "accent-emerald-500";
  onChk.checked = rule.enabled !== false;
  onChk.addEventListener("change", () => {
    rule.enabled = onChk.checked;
    markDirty();
    // Бейджи зависят от enabled ВСЕХ правил черновика (set_body перекрывает
    // set_path) — перерисовывается список, как при перемещении правила.
    renderRulesList();
    renderConflictBanner();
  });
  onLbl.append(onChk, " " + t("rule.on"));
  controls.appendChild(onLbl);

  // ↑ / ↓ — перемещение в черновике; на краях кнопка disabled (UX §5.5).
  const upBtn = iconBtn("↑", t("scen.moveUp"), { disabled: index === 0 });
  upBtn.addEventListener("click", () => moveDraftRule(index, index - 1));
  const downBtn = iconBtn("↓", t("scen.moveDown"), { disabled: index === editor.rules.length - 1 });
  downBtn.addEventListener("click", () => moveDraftRule(index, index + 1));
  // ✎ — раскрыть/свернуть форму правки под строкой.
  const editBtn = iconBtn("✎", t("rule.editTitle"), { cls: "text-sky-400/80 hover:text-sky-300" });
  editBtn.addEventListener("click", () => {
    editor.editingRule = editor.editingRule === rule ? null : rule;
    if (editor.editingRule) editor.addFormOpen = false; // одна форма за раз
    renderRulesSection();
  });
  // ✕ — удалить из черновика без confirm: правило существует только в
  // несохранённом черновике (UX §5.5).
  const delBtn = iconBtn("✕", t("scen.removeRuleTitle"), { cls: "text-red-400/80 hover:text-red-400" });
  delBtn.addEventListener("click", () => {
    const idx = editor.rules.indexOf(rule);
    if (idx >= 0) editor.rules.splice(idx, 1);
    if (editor.editingRule === rule) editor.editingRule = null;
    markDirty();
    renderRulesSection();
  });

  controls.append(upBtn, downBtn, editBtn, delBtn);
  row.appendChild(controls);
  return row;
}

// Бейдж диагностики строки: состояние выбирает чистый ruleBadgeState
// (rulesCore.js), классы и тексты — здесь (BR-21). null = бейджа нет
// (перекрытое правило не показывает счётчик совпадений).
function draftRuleBadge(rule, overridden, hasTraffic) {
  const st = ruleBadgeState(rule, { overridden, hasTraffic });
  const base = "px-1.5 py-0.5 rounded border text-xs whitespace-nowrap ";
  const slate = base + "bg-slate-600/20 text-slate-400 border-slate-600/40";
  if (st.kind === "disabled") return el("span", slate, esc(t("rule.disabledBadge")));
  if (st.kind === "overridden") return null;
  if (st.kind === "matches") {
    // window.relativeTime — глобаль из traffic.js: импорт создал бы цикл
    // (traffic.js → targets.js), поэтому паритет с ruleRow.
    const last = st.last ? window.relativeTime(st.last) : "";
    return el("span", base + "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
      `● ${st.count} ${esc(t("rule.matches"))}${last ? " · " + esc(last) : ""}`);
  }
  if (st.kind === "noMatches") {
    const b = el("span", base + "bg-amber-500/15 text-amber-300 border-amber-500/40", esc(t("rule.noMatches")));
    b.title = t("rule.whyUnchanged");
    return b;
  }
  return el("span", slate, esc(t("rule.activeBadge")));
}

// Описатель преобразования — тот же формат текста, что в ruleRow (rules.js).
function ruleDescriptor(rule) {
  const rt = rule.rule_type;
  let html;
  if (rt === "set_key") {
    html = `${esc(t("rule.keyDescr"))} <b class="text-slate-200">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (rt === "set_path") {
    html = `${esc(t("rule.pathDescr"))} <b class="text-slate-200 font-mono">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (rt === "set_body") {
    const pretty = prettyJSON(String(rule.new_value || ""));
    const firstLine = pretty.split("\n")[0];
    const short = firstLine.length > 80 ? firstLine.slice(0, 80) + "…" : firstLine;
    html = `${esc(t("rule.bodyDescr"))} <code class="text-emerald-300 font-mono text-xs bg-slate-900/50 rounded px-1.5 py-0.5" title="${esc(pretty)}">${esc(short)}</code>`;
  } else {
    html = `${esc(t("rule.valueDescr"))} <b class="text-slate-200">${esc(rule.match_value)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  }
  const span = el("span", rule.enabled === false ? "opacity-60" : "");
  span.innerHTML = html;
  return span;
}

function moveDraftRule(from, to) {
  if (to < 0 || to >= editor.rules.length || from === to) return;
  const [r] = editor.rules.splice(from, 1);
  editor.rules.splice(to, 0, r);
  markDirty();
  renderRulesList(); // номера строк меняются; banner от порядка не зависит
}

// Форма правки правила черновика: ruleForm с onDraftSubmit (без API, PR-01).
function draftRuleEditForm(rule) {
  return ruleForm(editor.socket, currentKind(), rule,
    // Отмена — свернуть правку.
    () => {
      editor.editingRule = null;
      renderRulesSection();
    },
    // Сохранить — применить правку к черновику и свернуть форму. Диагностика
    // переносится ровно тогда, когда её сохранит сервер (mergeDraftEdit).
    (payload) => {
      const idx = editor.rules.indexOf(rule);
      if (idx >= 0) editor.rules[idx] = mergeDraftEdit(rule, payload);
      editor.editingRule = null;
      markDirty();
      renderRulesSection();
    });
}

// Форма добавления правила: «+ Добавить» валидирует и добавляет в черновик,
// очищает поля и остаётся открытой — можно добавить ещё (UX §5.5).
function renderAddForm() {
  const wrap = overlayEl.querySelector("[data-scen-addform]");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (!editor.addFormOpen) return;
  wrap.appendChild(ruleForm(editor.socket, currentKind(), null, null, (payload) => {
    editor.rules.push(normalizeDraftRule(payload));
    markDirty();
    renderRulesSection(); // секция перестраивается → форма снова пустая
  }));
}

// Смена цели: обновить опции направления в открытых формах правил, сохранив
// значение, если оно доступно (UX §5.4, паттерн #msgSocket из app.js).
function syncDraftFormDirections() {
  overlayEl.querySelectorAll('[data-scen-rules] form, [data-scen-addform] form').forEach((f) => {
    const dirSel = f.querySelector('[name="direction"]');
    if (!dirSel) return;
    const cur = dirSel.value;
    dirSel.innerHTML = dirOptions(currentKind());
    dirSel.value = [...dirSel.options].some((o) => o.value === cur) ? cur : "response";
  });
}

// --- Banner конфликта set_body → set_path в черновике: детекция в rulesCore.js
// (чистая, покрыта node-тестами), отрисовка — здесь (UX §5.5) ---
function renderConflictBanner() {
  const wrap = overlayEl && overlayEl.querySelector("[data-scen-conflict]");
  if (!wrap) return;
  wrap.innerHTML = "";
  const overridden = draftOverriddenRules(editor.rules);
  if (!overridden.length) return;
  const banner = el("div", "flex flex-wrap items-center gap-2 bg-amber-500/10 border border-amber-500/40 rounded-md px-3 py-2 text-sm");
  banner.innerHTML = `
    <span class="text-amber-300" title="${esc(t("rule.conflictHint"))}">${esc(t("rule.conflictWarning"))}</span>
    <button data-disableoverridden class="ml-auto text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30">${esc(t("rule.disableOverridden"))}</button>`;
  banner.querySelector("[data-disableoverridden]").addEventListener("click", () => {
    overridden.forEach((r) => { r.enabled = false; }); // выключаем в черновике
    markDirty();
    renderRulesSection();
    toast(t("rule.overriddenDisabled"), "info");
  });
  wrap.appendChild(banner);
}

// ---------------------------------------------------------------------------
// «+ из шаблона» (R-Q6): генерация правил внутри сценария — поток перенесён из
// вкладки «Правила». Выбор шаблона → правка полей → set_path по изменённым
// полям (или по всем) / одно set_body на всё тело направления. Массовых
// действий над правилами сценария нет.
// ---------------------------------------------------------------------------
function renderTemplatePanel() {
  const wrap = overlayEl.querySelector("[data-scen-tpl]");
  if (!wrap) return;
  if (!editor.tplOpen) { wrap.innerHTML = ""; return; }
  // Панель уже построена — не перестраиваем: правки полей шаблона в
  // ruleEditor.current и раскрытое дерево не должны сбрасываться при каждой
  // перерисовке списка правил.
  if (wrap.childElementCount) return;

  const panel = el("div", "mt-2 bg-base/60 border border-edge rounded-md px-3 py-2 space-y-2");
  panel.appendChild(el("div", "text-xs text-slate-500", esc(t("scen.tplHint"))));
  const sel = el("select", "bg-panel border border-edge rounded px-2 py-1.5 text-sm w-full max-w-sm");
  sel.innerHTML = `<option value="">${esc(t("rules.savedTemplateOpt"))}</option>` +
    templateMessageOptions(state.messagesData, editor.socket).map((m) =>
      `<option value="${m.id}">${esc(m.name)}${m.noTarget ? ` (${esc(t("rules.noTargetTag"))})` : ""}</option>`
    ).join("");
  sel.value = editor.tplMsgId;
  sel.addEventListener("change", () => {
    editor.tplMsgId = sel.value;
    loadTemplateMessage(sel.value);
  });
  panel.appendChild(sel);

  // Редактор полей шаблона — тот же renderFieldsInto, что во вкладке «Шаблоны».
  const msgWrap = el("div", "hidden space-y-2");
  msgWrap.dataset.scenTplEditor = "1";
  const head = el("div", "flex flex-wrap items-center gap-2");
  head.appendChild(el("span", "text-xs text-slate-500", esc(t("rules.templateLabel"))));
  const title = el("span", "text-sm font-medium text-slate-200");
  title.dataset.scenTplTitle = "1";
  head.append(title, el("span", "text-xs text-slate-600", esc(t("rules.editHint"))));
  const closeMsg = el("button", "ml-auto text-slate-500 hover:text-slate-300 text-sm", "✕");
  closeMsg.type = "button";
  closeMsg.title = t("scen.closeTitle");
  closeMsg.setAttribute("aria-label", t("scen.closeTitle"));
  closeMsg.addEventListener("click", () => {
    editor.tplMsgId = "";
    sel.value = "";
    loadTemplateMessage("");
  });
  head.appendChild(closeMsg);
  const fields = el("div", "space-y-1 max-h-[300px] overflow-auto");
  fields.dataset.scenTplFields = "1";

  const actions = el("div", "flex flex-wrap items-center gap-2 pt-2 border-t border-edge");
  const genBtn = el("button", "px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-sm", esc(t("rules.genFromTemplate")));
  genBtn.type = "button";
  genBtn.addEventListener("click", () => generateFromTemplate("path"));
  const bodyBtn = el("button", "px-3 py-1.5 rounded bg-fuchsia-600/80 hover:bg-fuchsia-600 text-white text-sm", esc(t("rules.bodyFromTemplate")));
  bodyBtn.type = "button";
  bodyBtn.title = t("rules.bodyHint");
  bodyBtn.addEventListener("click", () => generateFromTemplate("body"));
  const allLbl = el("label", "flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer");
  allLbl.title = t("rules.allFieldsHint");
  const allChk = el("input");
  allChk.type = "checkbox";
  // Класс gen-all-chk — чтобы чекбокс вкладки «Шаблоны» синхронизировал этот
  // (app.js); сам он создаётся динамически, поэтому привязка здесь.
  allChk.className = "gen-all-chk accent-emerald-500";
  allChk.checked = state.genAllFields;
  allChk.addEventListener("change", () => {
    state.genAllFields = allChk.checked;
    document.querySelectorAll(".gen-all-chk").forEach((x) => { x.checked = state.genAllFields; });
  });
  allLbl.append(allChk, el("span", "", esc(t("rules.allFieldsLabel"))));
  const count = el("span", "text-xs text-slate-400 ml-auto");
  count.dataset.scenTplCount = "1";
  actions.append(genBtn, bodyBtn, allLbl, count);
  msgWrap.append(head, fields, actions);
  panel.appendChild(msgWrap);
  wrap.appendChild(panel);
  loadTemplateMessage(editor.tplMsgId);
}

// Смена цели сценария обнуляет выбранный шаблон: опции селекта (шаблоны этой
// цели + шаблоны без цели) зависят от цели, а сервер отклонит чужую цель (400).
function resetTemplateSelection() {
  editor.tplMsgId = "";
  ruleEditor.msg = null;
  const wrap = overlayEl && overlayEl.querySelector("[data-scen-tpl]");
  if (wrap) wrap.innerHTML = "";
  renderTemplatePanel();
}

// Показать поля шаблона. Повторный показ ТОГО ЖЕ шаблона (перестройка модала
// при смене языка) рисует поля из ruleEditor.current — несохранённые правки
// шаблона переживают перерисовку (UX §12.2 п.7).
function loadTemplateMessage(id) {
  const wrap = overlayEl && overlayEl.querySelector("[data-scen-tpl-editor]");
  if (!wrap) return;
  if (!id) {
    ruleEditor.msg = null;
    wrap.classList.add("hidden");
    return;
  }
  if (!ruleEditor.msg || String(ruleEditor.msg.id) !== String(id)) {
    const m = (state.messagesData || []).find((x) => String(x.id) === String(id));
    if (!m) {
      ruleEditor.msg = null;
      wrap.classList.add("hidden");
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
  }
  wrap.querySelector("[data-scen-tpl-title]").textContent = ruleEditor.msg.name;
  renderFieldsInto(ruleEditor, wrap.querySelector("[data-scen-tpl-fields]"), wrap.querySelector("[data-scen-tpl-count]"));
  wrap.classList.remove("hidden");
}

// Генерация правил из шаблона ВНУТРЬ сценария: mode="path" — set_path по
// изменённым полям (all=true — по всем листьям), mode="body" — одно set_body
// на направление шаблона. Счётчики совпадений не переносятся: сервер делает
// upsert и начинает диагностику заново (R-Q6).
async function generateFromTemplate(mode) {
  const m = ruleEditor.msg;
  if (!m || editor.saving || confirmingClose) return;
  if (!editor.socket) {
    toast(t("gen.selectTarget"), "err");
    return;
  }
  // Режим new: сценария ещё нет — сначала сохраняем его, иначе правила ушли бы
  // в базовый сценарий цели, а не в создаваемый.
  if (editor.id == null && !(await persistScenario())) return;
  editor.saving = true;
  renderFooter();
  try {
    // Правки полей шаблона сохраняются в сообщение (паритет с прежней вкладкой «Правила»).
    await api(`/api/messages/${m.id}`, {
      method: "PUT",
      body: JSON.stringify({ edited_json: JSON.stringify(ruleEditor.current) }),
    });
    const res = await api(
      `/api/messages/${m.id}/generate-rules?all=${state.genAllFields}&scenario_id=${editor.id}&mode=${mode}`,
      { method: "POST" },
    );
    if (res.created > 0) toast(t("gen.created", { n: res.created }));
    else toast(t("gen.noChanges"), "info");
    await resyncDraftFromServer();
    loadScenariosView(); // список: rules_count сценария изменился
  } catch (e) {
    toast(e.message, "err");
  } finally {
    editor.saving = false;
    renderFooter();
  }
}

// Перечитать черновик с сервера после generate-rules: upsert удаляет прежние
// set_path того же ключа / set_body того же направления и перенумеровывает
// order_index — локальный черновик больше не соответствует БД.
async function resyncDraftFromServer() {
  if (editor.id == null) return;
  const detail = await api(`/api/scenarios/${editor.id}`);
  editor.rules = rulesFromDetail(detail);
  editor.status = detail.status || editor.status;
  editor.sectionId = detail.section_id ?? null;
  editor.dirty = false;
  renderRulesSection();
}

// ---------------------------------------------------------------------------
// Сохранение whole-document (UX §5.7): POST (new) / PUT (edit),
// порядок массива rules = order_index.
// ---------------------------------------------------------------------------
// «Сохранить» = сохранить и закрыть. persistScenario() — только сохранение
// (модал остаётся открытым): нужно генерации из шаблона в режиме new.
async function saveScenario() {
  if (!editor.open || editor.saving || confirmingClose) return;
  if (!(await persistScenario())) return;
  closeEditor();
  toast(t("scen.saved"));
  loadScenariosView(); // обновить список (UX §5.7)
}

// Незакоммиченная форма правила (добавление ИЛИ правка — одна за раз) обязана
// попасть в черновик ДО сериализации payload: форма коммитит только по своему
// submit, и без этого шага «💾 Сохранить» молча терял введённое правило
// (регрессия 2.0.1). Заполненная, но невалидная форма блокирует сохранение с
// той же ошибкой, что и submit формы (тост, данные целы); нетронутая форма
// добавления игнорируется. Поведение кнопок формы не меняется: добавление
// остаётся открытым (перерисовка пустой формы), правка сворачивается.
// false = сохранение нужно прервать.
function commitOpenRuleForm() {
  const editRule = editor.editingRule;
  const form = overlayEl.querySelector(editRule ? "[data-scen-rules] form" : "[data-scen-addform] form");
  if (!form) return true;
  const res = ruleFormDraft(readRuleFormFields(form), {
    socket: editor.socket,
    enabled: editRule ? editRule.enabled !== false : true,
  });
  if (res.status === "empty") return true;
  if (res.status === "invalid") {
    toast(ruleFormDraftError(res), "err");
    return false;
  }
  if (editRule) {
    // Правка: применить к черновику и свернуть форму (паритет с submit формы).
    const idx = editor.rules.indexOf(editRule);
    if (idx >= 0) editor.rules[idx] = mergeDraftEdit(editRule, res.payload);
    editor.editingRule = null;
  } else {
    // Добавление: правило в черновик; форма остаётся открытой и пустой.
    editor.rules.push(normalizeDraftRule(res.payload));
  }
  markDirty();
  renderRulesSection();
  return true;
}

// Валидация + POST/PUT; true = сценарий сохранён. После успеха editor.id
// известен и в режиме new (POST возвращает ScenarioDetail), dirty снят.
// При ошибке модал открыт, черновик цел (UX §5.7).
async function persistScenario() {
  // Клиентская предвалидация — инлайн, без тостов (UX §5.7).
  const nameInput = overlayEl.querySelector("[data-scen-name]");
  const nameErr = overlayEl.querySelector("[data-name-err]");
  const targetSel = overlayEl.querySelector("[data-scen-target]");
  const targetErr = overlayEl.querySelector("[data-target-err]");
  const name = editor.name.trim();
  if (!name) {
    if (nameInput && nameErr) showInlineError(nameInput, nameErr, t("scen.nameRequired"));
    return false;
  }
  if (!editor.socket) {
    if (targetSel && targetErr) showInlineError(targetSel, targetErr, t("scen.targetRequired"));
    return false;
  }
  // Незакоммиченная форма правила коммитится в черновик до сериализации;
  // невалидная форма блокирует сохранение (модал открыт, данные целы).
  if (!commitOpenRuleForm()) return false;
  editor.saving = true;
  renderFooter(); // кнопка disabled + scen.saving на время запроса
  const payload = {
    name,
    description: editor.description.trim(),
    socket: editor.socket,
    // Секция (2.2.0): редактор всегда знает привязку (null = «Без секции»);
    // явная передача поля допустима whole-document контрактом (exclude_unset).
    section_id: editor.sectionId,
    // Порядок массива = order_index; socket правила берётся из сценария.
    // Диагностика (match_count/last_match_at) в payload НЕ передаётся: сервер
    // переносит её сам по ключу идентичности правила (ADR-006).
    rules: editor.rules.map((r) => ({
      rule_type: r.rule_type,
      match_key: r.match_key,
      match_value: r.match_value,
      new_value: r.new_value,
      value_type: r.value_type,
      direction: r.direction,
      enabled: r.enabled,
    })),
  };
  try {
    const res = editor.id == null
      ? await api("/api/scenarios", { method: "POST", body: JSON.stringify(payload) })
      : await api(`/api/scenarios/${editor.id}`, { method: "PUT", body: JSON.stringify(payload) });
    editor.id = res.id;
    editor.originalName = name;
    editor.dirty = false;
    return true;
  } catch (e) {
    if (e.status === 409 && nameInput && nameErr) {
      // Дубль имени: инлайн-ошибка под полем, модал открыт, черновик цел.
      showInlineError(nameInput, nameErr, t("scen.nameDuplicate"));
    } else {
      // 422/401/500/сеть: тост err, модал открыт, черновик сохранён.
      toast(e.message, "err");
    }
    return false;
  } finally {
    editor.saving = false;
    renderFooter();
    renderEditorHeader(); // заголовок edit-режима, тумблер разблокирован
  }
}

// ---------------------------------------------------------------------------
// Синхронизация списка и шапки редактора при toggle (UX §6.1)
// ---------------------------------------------------------------------------
function rerenderScenarioViews(id) {
  renderScenariosList();
  if (editor.open && editor.id === id) renderEditorHeader();
}
