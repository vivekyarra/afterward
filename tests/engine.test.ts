import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  BOOTSTRAP_REPLICATES,
  DEFAULT_ALPHA,
  addDays,
  checkCohortMeasurability,
  checkMeasurability,
  chiSquare1Sf,
  computeGrade,
  computeHistoryVerdict,
  computeVerdict,
  dayOfWeek,
  estimateProgress,
  formatDay,
  mulberry32,
  nnls,
  normalCdf,
  normalInv,
  overlapScore,
  parseDay,
  pct,
  quantile,
  rankConfounders,
  scoreConfounder,
  DEFAULT_HISTORY_MARGIN,
  type ConfounderCandidate,
  type ControlSeries,
  type FlagCohortInput,
  type GuardrailInput,
  type MeasurementInput,
  type SeriesPoint,
  pooledEffect,
} from '../engine';
import { loadBundledPublicDataset, publicDatasetCalibrator } from '../src/backend/public-dataset';

const GO_LIVE = '2026-01-29'; // baseline starts 2026-01-01 for window 14

function series(start: string, n: number, fn: (i: number, day: string) => number): SeriesPoint[] {
  return Array.from({ length: n }, (_, i) => {
    const day = addDays(start, i);
    return { day, value: Math.max(0, fn(i, day)) };
  });
}

function smooth(i: number, phase: number): number {
  const dow = [0.9, 1.05, 1.08, 1.02, 1.0, 0.92, 0.78];
  const d = dayOfWeek(addDays('2026-01-01', i));
  return (1 + 0.18 * Math.sin(i / 3.1 + phase) + 0.07 * Math.sin(i / 1.7 + phase * 2)) * dow[d]!;
}

interface ScenarioOpts {
  windowDays?: number;
  lift?: number; // relative lift applied to the treatment's counterfactual in the window
  targetDelta?: number;
  direction?: 'increase' | 'decrease';
  goLivePrecision?: 'deployment' | 'release_date';
  controls?: boolean;
}

function scenario(opts: ScenarioOpts = {}): { input: MeasurementInput; controlA: ControlSeries; controlB: ControlSeries } {
  const windowDays = opts.windowDays ?? 14;
  const baselineDays = Math.max(28, 2 * windowDays);
  const total = baselineDays + windowDays;
  const start = addDays(GO_LIVE, -baselineDays);
  const lift = opts.lift ?? 0.15;
  const controlA: ControlSeries = { id: 'ctrl-a', name: 'Other component', points: series(start, total, (i) => 120 * smooth(i, 0.2)) };
  const controlB: ControlSeries = { id: 'ctrl-b', name: 'Other request type', points: series(start, total, (i) => 80 * smooth(i, 1.4) + 25) };
  const base = (i: number) => 0.65 * controlA.points[i]!.value + 0.35 * controlB.points[i]!.value * 0.95;
  const points = series(start, total, (i) => {
    const residual = 1.2 * Math.sin(i * 1.37) + 0.8 * Math.cos(i * 0.71);
    const counterfactual = base(i) + residual;
    if (i < baselineDays) return counterfactual;
    return Math.max(0, counterfactual * (1 + lift));
  });
  const input: MeasurementInput = {
    bet: {
      id: 'bet-1',
      metricId: 'bug_inflow',
      metricName: 'bug inflow',
      kind: 'count',
      delta: opts.targetDelta ?? 0.1,
      direction: opts.direction ?? 'increase',
      windowDays,
      goLiveDay: GO_LIVE,
    },
    points,
    controls: opts.controls === false ? [] : [controlA, controlB],
    confounders: [],
    goLivePrecision: opts.goLivePrecision ?? 'deployment',
  };
  return { input, controlA, controlB };
}

