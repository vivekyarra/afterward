// Q1: change_footprint
// What did this epic change, and when did it really go live?
// Parameter: $epicAri, for example ari:cloud:jira:<cloudId>:issue/<issueId>. The graph cannot look up
// an epic by its key. Columns that start with "child" are merged into their parent column in parse.ts.
// Registered query text is immutable: a change here needs a new registration and a new key in settings.
//
// Scopes: issue:jira, commit, deployment, feature-flag, version:jira, component:compass

MATCH (epic:JiraWorkItem {ari: $epicAri})
OPTIONAL MATCH (epic)-[:jira_work_item_has_child_jira_work_item]->(child:JiraWorkItem)
WITH epic, collect(DISTINCT child) AS children
OPTIONAL MATCH (epic)-[:jira_work_item_links_external_commit]->(c1:ExternalCommit)
WITH epic, children, collect(DISTINCT c1) AS commits
OPTIONAL MATCH (epic)-[:jira_work_item_has_child_jira_work_item]->(:JiraWorkItem)-[:jira_work_item_links_external_commit]->(c2:ExternalCommit)
WITH epic, children, commits, collect(DISTINCT c2) AS childCommits
OPTIONAL MATCH (epic)-[:jira_work_item_links_external_commit]->(:ExternalCommit)<-[:external_deployment_has_external_commit]-(d1:ExternalDeployment)
WITH epic, children, commits, childCommits, collect(DISTINCT d1) AS deployments
OPTIONAL MATCH (epic)-[:jira_work_item_has_child_jira_work_item]->(:JiraWorkItem)-[:jira_work_item_links_external_commit]->(:ExternalCommit)<-[:external_deployment_has_external_commit]-(d2:ExternalDeployment)
WITH epic, children, commits, childCommits, deployments, collect(DISTINCT d2) AS childDeployments
OPTIONAL MATCH (epic)-[:jira_work_item_links_external_feature_flag]->(f1:ExternalFeatureFlag)
WITH epic, children, commits, childCommits, deployments, childDeployments, collect(DISTINCT f1) AS flags
OPTIONAL MATCH (epic)<-[:jira_version_links_jira_work_item]-(v1:JiraVersion)
WITH epic, children, commits, childCommits, deployments, childDeployments, flags, collect(DISTINCT v1) AS versions
OPTIONAL MATCH (epic)<-[:jira_version_links_jira_work_item]-(:JiraVersion)-[:jira_version_links_external_feature_flag]->(f2:ExternalFeatureFlag)
WITH epic, children, commits, childCommits, deployments, childDeployments, flags, versions, collect(DISTINCT f2) AS versionFlags
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(k1:CompassComponent)
WITH epic, children, commits, childCommits, deployments, childDeployments, flags, versions, versionFlags, collect(DISTINCT k1) AS components
RETURN epic, children, commits, childCommits, deployments, childDeployments, flags, versions, versionFlags, components
