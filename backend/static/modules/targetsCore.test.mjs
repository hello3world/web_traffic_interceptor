/* Standalone-тесты модуля targetsCore.js — запуск: node --test (make test-js).
 *
 * Нормативный набор — ND-п.13…п.22 (арх. §13.2). Имена тестов и утверждения
 * соответствуют документу дословно. Зависимостей нет (И-7, NFR-6): и
 * `targetsCore.js`, и `targetSorting.js` загружаются в Node БЕЗ полифилов DOM —
 * это и есть доказательство корректности декомпозиции (арх. §8.1, AC-7).
 *
 * ⚠ Ключи i18n, которые требует ND-п.20 (`targets.section.invalid`,
 * `targets.section.duplicate`, `targets.section.notFound`, `common.error`),
 * ОТСУТСТВУЮТ в словаре `modules/i18n.js` (состав заперт PY-п.28): там живут
 * `targets.section.errEmptyName` / `errTooLong` /
 * `errDuplicate` и `common.loadError` / `loadFailed` / `retry` / `cancel` /
 * `confirm`. Расхождение ЗАКРЫТО решением оркестратора Р-29 (`03 §18.5` п.1,
 * норма — `03 §13.2` п.20): `409 → errDuplicate`, `422 → errEmptyName`,
 * все прочие статусы → `null` (вызывающий код показывает `err.message` через
 * существующий `api()`). Тест ниже фиксирует именно это поведение; для Р-29
 * новых ключей не потребовалось.
 *
 * ⚠ Позже (TASK-017, Р-46) словарь ВСЁ ЖЕ вырос на два ключа K8/K9 —
 * `targets.section.moveErrGone` / `moveErrNoSection`: отказ ПЕРЕМЕЩЕНИЯ цели
 * не покрывался ни одним из 75, а `02 §6.4` предлагал `toast(e.message)`, что
 * показало бы сырой серверный `detail` (api() бросает `new Error(detail)`) и
 * нарушило бы AC-4/NFR-3. Нормативное число — 74 × 2 (PY-п.28): консолидация
 * подмены (миграция 003, R-Q3) убрала три ключа блокировки 409.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  SECTION_NAME_MAX,
  allSettledLimited,
  bucketMassResults,
  formatNames,
  pruneSelection,
  validateSectionName,
  sectionErrorKey,
  moveErrorKey,
  validateTargetName,
  targetRenameErrorKey,
  remapTargetRefs,
  normSectionId,
  movedOrder,
  orderSectionsTree,
  moveSectionInTree,
  sectionParentCandidates,
  groupTargetsBySection,
  diffDraft,
  countScenariosOf,
  sectionCollapseKey,
  toggleCollapsed,
} from "./targetsCore.js";

// --------------------------------------------------------------------------
// Доказательство DOM-free (AC-7, NFR-6): модуль импортирован выше, и ни один
// из «грязных» глобалов в Node не определён — значит, на уровне модуля к ним
// обращений нет (иначе import бросил бы ReferenceError).
// --------------------------------------------------------------------------
assert.equal(globalThis.document, undefined, "document must not exist in Node");
assert.equal(globalThis.window, undefined, "window must not exist in Node");
assert.equal(globalThis.localStorage, undefined, "localStorage must not exist in Node");

/** Исходник модуля — для проверок «t инжектируется, а не импортируется». */
const SOURCE = readFileSync(fileURLToPath(new URL("./targetsCore.js", import.meta.url)), "utf8");

/**
 * Исходник словаря — как ТЕКСТ, без импорта: importing i18n.js не нужен, а
 * проверка «ключ действительно существует в ru и en» ловит опечатку в имени
 * ключа, из-за которой t() вернул бы сам ключ (NFR-5). DOM-free не нарушается:
 * readFileSync не исполняет модуль.
 */
const I18N_SOURCE = readFileSync(fileURLToPath(new URL("./i18n.js", import.meta.url)), "utf8");

/** Один макротик Node: позволяет «протолкнуть» ожидающие промисы. */
const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** Ошибка, которую бросает `api.js`: `Error(detail)` плюс числовой `status`. */
function apiError(status, message) {
  return Object.assign(new Error(message ?? "request failed"), { status });
}

/**
 * Минимальный переводчик: подставляет `{placeholder}` и протоколирует вызовы.
 * Тексты — ДОСЛОВНО из `modules/i18n.js` (RU), чтобы проверка сборки `{names}`
 * была проверкой реального результата, а не только порядка вызовов.
 */
function makeTranslator(dict) {
  const calls = [];
  const t = (key, params) => {
    calls.push({ key, params });
    if (!(key in dict)) throw new Error(`unknown i18n key: ${key}`);
    let text = dict[key];
    for (const [name, value] of Object.entries(params ?? {})) {
      text = text.split(`{${name}}`).join(String(value));
    }
    return text;
  };
  return { t, calls };
}

// Тексты RU из `01 §11.2` / `modules/i18n.js`.
const RU_NAMES_DICT = {
  "targets.mass.nameQuoted": "«{name}»",
  "targets.mass.namesTwo": "{a}, {b}",
  "targets.mass.namesMore": "{two} {more}",
  "targets.mass.moreNames": "+{k}",
  "targets.mass.noSelection": "Не выбрано ни одной цели",
};

// Словарь-маркер: пунктуация заменена уникальными глифами, которых НЕТ в коде
// targetsCore.js. Если результат собран ровно из них — доказано, что ни кавычки,
// ни запятая, ни пробел, ни «+» в коде не хардкодятся (BR-21, AC-5, PD-34).
const MARKER_DICT = {
  "targets.mass.nameQuoted": "[[{name}]]",
  "targets.mass.namesTwo": "{a}|{b}",
  "targets.mass.namesMore": "{two}#{more}",
  "targets.mass.moreNames": "@{k}",
  "targets.mass.noSelection": "NONE",
};