describe('statistics primitives', () => {
  it('normal inverse and CDF are consistent', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(normalInv(0.95))).toBeCloseTo(0.95, 5);
    expect(normalInv(0.95)).toBeCloseTo(1.6448536, 5);
    expect(normalCdf(1.6448536)).toBeCloseTo(0.95, 5);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 4);
  });

  it('chi-square 1 df survival matches the normal two-sided tail', () => {
    expect(chiSquare1Sf(0)).toBe(1);
    expect(chiSquare1Sf(1.96 ** 2)).toBeCloseTo(0.05, 4);
    expect(chiSquare1Sf(10.828)).toBeCloseTo(0.001, 4);
  });

  it('quantile interpolates linearly', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([10, 20], 0.25)).toBe(12.5);
  });

  it('mulberry32 is deterministic', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    expect(Array.from({ length: 10 }, a)).toEqual(Array.from({ length: 10 }, b));
  });

  it('formats percentages and dates readably', () => {
    expect(pct(0.11)).toBe('+11.0%');
    expect(pct(-0.004)).toBe('−0.4%');
    expect(formatDay(parseDay('2026-02-01'))).toBe('2026-02-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  });
});

describe('NNLS', () => {
  it('recovers non-negative weights and refuses negative ones', () => {
    const x1 = [1, 2, 3, 4, 5];
    const x2 = [5, 4, 3, 2, 1];
    const y = x1.map((v, i) => 0.4 * v + 0.2 * x2[i]!);
    const w = nnls([x1, x2], y);
    expect(w[0]).toBeCloseTo(0.4, 5);
    expect(w[1]).toBeCloseTo(0.2, 5);
    const neg = nnls([x2], x1.map((v) => -v));
    expect(neg[0]).toBe(0);
  });
});

describe('outcome engine — verdicts', () => {
  it('detects a Hit when the weighted control shows a clean +15% lift', () => {
    const { input } = scenario({ lift: 0.15, targetDelta: 0.1 });
    const r = computeVerdict(input);
    expect(r.verdict).toBe('Hit');
    expect(r.effect).toBeGreaterThan(0.13);
    expect(r.effect).toBeLessThan(0.17);
    expect(r.lo!).toBeGreaterThan(0.1);
    expect(r.counterfactual.method).toBe('weighted_control');
    expect(r.counterfactual.controlsUsed.length).toBe(2);
    expect(r.grade).toBe('A');
    expect(r.headline).toMatch(/^Hit · \+1[0-9]\.[0-9]% \(A\)$/);
    expect(r.explanation).toContain('90% interval');
    expect(r.explanation).toContain('weighted control');
    expect(r.windowFrom).toBe(GO_LIVE);
    expect(r.windowTo).toBe(addDays(GO_LIVE, 13));
  });

  it('detects Partial when the effect is real but below the target', () => {
    const { input } = scenario({ lift: 0.06, targetDelta: 0.1 });
    const r = computeVerdict(input);
    expect(r.verdict).toBe('Partial');
    expect(r.effect).toBeGreaterThan(0.04);
    expect(r.effect).toBeLessThan(0.08);
    expect(r.explanation).toMatch(/^Partial:/);
  });

  it('calls a Miss when the metric did not move', () => {
    const { input } = scenario({ lift: 0, targetDelta: 0.1 });
    const r = computeVerdict(input);
    expect(r.verdict).toBe('Miss');
    expect(Math.abs(r.effect!)).toBeLessThan(0.02);
    expect(r.headline).toContain('Miss');
    expect(r.explanation).toMatch(/^Miss:/);
    expect(r.explanation).toContain('you learned');
  });

  it('detects a decrease bet correctly (direction = decrease)', () => {
    const { input } = scenario({ lift: -0.2, targetDelta: 0.1, direction: 'decrease' });
    const r = computeVerdict(input);
    expect(r.verdict).toBe('Hit');
    expect(r.effect).toBeLessThan(-0.15);
    expect(r.benefitEffect!).toBeGreaterThan(0.15);
    expect(r.explanation).toContain('−10%');
  });

  it('is deterministic: the same input yields the exact same verdict and interval', () => {
    const { input } = scenario();
    const a = computeVerdict(input);
    const b = computeVerdict(input);
    expect(a).toEqual(b);
    expect(a.lo).toBe(b.lo);
    expect(BOOTSTRAP_REPLICATES).toBe(2000);
    expect(DEFAULT_ALPHA).toBe(0.1);
  });

  it('falls back to interrupted time series with no controls and caps confidence at B', () => {
    const { input } = scenario({ controls: false, lift: 0.3, targetDelta: 0.1 });
    const r = computeVerdict(input);
    expect(r.counterfactual.method).toBe('interrupted_time_series');
    expect(r.verdict).toBe('Hit');
    expect(['A', 'B']).toContain(r.grade);
    expect(r.grade).toBe('B');
    expect(r.gradeReason).toContain('No usable control series');
  });

  it('drops precision when go-live is only the release date, and says so', () => {
    const { input } = scenario({ goLivePrecision: 'release_date' });
    const r = computeVerdict(input);
    expect(r.goLivePrecision).toBe('release_date');
    expect(r.grade).not.toBe('A');
    expect(r.gradeReason).toContain('release date');
  });

  it('marks low count volume, caps at C, and refuses a verdict when events are far too few', () => {
    const start = addDays(GO_LIVE, -28);
    const points = series(start, 42, () => 0.1);
    const input: MeasurementInput = {
      bet: { metricId: 'csat_esc', metricName: 'escalations', kind: 'count', delta: 0.2, direction: 'increase', windowDays: 14, goLiveDay: GO_LIVE },
      points,
      controls: [],
      confounders: [],
      goLivePrecision: 'deployment',
    };
    const r = computeVerdict(input);
    expect(r.verdict).toBe("Can't tell");
    expect(r.insufficientVolume).toBe(true);
    expect(r.lowVolume).toBe(true);
    expect(['C', 'D']).toContain(r.grade);
    expect(r.explanation).toContain('not enough data');
    expect(r.headline).toContain('not enough data');
  });

  it('caps at C (but still returns a verdict) when expected events are between 10 and 29', () => {
    const start = addDays(GO_LIVE, -28);
    // ~20 expected events in the 14-day window => baseline mean ~1.43/day; deterministic flat-ish
    const points = series(start, 42, (i) => 1.43 + (i % 2 === 0 ? -0.3 : 0.3));
    const input: MeasurementInput = {
      bet: { metricId: 'low_vol', metricName: 'low-volume tickets', kind: 'count', delta: 0.2, direction: 'increase', windowDays: 14, goLiveDay: GO_LIVE },
      points,
      controls: [],
      confounders: [],
      goLivePrecision: 'deployment',
    };
    const r = computeVerdict(input);
    expect(r.lowVolume).toBe(true);
    expect(r.insufficientVolume).toBe(false);
    expect(r.expectedEvents!).toBeGreaterThanOrEqual(10);
    expect(r.expectedEvents!).toBeLessThan(30);
    expect(r.grade).toBe('C');
    expect(r.verdict).not.toBe("Can't tell");
  });

  it('uses a valid flag cohort and stays robust to a high-overlap confounder', () => {
    const { input } = scenario({ lift: 0.15, targetDelta: 0.1 });
    const confounder: ConfounderCandidate = {
      ref: 'REL-42',
      title: 'Release 4.2',
      kind: 'version',
      at: '2026-02-03T10:00:00Z',
      overlapReasons: ['same_component'],
    };
    const blocked = computeVerdict({ ...input, confounders: [confounder] });
    expect(blocked.verdict).toBe("Can't tell");
    expect(blocked.headline).toBe("Can't tell · overlapping release");
    expect(blocked.explanation).toContain('Release 4.2 also changed the same component on 3 Feb');
    expect(blocked.explanation).toContain('Next time, ship behind a flag');

    const cohort: FlagCohortInput = {
      metricKind: 'proportion',
      exposed: { users: 5000, conversions: 620 },
      control: { users: 5000, conversions: 500 },
      expectedSplit: 0.5,
    };
    const rescued = computeVerdict({ ...input, confounders: [confounder], cohort, points: input.points });
    expect(rescued.cohort.used).toBe(true);
    expect(rescued.verdict).toBe('Hit');
    expect(rescued.headline).toMatch(/^Hit · \+2[0-9]\.[0-9]% \(A\)$/);
    expect(rescued.explanation).toContain('Flag cohort mode makes this robust to Release 4.2');
  });

  it("says Can't tell · broken split when the flag ratio check fails", () => {
    const { input } = scenario();
    const r = computeVerdict({
      ...input,
      cohort: { metricKind: 'proportion', exposed: { users: 5900, conversions: 700 }, control: { users: 4100, conversions: 410 }, expectedSplit: 0.5 },
    });
    expect(r.verdict).toBe("Can't tell");
    expect(r.cohort.brokenSplit).toBe(true);
    expect(r.headline).toBe("Can't tell · broken split");
    expect(r.explanation).toContain('flag split is broken');
  });

  it('supports cohort difference-of-means metrics', () => {
    const { input } = scenario();
    const r = computeVerdict({
      ...input,
      cohort: {
        metricKind: 'mean',
        exposed: { users: 4000, mean: 14.2, variance: 30 },
        control: { users: 4000, mean: 12.0, variance: 29 },
        expectedSplit: 0.5,
      },
    });
    expect(r.cohort.used).toBe(true);
    expect(r.cohort.method).toBe('difference_of_means');
    expect(r.verdict).toBe('Hit');
    expect(r.effect!).toBeCloseTo((14.2 - 12) / 12, 4);
  });

  it('checks guardrails first: Harm wins over a Hit on the primary metric', () => {
    const { input } = scenario({ lift: 0.15, targetDelta: 0.1 });
    const gs = scenario({ lift: 0.25, targetDelta: 0.1 });
    const guardrail: GuardrailInput = {
      id: 'support_tickets',
      name: 'support tickets',
      worseDirection: 'increase',
      margin: 0.05,
      kind: 'count',
      points: gs.input.points,
      controls: gs.input.controls,
    };
    const r = computeVerdict({ ...input, guardrails: [guardrail] });
    expect(r.verdict).toBe('Harm');
    expect(r.guardrails[0]!.breached).toBe(true);
    expect(r.headline).toMatch(/^Harm · support tickets \+2[45]\.[0-9]%$/);
    expect(r.explanation).toMatch(/^Harm: support tickets moved \+2[45]/);
    expect(r.explanation).toContain('past its 5.0% guardrail margin');
  });

  it('does not cry Harm when the guardrail is within its margin or improving', () => {
    const { input } = scenario({ lift: 0.15, targetDelta: 0.1 });
    const gs = scenario({ lift: -0.1, targetDelta: 0.1 });
    const guardrail: GuardrailInput = {
      id: 'support_tickets',
      name: 'support tickets',
      worseDirection: 'increase',
      margin: 0.05,
      kind: 'count',
      points: gs.input.points,
      controls: gs.input.controls,
    };
    const r = computeVerdict({ ...input, guardrails: [guardrail] });
    expect(r.verdict).toBe('Hit');
    expect(r.guardrails[0]!.breached).toBe(false);
  });

  it('handles a guardrail where lower is worse (decrease = worse)', () => {
    const { input } = scenario({ lift: 0.15, targetDelta: 0.1 });
    const gs = scenario({ lift: -0.2, targetDelta: 0.1 });
    const guardrail: GuardrailInput = {
      id: 'activation',
      name: 'activation',
      worseDirection: 'decrease',
      margin: 0.05,
      kind: 'continuous',
      points: gs.input.points,
      controls: gs.input.controls,
    };
    const r = computeVerdict({ ...input, guardrails: [guardrail] });
    expect(r.verdict).toBe('Harm');
    expect(r.headline).toContain('activation');
  });

  it("returns Can't tell · inconclusive for a very noisy series with a wide interval", () => {
    const start = addDays(GO_LIVE, -28);
    // Alternating 60/140 around a mean of 100, then a small 5% rise in the window.
    const points = series(start, 42, (i) => (i % 2 === 0 ? 60 : 140) + (i >= 28 ? 5 : 0));
    const input: MeasurementInput = {
      bet: { metricId: 'noisy', metricName: 'weekly signups', kind: 'continuous', delta: 0.1, direction: 'increase', windowDays: 14, goLiveDay: GO_LIVE },
      points,
      controls: [],
      confounders: [],
      goLivePrecision: 'deployment',
    };
    const r = computeVerdict(input);
    expect(r.verdict).toBe("Can't tell");
    expect(r.lo!).toBeLessThan(0.1);
    expect(r.explanation).toMatch(/^Can't tell:/);
    expect(r.headline).toContain("Can't tell");
  });

  it('computes the partial trend for the daily measuring badge', () => {
    const { input } = scenario({ lift: 0.15, targetDelta: 0.1 });
    const p5 = estimateProgress(
      { betGoLiveDay: GO_LIVE, windowDays: 14, points: input.points, controls: input.controls },
      5,
    );
    expect(p5.day).toBe(5);
    expect(p5.effect!).toBeGreaterThan(0.1);
    expect(p5.effect!).toBeLessThan(0.2);
    const p0 = estimateProgress({ betGoLiveDay: GO_LIVE, windowDays: 14, points: input.points, controls: input.controls }, 0);
    expect(p0.effect).toBeNull();
  });

  it('throws on malformed inputs instead of inventing numbers', () => {
    const { input } = scenario();
    expect(() => computeVerdict({ ...input, points: input.points.slice(0, 30) })).toThrow(/missing/);
    expect(() => computeVerdict({ ...input, bet: { ...input.bet, delta: 0 } })).toThrow(/delta/);
    expect(() => computeVerdict({ ...input, bet: { ...input.bet, windowDays: 0 } })).toThrow(/windowDays/);
  });
});

describe('confounders', () => {
  const window = { goLiveDay: GO_LIVE, windowDays: 14 };
  const base: Omit<ConfounderCandidate, 'ref' | 'at' | 'overlapReasons'> = { title: 'Other change', kind: 'work_item' };

  it('uses the overlap table', () => {
    expect(overlapScore({ overlapReasons: ['same_component'] })).toBe(1);
    expect(overlapScore({ overlapReasons: ['same_request_type'] })).toBe(1);
    expect(overlapScore({ overlapReasons: ['same_metric_scope'] })).toBe(1);
    expect(overlapScore({ overlapReasons: ['linked_incident'] })).toBe(0.8);
    expect(overlapScore({ overlapReasons: ['same_team_other_component'] })).toBe(0.3);
    expect(overlapScore({ overlapReasons: ['same_team_other_component'], overlap: 0.9 })).toBe(0.9);
  });

  it('scores overlap × proximity, with 3-day edges at 0.5', () => {
    const inside = scoreConfounder({ ...base, ref: 'A', at: '2026-02-03T10:00:00Z', overlapReasons: ['same_component'] }, window)!;
    expect(inside.score).toBe(1);
    expect(inside.insideWindow).toBe(true);

    const beforeEdge = scoreConfounder({ ...base, ref: 'B', at: '2026-01-26T00:00:00Z', overlapReasons: ['same_component'] }, window)!;
    expect(beforeEdge.proximity).toBe(0.5);
    expect(beforeEdge.score).toBe(0.5);

    const afterEdge = scoreConfounder({ ...base, ref: 'C', at: addDays(GO_LIVE, 15), overlapReasons: ['linked_incident'] }, window)!;
    expect(afterEdge.proximity).toBe(0.5);
    expect(afterEdge.score).toBe(0.4);

    expect(scoreConfounder({ ...base, ref: 'D', at: addDays(GO_LIVE, 20), overlapReasons: ['same_component'] }, window)).toBeNull();
    expect(scoreConfounder({ ...base, ref: 'E', at: addDays(GO_LIVE, -10), overlapReasons: ['same_component'] }, window)).toBeNull();
  });

  it('ranks confounders by score and treats 0.8 as high overlap', () => {
    const ranked = rankConfounders(
      [
        { ...base, ref: 'low', at: '2026-02-04T10:00:00Z', overlapReasons: ['same_team_other_component'] },
        { ...base, ref: 'incident', at: '2026-02-04T10:00:00Z', overlapReasons: ['linked_incident'] },
        { ...base, ref: 'same', at: '2026-02-02T10:00:00Z', overlapReasons: ['same_component'] },
        { ...base, ref: 'edge', at: '2026-01-27T10:00:00Z', overlapReasons: ['same_component'] },
      ],
      window,
    );
    expect(ranked.map((c) => c.ref)).toEqual(['same', 'incident', 'edge', 'low']);
    expect(ranked[1]!.score).toBe(0.8);
    expect(ranked.filter((c) => c.score >= 0.8).map((c) => c.ref)).toEqual(['same', 'incident']);
  });

  it('does not block on a low-overlap confounder, but mentions the reduced confidence', () => {
    const { input } = scenario();
    const r = computeVerdict({
      ...input,
      confounders: [{ ...base, ref: 'team', title: 'Billing refactor', at: '2026-02-02T10:00:00Z', overlapReasons: ['same_team_other_component'] }],
    });
    expect(r.verdict).toBe('Hit');
    expect(r.confounders).toHaveLength(1);
    expect(r.gradeScore).toBeLessThan(100);
  });
});

describe('confidence grade', () => {
  const strong = {
    baselineMaPE: 0.03,
    method: 'weighted_control' as const,
    goLivePrecision: 'deployment' as const,
    lowConfounders: 0,
    moderateConfounders: 0,
    lowVolume: false,
    cohortAvailable: false,
  };
  it('gives an A to clean inputs and explains what lowered lower grades', () => {
    expect(computeGrade(strong).grade).toBe('A');
    const weakFit = computeGrade({ ...strong, baselineMaPE: 0.3 });
    expect(weakFit.grade).toBe('C');
    expect(weakFit.reason).toContain('Control fit was weak');
    const low = computeGrade({ ...strong, lowVolume: true });
    expect(low.grade).toBe('C');
    expect(low.reason).toContain('Low volume');
    const its = computeGrade({ ...strong, method: 'interrupted_time_series' });
    expect(its.grade).toBe('B');
  });
});

describe('measurability check', () => {
  const start = '2026-01-01';
  const lowVolume = series(start, 28, (i) => ([1, 1, 0, 1, 1, 1, 0][i % 7] ?? 0)); // ~5/week
  const highVolume = series(start, 28, (i) => 2000 + ([40, -30, 25, -45, 10, -20, 20][i % 7] ?? 0)); // ~14,000/week

  it('refuses a bet that is too small to detect and proposes a longer window', () => {
    const r = checkMeasurability({ baseline: lowVolume, delta: 0.4, windowDays: 21, kind: 'count' });
    expect(r.measurable).toBe(false);
    expect(r.mde).toBeGreaterThan(0.4);
    expect(r.smallestWindowDays).toBeGreaterThan(21);
    expect(r.explanation).toContain("can't be detected in 21 days");
    expect(r.explanation).toMatch(/Measure for \d+ days/);
    expect(r.explanation).toContain('a week');
  });

  it('accepts a bet on a high-volume metric for the same window', () => {
    const r = checkMeasurability({ baseline: highVolume, delta: 0.1, windowDays: 21, kind: 'count' });
    expect(r.measurable).toBe(true);
    expect(r.mde).toBeLessThanOrEqual(0.1);
    expect(r.smallestWindowDays).toBeLessThanOrEqual(21);
    expect(r.explanation).toContain('is detectable in 21 days');
  });

  it('suggests a higher-volume alternative when the window cannot grow', () => {
    const r = checkMeasurability({
      baseline: lowVolume,
      delta: 0.4,
      windowDays: 21,
      kind: 'count',
      alternative: { metricId: 'reset_completion', metricName: 'reset completion', baseline: highVolume.map((p) => ({ ...p, value: p.value / 10 })) },
    });
    expect(r.measurable).toBe(false);
    expect(r.suggestedAlternative).not.toBeNull();
    expect(r.explanation).toContain('reset completion');
  });

  it('throws when baseline history is too short', () => {
    expect(() => checkMeasurability({ baseline: lowVolume.slice(0, 10), delta: 0.2, windowDays: 14, kind: 'count' })).toThrow(/14 days/);
  });

  it('property: MDE never increases when the window grows', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), fc.array(fc.integer({ min: 0, max: 40 }), { minLength: 28, maxLength: 28 }), (target, vals) => {
        const baseline = vals.map((v, i) => ({ day: addDays(start, i), value: v }));
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
        if (avg <= 0) return true;
        const a = checkMeasurability({ baseline, delta: 0.2, windowDays: 7 + target, kind: 'continuous' });
        const b = checkMeasurability({ baseline, delta: 0.2, windowDays: 8 + target, kind: 'continuous' });
        return b.mde <= a.mde + 1e-12;
      }),
      { numRuns: 60 },
    );
  });
});

