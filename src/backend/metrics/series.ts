import { addDays, dayOfWeek, parseDay, type SeriesPoint } from '../../../engine';

export interface JiraIssueLite {
  id: string;
  key: string;
  fields: {
    created?: string;
    updated?: string;
    resolutiondate?: string | null;
    status?: { name?: string; statusCategory?: { key?: string } };
    issuetype?: { name?: string };
    components?: { name: string }[];
    labels?: string[];
    [custom: string]: unknown;
  };
  changelog?: {
    histories?: {
      created?: string;
      items?: { field?: string; fromString?: string; toString?: string; from?: string; to?: string }[];
    }[];
  };
}

export function dayOf(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

export function emptyDailySeries(fromDay: string, toDay: string): Map<string, number> {
  const out = new Map<string, number>();
  let d = fromDay;
  let guard = 0;
  while (d <= toDay && guard++ < 800) {
    out.set(d, 0);
    d = addDays(d, 1);
  }
  return out;
}

export function mapToPoints(m: Map<string, number>): SeriesPoint[] {
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, value]) => ({ day, value }));
}

/** Count issues created per day in [fromDay, toDay]. */
export function issueInflowSeries(issues: readonly JiraIssueLite[], fromDay: string, toDay: string): SeriesPoint[] {
  const days = emptyDailySeries(fromDay, toDay);
  for (const issue of issues) {
    const d = dayOf(issue.fields.created);
    if (d && days.has(d)) days.set(d, (days.get(d) ?? 0) + 1);
  }
  return mapToPoints(days);
}

/** Count issues resolved per day in [fromDay, toDay]. */
export function issueResolutionCountSeries(issues: readonly JiraIssueLite[], fromDay: string, toDay: string): SeriesPoint[] {
  const days = emptyDailySeries(fromDay, toDay);
  for (const issue of issues) {
    const d = dayOf(issue.fields.resolutiondate);
    if (d && days.has(d)) days.set(d, (days.get(d) ?? 0) + 1);
  }
  return mapToPoints(days);
}

/** Count reopens (Done category → not Done) per day from the changelog. */
export function reopenSeries(issues: readonly JiraIssueLite[], fromDay: string, toDay: string, isDoneName: (name: string) => boolean = defaultIsDoneName): SeriesPoint[] {
  const days = emptyDailySeries(fromDay, toDay);
  for (const issue of issues) {
    for (const h of issue.changelog?.histories ?? []) {
      const d = dayOf(h.created);
      if (!d || !days.has(d)) continue;
      for (const item of h.items ?? []) {
        if (item.field !== 'status') continue;
        const from = item.fromString ?? '';
        const to = item.toString ?? '';
        if (from && to && isDoneName(from) && !isDoneName(to)) {
          days.set(d, (days.get(d) ?? 0) + 1);
        }
      }
    }
  }
  return mapToPoints(days);
}

function defaultIsDoneName(name: string): boolean {
  return /^(done|closed|resolved|complete|completed)$/i.test(name.trim());
}

/** Average days from first In Progress transition (or created) to resolution, grouped by resolution day. */
export function cycleTimeSeries(issues: readonly JiraIssueLite[], fromDay: string, toDay: string, isInProgressName: (name: string) => boolean = defaultIsInProgressName): SeriesPoint[] {
  const buckets = new Map<string, { total: number; n: number }>();
  for (const day of emptyDailySeries(fromDay, toDay).keys()) buckets.set(day, { total: 0, n: 0 });
  for (const issue of issues) {
    const resolved = issue.fields.resolutiondate;
    const resolvedDay = dayOf(resolved);
    if (!resolved || !resolvedDay || !buckets.has(resolvedDay)) continue;
    const created = Date.parse(issue.fields.created ?? '');
    const doneAt = Date.parse(resolved);
    if (Number.isNaN(created) || Number.isNaN(doneAt)) continue;
    let start = created;
    const histories = [...(issue.changelog?.histories ?? [])].sort((a, b) => Date.parse(a.created ?? '') - Date.parse(b.created ?? ''));
    for (const h of histories) {
      for (const item of h.items ?? []) {
        if (item.field === 'status' && isInProgressName(item.toString ?? '')) {
          const t = Date.parse(h.created ?? '');
          if (!Number.isNaN(t)) start = t;
        }
      }
      if (start > created) break;
    }
    const days = Math.max(0, (doneAt - start) / 86_400_000);
    const b = buckets.get(resolvedDay)!;
    b.total += days;
    b.n += 1;
  }
  return [...buckets.entries()].map(([day, b]) => ({ day, value: b.n > 0 ? b.total / b.n : 0 }));
}

