import type {
  ControlSeries,
  CounterfactualSummary,
  Direction,
  GuardrailInput,
  GuardrailResult,
  MeasurementInput,
  SeriesPoint,
} from './types';
import { addDays, dayOfWeek, mulberry32, parseDay, quantile } from './stats';

export const BOOTSTRAP_REPLICATES = 2000;
export const BOOTSTRAP_BLOCK_DAYS = 7;
export const DEFAULT_ALPHA = 0.1;
const BOOTSTRAP_SEED = 0xa57e_2026;

export interface PreparedSeries {
  days: string[];
  baselineDays: number;
  windowDays: number;
  baseline: number[];
  window: number[];
}

export interface CounterfactualFit {
  method: 'weighted_control' | 'interrupted_time_series';
  weights: number[];
  fittedBaseline: number[];
  fittedWindow: number[];
  baselineMaPE: number | null;
  controlsUsed: { id: string; name?: string; weight: number }[];
  series: PreparedSeries;
}

export function baselineLength(windowDays: number): number {
  return Math.max(28, 2 * windowDays);
}

export function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((parseDay(toDay) - parseDay(fromDay)) / 86_400_000);
}

export function expectedSeriesDays(goLiveDay: string, baselineDays: number, windowDays: number): string[] {
  const out: string[] = [];
  for (let i = -baselineDays; i < windowDays; i++) out.push(addDays(goLiveDay, i));
  return out;
}

function indexPoints(points: readonly SeriesPoint[], label: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of points) {
    if (typeof p.value !== 'number' || !Number.isFinite(p.value)) {
      throw new Error(`${label}: non-finite value on ${p.day}`);
    }
    if (map.has(p.day)) throw new Error(`${label}: duplicate day ${p.day}`);
    map.set(p.day, p.value);
  }
  return map;
}

export function validateBetWindow(input: MeasurementInput): PreparedSeries {
  const { bet } = input;
  if (!Number.isInteger(bet.windowDays) || bet.windowDays < 1) throw new Error('windowDays must be a positive integer');
  if (!(bet.delta > 0) || !Number.isFinite(bet.delta)) throw new Error('delta must be a positive relative effect');
  const baselineDays = input.baselineDays ?? baselineLength(bet.windowDays);
  if (baselineDays < baselineLength(bet.windowDays)) {
    throw new Error(`baseline must be at least max(28, 2 × window) = ${baselineLength(bet.windowDays)} days`);
  }
  const days = expectedSeriesDays(bet.goLiveDay, baselineDays, bet.windowDays);
  const idx = indexPoints(input.points, 'points');
  const values: number[] = [];
  const missing: string[] = [];
  for (const day of days) {
    const v = idx.get(day);
    if (v === undefined) missing.push(day);
    else values.push(v);
  }
  if (missing.length) {
    throw new Error(`Series is missing ${missing.length} day(s) starting ${missing[0]} (need ${days[0]} through ${days[days.length - 1]})`);
  }
  return {
    days,
    baselineDays,
    windowDays: bet.windowDays,
    baseline: values.slice(0, baselineDays),
    window: values.slice(baselineDays),
  };
}

/** Day-of-week multiplicative factors estimated on the baseline, shrunk to 1, normalized to mean 1. */
export function dowFactors(days: readonly string[], values: readonly number[]): number[] {
  const m = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  const factors = new Array<number>(7).fill(1);
  if (values.length === 0 || !(m > 0)) return factors;
  const sums = new Array<number>(7).fill(0);
  const counts = new Array<number>(7).fill(0);
  for (let i = 0; i < values.length; i++) {
    const d = dayOfWeek(days[i]!);
    sums[d]! += values[i]!;
    counts[d]! += 1;
  }
  let total = 0;
  for (let d = 0; d < 7; d++) {
    // Prior: 2 pseudo-observations at the overall mean; shrinks sparse weekdays to 1.
    const f = (sums[d]! + 2 * m) / ((counts[d]! + 2) * m);
    factors[d] = f;
    total += f;
  }
  const norm = total / 7;
  return factors.map((f) => (norm > 0 ? f / norm : 1));
}

