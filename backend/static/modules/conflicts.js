/* ES module: детекция дублирующих/перекрывающихся целей (warn-only).
 *
 * Чистые функции без побочных эффектов и без обращения к DOM/i18n-словарю —
 * модуль тестируется standalone через `node conflicts.test.mjs`.
 *
 * Правила детекции (требования §3, docs/features/duplicate-target-notifications/01-requirements.md)
 * повторяют поведение матчера mitmproxy/engine/matcher.py::detect_socket:
 *   C1 — обе цели включены (enabled);
 *   C2 — обе имеют непустой url_match;
 *   C3 — одинаковый kind (ws/http не пересекаются);
 *   C4 — url_match одной является подстрокой другой (включая равенство),
 *        сравнение регистрозависимое (§3.6);
 *   C5 — для http методы пересекаются: NULL = «любой» пересекается со всем,
 *        конкретные методы сравниваются регистронезависимо (E6).
 */

// Префикс демо-целей — дублирует DEMO_PREFIX из utils.js намеренно:
// utils.js тянет за собой state.js/DOM, а этот модуль должен оставаться чистым.
const DEMO_PREFIX = "[DEMO]";

export function isDemoSocket(socket) {
  return String(socket || "").startsWith(DEMO_PREFIX);
}

// Нормализация метода: NULL/undefined/"" = «любой» (null), иначе — верхний
// регистр (матчер делает .upper()).
function normMethod(m) {
  if (m === null || m === undefined || m === "") return null;
  return String(m).toUpperCase();
}

// C4: URL-перекрытие — отношение подстроки (включая равенство), регистрозависимо.
export function urlOverlaps(urlA, urlB) {
  const a = String(urlA ?? "");
  const b = String(urlB ?? "");
  return a.includes(b) || b.includes(a);
}

// C5: Method-пересечение (только для http; для ws метод не участвует).
export function methodsOverlap(methodA, methodB, kind) {
  if ((kind || "ws") !== "http") return true;
  const ma = normMethod(methodA);
  const mb = normMethod(methodB);
  if (ma === null || mb === null) return true; // NULL = «любой метод»
  return ma === mb;
}

// Предикат «пара целей конфликтует» (C1–C5, требования §3.2).
export function isConflictPair(a, b) {
  if (!a || !b || a.socket === b.socket) return false; // E2: сама с собой — не конфликт
  // C1 + C2: только включённые цели с непустым url_match.
  if (!a.enabled || !b.enabled) return false;
  if (!a.url_match || !b.url_match) return false;
  // C3: одинаковый kind.
  const kindA = a.kind || "ws";
  if (kindA !== (b.kind || "ws")) return false;
  // C4: URL-перекрытие.
  if (!urlOverlaps(a.url_match, b.url_match)) return false;
  // C5: Method-перекрытие (для http).
  return methodsOverlap(a.method, b.method, kindA);
}

// Severity (§3.3): HIGH — «полный дубль», MEDIUM — «частичное перекрытие».
export function conflictSeverity(a, b) {
  if (String(a.url_match) !== String(b.url_match)) return "MEDIUM";
  if ((a.kind || "ws") !== "http") return "HIGH"; // ws: url равны → полный дубль
  const ma = normMethod(a.method);
  const mb = normMethod(b.method);
  // Оба NULL или оба равны (регистронезависимо) → HIGH; NULL против
  // конкретного → MEDIUM. Разные конкретные методы сюда не попадают (нет C5).
  return ma === mb ? "HIGH" : "MEDIUM";
}

// Кто побеждает на общих запросах (§3.4). Возвращает один из вариантов:
//   { type: "specific", socket }    — победитель определён (более длинный url_match);
//   { type: "ambiguous" }           — равная длина, методы совпадают → непредсказуемо;
//   { type: "methodSplit", socket, method } — равная длина, у одной method=NULL,
//                                     у другой конкретный: на {method}-запросах
//                                     непредсказуемо, на остальных — {socket}.
export function resolveWinner(a, b) {
  const lenA = String(a.url_match).length;
  const lenB = String(b.url_match).length;
  if (lenA !== lenB) {
    return { type: "specific", socket: lenA > lenB ? a.socket : b.socket };
  }
  // Равная длина при выполненном C4 означает равные url_match.
  const ma = normMethod(a.method);
  const mb = normMethod(b.method);
  if ((a.kind || "ws") === "http" && ma !== mb) {
    // Конфликт возможен только когда один метод NULL, а другой конкретный.
    const any = ma === null ? a : b;
    const spec = ma === null ? b : a;
    return { type: "methodSplit", socket: any.socket, method: normMethod(spec.method) };
  }
  return { type: "ambiguous" };
}

