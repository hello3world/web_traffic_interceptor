/* ES module: target CRUD, table rendering. */

import { state } from "./state.js";
import { api } from "./api.js";
import { t, getLang } from "./i18n.js";
import { $, el, esc, toast, nameBadge, confirmDialog, cssEsc, KIND_BADGE, KIND_LABEL, DEMO_BADGE, isDemoTarget, skeletonRows } from "./utils.js";
import { detectConflicts, buildConflictToast, buildConflictTooltip } from "./conflicts.js";
import { SORT_KEYS, ariaSortValue, loadSort, nextSortState, saveSort } from "./targetSorting.js";
import { groupTargetsBySection, pruneSelection, diffDraft, moveErrorKey, normSectionId, validateSectionName, sectionErrorKey, orderSectionsTree, moveSectionInTree, sectionParentCandidates, countScenariosOf, sectionCollapseKey, toggleCollapsed, SECTION_NAME_MAX } from "./targetsCore.js";
import { loadSections, sectionNameById, sectionById, renameSection, deleteSection, reorderSections } from "./sections.js";
import { initTargetsMass, syncSelectionUI, runMassAction, onRowCheckChange, onBulkCheckChange } from "./targetsMass.js";
import { initTargetsDnd, createDndState, isDragging, attachDragHandlers, dragHandleHtml, appendKbdHint } from "./targetsDnd.js";
import { initTargetsRename, targetRenameControlsHtml, targetRenameButtonHtml, exitTargetRenameMode } from "./targetsRename.js";
import {
  initTargetsSectionForm, toggleSectionForm, closeSectionForm, submitSectionForm,
  updateSectionNameCounter, openSectionFormUnder, syncSectionParentSelect,
} from "./targetsSectionForm.js";
import { sectionOptionsHtml, sectionRenameParentHtml } from "./sectionTreeUi.js";

// ---------------------------------------------------------------------------
// Внедрение зависимостей в targetsMass.js (TSM-013, долг Д-1 направление 2)
// ---------------------------------------------------------------------------
// Mass-код вынесен в `targetsMass.js`; две функции представления передаются ему
// ЯВНО, поэтому ребро графа зависимостей ровно одно — `targets.js →
// targetsMass.js`. Обратный импорт создал бы цикл, а он запрещён нормативно
// (03 §8.2); приём — тот же, что в TSM-005 для `t`/`storage`.
//
// Оба значения объявлены ниже как hoisted-`function`, поэтому ссылка валидна уже
// в момент вычисления модуля, до первого пользовательского действия.
//
// `syncSelectionUI` и `runMassAction` РЕЭКСПОРТИРУЮТСЯ: §8.1 и Р-42 объявляют их
// нормативными экспортами `targets.js`, поэтому ни `app.js`, ни будущий
// `targetsDnd.js` не обязаны знать о переносе. `syncSelectionUI` импортирован, а
// не только реэкспортирован: его вызывает шаг 14 `renderTargetsFromState`.
initTargetsMass({ loadTargetsView, conflictsMapOf }); initTargetsRename({ loadTargetsView, rerenderTargetsPanel });
initTargetsSectionForm({ loadTargetsView });
export { syncSelectionUI, runMassAction };
// Форма создания секции вынесена в targetsSectionForm.js (2.4.0): реэкспорт
// сохраняет прежние импорты app.js без правок точки входа.
export { toggleSectionForm, closeSectionForm, submitSectionForm, updateSectionNameCounter };

// ---------------------------------------------------------------------------
// Drag-and-drop цели в секцию (TASK-019, Р-47 п.1, TSM-004, 03 §8.5)
// ---------------------------------------------------------------------------
// Весь DnD-код живёт в `targetsDnd.js` и в `targets.js` НЕ появляется вовсе —
// так долг Д-1 закрывается по направлению 1 штатно (переносить нечего). Приём
// тот же, что в TSM-013: представление ИНЖЕКТИРУЕТСЯ, ребро графа ровно одно
// (`targets.js → targetsDnd.js`), обратного импорта нет (03 §8.2).
//
// `dndState` — держатель транзиентного состояния, созданный ЗДЕСЬ: по 03 §8.3
// `dragState`/`pendingRerender` живут локально в модуле представления, а не в
// `state.js` и не в `window`. В `targetsDnd.js` держатель передаётся ЯВНЫМ
// параметром в каждый обработчик (Р-47 п.1: «как параметра, не как глобала»).
//
// Обе инжектируемые функции объявлены ниже как hoisted-`function`, поэтому
// ссылка валидна уже в момент вычисления модуля. `attachDragHandlers` вешается
// на СТАБИЛЬНЫЙ `#targetsPanel` (таблица пересоздаётся каждым рендером) и
// ровно один раз. `attachDragHandlers` РЕЭКСПОРТИРУЕТСЯ: §8.1 объявляет его
// нормативным экспортом `targets.js`.
initTargetsDnd({ moveTargetToSection, loadTargetsView });
const dndState = createDndState();
const dndRoot = $("#targetsPanel");
if (dndRoot) attachDragHandlers(dndRoot, dndState);
export { attachDragHandlers };

// ---------------------------------------------------------------------------
// Уведомления о пересечениях целей (warn-only, требования §4–§5)
// ---------------------------------------------------------------------------
// Карта socket → список конфликтов. AC-23: сбой детекции не блокирует действие
// пользователя — логируем в console и возвращаем пустую карту (badge/toast не
// показываются).
function conflictsMapOf(targets) {
  try {
    return detectConflicts(targets);
  } catch (e) {
    console.error("Детекция пересечений целей не выполнена:", e);
    return {};
  }
}

// Ситуативный toast после успешного действия (T1/T2/T3). trigger ∈
// {created, enabled, edited}; targets — список целей с уже применённым
// изменением. Вызывается строго после успешного ответа API (§4.1, AC-22);
// любое исключение глушится (AC-23).
export function notifyTargetConflicts(trigger, socket, targets) {
  try {
    const conflicts = conflictsMapOf(targets)[socket];
    if (!conflicts || !conflicts.length) return;
    const msg = buildConflictToast(t, trigger, socket, conflicts);
    if (msg) toast(msg, "warn");
  } catch (e) {
    console.error("Уведомление о пересечении целей не показано:", e);
  }
}

// ---------------------------------------------------------------------------
// Загрузка целей (settings) и заполнение выпадающих списков
// ---------------------------------------------------------------------------

/**
 * Загружает цели в state. БРОСАЕТ исключение при сбое — для loadTargetsView().
 * AR-09: выполняет ВСЕ ШЕСТЬ побочных эффектов текущей loadTargets()
 * (backend/static/modules/targets.js:42-56, перепроверено чтением с диска)
 * В ТОМ ЖЕ ПОРЯДКЕ. Два из них обслуживают ЧУЖИЕ вкладки — их потеря
 * не ловится ни одним pytest/node-тестом (§13.3, п.19).
 */
export async function fetchTargets() {
  const targets = await api("/api/settings");            // без try/catch — бросает

  state.targets = targets;                               // 1. источник истины списка
  state.targetsByName = Object.fromEntries(              // 2. baseline для diffDraft (§7 И-9,
    targets.map((t) => [t.socket, t])                    //    ND-п.22): без него — ложные
                                                         //    confirmDialog о потере правок
  );
  state.settingsMap = state.targetsByName;               // 3. алиас ТОЙ ЖЕ ссылкой (не копия!) —
                                                         //    используется другими вкладками

  // 4. guard фильтра вкладки «Сценарии» (R-Q4): удалённая цель не должна
  //    оставлять фильтр на несуществующем socket; "" = все цели.
  if (state.scenFilterSocket && !state.targetsByName[state.scenFilterSocket]) {
    state.scenFilterSocket = "";
  }

  fillTargetSelects();                                   // 5. заполняет #fltSocket (Трафик),
                                                         //    #scenFilterSocket (Сценарии),
                                                         //    #msgSocket (Шаблоны)
  window.renderTrafficRail();                            // 6. лента трафика (глобаль из traffic.js,
                                                         //    импортируется в app.js:10)
}

/** Обёртка с глотанием ошибки — для init() в app.js (существующее поведение). */
export async function loadTargets() {
  try { await fetchTargets(); } catch (e) { console.error(e); }
}

function targetOption(t) {
  const tag = KIND_LABEL[t.kind || "ws"] || "WS";
  return `<option value="${esc(t.socket)}">${esc(t.socket)} · ${tag}</option>`;
}

export function fillTargetSelects() {
  const opts = state.targets.map(targetOption).join("");
  const flt = $("#fltSocket");
  if (flt) { const v = flt.value; flt.innerHTML = `<option value="">${esc(t("logs.allTargets"))}</option>` + opts; flt.value = v; }
  const scen = $("#scenFilterSocket");
  if (scen) { scen.innerHTML = `<option value="">${esc(t("scen.filterAll"))}</option>` + opts; scen.value = state.scenFilterSocket; }
  const msg = $("#msgSocket");
  if (msg) { const v = msg.value; msg.innerHTML = `<option value="">${esc(t("tpl.targetOpt"))}</option>` + opts; msg.value = v; }
  syncNewTargetSectionField();
}

/**
 * Поле «Секция» в форме «Новая цель» (TASK-018, FR-S-16/FR-S-17, UX §4.8).
 *
 * Заполняется здесь же, где и прочие `<select>` вкладки — после каждой загрузки
 * целей и секций (`fetchTargets`, побочный эффект 5). Поэтому новое имя секции
 * попадает в форму тем же путём, что и в заголовок группы и в `<select>` строк
 * (FR-S-10: новое имя MUST отобразиться во всех трёх местах).
 *
 * Видимость: `hidden` при 0 секций, `flex` при ≥ 1 (FR-S-20) — тот же приём, что
 * у `#ntMethodWrap`. Порядок опций: «— Без секции —» первой, далее по
 * `order_index` (`state.sections` уже в серверном порядке, §15.3 п.1).
 * Прежнее значение сохраняется, если такая секция ещё существует.
 */
