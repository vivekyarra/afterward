import { DEFAULT_HISTORY_MARGIN, pct, pooledEffect, type GuardrailResult } from '../../engine';
import { findPrecedents, type Precedent } from './bets';
import { goLivePreview } from './measure';
import { computeBadge, type BadgeState, type NextStepKind } from './measure-utils';
import { BUILTIN_METRICS, type BuiltinMetricId } from './metrics/catalog';
import { getNextStepState, type NextStepState } from './next-step';
import type { Ctx } from './ports';
import { PUBLIC_DATASET_ATTRIBUTION, publicDatasetProjectLabel } from './public-dataset';
import type { BetRecord, JobRecord, VerdictRecord } from './storage/types';

/** View models shared by the resolver layer and the React UI. No data is invented here: every field is read from storage or a gateway. */

export interface MeasurabilityView {
  measurable: boolean;
  mde: number | null;
  targetDelta: number;
  windowDays: number;
  baselineDays: number;
  baselineMean: number;
  baselineSd: number;
  weeklyAverage: number;
  smallestWindowDays: number | null;
  explanation: string;
  baselineFrom: string | null;
  baselineTo: string | null;
  suggestedAlternative: { metricId: string; metricName: string; mde: number; explanation: string } | null;
}

export function measurabilityView(raw: Record<string, unknown> | null | undefined): MeasurabilityView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const altRaw = r.suggestedAlternative as Record<string, unknown> | null | undefined;
  const mde = typeof r.mde === 'number' && Number.isFinite(r.mde) ? r.mde : null;
  return {
    measurable: Boolean(r.measurable),
    mde,
    targetDelta: typeof r.targetDelta === 'number' ? r.targetDelta : 0,
    windowDays: typeof r.windowDays === 'number' ? r.windowDays : 0,
    baselineDays: typeof r.baselineDays === 'number' ? r.baselineDays : 0,
    baselineMean: typeof r.baselineMean === 'number' ? r.baselineMean : 0,
    baselineSd: typeof r.baselineSd === 'number' ? r.baselineSd : 0,
    weeklyAverage: typeof r.weeklyAverage === 'number' ? r.weeklyAverage : 0,
    smallestWindowDays: typeof r.smallestWindowDays === 'number' ? r.smallestWindowDays : null,
    explanation: typeof r.explanation === 'string' ? r.explanation : '',
    baselineFrom: typeof r.baselineFrom === 'string' ? r.baselineFrom : null,
    baselineTo: typeof r.baselineTo === 'string' ? r.baselineTo : null,
    suggestedAlternative: altRaw
      ? {
          metricId: String(altRaw.metricId ?? ''),
          metricName: String(altRaw.metricName ?? ''),
          mde: typeof altRaw.mde === 'number' ? altRaw.mde : 0,
          explanation: String(altRaw.explanation ?? ''),
        }
      : null,
  };
}

export interface BetView {
  id: string;
  epicKey: string;
  epicSummary: string;
  projectKey: string;
  status: BetRecord['status'];
  metricId: string;
  metricName: string;
  metricKind: BetRecord['metricKind'];
  source: BetRecord['source'];
  scopeType: string;
  scopeValues: string[];
  delta: number;
  direction: BetRecord['direction'];
  windowDays: number;
  guardrails: { id: string; name: string; worseDirection: BetRecord['direction']; margin: number }[];
  createdBy: string;
  createdAt: string;
  acceptedAt: string | null;
  autoAccepted: boolean;
  draftRationale: string;
  refusal: string | null;
  measurability: MeasurabilityView | null;
  goLiveAt: string | null;
  goLivePrecision: BetRecord['goLivePrecision'];
  goLiveSource: string | null;
  baselineFrom: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  flagKey: string | null;
  progress: BetRecord['progress'];
  /**
   * How the bet came to exist: a person drafted it on a live epic, a Jira release backfill,
   * the Public Jira Dataset import (real public Jira history), or the legacy public Apache import.
   */
  origin: 'site' | 'backfill' | 'apache' | 'public';
  /** Real public history (The Public Jira Dataset or issues.apache.org), read-only. */
  publicData: boolean;
}

