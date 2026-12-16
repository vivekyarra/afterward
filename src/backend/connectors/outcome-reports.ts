import { pct } from '../../../engine';
import { proposalForVerdict } from '../measure-utils';
import type { ConnectorObject, Ctx } from '../ports';
import type { BetRecord, VerdictRecord } from '../storage/types';
import type { ChangeFootprint, WhoCares } from '../graph/service';

export const OUTCOME_REPORT_OBJECT_TYPE = 'atlassian:document';

export interface OutcomeReportInput {
  bet: BetRecord;
  verdict: VerdictRecord;
  footprint?: ChangeFootprint | null;
  whoCares?: WhoCares | null;
  /** Jira users who can already browse the project (epic watchers, goal owner, actor). */
  readerAccountIds: string[];
  epicUrl: string | null;
  now: string;
  updateSequenceNumber: number;
}

export function outcomeReportExternalId(betId: string): string {
  return `afterward-outcome-${betId}`;
}

/** Plain-text body of the outcome report. Every number comes from the recorded VerdictResult. */
export function outcomeReportBody(input: Omit<OutcomeReportInput, 'readerAccountIds' | 'now' | 'updateSequenceNumber'>): string {
  const { bet, verdict } = input;
  const r = verdict.result;
  const proposal = proposalForVerdict(bet, r);
  const lines: string[] = [];
  lines.push(`Outcome: ${bet.epicSummary}: ${verdict.verdict} (${verdict.grade})`);
  lines.push('');
  lines.push(`Epic: ${bet.epicKey} (${bet.projectKey})`);
  lines.push(`Bet: ${bet.metricName} ${bet.direction === 'increase' ? 'up' : 'down'} ${pct(bet.delta, 0)} within ${bet.windowDays} days.`);
  lines.push(`Status: ${verdict.verdict}. Headline: ${verdict.headline}`);
  lines.push('');
  lines.push('Result');
  lines.push(verdict.explanation);
  if (r.effect !== null) {
    lines.push(`Effect: ${pct(r.effect, 1)} (90% interval ${r.lo !== null ? pct(r.lo, 1) : 'n/a'} to ${r.hi !== null ? pct(r.hi, 1) : 'n/a'}). Observed ${r.observedTotal} vs counterfactual ${r.counterfactualTotal}.`);
  }
  lines.push(`Method: ${r.method}. Baseline ${r.counterfactual.baselineDays} days, window ${r.counterfactual.windowDays} days (${r.windowFrom} to ${r.windowTo}).`);
  lines.push(`Go-live precision: ${r.goLivePrecision === 'deployment' ? 'exact production deployment' : 'release date'}.`);
  lines.push(`Confidence ${r.grade}: ${r.gradeReason}`);
  lines.push('');
  lines.push('Confounders');
  if (r.confounders.length === 0) {
    lines.push('None found in the same area around the window.');
  } else {
    for (const c of r.confounders.slice(0, 8)) {
      lines.push(`- ${c.title} [${c.kind}] on ${c.at.slice(0, 10)}: overlap ${c.overlap.toFixed(2)} × proximity ${c.proximity.toFixed(2)} = ${c.score.toFixed(2)}${c.score >= 0.8 ? ' (blocks attribution unless flag cohort mode applies)' : ''}`);
    }
  }
  if (r.cohort.used) {
    lines.push(`Flag cohort mode was used${r.cohort.method ? ` (${r.cohort.method})` : ''}${bet.flagKey ? ` on flag ${bet.flagKey}` : ''}.`);
  } else if (r.cohort.brokenSplit) {
    lines.push('Flag cohort mode was not usable: the sample-ratio check failed (broken split).');
  }
  lines.push('');
  lines.push('Next step (requires human approval)');
  lines.push(`${proposal.title}: ${proposal.detail}`);
  if (input.epicUrl) {
    lines.push('');
    lines.push(`Live Jira item: ${input.epicUrl}`);
  }
  return lines.join('\n');
}

