import { randomUUID } from 'node:crypto';
import { addDays, type SeriesPoint } from '../../engine';
import { fillDays } from './metrics/fetch';
import {
  BACKFILL_DELTA,
  BACKFILL_WINDOW_DAYS,
  isBackfillDetail,
  measureHistoryRelease,
  type BackfillJobDetail,
  type HistoryProvider,
  type HistoryRelease,
} from './backfill';
import type { Ctx } from './ports';
import type { JobRecord, VerdictRecord } from './storage/types';

/** Public Apache Jira REST API (real, public, read-only data). */
export const APACHE_JIRA_BASE = 'https://issues.apache.org/jira/rest/api/2';
export const APACHE_MAX_VERSIONS = 6;
export const APACHE_MAX_BUG_PAGES = 40;
export const APACHE_PAGE_SIZE = 100;

export interface ApacheVersion {
  id: string;
  name: string;
  released: boolean;
  releaseDate?: string;
}

export interface ApacheBug {
  key: string;
  created: string;
  components: string[];
}

export class ApacheJiraError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ApacheJiraError';
  }
}

function validateProjectKey(projectKey: string): string {
  const key = projectKey.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,15}$/.test(key)) throw new Error('Apache project key must look like SPARK, HADOOP, HBASE, …');
  return key;
}

/** Minimal client for issues.apache.org. Read-only. No auth, no cookies. */
export class ApacheJiraClient {
  constructor(private readonly fetchImpl: typeof fetch = (...args) => fetch(...args), private readonly base = APACHE_JIRA_BASE) {}

  private async getJson<T>(path: string): Promise<T> {
    const url = `${this.base}${path}`;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': 'Afterward-Forge-App/1.0 (outcome measurement; read-only)' },
          signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(30_000) : undefined,
        });
        if (!res.ok) throw new ApacheJiraError(`issues.apache.org returned HTTP ${res.status} for ${path}`, res.status);
        return (await res.json()) as T;
      } catch (err) {
        lastErr = err;
        if (err instanceof ApacheJiraError && err.status && err.status < 500 && err.status !== 429) break;
      }
    }
    if (lastErr instanceof ApacheJiraError) throw lastErr;
    throw new ApacheJiraError(`Could not reach issues.apache.org (${lastErr instanceof Error ? lastErr.message : String(lastErr)}). Public Apache history import needs outbound access to https://issues.apache.org.`);
  }

  async getVersions(projectKey: string): Promise<ApacheVersion[]> {
    const key = validateProjectKey(projectKey);
    const raw = await this.getJson<Record<string, unknown>[]>(`/project/${encodeURIComponent(key)}/versions`);
    if (!Array.isArray(raw)) return [];
    return raw.map((v) => ({
      id: String(v.id),
      name: String(v.name),
      released: Boolean(v.released),
      releaseDate: typeof v.releaseDate === 'string' ? v.releaseDate.slice(0, 10) : undefined,
    }));
  }

  /** Components of the issues fixed in a version (first 300 issues). */
  async getVersionComponents(projectKey: string, versionName: string): Promise<string[]> {
    const key = validateProjectKey(projectKey);
    const jql = `project = ${key} AND fixVersion = "${versionName.replace(/"/g, '\\"')}"`;
    const qs = new URLSearchParams({ jql, fields: 'components', maxResults: '300', startAt: '0' });
    const res = await this.getJson<{ issues?: { fields?: { components?: { name?: string }[] } }[] }>(`/search?${qs.toString()}`);
    const set = new Set<string>();
    for (const issue of res.issues ?? []) {
      for (const c of issue.fields?.components ?? []) if (c.name) set.add(c.name);
    }
    return [...set];
  }

  /** Bugs created in [fromDay, toDayExclusive), newest first, capped at APACHE_MAX_BUG_PAGES pages. */
  async getBugsCreated(projectKey: string, fromDay: string, toDayExclusive: string): Promise<{ bugs: ApacheBug[]; truncated: boolean }> {
    const key = validateProjectKey(projectKey);
    const jql = `project = ${key} AND issuetype = Bug AND created >= "${fromDay}" AND created < "${toDayExclusive}" ORDER BY created ASC`;
    const bugs: ApacheBug[] = [];
    for (let page = 0; page < APACHE_MAX_BUG_PAGES; page++) {
      const qs = new URLSearchParams({ jql, fields: 'created,components', maxResults: String(APACHE_PAGE_SIZE), startAt: String(page * APACHE_PAGE_SIZE) });
      const res = await this.getJson<{ issues?: { key?: string; fields?: { created?: string; components?: { name?: string }[] } }[]; total?: number }>(`/search?${qs.toString()}`);
      const issues = res.issues ?? [];
      for (const issue of issues) {
        if (!issue.fields?.created) continue;
        bugs.push({
          key: String(issue.key ?? ''),
          created: issue.fields.created,
          components: (issue.fields.components ?? []).map((c) => String(c.name ?? '')).filter(Boolean),
        });
      }
      if (issues.length < APACHE_PAGE_SIZE) return { bugs, truncated: false };
      if (typeof res.total === 'number' && bugs.length >= res.total) return { bugs, truncated: false };
    }
    return { bugs, truncated: true };
  }
}

