import { pct } from '../../engine';
import { checkMeasurabilityForEpic, draftBet, findPrecedents, type DraftResult, type Precedent } from './bets';
import { getNextStepState, type NextStepState } from './next-step';
import { betOrigin, releaseAverage } from './views';
import type { Ctx } from './ports';
import type { BetRecord, VerdictRecord } from './storage/types';

/**
 * F8 — the five Afterward agent actions. Every number an agent may state comes from one of these
 * results. Actions never invent data: when a value is unknown they return null and an explanation.
 *
 * The Rovo agent prompt (resources/agent-prompt.md) tells the model to call these actions and to quote
 * only values found in their results. Nothing here writes outside bets/audit; approveNextStep is a
 * separate human-confirmed resolver and is never exposed as an agent action.
 */

export interface AgentBetSummary {
  betId: string;
  epicKey: string;
  epicSummary: string;
  status: BetRecord['status'];
  metricId: string;
  metricName: string;
  source: string;
  scopeType: string;
  scopeValues: string[];
  delta: number;
  direction: BetRecord['direction'];
  windowDays: number;
  baselineDays: number | null;
  baselineFrom: string | null;
  baselineTo: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  guardrails: string[];
  refusal: string | null;
  draftRationale: string;
}

function betSummary(bet: BetRecord, measurability?: DraftResult['measurability'] | null): AgentBetSummary {
  return {
    betId: bet.id,
    epicKey: bet.epicKey,
    epicSummary: bet.epicSummary,
    status: bet.status,
    metricId: bet.metricId,
    metricName: bet.metricName,
    source: bet.source,
    scopeType: bet.scopeType,
    scopeValues: bet.scopeValues,
    delta: bet.delta,
    direction: bet.direction,
    windowDays: bet.windowDays,
    baselineDays: measurability?.baselineDays ?? (typeof bet.measurability?.baselineDays === 'number' ? (bet.measurability.baselineDays as number) : null),
    baselineFrom: measurability?.baselineFrom ?? (typeof bet.measurability?.baselineFrom === 'string' ? (bet.measurability.baselineFrom as string) : null),
    baselineTo: measurability?.baselineTo ?? (typeof bet.measurability?.baselineTo === 'string' ? (bet.measurability.baselineTo as string) : null),
    windowFrom: bet.windowFrom,
    windowTo: bet.windowTo,
    guardrails: (bet.guardrails ?? []).map((g) => `${g.name} worse by more than ${Math.round(g.margin * 100)}%`),
    refusal: bet.refusal,
    draftRationale: bet.draftRationale,
  };
}

function precedentText(p: Precedent): string {
  return `${p.verdict} (${p.grade}) on ${p.epicKey} — ${p.epicSummary}: ${p.headline}`;
}

export interface DraftBetActionResult {
  ok: boolean;
  summary: string;
  bet: AgentBetSummary | null;
  measurability: {
    measurable: boolean;
    mde: number | null;
    targetDelta: number;
    windowDays: number;
    baselineDays: number;
    baselineMean: number;
    baselineSd: number;
    explanation: string;
    smallestWindowDays: number | null;
    suggestedAlternative: { metricId: string; metricName: string; mde: number; explanation: string } | null;
  } | null;
  precedents: { epicKey: string; summary: string; verdict: string; grade: string; headline: string; closedAt: string }[];
  nextStepForHuman: string;
}

