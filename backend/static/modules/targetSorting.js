/* ES module: сортировка колонок вкладки «Цели» (FR-O-1…FR-O-16, PD-10).
 *
 * Чистый DOM-free модуль с НУЛЁМ импортов (TSM-003, арх. §8.1): не обращается
 * к `document`/`window` и не читает `localStorage` на уровне модуля — поэтому
 * загружается в `node --test` без полифилов (NFR-6). Всё внешнее инжектируется
 * параметрами: локаль — `lang`, хранилище — `storage` (TSM-005).
 *
 * Сортировка применяется СТРОГО ВНУТРИ одной группы (И-11): `sortGroupItems`
 * сортирует элементы одной секции, группировку делает `groupTargetsBySection`
 * из `targetsCore.js`. Порядок самих групп задаётся `order_index` и от
 * сортировки не зависит (FR-S-12, FR-O-10).
 *
 * Компаратор `compareStrings` — трёхуровневый (арх. §9.4):
 *   1. `localeCompare(lang, { sensitivity: "base" })` — регистр и диакритика
 *      не учитываются (FR-O-7 п.1);
 *   2. `numeric: true` — `target2` < `target10` (FR-O-7 п.2);
 *   3. tie-break по кодовым точкам — делает порядок тотальным и
 *      детерминированным, то есть функцией только множества строк, а не
 *      исходного порядка (FR-O-7 п.3, п.6).
 */

/** Sortable-колонки — закрытый белый список (арх. §9.2, AC-82). */
export const SORT_KEYS = ["kind", "socket", "url_match", "status"];

/** Направление: "asc" | "desc". */
export const SORT_DIRS = ["asc", "desc"];

/** Ключ `localStorage` (FR-O-14, дословно). */
export const SORT_STORAGE_KEY = "wti_targets_sort";

/** Версия формата записи (арх. §9.8): пишем всегда с `v`, читаем с `v` и без. */
export const SORT_STORAGE_VERSION = 1;

/**
 * Порядок значений колонки «Тип» — явная константа, а не лексикографика
 * (арх. §9.5): защищает от изменения имён типов и делает правило тестируемым.
 */
export const KIND_ORDER = { http: 0, ws: 1 };

/** Состояние «без сортировки»: серверный порядок `ORDER BY socket` (FR-O-5). */
export function defaultSort() {
  return { key: null, dir: "asc" };
}

/**
 * Сравнение строк: locale-aware + детерминированный tie-break (арх. §9.4).
 * @param {*} a @param {*} b  любые значения; null/undefined → ""
 * @param {string} [lang]     локаль ("ru" | "en"); undefined → локаль браузера
 * @returns {number}  <0 | 0 | >0
 */
export function compareStrings(a, b, lang) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  const r = sa.localeCompare(sb, lang, { sensitivity: "base", numeric: true });
  if (r !== 0) return r;
  // Уровень 3: детерминированный tie-break по кодовым точкам.
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Сравнение имён целей (socket) — тот же алгоритм, отдельное имя для читаемости. */
export function compareSockets(a, b, lang) {
  return compareStrings(a, b, lang);
}

// Соответствие «ключ сортировки → значение цели» зафиксировано явно и не
// выводится (арх. §9.5): колонка «Действия» даёт ключ `status`, а читается он
// из поля `enabled`. `true → 0` = запущенные раньше (FR-O-8, AC-78).
const KEY_GETTER = {
  // http → 0, ws → 1; неизвестное/отсутствующее → ws (AR-06; совпадает с
  // `database.py DEFAULT 'ws'`).
  kind: (t) => KIND_ORDER[String(t?.kind)] ?? KIND_ORDER.ws,
  socket: (t) => t?.socket ?? "",
  url_match: (t) => t?.url_match ?? "",
  status: (t) => (t?.enabled ? 0 : 1),
};

// Первичное сравнение по ключу: числа (kind/status) — арифметически,
// строки (socket/url_match) — через compareStrings.
function compareByKey(a, b, key, lang) {
  const getter = KEY_GETTER[key];
  if (!getter) return 0; // ключ вне SORT_KEYS → порядок не меняется
  const va = getter(a);
  const vb = getter(b);
  if (typeof va === "number" && typeof vb === "number") return va - vb;
  return compareStrings(va, vb, lang);
}

