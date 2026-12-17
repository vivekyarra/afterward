/**
 * Agent eval harness — 30 real answers from the live agent.
 *
 * Each scenario is recorded from a live production site and replayed through the deterministic
 * code that produced the original answer (bet planning, measurability, or the verdict engine).
 * A scenario only counts when it carries provenance a reviewer can open: site URL, Jira issue
 * key, capture time and data source. If fewer than 30 real scenarios are recorded, or any
 * scenario is missing provenance, the harness fails instead of publishing a meaningless score.
 *
 * Usage:
 *   npm run eval                 # score eval/scenarios.json
 *   npm run eval -- --file X     # score another export
 *   npm run eval -- --list       # show what is recorded and what is still missing
 *
 * See docs/ARCHITECTURE.md for how answers are scored.
 */
import { publicHistoryLookup, scoreAgentAnswer, type AgentLookup, type AgentScenarioBody } from './agent';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  checkMeasurability,
  computeVerdict,
  type MeasurementInput,
  type MetricKind,
  type SeriesPoint,
} from '../engine';
import { planDraft } from '../src/backend/bets';

export const REQUIRED_SCENARIOS = 30;

export interface Provenance {
  siteUrl: string;
  issueKey: string;
  capturedAt: string;
  /** Where the numbers came from: Jira REST, PostHog, or the Public Jira Dataset. */
  source: 'jira-rest' | 'posthog' | 'public-dataset';
  /** Id of the real bet/verdict/action invocation, when the app recorded one. */
  recordId?: string;
}

interface ScenarioBase {
  id: string;
  /** The prompt or user action, quoted from the real run. */
  prompt: string;
  provenance: Provenance;
}

export interface DraftScenario extends ScenarioBase {
  kind: 'draft';
  input: { summary: string; description: string; labels: string[]; components: string[] };
  expected: { metricId: string; source: 'builtin' | 'posthog'; scopeValues?: string[]; windowDays?: number; delta?: number };
}

export interface MeasurabilityScenario extends ScenarioBase {
  kind: 'measurability';
  input: {
    baseline: number[];
    delta: number;
    windowDays: number;
    metricKind: MetricKind;
    alternative?: { metricId: string; metricName: string; baseline: number[] };
  };
  expected: { measurable: boolean; mdeApprox: number; smallestWindowDays?: number | null };
}

export interface VerdictScenario extends ScenarioBase {
  kind: 'verdict';
  /** A real MeasurementInput captured from the app (days are ISO dates). */
  input: MeasurementInput;
  expected: { verdict: string; grade: string; effectApprox: number | null; effectTolerance?: number };
}

/** A real answer from the live Rovo agent. `results` is filled in by the runner, never by hand. */
export interface AgentScenario extends ScenarioBase, AgentScenarioBody {
  kind: 'agent';
  prompt: string;
  results?: unknown[];
}

export type EvalScenario = DraftScenario | MeasurabilityScenario | VerdictScenario | AgentScenario;

export interface ScenarioResult {
  id: string;
  kind: EvalScenario['kind'];
  ok: boolean;
  detail: string;
}

export interface EvalReport {
  total: number;
  passed: number;
  failed: number;
  missing: number;
  results: ScenarioResult[];
  problems: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function asPoints(values: unknown, fromDay = '2026-01-01'): SeriesPoint[] | null {
  if (!Array.isArray(values)) return null;
  const points: SeriesPoint[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const day = new Date(Date.parse(`${fromDay}T00:00:00.000Z`) + i * 86_400_000).toISOString().slice(0, 10);
    points.push({ day, value: v });
  }
  return points;
}

function parseProvenance(raw: unknown): { provenance: Provenance; problem: string | null } {
  if (!isRecord(raw)) return { provenance: null as unknown as Provenance, problem: 'missing provenance' };
  const siteUrl = typeof raw.siteUrl === 'string' ? raw.siteUrl : '';
  const issueKey = typeof raw.issueKey === 'string' ? raw.issueKey : '';
  const capturedAt = typeof raw.capturedAt === 'string' ? raw.capturedAt : '';
  const source = raw.source;
  const problems: string[] = [];
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net\/?/i.test(siteUrl)) problems.push('siteUrl is not a real *.atlassian.net URL');
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) problems.push('issueKey is not a Jira issue key');
  if (Number.isNaN(Date.parse(capturedAt))) problems.push('capturedAt is not an ISO timestamp');
  if (source !== 'jira-rest' && source !== 'posthog' && source !== 'public-dataset') problems.push('source is not a known real data source');
  return {
    provenance: { siteUrl, issueKey, capturedAt, source: source as Provenance['source'], recordId: typeof raw.recordId === 'string' ? raw.recordId : undefined },
    problem: problems.length ? problems.join(', ') : null,
  };
}

