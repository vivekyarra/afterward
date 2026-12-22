<div align="center">

# Afterward

### Did the work we shipped actually work?

Afterward turns a Jira epic into a bet, measures it after release, and writes the verdict back into Jira.

`BET → SHIP → MEASURE → VERDICT → NEXT STEP`

**Our own live bet closed as a Hit: +395.8% against a +80% target, confidence grade A.**

[![CI](https://github.com/vivekyarra/afterward/actions/workflows/ci.yml/badge.svg)](https://github.com/vivekyarra/afterward/actions/workflows/ci.yml)
![Atlassian Forge](https://img.shields.io/badge/Atlassian-Forge-0052CC)
![Teamwork Graph](https://img.shields.io/badge/Teamwork_Graph-2_connectors_·_3_queries-6554C0)
![Rovo agent](https://img.shields.io/badge/Rovo_agent-30%2F30_live_answers_passed-36B37E)
![Tests](https://img.shields.io/badge/tests-99_passing-36B37E)
![Live bet](https://img.shields.io/badge/live_bet-Hit_%2B395.8%25-36B37E)

**[Install on your Jira site](https://developer.atlassian.com/console/install/75e2c0ea-b396-4980-aab8-edfb67e6e2b5?signature=AYABeK1tus4ohjoAZKXsXKu45nAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4YScHWunevFvjD4SqKlfwQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDBtV9472RSuYuXFg6gIBEIA7XcPQruhFl7%2BRCGzCYKsqBRxrjxghQM8EROaLpNinyqY8rgNICKvqhycgrUO2CYGOQoSlnV5xuUaczzwAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFBQUej7v3bAgpWhqpVzM53AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMnDSP6G6gwB8oYiFNAgEQgDvybb2cLOvvzYa3o0LHrpFf%2FXclkeKjemEkXGKFnJa5KKr7jVyShbOnbGaniF58%2BX%2BlpUHi2%2B2pvIy47QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAV1j8%2BwKQ6BWy4lSy5rUDcwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzjSKP%2BgwiyL7xYCkgCARCAO7e2kGecYBTi1V%2FgCxf0I%2B%2Br5X%2BWnYscovUWIJjjr%2FU5NgDlieKNWmcmstq4nJXp0psYBZf8vadaBH0wAgAAAAAMAAAQAAAAAAAAAAAAAAAAADyJhC%2Fvao%2F9V%2BZk7G3gTPL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIZQJHcNdiA7KlzodhDmrhB7sfg9Chy%2FL0MWizxxKFaqtydaEy36%2B07GZMgFh5%2B41Xlbmn2%2F2aMggmOd2Ue7c40efk%3D&product=jira)** · **[Watch the demo](https://youtu.be/A8c26FQU3Vo)** · **[Website](https://vivekyarra.github.io/afterward-site/)** · **[See 55 real verdicts](docs/backtest/ledger.md)**

Built for **Codegeist 2026** · Apps for Software Teams · Teamwork Graph

</div>

![The Outcome Ledger in Jira: one live bet and 55 measured releases](docs/screenshots/ledger.png)

## The problem

Jira knows everything about how work gets done, and nothing about whether it helped. An epic closes, the
team celebrates, and the next one starts. Months later nobody can say which releases made a difference.

Teams guess instead. *"Do our releases bring more bug reports?"* We asked Afterward that question about **55 real
Jira Server and Confluence Server releases**, from public data. The answer is **no**: in the four weeks after a
release, bug reports averaged **1.8% below the forecast** (90% range −7.3% to +4.0%). The data had been in Jira for
years. Nobody had an easy way to ask.

### Who it's for

- **Product managers** deciding what to build next, and what to stop
- **Engineering leads** who want to know if a release helped or hurt
- **Team leads** who need a clear answer when someone asks "was it worth it?"

## How it works

| | Step | What happens |
|:-:|---|---|
| 1 | **Bet** | Open an epic and select **Draft a bet**. Afterward proposes a metric, target and time window, and checks that the result will be measurable. |
| 2 | **Ship** | It finds when the work went live from deployments, feature flags and releases. |
| 3 | **Measure** | It compares what happened with what would have happened anyway. |
| 4 | **Verdict** | **Hit, Partial, Miss, Harm** or **Can't tell**, with a confidence grade from A to D and the reason. |
| 5 | **Next step** | It suggests doubling down, iterating, or turning the flag off. A person approves it. |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/epic-bet.png" alt="A live bet on a Jira epic"><br><sub><b>The bet, on the epic.</b> The target is recorded before launch.</sub></td>
<td width="50%"><img src="docs/screenshots/agent.png" alt="The Afterward agent answering in Rovo"><br><sub><b>Ask Rovo.</b> The agent answers only from recorded results.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/screenshots/verdict.png" alt="An open verdict with effect, interval, grade and reason"><br><sub><b>Every verdict opens up:</b> the effect, the interval, the grade and why.</sub></td>
</tr>
</table>

## Proof

| What we ran | Result |
|---|---|
| **Live bet #1** on [our own website](https://vivekyarra.github.io/afterward-site/), a 50/50 feature flag test from 16 to 21 December 2026 | **Hit.** Visitors clicking through to the install guide: **+395.8%** against a +80% target (90% range +330.8% to +460.9%), grade A. The target was recorded in Jira before the flag was switched on |
| **55 real releases** of Jira Server and Confluence Server, measured on our live Jira site | **Together: within guardrail.** Bug reports averaged −1.8% against the forecast (90% range −7.3% to +4.0%). [Every verdict](docs/backtest/ledger.md) |
| **30 real questions** to the live Rovo agent, with every number checked against the record | **30 of 30 passed.** [Every answer](eval/scenarios.json) |
| **400 weeks with no release**, where the right answer is "no change" | The 90% range was right **91.8%** of the time, with **1%** false alarms |
| **99 automated tests** over the engine, the backend and the agent checks | Passing on every commit |

![The live bet closed as Hit, grade A](docs/screenshots/live-hit.png)

Reproduce it: `npm ci && npm run verify && npm run backtest`

## Why you can trust the verdict

| Question | Afterward's answer |
|---|---|
| Can the AI make up a number? | No. A deterministic engine calculates every number. The agent only reads recorded results. |
| Can a team move the goalposts? | The target and window are recorded before launch, and every change is in the audit log. |
| What if something else caused the change? | Other releases, flags and incidents in the same area are scored. A strong overlap blocks the verdict. |
| How do you know the ranges are right? | They are set by the engine's own past accuracy, and a test checks this on every commit. |
| What if there isn't enough data? | You find out before you ship. After launch, the verdict is **Can't tell**, and many small results can be combined into one clear answer. |
| Who decides what happens next? | A person. Every next step waits for approval in Jira. |

## What makes it different

| Today | With Afterward |
|---|---|
| Delivery reports show how much was shipped | Shows whether it worked |
| Experiment tools cover work behind a feature flag | Also measures ordinary releases, with no flag needed |
| Dashboards show that a number moved | Compares it with what would have happened anyway, and checks what else changed |
| Results live in slides and get forgotten | The verdict stays on the epic, in the Ledger and in Teamwork Graph |

## Teamwork Graph

Afterward reads from the graph and writes back to it.

| | What it does |
|---|---|
| **Query: change footprint** | Follows an epic to its commits, deployments, flags and versions to find when it really went live |
| **Query: confounder sweep** | Finds other work that touched the same area during the window |
| **Query: who cares** | Finds the goal and component owners who should hear the verdict |
| **Connector: Outcome Reports** | Adds each closed verdict to the graph as a document, so search and Rovo can find it |
| **Connector: PostHog** | Adds feature flags to the graph and links them to the Jira work they belong to |

![Graph Health on our live site](docs/screenshots/graph-health.png)

**Graph Health** shows an admin which links are live on their site and what to connect next. The queries are in
[`graph/queries/`](graph/queries/).

## Rovo agent

The **Afterward** agent has five read-only actions: draft a bet, check
measurability, get a verdict, find precedents and propose a next step.

> **Do releases raise bug reports overall?**
>
> No, past releases do not typically raise bug reports overall. Across all 55 past releases, bug reports in the 28
> days following a release averaged **−1.8%** against the forecast, with a 90% interval of **−7.3% to +4.0%**.

## Architecture

```mermaid
flowchart LR
    subgraph Jira
        EPIC["Epic panel"]
        LEDGER["Outcome Ledger"]
        AGENT["Rovo agent<br/>5 read-only actions"]
    end
    subgraph Forge["Atlassian Forge"]
        BACK["Backend<br/>resolvers · triggers · queues"]
        ENGINE{{"Deterministic engine<br/>effect · interval · grade"}}
        SQL[("Forge SQL")]
    end
    GRAPH[("Teamwork Graph")]
    PH["PostHog<br/>(optional)"]

    EPIC & LEDGER & AGENT --> BACK
    BACK --> ENGINE --> SQL
    BACK <-->|"3 queries · 2 connectors"| GRAPH
    BACK -->|"metrics and flags"| PH
```

Everything runs on Forge, and there is no Afterward server. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## For judges: try it in 3 minutes

You need to be an admin of a Jira Cloud site. No keys or other setup are needed.

1. **[Install Afterward](https://developer.atlassian.com/console/install/75e2c0ea-b396-4980-aab8-edfb67e6e2b5?signature=AYABeK1tus4ohjoAZKXsXKu45nAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4YScHWunevFvjD4SqKlfwQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDBtV9472RSuYuXFg6gIBEIA7XcPQruhFl7%2BRCGzCYKsqBRxrjxghQM8EROaLpNinyqY8rgNICKvqhycgrUO2CYGOQoSlnV5xuUaczzwAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFBQUej7v3bAgpWhqpVzM53AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMnDSP6G6gwB8oYiFNAgEQgDvybb2cLOvvzYa3o0LHrpFf%2FXclkeKjemEkXGKFnJa5KKr7jVyShbOnbGaniF58%2BX%2BlpUHi2%2B2pvIy47QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAV1j8%2BwKQ6BWy4lSy5rUDcwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzjSKP%2BgwiyL7xYCkgCARCAO7e2kGecYBTi1V%2FgCxf0I%2B%2Br5X%2BWnYscovUWIJjjr%2FU5NgDlieKNWmcmstq4nJXp0psYBZf8vadaBH0wAgAAAAAMAAAQAAAAAAAAAAAAAAAAADyJhC%2Fvao%2F9V%2BZk7G3gTPL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIZQJHcNdiA7KlzodhDmrhB7sfg9Chy%2FL0MWizxxKFaqtydaEy36%2B07GZMgFh5%2B41Xlbmn2%2F2aMggmOd2Ue7c40efk%3D&product=jira)** and choose your site.
2. Go to **Jira settings → Apps → Manage apps → Afterward → Configure** and select
   **Attach real public history (The Public Jira Dataset)**. It takes about a minute.
3. Open any software project, select the **Outcome Ledger** tab (it may be under **More**) and tick
   **All projects**. You'll see the combined verdict and 55 real releases. Open **Details** on any of them.
4. Open **Ask Rovo**, choose the **Afterward** agent and ask *"Do releases raise bug reports overall?"*
5. Open an epic, expand **Afterward** and select **Draft a bet**. A new site has little history, so Afterward
   will tell you what it needs to measure the bet.

**Optional, for feature flag tests:** add a PostHog project ID and personal API key on the same settings page.

## Run it yourself

```bash
npm ci
npm run verify      # type checks and tests
npm run build:ui    # builds the Jira screens
npm run backtest    # measures the 55 public releases again
npm run eval        # scores the 30 agent answers
```

Requires Node 22 or later. To deploy your own copy, run `forge register`, `forge deploy -e production` and
`forge install -e production`, then register the three graph queries and add their keys in settings.

## Repo map

| Path | What's inside |
|---|---|
| [`engine/`](engine/) | The measurement engine: pure TypeScript, no network |
| [`src/`](src/) | Forge backend, Rovo actions, connectors and the React screens |
| [`graph/queries/`](graph/queries/) | Teamwork Graph queries |
| [`eval/`](eval/) | 30 real agent answers and the scorer |
| [`backtest/`](backtest/), [`docs/backtest/`](docs/backtest/) | The public release study and its results |
| [`tests/`](tests/) | Engine, backend and agent tests |

## Privacy and license

Your data stays in your Atlassian site. PostHog is contacted only if an admin connects it. See
[Data handling](docs/DATA-HANDLING.md).

Release history comes from [The Public Jira Dataset](https://zenodo.org/records/15719919) (Montgomery, Lüders &
Maalej, MSR 2022), CC BY 4.0. Afterward is an independent project and is not endorsed by Atlassian. See
[LICENSE](LICENSE).
