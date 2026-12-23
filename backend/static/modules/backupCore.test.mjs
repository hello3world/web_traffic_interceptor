/* Standalone-тесты модуля backupCore.js — запуск: node --test (make test-js).
 * DOM-free: модуль импортируется в Node без полифилов (образец —
 * scenarioSectionsCore.test.mjs).
 *
 * Фиксируемое поведение (2.3.0, полный экспорт/импорт):
 *   - backupFilename: локальное имя wti-backup-YYYY-MM-DD-HHmmss.json;
 *   - validateBackupHeader: format/version → ключ i18n-ошибки или null;
 *   - extractErrorDetail: detail из JSON-ответа FastAPI, иначе сырой текст.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupFilename,
  validateBackupHeader,
  extractErrorDetail,
} from "./backupCore.js";

test("backupFilename formats local date/time as wti-backup-YYYY-MM-DD-HHmmss.json", () => {
  const date = new Date(2026, 11, 23, 9, 5, 7); // 23 Dec 2026, 09:05:07 local
  assert.equal(backupFilename(date), "wti-backup-2026-12-23-090507.json");
});

test("backupFilename pads month/day/h/m/s to two digits", () => {
  const date = new Date(2026, 0, 2, 0, 0, 0);
  assert.equal(backupFilename(date), "wti-backup-2026-01-02-000000.json");
});

test("validateBackupHeader accepts current format/version", () => {
  assert.equal(validateBackupHeader({ format: BACKUP_FORMAT, version: BACKUP_VERSION }), null);
});

test("validateBackupHeader rejects non-objects and foreign format", () => {
  for (const doc of [null, undefined, [], "text", 42, {}, { format: "other", version: 1 }]) {
    assert.deepEqual(validateBackupHeader(doc), { key: "backup.invalidFormat" });
  }
});

test("validateBackupHeader rejects unsupported version with params", () => {
  assert.deepEqual(validateBackupHeader({ format: BACKUP_FORMAT, version: 2 }), {
    key: "backup.invalidVersion",
    params: { version: "2" },
  });
  assert.deepEqual(validateBackupHeader({ format: BACKUP_FORMAT }), {
    key: "backup.invalidVersion",
    params: { version: "?" },
  });
});

test("extractErrorDetail prefers string detail from JSON error body", () => {
  const err = new Error(JSON.stringify({ detail: "invalid backup: duplicate target socket" }));
  assert.equal(extractErrorDetail(err), "invalid backup: duplicate target socket");
});

test("extractErrorDetail joins validation detail array", () => {
  const err = new Error(
    JSON.stringify({
      detail: [
        { loc: ["body", "format"], msg: "Field required" },
        { msg: "bad value" },
      ],
    })
  );
  assert.equal(extractErrorDetail(err), "body.format: Field required; bad value");
});

test("extractErrorDetail falls back to raw message for non-JSON errors", () => {
  assert.equal(extractErrorDetail(new Error("Internal Server Error")), "Internal Server Error");
  assert.equal(extractErrorDetail("boom"), "boom");
});
