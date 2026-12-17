import { randomUUID } from 'node:crypto';
import {
  addDays,
  baselineLength,
  computeHistoryVerdict,
  DEFAULT_HISTORY_MARGIN,
  type CalibratedForecast,
  type ControlSeries,
  type SeriesPoint,
} from '../../engine';
import { fillDays, getSeries, metricIdFor, type MetricSpec } from './metrics/fetch';
import { degradeVerdict, historyVerdictResult } from './measure-utils';
import type { Ctx } from './ports';
import type { BetRecord, JobRecord, VerdictRecord } from './storage/types';
import { controlComponentsFor } from './measure';

/**
 * history releases (site backfills and the Public Jira Dataset) are judged on a
 * 28-day window against one stated guardrail, never against an invented target.
 */
export const BACKFILL_WINDOW_DAYS = 28;
export const BACKFILL_DELTA = DEFAULT_HISTORY_MARGIN;
export const BACKFILL_MONTHS = 9;
export const BACKFILL_MAX_RELEASES_PER_PROJECT = 8;
export const BACKFILL_CHUNK_SIZE = 2;

export interface HistoryRelease {
  /** Key stored on the bet (site project key, `pjd:<KEY>` for Public Jira Dataset history, or `apache:<KEY>` for public Apache data). */
  storeProjectKey: string;
  jiraProjectKey: string;
  versionId: string;
  versionName: string;
  /** YYYY-MM-DD */
  releaseDate: string;
  /** `product` = all bug reports of the product; `components` = the named components. Defaults to `components`. */
  scope?: 'product' | 'components';
  components: string[];
  /** Another release of the same product inside the window: the effects cannot be separated. */
  overlappingRelease?: { name: string; day: string } | null;
  /** A known seasonal effect that makes the window unreadable. */
  seasonalNote?: string | null;
}

export interface HistoryProvider {
  seriesFor(components: string[], fromDay: string, toDay: string, scope?: 'product' | 'components'): Promise<SeriesPoint[]>;
  allComponents(): Promise<string[]>;
  /** Calibrated forecast for a product-level release, when the product has a long history. */
  forecast?(day: string): CalibratedForecast | null;
}

export type HistoryOutcome =
  | { measured: true; verdict: VerdictRecord }
  | { measured: false; skipped: string };

/**
 * Measure one historical release with the deterministic engine in guardrail mode:
 * the 28-day window is compared with a counterfactual from the release's own baseline and,
 * when available, comparable components. Backfilled and imported releases never get
 * Hit/Partial/Miss because the intent behind them is unknown.
 */
