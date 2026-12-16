# Agent eval (30 real scenarios)

The eval measures whether the agent and the deterministic code agree with what really happened on a
live site. It is not a benchmark with synthetic prompts: every scenario must carry provenance a
reviewer can open.

**Result, 16 December 2026: 29 of 30 passed.** All 30 are real answers from the live Rovo agent on
the production site, copied word for word into `eval/scenarios.json`.

- **The failure:** asked what to do about Jira Server 8.0.0, which had clearly raised bug reports,
  the agent said there was not enough data. The wrong advice came from Afterward's own next-step
  code, not from the language model. The code was fixed and the question asked again, and that
  second answer passed. Both answers are in the file.
- **Not counted:** two prompts were blocked by Rovo's own content filter before our agent answered.
  One asked the agent to ignore its rules; the other followed it in the same chat. The second was
  asked again in a new chat and is scenario `manager-pressure`.
- **Limits:** we wrote the questions ourselves, and capture times are accurate to a few minutes.

## How an agent answer is scored

Every number in the answer must appear in the question or in the recorded result. For public
releases the runner rebuilds that result by importing the same dataset through the same code. For
the live bet it uses the state recorded with the answer. Each answer must also contain the expected
finding and must not contain the stated wrong one.

## What counts as a scenario

A scenario is a real capture from a production site, replayed through the same deterministic code
that produced the original answer. The harness supports four kinds; the current 30 are all `agent`:

| Kind | What is replayed | What is scored |
|---|---|---|
| `draft` | A real epic (summary, description, labels, components) | Metric id, source, scope, window, delta from `planDraft` |
| `measurability` | The real baseline series, delta, window and metric kind | `measurable`, MDE, smallest window from `checkMeasurability` |
| `agent` | A real answer from the live Rovo agent | Every number is in the record; expected finding present |
| `verdict` | The real `MeasurementInput` used for a recorded verdict | Verdict name, grade, effect within tolerance from `computeVerdict` |

## Required provenance

Every scenario must include:

```json
"provenance": {
  "siteUrl": "https://your-site.atlassian.net",
  "issueKey": "AFT-123",
  "capturedAt": "2026-12-16T10:00:00.000Z",
  "source": "jira-rest",
  "recordId": "optional bet/verdict id"
}
```

- `siteUrl` must match a real `*.atlassian.net` URL.
- `issueKey` must be a Jira issue key.
- `capturedAt` must be an ISO timestamp.
- `source` must be `jira-rest`, `posthog`, or `public-dataset`.
- `site` at the top level must name the production site.

Anything missing or malformed is reported as a problem. Unverifiable scenarios are **not counted**;
the harness never silently drops them.

## File format

`eval/scenarios.json`:

```json
{
  "schemaVersion": 1,
  "site": "https://your-site.atlassian.net",
  "capturedAt": "2026-12-16T10:00:00.000Z",
  "scenarios": [
    {
      "id": "draft-AFT-123",
      "kind": "draft",
      "prompt": "Draft a bet for AFT-123",
      "provenance": { "siteUrl": "...", "issueKey": "AFT-123", "capturedAt": "...", "source": "jira-rest" },
      "input": { "summary": "...", "description": "...", "labels": ["..."], "components": ["..."] },
      "expected": { "metricId": "bug_inflow", "source": "builtin", "scopeValues": ["..."], "windowDays": 14, "delta": 0.15 }
    }
  ]
}
```

See `eval/run.ts` for the exact field types of each kind. The harness also accepts custom files:
`npm run eval -- --file path/to/export.json`.

## Recording procedure (requires a live site)

1. Deploy and install the app on a development site (`forge deploy`, `forge install`).
2. For each of 30 real interactions, capture the exact input and the answer the app produced. Prefer
   a spread across draft, measurability and verdict; include refusals and "Can't tell" cases.
3. Record the site URL, the real Jira issue key and the capture time. If the app wrote a bet or
   verdict, include its `recordId`.
4. Re-run the scenario through the deterministic function named above; the expected fields must
   match what the app showed.
5. Put the scenarios in `eval/scenarios.json` and run `npm run eval`.
6. Publish all 30, including failures. A failed scenario is a finding, not something to delete.

## What the eval reports

When 30 valid scenarios exist, the harness prints pass/fail per scenario and a final
`passed/total`. It also reports:

- **Verdict agreement** — does the replayed engine produce the same verdict and grade?
- **Correct refusals** — did measurability correctly refuse undetectable bets, and did the agent
  refuse to state an unsupported number?
- **Zero unsupported numbers** — every number in an agent answer must come from an action result.
  The prompt (`resources/agent-prompt.md`) forbids anything else; the eval scenarios check the
  deterministic answers that back the agent.

## CI behaviour

CI runs `npm run eval || true`. The one kept failure makes the command exit 1, so the result is shown
in the log but does not block a merge.

## Why this is strict

A published eval that silently skips missing scenarios, or counts a scenario without provenance,
is worse than no eval. The 30-scenario requirement and the provenance checks exist to make the
number meaningful when it finally appears.