/** Pick the real released versions to import: recent ones whose 21-day window has closed in real time. */
export function planApacheReleases(versions: readonly ApacheVersion[], todayDay: string, max = APACHE_MAX_VERSIONS): { releases: ApacheVersion[]; note: string } {
  const eligible = versions
    .filter((v) => v.released && typeof v.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.releaseDate))
    .filter((v) => todayDay > addDays(v.releaseDate!.slice(0, 10), BACKFILL_WINDOW_DAYS - 1))
    .sort((a, b) => b.releaseDate!.localeCompare(a.releaseDate!));
  const recentCutoff = addDays(todayDay, -400);
  const recent = eligible.filter((v) => v.releaseDate!.slice(0, 10) >= recentCutoff);
  if (recent.length >= 2) {
    return { releases: recent.slice(0, max), note: `Latest ${Math.min(max, recent.length)} released versions from the last 400 days.` };
  }
  const picked = (recent.length ? recent : eligible).slice(0, max);
  return {
    releases: picked,
    note: picked.length
      ? `Latest ${picked.length} released versions with a release date (release range ${picked[picked.length - 1]!.releaseDate} to ${picked[0]!.releaseDate}).`
      : 'No released versions with a release date were found for this project.',
  };
}

/** Daily bug counts per component, zero-filled over [fromDay, toDay]. */
export function buildApacheComponentSeries(bugs: readonly ApacheBug[], fromDay: string, toDay: string): Map<string, SeriesPoint[]> {
  const maps = new Map<string, Map<string, number>>();
  const ensure = (comp: string) => {
    let m = maps.get(comp);
    if (!m) {
      m = new Map<string, number>();
      let d = fromDay;
      let guard = 0;
      while (d <= toDay && guard++ < 1000) {
        m.set(d, 0);
        d = addDays(d, 1);
      }
      maps.set(comp, m);
    }
    return m;
  };
  for (const bug of bugs) {
    const day = bug.created.slice(0, 10);
    if (day < fromDay || day > toDay) continue;
    for (const comp of bug.components) {
      const m = ensure(comp);
      m.set(day, (m.get(day) ?? 0) + 1);
    }
  }
  return new Map([...maps.entries()].map(([comp, m]) => [comp, [...m.entries()].map(([day, value]) => ({ day, value }))]));
}

function apacheProvider(seriesByComponent: Map<string, SeriesPoint[]>, fromDay: string, toDay: string, allComponents: string[]): HistoryProvider {
  return {
    async allComponents() {
      return allComponents;
    },
    async seriesFor(components, from, to) {
      const out: SeriesPoint[] = [];
      let day = from;
      let guard = 0;
      while (day <= to && guard++ < 1000) {
        out.push({ day, value: 0 });
        day = addDays(day, 1);
      }
      const idx = new Map(out.map((p, i) => [p.day, i]));
      for (const comp of components) {
        for (const p of seriesByComponent.get(comp) ?? []) {
          const i = idx.get(p.day);
          if (i !== undefined) out[i]!.value += p.value;
        }
      }
      void fromDay;
      void toDay;
      return fillDays(out, from, to, 'count');
    },
  };
}

