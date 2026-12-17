import { describe, expect, it } from 'vitest';
import { addDays } from '../engine';
import bundledJson from '../src/backend/data/public-jira-history.json';
import type { Ctx, JiraGateway, JiraIssue, JiraProject, JiraVersionInfo } from '../src/backend/ports';
import { DEFAULT_SETTINGS } from '../src/backend/settings';
import { MemoryStore } from '../src/backend/storage/memory-store';
import { draftBet, acceptBet, planDraft, rejectBet, reviseBet } from '../src/backend/bets';
import { PostHogClient } from '../src/backend/posthog';
import { publicReleaseKey } from '../src/backend/actions';
import { updateSequence } from '../src/backend/connectors/outcome-reports';
import { REGISTERED_QUERY_KEYS, currentQueryKey } from '../src/backend/settings';
import { refreshGraphHealth } from '../src/backend/graph/health';
import { epicAriOf, readFootprint } from '../src/backend/graph/service';
import { measureBet } from '../src/backend/measure';
import { measureHistoryRelease, type HistoryProvider, type HistoryRelease } from '../src/backend/backfill';
import { buildLedger } from '../src/backend/views';
import {
  PUBLIC_DATASET_ACTOR,
  bundledPublicDatasetReady,
  planPublicDatasetImport,
  parsePublicDataset,
  publicDatasetProvider,
  runPublicDatasetImport,
  startPublicDatasetImportJob,
  type PublicDatasetFile,
} from '../src/backend/public-dataset';
import { actionCheckMeasurability, actionDraftBet, actionFindPrecedents, actionGetVerdict } from '../src/backend/actions';
import type { JobRecord } from '../src/backend/storage/types';

// ---------------------------------------------------------------------------
// In-memory adapters with deterministic fixtures. No network.
// ---------------------------------------------------------------------------

function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
}

function hash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/** Deterministic bug counts per component per day (used only as a unit-test fixture). */
function bugCount(component: string, day: string, changeDay: string): number {
  if (component === 'Rare') return hash(`${component}:${day}`) > 0.9 ? 1 : 0;
  const base = component === 'Checkout' && day >= changeDay ? 20 : 40;
  const noise = Math.round((hash(`${component}:${day}`) - 0.5) * 3);
  return Math.max(0, base + noise);
}

function issue(key: string, fields: JiraIssue['fields']): JiraIssue {
  return { id: key, key, fields };
}

interface TestJira extends JiraGateway {
  comments: { issueKey: string; text: string }[];
  properties: { issueKey: string; key: string; value: unknown }[];
}

function testJira(opts: {
  projectKey: string;
  epicKey: string;
  components: string[];
  changeDay: string;
  fixVersion?: { name: string; releaseDate: string } | null;
  issueComponents?: string[];
}): TestJira {
  const components = opts.components;
  const issueComponents = opts.issueComponents ?? components;
  const epic = issue(opts.epicKey, {
    summary: `${opts.projectKey} checkout bug sweep`,
    description: 'Cut new defects in checkout.',
    project: { key: opts.projectKey, name: opts.projectKey },
    components: [{ name: 'Checkout' }],
    labels: [],
    issuetype: { name: 'Epic' },
    ...(opts.fixVersion ? { fixVersions: [{ name: opts.fixVersion.name, released: true, releaseDate: opts.fixVersion.releaseDate }] } : {}),
  });
  const child = issue(`${opts.projectKey}-2`, {
    summary: 'Ship the change',
    project: { key: opts.projectKey, name: opts.projectKey },
    components: [{ name: 'Checkout' }],
    issuetype: { name: 'Story' },
    status: { name: 'Done', statusCategory: { key: 'done' } },
    ...(opts.fixVersion ? { fixVersions: [{ name: opts.fixVersion.name, released: true, releaseDate: opts.fixVersion.releaseDate }] } : {}),
  });
  const project: JiraProject = { key: opts.projectKey, name: opts.projectKey, components };
  const comments: TestJira['comments'] = [];
  const properties: TestJira['properties'] = [];
  return {
    comments,
    properties,
    async searchIssues(jql, searchOpts) {
      void searchOpts;
      if (jql.includes('"Epic Link"') || jql.includes(`parent = "${opts.epicKey}"`)) return [child];
      if (jql.includes('updated >=')) return [];
      if (jql.includes('issuetype = Bug')) {
        const from = /created >= "(\d{4}-\d{2}-\d{2})"/.exec(jql)?.[1];
        const to = /created < "(\d{4}-\d{2}-\d{2})"/.exec(jql)?.[1];
        if (!from || !to) throw new Error(`fixture JQL has no created range: ${jql}`);
        const inList = /component IN \(([^)]*)\)/.exec(jql)?.[1];
        const scoped = inList ? [...inList.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).filter((c) => issueComponents.includes(c)) : issueComponents;
        const out: JiraIssue[] = [];
        for (let d = from; d < to; d = addDays(d, 1)) {
          for (const comp of scoped) {
            const n = bugCount(comp, d, opts.changeDay);
            for (let i = 1; i <= n; i++) {
              out.push(
                issue(`${opts.projectKey}-${d}-${comp}-${i}`, {
                  created: `${d}T0${i % 9}:00:00.000Z`,
                  issuetype: { name: 'Bug' },
                  components: [{ name: comp }],
                  project: { key: opts.projectKey },
                }),
              );
            }
          }
        }
        return out;
      }
      throw new Error(`Unexpected fixture JQL: ${jql}`);
    },
    async getIssue(key) {
      if (key === opts.epicKey) return epic;
      if (key === child.key) return child;
      return undefined;
    },
    async getProject(key) {
      return key === opts.projectKey ? project : undefined;
    },
    async listProjects() {
      return [{ key: opts.projectKey, name: opts.projectKey }];
    },
    async getProjectVersions(): Promise<JiraVersionInfo[]> {
      return opts.fixVersion ? [{ id: '1', name: opts.fixVersion.name, released: true, releaseDate: opts.fixVersion.releaseDate }] : [];
    },
    async addComment(issueKey, text) {
      comments.push({ issueKey, text });
    },
    async setIssueProperty(issueKey, key, value) {
      properties.push({ issueKey, key, value });
    },
    async createIssue() {
      return { key: `${opts.projectKey}-999` };
    },
    async getIssueWatchers() {
      return [];
    },
    async currentUser() {
      return { accountId: 'user-1', displayName: 'Test User' };
    },
    async isSiteAdmin() {
      return true;
    },
  };
}

