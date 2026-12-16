# Connector C2 — PostHog feature flags

Mirrors real PostHog feature flags into Teamwork Graph as `atlassian:feature-flag` objects, so a flag
and the Jira work it belongs to can be found together.

- Module key: `afterward-posthog-flags` (`manifest.yml`)
- Object type: `atlassian:feature-flag`
- Direction: **read-only toward PostHog** (Afterward reads flags and activity; it never changes a
  flag, rollout, or PostHog project)

## Connection form

| Field | Required | Notes |
|---|---|---|
| PostHog host | Yes | `https://us.posthog.com` or `https://eu.posthog.com` in this build |
| Project id | Yes | The numeric project id |
| Personal API key | Yes | Read access to feature flags and query read access for the project. Stored as an encrypted Forge secret, never returned to the browser |

`validateConnection` performs a real read against PostHog before the connection is saved.

## What is written

One `atlassian:feature-flag` per real flag, external id `posthog:<projectId>:<flagKey>`:

| Field | Value |
|---|---|
| `displayName` | Flag name, else key |
| `description` | Flag description, recent change history (last 20 activity entries), and linked Jira work items |
| `url` | PostHog project feature-flag URL |
| `createdAt` / `lastUpdatedAt` | From the flag, else sync time |
| `atlassian:feature-flag.key` | Flag key |
| `atlassian:feature-flag.summary.status` | `enabled`, default value, rollout percentage when present |
| `atlassian:feature-flag.details[]` | Environment `production`, current status, last updated |
| Associations | `jira_work_item` for issue keys found in the description/tags, `tag` for flag tags |

Flags are linked to Jira work items by finding issue keys (e.g. `ENG-142`) in the flag description
or tags. The link is recorded locally and used by flag-cohort measurement.

## Permissions

`replicatesPermissions: false`. Feature flags in PostHog have no Jira-project ACL, so mirrored
objects are scoped to the **Atlassian workspace**. This is stated in the connector form and in
`docs/DATA-HANDLING.md`. If your organisation needs project-level flag permissions, do not connect
C2.

## Sync

- `syncFidelity: mirror`
- `supportsIncrementalSync: true`
- Flags are pushed in batches of 100 to stay within payload limits.
- Flags deleted in PostHog since the previous sync are explicitly deleted from the graph by external
  id. Objects are not left orphaned.
- Each sync writes an audit entry (`sync_posthog_flags`) with flag count, linked issues and removed
  count.

## Deletion

- `preUninstall` stops the sync and best-effort removes mirrored objects.
- Removing a flag in PostHog removes its mirrored object on the next sync.
- The connector stores only the flag metadata and issue-key links; it does not store PostHog event
  data.

## Failure behaviour

- PostHog not configured → sync skipped with a reason.
- No active connection id → skipped with a reason.
- A flag's activity call fails → the flag is still mirrored, with no activity text.
- A rejected batch throws; the sync stops and records the error rather than reporting success.

## Verify on a real site

The flag-activity endpoint, object schema and workspace ACL behaviour must be checked with a real
PostHog project and a real Teamwork Graph connection. See `docs/VERIFICATIONS.md`.
