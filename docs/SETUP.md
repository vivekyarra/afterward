# Setup record (public values only, no secrets)

Secrets (API tokens, PostHog personal API key) are NEVER written here or committed.
They live only in the Forge CLI login and in the app's settings (Forge KVS secrets).

## Atlassian / Forge
- Forge CLI: 16.1.0 (Node 24.22.3)
- Logged in as: Yarra Vivek
- Usage analytics: off
- Demo site (Rovo): https://one-atlas-qzsr.atlassian.net (site one-atlas-qzsr, active until 2027-03-15)

## PostHog
- Region: US (https://us.posthog.com)
- Organization: Afterward (Free plan)
- Project ID: 820427
- Project token (public, write-only, safe in website code): phc_DbkUVtKK9mMZc5YTEJguoWPYvASe94DzMKnYDr2YV62g

## Dataset
- The Public Jira Dataset v7 (CC BY 4.0), Zenodo record 15719919
- File: data/pjd/ThePublicJiraDataset.zip, md5 02f85309d966092ea130ca0797aea795
- data/ is gitignored (5.8 GB)

## Jira site contents (created 2026-12-16, ours only; the demo site's pre-loaded sample spaces are never measured or shown)
- Jira space **AFT** "Afterward" (company-managed, Kanban), board 179
  - Components: Website, Engine, App UI, Graph, Agent, Docs
  - **AFT-1** Epic: "Live bet #1: make the install path obvious on the landing page" (bet in description is DRAFT; finalize before the flag goes live)
- JSM space **HELP** "Afterward Support" (IT service management template), project id 10202
- Confluence space **AFT** "Afterward"
- Rovo: available ("Ask Rovo" in the top bar)
- Compass: NOT available on this demo site (/compass redirects to Jira). Use the Jira-components fallback for confounder scope.

## PostHog flag
- `install-cta-top` (id 1238537): multivariate control/test 50/50, **disabled** until AFT-1's bet is final and the site change is deployed
- Event to track in website code: `install_cta_clicked`

## GitHub (public, account vivekyarra; gh CLI active account switched to vivekyarra)
- App: https://github.com/vivekyarra/afterward (empty; local folder not yet a git repo)
- Website: https://github.com/vivekyarra/afterward-site (empty)
- Before the first push: check no secrets are in the tree (.env is gitignored; data/ is gitignored).

## GitHub for Atlassian (Jira app)
- Installed on one-atlas-qzsr (free, by Atlassian), 2026-12-16.
- NOT yet connected to GitHub: its configuration page (Jira settings > Apps > GitHub for Atlassian) stayed on a loading skeleton in the automated Chrome tab. Retry later, or open it in a normal Chrome window and connect vivekyarra with only the repos afterward and afterward-site.

## Dataset check (2026-12-16)
- MongoDB (Docker container `pjd`, volume `pjd`, 127.0.0.1:27017), db `JiraReposAnon`, collection `Jira` only: 274,545 Atlassian issues, 0 failures. Index on project+issuetype+created.
- Fix versions carry real `releaseDate` (e.g. JRASERVER 8.21.0 = 2021-11-30). Data ends Jan 2022.
- Per-component bug inflow is too low (~2-3 per 28 days in 2020-21) for the 30-event minimum.
- **Product-level bug inflow passes**: around real feature releases, 28-day windows hold 30-100 bugs.
  - Jira Server: 7.3.0 (2017) ... 8.21.0 (2021), about 27 feature releases.
  - Confluence Server: 5.10.0, 6.1.0 ... 7.15.0, about 25 feature releases.
  - Exclude `1000.x.0` versions (internal build numbers, dozens per week).
  - Most windows contain 1-4 other dated releases (patch releases) -> real confounders for the "Can't tell" path; some have 0.
- Honesty note: we don't know what Atlassian intended each release to do, so backfill on this data must not invent Hit/Miss bets. Report observed change in bug inflow, or judge against a stated default quality guardrail ("a release should not raise bug inflow by more than X%").

## Live since 2026-12-16
- Forge app id: 75e2c0ea-b396-4980-aab8-edfb67e6e2b5, Developer Space "Afterward". Production 2.0.0 is installed on one-atlas-qzsr.atlassian.net.
- Website: https://vivekyarra.github.io/afterward-site/ (deploys from `main` through GitHub Pages).
- On Windows, run Forge commands from PowerShell. In Git Bash, the CLI picks up the wrong `whoami` and deletes its saved login.
- If every Forge app panel in Jira is blank, check that `forge.cdn.prod.atlassian-dev.net` resolves. Some phone hotspots refuse that lookup; secure DNS in the browser fixes it.
