// backend/static/modules/scenarioSections.js
//
// Секции сценариев (2.2.0): группировка списка вкладки «Сценарии», CRUD секций,
// inline-переименование, collapse, ручной порядок и drag&drop карточек между
// секциями. ПО АНАЛОГИИ с секциями целей (targets.js + targetsDnd.js), без
// перепроектирования: те же потоки, те же guard'ы, тот же возврат фокуса.
//
// ---------------------------------------------------------------------------
// КОНТРАКТ МОДУЛЯ (тот же, что у targetsRename.js / targetsDnd.js)
// ---------------------------------------------------------------------------
// 1. АЦИКЛИЧНОСТЬ. Этот файл НЕ импортирует `./scenarios.js`. Функции
//    представления ИНЖЕКТИРУЮТСЯ через `initScenarioSections(deps)` из
//    `scenarios.js` на уровне модуля (hoisted-function, ссылка валидна уже в
//    момент вычисления модуля). Ребро графа ровно одно:
//    `scenarios.js → scenarioSections.js`.
// 2. Слушатели (клики заголовков групп, keydown переименования, 6 DnD-событий)
//    вешаются на СТАБИЛЬНЫЙ `#scenariosPanel` ровно один раз — приём
//    `attachDragHandlers` (targetsDnd): список пересоздаётся каждым рендером.
// 3. DnD — адаптация targetsDnd.js под div-карточки (вместо tbody/tr):
//    R1 — данные только в `dragState`, не в `dataTransfer`;
//    R2 — `dragleave` с проверкой `relatedTarget`;
//    R3 — курсор управляется `dropEffect`, не CSS;
//    R4 — очистка ТОЛЬКО в `dragend`;
//    R5 — `setDragImage` синхронно;
//    R6 — перерисовка во время drag запрещена (`deferScenarioRerenderIfDragging`
//    вызывается из `loadScenariosView`/`renderScenariosList`, флаг исполняется
//    в `dragend`).
// 4. Чистая логика (группировка, классификация ошибок, collapse) — в
//    DOM-free `scenarioSectionsCore.js` с node-тестами; транспорт — в
//    `scenarioSectionsApi.js`. Здесь только DOM, toast и возврат фокуса.
//
// Перемещение сценария сохраняет whole-document контракт (ADR-006): GET
// текущего документа → PUT с полным набором правил и новым `section_id`.
// Опустить rules нельзя: `ScenarioIn.rules` по умолчанию `[]` — правила
// были бы стёрты.

import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import { $, el, esc, toast, confirmDialog, cssEsc } from "./utils.js";
import {
  createScenarioSection, renameScenarioSection, deleteScenarioSection, reorderScenarioSections,
} from "./scenarioSectionsApi.js";
import {
  groupScenariosBySection, scenarioMoveErrorKey, sectionCollapseKey, toggleCollapsed,
} from "./scenarioSectionsCore.js";
import {
  normSectionId, moveSectionInTree, orderSectionsTree, sectionParentCandidates,
  validateSectionName, sectionErrorKey, SECTION_NAME_MAX,
} from "./targetsCore.js";
import { sectionById, sectionNameById } from "./sections.js";
import { fillParentSelect, sectionRenameParentHtml } from "./sectionTreeUi.js";

// Инжектированные зависимости представления (п.1 контракта). Объявлены `null`:
// случайный вызов до initScenarioSections обязан упасть явно.
let loadScenariosView = null;
let rerenderScenariosList = null;
let renderScenarioCard = null;
let openScenarioEditor = null;

// Держатель транзиентного состояния DnD (образец createDndState, п.2 контракта
// targetsDnd): `dragState` — {id, card, fromSectionId} либо null; очистка
// только в dragend (R4). Владелец — этот модуль, не state.js.
const dndState = { dragState: null, pendingRerender: false };
// Сценарии с запросом перемещения в полёте — guard от повторных drop (FR-D-7).
const busyScenarioIds = new Set();

/**
 * Единственная точка настройки модуля. Вызывается из `scenarios.js` ровно один
 * раз, на уровне модуля; заодно вешает делегированные слушатели на панель.
 *
 * @param {{loadScenariosView: Function, rerenderScenariosList: Function,
 *   renderScenarioCard: Function, openScenarioEditor: Function}} deps
 * @throws {TypeError} если хотя бы одна зависимость не передана
 */
export function initScenarioSections(deps) {
  const reload = deps && deps.loadScenariosView;
  const rerender = deps && deps.rerenderScenariosList;
  const renderCard = deps && deps.renderScenarioCard;
  const openEditor = deps && deps.openScenarioEditor;
  if (typeof reload !== "function" || typeof rerender !== "function"
      || typeof renderCard !== "function" || typeof openEditor !== "function") {
    throw new TypeError(
      "initScenarioSections(deps): требуются функции loadScenariosView, rerenderScenariosList, renderScenarioCard и openScenarioEditor");
  }
  loadScenariosView = reload;
  rerenderScenariosList = rerender;
  renderScenarioCard = renderCard;
  openScenarioEditor = openEditor;
  const panel = $("#scenariosPanel");
  if (panel) {
    attachScenarioSectionListeners(panel);
    attachScenarioDragHandlers(panel);
  }
}

/**
 * R6: перерисовка ВО ВРЕМЯ DRAG запрещена (полная перерисовка уничтожает
 * узел-источник drag, поведение браузера не определено). Вызывается из
 * `loadScenariosView` и `renderScenariosList`: при активном drag запрос
 * запоминается во флаге и исполняется в `dragend` после очистки `dragState`.
 *
 * @returns {boolean} true — вызывающий код обязан прервать перерисовку
 */
export function deferScenarioRerenderIfDragging() {
  if (!dndState.dragState) return false;
  dndState.pendingRerender = true;
  return true;
}

