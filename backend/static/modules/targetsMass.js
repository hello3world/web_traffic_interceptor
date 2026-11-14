// backend/static/modules/targetsMass.js
//
// Мультивыбор и массовая панель вкладки «Цели» (TASK-016; UX §7, §8; арх. §8.7,
// §11.3). Модуль вынесен из `targets.js` по решению **TSM-013** (долг Д-1,
// направление 2; триггер Р-47 п.3 — лимит 1500 строк).
//
// ---------------------------------------------------------------------------
// КОНТРАКТ МОДУЛЯ (TSM-013)
// ---------------------------------------------------------------------------
// 1. `targetsMass.js` НЕ импортирует `targets.js` — ни напрямую, ни через
//    `window`. Граф зависимостей остаётся ацикличным (03 §8.2): ребро ровно
//    одно, `targets.js → targetsMass.js`.
// 2. Две функции представления, без которых массовое действие не может
//    завершиться, ИНЖЕКТИРУЮТСЯ вызовом `initTargetsMass(deps)` из `targets.js`
//    на уровне модуля:
//      - `loadTargetsView()`  — полная перезагрузка вкладки после ЛЮБОЙ мутации
//                               (PD-22);
//      - `conflictsMapOf(targets)` — карта пересечений для ветки «запущено с
//                               конфликтами» (FR-M-11, BR-8, AC-52).
//    Приём тот же, что в TSM-005 для `t`/`storage`: чистый/низкоуровневый модуль
//    не знает о представлении, представление передаёт себя явно.
// 3. `initTargetsMass` НЕ вызывается лениво и не допускает пропуска: контракт
//    проверяется сразу и бросает `TypeError`. Оба значения в `targets.js` —
//    hoisted-объявления `function`, поэтому ссылка валидна уже в момент
//    вычисления модуля, до первого пользовательского действия.
// 4. И-12 (fast-fail-агрегация промисов в массовом пути ЗАПРЕЩЕНА) проверяется
//    grep'ом на одну строку по всему `backend/static/modules/`: в этом файле
//    запрещённый примитив не встречается даже в комментарии — единственное
//    разрешённое вхождение фичи осталось в шаге 5 `loadTargetsView` (TSM-006).

import { state } from "./state.js";
import { api } from "./api.js";
import { t, getLang } from "./i18n.js";
import { $, el, esc, toast, confirmDialog } from "./utils.js";
import { allSettledLimited, bucketMassResults, formatNames } from "./targetsCore.js";

// Инжектированные зависимости представления (п.2 контракта). Имена совпадают с
// именами функций `targets.js`, поэтому тела массовых операций перенесены
// БЕЗ ИЗМЕНЕНИЙ — это сохраняет сертификацию 128 утверждений гейта Волны 8.
let loadTargetsView = null;
let conflictsMapOf = null;

/**
 * Единственная точка настройки модуля. Вызывается из `targets.js` ровно один
 * раз, на уровне модуля.
 *
 * @param {{loadTargetsView: () => Promise<void>, conflictsMapOf: (targets: object[]) => Object<string, object[]>}} deps
 * @throws {TypeError} если хотя бы одна зависимость не передана
 */
export function initTargetsMass(deps) {
  const reload = deps && deps.loadTargetsView;
  const cmapOf = deps && deps.conflictsMapOf;
  if (typeof reload !== "function" || typeof cmapOf !== "function") {
    throw new TypeError(
      "initTargetsMass(deps): требуются функции loadTargetsView и conflictsMapOf (TSM-013)");
  }
  loadTargetsView = reload;
  conflictsMapOf = cmapOf;
}

/**
 * Чекбокс строки цели (FR-M-1). Клик по любому другому месту строки выбор НЕ
 * меняет: обработчик живёт на `change` самого `<input data-select>` (FR-M-2).
 * Перерисовки таблицы НЕТ (UX §7.5): полный рендер ради одной галочки терял бы
 * фокус (NFR-4), был бы дорог при N=100 (NFR-1) и сбивал бы прокрутку.
 */
export function onRowCheckChange(chk) {
  const socket = chk.getAttribute("data-select");
  if (!socket) return;
  if (chk.checked) state.targetSelection.add(socket);
  else state.targetSelection.delete(socket);
  syncSelectionUI();
}