export async function measureHistoryRelease(
  ctx: Pick<Ctx, 'store' | 'now' | 'actor'>,
  input: {
    betId: string;
    release: HistoryRelease;
    epicKey: string;
    epicSummary: string;
    provider: HistoryProvider;
    actor: string;
    degradeReason: string;
    rationale: string;
    /** Admin guardrail margin. Defaults to 25%. */
    margin?: number;
    /** Measure again and update the stored verdict when this release was measured before. */
    replace?: boolean;
  },
): Promise<HistoryOutcome> {
  const { release, provider } = input;
  if (input.betId.length > 64) throw new Error(`Bet id ${input.betId} is longer than 64 characters`);
  const existing = await ctx.store.getBet(input.betId);
  if (existing && !input.replace) return { measured: false, skipped: 'already measured' };
  const todayDay = ctx.now().toISOString().slice(0, 10);
  const goLiveDay = release.releaseDate.slice(0, 10);
  const windowToDay = addDays(goLiveDay, BACKFILL_WINDOW_DAYS - 1);
  if (todayDay <= windowToDay) return { measured: false, skipped: 'window still open (real calendar days)' };
  const scope = release.scope ?? 'components';
  if (scope === 'components' && !release.components.length) return { measured: false, skipped: 'no components on the release’s issues' };

  const baselineDays = baselineLength(BACKFILL_WINDOW_DAYS);
  const fromDay = addDays(goLiveDay, -baselineDays);
  const [primaryRaw, allComponents] = await Promise.all([
    provider.seriesFor(release.components, fromDay, windowToDay, scope),
    provider.allComponents(),
  ]);
  const points = fillDays(primaryRaw, fromDay, windowToDay, 'count');
  // Product-level history has no unaffected component inside the product to use as a control, so
  // the counterfactual is a deseasonalized interrupted time series. Site component backfills still
  // use comparable components as controls.
  const controls: ControlSeries[] = [];
  if (scope === 'components') {
    const controlComps = controlComponentsFor(allComponents, release.components, release.components, 3);
    for (const comp of controlComps) {
      try {
        const raw = await provider.seriesFor([comp], fromDay, windowToDay, 'components');
        controls.push({ id: `control:${comp}`, name: comp, points: fillDays(raw, fromDay, windowToDay, 'count') });
      } catch {
        // Skip unavailable controls.
      }
    }
  }

  const rawResult = computeHistoryVerdict({
    points,
    controls,
    goLiveDay,
    windowDays: BACKFILL_WINDOW_DAYS,
    baselineDays,
    margin: input.margin ?? BACKFILL_DELTA,
    overlappingRelease: release.overlappingRelease ?? null,
    seasonalNote: release.seasonalNote ?? null,
    forecast: scope === 'product' ? (provider.forecast?.(goLiveDay) ?? null) : null,
  });
  const measuredFrom = rawResult.baselineFrom;
  const result = degradeVerdict(historyVerdictResult(rawResult), input.degradeReason, 'History measurement limits');
  const now = ctx.now().toISOString();
  const betId = input.betId;
  const bet: BetRecord = {
    id: betId,
    epicKey: input.epicKey,
    epicId: betId,
    projectKey: release.storeProjectKey,
    epicSummary: input.epicSummary,
    metricId: 'bug_reports',
    metricName: 'Bug reports',
    metricKind: 'count',
    scopeType: scope,
    scopeValues: scope === 'product' ? [release.jiraProjectKey] : release.components,
    source: 'builtin',
    sourceQuery: { backfill: true, mode: 'history', version: release.versionName, jiraProjectKey: release.jiraProjectKey },
    delta: BACKFILL_DELTA,
    direction: 'decrease',
    windowDays: BACKFILL_WINDOW_DAYS,
    guardrails: [],
    status: 'closed',
    createdBy: input.actor,
    createdAt: now,
    acceptedAt: now,
    autoAccepted: true,
    draftRationale: input.rationale,
    refusal: null,
    measurability: null,
    goLiveAt: `${goLiveDay}T00:00:00.000Z`,
    goLivePrecision: 'release_date',
    goLiveSource: `release date of ${release.versionName}`,
    baselineFrom: measuredFrom,
    windowFrom: goLiveDay,
    windowTo: windowToDay,
    flagKey: null,
    cohortMetricKind: null,
    progress: null,
  };
  if (existing) await ctx.store.updateBet(betId, { baselineFrom: bet.baselineFrom, draftRationale: bet.draftRationale });
  else await ctx.store.insertBet(bet);
  await ctx.store.saveMeasurement({
    betId,
    goLiveAt: `${goLiveDay}T00:00:00.000Z`,
    goLivePrecision: 'release_date',
    baselineFrom: measuredFrom,
    windowTo: windowToDay,
    method: result.method,
    updatedAt: now,
  });
  const record: VerdictRecord = {
    betId,
    verdict: result.verdict,
    effect: result.effect,
    lo: result.lo,
    hi: result.hi,
    grade: result.grade,
    gradeReason: result.gradeReason,
    headline: result.headline,
    explanation: result.explanation,
    createdAt: now,
    result,
  };
  await ctx.store.saveVerdict(record);
  await ctx.store.addAudit({
    actor: input.actor,
    action: 'backfill_verdict',
    target: `bet:${betId}`,
    at: now,
    detail: JSON.stringify({ version: release.versionName, verdict: result.verdict, grade: result.grade, scope, components: release.components }),
  });
  return { measured: true, verdict: record };
}

export interface BackfillJobSummary {
  measured: number;
  skipped: number;
  byVerdict: Record<string, number>;
  errors: string[];
}