const GRAPH_ERROR = { data: null, errors: [{ message: 'scope not authorized' }] };

interface TestCtx extends Ctx {
  queued: { queue: string; body: Record<string, unknown> }[];
  /** Move the clock forward. The harness never time-travels backwards in a real run; tests need two moments. */
  setNow(iso: string): void;
}

function makeCtx(jira: JiraGateway, overrides: { now?: string; settings?: Partial<typeof DEFAULT_SETTINGS> } = {}): TestCtx {
  const store = new MemoryStore();
  const queued: { queue: string; body: Record<string, unknown> }[] = [];
  const clock = { now: overrides.now ?? '2026-09-25T12:00:00.000Z' };
  return {
    store,
    jira,
    graph: {
      async customQuery() {
        return GRAPH_ERROR;
      },
      async setObjects() {
        return { success: true };
      },
      async deleteObjects() {
        return { success: true };
      },
    },
    settings: { ...DEFAULT_SETTINGS, ...overrides.settings },
    posthog: null,
    now: () => new Date(clock.now),
    setNow(iso: string) {
      clock.now = iso;
    },
    actor: 'user-1',
    queued,
    async enqueue(queue, body) {
      queued.push({ queue, body });
    },
  };
}

const PROJECT = 'AFT';
const EPIC = 'AFT-1';
const GO_LIVE = '2026-10-01';
/** The moment a planner would draft the bet: before the release ships. */
const DRAFTED_AT = '2026-09-25T12:00:00.000Z';
/** The moment the window has closed and a verdict can be produced. */
const AFTER_WINDOW = '2026-11-10T12:00:00.000Z';

function projectCtx(now = DRAFTED_AT) {
  const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout', 'Search', 'Payments'], changeDay: GO_LIVE, fixVersion: { name: '2.0.0', releaseDate: GO_LIVE } });
  return makeCtx(jira, { now });
}

// ---------------------------------------------------------------------------
// Drafting, refusal, revision, accept/reject
// ---------------------------------------------------------------------------

