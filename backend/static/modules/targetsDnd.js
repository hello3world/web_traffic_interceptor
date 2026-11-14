/* ES module: drag-and-drop цели в секцию + клавиатурный мост (TASK-019).
 *
 * Нормативные источники: `01 §4.B` FR-D-1…FR-D-12, `02 §5` (полная
 * спецификация фидбека) и `02 §6.3` (клавиатурный путь), `03 §8.5` (механизмы
 * R1…R6 и 12-шаговая последовательность `drop`), `03 §8.8` (возврат фокуса),
 * `04 TSM-004` (нативный HTML5 API, 0 зависимостей).
 *
 * ---------------------------------------------------------------------------
 * КОНТРАКТ МОДУЛЯ (4 пункта — нарушать нельзя)
 * ---------------------------------------------------------------------------
 * 1. АЦИКЛИЧНОСТЬ (`03 §8.2`). Этот файл НЕ импортирует `./targets.js`. Две
 *    функции представления (`moveTargetToSection`, `loadTargetsView`)
 *    ИНЖЕКТИРУЮТСЯ через `initTargetsDnd(deps)` — тот же приём, что в TSM-013
 *    для `targetsMass.js` и в TSM-005 для `t`/`storage`. Ребро графа ровно
 *    одно: `targets.js → targetsDnd.js`.
 *
 * 2. `dragState` — ЯВНЫЙ ПАРАМЕТР (**Р-47 п.1**), а не `window`-глобал и не
 *    поле `state` (`03 §8.3`: «транзиентная механика HTML5 DnD, в глобальном
 *    контракте ей не место»). Владелец держателя — `targets.js`, он создаёт
 *    его через `createDndState()` и передаёт в каждый обработчик. Формально
 *    это объект-держатель `{dragState, pendingRerender}`, а не голая
 *    переменная: `dragend` обязан ОБНУЛИТЬ состояние (R4), а параметр
 *    по значению сделать это не может — мутация видна только владельцу
 *    держателя. Ни `window`, ни `state.js` не расширяются.
 *
 * 3. ОЧИСТКА — ТОЛЬКО В `dragend` (**R4**, `03 §8.5`, `02 §5.6`). `Esc`
 *    прерывает перетаскивание БЕЗ события `drop`, а `dragend` гарантированно
 *    срабатывает на источнике в конце любого drag, включая отмену. В `drop` —
 *    только прикладное действие; дублировать cleanup в `drop`/`dragleave`
 *    запрещено.
 *
 * 4. ПЕРЕРИСОВКА ВО ВРЕМЯ DRAG ЗАПРЕЩЕНА (**R6**, правило архитектора).
 *    `loadTargetsView()` обязан спросить `isDragging(st)` и при активном drag
 *    лишь выставить `st.pendingRerender = true`; фактическая перерисовка
 *    выполняется в `dragend` после обнуления `dragState`. Причина: полная
 *    перерисовка панели уничтожает узел-источник drag, и поведение
 *    браузера при этом не определено спецификацией (Chrome отменяет drag без
 *    `dragend`, Firefox продолжает тащить «призрак» несуществующего узла).
 *    Источники перерисовки реальны: live-канал WebSocket (`ws.py`), вторая
 *    вкладка, фоновый `loadTargets()` из `init()`.
 */

import { state } from "./state.js";
import { t } from "./i18n.js";
import { cssEsc, esc } from "./utils.js";
import { normSectionId } from "./targetsCore.js";
import { sectionNameById } from "./sections.js";

// Инжектируемое представление (п.1 контракта). Объявлены `null`, а не
// заглушками: случайный вызов до `initTargetsDnd` обязан упасть явно, а не
// молча «переместить цель в никуда».
let moveTargetToSection = null;
let loadTargetsView = null;

/**
 * Внедрение зависимостей представления. Вызывается ОДИН раз из `targets.js`
 * на уровне модуля, до любого пользовательского действия.
 *
 * @param {{moveTargetToSection: Function, loadTargetsView: Function}} deps
 */
