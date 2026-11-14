/* ES module: значок версии в шапке + модалка журнала изменений (CHANGELOG.md).
 *
 * Версия — единый источник правды: бэкенд парсит её из свежего заголовка
 * CHANGELOG.md (GET /api/version). Клик по значку открывает модалку, которая
 * загружает CHANGELOG.md (GET /api/changelog) и рендерит markdown через
 * window.marked (тот же вендор, что в help.html).
 */

import { $, esc } from "./utils.js";
import { t } from "./i18n.js";

// Загрузить текущую версию и отрисовать значок в шапке (v1.2.3).
export async function loadVersionBadge() {
  const badge = $("#versionBadge");
  if (!badge) return;
  try {
    const { api } = await import("./api.js");
    const { version } = await api("/api/version");
    badge.dataset.version = version || "";
    badge.textContent = version ? "v" + version : "v—";
  } catch {
    badge.textContent = "v—";
  }
}

// Открыть модалку и отрисовать CHANGELOG.md (markdown → HTML через marked).
export async function openChangelog() {
  const overlay = $("#changelogOverlay");
  if (!overlay) return;
  const body = $("#changelogBody");
  const badge = $("#versionBadge");
  const verEl = $("#clVersion");
  if (verEl) verEl.textContent = badge && badge.dataset.version ? "v" + badge.dataset.version : "";
  overlay.classList.add("show");
  if (body) body.innerHTML = `<div class="cl-note">${esc(t("changelog.loading"))}</div>`;
  try {
    const res = await fetch("/api/changelog");
    if (!res.ok) throw new Error(res.statusText || "HTTP " + res.status);
    const md = await res.text();
    if (body) {
      body.innerHTML =
        window.marked && typeof window.marked.parse === "function"
          ? window.marked.parse(md)
          : "<pre>" + esc(md) + "</pre>"; // фолбэк без markdown-рендера
      body.scrollTop = 0;
    }
  } catch (e) {
    if (body) {
      body.innerHTML = `<div class="cl-note err">⚠ ${esc(
        t("changelog.loadError", { err: e.message || String(e) })
      )}</div>`;
    }
  }
}

export function closeChangelog() {
  const overlay = $("#changelogOverlay");
  if (overlay) overlay.classList.remove("show");
}

export function isChangelogOpen() {
  const overlay = $("#changelogOverlay");
  return !!(overlay && overlay.classList.contains("show"));
}

// Привязать обработчики: клик по значку версии, закрытие (✕ / клик по фону).
export function initChangelog() {
  const badge = $("#versionBadge");
  if (badge) badge.addEventListener("click", openChangelog);
  const closeBtn = $("#changelogClose");
  if (closeBtn) closeBtn.addEventListener("click", closeChangelog);
  const overlay = $("#changelogOverlay");
  if (overlay) overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeChangelog();
  });
}