// ==========================================================================
// ND-п.13 — groupTargetsBySection
// ==========================================================================
test("groupTargetsBySection", () => {
  // order_index намеренно НЕ совпадает с порядком объявления и с id.
  const sections = [
    { id: 1, name: "Beta", order_index: 1 },
    { id: 2, name: "Alpha", order_index: 0 },
    { id: 3, name: "Gamma", order_index: 2 },
  ];
  const targets = [
    { socket: "aaa", section_id: null },
    { socket: "bbb", section_id: 1 },
    { socket: "ccc", section_id: 2 },
    { socket: "ddd", section_id: 999 }, // рассинхрон: такой секции нет в списке
    { socket: "eee", section_id: 1 },
  ];
  const sectionsSnapshot = JSON.stringify(sections);
  const targetsSnapshot = JSON.stringify(targets);

  const groups = groupTargetsBySection(targets, sections, null, "ru");

  // (а) Порядок групп = order_index (Alpha 0 → Beta 1 → Gamma 2).
  assert.deepEqual(
    groups.map((g) => g.id),
    [2, 1, 3, null],
  );
  assert.deepEqual(
    groups.map((g) => g.name),
    ["Alpha", "Beta", "Gamma", null],
  );

  // (б) «Без секции» — ВСЕГДА последняя группа и присутствует всегда, даже
  //     когда items пуст (здесь пуста «Gamma», а не «Без секции» — проверяем
  //     оба факта).
  assert.equal(groups[groups.length - 1].id, null);
  assert.deepEqual(groups[2].items, []);

  // (в) Цель с section_id, которого нет в списке секций, попадает в «Без секции».
  assert.deepEqual(
    groups[3].items.map((x) => x.socket),
    ["aaa", "ddd"],
  );

  // (г) Внутри группы при key = null — ИСХОДНЫЙ порядок (серверный ORDER BY socket).
  assert.deepEqual(
    groups[1].items.map((x) => x.socket),
    ["bbb", "eee"],
  );
  assert.deepEqual(
    groups[0].items.map((x) => x.socket),
    ["ccc"],
  );

  // (д) Сортировка применяется СТРОГО внутри группы (И-11): порядок групп
  //     от неё не зависит.
  const sorted = groupTargetsBySection(targets, sections, { key: "socket", dir: "desc" }, "ru");
  assert.deepEqual(
    sorted.map((g) => g.id),
    [2, 1, 3, null],
  );
  assert.deepEqual(
    sorted[1].items.map((x) => x.socket),
    ["eee", "bbb"],
  );
  assert.deepEqual(
    sorted[3].items.map((x) => x.socket),
    ["ddd", "aaa"],
  );

  // (е) sections.length === 0 → ОДИН элемент { id: null, name: null, items }
  //     (сигнал рендеру не рисовать заголовки групп — BR-20, AC-3).
  const flat = groupTargetsBySection(targets, [], null, "ru");
  assert.equal(flat.length, 1);
  assert.equal(flat[0].id, null);
  assert.equal(flat[0].name, null);
  assert.deepEqual(flat[0].items, targets);

  // (ж) Входы не мутируются.
  assert.equal(JSON.stringify(sections), sectionsSnapshot);
  assert.equal(JSON.stringify(targets), targetsSnapshot);
});

// ==========================================================================
// ND-п.14 — allSettledLimited never rejects
// ==========================================================================
test("allSettledLimited never rejects", async () => {
  const blocked = apiError(409, "target has scenarios");
  const networkFail = new TypeError("Failed to fetch");
  const tasks = [
    () => Promise.resolve("ok-0"),
    () => Promise.reject(blocked),
    () => Promise.resolve("ok-2"),
    () => Promise.reject(networkFail),
  ];

  // Возвращённый промис — fulfilled, несмотря на два отклонения.
  const pending = allSettledLimited(tasks, 8);
  await assert.doesNotReject(pending);
  const results = await pending;

  // Длина и порядок результата = входным.
  assert.equal(results.length, tasks.length);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected", "fulfilled", "rejected"],
  );
  // status/value/reason корректны (reason — ИСХОДНЫЙ объект ошибки, со status).
  assert.equal(results[0].value, "ok-0");
  assert.equal(results[1].reason, blocked);
  assert.equal(results[1].reason.status, 409);
  assert.equal(results[2].value, "ok-2");
  assert.equal(results[3].reason, networkFail);

  // Отказ ОДНОЙ задачи не прерывает остальные (NFR-2, AC-59): все 4 фабрики
  // были вызваны, в том числе те, что шли после отказавшей.
  const invoked = [];
  await allSettledLimited(
    [0, 1, 2, 3].map((i) => () => {
      invoked.push(i);
      return i === 1 ? Promise.reject(apiError(500, "boom")) : Promise.resolve(i);
    }),
    8,
  );
  assert.deepEqual(invoked, [0, 1, 2, 3]);
});

// ==========================================================================
// ND-п.15 — allSettledLimited respects limit
// ==========================================================================
test("allSettledLimited respects limit", async () => {
  let active = 0;
  let peak = 0;
  const failures = new Set([7, 23, 41]);

  const tasks = [];
  for (let i = 0; i < 50; i += 1) {
    tasks.push(async () => {
      active += 1; // инкремент при входе
      peak = Math.max(peak, active);
      try {
        await tick(); // имитация сетевого запроса
        if (failures.has(i)) throw apiError(409, "blocked");
        return i;
      } finally {
        active -= 1; // декремент в finally — без него счётчик «залипает»
      }
    });
  }

  const results = await allSettledLimited(tasks, 8);

  // Счётчик одновременно активных НИКОГДА не превышает 8 (§4.8 арг. 4, §8.7 п.4).
  assert.ok(peak <= 8, `peak concurrency ${peak} exceeds limit 8`);
  // Лимит действительно задействован, а не занижен «на всякий случай».
  assert.equal(peak, 8);
  assert.equal(active, 0, "counter must be fully released");

  // Итог — 50 результатов, порядок = входной, отказы не потеряны.
  assert.equal(results.length, 50);
  assert.deepEqual(
    results.map((r, i) => (r.status === "fulfilled" ? r.value : `x${i}`)),
    Array.from({ length: 50 }, (_, i) => (failures.has(i) ? `x${i}` : i)),
  );
  for (const i of failures) {
    assert.equal(results[i].status, "rejected");
    assert.equal(results[i].reason.status, 409);
  }
});

// ==========================================================================
// ND-п.16 — allSettledLimited is lazy and handles empty
// ==========================================================================
test("allSettledLimited is lazy and handles empty", async () => {
  // (а) Пустой tasks → немедленно [] (§8.7 п.5).
  assert.deepEqual(await allSettledLimited([], 8), []);

  // (б) Ленивость: фабрики вызываются ПО МЕРЕ освобождения слотов.
  const started = [];
  const gates = [];
  const tasks = [];
  for (let i = 0; i < 12; i += 1) {
    tasks.push(
      () =>
        new Promise((resolve) => {
          started.push(i);
          gates.push(() => resolve(`v${i}`));
        }),
    );
  }

  const pending = allSettledLimited(tasks, 8);
  // Синхронно стартовали РОВНО 8 фабрик (= limit), а не все 12.
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6, 7]);

  // Освобождаем слоты по одному: каждый раз стартует ровно одна новая фабрика,
  // и порядок вызовов совпадает с порядком входа.
  for (const expected of [8, 9, 10, 11]) {
    gates[expected - 8]();
    await tick();
    assert.deepEqual(started, [...Array(expected + 1).keys()]);
  }
  for (let i = 4; i < 12; i += 1) {
    gates[i]();
    await tick();
  }

  const results = await pending;
  assert.equal(results.length, 12);
  assert.deepEqual(started, [...Array(12).keys()]);
  assert.deepEqual(
    results.map((r) => r.value),
    Array.from({ length: 12 }, (_, i) => `v${i}`),
  );

  // (в) limit больше длины → работает как allSettled (все стартуют сразу).
  const wide = [];
  const wideResults = await allSettledLimited(
    [
      () => {
        wide.push("a");
        return Promise.resolve(1);
      },
      () => {
        wide.push("b");
        return Promise.resolve(2);
      },
      () => {
        wide.push("c");
        return Promise.reject(apiError(404, "gone"));
      },
    ],
    8,
  );
  assert.deepEqual(wide, ["a", "b", "c"]);
  assert.deepEqual(
    wideResults.map((r) => r.status),
    ["fulfilled", "fulfilled", "rejected"],
  );
  assert.deepEqual(
    wideResults.map((r) => (r.status === "fulfilled" ? r.value : r.reason.status)),
    [1, 2, 404],
  );

  // (г) limit = 8 — значение по умолчанию (нормативно, §8.7 п.4).
  assert.equal(allSettledLimited.length, 1, "only `tasks` is mandatory");
  const dflt = [];
  await allSettledLimited(
    Array.from({ length: 20 }, (_, i) => async () => {
      dflt.push(i);
      await tick();
      return i;
    }),
  );
  assert.equal(dflt.length, 20);
});

