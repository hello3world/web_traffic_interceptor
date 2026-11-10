/* Standalone-тесты модуля conflicts.js — запуск: node conflicts.test.mjs
 * (без зависимостей; используется node:test + node:assert).
 *
 * Покрытие: таблица случаев §3.5 (кейсы 1–13), edge cases E2/E5/E6/E10,
 * симметричность badge (§2.4), построители toast (§5.1) и tooltip (§5.2).
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  detectConflicts,
  isConflictPair,
  urlOverlaps,
  methodsOverlap,
  conflictSeverity,
  resolveWinner,
  buildConflictToast,
  buildConflictTooltip,
  isDemoSocket,
} from "./conflicts.js";

// Фабрика целей (значения по умолчанию — как в модели Setting).
function tgt(socket, url_match, { kind = "ws", method = null, enabled = true } = {}) {
  return { socket, url_match, kind, method, enabled };
}

// Единственный конфликт в карте (иначе — провал).
function soleConflict(map, socket) {
  const list = map[socket];
  assert.ok(list && list.length === 1, `ожидался ровно один конфликт у ${socket}`);
  return list[0];
}

// ---------------------------------------------------------------------------
// §3.5 — таблица случаев
// ---------------------------------------------------------------------------

test("кейс 1: ws/ws, одинаковый url_match → HIGH, победитель недетерминирован", () => {
  const map = detectConflicts([tgt("A", "/api/chat"), tgt("B", "/api/chat")]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "HIGH");
  assert.deepEqual(c.winner, { type: "ambiguous" });
});

test("кейс 2: ws/ws, /api ⊂ /api/chat → MEDIUM, побеждает более длинная B", () => {
  const map = detectConflicts([tgt("A", "/api"), tgt("B", "/api/chat")]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "MEDIUM");
  assert.deepEqual(c.winner, { type: "specific", socket: "B" });
});

test("кейс 3: одна цель выключена → конфликта нет (C1)", () => {
  const map = detectConflicts([tgt("A", "/api/chat"), tgt("B", "/api/chat", { enabled: false })]);
  assert.deepEqual(map, {});
});

test("кейс 4: ws против http → конфликта нет (C3)", () => {
  const map = detectConflicts([tgt("A", "/api/chat", { kind: "ws" }), tgt("B", "/api/chat", { kind: "http" })]);
  assert.deepEqual(map, {});
});

test("кейс 5: http/http, method NULL/NULL → HIGH, недетерминированно", () => {
  const map = detectConflicts([tgt("A", "/api/user", { kind: "http" }), tgt("B", "/api/user", { kind: "http" })]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "HIGH");
  assert.deepEqual(c.winner, { type: "ambiguous" });
});

test("кейс 6: http/http, POST/POST → HIGH, недетерминированно", () => {
  const map = detectConflicts([
    tgt("A", "/api/user", { kind: "http", method: "POST" }),
    tgt("B", "/api/user", { kind: "http", method: "POST" }),
  ]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "HIGH");
  assert.deepEqual(c.winner, { type: "ambiguous" });
});

test("кейс 7: http/http, POST/GET → конфликта нет (C5)", () => {
  const map = detectConflicts([
    tgt("A", "/api/user", { kind: "http", method: "POST" }),
    tgt("B", "/api/user", { kind: "http", method: "GET" }),
  ]);
  assert.deepEqual(map, {});
});

test("кейс 8: http/http, NULL/POST → MEDIUM, methodSplit (на POST недетерминированно, на других — A)", () => {
  const map = detectConflicts([
    tgt("A", "/api/user", { kind: "http", method: null }),
    tgt("B", "/api/user", { kind: "http", method: "POST" }),
  ]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "MEDIUM");
  assert.deepEqual(c.winner, { type: "methodSplit", socket: "A", method: "POST" });
});

test("кейс 9: http/http, post/POST → HIGH (регистр метода не важен, E6)", () => {
  const map = detectConflicts([
    tgt("A", "/api/user", { kind: "http", method: "post" }),
    tgt("B", "/api/user", { kind: "http", method: "POST" }),
  ]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "HIGH");
  assert.deepEqual(c.winner, { type: "ambiguous" });
});

test("кейс 10: http/http, /api NULL против /api/user POST → MEDIUM, побеждает B", () => {
  const map = detectConflicts([
    tgt("A", "/api", { kind: "http", method: null }),
    tgt("B", "/api/user", { kind: "http", method: "POST" }),
  ]);
  const c = soleConflict(map, "A");
  assert.equal(c.severity, "MEDIUM");
  assert.deepEqual(c.winner, { type: "specific", socket: "B" });
});

test("кейс 11: пустой url_match инертен → конфликта нет (C2)", () => {
  const map = detectConflicts([tgt("A", ""), tgt("B", "/api/chat")]);
  assert.deepEqual(map, {});
});

test("кейс 12: foo/bar без отношения подстроки → конфликта нет (осознанное сужение C4)", () => {
  const map = detectConflicts([tgt("A", "foo"), tgt("B", "bar")]);
  assert.deepEqual(map, {});
});

test("кейс 13: обе выключены → конфликта нет (C1)", () => {
  const map = detectConflicts([
    tgt("A", "/api/chat", { enabled: false }),
    tgt("B", "/api/chat", { enabled: false }),
  ]);
  assert.deepEqual(map, {});
});

// ---------------------------------------------------------------------------
// Edge cases (§7) и свойства детекции
// ---------------------------------------------------------------------------

test("E1: три взаимопересекающиеся цели → по два конфликта у каждой", () => {
  const map = detectConflicts([tgt("A", "/api/chat"), tgt("B", "/api/chat"), tgt("C", "/api/chat")]);
  assert.equal(map.A.length, 2);
  assert.equal(map.B.length, 2);
  assert.equal(map.C.length, 2);
});

test("симметричность (§2.4): конфликт виден с обеих сторон", () => {
  const map = detectConflicts([tgt("A", "/api"), tgt("B", "/api/chat")]);
  assert.equal(map.A[0].other.socket, "B");
  assert.equal(map.B[0].other.socket, "A");
});

test("E5: url_match в разном регистре (/API vs /api) → разные (регистрозависимо, §3.6)", () => {
  assert.equal(urlOverlaps("/API", "/api"), false);
  assert.deepEqual(detectConflicts([tgt("A", "/API"), tgt("B", "/api")]), {});
});

test("E6: methodsOverlap регистронезависим для http; для ws метод не участвует", () => {
  assert.equal(methodsOverlap("post", "POST", "http"), true);
  assert.equal(methodsOverlap("POST", "GET", "http"), false);
  assert.equal(methodsOverlap(null, "POST", "http"), true);
  assert.equal(methodsOverlap("POST", "GET", "ws"), true);
});

test("E10: url_match=\"/\" пересекается практически со всеми того же kind", () => {
  const map = detectConflicts([tgt("A", "/"), tgt("B", "/api/chat"), tgt("C", "/other")]);
  assert.equal(map.A.length, 2);
});

test("AC-19: выключенные цели не получают конфликтов, даже с включённой", () => {
  const map = detectConflicts([tgt("A", "/api/chat"), tgt("B", "/api/chat", { enabled: false })]);
  assert.equal(map.A, undefined);
  assert.equal(map.B, undefined);
});

test("AC-23 (устойчивость): мусор на входе не бросает исключение", () => {
  assert.deepEqual(detectConflicts(null), {});
  assert.deepEqual(detectConflicts(undefined), {});
  assert.deepEqual(detectConflicts([null, tgt("A", "/x")]), {});
  assert.equal(isConflictPair(null, null), false);
});

test("severity/winner — чистые предикаты соответствуют §3.3/§3.4", () => {
  const a = tgt("A", "/api/chat");
  const b = tgt("B", "/api/chat");
  assert.equal(conflictSeverity(a, b), "HIGH");
  assert.equal(resolveWinner(a, tgt("B", "/api/chat/long")).type, "specific");
  assert.equal(isDemoSocket("[DEMO] chat"), true);
  assert.equal(isDemoSocket("chat"), false);
});

// ---------------------------------------------------------------------------
// Построители текстов (§5.1, §5.2) — с фейковым t(key, params)
// ---------------------------------------------------------------------------

// Фейковый перевод: возвращает ключ с подставленными параметрами (проверяем
// выбор ключа и плейсхолдеры, а не сами строки — они в i18n.js).
function fakeT(key, params = {}) {
  let s = key;
  for (const p of Object.keys(params)) s += ` ${p}=${params[p]}`;
  return s;
}

test("toast: один конфликт с определённым победителем → .one с {winner}", () => {
  const map = detectConflicts([tgt("Y", "/api"), tgt("X", "/api/chat")]);
  const text = buildConflictToast(fakeT, "created", "Y", map.Y);
  assert.equal(text, "targets.conflict.toast.created.one name=Y count=1 other=X winner=X");
});

test("toast: недетерминированный победитель → .ambiguous; methodSplit тоже .ambiguous", () => {
  const map1 = detectConflicts([tgt("Y", "/api/chat"), tgt("X", "/api/chat")]);
  assert.equal(buildConflictToast(fakeT, "created", "Y", map1.Y),
    "targets.conflict.toast.created.ambiguous name=Y count=1 other=X");
  const map2 = detectConflicts([
    tgt("Y", "/api/user", { kind: "http", method: "POST" }),
    tgt("X", "/api/user", { kind: "http" }),
  ]);
  assert.equal(buildConflictToast(fakeT, "enabled", "Y", map2.Y),
    "targets.conflict.toast.enabled.ambiguous name=Y count=1 other=X");
});

test("toast: несколько конфликтов → одна сводная строка .multi (§4.3, AC-7)", () => {
  const map = detectConflicts([tgt("Y", "/api/chat"), tgt("X1", "/api/chat"), tgt("X2", "/api/chat")]);
  assert.equal(buildConflictToast(fakeT, "edited", "Y", map.Y),
    "targets.conflict.toast.edited.multi name=Y count=2");
});

test("toast: нет конфликтов → null (ничего не показываем)", () => {
  assert.equal(buildConflictToast(fakeT, "created", "Y", []), null);
  assert.equal(buildConflictToast(fakeT, "created", "Y", undefined), null);
});

test("tooltip: заголовок, url, method, winner, hint (§5.2, AC-17)", () => {
  const map = detectConflicts([
    tgt("Y", "/api/user", { kind: "http", method: "POST" }),
    tgt("X", "/api/user", { kind: "http", method: null }),
  ]);
  const text = buildConflictTooltip(fakeT, map.Y);
  assert.ok(text.includes("targets.conflict.badgeTitle"));
  assert.ok(text.includes("targets.conflict.tooltip.header.partial other=X"));
  assert.ok(text.includes("targets.conflict.tooltip.otherUrl url=/api/user"));
  assert.ok(text.includes("targets.conflict.tooltip.otherMethod.any"));
  assert.ok(text.includes("targets.conflict.tooltip.winner.methodAnyVsSpecific method=POST winner=X"));
  assert.ok(text.includes("targets.conflict.tooltip.hint"));
});

test("tooltip: демо-цель помечается явно (AC-18)", () => {
  const map = detectConflicts([tgt("Y", "/api/chat"), tgt("[DEMO] chat", "/api/chat")]);
  const text = buildConflictTooltip(fakeT, map.Y);
  assert.ok(text.includes("targets.conflict.tooltip.demo"));
});

test("tooltip: >3 конфликтов → «+ ещё N», заголовок multi", () => {
  const targets = [tgt("Y", "/api/chat"), tgt("X1", "/api/chat"), tgt("X2", "/api/chat"),
    tgt("X3", "/api/chat"), tgt("X4", "/api/chat")];
  const map = detectConflicts(targets);
  const text = buildConflictTooltip(fakeT, map.Y);
  assert.ok(text.includes("targets.conflict.badgeTitleMulti count=4"));
  assert.ok(text.includes("targets.conflict.tooltip.more count=1"));
  assert.ok(!text.includes("other=X4"), "четвёртый конфликт не детализируется");
});

test("tooltip: пустой список → пустая строка", () => {
  assert.equal(buildConflictTooltip(fakeT, []), "");
});