/**
 * Чекбокс «выбрать все» / «выбрать все в секции» (FR-M-3, FR-M-4).
 * Область действия передаётся списком строк — одним алгоритмом на оба случая.
 * Клик по `indeterminate` браузер сам приводит к `checked = true`, поэтому
 * ветвь «выбрать все» срабатывает без отдельной проверки (UX §7.2, AC-45).
 */
export function onBulkCheckChange(chk, rows) {
  const on = chk.checked;
  for (const tr of rows) {
    const socket = tr.getAttribute("data-socket");
    if (!socket) continue;
    if (on) state.targetSelection.add(socket);
    else state.targetSelection.delete(socket);
  }
  syncSelectionUI();
}

/** «Снять выделение» (UX §8.4 п.5, §8.6): панель удаляется, фокус → #tgtSelectAll. */
function clearSelection() {
  state.targetSelection.clear();
  syncSelectionUI();
  const all = $("#tgtSelectAll");
  if (all) all.focus();
}

/**
 * Отрисовка `#massPanel` — ПЕРВЫЙ ребёнок `#targetsPanel`, ВНЕ обёртки с
 * `overflow-x-auto` (UX §8.1). Состав и порядок элементов нормативны
 * (FR-M-8, UX §8.4): счётчик → ▶ → ⏸ → ✕ → (справа) «Снять выделение».
 *
 * Узел СОЗДАЁТСЯ при `0 → ≥1` и УДАЛЯЕТСЯ из DOM при `≥1 → 0` (UX §8.3, AC-44):
 * никаких `hidden` / `opacity-0` / `pointer-events-none`. Анимация появления —
 * существующий `.fade-in`; исчезновение мгновенное. Появление не перехватывает
 * фокус и не прокручивает страницу (UX §8.6).
 *
 * Обработчики — `addEventListener` на самом узле, БЕЗ глобала
 * `window.massAction` (арх. §8.2 «Архитектурное правило (предпочтение)», Р-42):
 * inline-`onclick` требует глобала и ломает CSP, а `data-*` + делегирование
 * покрывает всё четырьмя кнопками.
 */
function renderMassPanel(panel) {
  const busy = state.massBusy;
  const dis = busy ? " disabled" : "";
  const countText = busy
    ? t("targets.mass.inProgress")
    : t("targets.mass.selectedCount", { n: state.targetSelection.size });
  const node = el("div", "mass-panel flex flex-wrap items-center gap-2 bg-panel2 border border-emerald-500/40 rounded-lg px-3 py-2 fade-in");
  node.id = "massPanel";
  node.setAttribute("role", "region");
  node.setAttribute("aria-label", t("targets.mass.panelAria"));
  node.innerHTML = `
    <span data-mass-count role="status" aria-live="polite" class="text-sm text-emerald-300 tabular-nums whitespace-nowrap mr-1">${esc(countText)}</span>
    <button type="button" data-mass-enable title="${esc(t("targets.mass.enableTitle"))}"${dis} class="text-xs px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40 disabled:cursor-not-allowed">${esc(t("targets.mass.enable"))}</button>
    <button type="button" data-mass-disable title="${esc(t("targets.mass.disableTitle"))}"${dis} class="text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30 disabled:opacity-40 disabled:cursor-not-allowed">${esc(t("targets.mass.disable"))}</button>
    <button type="button" data-mass-delete title="${esc(t("targets.mass.deleteTitle"))}"${dis} class="text-xs px-2 py-1 rounded bg-red-600/15 border border-red-500/50 text-red-300 hover:bg-red-600/25 disabled:opacity-40 disabled:cursor-not-allowed">${esc(t("targets.mass.delete"))}</button>
    <button type="button" data-mass-clear${dis} class="ml-auto text-xs px-2 py-1 rounded border border-transparent text-slate-400 hover:text-slate-200 hover:border-edge disabled:opacity-40 disabled:cursor-not-allowed">${esc(t("targets.mass.clear"))}</button>`;
  node.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.disabled) return;
    if (btn.hasAttribute("data-mass-enable")) runMassAction("enable");
    else if (btn.hasAttribute("data-mass-disable")) runMassAction("disable");
    else if (btn.hasAttribute("data-mass-delete")) runMassAction("delete");
    else if (btn.hasAttribute("data-mass-clear")) clearSelection();
  });
  panel.insertBefore(node, panel.firstChild);
}