export function deseasonalize(days: readonly string[], values: readonly number[], factors: readonly number[]): number[] {
  return values.map((v, i) => {
    const f = factors[dayOfWeek(days[i]!)] ?? 1;
    return f > 0 ? v / f : v;
  });
}

/** Deterministic non-negative least squares by cyclic coordinate descent. */
export function nnls(A: readonly number[][], b: readonly number[], maxIter = 5000, tol = 1e-11): number[] {
  const k = A.length;
  if (k === 0) return [];
  const n = b.length;
  const w = new Array<number>(k).fill(0);
  const gram: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const rhs = new Array<number>(k).fill(0);
  for (let i = 0; i < k; i++) {
    const Ai = A[i]!;
    for (let j = i; j < k; j++) {
      const Aj = A[j]!;
      let s = 0;
      for (let t = 0; t < n; t++) s += Ai[t]! * Aj[t]!;
      gram[i]![j] = s;
      gram[j]![i] = s;
    }
    let s = 0;
    for (let t = 0; t < n; t++) s += Ai[t]! * b[t]!;
    rhs[i] = s;
  }
  for (let iter = 0; iter < maxIter; iter++) {
    let maxChange = 0;
    for (let j = 0; j < k; j++) {
      const denom = gram[j]![j]!;
      if (denom <= 1e-18) {
        w[j] = 0;
        continue;
      }
      let numerator = rhs[j]!;
      for (let l = 0; l < k; l++) {
        if (l !== j) numerator -= gram[j]![l]! * w[l]!;
      }
      const next = Math.max(0, numerator / denom);
      const change = Math.abs(next - w[j]!);
      if (change > maxChange) maxChange = change;
      w[j] = next;
    }
    if (maxChange < tol) break;
  }
  return w;
}

function alignControl(control: ControlSeries, days: readonly string[], label: string): number[] {
  const idx = indexPoints(control.points, label);
  return days.map((day) => {
    const v = idx.get(day);
    if (v === undefined) throw new Error(`${label} is missing day ${day}`);
    return v;
  });
}

export interface SeriesFitInput {
  betGoLiveDay: string;
  windowDays: number;
  baselineDays?: number;
  points: readonly SeriesPoint[];
  controls?: readonly ControlSeries[];
  /**
   * Flag cohort bets compare arms, so a new site with no history is valid. The fit is then empty
   * and the time-series effect is NaN instead of an error.
   */
  allowEmptyBaseline?: boolean;
}

/**
 * Fit the counterfactual on the baseline (weighted control group: non-negative
 * weights over deseasonalized control series). Falls back to deseasonalized
 * interrupted time series when no usable controls exist.
 */
