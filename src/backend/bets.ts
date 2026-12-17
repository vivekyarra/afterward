import { randomUUID } from 'node:crypto';
import {
  addDays,
  baselineLength,
  checkCohortMeasurability,
  checkMeasurability,
  type Direction,
  type GuardrailInput,
  type MeasurabilityResult,
  type MetricKind,
  type SeriesPoint,
} from '../../engine';
import { BUILTIN_METRICS, alternativesFor, type BuiltinMetricId } from './metrics/catalog';
import { chooseControls, getSeries, metricIdFor, type MetricSpec } from './metrics/fetch';
import type { Ctx } from './ports';
import type { BetRecord, BetStatus, VerdictRecord } from './storage/types';

export const DRAFT_BASELINE_DAYS = 56;

export interface FlagPlan {
  flagKey: string;
  /** Planned unique visitors across both arms. */
  expectedUsers: number | null;
  /** Assumed conversion rate without the change, 0-1. */
  baselineRate: number | null;
}

export interface DraftPlan {
  metricId: string;
  metricName: string;
  metricKind: MetricKind;
  source: 'builtin' | 'posthog';
  scopeType: string;
  scopeValues: string[];
  event?: string;
  /** PostHog flag named on the epic, with its planning numbers. Enables flag cohort mode. */
  flag?: FlagPlan;
  delta: number;
  direction: Direction;
  windowDays: number;
  guardrailIds: string[];
  rationale: string;
}

export interface MeasurabilityReport extends MeasurabilityResult {
  metricId: string;
  metricName: string;
  baselineFrom: string;
  baselineTo: string;
  delta: number;
}

export interface DraftResult {
  bet: BetRecord;
  measurability: MeasurabilityReport;
  suggestedAlternative: MeasurabilityResult['suggestedAlternative'];
  precedents: Precedent[];
  degraded: boolean;
  degradedReason: string | null;
}

export interface Precedent {
  betId: string;
  epicKey: string;
  epicSummary: string;
  metricName: string;
  verdict: string;
  headline: string;
  explanation: string;
  grade: string;
  effect: number | null;
  closedAt: string;
  similarity: number;
}

/** Plain text from a Jira description (ADF JSON or string). */
export function descriptionText(description: unknown): string {
  if (typeof description === 'string') return description;
  if (description && typeof description === 'object') {
    const parts: string[] = [];
    const walk = (node: unknown) => {
      if (typeof node === 'string') {
        parts.push(node);
        return;
      }
      if (Array.isArray(node)) {
        for (const n of node) walk(n);
        return;
      }
      if (node && typeof node === 'object') {
        const obj = node as Record<string, unknown>;
        if (typeof obj.text === 'string') parts.push(obj.text);
        if (obj.content) walk(obj.content);
      }
    };
    walk(description);
    return parts.join(' ');
  }
  return '';
}

const POSTHOG_MARKERS = [
  /posthog\s+(?:event|metric)\s*[:=]\s*([A-Za-z0-9_.$-]+)/i,
  /\bposthog:([A-Za-z0-9_.$-]+)/i,
  /\[\[posthog:([A-Za-z0-9_.$-]+)\]\]/i,
  /posthog\s+event\s+"([^"]+)"/i,
];

