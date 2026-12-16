import api, { route } from '@forge/api';
import teamworkgraph from '@forge/teamwork-graph';
import type {
  ConnectorObject,
  GraphGateway,
  GraphQLResponse,
  JiraGateway,
  JiraIssue,
  JiraProject,
  JiraVersionInfo,
} from './ports';

/**
 * Forge-backed gateways. Everything here is a thin adapter over the Forge APIs:
 *  - Jira: `api.asUser()` for user-facing resolvers (permission-aware) or `api.asApp()` for background jobs.
 *  - Teamwork Graph reads: `requestTeamworkGraph` with the persisted query key (Q1–Q3).
 *  - Teamwork Graph writes: `@forge/teamwork-graph` setObjects/deleteObjectsByExternalId (connector C1/C2).
 *  - Egress: `api.fetch` for PostHog and issues.apache.org (declared in manifest permissions.external).
 */

export interface ForgeJiraOptions {
  /** `user` uses the invoking user's permissions (required for UI resolvers). `app` is used by background jobs. */
  as: 'user' | 'app';
  /** Optional explicit user id for the Graph/User-context API in background jobs. */
  userId?: string;
}

type ApiResponseLike = {
  ok: boolean;
  status: number;
  statusText?: string;
  text(): Promise<string>;
  json(): Promise<unknown>;
  headers?: { get(name: string): string | null };
};

async function readError(res: ApiResponseLike, what: string): Promise<string> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    text = '';
  }
  return `${what} failed with HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`;
}

const ISSUE_FIELDS = [
  'summary',
  'description',
  'labels',
  'components',
  'fixVersions',
  'project',
  'status',
  'issuetype',
  'created',
  'updated',
  'resolutiondate',
  'parent',
];

function toJiraIssue(raw: Record<string, unknown>): JiraIssue {
  return raw as unknown as JiraIssue;
}

