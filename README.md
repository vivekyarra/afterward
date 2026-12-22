<div align="center">

# Afterward

### Did the work we shipped actually work?

Afterward is an app for Jira. You write down a goal before you release your work. After the release,
Afterward checks the result and tells you if the work helped.

`BET → SHIP → MEASURE → VERDICT → NEXT STEP`

**We tested it on our own website. The result was a Hit: +395.8%. Our goal was +80%.**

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

Jira shows what a team did. It does not show if the work helped. A team finishes one job and starts the next
one. Months later, nobody knows which releases made a difference.

So teams guess. For example: *"Do our releases cause more bugs?"* We asked this question about **55 real
releases** of Jira Server and Confluence Server, from public data. The answer: **there was no rise in bug
reports.** In the four weeks after a release, there were **1.8% fewer bug reports than we expected**. The true
value is probably between 7.3% fewer and 4.0% more.

### Who it's for

- **Product managers** who decide what to build next
- **Engineering leads** who want to know if a release helped
- **Team leads** who must answer the question "Was it worth it?"

## How it works

| | Step | What happens |
|:-:|---|---|
| 1 | **Bet** | Open an epic (a large piece of work in Jira) and select **Draft a bet**. Afterward suggests what to measure, a goal and a time limit. |
| 2 | **Ship** | It finds the date when users got the work. |
| 3 | **Measure** | It compares the real result with the result you can expect without the work. |
| 4 | **Verdict** | **Hit, Partial, Miss, Harm** or **Can't tell**, with a grade from A to D for how sure it is, and the reason. |
| 5 | **Next step** | It suggests what to do next. A person makes the decision. |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/epic-bet.png" alt="A live bet on a Jira epic"><br><sub><b>The bet, on the epic.</b> We save the goal before the release.</sub></td>
<td width="50%"><img src="docs/screenshots/agent.png" alt="The Afterward agent answering in Rovo"><br><sub><b>Ask Rovo</b> (the Atlassian AI helper). It answers only from saved results.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/screenshots/verdict.png" alt="An open verdict with effect, range, grade and reason"><br><sub><b>Open a verdict</b> to see the change, the range, the grade and the reason.</sub></td>
</tr>
</table>

## Proof

