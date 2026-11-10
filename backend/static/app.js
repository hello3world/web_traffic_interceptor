/* ES module: entry point — wires modules together, sets up global functions, init. */

import { state, setTab, setWsStatus, registerTabCallbacks } from "./modules/state.js";
import { applyStaticI18n, toggleLang, t } from "./modules/i18n.js";
import {
  $, el, esc, toast, confirmDialog, prettyJSON, highlightJSON,
  nameBadge, targetKind, dirLabel, dirOptions, cssEsc,
  editor, ruleEditor, renderFieldsInto, syncTplHighlight, setTplEditorValue,
} from "./modules/utils.js";
import { renderTrafficRail, renderLogs, loadInitialLogs, connectWS, relativeTime } from "./modules/traffic.js";
import { loadScenariosView, openScenarioEditor } from "./modules/scenarios.js";
import { loadRules, renderRulesForSocket, loadRuleMessage, ruleMsgGenerate, ruleMsgBody, createBodyRule } from "./modules/rules.js";
import { loadTargets, fillTargetSelects, loadTargetsView, createTargetFromConn, targetRow, notifyTargetConflicts } from "./modules/targets.js";
import { loadMessages, msgNew, saveMessage, genRulesFromEditor, bodyRuleFromEditor, loadMessageIntoEditor, updateTplChangedCount } from "./modules/templates.js";

// ---------------------------------------------------------------------------
// Expose cross-module functions on window (for onclick handlers & inter-module calls)
// ---------------------------------------------------------------------------
Object.assign(window, {
  // i18n
  t,
  // State / navigation
  setTab,
  setWsStatus,
  // Traffic
  renderTrafficRail,
  renderLogs,
  relativeTime,
  // Scenarios
  loadScenariosView,
  // Rules
  loadRules,
  renderRulesForSocket,
  loadRuleMessage,
  ruleMsgGenerate,
  ruleMsgBody,
  createBodyRule,
  // Targets
  loadTargets,
  fillTargetSelects,
  loadTargetsView,
  createTargetFromConn,
  // Templates
  loadMessages,
  msgNew,
  saveMessage,
  genRulesFromEditor,
  bodyRuleFromEditor,
  loadMessageIntoEditor,
});

