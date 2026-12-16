# Afterward

[![CI](https://github.com/vivekyarra/afterward/actions/workflows/ci.yml/badge.svg)](https://github.com/vivekyarra/afterward/actions/workflows/ci.yml)

**Did the work we shipped actually work?**

Afterward is a Forge app for Jira that turns an epic into a falsifiable bet, measures the outcome
against a real counterfactual, and writes the verdict back where the work lives. It is built for
the question every product team asks after a release: *did that change anything, and can we tell?*

- **A bet, not a report.** Pick a metric, a scope, a target and a window. The app checks first
  whether the effect is measurable at all, and refuses with an alternative when it is not.
- **A deterministic verdict.** Counterfactual models, a moving-block bootstrap, confounder scoring,
  flag-cohort and sample-ratio checks, and an A–D grade with a written reason. No LLM produces a
  number.
- **Honest by construction.** "Can't tell" is a first-class verdict. Guardrails can block
  attribution. Every graph read has a REST fallback that lowers the grade and says why.
- **A Ledger of misses.** Real closed bets and real public release history, aggregate counts first,
  never only the hits.

## What is built vs what needs a live site

This repository contains a complete, type-checked, unit-tested implementation. It has **not been
deployed to a production Atlassian site from this workspace**, and no live data below is invented.

| Area | State |
|---|---|
| Deterministic engine (`engine/`) | Built, 45 tests |
| Backend, storage, resolvers, queue handlers | Built, 25 tests |
| Three UI surfaces (issue panel, project page Ledger, admin settings) | Built, `vite build` |
| Rovo agent prompt + 5 read-only actions | Built; assignability/scope names need a real site |
| Two graph connectors (outcome reports, PostHog flags) | Built; icon hosting + object schema need a real site |
| Public backtest over real Jira history | Built and run: 55 real releases in `docs/backtest/` |
| Agent eval harness | Built; **0/30 real scenarios recorded** — exits 1 until they exist |
| Forge deployment, real releases, design-partner data | **Not done here**; requires your Atlassian account |
| Exact Teamwork Graph scope names, GraphQL document selection, PostHog HogQL endpoints, Forge SQL, Rovo assignability | **Unverified**; see `docs/VERIFICATIONS.md` |

## Quick start (local)

```bash
npm ci
npm run verify        # tsc --noEmit + 77 unit tests
npm run build:ui      # writes static/hello-world/build
npm run backtest      # real bundled Public Jira Dataset -> docs/backtest/
npm run eval          # honest state: exits 1 until 30 real scenarios are recorded
```

Requires Node 22+.

## Architecture

```
engine/                 Pure, deterministic TypeScript. No IO, no clock, no randomness without a seed.
  stats.ts              DOW factors, moving-block bootstrap (2000 reps, block 7), quantiles, NNLS.
  model.ts              Baseline (max(28, 2 x window)), counterfactual, effect + 90% interval.
  verdict.ts            Hit / Partial / Miss / Harm / Can't tell, low-volume Poisson handling.
  history.ts            §6.6 guardrail verdicts for releases nobody bet on.
  confounders.ts        Proximity x overlap scoring; blocking threshold.
  cohort.ts             Flag-cohort split + sample-ratio chi-square.
  grade.ts              A-D grade with a written reason.
  measurability.ts      MDE / power check before a bet is accepted.

src/backend/            Backend services. Every dependency is a port (Ctx, JiraGateway, GraphGateway),
                        so unit tests run with MemoryStore + fakes and no network.
  bets.ts               Draft planning and measurability.
  measure.ts            Live bet measurement and verdict persistence.
  backfill.ts           Real release-history backfill, component and product level.
  public-dataset.ts     The Public Jira Dataset parser, planner, provider and import.
  metrics/              Built-in Jira/JSM metrics (no keys, no egress) + PostHog metrics.
  graph/                Teamwork Graph queries, parse, REST fallback, health.
  connectors/           C1 outcome reports, C2 PostHog flags.
  storage/              Forge SQL store + in-memory store with the same interface.

src/resolvers/          Resolver functions (issue panel, Ledger, admin).
src/entry/handlers.ts   Rovo actions, triggers, scheduled jobs, queue consumers, preUninstall.
src/frontend/           Custom UI (React): IssuePanel, LedgerPanel, AdminPanel.
```

All operational data lives in the host site's Forge installation (SQL for records, KVS for
settings/secrets). There is no Afterward server.

## Forge setup

1. `npm run build:ui` — builds `static/hello-world/build` (referenced by `manifest.yml`).
2. `forge register` at the repo root, then put the printed id in `manifest.yml` (`app.id`).
   It cannot be issued outside your Atlassian account.
3. Host the two connector icons and replace the placeholder URLs in `manifest.yml`
   (`static/icons/connector-light.svg` and `connector-dark.svg` are provided to host).
4. `forge deploy` and `forge install` on a development site.
5. Open **Jira settings → Apps → Afterward** to configure the metric source and margins.

### Scopes (`manifest.yml`)

| Scope | Why |
|---|---|
| `read:jira-work`, `read:jira-user` | Read projects, components, versions, issues, changelog |
| `write:jira-work` | Write the accepted bet / verdict / next step as epic issue properties |
| `read:servicedesk-request` | Built-in CSAT and time-to-resolution metrics when JSM exists |
| `storage:app` | Forge SQL records + KVS settings and encrypted secrets |
| `read/write/delete:object:jira` | Graph connectors (C1 documents, C2 feature flags) |
| `read:graph:deployment:external` … `read:graph:team:atlassian` | Teamwork Graph reads (Q1–Q3) |

The `read:graph:*` names are **best-effort** and must be confirmed against your site's
Developer Console → Permissions; see `docs/VERIFICATIONS.md`.

### Teamwork Graph queries

The three persisted queries live in `graph/queries/`:

| File | Question | Params |
|---|---|---|
| `change_footprint.cypher` (Q1) | What did this epic change, and when did it really go live? | `$epicKey` |
| `confounder_sweep.cypher` (Q2) | What else touched the same area around the window? | `$epicKey` |
| `who_cares.cypher` (Q3) | Who must hear the verdict? | `$epicKey` |

Register each in the Teamwork Graph Labs **Query Builder**, then paste the returned query keys into
**Afterward admin → Settings** (or set `AFTERWARD_Q1_KEY`, `AFTERWARD_Q2_KEY`, `AFTERWARD_Q3_KEY`).
If a query key is missing or a graph read fails, Afterward falls back to Jira REST, lowers the
verdict grade, and states the fallback reason. It never silently drops the limitation.

## Metric sources

Afterward has exactly **one external metric source: PostHog**. Everything else is built from Jira
and JSM data with no API keys and no egress:

| Source | Metrics | Key required | Egress |
|---|---|---|---|
| Built-in Jira | Bug inflow, created vs resolved, reopen rate, cycle time, throughput | No | None |
| Built-in JSM | CSAT, time to resolution | No | None |
| PostHog | Feature-flag exposure cohort, any HogQL count/aggregate | Yes (admin secret) | `us.posthog.com` / `eu.posthog.com` |

PostHog hosts are limited to the two known hosts in this build. The key is stored as an encrypted
Forge secret and is never returned to the browser.

## Connectors

### C1 — Afterward Outcome Reports (`atlassian:document`)

Writes one read-only document per closed verdict into Teamwork Graph so the outcome is searchable
next to other work. It contains the verdict, effect, 90% interval, method, grade and reason, scope,
dates, confounders and the human-approved next step.

- **Permissions:** explicit Jira users who can already browse the project (epic watchers, goal owner,
  the person who accepted the bet). If no such user is known, the report is **not written** rather
  than widening access to the workspace.
- **Sync:** upsert per `betId`; `supportsIncrementalSync: true`.
- **Deletion:** `preUninstall` and **Delete imported public data** best-effort delete the documents
  they created. Deleting a live bet does not delete its outcome report unless the report was for an
  imported release.

Full details: `docs/connectors/outcome-reports.md`.

### C2 — PostHog (`atlassian:feature-flag`)

Mirrors real PostHog feature flags into Teamwork Graph: key, rollout state, recent change history,
and associations to Jira work items named in the flag's description or tags.

- **Permissions:** feature flags have no Jira-project ACL, so they are scoped to the Atlassian
  workspace. This is stated in the connector form and docs.
- **Sync:** mirror, incremental; reads only, never writes to PostHog.
- **Deletion:** `preUninstall` stops sync; mirrored objects are removed best-effort.

Full details: `docs/connectors/posthog-flags.md`.

## The Outcome Ledger

The project page shows two groups, in the §9 format:

> **4 bets: 1 Hit, 1 Miss, 2 can't tell · 55 past releases: 20 within guardrail, 7 raised bug
> reports, 28 can't tell.**

(The bet counts are an illustration of the layout; the past-release counts are the real published
backtest in `docs/backtest/`.)

- **Bets** are outcomes someone recorded on this site. Only these get Hit / Partial / Miss / Harm.
- **Past releases** are real public releases nobody bet on. Their intent is unknown, so they are
  judged against one stated rule: **"A release should not raise bug reports by more than 25%."**
  Verdicts: **Within guardrail** (upper bound below +25%), **Raised bug reports** (interval excludes
  0 and point estimate ≥ +25%), **Can't tell** (anything else, including overlapping releases,
  December holidays, or too little data). The margin is an admin setting.
