/* ES module: rule CRUD, form rendering, bulk actions. */

import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import {
  $, el, esc, toast, nameBadge, targetKind, dirLabel, dirOptions,
  confirmDialog, cssEsc, prettyJSON, highlightJSON, autoResize,
  ruleEditor, renderFieldsInto, countChanged, KIND_BADGE, KIND_LABEL, skeletonRows,
} from "./utils.js";
import { loadTargets } from "./targets.js";

// ---------------------------------------------------------------------------
// Загрузка правил
// ---------------------------------------------------------------------------
export async function loadRules() {
  const panel = $("#socketsPanel");
  panel.innerHTML = skeletonRows(3);
  try {
    const [rules, messages] = await Promise.all([
      api("/api/rules"),
      api("/api/messages"),
    ]);
    await loadTargets();
    state.rulesData = rules;
    state.messagesData = messages;
    renderRulesForSocket();
  } catch (e) {
    panel.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadRules()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}

// Показать настройки и правила только выбранной цели + список сообщений.
export function renderRulesForSocket() {
  const socket = state.ruleSocket;
  const panel = $("#socketsPanel");
  panel.innerHTML = "";
  if (!socket) {
    panel.appendChild(el("div", "text-slate-500 text-sm", t("rules.noTargets")));
    $("#ruleMsgEditor").classList.add("hidden");
    return;
  }
  panel.appendChild(
    rulesCard(
      socket,
      state.rulesData.filter((r) => r.socket === socket)
    )
  );

  // Список сохранённых сообщений для этой цели.
  const sel = $("#ruleMsgSelect");
  const exact = state.messagesData.filter((m) => m.socket === socket);
  const unassigned = state.messagesData.filter((m) => !m.socket);
  sel.innerHTML =
    `<option value="">${esc(t("rules.savedTemplateOpt"))}</option>` +
    exact.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("") +
    unassigned.map((m) => `<option value="${m.id}">${esc(m.name)} (${esc(t("rules.noTargetTag"))})</option>`).join("");
  sel.value = "";
  $("#ruleMsgEditor").classList.add("hidden");
}

// --- Редактор полей подтянутого сообщения во вкладке «Правила» ---
export function loadRuleMessage(id) {
  const m = state.messagesData.find((x) => String(x.id) === String(id));
  if (!m) {
    $("#ruleMsgEditor").classList.add("hidden");
    return;
  }
  try {
    ruleEditor.msg = m;
    ruleEditor.raw = JSON.parse(m.raw_json);
    ruleEditor.current = JSON.parse(m.edited_json);
    ruleEditor.rawFlat = flattenRuleEditor(ruleEditor.raw);
  } catch (e) {
    toast(t("gen.parseFail", { err: e.message }), "err");
    return;
  }
  $("#ruleMsgTitle").textContent = m.name;
  renderFieldsInto(ruleEditor, $("#ruleMsgFields"), $("#ruleMsgCount"));
  $("#ruleMsgEditor").classList.remove("hidden");
}

// Local flatten helper (avoids importing from utils at runtime for this specific use).
function flattenRuleEditor(obj, prefix = "", out = {}) {
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => {
      const p = `${prefix}[${i}]`;
      if (v && typeof v === "object") flattenRuleEditor(v, p, out);
      else out[p] = v;
    });
  } else if (obj && typeof obj === "object") {
    for (const k of Object.keys(obj)) {
      const p = prefix ? `${prefix}.${k}` : k;
      const v = obj[k];
      if (v && typeof v === "object") flattenRuleEditor(v, p, out);
      else out[p] = v;
    }
  } else if (prefix) {
    out[prefix] = obj;
  }
  return out;
}

export async function ruleMsgGenerate() {
  const m = ruleEditor.msg;
  if (!m) return;
  try {
    await api(`/api/messages/${m.id}`, {
      method: "PUT",
      body: JSON.stringify({ edited_json: JSON.stringify(ruleEditor.current) }),
    });
    const res = await api(`/api/messages/${m.id}/generate-rules?all=${state.genAllFields}`, { method: "POST" });
    if (res.created > 0) toast(t("gen.created", { n: res.created }));
    else toast(t("gen.noChanges"), "info");
    loadRules();
  } catch (e) {
    toast(e.message, "err");
  }
}