// ---------------------------------------------------------------------------
// Handle cross-module events
// ---------------------------------------------------------------------------
// «↗ Создать цель» from traffic conn card → targets module
document.addEventListener("wti:createTarget", (e) => {
  createTargetFromConn(e.detail);
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
function init() {
  applyStaticI18n();
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.addEventListener("click", () => setTab(b.dataset.tab))
  );

  // Register tab render callbacks (avoids circular imports).
  registerTabCallbacks({
    traffic: renderTrafficRail,
    scenarios: loadScenariosView,
    targets: loadTargetsView,
    rules: loadRules,
    templates: () => {
      loadMessages();
      // Вкладка стала видимой — пересчитать высоту редакторов шаблонов
      // (на скрытой вкладке autoResize пропускается: scrollHeight = 0).
      ["#msgRaw", "#msgEdited"].forEach((sel) => {
        const ta = $(sel);
        const pre = ta && ta.closest(".json-editor-wrap");
        if (ta && pre) syncTplHighlight(ta, pre.querySelector("pre"));
      });
    },
  });

  setTab(localStorage.getItem("wti_tab") || "traffic");

  // Переключатель языка (RU/EN) — настройка хранится в localStorage (i18n.js).
  const langBtn = $("#langToggle");
  if (langBtn) langBtn.addEventListener("click", toggleLang);

  // Перерисовать динамический контент после смены языка.
  window.__onLangChange = () => {
    if (state.wsConnected !== null) setWsStatus(state.wsConnected);
    $("#btnPause").innerHTML = state.paused ? t("logs.resume") : t("logs.pause");
    renderLogs();
    const active = localStorage.getItem("wti_tab") || "traffic";
    if (active === "traffic") renderTrafficRail();
    if (active === "scenarios") loadScenariosView();
    if (active === "targets") loadTargetsView();
    if (active === "rules") loadRules();
    if (active === "templates") loadMessages();
  };

  $("#fltSocket").addEventListener("change", (e) => { state.filters.socket = e.target.value; renderLogs(); });
  $("#fltKind").addEventListener("change", (e) => { state.filters.kind = e.target.value; renderLogs(); });
  $("#fltChanged").addEventListener("change", (e) => { state.filters.changedOnly = e.target.checked; renderLogs(); });
  $("#fltSearch").addEventListener("input", (e) => { state.filters.search = e.target.value; renderLogs(); });

  $("#btnPause").addEventListener("click", () => {
    state.paused = !state.paused;
    $("#btnPause").innerHTML = state.paused ? t("logs.resume") : t("logs.pause");
    $("#btnPause").classList.toggle("border-amber-500", state.paused);
    $("#btnPause").classList.toggle("text-amber-300", state.paused);
    if (!state.paused) renderLogs();
  });

  $("#btnClear").addEventListener("click", async () => {
    if (!(await confirmDialog(t("logs.clearConfirm")))) return;
    try {
      const { api } = await import("./modules/api.js");
      await api("/api/logs", { method: "DELETE" });
      state.logs = [];
      renderLogs();
      renderTrafficRail();
      toast(t("logs.cleared"));
    } catch (e) {
      toast(e.message, "err");
    }
  });

  // Вкладка «Сценарии»: «+ Новый сценарий» (модал-редактор — TASK-08).
  $("#btnNewScenario").addEventListener("click", () => openScenarioEditor(null));

  // Вкладка «Сообщения»
  $("#msgNew").addEventListener("click", msgNew);
  $("#msgSave").addEventListener("click", saveMessage);
  $("#msgGen").addEventListener("click", genRulesFromEditor);
  $("#msgBody").addEventListener("click", bodyRuleFromEditor);

  // Подсветка JSON и живой счётчик изменений в редакторе шаблонов.
  ["#msgRaw", "#msgEdited"].forEach((sel) => {
    const ta = $(sel);
    const pre = ta.closest(".json-editor-wrap").querySelector("pre");
    ta.addEventListener("input", () => { syncTplHighlight(ta, pre); updateTplChangedCount(); });
  });

  // Синхронизация горизонтального скролла textarea ↔ pre во всех JSON-редакторах.
  document.addEventListener("scroll", (e) => {
    if (e.target.matches && e.target.matches(".json-editor-wrap textarea")) {
      const pre = e.target.closest(".json-editor-wrap").querySelector("pre");
      if (pre) { pre.scrollLeft = e.target.scrollLeft; pre.scrollTop = e.target.scrollTop; }
    }
  }, true);
  $("#msgCopy").addEventListener("click", () => {
    setTplEditorValue($("#msgEdited"), $("#msgRaw").value);
    updateTplChangedCount();
  });

  // Динамическое обновление dropdown направлений в зависимости от типа цели (WS/HTTP).
  $("#msgSocket").addEventListener("change", (e) => {
    const socket = e.target.value;
    const kind = socket ? targetKind(socket) : "ws";
    const dirSel = $("#msgDirection");
    const curDir = dirSel.value;
    dirSel.innerHTML = dirOptions(kind);
    if ([...dirSel.options].some(o => o.value === curDir)) dirSel.value = curDir;
    else dirSel.value = "response";
  });

  // Режим генерации правил: только изменённые поля (по умолчанию) или все поля шаблона.
  document.querySelectorAll(".gen-all-chk").forEach((c) =>
    c.addEventListener("change", (e) => {
      state.genAllFields = e.target.checked;
      document.querySelectorAll(".gen-all-chk").forEach((x) => (x.checked = state.genAllFields));
    })
  );

  // Вкладка «Правила»: выбор цели и подтягивание сообщений
  $("#ruleSocket").addEventListener("change", (e) => {
    state.ruleSocket = e.target.value;
    renderRulesForSocket();
  });
  $("#ruleMsgSelect").addEventListener("change", (e) => {
    if (e.target.value) loadRuleMessage(e.target.value);
    else $("#ruleMsgEditor").classList.add("hidden");
  });
  $("#ruleMsgGen").addEventListener("click", ruleMsgGenerate);
  $("#ruleMsgBody").addEventListener("click", ruleMsgBody);
  $("#ruleMsgClose").addEventListener("click", () => {
    $("#ruleMsgEditor").classList.add("hidden");
    $("#ruleMsgSelect").value = "";
  });

  // Форма добавления цели
  $("#btnNewTarget").addEventListener("click", () => {
    $("#newTargetForm").classList.toggle("hidden");
  });
  $("#ntKind").addEventListener("change", (e) => {
    $("#ntMethodWrap").classList.toggle("hidden", e.target.value !== "http");
    $("#ntMethodWrap").classList.toggle("flex", e.target.value === "http");
  });
  $("#ntAdd").addEventListener("click", async () => {
    const socket = $("#ntName").value.trim();
    const url_match = $("#ntUrl").value.trim();
    const kind = $("#ntKind").value;
    const method = kind === "http" && $("#ntMethod").value ? $("#ntMethod").value : null;
    if (!socket || !url_match) {
      toast(t("rules.enterNameUrl"), "err");
      return;
    }
    try {
      const { api } = await import("./modules/api.js");
      await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ socket, url_match, enabled: true, kind, method }),
      });
      $("#ntName").value = "";
      $("#ntUrl").value = "";
      $("#newTargetForm").classList.add("hidden");
      state.ruleSocket = socket;
      toast(t("rules.targetCreated", { name: socket }));
      // T1: warn-toast, если новая цель пересекается с существующими (AC-1…AC-8).
      // Строго после успешного POST (AC-22); state.targets ещё без новой цели —
      // добавляем её в копию списка для детекции.
      notifyTargetConflicts("created", socket,
        [...state.targets, { socket, url_match, enabled: true, kind, method }]);
      loadTargetsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  // Горячие клавиши (X-8)
  document.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    const inInput = tag === "input" || tag === "textarea" || tag === "select";
    if (e.key === "/" && !inInput) {
      e.preventDefault();
      setTab("traffic");
      const search = $("#fltSearch");
      if (search) search.focus();
    }
    if (e.key === "Escape") {
      const ruleEd = $("#ruleMsgEditor");
      if (ruleEd && !ruleEd.classList.contains("hidden")) {
        ruleEd.classList.add("hidden");
        $("#ruleMsgSelect").value = "";
        return;
      }
      const ntForm = $("#newTargetForm");
      if (ntForm && !ntForm.classList.contains("hidden")) {
        ntForm.classList.add("hidden");
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      const activeTab = localStorage.getItem("wti_tab") || "traffic";
      if (activeTab === "rules") {
        const f = document.querySelector("#socketsPanel form");
        if (f) { e.preventDefault(); f.requestSubmit(); }
      } else if (activeTab === "targets") {
        const ntForm = $("#newTargetForm");
        if (ntForm && !ntForm.classList.contains("hidden")) {
          e.preventDefault();
          $("#ntAdd").click();
        }
      }
    }
  });

  loadTargets();
  loadInitialLogs();
  connectWS();
}

document.addEventListener("DOMContentLoaded", init);
