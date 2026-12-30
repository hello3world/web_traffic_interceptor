/* ES module: чистое ядро клонирования сценариев (2.6.0).
 *
 * DOM-free модуль БЕЗ импортов (NFR-6): не обращается к `document`/`window`,
 * не читает `i18n` — суффиксы имени инжектируются параметрами. Загружается в
 * `node --test` без полифилов. Toast, перерисовка и запросы живут в
 * `scenariosMass.js`.
 */

/**
 * Уникальное имя клона: `<sourceName><suffix>`, при конфликте —
 * `<sourceName><numberedSuffix(2)>`, `<sourceName><numberedSuffix(3)>`, …
 * Сравнение ТОЧНОЕ (как серверный `UNIQUE(name)`), без учёта регистра не
 * нормализуется. Входные данные не мутируются.
 *
 * @param {string} sourceName имя исходного сценария
 * @param {Iterable<string>} existingNames уже занятые имена (state.scenarios +
 *   клоны, созданные в этой же операции)
 * @param {string} suffix суффикс первого клона (значение i18n-ключа)
 * @param {(n: number) => string} numberedSuffix суффикс при коллизии для n ≥ 2
 * @returns {string} свободное имя клона
 */
export function cloneScenarioName(sourceName, existingNames, suffix, numberedSuffix) {
  const base = sourceName === null || sourceName === undefined ? "" : String(sourceName);
  const taken = new Set();
  for (const n of existingNames || []) {
    if (typeof n === "string") taken.add(n);
  }
  const first = `${base}${suffix === null || suffix === undefined ? "" : String(suffix)}`;
  if (!taken.has(first)) return first;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}${String(numberedSuffix(n))}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Маппинг `detail.rules` → payload правил для `POST /api/scenarios`
 * (ScenarioRuleIn): только 7 полей, диагностика (`id`, `order_index`,
 * `match_count`, `last_match_at`) отбрасывается. Порядок сохраняется по
 * `order_index` (стабильная сортировка). Входной массив не мутируется.
 *
 * @param {Array<object>} rules правила из `GET /api/scenarios/{id}`
 * @returns {Array<object>} массив правил в формате ScenarioRuleIn
 */
export function cloneRulesPayload(rules) {
  const list = Array.isArray(rules) ? rules.filter((r) => r && typeof r === "object") : [];
  list.sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0));
  return list.map((r) => ({
    rule_type: r.rule_type,
    match_key: r.match_key,
    match_value: r.match_value,
    new_value: r.new_value,
    value_type: r.value_type,
    direction: r.direction,
    enabled: r.enabled,
  }));
}

/**
 * Тело `POST /api/scenarios` для клона: те же description/socket/section_id,
 * что у исходного detail, переданное имя и правила без диагностики.
 *
 * @param {object} detail ответ `GET /api/scenarios/{id}`
 * @param {string} name уникальное имя клона
 * @returns {{name: string, description: string, socket: string,
 *   section_id: number|null, rules: Array<object>}}
 */
export function buildScenarioClonePayload(detail, name) {
  const d = detail || {};
  return {
    name: String(name ?? ""),
    description: d.description || "",
    socket: d.socket,
    section_id: d.section_id ?? null,
    rules: cloneRulesPayload(d.rules),
  };
}

/**
 * Прунинг выбора после перезагрузки списка: остаются только id, которые ещё
 * есть в `scenarios`. Возвращает НОВЫЙ Set, вход не мутируется.
 *
 * @param {Iterable<number>|null|undefined} selection текущий выбор
 * @param {Array<{id: number}>|null|undefined} scenarios актуальный список
 * @returns {Set<number>}
 */
export function pruneScenarioSelection(selection, scenarios) {
  const alive = new Set();
  for (const s of scenarios || []) {
    if (s && s.id !== null && s.id !== undefined) alive.add(s.id);
  }
  const next = new Set();
  for (const id of selection || []) {
    if (alive.has(id)) next.add(id);
  }
  return next;
}