describe('property-based engine invariants', () => {
  it('scaling every series by a positive constant leaves effect and interval unchanged', () => {
    const { input } = scenario({ lift: 0.12 });
    const base = computeVerdict(input);
    fc.assert(
      fc.property(fc.double({ min: 0.05, max: 50, noNaN: true, noDefaultInfinity: true }), (scale) => {
        const scaled: MeasurementInput = {
          ...input,
          points: input.points.map((p) => ({ ...p, value: p.value * scale })),
          controls: input.controls!.map((c) => ({ ...c, points: c.points.map((p) => ({ ...p, value: p.value * scale })) })),
        };
        const r = computeVerdict(scaled);
        expect(Math.abs(r.effect! - base.effect!)).toBeLessThan(1e-6);
        expect(Math.abs(r.lo! - base.lo!)).toBeLessThan(1e-6);
        expect(Math.abs(r.hi! - base.hi!)).toBeLessThan(1e-6);
        return true;
      }),
      { numRuns: 15 },
    );
  });

  it('always returns ordered intervals and valid verdicts across generated lifts', () => {
    const verdicts = new Set(['Hit', 'Partial', 'Miss', 'Harm', "Can't tell"]);
    fc.assert(
      fc.property(
        fc.double({ min: -0.4, max: 0.6, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.03, max: 0.3, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        (lift, targetDelta, useControls) => {
          const { input } = scenario({ lift, targetDelta, controls: useControls });
          const r = computeVerdict(input);
          expect(verdicts.has(r.verdict)).toBe(true);
          if (r.lo !== null && r.hi !== null) expect(r.lo).toBeLessThanOrEqual(r.hi);
          expect(Number.isFinite(r.effect!)).toBe(true);
          return true;
        },
      ),
      { numRuns: 50 },
    );
  });

  it('confounder score always lies in [0,1] and is symmetric to window edge order', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<ConfounderCandidate['overlapReasons'][number]>('same_component', 'same_request_type', 'linked_incident', 'same_team_other_component'),
        fc.integer({ min: -30, max: 40 }),
        (reason, dayOffset) => {
          const c: ConfounderCandidate = { ref: 'x', title: 'x', kind: 'work_item', at: addDays(GO_LIVE, dayOffset), overlapReasons: [reason] };
          const s = scoreConfounder(c, { goLiveDay: GO_LIVE, windowDays: 14 });
          if (dayOffset >= 0 && dayOffset < 14) {
            expect(s?.proximity).toBe(1);
          } else if (dayOffset >= -3 && dayOffset <= 17) {
            expect(s?.proximity).toBe(0.5);
          } else {
            expect(s).toBeNull();
          }
          if (s) {
            expect(s.score).toBeGreaterThanOrEqual(0);
            expect(s.score).toBeLessThanOrEqual(1);
          }
          return true;
        },
      ),
      { numRuns: 80 },
    );
  });
});