export type BetOrigin = 'site' | 'backfill' | 'apache' | 'public';

export function betOrigin(bet: Pick<BetRecord, 'projectKey' | 'createdBy' | 'sourceQuery'>): BetOrigin {
  if (bet.projectKey.startsWith('pjd:') || bet.createdBy === 'afterward:public-dataset-import') return 'public';
  if (bet.projectKey.startsWith('apache:') || bet.createdBy === 'afterward:apache-import') return 'apache';
  if (bet.sourceQuery?.backfill === true || bet.createdBy === 'afterward:backfill') return 'backfill';
  return 'site';
}

export function isImportedPublicProjectKey(projectKey: string): boolean {
  return projectKey.startsWith('pjd:') || projectKey.startsWith('apache:');
}

export function betView(bet: BetRecord): BetView {
  const origin = betOrigin(bet);
  return {
    id: bet.id,
    epicKey: bet.epicKey,
    epicSummary: bet.epicSummary,
    projectKey: bet.projectKey,
    status: bet.status,
    metricId: bet.metricId,
    metricName: bet.metricName,
    metricKind: bet.metricKind,
    source: bet.source,
    scopeType: bet.scopeType,
    scopeValues: bet.scopeValues,
    delta: bet.delta,
    direction: bet.direction,
    windowDays: bet.windowDays,
    guardrails: (bet.guardrails ?? []).map((g) => ({ id: g.id, name: g.name, worseDirection: g.worseDirection, margin: g.margin })),
    createdBy: bet.createdBy,
    createdAt: bet.createdAt,
    acceptedAt: bet.acceptedAt,
    autoAccepted: bet.autoAccepted,
    draftRationale: bet.draftRationale,
    refusal: bet.refusal,
    measurability: measurabilityView(bet.measurability),
    goLiveAt: bet.goLiveAt,
    goLivePrecision: bet.goLivePrecision,
    goLiveSource: bet.goLiveSource,
    baselineFrom: bet.baselineFrom,
    windowFrom: bet.windowFrom,
    windowTo: bet.windowTo,
    flagKey: bet.flagKey,
    progress: bet.progress,
    origin,
    publicData: origin === 'apache' || origin === 'public',
  };
}

export interface VerdictView {
  verdict: string;
  headline: string;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  benefitEffect: number | null;
  targetDelta: number;
  direction: 'increase' | 'decrease';
  method: string;
  grade: string;
  gradeReason: string;
  explanation: string;
  recordedAt: string;
  goLiveAt: string;
  goLivePrecision: 'deployment' | 'flag_activation' | 'release_date';
  baselineFrom: string;
  baselineTo: string;
  windowFrom: string;
  windowTo: string;
  baselineDays: number;
  windowDays: number;
  observedTotal: number;
  counterfactualTotal: number;
  expectedEvents: number | null;
  lowVolume: boolean;
  insufficientVolume: boolean;
  controlFit: { used: boolean; mape: number | null; controls: { id: string; name: string; weight: number }[] } | null;
  confounders: { ref: string; title: string; kind: string; at: string; overlap: number; proximity: number; score: number; blocksAttribution: boolean; url: string | null; insideWindow: boolean }[];
  blockingConfounder: { title: string; kind: string; at: string; score: number; url: string | null } | null;
  guardrails: (GuardrailResult & { tone: 'breached' | 'ok' })[];
  cohort: { used: boolean; brokenSplit: boolean; detail: string; method: string | null; effect: number | null; lo: number | null; hi: number | null; exposedRate: number | null; controlRate: number | null };
}