/**
 * Блокировка панели на время массовой операции (UX §8.5, FR-M-18, AC-62).
 * Включается ДО `confirmDialog` и снимается в `finally` — в том числе при
 * отмене (AC-70, AC-71): иначе быстрый двойной клик отправил бы вторую
 * операцию поверх открытого диалога (PD-32).
 *
 * Все четыре кнопки блокируются только здесь и только на время операции:
 * решение D-8 запрещает блокировать ▶/⏸ по признаку «все уже в этом
 * состоянии», а ✕ — по признаку «есть защищённые сценариями» (UX §8.5).
 * Спиннер не добавляется: текст «Выполняется…» + disabled-кнопки однозначны.
 */
function setMassPanelBusy(busy) {
  const panel = $("#targetsPanel");
  if (panel) panel.setAttribute("aria-busy", busy ? "true" : "false");
  const mp = panel && panel.querySelector("#massPanel");
  if (!mp) return;
  for (const b of mp.querySelectorAll("button")) b.disabled = busy;
  const count = mp.querySelector("[data-mass-count]");
  if (!count) return;
  count.textContent = busy
    ? t("targets.mass.inProgress")
    : t("targets.mass.selectedCount", { n: state.targetSelection.size });
}

/**
 * Синхронизация UI с `state.targetSelection` БЕЗ перерисовки таблицы —
 * нормативный 5-шаговый алгоритм UX §7.5. Единственный источник истины —
 * Set в состоянии, а не DOM (FR-M-5, PD-07), поэтому функция идемпотентна и
 * вызывается после каждого изменения выбора и после каждой перерисовки.
 */
export function syncSelectionUI() {
  const panel = $("#targetsPanel");
  if (!panel) return;
  const sel = state.targetSelection;
  const n = sel.size;

  // Шаг 2: строки целей. tr.grp-head и tr.grp-empty не имеют data-socket и
  // .tgt-selected никогда не получают (UX §7.4).
  const rows = panel.querySelectorAll("tr[data-socket]");
  const totalRendered = rows.length;
  for (const tr of rows) {
    const on = sel.has(tr.getAttribute("data-socket"));
    tr.classList.toggle("tgt-selected", on);
    const chk = tr.querySelector("input[data-select]");
    if (chk) chk.checked = on;
  }

  // Шаг 3: чекбоксы групп — три состояния по множеству целей ЭТОЙ группы.
  // `indeterminate` — СВОЙСТВО DOM, а не атрибут (UX §7.2):
  // setAttribute("indeterminate", "") не работает.
  for (const tbody of panel.querySelectorAll("tbody[data-section-id]")) {
    const groupRows = tbody.querySelectorAll("tr[data-socket]");
    const total = groupRows.length;
    let k = 0;
    for (const tr of groupRows) {
      if (sel.has(tr.getAttribute("data-socket"))) k += 1;
    }
    const chk = tbody.querySelector("input[data-select-group]");
    if (!chk) continue;
    chk.checked = total > 0 && k === total;
    chk.indeterminate = k > 0 && k < total;
    chk.disabled = total === 0; // AC-47: пустая группа некликабельна
  }

  // Шаг 4: «выбрать все» — по ВСЕМ отрисованным строкам (OQ-3).
  const all = panel.querySelector("#tgtSelectAll");
  if (all) {
    all.checked = totalRendered > 0 && n === totalRendered;
    all.indeterminate = n > 0 && n < totalRendered;
  }

  // Шаг 5: единственное место, где узел панели создаётся/удаляется (UX §7.5).
  const mp = panel.querySelector("#massPanel");
  if (n === 0) {
    if (mp) mp.remove(); // AC-44: удаление узла, не «скрытие»
  } else if (!mp) {
    renderMassPanel(panel);
  } else if (!state.massBusy) {
    // Во время операции счётчик показывает «Выполняется…» (UX §8.5) —
    // перезаписывать его числом нельзя.
    const count = mp.querySelector("[data-mass-count]");
    if (count) count.textContent = t("targets.mass.selectedCount", { n });
  }
}

/**
 * Возврат фокуса после массового действия (UX §8.6, арх. §8.8 строка 3).
 * Панель пересоздана перерисовкой, поэтому старый узел кнопки непригоден —
 * ищем кнопку в свежем DOM. Если панели больше нет (выбор обнулился после
 * удаления) → `#btnNewTarget`.
 */
function focusAfterMass(action) {
  const mp = $("#massPanel");
  const btn = mp && mp.querySelector(`[data-mass-${action}]`);
  if (btn) {
    btn.focus();
    return;
  }
  const nb = $("#btnNewTarget");
  if (nb) nb.focus();
}

