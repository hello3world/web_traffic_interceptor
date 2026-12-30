# Changelog

All notable changes to **WebTraffic Interceptor** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
(`MAJOR.MINOR.PATCH`).

> **Single source of truth.** The version shown in the app UI (header badge) and
> served by `GET /api/version` is parsed from the **newest** `## [x.y.z]` entry
> below. `GET /api/changelog` returns this whole file. The `/orchestrator` skill
> maintains this file automatically after every change: it classifies the change
> importance, bumps the version, prepends a new entry, and keeps
> [`pyproject.toml`](pyproject.toml) `[project].version` in sync.
> Never edit or delete existing entries — only add new ones on top.

## [2.6.1] - 2026-12-30

### Changed

- **One-line scenario cards on the Scenarios tab.** Each scenario row is now a
  single line: selection checkbox, drag handle, status badge, name and
  description on the left; target/kind badges, rules count and the controls
  (activate toggle, edit ✎, delete ✕) at the end of the same line. Name,
  description and target badge truncate with tooltips instead of wrapping, so
  the list stays compact both in the flat view and inside section groups.

## [2.6.0] - 2026-12-29

### Added

- **Scenario cloning on the Scenarios tab.** Every scenario card now has a
  selection checkbox (also inside section groups; clicking it does not open the
  editor or start drag-and-drop). Selecting one or more scenarios shows an
  action panel at the top of the Scenarios tab with the selected count, a
  «Clone» button and «Clear selection». Cloning reads each selected scenario
  (`GET /api/scenarios/{id}`) and creates a copy via `POST /api/scenarios` with
  the same description, target, section and rules (order preserved); the copy
  is always inactive and its name gets a visible ` (cloned)` suffix, with
  ` (cloned 2)`, ` (cloned 3)`… on name collisions (including multiple clones
  in one batch). Per-scenario failures do not abort the rest; a summary toast
  reports created/failed counts and the list reloads with the selection
  cleared. New i18n keys `scen.mass.*` / `scen.clone.*` in ru/en; selection
  lives in `state.scenarioSelection` and is pruned on list reload or deletion
  and cleared on tab switch.

## [2.5.0] - 2026-12-24

### Added

- **Collapsible sections on the Targets page.** Target sections and nested
  subsections now have the same chevron collapse/expand as scenario sections:
  clicking ▾/▸ hides the group's targets and descendant subsections while the
  group header stays visible and remains a drag-and-drop drop zone. Collapsed
  state is client-side and session-only (`state.collapsedTargetSections`);
  collapsed rows stay in the DOM hidden, so selection, bulk actions and
  unsaved drafts survive collapsing, focus returns to the chevron, and the
  «No section» group is collapsible too. The chevron is larger (32×32 hit
  area, with hover background and `aria-expanded`) on both Scenarios and
  Targets; update i18n keys `targets.section.collapseTitle`/`expandTitle` in
  ru/en and node tests for the collapse helpers.
- **Adaptive layout down to ~868px (no mobile).** Header elements no longer
  scatter when the window narrows: below 1280px the header deterministically
  shows logo + actions on the first row and a full-width tab bar on the
  second (single row at 1280px+), and tabs/buttons never wrap mid-label.
  Target table action buttons stay on one line instead of stacking (below
  1024px the «Сценарии»/«Сохранить» buttons shrink to icon-only with tooltips),
  group headers wrap, and the table compacts its paddings and column widths
  so it fits its wrapper down to 868px without breaking the page or clipping
  the «— Без секции —» select; traffic, scenarios, templates and help tabs
  stack cleanly at the same widths.

## [2.4.0] - 2026-12-24

### Added

