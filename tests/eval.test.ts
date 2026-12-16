import { describe, expect, it } from 'vitest';
import { addDays, computeVerdict, type MeasurementInput, type SeriesPoint } from '../engine';
import { evaluate, parseScenarios, scoreScenario, type EvalScenario } from '../eval/run';

const GO_LIVE = '2026-02-01';

function points(start: string, n: number, value: (i: number) => number): SeriesPoint[] {
  return Array.from({ length: n }, (_, i) => ({ day: addDays(start, i), value: value(i) }));
}

function measurementInput(): MeasurementInput {
  const windowDays = 7;
  const baselineDays = 28;
  const start = addDays(GO_LIVE, -baselineDays);
  // 40 bugs/day before the release, 20/day after: a clean -50% effect.
  const series = points(start, baselineDays + windowDays, (i) => (i < baselineDays ? 40 + (i % 3) : 20 + (i % 2)));
  return {
    bet: {
      metricId: 'bug_inflow',
      metricName: 'Bug inflow',
      kind: 'count',
      delta: 0.15,
      direction: 'decrease',
      windowDays,
      goLiveDay: GO_LIVE,
    },
    points: series,
    controls: [],
    guardrails: [],
    confounders: [],
    goLivePrecision: 'release_date',
    baselineDays,
  };
}

const PROVENANCE = {
  siteUrl: 'https://example.atlassian.net',
  issueKey: 'AFT-12',
  capturedAt: '2026-12-01T10:00:00.000Z',
  source: 'jira-rest' as const,
  recordId: 'bet:abc',
};

function verdictScenario(expectedVerdict: string, expectedGrade: string, effectApprox: number | null): EvalScenario {
  return {
    id: 'verdict-1',
    kind: 'verdict',
    prompt: 'What happened after we shipped the checkout fix?',
    provenance: PROVENANCE,
    input: measurementInput(),
    expected: { verdict: expectedVerdict, grade: expectedGrade, effectApprox },
  };
}

describe('agent eval harness', () => {
  it('refuses to score the empty scaffold, and says how many real scenarios are missing', () => {
    const report = evaluate({ schemaVersion: 1, site: null, scenarios: [] });
    expect(report.total).toBe(0);
    expect(report.missing).toBe(30);
    expect(report.problems).toContain('no site recorded: real scenarios must name the production site they came from');
  });

  it('rejects a scenario without provenance from a real site', () => {
    const { problems } = parseScenarios({
      schemaVersion: 1,
      site: 'https://example.atlassian.net',
      scenarios: [{ id: 'x', kind: 'draft', prompt: 'draft a bet', input: { summary: 's', description: 'd', labels: [], components: [] }, expected: { metricId: 'bug_inflow', source: 'builtin' } }],
    });
    expect(problems.join(' ')).toContain('missing provenance');
  });

  it('rejects a fabricated site URL as provenance', () => {
    const { problems } = parseScenarios({
      schemaVersion: 1,
      site: 'https://example.atlassian.net',
      scenarios: [
        {
          id: 'x',
          kind: 'draft',
          prompt: 'draft a bet',
          provenance: { ...PROVENANCE, siteUrl: 'https://not-a-site.example.com' },
          input: { summary: 's', description: 'd', labels: [], components: [] },
          expected: { metricId: 'bug_inflow', source: 'builtin' },
        },
      ],
    });
    expect(problems.join(' ')).toContain('*.atlassian.net');
  });

  it('replays a recorded verdict through the same deterministic engine and matches it', () => {
    const expected = computeVerdict(measurementInput());
    const result = scoreScenario(verdictScenario(expected.verdict, expected.grade, expected.effect));
    expect(result.ok).toBe(true);
  });

  it('fails a scenario whose recorded expectation the engine cannot reproduce', () => {
    const expected = computeVerdict(measurementInput());
    const wrong = expected.verdict === 'Hit' ? 'Miss' : 'Hit';
    const result = scoreScenario(verdictScenario(wrong, expected.grade, expected.effect));
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('verdict');
  });

  it('drafts a bet from real epic text and checks the chosen metric', () => {
    const scenario: EvalScenario = {
      id: 'draft-1',
      kind: 'draft',
      prompt: 'Draft the bet for AFT-1',
      provenance: PROVENANCE,
      input: { summary: 'Cut new defects in checkout', description: 'Reduce bug reports.', labels: [], components: ['Checkout'] },
      expected: { metricId: 'bug_inflow', source: 'builtin', scopeValues: ['Checkout'], windowDays: 21 },
    };
    expect(scoreScenario(scenario).ok).toBe(true);
    const wrong = { ...scenario, expected: { ...scenario.expected, metricId: 'reopen_rate' } };
    expect(scoreScenario(wrong).ok).toBe(false);
  });

  it('counts a full, well-provenanced export as complete', () => {
    const expected = computeVerdict(measurementInput());
    const base = verdictScenario(expected.verdict, expected.grade, expected.effect);
    const scenarios = Array.from({ length: 30 }, (_, i) => ({ ...base, id: `verdict-${i + 1}` }));
    const report = evaluate({ schemaVersion: 1, site: 'https://example.atlassian.net', scenarios });
    expect(report.total).toBe(30);
    expect(report.missing).toBe(0);
    expect(report.failed).toBe(0);
    expect(report.problems).toEqual([]);
  });
});