function postHogEventIn(text: string): string | null {
  for (const re of POSTHOG_MARKERS) {
    const m = text.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

const numberIn = (text: string, re: RegExp): number | null => {
  const m = text.match(re);
  return m?.[1] ? Number(m[1].replace(/,/g, '')) : null;
};

/**
 * Optional bet terms written on the epic for a PostHog bet:
 *   "PostHog flag: <key>", "Target: +56%", "Window: 6 days",
 *   "Planned visitors: 120", "Planning baseline: 50%".
 */
export function posthogTermsIn(text: string): { flag: FlagPlan | null; delta: number | null; windowDays: number | null; direction: Direction | null } {
  const flagKey = text.match(/posthog\s+(?:feature\s+)?flag\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9_-]*)/i)?.[1] ?? null;
  const target = text.match(/\btarget\s*[:=]\s*([+\-\u2212]?)\s*(\d+(?:\.\d+)?)\s*%/i);
  const windowDays = numberIn(text, /\bwindow\s*[:=]\s*(\d{1,3})\s*days?/i);
  const rate = numberIn(text, /\bplanning baseline\s*[:=]\s*(\d+(?:\.\d+)?)\s*%/i);
  return {
    flag: flagKey
      ? { flagKey, expectedUsers: numberIn(text, /\bplanned visitors\s*[:=]\s*([\d,]+)/i), baselineRate: rate === null ? null : rate / 100 }
      : null,
    delta: target && Number(target[2]) > 0 ? Number(target[2]) / 100 : null,
    windowDays: windowDays && windowDays <= 180 ? windowDays : null,
    direction: target?.[1] === '+' ? 'increase' : target?.[1] ? 'decrease' : null,
  };
}

/** What a PostHog bet stores about its source: the event plus any flag plan. */
function posthogSourceQuery(plan: DraftPlan): Record<string, unknown> {
  return plan.source === 'posthog' ? { event: plan.event, ...(plan.flag ?? {}) } : {};
}

/** Which guardrail metric watches a bet metric. A bug-inflow bet is guarded by reopen rate, etc. */
const GUARDRAIL_METRIC_FOR: Record<string, BuiltinMetricId> = {
  jsm_request_inflow: 'jsm_time_to_resolution',
  bug_inflow: 'reopen_rate',
  reopen_rate: 'bug_inflow',
  cycle_time: 'bug_inflow',
  csat: 'jsm_time_to_resolution',
  jsm_time_to_resolution: 'csat',
};

/** How each guardrail metric gets worse. Guardrails watch for regressions, never improvements. */
const GUARDRAIL_DIRECTIONS: Record<string, { worseDirection: Direction; margin: number; kind: MetricKind }> = {
  jsm_time_to_resolution: { worseDirection: 'increase', margin: 0.05, kind: 'continuous' },
  reopen_rate: { worseDirection: 'increase', margin: 0.05, kind: 'count' },
  bug_inflow: { worseDirection: 'increase', margin: 0.05, kind: 'count' },
  csat: { worseDirection: 'decrease', margin: 0.05, kind: 'continuous' },
};

function guardrailIdFor(metricId: string): BuiltinMetricId | null {
  return GUARDRAIL_METRIC_FOR[metricId] ?? null;
}

function guardrailFor(metricId: string): { id: string; name: string; worseDirection: Direction; margin: number; kind: MetricKind } | null {
  const guardId = guardrailIdFor(metricId);
  if (!guardId) return null;
  const meta = BUILTIN_METRICS[guardId];
  const dir = GUARDRAIL_DIRECTIONS[guardId];
  if (!meta || !dir) return null;
  return { id: guardId, name: meta.name.toLowerCase(), worseDirection: dir.worseDirection, margin: dir.margin, kind: dir.kind };
}

/**
 * Deterministic bet drafting (F2): pick a metric from the epic's text, labels, components and goal,
 * scope it to the epic, and attach a guardrail. No LLM is involved.
 */
