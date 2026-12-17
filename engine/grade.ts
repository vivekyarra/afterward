import type { Grade, GoLivePrecision } from './types';

export interface GradeInput {
  baselineMaPE: number | null;
  method: 'weighted_control' | 'interrupted_time_series' | 'calibrated_forecast' | 'cohort';
  goLivePrecision: GoLivePrecision;
  /** Non-blocking confounders (score < 0.8). */
  lowConfounders: number;
  moderateConfounders: number;
  /** True when counts and expected events in the window < 30. */
  lowVolume: boolean;
  cohortAvailable: boolean;
  /** Cohort used (valid split). */
  cohortUsed?: boolean;
}

export interface GradeResult {
  grade: Grade;
  reason: string;
  score: number;
}

const CAP_VALUE: Record<Grade, number> = { A: 4, B: 3, C: 2, D: 1 };

function capTo(current: Grade, cap: Grade): Grade {
  return CAP_VALUE[current] <= CAP_VALUE[cap] ? current : cap;
}

/**
 * A–D from data volume, control fit (MAPE), go-live precision,
 * confounder count and cohort availability. Always explains what lowered it.
 */
export function computeGrade(input: GradeInput): GradeResult {
  let score = 100;
  const penalties: { points: number; reason: string }[] = [];
  let cap: Grade = 'A';

  const means: string[] = [];
  const addPenalty = (points: number, reason: string) => {
    score -= points;
    penalties.push({ points, reason });
  };

  if (input.cohortUsed) {
    means.push('a valid flag cohort split');
  } else if (input.cohortAvailable) {
    score += 4;
    means.push('an available flag cohort');
  }

  if (input.lowVolume) {
    cap = capTo(cap, 'C');
    addPenalty(22, 'Low volume: fewer than 30 events were expected in the window, which caps confidence at C');
  }

  if (input.method === 'interrupted_time_series') {
    cap = capTo(cap, 'B');
    addPenalty(14, 'No usable control series: the counterfactual is the series’ own baseline');
  } else if (input.method === 'calibrated_forecast') {
    cap = capTo(cap, 'B');
    addPenalty(10, 'Compared with a forecast from the product’s own history, with a range set by its past accuracy');
  } else if (input.method === 'weighted_control' && input.baselineMaPE !== null) {
    const mape = input.baselineMaPE;
    if (mape > 0.25) {
      addPenalty(38, `Control fit was weak (baseline error ${(mape * 100).toFixed(0)}%)`);
    } else if (mape > 0.15) {
      addPenalty(20, `Control fit was only moderate (baseline error ${(mape * 100).toFixed(0)}%)`);
    } else if (mape > 0.08) {
      addPenalty(8, `Control fit was fair (baseline error ${(mape * 100).toFixed(0)}%)`);
    }
  }

  if (input.goLivePrecision === 'release_date') {
    cap = capTo(cap, 'B');
    addPenalty(9, 'Go-live time fell back to the release date because no production deployment was found in the graph');
  }

  if (!input.cohortUsed) {
    if (input.lowConfounders > 0) addPenalty(Math.min(15, input.lowConfounders * 6), `${input.lowConfounders} nearby unrelated change${input.lowConfounders === 1 ? '' : 's'} touched the same area`);
    if (input.moderateConfounders > 0) addPenalty(Math.min(24, input.moderateConfounders * 10), `${input.moderateConfounders} moderately overlapping change${input.moderateConfounders === 1 ? '' : 's'} happened around the window`);
  }

  score = Math.max(0, Math.min(100, score));
  let grade: Grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D';
  grade = capTo(grade, cap);

  const primary = [...penalties].sort((a, b) => b.points - a.points)[0];
  let reason: string;
  if (primary) {
    reason = `${primary.reason}.`;
  } else if (means.length) {
    reason = `Strong inputs, including ${means.join(' and ')}.`;
  } else {
    reason = 'Strong inputs: clean control fit, exact go-live time, enough volume and no nearby confounders.';
  }
  return { grade, reason, score: Math.round(score) };
}
