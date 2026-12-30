// backend/static/modules/scenariosMass.js
//
// Мультивыбор и массовое клонирование сценариев (2.6.0, образец targetsMass.js).
// Модуль НЕ импортирует `scenarios.js`: `loadScenariosView` инжектируется через
// `initScenariosMass(deps)` на уровне модуля (hoisted-функция). Чистая логика
// (уникализация имени, маппинг правил, прунинг выбора) — в
// `scenariosCloneCore.js`; здесь DOM, запросы, toast и возврат фокуса.

import { state } from "./state.js";
import { api } from "./api.js";
import { t, getLang } from "./i18n.js";
import { $, el, esc, toast } from "./utils.js";
import { formatNames } from "./targetsCore.js";
import {
  cloneScenarioName,
  buildScenarioClonePayload,
  pruneScenarioSelection,
} from "./scenariosCloneCore.js";

// Инжектированная зависимость представления (контракт как у scenarioSections).
let loadScenariosView = null;
// Запрос клонирования в полёте: блокирует панель и повторный запуск.
let cloneBusy = false;

/**
 * Единственная точка настройки модуля. Вызывается из `scenarios.js` ровно один
 * раз на уровне модуля.
 *
 * @param {{loadScenariosView: () => Promise<void>}} deps
 * @throws {TypeError} если зависимость не передана
 */
export function initScenariosMass(deps) {
  const reload = deps && deps.loadScenariosView;
  if (typeof reload !== "function") {
    throw new TypeError("initScenariosMass(deps): требуется функция loadScenariosView");
  }
  loadScenariosView = reload;
}

/**
 * Чекбокс выбора сценария в строке/карточке (и в плоском списке, и в секциях).
 * Клик по нему не всплывает до строки (редактор не открывается) и не является
 * ручкой DnD: `draggable` висит только на ⠿.
 *
 * @param {{id: number, name: string}} s сценарий
 * @returns {HTMLElement} `<label>` с checkbox
 */
export function scenarioSelectCheckbox(s) {
  const aria = t("scen.mass.selectRowAria", { name: s.name });
  const label = el("label", "flex items-center justify-center w-7 h-7 -my-1 cursor-pointer shrink-0");
  label.title = aria;
  const input = el("input");
  input.type = "checkbox";
  input.className = "accent-emerald-500";
  input.setAttribute("data-scen-select", String(s.id));
  input.setAttribute("aria-label", aria);
  input.checked = state.scenarioSelection.has(s.id);
  // Страховка: строка тоже игнорирует label/input, но stopPropagation
  // гарантирует, что клик по чекбоксу не запустит открытие редактора.
  label.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("change", (e) => {
    e.stopPropagation();
    if (input.checked) state.scenarioSelection.add(s.id);
    else state.scenarioSelection.delete(s.id);
    syncScenarioSelectionUI();
  });
  label.appendChild(input);
  return label;
}

/** Прунинг выбора после загрузки списка (вызывается из loadScenariosView). */
export function pruneScenarioSelectionState(scenarios) {
  state.scenarioSelection = pruneScenarioSelection(state.scenarioSelection, scenarios);
}

/** Счётчик, кнопки и подпись панели массовых действий из текущего состояния. */
function updateScenarioMassPanel(node) {
  if (!node) return;
  const count = node.querySelector("[data-scen-mass-count]");
  if (count) count.textContent = t("scen.mass.selectedCount", { n: state.scenarioSelection.size });
  const cloneBtn = node.querySelector("[data-scen-mass-clone]");
  if (cloneBtn) {
    cloneBtn.textContent = cloneBusy ? t("scen.mass.cloning") : t("scen.mass.clone");
    cloneBtn.disabled = cloneBusy;
  }
  const clearBtn = node.querySelector("[data-scen-mass-clear]");
  if (clearBtn) clearBtn.disabled = cloneBusy;
}

/**
 * Панель действий — ПЕРВЫЙ ребёнок `#scenariosPanel` (до карточки списка).
 * Узел создаётся при `0 → ≥1` и удаляется при `≥1 → 0` (без hidden).
 */
