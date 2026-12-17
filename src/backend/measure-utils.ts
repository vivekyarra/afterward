import { pct, type Grade, type HistoryVerdictResult, type VerdictResult } from '../../engine';
import type { BetRecord } from './storage/types';

export type BadgeTone = 'neutral' | 'info' | 'good' | 'bad' | 'warn';

export interface BadgeState {
  label: string;
  tone: BadgeTone;
  detail: string;
}

export interface ProgressInfo {
  day: number;
  windowDays: number;
  effect: number | null;
}

/** Lower a grade by one letter (used when a graph read fell back to REST). */
export function lowerGrade(grade: Grade): Grade {
  return grade === 'A' ? 'B' : grade === 'B' ? 'C' : grade === 'C' ? 'D' : 'D';
}

/**
 * every graph read has a REST fallback; when the fallback is used the verdict grade is
 * lowered and the reason is shown on the card and in the explanation.
 */
export function degradeVerdict(result: VerdictResult, reason: string, label = 'Graph fallback used'): VerdictResult {
  const oldGrade = result.grade;
  const newGrade = lowerGrade(oldGrade);
  const cleanReason = reason.replace(/\.+$/, '');
  const degradation = `${label}: ${cleanReason}. Confidence lowered from ${oldGrade} to ${newGrade}.`;
  let explanation = result.explanation;
  const explainNote = `Note: ${cleanReason}. This lowered confidence from ${oldGrade} to ${newGrade}.`;
  if (oldGrade !== newGrade) {
    explanation = explanation.replace(`Confidence ${oldGrade}:`, `Confidence ${newGrade}:`);
  }
  explanation = `${explanation.trim()} ${explainNote}`;
  let headline = result.headline;
  if (headline.endsWith(`(${oldGrade})`)) {
    headline = `${headline.slice(0, -3)}(${newGrade})`;
  }
  return {
    ...result,
    grade: newGrade,
    gradeReason: `${result.gradeReason.replace(/\.+$/, '')}. ${degradation}`,
    explanation,
    headline,
  };
}

export function signedPct(effect: number, digits = 1): string {
  const value = effect * 100;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(digits)}%`;
}

export function formatEffect(effect: number): string {
  return pct(effect, 1);
}

/**
 * adapt a guardrail-mode history verdict to the shape the Ledger/card views already use.
 * History releases never get Hit/Partial/Miss; the adapter only re-packages the guardrail result
 * so one renderer can show both bet verdicts and history verdicts without inventing a target.
 */
export function historyVerdictResult(h: HistoryVerdictResult): VerdictResult {
  const benefitEffect = h.effect === null ? null : -h.effect;
  const benefitLo = h.hi === null ? null : -h.hi;
  const benefitHi = h.lo === null ? null : -h.lo;
  return {
    verdict: h.verdict,
    effect: h.effect,
    lo: h.lo,
    hi: h.hi,
    benefitEffect,
    benefitLo,
    benefitHi,
    targetDelta: h.margin,
    alpha: 0.1,
    observedTotal: h.observedTotal,
    counterfactualTotal: h.counterfactualTotal,
    expectedEvents: h.expectedEvents,
    lowVolume: h.lowVolume,
    insufficientVolume: h.expectedEvents !== null && h.expectedEvents < 10,
    method: h.method,
    counterfactual: h.counterfactual,
    grade: h.grade,
    gradeReason: h.gradeReason,
    gradeScore: h.gradeScore,
    explanation: h.explanation,
    headline: h.headline,
    goLivePrecision: h.goLivePrecision,
    confounders: [],
    highConfounders: [],
    blockingConfounder: null,
    guardrails: [],
    cohort: { used: false, brokenSplit: false },
    baselineFrom: h.baselineFrom,
    baselineTo: h.baselineTo,
    windowFrom: h.windowFrom,
    windowTo: h.windowTo,
  };
}

/**
 * Badge copy: `Bet drafted · Accept?`, `Waiting for go-live`, `Measuring · day 9/21 · trending +6%`,
 * `Hit · +11% (A)`, `Miss · +0.4% (B)`, `Can't tell · overlapping release`, `Harm · tickets +18%`.
 */
