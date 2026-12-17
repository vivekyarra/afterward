/**
 * Public backtest: run the deterministic engine over real public release history and publish
 * every verdict, including misses and "can't tell".
 *
 * Primary source: The Public Jira Dataset (Montgomery, Lüders & Maalej,
 * MSR 2022; Zenodo v7; CC BY 4.0), limited to Atlassian's own public Jira Server/DC projects
 * (JRASERVER, CONFSERVER), with Minecraft `MC` only as the specified fallback.
 *
 * Secondary/legacy source: Apache's live public Jira REST API (issues.apache.org), used only when
 * the bundled dataset summary has not been generated in this build.
 *
 * Usage:
 *   npm run backtest                 # dataset first, Apache fallback
 *   npm run backtest -- --apache SPARK
 *   npm run backtest -- --max 12 --out docs/backtest
 *
 * If the public data is unavailable the script stops and writes
 * no Ledger, rather than inventing rows.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pooledEffect } from '../engine';
import { measureHistoryRelease, type HistoryRelease } from '../src/backend/backfill';
import { measureApacheHistory, ApacheJiraClient } from '../src/backend/apache';
import {
  PUBLIC_DATASET_ATTRIBUTION,
  PUBLIC_DATASET_PREFIX,
  PUBLIC_DATASET_WINDOW_DAYS,
  bundledPublicDatasetReady,
  loadBundledPublicDataset,
  planPublicDatasetImport,
  publicDatasetCalibrator,
  publicDatasetProjectLabel,
  publicDatasetProvider,
  type EligibleRelease,
} from '../src/backend/public-dataset';
import { MemoryStore } from '../src/backend/storage/memory-store';
import type { Ctx } from '../src/backend/ports';
import { headlineSummary, renderLedgerHtml, renderLedgerMarkdown, summarize, type LedgerModel, type LedgerRow } from '../scripts/ledger-html';

interface Args {
  out: string;
  max: number;
  apacheProject: string | null;
  today: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { out: path.join('docs', 'backtest'), max: 200, apacheProject: null, today: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) args.out = argv[++i]!;
    else if (a === '--max' && argv[i + 1]) args.max = Math.max(1, Math.min(200, Number(argv[++i])));
    else if (a === '--apache' && argv[i + 1]) args.apacheProject = argv[++i]!;
    else if (a === '--today' && argv[i + 1]) args.today = argv[++i]!;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: npm run backtest -- [--apache PROJECT] [--max N] [--out DIR] [--today YYYY-MM-DD]');
      process.exit(0);
    }
  }
  return args;
}

function storeCtx(now: Date): Pick<Ctx, 'store' | 'now' | 'actor'> {
  const store = new MemoryStore();
  return { store, now: () => now, actor: 'afterward:backtest' };
}

async function datasetRows(
  args: Args,
  now: Date,
): Promise<{ rows: LedgerRow[]; releasesFound: number; errors: number; sourceLabel: string; sourceUrl: string; notes: string[]; breakdown: { label: string; value: string }[]; projectKeys: string[] }> {
  const file = loadBundledPublicDataset();
  if (!bundledPublicDatasetReady(file)) {
    throw new Error(
      'The bundled Public Jira Dataset summary is empty (verification.status = not-generated). Run `npm run dataset:export` against the Zenodo dump first, or pass --apache PROJECT to use the legacy live Apache source. The backtest never invents data.',
    );
  }
  const ctx = storeCtx(now);
  const todayDay = now.toISOString().slice(0, 10);
  const plan = planPublicDatasetImport(file, todayDay, { maxReleases: args.max });
  const projectByKey = new Map(file.projects.map((p) => [p.projectKey, p]));

  const calibrator = publicDatasetCalibrator(file, plan.projects.map((p) => p.projectKey));
  const rows: LedgerRow[] = [];
  let errors = 0;
  for (const release of plan.releases as EligibleRelease[]) {
    const project = projectByKey.get(release.projectKey);
    if (!project) {
      rows.push({
        id: `${PUBLIC_DATASET_PREFIX}${release.projectKey}:${release.versionId}`,
        project: publicDatasetProjectLabel(release.storeProjectKey),
        release: release.versionName,
        releaseDate: release.releaseDate,
        scope: 'product',
        components: [],
        verdict: null,
        effect: null,
        lo: null,
        hi: null,
        grade: null,
        gradeReason: null,
        explanation: null,
        note: 'Project was not present in the bundled summary.',
      });
      continue;
    }
    const sourceName = project.repo === 'Mojang' ? 'Minecraft' : project.repo === 'Jira' ? "Atlassian's public Jira" : project.repo;
    const publicRelease: HistoryRelease = release;
    try {
      const outcome = await measureHistoryRelease(ctx, {
        betId: `${PUBLIC_DATASET_PREFIX}${release.projectKey}:${release.versionId}`,
        release: publicRelease,
        epicKey: `${PUBLIC_DATASET_PREFIX}${release.projectKey}@${release.versionName}`,
        epicSummary: `${sourceName} ${release.projectKey} ${release.versionName} (public release ${release.releaseDate})`,
        provider: publicDatasetProvider(project, calibrator),
        actor: 'afterward:public-dataset-import',
        degradeReason:
          'Imported from The Public Jira Dataset (real public Jira history, read-only): go-live is the release date and no graph confounder sweep was available',
        rationale:
          'Backtest over The Public Jira Dataset. Real public history, read-only. No stock price or revenue is shown; no company endorses Afterward.',
      });
      if (outcome.measured) {
        rows.push({
          id: outcome.verdict.betId,
          project: publicDatasetProjectLabel(release.storeProjectKey),
          release: release.versionName,
          releaseDate: release.releaseDate,
          scope: 'product',
          components: [],
          verdict: outcome.verdict.verdict,
          effect: outcome.verdict.result.effect,
          lo: outcome.verdict.result.lo,
          hi: outcome.verdict.result.hi,
          grade: outcome.verdict.grade,
          gradeReason: outcome.verdict.gradeReason,
          explanation: outcome.verdict.explanation,
          note: null,
        });
      } else {
        rows.push({
          id: `${PUBLIC_DATASET_PREFIX}${release.projectKey}:${release.versionId}`,
          project: publicDatasetProjectLabel(release.storeProjectKey),
          release: release.versionName,
          releaseDate: release.releaseDate,
          scope: 'product',
          components: [],
          verdict: null,
          effect: null,
          lo: null,
          hi: null,
          grade: null,
          gradeReason: null,
          explanation: null,
          note: outcome.skipped,
        });
      }
    } catch (err) {
      errors += 1;
      rows.push({
        id: `${PUBLIC_DATASET_PREFIX}${release.projectKey}:${release.versionId}`,
        project: publicDatasetProjectLabel(release.storeProjectKey),
        release: release.versionName,
        releaseDate: release.releaseDate,
        scope: 'product',
        components: [],
        verdict: null,
        effect: null,
        lo: null,
        hi: null,
        grade: null,
        gradeReason: null,
        explanation: null,
        note: `Engine error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  const accuracy = calibrator.check('2016-01-01', 0.25);
  const pooled = pooledEffect(rows.filter((r) => r.effect !== null).map((r) => ({ day: r.releaseDate, effect: r.effect! })));
  const pct1 = (v: number) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
  const countFor = (key: string) => rows.filter((r) => r.project.includes(`(${key})`)).length;
  const breakdown = plan.projects.map((p) => ({
    label: `${p.projectKey} (${p.projectName})`,
    value: `${countFor(p.projectKey)} release(s), ${p.componentCount} component series in the dump`,
  }));
  const notes = [
    plan.note,
    ...plan.primaryChecks.map((c) => `Check: ${c}`),
    `Window: ${PUBLIC_DATASET_WINDOW_LABEL}. One stated guardrail: a release should not raise bug reports by more than 25%. Release-date precision, so every grade is lowered with a reason.`,
    `Accuracy check on ${accuracy.weeks} earlier weeks with no release (2016 to 2021), where the right answer is "no change": the 90% range was right ${(accuracy.coverage * 100).toFixed(1)}% of the time, with ${(accuracy.falseAlarms * 100).toFixed(1)}% false alarms.`,
    ...(pooled ? [`On average, bug reports in the four weeks after these ${pooled.releases} releases were ${pct1(pooled.effect)} against the forecast (90% range ${pct1(pooled.lo)} to ${pct1(pooled.hi)}).`] : []),
    'Scope is the whole product — every new bug report of JRASERVER or CONFSERVER — not a hand-picked component or subset.',
    `Dataset cutoff: ${file.cutoffDay ?? 'unknown'}; exported ${file.generatedAt ?? 'unknown'}.`,
  ];
  return {
    rows,
    releasesFound: plan.releases.length,
    errors,
    sourceLabel: "The Public Jira Dataset (Atlassian's own public Jira, Server/DC projects)",
    sourceUrl: PUBLIC_DATASET_ATTRIBUTION.url,
    notes,
    breakdown,
    projectKeys: plan.projects.map((p) => p.projectKey),
  };
}

async function apacheRows(
  args: Args,
  now: Date,
): Promise<{ rows: LedgerRow[]; releasesFound: number; errors: number; sourceLabel: string; sourceUrl: string; notes: string[]; breakdown: { label: string; value: string }[]; projectKeys: string[] }> {
  const projectKey = (args.apacheProject ?? 'SPARK').toUpperCase();
  const ctx = storeCtx(now);
  const client = new ApacheJiraClient();
  const measured = await measureApacheHistory(ctx, projectKey, client, { maxVersions: Math.min(args.max, 6) });
  const rows: LedgerRow[] = measured.rows.map((row) => {
    if (row.verdict) {
      return {
        id: row.verdict.betId,
        project: `Apache ${projectKey}`,
        release: row.release.versionName,
        releaseDate: row.release.releaseDate,
        scope: row.release.scope ?? 'components',
        components: row.release.components,
        verdict: row.verdict.verdict,
        effect: row.verdict.result.effect,
        lo: row.verdict.result.lo,
        hi: row.verdict.result.hi,
        grade: row.verdict.grade,
        gradeReason: row.verdict.gradeReason,
        explanation: row.verdict.explanation,
        note: null,
      };
    }
    return {
      id: `apache:${projectKey}:${row.release.versionId}`,
      project: `Apache ${projectKey}`,
      release: row.release.versionName,
      releaseDate: row.release.releaseDate,
      scope: row.release.scope ?? 'components',
      components: row.release.components,
      verdict: null,
      effect: null,
      lo: null,
      hi: null,
      grade: null,
      gradeReason: null,
      explanation: null,
      note: row.error ? `Engine error: ${row.error}` : row.skipped,
    };
  });
  return {
    rows,
    releasesFound: measured.rows.length,
    errors: measured.rows.filter((r) => r.error).length,
    sourceLabel: `Apache public Jira REST API (issues.apache.org), project ${projectKey}`,
    sourceUrl: `https://issues.apache.org/jira/projects/${projectKey}`,
    notes: [
      measured.planNote,
      `Bugs fetched: ${measured.bugsFetched}${measured.truncated ? ' (truncated at the page cap)' : ''}; series ${measured.fromDay} to ${measured.toDay}.`,
      'Legacy/secondary source: the primary public-history source is The Public Jira Dataset (JRASERVER/CONFSERVER).',
    ],
    breakdown: [{ label: `Apache ${projectKey}`, value: `${measured.rows.length} release(s)` }],
    projectKeys: [projectKey],
  };
}

/** The window is the guardrail window; kept in one place so the Ledger copy cannot drift. */
const PUBLIC_DATASET_WINDOW_LABEL = `${PUBLIC_DATASET_WINDOW_DAYS} calendar days after the real release date`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const now = args.today ? new Date(`${args.today}T12:00:00.000Z`) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error(`--today is not a valid date: ${args.today}`);

  let result: Awaited<ReturnType<typeof datasetRows>>;
  let sourceKind: 'dataset' | 'apache';
  if (args.apacheProject) {
    result = await apacheRows(args, now);
    sourceKind = 'apache';
  } else if (bundledPublicDatasetReady()) {
    result = await datasetRows(args, now);
    sourceKind = 'dataset';
  } else {
    console.warn('The Public Jira Dataset summary is not generated in this build; falling back to the legacy live Apache source.');
    result = await apacheRows(args, now);
    sourceKind = 'apache';
  }

  const summary = summarize(result.rows, result.releasesFound, result.errors);
  const model: LedgerModel = {
    title: 'Afterward public backtest — every release, every verdict',
    generatedAt: now.toISOString(),
    sourceLabel: result.sourceLabel,
    sourceUrl: result.sourceUrl,
    attribution:
      sourceKind === 'dataset'
        ? `${PUBLIC_DATASET_ATTRIBUTION.title} — ${PUBLIC_DATASET_ATTRIBUTION.authors}. ${PUBLIC_DATASET_ATTRIBUTION.paper} ${PUBLIC_DATASET_ATTRIBUTION.paperUrl}. Data: ${PUBLIC_DATASET_ATTRIBUTION.url} (DOI ${PUBLIC_DATASET_ATTRIBUTION.doi}), ${PUBLIC_DATASET_ATTRIBUTION.license}. ${PUBLIC_DATASET_ATTRIBUTION.note}`
        : 'Real public Apache Jira data from issues.apache.org, read-only. Apache and its projects are trademarks of the Apache Software Foundation; no endorsement is implied. No stock price or revenue is shown.',
    summary,
    rows: result.rows,
    notes: result.notes,
    breakdown: result.breakdown,
  };

  if (summary.measured === 0) {
    console.error('No release could be measured with the real data available, so no Ledger was written.');
    console.error('Skipped rows:');
    for (const row of result.rows.slice(0, 20)) console.error(`- ${row.project} ${row.release}: ${row.note ?? 'no reason recorded'}`);
    process.exitCode = 1;
    return;
  }

  const outDir = path.resolve(args.out);
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'ledger.md'), renderLedgerMarkdown(model), 'utf8');
  await writeFile(path.join(outDir, 'ledger.html'), renderLedgerHtml(model), 'utf8');
  await writeFile(
    path.join(outDir, 'ledger.json'),
    JSON.stringify(
      {
        model,
        source: {
          kind: sourceKind,
          projects: result.projectKeys,
          windowDays: PUBLIC_DATASET_WINDOW_DAYS,
          margin: 0.25,
          scope: 'product',
        },
        attribution: model.attribution,
      },
      null,
      2,
    ),
    'utf8',
  );

  console.log(`Source: ${result.sourceLabel}`);
  console.log(`${headlineSummary(summary)} · ${summary.skipped} skipped · ${summary.errors} error(s)`);
  console.log(`Wrote ${path.join(outDir, 'ledger.md')}, ledger.html and ledger.json.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
