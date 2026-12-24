/* ES module: чистое ядро секций сценариев (2.2.0, образец targetsCore.js).
 *
 * DOM-free модуль БЕЗ импортов: не обращается к `document`/`window` и не
 * читает `localStorage`/`i18n` на уровне модуля, поэтому загружается в
 * `node --test` без полифилов (NFR-6). Всё внешнее инжектируется параметрами.
 *
 * i18n-правило (BR-21): модуль возвращает КЛЮЧИ словаря, а не тексты.
 * Toast, перерисовка и возврат фокуса здесь НЕ живут — это scenarioSections.js.
 */

/**
 * Плоский список секций → дерево в порядке DFS (2.4.0, вложенные секции).
 * Дубликат `orderSectionsTree` из targetsCore.js: модуль обязан оставаться
 * без импортов (NFR-6), поэтому алгоритм продублирован, а не импортирован.
 * Порядок сиблингов — `(order_index, id)`; дети идут сразу после родителя.
 * Секция с несуществующим `parent_id` (или ссылкой на себя) считается корневой,
 * циклы обходятся через `visited` — ни одна секция не теряется.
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
 * Группировка сценариев по секциям для рендера N+1 групп
 * (зеркало `groupTargetsBySection` без клиентской сортировки: у вкладки
 * «Сценарии» сортировки колонок нет, порядок внутри группы = порядок API).
 * С 2.4.0 группы идут в DFS-порядке дерева секций и несут метаданные
 * вложенности (`parent_id`, `depth`, `has_children`, `sibling_index`,
 * `sibling_count`) для отступов, стрелок и сворачивания поддеревьев.
 *
 * @param {Array<object>} scenarios сценарии в серверном порядке
 * @param {Array<{id:number,name:string,order_index:number,parent_id?:number|null}>} sections секции
 * @returns {Array<{id: number|null, name: string|null, items: object[]}>}
 *   порядок групп = DFS дерева (`order_index`, при равенстве — `id`);
 *   группа «Без секции» (`id: null`) — ВСЕГДА последняя и присутствует ВСЕГДА,
 *   если секций больше нуля, даже когда `items` пуст.
 *
 * Сценарий, чей `section_id` отсутствует в списке секций, попадает в «Без
 * секции» — устойчивость к рассинхрону двух запросов (образец ND-п.13).
 *
 * При `sections.length === 0` возвращается ОДИН элемент `{ id: null, name:
 * null, items }` — сигнал рендеру не рисовать заголовки групп: список остаётся
 * прежним (плоский, без ручек ⠿).
 *
 * `name: null` у группы «Без секции» (а не локализованная строка): чистый
 * модуль не зависит от i18n, текст `targets.section.none` подставляет
 * вызывающий код по признаку `id === null`.
 *
 * Входы НЕ мутируются: списки копируются до сортировки.
 */
export function groupScenariosBySection(scenarios, sections) {
  const list = Array.isArray(scenarios) ? scenarios : [];

  if (!Array.isArray(sections) || sections.length === 0) {
    return [{ id: null, name: null, items: list.slice() }];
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

  // «Без секции»: section_id === null/undefined и все «чужие» id (рассинхрон).
  const ungrouped = { id: null, name: null, items: [] };
  for (const scenario of list) {
    const group = byId.get(scenario?.section_id);
    (group === undefined ? ungrouped : group).items.push(scenario);
  }
  groups.push(ungrouped);
  return groups;
}

/**
 * Классификация ошибки ПЕРЕМЕЩЕНИЯ сценария по HTTP-статусу
 * (зеркало `moveErrorKey` из targetsCore.js, принцип Р-46: один статус на
 * разных эндпоинтах значит разное).
 *
 * Вход — ТОЛЬКО `err.status`, без парсинга `err.message`: сырой `detail` не
 * показывается. Возвращается КЛЮЧ словаря, а не текст (BR-21).
 *
 * `null` = «готового ключа нет» (сеть / 500): вызывающий код показывает
 * `err.message` и перерисовывает список — фактическое состояние сервера
 * важнее догадки (PD-23).
 *
 * @param {number|undefined} status
 * @returns {string|null} ключ i18n либо `null`
 */
export function scenarioMoveErrorKey(status) {
  // 404 `scenario not found`: сценарий исчез (удалён в другой вкладке).
  if (status === 404) return "scen.section.moveErrGone";
  // 422 `section not found`: секцию удалили, пока шёл drag (PD-23).
  if (status === 422) return "scen.section.moveErrNoSection";
  return null;
}

/**
 * Ключ группы в множестве свёрнутых секций: `null`/`undefined`/`""` («Без
 * секции») → строка `"none"`, число/строка id → строка id. Единый вид ключа
 * позволяет хранить свёрнутость и числовых секций, и группы «Без секции» в
 * одном Set (образец normSectionId из targetsCore.js).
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
 * вход не мутируется. Запись в `state.collapsedScenarioSections` выполняет
 * вызывающий код.
 *
 * @param {Iterable<string>|null|undefined} collapsed текущее множество ключей
 * @param {number|string|null|undefined} id идентификатор секции (null — «Без секции»)
 * @returns {Set<string>} новое множество с переключённым ключом `id`
 */
export function toggleCollapsed(collapsed, id) {
  const next = new Set(collapsed || []);
  const key = sectionCollapseKey(id);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}