export function initTargetsDnd(deps) {
  const mover = deps && deps.moveTargetToSection;
  const reload = deps && deps.loadTargetsView;
  if (typeof mover !== "function" || typeof reload !== "function") {
    throw new TypeError(
      "initTargetsDnd(deps): требуются функции moveTargetToSection и loadTargetsView (Р-47 п.1)");
  }
  moveTargetToSection = mover;
  loadTargetsView = reload;
}

// ---------------------------------------------------------------------------
// Разметка DnD-аффорданса (UX §5.1, §6.3)
// ---------------------------------------------------------------------------
// Разметка ручки и sr-only подсказки живёт ЗДЕСЬ, а не в `targets.js`, по двум
// причинам. (1) Связность: оба узла — DOM самого перетаскивания, их
// спецификация (§5.1 и §6.3) описывает ровно этот модуль. (2) Лимит **Р-47
// п.3**: `targets.js` MUST NOT превышать 1500 строк, а после TASK-018 и
// извлечения TSM-013 в нём было 1495. Список из 14 классов §5.1 и sr-only
// подсказка добавили бы ~10 строк, то есть пробили бы лимит и потребовали бы
// нового извлечения; вынос оставил 1496 из 1500.

/**
 * Классы ручки — ДОСЛОВНО по UX §5.1, список нормативный (менять нельзя).
 * `select-none` из прежней заглушки (Р-19) УБРАН: §5.1 его не содержит, а
 * запрет выделения текста на иконке 20×20px ничего не даёт (§5.1 «Размер»).
 */
const DRAG_HANDLE_CLS = "wti-drag-handle inline-flex items-center justify-center w-5 h-5 -ml-1 mr-1 align-middle rounded text-slate-600 cursor-grab active:cursor-grabbing hover:text-slate-300 hover:bg-panel2 focus-visible:ring-1 focus-visible:ring-emerald-500/70 focus-visible:text-slate-200";

/**
 * HTML ручки перетаскивания строки цели (UX §5.1, FR-D-1…FR-D-3, AC-33/AC-34).
 *
 * `draggable="true"` — ТОЛЬКО на ручке, NEVER на `<tr>` (§5.2, PD-11):
 * draggable-предок ломает выделение текста в inline-`<input>` «URL содержит»
 * и перетаскивание каретки внутри него.
 *
 * `role="button"` + `tabindex="0"` дают достижимость Tab (FR-D-1). Enter/Space
 * при этом НЕ выполняют перемещение — FR-D-1 прямо это запрещает, — а переводят
 * фокус на `<select data-section>` той же строки (`onKeydown`, §6.3). Имя из
 * `aria-label` объявляет действие, `aria-describedby` — его клавиатурный
 * эквивалент, поэтому «мёртвого фокуса» не возникает (§6.3, таблица «Почему так»).
 *
 * @param {string} socket идентификатор цели; содержит `/` и `.` → `esc()`
 * @returns {string} фрагмент `<span>`; вставляется в ячейку «Название» ПЕРЕД
 *   badge имени цели (§5.1 «Размещение»)
 */
export function dragHandleHtml(socket) {
  // Одно и то же значение в `title` (hover) и `aria-label` (скринридер):
  // текстовое содержимое узла — символ U+283F BRAILLE PATTERN DOTS-123456,
  // который сам по себе доступным именем не является. Конкатенация на клиенте
  // запрещена (BR-21) — `{socket}` подставляет словарь.
  const label = esc(t("targets.section.dragHandleTitle", { socket }));
  return `<span class="${DRAG_HANDLE_CLS}" data-drag-handle="${esc(socket)}" role="button" tabindex="0" draggable="true" title="${label}" aria-label="${label}" aria-describedby="wti-drag-kbd-hint">\u283f</span>`;
}

