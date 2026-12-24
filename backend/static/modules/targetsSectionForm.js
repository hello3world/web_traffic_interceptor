// backend/static/modules/targetsSectionForm.js
//
// Inline-форма создания секции целей (вынесена из targets.js в 2.4.0 по
// образцу targetsRename.js/targetsDnd.js: лимит Р-47 п.3 — targets.js ≤ 1500
// строк). Контракт модуля тот же: он НЕ импортирует targets.js; перерисовка
// `loadTargetsView` инжектируется через `initTargetsSectionForm(deps)`.
//
// Вложенные секции (2.4.0): в форме появился <select id="nsParent"> —
// родительская секция. Список опций строится из дерева `orderSectionsTree`
// с отступом по глубине; «Верхний уровень» = пустое значение (parent_id не
// отправляется, совместимость с прежним контрактом POST /api/sections).

import { state } from "./state.js";
import { t } from "./i18n.js";
import { $, toast } from "./utils.js";
import {
  orderSectionsTree, validateSectionName, sectionErrorKey, SECTION_NAME_MAX,
} from "./targetsCore.js";
import { createSection } from "./sections.js";
import { fillParentSelect } from "./sectionTreeUi.js";

// Инжектированная зависимость представления (объявлена `null`: случайный вызов
// до initTargetsSectionForm обязан упасть явно).
let loadTargetsView = null;

/**
 * Единственная точка настройки модуля. Вызывается из `targets.js` ровно один
 * раз, на уровне модуля (loadTargetsView там hoisted-`function`).
 *
 * @param {{loadTargetsView: () => Promise<void>}} deps
 * @throws {TypeError} если зависимость не передана
 */
export function initTargetsSectionForm(deps) {
  const reload = deps && deps.loadTargetsView;
  if (typeof reload !== "function") {
    throw new TypeError("initTargetsSectionForm(deps): требуется функция loadTargetsView");
  }
  loadTargetsView = reload;
}

/** Текст ошибки имени: `errTooLong` требует `{max}`, `errDuplicate` — `{name}`. */
function sectionNameError(key, name) {
  return t(key, { name, max: SECTION_NAME_MAX });
}

/**
 * Счётчик длины имени `N/60` (UX §4.2). Длина — по КОДОВЫМ ТОЧКАМ, как в
 * `validateSectionName`: 60 emoji = 60, а не 120.
 *
 * Р-49: `title` задаётся ТОЛЬКО здесь. `data-i18n-title` на `#nsCount`
 * недопустим — `applyStaticI18n()` вызывает `t(key)` БЕЗ параметров и оставил бы
 * в подсказке литералы «{n} из {max}».
 */
export function updateSectionNameCounter() {
  const input = $("#nsName");
  const count = $("#nsCount");
  if (!input || !count) return;
  const n = [...input.value].length;
  const over = n > SECTION_NAME_MAX;
  count.textContent = `${n}/${SECTION_NAME_MAX}`;
  count.classList.toggle("text-red-400", over);
  count.classList.toggle("font-medium", over);
  count.classList.toggle("text-slate-500", !over);
  count.setAttribute("title", t("targets.section.nameCounterTitle", { n, max: SECTION_NAME_MAX }));
}

/**
 * Пересобрать <select id="nsParent"> по текущему дереву `state.sections`.
 * `selectedParentId === undefined` — сохранить текущий выбор (перерисовка);
 * `null`/число — выбрать указанного родителя (открытие формы/сброс). Если
 * выбранной секции больше нет, `fillParentSelect` вернёт верхний уровень.
 *
 * @param {number|string|null} [selectedParentId]
 */
export function syncSectionParentSelect(selectedParentId) {
  const sel = $("#nsParent");
  if (!sel) return;
  const wanted = selectedParentId === undefined ? sel.value : selectedParentId;
  fillParentSelect(sel, orderSectionsTree(state.sections), wanted);
}

/** submitting: одна отправка, повторный клик и повторный Enter игнорируются (FR-M-18). */
function setSectionFormBusy(busy) {
  const btn = $("#nsAdd");
  if (btn) {
    btn.disabled = busy;
    btn.classList.toggle("opacity-60", busy);
    btn.classList.toggle("cursor-not-allowed", busy);
  }
  const input = $("#nsName");
  if (input) input.readOnly = busy;
  const parentSel = $("#nsParent");
  if (parentSel) parentSel.disabled = busy;
}

/** Скрыть форму, очистить поле и счётчик. Фокус НЕ трогает (порядок UX §4.3 success). */
function resetSectionForm() {
  const form = $("#newSectionForm");
  if (form) form.classList.add("hidden");
  const input = $("#nsName");
  if (input) input.value = "";
  setSectionFormBusy(false);
  updateSectionNameCounter();
  syncSectionParentSelect(null);
}

/** Закрыть форму и вернуть фокус на `#btnNewSection` (UX §4.2, §15.2 п.1). */
export function closeSectionForm() {
  resetSectionForm();
  const btn = $("#btnNewSection");
  if (btn) btn.focus();
}