export function planDraft(input: { summary: string; description: string; labels: string[]; components: string[] }): DraftPlan {
  const text = `${input.summary} ${input.description}`;
  const lower = text.toLowerCase();
  const labels = input.labels.filter(Boolean);
  const components = input.components.filter(Boolean);

  const posthogEvent = postHogEventIn(text) ?? labels.map((l) => postHogEventIn(l)).find(Boolean) ?? null;
  if (posthogEvent) {
    const terms = posthogTermsIn(text);
    const direction: Direction = terms.direction ?? (/\b(increase|grow|raise|more|lift)\b/.test(lower) ? 'increase' : 'decrease');
    const delta = terms.delta ?? 0.1;
    const windowDays = terms.windowDays ?? 14;
    return {
      metricId: `posthog:${posthogEvent}`,
      metricName: `PostHog event "${posthogEvent}"`,
      metricKind: 'count',
      source: 'posthog',
      scopeType: 'posthog_event',
      scopeValues: ['posthog'],
      event: posthogEvent,
      ...(terms.flag ? { flag: terms.flag } : {}),
      delta,
      direction,
      windowDays,
      guardrailIds: [],
      rationale: `Uses the PostHog event "${posthogEvent}" named on the epic${terms.flag ? `, comparing visitors with and without the flag "${terms.flag.flagKey}"` : ''}. Direction ${direction} by ${Math.round(delta * 100)}% within ${windowDays} days.`,
    };
  }

  let metricId: BuiltinMetricId;
  let scopeType: string;
  let scopeValues: string[];
  let rationale: string;
  if (/\b(csat|satisfaction|survey|rating|nps)\b/.test(lower)) {
    metricId = 'csat';
    scopeType = 'request_types';
    scopeValues = labels.length ? labels : [];
    rationale = 'Epic text mentions satisfaction, so the bet uses CSAT scoped to the epic labels.';
  } else if (/\b(support|ticket|tickets|request|requests|deflect|deflection|portal|help ?desk|contact|wait time|response time|resolution time)\b/.test(lower)) {
    metricId = 'jsm_request_inflow';
    scopeType = 'request_types';
    scopeValues = labels.length ? labels : [];
    rationale = labels.length
      ? `Epic text mentions support demand, so the bet uses JSM request inflow scoped to the labels ${labels.join(', ')}.`
      : 'Epic text mentions support demand, so the bet uses JSM request inflow across the project (add labels to narrow it to a request type).';
  } else if (/\b(cycle time|lead time|throughput|velocity|delivery time|slow|bottleneck|handoff|hand-off)\b/.test(lower)) {
    metricId = 'cycle_time';
    scopeType = 'components';
    scopeValues = components;
    rationale = components.length
      ? `Epic text mentions delivery speed, so the bet uses cycle time for the components ${components.join(', ')}.`
      : 'Epic text mentions delivery speed, so the bet uses cycle time across the project.';
  } else if (/\b(reopen|reopens|reopened|escaped|quality|stability|reliability)\b/.test(lower)) {
    metricId = 'reopen_rate';
    scopeType = 'components';
    scopeValues = components;
    rationale = components.length
      ? `Epic text mentions quality or reopens, so the bet uses reopen rate for the components ${components.join(', ')}.`
      : 'Epic text mentions quality or reopens, so the bet uses reopen rate across the project.';
  } else if (components.length) {
    metricId = 'bug_inflow';
    scopeType = 'components';
    scopeValues = components;
    rationale = `Epic touches the component${components.length === 1 ? '' : 's'} ${components.join(', ')}, so the bet uses bug inflow for ${components.length === 1 ? 'that component' : 'those components'}.`;
  } else {
    metricId = 'jsm_request_inflow';
    scopeType = 'request_types';
    scopeValues = labels.length ? labels : [];
    rationale = 'No components or specific keywords were found, so the default bet is JSM request inflow (the broadest built-in demand signal).';
  }

  const def = BUILTIN_METRICS[metricId];
  const guard = guardrailFor(metricId);
  return {
    metricId,
    metricName: def.name,
    metricKind: def.kind,
    source: 'builtin',
    scopeType,
    scopeValues,
    delta: def.defaultDelta,
    direction: def.defaultDirection,
    windowDays: def.defaultWindowDays,
    guardrailIds: guard ? [guard.id] : [],
    rationale,
  };
}

export function specForPlan(bet: Pick<BetRecord, 'metricId' | 'source' | 'projectKey' | 'scopeType' | 'scopeValues' | 'metricKind' | 'sourceQuery'>, extraComponents?: string[]): MetricSpec {
  const event = typeof bet.sourceQuery?.event === 'string' ? bet.sourceQuery.event : bet.source === 'posthog' ? bet.metricId.replace(/^posthog:/, '') : undefined;
  return {
    metricId: bet.source === 'posthog' ? `posthog:${event}` : bet.metricId,
    source: bet.source === 'posthog' ? 'posthog' : 'builtin',
    projectKey: bet.projectKey,
    scopeType: bet.scopeType,
    scopeValues: bet.scopeValues,
    event,
    extraComponents,
    kind: bet.metricKind,
  };
}

