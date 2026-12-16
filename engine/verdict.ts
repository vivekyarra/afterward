import type {
  CohortResult,
  GuardrailResult,
  MeasurementInput,
  ScoredConfounder,
  Verdict,
  VerdictResult,
} from './types';
import { directionSign, estimateEffect, evaluateGuardrail, inBenefitSpace, summarizeCounterfactual } from './model';
import { evaluateCohort } from './cohort';
import { isHighConfounder, rankConfounders } from './confounders';
import { computeGrade } from './grade';
import { addDays, parseDay, pct, round } from './stats';

export const LOW_VOLUME_EVENTS = 30;
export const INSUFFICIENT_VOLUME_EVENTS = 10;

function shortDate(at: string): string {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(at) ? parseDay(at) : Date.parse(at);
  if (Number.isNaN(ms)) return at;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function pctInt(x: number): string {
  return `${(x * 100).toFixed(x * 100 < 10 ? 1 : 0)}%`;
}

function formatMethod(method: string, controlsUsed: { name?: string; id: string }[]): string {
  if (method === 'synthetic_control') {
    const names = controlsUsed.map((c) => c.name ?? c.id);
    return `synthetic control (${names.join(', ')})`;
  }
  if (method === 'cohort' || method === 'two_proportion_z_test' || method === 'difference_of_means') {
    return method === 'difference_of_means' ? 'flag cohort difference of means' : 'flag cohort two-proportion test';
  }
  return 'interrupted time series on its own baseline';
}

function effectiveCohort(input: MeasurementInput): CohortResult {
  if (!input.cohort) return { used: false, brokenSplit: false };
  return evaluateCohort(input.cohort);
}

/**
 * §6.6 — deterministic verdict.
 * Order: Harm (guardrail) → Can't tell (broken split / confounding / volume / unreadable interval) → Hit → Partial → Miss.
 */
export function computeVerdict(input: MeasurementInput): VerdictResult {
  const { bet } = input;
  if (!Number.isInteger(bet.windowDays) || bet.windowDays < 1) throw new Error('windowDays must be a positive integer');
  if (!(bet.delta > 0) || !Number.isFinite(bet.delta)) throw new Error('delta must be a positive relative effect');
  if (bet.direction !== 'increase' && bet.direction !== 'decrease') throw new Error('direction must be increase or decrease');
  const est = estimateEffect({
    betGoLiveDay: bet.goLiveDay,
    windowDays: bet.windowDays,
    baselineDays: input.baselineDays,
    points: input.points,
    controls: input.controls,
    allowEmptyBaseline: input.cohort !== undefined,
  });
  const { series } = est.fit;
  const controlsUsed = est.controlsUsed;
  const confounders = rankConfounders(input.confounders ?? [], { goLiveDay: bet.goLiveDay, windowDays: bet.windowDays });
  const highConfounders = confounders.filter(isHighConfounder);
  const blockingConfounder = highConfounders[0] ?? null;
  const cohort = effectiveCohort(input);

  // Guardrails are checked first, independent of the primary estimate or cohort.
  const guardrails: GuardrailResult[] = [];
  for (const g of input.guardrails ?? []) {
    guardrails.push(
      evaluateGuardrail(g, {
        goLiveDay: bet.goLiveDay,
        windowDays: bet.windowDays,
        baselineDays: input.baselineDays,
      }),
    );
  }
  const breached = guardrails.find((g) => g.breached) ?? null;

  const expectedEvents = bet.kind === 'count' ? est.counterfactualTotal : null;
  // In cohort mode the sample size is the number of users per arm, checked in evaluateCohort.
  const lowVolume = !cohort.used && expectedEvents !== null && expectedEvents < LOW_VOLUME_EVENTS;
  const insufficientVolume = !cohort.used && expectedEvents !== null && expectedEvents < INSUFFICIENT_VOLUME_EVENTS;
  const direction = directionSign(bet.direction);
  const delta = bet.delta;

  const rawEffect = Number.isFinite(est.effect) ? est.effect : null;
  const rawLo = Number.isFinite(est.lo) ? est.lo : null;
  const rawHi = Number.isFinite(est.hi) ? est.hi : null;

  // In cohort mode the arm comparison replaces the time-series effect.
  const activeEffect = cohort.used && cohort.effect !== undefined ? cohort.effect : rawEffect;
  const activeLo = cohort.used && cohort.lo !== undefined ? cohort.lo : rawLo;
  const activeHi = cohort.used && cohort.hi !== undefined ? cohort.hi : rawHi;
  const { b, bLo, bHi } = inBenefitSpace(activeEffect, activeLo, activeHi, bet.direction);

  const methodForGrade = cohort.used ? 'cohort' : est.method;
  const metricName = bet.metricName ?? bet.metricId;

  let verdict: Verdict;
  let canTellReason: 'overlapping' | 'broken_split' | 'not_enough_data' | 'inconclusive' | 'no_estimate' | null = null;

  if (breached) {
    verdict = 'Harm';
  } else if (cohort.brokenSplit) {
    verdict = "Can't tell";
    canTellReason = 'broken_split';
  } else if (blockingConfounder && !cohort.used) {
    verdict = "Can't tell";
    canTellReason = 'overlapping';
  } else if (b === null || bLo === null || bHi === null) {
    verdict = "Can't tell";
    canTellReason = cohort.detail && !cohort.used ? 'no_estimate' : 'no_estimate';
  } else if (insufficientVolume) {
    verdict = "Can't tell";
    canTellReason = 'not_enough_data';
  } else if (bLo > 0 && b >= delta) {
    verdict = 'Hit';
  } else if (bLo > 0 && b < delta) {
    verdict = 'Partial';
  } else if (bHi >= delta && bLo <= -delta / 2) {
    verdict = "Can't tell";
    canTellReason = 'inconclusive';
  } else if (bHi < delta && (bLo <= 0 || b < 0)) {
    verdict = 'Miss';
  } else {
    // Interval includes zero and is too wide to rule a hit in or out.
    verdict = "Can't tell";
    canTellReason = 'inconclusive';
  }

  const moderate = confounders.filter((c) => c.score >= 0.4 && c.score < 0.8).length;
  const low = confounders.filter((c) => c.score > 0 && c.score < 0.4).length;
  const gradeInput = computeGrade({
    baselineMaPE: est.baselineMaPE,
    method: methodForGrade,
    goLivePrecision: input.goLivePrecision,
    lowConfounders: cohort.used ? 0 : low,
    moderateConfounders: cohort.used ? 0 : moderate,
    lowVolume,
    cohortAvailable: input.cohort !== undefined && !cohort.brokenSplit,
    cohortUsed: cohort.used,
  });

  // ---- Plain-English explanation. Every number here comes from the deterministic results above.
  const targetText = `${bet.direction === 'increase' ? '+' : '−'}${pctInt(delta)}`;
  let explanation: string;

  if (verdict === 'Harm' && breached) {
    const guardPct = pct(breached.worseningEffect, 1);
    const sign = directionSign(breached.worseDirection);
    const worstEdge = sign === 1 ? breached.lo : breached.hi;
    explanation = `Harm: ${breached.name} moved ${guardPct}, past its ${pctInt(breached.margin)} guardrail margin (90% interval ${pct(breached.lo)} to ${pct(breached.hi)}, excluding zero). `;
    explanation += `The main metric moved ${pct(rawEffect, 1)}. Method: ${formatMethod(est.method, controlsUsed)} over ${bet.windowDays} days. `;
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
    void worstEdge;
  } else if (verdict === "Can't tell" && canTellReason === 'overlapping' && blockingConfounder) {
    const area = blockingConfounder.overlapReasons.includes('same_request_type') || blockingConfounder.overlapReasons.includes('same_metric_scope')
      ? 'the same request flow'
      : 'the same component';
    explanation = `Can't tell: ${blockingConfounder.title} also changed ${area} on ${shortDate(blockingConfounder.at)}. `;
    explanation += `We can't separate the two effects. Next time, ship behind a flag and we can. `;
    explanation += `For reference, ${metricName} moved ${pct(rawEffect, 1)} (90% interval ${pct(rawLo)} to ${pct(rawHi)}) against a ${targetText} target. `;
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
  } else if (verdict === "Can't tell" && canTellReason === 'broken_split') {
    explanation = `Can't tell: the flag split is broken. ${cohort.detail ?? ''} No outcome can be attributed until the split is fixed. `;
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
  } else if (verdict === "Can't tell" && canTellReason === 'not_enough_data') {
    explanation = `Can't tell: not enough data. Only about ${expectedEvents !== null ? Math.round(expectedEvents) : 0} ${metricName} events were expected in the ${bet.windowDays}-day window (fewer than ${INSUFFICIENT_VOLUME_EVENTS}). `;
    explanation += `The point estimate was ${pct(rawEffect, 1)} against a ${targetText} target. Choose a higher-volume metric or a longer window. `;
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
  } else if (verdict === "Can't tell" && canTellReason === 'no_estimate') {
    explanation = `Can't tell: ${cohort.detail ?? 'the data could not produce a relative effect estimate.'} `;
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
  } else if (verdict === "Can't tell") {
    explanation = `Can't tell: the 90% interval (${pct(activeLo, 1)} to ${pct(activeHi, 1)}, point estimate ${pct(activeEffect, 1)}) is too wide to separate a ${targetText} hit from no effect. `;
    explanation += `Method: ${formatMethod(cohort.used ? 'cohort' : est.method, controlsUsed)} over ${bet.windowDays} days. More data or a longer window would settle it. `;
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
  } else {
    const moved = pct(activeEffect, 1);
    const ci = `${pct(activeLo, 1)} to ${pct(activeHi, 1)}`;
    const methodText = cohort.used
      ? `flag cohort mode (${cohort.method === 'difference_of_means' ? 'difference of means' : 'two-proportion test'})`
      : formatMethod(est.method, controlsUsed);
    if (verdict === 'Hit') {
      explanation = `Hit: ${metricName} moved ${moved} (90% interval ${ci}) against a ${targetText} target over ${bet.windowDays} days. `;
    } else if (verdict === 'Partial') {
      explanation = `Partial: ${metricName} moved ${moved} (90% interval ${ci}) against a ${targetText} target over ${bet.windowDays} days. It moved in the intended direction, but less than the bet asked for. `;
    } else {
      explanation = `Miss: ${metricName} moved ${moved} (90% interval ${ci}) against a ${targetText} target over ${bet.windowDays} days. The change did not produce the result we bet on; you learned this doesn't move ${metricName} here. `;
    }
    explanation += cohort.used ? `Method: ${methodText}. ` : `Method: ${methodText} over a ${est.baselineDays}-day baseline. `;
    if (cohort.used && highConfounders.length > 0) {
      explanation += `Flag cohort mode makes this robust to ${highConfounders.map((c) => c.title).join(' and ')}. `;
    }
    explanation += `Confidence ${gradeInput.grade}: ${gradeInput.reason}`;
  }

  // ---- Headline (badge copy, §9)
  let headline: string;
  if (verdict === 'Harm' && breached) {
    headline = `Harm · ${breached.name} ${pct(breached.worseningEffect, 1)}`;
  } else if (verdict === "Can't tell") {
    const tail =
      canTellReason === 'overlapping' ? 'overlapping release' : canTellReason === 'broken_split' ? 'broken split' : canTellReason === 'not_enough_data' ? 'not enough data' : 'inconclusive';
    headline = `Can't tell · ${tail}`;
  } else {
    headline = `${verdict} · ${pct(activeEffect, 1)} (${gradeInput.grade})`;
  }

  const scoredForReport: ScoredConfounder[] = confounders;

  return {
    verdict,
    effect: activeEffect === null ? null : round(activeEffect),
    lo: activeLo === null ? null : round(activeLo),
    hi: activeHi === null ? null : round(activeHi),
    benefitEffect: b === null ? null : round(b),
    benefitLo: bLo === null ? null : round(bLo),
    benefitHi: bHi === null ? null : round(bHi),
    targetDelta: delta,
    alpha: 0.1,
    observedTotal: round(est.observedTotal),
    counterfactualTotal: round(est.counterfactualTotal),
    expectedEvents: expectedEvents === null ? null : round(expectedEvents),
    lowVolume,
    insufficientVolume,
    method: cohort.used ? `cohort:${cohort.method}` : est.method,
    counterfactual: summarizeCounterfactual(est),
    grade: gradeInput.grade,
    gradeReason: gradeInput.reason,
    gradeScore: gradeInput.score,
    explanation,
    headline,
    goLivePrecision: input.goLivePrecision,
    confounders: scoredForReport,
    highConfounders,
    blockingConfounder,
    guardrails,
    cohort,
    baselineFrom: series.days[0]!,
    baselineTo: series.days[series.baselineDays - 1]!,
    windowFrom: series.days[series.baselineDays]!,
    windowTo: series.days[series.days.length - 1]!,
  };
}

export const __internal = { effectiveCohort };