- **Nested target sections and scenario sections (subsections).** Sections of
  both kinds can now have a parent, so e.g. an «QA environment» section can
  contain page- or block-level subsections with their own targets and
  scenarios. Migration 006 (`nested_sections`) is additive and idempotent: it
  adds a nullable self-referencing `parent_id` (`ON DELETE SET NULL`) and an
  index to `sections` and `scenario_sections`; **existing sections remain
  top-level (`parent_id IS NULL`) with all their targets, scenarios and
  bindings untouched**. Deleting a parent promotes its children to top level
  instead of deleting them. `POST /api/sections`, `POST
  /api/scenario-sections` and their `PUT /{id}` accept optional `parent_id`
  (absent → unchanged on rename, `null` → top level, integer → reparent);
  unknown parents and cycles are rejected with 422, list/detail responses
  expose `parent_id`. The UI renders the section tree in DFS order with
  depth indentation (both tabs): parent selector in the create and inline
  rename forms, a quick «↳» button to create a subsection, sibling-scoped
  ↑/↓ that move a whole subtree (full DFS permutation sent to `/reorder`),
  collapse hides descendants of a scenario section, and target/scenario
  section selects are tree-indented. With zero sections the flat rendering
  is unchanged; backup export/import preserves and remaps `parent_id` while
  old flat backups still import. New i18n keys in both ru/en and node tests
  for the tree helpers.

## [2.3.0] - 2026-12-23

### Added

- **Full backup and restore of all targets, scenarios and templates as one
  JSON file (export / import, replace-all).** `GET /api/backup/export`
  downloads a deterministic `wti-backup-YYYYMMDD-HHMMSS.json` document
  (`format: "web-traffic-interceptor-backup"`, `version: 1`) with target
  sections, scenario sections, targets (WS/HTTP), scenarios with their rules
  in order (status, `is_base`, section bindings) and message templates; match
  diagnostics and timestamps are omitted, and traffic logs are never included.
  `POST /api/backup/import` validates the whole document before touching the
  database (format/version, duplicate ids/names/sockets, unknown target or
  section references, empty scenario names — 422 with a string `detail`) and
  then replaces all targets, scenarios, sections and templates in a single
  transaction, assigning fresh section/scenario ids and remapping section
  bindings, normalizing section `order_index` to `0..N-1`, resetting match
  counters and preserving logs. Header buttons «⬇ Экспорт» / «⬆ Импорт»
  download the backup and restore it after a confirmation warning, then
  refresh the targets list and the active tab (RU/EN).

## [2.2.2] - 2026-11-23

### Added

- **`make proxy-host` + `make browser-host` — run mitmproxy on the host
  instead of the container.** Docker Desktop's VM cannot reach LAN subnets
  routed behind the local gateway (e.g. a miner firmware UI on another VLAN):
  the proxied browser hung on such targets while a direct connection worked.
  `proxy-host` runs the same addon via `.venv` mitmdump against the Docker
  backend (`127.0.0.1:8888`) on its own port **8889** (`HOST_PROXY_PORT`), so
  it coexists with the container proxy (8887) and host routing applies — the
  traffic stays interceptable. `browser-host` launches Chrome through it with
  the host CA and a **separate profile** (`~/.wsi-chrome-host`) — a running
  Chrome ignores `--proxy-server` of a second launch on the same profile, so
  sharing `~/.wsi-chrome` silently kept traffic on the container proxy
  (`launch-chrome.sh` gained `WSI_CA_FILE` and a `~/.mitmproxy` fallback).

## [2.2.1] - 2026-11-15

### Fixed

- **The «Цели» tab crashed with «Ошибка загрузки» (regression of 2.1.0).**
  `loadTargetsView` calls `exitTargetRenameMode()` (rename mode must not
  survive a network reload of the tab), but the symbol was missing from the
  named import of `targetsRename.js` — every opening of the targets tab threw
  `ReferenceError` and rendered the error state instead of the target list.
  Fixed the import; added a source-scan regression test
  (`targetsRename.test.mjs`) locking that every `targetsRename.js` export
  called in `targets.js` is imported — pytest/ruff/node pure-module tests
  could not catch this class of DOM-module wiring bug.

## [2.2.0] - 2026-11-15

### Added