export interface BackfillJobDetail {
  mode: 'jira' | 'apache' | 'public-dataset';
  releases: HistoryRelease[];
  index: number;
  months: number;
  apacheProjectKey?: string;
  summary: BackfillJobSummary;
}

export function isBackfillDetail(detail: unknown): detail is BackfillJobDetail {
  return Boolean(detail && typeof detail === 'object' && Array.isArray((detail as BackfillJobDetail).releases) && typeof (detail as BackfillJobDetail).index === 'number');
}

function jiraBackfillProvider(ctx: Ctx, projectKey: string, allComponents: string[]): HistoryProvider {
  const specFor = (components: string[]): MetricSpec => ({
    metricId: 'bug_inflow',
    source: 'builtin',
    projectKey,
    scopeType: 'components',
    scopeValues: components,
    kind: 'count',
  });
  return {
    async seriesFor(components, fromDay, toDay) {
      const spec = specFor(components);
      const cacheId = metricIdFor(projectKey, 'bug_inflow', components, 'backfill');
      return getSeries(ctx, cacheId, spec, fromDay, toDay, { refresh: false });
    },
    async allComponents() {
      return allComponents;
    },
  };
}

async function componentsForVersion(ctx: Ctx, projectKey: string, versionName: string): Promise<string[]> {
  const jql = `project = "${projectKey.replace(/"/g, '\\"')}" AND fixVersion = "${versionName.replace(/"/g, '\\"')}" ORDER BY created ASC`;
  const issues = await ctx.jira.searchIssues(jql, { fields: ['components'], maxResults: 300 });
  const set = new Set<string>();
  for (const issue of issues) for (const c of issue.fields.components ?? []) if (c.name) set.add(c.name);
  return [...set];
}

/**
 * F1 — Backfill on install: find the last months of released versions in the site's Jira projects,
 * treat each release as a historical bug-inflow bet, and queue resumable chunks to measure them.
 */
export async function startBackfillJob(ctx: Ctx, opts: { projectKeys?: string[]; months?: number } = {}): Promise<JobRecord> {
  const months = Math.min(12, Math.max(1, opts.months ?? BACKFILL_MONTHS));
  const todayDay = ctx.now().toISOString().slice(0, 10);
  const fromDay = addDays(todayDay, -Math.round(months * 30.44));
  let projectKeys = opts.projectKeys?.filter(Boolean) ?? [];
  if (projectKeys.length === 0) {
    const projects = await ctx.jira.listProjects();
    projectKeys = projects.map((p) => p.key);
  }
  const releases: HistoryRelease[] = [];
  for (const projectKey of projectKeys) {
    let versions: { id: string; name: string; released: boolean; releaseDate?: string }[] = [];
    try {
      versions = await ctx.jira.getProjectVersions(projectKey);
    } catch {
      continue;
    }
    const candidates = versions
      .filter((v) => v.released && typeof v.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.releaseDate))
      .filter((v) => {
        const day = v.releaseDate!.slice(0, 10);
        return day >= fromDay && todayDay > addDays(day, BACKFILL_WINDOW_DAYS - 1);
      })
      .sort((a, b) => b.releaseDate!.localeCompare(a.releaseDate!))
      .slice(0, BACKFILL_MAX_RELEASES_PER_PROJECT);
    for (const v of candidates) {
      try {
        const components = await componentsForVersion(ctx, projectKey, v.name);
        if (!components.length) continue;
        releases.push({
          storeProjectKey: projectKey,
          jiraProjectKey: projectKey,
          versionId: String(v.id),
          versionName: v.name,
          releaseDate: v.releaseDate!.slice(0, 10),
          components,
        });
      } catch {
        // Skip a version whose issues cannot be read.
      }
    }
  }
  const now = ctx.now().toISOString();
  const job: JobRecord = {
    id: `backfill-${randomUUID()}`,
    kind: 'backfill',
    status: 'queued',
    total: releases.length,
    done: 0,
    cursor: '0',
    error: null,
    createdAt: now,
    updatedAt: now,
    detail: { mode: 'jira', releases, index: 0, months, summary: { measured: 0, skipped: 0, byVerdict: {}, errors: [] } } as unknown as Record<string, unknown>,
  };
  await ctx.store.saveJob(job);
  if (releases.length > 0) {
    await ctx.enqueue('afterward-backfill', { jobId: job.id });
  } else {
    await ctx.store.saveJob({ ...job, status: 'done', detail: { ...job.detail, note: 'No released versions with components and a closed 28-day window were found in the selected projects.' } });
  }
  return job;
}