// ---------------------------------------------------------------------------
// guardrail-mode history verdicts (backfilled / public releases)
// ---------------------------------------------------------------------------

describe('history guardrail verdicts', () => {
  const BASELINE_DAYS = 56;
  const WINDOW_DAYS = 28;
  const START = '2021-01-01';
  const GO_LIVE = addDays(START, BASELINE_DAYS);

  function historySeries(windowMean: number, baselineMean = 10, seed = 1): SeriesPoint[] {
    const rng = mulberry32(0x4157 ^ seed);
    const out: SeriesPoint[] = [];
    for (let i = 0; i < BASELINE_DAYS + WINDOW_DAYS; i++) {
      const mean = i < BASELINE_DAYS ? baselineMean : windowMean;
      const noise = Math.round(rng() * 4) - 2;
      out.push({ day: addDays(START, i), value: Math.max(0, mean + noise) });
    }
    return out;
  }

  it('says Within guardrail when the window is indistinguishable from the baseline', () => {
    const r = computeHistoryVerdict({ points: historySeries(10), goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, baselineDays: BASELINE_DAYS });
    expect(r.verdict).toBe('Within guardrail');
    expect(r.hi).not.toBeNull();
    expect(r.hi!).toBeLessThan(DEFAULT_HISTORY_MARGIN);
    expect(r.explanation).toContain('Within guardrail');
    expect(r.explanation).toContain('+25% margin');
  });

  it('says Raised bug reports when the interval excludes zero and the point estimate clears 25%', () => {
    const r = computeHistoryVerdict({ points: historySeries(16), goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, baselineDays: BASELINE_DAYS });
    expect(r.verdict).toBe('Raised bug reports');
    expect(r.lo!).toBeGreaterThan(0);
    expect(r.effect!).toBeGreaterThanOrEqual(DEFAULT_HISTORY_MARGIN);
    expect(r.headline).toContain('Raised bug reports');
  });

  it('honours the admin margin setting', () => {
    const points = historySeries(13);
    const strict = computeHistoryVerdict({ points, goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, baselineDays: BASELINE_DAYS, margin: 0.25 });
    const relaxed = computeHistoryVerdict({ points, goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, baselineDays: BASELINE_DAYS, margin: 0.5 });
    expect(strict.verdict).toBe('Raised bug reports');
    expect(relaxed.verdict).toBe('Within guardrail');
    expect(relaxed.margin).toBe(0.5);
  });

  it('says Can’t tell for an overlapping release inside the window', () => {
    const r = computeHistoryVerdict({
      points: historySeries(16),
      goLiveDay: GO_LIVE,
      windowDays: WINDOW_DAYS,
      baselineDays: BASELINE_DAYS,
      overlappingRelease: { name: '8.20.1', day: addDays(GO_LIVE, 9) },
    });
    expect(r.verdict).toBe("Can't tell");
    expect(r.explanation).toContain('8.20.1');
    expect(r.explanation).toContain('cannot be separated');
  });

  it('says Can’t tell for a known seasonal effect', () => {
    const r = computeHistoryVerdict({
      points: historySeries(16),
      goLiveDay: GO_LIVE,
      windowDays: WINDOW_DAYS,
      baselineDays: BASELINE_DAYS,
      seasonalNote: 'the window overlaps the December holidays',
    });
    expect(r.verdict).toBe("Can't tell");
    expect(r.explanation).toContain('December holidays');
  });

  it('says Can’t tell when the product has too little bug volume', () => {
    const rng = mulberry32(99);
    const points: SeriesPoint[] = Array.from({ length: BASELINE_DAYS + WINDOW_DAYS }, (_, i) => ({
      day: addDays(START, i),
      value: rng() < 0.8 ? 1 : 0,
    }));
    const r = computeHistoryVerdict({ points, goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, baselineDays: BASELINE_DAYS });
    expect(r.verdict).toBe("Can't tell");
    expect(r.lowVolume).toBe(true);
    expect(r.explanation).toContain('not enough data');
  });

  it('never returns Hit, Partial or Miss for a release nobody bet on', () => {
    for (const mean of [4, 10, 13, 18, 30]) {
      const r = computeHistoryVerdict({ points: historySeries(mean, 10, mean), goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, baselineDays: BASELINE_DAYS });
      expect(['Within guardrail', 'Raised bug reports', "Can't tell"]).toContain(r.verdict);
    }
  });

  it('rejects an invalid window or margin', () => {
    expect(() => computeHistoryVerdict({ points: historySeries(10), goLiveDay: GO_LIVE, windowDays: 0 })).toThrow(/windowDays/);
    expect(() => computeHistoryVerdict({ points: historySeries(10), goLiveDay: GO_LIVE, windowDays: WINDOW_DAYS, margin: -0.1 })).toThrow(/margin/);
  });
});