- **Scenarios can be grouped into sections («Сценарии» tab), mirroring the
  target-sections pattern.** Migration 005 adds `scenario_sections` (same
  shape as `sections`: unique name via `lower(btrim(name))`, unique
  `order_index`, `created_at`) and a nullable `scenarios.section_id` FK with
  `ON DELETE SET NULL` — deleting a section unbinds its scenarios, never
  deletes them; existing scenarios stay section-less. New REST router
  `/api/scenario-sections` (GET/POST, static PUT `/reorder` declared before
  PUT `/{id}`, DELETE; 422/409/404 with string `detail`, same name validation,
  case-insensitive uniqueness and transactional reorder as target sections;
  protected by the existing `/api` auth middleware). Binding goes through the
  existing whole-document `PUT /api/scenarios/{id}`: `section_id` is
  three-state via `exclude_unset` (absent → unchanged, null → unbind, int →
  bind; unknown section → 422), so the rules-replacement contract is
  untouched; scenario list and detail responses now include `section_id`.
  Interception is unaffected — the internal rules payload does not change.
  In the UI the list renders N+1 collapsible groups («Без секции» always
  last) with a section creation panel, inline rename, delete-with-confirm,
  manual ↑/↓ order and drag&drop of scenario cards between sections (a move
  re-saves the full document, preserving all rules); the scenario editor
  gains a «Секция» select as the keyboard alternative. Base scenarios are
  grouped like any other; card actions (toggle, edit, delete, rules count)
  are unchanged, and with zero sections the list stays flat as before. New
  UI logic lives in `scenarioSections.js` (DI pattern of `targetsRename.js`),
  pure grouping/collapse logic in DOM-free `scenarioSectionsCore.js` with
  node tests; new i18n keys in both ru/en, shared section texts reused.

## [2.1.0] - 2026-11-15

### Added

- **Targets can be renamed in place («✎» on «Цели»).** The target name is the
  `settings.socket` primary key, so renaming is a cascading identifier change,
  not a display alias: new endpoint `POST /api/settings/{socket:path}/rename`
  with body `{"new_socket": "…"}` updates the key and, in one transaction,
  `scenarios.socket` (FK recreated with `ON UPDATE CASCADE` by migration 004,
  `ON DELETE CASCADE` preserved) plus `messages.socket` and `logs.socket`
  (updated manually — they have no FK), so scenarios, templates and traffic
  history keep their link to the target. Interception is unaffected: the
  matcher keys on `url_match`, which never changes. Validation mirrors the
  sections precedent (404 missing target → 422 empty/whitespace name after
  trim → 409 duplicate); renaming to the same name is an idempotent no-op
  (200). The endpoint is protected by the existing `/api` auth middleware.
  In the UI the name cell turns into an inline input with ✓/✕ (same pattern
  as section renaming: Enter saves, Esc/outside click cancels, one rename
  mode at a time), errors are classified toasts that keep the typed value,
  and after success the local state (scenario/traffic filters, multi-select,
  inline drafts, traffic records) and the target selects are remapped without
  a page reload. New i18n keys in both ru/en; migration 004 is additive and
  idempotent, existing data is preserved.

## [2.0.1] - 2026-11-15

### Fixed

- **Scenario editor no longer loses an unsubmitted rule on «💾 Сохранить».**
  The add/edit rule form committed its payload to the draft only on its own
  submit («+ Добавить» / «Сохранить правку»), while saving the scenario
  serialized just `editor.rules` — a filled but unsubmitted form was silently
  dropped and the «saved» toast appeared without the rule. `persistScenario()`
  now commits the open rule form into the draft before serialization (shared
  pure `ruleFormDraft` in `rulesCore.js`, also used by the form submit): a valid
  form is added/merged into the draft, a filled-but-invalid form (empty required
  fields, broken `set_body` JSON) blocks the save with the usual error toast and
  keeps the data, an untouched add form is ignored. Covers the save button,
  Ctrl+Enter and the generate-from-template path in «new» mode; form button
  behavior («+ Добавить» stays open, edit collapses) is unchanged.

## [2.0.0] - 2026-11-14

### Changed

- **BREAKING — scenarios are the only substitution mechanism.** Standalone rules
  are gone: every substitution rule now lives inside a scenario of a target.
  The «Правила» tab, its rule list, detail panel and bulk actions were removed;
  rules are created and edited only in the scenario editor (draft mode, applied
  on «💾 Сохранить»). The target master switch (⏸/▶ on «Цели») is unchanged and
  still disables all substitution for a target, including active scenarios.
- **BREAKING — deleting a target is now CASCADE.** `DELETE /api/settings/{socket}`
  removes the target together with **all** its scenarios and their rules (active
  and inactive). The former `409 target has scenarios` guard is gone, both for
  single and mass deletion. Confirmations now state how many scenarios will be
  deleted («Вместе с ней удалится сценариев: N»).