/**
 * Полный компаратор двух целей (арх. §9.5).
 * @param {object} a @param {object} b   объекты settings
 * @param {string|null} key              один из SORT_KEYS либо null
 * @param {"asc"|"desc"} dir
 * @param {string} [lang]
 * @returns {number}
 */
export function compareTargets(a, b, key, dir, lang) {
  if (key === null || key === undefined) return 0;
  const sign = dir === "desc" ? -1 : 1;
  const r = compareByKey(a, b, key, lang);
  if (r !== 0) return sign * r;
  return compareSockets(a?.socket, b?.socket, lang); // ★ НЕ инвертируется
}

/**
 * Сортировка элементов ОДНОЙ группы (арх. §9.3, §9.7).
 * key === null → возвращает ТОТ ЖЕ массив (без копии) — серверный порядок
 * (FR-O-5). Иначе → НОВЫЙ отсортированный массив (исходный не мутируется).
 */
export function sortGroupItems(items, key, dir, lang) {
  if (key === null || key === undefined) return items;
  const copy = (items || []).slice();
  copy.sort((a, b) => compareTargets(a, b, key, dir, lang));
  return copy;
}

/** Цикл состояний заголовка: null → asc → desc → null (FR-O-4, арх. §9.6). */
export function nextSortState(current, clickedKey) {
  if (!current || current.key !== clickedKey) return { key: clickedKey, dir: "asc" };
  if (current.dir === "asc") return { key: clickedKey, dir: "desc" };
  return defaultSort(); // desc → без сортировки
}

/** Значение aria-sort для <th>: "ascending" | "descending" | "none" (FR-O-15). */
export function ariaSortValue(sort, key) {
  if (!sort || sort.key === null || sort.key === undefined) return "none";
  if (key !== sort.key) return "none";
  return sort.dir === "desc" ? "descending" : "ascending";
}

/**
 * Разбор записи из хранилища (арх. §9.8, PD-10).
 * Принимает и легаси-форму `{"key":…,"dir":…}` (без `v` = неявная версия 1,
 * буквально FR-O-14), и версионированную `{"v":1,…}`. Любой мусор, другая
 * версия, неизвестный `key`/`dir` → `defaultSort()`.
 */
export function parseSort(raw) {
  if (typeof raw !== "string" || !raw) return defaultSort();
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return defaultSort();
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return defaultSort();
  const v = obj.v === undefined ? 1 : obj.v; // отсутствие v = версия 1
  if (v !== SORT_STORAGE_VERSION) return defaultSort();
  const key = obj.key === null ? null : obj.key;
  if (key !== null && !SORT_KEYS.includes(key)) return defaultSort();
  if (!SORT_DIRS.includes(obj.dir)) return defaultSort();
  return { key, dir: obj.dir };
}

/** Сериализация состояния: поле `v` пишется ВСЕГДА (арх. §9.8). */
export function stringifySort(sort) {
  return JSON.stringify({
    v: SORT_STORAGE_VERSION,
    key: sort?.key ?? null,
    dir: SORT_DIRS.includes(sort?.dir) ? sort.dir : "asc",
  });
}

// `globalThis.localStorage` разрешается В МОМЕНТ ВЫЗЫВА (параметр по
// умолчанию), а не на уровне модуля — иначе файл не загрузился бы в Node
// (арх. §9.8 «Инжекция хранилища»). Недоступное хранилище (Safari private
// mode, отключённые cookies) не ломает рендер: AC-82, AC-83.

/** Чтение состояния сортировки; при любой ошибке — `defaultSort()`. */
export function loadSort(storage = globalThis.localStorage) {
  try {
    return parseSort(storage.getItem(SORT_STORAGE_KEY));
  } catch {
    return defaultSort();
  }
}

/** Запись состояния сортировки; при любой ошибке — молча ничего не делает. */
export function saveSort(sort, storage = globalThis.localStorage) {
  try {
    storage.setItem(SORT_STORAGE_KEY, stringifySort(sort));
  } catch {
    /* хранилище недоступно — состояние не сохраняется, рендер не ломается */
  }
}