/** Action `draft_bet`: propose metric, scope, baseline, Δ, window and guardrails for an epic. */
export async function actionDraftBet(ctx: Ctx, input: { epicKey?: string }): Promise<DraftBetActionResult> {
  const epicKey = (input.epicKey ?? '').trim().toUpperCase();
  if (!epicKey) {
    return {
      ok: false,
      summary: 'Ask which Jira epic to draft a bet for (for example ENG-123). Nothing was changed.',
      bet: null,
      measurability: null,
      precedents: [],
      nextStepForHuman: 'Provide an epic key.',
    };
  }
  try {
    const result = await draftBet(ctx, epicKey);
    const { bet, measurability, suggestedAlternative, precedents } = result;
    const mde = Number.isFinite(measurability.mde) ? Number(measurability.mde.toFixed(3)) : null;
    const alt = suggestedAlternative
      ? {
          metricId: suggestedAlternative.metricId,
          metricName: suggestedAlternative.metricName,
          mde: Number.isFinite(suggestedAlternative.mde) ? Number(suggestedAlternative.mde.toFixed(3)) : 0,
          explanation: `${suggestedAlternative.metricName} has higher volume (about ${suggestedAlternative.weeklyAverage.toFixed(1)} per week), so its minimum detectable effect is ${Number.isFinite(suggestedAlternative.mde) ? pct(suggestedAlternative.mde, 1) : 'smaller'} in the same window.`,
        }
      : null;
    const lines: string[] = [];
    if (bet.status === 'refused') {
      lines.push(`Refused: ${measurability.explanation}`);
    } else {
      lines.push(
        `Drafted bet for ${bet.epicKey} (${bet.epicSummary}): ${bet.metricName} ${bet.direction === 'increase' ? 'up' : 'down'} ${Math.round(bet.delta * 100)}% within ${bet.windowDays} days, scope ${bet.scopeType} = ${bet.scopeValues.join(', ') || 'whole project'}.`,
      );
      lines.push(
        `Measurability: minimum detectable effect ${mde !== null ? pct(mde, 1) : 'unknown'} at 80% power from ${measurability.baselineDays} baseline days (${measurability.baselineFrom} to ${measurability.baselineTo}). ${measurability.explanation}`,
      );
    }
    if (alt) lines.push(`Suggested alternative: ${alt.metricName} — ${alt.explanation}`);
    if (precedents.length) lines.push(`Precedents: ${precedents.map(precedentText).join(' | ')}`);
    const nextStepForHuman =
      bet.status === 'refused'
        ? 'A human can revise the window, effect size or metric on the bet card, then accept it.'
        : bet.status === 'accepted'
          ? 'The bet was auto-accepted under the site’s built-in-metrics setting and is waiting for go-live.'
          : 'A human must accept the draft on the epic card in Jira before measurement starts.';
    lines.push(nextStepForHuman);
    return {
      ok: true,
      summary: lines.join('\n'),
      bet: betSummary(bet, measurability),
      measurability: {
        measurable: measurability.measurable,
        mde,
        targetDelta: measurability.targetDelta,
        windowDays: measurability.windowDays,
        baselineDays: measurability.baselineDays,
        baselineMean: measurability.baselineMean,
        baselineSd: measurability.baselineSd,
        explanation: measurability.explanation,
        smallestWindowDays: measurability.smallestWindowDays,
        suggestedAlternative: alt,
      },
      precedents: precedents.map((p) => ({
        epicKey: p.epicKey,
        summary: p.epicSummary,
        verdict: p.verdict,
        grade: p.grade,
        headline: p.headline,
        closedAt: p.closedAt,
      })),
      nextStepForHuman,
    };
  } catch (err) {
    return {
      ok: false,
      summary: `Could not draft a bet: ${err instanceof Error ? err.message : String(err)}`,
      bet: null,
      measurability: null,
      precedents: [],
      nextStepForHuman: 'Resolve the error, then retry or ask a human to draft the bet from the epic card.',
    };
  }
}

export interface CheckMeasurabilityActionResult {
  ok: boolean;
  summary: string;
  epicKey: string;
  measurable: boolean | null;
  metricId: string | null;
  metricName: string | null;
  delta: number | null;
  direction: string | null;
  windowDays: number | null;
  mde: number | null;
  baselineFrom: string | null;
  baselineTo: string | null;
  baselineDays: number | null;
  baselineMean: number | null;
  baselineSd: number | null;
  smallestWindowDays: number | null;
  suggestedAlternative: { metricId: string; metricName: string; mde: number; explanation: string } | null;
  explanation: string;
}

