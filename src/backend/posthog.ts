import { addDays, type CohortArm, type SeriesPoint } from '../../engine';
import { emptyDailySeries, mapToPoints } from './metrics/series';

export interface PostHogConfig {
  /** Base URL, e.g. https://us.posthog.com */
  host: string;
  projectId: string;
  /** Personal API key with read access to the project (and feature_flag:write for the approved flag-off step). */
  apiKey: string;
}

export interface PostHogFlag {
  id: number;
  key: string;
  name: string;
  active: boolean;
  description: string;
  tags: string[];
  rolloutPercentage: number | null;
  createdAt: string;
  updatedAt: string;
  deleted: boolean;
}

export interface PostHogFlagActivity {
  at: string;
  activity: string;
  detail: Record<string, unknown>;
}

export interface PostHogCohortResult {
  exposed: CohortArm;
  control: CohortArm;
  metricKind: 'proportion';
  flagKey: string;
  event: string;
  fromDay: string;
  toDay: string;
}

export class PostHogError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'PostHogError';
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Safe single-quoted HogQL string literal. */
export function hogqlString(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function normaliseHost(host: string): string {
  return host.replace(/\/+$/, '');
}

function flagFromRaw(raw: Record<string, unknown>): PostHogFlag {
  const filters = (raw.filters ?? {}) as Record<string, unknown>;
  const groups = Array.isArray(filters.groups) ? (filters.groups as Record<string, unknown>[]) : [];
  let rollout: number | null = null;
  if (groups.length === 1 && typeof groups[0]!.rollout_percentage === 'number') {
    rollout = groups[0]!.rollout_percentage as number;
  }
  return {
    id: Number(raw.id),
    key: String(raw.key ?? ''),
    name: String(raw.name ?? raw.key ?? ''),
    active: Boolean(raw.active),
    description: String(raw.description ?? ''),
    tags: Array.isArray(raw.tags) ? (raw.tags as unknown[]).map(String) : [],
    rolloutPercentage: rollout,
    createdAt: String(raw.created_at ?? ''),
    updatedAt: String(raw.updated_at ?? raw.created_at ?? ''),
    deleted: Boolean(raw.deleted),
  };
}

/** Issue keys named in a flag's description or tags (e.g. ENG-142). */
export function issueKeysFromFlag(flag: Pick<PostHogFlag, 'description' | 'tags' | 'name'>): string[] {
  const text = [flag.description, flag.name, ...flag.tags].join(' ');
  const found = text.match(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/g) ?? [];
  return [...new Set(found)];
}

/**
 * PostHog API client: feature flags + HogQL event queries.
 * This is the only external metric source. Built-in Jira metrics never touch it.
 */
export class PostHogClient {
  private readonly host: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: PostHogConfig, fetchImpl?: typeof fetch) {
    this.host = normaliseHost(config.host);
    this.fetchImpl = fetchImpl ?? ((...args) => fetch(...args));
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.config.apiKey) throw new PostHogError('PostHog API key is not configured');
    if (!this.config.projectId) throw new PostHogError('PostHog project id is not configured');
    const url = `${this.host}${path}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      throw new PostHogError(`Could not reach PostHog at ${this.host}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new PostHogError(`PostHog ${method} ${path} failed with HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`, res.status);
    }
    return (await res.json()) as T;
  }

  private projectPath(suffix: string): string {
    return `/api/projects/${encodeURIComponent(this.config.projectId)}${suffix}`;
  }

  /** Validate host, project and key. */
  async verify(): Promise<{ ok: boolean; detail: string }> {
    try {
      const project = await this.request<{ id?: number; name?: string }>('GET', this.projectPath('/'));
      return { ok: true, detail: `Connected to PostHog project ${project.name ?? project.id ?? this.config.projectId}.` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async listFlags(): Promise<PostHogFlag[]> {
    const out: PostHogFlag[] = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const page = await this.request<{ results?: Record<string, unknown>[]; next?: string | null }>(
        'GET',
        this.projectPath(`/feature_flags/?limit=100&offset=${offset}`),
      );
      const results = page.results ?? [];
      for (const r of results) out.push(flagFromRaw(r));
      if (!page.next || results.length < 100) break;
    }
    return out.filter((f) => !f.deleted);
  }

  /**
   * Change history for a flag. PostHog exposes flag activity at
   * /feature_flags/:id/activity/; if the endpoint is unavailable we return an empty list
   * and the connector still carries the flag's created/updated timestamps.
   */
  async flagActivity(flagId: number): Promise<PostHogFlagActivity[]> {
    try {
      const res = await this.request<{ results?: Record<string, unknown>[] } | Record<string, unknown>[]>(
        'GET',
        this.projectPath(`/feature_flags/${flagId}/activity/`),
      );
      const rows = Array.isArray(res) ? res : (res.results ?? []);
      return rows.map((r) => ({
        at: String(r.created_at ?? r.at ?? r.timestamp ?? ''),
        activity: String(r.activity ?? r.type ?? 'updated'),
        detail: (r.detail && typeof r.detail === 'object' ? (r.detail as Record<string, unknown>) : {}),
      }));
    } catch (err) {
      if (err instanceof PostHogError && (err.status === 404 || err.status === 405)) return [];
      throw err;
    }
  }

  /**
   * When the flag was switched on for real visitors: the most recent change from off to on, or its
   * creation if it was created on. Null when the flag is off or the history cannot show it.
   */
  async flagActivatedAt(flagKey: string): Promise<string | null> {
    const flag = (await this.listFlags()).find((f) => f.key === flagKey);
    if (!flag?.active) return null;
    const activity = await this.flagActivity(flag.id);
    const turnedOn = activity
      .filter((a) => Array.isArray(a.detail.changes) && (a.detail.changes as Record<string, unknown>[]).some((c) => c?.field === 'active' && c.after === true))
      .map((a) => Date.parse(a.at))
      .filter((ms) => Number.isFinite(ms))
      .sort((a, b) => b - a)[0];
    if (turnedOn !== undefined) return new Date(turnedOn).toISOString();
    const turnedOff = activity.some((a) => Array.isArray(a.detail.changes) && (a.detail.changes as Record<string, unknown>[]).some((c) => c?.field === 'active'));
    const created = Date.parse(flag.createdAt);
    return activity.length && !turnedOff && Number.isFinite(created) ? new Date(created).toISOString() : null;
  }

  /** When the first visitor was placed in the flag test. Null when nobody has been yet. */
  async firstExposureAt(flagKey: string): Promise<string | null> {
    const value = `replaceAll(JSONExtractRaw(properties, ${hogqlString(`$feature/${flagKey}`)}), '"', '')`;
    const rows = await this.hogql<{ first: string | null; visitors: number | string }>(
      `SELECT min(timestamp) AS first, count(DISTINCT distinct_id) AS visitors FROM events WHERE ${value} NOT IN ('', 'null', 'false')`,
    );
    const row = rows[0];
    const ms = row?.first && Number(row.visitors) > 0 ? Date.parse(row.first) : Number.NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  /** Execute a HogQL query via /query/. */
  async hogql<T = Record<string, unknown>>(query: string): Promise<T[]> {
    const res = await this.request<{ results?: unknown[][]; columns?: string[] }>('POST', this.projectPath('/query/'), {
      query: { kind: 'HogQLQuery', query },
      refresh: 'blocking',
    });
    const columns = res.columns ?? [];
    const rows = res.results ?? [];
    return rows.map((row) => {
      const obj: Record<string, unknown> = {};
      row.forEach((v, i) => {
        obj[columns[i] ?? `c${i}`] = v;
      });
      return obj as T;
    });
  }

  /**
   * Daily count of one event over [fromDay, toDay] (UTC), zero-filled.
   * Used only for PostHog-sourced bets and guardrails.
   */
  async dailyEventSeries(event: string, fromDay: string, toDay: string): Promise<SeriesPoint[]> {
    const toExclusive = addDays(toDay, 1);
    const query = `SELECT toDate(timestamp) AS day, count() AS value
FROM events
WHERE event = ${hogqlString(event)}
  AND timestamp >= toDateTime(${hogqlString(`${fromDay} 00:00:00`)})
  AND timestamp < toDateTime(${hogqlString(`${toExclusive} 00:00:00`)})
GROUP BY day
ORDER BY day ASC`;
    const rows = await this.hogql<{ day: string; value: number | string }>(query);
    const byDay = new Map<string, number>();
    for (const r of rows) {
      const day = String(r.day).slice(0, 10);
      byDay.set(day, Number(r.value));
    }
    const days = emptyDailySeries(fromDay, toDay);
    for (const [day, value] of byDay) if (days.has(day)) days.set(day, value);
    return mapToPoints(days);
  }

  /**
   * Flag cohorts (F7): distinct users exposed to the flag vs not exposed, and how many of each
   * converted on the bet's event. Exposed = `$feature/<flag>` is any variant other than
   * 'control' or 'false'. Only when that property is missing does `$active_feature_flags` decide.
   */
  async cohort(flagKey: string, event: string, fromDay: string, toDay: string): Promise<PostHogCohortResult> {
    const toExclusive = addDays(toDay, 1);
    const flagProp = `$feature/${flagKey}`;
    // JSONExtractRaw handles both string variants ("test") and booleans (true/false).
    const variant = `replaceAll(JSONExtractRaw(properties, ${hogqlString(flagProp)}), '"', '')`;
    const exposedExpr = `(${variant} NOT IN ('', 'null', 'false', 'control') OR (${variant} = '' AND has(JSONExtractArrayRaw(properties, '$active_feature_flags'), ${hogqlString(JSON.stringify(flagKey))})))`;
    const hasFlag = `(${variant} NOT IN ('', 'null') OR has(JSONExtractArrayRaw(properties, '$active_feature_flags'), ${hogqlString(JSON.stringify(flagKey))}))`;
    // Each visitor is placed in a group first, then all of their events count. On a slow connection a
    // visitor can click before the flag answer arrives; counting only events that already carry the
    // flag would drop those clicks, and only for visitors without the change.
    const query = `SELECT arm, count() AS users, countIf(converted) AS conversions
FROM (
  SELECT distinct_id,
    if(countIf(${exposedExpr}) > 0, 'exposed', 'control') AS arm,
    countIf(event = ${hogqlString(event)}) > 0 AS converted
  FROM events
  WHERE timestamp >= toDateTime(${hogqlString(`${fromDay} 00:00:00`)})
    AND timestamp < toDateTime(${hogqlString(`${toExclusive} 00:00:00`)})
  GROUP BY distinct_id
  HAVING countIf(${hasFlag}) > 0
)
GROUP BY arm`;
    const rows = await this.hogql<{ arm: string; users: number | string; conversions: number | string }>(query);
    const exposed = { users: 0, conversions: 0 };
    const control = { users: 0, conversions: 0 };
    for (const r of rows) {
      const arm = r.arm === 'exposed' ? exposed : r.arm === 'control' ? control : null;
      if (!arm) continue;
      arm.users = Number(r.users) || 0;
      arm.conversions = Number(r.conversions) || 0;
    }
    return { exposed, control, metricKind: 'proportion', flagKey, event, fromDay, toDay };
  }

  /** Turn a feature flag off (used only after a human approves a Harm next step). */
  async setFlagActive(flagId: number, active: boolean): Promise<void> {
    await this.request('PATCH', this.projectPath(`/feature_flags/${flagId}/`), { active });
  }
}

/** Normalise PostHog timestamps to YYYY-MM-DD in UTC. */
export function dayOfTimestamp(ts: string | undefined | null): string | null {
  if (!ts) return null;
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