// Создать правило set_body: тело направления заменяется целиком указанным JSON.
export async function createBodyRule(socket, direction, obj) {
  if (!socket) {
    toast(t("gen.selectTarget"), "err");
    return false;
  }
  try {
    await api("/api/rules", {
      method: "POST",
      body: JSON.stringify({
        socket,
        rule_type: "set_body",
        match_key: null,
        match_value: null,
        new_value: JSON.stringify(obj),
        value_type: "json",
        direction: direction || "response",
        enabled: true,
      }),
    });
    toast(t("rule.bodyAdded"));
    return true;
  } catch (e) {
    toast(e.message, "err");
    return false;
  }
}

// Вкладка «Правила»: заменить всё тело по подтянутому шаблону.
export async function ruleMsgBody() {
  const m = ruleEditor.msg;
  if (!m) return;
  try {
    await api(`/api/messages/${m.id}`, {
      method: "PUT",
      body: JSON.stringify({ edited_json: JSON.stringify(ruleEditor.current) }),
    });
    if (await createBodyRule(m.socket, m.direction, ruleEditor.current)) loadRules();
  } catch (e) {
    toast(e.message, "err");
  }
}

// --- Проверка конфликта: set_body перекрывает set_path (X-2) ---
function isOverridden(rule, allRules) {
  if (rule.rule_type !== "set_path" || !rule.enabled) return false;
  const dirsOverlap = (d1, d2) => d1 === "both" || d2 === "both" || d1 === d2;
  return allRules.some(r =>
    r.rule_type === "set_body" && r.enabled && r.socket === rule.socket && dirsOverlap(r.direction, rule.direction)
  );
}