export function computeBadge(bet: BetRecord, verdict: VerdictResult | null, progress: ProgressInfo | null, nowDay: string): BadgeState {
  switch (bet.status) {
    case 'draft':
      return { label: 'Bet drafted · Accept?', tone: 'info', detail: `${bet.metricName} ${bet.direction === 'increase' ? '+' : '−'}${Math.round(bet.delta * 100)}% within ${bet.windowDays} days.` };
    case 'refused':
      return { label: 'Not measurable yet', tone: 'warn', detail: bet.refusal ?? 'This bet cannot be detected with the available volume.' };
    case 'rejected':
      return { label: 'Bet rejected', tone: 'neutral', detail: 'This bet was rejected and is not being measured.' };
    case 'accepted':
      return { label: 'Waiting for go-live', tone: 'info', detail: 'Measurement starts when a production deployment or the release date is found.' };
    case 'measuring': {
      if (progress && bet.windowFrom) {
        const trend = progress.effect === null ? '' : ` · trending ${signedPct(progress.effect, progress.effect * 100 >= 10 || progress.effect * 100 <= -10 ? 0 : 1)}`;
        return {
          label: `Measuring · day ${progress.day}/${bet.windowDays}${trend}`,
          tone: 'info',
          detail: `Window ${bet.windowFrom} to ${bet.windowTo ?? ''}. Verdict closes after the window ends (today ${nowDay}).`,
        };
      }
      return { label: `Measuring · day 0/${bet.windowDays}`, tone: 'info', detail: 'The measurement window is open.' };
    }
    case 'closed': {
      if (!verdict) return { label: 'Closed', tone: 'neutral', detail: 'The window closed; no verdict was recorded.' };
      const tone: BadgeTone =
        verdict.verdict === 'Hit' || verdict.verdict === 'Partial' || verdict.verdict === 'Within guardrail'
          ? 'good'
          : verdict.verdict === 'Harm'
            ? 'bad'
            : verdict.verdict === 'Miss' || verdict.verdict === 'Raised bug reports'
              ? 'warn'
              : 'neutral';
      return { label: verdict.headline, tone, detail: verdict.explanation };
    }
  }
}

export type NextStepKind =
  | 'flag_off'
  | 'rollback_review'
  | 'iterate_or_retire'
  | 'double_down'
  | 'fix_split'
  | 'separate_next_time'
  | 'review_regression'
  | 'no_action'
  | 'extend_measurement';

export interface NextStepProposal {
  kind: NextStepKind;
  title: string;
  detail: string;
  /** Button label for the human approval step. */
  approvalLabel: string;
  /** True when approval executes a change outside Afterward (PostHog flag off or a new Jira issue). */
  executes: boolean;
  requiresHumanApproval: true;
}

