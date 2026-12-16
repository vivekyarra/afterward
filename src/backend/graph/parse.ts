/**
 * Tolerant parser for Teamwork Graph `customQuery` responses returned by TWG Labs persisted Cypher queries.
 * The GraphQL selection lives in documents.ts; here we flatten the `columns { key value }` envelope
 * into plain nodes so the rest of the app never depends on GraphQL shapes.
 */

export interface GraphNode {
  id: string;
  /** GraphQL __typename when present, e.g. JiraWorkItem, ExternalDeployment. */
  type: string;
  label: string;
  sublabel?: string;
  at?: string;
  url?: string;
  props: Record<string, unknown>;
}

export interface ParsedCustomQuery {
  columns: Record<string, GraphNode[]>;
  errors: string[];
}

const DATE_KEYS = [
  'deploymentCreatedAt',
  'deployedAt',
  'deployed_at',
  'commitCreatedAt',
  'releasedAt',
  'committedDate',
  'authoredDate',
  'releasedDate',
  'releaseDate',
  'updatedAt',
  'lastUpdatedAt',
  'updated',
  'workItemResolvedAt',
  'workItemCreatedAt',
  'createdAt',
  'created',
  'timestamp',
  'at',
  'startDate',
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

export function nodeDate(props: Record<string, unknown>): string | undefined {
  for (const key of DATE_KEYS) {
    const raw = props[key];
    if (typeof raw === 'string' && raw.length > 0) {
      // Jira dates without a time (release dates) are treated as UTC midnight.
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T00:00:00.000Z`;
      const ms = Date.parse(raw);
      if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      // Epoch seconds vs milliseconds.
      const ms = raw < 1e12 ? raw * 1000 : raw;
      return new Date(ms).toISOString();
    }
  }
  return undefined;
}

/** Aliases used in documents.ts -> the plain field name the app reads. */
const FIELD_ALIASES: Record<string, string> = {
  flagKey: 'key',
  versionName: 'name',
  componentName: 'name',
  goalName: 'name',
  userName: 'displayName',
  teamName: 'displayName',
};

/** The queries return the epic and its children separately; the app reads them together. */
const COLUMN_ALIASES: Record<string, string> = {
  epic: 'workItems',
  children: 'workItems',
  childCommits: 'commits',
  childDeployments: 'deployments',
  versionFlags: 'flags',
};

function toNode(raw: unknown): GraphNode | null {
  if (!isRecord(raw)) return null;
  // Custom query nodes may wrap data in a `data` object (GraphQL fragments) or be flat.
  const data = isRecord(raw.data) ? raw.data : raw;
  const props: Record<string, unknown> = { ...data };
  for (const [alias, name] of Object.entries(FIELD_ALIASES)) if (props[alias] !== undefined) props[name] ??= props[alias];
  const type = str(data.__typename) ?? str(raw.__typename) ?? str(data.type) ?? 'Unknown';
  const key = str(props.key) ?? str(props.name) ?? str(props.displayName) ?? str(data.id) ?? str(raw.id) ?? '';
  const id = String(raw.id ?? data.id ?? key);
  let label = key || id;
  if (type === 'JiraWorkItem' && str(data.key)) {
    label = str(data.summary) ? `${data.key} · ${data.summary}` : String(data.key);
  } else if (type === 'JiraWorkItem' && str(raw.id)) {
    label = key || String(raw.id);
  }
  const sublabel =
    str(data.displayName) && str(data.name) && data.displayName !== data.name
      ? String(data.displayName)
      : str(data.message) ?? str(data.email) ?? str(data.description);
  return {
    id,
    type,
    label,
    sublabel,
    at: nodeDate(props),
    url: str(data.url) ?? str(data.webUrl) ?? str(data.self),
    props,
  };
}

function collectFromValue(value: unknown, out: GraphNode[]): void {
  if (Array.isArray(value)) {
    for (const v of value) collectFromValue(v, out);
    return;
  }
  if (!isRecord(value)) return;
  if (Array.isArray(value.nodes)) {
    for (const n of value.nodes) collectFromValue(n, out);
    return;
  }
  // Single node or list of nodes directly.
  const node = toNode(value);
  if (node) out.push(node);
}

/**
 * Aggregate persisted-query edges into columns. Every edge is expected to carry `columns { key value }`;
 * multiple edges (pagination) are merged and de-duplicated.
 */
export function parseCustomQuery(response: unknown): ParsedCustomQuery {
  const out: Record<string, GraphNode[]> = {};
  const seen: Record<string, Set<string>> = {};
  const errors: string[] = [];
  if (!isRecord(response)) return { columns: out, errors: ['Empty response'] };
  if (Array.isArray(response.errors)) {
    for (const e of response.errors) {
      if (isRecord(e) && typeof e.message === 'string') errors.push(e.message);
    }
  }
  const data = isRecord(response.data) ? response.data : isRecord(response) ? response : {};
  const custom = isRecord(data.customQuery) ? data.customQuery : null;
  const edges = custom && Array.isArray(custom.edges) ? custom.edges : [];
  for (const edge of edges) {
    if (!isRecord(edge)) continue;
    const node = isRecord(edge.node) ? edge.node : edge;
    const columns = Array.isArray(node.columns) ? node.columns : [];
    for (const col of columns) {
      if (!isRecord(col)) continue;
      const rawKey = String(col.key ?? '');
      if (!rawKey) continue;
      const key = COLUMN_ALIASES[rawKey] ?? rawKey;
      if (!out[key]) {
        out[key] = [];
        seen[key] = new Set();
      }
      const nodes: GraphNode[] = [];
      collectFromValue(col.value, nodes);
      for (const n of nodes) {
        const uniq = n.id || n.label;
        if (seen[key]!.has(uniq)) continue;
        seen[key]!.add(uniq);
        out[key]!.push(n);
      }
    }
  }
  return { columns: out, errors };
}

const ENV_KEYS = ['environment', 'env', 'environmentType', 'environmentName', 'stage', 'type'];

/** A deployment that failed, was cancelled or is still running never put the change live. */
export function deploymentSucceeded(node: GraphNode): boolean {
  const state = node.props.state;
  return typeof state !== 'string' || /success/i.test(state);
}

/** Production deployment detection. Unknown or non-production environments are not treated as production. */
export function isProductionDeployment(node: GraphNode): boolean {
  const candidates: string[] = [];
  for (const key of ENV_KEYS) {
    const v = node.props[key];
    if (typeof v === 'string') candidates.push(v);
    if (isRecord(v)) for (const part of [v.name, v.displayName, v.type]) if (typeof part === 'string') candidates.push(part);
  }
  if (typeof node.sublabel === 'string') candidates.push(node.sublabel);
  const joined = candidates.join(' ');
  if (!joined) return false;
  const lower = joined.toLowerCase();
  if (/(pre-?prod|non-?prod|staging|stage|test|qa|dev|sandbox|preview)/.test(lower)) return false;
  return /\bprod(uction)?\b/.test(lower);
}

export function issueKeyOf(node: GraphNode): string | undefined {
  return str(node.props.key) ?? (node.type === 'JiraWorkItem' ? str(node.props.id) : undefined);
}

/** Credible ISO timestamp or null. */
export function toIso(at: string | undefined | null): string | null {
  if (!at) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return `${at}T00:00:00.000Z`;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}