export function verdictView(record: VerdictRecord, bet: Pick<BetRecord, 'direction' | 'goLiveAt'>): VerdictView {
  const r = record.result;
  const cf = r.counterfactual;
  const controlFit: VerdictView['controlFit'] = {
    used: cf.method === 'weighted_control' && cf.controlsUsed.length > 0,
    mape: cf.baselineMaPE,
    controls: cf.controlsUsed.map((w) => ({ id: w.id, name: w.name ?? w.id, weight: w.weight })),
  };
  return {
    verdict: record.verdict,
    headline: record.headline,
    effect: r.effect,
    lo: r.lo,
    hi: r.hi,
    benefitEffect: r.benefitEffect,
    targetDelta: r.targetDelta,
    direction: bet.direction,
    method: r.method,
    grade: record.grade,
    gradeReason: record.gradeReason,
    explanation: record.explanation,
    recordedAt: record.createdAt,
    goLiveAt: bet.goLiveAt ?? r.windowFrom,
    goLivePrecision: r.goLivePrecision,
    baselineFrom: r.baselineFrom,
    baselineTo: r.baselineTo,
    windowFrom: r.windowFrom,
    windowTo: r.windowTo,
    baselineDays: cf.baselineDays,
    windowDays: cf.windowDays,
    observedTotal: r.observedTotal,
    counterfactualTotal: r.counterfactualTotal,
    expectedEvents: r.expectedEvents,
    lowVolume: r.lowVolume,
    insufficientVolume: r.insufficientVolume,
    controlFit,
    confounders: r.confounders.map((c) => ({
      ref: c.ref,
      title: c.title,
      kind: c.kind,
      at: c.at,
      overlap: c.overlap,
      proximity: c.proximity,
      score: c.score,
      blocksAttribution: c.score >= 0.8,
      url: c.url ?? null,
      insideWindow: c.insideWindow,
    })),
    blockingConfounder: r.blockingConfounder
      ? { title: r.blockingConfounder.title, kind: r.blockingConfounder.kind, at: r.blockingConfounder.at, score: r.blockingConfounder.score, url: r.blockingConfounder.url ?? null }
      : null,
    guardrails: r.guardrails.map((g) => ({ ...g, tone: g.breached ? 'breached' : 'ok' })),
    cohort: {
      used: r.cohort.used,
      brokenSplit: r.cohort.brokenSplit,
      detail: r.cohort.detail ?? '',
      method: r.cohort.method ?? null,
      effect: typeof r.cohort.effect === 'number' ? r.cohort.effect : null,
      lo: typeof r.cohort.lo === 'number' ? r.cohort.lo : null,
      hi: typeof r.cohort.hi === 'number' ? r.cohort.hi : null,
      exposedRate: typeof r.cohort.exposedRate === 'number' ? r.cohort.exposedRate : null,
      controlRate: typeof r.cohort.controlRate === 'number' ? r.cohort.controlRate : null,
    },
  };
}

export interface NextStepView {
  kind: NextStepKind;
  title: string;
  detail: string;
  approvalLabel: string;
  executes: boolean;
  requiresHumanApproval: true;
  approved: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  resultNote: string | null;
}

export function nextStepView(state: NextStepState | null): NextStepView | null {
  if (!state) return null;
  return {
    kind: state.proposal.kind,
    title: state.proposal.title,
    detail: state.proposal.detail,
    approvalLabel: state.proposal.approvalLabel,
    executes: state.proposal.executes,
    requiresHumanApproval: true,
    approved: state.approved,
    approvedAt: state.approvedAt,
    approvedBy: state.approvedBy,
    resultNote: state.resultNote,
  };
}