/** Deterministic next-step proposal (F10). Never executes without a human approving it. */
export function proposalForVerdict(bet: BetRecord, result: VerdictResult): NextStepProposal {
  const metric = result.headline;
  // Past releases nobody bet on: the only question is whether bug reports rose past the guardrail.
  const readOnly = bet.id.startsWith('pjd:') || bet.id.startsWith('apache:');
  if (readOnly && result.verdict === "Can't tell") {
    return {
      kind: 'no_action',
      title: 'Look at all past releases together',
      detail: 'One release was too small to judge alone. The combined verdict for all past releases gives a clearer answer.',
      approvalLabel: 'None: this is read-only public history',
      executes: false,
      requiresHumanApproval: true,
    };
  }
  if (result.verdict === 'Raised bug reports' || result.verdict === 'Within guardrail') {
    const approvalLabel = readOnly ? 'None: this is read-only public history' : 'Approve: post the release review note to the epic';
    return result.verdict === 'Raised bug reports'
      ? {
          kind: 'review_regression',
          title: 'Review what this release broke',
          detail: `${metric}. Bug reports rose past the guardrail. Go through the bugs opened during the window, find what they have in common, and bet on fewer bug reports for the next release.`,
          approvalLabel,
          executes: !readOnly,
          requiresHumanApproval: true,
        }
      : {
          kind: 'no_action',
          title: 'No follow-up needed',
          detail: `${metric}. Bug reports stayed inside the guardrail, so this release needs no follow-up.`,
          approvalLabel,
          executes: !readOnly,
          requiresHumanApproval: true,
        };
  }
  if (result.verdict === 'Harm') {
    const breached = result.guardrails.find((g) => g.breached);
    const guard = breached ? `${breached.name} moved ${pct(breached.worseningEffect, 1)} past its ${Math.round(breached.margin * 100)}% margin` : 'a guardrail was breached';
    if (bet.flagKey && bet.source === 'posthog') {
      return {
        kind: 'flag_off',
        title: `Turn off the PostHog flag "${bet.flagKey}"`,
        detail: `Harm: ${guard}. Turning the flag off stops further exposure. This changes your PostHog feature flag only after you approve.`,
        approvalLabel: `Approve: turn off ${bet.flagKey}`,
        executes: true,
        requiresHumanApproval: true,
      };
    }
    return {
      kind: 'rollback_review',
      title: 'Review and roll back the change',
      detail: `Harm: ${guard}. No PostHog flag is linked to this epic, so roll back or patch the change in code, then record the decision on the epic.`,
      approvalLabel: 'Approve: record rollback review on the epic',
      executes: false,
      requiresHumanApproval: true,
    };
  }
  if (result.verdict === 'Hit' || result.verdict === 'Partial') {
    return {
      kind: 'double_down',
      title: 'Double down on what worked',
      detail: `${metric}. The change moved ${bet.metricName} in the intended direction. Consider expanding it to the next scope or applying the same pattern to the next-similar epic.`,
      approvalLabel: 'Approve: post a double-down note to the epic',
      executes: true,
      requiresHumanApproval: true,
    };
  }
  if (result.verdict === 'Miss') {
    return {
      kind: 'iterate_or_retire',
      title: 'Iterate or retire?',
      detail: `Miss: ${bet.metricName} did not move as bet. Create a decision item so the team decides whether to iterate or retire this approach instead of leaving it to drift.`,
      approvalLabel: 'Approve: create the iterate-or-retire decision item',
      executes: true,
      requiresHumanApproval: true,
    };
  }
  if (result.cohort.brokenSplit) {
    return {
      kind: 'fix_split',
      title: 'Fix the flag split before trusting any result',
      detail: 'The sample-ratio check failed, so flag exposure is not what the targeting rules intend. Audit the flag rollout and assignment before shipping another flagged change.',
      approvalLabel: 'Approve: post the split-fix note to the epic',
      executes: true,
      requiresHumanApproval: true,
    };
  }
  if (result.blockingConfounder) {
    return {
      kind: 'separate_next_time',
      title: 'Ship behind a flag next time',
      detail: `${result.blockingConfounder.title} changed the same area during the window. Next time ship behind a flag and Afterward can compare flag-on vs flag-off users instead of stopping at "Can't tell".`,
      approvalLabel: 'Approve: post the lesson to the epic',
      executes: true,
      requiresHumanApproval: true,
    };
  }
  return {
    kind: 'extend_measurement',
    title: 'Get more signal before deciding',
    detail: `${metric}. Not enough data or too wide an interval to decide. Either keep measuring with a longer window or pick a higher-volume metric for the same scope.`,
    approvalLabel: 'Approve: post the measurement note to the epic',
    executes: true,
    requiresHumanApproval: true,
  };
}
