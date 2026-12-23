/* ES module: pure helpers for full backup/restore (no DOM dependencies). */

export const BACKUP_FORMAT = "web-traffic-interceptor-backup";
export const BACKUP_VERSION = 1;

const pad2 = (n) => String(n).padStart(2, "0");

/** Local-time backup filename: wti-backup-YYYY-MM-DD-HHmmss.json. */
export function backupFilename(now = new Date()) {
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `wti-backup-${date}-${time}.json`;
}

/**
 * Validate backup envelope (format + version) before POST.
 * Returns null when valid, otherwise { key, params } for an i18n error toast.
 */
export function validateBackupHeader(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.format !== BACKUP_FORMAT) {
    return { key: "backup.invalidFormat" };
  }
  if (doc.version !== BACKUP_VERSION) {
    const version = doc.version === undefined || doc.version === null ? "?" : doc.version;
    return { key: "backup.invalidVersion", params: { version: String(version) } };
  }
  return null;
}

/**
 * Extract human-readable error from an api() failure: FastAPI errors are JSON
 * {"detail": "..."}, while api() puts the raw response text into err.message.
 */
export function extractErrorDetail(err) {
  const raw = err && err.message !== undefined ? String(err.message) : String(err);
  try {
    const data = JSON.parse(raw);
    if (data && typeof data.detail === "string") return data.detail;
    if (data && Array.isArray(data.detail)) {
      return data.detail
        .map((item) => {
          if (item && typeof item === "object" && item.msg) {
            const loc = Array.isArray(item.loc) ? item.loc.join(".") : "";
            return loc ? `${loc}: ${item.msg}` : String(item.msg);
          }
          return String(item);
        })
        .join("; ");
    }
  } catch {
    /* not JSON — fall through to the raw text */
  }
  return raw;
}
