/* ES module: форма правила преобразования — общий модуль редактора сценария.
 *
 * Вынесена из rules.js при консолидации моделей подмены: standalone-правил
 * больше нет, поэтому форма работает ТОЛЬКО в черновом режиме — submit
 * вызывает `onDraftSubmit(payload)` потребителя и НЕ обращается к API.
 * Единственный потребитель — модал-редактор сценария (scenarios.js).
 *
 * Чистая логика черновика (нормализация, перекрытия, бейджи) — rulesCore.js.
 */

import { t } from "./i18n.js";
import { el, esc, toast, dirOptions, prettyJSON, highlightJSON, autoResize } from "./utils.js";

/**
 * Форма добавления/правки правила.
 *
 * @param {string} socket цель сценария (попадает в payload; "" допустимо —
 *   цель выбирается в шапке модала, а валидация — на сохранении сценария)
 * @param {"ws"|"http"} kind тип цели: задаёт опции направления
 * @param {object|null} editRule правило черновика для правки; null = добавление
 * @param {Function|null} onCancel обработчик «Отмена» (только в режиме правки)
 * @param {Function} onDraftSubmit ОБЯЗАТЕЛЬНЫЙ callback черновика: получает
 *   payload в формате ScenarioRuleIn + socket. Без него форма не работает —
 *   серверного пути создания правил больше не существует.
 * @returns {HTMLFormElement} форма ещё не в DOM — caller вставляет её сам
 */