export interface PrecedentView {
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

export function precedentView(p: Precedent): PrecedentView {
  return {
    betId: p.betId,
    epicKey: p.epicKey,
    epicSummary: p.epicSummary,
    metricName: p.metricName,
    verdict: p.verdict,
    headline: p.headline,
    explanation: p.explanation,
    grade: p.grade,
    effect: p.effect,
    closedAt: p.closedAt,
    similarity: p.similarity,
  };
}

export interface GoLiveView {
  at: string | null;
  precision: 'deployment' | 'flag_activation' | 'release_date' | null;
  source: string | null;
  note: string;
  degraded: boolean;
  degradedReason: string | null;
}

export interface IssueContextView {
  issueKey: string;
  epicKey: string | null;
  isParentBet: boolean;
  isEpic: boolean;
  epicSummary: string;
  issueType: string;
  bet: BetView | null;
  badge: BadgeState | null;
  verdict: VerdictView | null;
  nextStep: NextStepView | null;
  goLive: GoLiveView | null;
  precedents: PrecedentView[];
  metrics: { id: string; name: string }[];
  today: string;
  /** When this issue has no bet of its own but its parent epic does, the card is read-only on the child. */
  canDraft: boolean;
}

const EPIC_TYPE_NAMES = new Set(['epic', 'theme', 'initiative', 'outcome']);

function badgeFor(bet: BetRecord, verdict: VerdictRecord | undefined, today: string): BadgeState {
  if (bet.status === 'closed' && verdict) return computeBadge(bet, verdict.result, null, today);
  if (bet.status === 'measuring' && bet.progress) return computeBadge(bet, null, bet.progress, today);
  return computeBadge(bet, null, null, today);
}

export async function buildIssueContext(ctx: Ctx, issueKeyInput: string, opts: { skipFootprint?: boolean } = {}): Promise<IssueContextView> {
  const issueKey = issueKeyInput.trim().toUpperCase();
  const issue = await ctx.jira.getIssue(issueKey);
  if (!issue) throw new Error(`Issue ${issueKey} was not found or you do not have permission to view it.`);
  const issueType = issue.fields.issuetype?.name ?? '';
  const isEpic = EPIC_TYPE_NAMES.has(issueType.toLowerCase());
  const today = ctx.now().toISOString().slice(0, 10);
  const metrics = Object.values(BUILTIN_METRICS).map((m) => ({ id: m.id as BuiltinMetricId, name: m.name }));

  let bet = await ctx.store.findBetByEpic(issueKey);
  let isParentBet = false;
  let epicKey = issueKey;
  let epicSummary = issue.fields.summary ?? issueKey;
  if (!bet && issue.fields.parent?.key) {
    const parentKey = issue.fields.parent.key;
    const parentBet = await ctx.store.findBetByEpic(parentKey);
    if (parentBet) {
      bet = parentBet;
      isParentBet = true;
      epicKey = parentKey;
      epicSummary = parentBet.epicSummary;
    }
  }
  if (bet) epicSummary = bet.epicSummary;

  const base = {
    issueKey,
    epicKey: bet ? epicKey : null,
    isParentBet,
    isEpic,
    epicSummary,
    issueType,
    bet: bet ? betView(bet) : null,
    badge: null as BadgeState | null,
    verdict: null as VerdictView | null,
    nextStep: null as NextStepView | null,
    goLive: null as GoLiveView | null,
    precedents: [] as PrecedentView[],
    metrics,
    today,
    canDraft: !bet && (isEpic || !issue.fields.parent?.key),
  };

  if (!bet) {
    return base;
  }

  const verdict = bet.status === 'closed' ? await ctx.store.getVerdict(bet.id) : undefined;
  base.badge = badgeFor(bet, verdict, today);
  if (verdict) {
    base.verdict = verdictView(verdict, bet);
    base.nextStep = nextStepView(await getNextStepState(ctx, bet));
  }
  if (bet.status === 'accepted' || bet.status === 'measuring') {
    if (!opts.skipFootprint) {
      try {
        const preview = await goLivePreview(ctx, bet);
        base.goLive = {
          at: preview.goLiveAt,
          precision: preview.precision,
          source: bet.goLiveSource,
          note: preview.note,
          degraded: false,
          degradedReason: null,
        };
      } catch (err) {
        base.goLive = {
          at: null,
          precision: null,
          source: null,
          note: 'Could not read the change footprint.',
          degraded: true,
          degradedReason: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }
  // "What happened last time": real closed outcomes for similar epics/components.
  try {
    const components = (issue.fields.components ?? []).map((c) => c.name).filter(Boolean);
    const precedents = await findPrecedents(ctx, { epicKey: bet.epicKey, components, metricId: bet.metricId, limit: 3 });
    base.precedents = precedents.map(precedentView);
  } catch {
    base.precedents = [];
  }
  return base;
}

export interface LedgerRow {
  bet: BetView;
  badge: BadgeState;
  verdict: VerdictView | null;
  nextStep: NextStepView | null;
  daysOpen: number | null;
}

export interface LedgerSummary {
  months: number;
  fromDay: string;
  measured: number;
  /** Site bets only: Hit/Partial/Miss/Harm/"Can't tell". */
  hit: number;
  partial: number;
  miss: number;
  harm: number;
  worked: number;
  didnt: number;
  cantTell: number;
  learningRatePct: number | null;
  open: number;
  drafts: number;
  refused: number;
  headline: string;
}

/**
 * the second group in the Ledger header: real public/backfilled releases, judged in
 * guardrail mode (Within guardrail / Raised bug reports / Can't tell), never mixed with bets.
 */
export interface LedgerHistoryGroup {
  total: number;
  withinGuardrail: number;
  raisedBugReports: number;
  cantTell: number;
  headline: string;
  /** Average change across all measured past releases, with a 90% range. */
  average: { effect: number; lo: number; hi: number; releases: number; verdict: 'Within guardrail' | 'Raised bug reports' | "Can't tell" } | null;
}

export interface LedgerView {
  scope: 'project' | 'all';
  projectKey: string | null;
  projectName: string | null;
  today: string;
  /** Combined header: bets group · past-releases guardrail group. */
  header: string;
  summary: LedgerSummary;
  history: LedgerHistoryGroup;
  /** Measured past releases, newest first. Only filled on the all-projects Ledger. */
  historyRows: LedgerRow[];
  rows: LedgerRow[];
  importedProjects: { projectKey: string; label: string; source: 'public-dataset' | 'apache'; count: number; measured: number }[];
  attribution: string;
}

/** One verdict for all measured past releases together. Null when there are too few. */
export function releaseAverage(
  items: { method: string; day: string; effect: number | null }[],
  margin = DEFAULT_HISTORY_MARGIN,
): LedgerHistoryGroup['average'] {
  const pooled = pooledEffect(items.flatMap((i) => (i.method === 'calibrated_forecast' && i.effect !== null ? [{ day: i.day, effect: i.effect }] : [])));
  if (!pooled) return null;
  const verdict = pooled.hi < margin ? 'Within guardrail' : pooled.lo > 0 && pooled.effect >= margin ? 'Raised bug reports' : "Can't tell";
  return { ...pooled, verdict };
}

function monthsAgoDay(today: string, months: number): string {
  const d = new Date(`${today}T00:00:00.000Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/**
 * Outcome Ledger view. Header copy: "Last 6 months: 47 measured · 19 worked · 21 didn't · 7 can't tell.
 * Learning rate 85%." Learning rate = decisive verdicts (worked + didn't) ÷ measured.
 */
export async function buildLedger(
  ctx: Pick<Ctx, 'store' | 'jira' | 'now'> & Partial<Pick<Ctx, 'graph' | 'settings'>>,
  input: { projectKey?: string; months?: number; allProjects?: boolean },
): Promise<LedgerView> {
  const today = ctx.now().toISOString().slice(0, 10);
  const months = Math.min(24, Math.max(1, input.months ?? 6));
  const fromDay = monthsAgoDay(today, months);
  const allBets = await ctx.store.listBets();
  const scope: 'project' | 'all' = input.allProjects ? 'all' : 'project';
  const projectKey = input.projectKey ? input.projectKey.trim() : null;
  let scoped = scope === 'all' || !projectKey ? allBets : allBets.filter((b) => b.projectKey === projectKey);

  // Imported public history (The Public Jira Dataset, plus legacy Apache data) is listed separately
  // so it never mixes with a site project's own numbers.
  const importedMap = new Map<string, { count: number; measured: number }>();
  if (scope === 'all') {
    scoped = scoped.filter((b) => !isImportedPublicProjectKey(b.projectKey));
    for (const b of allBets) {
      if (!isImportedPublicProjectKey(b.projectKey)) continue;
      const entry = importedMap.get(b.projectKey) ?? { count: 0, measured: 0 };
      entry.count += 1;
      if (b.status === 'closed') entry.measured += 1;
      importedMap.set(b.projectKey, entry);
    }
  }
  const importedProjects = [...importedMap.entries()]
    .map(([pk, v]) => {
      const source: 'public-dataset' | 'apache' = pk.startsWith('pjd:') ? 'public-dataset' : 'apache';
      return { projectKey: pk, label: publicDatasetProjectLabel(pk), source, ...v };
    })
    .sort((a, b) => a.projectKey.localeCompare(b.projectKey));

  const inRange = scoped.filter((b) => {
    if (b.status === 'closed') return b.createdAt.slice(0, 10) >= fromDay;
    return true;
  });
  inRange.sort((a, b) => {
    // Open bets first (most recently updated), then closed bets by verdict date.
    const rank = (s: BetRecord['status']) => (s === 'closed' ? 1 : 0);
    const dr = rank(a.status) - rank(b.status);
    if (dr !== 0) return dr;
    return b.createdAt.localeCompare(a.createdAt);
  });

  let measured = 0;
  let hit = 0;
  let partial = 0;
  let miss = 0;
  let harm = 0;
  let cantTell = 0;
  let open = 0;
  let drafts = 0;
  let refused = 0;
  const rows: LedgerRow[] = [];
  for (const bet of inRange) {
    const verdict = bet.status === 'closed' ? await ctx.store.getVerdict(bet.id) : undefined;
    if (bet.status === 'closed' && verdict) {
      measured += 1;
      if (verdict.verdict === 'Hit') hit += 1;
      else if (verdict.verdict === 'Partial') partial += 1;
      else if (verdict.verdict === 'Miss') miss += 1;
      else if (verdict.verdict === 'Harm') harm += 1;
      else cantTell += 1;
    } else if (bet.status === 'accepted' || bet.status === 'measuring') open += 1;
    else if (bet.status === 'draft') drafts += 1;
    else if (bet.status === 'refused') refused += 1;
    // Imported history is read-only and has no human next step to propose.
    const isHistory = betOrigin(bet) !== 'site';
    const nextStep = verdict && !isHistory ? nextStepView(await getNextStepState(ctx, bet)) : null;
    rows.push({
      bet: betView(bet),
      badge: badgeFor(bet, verdict, today),
      verdict: verdict ? verdictView(verdict, bet) : null,
      nextStep,
      daysOpen: bet.windowFrom && bet.status !== 'closed' ? Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${bet.windowFrom}T00:00:00Z`)) / 86_400_000)) : null,
    });
  }
  // public/backfilled releases are a separate group, judged on the guardrail rule. They are
  // site-wide public history, so they are only shown on the all-projects Ledger, never folded into
  // one site project's numbers.
  const history: LedgerHistoryGroup = {
    total: 0,
    withinGuardrail: 0,
    raisedBugReports: 0,
    cantTell: 0,
    headline: '',
    average: null,
  };
  const historyRows: LedgerRow[] = [];
  if (scope === 'all') {
    for (const b of allBets) {
      if (betOrigin(b) === 'site' || b.status !== 'closed') continue;
      const v = await ctx.store.getVerdict(b.id);
      if (!v) continue;
      history.total += 1;
      if (v.verdict === 'Within guardrail') history.withinGuardrail += 1;
      else if (v.verdict === 'Raised bug reports') history.raisedBugReports += 1;
      else if (v.verdict === "Can't tell") history.cantTell += 1;
      historyRows.push({ bet: betView(b), badge: badgeFor(b, v, today), verdict: verdictView(v, b), nextStep: null, daysOpen: null });
    }
    // Clear results first, then newest first.
    const open = (r: LedgerRow) => (r.verdict?.verdict === "Can't tell" ? 1 : 0);
    historyRows.sort((a, b) => open(a) - open(b) || (b.verdict?.goLiveAt ?? '').localeCompare(a.verdict?.goLiveAt ?? ''));
    history.average = releaseAverage(
      historyRows.flatMap((r) => (r.verdict ? [{ method: r.verdict.method, day: r.verdict.goLiveAt.slice(0, 10), effect: r.verdict.effect }] : [])),
      ctx.settings?.historyMargin,
    );
  }
  history.headline =
    history.total > 0
      ? `${history.total} past release${history.total === 1 ? '' : 's'}: ${history.withinGuardrail} within guardrail · ${history.raisedBugReports} raised bug reports · ${history.cantTell} can't tell`
      : '';

  const worked = hit + partial;
  const didnt = miss + harm;
  const learningRatePct = measured > 0 ? Math.round(((worked + didnt) / measured) * 100) : null;
  const betCategories = [
    hit ? `${hit} Hit` : '',
    partial ? `${partial} Partial` : '',
    miss ? `${miss} Miss` : '',
    harm ? `${harm} Harm` : '',
    cantTell ? `${cantTell} can't tell` : '',
  ].filter(Boolean);
  const betHeadline =
    measured > 0
      ? `${measured} bet${measured === 1 ? '' : 's'}: ${betCategories.join(', ')}`
      : open > 0
        ? `${open} live bet${open === 1 ? '' : 's'}`
        : `No finished bets in the last ${months} months`;
  const headline = history.headline ? `${betHeadline} · ${history.headline}` : betHeadline;
  const projectName = projectKey && scope === 'project' ? projectKey : null;
  return {
    scope,
    projectKey,
    projectName,
    today,
    header: headline,
    summary: { months, fromDay, measured, hit, partial, miss, harm, worked, didnt, cantTell, learningRatePct, open, drafts, refused, headline: betHeadline },
    history,
    historyRows,
    rows,
    importedProjects,
    attribution: `${PUBLIC_DATASET_ATTRIBUTION.title} (${PUBLIC_DATASET_ATTRIBUTION.authors}, ${PUBLIC_DATASET_ATTRIBUTION.paper}; ${PUBLIC_DATASET_ATTRIBUTION.license}; ${PUBLIC_DATASET_ATTRIBUTION.url}). Real public history, read-only. No company endorses Afterward.`,
  };
}

