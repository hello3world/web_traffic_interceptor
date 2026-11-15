/* ES module: чистая логика правил сценария (консолидация моделей подмены).
 *
 * DOM-free модуль с НУЛЁМ импортов (паттерн targetsCore.js / conflicts.js,
 * арх. §8.1): не обращается к `document`/`window`/`localStorage`/i18n на уровне
 * модуля, поэтому загружается в `node --test` без полифилов (NFR-6). Всё
 * внешнее инжектируется параметрами.
 *
 * Здесь живут: нормализация черновика правила, перенос диагностики при правке,
 * детекция перекрытия set_body → set_path, состояние бейджа match_count и
 * опции селекта шаблонов. DOM-форма правила — `ruleForm.js`, редактор сценария
 * и вкладка «Шаблоны» — потребители. Текстов здесь нет (BR-21): модуль
 * возвращает данные и ключи, перевод делает вызывающий код.
 */

/**
 * Ключ идентичности правила — зеркало серверного
 * `crud._restore_rule_counters`: (rule_type, match_key, match_value, direction).
 * whole-document PUT пересоздаёт строки scenario_rules, но счётчики совпадений
 * переносятся по этому ключу, а не по id. `null` нормализуется в "" — сервер
 * хранит NULL для неприменимых полей, клиент обязан сравнивать одинаково.
 *
 * Разделитель — U+0000: он не встречается в пользовательских значениях и не
 * даёт склеить разные ключи в один ("a","b" vs "a\u0000b").
 */
export function ruleIdentityKey(r) {
  return [
    r?.rule_type ?? "",
    r?.match_key ?? "",
    r?.match_value ?? "",
    r?.direction || "response",
  ].join("\u0000");
}

/**
 * Привести правило к полям черновика (формат ruleForm-payload / ScenarioRuleIn)
 * плюс диагностика. `match_count`/`last_match_at` СОХРАНЯЮТСЯ (R-Q6б): они нужны
 * бейджам строки, но в payload сохранения не попадают — сервер считает их сам.
 *
 * Правило без совпадений имеет match_count = 0, а не undefined: бейдж и
 * сортировка не должны зависеть от того, пришло поле с сервера или из формы.
 */
export function normalizeDraftRule(r) {
  const src = r || {};
  return {
    rule_type: src.rule_type,
    match_key: src.match_key ?? null,
    match_value: src.match_value ?? null,
    new_value: src.new_value ?? "",
    value_type: src.value_type || "string",
    direction: src.direction || "response",
    enabled: src.enabled !== false,
    match_count: Number(src.match_count) > 0 ? Number(src.match_count) : 0,
    last_match_at: src.last_match_at ?? null,
  };
}

/**
 * Правка правила черновика: диагностика переживает правку РОВНО тогда, когда
 * её сохранит сервер — то есть при неизменном ключе идентичности. Смена
 * типа/пути/значения/направления обнуляет счётчик (сервер начинает с нуля),
 * правка `new_value` или `enabled` — нет.
 *
 * Обнуление ВЫПОЛНЯЕТСЯ явно, а не «оставляем как есть»: payload формы
 * диагностики не несёт, но вызывающий код может передать и сам объект правила
 * — тогда stale-счётчик не должен пережить смену ключа идентичности.
 */
export function mergeDraftEdit(prev, payload) {
  const next = normalizeDraftRule(payload);
  const same = !!prev && ruleIdentityKey(prev) === ruleIdentityKey(next);
  next.match_count = same && Number(prev.match_count) > 0 ? Number(prev.match_count) : 0;
  next.last_match_at = same ? (prev.last_match_at ?? null) : null;
  return next;
}

/**
 * Черновик незакоммиченной формы правила (добавление/правка) — общий шаг
 * submit формы (ruleForm.js) и сохранения сценария (scenarios.js).
 *
 * Форма коммитит payload только по своему submit, а «💾 Сохранить» сценария
 * сериализует лишь editor.rules — без этого шага заполненная форма молча
 * терялась (регрессия 2.0.1). Вызывающий код прогоняет открытую форму через
 * ruleFormDraft ДО сериализации:
 *   { status: "empty" }   — форма не тронута, коммитить нечего (игнорируется);
 *   { status: "invalid", error, err? } — поля заполнены, но невалидны:
 *     сохранение блокируется; error — код "fillFields" | "badJson", перевод
 *     делает вызывающий код (BR-21);
 *   { status: "ok", payload } — payload формата ruleForm готов к коммиту.
 *
 * «Тронута» = любое поле ввода непусто (селекты сами по себе правило не
 * задают); форма правки существующего правила заполнена всегда. Валидация и
 * поля payload — паритет с прежним submit формы: match тримится, new_value
 * нет, тело set_body тримится и обязано быть валидным JSON.
 *
 * @param {object|null} fields сырые поля формы (readRuleFormFields): rule_type,
 *   direction, value_type, match, new_value, body_value
 * @param {object} [opts] socket — цель сценария; enabled — состояние правила
 *   для формы правки (добавление всегда enabled: true)
 */
