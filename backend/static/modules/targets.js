/* ES module: target CRUD, table rendering. */

import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import { $, el, esc, toast, nameBadge, confirmDialog, cssEsc, KIND_BADGE, KIND_LABEL, DEMO_BADGE, isDemoTarget, skeletonRows } from "./utils.js";
import { detectConflicts, buildConflictToast, buildConflictTooltip } from "./conflicts.js";

// ---------------------------------------------------------------------------
// Уведомления о пересечениях целей (warn-only, требования §4–§5)
// ---------------------------------------------------------------------------
// Карта socket → список конфликтов. AC-23: сбой детекции не блокирует действие
// пользователя — логируем в console и возвращаем пустую карту (badge/toast не
// показываются).
function conflictsMapOf(targets) {
  try {
    return detectConflicts(targets);
  } catch (e) {
    console.error("Детекция пересечений целей не выполнена:", e);
    return {};
  }
}

// Ситуативный toast после успешного действия (T1/T2/T3). trigger ∈
// {created, enabled, edited}; targets — список целей с уже применённым
// изменением. Вызывается строго после успешного ответа API (§4.1, AC-22);
// любое исключение глушится (AC-23).
export function notifyTargetConflicts(trigger, socket, targets) {
  try {
    const conflicts = conflictsMapOf(targets)[socket];
    if (!conflicts || !conflicts.length) return;
    const msg = buildConflictToast(t, trigger, socket, conflicts);
    if (msg) toast(msg, "warn");
  } catch (e) {
    console.error("Уведомление о пересечении целей не показано:", e);
  }
}

// ---------------------------------------------------------------------------
// Загрузка целей (settings) и заполнение выпадающих списков
// ---------------------------------------------------------------------------
export async function loadTargets() {
  try {
    const targets = await api("/api/settings");
    state.targets = targets;
    state.targetsByName = Object.fromEntries(targets.map((t) => [t.socket, t]));
    state.settingsMap = state.targetsByName;
    if (!state.ruleSocket || !state.targetsByName[state.ruleSocket]) {
      state.ruleSocket = targets.length ? targets[0].socket : "";
    }
    fillTargetSelects();
    window.renderTrafficRail();
  } catch (e) {
    console.error(e);
  }
}

function targetOption(t) {
  const tag = KIND_LABEL[t.kind || "ws"] || "WS";
  return `<option value="${esc(t.socket)}">${esc(t.socket)} · ${tag}</option>`;
}

export function fillTargetSelects() {
  const opts = state.targets.map(targetOption).join("");
  const flt = $("#fltSocket");
  if (flt) { const v = flt.value; flt.innerHTML = `<option value="">${esc(t("logs.allTargets"))}</option>` + opts; flt.value = v; }
  const rule = $("#ruleSocket");
  if (rule) { rule.innerHTML = opts; rule.value = state.ruleSocket; }
  const msg = $("#msgSocket");
  if (msg) { const v = msg.value; msg.innerHTML = `<option value="">${esc(t("tpl.targetOpt"))}</option>` + opts; msg.value = v; }
}

