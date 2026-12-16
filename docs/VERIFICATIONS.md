# Verifications

What was actually checked in this workspace, and what still requires a live Atlassian site. Nothing
below is inferred from documentation and presented as tested.

## Verified in this workspace

| Check | Command | Result |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | Clean, 0 errors |
| Unit tests | `npx vitest run` | **77 passed** (45 engine, 25 backend, 7 eval) |
| UI build | `npm run build:ui` | Writes `static/hello-world/build` |
| Public dataset export | `npm run dataset:export` | Runs against the real Zenodo MongoDB dump; writes the bundled aggregate |
| Public backtest | `npm run backtest` | **55 real releases**, 20 within guardrail, 7 raised bug reports, 28 can't tell, 0 errors; writes `docs/backtest/` |
| Eval harness | `npm run eval` | Correctly refuses to score: 0/30 real scenarios, exits 1 by design |
| Manifest parse | manual | Resource paths, module keys and function handlers line up with the source tree |

### Dataset facts verified

- MongoDB `JiraReposAnon.Jira`: 274,545 issues scanned.
- JRASERVER: 47,225 issues, 22,061 bugs, 111 components, 2,688 product bug-days, 602 versions.
- CONFSERVER: 43,910 issues, 26,426 bugs, 108 components, 2,812 product bug-days, 949 versions.
- Real release dates are present (e.g. JRASERVER 8.21.0 = 2021-11-30). Data ends January 2022.
- `1000.x.0` internal build numbers are excluded from eligibility.
- Product-level 28-day windows hold 30–136 expected bug reports around real feature releases.
- Planner output: 56 candidate releases before de-duplication (28 JRASERVER + 28 CONFSERVER), 2
  overlapping feature releases, 10 December windows; 55 unique releases measured after removing one
  duplicate version id pair.

## Verified on the live site, 16 December 2026

| Assumption | Result |
|---|---|
| Forge SQL | Works once the `sql` module is declared. Forge SQL rejects a bound `LIMIT`. |
| Version-released event | Works: releasing *Website 1.0* moved AFT-1 to "Measuring, day 1/6" without a manual step |
| Background queue | Works: 55 releases imported in under 30 seconds |
| Rovo agent and actions | Works in Rovo Chat. Assigning Jira work to the agent was not tried. |
| PostHog flag delivery | Works: the live flag hands out both variants |
| Connector icons | Both URLs load |
| Compass | Not available on this site, so the Compass path is untested |

## Not verified yet

These are implemented against the documented APIs but could not be exercised here. They are listed
so a reviewer does not assume they were tested.

| Assumption | Where | Risk | How to verify |
|---|---|---|---|
| Exact Teamwork Graph scope names (`read:graph:deployment:external`, etc.) | `manifest.yml`, `docs/graph-patterns-for-outcome-attribution.md` | Some names are best-effort; a wrong name makes the graph read fail | Developer Console → Permissions on the site; adjust `manifest.yml` |
| GraphQL document selection and response shape for Q1–Q3 | `src/backend/graph/service.ts`, `documents.ts` | Query keys and response parsing may differ per tenant | Register queries in Labs Query Builder, run against a real epic |
| Background `requestTeamworkGraph` identity and permissions | queue handlers / graph reads | A background invocation may not carry the user's graph permissions | Run a scheduled measurement on a real site |
| Persisted-query keys | settings | Keys are tenant-specific and cannot be issued offline | Paste returned keys into admin settings |
| PostHog HogQL query endpoint and response shape | `src/backend/posthog.ts` | Endpoint/version or column names may differ | Configure a real PostHog project and fetch one metric |
| PostHog flag-activity endpoint | C2 connector | Flag activity may need a different endpoint or be unavailable | Connect a project with real flags |
| Rovo agent assignability and action input schemas | `manifest.yml` `rovo:agent` | Agent may need different action registration | Ask Rovo to run a draft action on the site |
| C1 `atlassian:document` object schema and permissions payload | `src/backend/connectors/outcome-reports.ts` | Connector schema version may reject fields | Connect the connector and sync one verdict |
| C2 `atlassian:feature-flag` object schema | `src/backend/connectors/posthog-flags.ts` | Same as above | Connect C2 and sync one flag |
| Goal read/write-back through the graph | `who_cares.cypher`, graph parse | Goals may not be exposed or may be read-only | Query a real epic that contributes to a goal |
| Rovo agent prose grounding | agent prompt + eval | The eval verifies the numbers/paths, not the agent's sentence-level wording | Capture 30 real Rovo interactions in the eval |

## Deliberately not claimed

- No design-partner or customer use.
- No live Ledger is published; the only published Ledger is the real public backtest.
- No Minecraft fallback data is shipped; it is a code path only.
- No stock price, revenue, or commercial outcome is used anywhere.
- No company or dataset author endorses Afterward.
