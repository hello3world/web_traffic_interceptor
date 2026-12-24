/* Standalone-тесты модуля scenarioSectionsCore.js — запуск: node --test
 * (make test-js). Образец: targetsCore.test.mjs. Зависимостей нет (И-7,
 * NFR-6): модуль загружается в Node БЕЗ полифилов DOM — это и есть
 * доказательство корректности декомпозиции (чистое ядро, арх. §8.1).
 *
 * Фиксируемое поведение (2.2.0, группировка сценариев по секциям):
 *   - groupScenariosBySection: порядок групп = order_index/id, «Без секции»
 *     всегда последняя, рассинхрон section_id → «Без секции», 0 секций →
 *     одна плоская группа, входы не мутируются;
 *   - scenarioMoveErrorKey: классификация ТОЛЬКО по статусу (Р-29/Р-46);
 *   - sectionCollapseKey / toggleCollapsed: чистое переключение свёрнутости.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  groupScenariosBySection,
  orderSectionsTree,
  scenarioMoveErrorKey,
  sectionCollapseKey,
  toggleCollapsed,
} from "./scenarioSectionsCore.js";

// --------------------------------------------------------------------------
// Доказательство DOM-free (NFR-6): модуль импортирован выше, и ни один из
// «грязных» глобалов в Node не определён — значит, на уровне модуля к ним
// обращений нет (иначе import бросил бы ReferenceError).
// --------------------------------------------------------------------------
assert.equal(globalThis.document, undefined, "document must not exist in Node");
assert.equal(globalThis.window, undefined, "window must not exist in Node");
assert.equal(globalThis.localStorage, undefined, "localStorage must not exist in Node");

/** Исходник модуля — для проверок «чистота и отсутствие импортов». */
const SOURCE = readFileSync(fileURLToPath(new URL("./scenarioSectionsCore.js", import.meta.url)), "utf8");

/** Исходник словаря — как ТЕКСТ, без импорта (DOM-free не нарушается). */
const I18N_SOURCE = readFileSync(fileURLToPath(new URL("./i18n.js", import.meta.url)), "utf8");

// --------------------------------------------------------------------------
// Чистота модуля
// --------------------------------------------------------------------------
test("scenarioSectionsCore: DOM-free и без импортов", () => {
  // Образец targetsCore.test.mjs: DOM-free доказывается самим фактом импорта
  // модуля в Node (глобалы выше не определены), а чистота — отсутствием
  // import-строк и ссылки на i18n.js. Regex по всему тексту не годится:
  // слова document/window встречаются в комментариях.
  const imports = SOURCE.split("\n").filter((line) => line.startsWith("import"));
  assert.deepEqual(imports, [], "модуль не должен ничего импортировать");
  assert.ok(!SOURCE.includes("i18n.js"), "i18n не импортируется: возвращаются КЛЮЧИ (BR-21)");
});

// --------------------------------------------------------------------------
// groupScenariosBySection
// --------------------------------------------------------------------------
const sec = (id, name, orderIndex) => ({ id, name, order_index: orderIndex, created_at: "2026-11-15T00:00:00" });
const scen = (id, sectionId) => ({ id, name: `S${id}`, socket: "ws1", section_id: sectionId });

test("groupScenariosBySection: 0 секций → одна плоская группа без заголовков", () => {
  const items = [scen(1, null), scen(2, 7)];
  for (const sections of [[], null, undefined]) {
    const groups = groupScenariosBySection(items, sections);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].id, null);
    assert.equal(groups[0].name, null);
    assert.deepEqual(groups[0].items.map((s) => s.id), [1, 2], "порядок API сохранён");
    assert.notEqual(groups[0].items, items, "items — копия, не ссылка на вход");
  }
});

test("groupScenariosBySection: порядок групп = order_index, при равенстве — id", () => {
  const sections = [sec(3, "C", 1), sec(1, "A", 0), sec(2, "B", 1)];
  const groups = groupScenariosBySection([], sections);
  // order_index=1 у B(id=2) и C(id=3): тай-брейк — ВОЗРАСТАНИЕ id
  // (дословно groupTargetsBySection из targetsCore.js).
  assert.deepEqual(groups.map((g) => g.id), [1, 2, 3, null]);
  assert.deepEqual(groups.map((g) => g.name), ["A", "B", "C", null]);
});

test("groupScenariosBySection: «Без секции» всегда последняя, даже пустая", () => {
  const sections = [sec(1, "A", 0)];
  const items = [scen(10, 1), scen(11, 1)];
  const groups = groupScenariosBySection(items, sections);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[1].id, null);
  assert.equal(groups[1].items.length, 0, "пустая группа «Без секции» присутствует");
});

test("groupScenariosBySection: пустые секции присутствуют, порядок внутри группы = API", () => {
  const sections = [sec(1, "A", 0), sec(2, "B", 1)];
  const items = [scen(12, 2), scen(10, 1), scen(11, 2)];
  const groups = groupScenariosBySection(items, sections);
  assert.deepEqual(groups.map((g) => g.id), [1, 2, null]);
  assert.deepEqual(groups[0].items.map((s) => s.id), [10]);
  assert.deepEqual(groups[1].items.map((s) => s.id), [12, 11], "порядок API, не сортировка");
  assert.deepEqual(groups[2].items, []);
});

test("groupScenariosBySection: null/undefined/чужой section_id → «Без секции»", () => {
  const sections = [sec(1, "A", 0)];
  const items = [scen(10, null), scen(11, undefined), scen(12, 999), scen(13, 1)];
  const groups = groupScenariosBySection(items, sections);
  assert.deepEqual(groups[0].items.map((s) => s.id), [13]);
  assert.deepEqual(groups[1].items.map((s) => s.id), [10, 11, 12], "рассинхрон устойчив");
});