function guardrailDefs(ids: string[]): GuardrailInput[] {
  const out: GuardrailInput[] = [];
  for (const id of ids) {
    const meta = BUILTIN_METRICS[id as BuiltinMetricId];
    const dir = GUARDRAIL_DIRECTIONS[id];
    if (!meta || !dir) continue;
    out.push({ id, name: meta.name.toLowerCase(), worseDirection: dir.worseDirection, margin: dir.margin, kind: dir.kind, points: [], controls: [] });
  }
  return out;
}

async function baselineSeries(
  ctx: Pick<Ctx, 'store' | 'jira' | 'posthog' | 'settings'>,
  betLike: { metricId: string; source: string; projectKey: string; scopeType: string; scopeValues: string[]; metricKind: MetricKind; sourceQuery: Record<string, unknown> },
  fromDay: string,
  toDay: string,
): Promise<SeriesPoint[]> {
  const spec = specForPlan(betLike);
  const cacheId = metricIdFor(betLike.projectKey, betLike.source === 'posthog' ? spec.metricId : spec.metricId, betLike.scopeValues, 'baseline');
  return getSeries(ctx, cacheId, spec, fromDay, toDay, { refresh: false });
}

async function runMeasurability(
  ctx: Pick<Ctx, 'store' | 'jira' | 'posthog' | 'settings' | 'now'>,
  betLike: { metricId: string; metricName: string; source: string; projectKey: string; scopeType: string; scopeValues: string[]; metricKind: MetricKind; sourceQuery: Record<string, unknown> },
  delta: number,
  windowDays: number,
): Promise<{ report: MeasurabilityReport; degraded: boolean; degradedReason: string | null }> {
  const today = ctx.now().toISOString().slice(0, 10);
  const toDay = addDays(today, -1);
  const fromDay = addDays(toDay, -(DRAFT_BASELINE_DAYS - 1));

  // A flag bet compares two groups of visitors, so it is judged on planned traffic, not history.
  const { expectedUsers, baselineRate } = betLike.sourceQuery;
  if (betLike.source === 'posthog' && typeof betLike.sourceQuery.flagKey === 'string' && typeof expectedUsers === 'number' && expectedUsers >= 2 && typeof baselineRate === 'number' && baselineRate > 0 && baselineRate < 1) {
    const result = checkCohortMeasurability({ expectedUsers, baselineRate, delta, windowDays });
    return {
      report: { ...result, metricId: betLike.metricId, metricName: betLike.metricName, baselineFrom: fromDay, baselineTo: toDay, delta },
      degraded: false,
      degradedReason: null,
    };
  }

  let primary: SeriesPoint[];
  try {
    primary = await baselineSeries(ctx, betLike, fromDay, toDay);
  } catch (err) {
    // Without real baseline data we cannot claim measurability either way. Refuse with a reason.
    const message = err instanceof Error ? err.message : String(err);
    const report: MeasurabilityReport = {
      measurable: false,
      mde: Number.POSITIVE_INFINITY,
      targetDelta: delta,
      windowDays,
      baselineDays: baselineLength(windowDays),
      baselineMean: 0,
      baselineSd: 0,
      weeklyAverage: 0,
      smallestWindowDays: null,
      suggestedAlternative: null,
      explanation: `Baseline data could not be read from the metric source (${message}). Connect the source or pick a built-in metric, then try again.`,
      metricId: betLike.metricId,
      metricName: betLike.metricName,
      baselineFrom: fromDay,
      baselineTo: toDay,
      delta,
    };
    return { report, degraded: true, degradedReason: message };
  }

  let alternative: { metricId: string; metricName: string; baseline: SeriesPoint[] } | undefined;
  if (betLike.source === 'builtin') {
    const alts = alternativesFor(betLike.metricId);
    for (const alt of alts) {
      try {
        const altSpec: MetricSpec = {
          metricId: alt.id,
          source: 'builtin',
          projectKey: betLike.projectKey,
          scopeType: alt.scopeType,
          scopeValues: betLike.scopeValues,
          kind: alt.kind,
        };
        const cacheId = metricIdFor(betLike.projectKey, alt.id, betLike.scopeValues, 'alt');
        const series = await getSeries(ctx, cacheId, altSpec, fromDay, toDay, { refresh: false });
        const weekly = series.reduce((a, p) => a + p.value, 0) / Math.max(1, series.length) * 7;
        if (weekly > 0) {
          alternative = { metricId: alt.id, metricName: alt.name, baseline: series };
          break;
        }
      } catch {
        // Try the next alternative.
      }
    }
  }

  const result = checkMeasurability({ baseline: primary, delta, windowDays, kind: betLike.metricKind, alternative });
  const report: MeasurabilityReport = {
    ...result,
    metricId: betLike.metricId,
    metricName: betLike.metricName,
    baselineFrom: fromDay,
    baselineTo: toDay,
    delta,
  };
  return { report, degraded: false, degradedReason: null };
}