// ==========================================================================
// ND-п.17 — bucketMassResults classifies by status
// ==========================================================================
test("bucketMassResults classifies by status", () => {
  // Порядок socket'ов намеренно «неудобный» — чтобы доказать, что порядок
  // внутри bucket'ов входной, а не лексикографический.
  const sockets = ["zeta", "alpha", "mid", "beta", "omega", "gamma", "delta", "kappa"];
  const results = [
    { status: "fulfilled", value: { ok: true } }, // zeta   → deleted
    { status: "rejected", reason: apiError(409, "target has scenarios") }, // alpha → blocked
    { status: "rejected", reason: apiError(404, "socket not found") }, // mid    → failed
    { status: "rejected", reason: apiError(500, "internal server error") }, // beta → failed
    { status: "rejected", reason: new Error("no status at all") }, // omega  → failed (undefined)
    { status: "rejected", reason: new TypeError("Failed to fetch") }, // gamma → failed (сеть)
    { status: "fulfilled", value: null }, // delta  → deleted
    { status: "rejected", reason: apiError(409, "404 in body, 409 in status") }, // kappa → blocked
  ];

  const buckets = bucketMassResults(sockets, results);

  assert.deepEqual(buckets.deleted, ["zeta", "delta"]);
  assert.deepEqual(buckets.blocked, ["alpha", "kappa"]);
  assert.deepEqual(buckets.failed, ["mid", "beta", "omega", "gamma"]);

  // Сумма длин трёх bucket'ов = числу входов.
  assert.equal(
    buckets.deleted.length + buckets.blocked.length + buckets.failed.length,
    sockets.length,
  );
  // Ни один socket не потерян и не задвоен.
  assert.deepEqual(
    [...buckets.deleted, ...buckets.blocked, ...buckets.failed].sort(),
    [...sockets].sort(),
  );

  // Классификация ТОЛЬКО по err.status: текст «404» в message при status 409
  // НЕ влияет на bucket (парсинг err.message запрещён — PD-05, §8.7).
  const onlyStatus = bucketMassResults(
    ["p", "q", "r"],
    [
      { status: "rejected", reason: apiError(409, "404 not found") },
      { status: "rejected", reason: apiError(404, "409 conflict") },
      { status: "rejected", reason: Object.assign(new Error("409"), { status: undefined }) },
    ],
  );
  assert.deepEqual(onlyStatus.blocked, ["p"]);
  assert.deepEqual(onlyStatus.failed, ["q", "r"]);
  assert.deepEqual(onlyStatus.deleted, []);

  // Пустые входы → пустые bucket'ы (структура сохраняется).
  assert.deepEqual(bucketMassResults([], []), { deleted: [], blocked: [], failed: [] });
});