export function ruleForm(socket, kind = "ws", editRule = null, onCancel = null, onDraftSubmit = null) {
  const isEdit = !!editRule;
  const form = el("form", isEdit ? "space-y-2" : "space-y-2 pt-3 mt-2 border-t border-edge");
  form.innerHTML = `
    <div class="flex flex-wrap items-end gap-2">
      <div>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.type"))}</label>
        <select name="rule_type" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
          <option value="set_body">${esc(t("form.setBodyOpt"))}</option>
          <option value="set_path">${esc(t("form.setPathOpt"))}</option>
          <option value="set_key">${esc(t("form.setKeyOpt"))}</option>
          <option value="replace_value">${esc(t("form.replaceOpt"))}</option>
        </select>
      </div>
      <div>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.direction"))}</label>
        <select name="direction" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
          ${dirOptions(kind)}
        </select>
      </div>
      <div data-vtwrap>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.valueType"))}</label>
        <select name="value_type" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm">
          <option value="string">string</option>
          <option value="number">number</option>
          <option value="boolean">boolean</option>
          <option value="json">json</option>
        </select>
      </div>
      <button type="submit" class="px-3 py-1.5 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white text-sm">${esc(isEdit ? t("form.saveEdit") : t("form.add"))}</button>
      ${isEdit ? `<button type="button" data-cancel class="px-3 py-1.5 rounded bg-panel2 border border-edge hover:border-slate-500 text-sm text-slate-300">${esc(t("form.cancel"))}</button>` : ""}
    </div>
    <div data-fieldsrow class="hidden flex flex-wrap items-end gap-2">
      <div>
        <label class="block text-xs text-slate-500 mb-1" data-lbl>${esc(t("form.path"))}</label>
        <input name="match" placeholder="${esc(t("form.pathPh"))}" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm w-44" />
      </div>
      <div>
        <label class="block text-xs text-slate-500 mb-1">${esc(t("form.newValue"))}</label>
        <input name="new_value" placeholder="online" class="bg-panel border border-edge rounded px-2 py-1.5 text-sm w-44" />
      </div>
    </div>
    <div data-bodywrap class="w-full">
      <label class="block text-xs text-slate-500 mb-1">${esc(t("form.bodyJson"))}</label>
      <div class="json-editor-wrap">
        <pre aria-hidden="true"></pre>
        <textarea name="body_value" spellcheck="false" data-i18n-ph="form.bodyPh" placeholder='{"status":"online"}'></textarea>
      </div>
    </div>`;

  const typeSel = form.querySelector('[name="rule_type"]');
  const dirSel = form.querySelector('[name="direction"]');
  const lbl = form.querySelector("[data-lbl]");
  const fieldsRow = form.querySelector("[data-fieldsrow]");
  const bodyWrap = form.querySelector("[data-bodywrap]");
  const vtWrap = form.querySelector("[data-vtwrap]");
  const bodyTa = form.querySelector('[name="body_value"]');
  const bodyPre = form.querySelector(".json-editor-wrap pre");

  function syncBodyHighlight() {
    bodyPre.innerHTML = highlightJSON(bodyTa.value) + "\n";
    autoResize(bodyTa);
  }
  bodyTa.addEventListener("input", syncBodyHighlight);

  function syncVtWrap() {
    vtWrap.classList.toggle("hidden", typeSel.value === "set_body");
  }

  function syncFormType() {
    const rt = typeSel.value;
    if (rt === "set_body") {
      fieldsRow.classList.add("hidden");
      bodyWrap.classList.remove("hidden");
      // Блок стал видимым — пересчитать высоту редактора
      // (на скрытом элементе scrollHeight = 0, autoResize её не считает).
      syncBodyHighlight();
    } else {
      fieldsRow.classList.remove("hidden");
      bodyWrap.classList.add("hidden");
      if (rt === "set_key") {
        lbl.textContent = t("form.key");
        form.querySelector('[name="match"]').placeholder = "status";
      } else if (rt === "set_path") {
        lbl.textContent = t("form.path");
        form.querySelector('[name="match"]').placeholder = t("form.pathPh");
      } else {
        lbl.textContent = t("form.searchValue");
        form.querySelector('[name="match"]').placeholder = "online";
      }
    }
    syncVtWrap();
  }
  typeSel.addEventListener("change", syncFormType);

  if (isEdit) {
    typeSel.value = editRule.rule_type;
    dirSel.value = editRule.direction || "response";
    form.querySelector('[name="value_type"]').value = editRule.value_type || "string";
    if (editRule.rule_type === "set_body") {
      bodyTa.value = prettyJSON(String(editRule.new_value || ""));
    } else {
      form.querySelector('[name="match"]').value =
        editRule.rule_type === "replace_value" ? (editRule.match_value || "") : (editRule.match_key || "");
      form.querySelector('[name="new_value"]').value = editRule.new_value || "";
    }
  }
  syncFormType();
  syncBodyHighlight();
  // Форма ещё не в DOM (caller вставит её после return) — пересчитываем
  // высоту на следующем кадре, когда элемент уже примонтирован и видим.
  requestAnimationFrame(syncBodyHighlight);

  if (isEdit && onCancel) {
    form.querySelector("[data-cancel]").addEventListener("click", onCancel);
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const ruleType = fd.get("rule_type");
    const direction = fd.get("direction") || "response";
    const keepEnabled = isEdit ? !!editRule.enabled : true;
    let payload;
    if (ruleType === "set_body") {
      const bodyStr = (fd.get("body_value") || "").trim();
      if (!bodyStr) { toast(t("rule.fillFields"), "err"); return; }
      try { JSON.parse(bodyStr); } catch (err) {
        toast(t("rule.badJson", { err: err.message }), "err"); return;
      }
      payload = {
        socket, rule_type: "set_body", match_key: null, match_value: null,
        new_value: bodyStr, value_type: "json", direction, enabled: keepEnabled,
      };
    } else {
      const match = (fd.get("match") || "").trim();
      const newVal = fd.get("new_value");
      if (!match || newVal === "") { toast(t("rule.fillFields"), "err"); return; }
      payload = {
        socket, rule_type: ruleType,
        match_key: ruleType === "set_key" || ruleType === "set_path" ? match : null,
        match_value: ruleType === "replace_value" ? match : null,
        new_value: newVal, value_type: fd.get("value_type") || "string", direction, enabled: keepEnabled,
      };
    }
    // Черновой режим — единственный: правило уходит в локальный черновик
    // потребителя (редактор сценария), никаких обращений к API.
    onDraftSubmit(payload);
  });
  return form;
}