export function fitCounterfactual(input: SeriesFitInput): CounterfactualFit & { series: PreparedSeries } {
  const draft: MeasurementInput = {
    bet: {
      metricId: 'fit',
      kind: 'continuous',
      delta: 0.1,
      direction: 'increase',
      windowDays: input.windowDays,
      goLiveDay: input.betGoLiveDay,
    },
    points: [...input.points],
    controls: input.controls ? [...input.controls] : undefined,
    goLivePrecision: 'release_date',
    baselineDays: input.baselineDays,
  };
  const series = validateBetWindow(draft);
  const { days, baselineDays, windowDays } = series;
  const baseDays = days.slice(0, baselineDays);
  const windowDaysArr = days.slice(baselineDays);
  const base = series.baseline;
  const baseMean = base.reduce((a, b) => a + b, 0) / baselineDays;
  if (!(baseMean > 0)) {
    if (!input.allowEmptyBaseline) throw new Error('Baseline mean must be positive to compute a relative effect');
    return {
      method: 'interrupted_time_series',
      weights: [],
      fittedBaseline: base.map(() => 0),
      fittedWindow: series.window.map(() => 0),
      baselineMaPE: null,
      controlsUsed: [],
      series,
    };
  }

  const treatFactors = dowFactors(baseDays, base);
  const yDeseason = deseasonalize(baseDays, base, treatFactors);

  const usable: { id: string; name?: string; baseD: number[]; winD: number[]; rawWin: number[]; factors: number[] }[] = [];
  for (const control of input.controls ?? []) {
    const raw = alignControl(control, days, `control ${control.id}`);
    const cBase = raw.slice(0, baselineDays);
    const cWin = raw.slice(baselineDays);
    const cMean = cBase.reduce((a, b) => a + b, 0) / baselineDays;
    if (!(cMean > 0)) continue;
    const cFactors = dowFactors(baseDays, cBase);
    // A control with a flat zero-variance baseline cannot explain anything. A level shift between
    // baseline and window is allowed (that is information), but non-finite values are not.
    if (!cBase.every((v) => Number.isFinite(v)) || !cWin.every((v) => Number.isFinite(v))) continue;
    usable.push({
      id: control.id,
      name: control.name,
      baseD: deseasonalize(baseDays, cBase, cFactors),
      winD: deseasonalize(windowDaysArr, cWin, cFactors),
      rawWin: cWin,
      factors: cFactors,
    });
  }

  let weights: number[] = [];
  if (usable.length > 0) {
    const A = usable.map((u) => u.baseD);
    weights = nnls(A, yDeseason);
    // Normalize tiny numerical dust to zero.
    weights = weights.map((w) => (w < 1e-9 ? 0 : w));
  }
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const useControls = usable.length > 0 && weights.some((w) => w > 0) && totalWeight > 1e-8;

  let fittedBaseline: number[] = [];
  let fittedWindow: number[] = [];
  const controlsUsed: { id: string; name?: string; weight: number }[] = [];

  if (useControls) {
    fittedBaseline = baseDays.map((day, i) => {
      let v = 0;
      for (let k = 0; k < usable.length; k++) v += weights[k]! * usable[k]!.baseD[i]!;
      return v * treatFactors[dayOfWeek(day)]!;
    });
    fittedWindow = windowDaysArr.map((day, i) => {
      let v = 0;
      for (let k = 0; k < usable.length; k++) v += weights[k]! * usable[k]!.winD[i]!;
      return Math.max(0, v * treatFactors[dayOfWeek(day)]!);
    });
    usable.forEach((u, k) => {
      if (weights[k]! > 1e-9) controlsUsed.push({ id: u.id, name: u.name, weight: weights[k]! });
    });
  } else {
    // Interrupted time series: baseline mean with the series' own DOW shape.
    fittedBaseline = baseDays.map((day) => baseMean * treatFactors[dayOfWeek(day)]!);
    // Scale the baseline mean so the DOW factors preserve the baseline level.
    const fitBaseMean = fittedBaseline.reduce((a, b) => a + b, 0) / baselineDays;
    const level = fitBaseMean > 0 ? baseMean / fitBaseMean : baseMean;
    fittedBaseline = fittedBaseline.map((v) => v * level);
    fittedWindow = windowDaysArr.map((day) => baseMean * treatFactors[dayOfWeek(day)]!);
  }

  // MAPE on the baseline, guarding near-zero observations.
  const eps = Math.max(baseMean * 0.05, 1e-9);
  let ape = 0;
  for (let i = 0; i < baselineDays; i++) {
    ape += Math.abs(base[i]! - fittedBaseline[i]!) / Math.max(Math.abs(base[i]!), eps);
  }
  const baselineMaPE = ape / baselineDays;

  return {
    method: useControls ? 'weighted_control' : 'interrupted_time_series',
    weights: useControls ? weights : [],
    fittedBaseline,
    fittedWindow,
    baselineMaPE: Number.isFinite(baselineMaPE) ? baselineMaPE : null,
    controlsUsed,
    series,
  };
}

export interface EffectEstimate {
  effect: number;
  lo: number;
  hi: number;
  observedTotal: number;
  counterfactualTotal: number;
  method: 'weighted_control' | 'interrupted_time_series';
  baselineMaPE: number | null;
  controlsUsed: { id: string; name?: string; weight: number }[];
  baselineDays: number;
  windowDays: number;
  fit: CounterfactualFit;
}

