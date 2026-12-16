/**
 * GraphQL wrappers for the three persisted Cypher queries registered in TWG Labs Query Builder.
 * The exact node fields available in TWG Preview may evolve; these selections follow the documented
 * object fields and can be adjusted in one place. The parser below is tolerant of missing optional fields.
 *
 * Variables: { queryKey, queryParams: { epicAri } }
 */

// Checked against the live schema on 2026-12-16. Aliases avoid GraphQL field conflicts between types
// whose fields share a name but not a nullability; parse.ts turns them back into plain names.
const NODE_FIELDS = `
  __typename
  ... on JiraWorkItem { id key summary workItemCreatedAt: createdAt workItemResolvedAt: resolvedAt webUrl }
  ... on ExternalCommit { id displayName message commitCreatedAt: createdAt url }
  ... on ExternalDeployment { id displayName environment { displayName type } state deploymentCreatedAt: createdAt url }
  ... on ExternalFeatureFlag { id displayName flagKey: key }
  ... on JiraVersion { id versionName: name releasedAt }
  ... on CompassComponent { id componentName: name url }
  ... on AtlassianGoal { id goalName: name url }
  ... on AtlassianUser { id accountId userName: name }
  ... on AtlassianTeam { id teamName: displayName }
`;

function documentFor(fieldNames: string[]): string {
  const colKeys = JSON.stringify(fieldNames);
  return `
query afterward_persistedQuery($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 10) {
    edges {
      node {
        columns {
          key
          value {
            __typename
            ... on CypherQueryResultListNode {
              nodes {
                id
                data { ${NODE_FIELDS} }
              }
            }
            ... on CypherQueryResultNode {
              id
              data { ${NODE_FIELDS} }
            }
          }
        }
      }
    }
  }
}
`.replace('first: 10', 'first: 10') + `\n# expected columns: ${colKeys}`;
}

export const CHANGE_FOOTPRINT_DOC = documentFor(['workItems', 'commits', 'deployments', 'flags', 'versions', 'components']);
export const CONFOUNDER_SWEEP_DOC = documentFor(['others', 'components', 'deployments', 'flags', 'versions', 'incidents']);
export const WHO_CARES_DOC = documentFor(['goals', 'goalOwners', 'components', 'teams']);
