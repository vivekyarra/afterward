# Data handling

Afterward measures whether shipped work worked. That means it holds outcome data, some of it
about real people and real releases. This page states exactly what Afterward reads, stores, sends
and deletes. It is written to be copied into the Marketplace privacy and data-handling answers.

## What Afterward reads

| Source | What is read | Why | Auth |
|---|---|---|---|
| Jira (the host site) | Projects, components, versions, issues (key, summary, status, created/resolved dates, changelog where permitted), issue properties | Find epics, detect go-live, build daily metric series, write the human-approved record | Forge app install scopes: `read:jira-work`, `write:jira-work`, `read:jira-user` |
| Jira Service Management | Requests and SLA fields | Built-in CSAT / time-to-resolution metrics when the site has JSM | `read:servicedesk-request` |
| Teamwork Graph (read) | Deployments, commits, issues, feature flags, versions, components, goals, users, teams | Confounder sweep, control selection, precedent lookup, graph-native attribution | `read:graph:*` scopes; exact names are listed in `manifest.yml` and must be confirmed on the site (see `docs/VERIFICATIONS.md`) |
| PostHog (optional) | Feature flags, flag activity, a single HogQL count per metric | The one external product-metric source; flag cohort split check | Personal API key entered by a site admin, stored in Forge KVS as an encrypted secret |
| The Public Jira Dataset (bundled) | A static, normalized summary of real public Jira history | Read-only public backtest and "attach real open-source history" | None; it is a file shipped with the app |

Afterward does **not** read source code, repositories, email, calendars, or any HR data. It does
not use an LLM to invent numbers; every number on screen comes from the deterministic engine.

## What Afterward stores

All operational data is stored in the host site's Forge installation. Nothing is stored in an
Afterward-run database.

- **Forge SQL** (`storage:app`): bets, daily metric series, measurements, verdicts, confounders,
  jobs, and the audit log. Series are per metric id (for example `PROJ:bug_inflow:<hash>`), with one
  row per UTC day.
- **Atlassian account IDs** (personal data): the ID of whoever drafted or accepted a bet, approved a
  next step or changed a setting is kept with the bet and in the audit log. Names and email
  addresses are not stored. The IDs are deleted when the app is uninstalled.
- **Forge KVS** (`storage:app`): settings (metric source, PostHog host/project, margins), encrypted
  secrets (the PostHog personal API key), and connector link ids. Secrets are never returned to the
  browser; the UI receives only "configured" plus a last-four hint.
- **Jira issue properties** (`write:jira-work`): the accepted bet, the recorded verdict and the
  approved next step are written back to the epic as issue properties so the decision lives next
  to the work. The write happens only after a human accepts/approves on the card.
- **Teamwork Graph documents** (connector C1): an "Afterward outcome report" document per closed
  bet, containing the verdict, effect, interval, grade, scope and dates. It is upserted under the
  site's permissions (`replicatesPermissions: true`).

No data is sent to an Afterward server. There is no Afterward backend outside the Forge runtime.

## What Afterward sends

- To the host Jira site: GraphQL/REST reads listed above, and the issue-property writes described
  above.
- To the host site's Teamwork Graph: GraphQL reads for the confounder sweep, and connector writes
  for outcome reports and PostHog flag mirrors.
- To PostHog (`https://us.posthog.com` or `https://eu.posthog.com`, only if a site admin configures
  it): a read-only query for the configured project. The payload is a HogQL query and the project
  id; no Jira issue content is sent.
- To `issues.apache.org` (legacy, only when an admin starts an Apache import or the backtest is run
  with `--apache`): public, read-only JQL/REST requests. No site data is sent.

The manifest limits outbound egress to exactly those three hosts.

## Retention and deletion

- Live bets and verdicts are kept until the site removes the app or an admin deletes them.
- Imported public history (The Public Jira Dataset and legacy Apache data) is read-only and can be
  deleted at any time from the Ledger → **Delete imported public data** (site admin only). That
  deletes every imported bet, its measurement/verdict rows, and best-effort deletes the C1
  outcome-report documents for those bets. It never touches live bets on Jira epics.
- `preUninstall` deletes Afterward's installation data (settings, secrets, series, jobs, audit,
  bets/verdicts) and best-effort removes the connector documents it created, then logs the event.
- Deleting a single bet from the UI deletes its measurement, verdict and confounders.

## The Public Jira Dataset

The bundled public history is a derived, normalized summary of **The Public Jira Dataset**
(Montgomery, Lüders & Maalej, *An Alternative Issue Tracking Dataset of Public Jira Repositories*,
MSR 2022), Zenodo record `15719919`, DOI `10.5281/zenodo.15719919`, licensed **CC BY 4.0**.

- Only Atlassian's own public Jira (`jira.atlassian.com`) Server/Data Center projects
  `JRASERVER` and `CONFSERVER` are used. Minecraft `MC` is the code's fallback and is not shipped in
  the current export.
- The summary contains per-product daily counts of new Bug issues and per-version release metadata.
  It contains no issue text, no reporter identity, and no personal data.
- Attribution is shown on screen (Ledger and backtest footer) and in this repository. No company is
  implied to endorse Afterward, and no stock price or revenue is ever shown next to a release.
- Rebuild it with `npm run dataset:export` against the Zenodo MongoDB dump. The script writes only
  aggregated counts; it never fabricates data and records exactly what it found in the file's
  `verification` block.

## Security notes

- The PostHog key is stored as an encrypted Forge secret and is never logged or returned.
- Queries use parameterized JQL/HogQL built from validated ids; free text from users is quoted.
- Every graph read has a REST fallback. A fallback lowers the verdict grade and states why, rather
  than silently producing a weaker number.
- The audit log records who accepted a bet, who approved a next step, who imported or deleted
  public history, and when.

## Contact

Marketplace support and privacy contact: the address configured on the Marketplace listing. This
repository does not invent an address; add the real one before submission.