export interface ApacheImportPlanDetail extends BackfillJobDetail {
  mode: 'apache';
  apacheProjectKey: string;
  apache?: { note: string; bugsFetched: number; truncated: boolean; fromDay: string; toDay: string };
}

/**
 * "Attach real open-source history" — the product's own backfill on real public Apache Jira data.
 * Clearly labelled, read-only, deletable. Nothing is written back to Jira or Teamwork Graph for these bets.
 */
export async function startApacheImportJob(ctx: Ctx, projectKeyInput: string): Promise<JobRecord> {
  const projectKey = validateProjectKey(projectKeyInput);
  const now = ctx.now().toISOString();
  const detail: ApacheImportPlanDetail = {
    mode: 'apache',
    apacheProjectKey: projectKey,
    releases: [],
    index: 0,
    months: 12,
    summary: { measured: 0, skipped: 0, byVerdict: {}, errors: [] },
  };
  const job: JobRecord = {
    id: `apache-${projectKey.toLowerCase()}-${randomUUID()}`,
    kind: 'backfill',
    status: 'queued',
    total: 0,
    done: 0,
    cursor: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    detail: detail as unknown as Record<string, unknown>,
  };
  await ctx.store.saveJob(job);
  await ctx.enqueue('afterward-backfill', { jobId: job.id });
  return job;
}

export interface ApacheHistoryRow {
  release: HistoryRelease;
  /** Null when the release was skipped before measurement. */
  verdict: VerdictRecord | null;
  skipped: string | null;
  error: string | null;
}

export interface ApacheHistoryMeasurements {
  releases: HistoryRelease[];
  rows: ApacheHistoryRow[];
  planNote: string;
  bugsFetched: number;
  truncated: boolean;
  fromDay: string;
  toDay: string;
}

/**
 * The one deterministic measurement path for real public Apache history, shared by the in-app
 * import job and the public backtest script so both produce exactly the same verdicts.
 */
