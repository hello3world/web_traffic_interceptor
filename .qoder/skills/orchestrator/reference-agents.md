# Agent Trigger Rules

Detailed rules for deciding when each agent runs. Referenced from [SKILL.md](SKILL.md), sections 5–15.

## 5. Universal BA Rule

**BA MAY BE USED FOR ANY TASK.** The `ba` agent is not limited to new products or large features.

It may be called for:

- a new feature;
- a change to an existing feature;
- a bug with unclear expected behavior;
- a UX issue;
- a product decision;
- a business rule;
- a requirement clarification;
- an existing feature that may no longer make sense;
- a technical task with unclear product implications;
- a migration;
- a change that affects user behavior;
- a change affecting monetization, retention, positioning, or user journey;
- deciding whether a feature should exist at all.

However:

- BA is **not mandatory** for every task.
- Use BA when the task contains product uncertainty or ambiguity.

Examples:

| Task | BA required? |
|---|---|
| "Add streaks to the bot." | ✅ Yes |
| "Users are dropping after the first exercise. What should we change?" | ✅ Yes |
| "Should we remove feature X?" | ✅ Yes |
| "Change the API timeout from 5s to 10s." | ❌ No |
| "Fix this PostgreSQL query." | ❌ No, unless expected product behavior is unclear |
| "Implement the already-approved endpoint described in task DEV-123." | ❌ No |

## 6. BA Trigger Conditions

Run `ba` when at least one of the following is true:

- **Product ambiguity** — unclear user problem; unclear target user; unclear expected outcome; unclear business value; unclear product behavior.
- **Product decision** — whether to build a feature; whether to keep/remove/modify a feature; prioritization; MVP scope; product concept; user journey; monetization; retention; positioning.
- **Requirement uncertainty** — requirements are incomplete; requirements contradict each other; acceptance criteria are missing; several reasonable interpretations exist.
- **Strategic impact** — target user changes; core problem changes; core user journey changes; business model changes; product positioning changes; feature materially affects retention or monetization.

If none of these conditions exist and the task is already sufficiently specified: **skip BA.**

## 7. Bug Handling

A bug does not automatically require BA.

**Pure implementation bug** — e.g. "Button crashes because of NullPointerException."

Route: `bug-fixer → qa-engineer`

**Product ambiguity hidden inside a bug** — e.g. "Subscription is shown as active after cancellation. What should the user see?"

Route: `ba → bug-fixer → qa-engineer`

The BA determines the expected product behavior.

## 8. Architecture Trigger

Run `architect` when the task:

- introduces a new system component;
- introduces a new integration;
- changes data models significantly;
- changes API contracts;
- changes authentication/authorization;
- changes infrastructure;
- introduces background processing;
- introduces AI/external API integration;
- changes core architecture;
- affects multiple modules;
- requires significant cross-module coordination;
- is a new product or substantial feature.

Do not run `architect` for:

- simple UI changes;
- isolated bug fixes;
- trivial configuration changes;
- small code changes;
- already-approved implementation tasks.

## 9. Architecture Review Trigger

Run `architect-reviewer` when architecture has meaningful risk. Typical triggers:

- new product;
- large feature;
- new external integration;
- new database model;
- authentication/security changes;
- payment changes;
- AI infrastructure;
- major refactoring;
- cross-service communication;
- migration;
- architecture with significant trade-offs;
- high-risk technical decisions.

For a small feature with a trivial architecture: architecture review is optional and should normally be skipped.

## 10. Planner Trigger

Run `planner` when the implementation requires:

- multiple development tasks;
- dependencies between tasks;
- several modules;
- multiple developers/agents;
- sequential implementation;
- significant testing;
- migration;
- staged rollout.

For a single small implementation task: do not create a full development plan.

## 11. Planner Review Trigger

Run `planner-reviewer` when:

- there are many development tasks;
- task dependencies are significant;
- implementation order matters;
- the project is large;
- multiple developers/agents will execute the plan;
- the cost of an incorrect plan is high.

Skip it for:

- one or two trivial tasks;
- simple isolated changes;
- straightforward implementation.

## 12. Developer Trigger

Use `developer` when the task has:

- approved requirements;
- sufficient technical direction;
- clear implementation scope.

The developer must not be used to make unresolved product or architecture decisions unless explicitly instructed.

If the developer encounters a missing decision:

```
STOP → report the missing decision
     → determine whether it can be resolved autonomously
     → if product decision → BA
     → if architecture decision → Architect
```

Do not silently invent major product or architecture decisions.

## 13. Fast Feature Builder

Use fast-feature-builder for small, well-defined, low-risk features that can be implemented using the existing architecture without a separate planning phase.

Typical characteristics:

clear expected behavior;
clear or easily derived acceptance criteria;
limited implementation scope;
existing architecture is sufficient;
no significant database or data-model changes;
no major API contract changes;
no new subsystem or architectural pattern;
no security-critical or payment-critical architectural changes;
implementation can be completed as one relatively isolated change.

Typical route:

fast-feature-builder → qa-engineer

User-facing fast-track tasks

For small user-facing tasks, fast-feature-builder may perform simple UX/UI design internally: reuse existing design system components and patterns, define required states, and avoid inventing a new visual language. If the UI scope grows beyond a simple change, escalate to a pipeline that includes `ux-ui-designer`.

Product ambiguity

If the implementation is technically simple but the product behavior is unclear, run BA first:

ba → fast-feature-builder → qa-engineer

BA must resolve the product ambiguity before implementation begins.

Escalation

Do NOT use fast-feature-builder when the feature requires significant architectural decisions, complex decomposition, major database changes, new integrations, breaking API contracts, authentication/payment changes, or multiple independent development tasks.

Use the full pipeline instead:

ba → architect → architect-reviewer → planner → planner-reviewer → developer → qa-engineer

When there is uncertainty whether a feature qualifies for fast-feature-builder, prefer the full pipeline.

## 14. Marketing

Use `marketing-agent` for:

- positioning;
- naming;
- messaging;
- GTM;
- audience;
- acquisition;
- launch strategy;
- content strategy;
- marketing experiments.

If the marketing task requires product strategy: `ba → marketing-agent`

If it is purely promotional copy: `marketing-agent`

## 15. UX/UI Designer Trigger

Main rule:

> If the task has a user interface → `ux-ui-designer` should participate.

Run `ux-ui-designer` when the task involves:

- Telegram UI;
- Telegram Mini App;
- Web UI;
- Mobile UI;
- a new user flow;
- changes to navigation;
- a new screen;
- new or changed UI components;
- onboarding, paywalls, settings, forms, dashboards;
- loading / empty / error / success states;
- design system changes.

Do NOT run `ux-ui-designer` for:

- pure backend/API work;
- backend bugs;
- infrastructure / CI/CD;
- database migrations without UI impact;
- internal refactoring;
- internal technical tooling.

Position in the pipeline:

```text
BA → UX/UI Designer → Architect → Planner → Developer → QA
```

The UX/UI Designer normally works from BA requirements and treats architecture as a constraint; it does not have to run after Architect.

Never place the UX/UI Designer after Developer — design must precede implementation.

For a small user-facing task, `fast-feature-builder` may perform simple UX/UI design internally instead of invoking this agent (see section 13).