/**
 * Визуально скрытая подсказка клавиатурного пути — ЕДИНСТВЕННАЯ на таблицу,
 * в конце `#targetsPanel` (UX §6.3, §15.10 шаг 12). На неё ссылаются
 * `aria-describedby` всех ручек (§15.7).
 *
 * Узел пересоздаётся при каждой перерисовке вместе с ручками: пережить
 * `innerHTML = ""` он не может, а «висячая» ссылка хуже лишнего `createElement`.
 * Сборка через `createElement` + `textContent`, а не строкой: парсинг разметки
 * здесь не нужен, перевод берётся из словаря ЦЕЛИКОМ (BR-21).
 *
 * Класс `sr-only` — утилита вендорного Tailwind: отдельный CSS-блок НЕ
 * добавляется (UX §15.1, примечание 1); fallback из §6.3 нужен, только если
 * утилита не сгенерировалась (проверка — `clip: rect(0,0,0,0)` в DevTools).
 *
 * @param {HTMLElement} panel `#targetsPanel` с уже отрисованной таблицей
 */
export function appendKbdHint(panel) {
  const hint = document.createElement("div");
  hint.id = "wti-drag-kbd-hint";
  hint.className = "sr-only";
  hint.textContent = t("targets.section.dragKbdHint");
  panel.appendChild(hint);
}

/**
 * Держатель транзиентного состояния DnD (п.2 контракта, `03 §8.3`).
 *
 * `dragState` — `{socket, tr, fromSectionId}` или `null`. `fromSectionId`
 * хранится числом/`null` (не строкой из `data-section-id`), чтобы сравнение в
 * `drop` шло через `normSectionId` с обеих сторон: `normSectionId` возвращает
 * СТРОКУ, и сравнение `String === Number` всегда дало бы `false` — ровно этот
 * дефект гейт Волны 9 нашёл в `deleteSectionFlow`.
 *
 * @returns {{dragState: null|{socket: string, tr: Element, fromSectionId: number|null},
 *            pendingRerender: boolean}}
 */
export function createDndState() {
  return { dragState: null, pendingRerender: false };
}

/** Активно ли перетаскивание прямо сейчас (R6: единственный вопрос `loadTargetsView`). */
export function isDragging(st) {
  return !!(st && st.dragState);
}

// ---------------------------------------------------------------------------
// Подсветка зон-приёмников (UX §5.4, §5.5, FR-D-3)
// ---------------------------------------------------------------------------

/**
 * Снять подсветку со ВСЕХ групп и скрыть все подписи `drop-hint`.
 * Вызывается в `drop` (жест завершён — подсветка снимается мгновенно,
 * UX §5.6.1) и в `dragend` (FR-D-3: отмена перетаскивания).
 */
function clearHighlight(root) {
  if (!root) return;
  const lit = root.querySelectorAll("tbody.drop-target");
  for (const tb of lit) {
    tb.classList.remove("drop-target");
    const hint = tb.querySelector(".drop-hint");
    if (hint) hint.classList.add("hidden");
  }
}

/**
 * Подсветить РОВНО ОДНУ группу — ту, что под курсором (FR-D-3: «подсветить
 * все группы сразу = не показать ничего»).
 *
 * Подпись `drop-hint` обязательна: NFR-4 запрещает делать подсветку
 * единственным носителем информации, а браузерные `title`/`aria-label` во
 * время перетаскивания не показываются — значит, надёжен только видимый текст
 * (UX §5.4). Текст берётся из `state.sections` через `sectionNameById`, а не
 * из `data-section-name`: перерисовка могла сделать атрибут устаревшим, а
 * конкатенация строк на клиенте запрещена (BR-21).
 */
function highlight(root, tbody) {
  for (const tb of root.querySelectorAll("tbody.drop-target")) {
    if (tb === tbody) continue;
    tb.classList.remove("drop-target");
    const hint = tb.querySelector(".drop-hint");
    if (hint) hint.classList.add("hidden");
  }
  if (!tbody.classList.contains("drop-target")) tbody.classList.add("drop-target");
  const hint = tbody.querySelector(".drop-hint");
  if (!hint) return;
  const raw = tbody.getAttribute("data-section-id") || "";
  const id = raw === "" ? null : Number(raw);
  hint.textContent = id === null
    ? t("targets.section.dropHintNone")
    : t("targets.section.dropHint", {
      name: sectionNameById(state.sections, id, t("targets.section.none")),
    });
  hint.classList.remove("hidden");
  hint.classList.add("inline");
}

/** `tbody[data-section-id]` под курсором или `null` (вне зон-приёмников). */
function tbodyAt(e) {
  const tgt = e && e.target;
  if (!tgt || typeof tgt.closest !== "function") return null;
  return tgt.closest("tbody[data-section-id]");
}