/** Validate the export. Anything unverifiable is reported as a problem, never silently dropped. */
export function parseScenarios(raw: unknown): { scenarios: EvalScenario[]; problems: string[] } {
  const problems: string[] = [];
  if (!isRecord(raw)) return { scenarios: [], problems: ['scenarios file is not a JSON object'] };
  if (raw.schemaVersion !== 1) problems.push(`unsupported schemaVersion: ${String(raw.schemaVersion)}`);
  if (!Array.isArray(raw.scenarios)) return { scenarios: [], problems: [...problems, 'missing scenarios array'] };
  if (!raw.site) problems.push('no site recorded: real scenarios must name the production site they came from');

  const scenarios: EvalScenario[] = [];
  const seen = new Set<string>();
  raw.scenarios.forEach((entry, index) => {
    const where = `scenario #${index + 1}`;
    if (!isRecord(entry)) {
      problems.push(`${where}: not an object`);
      return;
    }
    const id = typeof entry.id === 'string' && entry.id ? entry.id : '';
    if (!id) problems.push(`${where}: missing id`);
    else if (seen.has(id)) problems.push(`${where}: duplicate id ${id}`);
    seen.add(id);
    if (typeof entry.prompt !== 'string' || !entry.prompt.trim()) problems.push(`${where}: missing prompt`);
    const { provenance, problem } = parseProvenance(entry.provenance);
    if (problem) problems.push(`${where} (${id || 'no id'}): ${problem}`);

    if (entry.kind === 'draft') {
      const input = isRecord(entry.input) ? entry.input : null;
      const expected = isRecord(entry.expected) ? entry.expected : null;
      if (!input || !expected) {
        problems.push(`${where} (${id}): draft needs input and expected`);
        return;
      }
      scenarios.push({
        id,
        kind: 'draft',
        prompt: String(entry.prompt ?? ''),
        provenance,
        input: {
          summary: String(input.summary ?? ''),
          description: String(input.description ?? ''),
          labels: Array.isArray(input.labels) ? input.labels.map(String) : [],
          components: Array.isArray(input.components) ? input.components.map(String) : [],
        },
        expected: {
          metricId: String(expected.metricId ?? ''),
          source: expected.source === 'posthog' ? 'posthog' : 'builtin',
          scopeValues: Array.isArray(expected.scopeValues) ? expected.scopeValues.map(String) : undefined,
          windowDays: typeof expected.windowDays === 'number' ? expected.windowDays : undefined,
          delta: typeof expected.delta === 'number' ? expected.delta : undefined,
        },
      });
      return;
    }

    if (entry.kind === 'measurability') {
      const input = isRecord(entry.input) ? entry.input : null;
      const expected = isRecord(entry.expected) ? entry.expected : null;
      if (!input || !expected) {
        problems.push(`${where} (${id}): measurability needs input and expected`);
        return;
      }
      const kind: MetricKind = input.metricKind === 'continuous' ? 'continuous' : 'count';
      scenarios.push({
        id,
        kind: 'measurability',
        prompt: String(entry.prompt ?? ''),
        provenance,
        input: {
          baseline: Array.isArray(input.baseline) ? input.baseline.map(Number) : [],
          delta: Number(input.delta),
          windowDays: Number(input.windowDays),
          metricKind: kind,
          alternative:
            isRecord(input.alternative) && Array.isArray((input.alternative as Record<string, unknown>).baseline)
              ? {
                  metricId: String((input.alternative as Record<string, unknown>).metricId ?? ''),
                  metricName: String((input.alternative as Record<string, unknown>).metricName ?? ''),
                  baseline: ((input.alternative as Record<string, unknown>).baseline as unknown[]).map(Number),
                }
              : undefined,
        },
        expected: {
          measurable: Boolean(expected.measurable),
          mdeApprox: Number(expected.mdeApprox),
          smallestWindowDays:
            expected.smallestWindowDays === null || typeof expected.smallestWindowDays === 'number'
              ? (expected.smallestWindowDays as number | null)
              : undefined,
        },
      });
      return;
    }

    if (entry.kind === 'verdict') {
      if (!isRecord(entry.input) || !isRecord(entry.expected)) {
        problems.push(`${where} (${id}): verdict needs input and expected`);
        return;
      }
      scenarios.push({
        id,
        kind: 'verdict',
        prompt: String(entry.prompt ?? ''),
        provenance,
        input: entry.input as unknown as MeasurementInput,
        expected: {
          verdict: String(entry.expected.verdict ?? ''),
          grade: String(entry.expected.grade ?? ''),
          effectApprox: typeof entry.expected.effectApprox === 'number' ? entry.expected.effectApprox : null,
          effectTolerance: typeof entry.expected.effectTolerance === 'number' ? entry.expected.effectTolerance : 0.005,
        },
      });
      return;
    }

    if (entry.kind === 'agent') {
      const expected = isRecord(entry.expected) ? entry.expected : {};
      const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
      if (typeof entry.answer !== 'string' || !entry.answer.trim()) {
        problems.push(`${where} (${id}): agent needs the captured answer`);
        return;
      }
      scenarios.push({
        id,
        kind: 'agent',
        prompt: String(entry.prompt ?? ''),
        provenance,
        answer: entry.answer,
        lookups: (Array.isArray(entry.lookups) ? entry.lookups : []) as AgentLookup[],
        record: typeof entry.record === 'string' ? entry.record : '',
        expected: { includes: strings(expected.includes), excludes: strings(expected.excludes) },
      });
      return;
    }

    problems.push(`${where} (${id || 'no id'}): unknown kind ${String(entry.kind)}`);
  });

  return { scenarios, problems };
}

