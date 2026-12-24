/* ES module: транспортный клиент API секций (арх. §8.1, §8.2, §8.7; TSM-005).
 *
 * Модуль — ТОЛЬКО транспорт: запрос, ответ, типизированная ошибка. Ни DOM, ни
 * всплывающих уведомлений, ни перерисовки вкладки здесь нет и не будет:
 * единственная альтернатива — зависимость от ./targets.js, а она замкнула бы
 * цикл targets ↔ sections (К-6, арх. §8.1 «Почему sections.js без …»).
 * Представление (уведомление, перерисовка, возврат фокуса) живёт в targets.js.
 *
 * Импортируется только ./api.js: заголовок Authorization: Bearer проставляет
 * именно она (S-001), поэтому отдельные запросы здесь его не повторяют.
 * ./state.js не нужен — оба чистых хелпера принимают список секций параметром,
 * а запись state.sections выполняет вызывающий код (UX §15.5.2 шаг 6).
 * ./targetsCore.js не нужен — классификацией ошибки занимается вызывающий код.
 */

import { api } from "./api.js";

/**
 * Типизированная ошибка API секций (арх. §8.7, К-1, Р-29).
 *
 * `api()` бросает обычный `Error`, у которого `message` — сырой текст `detail`
 * ответа, а `status` — HTTP-статус. Вызывающему коду нужен гарантированно
 * присутствующий `status`, чтобы классифицировать отказ через
 * `sectionErrorKey(status)` из `targetsCore.js`. Классификация идёт ТОЛЬКО по
 * статусу, никогда по тексту `message`: серверный `detail` — деталь реализации
 * (`routers/sections.py`), и её разбор на клиенте был бы хрупким.
 *
 * Значения `status`:
 *   - число — HTTP-статус ответа (409, 422, 404, 500, …);
 *   - `undefined` — ответа нет вовсе: `fetch` отклонился `TypeError` (сеть
 *     недоступна). Тогда `sectionErrorKey(undefined)` вернёт `null`, и
 *     вызывающий код покажет `message` как есть (PD-23, арх. §11.1 F4-F8).
 */
export class SectionApiError extends Error {
  /**
   * @param {string} message сообщение исходной ошибки, БЕЗ изменений
   * @param {number|undefined} status HTTP-статус либо undefined при сетевом сбое
   */
  constructor(message, status) {
    super(message);
    this.name = "SectionApiError";
    this.status = status;
  }
}

/**
 * Единая обёртка запроса: ПРОБРАСЫВАЕТ ошибку наверх в виде `SectionApiError`.
 *
 * Это повторный выброс (rethrow), а не обработка: модуль ошибку не глотает, не
 * интерпретирует и не показывает пользователю. `message` сохраняется дословно —
 * при `sectionErrorKey(status) === null` вызывающий код показывает именно его
 * (арх. §8.7, Р-29), поэтому любая правка текста здесь была бы видна в UI.
 *
 * Повторов запроса, кэша и задержек нет: их нет и в архитектуре (TASK-013,
 * «Ограничения и запреты»), а защита от двойного клика обеспечивается
 * идемпотентностью сервера (409) и флагами занятости в targets.js (арх. §11.3).
 *
 * @param {() => Promise<any>} sectionRequest фабрика одного запроса через api()
 * @returns {Promise<any>} разобранный ответ сервера
 */
async function send(sectionRequest) {
  try {
    return await sectionRequest();
  } catch (err) {
    throw new SectionApiError(err?.message, err?.status);
  }
}

/**
 * Форма секции в ответах API (арх. §4.1): ровно пять ключей (с 2.4.0 —
 * `parent_id`, миграция 006), `created_at` — ISO-строка (PY-п.4).
 * `parent_id === null` — секция верхнего уровня.
 *
 * @typedef {{id: number, name: string, order_index: number, parent_id: number|null, created_at: string}} Section
 */

/**
 * Список секций в серверном порядке `ORDER BY order_index, id` (FR-S-12, AC-22).
 *
 * Возвращает массив и НЕ пишет в `state.sections`: по нормативному потоку
 * (арх. §11.2, UX §15.5.2 шаги 5-6) присваивание делает вызывающий код — там же
 * три запроса вкладки собираются в `Promise.all` с единой точкой отказа
 * (TSM-006: сбой этого запроса фатален для вкладки «Цели»).
 *
 * @returns {Promise<Section[]>}
 */
export async function loadSections() {
  return send(() => api("/api/sections"));
}

/**
 * Создать секцию в конце списка (FR-S-8, AC-7).
 *
 * Серверные отказы: 409 — дубль имени без учёта регистра и пробелов по краям
 * (BR-10); 422 — имя пустое, длиннее 60 кодовых точек или содержит управляющие
 * символы (FR-S-6, К-5). Клиентская предпроверка (`validateSectionName`)
 * серверную не отменяет.
 *
 * @param {string} name имя секции
 * @param {number|null} [parentId=null] родительская секция (2.4.0); `null` —
 *   верхний уровень. Ключ `parent_id` не отправляется при `null`, чтобы запрос
 *   был совместим с прежним контрактом.
 * @returns {Promise<Section>} созданная секция
 */
