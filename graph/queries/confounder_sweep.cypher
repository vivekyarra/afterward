// Q2: confounder_sweep
// What else touched the same area? Timing and overlap are scored in engine/confounders.ts.
// Parameter: $epicAri, for example ari:cloud:jira:<cloudId>:issue/<issueId>. The graph cannot look up
// an epic by its key. Columns that start with "child" are merged into their parent column in parse.ts.
// Registered query text is immutable: a change here needs a new registration and a new key in settings.
// Deployments are read from the work item. Going through commits empties the whole result.
//
// Scopes: issue:jira, component:compass, commit, deployment, feature-flag, version:jira

MATCH (epic:JiraWorkItem {ari: $epicAri})
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(k:CompassComponent)
WITH epic, collect(DISTINCT k) AS components
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(:CompassComponent)<-[:jira_work_item_impacts_compass_component]-(o:JiraWorkItem)
WITH epic, components, collect(DISTINCT o) AS others
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(:CompassComponent)<-[:jira_work_item_impacts_compass_component]-(:JiraWorkItem)-[:jira_work_item_links_external_deployment]->(d:ExternalDeployment)
WITH epic, components, others, collect(DISTINCT d) AS deployments
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(:CompassComponent)<-[:jira_work_item_impacts_compass_component]-(:JiraWorkItem)-[:jira_work_item_links_external_feature_flag]->(f:ExternalFeatureFlag)
WITH epic, components, others, deployments, collect(DISTINCT f) AS flags
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(:CompassComponent)<-[:jira_work_item_impacts_compass_component]-(:JiraWorkItem)<-[:jira_version_links_jira_work_item]-(v:JiraVersion)
WITH epic, components, others, deployments, flags, collect(DISTINCT v) AS versions
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(:CompassComponent)<-[:jira_work_item_impacts_compass_component]-(:JiraWorkItem)<-[:jsm_incident_links_jira_work_item]-(i:JiraWorkItem)
WITH epic, components, others, deployments, flags, versions, collect(DISTINCT i) AS incidents
RETURN epic, components, others, deployments, flags, versions, incidents
