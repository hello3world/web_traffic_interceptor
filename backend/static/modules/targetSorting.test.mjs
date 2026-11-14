/* Standalone-тесты модуля targetSorting.js — запуск: node --test (make test-js).
 *
 * Нормативный набор — ND-п.1…п.12 (арх. §13.2). Имена тестов и утверждения
 * соответствуют документу дословно. Зависимостей нет (И-7, NFR-6): модуль
 * загружается в Node без полифилов DOM — это и есть доказательство корректности
 * декомпозиции (арх. §8.1).
 *
 * ВАЖНО (AR-07, арх. §13.2.1): утверждения «с lang="en" результат отличается»
 * здесь НЕТ и быть не должно — при sensitivity:"base" кириллический набор даёт
 * идентичный порядок в локалях ru и en. Передача локали доказывается spy-ем над
 * String.prototype.localeCompare (ND-п.4в).
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  SORT_KEYS,
  SORT_DIRS,
  SORT_STORAGE_KEY,
  SORT_STORAGE_VERSION,
  KIND_ORDER,
  defaultSort,
  compareStrings,
  compareSockets,
  compareTargets,
  sortGroupItems,
  nextSortState,
  ariaSortValue,
  parseSort,
  stringifySort,
  loadSort,
  saveSort,
} from "./targetSorting.js";

// Фабрика целей (значения по умолчанию — как в модели Setting).
function tgt(socket, url_match, { kind = "ws", method = null, enabled = true } = {}) {
  return { socket, url_match, kind, method, enabled };
}

// Сортировка строк компаратором модуля (вход не мутируется).
function sortStr(arr, lang) {
  return [...arr].sort((a, b) => compareStrings(a, b, lang));
}

// Сортировка целей по ключу с проекцией на socket — для читаемости утверждений.
function sortSockets(arr, key, dir, lang) {
  return [...arr].sort((a, b) => compareTargets(a, b, key, dir, lang)).map((x) => x.socket);
}

// ---------------------------------------------------------------------------
// ND-п.1 — FR-O-7, арх. §9.4
// ---------------------------------------------------------------------------

test("compareStrings is case-insensitive then deterministic", () => {
  // Уровень 1 (sensitivity: "base") игнорирует регистр: "a" раньше "B", хотя
  // по кодовым точкам "B" (0x42) < "a" (0x61).
  assert.ok(compareStrings("a", "B", "ru") < 0);

  // Уровень 1 даёт 0 для "auth"/"AUTH" → срабатывает уровень 3 (tie-break по
  // кодовым точкам): "AUTH" < "auth".
  const direct = compareStrings("auth", "AUTH", "ru");
  assert.notEqual(direct, 0);
  assert.ok(direct > 0);

  // Повторный вызов с переставленными аргументами даёт противоположный знак.
  const swapped = compareStrings("AUTH", "auth", "ru");
  assert.equal(Math.sign(swapped), -Math.sign(direct));

  // Результат не зависит от исходного порядка массива (перемешать вход,
  // отсортировать, сравнить с эталоном).
  const reference = ["A", "a", "B", "b"];
  const permutations = [
    ["b", "A", "a", "B"],
    ["B", "a", "A", "b"],
    ["a", "b", "A", "B"],
    ["B", "b", "a", "A"],
  ];
  for (const input of permutations) {
    assert.deepEqual(sortStr(input, "ru"), reference, `вход ${JSON.stringify(input)}`);
  }
});

// ---------------------------------------------------------------------------
// ND-п.2 — FR-O-7 п.2, арх. §9.4
// ---------------------------------------------------------------------------

test("compareStrings numeric option", () => {
  assert.deepEqual(sortStr(["ws1", "ws10", "ws2"], "ru"), ["ws1", "ws2", "ws10"]);
});

// ---------------------------------------------------------------------------
// ND-п.3 — FR-O-7 п.4-5
// ---------------------------------------------------------------------------

test("compareStrings edge values", () => {
  // null/undefined → "" → наименьшее значение.
  assert.ok(compareStrings(null, "a", "ru") < 0);
  assert.ok(compareStrings(undefined, "a", "ru") < 0);
  assert.equal(compareStrings(null, undefined, "ru"), 0);
  assert.equal(compareStrings(null, "", "ru"), 0);

  // "" < "a" (при asc пустые url_match идут первыми, при desc — последними).
  assert.ok(compareStrings("", "a", "ru") < 0);
  assert.ok(compareStrings("a", "", "ru") > 0);

  // Префикс [DEMO] НЕ снимается: значение сравнивается как есть (FR-O-7 п.5).
  // Фактический порядок зафиксирован как нормативный: пунктуация игнорируется
  // на уровне 1, поэтому "[DEMO] Target" оказывается первым.
  assert.ok(compareStrings("[DEMO] Target", "AA", "ru") < 0);
  assert.ok(compareStrings("[DEMO] Target", "ZTarget", "ru") < 0);
  assert.deepEqual(sortStr(["ZTarget", "[DEMO] Target", "AA"], "ru"), [
    "[DEMO] Target",
    "AA",
    "ZTarget",
  ]);
});

// ---------------------------------------------------------------------------
// ND-п.4 — FR-O-7, FR-O-13, NFR-5, арх. §9.4, AR-07
// ---------------------------------------------------------------------------

test("compareStrings cyrillic order and locale is actually passed", () => {
  const cyr = ["Яблоко", "абрикос", "Банан", "ёлка"];

  // (а) Фиксированный порядок кириллицы при lang="ru".
  assert.deepEqual(sortStr(cyr, "ru"), ["абрикос", "Банан", "ёлка", "Яблоко"]);

  // (б) Смена lang не ломает детерминированность: два прогона с одной локалью
  // дают идентичный результат, перестановка исходного массива его не меняет.
  assert.deepEqual(sortStr(cyr, "ru"), sortStr(cyr, "ru"));
  assert.deepEqual(sortStr(cyr, "en"), sortStr(cyr, "en"));
  for (const perm of [
    ["ёлка", "Яблоко", "абрикос", "Банан"],
    ["Банан", "ёлка", "Яблоко", "абрикос"],
    ["абрикос", "Банан", "ёлка", "Яблоко"],
  ]) {
    assert.deepEqual(sortStr(perm, "ru"), sortStr(cyr, "ru"), `вход ${JSON.stringify(perm)}`);
    assert.deepEqual(sortStr(perm, "en"), sortStr(cyr, "en"), `вход ${JSON.stringify(perm)}`);
  }

  // (в) Доказательство применения локали — spy над String.prototype.localeCompare.
  // Модуль имеет 0 импортов (арх. §8.1), поэтому подмена глобальной функции
  // безопасна; оригинал восстанавливается в finally.
  const original = String.prototype.localeCompare;
  let captured;
  try {
    captured = [];
    String.prototype.localeCompare = function (other, locales, options) {
      captured.push(locales);
      return original.call(this, other, locales, options);
    };
    sortStr(cyr, "ru");
    const langsRu = [...new Set(captured)];
    assert.ok(captured.length > 0, "localeCompare не вызывался");
    assert.deepEqual(langsRu, ["ru"]);

    captured = [];
    sortStr(cyr, "en");
    const langsEn = [...new Set(captured)];
    assert.deepEqual(langsEn, ["en"]);
  } finally {
    String.prototype.localeCompare = original;
  }
  assert.equal(String.prototype.localeCompare, original, "оригинал не восстановлен");
});

// ---------------------------------------------------------------------------
// ND-п.5 — FR-O-5, P4
// ---------------------------------------------------------------------------

test("sortGroupItems returns same array when key is null", () => {
  const arr = [tgt("b"), tgt("a"), tgt("c")];
  // Identity, а не копия; порядок элементов = входной (серверный ORDER BY socket).
  assert.strictEqual(sortGroupItems(arr, null, "asc", "ru"), arr);
  assert.deepEqual(
    arr.map((x) => x.socket),
    ["b", "a", "c"],
  );

  // При реальном ключе — НОВЫЙ массив, исходный не мутируется (арх. §9.3).
  const out = sortGroupItems(arr, "socket", "asc", "ru");
  assert.notStrictEqual(out, arr);
  assert.deepEqual(
    out.map((x) => x.socket),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    arr.map((x) => x.socket),
    ["b", "a", "c"],
  );
});

// ---------------------------------------------------------------------------
// ND-п.6 — арх. §9.5, детерминизм
// ---------------------------------------------------------------------------

test("compareTargets tie-break by socket is not inverted", () => {
  const a = tgt("alpha", "/api/chat");
  const b = tgt("beta", "/api/chat");
  // Одинаковый url_match, разные socket → порядок по socket ОДИНАКОВ при asc и desc.
  assert.deepEqual(sortSockets([b, a], "url_match", "asc", "ru"), ["alpha", "beta"]);
  assert.deepEqual(sortSockets([b, a], "url_match", "desc", "ru"), ["alpha", "beta"]);

  // То же на большем наборе: зеркальны только ключи, остов tie-break неизменен.
  const many = [
    tgt("zulu", "/same"),
    tgt("mike", "/same"),
    tgt("alpha", "/same"),
    tgt("bravo", "/other"),
  ];
  assert.deepEqual(sortSockets(many, "url_match", "asc", "ru"), [
    "bravo",
    "alpha",
    "mike",
    "zulu",
  ]);
  assert.deepEqual(sortSockets(many, "url_match", "desc", "ru"), [
    "alpha",
    "mike",
    "zulu",
    "bravo",
  ]);
});

// ---------------------------------------------------------------------------
// ND-п.7 — FR-O-8, AC-78
// ---------------------------------------------------------------------------

test("compareTargets status order", () => {
  const on = tgt("bbb", null, { enabled: true });
  const off = tgt("aaa", null, { enabled: false });
  // asc → enabled=true раньше (true → 0, false → 1), даже вопреки socket.
  assert.deepEqual(sortSockets([off, on], "status", "asc", "ru"), ["bbb", "aaa"]);
  // desc → наоборот.
  assert.deepEqual(sortSockets([off, on], "status", "desc", "ru"), ["aaa", "bbb"]);

  // При равенстве статусов — tie-break по socket (не инвертируется).
  const eq = [tgt("zeta", null, { enabled: true }), tgt("alpha", null, { enabled: true })];
  assert.deepEqual(sortSockets(eq, "status", "asc", "ru"), ["alpha", "zeta"]);
  assert.deepEqual(sortSockets(eq, "status", "desc", "ru"), ["alpha", "zeta"]);
});

// ---------------------------------------------------------------------------
// ND-п.8 — FR-O-8, AC-74, AR-06
// ---------------------------------------------------------------------------

test("compareTargets kind order", () => {
  // Явная константа порядка, а не лексикографика (арх. §9.5).
  assert.deepEqual(KIND_ORDER, { http: 0, ws: 1 });

  const http = tgt("zzz", null, { kind: "http" });
  const ws = tgt("aaa", null, { kind: "ws" });
  // asc → http раньше ws (даже вопреки socket); desc → наоборот.
  assert.deepEqual(sortSockets([ws, http], "kind", "asc", "ru"), ["zzz", "aaa"]);
  assert.deepEqual(sortSockets([ws, http], "kind", "desc", "ru"), ["aaa", "zzz"]);

  // Неизвестный/отсутствующий kind трактуется как "ws" (AR-06) — не как 0 и не
  // как http: при одинаковом socket первичное сравнение даёт ровно 0.
  const ref = tgt("same", null, { kind: "ws" });
  assert.equal(compareTargets(tgt("same", null, { kind: "quic" }), ref, "kind", "asc", "ru"), 0);
  assert.equal(compareTargets(tgt("same", null, { kind: null }), ref, "kind", "asc", "ru"), 0);
  assert.equal(compareTargets({ socket: "same", url_match: null, enabled: true }, ref, "kind", "asc", "ru"), 0);
  // Объект целиком отсутствует → kind тоже трактуется как ws (позже http).
  assert.ok(compareTargets(null, tgt("", null, { kind: "http" }), "kind", "asc", "ru") > 0);
  // ...и неизвестный kind остаётся ПОСЛЕ http.
  assert.ok(compareTargets(tgt("mmm", null, { kind: "quic" }), http, "kind", "asc", "ru") > 0);

  // Смешанный набор: http первым, остальные (ws/неизвестный/отсутствующий) —
  // по неинвертируемому tie-break на socket.
  const mixed = [
    tgt("w1", null, { kind: "ws" }),
    tgt("h1", null, { kind: "http" }),
    tgt("u1", null, { kind: "quic" }),
    { socket: "n1", url_match: null, enabled: true },
  ];
  assert.deepEqual(sortSockets(mixed, "kind", "asc", "ru"), ["h1", "n1", "u1", "w1"]);
  assert.deepEqual(sortSockets(mixed, "kind", "desc", "ru"), ["n1", "u1", "w1", "h1"]);
});

// ---------------------------------------------------------------------------
// ND-п.9 — FR-O-5
// ---------------------------------------------------------------------------

test("compareTargets null key is a no-op", () => {
  const a = tgt("alpha", "/api", { kind: "http", enabled: true });
  const b = tgt("zeta", null, { kind: "ws", enabled: false });
  assert.equal(compareTargets(a, b, null, "asc", "ru"), 0);
  assert.equal(compareTargets(b, a, null, "asc", "ru"), 0);
  assert.equal(compareTargets(a, b, null, "desc", "ru"), 0);
  assert.equal(compareTargets(a, a, null, "asc", "ru"), 0);
  assert.equal(compareTargets(null, undefined, null, "asc", "ru"), 0);
  // key === undefined — то же состояние «без сортировки».
  assert.equal(compareTargets(a, b, undefined, "asc", "ru"), 0);
  // compareSockets — тот же алгоритм, что compareStrings.
  assert.equal(compareSockets("alpha", "zeta", "ru"), compareStrings("alpha", "zeta", "ru"));
});

// ---------------------------------------------------------------------------
// ND-п.10 — FR-O-4, FR-O-15, AC-75, AC-76
// ---------------------------------------------------------------------------

test("nextSortState cycles", () => {
  const s0 = defaultSort();
  assert.deepEqual(s0, { key: null, dir: "asc" });

  // null → asc → desc → null
  const s1 = nextSortState(s0, "socket");
  assert.deepEqual(s1, { key: "socket", dir: "asc" });
  const s2 = nextSortState(s1, "socket");
  assert.deepEqual(s2, { key: "socket", dir: "desc" });
  const s3 = nextSortState(s2, "socket");
  assert.deepEqual(s3, { key: null, dir: "asc" });

  // Смена key сбрасывает dir на asc.
  assert.deepEqual(nextSortState({ key: "socket", dir: "desc" }, "kind"), {
    key: "kind",
    dir: "asc",
  });
  assert.deepEqual(nextSortState(null, "kind"), { key: "kind", dir: "asc" });
  assert.deepEqual(nextSortState(undefined, "url_match"), { key: "url_match", dir: "asc" });

  // aria-sort: "none" / "ascending" / "descending".
  assert.equal(ariaSortValue(s0, "socket"), "none");
  assert.equal(ariaSortValue(s1, "socket"), "ascending");
  assert.equal(ariaSortValue(s2, "socket"), "descending");
  assert.equal(ariaSortValue(s3, "socket"), "none");
  assert.equal(ariaSortValue(s1, "kind"), "none");
  assert.equal(ariaSortValue(null, "socket"), "none");
});

// ---------------------------------------------------------------------------
// ND-п.11 — арх. §9.8, PD-10
// ---------------------------------------------------------------------------

test("parseSort accepts legacy and versioned shapes", () => {
  const dflt = defaultSort();

  // Белые списки (арх. §9.2, §9.3) — основа отбраковки испорченного хранилища.
  assert.deepEqual(SORT_KEYS, ["kind", "socket", "url_match", "status"]);
  assert.deepEqual(SORT_DIRS, ["asc", "desc"]);

  // Легаси-форма без `v` (литерал BA, PD-10) → принята как v1.
  assert.deepEqual(parseSort('{"key":"socket","dir":"asc"}'), { key: "socket", dir: "asc" });
  // Версионированная форма → принята.
  assert.deepEqual(parseSort('{"v":1,"key":"socket","dir":"asc"}'), {
    key: "socket",
    dir: "asc",
  });
  assert.deepEqual(parseSort('{"v":1,"key":null,"dir":"desc"}'), { key: null, dir: "desc" });
  assert.deepEqual(parseSort(stringifySort({ key: "url_match", dir: "desc" })), {
    key: "url_match",
    dir: "desc",
  });

  // Другая версия → defaultSort().
  assert.deepEqual(parseSort('{"v":99,"key":"socket","dir":"asc"}'), dflt);
  assert.deepEqual(parseSort('{"v":0,"key":"socket","dir":"asc"}'), dflt);

  // Мусор / null / {} / неизвестный key / неизвестный dir → defaultSort().
  assert.deepEqual(parseSort("мусор"), dflt);
  assert.deepEqual(parseSort(null), dflt);
  assert.deepEqual(parseSort(undefined), dflt);
  assert.deepEqual(parseSort(""), dflt);
  assert.deepEqual(parseSort(42), dflt);
  assert.deepEqual(parseSort({ key: "socket", dir: "asc" }), dflt); // не строка
  assert.deepEqual(parseSort("{}"), dflt);
  assert.deepEqual(parseSort("[]"), dflt);
  assert.deepEqual(parseSort('{"key":"nope","dir":"sideways"}'), dflt);
  assert.deepEqual(parseSort('{"key":"socket","dir":"sideways"}'), dflt);
  assert.deepEqual(parseSort('{"key":"nope","dir":"asc"}'), dflt);

  // stringifySort всегда пишет v.
  assert.equal(stringifySort({ key: "socket", dir: "asc" }), '{"v":1,"key":"socket","dir":"asc"}');
  assert.equal(stringifySort(dflt), '{"v":1,"key":null,"dir":"asc"}');
  assert.equal(stringifySort(undefined), '{"v":1,"key":null,"dir":"asc"}');
  assert.equal(stringifySort({ key: "socket", dir: "nope" }), '{"v":1,"key":"socket","dir":"asc"}');
  assert.equal(SORT_STORAGE_VERSION, 1);
  assert.equal(SORT_STORAGE_KEY, "wti_targets_sort");
});

// ---------------------------------------------------------------------------
// ND-п.12 — арх. §9.8, NFR-6, AC-82, AC-83
// ---------------------------------------------------------------------------

// Фейковое хранилище: getItem/setItem поверх Map.
function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test("loadSort/saveSort with injected storage", () => {
  const st = fakeStorage();
  saveSort({ key: "socket", dir: "desc" }, st);
  assert.equal(st.map.get(SORT_STORAGE_KEY), '{"v":1,"key":"socket","dir":"desc"}');
  assert.deepEqual(loadSort(st), { key: "socket", dir: "desc" });

  // Пустое хранилище → defaultSort().
  assert.deepEqual(loadSort(fakeStorage()), defaultSort());

  // Бросающий getItem → defaultSort() и не падает; бросающий setItem → молча.
  const boom = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.deepEqual(loadSort(boom), defaultSort());
  assert.doesNotThrow(() => saveSort({ key: "kind", dir: "asc" }, boom));

  // Storage-заглушка без getItem вообще (undefined-метод) — тоже не падает.
  assert.deepEqual(loadSort({}), defaultSort());
  assert.doesNotThrow(() => saveSort(defaultSort(), {}));

  // Аргумент не передан: в Node globalThis.localStorage === undefined → не падает.
  let withoutStorage;
  assert.doesNotThrow(() => {
    withoutStorage = loadSort();
  });
  assert.deepEqual(withoutStorage, defaultSort());
  assert.doesNotThrow(() => saveSort({ key: "socket", dir: "asc" }));
});