// --- Вкладка «Правила»: карточка со списком правил и формой добавления ---
function rulesCard(socket, rules) {
  const setting = state.settingsMap[socket];
  const kind = (setting && setting.kind) || "ws";
  const card = el("div", "bg-panel border border-edge rounded-lg");
  const content = el("div", "p-4 space-y-2");

  // Конфликт set_body → set_path (X-2)
  const overriddenRules = rules.filter(r => isOverridden(r, rules));
  if (overriddenRules.length > 0) {
    const banner = el("div", "flex flex-wrap items-center gap-2 bg-amber-500/10 border border-amber-500/40 rounded-md px-3 py-2 text-sm");
    banner.innerHTML = `
      <span class="text-amber-300" title="${esc(t("rule.conflictHint"))}">${esc(t("rule.conflictWarning"))}</span>
      <button data-disableoverridden class="ml-auto text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30">${esc(t("rule.disableOverridden"))}</button>`;
    banner.querySelector("[data-disableoverridden]").addEventListener("click", async () => {
      try {
        await Promise.all(overriddenRules.map(r =>
          api(`/api/rules/${r.id}`, { method: "PUT", body: JSON.stringify({ enabled: false }) })
        ));
        toast(t("rule.overriddenDisabled"), "info");
        loadRules();
      } catch (e) {
        toast(e.message, "err");
      }
    });
    content.appendChild(banner);
  }

  // Массовые действия (X-4)
  if (rules.length > 0) {
    const bulkBar = el("div", "flex items-center gap-2 pb-2 border-b border-edge");
    bulkBar.innerHTML = `
      <label class="flex items-center gap-1 text-xs text-slate-400 cursor-pointer">
        <input type="checkbox" class="accent-emerald-500 rule-select-all" /> ${esc(t("rule.selectAll"))}
      </label>
      <button data-bulk-enable disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rule.bulkEnable"))}</button>
      <button data-bulk-disable disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-amber-500 hover:text-amber-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rule.bulkDisable"))}</button>
      <button data-bulk-delete disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-red-500 hover:text-red-400 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rule.bulkDelete"))}</button>
      <span data-sel-count class="ml-auto text-xs text-emerald-300/90 tabular-nums hidden"></span>`;

    function updateSelCount() {
      const n = content.querySelectorAll(".rule-select-chk:checked").length;
      const cnt = bulkBar.querySelector("[data-sel-count]");
      const hasSel = n > 0;
      bulkBar.querySelector("[data-bulk-enable]").disabled = !hasSel;
      bulkBar.querySelector("[data-bulk-disable]").disabled = !hasSel;
      bulkBar.querySelector("[data-bulk-delete]").disabled = !hasSel;
      if (hasSel) { cnt.textContent = t("rule.selectedCount", { n }); cnt.classList.remove("hidden"); }
      else cnt.classList.add("hidden");
    }
    content.addEventListener("change", (e) => {
      if (e.target.classList && e.target.classList.contains("rule-select-chk")) updateSelCount();
    });

    const selectAllChk = bulkBar.querySelector(".rule-select-all");
    selectAllChk.addEventListener("change", () => {
      content.querySelectorAll(".rule-select-chk").forEach(chk => { chk.checked = selectAllChk.checked; });
      updateSelCount();
    });

    function getSelectedIds() {
      return Array.from(content.querySelectorAll(".rule-select-chk:checked")).map(chk => Number(chk.dataset.ruleId));
    }

    bulkBar.querySelector("[data-bulk-enable]").addEventListener("click", async () => {
      const ids = getSelectedIds();
      if (!ids.length) return;
      try {
        await Promise.all(ids.map(id =>
          api(`/api/rules/${id}`, { method: "PUT", body: JSON.stringify({ enabled: true }) })
        ));
        toast(t("rule.bulkEnabled", { n: ids.length }));
        loadRules();
      } catch (e) { toast(e.message, "err"); }
    });

    bulkBar.querySelector("[data-bulk-disable]").addEventListener("click", async () => {
      const ids = getSelectedIds();
      if (!ids.length) return;
      try {
        await Promise.all(ids.map(id =>
          api(`/api/rules/${id}`, { method: "PUT", body: JSON.stringify({ enabled: false }) })
        ));
        toast(t("rule.bulkDisabled", { n: ids.length }), "info");
        loadRules();
      } catch (e) { toast(e.message, "err"); }
    });

    bulkBar.querySelector("[data-bulk-delete]").addEventListener("click", async () => {
      const ids = getSelectedIds();
      if (!ids.length) return;
      if (!(await confirmDialog(t("rule.bulkDeleteConfirm", { n: ids.length })))) return;
      try {
        await Promise.all(ids.map(id =>
          api(`/api/rules/${id}`, { method: "DELETE" })
        ));
        toast(t("rule.bulkDeleted", { n: ids.length }));
        loadRules();
      } catch (e) { toast(e.message, "err"); }
    });

    content.appendChild(bulkBar);
  }

  if (rules.length === 0) {
    const emptyDiv = el("div", "text-slate-500 text-sm space-y-1");
    emptyDiv.innerHTML = `<div>${esc(t("empty.noRules"))}</div><div class="text-xs text-slate-600">${esc(t("empty.noRulesHint"))}</div>`;
    content.appendChild(emptyDiv);
  } else {
    const header = el("div", "flex items-center px-3 pb-1 text-[10px] uppercase tracking-wider text-slate-500");
    header.innerHTML = `<div class="ml-auto flex items-center gap-1">
      <span class="w-12 text-center">${esc(t("rule.statusCol"))}</span>
      <span class="w-7"></span>
      <span class="w-7"></span>
    </div>`;
    content.appendChild(header);
  }
  for (const r of rules) content.appendChild(ruleRow(r, isOverridden(r, rules)));
  content.appendChild(addRuleForm(socket, kind));
  card.appendChild(content);
  return card;
}

