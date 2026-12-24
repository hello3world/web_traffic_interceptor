/* ES module: чистое ядро вкладки «Цели» (TSM-005, арх. §8.1).
 *
 * DOM-free модуль с ЕДИНСТВЕННЫМ импортом — `./targetSorting.js`. Не обращается
 * к `document`/`window` и не читает `localStorage`/`i18n` на уровне модуля,
 * поэтому загружается в `node --test` без полифилов (NFR-6, AC-7). Всё внешнее
 * инжектируется параметрами: переводчик — `t`, локаль — `lang`, выбор —
 * `selection` (арх. §8.1: «`t` не импортируется, а инжектируется параметром»).
 *
 * i18n-правило (BR-21): модуль возвращает КЛЮЧИ словаря, а не тексты; составные
 * строки собираются только вложенными вызовами `t(key, params)` — никакой
 * конкатенации и никаких пунктуационных литералов в коде (PD-34, AC-5).
 *
 * Массовые операции (И-12): fast-fail-агрегация промисов ЗАПРЕЩЕНА —
 * единственный допустимый примитив `allSettledLimited` (арх. §8.7),
 * ограничивающий параллелизм значением 8, производным от `asyncpg max_size=10`
 * (арх. §4.8 арг. 4).
 *
 * Toast, перерисовка и возврат фокуса здесь НЕ живут — это `targets.js` (К-6).
 */

import { compareStrings, sortGroupItems } from "./targetSorting.js";

/**
 * Лимит длины имени секции в КОДОВЫХ ТОЧКАХ Unicode (FR-S-6.2, PD-02).
 * Зеркалит серверный `crud.SECTION_NAME_MAX` (К-5). Не путать с `String.length`:
 * emoji занимает 2 UTF-16-единицы, но 1 кодовую точку.
 */
export const SECTION_NAME_MAX = 60;

/** C0-управляющие и DEL: PostgreSQL не хранит U+0000, прочие ломают рендер (К-5). */
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

/** Нормативный лимит параллельности массовых запросов (арх. §4.8 арг. 4, §8.7 п.4). */
const MASS_CONCURRENCY_LIMIT = 8;

/** Поля черновика inline-правки, которые сравнивает `diffDraft` (арх. §8.6). */
const DRAFT_FIELDS = ["url_match", "method"];

/**
 * Promise.allSettled-семантика с ограничением параллельности (арх. §8.7).
 *
 * @param {Array<() => Promise<any>>} tasks фабрики промисов (НЕ готовые промисы:
 *   иначе все N запросов стартовали бы немедленно и ограничение стало бы фикцией)
 * @param {number} [limit=8] максимум одновременно активных задач
 * @returns {Promise<Array<{status:"fulfilled",value:any}|{status:"rejected",reason:any}>>}
 *   массив ТОЙ ЖЕ длины и в ТОМ ЖЕ порядке, что и `tasks`. Функция НИКОГДА не
 *   отклоняется (NFR-2, AC-59, И-12).
 *
 * Реализация — пул воркеров (арх. §8.7 п.2): каждый воркер в цикле берёт
 * следующий индекс из общего счётчика, поэтому фабрики вызываются ЛЕНИВО, по
 * мере освобождения слотов (ND-п.16). Воркеры не отклоняются (внутренний
 * `try/catch`), так что ожидание их завершения не является fast-fail.
 *
 * ⚠ Внешняя агрегация воркеров из арх. §8.7 п.2 выполнена здесь
 * последовательным `await` уже запущенных воркеров, а не fast-fail-примитивом:
 * семантика идентична (воркеры стартуют при создании и никогда не
 * отклоняются), но И-12 запрещает fast-fail в массовом пути, и отсутствие
 * такого вызова проверяется grep'ом.
 */
