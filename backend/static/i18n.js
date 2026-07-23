/* Локализация интерфейса: RU/EN. Язык хранится в localStorage (ключ wti_lang). */

const I18N = {
  ru: {
    "header.subtitle": "аддон для mitmproxy",
    "lang.toggleTitle": "Сменить язык (RU/EN)",
    "tab.logs": "Логи",
    "tab.rules": "Правила",
    "tab.templates": "Шаблоны",

    "status.connecting": "подключение…",
    "status.live": "в реальном времени",
    "status.reconnecting": "переподключение…",

    "logs.allTargets": "Все цели",
    "logs.allTypes": "Все типы",
    "logs.changedOnly": "Только изменённые",
    "logs.searchPh": "Поиск по тексту…",
    "logs.pause": "⏸ Пауза",
    "logs.resume": "▶ Продолжить",
    "logs.clear": "🗑 Очистить",
    "logs.emptyTitle": "Пока нет трафика.",
    "logs.emptyHint1": "Направьте браузер через прокси",
    "logs.emptyHint2": "— как только пойдёт трафик,",
    "logs.emptyHint3": "здесь появятся WebSocket-соединения (🔌), WS-кадры и HTTP-запросы/ответы по вашим целям.",
    "logs.clearConfirm": "Очистить все логи? Действие необратимо.",
    "logs.cleared": "Логи очищены",

    "log.before": "Было (исходное)",
    "log.after": "Стало (подменено)",
    "log.message": "Сообщение",
    "log.changed": "✎ изменено",
    "log.unchanged": "без изменений",
    "log.reqSuffix": " · запрос",
    "log.respSuffix": " · ответ",
    "conn.open": "соединение открыто",
    "conn.close": "соединение закрыто",
    "conn.noRules": "нет правил · задайте «URL содержит»",

    "rules.target": "Цель:",
    "rules.pullTemplate": "Подтянуть шаблон:",
    "rules.savedTemplateOpt": "— сохранённый шаблон —",
    "rules.newTarget": "+ Новая цель",
    "rules.name": "Имя",
    "rules.namePh": "напр. Settings API",
    "rules.type": "Тип",
    "rules.urlContains": "URL содержит",
    "rules.methodHttp": "Метод (HTTP)",
    "rules.any": "любой",
    "rules.createTarget": "Создать цель",
    "rules.templateLabel": "Шаблон:",
    "rules.editHint": "— поля шаблона; отредактируйте при необходимости и создайте правила set_path",
    "rules.genFromTemplate": "⚙ Создать правила из шаблона",
    "rules.bodyFromTemplate": "⬇ Заменить тело целиком",
    "rules.bodyHint": "Заменить всё тело ответа/запроса этим JSON целиком (можно добавить больше элементов)",
    "rules.noTargets": "Целей пока нет. Нажмите «+ Новая цель», чтобы добавить WebSocket или HTTP.",
    "rules.noRules": "Правил пока нет.",
    "rules.methodLabel": "Метод:",
    "rules.urlContainsLabel": "URL содержит:",
    "rules.save": "Сохранить",
    "rules.disableSub": "⏸ Отключить подмену",
    "rules.enableSub": "▶ Включить подмену",
    "rules.disableConfirm": "Отключить подмену для цели «{name}»? Трафик перестанет подменяться.",
    "rules.enableConfirm": "Включить подмену для цели «{name}»? Подмена возобновится.",
    "rules.subDisabled": "Подмена для «{name}» отключена",
    "rules.subEnabled": "Подмена для «{name}» включена",
    "rules.delTargetTitle": "Удалить цель вместе с правилами",
    "rules.delTargetConfirm": "Удалить цель «{name}» вместе со всеми её правилами?",
    "rules.settingsSaved": "Настройки «{name}» сохранены",
    "rules.targetDeleted": "Цель «{name}» удалена",
    "rules.targetCreated": "Цель «{name}» создана",
    "rules.enterNameUrl": "Укажите имя и URL-подстроку цели",

    "form.type": "Тип",
    "form.setKeyOpt": "set_key (по ключу)",
    "form.replaceOpt": "replace (по значению)",
    "form.key": "Ключ",
    "form.searchValue": "Искомое значение",
    "form.newValue": "Новое значение",
    "form.valueType": "Тип значения",
    "form.direction": "Направление",
    "form.add": "+ Добавить",

    "rule.added": "Правило добавлено",
    "rule.bodyAdded": "Правило полной подмены тела создано",
    "rule.bodyDescr": "тело целиком →",
    "rule.fillFields": "Заполните поля правила",
    "rule.enabled": "Правило включено",
    "rule.disabled": "Правило выключено",
    "rule.deleted": "Правило удалено",
    "rule.on": "вкл",

    "dir.both": "запрос+ответ",
    "dir.request": "запрос",
    "dir.response": "ответ",

    "gen.created": "Создано/обновлено правил: {n}",
    "gen.noChanges": "Изменений не найдено — правила не созданы",
    "gen.selectTarget": "Для генерации правил выберите цель",
    "gen.parseFail": "Не удалось разобрать шаблон: {err}",

    "tpl.namePh": "Название (напр. Тестовый кадр)",
    "tpl.targetOpt": "— цель —",
    "tpl.dirTitle": "Направление правил",
    "tpl.rawPh": "Вставьте сюда сырой JSON-кадр из лога…",
    "tpl.parse": "Разложить на поля",
    "tpl.clear": "Очистить",
    "tpl.save": "💾 Сохранить",
    "tpl.saveGen": "⚙ Сохранить и создать правила",
    "tpl.saveBody": "⬇ Сохранить и заменить тело",
    "tpl.savedList": "Сохранённые шаблоны",
    "tpl.open": "Открыть",
    "tpl.rulesBtn": "⚙ Правила",
    "tpl.empty": "Пока нет сохранённых шаблонов.",
    "tpl.loading": "Загрузка…",
    "tpl.parseFirst": "Сначала разложите шаблон на поля",
    "tpl.pasteJson": "Вставьте JSON",
    "tpl.badJson": "Некорректный JSON: {err}",
    "tpl.parsed": "Разложено на поля",
    "tpl.enterName": "Укажите название шаблона",
    "tpl.saved": "Шаблон сохранён",
    "tpl.delConfirm": "Удалить шаблон «{name}»?",
    "tpl.deleted": "Шаблон удалён",

    "fields.none": "В шаблоне нет полей.",
    "fields.changedCount": "изменено полей: {n}",
    "fields.noChanges": "нет изменений",

    "common.loadError": "Ошибка загрузки: {err}",
  },

  en: {
    "header.subtitle": "mitmproxy addon",
    "lang.toggleTitle": "Switch language (RU/EN)",
    "tab.logs": "Logs",
    "tab.rules": "Rules",
    "tab.templates": "Templates",

    "status.connecting": "connecting…",
    "status.live": "live",
    "status.reconnecting": "reconnecting…",

    "logs.allTargets": "All targets",
    "logs.allTypes": "All types",
    "logs.changedOnly": "Changed only",
    "logs.searchPh": "Search text…",
    "logs.pause": "⏸ Pause",
    "logs.resume": "▶ Resume",
    "logs.clear": "🗑 Clear",
    "logs.emptyTitle": "No traffic yet.",
    "logs.emptyHint1": "Point your browser at the proxy",
    "logs.emptyHint2": "— once traffic flows,",
    "logs.emptyHint3": "WebSocket connections (🔌), WS frames and HTTP requests/responses for your targets will appear here.",
    "logs.clearConfirm": "Clear all logs? This cannot be undone.",
    "logs.cleared": "Logs cleared",

    "log.before": "Before (original)",
    "log.after": "After (modified)",
    "log.message": "Message",
    "log.changed": "✎ modified",
    "log.unchanged": "unchanged",
    "log.reqSuffix": " · request",
    "log.respSuffix": " · response",
    "conn.open": "connection opened",
    "conn.close": "connection closed",
    "conn.noRules": "no rules · set “URL contains”",

    "rules.target": "Target:",
    "rules.pullTemplate": "Load template:",
    "rules.savedTemplateOpt": "— saved template —",
    "rules.newTarget": "+ New target",
    "rules.name": "Name",
    "rules.namePh": "e.g. Settings API",
    "rules.type": "Type",
    "rules.urlContains": "URL contains",
    "rules.methodHttp": "Method (HTTP)",
    "rules.any": "any",
    "rules.createTarget": "Create target",
    "rules.templateLabel": "Template:",
    "rules.editHint": "— template fields; edit if needed and create set_path rules",
    "rules.genFromTemplate": "⚙ Create rules from template",
    "rules.bodyFromTemplate": "⬇ Replace whole body",
    "rules.bodyHint": "Replace the entire response/request body with this JSON (you can add more items)",
    "rules.noTargets": "No targets yet. Click “+ New target” to add a WebSocket or HTTP one.",
    "rules.noRules": "No rules yet.",
    "rules.methodLabel": "Method:",
    "rules.urlContainsLabel": "URL contains:",
    "rules.save": "Save",
    "rules.disableSub": "⏸ Disable substitution",
    "rules.enableSub": "▶ Enable substitution",
    "rules.disableConfirm": "Disable substitution for “{name}”? Traffic will pass through unmodified.",
    "rules.enableConfirm": "Enable substitution for “{name}”? Substitution will resume.",
    "rules.subDisabled": "Substitution disabled for “{name}”",
    "rules.subEnabled": "Substitution enabled for “{name}”",
    "rules.delTargetTitle": "Delete target with its rules",
    "rules.delTargetConfirm": "Delete target “{name}” and all its rules?",
    "rules.settingsSaved": "Settings for “{name}” saved",
    "rules.targetDeleted": "Target “{name}” deleted",
    "rules.targetCreated": "Target “{name}” created",
    "rules.enterNameUrl": "Enter the target name and URL substring",

    "form.type": "Type",
    "form.setKeyOpt": "set_key (by key)",
    "form.replaceOpt": "replace (by value)",
    "form.key": "Key",
    "form.searchValue": "Match value",
    "form.newValue": "New value",
    "form.valueType": "Value type",
    "form.direction": "Direction",
    "form.add": "+ Add",

    "rule.added": "Rule added",
    "rule.bodyAdded": "Full-body override rule created",
    "rule.bodyDescr": "whole body →",
    "rule.fillFields": "Fill in the rule fields",
    "rule.enabled": "Rule enabled",
    "rule.disabled": "Rule disabled",
    "rule.deleted": "Rule deleted",
    "rule.on": "on",

    "dir.both": "request+response",
    "dir.request": "request",
    "dir.response": "response",

    "gen.created": "Rules created/updated: {n}",
    "gen.noChanges": "No changes found — no rules created",
    "gen.selectTarget": "Select a target to generate rules",
    "gen.parseFail": "Failed to parse template: {err}",

    "tpl.namePh": "Name (e.g. Test frame)",
    "tpl.targetOpt": "— target —",
    "tpl.dirTitle": "Rule direction",
    "tpl.rawPh": "Paste a raw JSON frame from the log here…",
    "tpl.parse": "Split into fields",
    "tpl.clear": "Clear",
    "tpl.save": "💾 Save",
    "tpl.saveGen": "⚙ Save and create rules",
    "tpl.saveBody": "⬇ Save and replace body",
    "tpl.savedList": "Saved templates",
    "tpl.open": "Open",
    "tpl.rulesBtn": "⚙ Rules",
    "tpl.empty": "No saved templates yet.",
    "tpl.loading": "Loading…",
    "tpl.parseFirst": "First split the template into fields",
    "tpl.pasteJson": "Paste JSON",
    "tpl.badJson": "Invalid JSON: {err}",
    "tpl.parsed": "Split into fields",
    "tpl.enterName": "Enter a template name",
    "tpl.saved": "Template saved",
    "tpl.delConfirm": "Delete template “{name}”?",
    "tpl.deleted": "Template deleted",

    "fields.none": "The template has no fields.",
    "fields.changedCount": "changed fields: {n}",
    "fields.noChanges": "no changes",

    "common.loadError": "Load error: {err}",
  },
};