export function syncNewTargetSectionField() {
  const wrap = $("#ntSectionWrap");
  const sel = $("#ntSection");
  if (!wrap || !sel) return;
  const has = state.sections.length > 0;
  wrap.classList.toggle("hidden", !has);
  wrap.classList.toggle("flex", has);
  if (!has) return;
  const prev = sel.value;
  // 2.4.0: дерево секций (DFS) с отступом по глубине, как в заголовках групп.
  sel.innerHTML = sectionOptionsHtml(orderSectionsTree(state.sections), prev, t("targets.section.noneOption"));
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : "";
}

// ---------------------------------------------------------------------------
// Черновики inline-правок (D-6, FR-M-14, PD-21, арх. §8.6)
// ---------------------------------------------------------------------------

/**
 * СЛОЙ 1: снимает несохранённые значения DOM ДО panel.innerHTML = "".
 * Сравнивает текущие значения с state.targetsByName (baseline ПРЕДЫДУЩЕГО
 * рендера) через diffDraft из targetsCore.js. Результат пишет в
 * state.targetDrafts и возвращает копию для restoreDrafts.
 */
export function captureDrafts(panel) {
  const drafts = {};
  if (!panel) return drafts;
  const urlInputs = panel.querySelectorAll("input[data-url]");
  for (const input of urlInputs) {
    const socket = input.getAttribute("data-url");
    const baseline = state.targetsByName[socket];
    if (!baseline) continue;
    const domValues = { url_match: input.value };
    const methodSel = panel.querySelector(`select[data-method="${cssEsc(socket)}"]`);
    if (methodSel) {
      // Нормализация null ↔ "" (арх. §8.6): DOM "" = серверный null
      domValues.method = methodSel.value === "" ? null : methodSel.value;
    }
    const changed = diffDraft(domValues, baseline);
    if (Object.keys(changed).length > 0) {
      drafts[socket] = changed;
      state.targetDrafts[socket] = changed;
    } else {
      delete state.targetDrafts[socket];
    }
  }
  return drafts;
}

/**
 * СЛОЙ 3: возвращает черновики в DOM ПОСЛЕ рендера строк.
 * Для каждого socket из state.targetDrafts:
 *   input.value / select.value + border-amber-500/60 + title + saveBtn.disabled=false.
 * Если цели больше нет — запись удаляется из state.targetDrafts.
 */
