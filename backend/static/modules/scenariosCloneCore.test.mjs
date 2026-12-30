/* Standalone-тесты модуля scenariosCloneCore.js — запуск: node --test
 * (make test-js). Образец: scenarioSectionsCore.test.mjs. Зависимостей нет:
 * модуль загружается в Node БЕЗ полифилов DOM (чистое ядро).
 *
 * Фиксируемое поведение (2.6.0, клонирование сценариев):
 *   - cloneScenarioName: суффикс клона, уникализация при коллизиях, в т.ч.
 *     несколько клонов в одной операции;
 *   - cloneRulesPayload: только поля ScenarioRuleIn, порядок по order_index,
 *     вход не мутируется;
 *   - buildScenarioClonePayload: description/socket/section_id/rules + имя;
 *   - pruneScenarioSelection: чистый прунинг выбора;
 *   - i18n-суффикс « (cloned)» и нумерованный суффикс есть в ru и en.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  cloneScenarioName,
  cloneRulesPayload,
  buildScenarioClonePayload,
  pruneScenarioSelection,
} from "./scenariosCloneCore.js";

assert.equal(globalThis.document, undefined, "document must not exist in Node");
assert.equal(globalThis.window, undefined, "window must not exist in Node");
assert.equal(globalThis.localStorage, undefined, "localStorage must not exist in Node");

const SOURCE = readFileSync(
  fileURLToPath(new URL("./scenariosCloneCore.js", import.meta.url)), "utf8");
const I18N_SOURCE = readFileSync(
  fileURLToPath(new URL("./i18n.js", import.meta.url)), "utf8");

const SUFFIX = " (cloned)";
const numbered = (n) => ` (cloned ${n})`;

test("scenariosCloneCore: DOM-free и без импортов", () => {
  const imports = SOURCE.split("\n").filter((line) => line.startsWith("import"));
  assert.deepEqual(imports, [], "модуль не должен ничего импортировать");
  assert.ok(!SOURCE.includes("i18n.js"), "i18n не импортируется: суффикс — параметр");
});

// --------------------------------------------------------------------------
// cloneScenarioName
// --------------------------------------------------------------------------
test("cloneScenarioName: свободное имя получает суффикс (cloned)", () => {
  assert.equal(cloneScenarioName("Miner Offline", ["Other"], SUFFIX, numbered),
    "Miner Offline (cloned)");
  assert.equal(cloneScenarioName("Miner Offline", [], SUFFIX, numbered),
    "Miner Offline (cloned)");
  assert.equal(cloneScenarioName("Miner Offline", null, SUFFIX, numbered),
    "Miner Offline (cloned)");
});

test("cloneScenarioName: коллизия → (cloned 2), затем (cloned 3)", () => {
  const taken = ["A", "A (cloned)"];
  assert.equal(cloneScenarioName("A", taken, SUFFIX, numbered), "A (cloned 2)");
  taken.push("A (cloned 2)");
  assert.equal(cloneScenarioName("A", taken, SUFFIX, numbered), "A (cloned 3)");
});

test("cloneScenarioName: несколько клонов за один проход уникальны", () => {
  const taken = new Set(["A"]);
  const first = cloneScenarioName("A", taken, SUFFIX, numbered);
  taken.add(first);
  const second = cloneScenarioName("A", taken, SUFFIX, numbered);
  taken.add(second);
  const third = cloneScenarioName("A", taken, SUFFIX, numbered);
  assert.equal(first, "A (cloned)");
  assert.equal(second, "A (cloned 2)");
  assert.equal(third, "A (cloned 3)");
});

test("cloneScenarioName: входной Set не мутируется, сравнение точное", () => {
  const taken = new Set(["A (cloned)"]);
  assert.equal(cloneScenarioName("A", taken, SUFFIX, numbered), "A (cloned 2)");
  assert.deepEqual([...taken], ["A (cloned)"]);
  // Регистр различается, как и серверный UNIQUE(name): конфликта нет.
  assert.equal(cloneScenarioName("a", ["A", "A (cloned)"], SUFFIX, numbered), "a (cloned)");
});

// --------------------------------------------------------------------------
// cloneRulesPayload / buildScenarioClonePayload
// --------------------------------------------------------------------------
const RULES_DETAIL = [
  {
    id: 22, order_index: 1, rule_type: "replace", match_key: null,
    match_value: "b", new_value: "B", value_type: "string", direction: "both",
    enabled: true, match_count: 4, last_match_at: "2026-12-29T00:00:00",
  },
  {
    id: 11, order_index: 0, rule_type: "set_key", match_key: "device.status",
    match_value: null, new_value: "offline", value_type: "string", direction: "response",
    enabled: false, match_count: 0, last_match_at: null,
  },
];

test("cloneRulesPayload: только поля ScenarioRuleIn и порядок по order_index", () => {
  const snapshot = JSON.stringify(RULES_DETAIL);
  const payload = cloneRulesPayload(RULES_DETAIL);
  assert.deepEqual(payload, [
    {
      rule_type: "set_key", match_key: "device.status", match_value: null,
      new_value: "offline", value_type: "string", direction: "response", enabled: false,
    },
    {
      rule_type: "replace", match_key: null, match_value: "b", new_value: "B",
      value_type: "string", direction: "both", enabled: true,
    },
  ]);
  for (const rule of payload) {
    assert.deepEqual(Object.keys(rule), [
      "rule_type", "match_key", "match_value", "new_value",
      "value_type", "direction", "enabled",
    ]);
    assert.ok(!("id" in rule) && !("order_index" in rule) && !("match_count" in rule)
      && !("last_match_at" in rule), "диагностика не уходит в POST");
  }
  assert.equal(JSON.stringify(RULES_DETAIL), snapshot, "входной массив не мутирован");
  assert.deepEqual(cloneRulesPayload(null), []);
  assert.deepEqual(cloneRulesPayload([]), []);
});

test("buildScenarioClonePayload: копирует description/socket/section_id и правила", () => {
  const detail = {
    id: 5, name: "Orig", description: "desc", socket: "ws1", status: "active",
    is_base: false, section_id: 7, created_at: "x", updated_at: "y", rules: RULES_DETAIL,
  };
  const payload = buildScenarioClonePayload(detail, "Orig (cloned)");
  assert.deepEqual(payload, {
    name: "Orig (cloned)",
    description: "desc",
    socket: "ws1",
    section_id: 7,
    rules: cloneRulesPayload(RULES_DETAIL),
  });
  assert.equal(payload.status, undefined, "статус не отправляется: клон всегда inactive");
  const noSection = buildScenarioClonePayload({ socket: "ws1", section_id: null, rules: [] },
    "X (cloned)");
  assert.equal(noSection.section_id, null);
  assert.equal(noSection.description, "");
  assert.deepEqual(noSection.rules, []);
});

// --------------------------------------------------------------------------
// pruneScenarioSelection
// --------------------------------------------------------------------------
test("pruneScenarioSelection: оставляет только существующие id, вход не мутируется", () => {
  const original = new Set([1, 2, 3]);
  const pruned = pruneScenarioSelection(original, [{ id: 1 }, { id: 3 }, { id: 9 }]);
  assert.deepEqual([...pruned], [1, 3]);
  assert.deepEqual([...original], [1, 2, 3], "входной Set не мутирован");
  assert.notEqual(pruned, original);
  assert.equal(pruneScenarioSelection(original, []).size, 0);
  assert.equal(pruneScenarioSelection(null, [{ id: 1 }]).size, 0);
});

// --------------------------------------------------------------------------
// i18n-ключи суффикса и панели
// --------------------------------------------------------------------------
test("scen.clone.suffix / счётчики есть в ru и en", () => {
  const keys = [
    "scen.clone.suffix",
    "scen.clone.suffixNumbered",
    "scen.mass.selectRowAria",
    "scen.mass.selectedCount",
    "scen.mass.clone",
    "scen.mass.cloning",
    "scen.mass.clear",
    "scen.mass.cloneDone",
    "scen.mass.cloneFailed",
  ];
  for (const key of keys) {
    const occurrences = I18N_SOURCE.split(`"${key}":`).length - 1;
    assert.equal(occurrences, 2, `${key} должен быть ровно в двух словарях`);
  }
  const suffixOccurrences = I18N_SOURCE.split('" (cloned)"').length - 1;
  assert.ok(suffixOccurrences >= 2, "значение суффикса « (cloned)» в ru и en");
  assert.ok(I18N_SOURCE.includes('" (cloned {n})"'), "нумерованный суффикс в словаре");
});