// ==========================================================================
// ND-п.18 — formatNames uses injected t and no concatenation
// ==========================================================================
test("formatNames uses injected t and no concatenation", () => {
  // --- 1. Реальные тексты RU: результат = ровно то, что увидит пользователь.
  const ru = makeTranslator(RU_NAMES_DICT);

  // N = 1 → вызван targets.mass.nameQuoted.
  assert.equal(formatNames(["solo"], ru.t, "ru"), "«solo»");
  // N = 2 → вызван targets.mass.namesTwo; имена упорядочены compareStrings.
  assert.equal(formatNames(["bbb", "aaa"], ru.t, "ru"), "«aaa», «bbb»");
  // N = 5 → вызван targets.mass.namesMore, маркер «+3» (N − 2).
  assert.equal(formatNames(["eee", "ccc", "aaa", "ddd", "bbb"], ru.t, "ru"), "«aaa», «bbb» +3");
  // N = 0 → защитная ветка: ключ «ни одной цели» (01 §11.2 условие 4).
  assert.equal(formatNames([], ru.t, "ru"), "Не выбрано ни одной цели");

  // --- 2. Порядок вызовов t() и вложенная подстановка (PD-34, Р-09).
  const n5 = ru.calls.findIndex(
    (c) => c.key === "targets.mass.moreNames" && c.params?.k === 3,
  );
  assert.ok(n5 > 0, "targets.mass.moreNames must be called with k = N − 2");
  assert.equal(ru.calls[n5].params.k, 3); // {k} = N − 2, а НЕ общее число

  const namesMore = ru.calls.find((c) => c.key === "targets.mass.namesMore");
  // {more} — ГОТОВАЯ СТРОКА, а не число: глиф «+» приходит только из словаря.
  assert.equal(typeof namesMore.params.more, "string");
  assert.equal(namesMore.params.more, "+3");
  // {two} — значение строки для N = 2 из первых двух имён.
  assert.equal(namesMore.params.two, "«aaa», «bbb»");
  // namesMore и moreNames — ДВА РАЗНЫХ ключа (Р-09), и каждый вызван ровно раз.
  const countKey = (key) => ru.calls.filter((c) => c.key === key).length;
  assert.equal(countKey("targets.mass.namesMore"), 1);
  assert.equal(countKey("targets.mass.moreNames"), 1);
  // Для N = 1 и N = 2 «хвостовой» ключ не вызывается вовсе.
  const single = makeTranslator(RU_NAMES_DICT);
  formatNames(["solo"], single.t, "ru");
  formatNames(["b", "a"], single.t, "ru");
  assert.equal(
    single.calls.filter(
      (c) => c.key === "targets.mass.moreNames" || c.key === "targets.mass.namesMore",
    ).length,
    0,
  );

  // --- 3. Имена упорядочены тем же compareStrings (numeric + tie-break).
  const numeric = makeTranslator(RU_NAMES_DICT);
  assert.equal(
    formatNames(["ws10", "ws2", "ws1"], numeric.t, "ru"),
    "«ws1», «ws2» +1",
    "numeric-порядок обязан совпадать с сортировкой колонки «Название»",
  );
  const cyr = makeTranslator(RU_NAMES_DICT);
  assert.equal(
    formatNames(["Яблоко", "абрикос", "Банан", "ёлка"], cyr.t, "ru"),
    "«абрикос», «Банан» +2",
  );

  // --- 4. Доказательство отсутствия конкатенации: словарь-маркер.
  // Если бы код склеивал строки сам, в результате появились бы «»», «,», «+»
  // или пробел; здесь все разделители — уникальные глифами из словаря.
  const marker = makeTranslator(MARKER_DICT);
  assert.equal(formatNames(["solo"], marker.t, "ru"), "[[solo]]");
  assert.equal(formatNames(["b", "a"], marker.t, "ru"), "[[a]]|[[b]]");
  assert.equal(formatNames(["c", "b", "a", "d"], marker.t, "ru"), "[[a]]|[[b]]#@2");
  assert.equal(formatNames([], marker.t, "ru"), "NONE");

  // --- 5. `t` — ПАРАМЕТР, а не импорт: модуль не импортирует i18n.js.
  const imports = SOURCE.split("\n").filter((line) => line.startsWith("import"));
  assert.equal(imports.length, 1, "targetsCore.js must have exactly one import");
  assert.match(imports[0], /from "\.\/targetSorting\.js";$/);
  assert.ok(
    !SOURCE.includes("i18n.js"),
    "targetsCore.js must not import i18n.js — t is injected (03 §8.1)",
  );

  // --- 6. В коде formatNames нет пунктуационных литералов (AC-5, BR-21).
  // Кавычки-ёлочки и типографские кавычки приходят только из словаря; глиф «+»
  // в теле отсутствует — {k} передаётся числом, «+» даёт targets.mass.moreNames.
  // ASCII-кавычка сюда не входит: это синтаксис строкового литерала JS,
  // а не пунктуация вывода.
  const body = SOURCE.slice(SOURCE.indexOf("export function formatNames"));
  const fnBody = body.slice(0, body.indexOf("\n}\n"));
  const codeOnly = fnBody.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  for (const glyph of ["«", "»", "“", "”", "„", "+"]) {
    assert.ok(!codeOnly.includes(glyph), `formatNames body must not contain ${glyph}`);
  }
  // Никакой конкатенации: оператор «+» в теле не встречается вовсе (см. выше),
  // значит склеивать строки физически нечем — только вложенные t(key, params).
  assert.ok(!codeOnly.includes("concat"), "formatNames must not use String#concat");
  assert.ok(!codeOnly.includes("join("), "formatNames must not use Array#join");

  // --- 7. Вход не мутируется.
  const input = ["c", "a", "b"];
  const before = [...input];
  formatNames(input, ru.t, "ru");
  assert.deepEqual(input, before);
});

// ==========================================================================
// ND-п.19 — validateSectionName
// ==========================================================================
test("validateSectionName", () => {
  // Нормативный лимит — 60 КОДОВЫХ ТОЧЕК (зеркалит crud.SECTION_NAME_MAX, К-5).
  assert.equal(SECTION_NAME_MAX, 60);

  // Пустое / только пробелы → ключ ошибки.
  for (const raw of ["", " ", "   ", "\t", "\n", " \t\n ", null, undefined]) {
    const r = validateSectionName(raw);
    assert.equal(r.name, "", `name must be empty for ${JSON.stringify(raw)}`);
    assert.ok(r.errorKey, `errorKey must be set for ${JSON.stringify(raw)}`);
    assert.equal(typeof r.errorKey, "string");
  }

  // Ровно 60 кодовых точек → ok (errorKey === null).
  const exact = "a".repeat(60);
  assert.deepEqual(validateSectionName(exact), { name: exact, errorKey: null });

  // 61 → ошибка.
  const tooLong = validateSectionName("a".repeat(61));
  assert.ok(tooLong.errorKey);
  assert.equal(tooLong.name, "a".repeat(61));

  // 60 emoji (по 2 UTF-16-единицы) → ok: подсчёт по [...s].length, НЕ s.length.
  const emoji = "🙂".repeat(60);
  assert.equal(emoji.length, 120, "UTF-16 units: 2 per emoji");
  assert.equal([...emoji].length, 60, "code points: 1 per emoji");
  assert.deepEqual(validateSectionName(emoji), { name: emoji, errorKey: null });

  // 61 emoji → ошибка (это и отличает [...s].length от s.length: по s.length
  // здесь было бы 122 и ошибка сработала бы «случайно», а 60 emoji провалились).
  assert.ok(validateSectionName("🙂".repeat(61)).errorKey);
  // Обратная проверка: имя из 30 emoji (60 UTF-16-единиц) валидно.
  assert.deepEqual(validateSectionName("🙂".repeat(30)).errorKey, null);

  // Управляющие символы C0/DEL (включая U+0000) → ошибка.
  for (const bad of ["\x00", "\x1f", "\x7f", "au\x00th", "a\x1fb", "a\x7fb", "a\tb", "a\nb"]) {
    const r = validateSectionName(bad);
    assert.ok(r.errorKey, `errorKey must be set for ${JSON.stringify(bad)}`);
  }

  // Возврат — TRIMMED имя (и при успехе, и при ошибке).
  assert.deepEqual(validateSectionName("  Auth  "), { name: "Auth", errorKey: null });
  assert.deepEqual(validateSectionName("\tProd\n"), { name: "Prod", errorKey: null });
  // Пробелы не входят в длину: 62 символа с двумя ведущими → 60 кодовых точек → ok.
  const padded = "  x".padEnd(62, "y");
  assert.equal(padded.length, 62);
  assert.equal(validateSectionName(padded).name.length, 60);
  assert.equal(validateSectionName(padded).errorKey, null);
  // А 63 символа → 61 после trim → ошибка.
  assert.ok(validateSectionName("  x".padEnd(63, "y")).errorKey);
  // trim может «вытащить» управляющий символ из середины — ошибка сохраняется.
  assert.equal(validateSectionName("  a\x00b  ").name, "a\x00b");
  assert.ok(validateSectionName("  a\x00b  ").errorKey);
  // Р-29: ключ для управляющих символов — ЛИТЕРАЛ `errEmptyName`, а не результат
  // `sectionErrorKey(422)`. Проверка на точное значение страхует от возврата
  // связности: если локальная предпроверка снова станет зависеть от
  // классификатора серверных ответов, правка одного молча сломает другое (К-5).
  assert.equal(validateSectionName("a\x1b").errorKey, "targets.section.errEmptyName");
  assert.equal(validateSectionName("a\x7f").errorKey, "targets.section.errEmptyName");

  // Кириллица и обычный регистр проходят.
  assert.deepEqual(validateSectionName("Авторизация"), { name: "Авторизация", errorKey: null });

  // Функция чистая: не требует DOM/сети/хранилища и детерминирована.
  const first = validateSectionName("  Same  ");
  const second = validateSectionName("  Same  ");
  assert.deepEqual(first, second);
  assert.deepEqual(first, { name: "Same", errorKey: null });
});