/** `id` секции из `data-section-id`: `""` → `null` («Без секции», FR-D-4). */
function sectionIdOf(tbody) {
  const raw = tbody.getAttribute("data-section-id") || "";
  return raw === "" ? null : Number(raw);
}

// ---------------------------------------------------------------------------
// Обработчики событий. `st` — явный параметр в каждом (п.2 контракта).
// ---------------------------------------------------------------------------

/**
 * `dragstart` на ручке `⠿` — последовательность ДОСЛОВНО по UX §5.3 (7 шагов).
 * Все шаги синхронные: ни `await`, ни `setTimeout` в обработчике нет, поэтому
 * требование **R5** («`setDragImage` вызывается синхронно, асинхронный вызов
 * молча игнорируется») выполнено по построению.
 */
function onDragStart(e, st) {
  const tgt = e.target;
  const handle = tgt && typeof tgt.closest === "function"
    ? tgt.closest("[data-drag-handle]") : null;
  if (!handle) return;                     // тащат не ручку — событие не наше
  const socket = handle.getAttribute("data-drag-handle");
  const tr = handle.closest("tr[data-socket]");
  if (!socket || !tr) return;
  const tbody = tr.closest("tbody[data-section-id]");

  const dt = e.dataTransfer;
  if (dt) {
    // Шаг 1 (FR-D-2). Payload кладётся ТОЛЬКО для совместимости (внешние
    // drop-зоны, отладка) и НИКОГДА не читается в `dragover` — там он
    // недоступен по соображения безопасности (**R1**). Safari в приватном
    // режиме бросает на `setData` — глушим, на механику это не влияет.
    try { dt.setData("text/plain", socket); } catch { /* Safari private mode */ }
    // Шаг 2
    dt.effectAllowed = "move";
  }

  // Шаг 3 — источник истины для всех guard'ов (**R1**): данные держим в
  // `dragState`, а не в `dataTransfer`. `dragState === null` в `dragover`/
  // `drop` означает «перетаскивание пришло извне» (файл, текст из другого
  // приложения) → событие игнорируется (FR-D-2, AC-37).
  st.dragState = {
    socket,
    tr,
    fromSectionId: tbody ? sectionIdOf(tbody) : null,
  };

  // Шаг 4 (**R5**): тащим снимок ВСЕЙ строки, а не полупрозрачный глиф `⠿` —
  // иначе пользователь не понимает, ЧТО он тащит. Смещение (20, 14) ≈ позиция
  // курсора на ручке, чтобы снимок не «прыгал». Кастомный клон не создаётся.
  if (dt && typeof dt.setDragImage === "function") {
    try { dt.setDragImage(tr, 20, 14); } catch { /* не все браузеры */ }
  }

  // Шаги 5-6
  tr.classList.add("wti-dragging");
  document.body.classList.add("wti-drag-active");
  // Шаг 7: подсветка ставится ТОЛЬКО под курсором — здесь ничего не подсвечиваем.
}

/**
 * `dragover` — визуальный маркер drop-зоны (UX §5.4, FR-D-3, FR-D-9).
 *
 * Зона-приёмник = `<tbody>` группы ЦЕЛИКОМ: и `tr.grp-head`, и все строки, и
 * `tr.grp-empty` (PD-20). События всплывают от ячеек, поэтому обработчик
 * один — на стабильном контейнере (делегирование).
 */
function onDragOver(e, st, root) {
  if (!st.dragState) return;               // внешнее перетаскивание (AC-37)
  const tbody = tbodyAt(e);
  // Вне зон-приёмников (`thead`, тулбар, `#massPanel`, фон страницы, другая
  // вкладка) `preventDefault()` НЕ вызывается намеренно: тогда браузер сам
  // показывает системный курсор no-drop и не fires `drop` (FR-D-9, AC-35).
  // Задавать «нельзя бросить» CSS-классом бессмысленно — во время HTML5-drag
  // курсор полностью управляется браузером через `dropEffect` (**R3**).
  if (!tbody) return;
  e.preventDefault();                      // без этого `drop` не произойдёт вовсе
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";   // **R3**
  // **R1**: подсветка строится по локальному `dragState`, а не по данным
  // события, и появляется на первом же `dragover` над группой.
  highlight(root, tbody);
}

