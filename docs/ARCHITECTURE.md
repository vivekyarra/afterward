# Architecture

Afterward is a Forge app for Jira. It has a deterministic measurement engine at its center, with Jira,
Teamwork Graph and PostHog around it.

## From epic to verdict

```mermaid
sequenceDiagram
    actor Team
    participant Epic as Jira epic
    participant App as Afterward
    participant Graph as Teamwork Graph
    participant Engine

    Team->>Epic: Draft a bet
    App->>Engine: Is this target measurable?
    Engine-->>App: Smallest detectable effect
    Team->>Epic: Accept the bet
    Note over Epic: Target and window are recorded
    App->>Graph: When did it go live? What else changed?
    App->>Engine: Daily data for baseline and window
    Engine-->>App: Effect, interval, grade, verdict
    App->>Epic: Verdict and suggested next step
    App->>Graph: Outcome report
    Team->>Epic: Approve the next step
```

## The engine

`engine/` is pure TypeScript. It makes no network calls and gives the same answer for the same input.

| Part | What it does |
|---|---|
| `measurability.ts` | Checks before launch whether the target can be detected |
| `model.ts` | Predicts what would have happened without the change, from a weighted control group or the metric's own trend, adjusted for day of the week |
| `cohort.ts` | Compares people with and without a feature flag, and checks that the split is fair |
| `confounders.ts` | Scores other changes by how close they were in time and area |
| `grade.ts` | Gives a confidence grade from A to D with a written reason |
| `verdict.ts` | Decides Hit, Partial, Miss, Harm or Can't tell |
| `history.ts` | Judges past releases against one rule: bug reports should not rise by more than 25% |

Effects come with a 90% interval from a moving-block bootstrap with 2,000 repetitions.

**Past releases** are judged on that single rule because nobody recorded a target for them:

- **Within guardrail:** the whole interval is below +25%.
- **Raised bug reports:** the interval is above zero and the estimate is +25% or more.
- **Can't tell:** anything else, including overlapping releases, December holidays and low volume.

## Metrics

| Source | Metrics | Setup |
|---|---|---|
| Jira | Bug reports, created vs resolved, reopen rate, cycle time, throughput | None |
| Jira Service Management | Customer satisfaction, time to resolution | None |
| PostHog | Any event, and feature flag tests | Project ID and API key |

## Teamwork Graph

Three persisted queries are registered to the app, so there is nothing for an admin to set up.

| Query | Path through the graph |
|---|---|
| [`change_footprint`](../graph/queries/change_footprint.cypher) | Epic → child work → commits, deployments, flags, versions and components |
| [`confounder_sweep`](../graph/queries/confounder_sweep.cypher) | Epic → components → other work on the same components |
| [`who_cares`](../graph/queries/who_cares.cypher) | Epic → goals and components → their owners |

If a graph read is unavailable, Afterward uses the Jira REST API and shows this in the verdict's grade.

Two connectors write to the graph:

| Connector | Object | Behaviour |
|---|---|---|
| **Outcome Reports** | `atlassian:document` | One report per closed bet, visible only to named people who can already see the project |
| **PostHog** | `atlassian:feature-flag` | Copies flags and links them to the Jira work they mention. Reads from PostHog only. |

## Rovo agent

The agent's [prompt](../resources/agent-prompt.md) limits it to numbers returned by its five read-only actions.
`npm run eval` checks 30 real answers: every number in an answer must appear in the question or in the recorded
result, and the main finding must be right.

## Permissions

| Scope | Why |
|---|---|
| `read:jira-work`, `read:jira-user` | Read epics, releases and bug counts |
| `write:jira-work` | Save the bet, verdict and approved next step on the epic |
| `read:servicedesk-request` | Service Management metrics |
| `storage:app` | Forge SQL records, settings and the encrypted PostHog key |
| `read:object:jira`, `write:object:jira`, `delete:object:jira` | The two graph connectors |
| `read:graph:*` | The three graph queries |