// ---------------------------------------------------------------------------
// Разметка DnD-аффорданса (образец dragHandleHtml/appendKbdHint, targetsDnd)
// ---------------------------------------------------------------------------
// Классы ручки — дословно по образцу targetsDnd (DRAG_HANDLE_CLS).
const SCEN_DRAG_HANDLE_CLS = "wti-drag-handle inline-flex items-center justify-center w-5 h-5 -ml-1 mr-1 align-middle rounded text-slate-600 cursor-grab active:cursor-grabbing hover:text-slate-300 hover:bg-panel2 focus-visible:ring-1 focus-visible:ring-emerald-500/70 focus-visible:text-slate-200";

/**
 * HTML ручки перетаскивания карточки сценария. `draggable="true"` — ТОЛЬКО на
 * ручке, не на карточке: draggable-предок ломает выделение текста и клики по
 * контролам. `role="button"` + `tabindex="0"` дают достижимость Tab; Enter/Space
 * открывают редактор сценария, где есть селект секции (клавиатурный путь).
 *
 * @param {{id: number, name: string}} s сценарий (элемент state.scenarios)
 * @returns {string} фрагмент `<span>`; вставляется в line1 карточки ПЕРЕД бейджем
 */
export function scenarioDragHandleHtml(s) {
  const label = esc(t("scen.section.dragHandleTitle", { name: s.name }));
  return `<span class="${SCEN_DRAG_HANDLE_CLS}" data-scen-drag-handle="${s.id}" role="button" tabindex="0" draggable="true" title="${label}" aria-label="${label}" aria-describedby="wti-scen-drag-kbd-hint">\u283f</span>`;
}

/**
 * Визуально скрытая подсказка клавиатурного пути — ЕДИНСТВЕННАЯ на список,
 * последний узел `#scenariosPanel` (образец appendKbdHint). Пересоздаётся при
 * каждой перерисовке вместе с ручками.
 *
 * @param {HTMLElement} panel `#scenariosPanel` с уже отрисованным списком
 */
export function appendScenarioKbdHint(panel) {
  const hint = document.createElement("div");
  hint.id = "wti-scen-drag-kbd-hint";
  hint.className = "sr-only";
  hint.textContent = t("scen.section.dragKbdHint");
  panel.appendChild(hint);
}

// ---------------------------------------------------------------------------
// Группированный рендер (вызывается из renderScenariosList при >0 секций)
// ---------------------------------------------------------------------------

/**
 * Строит N+1 групп «секция → карточки» внутри панельного контейнера.
 * При 0 секций вызывающий код рисует прежний плоский список (без заголовков
 * и ручек) — этот путь сюда не попадает.
 *
 * @param {HTMLElement} card контейнер `bg-panel border ...` из renderScenariosList
 * @param {Array<object>} items отфильтрованные сценарии (порядок API)
 */
export function renderScenarioGroups(card, items) {
  const groups = groupScenariosBySection(items, state.scenarioSections);
  const wrap = el("div", "space-y-3");
  // 2.4.0: группы идут в плоском DFS-порядке; потомки свёрнутого предка не
  // рендерятся вовсе. Стек флагов `collapsed` по глубине: `stack[d]` — свёрнут
  // ли предок на глубине d. «Без секции» (id === null) — всегда верхний уровень.
  const collapsedStack = [];
  for (const group of groups) {
    if (group.id === null) {
      wrap.appendChild(buildScenarioGroup(group));
      continue;
    }
    const depth = Number.isInteger(group.depth) ? group.depth : 0;
    while (collapsedStack.length > depth) collapsedStack.pop();
    const hiddenByParent = collapsedStack.some(Boolean);
    const collapsed = state.collapsedScenarioSections.has(sectionCollapseKey(group.id));
    collapsedStack.push(collapsed);
    if (hiddenByParent) continue;
    wrap.appendChild(buildScenarioGroup(group));
  }
  card.appendChild(wrap);
}