/** Queue consumer: measure the next chunk of a backfill job and re-enqueue itself while work remains. */
export async function runBackfillChunk(ctx: Ctx, jobId: string, maxPerRun = BACKFILL_CHUNK_SIZE): Promise<JobRecord> {
  const job = await ctx.store.getJob(jobId);
  if (!job) throw new Error(`Backfill job ${jobId} not found.`);
  if (job.status === 'done' || job.status === 'failed') return job;
  if (!isBackfillDetail(job.detail)) {
    const failed: JobRecord = { ...job, status: 'failed', error: 'Job detail is not a backfill plan.', updatedAt: ctx.now().toISOString() };
    await ctx.store.saveJob(failed);
    return failed;
  }
  if (job.detail.mode !== 'jira') return job; // Apache and Public Jira Dataset jobs are processed by their own importers
  const detail: BackfillJobDetail = structuredClone(job.detail);
  const startedAt = ctx.now().toISOString();
  await ctx.store.saveJob({ ...job, status: 'running', updatedAt: startedAt });

  const projectComponents = new Map<string, string[]>();
  let processed = 0;
  try {
    while (detail.index < detail.releases.length && processed < maxPerRun) {
      const release = detail.releases[detail.index]!;
      let comps = projectComponents.get(release.jiraProjectKey);
      if (!comps) {
        const project = await ctx.jira.getProject(release.jiraProjectKey).catch(() => undefined);
        comps = project?.components ?? [];
        projectComponents.set(release.jiraProjectKey, comps);
      }
      try {
        const provider = jiraBackfillProvider(ctx, release.jiraProjectKey, comps);
        const betId = `backfill:${release.jiraProjectKey}:${release.versionId}`;
        const outcome = await measureHistoryRelease(ctx, {
          betId,
          release,
          epicKey: `${release.jiraProjectKey} ${release.versionName}`,
          epicSummary: `${release.jiraProjectKey} ${release.versionName} (released ${release.releaseDate})`,
          provider,
          actor: 'afterward:backfill',
          margin: ctx.settings.historyMargin,
          degradeReason: 'Backfilled from Jira release history: go-live is the release date and no graph confounder sweep was available',
          rationale: `Backfilled from real Jira release history: version "${release.versionName}" released ${release.releaseDate}, scoped to the components ${release.components.join(', ')}. Guardrail: a release should not raise bug reports by more than ${Math.round(BACKFILL_DELTA * 100)}% within ${BACKFILL_WINDOW_DAYS} days. No target is invented for a release that was not bet on.`,
        });
        if (outcome.measured) {
          detail.summary.measured += 1;
          const v = outcome.verdict.verdict;
          detail.summary.byVerdict[v] = (detail.summary.byVerdict[v] ?? 0) + 1;
        } else {
          detail.summary.skipped += 1;
        }
      } catch (err) {
        detail.summary.errors.push(`${release.jiraProjectKey} ${release.versionName}: ${err instanceof Error ? err.message : String(err)}`);
      }
      detail.index += 1;
      processed += 1;
    }
  } catch (err) {
    const failed: JobRecord = {
      ...job,
      status: 'failed',
      done: detail.index,
      cursor: String(detail.index),
      error: err instanceof Error ? err.message : String(err),
      detail: detail as unknown as Record<string, unknown>,
      updatedAt: ctx.now().toISOString(),
    };
    await ctx.store.saveJob(failed);
    return failed;
  }

  const more = detail.index < detail.releases.length;
  const updated: JobRecord = {
    ...job,
    status: more ? 'queued' : 'done',
    done: detail.index,
    cursor: String(detail.index),
    detail: detail as unknown as Record<string, unknown>,
    updatedAt: ctx.now().toISOString(),
  };
  await ctx.store.saveJob(updated);
  if (more) await ctx.enqueue('afterward-backfill', { jobId: job.id });
  return updated;
}
