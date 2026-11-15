/* ES module: template editor, message CRUD. */

import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import {
  $, el, esc, toast, prettyJSON, nameBadge, targetKind, dirLabel, dirOptions,
  confirmDialog, flatten, inferType, skeletonRows,
  editor, setTplEditorValue, syncTplHighlight, KIND_BADGE, KIND_LABEL,
} from "./utils.js";

// ---------------------------------------------------------------------------
// Template editor helpers
// ---------------------------------------------------------------------------
// Живой счётчик изменённых полей (разница исходного и изменённого JSON).
export function updateTplChangedCount() {
  const cnt = $("#msgChangedCount");
  if (!cnt) return;
  try {
    const rawStr = $("#msgRaw").value.trim();
    const edStr = $("#msgEdited").value.trim();
    if (!rawStr || !edStr) { cnt.textContent = ""; return; }
    const rawFlat = flatten(JSON.parse(rawStr));
    const curFlat = flatten(JSON.parse(edStr));
    let n = 0;
    for (const p of Object.keys(curFlat)) {
      if (String(rawFlat[p]) !== String(curFlat[p])) n++;
    }
    cnt.textContent = n ? t("fields.changedCount", { n }) : t("fields.noChanges");
  } catch { cnt.textContent = ""; }
}

export function msgNew() {
  editor.raw = editor.current = editor.rawFlat = null;
  editor.editingId = null;
  $("#msgName").value = "";
  $("#msgSocket").value = "";
  $("#msgDirection").value = "response";
  setTplEditorValue($("#msgRaw"), "");
  setTplEditorValue($("#msgEdited"), "");
  $("#msgChangedCount").textContent = "";
  // R-Q6: приёмник генерации сбрасывается на «базовый» вместе с целью.
  const scenSel = $("#msgScenario");
  if (scenSel) scenSel.value = "";
  fillScenarioSelect();
}