function subtractDays(day: string, n: number): string {
  return addDays(day, -n);
}

/** F2 + F3: draft a bet for an epic, run the measurability check, persist it, and return precedents. */
export async function draftBet(ctx: Ctx, epicKey: string): Promise<DraftResult> {
  const epic = await ctx.jira.getIssue(epicKey);
  if (!epic) throw new Error(`Issue ${epicKey} was not found or you do not have permission to view it.`);
  const projectKey = epic.fields.project?.key ?? epicKey.split('-')[0] ?? '';
  if (!projectKey) throw new Error(`Could not determine the project of ${epicKey}.`);

  const existing = await ctx.store.findBetByEpic(epicKey);
  if (existing && ['accepted', 'measuring', 'closed'].includes(existing.status)) {
    throw new Error(`${epicKey} already has a bet in status ${existing.status} (${existing.metricName}).`);
  }

  const labels = Array.isArray(epic.fields.labels) ? epic.fields.labels : [];
  const components = (epic.fields.components ?? []).map((c) => c.name).filter(Boolean);
  const plan = planDraft({
    summary: epic.fields.summary ?? epicKey,
    description: descriptionText(epic.fields.description),
    labels,
    components,
  });
  const now = ctx.now().toISOString();
  const sourceQuery = posthogSourceQuery(plan);
  const betBase = {
    metricId: plan.metricId,
    metricName: plan.metricName,
    source: plan.source,
    projectKey,
    scopeType: plan.scopeType,
    scopeValues: plan.scopeValues,
    metricKind: plan.metricKind,
    sourceQuery,
  };
  const { report, degraded, degradedReason } = await runMeasurability(ctx, betBase, plan.delta, plan.windowDays);
  const guardrails = guardrailDefs(plan.guardrailIds);
  const refusal = report.measurable ? null : report.explanation;
  const autoAccept = !refusal && plan.source === 'builtin' && ctx.settings.autoAcceptBuiltin;
  const status: BetStatus = refusal ? 'refused' : autoAccept ? 'accepted' : 'draft';

  const bet: BetRecord = {
    id: existing?.id ?? randomUUID(),
    epicKey,
    epicId: epic.id,
    projectKey,
    epicSummary: epic.fields.summary ?? epicKey,
    metricId: plan.metricId,
    metricName: plan.metricName,
    metricKind: plan.metricKind,
    scopeType: plan.scopeType,
    scopeValues: plan.scopeValues,
    source: plan.source,
    sourceQuery,
    delta: plan.delta,
    direction: plan.direction,
    windowDays: plan.windowDays,
    guardrails,
    status,
    createdBy: ctx.actor,
    createdAt: existing?.createdAt ?? now,
    acceptedAt: autoAccept ? now : null,
    autoAccepted: autoAccept,
    draftRationale: plan.rationale,
    refusal,
    measurability: report as unknown as Record<string, unknown>,
    goLiveAt: null,
    goLivePrecision: null,
    goLiveSource: null,
    baselineFrom: null,
    windowFrom: null,
    windowTo: null,
    flagKey: plan.flag?.flagKey ?? null,
    cohortMetricKind: null,
    progress: null,
  };
  if (existing) {
    await ctx.store.updateBet(existing.id, {
      projectKey,
      epicId: epic.id,
      epicSummary: bet.epicSummary,
      metricId: bet.metricId,
      metricName: bet.metricName,
      metricKind: bet.metricKind,
      scopeType: bet.scopeType,
      scopeValues: bet.scopeValues,
      source: bet.source,
      sourceQuery: bet.sourceQuery,
      flagKey: bet.flagKey,
      delta: bet.delta,
      direction: bet.direction,
      windowDays: bet.windowDays,
      guardrails: bet.guardrails,
      status: bet.status,
      acceptedAt: bet.acceptedAt,
      autoAccepted: bet.autoAccepted,
      draftRationale: bet.draftRationale,
      refusal: bet.refusal,
      measurability: bet.measurability,
    });
  } else {
    await ctx.store.insertBet(bet);
  }
  await ctx.store.addAudit({
    actor: ctx.actor,
    action: autoAccept ? 'draft_bet_auto_accepted' : refusal ? 'draft_bet_refused' : 'draft_bet',
    target: `bet:${bet.id}`,
    at: now,
    detail: `${epicKey}: ${plan.metricName} — ${status}`,
  });

  const precedents = await findPrecedents(ctx, { epicKey, components, metricId: plan.metricId, limit: 3 });
  return { bet, measurability: report, suggestedAlternative: report.suggestedAlternative, precedents, degraded, degradedReason };
}

