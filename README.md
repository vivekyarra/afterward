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

## Live since 16 December 2026

| What | Where |
|---|---|
| App | Forge production, installed on a real Jira site |
| Live bet #1 | [The landing page](https://vivekyarra.github.io/afterward-site/): does an install button at the top get more clicks? The bet was recorded before launch, and the window runs 16 to 21 December. |
| Real history | 55 real Jira Server and Confluence Server releases imported on the live site: 20 within guardrail, 7 raised bug reports, 28 can't tell |
| Agent test | 30 real answers from the live Rovo agent: 29 passed, and the one failure is published in [`eval/scenarios.json`](eval/scenarios.json) |

What is not confirmed on a live site yet is listed in [`docs/VERIFICATIONS.md`](docs/VERIFICATIONS.md).

## Install

1. Open the **[install link](https://developer.atlassian.com/console/install/75e2c0ea-b396-4980-aab8-edfb67e6e2b5?signature=AYABeK1tus4ohjoAZKXsXKu45nAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4YScHWunevFvjD4SqKlfwQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDBtV9472RSuYuXFg6gIBEIA7XcPQruhFl7%2BRCGzCYKsqBRxrjxghQM8EROaLpNinyqY8rgNICKvqhycgrUO2CYGOQoSlnV5xuUaczzwAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFBQUej7v3bAgpWhqpVzM53AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMnDSP6G6gwB8oYiFNAgEQgDvybb2cLOvvzYa3o0LHrpFf%2FXclkeKjemEkXGKFnJa5KKr7jVyShbOnbGaniF58%2BX%2BlpUHi2%2B2pvIy47QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAV1j8%2BwKQ6BWy4lSy5rUDcwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzjSKP%2BgwiyL7xYCkgCARCAO7e2kGecYBTi1V%2FgCxf0I%2B%2Br5X%2BWnYscovUWIJjjr%2FU5NgDlieKNWmcmstq4nJXp0psYBZf8vadaBH0wAgAAAAAMAAAQAAAAAAAAAAAAAAAAADyJhC%2Fvao%2F9V%2BZk7G3gTPL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIZQJHcNdiA7KlzodhDmrhB7sfg9Chy%2FL0MWizxxKFaqtydaEy36%2B07GZMgFh5%2B41Xlbmn2%2F2aMggmOd2Ue7c40efk%3D&product=jira)** and choose your Jira Cloud site. You need to be a site admin.
2. Open any epic and expand **Afterward** in the details panel, then select **Draft a bet**.
3. To see verdicts straight away, open **Jira settings > Apps > Manage apps > Afterward > Configure**
   and select **Attach real public history**. It is read-only and you can delete it at any time.

Built-in Jira metrics need no keys. PostHog is optional.

## Quick start (local)

```bash
npm ci
npm run verify        # tsc --noEmit + unit tests
npm run build:ui      # writes static/hello-world/build
npm run backtest      # real bundled Public Jira Dataset -> docs/backtest/
npm run eval          # 30 real agent answers; exits 1 while any of them fails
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

## Deploy your own copy

1. `npm ci && npm run build:ui`
2. `forge register`, which writes your own `app.id` to `manifest.yml`.
3. `forge deploy -e production`, then `forge install -e production`.

On Windows, run Forge from PowerShell. In Git Bash the CLI deletes its saved login.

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
| `change_footprint.cypher` (Q1) | What did this epic change, and when did it really go live? | `$epicAri` |
| `confounder_sweep.cypher` (Q2) | What else touched the same area around the window? | `$epicAri` |
| `who_cares.cypher` (Q3) | Who must hear the verdict? | `$epicAri` |

They are registered to this app and their keys ship with it, so there is nothing to set up. If you deploy
your own copy, register them for your own app id and enter the new keys in Afterward settings.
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

The full public backtest is in `docs/backtest/`.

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
- [`docs/AGENT-EVAL.md`](docs/AGENT-EVAL.md) — how the 30 real agent answers were captured and scored
- [`docs/VERIFICATIONS.md`](docs/VERIFICATIONS.md) — verified vs unverified live assumptions
- [`docs/LIVE-LOG.md`](docs/LIVE-LOG.md) — deployment and live-run log
- [`docs/PRODUCT-CHECKLIST.md`](docs/PRODUCT-CHECKLIST.md) — spec section → code/test traceability
- [`docs/graph-patterns-for-outcome-attribution.md`](docs/graph-patterns-for-outcome-attribution.md) — graph patterns and fallback rules
- [`docs/connectors/`](docs/connectors/) — connector sync, permissions, deletion
- [`docs/SETUP.md`](docs/SETUP.md) — public setup values used during development (no secrets)

## Tests

`npm run verify` runs TypeScript and the engine, backend and eval-harness tests.

CI (`.github/workflows/ci.yml`) runs typecheck, tests, UI build, the agent eval, the public
backtest, and uploads the generated Ledger as an artifact.

## License and attribution

Application code is provided as-is for the Marketplace listing. The bundled public history is
derived from The Public Jira Dataset under **CC BY 4.0**; attribution is shown in the app and in
`docs/backtest/`. Apache and its projects are trademarks of the Apache Software Foundation.
Atlassian, Jira and Confluence are trademarks of Atlassian. No endorsement is implied.