// ==========================================================================
// ND-п.20 — sectionErrorKey maps status to i18n key
// ==========================================================================
test("sectionErrorKey maps status to i18n key", () => {
  // Р-29: готовый ключ есть только у двух статусов.
  assert.equal(sectionErrorKey(409), "targets.section.errDuplicate");
  assert.equal(sectionErrorKey(422), "targets.section.errEmptyName");

  // Все прочие статусы → null: вызывающий код показывает err.message через
  // существующий api() и перерисовывает список (`02 §4.3` «сеть / 500»,
  // `02 §4.5` «404 → toast с сообщением API + перерисовка», PD-23).
  for (const status of [undefined, null, 0, 400, 401, 403, 404, 418, 500, 502, 503, NaN]) {
    assert.equal(sectionErrorKey(status), null, `status ${String(status)}`);
  }

  // Вход — ТОЛЬКО err.status: функция принимает один скалярный аргумент,
  // поэтому разобрать err.message физически не может (PD-05, §8.7).
  assert.equal(sectionErrorKey.length, 1);

  // Типичный вызывающий код: err.status из api.js; текст ошибки игнорируется.
  // Статус и message намеренно рассогласованы: 409 с текстом про «не найдено»
  // даёт errDuplicate, а 404 с текстом про конфликт — null (НЕ errDuplicate).
  const conflicting = apiError(409, "404 socket not found");
  assert.equal(sectionErrorKey(conflicting.status), "targets.section.errDuplicate");
  const missing = apiError(404, "409 conflict");
  assert.equal(sectionErrorKey(missing.status), null);

  // Возвращается КЛЮЧ словаря, а не текст (03 §8.1): перевод делает вызывающий
  // код. Ключи — только из утверждённого словаря (PY-п.28).
  for (const status of [422, 409]) {
    assert.match(sectionErrorKey(status), /^targets\.section\.(errEmptyName|errDuplicate)$/);
  }
});

// ==========================================================================
// Р-46 — moveErrorKey: классификация ОТКАЗА ПЕРЕМЕЩЕНИЯ цели (TASK-017 AC-4)
// ==========================================================================
test("moveErrorKey maps move failures to i18n keys", () => {
  // `PUT /api/settings/{socket}` различает ровно два отказа
  // (routers/settings.py): 404 `socket not found` — исчезла цель, и
  // 422 `section not found` — исчезла секция. Обоим нужен ГОТОВЫЙ ключ:
  // api() бросает `new Error(detail)`, то есть `e.message` — это и есть сырой
  // серверный detail, показывать который запрещают AC-4 и NFR-3.
  assert.equal(moveErrorKey(404), "targets.section.moveErrGone");
  assert.equal(moveErrorKey(422), "targets.section.moveErrNoSection");

  // Прочие статусы (сеть / 500 / 409, которого PUT не возвращает) → null:
  // вызывающий код показывает e.message и перерисовывает — фактическое
  // состояние сервера важнее догадки (UX §6.4, PD-23).
  for (const status of [undefined, null, 0, 400, 401, 403, 409, 418, 500, 502, NaN]) {
    assert.equal(moveErrorKey(status), null, `status ${String(status)}`);
  }

  // Вход — ТОЛЬКО статус: разобрать err.message физически невозможно (PD-05).
  assert.equal(moveErrorKey.length, 1);

  // ГЛАВНОЕ РАЗЛИЧИЕ (Р-46): один и тот же 422 на разных эндпоинтах значит
  // разное. Общий классификатор показал бы «введите название секции» в ответ
  // на перемещение цели — бессмыслица. Поэтому moveErrorKey отдельный.
  assert.equal(sectionErrorKey(422), "targets.section.errEmptyName");
  assert.notEqual(sectionErrorKey(422), moveErrorKey(422));
  // 404 у секций ключа не имеет вовсе, у перемещения — имеет.
  assert.equal(sectionErrorKey(404), null);
  assert.equal(moveErrorKey(404), "targets.section.moveErrGone");

  // Статус и message намеренно рассогласованы: классификация идёт по статусу.
  assert.equal(moveErrorKey(apiError(422, "404 socket not found").status),
    "targets.section.moveErrNoSection");

  // Ключи существуют в словаре в ОБОИХ языках: иначе t() вернул бы сам ключ
  // и пользователь увидел бы «targets.section.moveErrGone» (NFR-5).
  for (const key of ["targets.section.moveErrGone", "targets.section.moveErrNoSection"]) {
    const occurrences = I18N_SOURCE.split(`"${key}":`).length - 1;
    assert.equal(occurrences, 2, `${key} обязан быть и в ru, и в en`);
  }
});

// ==========================================================================
// Р-46 — normSectionId: guard no-op перемещения (UX §6.4, FR-D-6)
// ==========================================================================
test("normSectionId unifies empty and numeric representations", () => {
  // Все «пустые» представления — ОДНО состояние «без секции»: `<option
  // value="">` даёт "", а снятая привязка в БД — null.
  for (const empty of ["", null, undefined]) {
    assert.equal(normSectionId(empty), null, `empty ${String(empty)}`);
  }
  // Сервер отдаёт section_id числом, <select> — строкой. Без нормализации
  // guard no-op промахнулся бы и отправил лишний PUT (FR-D-6).
  assert.equal(normSectionId(3), "3");
  assert.equal(normSectionId(3), normSectionId("3"));
  assert.notEqual(normSectionId(3), normSectionId(4));
  // 0 — валидный идентификатор, а НЕ «пусто»: сравнение строгое.
  assert.equal(normSectionId(0), "0");
  assert.notEqual(normSectionId(0), null);
  assert.equal(normSectionId.length, 1);
});

