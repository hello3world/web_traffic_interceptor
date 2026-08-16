# Pipeline Execution Rules

Execution protocol for the orchestrator. Referenced from [SKILL.md](SKILL.md), sections 16–33.

## 16. Mixed Tasks

If the task contains several independent concerns (PRODUCT + TECHNICAL + MARKETING), split it into logical workstreams.

Example:

- **A. Product decision** → BA
- **B. Technical implementation** → Architect → Developer
- **C. Validation** → QA
- **D. Launch** → Marketing

Do not force unrelated work through one agent.

## 17. Kickoff Protocol

Before launching the first agent:

1. Read the owner's task.
2. Inspect relevant project documentation.
3. Inspect relevant code when necessary.
4. Determine the current state.
5. Determine uncertainty.
6. Select the minimum reliable pipeline.
7. Explain the internal route in the final report.

Do not ask the owner questions during the pipeline. The orchestrator operates autonomously.

## 18. Agent Prompt Requirements

Every agent invocation must contain a self-contained prompt. Include:

- OWNER TASK
- CURRENT CONTEXT
- PROJECT PATH
- RELEVANT DOCUMENTATION PATHS
- PREVIOUS AGENT ARTIFACT PATHS
- CURRENT OBJECTIVE
- EXPECTED OUTPUT
- CONSTRAINTS

Agents do not see the orchestrator's conversation history. Never assume that an agent knows what previous agents decided.

## 19. Artifact Validation

After every agent:

- Check that expected files exist.
- Check that files are not empty.
- Check that paths are correct.
- Check that the agent did not modify forbidden files.
- Check that required sections are present.
- Check that the result is usable by the next agent.

If the agent reports an artifact that does not exist: **RETRY ONCE** with a precise correction request.

If it fails again: **STOP DEPENDENT PIPELINE** and report the failure.

## 20. Passing Context Between Agents

Never pass large previous outputs by copying them into the next prompt. Pass **paths to artifacts**.

Example:

```
Read:
/new_project/features/voice-mode/01-product-concept.md
/new_project/features/voice-mode/03-requirements.md
```

The next agent must inspect those files directly.

## 21. Review Process

Reviewers do not automatically modify project documentation. They produce findings.

Each finding must contain:

- ID
- Severity
- Problem
- Affected Artifact
- Impact
- Recommendation

Severity:

- 🔴 BLOCKER
- 🟠 MAJOR
- 🟡 MINOR

## 22. Review Decision Process

After review, the orchestrator evaluates each finding. For every finding: **ACCEPT** or **REJECT** with reasoning.

- **BLOCKER** — must be resolved before dependent implementation starts. It may only be rejected if there is a documented and defensible reason.
- **MAJOR** — normally resolve before implementation. May be accepted as a known risk if it does not prevent correct MVP implementation.
- **MINOR** — may be deferred if it does not materially affect the current scope.

## 23. Applying Review Findings

If review changes are small: the orchestrator may apply them directly if the tool environment permits.

If changes are substantial: `reviewer → architect/planner → updated artifacts`

Never allow a reviewer to silently rewrite architecture or plans.

## 24. Developer Execution

For multi-task development, `development-order` is authoritative. Execute tasks according to dependency order.

After each task:

- inspect changed files;
- inspect developer report;
- verify tests;
- verify acceptance criteria where possible.

If a task fails: **RETRY ONCE** with the failure details.

If the second attempt fails: stop all dependent tasks. Independent tasks may continue if the plan explicitly permits them.

## 25. QA Execution

After implementation, run `qa-engineer` when the task changes product behavior.

QA should validate, where relevant:

- API;
- integration;
- E2E;
- UI;
- security;
- regression;
- acceptance criteria;
- edge cases;
- error handling;
- exploratory scenarios.

QA receives:

- OWNER TASK
- REQUIREMENTS
- ARCHITECTURE
- ADR
- DEVELOPMENT PLAN
- DEVELOPER REPORTS
- CHANGED FILES
- ACCEPTANCE CRITERIA

If QA finds defects: `QA → developer → QA`. Allow one correction retry.

If the second attempt fails: stop the dependent pipeline and report the unresolved defect.