export async function allSettledLimited(tasks, limit = MASS_CONCURRENCY_LIMIT) {
  const list = Array.isArray(tasks) ? tasks : [];
  if (list.length === 0) return [];

  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= list.length) return;
      try {
        results[index] = { status: "fulfilled", value: await list[index]() };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }

  // `Math.max(1, …)` — защита от зависания при limit <= 0; нормативная формула
  // арх. §8.7 п.2 — `Math.min(limit, tasks.length)`.
  const poolSize = Math.max(1, Math.min(limit, list.length));
  const workers = [];
  for (let i = 0; i < poolSize; i += 1) workers.push(worker());
  for (const running of workers) await running;

  return results;
}

/**
 * Классификация итогов массовой операции — ТОЛЬКО по `err.status` (PD-05,
 * арх. §8.7). Парсинг `err.message` запрещён: `api()` бросает
 * `Error(detail || statusText)` с сырым текстом ответа, его разбор был бы хрупким.
 *
 * @param {string[]} sockets список целей в порядке отправки
 * @param {Array<{status:string,value?:any,reason?:any}>} results итоги `allSettledLimited`
 * @returns {{deleted: string[], blocked: string[], failed: string[]}}
 *   `fulfilled` → `deleted`; `rejected` со `status === 409` → `blocked`;
 *   всё прочее (404, 500, `undefined`, сетевой `TypeError`) → `failed`.
 *   Сумма длин равна числу входов, порядок внутри bucket'ов — входной (ND-п.17).
 *
 *   После миграции 003 (R-Q3) удаление цели каскадно и 409 больше не возвращает,
 *   поэтому `blocked` на практике пуст; bucket сохранён как часть контракта.
 */
export function bucketMassResults(sockets, results) {
  const buckets = { deleted: [], blocked: [], failed: [] };
  const list = Array.isArray(sockets) ? sockets : [];
  const settled = Array.isArray(results) ? results : [];

  for (let i = 0; i < list.length; i += 1) {
    const socket = list[i];
    const outcome = settled[i];
    if (outcome && outcome.status === "fulfilled") {
      buckets.deleted.push(socket);
      continue;
    }
    const status = outcome && outcome.reason ? outcome.reason.status : undefined;
    if (status === 409) buckets.blocked.push(socket);
    else buckets.failed.push(socket);
  }
  return buckets;
}

/**
 * Число сценариев, принадлежащих целям из `sockets` (R-Q3, R-Q4).
 *
 * Заменяет прежний подсчёт standalone-правил: колонка «Сценариев» и confirm
 * удаления цели (одиночного и массового) считают СЦЕНАРИИ. Статус НЕ
 * фильтруется: каскадно удаляются и активные, и неактивные.
 *
 * @param {Array<{socket: string}>} scenarios список сценариев (`state.scenarios`)
 * @param {Iterable<string>} sockets имена целей
 * @returns {number} сумма сценариев по всем переданным целям; входы не мутируются
 */
export function countScenariosOf(scenarios, sockets) {
  const wanted = new Set(sockets || []);
  if (wanted.size === 0) return 0;
  return (Array.isArray(scenarios) ? scenarios : []).reduce(
    (acc, s) => acc + (s && wanted.has(s.socket) ? 1 : 0), 0);
}

/**
 * Сборка подстановки `{names}` для массовых toast'ов (FR-M-16, PD-34).
 *
 * Нормативное правило — `01 §11.2` (6 условий), дословно:
 *   N = 1 → `t("targets.mass.nameQuoted", { name })`;
 *   N = 2 → `t("targets.mass.namesTwo", { a, b })`, где a/b — уже «кавыченные»;
 *   N ≥ 3 → `t("targets.mass.namesMore", { two, more })`, где `two` — значение
 *           для N = 2 из первых двух имён, а `more` — ГОТОВАЯ СТРОКА
 *           `t("targets.mass.moreNames", { k: N - 2 })` (вложенная подстановка).
 *
 * BR-21/AC-5: глиф «+», пробел-разделитель и кавычки приходят ТОЛЬКО из словаря;
 * в коде нет ни конкатенации, ни пунктуационных литералов. `namesMore` и
 * `moreNames` — два РАЗНЫХ ключа (Р-09).
 *
 * @param {string[]} sockets имена целей; сортируются тем же `compareStrings`,
 *   что и колонка «Название» (FR-M-16, FR-O-7)
 * @param {(key: string, params?: object) => string} t инжектированный переводчик
 * @param {string} [lang] локаль для компаратора
 * @returns {string} обычный текст: вызывающий код НЕ экранирует его повторно
 *   (условие 5 `01 §11.2`)
 */
