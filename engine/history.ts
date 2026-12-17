import { computeGrade } from './grade';
import { estimateEffect, summarizeCounterfactual } from './model';
import { addDays } from './stats';
import { LOW_VOLUME_EVENTS } from './verdict';
import type { CalibratedForecast } from './calibrated';
import type {
  ControlSeries,
  Grade,
  GoLivePrecision,
  HistoryVerdict,
  ScoredConfounder,
  SeriesPoint,
} from './types';

/**
 * history verdicts for releases with no recorded bet.
 *
 * Backfilled releases (including real public Jira history) never get Hit / Partial / Miss:
 * the intent behind them is unknown and Afterward must not invent one. They are judged against
 * one stated default rule, shown on screen:
 *
 *   "A release should not raise bug reports by more than 25%."
 *
 * Verdicts:
 *   Within guardrail      the whole 90% interval of the change sits below the margin
 *   Raised bug reports    the interval excludes 0 and the point estimate is at or above the margin
 *   Can't tell            anything else, an overlapping release in the window, an unadjusted
 *                         seasonal effect, or too little data
 *
 * The margin is an admin setting (default 25%), not a per-release choice.
 */
export type { HistoryVerdict };

export const DEFAULT_HISTORY_MARGIN = 0.25;

export interface HistoryVerdictInput {
  points: SeriesPoint[];
  controls?: ControlSeries[];
  goLiveDay: string;
  windowDays: number;
  baselineDays?: number;
  /** Relative increase that still counts as "within guardrail". Default 0.25 (25%). */
  margin?: number;
  /** Another release of the same product inside the window: the effects cannot be separated. */
  overlappingRelease?: { name: string; day: string } | null;
  /** A known seasonal effect that makes the window unreadable (e.g. the December holidays). */
  seasonalNote?: string | null;
  /** Calibrated forecast, when the product has a long enough history. Replaces the short-baseline estimate. */
  forecast?: CalibratedForecast | null;
}

export interface HistoryVerdictResult {
  verdict: HistoryVerdict;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  margin: number;
  observedTotal: number;
  counterfactualTotal: number;
  expectedEvents: number | null;
  lowVolume: boolean;
  method: string;
  counterfactual: ReturnType<typeof summarizeCounterfactual>;
  grade: Grade;
  gradeReason: string;
  gradeScore: number;
  explanation: string;
  headline: string;
  goLivePrecision: GoLivePrecision;
  confounders: ScoredConfounder[];
  overlappingRelease: { name: string; day: string } | null;
  seasonalNote: string | null;
  baselineFrom: string;
  baselineTo: string;
  windowFrom: string;
  windowTo: string;
}

function fmtPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'an unknown amount';
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
}

