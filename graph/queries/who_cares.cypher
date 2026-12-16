// Q3 — who_cares
// Who must hear the verdict?
// Persisted query params: $epicKey
//
// Scopes required:
//   read:graph:issue:jira, read:graph:goal:atlassian, read:graph:component:compass, read:graph:team:atlassian

MATCH (epic:JiraWorkItem {key: $epicKey})
OPTIONAL MATCH (epic)-[:jira_work_item_has_child_jira_work_item]->(child:JiraWorkItem)
WITH epic, collect(DISTINCT child) AS children
WITH [epic] + children AS workItems

// goal the epic contributes to (and its owner, when present)
OPTIONAL MATCH (w:JiraWorkItem)-[:jira_work_item_contributes_to_atlassian_goal]->(goal:AtlassianGoal)
WHERE w IN workItems
OPTIONAL MATCH (owner:AtlassianUser)-[:atlassian_user_owns_atlassian_goal]->(goal)
WITH workItems, collect(DISTINCT goal) AS goals, collect(DISTINCT owner) AS goalOwners

// components and the team that owns each component
OPTIONAL MATCH (w:JiraWorkItem)-[:jira_work_item_impacts_compass_component]->(component:CompassComponent)
WHERE w IN workItems
OPTIONAL MATCH (team:AtlassianTeam)-[:atlassian_team_owns_compass_component]->(component)
WITH goals, goalOwners, collect(DISTINCT component) AS components, collect(DISTINCT team) AS teams

RETURN goals,
       goalOwners,
       components,
       teams