// ==========================================================================
// ND-п.21 — pruneSelection
// ==========================================================================
test("pruneSelection", () => {
  const targets = [{ socket: "aaa" }, { socket: "bbb" }, { socket: "ccc" }];
  const targetsSnapshot = JSON.stringify(targets);
  const selection = new Set(["ccc", "dead-1", "aaa", "dead-2"]);
  const selectionSnapshot = [...selection];

  const pruned = pruneSelection(selection, targets);

  // Удаляет socket'ы, отсутствующие в свежем списке целей; возвращает Set.
  assert.ok(pruned instanceof Set);
  assert.deepEqual([...pruned].sort(), ["aaa", "ccc"]);

  // При полном опустошении — пустой Set (mass panel скрывается вызывающим кодом).
  const emptied = pruneSelection(new Set(["only-dead"]), targets);
  assert.ok(emptied instanceof Set);
  assert.equal(emptied.size, 0);
  assert.deepEqual(
    [...pruneSelection(new Set(["x", "y"]), [])],
    [],
  );

  // НЕ мутирует ни входной выбор, ни входной массив целей.
  assert.deepEqual([...selection], selectionSnapshot);
  assert.equal(selection.size, 4);
  assert.equal(JSON.stringify(targets), targetsSnapshot);
  // Результат — НОВЫЙ объект, а не тот же Set.
  assert.notEqual(pruned, selection);

  // Принимает и массив socket'ов (state.targetSelection может быть любым Iterable).
  assert.deepEqual([...pruneSelection(["aaa", "dead"], targets)], ["aaa"]);

  // Дубликаты не размножаются и порядок живых socket'ов сохраняется.
  assert.deepEqual([...pruneSelection(["bbb", "aaa", "bbb"], targets)], ["bbb", "aaa"]);

  // Пустой выбор → пустой Set (без падений).
  assert.equal(pruneSelection(new Set(), targets).size, 0);
  assert.equal(pruneSelection([], []).size, 0);
});

// ==========================================================================
// ND-п.22 — diffDraft and movedOrder
// ==========================================================================
test("diffDraft and movedOrder", () => {
  const baseline = { socket: "aaa", url_match: "/api", method: "GET", enabled: true };

  // НЕ находит неизменённые поля → нет ложного confirmDialog о потере правок.
  assert.deepEqual(diffDraft({ url_match: "/api", method: "GET" }, baseline), {});
  assert.deepEqual(diffDraft({ url_match: "/api" }, baseline), {});
  assert.deepEqual(diffDraft({ method: "GET" }, baseline), {});
  assert.deepEqual(diffDraft({}, baseline), {});

  // Находит изменённые url_match / method.
  assert.deepEqual(diffDraft({ url_match: "/v2", method: "GET" }, baseline), { url_match: "/v2" });
  assert.deepEqual(diffDraft({ url_match: "/api", method: "POST" }, baseline), { method: "POST" });
  assert.deepEqual(diffDraft({ url_match: "/v2", method: "POST" }, baseline), {
    url_match: "/v2",
    method: "POST",
  });

  // Поля вне белого списка черновика (socket/enabled) не сравниваются вовсе.
  assert.deepEqual(diffDraft({ socket: "zzz", enabled: false, url_match: "/api" }, baseline), {});

  // Отсутствие поля в baseline считается изменением (null → значение).
  assert.deepEqual(diffDraft({ method: "PUT" }, { url_match: "/api", method: null }), {
    method: "PUT",
  });

  // Входы не мутируются.
  const draft = { url_match: "/v2", method: "GET" };
  const draftSnapshot = JSON.stringify(draft);
  diffDraft(draft, baseline);
  assert.equal(JSON.stringify(draft), draftSnapshot);
  assert.equal(baseline.url_match, "/api");

  // --- movedOrder ---------------------------------------------------------
  // Нормативный пример: movedOrder([0,1,2], 2, -1) → [0,2,1].
  assert.deepEqual(movedOrder([0, 1, 2], 2, -1), [0, 2, 1]);
  assert.deepEqual(movedOrder([0, 1, 2], 0, 1), [1, 0, 2]);
  assert.deepEqual(movedOrder([0, 1, 2], 1, -1), [1, 0, 2]);
  assert.deepEqual(movedOrder([0, 1, 2], 1, 1), [0, 2, 1]);
  assert.deepEqual(movedOrder(["a", "b", "c", "d"], 3, -2), ["a", "d", "b", "c"]);

  // Границы: первый вверх / последний вниз → массив БЕЗ изменений.
  assert.deepEqual(movedOrder([0, 1, 2], 0, -1), [0, 1, 2]);
  assert.deepEqual(movedOrder([0, 1, 2], 2, 1), [0, 1, 2]);
  assert.deepEqual(movedOrder([0], 0, -1), [0]);
  assert.deepEqual(movedOrder([0], 0, 1), [0]);

  // Выход index за пределы и нулевое смещение → без изменений.
  assert.deepEqual(movedOrder([0, 1, 2], 5, -1), [0, 1, 2]);
  assert.deepEqual(movedOrder([0, 1, 2], -1, 1), [0, 1, 2]);
  assert.deepEqual(movedOrder([0, 1, 2], 1, 0), [0, 1, 2]);
  assert.deepEqual(movedOrder([], 0, 1), []);

  // Входной массив НЕ мутируется (иначе порядок секций «уехал» бы до ответа API).
  const order = [10, 11, 12];
  const moved = movedOrder(order, 0, 1);
  assert.deepEqual(order, [10, 11, 12]);
  assert.deepEqual(moved, [11, 10, 12]);
  assert.notEqual(moved, order);
});

// ==========================================================================
// R-Q3 / R-Q4 — countScenariosOf: колонка «Сценариев» и confirm удаления
// ==========================================================================
test("countScenariosOf counts scenarios of the given targets", () => {
  const scenarios = [
    { id: 1, socket: "ws/a", status: "active" },
    { id: 2, socket: "ws/a", status: "inactive" },
    { id: 3, socket: "ws/b", status: "inactive" },
    { id: 4, socket: "ws/other", status: "active" },
  ];

  // Статус НЕ фильтруется: каскад удаляет и активные, и неактивные (R-Q3).
  assert.equal(countScenariosOf(scenarios, ["ws/a"]), 2);
  assert.equal(countScenariosOf(scenarios, ["ws/b"]), 1);
  // Массовое удаление: сумма по всем выбранным целям, чужие не считаются.
  assert.equal(countScenariosOf(scenarios, ["ws/a", "ws/b"]), 3);
  assert.equal(countScenariosOf(scenarios, ["ws/absent"]), 0);

  // Пустой список целей → 0 даже при непустом списке сценариев.
  assert.equal(countScenariosOf(scenarios, []), 0);
  assert.equal(countScenariosOf(scenarios, null), 0);
  assert.equal(countScenariosOf(scenarios, undefined), 0);

  // Iterable (Set из state.targetSelection) принимается наравне с массивом.
  assert.equal(countScenariosOf(scenarios, new Set(["ws/a", "ws/b"])), 3);
  // Дубликаты целей не удваивают счёт.
  assert.equal(countScenariosOf(scenarios, ["ws/a", "ws/a"]), 2);

  // Неполные/некорректные входы не бросают (сбой не блокирует UI).
  assert.equal(countScenariosOf(null, ["ws/a"]), 0);
  assert.equal(countScenariosOf(undefined, ["ws/a"]), 0);
  assert.equal(countScenariosOf("not-an-array", ["ws/a"]), 0);
  assert.equal(countScenariosOf([null, undefined, {}, { socket: "ws/a" }], ["ws/a"]), 1);

  // Входы не мутируются.
  const sockets = ["ws/a", "ws/b"];
  const snapshot = JSON.stringify(scenarios);
  countScenariosOf(scenarios, sockets);
  assert.equal(JSON.stringify(scenarios), snapshot);
  assert.deepEqual(sockets, ["ws/a", "ws/b"]);
});