/**
 * Массовый запуск / остановка (UX §8.7.1, FR-M-10, FR-M-11).
 *
 * Идемпотентность и D-8: операция выполняется даже если все выбранные цели уже
 * в нужном состоянии — кнопки никогда не блокируются по этому признаку.
 */
async function massToggle(action, sockets) {
  const enable = action === "enable";
  const confirmed = await confirmDialog(
    t(enable ? "targets.mass.enableConfirm" : "targets.mass.disableConfirm", { n: sockets.length }),
  );
  // AC-70/AC-71: при отмене выбор и панель сохраняются, кнопки разблокирует
  // `finally` в runMassAction.
  if (!confirmed) return;

  // И-12: fast-fail-агрегация промисов в массовом пути ЗАПРЕЩЕНА — только
  // `allSettledLimited` (параллелизм 8, арх. §8.7): отказ одного запроса не
  // прерывает остальные (FR-M-10 п.3, NFR-2). Метод — только PUT, никакого
  // PATCH (PR-03). Литерал запрещённого примитива в этом файле не пишется даже
  // в комментарии: готовность задачи проверяется grep'ом на одну строку.
  const results = await allSettledLimited(sockets.map((s) => () =>
    api(`/api/settings/${encodeURIComponent(s)}`, {
      method: "PUT",
      body: JSON.stringify({ enabled: enable }),
    })));
  // bucketMassResults классифицирует строго по `err.status` (PD-05), где
  // `deleted` = «сервер ответил успехом». PUT /api/settings 409 не возвращает,
  // но на случай неожиданного статуса «не удалось» = failed ∪ blocked (Р-43).
  const buckets = bucketMassResults(sockets, results);
  const okList = buckets.deleted;
  const badList = buckets.failed.concat(buckets.blocked);

  // PD-22: после ЛЮБОЙ мутации — полная перерисовка из свежих серверных данных.
  await loadTargetsView();
  syncSelectionUI();

  // РОВНО ОДИН toast при любом исходе (BR-17, И-5, UX §8.7.4).
  if (badList.length > 0) {
    toast(t(enable ? "targets.mass.enableFailed" : "targets.mass.disableFailed", {
      ok: okList.length,
      failed: badList.length,
      names: formatNames(badList, t, getLang()),
    }), "err");
    return;
  }
  if (!enable) {
    // Правило C1: после массовой ОСТАНОВКИ toast о пересечениях не показывается
    // (для пересечения обе цели должны быть включены). Badge ⚠ исчезнут сами.
    toast(t("targets.mass.disabled", { n: okList.length }), "ok");
    return;
  }
  // FR-M-11 / BR-8: `detectConflicts` вызывается ОДИН раз по свежим данным;
  // `notifyTargetConflicts` в цикле по целям запрещён. Исключение глушит
  // `conflictsMapOf` (console.error + пустая карта) → обычный ok-toast (AC-52).
  const cmap = conflictsMapOf(state.targets);
  const k = okList.filter((s) => (cmap[s] || []).length > 0).length;
  if (k > 0) toast(t("targets.mass.enabledWithConflicts", { n: okList.length, k }), "warn");
  else toast(t("targets.mass.enabled", { n: okList.length }), "ok");
}

/**
 * Массовое удаление с предпроверкой ADR-004 (UX §8.7.2—§8.7.4, FR-M-12…FR-M-16).
 */