export function restoreDrafts(panel) {
  if (!panel) return;
  for (const socket of Object.keys(state.targetDrafts)) {
    const draft = state.targetDrafts[socket];
    const urlInput = panel.querySelector(`input[data-url="${cssEsc(socket)}"]`);
    if (!urlInput) {
      // Цели больше нет (удалена) — убираем запись
      delete state.targetDrafts[socket];
      continue;
    }
    if ("url_match" in draft) {
      urlInput.value = draft.url_match;
      urlInput.classList.add("border-amber-500/60");
      urlInput.title = t("targets.draftHint");
    }
    const methodSel = panel.querySelector(`select[data-method="${cssEsc(socket)}"]`);
    if (methodSel && "method" in draft) {
      methodSel.value = draft.method === null ? "" : draft.method;
      methodSel.classList.add("border-amber-500/60");
      methodSel.title = t("targets.draftHint");
    }
    const saveBtn = panel.querySelector(`[data-savesetting="${cssEsc(socket)}"]`);
    if (saveBtn) saveBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Вкладка «Цели»: строка таблицы цели (управление настройками)
// ---------------------------------------------------------------------------

/**
 * Генерирует HTML строки цели (без навешивания слушателей — делегирование P2).
 * @param {object} setting объект цели
 * @param {Array} scenarios сценарии этой цели (колонка «Сценариев», R-Q4)
 * @param {Array} conflicts пересечения
 * @param {object} ctx = { hasSections, sections, selected, scenariosCount, draft }
 */
export function targetRow(setting, scenarios, conflicts, ctx) {
  const socket = setting.socket;
  const kind = setting.kind || "ws";
  const isEnabled = !!setting.enabled;
  const badge = nameBadge(socket);
  const kindCls = KIND_BADGE[kind] || KIND_BADGE.ws;
  const hasSections = ctx && ctx.hasSections;
  const selected = ctx && ctx.selected;

  // Постоянный warning-badge (T4, §5.2)
  let conflictBadge = "";
  if (isEnabled && conflicts && conflicts.length) {
    try {
      const tip = buildConflictTooltip(t, conflicts);
      const count = conflicts.length > 1 ? ` ${conflicts.length}` : "";
      conflictBadge = `<span class="px-1.5 py-0.5 rounded border text-[10px] font-medium bg-amber-500/15 text-amber-300 border-amber-500/40 align-middle ml-1 whitespace-nowrap" title="${esc(tip)}">${esc(t("targets.conflict.badge"))}${count}</span>`;
    } catch (e) {
      console.error("Badge пересечений не отрисован:", e);
    }
  }

  const methods = ["", "GET", "POST", "PUT", "PATCH", "DELETE"];

  // Колонка чекбокса — ВСЕГДА первая (PR-01). Разметка дословно по UX §7.1:
  // <label> оборачивает ТОЛЬКО чекбокс и расширяет touch-таргет до 32×28px
  // (нативный ≈13px); accent-emerald-500 — стиль всех существующих чекбоксов
  // продукта; data-select — селектор нормативного syncSelectionUI (§7.5 шаг 2).
  const rowAria = esc(t("targets.mass.selectRowAria", { socket }));
  const checkboxTd = `<td class="px-3 py-2.5 align-top w-8"><label class="flex items-center justify-center w-8 h-7 -my-1 cursor-pointer" title="${rowAria}"><input type="checkbox" data-select="${esc(socket)}" class="accent-emerald-500" aria-label="${rowAria}"${selected ? " checked" : ""} /></label></td>`;

  // Ручка перетаскивания — только при ≥1 секции (FR-D-1, AC-33). Разметка и
  // нормативный список классов UX §5.1 вынесены в `dragHandleHtml`
  // (targetsDnd.js) — там же учтён лимит Р-47 п.3: `targets.js` ≤ 1500 строк.
  const dragHandle = hasSections ? dragHandleHtml(socket) : "";

  // Колонка «Секция» — 7-я из 8, между «Правил» и «Действия» (PD-29, UX §6.1).
  // Разметка ДОСЛОВНО по UX §6.2: классы фона/рамки совпадают с <select
  // data-method> этой же строки (два <select> в строке обязаны выглядеть
  // одинаково), w-36 = 144px, hover/focus/disabled — из таблицы §6.2.
  // `aria-label` обязателен (FR-S-18): доступное имя = targets.section.selectTitle.
  // Порядок опций: «— Без секции —» ПЕРВОЙ, далее секции по order_index —
  // совпадает с порядком групп на экране, пользователь предсказывает список.
  // `disabled` при запросе в полёте сохраняется и через перерисовку (FR-D-7).
  let sectionTd = "";
  if (hasSections) {
    const sections = (ctx && ctx.sections) || [];
    const currentSectionId = setting.section_id;
    // 2.4.0: опции — дерево секций DFS с отступом; выбранная — по id.
    const options = sectionOptionsHtml(orderSectionsTree(sections), currentSectionId, t("targets.section.noneOption"));
    const selAria = esc(t("targets.section.selectTitle", { socket }));
    sectionTd = `<td class="px-3 py-2.5 align-top"><select data-section="${esc(socket)}" title="${selAria}" aria-label="${selAria}" class="bg-panel2 border border-edge rounded px-2 py-1 text-sm text-slate-200 w-36 hover:border-emerald-500/60 focus:border-emerald-500 focus:outline-none disabled:opacity-40 disabled:cursor-not-allowed"${state.busySockets.has(socket) ? " disabled" : ""}>${options}</select></td>`;
  }

  const tr = el("tr", `border-b border-edge/50 hover:bg-panel2/30 transition-colors${selected ? " tgt-selected" : ""}`);
  // data-socket — связь строки с socket БЕЗ перерисовки (UX §7.5 шаг 2:
  // «для каждого tr[data-socket]»). Только у строк целей: tr.grp-head и
  // tr.grp-empty его не имеют и .tgt-selected никогда не получают (§7.4).
  tr.setAttribute("data-socket", socket);
  tr.innerHTML = `
    ${checkboxTd}
    <td class="px-3 py-2.5 align-top">
      <span class="px-1.5 py-0.5 rounded border text-xs font-medium ${kindCls}">${esc(KIND_LABEL[kind] || kind)}</span>
    </td>
    <td class="px-3 py-2.5 align-top whitespace-nowrap">
      ${dragHandle}${state.renamingTargetSocket === socket ? targetRenameControlsHtml(socket) : `<span class="px-2 py-0.5 rounded border text-sm font-medium ${badge}">${esc(socket)}</span>`}
      ${isDemoTarget(socket) ? `<span class="px-1.5 py-0.5 rounded border text-[10px] font-medium ${DEMO_BADGE} align-middle ml-1">${esc(t("demo.badge"))}</span>` : ""}
      ${conflictBadge}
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
    <td class="px-3 py-2.5 align-top text-sm text-slate-400 tabular-nums">${scenarios.length}</td>
    ${sectionTd}
    <td class="px-3 py-2.5 align-top whitespace-nowrap">
      <div class="flex items-center gap-1.5 flex-nowrap">
        ${isEnabled
          ? `<button data-toggleenabled="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30" title="${esc(t("targets.disableSubTitle"))}">⏸</button>`
          : `<button data-toggleenabled="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30" title="${esc(t("targets.enableSubTitle"))}">▶</button>`}
        <button data-openscenarios="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300" title="${esc(t("targets.openScenariosTitle"))}"><span class="max-lg:hidden">${esc(t("targets.openScenarios"))}</span><span class="hidden max-lg:inline" aria-hidden="true">→</span></button>
        <button data-savesetting="${esc(socket)}" disabled title="${esc(t("rules.saveTarget"))}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400"><span class="max-lg:hidden">${esc(t("rules.saveTarget"))}</span><span class="hidden max-lg:inline" aria-hidden="true">💾</span></button>
        ${targetRenameButtonHtml(socket)}<button data-deltarget="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-red-500 hover:text-red-400" title="${esc(t("rules.delTargetTitle"))}">✕</button>
      </div>
    </td>`;

  return tr;
}

// ---------------------------------------------------------------------------
// Делегирование событий на <table> (P2, арх. §8.4)
// ---------------------------------------------------------------------------

function syncSaveBtnForRow(tr, socket) {
  const urlInput = tr.querySelector(`input[data-url="${cssEsc(socket)}"]`);
  const methodSel = tr.querySelector(`select[data-method="${cssEsc(socket)}"]`);
  const saveBtn = tr.querySelector(`[data-savesetting="${cssEsc(socket)}"]`);
  if (!saveBtn || !urlInput) return;
  const baseline = state.targetsByName[socket];
  if (!baseline) return;
  const origUrl = baseline.url_match || "";
  const origMethod = baseline.method || "";
  const changed = urlInput.value !== origUrl || (methodSel && methodSel.value !== origMethod);
  saveBtn.disabled = !changed;
}

function attachTableListeners(table) {
  // --- input/change: syncSaveBtn (делегирование) ---
  table.addEventListener("input", (e) => {
    const input = e.target.closest("input[data-url]");
    if (!input) return;
    const tr = input.closest("tr");
    const socket = input.getAttribute("data-url");
    if (tr && socket) syncSaveBtnForRow(tr, socket);
  });
  table.addEventListener("change", (e) => {
    // --- колонка «Секция» (TASK-017, UX §6.4) ---
    // Отдельная ветвь ПЕРЕД data-method: `select[data-section]` НЕ участвует в
    // syncSaveBtnForRow — перемещение применяется СРАЗУ, кнопка «Сохранить»
    // к нему отношения не имеет (иначе она ложно разблокировалась бы).
    const secSel = e.target.closest("select[data-section]");
    if (secSel) {
      onSectionSelectChange(secSel);
      return;
    }
    const sel = e.target.closest("select[data-method]");
    if (sel) {
      const tr = sel.closest("tr");
      const socket = sel.getAttribute("data-method");
      if (tr && socket) syncSaveBtnForRow(tr, socket);
      return;
    }
    // --- мультивыбор (TASK-016, FR-M-1…FR-M-5) ---
    // Слушаем `change` самого <input>, а НЕ клик по <tr> (FR-M-2 — критично).
    const rowChk = e.target.closest("input[data-select]");
    if (rowChk) {
      onRowCheckChange(rowChk);
      return;
    }
    // «Выбрать все»: область действия — ВСЕ отрисованные строки во ВСЕХ группах
    // (OQ-3, UX §7.2), поэтому берём их из панели, а не из текущего <tbody>.
    const allChk = e.target.closest("#tgtSelectAll");
    if (allChk) {
      onBulkCheckChange(allChk, document.querySelectorAll("#targetsPanel tr[data-socket]"));
      return;
    }
    // «Выбрать все в секции»: область действия — строки СОБСТВЕННОГО <tbody>.
    // Идём от чекбокса вверх, а не через селектор по id секции: у группы
    // «Без секции» data-section-id = "" — экранирование не нужно вовсе.
    const grpChk = e.target.closest("input[data-select-group]");
    if (grpChk) {
      const tbody = grpChk.closest("tbody[data-section-id]");
      onBulkCheckChange(grpChk, tbody ? tbody.querySelectorAll("tr[data-socket]") : []);
    }
  });

  // --- click: делегирование кнопок строки ---
  table.addEventListener("click", (e) => {
    // 2.5.0: collapse/expand группы секции (зеркало scenarioSections.js).
    const secCollapse = e.target.closest("[data-sec-collapse]");
    if (secCollapse) {
      const raw = secCollapse.getAttribute("data-sec-collapse");
      toggleTargetSectionCollapse(raw === "" ? null : Number(raw));
      return;
    }
    // Сортировка: <button data-sort> внутри <th> (TASK-015, UX §9.2).
    // Обработчик на кнопке, а не на <th> — иначе заголовок не фокусируется
    // Tab и не активируется Enter/Space штатно (FR-O-15).
    const sortBtn = e.target.closest("button[data-sort]");
    if (sortBtn) {
      onSortHeaderClick(sortBtn.getAttribute("data-sort"));
      return;
    }
    // Сохранить
    const saveBtn = e.target.closest("[data-savesetting]");
    if (saveBtn && !saveBtn.disabled) {
      const socket = saveBtn.getAttribute("data-savesetting");
      handleSaveSetting(socket, saveBtn);
      return;
    }
    // Вкл/выкл
    const toggleBtn = e.target.closest("[data-toggleenabled]");
    if (toggleBtn) {
      const socket = toggleBtn.getAttribute("data-toggleenabled");
      handleToggleEnabled(socket);
      return;
    }
    // Удалить
    const delBtn = e.target.closest("[data-deltarget]");
    if (delBtn) {
      const socket = delBtn.getAttribute("data-deltarget");
      handleDeleteTarget(socket);
      return;
    }
    // Открыть сценарии цели (R-Q4): вкладка «Сценарии» с фильтром по цели.
    // Значение #scenFilterSocket синхронизирует fillTargetSelects (шаг 5).
    const scenBtn = e.target.closest("[data-openscenarios]");
    if (scenBtn) {
      state.scenFilterSocket = scenBtn.getAttribute("data-openscenarios");
      window.setTab("scenarios");
      return;
    }
    // --- CRUD секций (TASK-018, UX §4.4…§4.7) ---
    // `data-sec-rename` и `data-sec-rename-save`/`-cancel` — РАЗНЫЕ имена
    // атрибутов, поэтому селекторы не пересекаются и порядок ветвей не важен.
    const secUp = e.target.closest("[data-sec-up]");
    if (secUp && !secUp.disabled) { void moveSection(Number(secUp.getAttribute("data-sec-up")), -1); return; }
    const secDown = e.target.closest("[data-sec-down]");
    if (secDown && !secDown.disabled) { void moveSection(Number(secDown.getAttribute("data-sec-down")), 1); return; }
    const secRename = e.target.closest("[data-sec-rename]");
    if (secRename) { startSectionRename(Number(secRename.getAttribute("data-sec-rename"))); return; }
    const secAddSub = e.target.closest("[data-sec-addsub]");
    if (secAddSub) { openSectionFormUnder(Number(secAddSub.getAttribute("data-sec-addsub"))); return; }
    const secSave = e.target.closest("[data-sec-rename-save]");
    if (secSave && !secSave.disabled) { void commitSectionRename(Number(secSave.getAttribute("data-sec-rename-save"))); return; }
    const secCancel = e.target.closest("[data-sec-rename-cancel]");
    if (secCancel) { cancelSectionRename(); return; }
    const secDel = e.target.closest("[data-sec-delete]");
    if (secDel && !secDel.disabled) { void deleteSectionFlow(Number(secDel.getAttribute("data-sec-delete"))); return; }
    const secAdd = e.target.closest("[data-sec-addtarget]");
    if (secAdd) { openNewTargetFormInSection(Number(secAdd.getAttribute("data-sec-addtarget"))); return; }
  });

  // --- keydown: Enter/Esc в поле inline-переименования секции ---
  // Слушатель на <table>, а НЕ на document: `stopPropagation` обязан не пустить
  // Esc в глобальную цепочку app.js (§11.3, AC-6) — иначе вместо отмены
  // переименования закрылась бы форма/вкладка. Enter здесь же, а не в app.js:
  // поле живёт внутри таблицы и пересоздаётся при каждой перерисовке.
  table.addEventListener("keydown", (e) => {
    const input = e.target.closest("input[data-sec-rename-input]");
    if (!input) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commitSectionRename(Number(input.getAttribute("data-sec-rename-input")));
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelSectionRename();
    }
  });
}

async function handleSaveSetting(socket, saveBtn) {
  if (!(await confirmDialog(t("rules.saveTargetConfirm")))) return;
  const tr = saveBtn.closest("tr");
  const urlInput = tr.querySelector(`input[data-url="${cssEsc(socket)}"]`);
  const methodSel = tr.querySelector(`select[data-method="${cssEsc(socket)}"]`);
  const url_match = urlInput.value.trim();
  const body = { url_match };
  const setting = state.targetsByName[socket];
  const kind = (setting && setting.kind) || "ws";
  if (kind === "http") {
    body.method = methodSel && methodSel.value ? methodSel.value : null;
  }
  try {
    await api(`/api/settings/${encodeURIComponent(socket)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    // После успешного сохранения — черновик больше не актуален (арх. §8.6 СЛОЙ 2)
    delete state.targetDrafts[socket];
    toast(t("rules.settingsSaved", { name: socket }));
    notifyTargetConflicts("edited", socket, state.targets.map((x) =>
      x.socket === socket ? { ...x, url_match, method: kind === "http" ? body.method : x.method } : x));
    loadTargetsView();
  } catch (e) {
    toast(e.message, "err");
  }
}

async function handleToggleEnabled(socket) {
  const setting = state.targetsByName[socket];
  const isEnabled = !!(setting && setting.enabled);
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
      : t("rules.subEnabled", { name: socket }),
      isEnabled ? "info" : "ok");
    if (!isEnabled) {
      notifyTargetConflicts("enabled", socket, state.targets.map((x) =>
        x.socket === socket ? { ...x, enabled: true } : x));
    }
    loadTargetsView();
  } catch (e) {
    toast(e.message, "err");
  }
}

async function handleDeleteTarget(socket) {
  // R-Q3: цель удаляется каскадно со сценариями — confirm называет их число.
  const n = countScenariosOf(state.scenarios, [socket]);
  if (!(await confirmDialog(t("rules.delTargetConfirm", { name: socket, n })))) return;
  try {
    await api(`/api/settings/${encodeURIComponent(socket)}`, { method: "DELETE" });
    if (state.scenFilterSocket === socket) state.scenFilterSocket = "";
    toast(t("rules.targetDeleted", { name: socket }));
    loadTargetsView();
  } catch (e) {
    toast(e.message, "err");
  }
}

// ---------------------------------------------------------------------------
// Сортируемые заголовки (TASK-015, UX §9.1-§9.5, арх. §9.2/§9.6)
// ---------------------------------------------------------------------------

// Соответствие «ключ сортировки → i18n-ключи» (UX §9.2, §13.2 K1). Ключи —
// подмножество SORT_KEYS из targetSorting.js; компараторы, KIND_ORDER и
// localeCompare там же и в UI НЕ дублируются (TASK-015 п.1, ND-п.5/п.10).
const SORT_COLS = {
  kind: { col: "targets.colType", action: "targets.sort.byKind" },
  socket: { col: "targets.colName", action: "targets.sort.byName" },
  url_match: { col: "targets.colUrl", action: "targets.sort.byUrl" },
  status: { col: "targets.colActions", action: "targets.sort.byStatus" },
};

/**
 * `<th>` сортируемой колонки с `<button data-sort>` внутри (UX §9.2).
 *
 * `aria-sort` на `<th>` и глиф маркера обязаны соответствовать друг другу
 * (И-11): оба выводятся из одного `state.targetsSort`, направление — через
 * `ariaSortValue` из targetSorting.js.
 *
 * Маркер у неактивной колонки — ПУСТОЙ `<span class="inline-block w-3">`:
 * место зарезервировано, чтобы колонки не разъезжались при клике, но сам
 * маркер не показывается (FR-O-6, UX §9.3). `aria-hidden` на маркере
 * обязателен: направление уже передано через `aria-sort`.
 */
function sortTh(key) {
  const keys = SORT_COLS[key];
  const sort = state.targetsSort;
  const active = sort.key === key;
  const colText = t(keys.col);
  const actionText = t(keys.action);
  // aria-label = «{колонка} — {подсказка}» ОДНИМ ключом с двумя параметрами:
  // конкатенация строк в JS запрещена (BR-21, UX §13.2 K1).
  const aria = t("targets.sort.a11yName", { col: colText, action: actionText });
  const mark = active
    ? t(sort.dir === "desc" ? "targets.sort.descMark" : "targets.sort.ascMark")
    : "";
  const color = active
    ? "text-emerald-300 hover:text-emerald-200"
    : "text-slate-500 hover:text-slate-300";
  return `<th class="px-3 py-2.5 font-medium whitespace-nowrap" scope="col" aria-sort="${ariaSortValue(sort, key)}"><button type="button" data-sort="${esc(key)}" aria-label="${esc(aria)}" title="${esc(actionText)}" class="-mx-1 px-1 inline-flex items-center rounded text-xs uppercase tracking-wider ${color} cursor-pointer focus-visible:ring-1 focus-visible:ring-emerald-500/70">${esc(colText)}<span class="inline-block w-3 text-center" aria-hidden="true">${esc(mark)}</span></button></th>`;
}

// ---------------------------------------------------------------------------
// renderTargetsTable — группированный рендер (TASK-014, арх. §8.4)
// ---------------------------------------------------------------------------

/**
 * Строит DOM таблицы целей и добавляет в panel.
 * COLS = state.sections.length ? 8 : 7 (ЛОВУШКА 1).
 * При 0 секций: один <tbody>, без заголовков групп, без колонки «Секция»,
 * без ручек ⠿, порядок строк = серверный (ORDER BY socket).
 */
export function renderTargetsTable(panel, groups, scenarios, cmap) {
  const hasSections = state.sections.length > 0;
  const COLS = hasSections ? 8 : 7;

  const wrap = el("div", "bg-panel border border-edge rounded-lg overflow-x-auto");
  const table = el("table", "w-full text-sm");

  // --- thead ---
  const thead = el("thead");
  const selectAllAria = esc(t("targets.mass.selectAllAria"));
  const sectionTh = hasSections
    ? `<th class="px-3 py-2.5 font-medium whitespace-nowrap" scope="col">${esc(t("targets.section.colName"))}</th>`
    : "";
  thead.innerHTML = `<tr class="border-b border-edge text-left text-xs uppercase tracking-wider text-slate-500">
    <th class="px-3 py-2.5 w-8" scope="col"><label class="flex items-center justify-center w-8 h-7 -my-1 cursor-pointer" title="${selectAllAria}"><input type="checkbox" id="tgtSelectAll" data-select-all class="accent-emerald-500" aria-label="${selectAllAria}" /></label></th>
    ${sortTh("kind")}
    ${sortTh("socket")}
    ${sortTh("url_match")}
    <th class="px-3 py-2.5 font-medium whitespace-nowrap" scope="col">${esc(t("targets.colMethod"))}</th>
    <th class="px-3 py-2.5 font-medium whitespace-nowrap" scope="col">${esc(t("targets.colScenarios"))}</th>
    ${sectionTh}
    ${sortTh("status")}
  </tr>`;
  table.appendChild(thead);

  // --- tbody (один или N+1) ---
  if (!hasSections) {
    // ЛОВУШКА 1: при 0 секций — ОДИН <tbody>, БЕЗ заголовка группы
    const tbody = el("tbody");
    const items = groups[0] ? groups[0].items : [];
    for (const tgt of items) {
      const tgtScenarios = scenarios.filter((s) => s.socket === tgt.socket);
      const ctx = {
        hasSections: false,
        sections: [],
        selected: state.targetSelection.has(tgt.socket),
        scenariosCount: tgtScenarios.length,
        draft: state.targetDrafts[tgt.socket] || null,
      };
      tbody.appendChild(targetRow(tgt, tgtScenarios, cmap[tgt.socket] || [], ctx));
    }
    table.appendChild(tbody);
  } else {
    // N+1 <tbody data-section-id> — плоский DFS-порядок дерева (2.4.0):
    // вложенность показывается отступом заголовка, а не вложенностью <tbody>.
    // 2.5.0: потомки свёрнутого предка скрываются тем же стеком флагов по
    // глубине, что в scenarioSections.js; отличие — строки остаются в DOM с
    // классом hidden, поэтому выделение, массовые действия и черновики целы.
    const collapsedStack = [];
    for (const group of groups) {
      const isNone = group.id === null;
      const sectionId = isNone ? "" : String(group.id);
      const sectionName = isNone ? t("targets.section.none") : (group.name || "");
      const depth = Number.isInteger(group.depth) ? group.depth : 0;
      const collapsed = state.collapsedTargetSections.has(sectionCollapseKey(group.id));
      let hiddenByParent = false;
      if (!isNone) {
        while (collapsedStack.length > depth) collapsedStack.pop();
        hiddenByParent = collapsedStack.some(Boolean);
        collapsedStack.push(collapsed);
      }
      const tbody = el("tbody", hiddenByParent ? "hidden" : "");
      tbody.setAttribute("data-section-id", sectionId);
      tbody.setAttribute("data-section-name", sectionName);
      tbody.setAttribute("data-section-depth", String(depth));

      // Заголовок группы. Два режима: обычный (структура — TASK-014) и
      // inline-переименование (TASK-018, UX §4.4). В режиме переименования
      // кнопки ↑ ↓ ✕ + и разделитель НЕ рендерятся: иначе клик по ✕ во время
      // правки имени породил бы confirm с устаревшим именем. Остаются (в этом
      // порядке) чекбокс группы, collapse, <input>, селект родителя, ✓, ✕ и
      // счётчик. Collapse остаётся в обоих режимах (как в scenarioSections.js).
      const renaming = !isNone && state.renamingSectionId === group.id;
      // Доступность стрелок (UX §4.6, 2.4.0): ↑ у первого сиблинга и ↓ у
      // последнего отключены; у группы «Без секции» кнопок нет вовсе.
      // secIdx — fallback для групп без метаданных (старые вызовы рендера).
      const secIdx = isNone ? -1 : state.sections.findIndex((s) => s.id === group.id);
      const sibIdx = Number.isInteger(group.sibling_index) ? group.sibling_index : secIdx;
      const sibCount = Number.isInteger(group.sibling_count)
        ? group.sibling_count : state.sections.length;
      const edgeCls = " disabled:opacity-40 disabled:cursor-not-allowed";
      const grpHead = el("tr", "grp-head bg-panel2/60");
      grpHead.setAttribute("data-section-depth", String(depth));
      const countHtml = `<span class="text-xs text-slate-500">${esc(t("targets.section.count", { n: group.items.length }))}</span>`;
      const collapseTitle = t(collapsed ? "targets.section.expandTitle" : "targets.section.collapseTitle");
      const collapseHtml = `<button type="button" data-sec-collapse="${sectionId}" class="inline-flex items-center justify-center w-8 h-8 -my-1 rounded-md text-lg leading-none text-slate-400 hover:text-slate-200 hover:bg-panel2 shrink-0 focus-visible:ring-1 focus-visible:ring-emerald-500/70" title="${esc(collapseTitle)}" aria-label="${esc(collapseTitle)}" aria-expanded="${collapsed ? "false" : "true"}">${collapsed ? "▸" : "▾"}</button>`;
      // drop-hint остаётся и в режиме переименования: он `hidden`, то есть
      // визуально отсутствует, зато TASK-019 (DnD) получает единообразную
      // структуру заголовка и не обязан учитывать второй режим.
      const dropHintHtml = `<span class="drop-hint hidden text-xs text-emerald-400"></span>`;
      let controlsHtml;
      if (renaming) {
        // Имя — только через esc() и только в двойных кавычках: esc() НЕ
        // экранирует одинарную кавычку (03 §10.2, BR-19, MN-п.11).
        controlsHtml = `<input type="text" data-sec-rename-input="${group.id}" value="${esc(sectionName)}" maxlength="80" class="bg-panel2 border border-emerald-500/60 rounded px-2 py-0.5 text-sm font-semibold text-slate-100 w-56" aria-label="${esc(t("targets.section.renameTitle"))}" />
          ${sectionRenameParentHtml("data-sec-rename-parent", group.id, sectionName, sectionParentCandidates(state.sections, group.id), group.parent_id)}
          <button type="button" data-sec-rename-save="${group.id}" class="w-7 text-center px-1 text-emerald-400 hover:text-emerald-300" title="${esc(t("targets.section.saveTitle"))}" aria-label="${esc(t("targets.section.saveTitle"))}">✓</button>
          <button type="button" data-sec-rename-cancel="${group.id}" class="w-7 text-center px-1 text-slate-400 hover:text-slate-200" title="${esc(t("targets.section.cancelTitle"))}" aria-label="${esc(t("targets.section.cancelTitle"))}">✕</button>
          ${countHtml}
          ${dropHintHtml}`;
      } else {
        const buttonsHtml = isNone ? "" : `<span class="inline-flex items-center gap-0.5 ml-2 text-slate-500">
        <button data-sec-up="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-slate-200${edgeCls}" title="${esc(t("targets.section.moveUpTitle"))}" aria-label="${esc(t("targets.section.moveUpTitle"))}"${sibIdx === 0 ? " disabled" : ""}>↑</button>
        <button data-sec-down="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-slate-200${edgeCls}" title="${esc(t("targets.section.moveDownTitle"))}" aria-label="${esc(t("targets.section.moveDownTitle"))}"${sibIdx >= sibCount - 1 ? " disabled" : ""}>↓</button>
        <button data-sec-rename="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-slate-200" title="${esc(t("targets.section.renameTitle"))}" aria-label="${esc(t("targets.section.renameTitle"))}">✎</button>
        <button data-sec-addsub="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-emerald-300" title="${esc(t("targets.section.addSubTitle"))}" aria-label="${esc(t("targets.section.addSubTitle"))}">↳</button>
        <button data-sec-delete="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-red-400" title="${esc(t("targets.section.deleteTitle"))}" aria-label="${esc(t("targets.section.deleteTitle"))}">✕</button>
        <span class="text-slate-700 mx-1">│</span>
        <button data-sec-addtarget="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-emerald-300" title="${esc(t("targets.section.addTargetTitle"))}" aria-label="${esc(t("targets.section.addTargetTitle"))}">+</button>
      </span>`;
        controlsHtml = `<span class="text-sm font-medium text-slate-200 truncate max-w-[280px]">${esc(sectionName)}</span>
          ${countHtml}
          ${dropHintHtml}
          ${buttonsHtml}`;
      }
      const padStyle = depth > 0 ? ` style="padding-left:${depth * 16}px"` : "";
      grpHead.innerHTML = `<td colspan="${COLS}" class="px-3 py-2">
        <div class="flex flex-wrap items-center gap-2"${padStyle}>
          <input type="checkbox" data-select-group="${sectionId}" class="accent-emerald-500 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed" aria-label="${esc(t("targets.section.selectAllAria", { name: sectionName }))}"${group.items.length === 0 ? " disabled" : ""} />
          ${collapseHtml}
          ${controlsHtml}
        </div>
      </td>`;
      tbody.appendChild(grpHead);

      // Пустая группа
      if (group.items.length === 0) {
        const emptyRow = el("tr", "grp-empty" + (collapsed ? " hidden" : ""));
        const emptyKey = isNone ? "targets.section.noneEmpty" : "targets.section.empty";
        emptyRow.innerHTML = `<td colspan="${COLS}" class="px-3 py-3 text-xs text-slate-500 italic">${esc(t(emptyKey))}</td>`;
        tbody.appendChild(emptyRow);
      }

      // Строки целей
      for (const tgt of group.items) {
        const tgtScenarios = scenarios.filter((s) => s.socket === tgt.socket);
        const ctx = {
          hasSections: true,
          sections: state.sections,
          selected: state.targetSelection.has(tgt.socket),
          scenariosCount: tgtScenarios.length,
          draft: state.targetDrafts[tgt.socket] || null,
        };
        const row = targetRow(tgt, tgtScenarios, cmap[tgt.socket] || [], ctx);
        if (collapsed) row.classList.add("hidden");
        tbody.appendChild(row);
      }
      table.appendChild(tbody);
    }
  }

  // Делегирование событий (P2)
  attachTableListeners(table);

  wrap.appendChild(table);
  panel.appendChild(wrap);
  appendKbdHint(panel); // sr-only подсказка — ПОСЛЕДНИЙ узел панели (UX §6.3, §15.10 шаг 12)
}

/**
 * Шаги 9-15 §15.5.2: отрисовка панели из УЖЕ загруженного `state`.
 * Сетевых запросов не делает — поэтому этот же путь служит перерисовкой
 * при клиентской сортировке (TASK-015, PD-10: 0 запросов), а в дальнейшем
 * и при массовом выборе (TASK-016) и смене секции (TASK-017).
 *
 * @param {HTMLElement} panel          #targetsPanel с уже очищенным innerHTML
 * @param {string|null} focusSelector  токен возврата фокуса (§12.4); null — не возвращать
 */
function renderTargetsFromState(panel, focusSelector) {
  // Шаг 9: пустое состояние (§2.4)
  if (!state.targets.length) {
    panel.innerHTML = `<div class="text-slate-500 text-sm space-y-1"><div>${esc(t("empty.noTargets"))}</div><div class="text-xs text-slate-600">${esc(t("empty.noTargetsHint"))}</div></div>`;
    return;
  }

  // Шаг 10: группировка (Р-30: 4 параметра, сортировка ВНУТРИ групп — И-11)
  const groups = groupTargetsBySection(state.targets, state.sections, state.targetsSort, getLang());

  // Шаг 11: (Р-30: отдельный sortGroupItems ИЗБЫТОЧЕН)

  // Шаг 12: собрать DOM. `#massPanel` здесь НЕ создаётся: его отрисовывает
  // шаг 5 нормативного syncSelectionUI (UX §7.5) — единственное место, где узел
  // панели появляется и исчезает, иначе два пути создания разошлись бы.
  const cmap = conflictsMapOf(state.targets);
  renderTargetsTable(panel, groups, state.scenarios, cmap);

  // Шаг 13: restoreDrafts ПОСЛЕ рендера (ЛОВУШКА 4)
  restoreDrafts(panel);

  // Шаг 14: syncSelectionUI — 5 шагов UX §7.5, включая создание/удаление
  // #massPanel (TASK-016).
  syncSelectionUI();

  // Шаг 15: вернуть фокус (§12.4). Если узел не найден — фокус НЕ переносится
  // насильно: document.activeElement остаётся <body>, что приемлемо.
  if (focusSelector) {
    const restored = panel.querySelector(focusSelector);
    if (restored) restored.focus();
  }
}

/**
 * Перерисовка панели из УЖЕ загруженного `state`, БЕЗ сети (шаги 9-15).
 * Общий путь для клиентской сортировки (TASK-015) и CRUD секций (TASK-018):
 * везде, где серверное состояние не менялось либо уже записано в `state`.
 *
 * `captureDrafts` ОБЯЗАТЕЛЬНО до `innerHTML = ""` (ЛОВУШКА 4): несохранённые
 * inline-правки «URL содержит»/«Метод» переживают перерисовку (FR-M-14,
 * C4/PD-21). Это же закрывает триггеры (а) и (г) MN-п.12 (PR-06).
 *
 * @param {string|null} focusSelector токен возврата фокуса (§12.4, 03 §8.8)
 */
function rerenderTargetsPanel(focusSelector) {
  const panel = $("#targetsPanel");
  if (!panel) return;
  captureDrafts(panel);
  panel.innerHTML = "";
  renderTargetsFromState(panel, focusSelector);
}

/**
 * Селектор возврата фокуса для кнопок заголовка группы. `id` секции — число из
 * БД, поэтому `cssEsc` здесь формально избыточен, но применяется для
 * единообразия с прочими селекторами файла (03 §8.8).
 */
function secFocusSelector(attr, id) {
  return `[${attr}="${cssEsc(String(id))}"]`;
}

/**
 * Свернуть/развернуть группу секций целей (2.5.0, зеркало
 * toggleScenarioSectionCollapse). Чисто клиентское состояние в state, сети
 * нет; переживает перерисовки до перезагрузки страницы, фокус возвращается
 * на ту же кнопку-шеврон.
 *
 * @param {number|null} id null — группа «Без секции»
 */
export function toggleTargetSectionCollapse(id) {
  state.collapsedTargetSections = toggleCollapsed(state.collapsedTargetSections, id);
  rerenderTargetsPanel(secFocusSelector("data-sec-collapse", id === null ? "" : String(id)));
}

/**
 * Клик по заголовку сортируемой колонки (TASK-015, UX §9.5, арх. §9.6).
 * Цикл из трёх состояний: null → asc → desc → null, где третье состояние —
 * серверный порядок `ORDER BY socket`, а НЕ «обратная сортировка» (FR-O-4/5).
 * Активна не более чем одна колонка (FR-O-3, BR-16): клик по другой колонке
 * снимает маркер с прежней (AC-76) — это делает `nextSortState`.
 *
 * Сетевых запросов НЕ делает (PD-10, AC-5): данные уже в `state`, меняется
 * только порядок строк ВНУТРИ групп; порядок секций не меняется ни при каком
 * состоянии сортировки (И-11, FR-O-10). Toast не показывается: действие
 * мгновенное, обратимое и видимое (UX §9.5, принцип P4).
 */
export function onSortHeaderClick(key) {
  if (!SORT_KEYS.includes(key)) return; // мусор в data-sort не портит хранилище (AC-82)
  const panel = $("#targetsPanel");
  if (!panel) return;

  state.targetsSort = nextSortState(state.targetsSort, key);
  // Недоступность хранилища saveSort глушит сама (AC-83, F14) — рендер не
  // прерывается, состояние просто не переживёт перезагрузку.
  saveSort(state.targetsSort);

  // captureDrafts ДО innerHTML="" — внутри rerenderTargetsPanel (ЛОВУШКА 4).
  // Фокус возвращается на ту же кнопку заголовка (§12.4 п.4) — иначе
  // клавиатурный пользователь теряет позицию после первого же клика.
  rerenderTargetsPanel(`button[data-sort="${cssEsc(key)}"]`);
}

// ---------------------------------------------------------------------------
// Колонка «Секция»: <select>-эквивалент перемещения (TASK-017, UX §6)
// ---------------------------------------------------------------------------

/**
 * Переместить цель в секцию (или снять привязку) — UX §6.4, FR-S-18, TSM-004.
 *
 * ПОЛНОЦЕННЫЙ эквивалент DnD, а не «дополнение» или «заглушка»: тот же `PUT`,
 * тот же toast, та же перерисовка, тот же guard по `state.busySockets`
 * (FR-D-7, FR-D-8). Различий в результате между DnD и `<select>` быть не
 * должно, поэтому при программно отключённом DnD всё перемещение остаётся
 * доступно (AC-2 TASK-017).
 *
 * Метод — только `PUT` (PR-03): `PATCH` в проекте нет, `routers/settings.py:30`
 * объявляет `@router.put("/{socket:path}")`, а семантику частичного обновления
 * даёт `SettingUpdate.model_dump(exclude_unset=True)` (03 §5.3). Снятие
 * привязки — ЯВНЫЙ `{"section_id": null}`, а не `exclude_none`-семантика.
 *
 * @param {string} socket
 * @param {number|null} sectionId `null` — убрать цель из секции
 * @param {string} [focusKind] Куда вернуть фокус после перерисовки (§8.8):
 *   `"handle"` — на ручку `⠿` той же строки (путь DnD-`drop`), по умолчанию —
 *   на `<select data-section>` той же строки (путь TASK-017). Параметр
 *   ДОБАВЛЕН, а не заменён: существующие вызовы из двух аргументов сохраняют
 *   прежнее поведение, поэтому сертификация Волны 8 не затрагивается.
 */
export async function moveTargetToSection(socket, sectionId, focusKind) {
  // FR-D-7: общий с DnD guard. Повторный `change` (или `drop`) по цели с
  // запросом в полёте игнорируется, а не ставится в очередь.
  if (state.busySockets.has(socket)) return;

  const panel = $("#targetsPanel");
  const tr = panel && panel.querySelector(`tr[data-socket="${cssEsc(socket)}"]`);
  const sel = tr && tr.querySelector(`select[data-section="${cssEsc(socket)}"]`);

  // UX §5.6.1/§6.4: «эхо» жеста вместо спиннера — строка гаснет (CSS-блок 4,
  // `tr.wti-pending { opacity: .55 }`), `<select>` блокируется, `aria-busy`
  // объявляет состояние скринридеру. Значение `<select>` уже показывает
  // целевую секцию — его выставил сам пользователь.
  if (sel) sel.disabled = true;
  if (tr) {
    tr.classList.add("wti-pending");
    tr.setAttribute("aria-busy", "true");
  }
  state.busySockets.add(socket);
  try {
    await api(`/api/settings/${encodeURIComponent(socket)}`, {
      method: "PUT",
      body: JSON.stringify({ section_id: sectionId }),
    });
    // РОВНО ОДИН toast (BR-17). {name} берётся из `state.sections` через
    // sectionNameById, а НЕ из DOM: текст не должен зависеть от порядка
    // перерисовки, а конкатенация на клиенте запрещена (BR-21).
    toast(sectionId === null
      ? t("targets.section.unmoved", { socket })
      : t("targets.section.moved", {
        socket,
        name: sectionNameById(state.sections, sectionId, t("targets.section.none")),
      }), "ok");
  } catch (e) {
    // AC-4: классификация по `err.status`, сырой `detail` НЕ показывается.
    // api() бросает `new Error(detail)`, то есть `e.message` — это и есть
    // серверный detail; для 404/422 берём готовый ключ словаря (moveErrorKey,
    // Р-46). Для сети/500 ключа нет — показываем e.message и перерисовываем:
    // фактическое состояние сервера важнее догадки (UX §6.4, PD-23).
    const key = moveErrorKey(e && e.status);
    toast(key ? t(key, { socket }) : e.message, "err");
  } finally {
    state.busySockets.delete(socket);
    // PD-22/PD-23: сервер — источник правды, перерисовка ПОЛНАЯ и при успехе,
    // и при отказе. При отказе она же откатывает `<select>` к фактическому
    // состоянию (AC-38-эквивалент). Черновики и выбор сохраняются (И-9, FR-M-6).
    await loadTargetsView();
    // п.4 / AC-87 / NFR-4: фокус возвращается НА ТОТ ЖЕ элемент строки. Явно,
    // а не через шаг 2 loadTargetsView: `sel.disabled = true` снимает фокус с
    // активного элемента, поэтому к моменту перерисовки activeElement уже
    // <body> и штатный механизм возврата не срабатывает. §8.8 различает два
    // случая: после смены `<select>` — на тот же `<select data-section>`,
    // после DnD-`drop` — на ручку `⠿` той же строки (TASK-019 п.5).
    // Если цели больше нет (404) — fallback на `#btnNewTarget`, как в
    // focusAfterMass.
    const after = $("#targetsPanel");
    const fresh = after && (focusKind === "handle"
      ? after.querySelector(`[data-drag-handle="${cssEsc(socket)}"]`)
      : after.querySelector(`select[data-section="${cssEsc(socket)}"]`));
    if (fresh) fresh.focus();
    else {
      const nb = $("#btnNewTarget");
      if (nb) nb.focus();
    }
  }
}

/**
 * `change` на `<select data-section>` — нормативная последовательность UX §6.4.
 *
 * Два guard'а ДО запроса:
 *   FR-D-7 — цель уже в полёте: значение возвращается к прежнему, запрос НЕ
 *            отправляется;
 *   FR-D-6 — значение не изменилось (no-op): запрос НЕ отправляется, toast не
 *            показывается. Сравнение через normSectionId: сервер отдаёт
 *            `section_id` числом, а `<select>` — строкой.
 */
function onSectionSelectChange(sel) {
  const socket = sel.getAttribute("data-section");
  if (!socket) return;
  const current = state.targetsByName[socket];
  const currentId = current ? current.section_id : null;

  if (state.busySockets.has(socket)) {
    // «вернуть прежнее значение» (UX §6.4). Берём его из `state`, а не из DOM:
    // DOM уже показывает новый, отклонённый guard'ом выбор пользователя.
    sel.value = normSectionId(currentId) === null ? "" : String(currentId);
    return;
  }

  const raw = sel.value;
  const targetId = raw === "" ? null : Number(raw);
  // Мусор в value (NaN) не должен молча снимать привязку: JSON.stringify
  // превратил бы NaN в null. Возвращаем фактическое значение и выходим.
  if (targetId !== null && !Number.isInteger(targetId)) {
    sel.value = normSectionId(currentId) === null ? "" : String(currentId);
    return;
  }
  if (normSectionId(targetId) === normSectionId(currentId)) return;

  // Обработчик события не может ждать промис: ошибки глушатся внутри
  // moveTargetToSection (toast + перерисовка), неуправляемых отказов нет.
  void moveTargetToSection(socket, targetId);
}

// ---------------------------------------------------------------------------
// CRUD секций в UI (TASK-018, UX §4, арх. §8.7/§8.8)
// ---------------------------------------------------------------------------
// Разделение ответственности (К-6): `sections.js` — ТОЛЬКО транспорт, а весь
// toast, вся перерисовка и весь возврат фокуса — здесь. Цикла `targets ↔
// sections` нет, новых `window`-глобалов не добавляется (03 §8.1, §8.2).

/**
 * Слушатель «клик вне» живёт только пока режим переименования активен (Р-50).
 * Модульная переменная, а не поле `state`: это не данные вкладки, а техническая
 * ссылка на обработчик (03 §8.3).
 */
let renameOutsideHandler = null;

function disarmRenameOutsideCancel() {
  if (!renameOutsideHandler) return;
  document.removeEventListener("click", renameOutsideHandler, true);
  renameOutsideHandler = null;
}

/**
 * Р-50: «клик вне → отменило» (03 §13.3 п.3, AC-2 TASK-018). Нормативный
 * источник — архитектура, а не UX §4.4 («клик вне НЕ закрывает режим»):
 * расхождение двух документов разрешено в пользу `03` (прецедент Р-25).
 *
 * Фаза CAPTURE и `stopPropagation`: клик вне поля не должен одновременно
 * отменять переименование И выполнять действие по таблице, которая в этот же
 * момент перерисовывается (иначе клик по ↑ соседней секции сдвинул бы её
 * «в подарок»). Клик по самому полю, ✓ и ✕ режим НЕ прерывает.
 */
function armRenameOutsideCancel() {
  disarmRenameOutsideCancel();
  renameOutsideHandler = (e) => {
    const inside = e.target.closest
      && e.target.closest("[data-sec-rename-input], [data-sec-rename-parent], [data-sec-rename-save], [data-sec-rename-cancel]");
    if (inside) return;
    e.stopPropagation();
    cancelSectionRename();
  };
  document.addEventListener("click", renameOutsideHandler, true);
}

/** Выход из режима переименования БЕЗ перерисовки (идемпотентен). */
function exitSectionRenameMode() {
  state.renamingSectionId = null;
  disarmRenameOutsideCancel();
}

/** Активен ли режим переименования — нужно для приоритета `Esc` (UX §4.2 п.3). */
export function isSectionRenameActive() {
  return state.renamingSectionId !== null;
}

/** Текст ошибки имени: `errTooLong` требует `{max}`, `errDuplicate` — `{name}`. */
function sectionNameError(key, name) {
  return t(key, { name, max: SECTION_NAME_MAX });
}

// Форма создания секции (счётчик, открытие/закрытие, отправка, выбор родителя)
// вынесена в targetsSectionForm.js (2.4.0, лимит Р-47 п.3: targets.js ≤ 1500 строк).
// Функции реэкспортированы выше для app.js (toggleSectionForm и др.).

/**
 * Вход в режим inline-переименования (UX §4.4, PD-17, FR-S-10, AC-8/AC-9).
 * Режим рисуется ОБЩИМ путём рендера (`renderTargetsTable`), а не DOM-хирургией
 * в заголовке: один источник разметки — нет расхождения двух её копий.
 */
export function startSectionRename(id) {
  if (state.renamingSectionId !== null || state.renamingTargetSocket !== null) return;   // один режим за раз
  if (!sectionById(state.sections, id)) return;   // секции уже нет (PD-23)
  state.renamingSectionId = id;
  // UX §4.4: input.focus() + input.select() — имя выделено целиком, один
  // keystroke заменяет его. focus() делает шаг 15 renderTargetsFromState.
  rerenderTargetsPanel(secFocusSelector("data-sec-rename-input", id));
  const panel = $("#targetsPanel");
  const input = panel && panel.querySelector(secFocusSelector("data-sec-rename-input", id));
  if (input) input.select();
  armRenameOutsideCancel();
}

/**
 * Отмена переименования (AC-9): прежнее имя восстановлено, запрос НЕ отправлен,
 * toast НЕ показан. Перерисовка из `state` (сети нет), фокус — на ✎ этой же
 * секции (03 §8.8).
 */
export function cancelSectionRename() {
  if (state.renamingSectionId === null) return;
  const id = state.renamingSectionId;
  exitSectionRenameMode();
  rerenderTargetsPanel(secFocusSelector("data-sec-rename", id));
}

/** submitting режима переименования: ✓ и ✕ disabled, <input> readonly (UX §4.4). */
function setRenameBusy(id, busy) {
  const panel = $("#targetsPanel");
  if (!panel) return;
  for (const attr of ["data-sec-rename-save", "data-sec-rename-cancel", "data-sec-rename-parent"]) {
    const b = panel.querySelector(secFocusSelector(attr, id));
    if (b) b.disabled = busy;
  }
  const input = panel.querySelector(secFocusSelector("data-sec-rename-input", id));
  if (input) input.readOnly = busy;
}

/**
 * Сохранить новое имя (FR-S-10, AC-8). Перерисовка ПОЛНАЯ и с сети: новое имя
 * обязано попасть и в заголовок группы, и в `<select>` каждой строки, и в
 * `<select>` формы «Новая цель» — три разных места, два из них вне таблицы.
 */
export async function commitSectionRename(id) {
  const panel = $("#targetsPanel");
  const input = panel && panel.querySelector(secFocusSelector("data-sec-rename-input", id));
  // `readOnly` — признак уже идущей отправки (FR-M-18): повторный Enter/клик
  // по ✓ игнорируется, а не ставится в очередь.
  if (!input || input.readOnly) return;

  const { name, errorKey } = validateSectionName(input.value);
  if (errorKey) {
    toast(sectionNameError(errorKey, name), "err");
    input.focus();
    input.select();
    return;
  }
  // Локальная предпроверка дубля — СИММЕТРИЧНАЯ созданию (submitSectionForm):
  // без неё переименование в уже занятое имя стоило бы лишнего кругового
  // запроса и отличалось бы поведением от создания той же операции.
  // Сама секция исключается по id, иначе имя «без изменений» стало бы дублем.
  // Сервер остаётся источником истины: при устаревшем `state.sections` 409
  // обрабатывает catch ниже (п.7, Р-29).
  const lower = name.toLowerCase();
  if (state.sections.some((s) => s.id !== id
      && String(s.name || "").trim().toLowerCase() === lower)) {
    toast(t("targets.section.errDuplicate", { name }), "err");
    input.focus();
    input.select();
    return;
  }
  // 2.4.0: родитель из <select> в строке переименования. Tri-state:
  // изменился → передаём (null = верхний уровень), не изменился → undefined.
  const parentSel = panel && panel.querySelector(secFocusSelector("data-sec-rename-parent", id));
  const currentSection = sectionById(state.sections, id);
  const currentParentId = currentSection && currentSection.parent_id !== undefined
    ? currentSection.parent_id : null;
  let nextParentId = currentParentId;
  if (parentSel) {
    const rawParent = parentSel.value;
    nextParentId = rawParent === "" ? null : Number(rawParent);
    if (nextParentId !== null && (!Number.isInteger(nextParentId)
        || !state.sections.some((s) => s.id === nextParentId))) {
      toast(t("targets.section.errParentInvalid"), "err");
      input.focus();
      input.select();
      return;
    }
  }
  const parentChanged = normSectionId(nextParentId) !== normSectionId(currentParentId);
  setRenameBusy(id, true);
  try {
    await renameSection(id, name, parentChanged ? nextParentId : undefined);
    // Режим закрывается ДО перерисовки: иначе loadTargetsView отрисовал бы
    // заголовок группы полем ввода с уже сохранённым именем.
    exitSectionRenameMode();
    toast(t("targets.section.renamed", { name }), "ok");
    await loadTargetsView();
    const fresh = $("#targetsPanel");
    const back = fresh && fresh.querySelector(secFocusSelector("data-sec-rename", id));
    if (back) back.focus();
  } catch (e) {
    // UX §4.4 error: режим СОХРАНЯЕТСЯ, введённое значение не теряется —
    // закрытие режима при ошибке было бы ровно той потерей ввода, против
    // которой направлен FR-M-14.
    const key = sectionErrorKey(e && e.status);
    let message;
    if (key === "targets.section.errEmptyName" && parentChanged && e && e.status === 422) {
      message = t("targets.section.errParentInvalid");
    } else {
      message = key ? sectionNameError(key, name) : e.message;
    }
    toast(message, "err");
    setRenameBusy(id, false);
    input.focus();
    input.select();
  }
}

/** На время запроса ОБЕ кнопки ↑ ↓ этой секции disabled (UX §4.6, FR-M-18). */
function setSectionOrderBusy(id, busy) {
  const panel = $("#targetsPanel");
  if (!panel) return;
  for (const attr of ["data-sec-up", "data-sec-down"]) {
    const b = panel.querySelector(secFocusSelector(attr, id));
    if (b) b.disabled = busy;
  }
}

/**
 * Изменить порядок секций стрелкой (UX §4.6, FR-S-13, PD-04, AC-24).
 *
 * Toast НЕ показывается (FR-S-13): перемещение полосы заголовка — достаточный
 * фидбек, действие обратимо одним кликом (принцип P4). Анимации нет: полная
 * перерисовка делает FLIP дорогим, а мгновенный обмен читается однозначно.
 *
 * @param {number} id
 * @param {number} delta `-1` — вверх, `1` — вниз
 */
export async function moveSection(id, delta) {
  // 2.4.0: перемещение среди СВОИХ сиблингов (поддерево едет целиком).
  // null — секции нет или она уже на краю группы (ND-п.22): запрос не идёт.
  const next = moveSectionInTree(state.sections, id, delta);
  if (!next) return;

  setSectionOrderBusy(id, true);
  try {
    // PD-22: перерисовка из ОТВЕТА сервера, отдельный GET не нужен. Цели не
    // менялись, поэтому сети хватает одного запроса (триггер (г) MN-п.12 —
    // черновики сохраняет rerenderTargetsPanel).
    state.sections = await reorderSections(next);
    // Порядок опций поля «Секция» в форме «Новая цель» нормативно следует
    // `order_index` (02 §15.3 п.1), поэтому после reorder оно синхронизируется
    // так же, как заголовки групп и `<select>` в строках (FR-S-10).
    syncNewTargetSectionField();
    syncSectionParentSelect();
    rerenderTargetsPanel(secFocusSelector(delta < 0 ? "data-sec-up" : "data-sec-down", id));
  } catch (e) {
    toast(e.message, "err");
    // AC-15: порядок откатывается к серверному — свежие данные, не догадка.
    await loadTargetsView();
  } finally {
    // После перерисовки узлы новые и уже разблокированы — вызов страховочный.
    setSectionOrderBusy(id, false);
  }
}

/**
 * Удалить секцию (UX §4.5, FR-S-11, PD-03, BR-3, AC-10).
 *
 * Цели ОСВОБОЖДАЮТСЯ, а не удаляются (FK `ON DELETE SET NULL`), поэтому выбор
 * целей сохраняется ЦЕЛИКОМ (FR-M-6): `pruneSelection` внутри loadTargetsView не
 * находит выбывших socket'ов, и `#massPanel` остаётся с тем же счётчиком.
 */
export async function deleteSectionFlow(id) {
  const section = sectionById(state.sections, id);
  if (!section) return;                                   // PD-23
  const name = section.name || "";
  // `normSectionId` возвращает СТРОКУ (или null), а `id` приходит числом из
  // data-атрибута: сравнение `String === Number` дало бы всегда false и
  // confirm для НЕПУСТОЙ секции утверждал бы «В ней нет целей» (FR-S-11).
  // Нормализуются ОБЕ стороны — тот же приём, что в targetRow и onSectionSelectChange.
  const want = normSectionId(id);
  const count = state.targets.filter((tg) => normSectionId(tg.section_id) === want).length;
  const message = count > 0
    ? t("targets.section.deleteConfirm", { name, count })
    : t("targets.section.deleteConfirmEmpty", { name });
  if (!(await confirmDialog(message))) return;

  const panel = $("#targetsPanel");
  const delBtn = panel && panel.querySelector(secFocusSelector("data-sec-delete", id));
  if (delBtn) delBtn.disabled = true;                     // FR-M-18
  try {
    const res = await deleteSection(id);
    // Число — из поля `released` ответа (FR-S-22), а не из локального подсчёта:
    // между confirm и ответом в секцию могли добавить цель (гонки, 03 §11.3).
    const released = res && Number.isInteger(res.released) ? res.released : count;
    toast(released > 0
      ? t("targets.section.deletedReleased", { name, count: released })
      : t("targets.section.deletedEmpty", { name }), "ok");
    if (state.renamingSectionId === id) exitSectionRenameMode();
    await loadTargetsView();
  } catch (e) {
    // 404 → sectionErrorKey === null → показываем сообщение API и перерисовываем:
    // секции уже нет (PD-23, Р-29).
    const key = sectionErrorKey(e && e.status);
    toast(key ? sectionNameError(key, name) : e.message, "err");
    await loadTargetsView();
  } finally {
    // Узел ✕ удалён вместе с группой → фокус на #btnNewSection (03 §8.8,
    // NFR-4: фокус MUST NOT оказываться в удалённом узле).
    const back = $("#btnNewSection");
    if (back) back.focus();
  }
}

/**
 * «+» в заголовке секции → форма «Новая цель» с предвыбранной секцией
 * (UX §4.7, FR-S-16). `scrollIntoView` обязателен: заголовок группы может быть
 * на три экрана ниже формы, без прокрутки клик выглядит «мёртвым».
 * `block: "nearest"` — минимально необходимая прокрутка.
 */
export function openNewTargetFormInSection(id) {
  const nsForm = $("#newSectionForm");
  if (nsForm) nsForm.classList.add("hidden");             // PD-18
  const form = $("#newTargetForm");
  if (!form) return;
  form.classList.remove("hidden");
  syncNewTargetSectionField();
  const sel = $("#ntSection");
  if (sel) sel.value = String(id);
  form.scrollIntoView({ block: "nearest", behavior: "smooth" });
  const nameInput = $("#ntName");
  if (nameInput) nameInput.focus();
}

// ---------------------------------------------------------------------------
// Вкладка «Цели»: загрузка и отрисовка всех целей (16 шагов, 02 §15.5.2)
// ---------------------------------------------------------------------------
export async function loadTargetsView() {
  // **R6** (03 §8.5, правило архитектора): перерисовка ВО ВРЕМЯ DRAG запрещена.
  // Полная перерисовка уничтожает узел, который браузер считает источником
  // перетаскивания, а поведение при этом спецификацией не определено: Chrome
  // молча отменяет drag БЕЗ `dragend` (состояние «залипает»), Firefox может
  // продолжить тащить «призрак» несуществующего узла. Поэтому запрос
  // запоминается во флаге и выполняется в `dragend` уже после очистки
  // `dragState` (MN-п.5). Источники перерисовки во время drag реальны:
  // live-канал WebSocket (`ws.py`), вторая вкладка браузера, фоновый
  // `loadTargets()` из `init()`.
  if (isDragging(dndState)) {
    dndState.pendingRerender = true;
    return;
  }

  // Шаг 1
  const panel = $("#targetsPanel");
  if (!panel) return;

  // Шаг 2: запомнить активный элемент (§12.4, арх. §8.8)
  const activeEl = document.activeElement;
  const focusInPanel = activeEl && panel.contains(activeEl);
  let focusSelector = null;
  if (focusInPanel && activeEl) {
    // Простой селектор для возврата фокуса
    const ds = activeEl.dataset;
    if (ds && ds.savesetting) focusSelector = `[data-savesetting="${cssEsc(ds.savesetting)}"]`;
    else if (ds && ds.toggleenabled) focusSelector = `[data-toggleenabled="${cssEsc(ds.toggleenabled)}"]`;
    else if (ds && ds.deltarget) focusSelector = `[data-deltarget="${cssEsc(ds.deltarget)}"]`;
    else if (ds && ds.openscenarios) focusSelector = `[data-openscenarios="${cssEsc(ds.openscenarios)}"]`;
    else if (ds && ds.url) focusSelector = `input[data-url="${cssEsc(ds.url)}"]`;
    else if (ds && ds.section) focusSelector = `select[data-section="${cssEsc(ds.section)}"]`;
    else if (ds && ds.secCollapse !== undefined) focusSelector = secFocusSelector("data-sec-collapse", ds.secCollapse);
    // Ручка ⠿ — §8.8: после перерисовки, вызванной DnD, фокус возвращается на
    // ручку той же строки. Ветвь нужна и для штатного шага 2, потому что
    // `moveTargetToSection(…, "handle")` фокусирует ручку ДО `await`, то есть
    // к моменту следующей перерисовки activeElement — уже она.
    else if (ds && ds.dragHandle) focusSelector = `[data-drag-handle="${cssEsc(ds.dragHandle)}"]`;
    else if (ds && ds.sort) focusSelector = `button[data-sort="${cssEsc(ds.sort)}"]`;
  }

  // Шаг 3: captureDrafts ДО innerHTML="" (ЛОВУШКА 4)
  captureDrafts(panel);

  // Шаг 4: skeleton + aria-busy
  panel.innerHTML = skeletonRows(2);
  panel.setAttribute("aria-busy", "true");

  try {
    // Шаг 5: три запроса параллельно (ЛОВУШКА 5, TSM-006, К-11)
    const [, scenarios, sections] = await Promise.all([
      fetchTargets(),
      api("/api/scenarios"),
      loadSections(),
    ]);

    // Шаг 6
    state.sections = sections;
    state.scenarios = scenarios;
    // ПОРЯДОК КРИТИЧЕН (ловушка, найденная гейтом Волны 9): `fetchTargets()` из
    // шага 5 вызывает `fillTargetSelects()` → `syncNewTargetSectionField()`, но
    // `state.sections` в тот момент ещё ПРЕЖНИЙ. Без явного повторного вызова
    // поле «Секция» в форме «Новая цель» отставало бы на одну загрузку: при
    // 0 → 1 секция оно осталось бы скрытым (FR-S-20), а после переименования
    // показывало бы старое имя (FR-S-10: новое имя MUST появиться во всех трёх
    // местах). Вызов идемпотентен и дёшев (только innerHTML одного <select>).
    syncNewTargetSectionField();
    syncSectionParentSelect();
    // Сортировка читается при каждом открытии вкладки (TASK-015 п.6, PD-10):
    // легаси-запись без `v` принимается, мусор → defaultSort() (AC-82).
    state.targetsSort = loadSort();
    // Инвариант: режим inline-переименования НЕ переживает сетевую перезагрузку
    // вкладки. Иначе заголовок группы отрисовался бы полем ввода с СЕРВЕРНЫМ
    // именем, молча выбросив несохранённый ввод пользователя. Вход/выход в режим
    // идут только через rerenderTargetsPanel (без сети), поэтому снятие здесь
    // не ломает ни один штатный путь.
    exitSectionRenameMode(); exitTargetRenameMode();

    // Шаг 7
    panel.innerHTML = "";
    panel.setAttribute("aria-busy", "false");

    // Шаг 8: pruneSelection
    state.targetSelection = pruneSelection(state.targetSelection, state.targets);

    // Шаги 9-15: отрисовка из уже загруженного state (общий путь с
    // перерисовкой без сети — PD-10; см. renderTargetsFromState)
    renderTargetsFromState(panel, focusInPanel ? focusSelector : null);
  } catch (e) {
    // Шаг 16: панель ошибки. Выбор СБРАСЫВАЕТСЯ (FR-M-6, строка «Ошибка
    // загрузки списка целей»): состояние ошибки не имеет строк, поэтому
    // сохранённый выбор означал бы массовую панель над текстом ошибки (AC-44).
    console.error(e);
    state.targetSelection.clear();
    panel.setAttribute("aria-busy", "false");
    panel.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadTargetsView()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}

// ---------------------------------------------------------------------------
// Создать цель из URL соединения (S1-1).
// ---------------------------------------------------------------------------
export function createTargetFromConn(log) {
  const url = log.url || "";
  let urlMatch = url;
  let kind = "ws";
  try {
    const u = new URL(url);
    urlMatch = (u.pathname || "/") + (u.search || "");
    kind = u.protocol === "wss:" || u.protocol === "ws:" ? "ws" : "http";
  } catch { /* fallback to raw URL */ }
  window.setTab("targets");
  // PD-18 (UX §4.1, §15.2 п.9): две inline-формы не открыты одновременно.
  const nsForm = $("#newSectionForm");
  if (nsForm) nsForm.classList.add("hidden");
  $("#newTargetForm").classList.remove("hidden");
  syncNewTargetSectionField();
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