/**
 * `dragleave` — снятие подсветки при выходе за пределы группы (UX §5.5).
 *
 * **R2**: `dragleave` срабатывает на КАЖДОМ дочернем элементе (при переходе с
 * `<td>` на `<span>` внутри него). Без проверки `relatedTarget` подсветка
 * мигала бы при движении мыши внутри одной группы — самый заметный дефект
 * самодельного DnD. Счётчик `dragenter`/`dragleave` НЕ используется: при
 * вложенных `<tbody>` он менее надёжен (`03 §8.5` R2).
 */
function onDragLeave(e, st) {
  if (!st.dragState) return;
  const tbody = tbodyAt(e);
  if (!tbody) return;
  const to = e.relatedTarget;
  if (to && tbody.contains(to)) return;    // уход на потомка — подсветку НЕ снимаем
  tbody.classList.remove("drop-target");
  const hint = tbody.querySelector(".drop-hint");
  if (hint) hint.classList.add("hidden");
}

/**
 * `drop` — нормативная 12-шаговая последовательность `03 §8.5`.
 *
 * Шаги 1-6 выполнены здесь; шаги 7-12 (`.wti-pending`, `PUT`, toast,
 * перерисовка, снятие guard'а) делегируются `moveTargetToSection` — той же
 * функции, которую использует `<select data-section>` (TASK-017). Это не
 * экономия строк, а требование FR-D-8: «результат (API-вызыв, toast,
 * перерисовка, идемпотентность) MUST быть идентичен drop-у». Два разных
 * кода для одного действия неизбежно разъехались бы.
 */
function onDrop(e, st, root) {
  e.preventDefault();                                        // шаг 1
  if (!st.dragState) return;                                 // шаг 2 (AC-37)
  const tbody = tbodyAt(e);
  if (!tbody) return;                                        // FR-D-9: вне зон
  const { socket, fromSectionId } = st.dragState;             // шаг 3
  const targetSectionId = sectionIdOf(tbody);                 // шаг 4 ("" → null)
  // Жест завершён — подсветка снимается МГНОВЕННО, до ответа сервера
  // (UX §5.6.1). Очистка `dragState` здесь ЗАПРЕЩЕНА (**R4**): её делает
  // `dragend`, который срабатывает после `drop` в любом исходе.
  clearHighlight(root);
  // Шаг 5 (FR-D-6): цель уже в этой группе → no-op. Ни запроса, ни toast, ни
  // перерисовки. Сравниваются НОРМАЛИЗОВАННЫЕ значения: `fromSectionId` —
  // число из `state`, `targetSectionId` — из `data-атрибута` (строка→число).
  if (normSectionId(fromSectionId) === normSectionId(targetSectionId)) return;
  // Шаг 6 (FR-D-7): guard по `socket` и по занятой массовой панели.
  // `state.massBusy` проверяется именно здесь: §8.5 п.6 требует его для
  // `drop`, а внутри `moveTargetToSection` его нет (контракт TASK-017
  // сертифицирован Волной 8 и не меняется).
  if (state.busySockets.has(socket) || state.massBusy) return;
  // Шаги 7-12. `"handle"` — возврат фокуса на ручку `⠿` этой же строки, а не
  // на `<select>`: `03 §8.8` различает эти две ситуации.
  void moveTargetToSection(socket, targetSectionId, "handle");
}

/**
 * `dragend` — ЕДИНСТВЕННАЯ точка очистки (**R4**, UX §5.6).
 * Срабатывает всегда: и при успешном `drop`, и при `Esc`, и при drop вне зон.
 */