export function computeHistoryVerdict(input: HistoryVerdictInput): HistoryVerdictResult {
  if (!Number.isInteger(input.windowDays) || input.windowDays < 1) throw new Error('windowDays must be a positive integer');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.goLiveDay)) throw new Error('goLiveDay must be YYYY-MM-DD');
  const margin = input.margin ?? DEFAULT_HISTORY_MARGIN;
  if (!(margin > 0) || !Number.isFinite(margin)) throw new Error('margin must be a positive relative effect');

  const short = estimateEffect({
    betGoLiveDay: input.goLiveDay,
    windowDays: input.windowDays,
    baselineDays: input.baselineDays,
    points: input.points,
    controls: input.controls,
  });
  const f = input.forecast ?? null;
  const est = f
    ? { ...short, effect: f.effect, lo: f.lo, hi: f.hi, observedTotal: f.observed, counterfactualTotal: f.expected, baselineDays: f.baselineDays, baselineMaPE: null, controlsUsed: [], method: 'calibrated_forecast' as const }
    : short;
  const baselineDays = est.baselineDays;
  const effect = Number.isFinite(est.effect) ? est.effect : null;
  const lo = Number.isFinite(est.lo) ? est.lo : null;
  const hi = Number.isFinite(est.hi) ? est.hi : null;
  const expectedEvents = est.counterfactualTotal;
  const lowVolume = expectedEvents < LOW_VOLUME_EVENTS;
  // a history release needs at least 30 expected bug reports in its 28-day window to judge
  // the guardrail at all. Below that the answer is "Can't tell", not a lucky interval.
  const insufficientVolume = expectedEvents < LOW_VOLUME_EVENTS;
  const overlappingRelease = input.overlappingRelease ?? null;
  // The calibrated forecast already includes the holiday pattern of earlier years.
  const seasonalNote = f ? null : (input.seasonalNote ?? null);

  let verdict: HistoryVerdict;
  let explanation: string;
  if (overlappingRelease) {
    verdict = "Can't tell";
    explanation = `Can't tell: ${overlappingRelease.name} was also released on ${overlappingRelease.day}, inside this ${input.windowDays}-day window. The two effects cannot be separated.`;
  } else if (seasonalNote) {
    verdict = "Can't tell";
    explanation = `Can't tell: ${seasonalNote}.`;
  } else if (insufficientVolume) {
    verdict = "Can't tell";
    explanation = `Can't tell: not enough data. About ${Math.floor(expectedEvents)} bug reports were expected in the ${input.windowDays}-day window, fewer than ${LOW_VOLUME_EVENTS}.`;
  } else if (effect === null || lo === null || hi === null) {
    verdict = "Can't tell";
    explanation = "Can't tell: the counterfactual could not be formed from this series, so no change can be attributed to the release.";
  } else if (hi < margin) {
    verdict = 'Within guardrail';
    explanation = `Within guardrail: bug reports changed by ${fmtPct(effect)} (90% interval ${fmtPct(lo)} to ${fmtPct(hi)}), and the whole interval stays below the +${(margin * 100).toFixed(0)}% margin.`;
  } else if (lo > 0 && effect >= margin) {
    verdict = 'Raised bug reports';
    explanation = `Raised bug reports: ${fmtPct(effect)} (90% interval ${fmtPct(lo)} to ${fmtPct(hi)}). The interval excludes 0 and the point estimate is at or above the +${(margin * 100).toFixed(0)}% margin.`;
  } else {
    verdict = "Can't tell";
    explanation = `Can't tell: the change was ${fmtPct(effect)} (90% interval ${fmtPct(lo)} to ${fmtPct(hi)}), which does not clear the +${(margin * 100).toFixed(0)}% margin with enough certainty.`;
  }

  if (f?.holidayAdjusted) explanation += ' The forecast includes the usual December slowdown.';

  const grade = computeGrade({
    baselineMaPE: est.baselineMaPE,
    method: est.method,
    goLivePrecision: 'release_date',
    lowConfounders: 0,
    moderateConfounders: 0,
    lowVolume,
    cohortAvailable: false,
  });

  const headline =
    verdict === 'Within guardrail'
      ? `Within guardrail · ${fmtPct(effect)}`
      : verdict === 'Raised bug reports'
        ? `Raised bug reports · ${fmtPct(effect)}`
        : `Can't tell${overlappingRelease ? ' · overlapping release' : lowVolume ? ' · not enough data' : ''}`;

  return {
    verdict,
    effect,
    lo,
    hi,
    margin,
    observedTotal: est.observedTotal,
    counterfactualTotal: est.counterfactualTotal,
    expectedEvents,
    lowVolume,
    method: est.method,
    counterfactual: summarizeCounterfactual({ method: est.method, controlsUsed: est.controlsUsed, baselineMaPE: est.baselineMaPE, baselineDays: est.baselineDays, windowDays: est.windowDays }),
    grade: grade.grade,
    gradeReason: grade.reason,
    gradeScore: grade.score,
    explanation,
    headline,
    goLivePrecision: 'release_date',
    confounders: [],
    overlappingRelease,
    seasonalNote,
    baselineFrom: addDays(input.goLiveDay, -baselineDays),
    baselineTo: addDays(input.goLiveDay, -1),
    windowFrom: input.goLiveDay,
    windowTo: addDays(input.goLiveDay, input.windowDays - 1),
  };
}