- The full honest set is shown: aggregate counts first, misses included, no cherry-picking.
- No stock price or revenue is ever shown next to a release, and no company endorses Afterward.

A live Ledger cannot be published from this workspace because there is no deployed site. The real
public backtest is in `docs/backtest/`.

## Real public history

**Attach real open-source history** imports real release history, read-only, into the Ledger. The
primary source is a bundled, normalized summary of **The Public Jira Dataset** (Montgomery, Lüders &
Maalej, MSR 2022), limited to Atlassian's own public Jira Server/Data Center projects `JRASERVER`
and `CONFSERVER`:

- Zenodo record `15719919`, DOI `10.5281/zenodo.15719919`, **CC BY 4.0**
- Paper: <https://arxiv.org/abs/2201.08368>
- Dataset: <https://zenodo.org/records/15719919>
- `1000.x.0` internal build numbers are excluded.
- Minecraft `MC` is the specified fallback and is not shipped in the current export.
- Imported data is read-only and deletable at any time by a site admin. It contains no issue text
  and no personal data.

Legacy secondary source: Apache's live public Jira REST API (`issues.apache.org`), only when an
admin explicitly starts an Apache import or runs `npm run backtest -- --apache SPARK`.

## Honest limits

- A guardrail verdict is not a product bet. "Within guardrail" does not mean a release worked; it
  means bug reports did not rise past the stated line, and many releases land in "Can't tell"
  because of overlapping releases, holidays or low volume.