export function formatNames(sockets, t, lang = "ru") {
  const names = (Array.isArray(sockets) ? sockets.slice() : []).sort((a, b) =>
    compareStrings(a, b, lang),
  );

  // N = 0 в продуктовых сценариях не возникает; защитная ветвь обязательна
  // (условие 4 `01 §11.2`).
  if (names.length === 0) return t("targets.mass.noSelection");

  const first = t("targets.mass.nameQuoted", { name: names[0] });
  if (names.length === 1) return first;

  const second = t("targets.mass.nameQuoted", { name: names[1] });
  const two = t("targets.mass.namesTwo", { a: first, b: second });
  if (names.length === 2) return two;

  const more = t("targets.mass.moreNames", { k: names.length - 2 });
  return t("targets.mass.namesMore", { two, more });
}

/**
 * Клиентская предпроверка имени секции, зеркальная серверной
 * `crud.validate_section_name` (К-5). Предпроверка НЕ отменяет серверную
 * валидацию: состояние БД (уникальность) клиенту недоступно.
 *
 * @param {string} rawValue сырое значение поля ввода
 * @returns {{name: string, errorKey: string|null}} `name` — всегда TRIMMED имя
 *   (ND-п.19); `errorKey` — `null` при успехе либо ключ i18n для toast'а.
 *   Порядок проверок повторяет серверный: сначала длина, потом управляющие
 *   символы. Длина считается по КОДОВЫМ ТОЧКАМ (`[...s].length`), а не по
 *   UTF-16-единицам (`s.length`): 60 emoji = 60 кодовых точек = валидно.
 */
export function validateSectionName(rawValue) {
  const name = String(rawValue === null || rawValue === undefined ? "" : rawValue).trim();
  const codePoints = [...name].length;

  // Порядок проверок повторяет серверный `crud.validate_section_name`:
  // сначала пустое/слишком длинное, потом управляющие символы (К-5).
  let errorKey = null;
  if (codePoints === 0) errorKey = "targets.section.errEmptyName";
  else if (codePoints > SECTION_NAME_MAX) errorKey = "targets.section.errTooLong";
  // Управляющие символы дают на сервере ТОТ ЖЕ 422 `section name is invalid`,
  // что и пустое имя (К-5), а отдельного ключа в словаре из 75 нет — поэтому
  // сообщение одно: «введите название секции» (Р-29, FR-S-7 строка 1).
  // Ключ задаётся ЛИТЕРАЛОМ, а не через sectionErrorKey(422): локальная
  // предпроверка не должна зависеть от классификатора серверных ответов.
  else if (CONTROL_CHARS_RE.test(name)) errorKey = "targets.section.errEmptyName";

  return { name, errorKey };
}

/**
 * Классификация ошибки API секций по HTTP-статусу (арх. §8.7, К-1, Р-29).
 *
 * Вход — ТОЛЬКО `err.status`, без парсинга `err.message`: клиент не показывает
 * сырой `detail` (арх. §4.3). Возвращает КЛЮЧ словаря, а не текст (арх. §8.1),
 * либо `null`.
 *
 * `null` = «готового ключа нет»: вызывающий код показывает `err.message` через
 * существующий механизм `api()` и перерисовывает список (нормативно `02 §4.3`
 * строка «error: сеть / 500» и `02 §4.5` строка «404 → toast kind `err` с
 * сообщением API + перерисовка», PD-23).
 *
 * @param {number|undefined} status
 * @returns {string|null} ключ i18n либо `null`
 */
