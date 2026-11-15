// backend/static/modules/targetsRename.js
//
// Inline-переименование целей (фича «редактирование названия целей», миграция
// 004: POST /api/settings/{socket:path}/rename). Модуль вынесен из `targets.js`
// по образцу TSM-013 (долг Д-1, триггер Р-47 п.3 — лимит 1500 строк): файл
// `targets.js` ровно на лимите, поэтому вся логика режима живёт здесь.
//
// ---------------------------------------------------------------------------
// КОНТРАКТ МОДУЛЯ (тот же, что у targetsMass.js / targetsDnd.js)
// ---------------------------------------------------------------------------
// 1. `targetsRename.js` НЕ импортирует `targets.js` — ни напрямую, ни через
//    `window`. Ребро графа ровно одно: `targets.js → targetsRename.js` (03 §8.2).
// 2. Функции представления ИНЖЕКТИРУЮТСЯ вызовом `initTargetsRename(deps)` из
//    `targets.js` на уровне модуля: `loadTargetsView()` (полная перезагрузка
//    после мутации, PD-22) и `rerenderTargetsPanel(focusSelector)` (перерисовка
//    без сети с сохранением черновиков). Контракт проверяется сразу, TypeError.
//    Обе функции в `targets.js` — hoisted-`function`, ссылка валидна уже в
//    момент вычисления модуля.
// 3. Слушатели вешаются на СТАБИЛЬНЫЙ `#targetsPanel` (таблица пересоздаётся
//    каждым рендером) ровно один раз — приём `attachDragHandlers` (targetsDnd).
//    Клик/keydown сначала проходит обработчики <table> (targets.js): ветви
//    `data-tgt-rename*` там отсутствуют и НЕ гасят событие, поэтому оно
//    доходит до панели. Приоритет Esc при фокусе В поле обеспечивается
//    stopPropagation здесь же (аналог §11.3 для секций).
//
// Режим взаимно исключён с переименованием секции (один режим за раз): вход
// проверяет ОБА поля state, а `startSectionRename` в targets.js — тоже оба.
// «Клик вне → отмена» — собственный capture-обработчик по образцу Р-50
// (armRenameOutsideCancel): режимы не активны одновременно, поэтому два
// обработчика никогда не конфликтуют.

import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import { $, esc, toast, cssEsc } from "./utils.js";
import { validateTargetName, targetRenameErrorKey, remapTargetRefs } from "./targetsCore.js";

// Инжектированные зависимости представления (п.2 контракта).
let loadTargetsView = null;
let rerenderTargetsPanel = null;

/**
 * Единственная точка настройки модуля. Вызывается из `targets.js` ровно один
 * раз, на уровне модуля; заодно вешает делегированные слушатели на панель.
 *
 * @param {{loadTargetsView: () => Promise<void>,
 *   rerenderTargetsPanel: (focusSelector: string|null) => void}} deps
 * @throws {TypeError} если хотя бы одна зависимость не передана
 */
export function initTargetsRename(deps) {
  const reload = deps && deps.loadTargetsView;
  const rerender = deps && deps.rerenderTargetsPanel;
  if (typeof reload !== "function" || typeof rerender !== "function") {
    throw new TypeError(
      "initTargetsRename(deps): требуются функции loadTargetsView и rerenderTargetsPanel");
  }
  loadTargetsView = reload;
  rerenderTargetsPanel = rerender;
  const panel = $("#targetsPanel");
  if (panel) attachRenameListeners(panel);
}

/** Селектор возврата фокуса: socket — строка, поэтому cssEsc обязателен. */
function renameFocusSelector(attr, socket) {
  return `[${attr}="${cssEsc(socket)}"]`;
}

/**
 * Кнопка «Переименовать» в колонке «Действия» — тот же визуальный стиль, что
 * «Открыть сценарии» (нейтральная кнопка с emerald-hover). Разметка живёт здесь,
 * а не в targets.js: лимит Р-47 п.3 (в targetRow она вставляется одной строкой).
 */
export function targetRenameButtonHtml(socket) {
  const title = esc(t("targets.renameTitle"));
  return `<button data-tgt-rename="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300" title="${title}" aria-label="${title}">✎</button>`;
}

/**
 * Поле ввода + ✓/✕ вместо бейджа имени в режиме переименования. Разметка
 * дословно по образцу controlsHtml заголовка секции (targets.js): классы поля
 * и кнопок совпадают, имя — только через esc() в двойных кавычках (BR-19).
 * Лимита длины нет: сервер не ограничивает длину socket (в отличие от секций).
 */
