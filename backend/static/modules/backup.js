/* ES module: full backup export/import UI (2.3.0).
 *
 * Export downloads a JSON backup of all targets/scenarios/sections/templates.
 * Import performs replace-all restore from a user-selected file after confirm.
 */
import { state } from "./state.js";
import { api } from "./api.js";
import { t } from "./i18n.js";
import { toast, confirmDialog } from "./utils.js";
import { loadTargets, loadTargetsView } from "./targets.js";
import { loadScenariosView } from "./scenarios.js";
import { loadMessages } from "./templates.js";
import { renderTrafficRail } from "./traffic.js";
import {
  backupFilename,
  validateBackupHeader,
  extractErrorDetail,
} from "./backupCore.js";

function showError(key, err) {
  toast(t(key, { err: extractErrorDetail(err) }), "err");
}

/** Download a full JSON backup of all project data (logs are not included). */
export async function exportBackup() {
  let doc;
  try {
    doc = await api("/api/backup/export");
  } catch (e) {
    showError("backup.exportError", e);
    return;
  }
  try {
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = backupFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast(t("backup.exported"));
  } catch (e) {
    showError("backup.exportError", e);
  }
}

/** Read a .json backup file and replace all data after user confirmation. */
export async function importBackupFile(file) {
  if (!file) return;

  let text;
  try {
    text = await file.text();
  } catch (e) {
    showError("backup.readError", e);
    return;
  }

  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    showError("backup.invalidJson", e);
    return;
  }

  const headerError = validateBackupHeader(doc);
  if (headerError) {
    toast(t(headerError.key, headerError.params), "err");
    return;
  }

  if (!(await confirmDialog(t("backup.importConfirm")))) return;

  let result;
  try {
    result = await api("/api/backup/import", { method: "POST", body: text });
  } catch (e) {
    showError("backup.importError", e);
    return;
  }

  toast(
    t("backup.imported", {
      targets: result.targets,
      scenarios: result.scenarios,
      rules: result.scenario_rules,
      messages: result.messages,
    })
  );

  // Старые данные заменены: сбросить привязанное к ним клиентское состояние
  // и перерисовать список целей и активную вкладку.
  state.targetSelection.clear();
  state.targetDrafts = {};
  state.scenFilterSocket = "";
  await loadTargets();
  const active = localStorage.getItem("wti_tab") || "traffic";
  if (active === "targets") await loadTargetsView();
  else if (active === "scenarios") await loadScenariosView();
  else if (active === "templates") await loadMessages();
  else if (active === "traffic") renderTrafficRail();
}