// Главная функция: карта socket → список конфликтов цели.
// Каждый элемент: { other, severity, winner } (симметрично для обеих целей).
export function detectConflicts(targets) {
  const list = Array.isArray(targets) ? targets : [];
  const map = {};
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (!a || !b || a.socket === b.socket) continue;
      if (!isConflictPair(a, b)) continue;
      const severity = conflictSeverity(a, b);
      const winner = resolveWinner(a, b);
      (map[a.socket] ||= []).push({ other: b, severity, winner });
      (map[b.socket] ||= []).push({ other: a, severity, winner });
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Построение текстов (чистые функции; tf — функция перевода t(key, params))
// ---------------------------------------------------------------------------

// Сводная строка toast (§5.1, §4.3). trigger ∈ {created, enabled, edited}.
// Возвращает null, если конфликтов нет.
export function buildConflictToast(tf, trigger, name, conflicts) {
  if (!conflicts || !conflicts.length) return null;
  const count = conflicts.length;
  const params = { name, count };
  let suffix;
  if (count > 1) {
    // Несколько конфликтов — одна сводная строка (§4.3).
    suffix = "multi";
  } else {
    const w = conflicts[0].winner;
    // Для methodSplit на общих (конкретного метода) запросах победитель тоже
    // непредсказуем → используем шаблон ambiguous (детали — в tooltip badge).
    suffix = w.type === "specific" ? "one" : "ambiguous";
    params.other = conflicts[0].other.socket;
    if (w.type === "specific") params.winner = w.socket;
  }
  return tf(`targets.conflict.toast.${trigger}.${suffix}`, params);
}

// Многострочный текст tooltip для badge (§5.2): заголовок-резюме, до трёх
// конфликтов с деталями (имя, url_match, method, кто побеждает, severity),
// «+ ещё N», подсказка «что делать».
export function buildConflictTooltip(tf, conflicts) {
  if (!conflicts || !conflicts.length) return "";
  const lines = [];
  lines.push(conflicts.length === 1
    ? tf("targets.conflict.badgeTitle")
    : tf("targets.conflict.badgeTitleMulti", { count: conflicts.length }));
  for (const c of conflicts.slice(0, 3)) {
    const o = c.other;
    lines.push("");
    const header = c.severity === "HIGH"
      ? tf("targets.conflict.tooltip.header.full", { other: o.socket })
      : tf("targets.conflict.tooltip.header.partial", { other: o.socket });
    lines.push(isDemoSocket(o.socket) ? `${header} ${tf("targets.conflict.tooltip.demo")}` : header);
    lines.push(tf("targets.conflict.tooltip.otherUrl", { url: o.url_match }));
    if ((o.kind || "ws") === "http") {
      lines.push(o.method
        ? tf("targets.conflict.tooltip.otherMethod.specific", { method: o.method })
        : tf("targets.conflict.tooltip.otherMethod.any"));
    }
    const w = c.winner;
    if (w.type === "specific") {
      lines.push(tf("targets.conflict.tooltip.winner.specific", { winner: w.socket }));
    } else if (w.type === "methodSplit") {
      lines.push(tf("targets.conflict.tooltip.winner.methodAnyVsSpecific", { method: w.method, winner: w.socket }));
    } else {
      lines.push(tf("targets.conflict.tooltip.winner.ambiguous"));
    }
  }
  if (conflicts.length > 3) {
    lines.push("", tf("targets.conflict.tooltip.more", { count: conflicts.length - 3 }));
  }
  lines.push("", tf("targets.conflict.tooltip.hint"));
  return lines.join("\n");
}