describe('flag cohort bets on a site with no history', () => {
  it('accepts a bold target with about 100 planned visitors and refuses a timid one', () => {
    const bold = checkCohortMeasurability({ expectedUsers: 100, baselineRate: 0.5, delta: 0.56, windowDays: 6 });
    expect(bold.measurable).toBe(true);
    const timid = checkCohortMeasurability({ expectedUsers: 100, baselineRate: 0.5, delta: 0.1, windowDays: 6 });
    expect(timid.measurable).toBe(false);
    expect(timid.explanation).toMatch(/visitors/);
  });

  it('refuses a target above a 100% rate', () => {
    expect(checkCohortMeasurability({ expectedUsers: 1000, baselineRate: 0.6, delta: 0.8, windowDays: 6 }).measurable).toBe(false);
  });

  const verdictFor = (exposed: [number, number], control: [number, number]) => {
    const go = '2026-12-16';
    return computeVerdict({
      bet: { id: 'b', metricId: 'posthog:x', kind: 'count', delta: 0.56, direction: 'increase', windowDays: 6, goLiveDay: go },
      points: Array.from({ length: 34 }, (_, i) => ({ day: addDays(go, i - 28), value: i < 28 ? 0 : 5 })),
      cohort: { metricKind: 'proportion', exposed: { users: exposed[0], conversions: exposed[1] }, control: { users: control[0], conversions: control[1] } },
      goLivePrecision: 'release_date',
      baselineDays: 28,
    });
  };

  it('reaches a verdict from the arms even when the time series has no baseline', () => {
    expect(verdictFor([55, 44], [52, 24]).verdict).toBe('Hit');
  });

  it("says Can't tell, with the visitor counts, when the groups are too small", () => {
    const r = verdictFor([12, 9], [11, 3]);
    expect(r.verdict).toBe("Can't tell");
    expect(r.explanation).toContain('12 with the change');
  });
});