// ---------------------------------------------------------------------------
// Вкладка «Цели»: строка таблицы цели (управление настройками)
// ---------------------------------------------------------------------------
export function targetRow(setting, rules, conflicts = []) {
  const socket = setting.socket;
  const kind = setting.kind || "ws";
  const isEnabled = !!setting.enabled;
  const badge = nameBadge(socket);
  const kindCls = KIND_BADGE[kind] || KIND_BADGE.ws;
  const tr = el("tr", "border-b border-edge/50 hover:bg-panel2/30 transition-colors");

  // Постоянный warning-badge (T4, §5.2): янтарный маркер с числом конфликтов
  // и многострочным tooltip (нативный title). Только для включённых целей
  // (AC-19); сбой построения текста не должен ломать рендер строки (AC-23).
  let conflictBadge = "";
  if (isEnabled && conflicts.length) {
    try {
      const tip = buildConflictTooltip(t, conflicts);
      const count = conflicts.length > 1 ? ` ${conflicts.length}` : "";
      conflictBadge = `<span class="px-1.5 py-0.5 rounded border text-[10px] font-medium bg-amber-500/15 text-amber-300 border-amber-500/40 align-middle ml-1 whitespace-nowrap" title="${esc(tip)}">${esc(t("targets.conflict.badge"))}${count}</span>`;
    } catch (e) {
      console.error("Badge пересечений не отрисован:", e);
    }
  }

  const methods = ["", "GET", "POST", "PUT", "PATCH", "DELETE"];

  tr.innerHTML = `
    <td class="px-3 py-2.5 align-top">
      <span class="px-1.5 py-0.5 rounded border text-xs font-medium ${kindCls}">${esc(KIND_LABEL[kind] || kind)}</span>
    </td>
    <td class="px-3 py-2.5 align-top">
      <span class="px-2 py-0.5 rounded border text-sm font-medium ${badge}">${esc(socket)}</span>
      ${isDemoTarget(socket) ? `<span class="px-1.5 py-0.5 rounded border text-[10px] font-medium ${DEMO_BADGE} align-middle ml-1">${esc(t("demo.badge"))}</span>` : ""}
      ${conflictBadge}
      ${!isEnabled ? `<div class="text-[10px] text-amber-300/80 mt-1">${esc(t("rules.subOffTag"))}</div>` : ""}
    </td>
    <td class="px-3 py-2.5 align-top">
      <input data-url="${esc(socket)}" value="${esc(setting.url_match || "")}" placeholder="/api/…"
             class="bg-panel2 border border-edge rounded px-2 py-1 text-sm w-44 text-slate-200" />
    </td>
    <td class="px-3 py-2.5 align-top">
      ${kind === "http"
        ? `<select data-method="${esc(socket)}" class="bg-panel2 border border-edge rounded px-2 py-1 text-sm text-slate-200">
             ${methods.map((mm) => `<option value="${mm}" ${(setting.method || "") === mm ? "selected" : ""}>${mm || esc(t("rules.any"))}</option>`).join("")}
           </select>`
        : `<span class="text-slate-600 text-sm">—</span>`}
    </td>
    <td class="px-3 py-2.5 align-top text-sm text-slate-400 tabular-nums">${rules.length}</td>
    <td class="px-3 py-2.5 align-top">
      <div class="flex items-center gap-1.5 flex-wrap">
        ${isEnabled
          ? `<button data-toggleenabled="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30" title="${esc(t("targets.disableSubTitle"))}">⏸</button>`
          : `<button data-toggleenabled="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-amber-600/20 border border-amber-500/50 text-amber-300 hover:bg-amber-600/30" title="${esc(t("targets.enableSubTitle"))}">▶</button>`}
        <button data-openrules="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300" title="${esc(t("targets.openRulesTitle"))}">${esc(t("targets.openRules"))}</button>
        <button data-savesetting="${esc(socket)}" disabled class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-edge disabled:hover:text-slate-400">${esc(t("rules.saveTarget"))}</button>
        <button data-deltarget="${esc(socket)}" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-red-500 hover:text-red-400" title="${esc(t("rules.delTargetTitle"))}">✕</button>
      </div>
    </td>`;

  // Кнопка «Сохранить» — неактивна, пока есть несохранённые изменения.
  const saveBtn = tr.querySelector(`[data-savesetting="${cssEsc(socket)}"]`);
  const urlInput = tr.querySelector(`[data-url="${cssEsc(socket)}"]`);
  const methodSel = tr.querySelector(`[data-method="${cssEsc(socket)}"]`);
  const origUrl = urlInput.value;
  const origMethod = methodSel ? methodSel.value : "";
  function syncSaveBtn() {
    const changed = urlInput.value !== origUrl || (methodSel && methodSel.value !== origMethod);
    saveBtn.disabled = !changed;
  }
  urlInput.addEventListener("input", syncSaveBtn);
  if (methodSel) methodSel.addEventListener("change", syncSaveBtn);

  saveBtn.addEventListener("click", async () => {
    if (!(await confirmDialog(t("rules.saveTargetConfirm")))) return;
    const url_match = urlInput.value.trim();
    const body = { url_match };
    if (kind === "http") {
      body.method = methodSel && methodSel.value ? methodSel.value : null;
    }
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      toast(t("rules.settingsSaved", { name: socket }));
      // T2: warn-toast о пересечениях после успешного сохранения (AC-12…AC-15).
      // state.targets ещё не обновлён — подставляем сохранённые значения в копию.
      notifyTargetConflicts("edited", socket, state.targets.map((x) =>
        x.socket === socket ? { ...x, url_match, method: kind === "http" ? body.method : x.method } : x));
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  tr.querySelector(`[data-toggleenabled="${cssEsc(socket)}"]`).addEventListener("click", async () => {
    const confirmMsg = isEnabled
      ? t("rules.disableConfirm", { name: socket })
      : t("rules.enableConfirm", { name: socket });
    if (!(await confirmDialog(confirmMsg))) return;
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, {
        method: "PUT",
        body: JSON.stringify({ enabled: !isEnabled }),
      });
      toast(isEnabled
        ? t("rules.subDisabled", { name: socket })
        : t("rules.subEnabled", { name: socket }),
        isEnabled ? "info" : "ok");
      // T3: warn-toast только при включении цели (AC-10); при выключении —
      // молча, конфликт исчезнет и badge пропадёт при следующем рендере (T5/AC-11).
      if (!isEnabled) {
        notifyTargetConflicts("enabled", socket, state.targets.map((x) =>
          x.socket === socket ? { ...x, enabled: true } : x));
      }
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  tr.querySelector(`[data-deltarget="${cssEsc(socket)}"]`).addEventListener("click", async () => {
    if (!(await confirmDialog(t("rules.delTargetConfirm", { name: socket })))) return;
    try {
      await api(`/api/settings/${encodeURIComponent(socket)}`, { method: "DELETE" });
      state.ruleSocket = "";
      toast(t("rules.targetDeleted", { name: socket }));
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  tr.querySelector(`[data-openrules="${cssEsc(socket)}"]`).addEventListener("click", () => {
    state.ruleSocket = socket;
    window.setTab("rules");
  });

  return tr;
}

// ---------------------------------------------------------------------------
// Вкладка «Цели»: загрузка и отрисовка всех целей в виде таблицы
// ---------------------------------------------------------------------------
export async function loadTargetsView() {
  const panel = $("#targetsPanel");
  if (!panel) return;
  panel.innerHTML = skeletonRows(2);
  try {
    await loadTargets();
    const rules = await api("/api/rules");
    state.rulesData = rules;
    panel.innerHTML = "";
    if (!state.targets.length) {
      panel.innerHTML = `<div class="text-slate-500 text-sm space-y-1"><div>${esc(t("empty.noTargets"))}</div><div class="text-xs text-slate-600">${esc(t("empty.noTargetsHint"))}</div></div>`;
      return;
    }
    const wrap = el("div", "bg-panel border border-edge rounded-lg overflow-x-auto");
    const table = el("table", "w-full text-sm");
    const thead = el("thead");
    thead.innerHTML = `<tr class="border-b border-edge text-left text-xs uppercase tracking-wider text-slate-500">
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colType"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colName"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colUrl"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colMethod"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colRules"))}</th>
      <th class="px-3 py-2.5 font-medium whitespace-nowrap">${esc(t("targets.colActions"))}</th>
    </tr>`;
    const tbody = el("tbody");
    // T4: детекция пересечений по загруженным целям — badge в каждой строке
    // считается один раз на всю таблицу.
    const cmap = conflictsMapOf(state.targets);
    for (const tgt of state.targets) {
      const tgtRules = rules.filter((r) => r.socket === tgt.socket);
      tbody.appendChild(targetRow(tgt, tgtRules, cmap[tgt.socket] || []));
    }
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    panel.appendChild(wrap);
  } catch (e) {
    panel.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadTargetsView()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}

// ---------------------------------------------------------------------------
// Создать цель из URL соединения (S1-1).
// ---------------------------------------------------------------------------
export function createTargetFromConn(log) {
  const url = log.url || "";
  let urlMatch = url;
  let kind = "ws";
  try {
    const u = new URL(url);
    urlMatch = (u.pathname || "/") + (u.search || "");
    kind = u.protocol === "wss:" || u.protocol === "ws:" ? "ws" : "http";
  } catch { /* fallback to raw URL */ }
  window.setTab("targets");
  $("#newTargetForm").classList.remove("hidden");
  $("#ntUrl").value = urlMatch;
  $("#ntKind").value = kind;
  $("#ntMethodWrap").classList.toggle("hidden", kind !== "http");
  $("#ntMethodWrap").classList.toggle("flex", kind === "http");
  try {
    const u = new URL(url);
    $("#ntName").value = u.hostname || "";
  } catch {
    $("#ntName").value = log.socket || "";
  }
}