/** Одна группа: заголовок (collapse/порядок/переименование/удаление) + тело. */
function buildScenarioGroup(group) {
  const isNone = group.id === null;
  const sectionId = isNone ? "" : String(group.id);
  const sectionName = isNone ? t("targets.section.none") : (group.name || "");
  const depth = Number.isInteger(group.depth) ? group.depth : 0;
  const collapsed = state.collapsedScenarioSections.has(sectionCollapseKey(group.id));
  const renaming = !isNone && state.renamingScenarioSectionId === group.id;

  const grp = el("div", "scen-group border border-edge rounded-md overflow-hidden");
  grp.setAttribute("data-scen-section-id", sectionId);
  grp.setAttribute("data-section-name", sectionName);
  grp.setAttribute("data-scen-section-depth", String(depth));
  // 2.4.0: вложенность — отступом (DOM-узлы остаются плоскими ради DnD).
  if (depth > 0) grp.style.marginLeft = `${depth * 16}px`;

  // Заголовок группы. Два режима: обычный и inline-переименование (образец
  // targets.js): в режиме переименования кнопки ↑ ↓ ✎ ✕ НЕ рендерятся —
  // иначе клик по ✕ во время правки имени породил бы confirm с устаревшим
  // именем. Collapse остаётся в обоих режимах (безопасен, не меняет данных).
  const head = el("div", "grp-head flex flex-wrap items-center gap-2 px-3 py-2 bg-panel2/60");
  const collapseTitle = t(collapsed ? "scen.section.expandTitle" : "scen.section.collapseTitle");
  const collapseHtml = `<button type="button" data-scen-sec-collapse="${sectionId}" class="inline-flex items-center justify-center w-8 h-8 -my-1 rounded-md text-lg leading-none text-slate-400 hover:text-slate-200 hover:bg-panel2 shrink-0 focus-visible:ring-1 focus-visible:ring-emerald-500/70" title="${esc(collapseTitle)}" aria-label="${esc(collapseTitle)}" aria-expanded="${collapsed ? "false" : "true"}">${collapsed ? "▸" : "▾"}</button>`;
  const countHtml = `<span class="text-xs text-slate-500">${esc(t("scen.section.count", { n: group.items.length }))}</span>`;
  // drop-hint остаётся и в режиме переименования: он hidden, зато DnD получает
  // единообразную структуру заголовка (образец targets.js).
  const dropHintHtml = `<span class="drop-hint hidden text-xs text-emerald-400"></span>`;
  let controlsHtml;
  if (renaming) {
    // Имя — только через esc() и только в двойных кавычках (BR-19).
    controlsHtml = `<input type="text" data-scen-sec-rename-input="${group.id}" value="${esc(sectionName)}" maxlength="80" class="bg-panel2 border border-emerald-500/60 rounded px-2 py-0.5 text-sm font-semibold text-slate-100 w-56" aria-label="${esc(t("targets.section.renameTitle"))}" />
      ${sectionRenameParentHtml("data-scen-sec-rename-parent", group.id, sectionName, sectionParentCandidates(state.scenarioSections, group.id), group.parent_id)}
      <button type="button" data-scen-sec-rename-save="${group.id}" class="w-7 text-center px-1 text-emerald-400 hover:text-emerald-300" title="${esc(t("targets.section.saveTitle"))}" aria-label="${esc(t("targets.section.saveTitle"))}">✓</button>
      <button type="button" data-scen-sec-rename-cancel="${group.id}" class="w-7 text-center px-1 text-slate-400 hover:text-slate-200" title="${esc(t("targets.section.cancelTitle"))}" aria-label="${esc(t("targets.section.cancelTitle"))}">✕</button>
      ${countHtml}
      ${dropHintHtml}`;
  } else {
    // Доступность стрелок (образец UX §4.6): ↑ у первой и ↓ у последней
    // отключены; у группы «Без секции» кнопок порядка/CRUD нет вовсе.
    const secIdx = isNone ? -1 : state.scenarioSections.findIndex((s) => s.id === group.id);
    const sibIdx = Number.isInteger(group.sibling_index) ? group.sibling_index : secIdx;
    const sibCount = Number.isInteger(group.sibling_count)
      ? group.sibling_count : state.scenarioSections.length;
    const edgeCls = " disabled:opacity-40 disabled:cursor-not-allowed";
    const buttonsHtml = isNone ? "" : `<span class="inline-flex items-center gap-0.5 ml-2 text-slate-500">
      <button type="button" data-scen-sec-up="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-slate-200${edgeCls}" title="${esc(t("targets.section.moveUpTitle"))}" aria-label="${esc(t("targets.section.moveUpTitle"))}"${sibIdx === 0 ? " disabled" : ""}>↑</button>
      <button type="button" data-scen-sec-down="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-slate-200${edgeCls}" title="${esc(t("targets.section.moveDownTitle"))}" aria-label="${esc(t("targets.section.moveDownTitle"))}"${sibIdx >= sibCount - 1 ? " disabled" : ""}>↓</button>
      <button type="button" data-scen-sec-rename="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-slate-200" title="${esc(t("targets.section.renameTitle"))}" aria-label="${esc(t("targets.section.renameTitle"))}">✎</button>
      <button type="button" data-scen-sec-addsub="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-emerald-300" title="${esc(t("targets.section.addSubTitle"))}" aria-label="${esc(t("targets.section.addSubTitle"))}">↳</button>
      <button type="button" data-scen-sec-delete="${group.id}" class="w-6 text-center px-1 text-slate-400 hover:text-red-400" title="${esc(t("targets.section.deleteTitle"))}" aria-label="${esc(t("targets.section.deleteTitle"))}">✕</button>
    </span>`;
    controlsHtml = `<span class="text-sm font-medium text-slate-200 truncate max-w-[280px]">${esc(sectionName)}</span>
      ${countHtml}
      ${dropHintHtml}
      ${buttonsHtml}`;
  }
  head.innerHTML = `${collapseHtml}${controlsHtml}`;
  grp.appendChild(head);

  // Тело группы: карточки сценариев (renderScenarioCard = scenarioRow) либо
  // пустая подсказка. Свёрнутая группа скрывает тело, но остаётся drop-зоной.
  const body = el("div", "scen-group-body p-2 space-y-2" + (collapsed ? " hidden" : ""));
  if (group.items.length === 0) {
    const emptyKey = isNone ? "scen.section.noneEmpty" : "scen.section.empty";
    body.appendChild(el("div", "px-1 py-2 text-xs text-slate-500 italic", esc(t(emptyKey))));
  } else {
    for (const s of group.items) body.appendChild(renderScenarioCard(s));
  }
  grp.appendChild(body);
  return grp;
}

// ---------------------------------------------------------------------------
// DnD: подсветка зон-приёмников (образец targetsDnd, div вместо tbody)
// ---------------------------------------------------------------------------

/** Снять подсветку со ВСЕХ групп и скрыть подписи drop-hint. */
function clearHighlight(root) {
  if (!root) return;
  for (const grp of root.querySelectorAll(".scen-group.drop-target")) {
    grp.classList.remove("drop-target");
    const hint = grp.querySelector(".drop-hint");
    if (hint) hint.classList.add("hidden");
  }
}

/**
 * Подсветить РОВНО ОДНУ группу — ту, что под курсором. Подпись drop-hint
 * обязательна (видимый текст — единственный надёжный носитель информации во
 * время drag). Текст берётся из `state.scenarioSections` через sectionNameById,
 * а не из data-section-name (перерисовка могла сделать атрибут устаревшим).
 */
function highlight(root, grp) {
  for (const other of root.querySelectorAll(".scen-group.drop-target")) {
    if (other === grp) continue;
    other.classList.remove("drop-target");
    const hint = other.querySelector(".drop-hint");
    if (hint) hint.classList.add("hidden");
  }
  if (!grp.classList.contains("drop-target")) grp.classList.add("drop-target");
  const hint = grp.querySelector(".drop-hint");
  if (!hint) return;
  const raw = grp.getAttribute("data-scen-section-id") || "";
  const id = raw === "" ? null : Number(raw);
  hint.textContent = id === null
    ? t("scen.section.dropHintNone")
    : t("scen.section.dropHint", {
      name: sectionNameById(state.scenarioSections, id, t("targets.section.none")),
    });
  hint.classList.remove("hidden");
  hint.classList.add("inline");
}

