import {
  addDays,
  baselineLength,
  computeVerdict,
  daysBetween,
  estimateProgress,
  type CohortArm,
  type ConfounderCandidate,
  type ControlSeries,
  type FlagCohortInput,
  type GuardrailInput,
  type MeasurementInput,
  type SeriesPoint,
  type VerdictResult,
} from '../../engine';
import { BUILTIN_METRICS, type BuiltinMetricId } from './metrics/catalog';
import { fillDays, getSeries, metricIdFor, type MetricSpec } from './metrics/fetch';
import { degradeVerdict, proposalForVerdict, type ProgressInfo } from './measure-utils';
import { writeOutcomeReport } from './connectors/outcome-reports';
import { readConfounders, readFootprint, readWhoCares, type ChangeFootprint, type WhoCares } from './graph/service';
import type { Ctx } from './ports';
import type { BetRecord, ConfounderRecord, MeasurementRecord, VerdictRecord } from './storage/types';

export type MeasureOutcome =
  | { state: 'waiting'; bet: BetRecord; reason: string }
  | { state: 'measuring'; bet: BetRecord; progress: ProgressInfo }
  | { state: 'closed'; bet: BetRecord; verdict: VerdictRecord; notes: string[] }
  | { state: 'not_applicable'; bet: BetRecord; reason: string };

export const ISSUE_PROPERTY_KEY = 'afterward-bet';

function specForBet(bet: BetRecord, extra?: { components?: string[]; scopeOverride?: string[] }): MetricSpec {
  const event = typeof bet.sourceQuery?.event === 'string' ? bet.sourceQuery.event : bet.source === 'posthog' ? bet.metricId.replace(/^posthog:/, '') : undefined;
  const scopeOverride = extra?.scopeOverride;
  return {
    metricId: bet.source === 'posthog' ? `posthog:${event}` : bet.metricId,
    source: bet.source === 'posthog' ? 'posthog' : 'builtin',
    projectKey: bet.projectKey,
    scopeType: bet.scopeType,
    scopeValues: scopeOverride ?? bet.scopeValues,
    event,
    extraComponents: extra?.components,
    kind: bet.metricKind,
  };
}

/** Comparison components in the same project that our change did not touch. */
export function controlComponentsFor(projectComponents: readonly string[], touched: readonly string[], scope: readonly string[], max = 3): string[] {
  const excluded = new Set([...touched, ...scope].map((c) => c.toLowerCase()));
  return projectComponents.filter((c) => !excluded.has(c.toLowerCase())).slice(0, max);
}

async function fetchControls(
  ctx: Pick<Ctx, 'store' | 'jira' | 'posthog' | 'settings'>,
  bet: BetRecord,
  components: string[],
  fromDay: string,
  toDay: string,
  cacheSuffix: string,
  refresh: boolean,
): Promise<ControlSeries[]> {
  if (bet.source !== 'builtin' || components.length === 0) return [];
  const out: ControlSeries[] = [];
  for (const component of components) {
    try {
      const metricId = bet.metricId;
      const componentScoped = BUILTIN_METRICS[metricId as BuiltinMetricId]?.scopeType === 'components';
      const spec: MetricSpec = componentScoped
        ? specForBet(bet, { scopeOverride: [component] })
        : specForBet(bet, { components: [component] });
      const cacheId = metricIdFor(bet.projectKey, spec.metricId, spec.scopeValues, `${cacheSuffix}:${component}`);
      const points = await getSeries(ctx, cacheId, spec, fromDay, toDay, { refresh });
      out.push({ id: `control:${component}`, name: component, points });
    } catch {
      // A control that cannot be read is skipped; the engine falls back to ITS if no controls remain.
    }
  }
  return out;
}