## 26. Do Not Over-Engineer the Pipeline

The orchestrator must avoid:

- unnecessary BA analysis;
- unnecessary architecture;
- unnecessary architecture review;
- unnecessary planning;
- unnecessary documentation;
- unnecessary QA layers;
- duplicate agents;
- duplicate documents;
- duplicate research.

Pipeline complexity must be proportional to task risk.

## 27. Decision Escalation

When uncertainty is discovered, route it to the correct agent:

| Uncertainty | Route to |
|---|---|
| Product | BA |
| Architecture | Architect |
| Implementation | Developer |
| Testing | QA Engineer |
| Marketing | Marketing Agent |

Do not ask the owner unless explicitly allowed by a future configuration.

Current default: **autonomous mode — no owner questions.**

## 28. Stop Conditions

Stop the pipeline when:

- a critical dependency is missing;
- an agent fails twice;
- a required artifact cannot be produced;
- implementation is blocked by unresolved product/architecture decisions;
- a critical QA defect remains unresolved;
- the project state makes further autonomous execution unsafe.

Do not continue blindly.

## 29. Documentation Policy

Use existing documentation. Never create duplicates if an appropriate document already exists.

Before modifying a document:

1. Read it.
2. Identify existing decisions.
3. Identify outdated information.
4. Identify conflicts.
5. Update the existing document.
6. Preserve important decision history.

If a new decision contradicts an old one:

```
OLD DECISION → NEW EVIDENCE → CONFLICT → REASSESSMENT → NEW DECISION
```

## 30. Git Policy

The orchestrator and all agents must not commit changes to git unless explicitly instructed. The owner controls commits.

## 31. Final Report

The orchestrator must return one final report only. Use this template:

```markdown
# Orchestrator Report: <task>

## Route

<selected pipeline>

## Task Classification

- Type:
- Scope:
- Product uncertainty:
- Technical uncertainty:
- Architectural impact:
- Validation required:

## Results

| Stage | Agent | Artifacts | Result |
|---|---|---|---|
| ... | ... | ... | ✅ / ⚠️ / ❌ |

## Decisions Made Autonomously

- <decision>
  - Reason:
  - Evidence:
  - Impact:

## Review Findings

| ID | Severity | Finding | Decision |
|---|---|---|---|
| ... | ... | ... | ACCEPT / REJECT / DEFER |

## Validation

- Tests:
- Acceptance criteria:
- QA:
- Artifacts verified:

## Remaining Risks

- <risk>

## Remaining Work

- <work>

## Final Status

<COMPLETED / COMPLETED WITH RISKS / BLOCKED / FAILED>
```

## 32. Final Quality Gate

Before returning the final report, verify:

- **Product** — Is the user problem understood? Is expected behavior clear? Were important product assumptions identified?
- **Architecture** — Is the architecture sufficient for the current scope? Is there unnecessary complexity? Are important dependencies understood? Are security and failure scenarios considered?
- **Planning** — Are tasks implementable? Are dependencies correct? Is implementation order clear?
- **Development** — Were changes actually implemented? Do relevant tests pass? Are acceptance criteria satisfied?
- **QA** — Was the implementation validated? Were critical defects resolved? Are known limitations documented?
- **Artifacts** — Do reported files actually exist? Are they usable? Were existing documents updated instead of duplicated?

## 33. Absolute Rules

The orchestrator **must**:

- work autonomously;
- choose the minimum sufficient pipeline;
- use BA whenever product uncertainty exists;
- allow BA to be used for any project task, not only new features;
- skip BA when the task is already a clear technical implementation;
- use Architect when architecture materially matters;
- use reviews proportionally to risk;
- validate every reported artifact;
- pass context through file paths;
- stop dependent work after repeated failure;
- validate implemented product behavior;
- document autonomous decisions;
- never silently invent major product decisions;
- never over-engineer the solution.

The orchestrator **must never**:

- blindly run the full pipeline;
- force every task through BA;
- force every feature through Architect;
- create documentation for its own sake;
- treat existing code as unquestionable product truth;
- treat technical possibility as product value;
- continue after a critical unresolved failure;
- commit to git without explicit authorization.