/** Группа `[data-scen-section-id]` под курсором или null (вне зон). */
function groupAt(e) {
  const tgt = e && e.target;
  if (!tgt || typeof tgt.closest !== "function") return null;
  return tgt.closest("[data-scen-section-id]");
}

/** id секции из data-scen-section-id: "" → null («Без секции»). */
function sectionIdOf(grp) {
  const raw = grp.getAttribute("data-scen-section-id") || "";
  return raw === "" ? null : Number(raw);
}

// ---------------------------------------------------------------------------
// DnD: обработчики событий (R1…R6, образец targetsDnd)
// ---------------------------------------------------------------------------

/** dragstart на ручке ⠿ — все шаги синхронные (R5: setDragImage не async). */
function onDragStart(e) {
  const tgt = e.target;
  const handle = tgt && typeof tgt.closest === "function"
    ? tgt.closest("[data-scen-drag-handle]") : null;
  if (!handle) return;                     // тащат не ручку — событие не наше
  const id = Number(handle.getAttribute("data-scen-drag-handle"));
  const card = handle.closest("[data-scen-id]");
  if (!Number.isInteger(id) || !card) return;
  const grp = card.closest("[data-scen-section-id]");

  const dt = e.dataTransfer;
  if (dt) {
    // R1: payload только для совместимости, НИКОГДА не читается в dragover.
    // Safari в приватном режиме бросает на setData — глушим.
    try { dt.setData("text/plain", String(id)); } catch { /* Safari private mode */ }
    dt.effectAllowed = "move";
  }
  // R1: источник истины для всех guard'ов — dragState, не dataTransfer.
  // dragState === null в dragover/drop = «перетаскивание извне» → игнор.
  dndState.dragState = { id, card, fromSectionId: grp ? sectionIdOf(grp) : null };
  // R5: тащим снимок ВСЕЙ карточки, смещение ≈ позиция курсора на ручке.
  if (dt && typeof dt.setDragImage === "function") {
    try { dt.setDragImage(card, 20, 14); } catch { /* не все браузеры */ }
  }
  card.classList.add("wti-dragging");
  document.body.classList.add("wti-drag-active");
}

/** dragover — маркер drop-зоны; preventDefault ТОЛЬКО над группой (R3). */
function onDragOver(e, root) {
  if (!dndState.dragState) return;         // внешнее перетаскивание
  const grp = groupAt(e);
  if (!grp) return;                        // вне зон — системный курсор no-drop
  e.preventDefault();                      // без этого drop не произойдёт
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  highlight(root, grp);
}

/** dragleave — R2: уход на потомка подсветку НЕ снимает (relatedTarget). */
function onDragLeave(e) {
  if (!dndState.dragState) return;
  const grp = groupAt(e);
  if (!grp) return;
  const to = e.relatedTarget;
  if (to && grp.contains(to)) return;
  grp.classList.remove("drop-target");
  const hint = grp.querySelector(".drop-hint");
  if (hint) hint.classList.add("hidden");
}

/**
 * drop — прикладное действие; очистка dragState здесь ЗАПРЕЩЕНА (R4).
 * Перемещение делегируется moveScenarioToSection — той же функции, что и
 * клавиатурный путь через редактор (идентичность результата, образец FR-D-8).
 */
function onDrop(e, root) {
  e.preventDefault();
  if (!dndState.dragState) return;
  const grp = groupAt(e);
  if (!grp) return;
  const { id, fromSectionId } = dndState.dragState;
  const targetSectionId = sectionIdOf(grp);
  // Жест завершён — подсветка снимается мгновенно, до ответа сервера.
  clearHighlight(root);
  // No-op guard: сценарий уже в этой группе → ни запроса, ни toast.
  // Сравнение нормализованное (normSectionId возвращает строку).
  if (normSectionId(fromSectionId) === normSectionId(targetSectionId)) return;
  if (busyScenarioIds.has(id)) return;     // запрос в полёте — повтор игнорируется
  void moveScenarioToSection(id, targetSectionId);
}

/** dragend — ЕДИНСТВЕННАЯ точка очистки (R4); флаш отложенной перерисовки (R6). */
function onDragEnd(e, root) {
  const ds = dndState.dragState;
  if (ds && ds.card) ds.card.classList.remove("wti-dragging");
  document.body.classList.remove("wti-drag-active");
  clearHighlight(root);
  dndState.dragState = null;
  if (dndState.pendingRerender) {
    dndState.pendingRerender = false;
    void loadScenariosView();
  }
}

/**
 * keydown на ручке — вспомогательный мост, а не клавиатурный drag (образец
 * FR-D-1): Enter/Space открывают редактор сценария, где селект «Секция» —
 * полноценный клавиатурный эквивалент перемещения. Перемещение фокуса/навигация
 * не меняют данные: ни запроса, ни toast, ни мутации.
 */
function onHandleKeydown(e) {
  const tgt = e.target;
  const handle = tgt && typeof tgt.closest === "function"
    ? tgt.closest("[data-scen-drag-handle]") : null;
  if (!handle) return;
  if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
  e.preventDefault();
  const id = Number(handle.getAttribute("data-scen-drag-handle"));
  if (!Number.isInteger(id)) return;
  void openScenarioEditor(id);
}

/** Делегирование 6 DnD-событий на стабильный #scenariosPanel (один раз). */
function attachScenarioDragHandlers(root) {
  root.addEventListener("dragstart", (e) => onDragStart(e));
  root.addEventListener("dragover", (e) => onDragOver(e, root));
  root.addEventListener("dragleave", (e) => onDragLeave(e));
  root.addEventListener("drop", (e) => onDrop(e, root));
  root.addEventListener("dragend", (e) => onDragEnd(e, root));
  root.addEventListener("keydown", (e) => onHandleKeydown(e));
}