export function ruleFormDraft(fields, { socket = "", enabled = true } = {}) {
  const f = fields || {};
  const ruleType = f.rule_type || "set_body";
  const direction = f.direction || "response";
  const match = String(f.match ?? "").trim();
  const newVal = f.new_value ?? "";
  const bodyStr = String(f.body_value ?? "").trim();
  if (!match && newVal === "" && !bodyStr) return { status: "empty" };
  if (ruleType === "set_body") {
    if (!bodyStr) return { status: "invalid", error: "fillFields" };
    try {
      JSON.parse(bodyStr);
    } catch (err) {
      return { status: "invalid", error: "badJson", err: err.message };
    }
    return {
      status: "ok",
      payload: {
        socket, rule_type: "set_body", match_key: null, match_value: null,
        new_value: bodyStr, value_type: "json", direction, enabled,
      },
    };
  }
  if (!match || newVal === "") return { status: "invalid", error: "fillFields" };
  return {
    status: "ok",
    payload: {
      socket, rule_type: ruleType,
      match_key: ruleType === "set_key" || ruleType === "set_path" ? match : null,
      match_value: ruleType === "replace_value" ? match : null,
      new_value: newVal, value_type: f.value_type || "string", direction, enabled,
    },
  };
}

/** Направления пересекаются: "both" перекрывает всё, иначе — точное совпадение. */
function dirsOverlap(d1, d2) {
  return d1 === "both" || d2 === "both" || d1 === d2;
}

/**
 * set_path перекрыт включённым set_body того же направления (X-2). В отличие
 * от прежнего `isOverridden` вкладки «Правила», socket НЕ сравнивается: все
 * правила черновика принадлежат одному сценарию, а сценарий — одной цели.
 */
export function isDraftOverridden(rule, rules) {
  if (!rule || rule.rule_type !== "set_path" || rule.enabled === false) return false;
  const dir = rule.direction || "response";
  return (Array.isArray(rules) ? rules : []).some(
    (b) => b && b.rule_type === "set_body" && b.enabled !== false && dirsOverlap(b.direction || "response", dir),
  );
}

/** Все перекрытые правила черновика — для banner конфликта и бейджей строк. */
export function draftOverriddenRules(rules) {
  const list = Array.isArray(rules) ? rules : [];
  return list.filter((r) => isDraftOverridden(r, list));
}

/**
 * Был ли по цели трафик (не считая событий открытия/закрытия соединения) —
 * признак «правило активно, но не сработало». Паритет с прежним ruleRow.
 */
export function hasTrafficForSocket(logs, socket) {
  if (!socket) return false;
  return (Array.isArray(logs) ? logs : []).some(
    (l) => l && l.socket === socket && l.event !== "connect" && l.event !== "disconnect",
  );
}

/**
 * Состояние бейджа диагностики строки правила — паритет с ruleRow прежней
 * вкладки «Правила»:
 *   disabled   → правило выключено (счётчик не показываем);
 *   overridden → перекрыто set_body (счётчик не показываем);
 *   matches    → есть совпадения: count + last_match_at;
 *   noMatches  → трафик по цели был, совпадений нет;
 *   active     → трафика ещё не было, правило ждёт.
 * Чистая функция: классы и тексты бейджа выбирает вызывающий код.
 */
export function ruleBadgeState(rule, { overridden = false, hasTraffic = false } = {}) {
  const r = rule || {};
  if (r.enabled === false) return { kind: "disabled" };
  if (overridden) return { kind: "overridden" };
  const count = Number(r.match_count) > 0 ? Number(r.match_count) : 0;
  if (count > 0) return { kind: "matches", count, last: r.last_match_at ?? null };
  if (hasTraffic) return { kind: "noMatches" };
  return { kind: "active" };
}

/**
 * Опции селекта «Подтянуть шаблон»: сначала шаблоны ЭТОЙ цели, затем шаблоны
 * без цели (паритет с прежней вкладкой «Правила»). Возвращает данные, а не HTML:
 * подпись «без цели» строит вызывающий код через t("rules.noTargetTag").
 *
 * @param {Array} messages сохранённые сообщения (state.messagesData)
 * @param {string} socket цель сценария; "" → только шаблоны без цели
 * @returns {Array<{id: number, name: string, noTarget: boolean}>}
 */
export function templateMessageOptions(messages, socket) {
  const list = Array.isArray(messages) ? messages : [];
  const exact = list.filter((m) => m && socket && m.socket === socket);
  const unassigned = list.filter((m) => m && !m.socket);
  return [
    ...exact.map((m) => ({ id: m.id, name: m.name, noTarget: false })),
    ...unassigned.map((m) => ({ id: m.id, name: m.name, noTarget: true })),
  ];
}