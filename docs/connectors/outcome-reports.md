# Connector C1 — Afterward Outcome Reports

Writes the outcome of a recorded bet into Teamwork Graph as an `atlassian:document`, so the verdict
is searchable next to the work it describes.

- Module key: `afterward-outcome-reports` (`manifest.yml`)
- Object type: `atlassian:document`
- Direction: **write only** (Afterward never reads these documents back as a metric)

## What is written

One document per closed bet, upserted by external id `afterward-outcome-<betId>`.

| Field | Value |
|---|---|
| `displayName` | `Outcome: <epic summary>: <verdict> (<grade>)` |
| `description` | `<headline>. <metric name> bet for <epic key>.` |
| `url` | The Jira epic URL when known |
| `createdAt` | Verdict creation time |
| `lastUpdatedAt` | Sync time |
| `atlassian:document.type` | `{ category: DOCUMENT, mimeType: text/plain }` |
| `atlassian:document.content` | Plain-text report body |
| `atlassian:document.labels` | `afterward`, `outcome-report`, verdict slug |
| Associations | `jira_work_item` (epic), `jira_version`, `atlassian_goal`, `compass_component` when known |

The body contains: epic key/project, the bet (metric, direction, target, window), the verdict and
headline, the effect with 90% interval and observed vs counterfactual totals, method and dates,
go-live precision, the grade and reason, confounders, cohort mode (if used), and the proposed next
step marked **requires human approval**. Every number comes from the recorded `VerdictResult`; the
document does not recompute or invent values.

## Permissions

`replicatesPermissions: true`. The document's access control list is the set of **real Jira users
who can already browse the project**: users named by the graph's `who_cares` result, the epic's
watchers, and the person whose account approved the bet when it is an Atlassian account id.

If no reader can be resolved, the document is **not written**. It never falls back to a
workspace-wide ACL, because that would make the outcome wider than the Jira project it came from.

## Sync

- `syncFidelity: upsert`
- `supportsIncrementalSync: true`
- Writes happen after a verdict is closed, not on a schedule that could race the measurement.
- `updateSequenceNumber` is a monotonic timestamp, so a later write replaces the earlier document.

## Deletion

- `preUninstall` best-effort deletes the documents Afterward created, then deletes installation
  data.
- **Ledger → Delete imported public data** (site admin only) deletes imported bets/verdicts and
  best-effort deletes their outcome documents. It never touches live bets on Jira epics.
- Deleting a single live bet does not delete its outcome document in this build; the document is a
  historical record of a verdict that was published.

## Failure behaviour

- No active connection id → skipped with a reason; the verdict is still recorded in Jira.
- Graph rejects the payload → the write result records the error; nothing is retried silently.
- The connector never blocks measurement or the verdict card.

## Verify on a real site

Object schema version, the `permissions` payload shape, and document searchability must be checked
after connecting C1 and syncing one real verdict. See `docs/VERIFICATIONS.md`.