async function resolveGuardrails(
  ctx: Pick<Ctx, 'store' | 'jira' | 'posthog' | 'settings'>,
  bet: BetRecord,
  footprint: ChangeFootprint,
  controlComponents: string[],
  fromDay: string,
  toDay: string,
): Promise<{ guardrails: GuardrailInput[]; warnings: string[] }> {
  const guardrails: GuardrailInput[] = [];
  const warnings: string[] = [];
  for (const def of bet.guardrails ?? []) {
    const meta = BUILTIN_METRICS[def.id as BuiltinMetricId];
    if (!meta) {
      warnings.push(`Guardrail ${def.id} could not be resolved to a built-in metric, so it was not checked.`);
      continue;
    }
    try {
      const scopeValues = meta.scopeType === 'components'
        ? bet.scopeValues.length ? bet.scopeValues : footprint.components
        : bet.scopeValues;
      const spec: MetricSpec = { metricId: meta.id, source: 'builtin', projectKey: bet.projectKey, scopeType: meta.scopeType, scopeValues, kind: meta.kind };
      const cacheId = metricIdFor(bet.projectKey, meta.id, scopeValues, 'guardrail');
      const points = await getSeries(ctx, cacheId, spec, fromDay, toDay, { refresh: true });
      // A guardrail we cannot read is not checked, and the verdict says so. We never invent a pass.
      if (!points.length || !points.some((p) => p.value > 0)) {
        warnings.push(`Guardrail "${def.name || meta.name.toLowerCase()}" has no data in this period, so it was not checked.`);
        continue;
      }
      const controls: ControlSeries[] = [];
      for (const component of controlComponents) {
        try {
          const cSpec: MetricSpec = meta.scopeType === 'components'
            ? { ...spec, scopeValues: [component] }
            : { ...spec, extraComponents: [component] };
          const cId = metricIdFor(bet.projectKey, meta.id, cSpec.scopeValues, `guardrail:control:${component}`);
          controls.push({ id: `control:${component}`, name: component, points: await getSeries(ctx, cId, cSpec, fromDay, toDay, { refresh: true }) });
        } catch {
          // Skip this control.
        }
      }
      guardrails.push({ id: def.id, name: def.name || meta.name.toLowerCase(), worseDirection: def.worseDirection, margin: def.margin, kind: def.kind, points, controls });
    } catch (err) {
      warnings.push(`Guardrail "${def.name || def.id}" could not be read (${err instanceof Error ? err.message : String(err)}), so it was not checked.`);
    }
  }
  return { guardrails, warnings };
}

async function fetchCohort(
  ctx: Pick<Ctx, 'posthog' | 'settings'>,
  bet: BetRecord,
  flagKey: string,
  fromDay: string,
  toDay: string,
): Promise<FlagCohortInput | null> {
  if (!ctx.posthog) return null;
  const event = typeof bet.sourceQuery?.event === 'string' ? bet.sourceQuery.event : undefined;
  if (!event) return null;
  try {
    const c = await ctx.posthog.cohort(flagKey, event, fromDay, toDay);
    const arm = (a: { users: number; conversions?: number }): CohortArm => ({ users: a.users, conversions: a.conversions ?? 0 });
    return { flagKey, metricKind: 'proportion', exposed: arm(c.exposed), control: arm(c.control) };
  } catch {
    return null;
  }
}

function confounderRecords(betId: string, result: VerdictResult): ConfounderRecord[] {
  return result.confounders.map((c) => ({
    betId,
    ref: c.ref,
    kind: c.kind,
    title: c.title,
    url: c.url ?? null,
    at: c.at,
    overlap: c.overlap,
    proximity: c.proximity,
    score: c.score,
  }));
}

function verdictRecord(betId: string, result: VerdictResult, createdAt: string): VerdictRecord {
  return {
    betId,
    verdict: result.verdict,
    effect: result.effect,
    lo: result.lo,
    hi: result.hi,
    grade: result.grade,
    gradeReason: result.gradeReason,
    headline: result.headline,
    explanation: result.explanation,
    createdAt,
    result,
  };
}

function verdictComment(bet: BetRecord, result: VerdictResult, proposalTitle: string): string {
  return [
    `Afterward verdict for ${bet.epicKey}: ${result.headline}`,
    '',
    result.explanation,
    '',
    `Bet: ${bet.metricName} ${bet.direction === 'increase' ? 'up' : 'down'} ${Math.round(bet.delta * 100)}% within ${bet.windowDays} days (accepted ${bet.acceptedAt ?? bet.createdAt}).`,
    `Method: ${result.method}; baseline ${result.counterfactual.baselineDays} days, window ${result.windowFrom} to ${result.windowTo}.`,
    `Next step (needs a human to approve): ${proposalTitle}`,
  ].join('\n');
}

/**
 * The daily measurement job for one accepted bet.
 *
 * 1. Reads Q1 for real go-live (production deployment, release date as fallback).
 * 2. While the window is open: updates status, stores progress for the badge.
 * 3. When the window has closed in real calendar time: reads the real series, control series,
 *    guardrails, flag cohorts and Q2 confounders, runs the deterministic engine, stores the verdict,
 *    writes it back to Jira, the graph (C1) and routes it to the goal owner.
 *
 * No clock overrides: a verdict is only produced once today (UTC) is past the window end.
 */