export function sectionErrorKey(status) {
  // FR-S-7 строка 2, AC-6: дубль имени. {name} подставляет вызывающий код —
  // имя в том виде, в каком его ввёл пользователь после trim, а не из БД.
  if (status === 409) return "targets.section.errDuplicate";
  // FR-S-7 строка 1 + К-5: единственный серверный 422 — `section name is
  // invalid` (пустое / длиннее 60 / управляющие символы). Пустое и длинное
  // клиент блокирует локально и запрос НЕ отправляет, поэтому фактически
  // достижим только случай управляющих символов, а сообщение совпадает с
  // локальным — «тот же текст, что и для локальной ошибки» (`02 §4.3`).
  if (status === 422) return "targets.section.errEmptyName";
  return null;
}

/**
 * Классификация ошибки ПЕРЕМЕЩЕНИЯ цели по HTTP-статусу (TASK-017 п.5, AC-4).
 *
 * Отдельный классификатор рядом с `sectionErrorKey` НЕ случаен: один и тот же
 * статус 422 на разных эндпоинтах значит разное. `POST/PUT /api/sections`
 * возвращает 422 на невалидное ИМЯ, а `PUT /api/settings/{socket}` — на
 * несуществующую СЕКЦИЮ (`routers/settings.py`: `SectionNotFoundError` →
 * 422 `section not found`). Общий классификатор показал бы «введите название
 * секции» в ответ на перемещение — бессмыслица (Р-46).
 *
 * Вход — ТОЛЬКО `err.status`, без парсинга `err.message`: сырой `detail` не
 * показывается (арх. §4.3, NFR-3). Возвращается КЛЮЧ словаря, а не текст.
 *
 * `null` = «готового ключа нет» (сеть / 500): вызывающий код показывает
 * `err.message` и перерисовывает список — фактическое состояние сервера
 * важнее догадки (UX §6.4, PD-23).
 *
 * @param {number|undefined} status
 * @returns {string|null} ключ i18n либо `null`
 */
export function moveErrorKey(status) {
  // 404 `socket not found`: цель исчезла (удалена в другой вкладке).
  if (status === 404) return "targets.section.moveErrGone";
  // 422 `section not found`: секцию удалили, пока пользователь выбирал её
  // в `<select>` (PD-23). Перерисовка покажет фактический состав секций.
  if (status === 422) return "targets.section.moveErrNoSection";
  return null;
}

/**
 * Клиентская предпроверка нового имени цели, зеркальная серверной валидации
 * `POST /api/settings/{socket}/rename` (trim + непустое → 422). Лимита длины
 * у socket нет — в отличие от имён секций. Предпроверка НЕ отменяет серверную:
 * уникальность (409) клиенту полностью недоступна.
 *
 * @param {string} rawValue сырое значение поля ввода
 * @returns {{name: string, errorKey: string|null}} `name` — всегда TRIMMED имя;
 *   `errorKey` — `null` при успехе либо ключ i18n для toast'а.
 */
export function validateTargetName(rawValue) {
  const name = String(rawValue === null || rawValue === undefined ? "" : rawValue).trim();
  const errorKey = name.length === 0 ? "targets.rename.errEmptyName" : null;
  return { name, errorKey };
}

/**
 * Классификация ошибки ПЕРЕИМЕНОВАНИЯ цели по HTTP-статусу.
 *
 * Отдельный классификатор рядом с `sectionErrorKey`/`moveErrorKey` — тот же
 * принцип Р-46: один статус на разных эндпоинтах значит разное. Здесь
 * 404 = «цель исчезла», 409 = «имя занято», 422 = «пустое имя».
 *
 * Вход — ТОЛЬКО `err.status`, без парсинга `err.message` (арх. §4.3).
 * Возвращается КЛЮЧ словаря, а не текст (BR-21). `null` = сеть / 500:
 * вызывающий код показывает `err.message` через механизм `api()`.
 *
 * @param {number|undefined} status
 * @returns {string|null} ключ i18n либо `null`
 */
