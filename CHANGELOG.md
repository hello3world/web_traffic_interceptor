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