/** Action `check_measurability`: power check from real baseline variance. Read-only. */
export async function actionCheckMeasurability(
  ctx: Ctx,
  input: { epicKey?: string; metricId?: string; delta?: number; windowDays?: number; direction?: 'increase' | 'decrease' },
): Promise<CheckMeasurabilityActionResult> {
  const epicKey = (input.epicKey ?? '').trim().toUpperCase();
  if (!epicKey) {
    return {
      ok: false,
      summary: 'Ask which Jira epic to check (for example ENG-123). No data was read or changed.',
      epicKey: '',
      measurable: null,
      metricId: null,
      metricName: null,
      delta: null,
      direction: null,
      windowDays: null,
      mde: null,
      baselineFrom: null,
      baselineTo: null,
      baselineDays: null,
      baselineMean: null,
      baselineSd: null,
      smallestWindowDays: null,
      suggestedAlternative: null,
      explanation: 'Missing epic key.',
    };
  }
  try {
    const delta = typeof input.delta === 'number' && input.delta > 0 && input.delta <= 5 ? input.delta : undefined;
    const windowDays = typeof input.windowDays === 'number' && Number.isInteger(input.windowDays) && input.windowDays >= 1 && input.windowDays <= 180 ? input.windowDays : undefined;
    const r = await checkMeasurabilityForEpic(ctx, {
      epicKey,
      metricId: input.metricId,
      delta,
      windowDays,
      direction: input.direction,
    });
    const mde = Number.isFinite(r.mde) ? Number(r.mde.toFixed(3)) : null;
    const alt = r.suggestedAlternative
      ? {
          metricId: r.suggestedAlternative.metricId,
          metricName: r.suggestedAlternative.metricName,
          mde: Number.isFinite(r.suggestedAlternative.mde) ? Number(r.suggestedAlternative.mde.toFixed(3)) : 0,
          explanation: `${r.suggestedAlternative.metricName} has higher volume (about ${r.suggestedAlternative.weeklyAverage.toFixed(1)} per week), so its minimum detectable effect is ${Number.isFinite(r.suggestedAlternative.mde) ? pct(r.suggestedAlternative.mde, 1) : 'smaller'} in the same window.`,
        }
      : null;
    const summary = `${r.measurable ? 'Measurable' : 'Not measurable'}: ${r.metricName} ${r.direction} ${Math.round(r.delta * 100)}% within ${r.windowDays} days has a minimum detectable effect of ${mde !== null ? pct(mde, 1) : 'unknown'} from ${r.baselineDays} baseline days (${r.baselineFrom} to ${r.baselineTo}). ${r.explanation}${alt ? ` Suggested alternative: ${alt.metricName} — ${alt.explanation}` : ''}`;
    return {
      ok: true,
      summary,
      epicKey,
      measurable: r.measurable,
      metricId: r.metricId,
      metricName: r.metricName,
      delta: r.delta,
      direction: r.direction,
      windowDays: r.windowDays,
      mde,
      baselineFrom: r.baselineFrom,
      baselineTo: r.baselineTo,
      baselineDays: r.baselineDays,
      baselineMean: r.baselineMean,
      baselineSd: r.baselineSd,
      smallestWindowDays: r.smallestWindowDays,
      suggestedAlternative: alt,
      explanation: r.explanation,
    };
  } catch (err) {
    return {
      ok: false,
      summary: `Could not check measurability: ${err instanceof Error ? err.message : String(err)}`,
      epicKey,
      measurable: null,
      metricId: null,
      metricName: null,
      delta: null,
      direction: null,
      windowDays: null,
      mde: null,
      baselineFrom: null,
      baselineTo: null,
      baselineDays: null,
      baselineMean: null,
      baselineSd: null,
      smallestWindowDays: null,
      suggestedAlternative: null,
      explanation: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface VerdictActionResult {
  ok: boolean;
  summary: string;
  found: boolean;
  betId: string | null;
  epicKey: string | null;
  status: BetRecord['status'] | null;
  verdict: {
    label: string;
    headline: string;
    effect: number | null;
    interval: { lo: number | null; hi: number | null; level: 0.9 };
    method: string;
    grade: string;
    gradeReason: string;
    goLivePrecision: 'deployment' | 'flag_activation' | 'release_date';
    goLiveAt: string;
    windowFrom: string;
    windowTo: string;
    baselineFrom: string;
    baselineDays: number;
    windowDays: number;
    observedTotal: number;
    counterfactualTotal: number;
    explanation: string;
    confounders: { title: string; kind: string; at: string; overlap: number; proximity: number; score: number; blocksAttribution: boolean; url: string | null }[];
    guardrails: { name: string; effect: number; margin: number; breached: boolean }[];
    cohort: { used: boolean; brokenSplit: boolean; detail: string };
    blockingConfounder: boolean;
    recordedAt: string;
  } | null;
  notClosedYet: { goLiveAt: string | null; goLivePrecision: string | null; goLiveSource: string | null; windowFrom: string | null; windowTo: string | null; progress: { day: number; windowDays: number; effect: number | null } | null; refusal: string | null } | null;
}

function verdictText(bet: BetRecord, v: VerdictRecord): string {
  const r = v.result;
  const lines: string[] = [];
  lines.push(`${bet.epicKey} (${bet.epicSummary}): ${v.headline}`);
  lines.push(v.explanation);
  lines.push(
    `Structured: verdict=${v.verdict}; effect=${r.effect === null ? 'not estimated' : pct(r.effect, 1)}; 90% interval=${r.lo !== null ? pct(r.lo, 1) : 'n/a'} to ${r.hi !== null ? pct(r.hi, 1) : 'n/a'}; method=${r.method}; grade=${v.grade}; go-live=${bet.goLiveAt ?? r.windowFrom} (${r.goLivePrecision}); window=${r.windowFrom} to ${r.windowTo}; baseline=${r.counterfactual.baselineDays} days from ${r.baselineFrom}; observed=${r.observedTotal} vs counterfactual=${r.counterfactualTotal}.`,
  );
  lines.push(`Confounders (${r.confounders.length}): ${r.confounders.length ? r.confounders.slice(0, 6).map((c) => `${c.title} [${c.kind}] overlap ${c.overlap.toFixed(2)} × proximity ${c.proximity.toFixed(2)} = ${c.score.toFixed(2)}`).join('; ') : 'none found'}.`);
  if (r.cohort.used) lines.push(`Flag cohort mode used: ${r.cohort.detail}`);
  else if (r.cohort.brokenSplit) lines.push(`Flag cohort mode unavailable: broken split (${r.cohort.detail})`);
  return lines.join('\n');
}

async function resolveBet(ctx: Pick<Ctx, 'store'>, input: { betId?: string; epicKey?: string }): Promise<BetRecord | null> {
  if (input.betId) {
    const byId = await ctx.store.getBet(input.betId);
    if (byId) return byId;
  }
  const epicKey = (input.epicKey ?? '').trim().toUpperCase();
  if (!epicKey) return null;
  const direct = await ctx.store.findBetByEpic(epicKey);
  if (direct) return direct;
  const release = publicReleaseKey(epicKey);
  return release ? ((await ctx.store.findBetByEpic(release)) ?? null) : null;
}

/** "Jira Server 8.21.0" or "CONFSERVER 7.14.0" -> the key of that imported public release. */
export function publicReleaseKey(text: string): string | null {
  const version = text.match(/\b\d+\.\d+(?:\.\d+)?\b/)?.[0];
  if (!version) return null;
  const project = /\bCONF(?:SERVER|LUENCE)/i.test(text) ? 'CONFSERVER' : /\bJ(?:RASERVER|IRA)/i.test(text) ? 'JRASERVER' : null;
  return project ? `pjd:${project}@${version.split('.').length === 2 ? `${version}.0` : version}` : null;
}

/** Action `get_verdict`: structured verdict straight from storage. Never recomputes or guesses. */
export async function actionGetVerdict(ctx: Ctx, input: { epicKey?: string; betId?: string }): Promise<VerdictActionResult> {
  const empty = {
    found: false,
    betId: null,
    epicKey: null,
    status: null,
    verdict: null,
    notClosedYet: null,
  };
  if (!input.betId && !(input.epicKey ?? '').trim()) {
    return { ok: false, summary: 'Ask which epic (for example ENG-123) or bet id to look up. Nothing was changed.', ...empty };
  }
  if (!input.betId && /\b(all|every|overall|average)\b/i.test(input.epicKey ?? '')) {
    const closed = (await ctx.store.listBets()).filter((b) => betOrigin(b) !== 'site' && b.status === 'closed');
    const records = await Promise.all(closed.map((b) => ctx.store.getVerdict(b.id)));
    const average = releaseAverage(
      records.flatMap((r) => (r ? [{ method: r.result.method, day: r.result.windowFrom, effect: r.effect }] : [])),
      ctx.settings.historyMargin,
    );
    const counts = (v: string) => records.filter((r) => r?.verdict === v).length;
    return {
      ok: true,
      summary: average
        ? `All ${average.releases} past releases together: ${average.verdict}. Bug reports in the 28 days after a release averaged ${pct(average.effect)} against the forecast (90% interval ${pct(average.lo)} to ${pct(average.hi)}). One by one: ${counts('Within guardrail')} within guardrail, ${counts('Raised bug reports')} raised bug reports, ${counts("Can't tell")} can't tell.`
        : 'There are not enough measured past releases for a combined verdict yet.',
      ...empty,
      found: Boolean(average),
    };
  }
  const bet = await resolveBet(ctx, input);
  if (!bet) {
    return {
      ok: true,
      summary: `No bet has been drafted for ${input.epicKey ? input.epicKey.toUpperCase() : `bet ${input.betId}`}. Afterward has not measured it, so there is no verdict and no numbers to report.`,
      ...empty,
    };
  }
  const record = await ctx.store.getVerdict(bet.id);
  if (bet.status !== 'closed' || !record) {
    const lines: string[] = [];
    if (bet.status === 'refused') lines.push(`The bet for ${bet.epicKey} was refused as unmeasurable: ${bet.refusal ?? 'not enough data.'}`);
    else if (bet.status === 'draft') lines.push(`A bet for ${bet.epicKey} is drafted and waiting for a human to accept it. There is no verdict yet.`);
    else if (bet.status === 'rejected') lines.push(`The bet for ${bet.epicKey} was rejected. There is no verdict.`);
    else if (bet.status === 'accepted') lines.push(`The bet for ${bet.epicKey} is accepted and waiting for go-live. There is no verdict yet.`);
    else if (bet.status === 'measuring') lines.push(`The bet for ${bet.epicKey} is measuring (day ${bet.progress?.day ?? 0}/${bet.windowDays}). A verdict is only produced after ${bet.windowTo ?? 'the window closes'} in real time. No verdict numbers exist yet.`);
    else lines.push(`No verdict has been recorded for ${bet.epicKey}.`);
    if (bet.goLiveAt) lines.push(`Go-live: ${bet.goLiveAt} (${bet.goLivePrecision}).`);
    return {
      ok: true,
      summary: lines.join(' '),
      found: true,
      betId: bet.id,
      epicKey: bet.epicKey,
      status: bet.status,
      verdict: null,
      notClosedYet: {
        goLiveAt: bet.goLiveAt,
        goLivePrecision: bet.goLivePrecision,
        goLiveSource: bet.goLiveSource,
        windowFrom: bet.windowFrom,
        windowTo: bet.windowTo,
        progress: bet.progress,
        refusal: bet.refusal,
      },
    };
  }
  const r = record.result;
  return {
    ok: true,
    summary: verdictText(bet, record),
    found: true,
    betId: bet.id,
    epicKey: bet.epicKey,
    status: bet.status,
    verdict: {
      label: record.verdict,
      headline: record.headline,
      effect: r.effect,
      interval: { lo: r.lo, hi: r.hi, level: 0.9 },
      method: r.method,
      grade: r.grade,
      gradeReason: r.gradeReason,
      goLivePrecision: r.goLivePrecision,
      goLiveAt: bet.goLiveAt ?? r.windowFrom,
      windowFrom: r.windowFrom,
      windowTo: r.windowTo,
      baselineFrom: r.baselineFrom,
      baselineDays: r.counterfactual.baselineDays,
      windowDays: r.counterfactual.windowDays,
      observedTotal: r.observedTotal,
      counterfactualTotal: r.counterfactualTotal,
      explanation: r.explanation,
      confounders: r.confounders.map((c) => ({
        title: c.title,
        kind: c.kind,
        at: c.at,
        overlap: c.overlap,
        proximity: c.proximity,
        score: c.score,
        blocksAttribution: c.score >= 0.8,
        url: c.url ?? null,
      })),
      guardrails: r.guardrails.map((g) => ({ name: g.name, effect: g.effect, margin: g.margin, breached: g.breached })),
      cohort: { used: r.cohort.used, brokenSplit: r.cohort.brokenSplit, detail: r.cohort.detail ?? '' },
      blockingConfounder: Boolean(r.blockingConfounder),
      recordedAt: record.createdAt,
    },
    notClosedYet: null,
  };
}

export interface PrecedentsActionResult {
  ok: boolean;
  summary: string;
  precedents: { epicKey: string; epicSummary: string; metricName: string; verdict: string; grade: string; headline: string; effect: number | null; closedAt: string; similarity: number }[];
}

/** Action `find_precedents`: past closed outcomes for similar epics/components. Real verdicts only. */
export async function actionFindPrecedents(
  ctx: Ctx,
  input: { epicKey?: string; components?: string[]; metricId?: string; limit?: number },
): Promise<PrecedentsActionResult> {
  try {
    const limit = Math.min(10, Math.max(1, Number.isInteger(input.limit) ? (input.limit as number) : 5));
    const components = Array.isArray(input.components) ? input.components.filter((c) => typeof c === 'string' && c) : [];
    if (!input.epicKey && components.length === 0 && !input.metricId) {
      return {
        ok: false,
        summary: 'Ask for a Jira epic key (for example ENG-123), components, or a metric to find precedents. Without one there is nothing specific to compare.',
        precedents: [],
      };
    }
    const list = await findPrecedents(ctx, { epicKey: input.epicKey?.trim().toUpperCase(), components, metricId: input.metricId, limit });
    const summary = list.length
      ? `Found ${list.length} past outcome${list.length === 1 ? '' : 's'}:\n${list.map((p) => `- ${precedentText(p)} (closed ${p.closedAt.slice(0, 10)}). ${p.explanation}`).join('\n')}`
      : 'No closed verdicts exist yet for similar epics or components. Afterward only cites real recorded outcomes.';
    return {
      ok: true,
      summary,
      precedents: list.map((p) => ({
        epicKey: p.epicKey,
        epicSummary: p.epicSummary,
        metricName: p.metricName,
        verdict: p.verdict,
        grade: p.grade,
        headline: p.headline,
        effect: p.effect,
        closedAt: p.closedAt,
        similarity: p.similarity,
      })),
    };
  } catch (err) {
    return {
      ok: false,
      summary: `Could not look up precedents: ${err instanceof Error ? err.message : String(err)}`,
      precedents: [],
    };
  }
}

export interface ProposeNextStepActionResult {
  ok: boolean;
  summary: string;
  found: boolean;
  betId: string | null;
  epicKey: string | null;
  proposal: {
    kind: string;
    title: string;
    detail: string;
    approvalLabel: string;
    executesOutsideAfterward: boolean;
    requiresHumanApproval: true;
  } | null;
  approved: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  resultNote: string | null;
  summaryTextForEpic: string | null;
}

/**
 * Action `propose_next_step`: flag-off / iterate-or-retire / double-down proposal from the recorded
 * verdict. Read-only: a proposal is NEVER executed here. A human approves it on the verdict card.
 */
export async function actionProposeNextStep(ctx: Ctx, input: { epicKey?: string; betId?: string }): Promise<ProposeNextStepActionResult> {
  const base = { found: false, betId: null, epicKey: null, proposal: null, approved: false, approvedAt: null, approvedBy: null, resultNote: null, summaryTextForEpic: null };
  if (!input.betId && !(input.epicKey ?? '').trim()) {
    return { ok: false, summary: 'Ask which epic (or bet) to propose a next step for. Nothing was changed.', ...base };
  }
  const bet = await resolveBet(ctx, input);
  if (!bet) {
    return { ok: true, summary: `No bet exists for ${input.epicKey ? input.epicKey.toUpperCase() : `bet ${input.betId}`}, so there is no verdict and no next step to propose. Nothing was changed.`, ...base };
  }
  const state: NextStepState | null = await getNextStepState(ctx, bet);
  if (!state) {
    return {
      ok: true,
      summary: `There is no recorded verdict for ${bet.epicKey} yet (status: ${bet.status}), so Afterward cannot propose a next step. Nothing was changed.`,
      ...base,
      found: true,
      betId: bet.id,
      epicKey: bet.epicKey,
    };
  }
  const p = state.proposal;
  const lines = [
    state.approved
      ? `Next step already approved by ${state.approvedBy ?? 'a human'} on ${(state.approvedAt ?? '').slice(0, 10)}: ${p.title}.`
      : `Proposal (not executed — needs a human to approve): ${p.title}. ${p.detail}`,
    `Approval button on the verdict card: "${p.approvalLabel}".`,
  ];
  if (state.resultNote) lines.push(`Outcome: ${state.resultNote}`);
  return {
    ok: true,
    summary: lines.join('\n'),
    found: true,
    betId: bet.id,
    epicKey: bet.epicKey,
    proposal: {
      kind: p.kind,
      title: p.title,
      detail: p.detail,
      approvalLabel: p.approvalLabel,
      executesOutsideAfterward: p.executes,
      requiresHumanApproval: true,
    },
    approved: state.approved,
    approvedAt: state.approvedAt,
    approvedBy: state.approvedBy,
    resultNote: state.resultNote,
    summaryTextForEpic: `${p.title}. ${p.detail}`,
  };
}

/** Plain-text rendering for logs and the agent eval harness. */
export function actionSummary(result: { summary?: string }): string {
  return typeof result.summary === 'string' ? result.summary : '';
}