export function targetRenameErrorKey(status) {
  if (status === 409) return "targets.rename.errDuplicate";
  if (status === 422) return "targets.rename.errEmptyName";
  if (status === 404) return "targets.rename.errGone";
  return null;
}

/**
 * Перенос ссылок на цель после успешного переименования (socket — PK,
 * миграция 004 каскадит scenarios/messages/logs на сервере; клиент обязан
 * перенести ЛОКАЛЬНЫЕ ссылки, иначе фильтры/выбор/черновики «повиснут» на
 * старом имени до перезагрузки страницы).
 *
 * Чистая функция: входы НЕ мутируются (ND-п.21) — возвращаются НОВЫЕ
 * Set/объект/массивы. Совпадение `oldSocket === newSocket` — естественный
 * no-op: подстановка тождественна, структуры всё равно новые.
 *
 * @param {{scenFilter?: string, trafficFilter?: string,
 *   selection?: Iterable<string>, drafts?: object, logs?: Array<object>}} refs
 *   текущие ссылки: фильтр вкладки «Сценарии», фильтр трафика, мультивыбор,
 *   черновики inline-правки, записи трафика
 * @param {string} oldSocket прежнее имя цели
 * @param {string} newSocket новое имя цели
 * @returns {{scenFilter: string, trafficFilter: string, selection: Set<string>,
 *   drafts: object, logs: Array<object>}} новые структуры с перенесёнными ссылками
 */
export function remapTargetRefs(refs, oldSocket, newSocket) {
  const src = refs || {};
  const swap = (value) => (value === oldSocket ? newSocket : value);
  const selection = new Set();
  for (const socket of src.selection || []) selection.add(swap(socket));
  const drafts = {};
  for (const [socket, draft] of Object.entries(src.drafts || {})) drafts[swap(socket)] = draft;
  const logs = (src.logs || []).map((log) =>
    log && log.socket === oldSocket ? { ...log, socket: newSocket } : log
  );
  return {
    scenFilter: swap(src.scenFilter ?? ""),
    trafficFilter: swap(src.trafficFilter ?? ""),
    selection,
    drafts,
    logs,
  };
}

/**
 * Нормализация идентификатора секции к сравниваемому виду (UX §6.4, FR-D-6).
 *
 * Нужна для guard'а «значение не изменилось — запрос НЕ отправляем»: сервер
 * отдаёт `section_id` числом (`3`), а `<select>` — строкой (`"3"`), поэтому
 * прямое сравнение дало бы ложный no-op-промах и лишний PUT.
 *
 * Все «пустые» представления (`""`, `null`, `undefined`) — ОДНО состояние
 * «без секции» и сводятся к `null`. `<option value="">` даёт `""`, а снятая
 * привязка в БД — `null`.
 *
 * @param {number|string|null|undefined} id
 * @returns {string|null}
 */
export function normSectionId(id) {
  if (id === "" || id === null || id === undefined) return null;
  return String(id);
}

/**
 * Очистка выбора от «мёртвых» socket'ов после перерисовки (FR-M-5, FR-M-6,
 * шаг 8 `loadTargetsView` — `02 §15.10`). Если выбор опустел, mass panel
 * скрывается вызывающим кодом.
 *
 * @param {Iterable<string>} selection текущий выбор (Set или массив socket'ов)
 * @param {Array<{socket: string}>} targets свежий список целей
 * @returns {Set<string>} НОВЫЙ Set: ни `selection`, ни `targets` не мутируются
 *   (ND-п.21)
 */
export function pruneSelection(selection, targets) {
  const alive = new Set((Array.isArray(targets) ? targets : []).map((target) => target?.socket));
  const pruned = new Set();
  for (const socket of selection || []) {
    if (alive.has(socket)) pruned.add(socket);
  }
  return pruned;
}

