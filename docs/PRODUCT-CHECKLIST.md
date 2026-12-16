# Product checklist

Traceability from the locked spec to the code and tests that implement it. A checked item is built
and unit-tested in this workspace. Items that require a live site are marked **verify on site** and
listed in `docs/VERIFICATIONS.md`.

## Core product

| Requirement | Implementation | Tests |
|---|---|---|
| Three surfaces only: issue panel, project-page Ledger, admin settings | `src/frontend/IssuePanel.tsx`, `LedgerPanel.tsx`, `AdminPanel.tsx`; modules in `manifest.yml` | `npm run build:ui` |
| Draft a falsifiable bet from an epic | `src/backend/bets.ts` (`planDraft`) | `tests/backend.test.ts` (draft cases) |
| Measurability check with a real alternative on refusal | `engine/measurability.ts`, `src/backend/bets.ts` | `tests/engine.test.ts` (MDE cases), `tests/eval.test.ts` |
| Human accepts before measurement starts; agent writes only with confirmation | resolver accept/revise/reject; `src/backend/actions.ts` | backend tests |
| Built-in Jira/JSM metrics, no keys, no egress | `src/backend/metrics/catalog.ts`, `fetch.ts` | backend tests |
| Exactly one external metric source (PostHog) | `src/backend/posthog.ts`, `metrics/fetch.ts` | backend tests |
| Write the decision back to the epic as issue properties | `src/backend/storage/sql-store.ts`, resolver write-back | backend tests |
| Verdict card with next step; human approves the write | `src/backend/next-step.ts`, `actions.ts` | backend tests |

## Outcome engine (§6)

| Requirement | Implementation | Tests |
|---|---|---|
| Baseline `max(28, 2 x window)`, day-of-week factors | `engine/model.ts`, `engine/stats.ts` | engine tests |
| Counterfactual: synthetic control (NNLS) or ITS fallback | `engine/model.ts`, `engine/stats.ts` | engine tests incl. NNLS |
| Effect + 90% interval, 2000-rep moving-block bootstrap, block 7 | `engine/stats.ts` | engine tests, property tests |
| Poisson low-volume handling | `engine/verdict.ts` | engine tests |
| Flag cohort mode + sample-ratio chi-square | `engine/cohort.ts` | engine tests |
| Confounder proximity x overlap scoring and blocking | `engine/confounders.ts` | engine tests, property tests |
| Hit / Partial / Miss / Harm / Can't tell | `engine/verdict.ts` | engine tests |
| A–D grade with a written reason | `engine/grade.ts` | engine tests |
| Guardrail-mode history verdicts (§6.6) | `engine/history.ts` | engine tests (Within guardrail, Raised, Can't tell, overlap, seasonal, low volume) |
| Never Hit/Partial/Miss for a release nobody bet on | `engine/history.ts`, `src/backend/measure-utils.ts` | engine + backend tests |
| Public backtest over real releases, misses published | `backtest/run.ts`, `docs/backtest/` | run output |

## Teamwork Graph (§4)

| Requirement | Implementation | Tests |
|---|---|---|
| Q1 change footprint, persisted | `graph/queries/change_footprint.cypher` | — verify on site |
| Q2 confounder sweep, persisted | `graph/queries/confounder_sweep.cypher` | — verify on site |
| Q3 who cares, persisted | `graph/queries/who_cares.cypher` | — verify on site |
| Every graph read has a REST fallback, lower grade + reason | `src/backend/graph/service.ts`, `measure-utils.ts` | backend tests (`degradeVerdict`) |
| C1 outcome reports to `atlassian:document` | `src/backend/connectors/outcome-reports.ts` | backend tests |
| C1 permissions never wider than the Jira project | same (no readers → no document) | backend tests |
| C2 PostHog flags to `atlassian:feature-flag` | `src/backend/connectors/posthog-flags.ts` | backend tests |
| Connector deletion on uninstall / imported-data delete | `src/entry/handlers.ts` (`preUninstall`), `deleteImportedData` | backend tests |

## Agent (§5)

| Requirement | Implementation | Tests |
|---|---|---|
| Rovo agent prompt | `resources/agent-prompt.md`, `manifest.yml` `rovo:agent` | — verify on site |
| Five read-only actions | `manifest.yml`, `src/entry/handlers.ts`, `actions.ts` | backend tests |
| Agent never states a number not from an action | prompt rules + eval scenario design | `docs/AGENT-EVAL.md` (live capture required) |
| Agent writes only with human confirmation | action descriptions + resolver approval | backend tests |

## Live, honesty and data (§7, §9)

| Requirement | Implementation | Tests |
|---|---|---|
| Real bets, real releases, no simulated production | backend + UI; no seeded company | tests use labelled fixtures only |
| Ledger shows bets and past releases in one header | `src/backend/views.ts`, `LedgerPanel.tsx` | backend tests |
| Public history is read-only and deletable by an admin | `public-dataset.ts`, `deleteImportedData` | backend tests |
| Aggregate counts first, misses included | `scripts/ledger-html.ts`, `views.ts` | backtest output |
| No stock price or revenue; no implied endorsement | Ledger/footer copy, docs | review |
| Real public attribution (MSR 2022, CC BY 4.0) | `PUBLIC_DATASET_ATTRIBUTION`, Ledger footer | backtest output |

## Engineering (§6.9, §10)

| Requirement | Implementation | Tests |
|---|---|---|
| Pure deterministic engine, injected clock | `engine/`, `Ctx.now()` | all tests |
| DI ports so services test without network | `src/backend/ports.ts`, `MemoryStore` | backend tests |
| Persisted Cypher queries in `graph/queries/` | 3 files | — |
| 30-real-scenario eval harness | `eval/run.ts`, `eval/scenarios.json` | `tests/eval.test.ts` |
| CI: typecheck, tests, UI build, eval, backtest | `.github/workflows/ci.yml` | CI config |
| Data-handling / privacy material | `docs/DATA-HANDLING.md` | review |
| Setup and verification docs | `README.md`, `docs/` | review |

## Known gaps (not checkable here)

- Live Forge deployment and install.
- Real release events and design-partner data.
- 30 real eval scenarios.
- Exact graph scope names, GraphQL document shapes, PostHog endpoints, Forge SQL surface, Rovo
  assignability, connector object schemas, icon hosting, `app.id`.
- A published live Ledger (only the public backtest exists).

See `docs/VERIFICATIONS.md` for the full list and how to close each one.