- **Targets table:** column «Правил» → «Сценариев» (counts scenarios, including
  the base one; **not sortable**), row button «→ Правила» → «→ Сценарии» — it
  opens the Scenarios tab **filtered by that target**.
- **Deterministic merge order.** Base scenarios of a target apply first, user
  scenarios on top of them; inside each group the scenario with the **lower id**
  wins a slot conflict, inside a scenario the rule with the **higher order**
  wins. The active-scenarios banner (≥2) now spells this order out.
- **Match diagnostics attribution.** `match_count` / `last_match_at` are
  incremented for **every enabled `set_path` rule whose path actually changed a
  value** and for `set_body` when the body was replaced, across **all active
  scenarios** of the target — even when the rule lost the slot conflict and its
  value was overwritten. It reports “the rule matched”, not “the rule won”.
  `direction` is ignored (1.x parity). `set_key` / `replace_value` still do not
  increment counters: the engine reports changed paths and the `__body__` marker
  only.
- **Template generation writes into a scenario.** Both entry points are kept:
  «+ из шаблона» inside the scenario editor (rules go into the open scenario;
  a brand-new scenario is persisted first) and the «Шаблоны» tab with a new
  scenario selector (empty value = the target's base scenario).
- **`set_body` generation is an upsert.** «⬇ Заменить тело целиком» / «Сохранить
  и заменить тело» now replaces the previous `set_body` of the same direction in
  the same scenario instead of piling up duplicates. Regenerated rules start
  with fresh counters.
- Tooling: `ruff` 0.17 `SIM102` is ignored per-file for
  `mitmproxy/engine/transformations.py` — the interception engine is frozen in
  this release and was not reformatted.

### Added

- **Base scenario per target** — «Базовые правила · {target}» (`is_base=true`,
  created `active`). It is the container for migrated standalone rules and the
  default receiver of template generation. In the UI it is an ordinary scenario:
  it can be renamed, deactivated, edited and deleted.
- **Scenario editor upgrades:** per-rule diagnostics badges (`● N сопост.`,
  `⚠ нет совпадений`, `активно`, `отключено`), the `перекрыто` badge, a conflict
  banner with «Отключить перекрытые set_path», ↑/↓ reordering and the
  «+ из шаблона» generation panel with the flat field editor.
- **Scenarios tab target filter** («Цель:» / «Все цели») with a dedicated empty
  state and a «Показать все цели» reset button.
- **Templates tab scenario selector** next to the target selector, refreshed on
  target change and after generation; disabled while no target is chosen.
- `POST /api/messages/{id}/generate-rules?all=<bool>&scenario_id=<id>&mode=path|body`
  → `{created, rules}`. Without `scenario_id` the target's base scenario is
  found or created.
- `scenario_rules.match_count` / `scenario_rules.last_match_at`. Whole-document
  `PUT /api/scenarios/{id}` recreates rule rows but **restores counters** by the
  identity key `(rule_type, match_key, match_value, direction)`.
- Tests: `test_migration_003.py` (transfer, idempotency, orphan archive, DROP,
  frozen 001/002), `test_internal_rules_equivalence.py` (payload equivalence
  before/after plus the orphan-bucket delta), `test_consolidation.py` (counter
  attribution, counter preservation on `PUT`, `ensure_base_scenario`, editor
  render guard) and `rulesCore.test.mjs` (DOM-free draft logic, 8 cases).
  Cascade deletion and template generation are covered in `test_api.py`,
  `test_scenarios.py`, `test_migrations.py`, `test_sections.py` and
  `test_integration.py`. Totals: 423 pytest (was 344), 62 `node --test` (was 53).

### Removed

- **BREAKING:** all `/api/rules*` endpoints — they now return `404`
  (`backend/app/routers/rules.py` deleted).
- **BREAKING:** the `rules` table, dropped by migration `003`. Rules without a
  matching target are archived to `rules_orphaned_003` before the drop.
- The «Правила» tab and `backend/static/modules/rules.js`; bulk actions on rules
  (select all / enable / disable / delete) and the read-only rule detail panel.
  Pure draft logic moved to the new DOM-free `rulesCore.js`, the rule form to
  `ruleForm.js`.
- Dead i18n keys of the removed tab in **both** dictionaries
  (`backend/static/modules/i18n.js`, `backend/static/i18n.js`); RU/EN key sets
  stay identical (346 keys per language in the live dictionary).

### Fixed

- **Scenario editor showed an empty rule list on open.** `buildModal()` built the
  containers but never rendered the draft, so rules appeared only after the first
  click («+ Добавить правило», target change) and switching the language wiped the
  list of an open editor. Pre-existing since the scenarios MVP, but blocking in
  2.0.0: the editor is now the only place where rules are visible and editable.
  The draft is rendered immediately on open and on every rebuild.
- **Rule descriptors are localized.** «ключ / путь / значение» in a scenario rule
  row were hardcoded Russian and stayed Russian in the EN interface; they now use
  `rule.keyDescr` / `rule.pathDescr` / `rule.valueDescr` (added to both RU and EN
  dictionaries).

### Documentation

- `README.md`, `INTERFACE.md` and `docs/product/` (`DOMAIN_MODEL.md`,
  `CURRENT_FUNCTIONAL_REQUIREMENTS.md`, `BUSINESS_RULES.md`,
  `QA_SIMULATOR_PRODUCT_BRIEF.md`) describe the single-mechanism model: rules
  only inside scenarios, cascade target deletion, merge order and counter
  attribution. Product risk **R1** and open question **№2** are closed; new
  invariants are BR-038…BR-040.

### Upgrade notes

- Migration `003 rules_to_scenarios` is **additive, idempotent and runs in one
  transaction**: it creates a base scenario per target, copies rules preserving
  `enabled` and order (`id` → `order_index`), carries over `match_count` /
  `last_match_at`, archives orphans and only then drops `rules`. Re-running it
  changes nothing.
- **No data loss and no addon change:** `GET /api/internal/rules` keeps the exact
  same payload shape, and `mitmproxy/addon.py` / `mitmproxy/engine/*` were not
  touched. Equivalence is proven by an integration test.
- **One intentional payload delta:** legacy created a phantom catch-all bucket
  (`url_match: ""`) for a rule whose socket had no target in `settings`. Such
  rules are archived to `rules_orphaned_003` instead, so that bucket disappears
  from `GET /api/internal/rules`; buckets of real targets stay byte-identical.
  Pinned by `TestOrphanDelta` in `test_internal_rules_equivalence.py`.
- Downgrade to 1.x is not supported (the `rules` table is dropped); the orphan
  archive `rules_orphaned_003` is kept for manual recovery.

## [1.1.0] - 2026-11-14

### Added

- **Target sections** on the «Цели» / "Targets" tab: named groups such as «Auth» or
  «Платежи». Create one with «+ Секция» (name up to 60 characters, unique
  case-insensitively after trimming), rename it inline with «✎», delete it with
  «✕», and reorder groups with «↑»/«↓» — the order is kept on the server.
  Deleting a section **releases** its targets into «Без секции» instead of
  deleting them. Sections are purely a way to organize the list: they affect
  neither traffic interception nor which rules apply.
- **Grouped targets table.** With at least one section the table gains a
  «Секция» column and splits into one group per section plus a final
  «Без секции» group, each with its own header (checkbox, target count, and the
  reorder / rename / delete / add-target buttons). With **no** sections the tab
  looks and behaves exactly as before.
- **Drag-and-drop** a target into a section by its «⠿» handle: the receiving
  group highlights and shows «Отпустите, чтобы переместить цель в секцию «Auth»»,
  dropping outside a group cancels the move, and the list is not re-rendered
  while you hold the row. A full **keyboard path** is provided — focus «⠿» and
  press Enter or Space to jump to the «Секция» dropdown in that row.
- **Checkboxes and a mass-actions panel.** Per-row checkbox, «select all» in the
  table header (with an indeterminate state) and per group, plus a panel that
  appears on the first selection and stays pinned while you scroll:
  «▶ Запустить», «⏸ Остановить», «✕ Удалить», «Снять выделение». Every action
  asks for confirmation first. Targets are processed one at a time with at most
  8 concurrent requests, and **partial success is reported by name**
  («Запущено целей: 5» plus «Не удалось запустить: 2 — «A», «B»», long lists
  shortened as «+3»). Targets that have scenarios cannot be deleted — they are
  listed in the confirmation up front and skipped. A mass start of overlapping
  targets adds exactly one conflict warning.
- **Column sorting** on «Тип», «Название», «URL содержит» and «Действия» — the
  last one sorts by substitution status (running first, then stopped). Clicking
  a header cycles ▲ ascending → ▼ descending → no sorting (original server
  order); the active column is highlighted and the marker space is reserved so
  the table does not jump. The chosen sort **survives reloads and language
  switches**, never changes group membership or section order, compares text by
  the rules of the current UI language (so the order is deterministic), and
  preserves unsaved «URL содержит» edits — such rows are marked with an amber
  outline.
- **REST API for sections**: `GET /api/sections`, `POST /api/sections`,
  `PUT /api/sections/{id}`, `DELETE /api/sections/{id}`,
  `PUT /api/sections/reorder`, plus a `section_id` field on the existing
  `PUT /api/settings/{socket}`. There are **no batch endpoints** — mass
  operations are orchestrated by the client, so the payload the interceptor
  reads (`GET /api/internal/rules`) is unchanged.
- **Database migration 002 «sections»**: the `sections` table, a
  `settings.section_id` column with `ON DELETE SET NULL`, and unique indexes on
  `lower(btrim(name))` and on `order_index`.
- **76 new RU/EN strings** covering everything above, and a JavaScript unit-test
  suite (`make test-js`, 53 tests) for sorting, section helpers and conflict
  notifications — no bundler and no new dependencies.

### Changed

- The Targets tab is now split into focused ES modules (`targets.js` plus
  `targetsCore.js`, `targetSorting.js`, `sections.js`, `targetsMass.js`,
  `targetsDnd.js`) instead of one large file.
- The user documentation was updated: `INTERFACE.md` gained the «Страница
  «Цели»» walkthrough (sections form, grouped table, group header,
  drag-and-drop, mass actions, sorting) and a «REST API: секции и цели»
  reference; `USER_JOURNEYS.md` gained Journey 7 «Подготовка тестовой сессии»
  and `USE_CASES.md` gained UC-026…UC-032.
- Static asset cache version bumped.

## [1.0.1] - 2026-11-11

### Changed

- Simplified the header connection indicator: the always-on «в реальном времени» /
  "live" caption is removed — it was unclear and cluttered the header. When
  connected, only the green pulsing dot is shown, with a plain-language tooltip on
  hover («Подключено» / "Connected"). The «переподключение…» / "reconnecting…"
  caption is kept for the disconnected state. The built-in interface help was
  updated to match.

## [1.0.0] - 2026-11-11

Baseline release of WebTraffic Interceptor — a local proxy tool for intercepting
and modifying WebSocket / HTTP traffic through a mitmproxy addon, with a FastAPI
backend and a web UI.

### Added

- **Traffic interception** via a mitmproxy addon for WebSocket connections,
  WS frames and HTTP requests/responses, matched by target URL substring.
- **Targets** management with a master substitution toggle (⏸/▶) per target.
- **Rules** engine: `set_key`, `replace`, `set_path` and `set_body`
  transformations, per direction (request/response), with match counters and
  conflict detection between overlapping targets.
- **Templates**: paste a raw JSON frame, edit it, and generate rules from the
  diff (changed fields only, or the whole body).
- **Scenarios**: named rule sets applied on top of a target's ordinary rules,
  toggled as a whole and applied to live traffic within 2–3 s.
- **Live traffic stream** over WebSocket with filtering (target, type,
  changed-only), text search, pause and clear.
- **Version badge** in the app header: clicking it opens an in-app **changelog
  modal** that renders this file.
- **Backend metadata endpoints**: `GET /api/version` and `GET /api/changelog`.
- **Orchestrator skill policy**: record a user-facing changelog entry and bump
  the semantic version after every change.
- RU/EN localization, dark theme, first-run demo mode, optional bearer-token
  auth, security headers, versioned DB migrations, and Docker Compose
  deployment (PostgreSQL + backend + mitmproxy).
