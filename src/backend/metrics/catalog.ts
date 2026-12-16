import type { Direction, MetricKind } from '../../../engine';

export type ScopeType = 'request_types' | 'components' | 'team' | 'posthog_event' | 'none';
export type BuiltinMetricId = 'jsm_request_inflow' | 'bug_inflow' | 'reopen_rate' | 'cycle_time' | 'jsm_time_to_resolution' | 'csat';

export interface BuiltinMetricDefinition {
  id: BuiltinMetricId;
  name: string;
  description: string;
  kind: MetricKind;
  defaultDirection: Direction;
  defaultDelta: number;
  defaultWindowDays: number;
  scopeType: ScopeType;
  /** Short phrase used in refusal copy: "A 40% drop in <metricLabel> …" */
  metricLabel: string;
  /** Which built-in metric is the usual higher-volume alternative in the same scope. */
  higherVolumeAlternative?: BuiltinMetricId;
  /** Plain JQL used for the series fetch; {{from}}, {{to}}, {{scope}} are substituted. */
  jql: string;
}

/**
 * Built-in metric catalog. These work on any Jira site with no external keys and no egress.
 * Scope bindings:
 *  - JSM request inflow: request types (mapped to JQL issuetype/label filter) or components
 *  - Bug inflow: components
 *  - Reopen rate / escaped defects: components, derived from changelog
 *  - Cycle / lead time: team or board project, derived from changelog and created/resolved fields
 *  - JSM time to resolution, CSAT: JSM fields
 */
export const BUILTIN_METRICS: Record<BuiltinMetricId, BuiltinMetricDefinition> = {
  jsm_request_inflow: {
    id: 'jsm_request_inflow',
    name: 'JSM request inflow',
    description: 'Support requests created per day, by request type, label or component.',
    kind: 'count',
    defaultDirection: 'decrease',
    defaultDelta: 0.2,
    defaultWindowDays: 21,
    scopeType: 'request_types',
    metricLabel: 'support tickets',
    higherVolumeAlternative: 'jsm_time_to_resolution',
    jql: 'project = "{{projectKey}}" AND created >= "{{from}}" AND created < "{{to}}"{{scopeClause}}',
  },
  bug_inflow: {
    id: 'bug_inflow',
    name: 'Bug inflow',
    description: 'Bugs created per day in the scoped components.',
    kind: 'count',
    defaultDirection: 'decrease',
    defaultDelta: 0.15,
    defaultWindowDays: 21,
    scopeType: 'components',
    metricLabel: 'bugs',
    higherVolumeAlternative: 'reopen_rate',
    jql: 'project = "{{projectKey}}" AND issuetype = Bug AND created >= "{{from}}" AND created < "{{to}}"{{scopeClause}}',
  },
  reopen_rate: {
    id: 'reopen_rate',
    name: 'Reopen rate / escaped defects',
    description: 'Issues moved back out of Done per day, from the issue changelog.',
    kind: 'count',
    defaultDirection: 'decrease',
    defaultDelta: 0.2,
    defaultWindowDays: 21,
    scopeType: 'components',
    metricLabel: 'reopens',
    jql: 'project = "{{projectKey}}" AND updated >= "{{from}}" AND updated < "{{to}}"{{scopeClause}}',
  },
  cycle_time: {
    id: 'cycle_time',
    name: 'Cycle time',
    description: 'Average days from first In Progress to resolved, for work resolved that day.',
    kind: 'continuous',
    defaultDirection: 'decrease',
    defaultDelta: 0.15,
    defaultWindowDays: 21,
    scopeType: 'team',
    metricLabel: 'cycle time',
    jql: 'project = "{{projectKey}}" AND resolved >= "{{from}}" AND resolved < "{{to}}"{{scopeClause}}',
  },
  jsm_time_to_resolution: {
    id: 'jsm_time_to_resolution',
    name: 'JSM time to resolution',
    description: 'Average hours to resolution for requests resolved that day.',
    kind: 'continuous',
    defaultDirection: 'decrease',
    defaultDelta: 0.15,
    defaultWindowDays: 21,
    scopeType: 'request_types',
    metricLabel: 'time to resolution',
    jql: 'project = "{{projectKey}}" AND resolved >= "{{from}}" AND resolved < "{{to}}"{{scopeClause}}',
  },
  csat: {
    id: 'csat',
    name: 'CSAT',
    description: 'Average satisfaction score for requests resolved that day (configure the JSM field id).',
    kind: 'continuous',
    defaultDirection: 'increase',
    defaultDelta: 0.1,
    defaultWindowDays: 21,
    scopeType: 'request_types',
    metricLabel: 'CSAT',
    jql: 'project = "{{projectKey}}" AND resolved >= "{{from}}" AND resolved < "{{to}}"{{scopeClause}}',
  },
};

export const BUILTIN_METRIC_LIST: BuiltinMetricDefinition[] = Object.values(BUILTIN_METRICS);

/** Build the JQL for a built-in metric. Scope values are quoted and escaped. */
export function buildJql(metric: BuiltinMetricDefinition, projectKey: string, fromDay: string, toDay: string, scopeValues: string[]): string {
  const q = (v: string) => `"${v.replace(/(["\\])/g, '\\$1')}"`;
  let scopeClause = '';
  if (scopeValues.length > 0) {
    if (metric.id === 'bug_inflow' || metric.id === 'reopen_rate' || metric.id === 'cycle_time') {
      scopeClause = ` AND component IN (${scopeValues.map(q).join(', ')})`;
    } else if (metric.id === 'jsm_request_inflow' || metric.id === 'jsm_time_to_resolution' || metric.id === 'csat') {
      // JSM request type names are exposed as issue types on portal-backed projects; labels cover custom request types.
      scopeClause = ` AND (issuetype IN (${scopeValues.map(q).join(', ')}) OR labels IN (${scopeValues.map(q).join(', ')}))`;
    }
  }
  return metric.jql
    .replaceAll('{{projectKey}}', projectKey.replace(/"/g, '\\"'))
    .replaceAll('{{from}}', fromDay)
    .replaceAll('{{to}}', toDay)
    .replaceAll('{{scopeClause}}', scopeClause) + ' ORDER BY created ASC';
}

/** Catalog entries that can replace an unmeasurable metric in the same scope. */
export function alternativesFor(metricId: string): BuiltinMetricDefinition[] {
  const primary = BUILTIN_METRICS[metricId as BuiltinMetricId];
  if (!primary) return [];
  const sameScope = BUILTIN_METRIC_LIST.filter((m) => m.id !== primary.id && m.scopeType === primary.scopeType);
  const alt = primary.higherVolumeAlternative ? BUILTIN_METRICS[primary.higherVolumeAlternative] : undefined;
  const out = alt ? [alt, ...sameScope.filter((m) => m.id !== alt.id)] : sameScope;
  return out;
}
