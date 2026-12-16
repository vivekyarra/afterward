import type { SeriesPoint } from './types';
import { COHORT_MIN_USERS_PER_ARM } from './cohort';
import { baselineLength } from './model';
import { mean, normalInv, sd } from './stats';

export const POWER_Z = normalInv(0.95) + normalInv(0.80); // two-sided 90% CI, 80% power

export interface MeasurabilityInput {
  /** Baseline daily series BEFORE the change. At least 14 days recommended. */
  baseline: readonly SeriesPoint[];
  /** Target relative effect magnitude (e.g. 0.4 for 40%). */
  delta: number;
  /** Proposed measurement window in days. */
  windowDays: number;
  kind: 'count' | 'continuous';
  /** Optional higher-volume alternative in the same scope, already vetted by caller. */
  alternative?: { metricId: string; metricName: string; baseline: readonly SeriesPoint[] };
}

export interface MeasurabilityResult {
  measurable: boolean;
  /** Minimum detectable relative effect at 80% power with a 90% interval. */
  mde: number;
  targetDelta: number;
  windowDays: number;
  baselineDays: number;
  baselineMean: number;
  baselineSd: number;
  weeklyAverage: number;
  /** Smallest window (days) where MDE <= delta, capped at 180. Null when none is possible. */
  smallestWindowDays: number | null;
  suggestedAlternative: { metricId: string; metricName: string; mde: number; weeklyAverage: number } | null;
  explanation: string;
}

function relativeMde(varianceOfDaily: number, baselineDays: number, windowDays: number, baselineMean: number): number {
  if (!(baselineMean > 0) || !(varianceOfDaily > 0)) return baselineMean > 0 ? 0 : Number.POSITIVE_INFINITY;
  const seOfMeanDiff = Math.sqrt(varianceOfDaily * (1 / baselineDays + 1 / windowDays));
  return (POWER_Z * seOfMeanDiff) / baselineMean;
}

function dailyVariance(baseline: readonly SeriesPoint[], kind: 'count' | 'continuous'): { avg: number; variance: number } {
  const values = baseline.map((p) => p.value);
  const avg = mean(values);
  const observed = sd(values) ** 2;
  // For counts, the Poisson variance is the mean; use the larger of observed and Poisson so
  // overdispersion is respected and underdispersion does not produce false confidence.
  const variance = kind === 'count' ? Math.max(observed, avg) : observed;
  return { avg, variance };
}

/**
 * §6.8 — bet-time power check from real baseline variance.
 * MDE = (z0.95 + z0.80) × sd × sqrt(1/B + 1/W) / mean, with B = max(28, 2W).
 */
export function checkMeasurability(input: MeasurabilityInput): MeasurabilityResult {
  const { baseline, delta, kind, alternative } = input;
  if (!(delta > 0) || !Number.isFinite(delta)) throw new Error('delta must be a positive relative effect');
  if (!Number.isInteger(input.windowDays) || input.windowDays < 1) throw new Error('windowDays must be a positive integer');
  if (baseline.length < 14) {
    throw new Error('Need at least 14 days of baseline history to judge measurability');
  }
  const { avg, variance } = dailyVariance(baseline, kind);
  const baselineDays = baselineLength(input.windowDays);
  const mde = relativeMde(variance, baselineDays, input.windowDays, avg);
  const weeklyAverage = avg * 7;
  const measurable = Number.isFinite(mde) && mde <= delta + 1e-12;

  let smallestWindowDays: number | null = null;
  for (let w = input.windowDays; w <= 180; w++) {
    const m = relativeMde(variance, baselineLength(w), w, avg);
    if (Number.isFinite(m) && m <= delta + 1e-12) {
      smallestWindowDays = w;
      break;
    }
  }
  if (measurable) smallestWindowDays = input.windowDays;

  let suggestedAlternative: MeasurabilityResult['suggestedAlternative'] = null;
  if (!measurable && alternative) {
    const alt = dailyVariance(alternative.baseline, 'count');
    const altMde = relativeMde(alt.variance, baselineDays, input.windowDays, alt.avg);
    suggestedAlternative = {
      metricId: alternative.metricId,
      metricName: alternative.metricName,
      mde: altMde,
      weeklyAverage: alt.avg * 7,
    };
  }

  const targetPct = `${(delta * 100).toFixed(delta * 100 < 1 ? 1 : 0)}%`;
  const mdePct = Number.isFinite(mde) ? `${(mde * 100).toFixed(mde * 100 < 10 ? 1 : 0)}%` : '∞';
  const weeklyText = weeklyAverage >= 10 ? `${Math.round(weeklyAverage)}` : weeklyAverage.toFixed(1);
  let explanation: string;
  if (measurable) {
    explanation = `With about ${weeklyText} a week in the baseline, a ${targetPct} move is detectable in ${input.windowDays} days (minimum detectable effect ${mdePct}).`;
  } else {
    const altText = suggestedAlternative
      ? `, or measure ${suggestedAlternative.metricName} instead (it detects ${Number.isFinite(suggestedAlternative.mde) && suggestedAlternative.mde <= delta ? `a ${targetPct} move` : `${(suggestedAlternative.mde * 100).toFixed(0)}%`} in the same window)`
      : '';
    const fixText = smallestWindowDays && smallestWindowDays > input.windowDays
      ? `Measure for ${smallestWindowDays} days${altText}.`
      : altText
        ? `Measure ${suggestedAlternative!.metricName} instead.`
        : 'Choose a higher-volume metric or a smaller target effect.';
    explanation = `This metric averages ${weeklyText} a week. A ${targetPct} move can't be detected in ${input.windowDays} days: the minimum detectable effect is ${mdePct}. ${fixText}`;
  }

  return {
    measurable,
    mde,
    targetDelta: delta,
    windowDays: input.windowDays,
    baselineDays,
    baselineMean: avg,
    baselineSd: Math.sqrt(variance),
    weeklyAverage,
    smallestWindowDays,
    suggestedAlternative,
    explanation,
  };
}

