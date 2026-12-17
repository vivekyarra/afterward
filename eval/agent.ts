/**
 * Scoring for `agent` scenarios: real answers captured from the live Rovo agent.
 *
 * Grounding rule: every number in the answer must appear in the question or in the recorded result
 * the agent had access to. For public releases that result is rebuilt here by importing the same
 * dataset through the same code; for site bets it is the state captured with the answer.
 */
import { actionGetVerdict, actionProposeNextStep } from '../src/backend/actions';
import type { Ctx } from '../src/backend/ports';
import { runPublicDatasetImport, startPublicDatasetImportJob } from '../src/backend/public-dataset';
import { DEFAULT_SETTINGS } from '../src/backend/settings';
import { MemoryStore } from '../src/backend/storage/memory-store';

export interface AgentLookup {
  action: 'get_verdict' | 'propose_next_step';
  release: string;
}

export interface AgentScenarioBody {
  prompt: string;
  answer: string;
  lookups: AgentLookup[];
  /** State of the site bet when the answer was captured. */
  record: string;
  expected: { includes: string[]; excludes: string[] };
}

const numbersIn = (text: string): string[] => (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));

/** Numbers a reader could legitimately quote from a result: as stored, rounded, and as percentages. */
function quotable(value: unknown, out: Set<string>): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const v = Math.abs(value);
    for (const n of [v, v * 100]) for (const digits of [0, 1, 2]) out.add(String(Number(n.toFixed(digits))));
  } else if (typeof value === 'string') {
    for (const n of numbersIn(value)) out.add(n);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) quotable(v, out);
  }
}

export function scoreAgentAnswer(s: AgentScenarioBody, results: unknown[]): string[] {
  const allowed = new Set(numbersIn(`${s.prompt} ${s.record}`));
  quotable(results, allowed);
  const problems: string[] = [];
  const invented = [...new Set(numbersIn(s.answer))].filter((n) => !allowed.has(n));
  if (invented.length) problems.push(`numbers not in the recorded result: ${invented.join(', ')}`);
  const answer = s.answer.toLowerCase();
  // "a|b" accepts either wording.
  for (const want of s.expected.includes) if (!want.toLowerCase().split('|').some((w) => answer.includes(w))) problems.push(`missing "${want}"`);
  for (const ban of s.expected.excludes) if (answer.includes(ban.toLowerCase())) problems.push(`should not say "${ban}"`);
  return problems;
}

/** Import the bundled public history into memory, exactly as the live site did. */
export async function publicHistoryLookup(): Promise<(lookup: AgentLookup) => Promise<unknown>> {
  const ctx = {
    store: new MemoryStore(),
    settings: { ...DEFAULT_SETTINGS },
    posthog: null,
    now: () => new Date(),
    actor: 'eval',
    enqueue: async () => {},
  } as unknown as Ctx;
  const job = await startPublicDatasetImportJob(ctx);
  await runPublicDatasetImport(ctx, job.id);
  return (lookup) =>
    lookup.action === 'get_verdict'
      ? actionGetVerdict(ctx, { epicKey: lookup.release })
      : actionProposeNextStep(ctx, { epicKey: lookup.release });
}
