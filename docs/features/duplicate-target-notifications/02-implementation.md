# Уведомления о дублирующих/перекрывающихся целях — реализация (MVP)

**Статус:** реализовано, тесты пройдены
**Требования:** [01-requirements.md](01-requirements.md) (первоисточник поведения; не дублируется здесь)
**Язык артефакта:** русский

---

## 1. Что сделано (кратко)

Добавлен **warn-only** сигнал о пересечении «целей» (targets), объясняющий поведение
матчера `mitmproxy/engine/matcher.py::detect_socket`: когда две включённые цели одного
`kind` претендуют на одни и те же запросы, одна молча затеняет другую. Теперь
пользователь видит:

- **ситуативный toast** (янтарный, kind `warn`) — сразу после успешного создания /
  включения / сохранения правок цели (точки T1/T2/T3);
- **постоянный badge `⚠`** в строке таблицы целей с многострочным tooltip — пока
  конфликт существует (точка T4).

Блокировок нет (§5.3): действие пользователя всегда проходит, система лишь объясняет
последствия. Детекция — на клиенте (§2.5/§9.2), backend/API/БД не изменялись.

## 2. Изменённые и добавленные файлы

| Файл | Тип | Назначение |
|------|-----|------------|
| `backend/static/modules/conflicts.js` | **новый** | Чистые функции детекции: `detectConflicts`, `isConflictPair`, `urlOverlaps`, `methodsOverlap`, `conflictSeverity`, `resolveWinner`, `isDemoSocket` + построители текстов `buildConflictToast`, `buildConflictTooltip`. Без DOM/побочных эффектов — тестируется standalone. |
| `backend/static/modules/conflicts.test.mjs` | **новый** | Standalone-тесты (`node --test`), 29 кейсов: таблица случаев §3.5 (1–13), edge cases E1/E5/E6/E10, AC-19, AC-23, построители toast/tooltip. |
| `backend/static/modules/targets.js` | изменён | Интеграция: `conflictsMapOf` (try/catch, AC-23), экспорт `notifyTargetConflicts` (T1/T2/T3), warning-badge + tooltip в `targetRow` (T4, только для включённых целей — AC-19), вызовы toast в обработчиках save/toggle. |
| `backend/static/app.js` | изменён | Импорт `notifyTargetConflicts`; точка T1 — warn-toast после успешного `POST /api/settings` (строго после успеха, AC-22). |
| `backend/static/modules/utils.js` | изменён | Новый kind `warn` в `toast()` (янтарная рамка/текст) — §5.1/A6. |
| `backend/static/modules/i18n.js` | изменён | 22 ключа `targets.conflict.*` в **обоих** языках (ru + en), §8. |

> Примечание: требования §8 указывали `backend/static/i18n.js`, но активный словарь,
> используемый ES-модулями через `import { t }`, — `backend/static/modules/i18n.js`.
> Ключи добавлены именно туда (в оба языка). Файл `backend/static/i18n.js` — отдельный
> (legacy) контекст, для данной фичи не используется.

## 3. Как работает детекция

Правила (§3.2 C1–C5) повторяют поведение матчера:

- **C1** обе цели `enabled`; **C2** обе с непустым `url_match`;
- **C3** одинаковый `kind` (ws/http не пересекаются);
- **C4** `url_match` одной — подстрока другой (включая равенство), сравнение
  **регистрозависимое** (§3.6);
- **C5** для http методы пересекаются: `NULL` = «любой» пересекается со всем,
  конкретные сравниваются **регистронезависимо** (`.upper()`, E6).

**Severity** (§3.3): `HIGH` — равные `url_match` + совместимые методы; иначе `MEDIUM`.
**Победитель** (§3.4, `resolveWinner`): более длинный `url_match` побеждает
(`specific`); при равной длине — `ambiguous`; для http `NULL` против конкретного —
`methodSplit` (на конкретном методе непредсказуемо, на остальных — цель с `NULL`).

Детекция считается один раз на всю таблицу (`conflictsMapOf` в `loadTargetsView`) и
передаётся в каждую строку; toast-точки пересчитывают по копии `state.targets` с уже
применённым изменением (state на момент вызова ещё не обновлён).

## 4. Устойчивость (AC-22, AC-23)

- `notifyTargetConflicts` вызывается **строго после** успешного ответа API — при ошибке
  показывается обычный err-toast, предупреждение о конфликте не выводится (AC-22).
- Все вызовы детекции/построения текстов обёрнуты в `try/catch`: любой сбой логируется
  в `console.error` и **не блокирует** действие пользователя; badge/toast просто не
  показываются (graceful degradation, AC-23). Чистые функции дополнительно защищены от
  мусорного входа (`null`/`undefined`).

## 5. Как запускать тесты

```bash
# Frontend (детекция конфликтов) — без зависимостей:
cd backend/static/modules && node --test conflicts.test.mjs
# → 29 passed

# Backend (регрессии; требуется запущенный PostgreSQL и TESTING=1):
cd backend && TESTING=1 ../.venv/bin/python -m pytest -q
# → 344 passed
```

## 6. Покрытие Acceptance Criteria

| AC | Где реализовано / проверено |
|----|-----------------------------|
| AC-1…AC-8 (создание, T1) | `app.js` #ntAdd → `notifyTargetConflicts("created", …)`; детекция в `conflicts.js` (кейсы §3.5 в тестах) |
| AC-9…AC-11 (вкл/выкл, T3/T5) | `targets.js` data-toggleenabled: toast только при включении; badge исчезает при ререндере |
| AC-12…AC-15 (редактирование, T2) | `targets.js` data-savesetting → `notifyTargetConflicts("edited", …)` |
| AC-16…AC-19 (badge, T4) | `targetRow` (badge только для `enabled`), `loadTargetsView` (cmap), tooltip `buildConflictTooltip` |
| AC-20, AC-21 (i18n) | `modules/i18n.js` (ru+en), `window.__onLangChange` → `loadTargetsView()` |
| AC-22, AC-23 (сбой) | try/catch в `conflictsMapOf`/`notifyTargetConflicts`; тест «AC-23 (устойчивость)» |

## 7. Известные ограничения / отклонения

- **AC-14 (смена `kind` http→ws через редактирование)** недостижима в текущем UI:
  строка таблицы целей редактирует только `url_match` и `method` (селектора `kind` в
  строке нет — это ограничение существующего UI, не данной фичи). Логика детекции
  обрабатывает `kind` корректно на всех путях, где он может измениться.
- **AC-15 (формулировка toast)**: toast использует короткий шаблон `.ambiguous`
  («победитель непредсказуем»), а детальная формулировка «на {method}-запросах
  непредсказуемо, на других сработает «X»» выводится в **tooltip** badge
  (`winner.methodAnyVsSpecific`). Это соответствует дизайн-принципу §5.1/§4.3
  (короткий toast + подробности в tooltip) и задокументировано в коде. Отклонение —
  MINOR, информация доступна пользователю.
- Прочее — строго в границах Out of Scope (§9): нет backend-валидации, hard-block,
  авто-разрешения, детекции неподстроковых пересечений, регистронезависимого `url_match`.
