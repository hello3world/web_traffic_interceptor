/* ES module: транспортный клиент API секций сценариев (2.2.0).
 *
 * Зеркало `sections.js` (транспорт секций целей) для эндпоинта
 * `/api/scenario-sections` (миграция 005, routers/scenario_sections.py).
 * Модуль — ТОЛЬКО транспорт: запрос, ответ, типизированная ошибка. Ни DOM,
 * ни уведомлений, ни перерисовки здесь нет: представление живёт в
 * `scenarioSections.js`, чистая логика — в `scenarioSectionsCore.js`.
 *
 * Импортируется только ./api.js: заголовок Authorization: Bearer проставляет
 * именно она (S-001). ./state.js не нужен — запись state.scenarioSections
 * выполняет вызывающий код. Чистые хелперы sectionById/sectionNameById из
 * sections.js GENERIC (принимают список параметром) и переиспользуются как
 * есть, без дублирования.
 */

import { api } from "./api.js";

/**
 * Типизированная ошибка API секций сценариев (образец SectionApiError).
 *
 * `status` — число (HTTP-статус) либо `undefined` при сетевом сбое.
 * Классификация — ТОЛЬКО по статусу через `sectionErrorKey` /
 * `scenarioMoveErrorKey`, никогда по тексту `message` (Р-29).
 */
export class ScenarioSectionApiError extends Error {
  /**
   * @param {string} message сообщение исходной ошибки, БЕЗ изменений
   * @param {number|undefined} status HTTP-статус либо undefined при сетевом сбое
   */
  constructor(message, status) {
    super(message);
    this.name = "ScenarioSectionApiError";
    this.status = status;
  }
}

/** Единая обёртка запроса: пробрасывает ошибку наверх (rethrow, не обработка). */
async function send(sectionRequest) {
  try {
    return await sectionRequest();
  } catch (err) {
    throw new ScenarioSectionApiError(err?.message, err?.status);
  }
}

/**
 * Форма секции сценариев в ответах API: ровно пять ключей (с 2.4.0 —
 * `parent_id`, миграция 006; образец sections). `parent_id === null` —
 * секция верхнего уровня.
 *
 * @typedef {{id: number, name: string, order_index: number, parent_id: number|null, created_at: string}} ScenarioSection
 */

/**
 * Список секций сценариев в серверном порядке `ORDER BY order_index, id`.
 * В `state.scenarioSections` НЕ пишет — присваивание делает вызывающий код.
 *
 * @returns {Promise<ScenarioSection[]>}
 */
export async function loadScenarioSections() {
  return send(() => api("/api/scenario-sections"));
}

/**
 * Создать секцию в конце списка. Отказы: 409 (дубль имени без учёта регистра
 * и пробелов по краям), 422 (пустое / длиннее 60 кодовых точек / управляющие
 * символы). Клиентская предпроверка серверную не отменяет.
 *
 * @param {string} name имя секции
 * @param {number|null} [parentId=null] родительская секция (2.4.0); `null` —
 *   верхний уровень (ключ `parent_id` не отправляется)
 * @returns {Promise<ScenarioSection>} созданная секция
 */
export async function createScenarioSection(name, parentId = null) {
  const body = parentId === null || parentId === undefined ? { name } : { name, parent_id: parentId };
  return send(() => api("/api/scenario-sections", { method: "POST", body: JSON.stringify(body) }));
}

/**
 * Переименовать/перенести секцию. `id` и `order_index` не меняются, привязки
 * сценариев сохраняются. Отказы: 404, 409, 422 (в т.ч. `422 parent section is
 * invalid` при цикле/чужом родителе).
 *
 * `parentId` — tri-state (2.4.0): `undefined` — не менять, `null` — на верхний
 * уровень, число — перенос в подсекцию.
 *
 * @param {number} id идентификатор секции
 * @param {string} name новое имя
 * @param {number|null} [parentId] новый родитель; `undefined` — не менять
 * @returns {Promise<ScenarioSection>} обновлённая секция
 */
export async function renameScenarioSection(id, name, parentId) {
  const body = { name };
  if (parentId !== undefined) body.parent_id = parentId;
  return send(() => api(`/api/scenario-sections/${id}`, { method: "PUT", body: JSON.stringify(body) }));
}

/**
 * Удалить секцию. Сценарии освобождаются (`section_id = NULL` по FK
 * `ON DELETE SET NULL`), сами сценарии и их правила НЕ удаляются,
 * `order_index` перенумеровывается подряд. Отказ: 404 `section not found`.
 *
 * @param {number} id идентификатор секции
 * @returns {Promise<{ok: boolean, released: number}>} число освобождённых
 *   сценариев нужно вызывающему коду для выбора текста уведомления
 */
export async function deleteScenarioSection(id) {
  return send(() => api(`/api/scenario-sections/${id}`, { method: "DELETE" }));
}

/**
 * Задать порядок секций одной перестановкой. `ids` ОБЯЗАН быть точной
 * перестановкой всех существующих `id` (иначе 422 `invalid section order`);
 * пустой массив при нуле секций — валиден (200 и `[]`).
 *
 * Новый порядок вычисляет вызывающий код (`movedOrder` из targetsCore.js).
 *
 * @param {number[]} ids перестановка идентификаторов всех секций
 * @returns {Promise<ScenarioSection[]>} полный список в новом порядке
 *   (клиент перерисовывается из ответа, отдельный GET не нужен — PD-22)
 */
export async function reorderScenarioSections(ids) {
  const order = Array.isArray(ids) ? ids : [];
  return send(() =>
    api("/api/scenario-sections/reorder", { method: "PUT", body: JSON.stringify({ order }) }),
  );
}