# Changelog

## 1.1.0 — 16 December 2026, first live release

- Live on Forge production. Fixes everything that only showed up on a real Jira site; see
  `docs/LIVE-LOG.md`.
- Flag bets work on a new site with no history: the two groups are compared directly, and the check
  before launch uses planned visitors.
- Epics can state the bet's terms: flag, target, window, planned visitors and planning baseline.
- The agent finds public releases by their everyday name, such as "Jira Server 8.21.0".
- Releases that raised bug reports, or stayed within the guardrail, get a fitting next step.
- 30 real agent answers recorded and scored.

## 1.0.0 — development build

Initial implementation against the locked spec.

### Engine

- Pure deterministic TypeScript engine with no IO, clock or unseeded randomness.
- Baseline `max(28, 2 x window)` with day-of-week factors.
- Counterfactual: NNLS synthetic control, interrupted-time-series fallback.
- Effect and 90% interval via 2000-replicate moving-block bootstrap (block 7).
- Poisson low-volume handling; `Can't tell` instead of a lucky interval.
- Verdicts: Hit, Partial, Miss, Harm, Can't tell.
- Guardrail-mode history verdicts: Within guardrail, Raised bug reports, Can't tell. History
  releases are never scored Hit/Partial/Miss.
- Confounder proximity × overlap scoring with a blocking threshold.
- Flag cohort mode with sample-ratio chi-square.
- A–D grade with a written reason; MDE / measurability check with an alternative on refusal.

### Product

- Three surfaces: Jira issue panel, project-page Outcome Ledger, admin settings.
- Draft → accept → measure → verdict → next step, with every write gated on human confirmation.
- Built-in Jira/JSM metrics with no keys or egress; PostHog as the only external metric source.
- Outcome Ledger with a combined §9 header: site bets group and real past-release guardrail group.
- Read-only public history that a site admin can delete.

### Teamwork Graph

- Q1 change footprint, Q2 confounder sweep, Q3 who cares, versioned in `graph/queries/`.
- REST fallback for every graph read, with a lowered grade and a stated reason.
- C1 Afterward Outcome Reports (`atlassian:document`), project-scoped permissions.
- C2 PostHog feature flags (`atlassian:feature-flag`), workspace-scoped mirror.

### Agent

- Rovo agent prompt and five read-only actions: draft, measurability, verdict, precedents, next
  step.
- The agent never states a number that did not come from an action, and never writes without human
  confirmation.

### Data and evaluation

- The Public Jira Dataset (MSR 2022, CC BY 4.0) bundled as a normalized aggregate with product-level
  daily bug counts and real release dates.
- Public backtest over real release history: 55 releases, 20 within guardrail, 7 raised bug reports,
  28 can't tell. Published in `docs/backtest/`.
- 30-real-scenario eval harness; currently 0/30 recorded, so it exits 1 and reports no score.

### Engineering

- DI ports (`Ctx`, `JiraGateway`, `GraphGateway`) with `MemoryStore` and fakes for tests.
- 77 unit tests (45 engine, 25 backend, 7 eval); TypeScript clean.
- CI runs typecheck, tests, UI build, the honest eval state, the public backtest, and uploads the
  Ledger.
- Data-handling, verification, setup, connector, graph-pattern and checklist documentation.

### Not in this build

- Deployment, install, real release events, design-partner data, 30 real eval scenarios.
- Confirmed graph scope names, GraphQL document shapes, PostHog endpoint shapes, Forge SQL surface,
  Rovo assignability, connector object schemas, icon hosting, `app.id`.
- A published live Ledger.

See `docs/VERIFICATIONS.md`.