test("groupScenariosBySection: входы не мутируются", () => {
  const sections = [sec(2, "B", 1), sec(1, "A", 0)];
  const items = [scen(10, 2), scen(11, 1)];
  const sectionsSnapshot = JSON.stringify(sections);
  const itemsSnapshot = JSON.stringify(items);
  groupScenariosBySection(items, sections);
  assert.equal(JSON.stringify(sections), sectionsSnapshot, "sections не отсортированы на месте");
  assert.equal(JSON.stringify(items), itemsSnapshot, "scenarios не мутированы");
});

test("groupScenariosBySection: некорректные входы → пустые группы", () => {
  assert.deepEqual(groupScenariosBySection(null, null), [{ id: null, name: null, items: [] }]);
  const groups = groupScenariosBySection(undefined, [sec(1, "A", 0)]);
  assert.deepEqual(groups.map((g) => g.items), [[], []]);
});

// --------------------------------------------------------------------------
// scenarioMoveErrorKey (Р-29/Р-46: только статус, ключи словаря)
// --------------------------------------------------------------------------
test("scenarioMoveErrorKey: 404 → moveErrGone, 422 → moveErrNoSection", () => {
  assert.equal(scenarioMoveErrorKey(404), "scen.section.moveErrGone");
  assert.equal(scenarioMoveErrorKey(422), "scen.section.moveErrNoSection");
});

test("scenarioMoveErrorKey: прочие статусы и сеть → null (показать err.message)", () => {
  for (const status of [409, 500, 401, undefined, null]) {
    assert.equal(scenarioMoveErrorKey(status), null, `status=${status}`);
  }
});

test("scenarioMoveErrorKey: ключи присутствуют в ru и en (опечатка ловится)", () => {
  for (const key of ["scen.section.moveErrGone", "scen.section.moveErrNoSection"]) {
    const occurrences = I18N_SOURCE.split(`"${key}":`).length - 1;
    assert.equal(occurrences, 2, `${key} должен быть ровно в двух словарях`);
  }
});

// --------------------------------------------------------------------------
// sectionCollapseKey / toggleCollapsed
// --------------------------------------------------------------------------
test("sectionCollapseKey: пустые представления → 'none', id → строка", () => {
  assert.equal(sectionCollapseKey(null), "none");
  assert.equal(sectionCollapseKey(undefined), "none");
  assert.equal(sectionCollapseKey(""), "none");
  assert.equal(sectionCollapseKey(3), "3");
  assert.equal(sectionCollapseKey("3"), "3");
});

test("toggleCollapsed: добавляет и снимает ключ, вход не мутируется", () => {
  const original = new Set(["1"]);
  const added = toggleCollapsed(original, 2);
  assert.deepEqual([...added].sort(), ["1", "2"]);
  assert.deepEqual([...original], ["1"], "входной Set не мутирован");
  const removed = toggleCollapsed(added, 2);
  assert.deepEqual([...removed], ["1"]);
  assert.notEqual(removed, added, "возвращается НОВЫЙ Set");
});

test("toggleCollapsed: null-вход и группа «Без секции»", () => {
  const first = toggleCollapsed(null, null);
  assert.deepEqual([...first], ["none"]);
  const second = toggleCollapsed(first, null);
  assert.equal(second.size, 0);
  const numeric = toggleCollapsed(new Set(), 5);
  assert.deepEqual([...numeric], ["5"], "числовой id нормализуется в строку");
});

// --------------------------------------------------------------------------
// 2.4.0 — вложенные секции: дерево и метаданные групп
// --------------------------------------------------------------------------
const treeSec = (id, name, orderIndex, parentId = null) => ({
  id, name, order_index: orderIndex, parent_id: parentId,
});

test("orderSectionsTree: DFS-порядок и устойчивость к циклам", () => {
  const sections = [
    treeSec(1, "QA", 0, null),
    treeSec(2, "Page A", 0, 1),
    treeSec(3, "Block A1", 0, 2),
    treeSec(4, "Prod", 1, null),
  ];
  const nodes = orderSectionsTree(sections);
  assert.deepEqual(nodes.map((n) => n.id), [1, 2, 3, 4]);
  assert.deepEqual(nodes.map((n) => n.depth), [0, 1, 2, 0]);
  assert.deepEqual(nodes.map((n) => n.has_children), [true, true, false, false]);

  // Цикл без корня не теряет секции и не зацикливается.
  const cyclic = orderSectionsTree([treeSec(1, "A", 0, 2), treeSec(2, "B", 1, 1)]);
  assert.deepEqual(cyclic.map((n) => n.id).sort(), [1, 2]);
  assert.deepEqual(orderSectionsTree(null), []);
});

test("groupScenariosBySection: вложенные секции в DFS-порядке с метаданными", () => {
  const sections = [
    treeSec(1, "QA", 0, null),
    treeSec(2, "Page", 0, 1),
    treeSec(3, "Prod", 1, null),
  ];
  const items = [scen(10, 2), scen(11, 1), scen(12, 1)];
  const groups = groupScenariosBySection(items, sections);
  assert.deepEqual(groups.map((g) => g.id), [1, 2, 3, null]);
  assert.deepEqual(groups.slice(0, 3).map((g) => g.depth), [0, 1, 0]);
  assert.equal(groups[0].parent_id, null);
  assert.equal(groups[1].parent_id, 1);
  assert.equal(groups[0].has_children, true);
  assert.deepEqual(groups[0].items.map((s) => s.id), [11, 12]);
  assert.deepEqual(groups[1].items.map((s) => s.id), [10]);
  assert.deepEqual(groups[3].items, []);
});