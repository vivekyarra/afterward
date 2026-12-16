# Graph patterns for outcome attribution

Afterward uses Teamwork Graph to answer three questions before and after it measures a bet. This
document explains the patterns, why they are shaped this way, and what happens when the graph is not
available.

## Q1 — change footprint (what did this epic actually change?)

File: [`graph/queries/change_footprint.cypher`](../graph/queries/change_footprint.cypher)

```cypher
(epic:JiraWorkItem {key: $epicKey})
  -[:jira_work_item_has_child_jira_work_item]-> (child:JiraWorkItem)
work items
  -[:jira_work_item_links_external_commit]-> (ExternalCommit)
ExternalDeployment -[:external_deployment_has_external_commit]-> (ExternalCommit)
work items / JiraVersion
  -[:jira_work_item_links_external_feature_flag | jira_version_links_external_feature_flag]-> (ExternalFeatureFlag)
work items
  -[:jira_work_item_impacts_compass_component]-> (CompassComponent)
```

Why: go-live time is the single most important input to attribution. A merged PR is not a release; a
production deployment is. The query collects the epic and its children, their commits, the
production deployments that contain those commits, any linked feature flags (at the work-item or
version level), and the components the work touched.

The query deliberately does **not** filter by time. The graph has no time predicate that is reliable
across tenants, so Afterward selects the production deployment deterministically in code and records
the precision (`deployment` vs `release_date`).

## Q2 — confounder sweep (what else touched the same area?)

File: [`graph/queries/confounder_sweep.cypher`](../graph/queries/confounder_sweep.cypher)

The pattern is a **co-component self-join**:

```cypher
(ours:JiraWorkItem)-[:jira_work_item_impacts_compass_component]->(component)
(other:JiraWorkItem)-[:jira_work_item_impacts_compass_component]->(component)
WHERE component IN components AND NOT other IN ours
```

It then follows the other work to deployments, flags, versions and linked JSM incidents.

Why: the most common reason a metric moves after a release is that something else changed the same
area at the same time. Returning candidates is the graph's job; scoring is the engine's job. See
`engine/confounders.ts`:

- `proximity` is 1.0 inside the window, 0.5 within 3 days either side, otherwise the candidate is
  dropped.
- `overlap` is based on shared components, request type, linked incident, or same team with another
  component.
- `score = proximity x overlap`. A score at or above the blocking threshold prevents a directional
  verdict unless flag-cohort mode can separate the change.

No time filtering happens in Cypher. Time scoring is deterministic in code, so it is testable and
reproducible.

## Q3 — who cares (who must hear the verdict?)

File: [`graph/queries/who_cares.cypher`](../graph/queries/who_cares.cypher)

```cypher
(work)-[:jira_work_item_contributes_to_atlassian_goal]->(AtlassianGoal)
(AtlassianUser)-[:atlassian_user_owns_atlassian_goal]->(AtlassianGoal)
(work)-[:jira_work_item_impacts_compass_component]->(CompassComponent)
(AtlassianTeam)-[:atlassian_team_owns_compass_component]->(CompassComponent)
```

Why: a verdict nobody sees changes nothing. The owners of the goal and the components are the
people who need the outcome. If the graph cannot name them, Afterward falls back to the Jira project
lead/watchers through REST rather than guessing.

## Persisted queries and registration

All three queries are versioned as `.cypher` files so they can be reviewed and re-registered. The
Query Builder returns a tenant-specific key; the app reads it from settings or the
`AFTERWARD_Q1_KEY` / `AFTERWARD_Q2_KEY` / `AFTERWARD_Q3_KEY` environment values. Keys cannot be
issued outside a real site.

## Fallback rule (§4.4)

Every graph read is wrapped:

1. Try the persisted graph query through `GraphGateway`.
2. On a missing key, permission error, or malformed response, fall back to Jira REST.
3. Record that the fallback happened.
4. Lower the verdict grade by one letter (`A→B`, `B→C`, `C→D`, `D→D`) and append the reason to the
   explanation and grade reason.
5. Never silently produce an unqualified number.

`degradeVerdict(result, reason, label)` implements this. History imports pass
`'History measurement limits'`; live graph reads use the default `'Graph fallback used'`.

## Scopes

The traversal touches every object type in the path, including intermediate hops:

| Object | Scope |
|---|---|
| Jira issue | `read:graph:issue:jira` |
| Commit | `read:graph:commit:external` |
| Deployment | `read:graph:deployment:external` |
| Feature flag | `read:graph:feature-flag:external` |
| Version | `read:graph:version:jira` |
| Component | `read:graph:component:compass` |
| Goal | `read:graph:goal:atlassian` |
| User | `read:graph:user:atlassian` |
| Team | `read:graph:team:atlassian` |

These names are best-effort and must be confirmed on the site. A wrong name is a visible failure,
not a silent downgrade.

## What this buys the product

- **Go-live precision:** deployments, not merge dates, decide when measurement starts.
- **Honest attribution:** the confounder sweep can block a verdict instead of claiming a clean win.
- **Distribution:** the people who own the goal and components are named, so the verdict reaches
  them.
- **Graceful degradation:** a missing graph permission costs a grade letter and a stated reason, not
  the whole feature.