// Панель настроек правила (режим просмотра).
function ruleDetailView(rule) {
  const kind = targetKind(rule.socket);
  const wrap = el("div", "text-xs space-y-2");
  const rows = [];
  rows.push([t("rule.detailType"), `<code class="text-slate-200">${esc(rule.rule_type)}</code>`]);
  rows.push([t("rule.detailDirection"), `<span class="text-slate-200">${esc(dirLabel(rule.direction || "response", kind))}</span>`]);
  if (rule.rule_type === "set_key" || rule.rule_type === "set_path") {
    rows.push([t("rule.detailMatchKey"), `<code class="text-slate-200">${esc(rule.match_key)}</code>`]);
  } else if (rule.rule_type === "replace_value") {
    rows.push([t("rule.detailMatchValue"), `<code class="text-slate-200">${esc(rule.match_value)}</code>`]);
  }
  if (rule.rule_type !== "set_body") {
    rows.push([t("rule.detailNewValue"), `<code class="text-emerald-300">${esc(rule.new_value)}</code>`]);
  }
  rows.push([t("rule.detailValueType"), `<span class="text-slate-200">${esc(rule.value_type)}</span>`]);
  rows.push([t("rule.detailEnabled"), rule.enabled
    ? `<span class="text-emerald-300">${esc(t("rule.yes"))}</span>`
    : `<span class="text-slate-400">${esc(t("rule.no"))}</span>`]);
  if (rule.match_count > 0) {
    const last = rule.last_match_at ? " · " + esc(window.relativeTime(rule.last_match_at)) : "";
    rows.push([t("rule.detailMatches"), `<span class="text-slate-200">${rule.match_count}${last}</span>`]);
  }
  let html = `<div class="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1">`;
  for (const [k, v] of rows) html += `<div class="text-slate-500">${esc(k)}</div><div>${v}</div>`;
  html += `</div>`;
  if (rule.rule_type === "set_body") {
    html += `<div><div class="text-slate-500 mb-1">${esc(t("rule.detailBody"))}</div>` +
      `<pre class="bg-panel border border-edge rounded p-2 overflow-auto max-h-64 text-[11px] leading-relaxed">${highlightJSON(prettyJSON(String(rule.new_value || "")))}</pre></div>`;
  }
  wrap.innerHTML = html;
  return wrap;
}

