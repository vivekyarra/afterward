import { addDays, type MetricKind, type SeriesPoint } from '../../../engine';
import type { Ctx, JiraGateway } from '../ports';
import { BUILTIN_METRICS, buildJql, type BuiltinMetricId } from './catalog';
import {
  customScoreSeries,
  cycleTimeSeries,
  issueInflowSeries,
  reopenSeries,
  timeToResolutionSeries,
  type JiraIssueLite,
} from './series';

export interface MetricSpec {
  metricId: string;
  source: 'builtin' | 'posthog';
  projectKey: string;
  scopeType: string;
  scopeValues: string[];
  /** For PostHog events, the event name (metricId is `posthog:<event>`). */
  event?: string;
  /**
   * Extra JQL component filter used for control series: the same request flow restricted to
   * another component that the graph says was not touched in the window.
   */
  extraComponents?: string[];
  kind?: MetricKind;
}

export function metricIdFor(projectKey: string, metricId: string, scopeValues: string[], extra?: string): string {
  const scope = [...scopeValues].sort().join('+') || 'all';
  return `${projectKey}:${metricId}:${scope}${extra ? `:${extra}` : ''}`;
}

export function splitPostHogMetricId(metricId: string): { event: string } | null {
  if (!metricId.startsWith('posthog:')) return null;
  return { event: metricId.slice('posthog:'.length) };
}

/** JQL for one built-in metric. `toDay` is inclusive. */
export function builtinMetricJql(metricId: BuiltinMetricId, projectKey: string, fromDay: string, toDay: string, scopeValues: string[], extraComponents?: string[]): string {
  const metric = BUILTIN_METRICS[metricId];
  if (!metric) throw new Error(`Unknown built-in metric: ${metricId}`);
  const base = buildJql(metric, projectKey, fromDay, addDays(toDay, 1), scopeValues).replace(/ ORDER BY created ASC$/, '');
  const extra = extraComponents && extraComponents.length
    ? ` AND component IN (${extraComponents.map((c) => `"${c.replace(/(["\\])/g, '\\$1')}"`).join(', ')})`
    : '';
  const orderField = metric.id === 'reopen_rate' || metric.id === 'cycle_time' || metric.id === 'jsm_time_to_resolution' || metric.id === 'csat' ? 'updated' : 'created';
  return `${base}${extra} ORDER BY ${orderField} ASC`;
}

const BASE_FIELDS = ['created', 'updated', 'resolutiondate', 'status', 'issuetype', 'components', 'labels', 'summary'];
const CHANGELOG_METRICS: BuiltinMetricId[] = ['reopen_rate', 'cycle_time'];

/** Fetch a built-in metric's daily series directly from Jira. No external keys, no egress. */
export async function fetchBuiltinSeries(
  jira: JiraGateway,
  metricId: BuiltinMetricId,
  projectKey: string,
  scopeValues: string[],
  fromDay: string,
  toDay: string,
  opts: { extraComponents?: string[]; csatFieldId?: string; ttrFieldId?: string } = {},
): Promise<SeriesPoint[]> {
  const metric = BUILTIN_METRICS[metricId];
  if (!metric) throw new Error(`Unknown built-in metric: ${metricId}`);
  const fields = [...BASE_FIELDS];
  if (metricId === 'csat' && opts.csatFieldId) fields.push(opts.csatFieldId);
  if (metricId === 'jsm_time_to_resolution' && opts.ttrFieldId) fields.push(opts.ttrFieldId);
  const jql = builtinMetricJql(metricId, projectKey, fromDay, toDay, scopeValues, opts.extraComponents);
  const issues = (await jira.searchIssues(jql, {
    fields,
    expandChangelog: CHANGELOG_METRICS.includes(metricId),
    maxResults: 5000,
  })) as unknown as JiraIssueLite[];
  switch (metricId) {
    case 'jsm_request_inflow':
    case 'bug_inflow':
      return issueInflowSeries(issues, fromDay, toDay);
    case 'reopen_rate':
      return reopenSeries(issues, fromDay, toDay);
    case 'cycle_time':
      return cycleTimeSeries(issues, fromDay, toDay);
    case 'jsm_time_to_resolution':
      return timeToResolutionSeries(issues, fromDay, toDay, opts.ttrFieldId || undefined);
    case 'csat':
      return customScoreSeries(issues, fromDay, toDay, opts.csatFieldId || undefined);
    default:
      throw new Error(`Unsupported built-in metric ${metricId}`);
  }
}