// ==========================================================================
// Переименование целей — validateTargetName (зеркало серверного trim+непустое)
// ==========================================================================
test("validateTargetName trims and rejects empty names", () => {
  // Успех: имя всегда TRIMMED, errorKey === null.
  assert.deepEqual(validateTargetName("  New Name  "), { name: "New Name", errorKey: null });
  // Имена со слэшами валидны: socket — PK, а не URL-сегмент (миграция 004).
  assert.deepEqual(validateTargetName("/api/v1/miners/dashboard_ws"),
    { name: "/api/v1/miners/dashboard_ws", errorKey: null });
  // Пустое и пробельное имя → ключ ошибки (сервер вернул бы 422).
  for (const bad of ["", "   ", "\t\n"])
    assert.deepEqual(validateTargetName(bad), { name: "", errorKey: "targets.rename.errEmptyName" });
  // null/undefined не бросают — тот же приём, что в validateSectionName.
  for (const bad of [null, undefined])
    assert.deepEqual(validateTargetName(bad), { name: "", errorKey: "targets.rename.errEmptyName" });
  // Лимита длины у socket НЕТ (в отличие от SECTION_NAME_MAX у секций).
  const long = "x".repeat(500);
  assert.deepEqual(validateTargetName(long), { name: long, errorKey: null });
});

// ==========================================================================
// Переименование целей — targetRenameErrorKey (классификация по статусу)
// ==========================================================================
test("targetRenameErrorKey maps rename failures to i18n keys", () => {
  // POST /api/settings/{socket}/rename различает три отказа (routers/settings.py):
  // 409 — имя занято, 422 — пустое имя, 404 — цель исчезла.
  assert.equal(targetRenameErrorKey(409), "targets.rename.errDuplicate");
  assert.equal(targetRenameErrorKey(422), "targets.rename.errEmptyName");
  assert.equal(targetRenameErrorKey(404), "targets.rename.errGone");

  // Прочие статусы (сеть / 500) → null: вызывающий код показывает e.message.
  for (const status of [undefined, null, 0, 400, 401, 403, 418, 500, 502, NaN]) {
    assert.equal(targetRenameErrorKey(status), null, `status ${String(status)}`);
  }

  // Вход — ТОЛЬКО статус; message намеренно рассогласован.
  assert.equal(targetRenameErrorKey.length, 1);
  assert.equal(targetRenameErrorKey(apiError(409, "500 boom").status), "targets.rename.errDuplicate");

  // Отдельный классификатор (принцип Р-46): 404 у переименования значит
  // «цель исчезла», а у секций ключа для 404 нет вовсе.
  assert.equal(sectionErrorKey(404), null);
  assert.notEqual(targetRenameErrorKey(404), moveErrorKey(404));

  // ВСЕ ключи фичи существуют в словаре в ОБОИХ языках (NFR-5): иначе t()
  // вернул бы сам ключ и пользователь увидел бы «targets.rename.…».
  const keys = [
    "targets.renameTitle",
    "targets.rename.saveTitle",
    "targets.rename.cancelTitle",
    "targets.rename.renamed",
    "targets.rename.errEmptyName",
    "targets.rename.errDuplicate",
    "targets.rename.errGone",
    "targets.rename.inputAria",
  ];
  for (const key of keys) {
    const occurrences = I18N_SOURCE.split(`"${key}":`).length - 1;
    assert.equal(occurrences, 2, `${key} обязан быть и в ru, и в en`);
  }
});

// ==========================================================================
// Переименование целей — remapTargetRefs: перенос локальных ссылок на новый PK
// ==========================================================================
test("remapTargetRefs moves all local references to the new socket", () => {
  const logs = [
    { id: 1, socket: "Old", url: "/ws" },
    { id: 2, socket: "Other", url: "/other" },
    { id: 3, socket: "Old", url: "/ws2" },
  ];
  const refs = {
    scenFilter: "Old",
    trafficFilter: "Old",
    selection: new Set(["Old", "Other"]),
    drafts: { Old: { url_match: "/draft" }, Other: { method: "GET" } },
    logs,
  };
  const snapshot = JSON.stringify({ ...refs, selection: [...refs.selection], logs });

  const out = remapTargetRefs(refs, "Old", "New");

  // Фильтры обеих вкладок перенесены.
  assert.equal(out.scenFilter, "New");
  assert.equal(out.trafficFilter, "New");
  // Мультивыбор: Old → New, чужие не тронуты, дублей нет.
  assert.deepEqual([...out.selection].sort(), ["New", "Other"]);
  // Черновики inline-правки переехали вместе с целью (И-9: не теряются).
  assert.deepEqual(out.drafts, { New: { url_match: "/draft" }, Other: { method: "GET" } });
  // Записи трафика: socket заменён, остальные поля сохранены.
  assert.deepEqual(out.logs.map((l) => l.socket), ["New", "Other", "New"]);
  assert.equal(out.logs[0].url, "/ws");
  assert.equal(out.logs[2].id, 3);

  // Входы НЕ мутируются (ND-п.21): новые Set/объект/массивы.
  assert.equal(JSON.stringify({ ...refs, selection: [...refs.selection], logs }), snapshot);
  assert.notEqual(out.selection, refs.selection);
  assert.notEqual(out.drafts, refs.drafts);
  assert.notEqual(out.logs, refs.logs);
  assert.notEqual(out.logs[0], logs[0]);
  // Запись чужой цели — та же ссылка (копируется только затронутая).
  assert.equal(out.logs[1], logs[1]);
});

test("remapTargetRefs handles no-op, empty refs and unrelated sockets", () => {
  // То же имя — естественный no-op: подстановка тождественна.
  const same = remapTargetRefs(
    { scenFilter: "A", trafficFilter: "", selection: new Set(["A"]), drafts: { A: {} }, logs: [{ socket: "A" }] },
    "A", "A");
  assert.equal(same.scenFilter, "A");
  assert.deepEqual([...same.selection], ["A"]);
  assert.deepEqual(same.drafts, { A: {} });
  assert.deepEqual(same.logs.map((l) => l.socket), ["A"]);

  // Пустые/отсутствующие входы не бросают; фильтры по умолчанию "".
  const empty = remapTargetRefs({}, "A", "B");
  assert.equal(empty.scenFilter, "");
  assert.equal(empty.trafficFilter, "");
  assert.equal(empty.selection.size, 0);
  assert.deepEqual(empty.drafts, {});
  assert.deepEqual(empty.logs, []);
  const nil = remapTargetRefs(null, "A", "B");
  assert.equal(nil.scenFilter, "");

  // Чужие ссылки не трогаются: фильтр по другой цели остаётся.
  const other = remapTargetRefs({ scenFilter: "Other", trafficFilter: "Other" }, "A", "B");
  assert.equal(other.scenFilter, "Other");
  assert.equal(other.trafficFilter, "Other");

  // Записи без socket (null/undefined) не ломают перенос.
  const mixed = remapTargetRefs({ logs: [null, undefined, { id: 9 }, { socket: "A" }] }, "A", "B");
  assert.equal(mixed.logs[0], null);
  assert.equal(mixed.logs[1], undefined);
  assert.deepEqual(mixed.logs[2], { id: 9 });
  assert.equal(mixed.logs[3].socket, "B");
});