export function ratioEffect(observed: readonly number[], counterfactual: readonly number[]): { effect: number; obsTotal: number; cfTotal: number } {
  let obsTotal = 0;
  let cfTotal = 0;
  for (let i = 0; i < observed.length; i++) {
    obsTotal += observed[i]!;
    cfTotal += counterfactual[i]!;
  }
  if (!(cfTotal > 0)) return { effect: Number.NaN, obsTotal, cfTotal };
  return { effect: (obsTotal - cfTotal) / cfTotal, obsTotal, cfTotal };
}

/**
 * Effect = (observed − counterfactual) / counterfactual over the window.
 * 90% interval by moving-block bootstrap (block = 7 days) of baseline residuals. Each repetition also
 * redraws the baseline itself, so the range includes how well the baseline level is known.
 */
export function estimateEffect(input: SeriesFitInput): EffectEstimate {
  const fit = fitCounterfactual(input);
  const { series } = fit;
  const observed = series.window;
  const counterfactual = fit.fittedWindow;
  const point = ratioEffect(observed, counterfactual);
  const { baselineDays, windowDays } = series;
  const residuals = series.baseline.map((y, i) => y - fit.fittedBaseline[i]!);
  const rng = mulberry32(BOOTSTRAP_SEED ^ baselineDays ^ (windowDays << 8));
  const effects: number[] = [];
  const blocks = Math.ceil(windowDays / BOOTSTRAP_BLOCK_DAYS);

  const baselineLevel = fit.fittedBaseline.reduce((a, b) => a + b, 0) / baselineDays;
  const baselineBlocks = Math.ceil(baselineDays / BOOTSTRAP_BLOCK_DAYS);

  for (let rep = 0; rep < BOOTSTRAP_REPLICATES; rep++) {
    const draws: number[] = [];
    for (let b = 0; b < blocks; b++) {
      const start = Math.floor(rng() * baselineDays);
      for (let j = 0; j < BOOTSTRAP_BLOCK_DAYS; j++) {
        draws.push(residuals[(start + j) % baselineDays]!);
      }
    }
    let levelError = 0;
    for (let b = 0; b < baselineBlocks; b++) {
      const start = Math.floor(rng() * baselineDays);
      for (let j = 0; j < BOOTSTRAP_BLOCK_DAYS; j++) levelError += residuals[(start + j) % baselineDays]!;
    }
    const level = baselineLevel > 0 ? Math.max(0, 1 + levelError / (baselineBlocks * BOOTSTRAP_BLOCK_DAYS) / baselineLevel) : 1;
    let obsTotal = 0;
    let cfTotal = 0;
    for (let t = 0; t < windowDays; t++) {
      const cf = Math.max(0, counterfactual[t]! * level + draws[t]!);
      cfTotal += cf;
      obsTotal += observed[t]!;
    }
    if (cfTotal > 0) effects.push((obsTotal - cfTotal) / cfTotal);
  }
  // Degenerate case: every bootstrap counterfactual collapsed to zero. Keep the point estimate visible.
  const lo = effects.length ? quantile(effects, DEFAULT_ALPHA / 2) : Number.NaN;
  const hi = effects.length ? quantile(effects, 1 - DEFAULT_ALPHA / 2) : Number.NaN;

  return {
    effect: point.effect,
    lo,
    hi,
    observedTotal: point.obsTotal,
    counterfactualTotal: point.cfTotal,
    method: fit.method,
    baselineMaPE: fit.baselineMaPE,
    controlsUsed: fit.controlsUsed,
    baselineDays,
    windowDays,
    fit,
  };
}

export function summarizeCounterfactual(est: CounterfactualSummary): CounterfactualSummary {
  return {
    method: est.method,
    controlsUsed: est.controlsUsed,
    baselineMaPE: est.baselineMaPE,
    baselineDays: est.baselineDays,
    windowDays: est.windowDays,
  };
}

/**
 * Partial effect for the daily "Measuring · day 9/21 · trending +6%" badge.
 * Uses the same fitted counterfactual, truncated to elapsed days.
 */