/**
 * Открыть форму создания секции с предвыбранным родителем (кнопка `↳` в
 * заголовке секции, 2.4.0). Взаимное исключение с `#newTargetForm` — PD-18.
 *
 * @param {number|null} parentId родительская секция; `null` — верхний уровень
 */
export function openSectionFormUnder(parentId) {
  const ntForm = $("#newTargetForm");
  if (ntForm) ntForm.classList.add("hidden");
  const form = $("#newSectionForm");
  if (!form) return;
  form.classList.remove("hidden");
  // aria-label задаётся в JS: механизм `data-i18n-*` покрывает только
  // textContent, placeholder и title (UX §12.2, ключ targets.section.formTitle).
  form.setAttribute("aria-label", t("targets.section.formTitle"));
  const input = $("#nsName");
  if (input) input.value = "";
  setSectionFormBusy(false);
  updateSectionNameCounter();
  syncSectionParentSelect(parentId);
  form.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (input) input.focus();
}

/**
 * Открыть/закрыть inline-форму создания секции (UX §4.1, §15.2 п.1).
 * Взаимное исключение с `#newTargetForm` — PD-18, ставший нормой (§4.1): две
 * открытые формы с разными Enter-обработчиками — гарантированный источник ошибок.
 */
export function toggleSectionForm() {
  const form = $("#newSectionForm");
  if (!form) return;
  if (!form.classList.contains("hidden")) { closeSectionForm(); return; }
  const ntForm = $("#newTargetForm");
  if (ntForm) ntForm.classList.add("hidden");
  form.classList.remove("hidden");
  form.setAttribute("aria-label", t("targets.section.formTitle"));
  const input = $("#nsName");
  if (input) input.value = "";
  setSectionFormBusy(false);
  updateSectionNameCounter();
  syncSectionParentSelect(null);
  if (input) input.focus();
}

/**
 * Создание секции (UX §4.3, FR-S-4…FR-S-9, AC-4…AC-7).
 *
 * Три барьера ДО запроса: невалидное имя (`validateSectionName`), очевидный
 * дубль по `state.sections`, повторная отправка (`#nsAdd.disabled`). Ни один из
 * них НЕ отменяет серверную валидацию: 409/422 обрабатываются в catch (Р-29).
 * Родитель берётся из `#nsParent`; при 422 и заданном родителе показывается
 * `errParentInvalid` (имя уже прошло локальную проверку, а сырой detail не
 * разбирается — Р-29).
 */
export async function submitSectionForm() {
  const input = $("#nsName");
  const btn = $("#nsAdd");
  if (!input || !btn || btn.disabled) return;

  const { name, errorKey } = validateSectionName(input.value);
  if (errorKey) {
    // Запрос НЕ отправляется (FR-S-7). Форма открыта, значение сохранено,
    // фокус в поле + select() — новое имя можно ввести поверх (UX §4.3).
    toast(sectionNameError(errorKey, name), "err");
    input.focus();
    input.select();
    return;
  }
  // Локальная предпроверка дубля (UX §4.3 строка «409»): `lower(trim(name))`.
  // Сервер остаётся источником истины — состояние БД клиенту не подконтрольно.
  const lower = name.toLowerCase();
  if (state.sections.some((s) => String(s.name || "").trim().toLowerCase() === lower)) {
    toast(t("targets.section.errDuplicate", { name }), "err");
    input.focus();
    input.select();
    return;
  }

  const parentSel = $("#nsParent");
  let parentId = null;
  if (parentSel && parentSel.value !== "") {
    const parsed = Number(parentSel.value);
    if (!Number.isInteger(parsed) || !sectionByIdIsAlive(parsed)) {
      // Секцию-родителя удалили в другой вкладке (PD-23) — запрос не отправляем.
      toast(t("targets.section.errParentInvalid"), "err");
      input.focus();
      input.select();
      return;
    }
    parentId = parsed;
  }

  setSectionFormBusy(true);
  try {
    await createSection(name, parentId);
    toast(t("targets.section.created", { name }), "ok");
    // Порядок по UX §4.3 success: форма скрывается и очищается → таблица
    // перерисовывается → фокус на #btnNewSection (FR-S-9, MN-п.2). Фокус
    // выставляется ЯВНО после await: #btnNewSection лежит ВНЕ #targetsPanel,
    // поэтому шаг 2 loadTargetsView его не сохраняет и не ломает.
    resetSectionForm();
    await loadTargetsView();
    const back = $("#btnNewSection");
    if (back) back.focus();
  } catch (e) {
    // Р-29: классификация ТОЛЬКО по `status`, сырой `detail` не показывается.
    // `null` (сеть/500) → сообщение из api(); форма открыта, значение сохранено.
    const key = sectionErrorKey(e && e.status);
    let message;
    if (key === "targets.section.errEmptyName" && parentId !== null && e && e.status === 422) {
      message = t("targets.section.errParentInvalid");
    } else {
      message = key ? sectionNameError(key, name) : e.message;
    }
    toast(message, "err");
    setSectionFormBusy(false);
    input.focus();
    input.select();
  }
}

/** Есть ли ещё такая секция в локальном состоянии (защита от устаревшего списка). */
function sectionByIdIsAlive(id) {
  return state.sections.some((s) => s.id === id);
}
