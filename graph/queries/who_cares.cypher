// Q3: who_cares
// Who must hear the verdict?
// Parameter: $epicAri, for example ari:cloud:jira:<cloudId>:issue/<issueId>. The graph cannot look up
// an epic by its key. Columns that start with "child" are merged into their parent column in parse.ts.
// Registered query text is immutable: a change here needs a new registration and a new key in settings.
//
// Scopes: issue:jira, goal:atlassian, user:atlassian, component:compass, team:atlassian

MATCH (epic:JiraWorkItem {ari: $epicAri})
OPTIONAL MATCH (epic)-[:jira_work_item_contributes_to_atlassian_goal]->(g:AtlassianGoal)
WITH epic, collect(DISTINCT g) AS goals
OPTIONAL MATCH (epic)-[:jira_work_item_contributes_to_atlassian_goal]->(:AtlassianGoal)<-[:atlassian_user_owns_atlassian_goal]-(o:AtlassianUser)
WITH epic, goals, collect(DISTINCT o) AS goalOwners
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(k:CompassComponent)
WITH epic, goals, goalOwners, collect(DISTINCT k) AS components
OPTIONAL MATCH (epic)-[:jira_work_item_impacts_compass_component]->(:CompassComponent)<-[:atlassian_team_owns_compass_component]-(t:AtlassianTeam)
WITH epic, goals, goalOwners, components, collect(DISTINCT t) AS teams
RETURN epic, goals, goalOwners, components, teams