export function targetRenameControlsHtml(socket) {
  const aria = esc(t("targets.rename.inputAria", { socket }));
  return `<input type="text" data-tgt-rename-input="${esc(socket)}" value="${esc(socket)}" class="bg-panel2 border border-emerald-500/60 rounded px-2 py-0.5 text-sm font-medium text-slate-100 w-56" aria-label="${aria}" />
    <button type="button" data-tgt-rename-save="${esc(socket)}" class="w-7 text-center px-1 text-emerald-400 hover:text-emerald-300" title="${esc(t("targets.rename.saveTitle"))}" aria-label="${esc(t("targets.rename.saveTitle"))}">✓</button>
    <button type="button" data-tgt-rename-cancel="${esc(socket)}" class="w-7 text-center px-1 text-slate-400 hover:text-slate-200" title="${esc(t("targets.rename.cancelTitle"))}" aria-label="${esc(t("targets.rename.cancelTitle"))}">✕</button>`;
}

// ---------------------------------------------------------------------------
// Режим: вход / выход / отмена (образец startSectionRename и др.)
// ---------------------------------------------------------------------------

/**
 * «Клик вне → отмена» (Р-50). Capture-фаза и stopPropagation: клик вне поля не
 * должен одновременно отменять режим И выполнять действие по таблице, которая
 * в этот момент перерисовывается. Клик по самому полю, ✓ и ✕ режим не прерывает.
 */
let renameOutsideHandler = null;

function disarmOutsideCancel() {
  if (!renameOutsideHandler) return;
  document.removeEventListener("click", renameOutsideHandler, true);
  renameOutsideHandler = null;
}

function armOutsideCancel() {
  disarmOutsideCancel();
  renameOutsideHandler = (e) => {
    const inside = e.target.closest
      && e.target.closest("[data-tgt-rename-input], [data-tgt-rename-save], [data-tgt-rename-cancel]");
    if (inside) return;
    e.stopPropagation();
    cancelTargetRename();
  };
  document.addEventListener("click", renameOutsideHandler, true);
}

/** Выход из режима БЕЗ перерисовки (идемпотентен). */
export function exitTargetRenameMode() {
  state.renamingTargetSocket = null;
  disarmOutsideCancel();
}

/** Активен ли режим — нужно для приоритета Esc в app.js (образец секций). */
export function isTargetRenameActive() {
  return state.renamingTargetSocket !== null;
}

/**
 * Вход в режим inline-переименования. Режим рисуется ОБЩИМ путём рендера
 * (targetRow в targets.js), а не DOM-хирургией: один источник разметки.
 */
export function startTargetRename(socket) {
  // Один режим за раз — и с секциями тоже (взаимное исключение, PD-18).
  if (state.renamingTargetSocket !== null || state.renamingSectionId !== null) return;
  if (!state.targetsByName[socket]) return;   // цели уже нет (гонка с удалением)
  state.renamingTargetSocket = socket;
  // input.focus() делает renderTargetsFromState по focusSelector; имя выделяется
  // целиком — один keystroke заменяет его (образец UX §4.4 для секций).
  rerenderTargetsPanel(renameFocusSelector("data-tgt-rename-input", socket));
  const panel = $("#targetsPanel");
  const input = panel && panel.querySelector(renameFocusSelector("data-tgt-rename-input", socket));
  if (input) input.select();
  armOutsideCancel();
}

/**
 * Отмена: прежнее имя восстановлено, запрос НЕ отправлен, toast НЕ показан.
 * Перерисовка из state (сети нет), фокус — на ✎ этой же цели.
 */
export function cancelTargetRename() {
  if (state.renamingTargetSocket === null) return;
  const socket = state.renamingTargetSocket;
  exitTargetRenameMode();
  rerenderTargetsPanel(renameFocusSelector("data-tgt-rename", socket));
}

/** submitting: ✓ и ✕ disabled, <input> readOnly — повторный Enter/клик игнорируется. */
function setRenameBusy(socket, busy) {
  const panel = $("#targetsPanel");
  if (!panel) return;
  for (const attr of ["data-tgt-rename-save", "data-tgt-rename-cancel"]) {
    const b = panel.querySelector(renameFocusSelector(attr, socket));
    if (b) b.disabled = busy;
  }
  const input = panel.querySelector(renameFocusSelector("data-tgt-rename-input", socket));
  if (input) input.readOnly = busy;
}

/**
 * Сохранить новое имя. Перерисовка ПОЛНАЯ и с сети: новое имя обязано попасть
 * в список целей, селекты сценариев/шаблонов/трафика и ленту трафика.
 *
 * Локальные ссылки (фильтры, мультивыбор, черновики, записи трафика)
 * переносятся remapTargetRefs ДО перезагрузки — сервер уже каскадил
 * scenarios/messages/logs (миграция 004), клиент не должен отстать.
 * DOM-карточки логов НЕ перерисовываются: renderLogs скроллит страницу наверх,
 * а прецедент удаления цели тоже оставляет карточки до следующего рендера.
 */
