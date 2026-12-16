/**
 * GraphQL wrappers for the three persisted Cypher queries registered in TWG Labs Query Builder.
 * The exact node fields available in TWG Preview may evolve; these selections follow the documented
 * object fields and can be adjusted in one place. The parser below is tolerant of missing optional fields.
 *
 * Variables: { queryKey, queryParams: { epicKey } }
 */

const NODE_FIELDS = `
  id
  __typename
  ... on JiraWorkItem { key summary issueType status created updated url }
  ... on ExternalCommit { displayName message committedDate authoredDate url }
  ... on ExternalDeployment { displayName environment deployedAt createdAt updatedAt url }
  ... on ExternalFeatureFlag { displayName key status updatedAt createdAt url }
  ... on JiraVersion { name released releasedDate startDate url }
  ... on CompassComponent { name displayName description url }
  ... on AtlassianGoal { name displayName description url }
  ... on AtlassianUser { accountId displayName email }
  ... on AtlassianTeam { displayName name }
`;

function documentFor(fieldNames: string[]): string {
  const colKeys = JSON.stringify(fieldNames);
  return `
query AfterwardPersisted($queryKey: String!, $queryParams: CypherRequestParams) {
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