export async function measureApacheHistory(
  ctx: Pick<Ctx, 'store' | 'now' | 'actor'>,
  projectKeyInput: string,
  client: ApacheJiraClient = new ApacheJiraClient(),
  opts: { maxVersions?: number } = {},
): Promise<ApacheHistoryMeasurements> {
  const projectKey = validateProjectKey(projectKeyInput);
  const todayDay = ctx.now().toISOString().slice(0, 10);
  const versions = await client.getVersions(projectKey);
  const plan = planApacheReleases(versions, todayDay, opts.maxVersions ?? APACHE_MAX_VERSIONS);
  if (plan.releases.length === 0) throw new Error(plan.note || `No released versions were returned for ${projectKey}.`);
  const releases: HistoryRelease[] = [];
  for (const v of plan.releases) {
    const releaseDate = v.releaseDate!.slice(0, 10);
    let components: string[] = [];
    try {
      components = await client.getVersionComponents(projectKey, v.name);
    } catch {
      components = [];
    }
    if (!components.length) continue;
    releases.push({
      storeProjectKey: `apache:${projectKey}`,
      jiraProjectKey: projectKey,
      versionId: v.id,
      versionName: v.name,
      releaseDate,
      components,
    });
  }
  if (releases.length === 0) throw new Error(`No released versions of ${projectKey} had components on their issues.`);

  const earliest = releases.reduce((min, r) => (r.releaseDate < min ? r.releaseDate : min), releases[0]!.releaseDate);
  const latest = releases.reduce((max, r) => (r.releaseDate > max ? r.releaseDate : max), releases[0]!.releaseDate);
  const baselineFrom = addDays(earliest, -Math.max(28, 2 * BACKFILL_WINDOW_DAYS));
  const windowTo = addDays(latest, BACKFILL_WINDOW_DAYS - 1);
  const { bugs, truncated } = await client.getBugsCreated(projectKey, baselineFrom, addDays(windowTo, 1));
  const seriesByComponent = buildApacheComponentSeries(bugs, baselineFrom, windowTo);
  const allComponents = [...seriesByComponent.entries()].sort((a, b) => b[1].reduce((s, p) => s + p.value, 0) - a[1].reduce((s, p) => s + p.value, 0)).map(([c]) => c);

  const rows: ApacheHistoryRow[] = [];
  for (const release of releases) {
    const scoped = release.components.filter((c) => seriesByComponent.has(c));
    if (!scoped.length) {
      rows.push({ release, verdict: null, skipped: 'no components with a bug series in the fetched data', error: null });
      continue;
    }
    const measuredRelease: HistoryRelease = { ...release, components: scoped };
    try {
      const outcome = await measureHistoryRelease(ctx, {
        betId: `apache:${projectKey}:${release.versionId}`,
        release: measuredRelease,
        epicKey: `apache:${projectKey}@${release.versionName}`,
        epicSummary: `Apache ${projectKey} ${release.versionName} (public release ${release.releaseDate})`,
        provider: apacheProvider(seriesByComponent, baselineFrom, windowTo, allComponents),
        actor: 'afterward:apache-import',
        degradeReason: 'Imported from real public Apache Jira data (read-only): go-live is the release date and no graph confounder sweep was available',
        rationale: `Real public data from issues.apache.org (read-only). Version "${release.versionName}" of Apache ${projectKey} was released ${release.releaseDate}; scoped to components ${scoped.join(', ')}. Bet: bug inflow drops ${Math.round(BACKFILL_DELTA * 100)}% within ${BACKFILL_WINDOW_DAYS} days.`,
      });
      rows.push({
        release: measuredRelease,
        verdict: outcome.measured ? outcome.verdict : null,
        skipped: outcome.measured ? null : outcome.skipped,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      rows.push({ release: measuredRelease, verdict: null, skipped: null, error: message });
    }
  }
  return {
    releases: rows.map((r) => r.release),
    rows,
    planNote: plan.note,
    bugsFetched: bugs.length,
    truncated,
    fromDay: baselineFrom,
    toDay: windowTo,
  };
}

/** Process an Apache import job: fetch real public history, run the engine, store labelled verdicts. */
export async function runApacheImport(ctx: Ctx, jobId: string, client = new ApacheJiraClient()): Promise<JobRecord> {
  const job = await ctx.store.getJob(jobId);
  if (!job) throw new Error(`Apache import job ${jobId} not found.`);
  if (job.status === 'done' || job.status === 'failed') return job;
  if (!isBackfillDetail(job.detail) || job.detail.mode !== 'apache') return job;
  const detail = job.detail as ApacheImportPlanDetail;
  const projectKey = detail.apacheProjectKey;
  const running: JobRecord = { ...job, status: 'running', updatedAt: ctx.now().toISOString() };
  await ctx.store.saveJob(running);
  try {
    const measured = await measureApacheHistory(ctx, projectKey, client);
    const summary = detail.summary;
    for (const row of measured.rows) {
      if (row.verdict) {
        summary.measured += 1;
        const v = row.verdict.verdict;
        summary.byVerdict[v] = (summary.byVerdict[v] ?? 0) + 1;
      } else {
        summary.skipped += 1;
        if (row.error) summary.errors.push(`${row.release.versionName}: ${row.error}`);
      }
    }
    const updatedDetail: ApacheImportPlanDetail = {
      ...detail,
      releases: measured.releases,
      index: measured.releases.length,
      summary,
      apache: {
        note: measured.planNote,
        bugsFetched: measured.bugsFetched,
        truncated: measured.truncated,
        fromDay: measured.fromDay,
        toDay: measured.toDay,
      },
    };
    const finished: JobRecord = {
      ...running,
      status: 'done',
      total: measured.releases.length,
      done: measured.releases.length,
      cursor: null,
      detail: updatedDetail as unknown as Record<string, unknown>,
      updatedAt: ctx.now().toISOString(),
    };
    await ctx.store.saveJob(finished);
    await ctx.store.addAudit({
      actor: 'afterward:apache-import',
      action: 'apache_import_done',
      target: `project:apache:${projectKey}`,
      at: ctx.now().toISOString(),
      detail: JSON.stringify({ measured: summary.measured, skipped: summary.skipped, bugsFetched: measured.bugsFetched, truncated: measured.truncated }),
    });
    return finished;
  } catch (err) {
    const failed: JobRecord = {
      ...running,
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
      updatedAt: ctx.now().toISOString(),
    };
    await ctx.store.saveJob(failed);
    return failed;
  }
}
