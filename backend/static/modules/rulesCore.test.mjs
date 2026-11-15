/* Standalone-тесты модуля rulesCore.js — запуск: node --test (make test-js).
 *
 * Консолидация моделей подмены (миграция 003, R-Q1/R-Q6): правила живут только
 * внутри сценариев, а чистая логика черновика вынесена из удалённого rules.js
 * сюда. Модуль DOM-free и с НУЛЁМ импортов (паттерн targetsCore.js, арх. §8.1),
 * поэтому загружается в Node БЕЗ полифилов — это и есть доказательство
 * корректности декомпозиции (NFR-6).
 *
 * Ключевые инварианты, которые здесь заперты:
 *   1. ключ идентичности правила зеркалит серверный crud._restore_rule_counters
 *      (rule_type, match_key, match_value, direction) — иначе whole-document PUT
 *      терял бы диагностику match_count/last_match_at;
 *   2. диагностика переживает правку РОВНО тогда, когда её сохранит сервер;
 *   3. состояние бейджа совпадает с прежним ruleRow вкладки «Правила».
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  ruleIdentityKey,
  normalizeDraftRule,
  mergeDraftEdit,
  isDraftOverridden,
  draftOverriddenRules,
  hasTrafficForSocket,
  ruleBadgeState,
  templateMessageOptions,
  ruleFormDraft,
} from "./rulesCore.js";

// --------------------------------------------------------------------------
// Доказательство DOM-free (NFR-6): модуль импортирован выше, и ни один из
// «грязных» глобалов в Node не определён — значит, на уровне модуля к ним
// обращений нет (иначе import бросил бы ReferenceError).
// --------------------------------------------------------------------------
assert.equal(globalThis.document, undefined, "document must not exist in Node");
assert.equal(globalThis.window, undefined, "window must not exist in Node");
assert.equal(globalThis.localStorage, undefined, "localStorage must not exist in Node");

/** Исходник модуля БЕЗ комментариев — для проверки «ноль импортов» (арх. §8.1).
 *  Комментарии упоминают document/window/t() как ЗАПРЕЩЁННЫЕ, поэтому сканировать
 *  надо только код. */