export function createForgeJiraGateway(opts: ForgeJiraOptions): JiraGateway {
  const client = () => (opts.as === 'user' ? api.asUser() : api.asApp());

  return {
    async searchIssues(jql, searchOpts = {}) {
      const fields = searchOpts.fields ?? ['summary', 'components', 'labels', 'status', 'issuetype', 'created', 'updated'];
      const max = searchOpts.maxResults ?? 50;
      const body: Record<string, unknown> = { jql, fields, maxResults: Math.min(100, max) };
      if (searchOpts.expandChangelog) body.expand = 'changelog';
      const issues: JiraIssue[] = [];
      let nextPageToken: string | undefined;
      let startAt = 0;
      let useLegacy = false;
      // Jira Cloud removed /rest/api/3/search for Forge apps (CHANGE-2046); /search/jql uses token pagination.
      for (let page = 0; page < 60 && issues.length < max; page++) {
        let res: ApiResponseLike;
        if (!useLegacy) {
          const payload: Record<string, unknown> = { ...body, maxResults: Math.min(100, max - issues.length) };
          if (nextPageToken) payload.nextPageToken = nextPageToken;
          res = (await client().requestJira(route`/rest/api/3/search/jql`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
          })) as unknown as ApiResponseLike;
          if (res.status === 404 || res.status === 410) {
            useLegacy = true;
          } else if (!res.ok) {
            throw new Error(await readError(res, 'Jira issue search'));
          }
        } else {
          res = { ok: false, status: 0, text: async () => '', json: async () => ({}) };
        }
        if (useLegacy) {
          // Older Jira Cloud sites still expose the offset-paginated endpoint; try it once and keep using it.
          const legacyPayload = { ...body, maxResults: Math.min(100, max - issues.length), startAt };
          res = (await client().requestJira(route`/rest/api/3/search`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(legacyPayload),
          })) as unknown as ApiResponseLike;
          if (!res.ok) throw new Error(await readError(res, 'Jira issue search'));
          const data = (await res.json()) as { issues?: Record<string, unknown>[]; total?: number };
          const batch = data.issues ?? [];
          for (const raw of batch) issues.push(toJiraIssue(raw));
          startAt += batch.length;
          if (batch.length === 0 || issues.length >= (data.total ?? 0)) break;
          continue;
        }
        const data = (await res.json()) as { issues?: Record<string, unknown>[]; nextPageToken?: string; isLast?: boolean };
        const batch = data.issues ?? [];
        for (const raw of batch) issues.push(toJiraIssue(raw));
        if (data.isLast || !data.nextPageToken || batch.length === 0) break;
        nextPageToken = data.nextPageToken;
      }
      return issues;
    },

    async getIssue(key) {
      const res = (await client().requestJira(
        route`/rest/api/3/issue/${encodeURIComponent(key)}?fields=${ISSUE_FIELDS.join(',')}`,
        { headers: { Accept: 'application/json' } },
      )) as unknown as ApiResponseLike;
      if (res.status === 404 || res.status === 403) return undefined;
      if (!res.ok) throw new Error(await readError(res, `Jira issue ${key}`));
      return toJiraIssue((await res.json()) as Record<string, unknown>);
    },

    async getProject(projectKey) {
      const res = (await client().requestJira(route`/rest/api/3/project/${encodeURIComponent(projectKey)}`, {
        headers: { Accept: 'application/json' },
      })) as unknown as ApiResponseLike;
      if (res.status === 404 || res.status === 403) return undefined;
      if (!res.ok) throw new Error(await readError(res, `Jira project ${projectKey}`));
      const raw = (await res.json()) as { key?: string; name?: string; components?: { name?: string }[] };
      const project: JiraProject = {
        key: raw.key ?? projectKey,
        name: raw.name ?? projectKey,
        components: (raw.components ?? []).map((c) => c.name ?? '').filter(Boolean),
      };
      return project;
    },

    async listProjects() {
      const out: { key: string; name: string }[] = [];
      try {
        let startAt = 0;
        for (let page = 0; page < 20; page++) {
          const res = (await client().requestJira(route`/rest/api/3/project/search?startAt=${startAt}&maxResults=50`, {
            headers: { Accept: 'application/json' },
          })) as unknown as ApiResponseLike;
          if (!res.ok) throw new Error(await readError(res, 'Jira project search'));
          const data = (await res.json()) as { values?: { key?: string; name?: string }[]; isLast?: boolean };
          const values = data.values ?? [];
          for (const v of values) if (v.key) out.push({ key: v.key, name: v.name ?? v.key });
          if (data.isLast || values.length === 0) return out;
          startAt += values.length;
        }
      } catch {
        // Fall back to the non-paginated project list.
      }
      if (out.length) return out;
      const res = (await client().requestJira(route`/rest/api/3/project`, { headers: { Accept: 'application/json' } })) as unknown as ApiResponseLike;
      if (!res.ok) throw new Error(await readError(res, 'Jira project list'));
      const raw = (await res.json()) as { key?: string; name?: string }[];
      return (Array.isArray(raw) ? raw : []).filter((p) => p.key).map((p) => ({ key: p.key!, name: p.name ?? p.key! }));
    },

    async getProjectVersions(projectKey) {
      const res = (await client().requestJira(route`/rest/api/3/project/${encodeURIComponent(projectKey)}/versions`, {
        headers: { Accept: 'application/json' },
      })) as unknown as ApiResponseLike;
      if (!res.ok) throw new Error(await readError(res, `Jira versions for ${projectKey}`));
      const raw = (await res.json()) as { id?: string; name?: string; released?: boolean; releaseDate?: string }[];
      const out: JiraVersionInfo[] = [];
      for (const v of Array.isArray(raw) ? raw : []) {
        if (!v.id || !v.name) continue;
        out.push({ id: String(v.id), name: v.name, released: Boolean(v.released), releaseDate: v.releaseDate });
      }
      return out;
    },

    async addComment(issueKey, text, mentionAccountIds = []) {
      const content: Record<string, unknown>[] = [];
      for (const line of text.split('\n')) {
        content.push({
          type: 'paragraph',
          content: line.length ? [{ type: 'text', text: line }] : [],
        });
      }
      if (mentionAccountIds.length) {
        const nodes: Record<string, unknown>[] = [{ type: 'text', text: 'Cc: ' }];
        mentionAccountIds.slice(0, 10).forEach((id, i) => {
          if (i > 0) nodes.push({ type: 'text', text: ', ' });
          nodes.push({ type: 'mention', attrs: { id } });
        });
        content.push({ type: 'paragraph', content: nodes });
      }
      const res = (await client().requestJira(route`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ body: { type: 'doc', version: 1, content } }),
      })) as unknown as ApiResponseLike;
      if (!res.ok) throw new Error(await readError(res, `Jira comment on ${issueKey}`));
    },

    async setIssueProperty(issueKey, propertyKey, value) {
      const res = (await client().requestJira(
        route`/rest/api/3/issue/${encodeURIComponent(issueKey)}/properties/${encodeURIComponent(propertyKey)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(value),
        },
      )) as unknown as ApiResponseLike;
      if (!res.ok) throw new Error(await readError(res, `Jira issue property on ${issueKey}`));
    },

    async createIssue(projectKey, summary, description) {
      const makeBody = (issueType: string) => ({
        fields: {
          project: { key: projectKey },
          summary,
          issuetype: { name: issueType },
          description: {
            type: 'doc',
            version: 1,
            content: description.split('\n').map((line) => ({
              type: 'paragraph',
              content: line.length ? [{ type: 'text', text: line }] : [],
            })),
          },
        },
      });
      const post = async (issueType: string) =>
        (await client().requestJira(route`/rest/api/3/issue`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(makeBody(issueType)),
        })) as unknown as ApiResponseLike;
      let res = await post('Task');
      if (!res.ok && (res.status === 400 || res.status === 404)) {
        // Some projects do not have a "Task" issue type; pick the first non-subtask type the user can create.
        const meta = (await client().requestJira(
          route`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes?maxResults=50`,
          { headers: { Accept: 'application/json' } },
        )) as unknown as ApiResponseLike;
        if (meta.ok) {
          const data = (await meta.json()) as { issueTypes?: { name?: string; subtask?: boolean }[] };
          const first = (data.issueTypes ?? []).find((t) => t.name && !t.subtask)?.name;
          if (first) res = await post(first);
        }
      }
      if (!res.ok) throw new Error(await readError(res, `Jira issue creation in ${projectKey}`));
      const created = (await res.json()) as { key?: string };
      if (!created.key) throw new Error('Jira did not return the new issue key.');
      return { key: created.key };
    },

    async getIssueWatchers(issueKey) {
      const res = (await client().requestJira(route`/rest/api/3/issue/${encodeURIComponent(issueKey)}/watchers`, {
        headers: { Accept: 'application/json' },
      })) as unknown as ApiResponseLike;
      if (!res.ok) return [];
      const data = (await res.json()) as { watchers?: { accountId?: string }[] };
      return (data.watchers ?? []).map((w) => w.accountId ?? '').filter(Boolean);
    },

    async currentUser() {
      if (opts.as !== 'user') return undefined;
      const res = (await client().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } })) as unknown as ApiResponseLike;
      if (!res.ok) return undefined;
      const data = (await res.json()) as { accountId?: string; displayName?: string };
      return data.accountId ? { accountId: data.accountId, displayName: data.displayName } : undefined;
    },

    async isSiteAdmin() {
      if (opts.as !== 'user') return false;
      try {
        const res = (await client().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {
          headers: { Accept: 'application/json' },
        })) as unknown as ApiResponseLike;
        if (!res.ok) return false;
        const data = (await res.json()) as { permissions?: { ADMINISTER?: { havePermission?: boolean } } };
        return Boolean(data.permissions?.ADMINISTER?.havePermission);
      } catch {
        return false;
      }
    },
  };
}