export interface CohortMeasurabilityInput {
  /** Planned unique users across both arms during the window. */
  expectedUsers: number;
  /** Planning assumption for the control arm's conversion rate, 0-1. */
  baselineRate: number;
  /** Target relative effect. */
  delta: number;
  windowDays: number;
}

/**
 * Bet-time power check for a 50/50 flag bet. It compares arms, so it needs planned traffic and a
 * planning conversion rate instead of baseline history. Same 90% interval and 80% power as above.
 * MDE = (z0.95 + z0.80) x sqrt(2 p (1 - p) / n) / p, with n users per arm.
 */
export function checkCohortMeasurability(input: CohortMeasurabilityInput): MeasurabilityResult {
  const { expectedUsers, baselineRate: p, delta, windowDays } = input;
  if (!(delta > 0) || !Number.isFinite(delta)) throw new Error('delta must be a positive relative effect');
  if (!(p > 0 && p < 1)) throw new Error('baselineRate must be between 0 and 1');
  if (!(expectedUsers >= 2)) throw new Error('expectedUsers must be at least 2');
  const perArm = Math.floor(expectedUsers / 2);
  const spread = POWER_Z * Math.sqrt(2 * p * (1 - p));
  const mde = spread / Math.sqrt(perArm) / p;
  const reachable = p * (1 + delta) <= 1;
  const enoughUsers = perArm >= COHORT_MIN_USERS_PER_ARM;
  const measurable = reachable && enoughUsers && mde <= delta + 1e-12;
  const needed = 2 * Math.max(COHORT_MIN_USERS_PER_ARM, Math.ceil((spread / (p * delta)) ** 2));
  const asPct = (x: number) => `${(x * 100).toFixed(0)}%`;
  const basis = `Planned as a 50/50 flag test with about ${expectedUsers} visitors and an assumed ${asPct(p)} rate without the change`;
  const explanation = measurable
    ? `${basis}: a ${asPct(delta)} move is detectable in ${windowDays} days (minimum detectable effect ${asPct(mde)}).`
    : !reachable
      ? `${basis}: a ${asPct(delta)} rise would need a rate above 100%. Choose a smaller target.`
      : `${basis}: a ${asPct(delta)} move can't be detected (minimum detectable effect ${asPct(mde)}). It needs about ${needed} visitors, or a bolder change.`;
  return {
    measurable,
    mde,
    targetDelta: delta,
    windowDays,
    baselineDays: 0,
    baselineMean: p,
    baselineSd: Math.sqrt(p * (1 - p)),
    weeklyAverage: (expectedUsers / windowDays) * 7,
    smallestWindowDays: measurable ? windowDays : null,
    suggestedAlternative: null,
    explanation,
  };
}