async function massDelete(sockets) {
  // Защищёнными считаются ВСЕ цели, на которые есть сценарии — активные И
  // неактивные: статус не фильтруется (UX §8.7.2).
  let guarded = [];
  try {
    const scenarios = await api("/api/scenarios");
    const protectedSockets = new Set((scenarios || []).map((s) => s.socket));
    guarded = sockets.filter((s) => protectedSockets.has(s));
  } catch (e) {
    // AC-57 / NFR-7: сбой предпроверки MUST NOT блокировать действие — k = 0,
    // сервер остаётся источником истины и сам вернёт 409 (отчёт всё объяснит).
    console.error("Предпроверка ADR-004 (сценарии) не выполнена:", e);
    guarded = [];
  }

  const guardedSet = new Set(guarded);
  const toDelete = sockets.filter((s) => !guardedSet.has(s));
  const n = sockets.length;
  const k = guarded.length;
  const m = toDelete.length;

  // Ветка «все защищены» (UX §8.7.3): confirm НЕ открывается, запросы НЕ
  // отправляются, выбор и панель сохраняются, кнопки разблокирует `finally`
  // (AC-56).
  if (m === 0) {
    toast(t("targets.mass.deleteAllBlocked", { n }), "warn");
    return;
  }

  // {r} — суммарное число правил УДАЛЯЕМЫХ целей по `state.rulesData`
  // (FR-M-13 п.2, BR-5). Для ветки «часть защищена» — только m целей.
  const deleteSet = new Set(toDelete);
  const r = (state.rulesData || []).reduce(
    (acc, x) => acc + (deleteSet.has(x.socket) ? 1 : 0), 0);

  const confirmed = await confirmDialog(k === 0
    ? t("targets.mass.deleteConfirm", { n, r })
    : t("targets.mass.deleteConfirmBlocked", {
      n, k, names: formatNames(guarded, t, getLang()), m, r,
    }));
  // AC-70: при отмене выбор сохраняется ВКЛЮЧАЯ защищённые цели.
  if (!confirmed) return;

  const results = await allSettledLimited(toDelete.map((s) => () =>
    api(`/api/settings/${encodeURIComponent(s)}`, { method: "DELETE" })));
  const buckets = bucketMassResults(toDelete, results);
  const deleted = buckets.deleted;
  const failed = buckets.failed;
  // Цели, снятые с удаления предпроверкой, семантически принадлежат bucket
  // `blocked` — текст `deletedBlocked` так и говорит: «Не удалено (на цель есть
  // сценарии)» (UX §8.7.4, Р-44).
  const blocked = buckets.blocked.concat(guarded);

  // FR-M-13 п.6: pruning — `deleted` убираются из выбора, `blocked` и `failed`
  // ОСТАЮТСЯ (PD-05: пользователь разбирается с ними, не собирая выбор заново).
  for (const s of deleted) state.targetSelection.delete(s);
  // Вкладка «Правила» не должна указывать на удалённую цель (паритет с
  // одиночным удалением, handleDeleteTarget).
  if (state.ruleSocket && deleteSet.has(state.ruleSocket)) state.ruleSocket = "";

  await loadTargetsView();
  syncSelectionUI();

  // РОВНО ОДИН toast; приоритет веток: `failed > 0` → ВСЕГДА deletedFailed
  // (ошибка сети важнее ожидаемого отказа, FR-M-15, UX §8.7.4).
  if (failed.length > 0) {
    toast(t("targets.mass.deletedFailed", {
      deleted: deleted.length,
      failed: failed.length,
      names: formatNames(failed, t, getLang()),
      blocked: blocked.length,
    }), "err");
  } else if (blocked.length > 0) {
    toast(t("targets.mass.deletedBlocked", {
      deleted: deleted.length,
      blocked: blocked.length,
      names: formatNames(blocked, t, getLang()),
    }), "warn");
  } else {
    toast(t("targets.mass.deletedAll", { n: deleted.length }), "ok");
  }
}

/**
 * Точка входа массовых действий (арх. §8.1 — нормативный экспорт).
 * @param {"enable"|"disable"|"delete"} action
 */
export async function runMassAction(action) {
  if (action !== "enable" && action !== "disable" && action !== "delete") return;
  // Арх. §11.3: две параллельные массовые операции невозможны. Guard ставится
  // ДО всего, включая confirmDialog (FR-M-18, PD-32).
  if (state.massBusy) return;
  const sockets = [...state.targetSelection];
  // FR-M-17 / UX §8.7.6: пустой выбор — ПОЛНОЕ МОЛЧАНИЕ (ни запросов, ни toast).
  // Ситуация недостижима нормальным путём: при n = 0 узла #massPanel нет в DOM.
  if (sockets.length === 0) return;

  state.massBusy = true;
  setMassPanelBusy(true);
  try {
    if (action === "delete") await massDelete(sockets);
    else await massToggle(action, sockets);
  } finally {
    state.massBusy = false;
    setMassPanelBusy(false);
    // UX §8.6 / арх. §8.8 строка 3. Возврат фокуса — в `finally`, а не в `try`:
    // setMassPanelBusy(true) делает нажатую кнопку disabled, браузер снимает с неё
    // фокус, и confirmDialog при ОТМЕНЕ вызывает .focus() уже на disabled-элементе
    // (это no-op). Без возврата в finally фокус провалился бы в <body> — нарушение
    // NFR-4 и AC-87. Порядок важен: сперва разблокировать кнопки, потом фокусировать.
    focusAfterMass(action);
  }
}