describe('bet lifecycle', () => {
  it('drafts a bug-inflow bet from an epic with components and auto-accepts built-in metrics', async () => {
    const ctx = projectCtx();
    const result = await draftBet(ctx, EPIC);
    expect(result.bet.metricId).toBe('bug_inflow');
    expect(result.bet.scopeValues).toEqual(['Checkout']);
    expect(result.bet.status).toBe('accepted');
    expect(result.bet.autoAccepted).toBe(true);
    expect(result.bet.guardrails.map((g) => g.id)).toContain('reopen_rate');
    expect((await ctx.store.listBets()).length).toBe(1);
  });

  it('refuses a low-volume bet and says what to change instead', async () => {
    const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Rare'], changeDay: GO_LIVE, issueComponents: ['Rare'] });
    const ctx = makeCtx(jira);
    const result = await draftBet(ctx, EPIC);
    expect(result.bet.metricId).toBe('bug_inflow');
    expect(result.measurability.measurable).toBe(false);
    expect(result.bet.status).toBe('refused');
    expect(result.bet.refusal).toBeTruthy();
    expect(result.bet.autoAccepted).toBe(false);
  });

  it('revises a refused bet to a longer window and records the direction change', async () => {
    const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Rare'], changeDay: GO_LIVE, issueComponents: ['Rare'] });
    const ctx = makeCtx(jira);
    const first = await draftBet(ctx, EPIC);
    expect(first.bet.status).toBe('refused');
    const revised = await reviseBet(ctx, first.bet.id, { windowDays: 120, direction: 'increase' });
    expect(revised.bet.windowDays).toBe(120);
    expect(revised.bet.direction).toBe('increase');
    expect(['draft', 'accepted', 'refused']).toContain(revised.bet.status);
  });

  it('accepts a rejected draft and refuses to accept a refused bet', async () => {
    const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout'], changeDay: GO_LIVE, fixVersion: { name: '2.0.0', releaseDate: GO_LIVE } });
    const ctx = makeCtx(jira, { settings: { autoAcceptBuiltin: false } });
    const drafted = await draftBet(ctx, EPIC);
    expect(drafted.bet.status).toBe('draft');
    const rejected = await rejectBet(ctx, drafted.bet.id);
    expect(rejected.status).toBe('rejected');
    const accepted = await acceptBet(ctx, drafted.bet.id);
    expect(accepted.status).toBe('accepted');
    expect(accepted.acceptedAt).toBeTruthy();
    // An accepted bet can no longer be rejected.
    await expect(rejectBet(ctx, drafted.bet.id)).rejects.toThrow(/already accepted/);
  });

  it('does not draft a second live bet for the same epic', async () => {
    const ctx = projectCtx();
    await draftBet(ctx, EPIC);
    await expect(draftBet(ctx, EPIC)).rejects.toThrow(/already has a bet/);
  });
});

// ---------------------------------------------------------------------------
// Measurement: waiting, measuring, closed verdict, REST fallback degradation
// ---------------------------------------------------------------------------

describe('measurement', () => {
  it('waits when no production deployment or released version exists', async () => {
    const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout', 'Search'], changeDay: GO_LIVE, fixVersion: null });
    const ctx = makeCtx(jira);
    const { bet } = await draftBet(ctx, EPIC);
    const outcome = await measureBet(ctx, bet.id);
    expect(outcome.state).toBe('waiting');
  });

  it('reports progress while the real window is open', async () => {
    const ctx = projectCtx(); // drafted before the release ships
    const { bet } = await draftBet(ctx, EPIC);
    ctx.setNow('2026-10-05T12:00:00.000Z'); // day 5 of 21
    const outcome = await measureBet(ctx, bet.id);
    expect(outcome.state).toBe('measuring');
    if (outcome.state !== 'measuring') return;
    expect(outcome.progress.day).toBe(5);
    expect(outcome.progress.windowDays).toBe(21);
    const stored = await ctx.store.getBet(bet.id);
    expect(stored?.status).toBe('measuring');
    expect(stored?.windowTo).toBe(addDays(GO_LIVE, 20));
  });

  it('closes a bet once the window has passed in real calendar time and degrades the grade for the REST fallback', async () => {
    const ctx = projectCtx();
    const { bet } = await draftBet(ctx, EPIC);
    ctx.setNow(AFTER_WINDOW);
    const outcome = await measureBet(ctx, bet.id);
    expect(outcome.state).toBe('closed');
    if (outcome.state !== 'closed') return;
    expect(outcome.verdict.verdict).toBe('Hit');
    expect(outcome.verdict.effect).toBeLessThan(-0.15);
    expect(['A', 'B', 'C']).toContain(outcome.verdict.grade);
    expect(outcome.verdict.gradeReason.toLowerCase()).toContain('rest');
    const stored = await ctx.store.getBet(bet.id);
    expect(stored?.goLivePrecision).toBe('release_date');
    // Write-back is real: issue property + comment were recorded by the gateway.
    const jira = ctx.jira as TestJira;
    expect(jira.properties).toHaveLength(1);
    expect(jira.comments.length).toBeGreaterThan(0);
    // Imported public bets are never written back to Jira; this one is a site bet so it is.
    expect(jira.comments[0]!.text).toContain('Hit');
  });

  it('does not produce a verdict before the window closes', async () => {
    const ctx = projectCtx();
    const { bet } = await draftBet(ctx, EPIC);
    ctx.setNow('2026-10-21T12:00:00.000Z'); // windowTo is 2026-10-21, today is not later
    const outcome = await measureBet(ctx, bet.id);
    expect(outcome.state).toBe('measuring');
    expect(await ctx.store.getVerdict(bet.id)).toBeUndefined();
  });

  it('returns not_applicable for a draft bet', async () => {
    const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout'], changeDay: GO_LIVE, fixVersion: { name: '2.0.0', releaseDate: GO_LIVE } });
    const ctx = makeCtx(jira, { settings: { autoAcceptBuiltin: false } });
    const { bet } = await draftBet(ctx, EPIC);
    expect(bet.status).toBe('draft');
    const outcome = await measureBet(ctx, bet.id);
    expect(outcome.state).toBe('not_applicable');
  });
});

// ---------------------------------------------------------------------------
// History: release backfill with an injected provider
// ---------------------------------------------------------------------------