| What we did | Result |
|---|---|
| **A live test** on [our own website](https://vivekyarra.github.io/afterward-site/) from 16 to 21 December 2026. Half of the visitors saw the new page. | **Hit.** Clicks to the install guide: **+395.8%**. The goal was +80%. The true value is probably between +330.8% and +460.9%. Grade A. We saved the goal in Jira before the test started |
| **55 real releases** of Jira Server and Confluence Server, measured on our live Jira site | **No rise in bug reports.** −1.8% against what we expected (probably between −7.3% and +4.0%). [Every verdict](docs/backtest/ledger.md) |
| **30 real questions** to the Rovo agent | **30 of 30 correct.** We checked every number. [Every answer](eval/scenarios.json) |
| **400 weeks with no release**, where the correct answer is "no change" | The range was correct **91.8%** of the time. False alarms: **1%** |
| **99 automatic tests** | They pass on every code change |

![The live bet closed as Hit, grade A](docs/screenshots/live-hit.png)

To run the checks again: `npm ci && npm run verify && npm run backtest`

## Why you can trust the verdict

| Question | Answer |
|---|---|
| Can the AI make up a number? | No. A calculation engine makes every number. The AI only reads saved results. |
| Can a team change the goal later? | The goal and time limit are saved before the release. Jira keeps a record of every change. |
| What if something else caused the change? | Afterward looks for other releases, feature flags and incidents. If they overlap too much, it does not give a verdict. |
| How do you know the ranges are right? | The engine learns its margin of error from its own past errors. A test checks this on every code change. |
| What if there is not enough data? | Afterward tells you before you release. Later, you can combine many small results into one clear answer. |
| Who decides what happens next? | A person. Every next step waits for approval in Jira. |

## What makes it different

| Today | With Afterward |
|---|---|
| Reports show how much you released | You see if it worked |
| Test tools work only with a feature flag (a switch that shows a change to some users) | It also measures normal releases |
| Charts show that a number changed | It also checks if something else caused the change |
| People forget old results | The verdict stays on the epic in Jira |

## Teamwork Graph

Teamwork Graph is the Atlassian map of work, people and tools. Afterward reads from it and writes to it.

| | What it does |
|---|---|
| **Read: what we released** | Follows an epic to its code changes, releases and feature flags, to find when it went live |
| **Read: what else changed** | Finds other work on the same part of the product at the same time |
| **Read: who must know** | Finds the owners of the goals and parts |
| **Write: results** | Saves each verdict in the graph, so search and Rovo can find it |
| **Write: feature flags** | Adds flags from PostHog (a product measurement tool) and links them to their Jira work |

![Graph Health on our live site](docs/screenshots/graph-health.png)

The **Graph Health** page shows an admin which links work, and what to connect next. The queries are in
[`graph/queries/`](graph/queries/).

## Rovo agent

The **Afterward** agent can draft a bet, check if a result can be measured, show a verdict, find similar past
work and suggest a next step. It cannot change your data.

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

The whole app runs on Forge (the Atlassian app platform). We have no server of our own. Details:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## For judges: try it in 3 minutes

You must be an admin of a Jira Cloud site. You do not need any keys.

1. **[Install Afterward](https://developer.atlassian.com/console/install/75e2c0ea-b396-4980-aab8-edfb67e6e2b5?signature=AYABeK1tus4ohjoAZKXsXKu45nAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4YScHWunevFvjD4SqKlfwQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDBtV9472RSuYuXFg6gIBEIA7XcPQruhFl7%2BRCGzCYKsqBRxrjxghQM8EROaLpNinyqY8rgNICKvqhycgrUO2CYGOQoSlnV5xuUaczzwAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFBQUej7v3bAgpWhqpVzM53AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMnDSP6G6gwB8oYiFNAgEQgDvybb2cLOvvzYa3o0LHrpFf%2FXclkeKjemEkXGKFnJa5KKr7jVyShbOnbGaniF58%2BX%2BlpUHi2%2B2pvIy47QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAV1j8%2BwKQ6BWy4lSy5rUDcwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzjSKP%2BgwiyL7xYCkgCARCAO7e2kGecYBTi1V%2FgCxf0I%2B%2Br5X%2BWnYscovUWIJjjr%2FU5NgDlieKNWmcmstq4nJXp0psYBZf8vadaBH0wAgAAAAAMAAAQAAAAAAAAAAAAAAAAADyJhC%2Fvao%2F9V%2BZk7G3gTPL%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIZQJHcNdiA7KlzodhDmrhB7sfg9Chy%2FL0MWizxxKFaqtydaEy36%2B07GZMgFh5%2B41Xlbmn2%2F2aMggmOd2Ue7c40efk%3D&product=jira)** and choose your site.
2. Open **Jira settings → Apps → Manage apps → Afterward → Configure**. Select
   **Attach real public history (The Public Jira Dataset)**. Wait about one minute.
3. Open a software project. Open the **Outcome Ledger** tab (look under **More**). Select **All projects**.
   You see one combined result and 55 real releases. Open **Details** on a release.
4. Open **Ask Rovo**. Choose the **Afterward** agent. Ask: *"Do releases raise bug reports overall?"*
5. Open an epic. Open **Afterward**. Select **Draft a bet**. A new site has little history, so Afterward tells you
   what it needs.

**Optional:** to measure feature flag tests, add a PostHog project ID and personal API key on the same settings page.

## Run it yourself

```bash
npm ci
npm run verify      # check types and run tests
npm run build:ui    # build the Jira screens
npm run backtest    # measure the 55 public releases again
npm run eval        # score the 30 agent answers
```

You need Node 22 or later. To run your own copy: run `forge register`, `forge deploy -e production` and
`forge install -e production`. Then register the three graph queries and add their keys in settings.

## Repo map

| Path | What is inside |
|---|---|
| [`engine/`](engine/) | The calculation engine (TypeScript, no network) |
| [`src/`](src/) | The app: server code, Rovo actions, connectors and screens |
| [`graph/queries/`](graph/queries/) | Teamwork Graph queries |
| [`eval/`](eval/) | 30 real agent answers and the checker |
| [`backtest/`](backtest/), [`docs/backtest/`](docs/backtest/) | The public release study and its results |
| [`tests/`](tests/) | Automatic tests |

## Privacy and license

Your data stays in your Atlassian site. The app contacts PostHog only if an admin connects it. See
[Data handling](docs/DATA-HANDLING.md).

The release history comes from [The Public Jira Dataset](https://zenodo.org/records/15719919) (Montgomery, Lüders &
Maalej, MSR 2022), CC BY 4.0. Afterward is an independent project. Atlassian does not endorse it. See
[LICENSE](LICENSE).
