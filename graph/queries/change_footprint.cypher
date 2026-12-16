// Q1 — change_footprint
// What did this epic actually change, and when did it really go live?
// Persisted query params: $epicKey (e.g. "ENG-142")
// Validate in TWG Labs Query Builder and register against the Afterward Forge app;
// store the returned queryKey in Afterward settings (or AFTERWARD_Q1_KEY).
//
// Scopes required (every object in the traversal, including intermediate hops):
//   read:graph:issue:jira, read:graph:commit:external, read:graph:deployment:external,
//   read:graph:feature-flag:external, read:graph:version:jira, read:graph:component:compass

MATCH (epic:JiraWorkItem {key: $epicKey})
OPTIONAL MATCH (epic)-[:jira_work_item_has_child_jira_work_item]->(child:JiraWorkItem)
WITH epic, collect(DISTINCT child) AS children
WITH [epic] + children AS workItems

// work items -> commits
OPTIONAL MATCH (w:JiraWorkItem)-[:jira_work_item_links_external_commit]->(commit:ExternalCommit)
WHERE w IN workItems
WITH workItems, collect(DISTINCT commit) AS commits

// commits <- deployments (production is selected in Afterward code; no time filtering in the graph)
OPTIONAL MATCH (deployment:ExternalDeployment)-[:external_deployment_has_external_commit]->(commit:ExternalCommit)
WHERE commit IN commits
WITH workItems, commits, collect(DISTINCT deployment) AS deployments

// work items / fixVersions -> feature flags
OPTIONAL MATCH (w:JiraWorkItem)-[:jira_work_item_links_external_feature_flag]->(flag:ExternalFeatureFlag)
WHERE w IN workItems
WITH workItems, commits, deployments, collect(DISTINCT flag) AS itemFlags

OPTIONAL MATCH (v:JiraVersion)-[:jira_version_links_jira_work_item]->(w:JiraWorkItem)
WHERE w IN workItems
OPTIONAL MATCH (v)-[:jira_version_links_external_feature_flag]->(versionFlag:ExternalFeatureFlag)
WITH workItems, commits, deployments, itemFlags, collect(DISTINCT v) AS versions, collect(DISTINCT versionFlag) AS versionFlags

// work items -> Compass components
OPTIONAL MATCH (w:JiraWorkItem)-[:jira_work_item_impacts_compass_component]->(component:CompassComponent)
WHERE w IN workItems
WITH workItems, commits, deployments, itemFlags, versions, versionFlags, collect(DISTINCT component) AS components

RETURN workItems,
       commits,
       deployments,
       itemFlags + versionFlags AS flags,
       versions,
       components