function renderScenarioMassPanel(panel) {
  const node = el("div", "flex flex-wrap items-center gap-2 bg-panel2 border border-emerald-500/40 rounded-lg px-3 py-2 fade-in mb-3");
  node.id = "scenarioMassPanel";
  node.setAttribute("role", "region");
  node.setAttribute("aria-label", t("scen.mass.panelAria"));
  node.innerHTML = `
    <span data-scen-mass-count role="status" aria-live="polite" class="text-sm text-emerald-300 tabular-nums whitespace-nowrap mr-1">${esc(t("scen.mass.selectedCount", { n: state.scenarioSelection.size }))}</span>
    <button type="button" data-scen-mass-clone title="${esc(t("scen.mass.cloneTitle"))}" class="text-xs px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40 disabled:cursor-not-allowed">${esc(t("scen.mass.clone"))}</button>
    <button type="button" data-scen-mass-clear class="ml-auto text-xs px-2 py-1 rounded border border-transparent text-slate-400 hover:text-slate-200 hover:border-edge disabled:opacity-40 disabled:cursor-not-allowed">${esc(t("scen.mass.clear"))}</button>`;
  node.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.disabled) return;
    if (btn.hasAttribute("data-scen-mass-clone")) void runScenarioClone();
    else if (btn.hasAttribute("data-scen-mass-clear")) clearScenarioSelection();
  });
  panel.insertBefore(node, panel.firstChild);
  updateScenarioMassPanel(node);
}

/**
 * Синхронизация UI с `state.scenarioSelection` без перерисовки списка:
 * чекбоксы строк, счётчик и создание/удаление панели. Идемпотентна; после
 * полной перерисовки списка вызывается из renderScenariosList.
 */
export function syncScenarioSelectionUI() {
  const panel = $("#scenariosPanel");
  if (!panel) return;
  const sel = state.scenarioSelection;
  for (const row of panel.querySelectorAll("[data-scen-id]")) {
    const id = Number(row.getAttribute("data-scen-id"));
    const chk = row.querySelector("input[data-scen-select]");
    if (!chk) continue;
    chk.checked = sel.has(id);
    chk.disabled = cloneBusy;
  }
  const mp = panel.querySelector("#scenarioMassPanel");
  if (sel.size === 0) {
    if (mp) mp.remove();
    return;
  }
  if (!mp) {
    renderScenarioMassPanel(panel);
    return;
  }
  updateScenarioMassPanel(mp);
}

/** «Снять выделение»: выбор очищается, панель удаляется, фокус → первый чекбокс. */
function clearScenarioSelection() {
  if (cloneBusy) return;
  state.scenarioSelection.clear();
  syncScenarioSelectionUI();
  const first = document.querySelector("#scenariosPanel input[data-scen-select]");
  if (first) first.focus();
}

/**
 * Клонировать выбранные сценарии последовательно через существующий API:
 * GET detail → POST create. Ошибка одного сценария не прерывает остальные;
 * имя уникализируется по state.scenarios + уже созданным в этой операции;
 * после операции выбор очищается, список перезагружается, показывается один
 * итоговый toast.
 */
export async function runScenarioClone() {
  if (cloneBusy) return;
  const ids = [...state.scenarioSelection];
  if (ids.length === 0) return;

  cloneBusy = true;
  syncScenarioSelectionUI();
  const takenNames = new Set((state.scenarios || []).map((s) => s.name));
  const failedNames = [];
  let created = 0;
  try {
    for (const id of ids) {
      const source = (state.scenarios || []).find((s) => s.id === id);
      const sourceName = source ? source.name : String(id);
      try {
        const detail = await api(`/api/scenarios/${id}`);
        const name = cloneScenarioName(
          detail.name,
          takenNames,
          t("scen.clone.suffix"),
          (n) => t("scen.clone.suffixNumbered", { n }),
        );
        const payload = buildScenarioClonePayload(detail, name);
        await api("/api/scenarios", { method: "POST", body: JSON.stringify(payload) });
        takenNames.add(name);
        created += 1;
      } catch {
        // Отказ одного сценария не роняет остальные; имя — из state (BR-21).
        failedNames.push(sourceName);
      }
    }
  } finally {
    cloneBusy = false;
    state.scenarioSelection.clear();
    await loadScenariosView();
  }

  if (failedNames.length > 0) {
    toast(t("scen.mass.cloneFailed", {
      ok: created,
      failed: failedNames.length,
      names: formatNames(failedNames, t, getLang()),
    }), "err");
  } else {
    toast(t("scen.mass.cloneDone", { n: created }), "ok");
  }
  const back = $("#btnNewScenario");
  if (back) back.focus();
}