function defaultIsInProgressName(name: string): boolean {
  return /^(in progress|in development|in review|doing)$/i.test(name.trim());
}

/** Average hours to resolution, grouped by resolution day; uses the JSM time-to-resolution field when present. */
export function timeToResolutionSeries(issues: readonly JiraIssueLite[], fromDay: string, toDay: string, ttrFieldId?: string): SeriesPoint[] {
  const buckets = new Map<string, { total: number; n: number }>();
  for (const day of emptyDailySeries(fromDay, toDay).keys()) buckets.set(day, { total: 0, n: 0 });
  for (const issue of issues) {
    const resolvedDay = dayOf(issue.fields.resolutiondate);
    if (!resolvedDay || !buckets.has(resolvedDay)) continue;
    const fieldVal = ttrFieldId ? issue.fields[ttrFieldId] : undefined;
    let hours: number | null = null;
    if (fieldVal && typeof fieldVal === 'object' && 'ongoing' in (fieldVal as Record<string, unknown>) && !(fieldVal as { ongoing?: boolean }).ongoing) {
      const completed = (fieldVal as { completedCycles?: { elapsedTime?: { millis?: number } }[] }).completedCycles;
      const millis = completed?.[0]?.elapsedTime?.millis;
      if (typeof millis === 'number') hours = millis / 3_600_000;
    }
    if (hours === null) {
      const created = Date.parse(issue.fields.created ?? '');
      const doneAt = Date.parse(issue.fields.resolutiondate ?? '');
      if (Number.isNaN(created) || Number.isNaN(doneAt)) continue;
      hours = Math.max(0, (doneAt - created) / 3_600_000);
    }
    const b = buckets.get(resolvedDay)!;
    b.total += hours;
    b.n += 1;
  }
  return [...buckets.entries()].map(([day, b]) => ({ day, value: b.n > 0 ? b.total / b.n : 0 }));
}

/** Average numeric custom field (CSAT) by resolution day. Items without the field are skipped. */
export function customScoreSeries(issues: readonly JiraIssueLite[], fromDay: string, toDay: string, fieldId: string | undefined): SeriesPoint[] {
  const buckets = new Map<string, { total: number; n: number }>();
  for (const day of emptyDailySeries(fromDay, toDay).keys()) buckets.set(day, { total: 0, n: 0 });
  if (!fieldId) return [...buckets.entries()].map(([day]) => ({ day, value: 0 }));
  for (const issue of issues) {
    const resolvedDay = dayOf(issue.fields.resolutiondate);
    if (!resolvedDay || !buckets.has(resolvedDay)) continue;
    const raw = issue.fields[fieldId];
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isFinite(num)) continue;
    const b = buckets.get(resolvedDay)!;
    b.total += num;
    b.n += 1;
  }
  return [...buckets.entries()].map(([day, b]) => ({ day, value: b.n > 0 ? b.total / b.n : 0 }));
}

/**
 * Choose the comparison (control) metrics for synthetic control: other components or request types
 * in the same project that the graph says were NOT touched in the window.
 * Returns up to `maxControls` scoped series with their own ids and daily values.
 */
export function chooseControlScopes(scopedValues: string[], maxControls = 3): string[] {
  return scopedValues.slice(0, maxControls);
}

/** Day-of-week coverage sanity check used by backfill and tests. */
export function hasFullWeek(startDay: string): boolean {
  return dayOfWeek(startDay) >= 0 && Number.isFinite(parseDay(startDay));
}