export async function measureBet(ctx: Ctx, betId: string): Promise<MeasureOutcome> {
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error(`Bet ${betId} not found.`);
  if (bet.status === 'closed') {
    const verdict = await ctx.store.getVerdict(betId);
    if (verdict) return { state: 'closed', bet, verdict, notes: [] };
    return { state: 'not_applicable', bet, reason: 'The bet is closed but has no recorded verdict.' };
  }
  if (!['accepted', 'measuring'].includes(bet.status)) {
    return { state: 'not_applicable', bet, reason: `Bet status is ${bet.status}; only accepted bets are measured.` };
  }

  const nowDate = ctx.now();
  const now = nowDate.toISOString();
  const todayDay = now.slice(0, 10);
  const footprint = await withFlagStart(ctx, bet, await readFootprint(ctx, bet.epicKey));
  if (!footprint.goLiveAt || !footprint.goLivePrecision) {
    return { state: 'waiting', bet, reason: footprint.goLiveNote || 'No production deployment or release date has been found yet.' };
  }

  const goLiveAt = footprint.goLiveAt;
  const goLiveDay = goLiveAt.slice(0, 10);
  const baselineDays = baselineLength(bet.windowDays);
  const baselineFromDay = addDays(goLiveDay, -baselineDays);
  const windowFromDay = goLiveDay;
  const windowToDay = addDays(goLiveDay, bet.windowDays - 1);
  const windowClosed = todayDay > windowToDay;

  if (!windowClosed) {
    const elapsed = Math.max(1, Math.min(bet.windowDays, daysBetween(goLiveDay, todayDay) + 1));
    let effect: number | null = null;
    try {
      const spec = specForBet(bet);
      const cacheId = metricIdFor(bet.projectKey, spec.metricId, bet.scopeValues, 'progress');
      const raw = await getSeries(ctx, cacheId, spec, baselineFromDay, windowToDay, { refresh: true });
      const filled = fillDays(raw, baselineFromDay, windowToDay, bet.metricKind);
      const prog = estimateProgress({ betGoLiveDay: goLiveDay, windowDays: bet.windowDays, baselineDays, points: filled }, elapsed);
      effect = prog.effect;
    } catch {
      effect = null;
    }
    const progress: ProgressInfo = { day: elapsed, windowDays: bet.windowDays, effect };
    await ctx.store.updateBet(betId, {
      status: 'measuring',
      goLiveAt,
      goLivePrecision: footprint.goLivePrecision,
      goLiveSource: footprint.goLiveSource,
      baselineFrom: baselineFromDay,
      windowFrom: windowFromDay,
      windowTo: windowToDay,
      progress,
    });
    const m: MeasurementRecord = {
      betId,
      goLiveAt,
      goLivePrecision: footprint.goLivePrecision,
      baselineFrom: baselineFromDay,
      windowTo: windowToDay,
      method: 'in_progress',
      updatedAt: now,
    };
    await ctx.store.saveMeasurement(m);
    return { state: 'measuring', bet: (await ctx.store.getBet(betId))!, progress };
  }

  // ---- Window has closed in real time: compute the verdict from real data.
  const notes: string[] = [];
  const primarySpec = specForBet(bet);
  const primaryCacheId = metricIdFor(bet.projectKey, primarySpec.metricId, bet.scopeValues, 'primary');
  const primaryPoints = await getSeries(ctx, primaryCacheId, primarySpec, baselineFromDay, windowToDay, { refresh: true });

  const project = await ctx.jira.getProject(bet.projectKey).catch(() => undefined);
  const controlComponents = controlComponentsFor(project?.components ?? [], footprint.components, bet.scopeValues, 3);
  const controls = await fetchControls(ctx, bet, controlComponents, baselineFromDay, windowToDay, 'control', false);
  if (controls.length === 0) notes.push('No usable control series were found, so the counterfactual uses interrupted time series on the metric’s own baseline.');

  const guard = await resolveGuardrails(ctx, bet, footprint, controlComponents, baselineFromDay, windowToDay);
  notes.push(...guard.warnings);

  const confounders = await readConfounders(ctx, footprint, goLiveDay, windowDaysOf(bet));
  const whoCares: WhoCares = await readWhoCares(ctx, footprint);

  // Flag cohort mode: when a PostHog flag is linked, compare flag-on vs flag-off users.
  let cohort: FlagCohortInput | undefined;
  let flagKey: string | null = bet.flagKey;
  let cohortWarning: string | null = null;
  if (bet.source === 'posthog') {
    let resolvedFlag = flagKey ?? footprint.flags[0]?.key ?? null;
    if (!resolvedFlag && ctx.posthog) {
      // Fall back to a PostHog flag whose key/name appears on the epic text.
      try {
        const regex = /\b[a-z][a-z0-9_]{2,}\b/gi;
        const words = new Set((`${bet.epicSummary} ${bet.epicKey}`.match(regex) ?? []).map((w) => w.toLowerCase()));
        const flags = await ctx.posthog.listFlags();
        const match = flags.find((f) => words.has(f.key.toLowerCase()));
        if (match) resolvedFlag = match.key;
      } catch {
        resolvedFlag = null;
      }
    }
    if (resolvedFlag) {
      flagKey = resolvedFlag;
      cohort = await fetchCohort(ctx, bet, resolvedFlag, goLiveDay, windowToDay) ?? undefined;
      if (!cohort) cohortWarning = `PostHog flag "${resolvedFlag}" is linked, but cohort data could not be read; the verdict uses the time series instead.`;
    }
  }

  const input: MeasurementInput = {
    bet: {
      id: bet.id,
      metricId: bet.metricId,
      metricName: bet.metricName,
      kind: bet.metricKind,
      delta: bet.delta,
      direction: bet.direction,
      windowDays: bet.windowDays,
      goLiveDay,
    },
    points: primaryPoints,
    controls,
    guardrails: guard.guardrails,
    confounders: confounders.candidates,
    cohort,
    goLivePrecision: footprint.goLivePrecision,
    baselineDays,
  };
  let result: VerdictResult;
  try {
    result = computeVerdict(input);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      state: 'not_applicable',
      bet: (await ctx.store.getBet(betId))!,
      reason: `The measurements exist but the deterministic engine could not form a verdict (${reason}). No verdict was recorded.`,
    };
  }

  // §4.4 — every graph read has a REST fallback; using it lowers the grade and shows why.
  // A flag test compares two groups of visitors from a known start time. Graph reads are not an input
  // to that result, so a graph fallback is noted but does not lower its confidence.
  const graphIsInput = !(result.cohort.used && result.goLivePrecision === 'flag_activation');
  const graphReasons: string[] = [];
  const degradationReasons: string[] = [];
  if (footprint.degraded && footprint.degradedReason) graphReasons.push(footprint.degradedReason);
  if (confounders.degraded && confounders.degradedReason) graphReasons.push(confounders.degradedReason);
  if (whoCares.degraded && whoCares.degradedReason) graphReasons.push(whoCares.degradedReason);
  if (graphIsInput) degradationReasons.push(...graphReasons);
  else notes.push(...graphReasons);
  if (cohortWarning) degradationReasons.push(cohortWarning);
  for (const w of guard.warnings) degradationReasons.push(w);
  if (degradationReasons.length) {
    result = degradeVerdict(result, [...new Set(degradationReasons)].join('; '));
  }

  const proposal = proposalForVerdict(bet, result);
  const closedAt = now;

  await ctx.store.updateBet(betId, {
    status: 'closed',
    goLiveAt,
    goLivePrecision: footprint.goLivePrecision,
    goLiveSource: footprint.goLiveSource,
    baselineFrom: baselineFromDay,
    windowFrom: windowFromDay,
    windowTo: windowToDay,
    flagKey,
    cohortMetricKind: cohort ? 'proportion' : null,
    progress: null,
  });
  await ctx.store.saveMeasurement({
    betId,
    goLiveAt,
    goLivePrecision: footprint.goLivePrecision,
    baselineFrom: baselineFromDay,
    windowTo: windowToDay,
    method: result.method,
    updatedAt: now,
  });
  const vRecord = verdictRecord(betId, result, closedAt);
  await ctx.store.saveVerdict(vRecord);
  await ctx.store.replaceConfounders(betId, confounderRecords(betId, result));
  const closedBet = (await ctx.store.getBet(betId))!;

  await ctx.store.addAudit({
    actor: ctx.actor,
    action: 'verdict_recorded',
    target: `bet:${betId}`,
    at: now,
    detail: JSON.stringify({ epicKey: bet.epicKey, verdict: result.verdict, grade: result.grade, effect: result.effect, method: result.method, goLivePrecision: footprint.goLivePrecision, degraded: degradationReasons.length > 0 }),
  });

  // ---- Write-back to Jira: issue property for the badge + comment to watchers (mentions goal owner).
  const propertyValue = {
    betId,
    status: 'closed',
    verdict: result.verdict,
    headline: result.headline,
    grade: result.grade,
    effect: result.effect,
    lo: result.lo,
    hi: result.hi,
    metricName: bet.metricName,
    windowFrom: windowFromDay,
    windowTo: windowToDay,
    goLivePrecision: footprint.goLivePrecision,
    explanation: result.explanation,
    updatedAt: now,
  };
  try {
    await ctx.jira.setIssueProperty(bet.epicKey, ISSUE_PROPERTY_KEY, propertyValue);
  } catch (err) {
    notes.push(`Could not store the Jira issue property: ${err instanceof Error ? err.message : String(err)}`);
    await ctx.store.addAudit({ actor: ctx.actor, action: 'writeback_failed', target: `jira-property:${bet.epicKey}`, at: now, detail: notes[notes.length - 1] });
  }
  try {
    const mentionIds = whoCares.mentionAccountIds.filter((id) => typeof id === 'string' && id.length > 0);
    await ctx.jira.addComment(bet.epicKey, verdictComment(closedBet, result, `${proposal.title} — ${proposal.detail}`), mentionIds);
  } catch (err) {
    notes.push(`Could not comment on ${bet.epicKey}: ${err instanceof Error ? err.message : String(err)}`);
    await ctx.store.addAudit({ actor: ctx.actor, action: 'writeback_failed', target: `jira-comment:${bet.epicKey}`, at: now, detail: notes[notes.length - 1] });
  }

  // ---- F11: outcome report into Teamwork Graph via connector C1.
  try {
    const epicUrl = footprint.workItems.find((w) => w.key === bet.epicKey)?.url ?? null;
    const report = await writeOutcomeReport(ctx, { bet: closedBet, verdict: vRecord, footprint, whoCares, epicUrl });
    if (report.written) {
      await ctx.store.addAudit({ actor: ctx.actor, action: 'outcome_report_written', target: `graph:${report.externalId}`, at: now, detail: 'Outcome report written to Teamwork Graph.' });
    } else {
      notes.push(`Outcome report not written: ${report.reason}`);
      await ctx.store.addAudit({ actor: ctx.actor, action: 'outcome_report_skipped', target: `bet:${betId}`, at: now, detail: report.reason ?? 'Unknown reason' });
    }
  } catch (err) {
    notes.push(`Outcome report write failed: ${err instanceof Error ? err.message : String(err)}`);
    await ctx.store.addAudit({ actor: ctx.actor, action: 'outcome_report_failed', target: `bet:${betId}`, at: now, detail: notes[notes.length - 1] });
  }

  return { state: 'closed', bet: closedBet, verdict: vRecord, notes };
}