- Product-level public history has no unaffected control inside the product, so the counterfactual
  is a deseasonalized interrupted time series. Grades are lowered accordingly.
- The engine can only attribute a change when the design and the data allow it. It refuses
  ambiguous cases instead of manufacturing a number.
- Connector object schemas, exact graph scope names, Rovo agent assignability and PostHog endpoint
  shapes must be confirmed on a real site. See `docs/VERIFICATIONS.md`.
- Nothing here is a claim of commercial impact, revenue, or stock movement, and no data provider
  endorses Afterward.

## Documentation

- [`docs/DATA-HANDLING.md`](docs/DATA-HANDLING.md) — what is read, stored, sent, retained and deleted (Marketplace answers)
- [`docs/BACKTEST.md`](docs/BACKTEST.md) — public backtest method and the full published result
- [`docs/AGENT-EVAL.md`](docs/AGENT-EVAL.md) — 30-real-scenario eval recording procedure
- [`docs/VERIFICATIONS.md`](docs/VERIFICATIONS.md) — verified vs unverified live assumptions
- [`docs/LIVE-LOG.md`](docs/LIVE-LOG.md) — deployment and live-run log (empty until a site exists)
- [`docs/PRODUCT-CHECKLIST.md`](docs/PRODUCT-CHECKLIST.md) — spec section → code/test traceability
- [`docs/graph-patterns-for-outcome-attribution.md`](docs/graph-patterns-for-outcome-attribution.md) — graph patterns and fallback rules
- [`docs/connectors/`](docs/connectors/) — connector sync, permissions, deletion
- [`docs/SETUP.md`](docs/SETUP.md) — public setup values used during development (no secrets)

## Tests

`npm run verify` runs TypeScript and 77 tests:

- 45 engine tests: statistics, counterfactual, verdicts, guardrail mode, grade, measurability,
  confounders, cohort checks, property tests.
- 25 backend tests: draft/measure/backfill/public-dataset/import with `MemoryStore` and fakes.
- 7 eval-harness tests: schema validation, provenance refusal, scoring.

CI (`.github/workflows/ci.yml`) runs typecheck, tests, UI build, the honest eval state, the public
backtest, and uploads the generated Ledger as an artifact.

## License and attribution

Application code is provided as-is for the Marketplace listing. The bundled public history is
derived from The Public Jira Dataset under **CC BY 4.0**; attribution is shown in the app and in
`docs/backtest/`. Apache and its projects are trademarks of the Apache Software Foundation.
Atlassian, Jira and Confluence are trademarks of Atlassian. No endorsement is implied.