/** Fill any missing calendar days in [fromDay, toDay]. Counts default to 0; continuous carries the last value. */
export function fillDays(points: readonly SeriesPoint[], fromDay: string, toDay: string, kind: MetricKind): SeriesPoint[] {
  const byDay = new Map(points.map((p) => [p.day, p.value]));
  const out: SeriesPoint[] = [];
  let last = 0;
  let day = fromDay;
  let guard = 0;
  while (day <= toDay && guard++ < 1000) {
    const v = byDay.get(day);
    if (v !== undefined && Number.isFinite(v)) {
      last = v;
      out.push({ day, value: v });
    } else {
      out.push({ day, value: kind === 'count' ? 0 : last });
    }
    day = addDays(day, 1);
  }
  return out;
}

/** Fetch one series from its real source (Jira or PostHog). */
export async function fetchSeriesFromSource(
  ctx: Pick<Ctx, 'jira' | 'posthog' | 'settings'>,
  spec: MetricSpec,
  fromDay: string,
  toDay: string,
): Promise<SeriesPoint[]> {
  if (spec.source === 'posthog') {
    if (!ctx.posthog) throw new Error('PostHog is not configured. Add the PostHog host, project id and API key in Settings.');
    const event = spec.event ?? splitPostHogMetricId(spec.metricId)?.event;
    if (!event) throw new Error(`Metric ${spec.metricId} does not name a PostHog event`);
    return fillDays(await ctx.posthog.dailyEventSeries(event, fromDay, toDay), fromDay, toDay, spec.kind ?? 'count');
  }
  const builtin = BUILTIN_METRICS[spec.metricId as BuiltinMetricId];
  if (!builtin) throw new Error(`Unknown built-in metric: ${spec.metricId}`);
  const points = await fetchBuiltinSeries(ctx.jira, builtin.id, spec.projectKey, spec.scopeValues, fromDay, toDay, {
    extraComponents: spec.extraComponents,
    csatFieldId: ctx.settings.csatFieldId,
    ttrFieldId: ctx.settings.ttrFieldId,
  });
  return fillDays(points, fromDay, toDay, builtin.kind);
}

/**
 * Fetch a metric series with the given store cache id. `refresh` bypasses the cache.
 * Series are stored in Forge SQL under `<metricKey>` so badges and reports can read them without refetching.
 */
export async function getSeries(
  ctx: Pick<Ctx, 'store' | 'jira' | 'posthog' | 'settings'>,
  cacheId: string,
  spec: MetricSpec,
  fromDay: string,
  toDay: string,
  opts: { refresh?: boolean } = {},
): Promise<SeriesPoint[]> {
  if (!opts.refresh) {
    const cached = await ctx.store.getSeries(cacheId, fromDay, toDay);
    const expectedDays = Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000) + 1;
    if (cached.length === expectedDays && cached[0]?.day === fromDay && cached[cached.length - 1]?.day === toDay) {
      return cached;
    }
  }
  const points = await fetchSeriesFromSource(ctx, spec, fromDay, toDay);
  await ctx.store.upsertSeries(cacheId, points);
  await ctx.store.setMetric({
    id: cacheId,
    kind: spec.kind ?? 'count',
    source: spec.source,
    query: { metricId: spec.metricId, scopeType: spec.scopeType, scopeValues: spec.scopeValues, extraComponents: spec.extraComponents ?? [], event: spec.event },
    scopeType: spec.scopeType,
    scopeValues: spec.scopeValues,
  });
  return points;
}

/** Pick up to `max` comparison components in the same project that are not in the bet's scope. */
export function chooseControls(projectComponents: readonly string[], scopeValues: readonly string[], max = 3): string[] {
  const scoped = new Set(scopeValues.map((s) => s.toLowerCase()));
  return projectComponents.filter((c) => !scoped.has(c.toLowerCase())).slice(0, max);
}