export async function commitTargetRename(socket) {
  const panel = $("#targetsPanel");
  const input = panel && panel.querySelector(renameFocusSelector("data-tgt-rename-input", socket));
  // readOnly — признак уже идущей отправки (FR-M-18): повтор игнорируется.
  if (!input || input.readOnly) return;

  const { name, errorKey } = validateTargetName(input.value);
  if (errorKey) {
    toast(t(errorKey), "err");
    input.focus();
    input.select();
    return;
  }
  // Локальная предпроверка дубля (сервер остаётся источником истины — 409 в
  // catch). Сама цель исключается, иначе «без изменений» стало бы дублем.
  if (name !== socket && state.targets.some((x) => x.socket === name)) {
    toast(t("targets.rename.errDuplicate", { name }), "err");
    input.focus();
    input.select();
    return;
  }
  // Переименование в то же имя — no-op без запроса (сервер тоже идемпотентен).
  if (name === socket) {
    cancelTargetRename();
    return;
  }
  setRenameBusy(socket, true);
  try {
    await api(`/api/settings/${encodeURIComponent(socket)}/rename`, {
      method: "POST",
      body: JSON.stringify({ new_socket: name }),
    });
    const remapped = remapTargetRefs({
      scenFilter: state.scenFilterSocket,
      trafficFilter: state.filters.socket,
      selection: state.targetSelection,
      drafts: state.targetDrafts,
      logs: state.logs,
    }, socket, name);
    state.scenFilterSocket = remapped.scenFilter;
    state.filters.socket = remapped.trafficFilter;
    state.targetSelection = remapped.selection;
    state.targetDrafts = remapped.drafts;
    state.logs = remapped.logs;
    // <select> трафика/шаблонов сохраняют своё значение при fillTargetSelects —
    // переносим значение явно, иначе оно сбросилось бы на «все цели».
    const flt = $("#fltSocket");
    if (flt && flt.value === socket) flt.value = name;
    const msg = $("#msgSocket");
    if (msg && msg.value === socket) msg.value = name;
    // Режим закрывается ДО перерисовки (образец секций): иначе строка
    // отрисовалась бы полем ввода с уже сохранённым именем.
    exitTargetRenameMode();
    toast(t("targets.rename.renamed", { name }), "ok");
    await loadTargetsView();
    const fresh = $("#targetsPanel");
    const back = fresh && fresh.querySelector(renameFocusSelector("data-tgt-rename", name));
    if (back) back.focus();
  } catch (e) {
    // Классификация ТОЛЬКО по status (Р-29): сырой detail не показывается.
    const key = targetRenameErrorKey(e && e.status);
    if (e && e.status === 404) {
      // Цель исчезла (удалена в другой вкладке): режим закрывается, список
      // обновляется с сервера — фактическое состояние важнее ввода (PD-23).
      exitTargetRenameMode();
      toast(t(key), "err");
      await loadTargetsView();
      return;
    }
    // 409/422/сеть: режим СОХРАНЯЕТСЯ, введённое значение не теряется.
    toast(key ? t(key, { name }) : e.message, "err");
    setRenameBusy(socket, false);
    input.focus();
    input.select();
  }
}

// ---------------------------------------------------------------------------
// Делегирование событий на стабильной панели (п.3 контракта)
// ---------------------------------------------------------------------------
function attachRenameListeners(panel) {
  panel.addEventListener("click", (e) => {
    const renameBtn = e.target.closest("[data-tgt-rename]");
    if (renameBtn) {
      startTargetRename(renameBtn.getAttribute("data-tgt-rename"));
      return;
    }
    const saveBtn = e.target.closest("[data-tgt-rename-save]");
    if (saveBtn && !saveBtn.disabled) {
      void commitTargetRename(saveBtn.getAttribute("data-tgt-rename-save"));
      return;
    }
    const cancelBtn = e.target.closest("[data-tgt-rename-cancel]");
    if (cancelBtn) {
      cancelTargetRename();
    }
  });
  // Enter/Esc в поле: stopPropagation не пускает Esc в глобальную цепочку
  // app.js (образец keydown-обработчика секций на <table>, §11.3).
  panel.addEventListener("keydown", (e) => {
    const input = e.target.closest("input[data-tgt-rename-input]");
    if (!input) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commitTargetRename(input.getAttribute("data-tgt-rename-input"));
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelTargetRename();
    }
  });
}