describe('release history backfill', () => {
  function provider(points: Record<string, number>, components: string[]): HistoryProvider {
    return {
      async allComponents() {
        return components;
      },
      async seriesFor(comps, from, to) {
        const out = [];
        for (let d = from; d <= to; d = addDays(d, 1)) out.push({ day: d, value: points[d] ?? (comps[0] === 'Checkout' && d >= GO_LIVE ? 3 : 6) });
        return out;
      },
    };
  }

  it('measures a historical release and stores a read-only verdict', async () => {
    const ctx = makeCtx(testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout', 'Search'], changeDay: GO_LIVE }), { now: AFTER_WINDOW });
    const release: HistoryRelease = {
      storeProjectKey: 'pjd:JRASERVER',
      jiraProjectKey: 'JRASERVER',
      versionId: '10',
      versionName: '8.20.0',
      releaseDate: GO_LIVE,
      components: ['Checkout'],
    };
    const outcome = await measureHistoryRelease(ctx, {
      betId: 'pjd:JRASERVER:10',
      release,
      epicKey: 'pjd:JRASERVER@8.20.0',
      epicSummary: 'Jira Server 8.20.0 (public release)',
      provider: provider({}, ['Checkout', 'Search']),
      actor: PUBLIC_DATASET_ACTOR,
      degradeReason: 'Imported from The Public Jira Dataset (read-only)',
      rationale: 'fixture',
    });
    expect(outcome.measured).toBe(true);
    if (!outcome.measured) return;
    const bet = await ctx.store.getBet('pjd:JRASERVER:10');
    expect(bet?.projectKey).toBe('pjd:JRASERVER');
    expect(bet?.goLivePrecision).toBe('release_date');
    expect(outcome.verdict.gradeReason).toContain('Public Jira Dataset');
    // a release nobody bet on never gets Hit/Partial/Miss; only the guardrail vocabulary.
    expect(['Within guardrail', 'Raised bug reports', "Can't tell"]).toContain(outcome.verdict.verdict);
  });

  it('skips a release whose window is still open', async () => {
    const ctx = makeCtx(testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout'], changeDay: GO_LIVE }));
    const outcome = await measureHistoryRelease(ctx, {
      betId: 'pjd:JRASERVER:11',
      release: { storeProjectKey: 'pjd:JRASERVER', jiraProjectKey: 'JRASERVER', versionId: '11', versionName: '8.21.0', releaseDate: '2026-11-01', components: ['Checkout'] },
      epicKey: 'pjd:JRASERVER@8.21.0',
      epicSummary: 'Jira Server 8.21.0',
      provider: provider({}, ['Checkout']),
      actor: PUBLIC_DATASET_ACTOR,
      degradeReason: 'test',
      rationale: 'test',
    });
    expect(outcome.measured).toBe(false);
    if (outcome.measured) return;
    expect(outcome.skipped).toContain('window still open');
  });
});

// ---------------------------------------------------------------------------
// The Public Jira Dataset: selection, fallback, import
// ---------------------------------------------------------------------------

function fixtureDataset(overrides: Partial<{ primaryUnnumbered: boolean; primaryEmpty: boolean; includeMc: boolean }> = {}): PublicDatasetFile {
  const days = (start: string, end: string, count: number): [string, number][] => {
    const out: [string, number][] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push([d, count]);
    return out;
  };
  const versionName = (key: string, fallback: string) => (overrides.primaryUnnumbered ? (key === 'JRASERVER' ? 'Cloud 1000' : 'Cloud 2000') : fallback);
  const projects = [
    {
      repo: 'Jira',
      jiraUrl: 'https://jira.atlassian.com',
      projectKey: 'JRASERVER',
      projectName: 'Jira Server',
      releaseModel: 'numbered' as const,
      versions: overrides.primaryEmpty
        ? []
        : [
            {
              id: '10',
              name: versionName('JRASERVER', '8.20.0'),
              released: true,
              releaseDate: '2021-02-01',
              releaseDateSource: 'dump' as const,
              components: ['Core'],
              bugCount: 120,
            },
          ],
      components: overrides.primaryEmpty ? [] : [{ name: 'Core', days: days('2020-11-01', '2021-04-30', 5) }],
      bugDays: overrides.primaryEmpty ? [] : days('2020-11-01', '2021-04-30', 5),
    },
    {
      repo: 'Jira',
      jiraUrl: 'https://jira.atlassian.com',
      projectKey: 'CONFSERVER',
      projectName: 'Confluence Server',
      releaseModel: 'numbered' as const,
      versions: overrides.primaryEmpty
        ? []
        : [
            {
              id: '20',
              name: versionName('CONFSERVER', '7.11.0'),
              released: true,
              releaseDate: '2021-03-01',
              releaseDateSource: 'dump' as const,
              components: ['Editor'],
              bugCount: 60,
            },
          ],
      components: overrides.primaryEmpty ? [] : [{ name: 'Editor', days: days('2020-11-01', '2021-05-31', 4) }],
      bugDays: overrides.primaryEmpty ? [] : days('2020-11-01', '2021-05-31', 4),
    },
  ];
  if (overrides.includeMc !== false) {
    projects.push({
      repo: 'Mojang',
      jiraUrl: 'https://bugs.mojang.com',
      projectKey: 'MC',
      projectName: 'Minecraft',
      releaseModel: 'numbered' as const,
      versions: [{ id: '30', name: '1.16.5', released: true, releaseDate: '2021-01-15', releaseDateSource: 'dump' as const, components: ['World'], bugCount: 80 }],
      components: [{ name: 'World', days: days('2020-11-01', '2021-03-31', 6) }],
      bugDays: days('2020-11-01', '2021-03-31', 6),
    });
  }
  return parsePublicDataset({
    schemaVersion: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    cutoffDay: '2021-05-31',
    projects,
  });
}

describe('The Public Jira Dataset', () => {
  it('ships an explicit empty scaffold rather than invented data until the export has run', () => {
    const bundled = bundledPublicDatasetReady();
    expect(typeof bundled).toBe('boolean');
    // If the export has run, the bundled file must carry real projects with versions and components.
    if (bundled) {
      const file = parsePublicDataset(bundledJson as unknown);
      expect(file.projects.length).toBeGreaterThan(0);
      expect(file.generatedAt).toBeTruthy();
    }
  });

  it('chooses Atlassian Server/DC projects (JRASERVER, CONFSERVER) as the primary source', () => {
    const plan = planPublicDatasetImport(fixtureDataset(), '2026-11-10');
    expect(plan.tier).toBe('primary');
    expect(new Set(plan.releases.map((r) => r.projectKey))).toEqual(new Set(['JRASERVER', 'CONFSERVER']));
    expect(plan.releases.every((r) => r.storeProjectKey.startsWith('pjd:'))).toBe(true);
    expect(plan.projects.map((p) => p.projectKey).sort()).toEqual(['CONFSERVER', 'JRASERVER']);
  });

  it('falls back to Minecraft MC only when the primary checks fail, and records why', () => {
    const plan = planPublicDatasetImport(fixtureDataset({ primaryUnnumbered: true }), '2026-11-10');
    expect(plan.tier).toBe('fallback');
    expect(plan.releases.every((r) => r.projectKey === 'MC')).toBe(true);
    expect(plan.primaryChecks.join(' ')).toContain('JRASERVER');
    expect(plan.note).toContain('fallback');
  });

  it('throws a clear error when neither the primary nor the fallback qualifies', () => {
    expect(() => planPublicDatasetImport(fixtureDataset({ primaryEmpty: true, includeMc: false }), '2026-11-10')).toThrow(/no eligible/i);
  });

  it('builds a zero-filled daily series from the dataset components', async () => {
    const file = fixtureDataset();
    const project = file.projects.find((p) => p.projectKey === 'JRASERVER')!;
    const series = await publicDatasetProvider(project).seriesFor(['Core'], '2021-01-01', '2021-01-05');
    expect(series.map((p) => p.day)).toEqual(['2021-01-01', '2021-01-02', '2021-01-03', '2021-01-04', '2021-01-05']);
    expect(series.every((p) => p.value === 5)).toBe(true);
  });

  it('imports the dataset as read-only bets and never writes to Jira', async () => {
    const ctx = makeCtx(testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Checkout'], changeDay: GO_LIVE }));
    const dataset = fixtureDataset();
    const job: JobRecord = {
      id: 'public-dataset-test',
      kind: 'backfill',
      status: 'queued',
      total: 0,
      done: 0,
      cursor: null,
      error: null,
      createdAt: ctx.now().toISOString(),
      updatedAt: ctx.now().toISOString(),
      detail: { mode: 'public-dataset', releases: [], index: 0, months: 12, summary: { measured: 0, skipped: 0, byVerdict: {}, errors: [] } },
    };
    await ctx.store.saveJob(job);
    const finished = await runPublicDatasetImport(ctx, job.id, dataset);
    expect(finished.status).toBe('done');
    expect(finished.total).toBe(2);
    const bets = await ctx.store.listBets();
    expect(bets).toHaveLength(2);
    expect(bets.every((b) => b.projectKey.startsWith('pjd:'))).toBe(true);
    expect((ctx.jira as TestJira).properties).toHaveLength(0);
    expect((ctx.jira as TestJira).comments).toHaveLength(0);
    const audit = await ctx.store.listAudit(10);
    expect(audit.some((a) => a.action === 'public_dataset_import_done')).toBe(true);
  });

  it('refuses to queue an import when the summary has not been generated', async () => {
    if (bundledPublicDatasetReady()) return; // The real export has run; nothing to assert here.
    const ctx = projectCtx();
    await expect(startPublicDatasetImportJob(ctx)).rejects.toThrow(/has not been generated/);
  });
});

// ---------------------------------------------------------------------------
// Ledger + agent actions
// ---------------------------------------------------------------------------

describe('Outcome Ledger', () => {
  it('keeps imported public history out of the site summary and labels it with attribution', async () => {
    const ctx = projectCtx();
    // One site bet (closed by measurement) plus one imported public bet.
    const { bet } = await draftBet(ctx, EPIC);
    ctx.setNow(AFTER_WINDOW);
    await measureBet(ctx, bet.id);
    await ctx.store.insertBet({
      ...(await ctx.store.getBet(bet.id))!,
      id: 'pjd:JRASERVER:10',
      epicKey: 'pjd:JRASERVER@8.20.0',
      projectKey: 'pjd:JRASERVER',
      createdBy: PUBLIC_DATASET_ACTOR,
      status: 'closed',
    });
    await ctx.store.saveVerdict({ ...(await ctx.store.getVerdict(bet.id))!, betId: 'pjd:JRASERVER:10', verdict: 'Within guardrail' });
    const ledger = await buildLedger(ctx, { allProjects: true, months: 24 });
    expect(ledger.summary.measured).toBe(1);
    expect(ledger.rows.every((r) => r.bet.projectKey !== 'pjd:JRASERVER')).toBe(true);
    expect(ledger.importedProjects).toEqual([expect.objectContaining({ projectKey: 'pjd:JRASERVER', source: 'public-dataset', label: expect.stringContaining('Jira Server') })]);
    expect(ledger.attribution).toContain('The Public Jira Dataset');
    expect(ledger.attribution).toContain('CC BY 4.0');
    expect(ledger.attribution).toContain('No company endorses Afterward');
    expect(ledger.historyRows).toHaveLength(1);
    expect(ledger.historyRows.every((r) => r.verdict !== null && r.nextStep === null)).toBe(true);
  });
});

describe('agent actions', () => {
  it('drafts a bet and explains measurability in words, with numbers taken from the engine', async () => {
    const ctx = projectCtx();
    const result = await actionDraftBet(ctx, { epicKey: EPIC });
    expect(result.ok).toBe(true);
    expect(result.bet?.metricId).toBe('bug_inflow');
    expect(result.summary).toContain('minimum detectable effect');
    expect(result.summary).toMatch(/within 21 days/);
  });

  it('gives one verdict for all past releases together, and measuring again does not duplicate them', async () => {
    const ctx = projectCtx();
    for (let i = 0; i < 2; i++) {
      const job = await startPublicDatasetImportJob(ctx);
      expect((await runPublicDatasetImport(ctx, job.id)).status).toBe('done');
    }
    const ledger = await buildLedger(ctx, { allProjects: true, months: 24 });
    expect(ledger.history.total).toBe(55);
    expect(ledger.history.average?.releases).toBe(55);
    expect(ledger.history.average?.verdict).toBe('Within guardrail');
    const answer = await actionGetVerdict(ctx, { epicKey: 'all past releases' });
    expect(answer.found).toBe(true);
    expect(answer.summary).toContain('55 past releases together: Within guardrail');
  });

  it('asks for a key instead of guessing', async () => {
    const ctx = projectCtx();
    const result = await actionDraftBet(ctx, {});
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('Nothing was changed');
  });

  it('checks measurability without writing a bet', async () => {
    const ctx = projectCtx();
    const result = await actionCheckMeasurability(ctx, { epicKey: EPIC, windowDays: 14 });
    expect(result.ok).toBe(true);
    expect(result.epicKey).toBe(EPIC);
    expect((await ctx.store.listBets()).length).toBe(0);
  });

  it('returns a verdict only from stored measurements', async () => {
    const ctx = projectCtx();
    const empty = await actionGetVerdict(ctx, { epicKey: EPIC });
    expect(empty.found).toBe(false);
    expect(empty.summary).toContain('No bet has been drafted');
    expect(empty.verdict).toBeNull();
    const { bet } = await draftBet(ctx, EPIC);
    ctx.setNow(AFTER_WINDOW);
    await measureBet(ctx, bet.id);
    const result = await actionGetVerdict(ctx, { epicKey: EPIC });
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Hit');
  });

  it('finds precedents from closed bets', async () => {
    const ctx = projectCtx();
    const { bet } = await draftBet(ctx, EPIC);
    ctx.setNow(AFTER_WINDOW);
    await measureBet(ctx, bet.id);
    const result = await actionFindPrecedents(ctx, { epicKey: EPIC });
    expect(result.ok).toBe(true);
    expect(Array.isArray(result.precedents)).toBe(true);
  });
});





describe('public release lookup', () => {
  it('finds a release by its everyday name', () => {
    expect(publicReleaseKey('JIRA SERVER 8.21.0')).toBe('pjd:JRASERVER@8.21.0');
    expect(publicReleaseKey('Confluence Server 7.14')).toBe('pjd:CONFSERVER@7.14.0');
    expect(publicReleaseKey('AFT-1')).toBeNull();
  });
});

describe('PostHog flag bets', () => {
  const text = 'PostHog event: install_cta_clicked PostHog flag: install-cta-top Target: +56% Window: 6 days Planned visitors: 100 Planning baseline: 50%';

  it('reads the flag and bet terms from the epic', () => {
    const plan = planDraft({ summary: 'Install path', description: text, labels: [], components: ['Website'] });
    expect(plan).toMatchObject({ event: 'install_cta_clicked', delta: 0.56, direction: 'increase', windowDays: 6, flag: { flagKey: 'install-cta-top', expectedUsers: 100, baselineRate: 0.5 } });
  });

  it("counts the 'control' variant as not exposed", async () => {
    let query = '';
    const client = new PostHogClient({ host: 'https://us.posthog.com', projectId: '1', apiKey: 'test' }, (async (_url: string, init: { body: string }) => {
      query = JSON.parse(init.body).query.query;
      return new Response(JSON.stringify({ columns: ['arm', 'users', 'conversions'], results: [['exposed', 50, 30], ['control', 51, 20]] }));
    }) as unknown as typeof fetch);
    const res = await client.cohort('install-cta-top', 'install_cta_clicked', '2026-12-16', '2026-12-21');
    expect(query).toContain("NOT IN ('', 'null', 'false', 'control')");
    expect(res.control).toEqual({ users: 51, conversions: 20 });
    // Visitors are grouped before conversions are counted, so a click made before the flag loads still counts.
    expect(query).toMatch(/GROUP BY distinct_id\s+HAVING/);
  });
});

describe('graph health', () => {
  it('probes the site\'s own epics, not imported public releases', async () => {
    const ctx = projectCtx();
    const { bet } = await draftBet(ctx, EPIC);
    for (let i = 0; i < 6; i++) {
      await ctx.store.insertBet({ ...bet, id: `pjd:JRASERVER:${i}`, epicKey: `pjd:JRASERVER@8.${i}.0`, createdAt: '2026-12-16T00:00:00.000Z' });
    }
    const report = await refreshGraphHealth(ctx);
    expect(report.probedEpics.map((p) => p.epicKey)).toEqual([EPIC]);
  });
});

describe('graph change footprint', () => {
  const col = (key: string, nodes: Record<string, unknown>[]) => ({ key, value: { __typename: 'CypherQueryResultListNode', nodes: nodes.map((data) => ({ id: data.id, data })) } });
  const deployment = (id: string, state: string, at: string, environment = { displayName: 'github-pages', type: 'PRODUCTION' }) => ({ __typename: 'ExternalDeployment', id, displayName: id, environment, state, deploymentCreatedAt: at });

  it('uses the first successful production deployment, across the epic and its children', async () => {
    const ctx = projectCtx();
    const cloudId = '11111111-2222-3333-4444-555555555555';
    const getIssue = ctx.jira.getIssue.bind(ctx.jira);
    ctx.jira.getIssue = async (key) => {
      const issue = await getIssue(key);
      return issue && { ...issue, self: `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue/${issue.id}` };
    };
    ctx.settings = { ...ctx.settings, queryKeys: { q1: 'k1', q2: '', q3: '' } };
    let params: Record<string, unknown> = {};
    ctx.graph.customQuery = async (_doc, variables) => {
      params = variables.queryParams;
      return { data: { customQuery: { edges: [{ node: { columns: [
        { key: 'epic', value: { __typename: 'CypherQueryResultNode', id: 'e', data: { __typename: 'JiraWorkItem', id: 'e', key: EPIC, summary: 'Epic' } } },
        col('children', [{ __typename: 'JiraWorkItem', id: 'c', key: 'AFT-2', summary: 'Child' }]),
        col('commits', [{ __typename: 'ExternalCommit', id: 'c1' }]),
        col('childCommits', [{ __typename: 'ExternalCommit', id: 'c2' }]),
        col('deployments', [deployment('failed', 'FAILED', '2026-12-16T07:30:27Z'), deployment('live', 'SUCCESSFUL', '2026-12-16T07:32:34Z')]),
        col('childDeployments', [deployment('staging', 'SUCCESSFUL', '2026-12-16T07:00:00Z', { displayName: 'staging', type: 'STAGING' })]),
      ] } }] } } };
    };
    const f = await readFootprint(ctx, EPIC);
    expect(params.epicAri).toBe(await epicAriOf(ctx, EPIC));
    expect(String(params.epicAri)).toContain(`ari:cloud:jira:${cloudId}:issue/`);
    expect(f.source).toBe('graph');
    expect(f.workItems.map((w) => w.key)).toEqual([EPIC, 'AFT-2']);
    expect(f.commits).toBe(2);
    expect(f.goLivePrecision).toBe('deployment');
    expect(f.goLiveAt).toBe('2026-12-16T07:32:34.000Z');
  });
});

describe('graph query keys', () => {
  it('moves a saved retired key to the current query and keeps a custom one', () => {
    expect(currentQueryKey('2c30ebf1-090f-4905-8c2e-ed0505842c06', REGISTERED_QUERY_KEYS.q1)).toBe(REGISTERED_QUERY_KEYS.q1);
    expect(currentQueryKey('my-own-key', REGISTERED_QUERY_KEYS.q1)).toBe('my-own-key');
    expect(currentQueryKey('', REGISTERED_QUERY_KEYS.q1)).toBe(REGISTERED_QUERY_KEYS.q1);
  });
});

describe('flag bet from draft to verdict', () => {
  const ON = '2026-12-16T07:51:34.984Z';
  const description =
    'PostHog event: install_cta_clicked PostHog flag: install-cta-top Planning baseline: 30% Target: +80% Planned visitors: 100 Window: 6 days';

  function posthogApi(arms: [string, number, number][], activity: unknown[] | 'forbidden') {
    return new PostHogClient({ host: 'https://us.posthog.com', projectId: '1', apiKey: 'test' }, (async (url: string, init?: { body?: string }) => {
      const json = (body: unknown) => new Response(JSON.stringify(body));
      if (url.includes('/activity/')) return activity === 'forbidden' ? new Response('{}', { status: 403 }) : json({ results: activity });
      if (url.includes('/feature_flags/')) return json({ results: [{ id: 7, key: 'install-cta-top', active: true, created_at: '2026-12-15T19:43:16Z' }], next: null });
      const query = String(JSON.parse(init?.body ?? '{}').query?.query ?? '');
      if (query.includes('min(timestamp)')) return json({ columns: ['first', 'visitors'], results: [['2026-12-16T09:44:08.000Z', 11]] });
      return query.includes('GROUP BY arm') ? json({ columns: ['arm', 'users', 'conversions'], results: arms }) : json({ columns: ['day', 'value'], results: [] });
    }) as unknown as typeof fetch);
  }

  async function run(arms: [string, number, number][], canReadHistory = true) {
    const jira = testJira({ projectKey: PROJECT, epicKey: EPIC, components: ['Website'], changeDay: '2026-12-16', fixVersion: { name: 'Website 1.0', releaseDate: '2026-12-16' } });
    const getIssue = jira.getIssue.bind(jira);
    jira.getIssue = async (key) => {
      const issue = await getIssue(key);
      return issue && key === EPIC ? { ...issue, fields: { ...issue.fields, description } } : issue;
    };
    const ctx = makeCtx(jira, { now: '2026-12-16T07:47:00.000Z' });
    ctx.posthog = posthogApi(arms, !canReadHistory ? 'forbidden' : [
      { created_at: ON, activity: 'updated', detail: { changes: [{ field: 'active', before: false, after: true }] } },
      { created_at: '2026-12-15T19:43:16Z', activity: 'created', detail: {} },
    ]);
    const { bet } = await draftBet(ctx, EPIC);
    await acceptBet(ctx, bet.id);
    ctx.setNow('2026-12-21T23:00:00.000Z');
    expect((await measureBet(ctx, bet.id)).state).toBe('measuring');
    ctx.setNow('2026-12-22T00:30:00.000Z');
    const outcome = await measureBet(ctx, bet.id);
    if (outcome.state !== 'closed') throw new Error(`expected closed, got ${outcome.state}`);
    return outcome;
  }

  it('starts at the moment the flag was switched on and keeps full confidence without the graph', async () => {
    const { bet, verdict, notes } = await run([['exposed', 52, 31], ['control', 50, 12]]);
    expect(bet.goLiveAt).toBe(ON);
    expect(bet.goLivePrecision).toBe('flag_activation');
    expect(bet.windowTo).toBe('2026-12-21');
    expect(verdict.verdict).toBe('Hit');
    expect(verdict.grade).toBe('A');
    expect(notes.join(' ')).toMatch(/Jira REST|REST/);
  });

  it('uses the first visitor when the key cannot read the flag history', async () => {
    const { bet, verdict } = await run([['exposed', 52, 31], ['control', 50, 12]], false);
    expect(bet.goLiveAt).toBe('2026-12-16T09:44:08.000Z');
    expect(bet.goLivePrecision).toBe('flag_activation');
    expect(verdict.grade).toBe('A');
  });

  it('does not turn a small difference into a Hit', async () => {
    const { verdict } = await run([['exposed', 52, 17], ['control', 50, 15]]);
    expect(verdict.verdict).not.toBe('Hit');
  });

  it("says Can't tell when too few people visited", async () => {
    const { verdict } = await run([['exposed', 12, 8], ['control', 11, 2]]);
    expect(verdict.verdict).toBe("Can't tell");
  });
});

describe('connector sequence numbers', () => {
  it('fit in the 32-bit field Teamwork Graph uses', () => {
    expect(updateSequence(Date.parse('2026-12-22T00:30:00Z'))).toBeLessThan(2 ** 31);
  });
});