export async function saveMessage() {
  const rawStr = $("#msgRaw").value.trim();
  let edStr = $("#msgEdited").value.trim();
  if (!rawStr && !edStr) {
    toast(t("tpl.pasteJson"), "err");
    return null;
  }
  // Если изменённый JSON не заполнен — используем исходный (подмена без правок).
  if (!edStr) edStr = rawStr;
  let rawObj, edObj;
  try {
    rawObj = rawStr ? JSON.parse(rawStr) : JSON.parse(edStr);
    edObj = JSON.parse(edStr);
  } catch (e) {
    toast(t("tpl.badJson", { err: e.message }), "err");
    return null;
  }
  editor.raw = rawObj;
  editor.current = edObj;
  editor.rawFlat = flatten(rawObj);
  const name = $("#msgName").value.trim();
  const socket = $("#msgSocket").value;
  if (!name) {
    toast(t("tpl.enterName"), "err");
    return null;
  }
  const kind = socket && targetKind(socket) === "http" ? "http" : "websocket";
  const payload = {
    name,
    socket: socket || null,
    raw_json: JSON.stringify(rawObj),
    edited_json: JSON.stringify(edObj),
    kind,
    direction: $("#msgDirection").value || "response",
  };
  try {
    let saved;
    if (editor.editingId) {
      saved = await api(`/api/messages/${editor.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      saved = await api("/api/messages", { method: "POST", body: JSON.stringify(payload) });
      editor.editingId = saved.id;
    }
    toast(t("tpl.saved"));
    loadMessages();
    msgNew();
    return saved.id;
  } catch (e) {
    toast(e.message, "err");
    return null;
  }
}

// ---------------------------------------------------------------------------
// Сценарий-приёмник генерации (R-Q6): базовый или выбранный
// ---------------------------------------------------------------------------
// Пустое значение = базовый сценарий цели: сервер создаёт его сам, если ещё
// нет (`ensure_base_scenario`). В списке — только сценарии выбранной цели.
export function fillScenarioSelect() {
  const sel = $("#msgScenario");
  if (!sel) return;
  const socket = $("#msgSocket").value;
  const prev = sel.value;
  const list = (state.scenarios || []).filter((s) => s.socket === socket);
  sel.innerHTML = `<option value="">${esc(t("tpl.scenarioBase"))}</option>`
    + list.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("");
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : "";
  sel.disabled = !socket;
}

function selectedScenarioId() {
  const sel = $("#msgScenario");
  return sel ? sel.value : "";
}

// После генерации сервер мог создать базовый сценарий — обновить список.
// Сбой не блокирует действие пользователя: правила уже созданы.
async function refreshScenarioOptions() {
  try {
    state.scenarios = await api("/api/scenarios");
    fillScenarioSelect();
  } catch (e) {
    console.error("Список сценариев не обновлён:", e);
  }
}

async function genRulesForId(id, scenarioId, mode = "path") {
  try {
    // Шаблон целиком → правила (all=true): правило создаётся даже без правок.
    const scen = scenarioId ? `&scenario_id=${scenarioId}` : "";
    const res = await api(`/api/messages/${id}/generate-rules?all=${state.genAllFields}${scen}&mode=${mode}`, { method: "POST" });
    if (res.created > 0) toast(t("gen.created", { n: res.created }));
    else toast(t("gen.noChanges"), "info");
    await refreshScenarioOptions();
  } catch (e) {
    toast(e.message, "err");
  }
}

export async function genRulesFromEditor() {
  if (!$("#msgSocket").value) {
    toast(t("gen.selectTarget"), "err");
    return;
  }
  // Значение читается ДО saveMessage(): он вызывает msgNew() и очищает форму.
  const scenarioId = selectedScenarioId();
  const id = await saveMessage();
  if (id) await genRulesForId(id, scenarioId);
}

// Вкладка «Шаблоны»: сохранить шаблон и создать правило полной подмены тела.
// mode=body берёт тело и направление из сохранённого сообщения — то же, что
// делал прежний POST /api/rules (set_body), но внутри выбранного сценария.
export async function bodyRuleFromEditor() {
  if (!$("#msgSocket").value) {
    toast(t("gen.selectTarget"), "err");
    return;
  }
  const scenarioId = selectedScenarioId();
  const id = await saveMessage();
  if (id) await genRulesForId(id, scenarioId, "body");
}

export function loadMessageIntoEditor(m) {
  editor.editingId = m.id;
  editor.raw = JSON.parse(m.raw_json);
  editor.current = JSON.parse(m.edited_json);
  editor.rawFlat = flatten(editor.raw);
  $("#msgName").value = m.name;
  $("#msgSocket").value = m.socket || "";
  fillScenarioSelect();
  // Обновить dropdown направлений в зависимости от типа цели.
  const kind = m.socket ? targetKind(m.socket) : "ws";
  const dirSel = $("#msgDirection");
  dirSel.innerHTML = dirOptions(kind);
  dirSel.value = m.direction || "response";
  setTplEditorValue($("#msgRaw"), prettyJSON(m.raw_json));
  setTplEditorValue($("#msgEdited"), prettyJSON(m.edited_json));
  updateTplChangedCount();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function msgCard(m) {
  const card = el("div", "bg-panel2 border border-edge rounded-md px-3 py-2 text-sm");
  const badge = nameBadge(m.socket);
  const mkind = m.kind === "http" ? "http" : "ws";
  const kindCls = KIND_BADGE[mkind];
  const dirText = dirLabel(m.direction || "response", mkind === "http" ? "http" : "ws");
  const dirColor = mkind === "http"
    ? "bg-orange-500/15 text-orange-300 border-orange-500/40"
    : "bg-sky-500/15 text-sky-300 border-sky-500/40";
  const dirTag = `<span class="px-1.5 py-0.5 rounded border text-xs ${dirColor}">${esc(dirText)}</span>`;
  card.innerHTML = `
    <div class="flex items-center gap-2">
      <span class="font-medium text-slate-200 truncate">${esc(m.name)}</span>
      <span class="px-1.5 py-0.5 rounded border text-xs ${kindCls}">${esc(KIND_LABEL[mkind])}</span>
      ${dirTag}
      <span class="px-1.5 py-0.5 rounded border text-xs ${badge}">${esc(m.socket || t("tpl.targetOpt"))}</span>
      <span class="ml-auto flex gap-1">
        <button data-load="${m.id}" class="px-2 py-0.5 rounded bg-panel border border-edge hover:border-sky-500 hover:text-sky-300 text-xs">${esc(t("tpl.open"))}</button>
        <button data-del="${m.id}" class="px-2 py-0.5 rounded text-red-400/80 hover:text-red-400 text-xs">✕</button>
      </span>
    </div>`;
  card.querySelector(`[data-load="${m.id}"]`).addEventListener("click", () => loadMessageIntoEditor(m));
  card.querySelector(`[data-del="${m.id}"]`).addEventListener("click", async () => {
    if (!(await confirmDialog(t("tpl.delConfirm", { name: m.name })))) return;
    try {
      await api(`/api/messages/${m.id}`, { method: "DELETE" });
      if (editor.editingId === m.id) msgNew();
      toast(t("tpl.deleted"));
      loadMessages();
    } catch (e) {
      toast(e.message, "err");
    }
  });
  return card;
}

export async function loadMessages() {
  const list = $("#msgList");
  const delAllBtn = $("#delAllTpls");
  list.innerHTML = skeletonRows(3);
  try {
    const [msgs, scenarios] = await Promise.all([api("/api/messages"), api("/api/scenarios")]);
    state.messagesData = msgs;
    state.scenarios = scenarios;
    fillScenarioSelect();
    list.innerHTML = "";
    if (!msgs.length) {
      list.appendChild(el("div", "text-slate-500 text-sm", t("tpl.empty")));
      if (delAllBtn) delAllBtn.classList.add("hidden");
      return;
    }
    for (const m of msgs) list.appendChild(msgCard(m));
    if (delAllBtn) {
      delAllBtn.classList.remove("hidden");
      delAllBtn.onclick = async () => {
        if (!(await confirmDialog(t("tpl.deleteAllConfirm", { n: msgs.length })))) return;
        delAllBtn.disabled = true;
        try {
          for (const m of msgs) await api(`/api/messages/${m.id}`, { method: "DELETE" });
          if (editor.editingId) { msgNew(); editor.editingId = null; }
          toast(t("tpl.allDeleted"));
          loadMessages();
        } catch (e) {
          toast(e.message, "err");
        } finally {
          delAllBtn.disabled = false;
        }
      };
    }
  } catch (e) {
    list.innerHTML = `<div class="text-red-400 text-sm flex items-center gap-3">${esc(t("common.loadError", { err: e.message }))}<button onclick="loadMessages()" class="text-xs px-2 py-1 rounded bg-panel2 border border-edge hover:border-emerald-500 hover:text-emerald-300">${esc(t("common.retry"))}</button></div>`;
  }
}
