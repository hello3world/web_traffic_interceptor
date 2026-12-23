/* ES module: entry point — wires modules together, sets up global functions, init. */

import { state, setTab, setWsStatus, registerTabCallbacks } from "./modules/state.js";
import { applyStaticI18n, toggleLang, t } from "./modules/i18n.js";
import {
  $, el, esc, toast, confirmDialog, prettyJSON, highlightJSON,
  nameBadge, targetKind, dirLabel, dirOptions, cssEsc,
  editor, syncTplHighlight, setTplEditorValue,
} from "./modules/utils.js";
import { renderTrafficRail, renderLogs, loadInitialLogs, connectWS, relativeTime } from "./modules/traffic.js";
import { loadScenariosView, openScenarioEditor, renderScenariosList } from "./modules/scenarios.js";
import { loadTargets, fillTargetSelects, loadTargetsView, createTargetFromConn, targetRow, notifyTargetConflicts,
  toggleSectionForm, closeSectionForm, submitSectionForm, updateSectionNameCounter,
  isSectionRenameActive, cancelSectionRename, syncNewTargetSectionField } from "./modules/targets.js";
import { isTargetRenameActive, cancelTargetRename } from "./modules/targetsRename.js";
import {
  toggleScenarioSectionForm, closeScenarioSectionForm, submitScenarioSectionForm,
  updateScenarioSectionNameCounter, isScenarioSectionRenameActive, cancelScenarioSectionRename,
} from "./modules/scenarioSections.js";
import { loadMessages, msgNew, saveMessage, genRulesFromEditor, bodyRuleFromEditor, loadMessageIntoEditor, updateTplChangedCount, fillScenarioSelect } from "./modules/templates.js";
import { initChangelog, loadVersionBadge, closeChangelog, isChangelogOpen } from "./modules/changelog.js";
import { exportBackup, importBackupFile } from "./modules/backup.js";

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

  // Значок версии в шапке + модалка журнала изменений (CHANGELOG.md).
  initChangelog();
  loadVersionBadge();

  // Полный экспорт/импорт (бэкап/восстановление) всех данных (2.3.0).
  const exportBtn = $("#btnExportBackup");
  if (exportBtn) exportBtn.addEventListener("click", () => { void exportBackup(); });
  const importBtn = $("#btnImportBackup");
  const importInput = $("#importBackupFile");
  if (importBtn && importInput) {
    importBtn.addEventListener("click", () => importInput.click());
    importInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      // Сброс value: повторный выбор того же файла снова вызовет change.
      e.target.value = "";
      if (file) void importBackupFile(file);
    });
  }

  // Перерисовать динамический контент после смены языка.
  window.__onLangChange = () => {
    if (state.wsConnected !== null) setWsStatus(state.wsConnected);
    $("#btnPause").innerHTML = state.paused ? t("logs.resume") : t("logs.pause");
    renderLogs();
    // Форма секции — статическая разметка, поэтому её aria-label и title
    // счётчика переводятся здесь: applyStaticI18n() покрывает только
    // data-i18n / -ph / -title, а title счётчика параметрический (Р-49).
    const nsForm = $("#newSectionForm");
    if (nsForm) nsForm.setAttribute("aria-label", t("targets.section.formTitle"));
    updateSectionNameCounter();
    // Форма секции сценариев — тот же приём (2.2.0).
    const nssForm = $("#newScenarioSectionForm");
    if (nssForm) nssForm.setAttribute("aria-label", t("targets.section.formTitle"));
    updateScenarioSectionNameCounter();
    const active = localStorage.getItem("wti_tab") || "traffic";
    if (active === "traffic") renderTrafficRail();
    if (active === "scenarios") loadScenariosView();
    if (active === "targets") loadTargetsView();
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
  // Фильтр списка сценариев по цели (R-Q4): значение хранится в state, чтобы
  // пережить перерисовку и смену языка; список опций даёт fillTargetSelects.
  $("#scenFilterSocket").addEventListener("change", (e) => {
    state.scenFilterSocket = e.target.value;
    renderScenariosList();
  });

  // Inline-форма создания секции сценариев (2.2.0, зеркало формы секций целей).
  // Здесь ТОЛЬКО привязка событий: валидация/запрос/toast — в scenarioSections.js.
  $("#btnNewScenarioSection").addEventListener("click", toggleScenarioSectionForm);
  $("#nssName").addEventListener("input", updateScenarioSectionNameCounter);
  // Enter в поле имени = клик по «Создать секцию»; disabled-кнопка клик игнорирует.
  $("#nssName").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("#nssAdd").click(); }
  });
  $("#nssAdd").addEventListener("click", () => { void submitScenarioSectionForm(); });

  // Вкладка «Шаблоны»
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
    // Сценарии-приёмники генерации зависят от выбранной цели (R-Q6).
    fillScenarioSelect();
  });

  // Режим генерации правил: только изменённые поля (по умолчанию) или все поля шаблона.
  document.querySelectorAll(".gen-all-chk").forEach((c) =>
    c.addEventListener("change", (e) => {
      state.genAllFields = e.target.checked;
      document.querySelectorAll(".gen-all-chk").forEach((x) => (x.checked = state.genAllFields));
    })
  );

  // Форма добавления цели
  $("#btnNewTarget").addEventListener("click", () => {
    // PD-18 → норма (UX §4.1, §15.2 п.2): две inline-формы не открыты одновременно.
    $("#newSectionForm").classList.add("hidden");
    $("#newTargetForm").classList.toggle("hidden");
    // §15.2 п.7: опции «Секция» и видимость #ntSectionWrap пересчитываются при
    // КАЖДОМ открытии формы, а не только при загрузке страницы.
    syncNewTargetSectionField();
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
    // FR-S-16/FR-S-17 (§15.2 п.6): цель создаётся сразу в выбранной секции.
    // Пустое значение — ЯВНЫЙ null («Без секции»), а не отсутствие поля.
    const sectionSel = $("#ntSection");
    const sectionId = sectionSel && sectionSel.value !== "" ? Number(sectionSel.value) : null;
    try {
      const { api } = await import("./modules/api.js");
      await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ socket, url_match, enabled: true, kind, method, section_id: sectionId }),
      });
      $("#ntName").value = "";
      $("#ntUrl").value = "";
      if (sectionSel) sectionSel.value = "";
      $("#newTargetForm").classList.add("hidden");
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

  // Inline-форма создания секции (TASK-018, UX §4.1…§4.3, §15.2 п.1).
  // Здесь ТОЛЬКО привязка событий к узлам формы: валидация, запрос, toast,
  // перерисовка и возврат фокуса живут в targets.js (К-6, 03 §8.1).
  $("#btnNewSection").addEventListener("click", toggleSectionForm);
  $("#nsName").addEventListener("input", updateSectionNameCounter);
  // Enter в поле имени = клик по «Создать секцию» (FR-S-5). Через .click(), а не
  // прямым вызовом: disabled-кнопка в состоянии submitting клик игнорирует —
  // это и есть guard FR-M-18.
  $("#nsName").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("#nsAdd").click(); }
  });
  $("#nsAdd").addEventListener("click", () => { void submitSectionForm(); });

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
      if (isChangelogOpen()) { closeChangelog(); return; }
      // Нормативный приоритет Esc — UX §4.2, §15.2 п.3. Ветки (3) и (4)
      // вставлены НИЖЕ isChangelogOpen(), ВЫШЕ #newTargetForm:
      // AR-02/AR-03 запрещают менять существующие ветки.
      // (3) режим inline-переименования секции — «более глубокое» состояние
      //     (оно внутри таблицы), поэтому выход из него происходит первым.
      //     Если фокус в самом поле, Esc гасится ещё на <table> (targets.js,
      //     stopPropagation, §11.3) — эта ветка ловит Esc при фокусе вне поля.
      if (isSectionRenameActive()) { cancelSectionRename(); return; }
      // (3б) режим inline-переименования цели — тот же приоритет, что и у
      //      секции: состояние внутри таблицы, выход раньше форм. Esc при
      //      фокусе В поле гасится на панели (targetsRename.js, stopPropagation).
      if (isTargetRenameActive()) { cancelTargetRename(); return; }
      // (3в) режим inline-переименования секции сценариев (2.2.0) — тот же
      //      приоритет: состояние внутри списка, выход раньше форм. Esc при
      //      фокусе В поле гасится на панели (scenarioSections.js).
      if (isScenarioSectionRenameActive()) { cancelScenarioSectionRename(); return; }
      // (4) inline-форма создания секции: скрыть + очистить + фокус на кнопку.
      const nsFormEsc = $("#newSectionForm");
      if (nsFormEsc && !nsFormEsc.classList.contains("hidden")) { closeSectionForm(); return; }
      // (4б) форма создания секции сценариев (2.2.0) — тот же приём.
      const nssFormEsc = $("#newScenarioSectionForm");
      if (nssFormEsc && !nssFormEsc.classList.contains("hidden")) { closeScenarioSectionForm(); return; }
      const ntForm = $("#newTargetForm");
      if (ntForm && !ntForm.classList.contains("hidden")) {
        ntForm.classList.add("hidden");
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      const activeTab = localStorage.getItem("wti_tab") || "traffic";
      if (activeTab === "targets") {
        // Форма секции проверяется РАНЬШЕ формы цели (§15.2 п.4): они взаимно
        // исключены (PD-18), но порядок гарантирует отправку нужной из них.
        const nsForm = $("#newSectionForm");
        if (nsForm && !nsForm.classList.contains("hidden")) {
          e.preventDefault();
          $("#nsAdd").click();
          return;
        }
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

// ---------------------------------------------------------------------------
// CSS-переменная высоты шапки (--wti-header-h) — AR-01, арх. §8.4.1, UX §8.2
// Шапка собрана с flex-wrap, её высота плавает ~65→110px. Sticky-панель массовых
// действий (#targetsPanel .mass-panel) прилипает через top: var(--wti-header-h, 68px),
// поэтому переменная обязана измеряться в JS и обновляться при resize.
// Владелец переменной — document.documentElement (:root), не body и не #targetsPanel.
// ---------------------------------------------------------------------------
function setHeaderVar() {
  const h = document.querySelector("header");
  if (h) document.documentElement.style.setProperty("--wti-header-h", `${h.offsetHeight}px`);
}
setHeaderVar();
window.addEventListener("resize", setHeaderVar);

document.addEventListener("DOMContentLoaded", init);