export interface ReviseInput {
  windowDays?: number;
  delta?: number;
  metricId?: string;
  direction?: Direction;
}

/** Apply a measurability fix (longer window, smaller effect, or suggested metric) and re-check. */
export async function reviseBet(ctx: Ctx, betId: string, changes: ReviseInput): Promise<DraftResult> {
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error(`Bet ${betId} not found.`);
  if (!['draft', 'refused', 'rejected'].includes(bet.status)) throw new Error(`Bet ${betId} is already ${bet.status} and cannot be revised.`);
  const windowDays = changes.windowDays ?? bet.windowDays;
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 180) throw new Error('windowDays must be an integer between 1 and 180.');
  const delta = changes.delta ?? bet.delta;
  if (!(delta > 0) || delta > 5) throw new Error('delta must be a positive relative effect (e.g. 0.15 for 15%).');
  const direction = changes.direction === 'increase' || changes.direction === 'decrease' ? changes.direction : bet.direction;

  let metricId = bet.metricId;
  let metricName = bet.metricName;
  let metricKind = bet.metricKind;
  let scopeType = bet.scopeType;
  let scopeValues = bet.scopeValues;
  let source = bet.source;
  let sourceQuery = bet.sourceQuery;
  let guardrails = bet.guardrails;
  if (changes.metricId && changes.metricId !== bet.metricId) {
    const def = BUILTIN_METRICS[changes.metricId as BuiltinMetricId];
    if (!def) throw new Error(`Unknown built-in metric: ${changes.metricId}`);
    metricId = def.id;
    metricName = def.name;
    metricKind = def.kind;
    source = 'builtin';
    sourceQuery = {};
    scopeType = def.scopeType;
    // Keep components for component-scoped metrics; keep labels/empty for request-type metrics.
    scopeValues = def.scopeType === 'components' ? (await componentScopeFor(ctx, bet)) : (await requestScopeFor(ctx, bet));
    guardrails = guardrailDefs(guardrailIdFor(def.id) ? [guardrailIdFor(def.id)!] : []);
  }

  const { report, degraded, degradedReason } = await runMeasurability(
    ctx,
    { metricId, metricName, source, projectKey: bet.projectKey, scopeType, scopeValues, metricKind, sourceQuery },
    delta,
    windowDays,
  );
  const refusal = report.measurable ? null : report.explanation;
  const autoAccept = !refusal && source === 'builtin' && ctx.settings.autoAcceptBuiltin;
  const now = ctx.now().toISOString();
  const patch: Partial<BetRecord> = {
    windowDays,
    delta,
    direction,
    metricId,
    metricName,
    metricKind,
    scopeType,
    scopeValues,
    source,
    sourceQuery,
    flagKey: source === 'posthog' ? bet.flagKey : null,
    guardrails,
    measurability: report as unknown as Record<string, unknown>,
    refusal,
    status: refusal ? 'refused' : autoAccept ? 'accepted' : 'draft',
    autoAccepted: autoAccept,
    acceptedAt: autoAccept ? now : null,
    ...(changes.direction ? { direction: changes.direction } : {}),
  };
  await ctx.store.updateBet(betId, patch);
  await ctx.store.addAudit({ actor: ctx.actor, action: 'revise_bet', target: `bet:${betId}`, at: now, detail: `${metricName}, window ${windowDays}d, delta ${delta}` });
  const updated = (await ctx.store.getBet(betId))!;
  const epic = await ctx.jira.getIssue(bet.epicKey).catch(() => undefined);
  const precedents = await findPrecedents(ctx, {
    epicKey: bet.epicKey,
    components: (epic?.fields.components ?? []).map((c) => c.name),
    metricId,
    limit: 3,
  });
  return { bet: updated, measurability: report, suggestedAlternative: report.suggestedAlternative, precedents, degraded, degradedReason };
}