export function scoreScenario(scenario: EvalScenario): ScenarioResult {
  try {
    if (scenario.kind === 'draft') {
      const plan = planDraft(scenario.input);
      const mismatches: string[] = [];
      if (plan.metricId !== scenario.expected.metricId) mismatches.push(`metricId ${plan.metricId} != ${scenario.expected.metricId}`);
      if (plan.source !== scenario.expected.source) mismatches.push(`source ${plan.source} != ${scenario.expected.source}`);
      if (scenario.expected.scopeValues && plan.scopeValues.join('|') !== scenario.expected.scopeValues.join('|')) {
        mismatches.push(`scope ${plan.scopeValues.join(',')} != ${scenario.expected.scopeValues.join(',')}`);
      }
      if (scenario.expected.windowDays !== undefined && plan.windowDays !== scenario.expected.windowDays) {
        mismatches.push(`windowDays ${plan.windowDays} != ${scenario.expected.windowDays}`);
      }
      if (scenario.expected.delta !== undefined && Math.abs(plan.delta - scenario.expected.delta) > 1e-9) {
        mismatches.push(`delta ${plan.delta} != ${scenario.expected.delta}`);
      }
      return { id: scenario.id, kind: scenario.kind, ok: mismatches.length === 0, detail: mismatches.length ? mismatches.join('; ') : `drafted ${plan.metricId} as expected` };
    }

    if (scenario.kind === 'measurability') {
      const baseline = asPoints(scenario.input.baseline);
      if (!baseline) return { id: scenario.id, kind: scenario.kind, ok: false, detail: 'baseline is not a clean number array' };
      const alternative = scenario.input.alternative
        ? {
            metricId: scenario.input.alternative.metricId,
            metricName: scenario.input.alternative.metricName,
            baseline: asPoints(scenario.input.alternative.baseline) ?? [],
          }
        : undefined;
      const result = checkMeasurability({
        baseline,
        delta: scenario.input.delta,
        windowDays: scenario.input.windowDays,
        kind: scenario.input.metricKind,
        alternative,
      });
      const mismatches: string[] = [];
      if (result.measurable !== scenario.expected.measurable) mismatches.push(`measurable ${result.measurable} != ${scenario.expected.measurable}`);
      if (!(Math.abs(result.mde - scenario.expected.mdeApprox) <= 0.02)) mismatches.push(`mde ${result.mde.toFixed(4)} not within 0.02 of ${scenario.expected.mdeApprox}`);
      if (scenario.expected.smallestWindowDays !== undefined && result.smallestWindowDays !== scenario.expected.smallestWindowDays) {
        mismatches.push(`smallestWindowDays ${String(result.smallestWindowDays)} != ${String(scenario.expected.smallestWindowDays)}`);
      }
      return { id: scenario.id, kind: scenario.kind, ok: mismatches.length === 0, detail: mismatches.length ? mismatches.join('; ') : result.explanation };
    }

    if (scenario.kind === 'agent') {
      if (scenario.lookups.length !== (scenario.results?.length ?? 0)) return { id: scenario.id, kind: scenario.kind, ok: false, detail: 'recorded results were not loaded' };
      const found = scoreAgentAnswer(scenario, scenario.results ?? []);
      return { id: scenario.id, kind: scenario.kind, ok: found.length === 0, detail: found.length ? found.join('; ') : 'every number matches the record' };
    }

    const result = computeVerdict(scenario.input);
    const mismatches: string[] = [];
    if (result.verdict !== scenario.expected.verdict) mismatches.push(`verdict ${result.verdict} != ${scenario.expected.verdict}`);
    if (result.grade !== scenario.expected.grade) mismatches.push(`grade ${result.grade} != ${scenario.expected.grade}`);
    const tolerance = scenario.expected.effectTolerance ?? 0.005;
    if (scenario.expected.effectApprox === null) {
      if (result.effect !== null) mismatches.push(`effect ${result.effect} != null`);
    } else if (result.effect === null || Math.abs(result.effect - scenario.expected.effectApprox) > tolerance) {
      mismatches.push(`effect ${String(result.effect)} not within ${tolerance} of ${scenario.expected.effectApprox}`);
    }
    return { id: scenario.id, kind: scenario.kind, ok: mismatches.length === 0, detail: mismatches.length ? mismatches.join('; ') : result.headline };
  } catch (err) {
    return { id: scenario.id, kind: scenario.kind, ok: false, detail: `threw: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Rebuild the recorded results that each agent answer is checked against. */
export async function loadAgentResults(scenarios: EvalScenario[]): Promise<void> {
  const agents = scenarios.filter((s): s is AgentScenario => s.kind === 'agent' && s.lookups.length > 0);
  if (!agents.length) return;
  const lookup = await publicHistoryLookup();
  for (const s of agents) s.results = await Promise.all(s.lookups.map(lookup));
}

export function evaluate(raw: unknown, parsed = parseScenarios(raw)): EvalReport {
  const { scenarios, problems } = parsed;
  const results = scenarios.map(scoreScenario);
  const passed = results.filter((r) => r.ok).length;
  return {
    total: scenarios.length,
    passed,
    failed: results.length - passed,
    missing: Math.max(0, REQUIRED_SCENARIOS - results.length),
    results,
    problems,
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const fileArg = argv.indexOf('--file');
  const file = fileArg >= 0 && argv[fileArg + 1] ? argv[fileArg + 1]! : path.join('eval', 'scenarios.json');
  const raw = JSON.parse(await readFile(file, 'utf8')) as unknown;
  const parsed = parseScenarios(raw);
  await loadAgentResults(parsed.scenarios);
  const report = evaluate(raw, parsed);

  if (argv.includes('--list')) {
    console.log(`${report.total} scenario(s) recorded in ${file}; ${report.missing} still needed.`);
    for (const r of report.results) console.log(`- ${r.ok ? 'PASS' : 'FAIL'} ${r.id} (${r.kind}): ${r.detail}`);
    for (const p of report.problems) console.log(`- PROBLEM ${p}`);
    return;
  }

  for (const r of report.results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} (${r.kind}): ${r.detail}`);
  for (const p of report.problems) console.log(`PROBLEM: ${p}`);

  if (report.problems.length) {
    console.error(`\n${report.problems.length} provenance/shape problem(s). Unverifiable scenarios are not counted.`);
    process.exitCode = 1;
    return;
  }
  if (report.total < REQUIRED_SCENARIOS) {
    console.error(
      `\n${report.total}/${REQUIRED_SCENARIOS} real scenarios recorded. The eval does not report a score until all ${REQUIRED_SCENARIOS} are captured from a live production site; see docs/ARCHITECTURE.md.`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(`\n${report.passed}/${report.total} passed, ${report.failed} failed.`);
  if (report.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && /eval[\\/]run\.ts$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
