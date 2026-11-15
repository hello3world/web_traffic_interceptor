/* Регрессионный тест (2.2.1): проводка импортов targets.js → targetsRename.js.
 *
 * Баг: targets.js вызывал exitTargetRenameMode() внутри loadTargetsView, но НЕ
 * импортировал его из targetsRename.js — каждое открытие вкладки «Цели» падало
 * с ReferenceError, панель показывала «Ошибка загрузки». Ни pytest, ни ruff,
 * ни node-тесты чистых модулей это не ловили: targets.js — DOM-модуль и нигде
 * не исполняется в тестах.
 *
 * Тест — source-scan по существующему паттерну проекта (rulesCore.test.mjs,
 * targetsCore.test.mjs): readFileSync не исполняет модуль, проверяется, что
 * каждый ЭКСПОРТ targetsRename.js, вызываемый в targets.js, перечислен в
 * именованном импорте. Это фиксирует целый класс «вызов есть, импорта нет»
 * для данной пары модулей.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = (name) =>
  readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");

const renameSource = src("targetsRename.js");
const targetsSource = src("targets.js");

/** Имена всех экспортов targetsRename.js (function/async function/const). */
function exportedNames(source) {
  return [...source.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)]
    .map((m) => m[1]);
}

/** Именованные импорты targets.js из "./targetsRename.js". */
function importedFromTargetsRename(source) {
  const m = source.match(/import\s*\{([^}]*)\}\s*from\s*"\.\/targetsRename\.js"/);
  assert.ok(m, 'targets.js обязан импортировать из "./targetsRename.js"');
  return m[1]
    .split(",")
    .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
    .filter(Boolean);
}

/** Экспорты targetsRename.js, которые targets.js вызывает как функции. */
function usedExports() {
  // В import-перечислениях имён нет «(», поэтому скобочный паттерн матчит
  // только реальные вызовы/передачи как функции.
  return exportedNames(renameSource).filter((name) =>
    new RegExp(`\\b${name}\\s*[(,)]`).test(targetsSource),
  );
}

test("каждый используемый в targets.js экспорт targetsRename.js импортирован", () => {
  const imported = new Set(importedFromTargetsRename(targetsSource));
  const missing = usedExports().filter((name) => !imported.has(name));
  assert.deepEqual(
    missing,
    [],
    `targets.js вызывает без импорта (ReferenceError в рантайме): ${missing.join(", ")}`,
  );
});

test("регрессия 2.2.1: exitTargetRenameMode вызывается в loadTargetsView и импортирован", () => {
  assert.match(
    targetsSource,
    /exitSectionRenameMode\(\);\s*exitTargetRenameMode\(\);/,
    "инвариант снятия rename-режима при сетевой перезагрузке вкладки должен остаться",
  );
  assert.ok(
    importedFromTargetsRename(targetsSource).includes("exitTargetRenameMode"),
    "exitTargetRenameMode обязан быть в именованном импорте targets.js",
  );
});
