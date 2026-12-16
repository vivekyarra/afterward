import type { GuardrailInput, SeriesPoint } from '../../engine';
import type { JiraIssueLite } from './metrics/series';
import type { Store } from './storage/types';

/** Extra fields we read from Jira issues beyond JiraIssueLite. */
export interface JiraIssue extends JiraIssueLite {
  /** REST self link. Through Forge it contains the cloud id. */
  self?: string;
  fields: JiraIssueLite['fields'] & {
    summary?: string;
    description?: unknown;
    parent?: { key: string };
    fixVersions?: { id?: string; name: string; released?: boolean; releaseDate?: string }[];
    project?: { key: string; name?: string };
  };
}

export interface JiraProject {
  key: string;
  name: string;
  components: string[];
}

export interface JiraVersionInfo {
  id: string;
  name: string;
  released: boolean;
  releaseDate?: string;
}

/** Permission-aware Jira access. The Forge implementation uses api.asUser() or api.asApp(). */
export interface JiraGateway {
  searchIssues(jql: string, opts?: { fields?: string[]; expandChangelog?: boolean; maxResults?: number }): Promise<JiraIssue[]>;
  getIssue(key: string): Promise<JiraIssue | undefined>;
  getProject(projectKey: string): Promise<JiraProject | undefined>;
  listProjects(): Promise<{ key: string; name: string }[]>;
  getProjectVersions(projectKey: string): Promise<JiraVersionInfo[]>;
  addComment(issueKey: string, text: string, mentionAccountIds?: string[]): Promise<void>;
  setIssueProperty(issueKey: string, propertyKey: string, value: unknown): Promise<void>;
  createIssue(projectKey: string, summary: string, description: string): Promise<{ key: string }>;
  getIssueWatchers(issueKey: string): Promise<string[]>;
  currentUser(): Promise<{ accountId: string; displayName?: string } | undefined>;
  /** Optional: true when the invoking user has the Jira "Administer Jira" global permission (site admin). */
  isSiteAdmin?(): Promise<boolean>;
}

export interface GraphQLResponse {
  data?: unknown;
  errors?: { message?: string }[];
}

export type ConnectorObject = Record<string, unknown>;

export interface GraphGateway {
  customQuery(
    document: string,
    variables: { queryKey: string; queryParams: Record<string, unknown> },
  ): Promise<GraphQLResponse>;
  setObjects(request: { objects: ConnectorObject[]; connectionId: string }): Promise<{ success: boolean; error?: string }>;
  deleteObjects(request: { objectType: string; externalIds: string[]; connectionId: string }): Promise<{ success: boolean; error?: string }>;
}

export type QueueName = 'afterward-backfill' | 'afterward-measure' | 'afterward-posthog-sync';

export interface AppSettings {
  /** PostHog base URL, e.g. https://us.posthog.com or https://eu.posthog.com. */
  posthogHost: string;
  posthogProjectId: string;
  /** True when host + project id + a stored API key are all present. */
  posthogConfigured: boolean;
  /** Query keys returned by TWG Labs Query Builder for the persisted Cypher queries. */
  queryKeys: { q1: string; q2: string; q3: string };
  /** Connection ids created by admins for the two graph:connector modules. */
  connectionIds: { outcomeReports: string; posthogFlags: string };
  autoAcceptBuiltin: boolean;
  /** JSM custom field holding CSAT (optional). */
  csatFieldId: string;
  /** JSM custom field holding time to resolution (optional, e.g. customfield_10001). */
  ttrFieldId: string;
  /** Project key used by the "Attach real open-source history" action (public Apache Jira project). */
  apacheProjectKey: string;
  /** Optional link to a public Ledger page fed by the app. */
  publicLedgerUrl: string;
  /** §6.6 guardrail margin for releases nobody bet on. Default 0.25 (25%). Admin setting. */
  historyMargin: number;
}

export interface Ctx {
  store: Store;
  jira: JiraGateway;
  graph: GraphGateway;
  settings: AppSettings;
  /** PostHog client, present only when the admin configured the connector/key. */
  posthog: import('./posthog').PostHogClient | null;
  /** Clock. Real time in production; injected only by tests. */
  now: () => Date;
  actor: string;
  enqueue: (queue: QueueName, body: Record<string, unknown>) => Promise<void>;
}

export type { GuardrailInput, SeriesPoint };