/**
 * Сравнение черновика inline-правки с эталоном (D-6, FR-M-14, PD-21, арх. §8.6).
 *
 * Нужен, чтобы `confirmDialog` о потере правок появлялся ТОЛЬКО при реальном
 * изменении: ложное срабатывание блокировало бы любую перерисовку (ND-п.22).
 *
 * @param {{url_match?: *, method?: *}} draft значения из DOM (`captureDrafts`)
 * @param {{url_match?: *, method?: *}} baseline серверная строка
 *   (`state.targetsByName[socket]`)
 * @returns {object} только ИЗМЕНЁННЫЕ поля; пустой объект, если правок нет.
 *   Поля, отсутствующие в `draft`, не сравниваются вовсе.
 *
 * Нормализация `null` ↔ `""` для `method` — задача вызывающего кода
 * (`captureDrafts` в `targets.js`): здесь сравнение строгое, без DOM-семантики.
 */
export function diffDraft(draft, baseline) {
  const current = draft || {};
  const reference = baseline || {};
  const changed = {};
  for (const field of DRAFT_FIELDS) {
    if (!(field in current)) continue;
    if (current[field] !== reference[field]) changed[field] = current[field];
  }
  return changed;
}

/**
 * Перестановка элемента списка порядка секций (FR-S-13, `PUT /api/sections/reorder`).
 *
 * @param {Array<number>} order текущий список id секций
 * @param {number} index позиция перемещаемого элемента
 * @param {number} delta смещение (`-1` — вверх, `1` — вниз)
 * @returns {Array<number>} НОВЫЙ массив. На границах (первый вверх / последний
 *   вниз) и при выходе `index` за пределы — массив БЕЗ изменений (ND-п.22):
 *   кнопки `↑`/`↓` в крайних положениях запрос не отправляют.
 */
export function movedOrder(order, index, delta) {
  const list = Array.isArray(order) ? order.slice() : [];
  const target = index + delta;
  if (index < 0 || index >= list.length) return list;
  if (target < 0 || target >= list.length) return list;
  const [moved] = list.splice(index, 1);
  list.splice(target, 0, moved);
  return list;
}

/**
 * Плоский список секций → дерево в порядке DFS для рендера (2.4.0, вложенные
 * секции). Порядок сиблингов — `(order_index, id)`, как раньше; дети идут
 * сразу после родителя. Устойчив к рассинхрону: секция с несуществующим
 * `parent_id` (или ссылкой на себя) считается корневой, а циклы обходятся
 * через `visited` — ни одна секция не теряется и обход не зацикливается.
 *
 * @param {Array<{id:number,name:string,order_index:number,parent_id?:number|null}>} sections
 * @returns {Array<object>} НОВЫЙ массив узлов `{...section, parent_id, depth,
 *   has_children, sibling_index, sibling_count}`; входы не мутируются.
 */