export interface ForgeGraphOptions {
  /** User id to impersonate for Teamwork Graph reads when no user context exists (background jobs). */
  userId?: string;
}

/**
 * Teamwork Graph gateway.
 * Reads use `requestTeamworkGraph` (GraphQL customQuery with queryKey + params).
 * Background invocations have no user context; we try the invoking user first, then app context.
 * If neither is permitted the read throws and the calling service uses its REST fallback and lowers
 * the verdict grade, exactly as §4.4 requires.
 */
export function createForgeGraphGateway(opts: ForgeGraphOptions = {}): GraphGateway {
  return {
    async customQuery(document, variables) {
      const request = async () => {
        const userApi = api.asUser(opts.userId) as unknown as {
          requestTeamworkGraph(query: string, variables?: unknown): Promise<ApiResponseLike>;
        };
        return userApi.requestTeamworkGraph(document, variables);
      };
      let res: ApiResponseLike;
      try {
        res = await request();
      } catch (err) {
        const appApi = api.asApp() as unknown as {
          requestTeamworkGraph?: (query: string, variables?: unknown) => Promise<ApiResponseLike>;
        };
        if (typeof appApi.requestTeamworkGraph === 'function') {
          res = await appApi.requestTeamworkGraph(document, variables);
        } else {
          throw err;
        }
      }
      if (!res.ok) throw new Error(await readError(res, 'Teamwork Graph query'));
      return (await res.json()) as GraphQLResponse;
    },

    async setObjects(request) {
      const res = await teamworkgraph.setObjects({
        objects: request.objects as Parameters<typeof teamworkgraph.setObjects>[0]['objects'],
        connectionId: request.connectionId,
      });
      const rejected = res.results?.rejected ?? [];
      if (!res.success) return { success: false, error: res.error ?? 'Teamwork Graph rejected the objects.' };
      if (rejected.length > 0) {
        return { success: false, error: `Teamwork Graph rejected ${rejected.length} object(s): ${JSON.stringify(rejected).slice(0, 400)}` };
      }
      return { success: true };
    },

    async deleteObjects(request) {
      const res = await teamworkgraph.deleteObjectsByExternalId({
        objectType: request.objectType,
        externalIds: request.externalIds,
        connectionId: request.connectionId,
      });
      return res.success ? { success: true } : { success: false, error: res.error ?? 'Teamwork Graph rejected the deletion.' };
    },
  };
}

/**
 * Adapter so PostHogClient and the Apache client (which expect the standard fetch shape) can use
 * Forge's egress-controlled `api.fetch`.
 */
export function forgeFetch(): typeof fetch {
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headerRecord: Record<string, string> = {};
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => {
        headerRecord[k] = v;
      });
    }
    const res = (await api.fetch(url, {
      method: init?.method,
      headers: headerRecord,
      body: init?.body as string | undefined,
      signal: init?.signal ?? undefined,
      redirect: init?.redirect,
    })) as unknown as ApiResponseLike & { arrayBuffer?: () => Promise<ArrayBuffer> };
    const headers = new Headers();
    const contentType = res.headers?.get?.('content-type');
    if (contentType) headers.set('content-type', contentType);
    const out = {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText ?? '',
      headers,
      url,
      json: () => res.json(),
      text: () => res.text(),
      arrayBuffer: () => (res.arrayBuffer ? res.arrayBuffer() : Promise.resolve(new ArrayBuffer(0))),
    };
    return out as unknown as Response;
  };
  return impl as unknown as typeof fetch;
}

export type { ConnectorObject };