function onDragEnd(e, st, root) {
  const ds = st.dragState;
  if (ds && ds.tr) ds.tr.classList.remove("wti-dragging");
  // `body.wti-drag-active` снимается ОБЯЗАТЕЛЬНО: иначе hover строк останется
  // погашенным навсегда (CSS-блок 3, TASK-019 «Ограничения»).
  document.body.classList.remove("wti-drag-active");
  clearHighlight(root);
  st.dragState = null;
  // **R6**: перерисовка, запрошенная во время drag (WS-событие, вторая
  // вкладка), выполняется только сейчас — после обнуления `dragState`.
  if (st.pendingRerender) {
    st.pendingRerender = false;
    void loadTargetsView();
  }
}

/**
 * `keydown` на ручке — ВСПОМОГАТЕЛЬНЫЙ мост, а не клавиатурный drag.
 *
 * Норматив: **FR-D-1** («ручка … НЕ MUST выполнять действие по `Enter`/
 * `Space`; клавиатурный эквивалент — `<select>` в колонке «Секция», FR-D-8»)
 * и **`02 §6.3`**: `Enter`/`Space` переводит фокус на `<select data-section>`
 * этой же строки. Основной клавиатурный путь — сам `<select>` (Tab → стрелки
 * → выбор), он уже реализован и сертифицирован в TASK-017.
 *
 * Почему не эмуляция «взять → ↑/↓ → положить»: (а) она прямо противоречила бы
 * FR-D-1; (б) создала бы второй, параллельный механизм перемещения с
 * собственной семантикой ошибок; (в) «мёртвый фокус» (фокусируемый элемент,
 * который ничего не делает по Enter) — a11y-антипаттерн, и мост закрывает
 * именно его. Перемещение фокуса не меняет данные: ни запроса, ни toast, ни
 * мутации, поэтому FR-D-1 не нарушен.
 *
 * Скринридер озвучивает подсказку ДО того, как пользователь упрётся в тупик:
 * `aria-describedby="wti-drag-kbd-hint"` на ручке указывает на sr-only
 * элемент с текстом `targets.section.dragKbdHint`.
 */
function onKeydown(e, st) {
  const tgt = e.target;
  const handle = tgt && typeof tgt.closest === "function"
    ? tgt.closest("[data-drag-handle]") : null;
  if (!handle) return;
  // "Spacebar" — легаси-имя клавиши в старых браузерах.
  if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
  // Пробел не должен прокручивать страницу, а Enter — отправлять форму.
  e.preventDefault();
  const socket = handle.getAttribute("data-drag-handle");
  if (!socket) return;
  const tr = handle.closest("tr[data-socket]");
  // Колонки «Секция» может не быть при 0 секций — но тогда и ручка не
  // отрисована (FR-D-1/AC-33), поэтому ветка достижима только в гонке.
  const sel = tr && tr.querySelector(`select[data-section="${cssEsc(socket)}"]`);
  if (sel) sel.focus();
}

/**
 * Делегирование всех DnD-событий на СТАБИЛЬНЫЙ контейнер (экспорт §8.1).
 *
 * Корень — `#targetsPanel`, а не `<table>`: таблица уничтожается на каждой
 * полной перерисовке панели, и слушатели на ней пришлось бы
 * перевешивать каждый рендер, рискуя дублями. Панель же живёт всё время
 * жизни вкладки. Вызывается ОДИН раз из `targets.js`.
 *
 * `dragstart`/`dragover`/`dragleave`/`drop`/`dragend`/`keydown` — все
 * всплывают, поэтому делегирование покрывает и ручку, и любой `<tbody>`.
 *
 * @param {Element} root контейнер-делегат (`#targetsPanel`)
 * @param {object} st держатель из `createDndState()` (п.2 контракта)
 */
export function attachDragHandlers(root, st) {
  if (!root || typeof root.addEventListener !== "function" || !st) {
    throw new TypeError(
      "attachDragHandlers(root, st): нужен контейнер и держатель createDndState() (Р-47 п.1)");
  }
  root.addEventListener("dragstart", (e) => onDragStart(e, st));
  root.addEventListener("dragover", (e) => onDragOver(e, st, root));
  root.addEventListener("dragleave", (e) => onDragLeave(e, st));
  root.addEventListener("drop", (e) => onDrop(e, st, root));
  root.addEventListener("dragend", (e) => onDragEnd(e, st, root));
  root.addEventListener("keydown", (e) => onKeydown(e, st));
  return true;
}
