import type { CohortResult, FlagCohortInput } from './types';
import { chiSquare1Sf, normalCdf, normalInv } from './stats';

export const DEFAULT_RATIO_ALPHA = 0.001;
/** Below this, the normal approximation behind the two-proportion test is not trustworthy. */
export const COHORT_MIN_USERS_PER_ARM = 30;

/**
 * §6.4 — flag cohort mode.
 * Flag-on vs flag-off users on the bet's own metric. A failed sample-ratio check
 * means the split itself is broken; no outcome claim can be made.
 */
export function evaluateCohort(input: FlagCohortInput): CohortResult {
  const { exposed, control, metricKind } = input;
  if (!(exposed.users > 0) || !(control.users > 0)) {
    return { used: false, brokenSplit: false, detail: 'No users in one of the flag arms.' };
  }
  const split = input.expectedSplit ?? 0.5;
  if (!(split > 0 && split < 1)) throw new Error('expectedSplit must be between 0 and 1');
  const alpha = input.ratioAlpha ?? DEFAULT_RATIO_ALPHA;
  const total = exposed.users + control.users;
  const expE = total * split;
  const expC = total * (1 - split);
  const chi2 = (exposed.users - expE) ** 2 / expE + (control.users - expC) ** 2 / expC;
  const splitPValue = chiSquare1Sf(chi2);
  if (splitPValue < alpha) {
    return {
      used: false,
      brokenSplit: true,
      splitPValue,
      detail: `Sample-ratio check failed: ${exposed.users} exposed vs ${control.users} control users (expected ${split * 100}% / ${(1 - split) * 100}%).`,
    };
  }

  if (Math.min(exposed.users, control.users) < COHORT_MIN_USERS_PER_ARM) {
    return {
      used: false,
      brokenSplit: false,
      splitPValue,
      detail: `not enough visitors in the flag groups yet (${exposed.users} with the change, ${control.users} without; at least ${COHORT_MIN_USERS_PER_ARM} in each are needed).`,
    };
  }

  const zCrit = normalInv(0.95); // two-sided 90% interval

  if (metricKind === 'proportion') {
    const ce = exposed.conversions;
    const cc = control.conversions;
    if (ce === undefined || cc === undefined) return { used: false, brokenSplit: false, detail: 'Missing conversions for a proportion metric.' };
    if (ce < 0 || cc < 0 || ce > exposed.users || cc > control.users) return { used: false, brokenSplit: false, detail: 'Conversions must be between zero and users.' };
    const pe = ce / exposed.users;
    const pc = cc / control.users;
    if (!(pc > 0)) {
      return { used: false, brokenSplit: false, exposedRate: pe, controlRate: pc, detail: 'Flag-off baseline rate is zero, so a relative effect is undefined.' };
    }
    const diff = pe - pc;
    const pool = (ce + cc) / total;
    const seNull = Math.sqrt(pool * (1 - pool) * (1 / exposed.users + 1 / control.users));
    const z = seNull > 0 ? diff / seNull : 0;
    const pValue = 2 * (1 - normalCdf(Math.abs(z)));
    const seCI = Math.sqrt((pe * (1 - pe)) / exposed.users + (pc * (1 - pc)) / control.users);
    const lo = (diff - zCrit * seCI) / pc;
    const hi = (diff + zCrit * seCI) / pc;
    return {
      used: true,
      brokenSplit: false,
      splitPValue,
      effect: diff / pc,
      lo,
      hi,
      pValue,
      method: 'two_proportion_z_test',
      exposedRate: pe,
      controlRate: pc,
      detail: 'Flag cohort mode: compared flag-on and flag-off users, so unrelated changes in the window do not confound the result.',
    };
  }

  // Difference of means with Welch standard error.
  const me = exposed.mean;
  const mc = control.mean;
  if (me === undefined || mc === undefined) return { used: false, brokenSplit: false, detail: 'Missing means for a continuous cohort metric.' };
  const ve = exposed.variance ?? 0;
  const vc = control.variance ?? 0;
  if (!(mc > 0)) return { used: false, brokenSplit: false, detail: 'Flag-off baseline mean is zero, so a relative effect is undefined.' };
  const se = Math.sqrt(ve / exposed.users + vc / control.users);
  if (!(se > 0)) return { used: false, brokenSplit: false, detail: 'No variance in either arm; cannot estimate uncertainty.' };
  const diff = me - mc;
  const pValue = 2 * (1 - normalCdf(Math.abs(diff / se)));
  const lo = (diff - zCrit * se) / mc;
  const hi = (diff + zCrit * se) / mc;
  return {
    used: true,
    brokenSplit: false,
    splitPValue,
    effect: diff / mc,
    lo,
    hi,
    pValue,
    method: 'difference_of_means',
    detail: 'Flag cohort mode: compared flag-on and flag-off users, so unrelated changes in the window do not confound the result.',
  };
}