export function orderSectionsTree(sections) {
  const list = Array.isArray(sections) ? sections : [];
  const byId = new Map();
  for (const s of list) {
    if (s && s.id !== null && s.id !== undefined && !byId.has(s.id)) byId.set(s.id, s);
  }
  if (byId.size === 0) return [];

  const sortSiblings = (arr) => arr.slice().sort((a, b) => {
    const byOrder = (a?.order_index ?? 0) - (b?.order_index ?? 0);
    if (byOrder !== 0) return byOrder;
    return (a?.id ?? 0) - (b?.id ?? 0);
  });
  const childrenOf = new Map();
  const roots = [];
  for (const s of byId.values()) {
    const raw = s.parent_id === undefined ? null : s.parent_id;
    if (raw === null || raw === s.id || !byId.has(raw)) roots.push(s);
    else {
      if (!childrenOf.has(raw)) childrenOf.set(raw, []);
      childrenOf.get(raw).push(s);
    }
  }

  const nodes = [];
  const visited = new Set();
  const visit = (candidates, depth) => {
    const siblings = sortSiblings(candidates).filter((n) => !visited.has(n.id));
    siblings.forEach((section, index) => {
      if (visited.has(section.id)) return;
      visited.add(section.id);
      const raw = section.parent_id === undefined ? null : section.parent_id;
      const effectiveParent = raw !== null && raw !== section.id && byId.has(raw) ? raw : null;
      const kids = (childrenOf.get(section.id) || []).filter((c) => !visited.has(c.id));
      nodes.push({
        ...section,
        parent_id: effectiveParent,
        depth,
        has_children: kids.length > 0,
        sibling_index: index,
        sibling_count: siblings.length,
      });
      if (kids.length) visit(kids, depth + 1);
    });
  };
  visit(roots, 0);
  // Циклы без корня: обходим остаток как корневые (visited не даст зациклиться).
  const rest = sortSiblings([...byId.values()].filter((s) => !visited.has(s.id)));
  if (rest.length) visit(rest, 0);
  return nodes;
}

/**
 * Перемещение секции стрелкой среди СВОИХ сиблингов (2.4.0). Поддерево едет
 * целиком: в плоском DFS-порядке меняются местами соседние блоки. Возвращает
 * полную перестановку id (её ждёт `PUT .../reorder`) либо `null`, если секции
 * нет или она уже на краю своей группы.
 */
export function moveSectionInTree(sections, id, delta) {
  if (!Number.isInteger(delta) || delta === 0) return null;
  const nodes = orderSectionsTree(sections);
  const pos = nodes.findIndex((n) => n.id === id);
  if (pos < 0) return null;
  const node = nodes[pos];
  if (node.sibling_index + delta < 0 || node.sibling_index + delta >= node.sibling_count) return null;
  const blockEnd = (start) => {
    let end = start + 1;
    while (end < nodes.length && nodes[end].depth > nodes[start].depth) end += 1;
    return end;
  };
  const ids = nodes.map((n) => n.id);
  const curEnd = blockEnd(pos);
  if (delta < 0) {
    let prev = pos - 1;
    while (prev >= 0 && nodes[prev].depth > node.depth) prev -= 1;
    if (prev < 0 || nodes[prev].depth !== node.depth
        || nodes[prev].parent_id !== node.parent_id) return null;
    return [...ids.slice(0, prev), ...ids.slice(pos, curEnd), ...ids.slice(prev, pos), ...ids.slice(curEnd)];
  }
  const nextStart = curEnd;
  if (nextStart >= nodes.length) return null;
  const nextNode = nodes[nextStart];
  if (nextNode.depth !== node.depth || nextNode.parent_id !== node.parent_id) return null;
  const nextEnd = blockEnd(nextStart);
  return [...ids.slice(0, pos), ...ids.slice(nextStart, nextEnd), ...ids.slice(pos, curEnd), ...ids.slice(nextEnd)];
}

/**
 * Кандидаты в родители для селекта переименования: дерево без секции
 * `excludeId` и всего её поддерева (защита от цикла на клиенте; сервер
 * проверяет то же самое). `excludeId == null` → все секции.
 */
export function sectionParentCandidates(sections, excludeId) {
  const nodes = orderSectionsTree(sections);
  if (excludeId === null || excludeId === undefined) return nodes;
  const pos = nodes.findIndex((n) => n.id === excludeId);
  if (pos < 0) return nodes;
  const depth = nodes[pos].depth;
  let end = pos + 1;
  while (end < nodes.length && nodes[end].depth > depth) end += 1;
  return [...nodes.slice(0, pos), ...nodes.slice(end)];
}