function ruleRow(rule, overridden) {
  const kind = targetKind(rule.socket);
  const wrap = el("div", "");
  const row = el("div", "flex flex-wrap items-center gap-2 bg-panel2 border border-edge rounded-md px-3 py-2 text-sm cursor-pointer hover:border-slate-500 transition-colors");
  const rt = rule.rule_type;
  let tag, descr;
  if (rt === "set_key") {
    tag = "set_key";
    descr = `ключ <b class="text-slate-200">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (rt === "set_path") {
    tag = "set_path";
    descr = `путь <b class="text-slate-200 font-mono">${esc(rule.match_key)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  } else if (rt === "set_body") {
    tag = "set_body";
    const pretty = prettyJSON(String(rule.new_value || ""));
    const firstLine = pretty.split("\n")[0];
    const short = firstLine.length > 80 ? firstLine.slice(0, 80) + "…" : firstLine;
    descr = `${esc(t("rule.bodyDescr"))} <code class="text-emerald-300 font-mono text-xs bg-slate-900/50 rounded px-1.5 py-0.5" title="${esc(pretty)}">${esc(short)}</code>`;
  } else {
    tag = "replace";
    descr = `значение <b class="text-slate-200">${esc(rule.match_value)}</b> → <b class="text-emerald-300">${esc(rule.new_value)}</b>`;
  }
  const dir = rule.direction || "response";
  const dirBadge = `<span class="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 border border-orange-500/40 text-xs">${esc(dirLabel(dir, kind))}</span>`;
  const conflictBadge = overridden
    ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs" title="${esc(t("rule.conflictHint"))}">${esc(t("rule.overridden"))}</span>`
    : "";
  let statusBadge = "";
  if (!rule.enabled) {
    statusBadge = `<span class="px-1.5 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs">${esc(t("rule.disabledBadge"))}</span>`;
  } else if (overridden) {
    // перекрытые правила не показывают счётчик совпадений
  } else if (rule.match_count > 0) {
    const lastMatch = rule.last_match_at ? window.relativeTime(rule.last_match_at) : "";
    statusBadge = `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-xs">● ${rule.match_count} ${esc(t("rule.matches"))}${lastMatch ? " · " + esc(lastMatch) : ""}</span>`;
  } else {
    const hasTraffic = state.logs.some(l => l.socket === rule.socket && l.event !== "connect" && l.event !== "disconnect");
    if (hasTraffic) {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs" title="${esc(t("rule.whyUnchanged"))}">${esc(t("rule.noMatches"))}</span>`;
    } else {
      statusBadge = `<span class="px-1.5 py-0.5 rounded bg-slate-600/20 text-slate-400 border border-slate-600/40 text-xs">${esc(t("rule.activeBadge"))}</span>`;
    }
  }
  row.innerHTML = `
    <input type="checkbox" class="accent-emerald-500 rule-select-chk" data-rule-id="${rule.id}" />
    <span class="px-1.5 py-0.5 rounded bg-slate-700/50 text-slate-300 text-xs">${tag}</span>
    ${dirBadge}
    <span>${descr}</span>
    <span class="text-xs text-slate-500">(${esc(rule.value_type)})</span>
    ${conflictBadge}
    ${statusBadge}
    <div class="ml-auto flex items-center gap-1">
      <label class="flex items-center gap-1 text-xs text-slate-400 cursor-pointer w-12 justify-center">
        <input type="checkbox" class="accent-emerald-500" ${rule.enabled ? "checked" : ""} data-toggle="${rule.id}" /> ${esc(t("rule.on"))}
      </label>
      <button data-edit="${rule.id}" class="w-7 text-center text-sky-400/80 hover:text-sky-300 px-1" title="${esc(t("rule.editTitle"))}">✎</button>
      <button data-del="${rule.id}" class="w-7 text-center text-red-400/80 hover:text-red-400 px-1">✕</button>
    </div>`;

  const detail = el("div", "hidden bg-base/60 border border-edge rounded-md px-3 py-2");
  function showDetail(mode) {
    detail.innerHTML = "";
    detail.appendChild(mode === "edit"
      ? ruleForm(rule.socket, kind, rule, () => detail.classList.add("hidden"))
      : ruleDetailView(rule));
    detail.classList.remove("hidden");
  }
  row.addEventListener("click", (e) => {
    if (e.target.closest("input,button,select,label,a")) return;
    if (detail.classList.contains("hidden")) showDetail("view");
    else detail.classList.add("hidden");
  });
  row.querySelector(`[data-edit="${rule.id}"]`).addEventListener("click", (e) => {
    e.stopPropagation();
    showDetail("edit");
  });

  row.querySelector(`[data-toggle="${rule.id}"]`).addEventListener("change", async (e) => {
    try {
      await api(`/api/rules/${rule.id}`, { method: "PUT", body: JSON.stringify({ enabled: e.target.checked }) });
      toast(e.target.checked ? t("rule.enabled") : t("rule.disabled"), e.target.checked ? "ok" : "info");
    } catch (err) {
      toast(err.message, "err");
    }
  });
  row.querySelector(`[data-del="${rule.id}"]`).addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!(await confirmDialog(t("rule.deleteConfirm")))) return;
    try {
      await api(`/api/rules/${rule.id}`, { method: "DELETE" });
      wrap.remove();
      toast(t("rule.deleted"));
    } catch (err) {
      toast(err.message, "err");
    }
  });

  wrap.appendChild(row);
  wrap.appendChild(detail);
  return wrap;
}

// onDraftSubmit (опционально, TASK-08/PR-01): черновой режим — submit вызывает
// только callback потребителя, без запросов к /api/rules и loadRules().
// Без параметра поведение формы 1-в-1 прежнее.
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

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector('[type="submit"]');
    if (submitBtn.disabled) return;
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
    if (onDraftSubmit) {
      // Черновой режим (редактор сценария, UX §5.5): правило уходит только в
      // локальный черновик потребителя — никаких обращений к API.
      onDraftSubmit(payload);
      return;
    }
    submitBtn.disabled = true;
    try {
      if (isEdit) {
        await api(`/api/rules/${editRule.id}`, { method: "PUT", body: JSON.stringify(payload) });
        toast(t("rule.updated"));
      } else {
        await api("/api/rules", { method: "POST", body: JSON.stringify(payload) });
        toast(t("rule.added"));
      }
      loadRules();
    } catch (err) {
      toast(err.message, "err");
      submitBtn.disabled = false;
    }
  });
  return form;
}

// Форма добавления правила (внизу списка).
function addRuleForm(socket, kind = "ws") {
  return ruleForm(socket, kind, null, null);
}