export function estimateProgress(input: SeriesFitInput, elapsedDays: number): { day: number; effect: number | null; observedTotal: number; counterfactualTotal: number } {
  const fit = fitCounterfactual(input);
  const { series } = fit;
  const windowDays = series.windowDays;
  const elapsed = Math.max(0, Math.min(windowDays, Math.floor(elapsedDays)));
  const day = elapsed === 0 ? 0 : elapsed;
  if (elapsed === 0) return { day, effect: null, observedTotal: 0, counterfactualTotal: 0 };
  const r = ratioEffect(series.window.slice(0, elapsed), fit.fittedWindow.slice(0, elapsed));
  return { day, effect: Number.isFinite(r.effect) ? r.effect : null, observedTotal: r.obsTotal, counterfactualTotal: r.cfTotal };
}

export function evaluateGuardrail(
  guardrail: GuardrailInput,
  window: { goLiveDay: string; windowDays: number; baselineDays?: number },
): GuardrailResult {
  const fit = fitCounterfactual({
    betGoLiveDay: window.goLiveDay,
    windowDays: window.windowDays,
    baselineDays: window.baselineDays,
    points: guardrail.points,
    controls: guardrail.controls,
  });
  const { series } = fit;
  const r = ratioEffect(series.window, fit.fittedWindow);
  const residuals = series.baseline.map((y, i) => y - fit.fittedBaseline[i]!);
  const rng = mulberry32((BOOTSTRAP_SEED ^ 0x9e3779b9 ^ series.baselineDays ^ (series.windowDays << 8)) >>> 0);
  const effects: number[] = [];
  const blocks = Math.ceil(series.windowDays / BOOTSTRAP_BLOCK_DAYS);
  for (let rep = 0; rep < BOOTSTRAP_REPLICATES; rep++) {
    const draws: number[] = [];
    for (let b = 0; b < blocks; b++) {
      const start = Math.floor(rng() * series.baselineDays);
      for (let j = 0; j < BOOTSTRAP_BLOCK_DAYS; j++) draws.push(residuals[(start + j) % series.baselineDays]!);
    }
    let obs = 0;
    let cf = 0;
    for (let t = 0; t < series.windowDays; t++) {
      cf += Math.max(0, fit.fittedWindow[t]! + draws[t]!);
      obs += series.window[t]!;
    }
    if (cf > 0) effects.push((obs - cf) / cf);
  }
  const lo = effects.length ? quantile(effects, DEFAULT_ALPHA / 2) : r.effect;
  const hi = effects.length ? quantile(effects, 1 - DEFAULT_ALPHA / 2) : r.effect;
  const sign = guardrail.worseDirection === 'increase' ? 1 : -1;
  const worseningEffect = r.effect * sign;
  const ciExcludesZeroWorse = sign === 1 ? lo > 0 : hi < 0;
  const breached = Number.isFinite(r.effect) && worseningEffect > guardrail.margin && ciExcludesZeroWorse;
  return {
    id: guardrail.id,
    name: guardrail.name,
    effect: Number.isFinite(r.effect) ? r.effect : 0,
    lo: Number.isFinite(lo) ? lo : 0,
    hi: Number.isFinite(hi) ? hi : 0,
    margin: guardrail.margin,
    worseDirection: guardrail.worseDirection,
    worseningEffect: Number.isFinite(worseningEffect) ? worseningEffect : 0,
    breached,
  };
}

export function directionSign(direction: Direction): 1 | -1 {
  return direction === 'increase' ? 1 : -1;
}

export function inBenefitSpace(effect: number | null, lo: number | null, hi: number | null, direction: Direction): { b: number | null; bLo: number | null; bHi: number | null } {
  if (effect === null || lo === null || hi === null) return { b: null, bLo: null, bHi: null };
  const s = directionSign(direction);
  const a = effect * s;
  const l = lo * s;
  const h = hi * s;
  return { b: a, bLo: Math.min(l, h), bHi: Math.max(l, h) };
}