/**
 * Группировка целей по секциям для рендера N+1 `<tbody data-section-id>`
 * (FR-S-3, FR-S-12, И-11, арх. §9.7).
 *
 * @param {Array<object>} targets цели в серверном порядке (`ORDER BY socket`)
 * @param {Array<{id:number,name:string,order_index:number}>} sections секции
 * @param {{key: string|null, dir: "asc"|"desc"}|null} [sort] состояние сортировки;
 *   при `key === null` (или отсутствии `sort`) сохраняется ИСХОДНЫЙ порядок
 *   внутри группы — это серверный `ORDER BY socket` (FR-O-5, ND-п.13)
 * @param {string} [lang] локаль для компаратора
 * @returns {Array<{id: number|null, name: string|null, items: object[]}>}
 *   порядок групп = `order_index` (при равенстве — `id`); группа «Без секции»
 *   (`id: null`) — ВСЕГДА последняя и присутствует ВСЕГДА, если секций больше
 *   нуля, даже когда `items` пуст (FR-S-3(а)).
 *
 * Цель, чей `section_id` отсутствует в списке секций, попадает в «Без секции» —
 * устойчивость к рассинхрону двух запросов (ND-п.13).
 *
 * При `sections.length === 0` возвращается ОДИН элемент `{ id: null, name: null,
 * items }` — сигнал рендеру не рисовать заголовки групп: таблица остаётся
 * пиксель-в-пиксель прежней, 7 колонок (BR-20, AC-3).
 *
 * `name: null` у группы «Без секции» (а не локализованная строка): чистый модуль
 * не зависит от i18n, текст `targets.section.none` подставляет вызывающий код по
 * признаку `id === null` (арх. §9.7).
 *
 * Входы НЕ мутируются: списки `targets` и `sections` копируются до сортировки.
 */
export function groupTargetsBySection(targets, sections, sort = null, lang = "ru") {
  const list = Array.isArray(targets) ? targets : [];
  const key = sort && sort.key !== undefined ? sort.key : null;
  const dir = sort && sort.dir ? sort.dir : "asc";
  const within = (items) => (key === null ? items : sortGroupItems(items, key, dir, lang));

  if (!Array.isArray(sections) || sections.length === 0) {
    return [{ id: null, name: null, items: within(list.slice()) }];
  }

  const ordered = orderSectionsTree(sections);

  const byId = new Map();
  const groups = [];
  for (const section of ordered) {
    const group = {
      id: section.id,
      name: section.name,
      parent_id: section.parent_id,
      depth: section.depth,
      has_children: section.has_children,
      sibling_index: section.sibling_index,
      sibling_count: section.sibling_count,
      items: [],
    };
    byId.set(section.id, group);
    groups.push(group);
  }

  // «Без секции»: id === null и все «чужие» section_id (рассинхрон).
  const ungrouped = { id: null, name: null, items: [] };
  for (const target of list) {
    const group = byId.get(target?.section_id);
    (group === undefined ? ungrouped : group).items.push(target);
  }
  groups.push(ungrouped);

  for (const group of groups) group.items = within(group.items);
  return groups;
}

// ---------------------------------------------------------------------------
// Свёрнутость групп секций (2.5.0, зеркало scenarioSectionsCore.js)
// ---------------------------------------------------------------------------

/**
 * Ключ группы в множестве свёрнутых секций: `null`/`undefined`/`""` («Без
 * секции») → строка `"none"`, число/строка id → строка id.
 *
 * @param {number|string|null|undefined} id
 * @returns {string}
 */
export function sectionCollapseKey(id) {
  if (id === "" || id === null || id === undefined) return "none";
  return String(id);
}

/**
 * Переключить свёрнутость группы — ЧИСТАЯ операция: возвращается НОВЫЙ Set,
 * вход не мутируется. Запись в `state.collapsedTargetSections` — у вызывающего.
 *
 * @param {Iterable<string>|null|undefined} collapsed
 * @param {number|string|null|undefined} id идентификатор секции (null — «Без секции»)
 * @returns {Set<string>}
 */
export function toggleCollapsed(collapsed, id) {
  const next = new Set(collapsed || []);
  const key = sectionCollapseKey(id);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