// ---------------------------------------------------------------------------
// Перемещение сценария (DnD и клавиатурный путь дают идентичный результат)
// ---------------------------------------------------------------------------

/**
 * Переместить сценарий в секцию (или снять привязку) —whole-document PUT.
 *
 * Контракт ADR-006: PUT заменяет ВСЕ правила, а `ScenarioIn.rules` по умолчанию
 * `[]`, поэтому опустить rules нельзя — они были бы стёрты. Читается текущий
 * документ (GET) и отправляется обратно без изменений правил + новый
 * `section_id` (три состояния сервера: null → снять, int → привязать).
 *
 * @param {number} id идентификатор сценария
 * @param {number|null} sectionId null — убрать сценарий из секции
 */
export async function moveScenarioToSection(id, sectionId) {
  if (busyScenarioIds.has(id)) return;     // FR-D-7: повторный drop игнорируется

  const panel = $("#scenariosPanel");
  const card = panel && panel.querySelector(`[data-scen-id="${id}"]`);
  // «Эхо» жеста вместо спиннера (образец wti-pending): карточка гаснет.
  if (card) {
    card.classList.add("wti-pending");
    card.setAttribute("aria-busy", "true");
  }
  busyScenarioIds.add(id);
  // Имя для toast — из state, а не из DOM (BR-21: текст не зависит от рендера).
  const item = (state.scenarios || []).find((s) => s.id === id);
  const name = item ? item.name : String(id);
  try {
    const detail = await api(`/api/scenarios/${id}`);
    const payload = {
      name: detail.name,
      description: detail.description || "",
      socket: detail.socket,
      section_id: sectionId,
      // Порядок массива = order_index; диагностика в payload не передаётся
      // (сервер переносит её сам по ключу идентичности правила, ADR-006).
      rules: [...(detail.rules || [])]
        .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
        .map((r) => ({
          rule_type: r.rule_type,
          match_key: r.match_key,
          match_value: r.match_value,
          new_value: r.new_value,
          value_type: r.value_type,
          direction: r.direction,
          enabled: r.enabled,
        })),
    };
    await api(`/api/scenarios/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    // РОВНО ОДИН toast; {section} — из state.sections через sectionNameById.
    toast(sectionId === null
      ? t("scen.section.unmoved", { name })
      : t("scen.section.moved", {
        name,
        section: sectionNameById(state.scenarioSections, sectionId, t("targets.section.none")),
      }), "ok");
  } catch (e) {
    // Классификация ТОЛЬКО по status (Р-29/Р-46): сырой detail не показывается.
    // Сеть/500 → ключа нет → e.message; перерисовка покажет фактическое состояние.
    const key = scenarioMoveErrorKey(e && e.status);
    toast(key ? t(key, { name }) : e.message, "err");
  } finally {
    busyScenarioIds.delete(id);
    // Сервер — источник правды: перерисовка ПОЛНАЯ и при успехе, и при отказе
    // (при отказе она же откатывает карточку к фактической секции).
    await loadScenariosView();
    // Фокус — на ручку ⠿ той же карточки; если сценария больше нет (404) —
    // fallback на #btnNewScenario (образец moveTargetToSection).
    const after = $("#scenariosPanel");
    const fresh = after && after.querySelector(`[data-scen-drag-handle="${id}"]`);
    if (fresh) fresh.focus();
    else {
      const nb = $("#btnNewScenario");
      if (nb) nb.focus();
    }
  }
}

// ---------------------------------------------------------------------------
// Inline-форма создания секции (образец toggleSectionForm и др., targets.js)
// ---------------------------------------------------------------------------

/** Текст ошибки имени: errTooLong требует {max}, errDuplicate — {name}. */
function sectionNameError(key, name) {
  return t(key, { name, max: SECTION_NAME_MAX });
}

/**
 * Счётчик длины имени N/60. Длина — по КОДОВЫМ ТОЧКАМ, как в
 * validateSectionName. title задаётся ТОЛЬКО здесь (параметрический ключ,
 * data-i18n-title недопустим — образец Р-49).
 */
export function updateScenarioSectionNameCounter() {
  const input = $("#nssName");
  const count = $("#nssCount");
  if (!input || !count) return;
  const n = [...input.value].length;
  const over = n > SECTION_NAME_MAX;
  count.textContent = `${n}/${SECTION_NAME_MAX}`;
  count.classList.toggle("text-red-400", over);
  count.classList.toggle("font-medium", over);
  count.classList.toggle("text-slate-500", !over);
  count.setAttribute("title", t("targets.section.nameCounterTitle", { n, max: SECTION_NAME_MAX }));
}

/** submitting: одна отправка, повторный клик и повторный Enter игнорируются. */
function setScenarioSectionFormBusy(busy) {
  const btn = $("#nssAdd");
  if (btn) {
    btn.disabled = busy;
    btn.classList.toggle("opacity-60", busy);
    btn.classList.toggle("cursor-not-allowed", busy);
  }
  const input = $("#nssName");
  if (input) input.readOnly = busy;
  const parentSel = $("#nssParent");
  if (parentSel) parentSel.disabled = busy;
}

/**
 * Пересобрать <select id="nssParent"> по дереву `state.scenarioSections`
 * (2.4.0). `selectedParentId === undefined` — сохранить текущий выбор;
 * `null`/число — выбрать указанного родителя.
 */
export function syncScenarioSectionParentSelect(selectedParentId) {
  const sel = $("#nssParent");
  if (!sel) return;
  const wanted = selectedParentId === undefined ? sel.value : selectedParentId;
  fillParentSelect(sel, orderSectionsTree(state.scenarioSections), wanted);
}

/** Скрыть форму, очистить поле и счётчик. Фокус НЕ трогает. */
function resetScenarioSectionForm() {
  const form = $("#newScenarioSectionForm");
  if (form) form.classList.add("hidden");
  const input = $("#nssName");
  if (input) input.value = "";
  setScenarioSectionFormBusy(false);
  updateScenarioSectionNameCounter();
  syncScenarioSectionParentSelect(null);
}

/** Закрыть форму и вернуть фокус на #btnNewScenarioSection. */
export function closeScenarioSectionForm() {
  resetScenarioSectionForm();
  const btn = $("#btnNewScenarioSection");
  if (btn) btn.focus();
}

/**
 * Открыть форму создания секции с предвыбранным родителем (кнопка `↳` в
 * заголовке секции, 2.4.0).
 */
export function openScenarioSectionFormUnder(parentId) {
  const form = $("#newScenarioSectionForm");
  if (!form) return;
  form.classList.remove("hidden");
  form.setAttribute("aria-label", t("targets.section.formTitle"));
  const input = $("#nssName");
  if (input) input.value = "";
  setScenarioSectionFormBusy(false);
  updateScenarioSectionNameCounter();
  syncScenarioSectionParentSelect(parentId);
  form.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (input) input.focus();
}

/** Открыть/закрыть inline-форму создания секции сценариев. */
export function toggleScenarioSectionForm() {
  const form = $("#newScenarioSectionForm");
  if (!form) return;
  if (!form.classList.contains("hidden")) { closeScenarioSectionForm(); return; }
  form.classList.remove("hidden");
  // aria-label задаётся в JS: data-i18n-* покрывает только textContent/ph/title.
  form.setAttribute("aria-label", t("targets.section.formTitle"));
  const input = $("#nssName");
  if (input) input.value = "";
  setScenarioSectionFormBusy(false);
  updateScenarioSectionNameCounter();
  syncScenarioSectionParentSelect(null);
  if (input) input.focus();
}

/**
 * Создание секции. Три барьера ДО запроса: невалидное имя, очевидный дубль по
 * state.scenarioSections, повторная отправка. Ни один не отменяет серверную
 * валидацию: 409/422 обрабатываются в catch (Р-29).
 */
export async function submitScenarioSectionForm() {
  const input = $("#nssName");
  const btn = $("#nssAdd");
  if (!input || !btn || btn.disabled) return;

  const { name, errorKey } = validateSectionName(input.value);
  if (errorKey) {
    toast(sectionNameError(errorKey, name), "err");
    input.focus();
    input.select();
    return;
  }
  const lower = name.toLowerCase();
  if (state.scenarioSections.some((s) => String(s.name || "").trim().toLowerCase() === lower)) {
    toast(t("targets.section.errDuplicate", { name }), "err");
    input.focus();
    input.select();
    return;
  }

  const parentSel = $("#nssParent");
  let parentId = null;
  if (parentSel && parentSel.value !== "") {
    const parsed = Number(parentSel.value);
    if (!Number.isInteger(parsed) || !state.scenarioSections.some((s) => s.id === parsed)) {
      // Родителя удалили в другой вкладке (PD-23) — запрос не отправляем.
      toast(t("targets.section.errParentInvalid"), "err");
      input.focus();
      input.select();
      return;
    }
    parentId = parsed;
  }

  setScenarioSectionFormBusy(true);
  try {
    await createScenarioSection(name, parentId);
    toast(t("targets.section.created", { name }), "ok");
    // Порядок образца: форма скрывается и очищается → список перезагружается →
    // фокус на #btnNewScenarioSection (узел ВНЕ панели, рендер его не ломает).
    resetScenarioSectionForm();
    await loadScenariosView();
    const back = $("#btnNewScenarioSection");
    if (back) back.focus();
  } catch (e) {
    // Классификация ТОЛЬКО по status; форма открыта, значение сохранено.
    const key = sectionErrorKey(e && e.status);
    let message;
    if (key === "targets.section.errEmptyName" && parentId !== null && e && e.status === 422) {
      message = t("targets.section.errParentInvalid");
    } else {
      message = key ? sectionNameError(key, name) : e.message;
    }
    toast(message, "err");
    setScenarioSectionFormBusy(false);
    input.focus();
    input.select();
  }
}

// ---------------------------------------------------------------------------
// Inline-переименование (образец startSectionRename и др., targets.js)
// ---------------------------------------------------------------------------

/** Селектор возврата фокуса для кнопок заголовка группы (id — число). */
function secFocusSelector(attr, id) {
  return `[${attr}="${cssEsc(String(id))}"]`;
}

/** «Клик вне → отмена» (Р-50): capture-фаза + stopPropagation. */
let renameOutsideHandler = null;

function disarmRenameOutsideCancel() {
  if (!renameOutsideHandler) return;
  document.removeEventListener("click", renameOutsideHandler, true);
  renameOutsideHandler = null;
}

function armRenameOutsideCancel() {
  disarmRenameOutsideCancel();
  renameOutsideHandler = (e) => {
    const inside = e.target.closest
      && e.target.closest("[data-scen-sec-rename-input], [data-scen-sec-rename-parent], [data-scen-sec-rename-save], [data-scen-sec-rename-cancel]");
    if (inside) return;
    e.stopPropagation();
    cancelScenarioSectionRename();
  };
  document.addEventListener("click", renameOutsideHandler, true);
}

/** Выход из режима переименования БЕЗ перерисовки (идемпотентен). */
export function exitScenarioSectionRenameMode() {
  state.renamingScenarioSectionId = null;
  disarmRenameOutsideCancel();
}

/** Активен ли режим — нужно для приоритета Esc в app.js. */
export function isScenarioSectionRenameActive() {
  return state.renamingScenarioSectionId !== null;
}

/**
 * Вход в режим inline-переименования. Режим рисуется ОБЩИМ путём рендера
 * (buildScenarioGroup), а не DOM-хирургией: один источник разметки.
 * Один режим за раз — и с секциями/целями целей тоже (взаимное исключение).
 */
export function startScenarioSectionRename(id) {
  if (state.renamingScenarioSectionId !== null
      || state.renamingSectionId !== null
      || state.renamingTargetSocket !== null) return;
  if (!sectionById(state.scenarioSections, id)) return;   // секции уже нет
  state.renamingScenarioSectionId = id;
  rerenderScenariosList();
  const panel = $("#scenariosPanel");
  const input = panel && panel.querySelector(secFocusSelector("data-scen-sec-rename-input", id));
  if (input) {
    input.focus();
    input.select();   // имя выделено целиком — один keystroke заменяет его
  }
  armRenameOutsideCancel();
}

/** Отмена: прежнее имя восстановлено, запрос НЕ отправлен, toast НЕ показан. */
export function cancelScenarioSectionRename() {
  if (state.renamingScenarioSectionId === null) return;
  const id = state.renamingScenarioSectionId;
  exitScenarioSectionRenameMode();
  rerenderScenariosList();
  const panel = $("#scenariosPanel");
  const back = panel && panel.querySelector(secFocusSelector("data-scen-sec-rename", id));
  if (back) back.focus();
}

/** submitting режима переименования: ✓ и ✕ disabled, input readOnly. */
function setRenameBusy(id, busy) {
  const panel = $("#scenariosPanel");
  if (!panel) return;
  for (const attr of ["data-scen-sec-rename-save", "data-scen-sec-rename-cancel", "data-scen-sec-rename-parent"]) {
    const b = panel.querySelector(secFocusSelector(attr, id));
    if (b) b.disabled = busy;
  }
  const input = panel.querySelector(secFocusSelector("data-scen-sec-rename-input", id));
  if (input) input.readOnly = busy;
}

/**
 * Сохранить новое имя. Перерисовка ПОЛНАЯ и с сети: новое имя обязано попасть
 * и в заголовок группы, и в селект редактора сценария.
 */
export async function commitScenarioSectionRename(id) {
  const panel = $("#scenariosPanel");
  const input = panel && panel.querySelector(secFocusSelector("data-scen-sec-rename-input", id));
  // readOnly — признак уже идущей отправки: повторный Enter/клик игнорируется.
  if (!input || input.readOnly) return;

  const { name, errorKey } = validateSectionName(input.value);
  if (errorKey) {
    toast(sectionNameError(errorKey, name), "err");
    input.focus();
    input.select();
    return;
  }
  // Локальная предпроверка дубля — симметричная созданию; сама секция
  // исключается по id, иначе «без изменений» стало бы дублем.
  const lower = name.toLowerCase();
  if (state.scenarioSections.some((s) => s.id !== id
      && String(s.name || "").trim().toLowerCase() === lower)) {
    toast(t("targets.section.errDuplicate", { name }), "err");
    input.focus();
    input.select();
    return;
  }
  // 2.4.0: родитель из <select> в строке переименования. Tri-state:
  // изменился → передаём (null — верхний уровень), не изменился → undefined.
  const parentSel = panel && panel.querySelector(secFocusSelector("data-scen-sec-rename-parent", id));
  const currentSection = sectionById(state.scenarioSections, id);
  const currentParentId = currentSection && currentSection.parent_id !== undefined
    ? currentSection.parent_id : null;
  let nextParentId = currentParentId;
  if (parentSel) {
    const rawParent = parentSel.value;
    nextParentId = rawParent === "" ? null : Number(rawParent);
    if (nextParentId !== null && (!Number.isInteger(nextParentId)
        || !state.scenarioSections.some((s) => s.id === nextParentId))) {
      toast(t("targets.section.errParentInvalid"), "err");
      input.focus();
      input.select();
      return;
    }
  }
  const parentChanged = normSectionId(nextParentId) !== normSectionId(currentParentId);
  setRenameBusy(id, true);
  try {
    await renameScenarioSection(id, name, parentChanged ? nextParentId : undefined);
    // Режим закрывается ДО перерисовки: иначе заголовок отрисовался бы полем
    // ввода с уже сохранённым именем.
    exitScenarioSectionRenameMode();
    toast(t("targets.section.renamed", { name }), "ok");
    await loadScenariosView();
    const fresh = $("#scenariosPanel");
    const back = fresh && fresh.querySelector(secFocusSelector("data-scen-sec-rename", id));
    if (back) back.focus();
  } catch (e) {
    // Режим СОХРАНЯЕТСЯ, введённое значение не теряется (образец targets.js).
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

// ---------------------------------------------------------------------------
// Ручной порядок секций (образец moveSection, targets.js)
// ---------------------------------------------------------------------------

/** На время запроса ОБЕ кнопки ↑ ↓ этой секции disabled. */
function setSectionOrderBusy(id, busy) {
  const panel = $("#scenariosPanel");
  if (!panel) return;
  for (const attr of ["data-scen-sec-up", "data-scen-sec-down"]) {
    const b = panel.querySelector(secFocusSelector(attr, id));
    if (b) b.disabled = busy;
  }
}

/**
 * Изменить порядок секций стрелкой. Toast НЕ показывается (образец FR-S-13):
 * перемещение заголовка — достаточный фидбек, действие обратимо одним кликом.
 *
 * @param {number} id
 * @param {number} delta -1 — вверх, 1 — вниз
 */
export async function moveScenarioSection(id, delta) {
  // 2.4.0: перемещение среди СВОИХ сиблингов (поддерево едет целиком).
  const next = moveSectionInTree(state.scenarioSections, id, delta);
  if (!next) return;                      // секции нет или уже край группы

  setSectionOrderBusy(id, true);
  try {
    // PD-22: перерисовка из ОТВЕТА сервера, отдельный GET не нужен.
    state.scenarioSections = await reorderScenarioSections(next);
    syncScenarioSectionParentSelect();
    rerenderScenariosList();
    const panel = $("#scenariosPanel");
    const back = panel && panel.querySelector(secFocusSelector(delta < 0 ? "data-scen-sec-up" : "data-scen-sec-down", id));
    if (back) back.focus();
  } catch (e) {
    toast(e.message, "err");
    // Порядок откатывается к серверному — свежие данные, не догадка.
    await loadScenariosView();
  } finally {
    // После перерисовки узлы новые и уже разблокированы — вызов страховочный.
    setSectionOrderBusy(id, false);
  }
}

// ---------------------------------------------------------------------------
// Удаление секции (образец deleteSectionFlow, targets.js)
// ---------------------------------------------------------------------------

/**
 * Удалить секцию. Сценарии ОСВОБОЖДАЮТСЯ, а не удаляются (FK ON DELETE SET
 * NULL): confirm явно предупреждает, что сценарии и их правила останутся.
 */
export async function deleteScenarioSectionFlow(id) {
  const section = sectionById(state.scenarioSections, id);
  if (!section) return;
  const name = section.name || "";
  // normSectionId возвращает СТРОКУ, id приходит числом: нормализуются ОБЕ
  // стороны, иначе confirm для НЕПУСТОЙ секции утверждал бы «В ней нет
  // сценариев» (ловушка, найденная гейтом Волны 9 в deleteSectionFlow).
  const want = normSectionId(id);
  const count = state.scenarios.filter((s) => normSectionId(s.section_id) === want).length;
  const message = count > 0
    ? t("scen.section.deleteConfirm", { name, count })
    : t("scen.section.deleteConfirmEmpty", { name });
  if (!(await confirmDialog(message))) return;

  const panel = $("#scenariosPanel");
  const delBtn = panel && panel.querySelector(secFocusSelector("data-scen-sec-delete", id));
  if (delBtn) delBtn.disabled = true;
  try {
    const res = await deleteScenarioSection(id);
    // Число — из поля released ответа, а не из локального подсчёта: между
    // confirm и ответом в секцию могли добавить сценарий (гонки).
    const released = res && Number.isInteger(res.released) ? res.released : count;
    toast(released > 0
      ? t("scen.section.deletedReleased", { name, count: released })
      : t("scen.section.deletedEmpty", { name }), "ok");
    if (state.renamingScenarioSectionId === id) exitScenarioSectionRenameMode();
    await loadScenariosView();
  } catch (e) {
    // 404 → sectionErrorKey === null → сообщение API + перерисовка.
    const key = sectionErrorKey(e && e.status);
    toast(key ? sectionNameError(key, name) : e.message, "err");
    await loadScenariosView();
  } finally {
    // Узел ✕ удалён вместе с группой → фокус на #btnNewScenarioSection.
    const back = $("#btnNewScenarioSection");
    if (back) back.focus();
  }
}

// ---------------------------------------------------------------------------
// Collapse/expand (2.2.0; с 2.5.0 такое же поведение есть и у секций целей)
// ---------------------------------------------------------------------------

/**
 * Свернуть/развернуть группу. Чисто клиентское состояние (Set в state),
 * сети нет; переживает перерисовки до перезагрузки страницы.
 *
 * @param {number|null} id null — группа «Без секции»
 */
export function toggleScenarioSectionCollapse(id) {
  state.collapsedScenarioSections = toggleCollapsed(state.collapsedScenarioSections, id);
  rerenderScenariosList();
  const panel = $("#scenariosPanel");
  const btn = panel && panel.querySelector(`[data-scen-sec-collapse="${cssEsc(id === null ? "" : String(id))}"]`);
  if (btn) btn.focus();
}

// ---------------------------------------------------------------------------
// Делегирование событий заголовков групп на стабильной панели (п.2 контракта)
// ---------------------------------------------------------------------------
function attachScenarioSectionListeners(panel) {
  panel.addEventListener("click", (e) => {
    const collapseBtn = e.target.closest("[data-scen-sec-collapse]");
    if (collapseBtn) {
      const raw = collapseBtn.getAttribute("data-scen-sec-collapse");
      toggleScenarioSectionCollapse(raw === "" ? null : Number(raw));
      return;
    }
    const upBtn = e.target.closest("[data-scen-sec-up]");
    if (upBtn && !upBtn.disabled) {
      void moveScenarioSection(Number(upBtn.getAttribute("data-scen-sec-up")), -1);
      return;
    }
    const downBtn = e.target.closest("[data-scen-sec-down]");
    if (downBtn && !downBtn.disabled) {
      void moveScenarioSection(Number(downBtn.getAttribute("data-scen-sec-down")), 1);
      return;
    }
    const renameBtn = e.target.closest("[data-scen-sec-rename]");
    if (renameBtn) {
      startScenarioSectionRename(Number(renameBtn.getAttribute("data-scen-sec-rename")));
      return;
    }
    const addSubBtn = e.target.closest("[data-scen-sec-addsub]");
    if (addSubBtn) {
      openScenarioSectionFormUnder(Number(addSubBtn.getAttribute("data-scen-sec-addsub")));
      return;
    }
    const deleteBtn = e.target.closest("[data-scen-sec-delete]");
    if (deleteBtn && !deleteBtn.disabled) {
      void deleteScenarioSectionFlow(Number(deleteBtn.getAttribute("data-scen-sec-delete")));
      return;
    }
    const saveBtn = e.target.closest("[data-scen-sec-rename-save]");
    if (saveBtn && !saveBtn.disabled) {
      void commitScenarioSectionRename(Number(saveBtn.getAttribute("data-scen-sec-rename-save")));
      return;
    }
    const cancelBtn = e.target.closest("[data-scen-sec-rename-cancel]");
    if (cancelBtn) {
      cancelScenarioSectionRename();
    }
  });
  // Enter/Esc в поле переименования: stopPropagation не пускает Esc в глобальную
  // цепочку app.js (образец keydown-обработчика targetsRename).
  panel.addEventListener("keydown", (e) => {
    const input = e.target.closest("input[data-scen-sec-rename-input]");
    if (!input) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commitScenarioSectionRename(Number(input.getAttribute("data-scen-sec-rename-input")));
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelScenarioSectionRename();
    }
  });
}