/* ES module: UI-хелперы дерева секций (2.4.0, вложенные секции).
 *
 * Общие для целей и сценариев: текст <option> с отступом по глубине, разметка
 * списка <option> из DFS-узлов `orderSectionsTree`, заполнение <select>
 * родителя и <select> в строке переименования секции.
 *
 * Чистая разметка без состояния: входы (узлы дерева, выбранный id) передаются
 * параметрами. Импортирует i18n (t) и utils (esc) — оба без цикла с
 * targets.js/scenarioSections.js. В `node --test` не загружается (DOM-слой).
 */

import { t } from "./i18n.js";
import { esc } from "./utils.js";

/**
 * Текст <option> секции с отступом по глубине вложения. Отступ — неразрывные
 * пробелы `\u00a0` (не сжимаются браузером внутри <option>), по три на уровень.
 *
 * @param {{name?: string}|null|undefined} section секция/узел дерева
 * @param {number} [depth=0] глубина вложенности
 * @returns {string}
 */
export function sectionOptionText(section, depth = 0) {
  const pad = "\u00a0\u00a0\u00a0".repeat(Math.max(0, Number(depth) || 0));
  return pad + String(section?.name ?? "");
}

/**
 * Разметка <option> для выбора секции: первая опция — «без секции» (значение
 * `""`), далее узлы дерева в DFS-порядке с отступом по `depth`.
 *
 * @param {Array<object>} nodes узлы `orderSectionsTree`
 * @param {number|string|null|undefined} selectedId выбранный id секции
 * @param {string} noneLabel локализованный текст опции «без секции»
 * @returns {string} HTML-строка
 */
export function sectionOptionsHtml(nodes, selectedId, noneLabel) {
  const list = Array.isArray(nodes) ? nodes : [];
  const wanted = selectedId === null || selectedId === undefined ? "" : String(selectedId);
  const parts = [
    `<option value=""${wanted === "" ? " selected" : ""}>${esc(noneLabel)}</option>`,
  ];
  for (const node of list) {
    const value = String(node?.id);
    parts.push(
      `<option value="${esc(value)}"${value === wanted ? " selected" : ""}>${esc(sectionOptionText(node, node?.depth))}</option>`,
    );
  }
  return parts.join("");
}

/**
 * Заполнить <select> родительской секции опциями дерева (верхний уровень +
 * все узлы). Если `selectedParentId` больше не существует в списке (секцию
 * удалили в другой вкладке — PD-23), выбирается верхний уровень.
 *
 * @param {HTMLSelectElement|null|undefined} select
 * @param {Array<object>} nodes узлы `orderSectionsTree`
 * @param {number|string|null|undefined} selectedParentId
 */
export function fillParentSelect(select, nodes, selectedParentId) {
  if (!select) return;
  const wanted =
    selectedParentId === null || selectedParentId === undefined || selectedParentId === ""
      ? ""
      : String(selectedParentId);
  select.innerHTML = sectionOptionsHtml(nodes || [], wanted, t("targets.section.parentNone"));
  const isValid = wanted === "" || [...select.options].some((o) => o.value === wanted);
  select.value = isValid ? wanted : "";
}

/**
 * Разметка <select> родителя для строки переименования секции (inline-edit).
 * Кандидатами служат `sectionParentCandidates` — без самой секции и её
 * поддерева (защита от цикла на клиенте).
 *
 * @param {string} attr имя data-атрибута, по которому обработчики находят select
 * @param {number} sectionId id переименовываемой секции
 * @param {string} sectionName имя переименовываемой секции
 * @param {Array<object>} candidates узлы-кандидаты (без поддерева секции)
 * @param {number|null|undefined} currentParentId текущий родитель
 * @returns {string} HTML-строка
 */
export function sectionRenameParentHtml(attr, sectionId, sectionName, candidates, currentParentId) {
  const title = t("targets.section.parentSelectTitle", { name: sectionName });
  return `<select ${attr}="${esc(String(sectionId))}" title="${esc(title)}" aria-label="${esc(title)}" class="bg-panel2 border border-edge rounded px-2 py-0.5 text-sm text-slate-200 w-44">${sectionOptionsHtml(candidates, currentParentId, t("targets.section.parentNone"))}</select>`;
}