/**
 * C1 Outcome Reports: one `atlassian:document` per verdict.
 * Permissions are explicit Jira users who can already browse the project (epic watchers, goal owner, the
 * person who accepted the bet). If no such user is known, the report is NOT written rather than making it
 * workspace-wide, so permissions are never wider than the Jira project.
 */
export function buildOutcomeReportDocument(input: OutcomeReportInput): ConnectorObject | null {
  const readers = [...new Set(input.readerAccountIds.filter((x) => typeof x === 'string' && x.length > 0))];
  if (readers.length === 0) return null; // never widen access
  const { bet, verdict } = input;
  const body = outcomeReportBody(input);
  const title = `Outcome: ${bet.epicSummary}: ${verdict.verdict} (${verdict.grade})`;
  const url = input.epicUrl ?? `https://www.atlassian.com/software/jira`;
  const associations: { associationType: string; values: string[] }[] = [];
  associations.push({ associationType: 'jira_work_item', values: [bet.epicKey] });
  const versionNames = (input.footprint?.versions ?? []).map((v) => v.name).filter(Boolean);
  if (versionNames.length) associations.push({ associationType: 'jira_version', values: versionNames });
  const goalNames = (input.whoCares?.goals ?? []).map((g) => g.name).filter(Boolean);
  if (goalNames.length) associations.push({ associationType: 'atlassian_goal', values: goalNames });
  const components = input.whoCares?.components ?? input.footprint?.components ?? [];
  if (components.length) associations.push({ associationType: 'compass_component', values: components });
  return {
    schemaVersion: '1.0',
    id: outcomeReportExternalId(bet.id),
    updateSequenceNumber: input.updateSequenceNumber,
    displayName: title,
    description: `${verdict.headline}. ${bet.metricName} bet for ${bet.epicKey}.`,
    url,
    createdAt: verdict.createdAt,
    lastUpdatedAt: input.now,
    permissions: [
      {
        accessControls: [
          {
            principals: readers.map((accountId) => ({ type: 'USER', atlassianAccountId: accountId })),
          },
        ],
      },
    ],
    associations: {
      updateSequenceNumber: input.updateSequenceNumber,
      lastUpdatedAt: input.now,
      set: associations,
    },
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text: body },
      labels: ['afterward', 'outcome-report', verdict.verdict.toLowerCase().replace(/[^a-z]+/g, '-')],
    },
  };
}

export interface OutcomeReportWriteResult {
  written: boolean;
  reason: string | null;
  externalId: string;
}

/** Write the outcome report to Teamwork Graph through connector C1. Never throws for a skipped write. */
export async function writeOutcomeReport(
  ctx: Pick<Ctx, 'graph' | 'settings' | 'jira'>,
  input: Omit<OutcomeReportInput, 'readerAccountIds' | 'now' | 'updateSequenceNumber'>,
): Promise<OutcomeReportWriteResult> {
  const externalId = outcomeReportExternalId(input.bet.id);
  const connectionId = ctx.settings.connectionIds.outcomeReports;
  if (!connectionId) {
    return { written: false, reason: 'Connector C1 Outcome Reports has no active connection id (connect it in Teamwork Graph connected apps).', externalId };
  }
  // Collect real Jira users who can already see the epic: watchers + goal owner + the approving user if it is an account id.
  const readers = new Set<string>();
  for (const id of input.whoCares?.mentionAccountIds ?? []) readers.add(id);
  try {
    const watchers = await ctx.jira.getIssueWatchers(input.bet.epicKey);
    for (const w of watchers) readers.add(w);
  } catch {
    // Watchers are optional; other readers may still be known.
  }
  const doc = buildOutcomeReportDocument({
    ...input,
    readerAccountIds: [...readers],
    now: new Date().toISOString(),
    updateSequenceNumber: Date.now(),
  });
  if (!doc) {
    return { written: false, reason: 'No Jira users could be resolved as readers, so the report was not written (permissions must never be wider than the Jira project).', externalId };
  }
  const res = await ctx.graph.setObjects({ objects: [doc], connectionId });
  if (!res.success) return { written: false, reason: res.error ?? 'Teamwork Graph rejected the outcome report.', externalId };
  return { written: true, reason: null, externalId };
}