// ==========================================================================
// 2.4.0 — вложенные секции: дерево, перемещение, кандидаты в родители
// ==========================================================================
const treeSec = (id, name, orderIndex, parentId = null) => ({
  id, name, order_index: orderIndex, parent_id: parentId,
});

test("orderSectionsTree: DFS-порядок, глубина и метаданные сиблингов", () => {
  const sections = [
    treeSec(1, "QA", 0, null),
    treeSec(2, "Page A", 0, 1),
    treeSec(3, "Page B", 1, 1),
    treeSec(4, "Block B1", 0, 3),
    treeSec(5, "Prod", 1, null),
  ];
  const snapshot = JSON.stringify(sections);
  const nodes = orderSectionsTree(sections);
  assert.deepEqual(nodes.map((n) => n.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(nodes.map((n) => n.depth), [0, 1, 1, 2, 0]);
  assert.deepEqual(nodes.map((n) => n.parent_id), [null, 1, 1, 3, null]);
  assert.deepEqual(nodes.map((n) => n.sibling_index), [0, 0, 1, 0, 1]);
  assert.deepEqual(nodes.map((n) => n.sibling_count), [2, 2, 2, 1, 2]);
  assert.deepEqual(nodes.map((n) => n.has_children), [true, false, true, false, false]);
  assert.equal(JSON.stringify(sections), snapshot, "вход не мутируется");
});

test("orderSectionsTree: рассинхрон и циклы не теряют секции", () => {
  const sections = [
    treeSec(1, "A", 0, 2),
    treeSec(2, "B", 1, 1), // цикл 1 <-> 2
    treeSec(3, "Orphan", 2, 999), // несуществующий родитель
    treeSec(4, "Self", 3, 4), // ссылка на себя
  ];
  const nodes = orderSectionsTree(sections);
  assert.deepEqual(nodes.map((n) => n.id).sort(), [1, 2, 3, 4]);
  assert.equal(nodes.find((n) => n.id === 3).depth, 0);
  assert.equal(nodes.find((n) => n.id === 3).parent_id, null);
  assert.equal(nodes.find((n) => n.id === 4).parent_id, null);
  assert.deepEqual(orderSectionsTree([]), []);
  assert.deepEqual(orderSectionsTree(null), []);
});

test("moveSectionInTree: поддерево едет целиком, границы → null", () => {
  const sections = [
    treeSec(1, "QA", 0, null),
    treeSec(2, "Page A", 0, 1),
    treeSec(3, "Page B", 1, 1),
    treeSec(4, "Block B1", 0, 3),
    treeSec(5, "Prod", 1, null),
  ];
  // Page A вниз: меняется с блоком Page B + Block B1.
  assert.deepEqual(moveSectionInTree(sections, 2, 1), [1, 3, 4, 2, 5]);
  // Page B (с потомком 4) вверх: блок [3,4] едет перед 2.
  assert.deepEqual(moveSectionInTree(sections, 3, -1), [1, 3, 4, 2, 5]);
  // Границы своей группы: Page A вверх → null, Page B вниз → null.
  assert.equal(moveSectionInTree(sections, 2, -1), null);
  assert.equal(moveSectionInTree(sections, 3, 1), null);
  // Корневая QA вниз: весь блок [1,2,3,4] перед Prod.
  assert.deepEqual(moveSectionInTree(sections, 1, 1), [5, 1, 2, 3, 4]);
  // Неизвестная секция / некорректная дельта.
  assert.equal(moveSectionInTree(sections, 999, 1), null);
  assert.equal(moveSectionInTree(sections, 1, 0), null);
  assert.equal(moveSectionInTree(sections, 1, 2), null);
});

test("sectionParentCandidates: без самой секции и всего её поддерева", () => {
  const sections = [
    treeSec(1, "QA", 0, null),
    treeSec(2, "Page A", 0, 1),
    treeSec(3, "Page B", 1, 1),
    treeSec(4, "Block B1", 0, 3),
    treeSec(5, "Prod", 1, null),
  ];
  assert.deepEqual(sectionParentCandidates(sections, 3).map((n) => n.id), [1, 2, 5]);
  assert.deepEqual(sectionParentCandidates(sections, 1).map((n) => n.id), [5]);
  assert.deepEqual(sectionParentCandidates(sections, null).map((n) => n.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(sectionParentCandidates(sections, 2).map((n) => n.id), [1, 3, 4, 5]);
});

test("groupTargetsBySection: вложенные секции в DFS-порядке с метаданными", () => {
  const sections = [
    treeSec(1, "QA", 0, null),
    treeSec(2, "Page", 0, 1),
    treeSec(3, "Prod", 1, null),
  ];
  const targets = [
    { socket: "a", section_id: 2 },
    { socket: "b", section_id: 1 },
    { socket: "c", section_id: null },
  ];
  const groups = groupTargetsBySection(targets, sections, null, "ru");
  assert.deepEqual(groups.map((g) => g.id), [1, 2, 3, null]);
  assert.deepEqual(groups.slice(0, 3).map((g) => g.depth), [0, 1, 0]);
  assert.equal(groups[0].parent_id, null);
  assert.equal(groups[1].parent_id, 1);
  assert.equal(groups[0].has_children, true);
  assert.equal(groups[1].has_children, false);
  assert.deepEqual(groups[0].items.map((t) => t.socket), ["b"]);
  assert.deepEqual(groups[1].items.map((t) => t.socket), ["a"]);
  assert.deepEqual(groups[3].items.map((t) => t.socket), ["c"]);
});

// --------------------------------------------------------------------------
// 2.5.0 — свёрнутость групп секций целей (зеркало scenarioSectionsCore)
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

test("targets.section.collapseTitle/expandTitle есть в ru и en", () => {
  for (const key of ["targets.section.collapseTitle", "targets.section.expandTitle"]) {
    const occurrences = I18N_SOURCE.split(`"${key}":`).length - 1;
    assert.equal(occurrences, 2, `${key} обязан быть и в ru, и в en`);
  }
});