export async function createSection(name, parentId = null) {
  const body = parentId === null || parentId === undefined ? { name } : { name, parent_id: parentId };
  return send(() => api("/api/sections", { method: "POST", body: JSON.stringify(body) }));
}

/**
 * Переименовать/перенести секцию (FR-S-10, AC-8). `id` и `order_index` не
 * меняются, привязки целей сохраняются (PY-п.17). Отказы: 404, 409, 422
 * (в т.ч. `422 parent section is invalid` при цикле/чужом родителе).
 *
 * `parentId` — tri-state (2.4.0): `undefined` — родитель НЕ меняется (ключ
 * `parent_id` не отправляется), `null` — секция на верхний уровень, число —
 * перенос в подсекцию.
 *
 * @param {number} id идентификатор секции
 * @param {string} name новое имя
 * @param {number|null} [parentId] новый родитель; `undefined` — не менять
 * @returns {Promise<Section>} обновлённая секция
 */
export async function renameSection(id, name, parentId) {
  const body = { name };
  if (parentId !== undefined) body.parent_id = parentId;
  return send(() => api(`/api/sections/${id}`, { method: "PUT", body: JSON.stringify(body) }));
}

/**
 * Удалить секцию (FR-S-11, PD-03, AC-10).
 *
 * Цели освобождаются (`section_id = NULL` по FK `ON DELETE SET NULL`), сами
 * цели и их правила НЕ удаляются, `order_index` перенумеровывается подряд
 * (PY-п.8, PY-п.13). Отказ: 404 `section not found`.
 *
 * Возвращает тело ответа `{"ok": true, "released": N}`, а не `undefined`:
 * число освобождённых целей нужно вызывающему коду, чтобы выбрать текст
 * уведомления — `targets.section.deletedReleased` с `{name}` и `{count}` при
 * N > 0 либо `targets.section.deletedEmpty` при N = 0 (FR-S-11, UX §4.5).
 *
 * @param {number} id идентификатор секции
 * @returns {Promise<{ok: boolean, released: number}>}
 */
export async function deleteSection(id) {
  return send(() => api(`/api/sections/${id}`, { method: "DELETE" }));
}

/**
 * Задать порядок секций одной перестановкой (FR-S-13, PD-04, AC-24).
 *
 * `ids` ОБЯЗАН быть точной перестановкой всех существующих `id`. Сервер
 * валидирует не пустоту массива, а его соответствие множеству `id` (AR-05),
 * поэтому дубль, неполный список, чужой `id` и пустой массив при N > 0 дают
 * 422 `invalid section order` (PY-п.16, случаи (б)-(г), (ж)). Пустой массив
 * при нуле секций — валидная перестановка пустого множества: 200 и `[]`
 * (случай (д)).
 *
 * Новый порядок вычисляет вызывающий код (`movedOrder` из `targetsCore.js`) —
 * транспорт его не придумывает и не хранит.
 *
 * @param {number[]} ids перестановка идентификаторов всех секций
 * @returns {Promise<Section[]>} полный список секций в новом порядке,
 *   с перенумерованными `order_index` 0..N-1 (клиент перерисовывается из
 *   ответа, отдельный запрос списка не нужен — PD-22)
 */
export async function reorderSections(ids) {
  const order = Array.isArray(ids) ? ids : [];
  return send(() =>
    api("/api/sections/reorder", { method: "PUT", body: JSON.stringify({ order }) }),
  );
}

/**
 * Найти секцию по `id` — чистый хелпер рендера: без сети, без DOM, без
 * обращения к глобальному состоянию (арх. §8.1).
 *
 * `id === null` и `id === undefined` — цель «Без секции» (BR-14): такой
 * секции в списке нет, поэтому результат `undefined`. Неизвестный `id`
 * (секцию удалили в другой вкладке, PD-23) даёт тот же результат.
 *
 * @param {Section[]|null|undefined} sections список секций
 * @param {number|null|undefined} id идентификатор секции
 * @returns {Section|undefined}
 */
export function sectionById(sections, id) {
  const list = Array.isArray(sections) ? sections : [];
  return list.find((section) => section?.id === id);
}

/**
 * Имя секции по `id` — чистый хелпер для заголовков групп (TASK-014) и
 * `<option>` формы цели (TASK-017).
 *
 * Возвращает `fallback`, если секция не найдена; вызывающий код передаёт туда
 * готовую локализованную метку «Без секции» (FR-S-3(а), BR-14, PD-21).
 * Значение по умолчанию — пустая строка, чтобы тип возврата оставался
 * `string` при любом входе.
 *
 * @param {Section[]|null|undefined} sections список секций (обычно
 *   `state.sections`)
 * @param {number|null|undefined} id идентификатор секции
 * @param {string} [fallback=""] чем заменить отсутствующее имя
 * @returns {string}
 */
export function sectionNameById(sections, id, fallback = "") {
  const found = sectionById(sections, id);
  return found ? found.name : fallback;
}