export interface JobView {
  id: string;
  kind: JobRecord['kind'];
  status: JobRecord['status'];
  total: number;
  done: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  mode: 'jira' | 'apache' | 'public-dataset';
  label: string;
  measured: number;
  skipped: number;
  byVerdict: Record<string, number>;
  errors: string[];
  note: string | null;
}

export function jobView(job: JobRecord): JobView {
  const d = (job.detail ?? {}) as Record<string, unknown>;
  const summary = (d.summary ?? {}) as Record<string, unknown>;
  const apache = (d.apache ?? null) as Record<string, unknown> | null;
  const publicDataset = (d.publicDataset ?? null) as Record<string, unknown> | null;
  const releases = Array.isArray(d.releases) ? (d.releases as Record<string, unknown>[]) : [];
  const mode: 'jira' | 'apache' | 'public-dataset' = d.mode === 'apache' ? 'apache' : d.mode === 'public-dataset' ? 'public-dataset' : 'jira';
  const apacheKey = typeof d.apacheProjectKey === 'string' ? d.apacheProjectKey : null;
  const publicProjects = publicDataset && Array.isArray(publicDataset.projects)
    ? (publicDataset.projects as Record<string, unknown>[]).map((p) => String(p.projectKey ?? '')).filter(Boolean)
    : [];
  const label = mode === 'apache'
    ? `Public Apache Jira import${apacheKey ? ` (${apacheKey})` : ''}`
    : mode === 'public-dataset'
      ? `Public Jira Dataset import${publicProjects.length ? ` (${publicProjects.join(', ')})` : ''}`
      : `Release-history backfill (${releases.length} release${releases.length === 1 ? '' : 's'})`;
  const note =
    typeof d.note === 'string'
      ? d.note
      : publicDataset && typeof publicDataset.note === 'string'
        ? publicDataset.note
        : apache && typeof apache.note === 'string'
          ? apache.note
          : null;
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    total: job.total,
    done: job.done,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    mode,
    label,
    measured: typeof summary.measured === 'number' ? summary.measured : 0,
    skipped: typeof summary.skipped === 'number' ? summary.skipped : 0,
    byVerdict: (summary.byVerdict && typeof summary.byVerdict === 'object' ? summary.byVerdict : {}) as Record<string, number>,
    errors: Array.isArray(summary.errors) ? (summary.errors as string[]) : [],
    note,
  };
}

/** Counts and labels used in text summaries; exported for tests. */
export function signedEffectText(direction: 'increase' | 'decrease', effect: number | null): string {
  if (effect === null) return 'not estimated';
  return pct(effect, 1);
}