async function componentScopeFor(ctx: Ctx, bet: BetRecord): Promise<string[]> {
  const epic = await ctx.jira.getIssue(bet.epicKey).catch(() => undefined);
  return (epic?.fields.components ?? []).map((c) => c.name).filter(Boolean);
}

async function requestScopeFor(ctx: Ctx, bet: BetRecord): Promise<string[]> {
  const epic = await ctx.jira.getIssue(bet.epicKey).catch(() => undefined);
  return Array.isArray(epic?.fields.labels) ? epic!.fields.labels : [];
}

export async function acceptBet(ctx: Ctx, betId: string): Promise<BetRecord> {
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error(`Bet ${betId} not found.`);
  if (bet.status === 'refused') {
    throw new Error(`This bet is refused as unmeasurable. ${bet.refusal ?? ''} Revise the window or metric first.`);
  }
  if (bet.status === 'draft' || bet.status === 'rejected') {
    const now = ctx.now().toISOString();
    await ctx.store.updateBet(betId, { status: 'accepted', acceptedAt: now });
    await ctx.store.addAudit({ actor: ctx.actor, action: 'accept_bet', target: `bet:${betId}`, at: now, detail: `${bet.epicKey}: ${bet.metricName}` });
    return (await ctx.store.getBet(betId))!;
  }
  return bet;
}

export async function rejectBet(ctx: Ctx, betId: string): Promise<BetRecord> {
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error(`Bet ${betId} not found.`);
  if (!['draft', 'refused', 'rejected'].includes(bet.status)) throw new Error(`Bet ${betId} is already ${bet.status}.`);
  const now = ctx.now().toISOString();
  await ctx.store.updateBet(betId, { status: 'rejected' });
  await ctx.store.addAudit({ actor: ctx.actor, action: 'reject_bet', target: `bet:${betId}`, at: now, detail: `${bet.epicKey}: ${bet.metricName}` });
  return (await ctx.store.getBet(betId))!;
}

