// Q2 — confounder_sweep
// What else touched the same area around the window?
// Persisted query params: $epicKey
// Time proximity and overlap scoring happen deterministically in Afterward code (engine/confounders.ts),
// because the graph has no time filtering. This query returns candidates from the same components.
//
// Scopes required:
//   read:graph:issue:jira, read:graph:component:compass, read:graph:commit:external,
//   read:graph:deployment:external, read:graph:version:jira, read:graph:feature-flag:external

MATCH (epic:JiraWorkItem {key: $epicKey})
OPTIONAL MATCH (epic)-[:jira_work_item_has_child_jira_work_item]->(child:JiraWorkItem)
WITH epic, collect(DISTINCT child) AS children
WITH [epic] + children AS ours

// components our change touched
MATCH (mine:JiraWorkItem)-[:jira_work_item_impacts_compass_component]->(component:CompassComponent)
WHERE mine IN ours
WITH ours, collect(DISTINCT component) AS components

// other work items impacting the same components
OPTIONAL MATCH (other:JiraWorkItem)-[:jira_work_item_impacts_compass_component]->(component:CompassComponent)
WHERE component IN components AND NOT other IN ours
WITH ours, components, collect(DISTINCT other) AS others

// other work items -> commits -> production deployments
OPTIONAL MATCH (other:JiraWorkItem)-[:jira_work_item_links_external_commit]->(commit:ExternalCommit)
WHERE other IN others
OPTIONAL MATCH (deployment:ExternalDeployment)-[:external_deployment_has_external_commit]->(commit)
WITH ours, components, others, collect(DISTINCT deployment) AS deployments

// other work items / their versions -> feature flags
OPTIONAL MATCH (other:JiraWorkItem)-[:jira_work_item_links_external_feature_flag]->(flag:ExternalFeatureFlag)
WHERE other IN others
WITH ours, components, others, deployments, collect(DISTINCT flag) AS itemFlags

OPTIONAL MATCH (version:JiraVersion)-[:jira_version_links_jira_work_item]->(other:JiraWorkItem)
WHERE other IN others
OPTIONAL MATCH (version)-[:jira_version_links_external_feature_flag]->(versionFlag:ExternalFeatureFlag)
WITH ours, components, others, deployments, itemFlags, collect(DISTINCT version) AS versions, collect(DISTINCT versionFlag) AS versionFlags

// incidents linked to other work items (JSM incidents are Jira work items linked through this relationship)
OPTIONAL MATCH (incident:JiraWorkItem)-[:jsm_incident_links_jira_work_item]->(other:JiraWorkItem)
WHERE other IN others
WITH components, others, deployments, itemFlags, versions, versionFlags, collect(DISTINCT incident) AS incidents

RETURN others,
       components,
       deployments,
       itemFlags + versionFlags AS flags,
       versions,
       incidents
