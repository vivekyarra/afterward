# Marketplace material

Copy-ready answers for the Atlassian Marketplace listing. Replace bracketed placeholders with real
values before submission.

**Before submitting:** once an app is submitted for listing, Atlassian turns off its install link.
Anyone who needs to install from that link, such as hackathon judges, must do so first.

## Listing summary

**Afterward — did the work we shipped actually work?**

Afterward turns a Jira epic into a falsifiable bet, measures the outcome against a real
counterfactual, and writes the verdict back to the epic. It refuses to guess: "Can't tell" is a
first-class result, graph limits lower the confidence grade with a written reason, and the Outcome
Ledger publishes misses alongside hits.

## Categories / tags

Productivity, Analytics, Agile, Reporting, Teamwork Graph, Rovo agent.

## Privacy and data handling (short answers)

| Marketplace question | Answer |
|---|---|
| What data does the app store? | Bets, daily metric series, measurements, verdicts, confounders, jobs and an audit log, stored in the host site's Forge installation (Forge SQL and KVS). |
| Does data leave Atlassian? | Only to PostHog, and only if a site admin configures it. Built-in Jira/JSM metrics need no keys and make no external calls. The legacy Apache import is public read-only data. |
| Is there an Afterward server? | No. There is no Afterward backend outside the Forge runtime. |
| Are secrets stored? | The PostHog personal API key is stored as an encrypted Forge secret and never returned to the browser. |
| How is data deleted? | `preUninstall` deletes installation data and best-effort removes connector documents. An admin can delete imported public history from the Ledger. Deleting a bet removes its measurement, verdict and confounders. |
| Does it use an LLM to produce numbers? | No. Every number comes from the deterministic engine. The Rovo agent may only quote action results. |
| Does it read source code, email, calendars or HR data? | No. |
| Third-party attribution | The bundled public history is derived from The Public Jira Dataset (MSR 2022), CC BY 4.0, with attribution in the app and repository. |

Full detail: [`docs/DATA-HANDLING.md`](DATA-HANDLING.md).

## Permissions justification

| Scope | Justification |
|---|---|
| `read:jira-work` | Find epics, components, versions and issues; build daily metric series. |
| `write:jira-work` | Write the accepted bet, verdict and approved next step to the epic as issue properties. |
| `read:jira-user` | Resolve the people who should see a verdict (watchers, goal owner, approver). |
| `read:servicedesk-request` | Build built-in CSAT and time-to-resolution metrics when JSM exists. |
| `storage:app` | Store bets, series, verdicts and settings in the host installation. |
| `read/write/delete:object:jira` | Write C1 outcome reports and mirror C2 feature flags into Teamwork Graph. |
| `read:graph:*` | Read deployments, commits, issues, flags, versions, components, goals, users and teams for attribution and distribution. |

The read scopes are used only for the objects listed. The app does not request write access to
repositories or to PostHog.

## Support

- Support contact: https://github.com/vivekyarra/afterward/issues
- Documentation: this repository (`README.md`, `docs/`)
- Supported Atlassian products: Jira Software / Jira Service Management (Cloud), Forge runtime.
- Known limitations: see `docs/VERIFICATIONS.md`. Teamwork Graph scope names and connector object
  schemas must be confirmed per tenant; graph features degrade to Jira REST with a lower grade.

## Security

- No aftermarket data store; data stays in the Forge installation.
- PostHog key encrypted at rest as a Forge secret; redacted in the UI.
- All queries are parameterized; free text is quoted.
- Every graph read has a REST fallback that lowers the grade and states the reason.
- Audit log records accepts, approvals, imports, deletes and connector syncs.

## Claims we do **not** make

- No stock price, revenue or commercial impact is measured or shown.
- No company, dataset author, or Atlassian endorses Afterward.
- The public backtest is real history, not a customer result.
- The app has not been represented as deployed to production from this workspace.

## Screenshots to capture after deployment

1. Issue panel: a drafted bet with its measurability check and refusal alternative.
2. Issue panel: a closed verdict with effect, 90% interval, grade and reason.
3. Project page: the Outcome Ledger header with bets and past releases, misses visible.
4. Admin: metric source, margins, and the PostHog connection (key redacted).
5. Teamwork Graph: an outcome report document and a mirrored feature flag.

Do not use mock screenshots; capture them from the real deployed app.