let currentLang = localStorage.getItem("wti_lang") || "ru";
if (!I18N[currentLang]) currentLang = "ru";

function getLang() {
  return currentLang;
}

// Перевод по ключу с подстановкой параметров {name}, {n}, {err}.
function t(key, params) {
  const dict = I18N[currentLang] || I18N.ru;
  let s = dict[key];
  if (s === undefined) s = (I18N.ru[key] !== undefined ? I18N.ru[key] : key);
  if (params) {
    for (const p of Object.keys(params)) {
      s = s.replace(new RegExp(`\\{${p}\\}`, "g"), params[p]);
    }
  }
  return s;
}

// Применить перевод к статическим элементам разметки.
function applyStaticI18n() {
  document.querySelectorAll("[data-i18n]").forEach((n) => {
    n.textContent = t(n.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-ph]").forEach((n) => {
    n.setAttribute("placeholder", t(n.getAttribute("data-i18n-ph")));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((n) => {
    n.setAttribute("title", t(n.getAttribute("data-i18n-title")));
  });
  const btn = document.querySelector("#langToggle");
  if (btn) {
    btn.textContent = "🌐 " + currentLang.toUpperCase();
    btn.setAttribute("title", t("lang.toggleTitle"));
  }
  document.documentElement.setAttribute("lang", currentLang);
}

// Сменить язык, сохранить и перерисовать динамику (через хук приложения).
function setLang(lang) {
  if (!I18N[lang]) return;
  currentLang = lang;
  localStorage.setItem("wti_lang", lang);
  applyStaticI18n();
  if (typeof window.__onLangChange === "function") window.__onLangChange();
}

function toggleLang() {
  setLang(currentLang === "ru" ? "en" : "ru");
}
