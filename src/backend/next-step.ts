import { proposalForVerdict, type NextStepProposal } from './measure-utils';
import type { Ctx } from './ports';
import type { BetRecord } from './storage/types';

export interface NextStepState {
  betId: string;
  proposal: NextStepProposal;
  approved: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  resultNote: string | null;
}

function auditTarget(betId: string): string {
  return `bet:${betId}:next-step`;
}

/** Read the deterministic proposal and whether a human approved it. Never proposes without a recorded verdict. */
export async function getNextStepState(ctx: Pick<Ctx, 'store'>, bet: BetRecord): Promise<NextStepState | null> {
  const verdict = await ctx.store.getVerdict(bet.id);
  if (!verdict) return null;
  const proposal = proposalForVerdict(bet, verdict.result);
  const audit = await ctx.store.listAudit(500);
  const approval = audit.find((a) => a.action === 'next_step_approved' && a.target === auditTarget(bet.id));
  let resultNote: string | null = null;
  if (approval?.detail) {
    try {
      const parsed = JSON.parse(approval.detail) as { note?: string };
      resultNote = parsed.note ?? approval.detail;
    } catch {
      resultNote = approval.detail;
    }
  }
  return {
    betId: bet.id,
    proposal,
    approved: Boolean(approval),
    approvedAt: approval?.at ?? null,
    approvedBy: approval?.actor ?? null,
    resultNote,
  };
}

/**
 * F10 — execute the approved next step. This is the ONLY place Afterward changes anything outside
 * its own storage based on a verdict (turn a PostHog flag off, create a Jira decision item, or post a note).
 * It requires an explicit human approval call; the Rovo agent never calls it on its own.
 */
export async function approveNextStep(ctx: Ctx, betId: string): Promise<NextStepState> {
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error(`Bet ${betId} not found.`);
  const verdict = await ctx.store.getVerdict(betId);
  if (!verdict) throw new Error('No verdict exists for this bet yet; there is no next step to approve.');
  const existing = await getNextStepState(ctx, bet);
  if (existing?.approved) return existing;

  const proposal = proposalForVerdict(bet, verdict.result);
  const now = ctx.now().toISOString();
  let note: string;

  switch (proposal.kind) {
    case 'flag_off': {
      if (!ctx.posthog) throw new Error('PostHog is not configured, so the flag cannot be turned off from here.');
      if (!bet.flagKey) throw new Error('No PostHog flag is linked to this bet.');
      const flags = await ctx.posthog.listFlags();
      const flag = flags.find((f) => f.key === bet.flagKey);
      if (!flag) throw new Error(`PostHog flag "${bet.flagKey}" was not found in project ${ctx.settings.posthogProjectId}.`);
      if (flag.active) await ctx.posthog.setFlagActive(flag.id, false);
      note = flag.active
        ? `Turned off PostHog flag "${flag.key}" (id ${flag.id}). Exposure has stopped for new users; existing exposures follow your flag rules.`
        : `PostHog flag "${flag.key}" (id ${flag.id}) was already off; no change was made.`;
      break;
    }
    case 'iterate_or_retire': {
      const created = await ctx.jira.createIssue(
        bet.projectKey,
        `Decision: iterate or retire ${bet.epicKey} (${bet.metricName})`,
        [
          `Afterward verdict for ${bet.epicKey} — ${bet.epicSummary}`,
          '',
          verdict.headline,
          verdict.explanation,
          '',
          'Decision needed: iterate on this approach or retire it? Record the decision in a comment so the next similar bet starts from what was learned.',
          '',
          proposal.detail,
        ].join('\n'),
      );
      note = `Created decision item ${created.key}.`;
      break;
    }
    case 'double_down': {
      note = `Posted a double-down note to ${bet.epicKey}.`;
      break;
    }
    case 'rollback_review': {
      note = `Posted a rollback review request to ${bet.epicKey}.`;
      break;
    }
    case 'fix_split': {
      note = `Posted a split-fix request to ${bet.epicKey}.`;
      break;
    }
    case 'separate_next_time': {
      note = `Posted the overlap lesson to ${bet.epicKey}.`;
      break;
    }
    default: {
      note = `Posted a measurement note to ${bet.epicKey}.`;
      break;
    }
  }

  // Write the approved note on the epic so the decision is visible next to the work.
  const comment = [
    `Afterward next step approved by ${ctx.actor}: ${proposal.title}`,
    '',
    verdict.headline,
    proposal.detail,
    note,
  ].join('\n');
  try {
    await ctx.jira.addComment(bet.epicKey, comment);
  } catch (err) {
    // The external action may already have happened (e.g. flag turned off); record that and surface the comment failure.
    await ctx.store.addAudit({
      actor: ctx.actor,
      action: 'next_step_approved',
      target: auditTarget(betId),
      at: now,
      detail: JSON.stringify({ kind: proposal.kind, note: `${note} (Could not comment on ${bet.epicKey}: ${err instanceof Error ? err.message : String(err)})` }),
    });
    throw new Error(`${note} But the comment could not be added to ${bet.epicKey}: ${err instanceof Error ? err.message : String(err)}`);
  }
  await ctx.store.addAudit({
    actor: ctx.actor,
    action: 'next_step_approved',
    target: auditTarget(betId),
    at: now,
    detail: JSON.stringify({ kind: proposal.kind, note }),
  });
  return (await getNextStepState(ctx, bet))!;
}