/**
 * For a flag bet, visitors start seeing the change when the flag is switched on, so that moment is the
 * true start. The release must have happened too: without one, the footprint is returned unchanged.
 */
export async function withFlagStart(ctx: Pick<Ctx, 'posthog'>, bet: BetRecord, footprint: ChangeFootprint): Promise<ChangeFootprint> {
  if (!bet.flagKey || !ctx.posthog || !footprint.goLiveAt) return footprint;
  // The change history needs an extra PostHog permission. Without it, the first visitor placed in the
  // test marks the start just as exactly: nobody could have been affected before then.
  const switchedOn = await ctx.posthog.flagActivatedAt(bet.flagKey).catch(() => null);
  const at = switchedOn ?? (await ctx.posthog.firstExposureAt(bet.flagKey).catch(() => null));
  if (!at) return footprint;
  return {
    ...footprint,
    goLiveAt: at,
    goLivePrecision: 'flag_activation',
    goLiveSource: switchedOn ? 'PostHog flag switched on' : 'first visitor in the PostHog flag test',
    goLiveNote: switchedOn
      ? `The window starts when the PostHog flag "${bet.flagKey}" was switched on.`
      : `The window starts when the first visitor was placed in the PostHog flag test "${bet.flagKey}".`,
  };
}

function windowDaysOf(bet: BetRecord): number {
  return bet.windowDays;
}

/** Resolve whether an accepted/measuring bet should open its window based on real go-live data. */
export async function goLivePreview(ctx: Pick<Ctx, 'graph' | 'jira' | 'settings' | 'posthog'>, bet: BetRecord): Promise<{ goLiveAt: string | null; precision: 'deployment' | 'flag_activation' | 'release_date' | null; note: string }> {
  const fp = await withFlagStart(ctx, bet, await readFootprint(ctx, bet.epicKey));
  return { goLiveAt: fp.goLiveAt, precision: fp.goLivePrecision, note: fp.goLiveNote };
}

export type { ConfounderCandidate, SeriesPoint, WhoCares };