describe('calibrated forecast on real public history', () => {
  const dataset = loadBundledPublicDataset();
  const calibrator = publicDatasetCalibrator(dataset, ['JRASERVER', 'CONFSERVER']);

  it('gives a 90% range that is right about 90% of the time on weeks with no release', () => {
    const check = calibrator.check('2016-01-01', DEFAULT_HISTORY_MARGIN);
    expect(check.weeks).toBeGreaterThan(300);
    expect(check.coverage).toBeGreaterThan(0.89);
    expect(check.coverage).toBeLessThan(0.95);
    expect(check.falseAlarms).toBeLessThan(0.02);
  });

  it('uses only weeks that ended before the release', () => {
    const cut = { ...dataset, projects: dataset.projects.map((p) => ({ ...p, bugDays: p.bugDays.filter(([d]) => d <= '2019-03-31') })) };
    const early = publicDatasetCalibrator(cut, ['JRASERVER', 'CONFSERVER']);
    expect(early.forecast('JRASERVER', '2019-02-11')).toEqual(calibrator.forecast('JRASERVER', '2019-02-11'));
  });

  it('adjusts for the December slowdown', () => {
    expect(calibrator.forecast('CONFSERVER', '2020-12-08')?.holidayAdjusted).toBe(true);
    expect(calibrator.forecast('CONFSERVER', '2020-06-01')?.holidayAdjusted).toBe(false);
  });

  it('returns nothing for an unknown product or too little history', () => {
    expect(calibrator.forecast('NOPE', '2020-06-01')).toBeNull();
    expect(calibrator.forecast('JRASERVER', '2012-06-01')).toBeNull();
  });
});

describe('combined effect of many releases', () => {
  const items = (effect: number) => Array.from({ length: 24 }, (_, i) => ({ day: addDays('2019-01-10', i * 31), effect: effect + (i % 2 ? 0.2 : -0.2) }));

  it('narrows the range as releases add up', () => {
    const pooled = pooledEffect(items(0))!;
    expect(pooled.lo).toBeLessThan(0);
    expect(pooled.hi).toBeLessThan(0.1);
    expect(pooled.releases).toBe(24);
  });

  it('finds a real average rise and needs at least ten releases', () => {
    expect(pooledEffect(items(0.4))!.lo).toBeGreaterThan(0.25);
    expect(pooledEffect(items(0).slice(0, 5))).toBeNull();
  });
});