const SOURCE = readFileSync(fileURLToPath(new URL("./rulesCore.js", import.meta.url)), "utf8");
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("rulesCore is DOM-free and has zero imports", () => {
  assert.equal(/^\s*import\s/m.test(CODE), false, "модуль обязан быть без импортов");
  assert.equal(/\bdocument\b/.test(CODE), false, "document запрещён");
  assert.equal(/\bwindow\b/.test(CODE), false, "window запрещён");
  assert.equal(/\blocalStorage\b/.test(CODE), false, "localStorage запрещён");
  // BR-21: текстов и i18n-ключей в модуле нет — перевод делает вызывающий код.
  assert.equal(/\bt\(/.test(CODE), false, "t() в чистом модуле запрещён");
});

// ==========================================================================
// ruleIdentityKey — зеркало серверного переноса счётчиков
// ==========================================================================
test("ruleIdentityKey mirrors the server counter-restore key", () => {
  const base = { rule_type: "set_path", match_key: "device.status", match_value: null, direction: "response" };
  // null и undefined нормализуются одинаково: сервер хранит NULL.
  assert.equal(ruleIdentityKey(base), ruleIdentityKey({ ...base, match_value: undefined }));
  assert.equal(ruleIdentityKey({}), ruleIdentityKey({ rule_type: "", direction: "response" }));
  // Направление по умолчанию — response (паритет с normalizeDraftRule).
  assert.equal(ruleIdentityKey({ rule_type: "set_key" }), ruleIdentityKey({ rule_type: "set_key", direction: "response" }));

  // Все четыре части влияют на ключ.
  const k = ruleIdentityKey(base);
  assert.notEqual(ruleIdentityKey({ ...base, rule_type: "set_body" }), k);
  assert.notEqual(ruleIdentityKey({ ...base, match_key: "device.other" }), k);
  assert.notEqual(ruleIdentityKey({ ...base, match_value: "online" }), k);
  assert.notEqual(ruleIdentityKey({ ...base, direction: "request" }), k);
  // new_value и enabled в ключ НЕ входят: их правка счётчик не сбрасывает.
  assert.equal(ruleIdentityKey({ ...base, new_value: "offline", enabled: false }), k);

  // Разделитель не даёт склеить разные ключи в один.
  assert.notEqual(
    ruleIdentityKey({ rule_type: "set_path", match_key: "a", match_value: "b" }),
    ruleIdentityKey({ rule_type: "set_path", match_key: "a\u0000b", match_value: "" }),
  );
  // null/undefined вход не бросает.
  assert.equal(typeof ruleIdentityKey(null), "string");
  assert.equal(typeof ruleIdentityKey(undefined), "string");
});

// ==========================================================================
// normalizeDraftRule — поля черновика + диагностика
// ==========================================================================
test("normalizeDraftRule keeps diagnostics and applies defaults", () => {
  const r = normalizeDraftRule({
    rule_type: "set_path", match_key: "a.b", new_value: "x",
    match_count: 7, last_match_at: "2026-01-01T00:00:00Z",
  });
  assert.deepEqual(r, {
    rule_type: "set_path", match_key: "a.b", match_value: null, new_value: "x",
    value_type: "string", direction: "response", enabled: true,
    match_count: 7, last_match_at: "2026-01-01T00:00:00Z",
  });

  // enabled: false сохраняется, всё прочее (включая отсутствие поля) → true.
  assert.equal(normalizeDraftRule({ enabled: false }).enabled, false);
  assert.equal(normalizeDraftRule({}).enabled, true);
  assert.equal(normalizeDraftRule({ enabled: 0 }).enabled, true);

  // match_count всегда число ≥ 0: бейдж не зависит от источника данных.
  assert.equal(normalizeDraftRule({}).match_count, 0);
  assert.equal(normalizeDraftRule({ match_count: "12" }).match_count, 12);
  assert.equal(normalizeDraftRule({ match_count: -3 }).match_count, 0);
  assert.equal(normalizeDraftRule({ match_count: "abc" }).match_count, 0);
  assert.equal(normalizeDraftRule({ match_count: null }).match_count, 0);
  assert.equal(normalizeDraftRule({}).last_match_at, null);

  // Пустой/некорректный вход не бросает; вход не мутируется.
  const src = { rule_type: "set_key", match_key: "k", enabled: false };
  const snapshot = JSON.stringify(src);
  normalizeDraftRule(src);
  assert.equal(JSON.stringify(src), snapshot);
  assert.deepEqual(normalizeDraftRule(null), normalizeDraftRule({}));
  assert.deepEqual(normalizeDraftRule(undefined), normalizeDraftRule({}));
});

// ==========================================================================
// mergeDraftEdit — диагностика переживает правку ровно как на сервере
// ==========================================================================
test("mergeDraftEdit preserves counters only for an unchanged identity", () => {
  const prev = normalizeDraftRule({
    rule_type: "set_path", match_key: "a.b", match_value: null, direction: "response",
    new_value: "old", match_count: 5, last_match_at: "2026-01-01T00:00:00Z",
  });

  // Правка new_value / enabled / value_type ключ не меняет → счётчик остаётся.
  for (const patch of [{ new_value: "new" }, { enabled: false }, { value_type: "json" }]) {
    const next = mergeDraftEdit(prev, { ...prev, ...patch });
    assert.equal(next.match_count, 5, `счётчик обязан пережить правку ${JSON.stringify(patch)}`);
    assert.equal(next.last_match_at, "2026-01-01T00:00:00Z");
  }

  // Смена любой части ключа идентичности → сервер начинает с нуля.
  for (const patch of [
    { rule_type: "set_body" }, { match_key: "a.c" },
    { match_value: "x" }, { direction: "request" },
  ]) {
    const next = mergeDraftEdit(prev, { ...prev, ...patch });
    assert.equal(next.match_count, 0, `счётчик обязан обнулиться при ${JSON.stringify(patch)}`);
    assert.equal(next.last_match_at, null);
  }

  // payload из формы (без диагностики) не затирает счётчик при том же ключе.
  const formPayload = { rule_type: "set_path", match_key: "a.b", new_value: "new", direction: "response" };
  assert.equal(mergeDraftEdit(prev, formPayload).match_count, 5);

  // Новое правило (prev = null) → просто нормализация.
  assert.deepEqual(mergeDraftEdit(null, formPayload), normalizeDraftRule(formPayload));
  // prev без счётчика не порождает NaN.
  assert.equal(mergeDraftEdit(normalizeDraftRule(formPayload), formPayload).match_count, 0);
});

// ==========================================================================
// isDraftOverridden / draftOverriddenRules — конфликт set_body → set_path
// ==========================================================================
test("isDraftOverridden detects set_body over set_path within one scenario", () => {
  const path = { rule_type: "set_path", match_key: "a", direction: "response", enabled: true };
  const body = { rule_type: "set_body", direction: "response", enabled: true };

  assert.equal(isDraftOverridden(path, [path, body]), true);
  // Выключенный set_body не перекрывает; выключенный set_path не считается.
  assert.equal(isDraftOverridden(path, [path, { ...body, enabled: false }]), false);
  assert.equal(isDraftOverridden({ ...path, enabled: false }, [body]), false);
  // Другое направление не перекрывает, "both" перекрывает всё.
  assert.equal(isDraftOverridden(path, [{ ...body, direction: "request" }]), false);
  assert.equal(isDraftOverridden(path, [{ ...body, direction: "both" }]), true);
  assert.equal(isDraftOverridden({ ...path, direction: "both" }, [body]), true);
  // set_key/replace не перекрываются set_body; сам set_body — не перекрыт.
  assert.equal(isDraftOverridden({ ...path, rule_type: "set_key" }, [body]), false);
  assert.equal(isDraftOverridden(body, [body, path]), false);
  // socket НЕ сравнивается: все правила черновика — одного сценария.
  assert.equal(isDraftOverridden({ ...path, socket: "ws/a" }, [{ ...body, socket: "ws/b" }]), true);
  // Некорректные входы не бросают.
  assert.equal(isDraftOverridden(null, [body]), false);
  assert.equal(isDraftOverridden(path, null), false);
  assert.equal(isDraftOverridden(path, [null, undefined]), false);

  const rules = [path, body, { ...path, match_key: "b" }, { ...path, enabled: false }];
  assert.deepEqual(draftOverriddenRules(rules), [path, { ...path, match_key: "b" }]);
  assert.deepEqual(draftOverriddenRules([path]), []);
  assert.deepEqual(draftOverriddenRules(null), []);
});

// ==========================================================================
// hasTrafficForSocket — признак «правило активно, но не сработало»
// ==========================================================================
test("hasTrafficForSocket ignores connect/disconnect events", () => {
  const logs = [
    { socket: "ws/a", event: "connect" },
    { socket: "ws/a", event: "disconnect" },
    { socket: "ws/b", event: "ws_frame" },
  ];
  assert.equal(hasTrafficForSocket(logs, "ws/a"), false);
  assert.equal(hasTrafficForSocket(logs, "ws/b"), true);
  assert.equal(hasTrafficForSocket([...logs, { socket: "ws/a", event: "http" }], "ws/a"), true);
  // Пустая цель и некорректный лог → false (бейдж «активно», не «нет совпадений»).
  assert.equal(hasTrafficForSocket(logs, ""), false);
  assert.equal(hasTrafficForSocket(logs, null), false);
  assert.equal(hasTrafficForSocket(null, "ws/a"), false);
  assert.equal(hasTrafficForSocket([null, undefined], "ws/a"), false);
});

// ==========================================================================
// ruleBadgeState — паритет с прежним ruleRow вкладки «Правила»
// ==========================================================================
test("ruleBadgeState priority: disabled > overridden > matches > noMatches > active", () => {
  const matched = { enabled: true, match_count: 3, last_match_at: "2026-01-01T00:00:00Z" };
  assert.deepEqual(ruleBadgeState(matched), { kind: "matches", count: 3, last: "2026-01-01T00:00:00Z" });
  // last_match_at может отсутствовать — бейдж всё равно «matches».
  assert.deepEqual(ruleBadgeState({ match_count: 1 }), { kind: "matches", count: 1, last: null });

  // Приоритеты: выключенное и перекрытое правила счётчик НЕ показывают.
  assert.deepEqual(ruleBadgeState({ ...matched, enabled: false }, { overridden: true, hasTraffic: true }), { kind: "disabled" });
  assert.deepEqual(ruleBadgeState(matched, { overridden: true, hasTraffic: true }), { kind: "overridden" });

  // Совпадений нет: трафик был → «нет совпадений», не было → «активно».
  assert.deepEqual(ruleBadgeState({ match_count: 0 }, { hasTraffic: true }), { kind: "noMatches" });
  assert.deepEqual(ruleBadgeState({ match_count: 0 }, { hasTraffic: false }), { kind: "active" });
  assert.deepEqual(ruleBadgeState({}, {}), { kind: "active" });
  // Отрицательный/нечисловой счётчик не считается совпадениями.
  assert.deepEqual(ruleBadgeState({ match_count: -1 }, { hasTraffic: true }), { kind: "noMatches" });
  assert.deepEqual(ruleBadgeState(null), { kind: "active" });
  assert.deepEqual(ruleBadgeState(undefined, undefined), { kind: "active" });
});

// ==========================================================================
// templateMessageOptions — опции селекта «+ из шаблона»
// ==========================================================================
test("templateMessageOptions lists target templates first, then unassigned", () => {
  const messages = [
    { id: 1, name: "no-target", socket: null },
    { id: 2, name: "other", socket: "ws/b" },
    { id: 3, name: "mine", socket: "ws/a" },
    { id: 4, name: "mine-2", socket: "ws/a" },
  ];
  assert.deepEqual(templateMessageOptions(messages, "ws/a"), [
    { id: 3, name: "mine", noTarget: false },
    { id: 4, name: "mine-2", noTarget: false },
    { id: 1, name: "no-target", noTarget: true },
  ]);
  // Порядок входа сохраняется внутри каждой группы.
  assert.deepEqual(templateMessageOptions(messages, "ws/b"), [
    { id: 2, name: "other", noTarget: false },
    { id: 1, name: "no-target", noTarget: true },
  ]);
  // Цель не выбрана → только шаблоны без цели (сценарий ещё не привязан).
  assert.deepEqual(templateMessageOptions(messages, ""), [{ id: 1, name: "no-target", noTarget: true }]);
  // Пустая строка socket в шаблоне тоже считается «без цели».
  assert.deepEqual(templateMessageOptions([{ id: 5, name: "empty", socket: "" }], "ws/a"),
    [{ id: 5, name: "empty", noTarget: true }]);
  // Некорректные входы не бросают и не мутируют список.
  assert.deepEqual(templateMessageOptions(null, "ws/a"), []);
  assert.deepEqual(templateMessageOptions([null, undefined], "ws/a"), []);
  const snapshot = JSON.stringify(messages);
  templateMessageOptions(messages, "ws/a");
  assert.equal(JSON.stringify(messages), snapshot);
});

// ==========================================================================
// ruleFormDraft — коммит незакоммиченной формы правила при сохранении сценария
// ==========================================================================
// РЕГРЕССИЯ (2.0.1): «💾 Сохранить» сериализовал только editor.rules, а форма
// добавления/правки коммитила payload лишь по своему submit — заполненная форма
// молча терялась, тост «сохранено» появлялся без правила. Теперь persistScenario
// прогоняет открытую форму через ruleFormDraft ДО сериализации: валидная форма
// коммитится, невалидная блокирует сохранение, нетронутая игнорируется.
test("ruleFormDraft commits a valid filled form (add and edit parity with submit)", () => {
  // set_body: валидный JSON → payload формата ruleForm (value_type json, trim).
  const body = ruleFormDraft(
    { rule_type: "set_body", direction: "response", body_value: '  {"status":"online"}  ' },
    { socket: "ws/a" },
  );
  assert.equal(body.status, "ok");
  assert.deepEqual(body.payload, {
    socket: "ws/a", rule_type: "set_body", match_key: null, match_value: null,
    new_value: '{"status":"online"}', value_type: "json", direction: "response", enabled: true,
  });

  // set_key / set_path → match_key; replace_value → match_value (паритет submit).
  for (const [rt, keyField] of [["set_key", "match_key"], ["set_path", "match_key"], ["replace_value", "match_value"]]) {
    const res = ruleFormDraft({ rule_type: rt, match: " status ", new_value: "online", value_type: "number", direction: "request" });
    assert.equal(res.status, "ok");
    assert.equal(res.payload.rule_type, rt);
    assert.equal(res.payload[keyField], "status");
    assert.equal(res.payload[keyField === "match_key" ? "match_value" : "match_key"], null);
    assert.equal(res.payload.new_value, "online");
    assert.equal(res.payload.value_type, "number");
    assert.equal(res.payload.direction, "request");
    assert.equal(res.payload.enabled, true);
  }

  // Форма правки выключенного правила не включает его (keepEnabled паритет).
  const edit = ruleFormDraft({ rule_type: "set_key", match: "status", new_value: "off" }, { enabled: false });
  assert.equal(edit.status, "ok");
  assert.equal(edit.payload.enabled, false);

  // Дефолты: direction → response, value_type → string, socket → "".
  const def = ruleFormDraft({ rule_type: "set_key", match: "k", new_value: "v" });
  assert.equal(def.payload.direction, "response");
  assert.equal(def.payload.value_type, "string");
  assert.equal(def.payload.socket, "");

  // new_value НЕ тримится (паритет submit), пробел — допустимое значение.
  const ws = ruleFormDraft({ rule_type: "set_key", match: "k", new_value: " " });
  assert.equal(ws.status, "ok");
  assert.equal(ws.payload.new_value, " ");

  // Вход не мутируется.
  const fields = { rule_type: "set_key", match: "k", new_value: "v" };
  const snap = JSON.stringify(fields);
  ruleFormDraft(fields);
  assert.equal(JSON.stringify(fields), snap);
});

test("ruleFormDraft blocks a filled-but-invalid form instead of losing it", () => {
  // Битый JSON тела → invalid badJson с текстом ошибки (сохранение блокируется).
  const bad = ruleFormDraft({ rule_type: "set_body", body_value: "{oops" });
  assert.equal(bad.status, "invalid");
  assert.equal(bad.error, "badJson");
  assert.equal(typeof bad.err, "string");
  assert.ok(bad.err.length > 0);
  assert.equal(bad.payload, undefined);

  // Пустое обязательное тело при заполненном (скрытом) match — тоже invalid:
  // введённые пользователем данные не должны молча исчезать.
  assert.deepEqual(
    ruleFormDraft({ rule_type: "set_body", match: "stale", body_value: "   " }),
    { status: "invalid", error: "fillFields" },
  );
  // set_key/set_path/replace_value без match или без new_value → fillFields.
  assert.deepEqual(ruleFormDraft({ rule_type: "set_key", match: "", new_value: "v" }), { status: "invalid", error: "fillFields" });
  assert.deepEqual(ruleFormDraft({ rule_type: "set_path", match: "a.b", new_value: "" }), { status: "invalid", error: "fillFields" });
  assert.deepEqual(ruleFormDraft({ rule_type: "replace_value", match: "  ", new_value: "v" }), { status: "invalid", error: "fillFields" });
});

test("ruleFormDraft ignores an untouched empty add form", () => {
  // Все поля ввода пусты (дефолтное состояние формы добавления) → empty.
  assert.deepEqual(
    ruleFormDraft({ rule_type: "set_body", direction: "response", value_type: "string", match: "", new_value: "", body_value: "" }),
    { status: "empty" },
  );
  // whitespace-only поля считаются нетронутыми.
  assert.deepEqual(ruleFormDraft({ match: "  ", new_value: "", body_value: "\n" }), { status: "empty" });
  // Одни селекты (тип/направление/тип значения) правило не задают.
  assert.deepEqual(ruleFormDraft({ rule_type: "set_key", direction: "request", value_type: "json" }), { status: "empty" });
  // Пустой/отсутствующий вход не бросает.
  assert.deepEqual(ruleFormDraft({}), { status: "empty" });
  assert.deepEqual(ruleFormDraft(null), { status: "empty" });
  assert.deepEqual(ruleFormDraft(undefined), { status: "empty" });
});

// --------------------------------------------------------------------------
// Wiring-регрессия: persistScenario ОБЯЗАН коммитить открытую форму правила до
// сериализации editor.rules (сам баг 2.0.1 — отсутствие этого шага). Сценарный
// модуль DOM-зависим и в Node не импортируется, поэтому фиксируем вызов в
// исходнике — паттерн source-проверки «ноль импортов» выше.
// --------------------------------------------------------------------------
test("persistScenario commits the open rule form BEFORE serializing the draft", () => {
  const scen = readFileSync(fileURLToPath(new URL("./scenarios.js", import.meta.url)), "utf8");
  const start = scen.indexOf("async function persistScenario()");
  assert.notEqual(start, -1, "persistScenario обязан существовать");
  const end = scen.indexOf("\nfunction ", start + 1);
  const body = scen.slice(start, end === -1 ? scen.length : end);
  const commitAt = body.indexOf("commitOpenRuleForm()");
  const serializeAt = body.indexOf("rules: editor.rules.map");
  assert.notEqual(commitAt, -1, "persistScenario обязан коммитить незакоммиченную форму правила");
  assert.notEqual(serializeAt, -1, "сериализация editor.rules не найдена");
  assert.ok(commitAt < serializeAt, "коммит формы обязан быть ДО сериализации payload");
});