/** F3 as a standalone action: power check from real baseline variance for an epic/metric/window. */
export async function checkMeasurabilityForEpic(
  ctx: Ctx,
  input: { epicKey: string; metricId?: string; delta?: number; windowDays?: number; direction?: Direction },
): Promise<DraftResult['measurability'] & { direction: Direction }> {
  const epic = await ctx.jira.getIssue(input.epicKey);
  if (!epic) throw new Error(`Issue ${input.epicKey} was not found or you do not have permission to view it.`);
  const projectKey = epic.fields.project?.key ?? input.epicKey.split('-')[0] ?? '';
  const labels = Array.isArray(epic.fields.labels) ? epic.fields.labels : [];
  const components = (epic.fields.components ?? []).map((c) => c.name).filter(Boolean);
  const plan = planDraft({ summary: epic.fields.summary ?? input.epicKey, description: descriptionText(epic.fields.description), labels, components });
  const metricId = input.metricId ?? plan.metricId;
  const def = BUILTIN_METRICS[metricId as BuiltinMetricId];
  const source = def ? 'builtin' : plan.source;
  const metricName = def?.name ?? plan.metricName;
  const metricKind = def?.kind ?? plan.metricKind;
  const scopeType = def?.scopeType ?? plan.scopeType;
  const scopeValues = source === 'posthog' ? plan.scopeValues : def?.scopeType === 'components' ? components : labels;
  const delta = input.delta ?? (def?.defaultDelta ?? plan.delta);
  const windowDays = input.windowDays ?? (def?.defaultWindowDays ?? plan.windowDays);
  const direction = input.direction ?? def?.defaultDirection ?? plan.direction;
  const { report } = await runMeasurability(
    ctx,
    { metricId, metricName, source, projectKey, scopeType, scopeValues, metricKind, sourceQuery: source === 'posthog' ? posthogSourceQuery(plan) : {} },
    delta,
    windowDays,
  );
  return { ...report, direction };
}

/** F12: past outcomes for similar epics/components. Real closed verdicts only. */
export async function findPrecedents(
  ctx: Pick<Ctx, 'store' | 'jira'>,
  input: { epicKey?: string; components?: string[]; metricId?: string; limit?: number },
): Promise<Precedent[]> {
  const limit = Math.min(20, Math.max(1, input.limit ?? 5));
  const closed = await ctx.store.listBets({ status: 'closed' });
  let projectKey: string | null = null;
  let components = input.components ?? [];
  let epicSummaryQuery = '';
  if (input.epicKey) {
    projectKey = input.epicKey.split('-')[0] ?? null;
    if (!components.length) {
      const epic = await ctx.jira.getIssue(input.epicKey).catch(() => undefined);
      components = (epic?.fields.components ?? []).map((c) => c.name).filter(Boolean);
      epicSummaryQuery = epic?.fields.summary ?? '';
    }
  }
  const wanted = new Set(components.map((c) => c.toLowerCase()));
  const out: Precedent[] = [];
  for (const bet of closed) {
    if (bet.epicKey === input.epicKey) continue;
    const verdict: VerdictRecord | undefined = await ctx.store.getVerdict(bet.id);
    if (!verdict) continue;
    let similarity = 0;
    if (projectKey && bet.projectKey === projectKey) similarity += 1;
    const shared = bet.scopeValues.filter((v) => wanted.has(v.toLowerCase())).length;
    similarity += shared * 2;
    if (input.metricId && bet.metricId === input.metricId) similarity += 1.5;
    // Same team/area through components recorded on the bet.
    if (shared === 0 && components.length > 0 && bet.scopeType === 'components' && bet.scopeValues.length > 0) similarity += 0;
    if (similarity <= 0 && !(input.metricId && bet.metricId === input.metricId)) continue;
    // Same-epic language overlap adds a small deterministic nudge.
    if (epicSummaryQuery) {
      const words = epicSummaryQuery.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 4);
      const other = bet.epicSummary.toLowerCase();
      similarity += Math.min(1, words.filter((w) => other.includes(w)).length * 0.25);
    }
    out.push({
      betId: bet.id,
      epicKey: bet.epicKey,
      epicSummary: bet.epicSummary,
      metricName: bet.metricName,
      verdict: verdict.verdict,
      headline: verdict.headline,
      explanation: verdict.explanation,
      grade: verdict.grade,
      effect: verdict.effect,
      closedAt: verdict.createdAt,
      similarity: Math.round(similarity * 10) / 10,
    });
  }
  out.sort((a, b) => b.similarity - a.similarity || b.closedAt.localeCompare(a.closedAt));
  return out.slice(0, limit);
}

/** Stable helpers for other modules. */
export function shiftDay(day: string, n: number): string {
  return addDays(day, n);
}

export { chooseControls, subtractDays };
