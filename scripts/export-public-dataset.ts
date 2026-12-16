/**
 * Build the compact, real Public Jira Dataset summary used by Afterward's import + backtest.
 *
 * Source: The Public Jira Dataset (Montgomery, Lüders & Maalej, MSR 2022; Zenodo record 15719919,
 * CC BY 4.0) — the MongoDB dump (`JiraReposAnon` database). We read Atlassian's own public Jira
 * collection (`Jira`) only, plus Minecraft (`Mojang`) as the specified fallback, and produce:
 *   - per-component daily counts of new Bug issues,
 *   - released fix versions with their fixed components and (dump or public REST) release dates,
 *   - verification facts about the dump (what exists, numbered releases, missing release dates).
 *
 * This script never fabricates data. If MongoDB is not loaded or REST is unreachable for missing
 * release dates, it says so explicitly in the output verification block.
 *
 * Usage:
 *   npx tsx scripts/export-public-dataset.ts [--mongo mongodb://127.0.0.1:27017] [--db JiraReposAnon]
 *       [--out src/backend/data/public-jira-history.json] [--from 2012-01-01] [--to 2022-12-31] [--no-rest]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { MongoClient } from 'mongodb';
import {
  PUBLIC_DATASET_ATTRIBUTION,
  PUBLIC_DATASET_CANDIDATES,
  isNumberedRelease,
  type PublicDatasetComponent,
  type PublicDatasetFile,
  type PublicDatasetProject,
  type PublicDatasetVersion,
} from '../src/backend/public-dataset';

interface Args {
  mongo: string;
  db: string;
  out: string;
  from: string;
  to: string;
  useRest: boolean;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string, fallback: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
  };
  return {
    mongo: get('--mongo', process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017'),
    db: get('--db', 'JiraReposAnon'),
    out: get('--out', 'src/backend/data/public-jira-history.json'),
    from: get('--from', '2012-01-01'),
    to: get('--to', '2022-12-31'),
    useRest: !argv.includes('--no-rest'),
  };
}

interface RawVersion {
  id: string;
  name: string;
  released?: boolean;
  releaseDate?: string;
}

interface VersionAgg {
  id: string;
  name: string;
  released?: boolean;
  releaseDate?: string;
  /** Components of Bug issues fixed in this version. */
  bugComponents: Set<string>;
  bugCount: number;
  anyIssueCount: number;
}

interface ProjectAgg {
  key: string;
  name: string;
  issues: number;
  bugs: number;
  firstDay: string | null;
  lastDay: string | null;
  componentDays: Map<string, Map<string, number>>;
  /** Product-level daily Bug counts: every new Bug issue in the project, no component filter. */
  bugDays: Map<string, number>;
  versions: Map<string, VersionAgg>;
  /** Version names seen on any issue (for the release-model check). */
  allVersionNames: Set<string>;
}

interface RepoAgg {
  repo: string;
  jiraUrl: string;
  targetKeys: readonly string[];
  issues: number;
  bugIssues: number;
  issueTypes: Record<string, number>;
  projects: Map<string, ProjectAgg>;
}

function versionKey(v: { id?: unknown; name?: unknown }): string {
  if (typeof v.id === 'string' && v.id) return `id:${v.id}`;
  return `name:${String(v.name ?? '')}`;
}

function ensureProject(repo: RepoAgg, key: string, name: string): ProjectAgg {
  let p = repo.projects.get(key);
  if (!p) {
    p = {
      key,
      name: name || key,
      issues: 0,
      bugs: 0,
      firstDay: null,
      lastDay: null,
      componentDays: new Map(),
      bugDays: new Map(),
      versions: new Map(),
      allVersionNames: new Set(),
    };
    repo.projects.set(key, p);
  } else if (name && p.name === key) {
    p.name = name;
  }
  return p;
}

async function scanCollection(
  client: MongoClient,
  dbName: string,
  repo: RepoAgg,
  fromDay: string,
  toDay: string,
): Promise<void> {
  const collection = client.db(dbName).collection(repo.repo);
  const cursor = collection.find(
    {},
    {
      projection: {
        key: 1,
        'fields.project.key': 1,
        'fields.project.name': 1,
        'fields.issuetype.name': 1,
        'fields.created': 1,
        'fields.components.name': 1,
        'fields.fixVersions.id': 1,
        'fields.fixVersions.name': 1,
        'fields.fixVersions.released': 1,
        'fields.fixVersions.releaseDate': 1,
      },
    },
  ).batchSize(1000);

  let seen = 0;
  for await (const raw of cursor) {
    const doc = raw as Record<string, unknown>;
    const fields = (doc.fields ?? {}) as Record<string, unknown>;
    const project = (fields.project ?? {}) as Record<string, unknown>;
    const projectKey = String(project.key ?? '').trim().toUpperCase();
    if (!projectKey) continue;
    const issueType = String(((fields.issuetype ?? {}) as Record<string, unknown>).name ?? 'Unknown');
    const created = typeof fields.created === 'string' ? fields.created : '';
    const day = /^\d{4}-\d{2}-\d{2}/.test(created) ? created.slice(0, 10) : '';
    const components = Array.isArray(fields.components)
      ? (fields.components as Record<string, unknown>[]).map((c) => String(c?.name ?? '').trim()).filter(Boolean)
      : [];
    const fixVersions = Array.isArray(fields.fixVersions)
      ? (fields.fixVersions as Record<string, unknown>[]).filter((v) => v && typeof v === 'object')
      : [];

    repo.issues += 1;
    repo.issueTypes[issueType] = (repo.issueTypes[issueType] ?? 0) + 1;
    const p = ensureProject(repo, projectKey, String(project.name ?? ''));
    p.issues += 1;
    if (day) {
      if (!p.firstDay || day < p.firstDay) p.firstDay = day;
      if (!p.lastDay || day > p.lastDay) p.lastDay = day;
    }

    const isTarget = repo.targetKeys.includes(projectKey);
    for (const fv of fixVersions) {
      const name = String(fv.name ?? '').trim();
      if (!name) continue;
      p.allVersionNames.add(name);
      if (!isTarget) continue;
      const key = versionKey(fv);
      let v = p.versions.get(key);
      if (!v) {
        v = { id: String(fv.id ?? name), name, bugComponents: new Set(), bugCount: 0, anyIssueCount: 0 };
        p.versions.set(key, v);
      }
      if (typeof fv.released === 'boolean') v.released = fv.released;
      if (typeof fv.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(fv.releaseDate)) v.releaseDate = fv.releaseDate.slice(0, 10);
      v.anyIssueCount += 1;
    }

    if (issueType !== 'Bug') continue;
    repo.bugIssues += 1;
    p.bugs += 1;
    if (!day || day < fromDay || day > toDay) continue;

    if (isTarget) {
      p.bugDays.set(day, (p.bugDays.get(day) ?? 0) + 1);
      for (const comp of new Set(components)) {
        let days = p.componentDays.get(comp);
        if (!days) {
          days = new Map();
          p.componentDays.set(comp, days);
        }
        days.set(day, (days.get(day) ?? 0) + 1);
      }
      for (const fv of fixVersions) {
        const name = String(fv.name ?? '').trim();
        if (!name) continue;
        const key = versionKey(fv);
        const v = p.versions.get(key) ?? { id: String(fv.id ?? name), name, bugComponents: new Set(), bugCount: 0, anyIssueCount: 0 };
        p.versions.set(key, v);
        v.bugCount += 1;
        for (const comp of components) v.bugComponents.add(comp);
      }
    }
    seen += 1;
  }
  console.log(`  ${repo.repo}: scanned ${repo.issues.toLocaleString()} issues (${repo.bugIssues.toLocaleString()} bugs, ${seen.toLocaleString()} in range)`);
}

interface RestVersion {
  id?: string;
  name?: string;
  released?: boolean;
  releaseDate?: string;
}

async function fetchRestVersions(baseUrl: string, projectKey: string): Promise<Map<string, RestVersion>> {
  const url = `${baseUrl.replace(/\/$/, '')}/rest/api/2/project/${encodeURIComponent(projectKey)}/versions`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Afterward-Forge-App/1.0 (public dataset release-date check; read-only)' },
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()) as unknown;
      if (!Array.isArray(raw)) throw new Error('response was not an array');
      const map = new Map<string, RestVersion>();
      for (const item of raw as Record<string, unknown>[]) {
        if (!item || typeof item !== 'object') continue;
        const id = String(item.id ?? '');
        const name = String(item.name ?? '');
        const rv: RestVersion = {
          id,
          name,
          released: typeof item.released === 'boolean' ? item.released : undefined,
          releaseDate: typeof item.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(item.releaseDate) ? item.releaseDate.slice(0, 10) : undefined,
        };
        if (id) map.set(`id:${id}`, rv);
        if (name) map.set(`name:${name}`, rv);
      }
      return map;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`REST ${url} failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = new MongoClient(args.mongo, { serverSelectionTimeoutMS: 15_000 });
  await client.connect();
  console.log(`Connected to MongoDB at ${args.mongo} (db ${args.db}).`);
  const db = client.db(args.db);
  const existing = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  console.log(`Collections: ${existing.join(', ') || '(none)'}`);

  const repos: RepoAgg[] = [
    { repo: PUBLIC_DATASET_CANDIDATES.primary.repo, jiraUrl: `https://${PUBLIC_DATASET_CANDIDATES.primary.host}`, targetKeys: PUBLIC_DATASET_CANDIDATES.primary.keys, issues: 0, bugIssues: 0, issueTypes: {}, projects: new Map() },
    { repo: PUBLIC_DATASET_CANDIDATES.fallback.repo, jiraUrl: `https://${PUBLIC_DATASET_CANDIDATES.fallback.host}`, targetKeys: PUBLIC_DATASET_CANDIDATES.fallback.keys, issues: 0, bugIssues: 0, issueTypes: {}, projects: new Map() },
  ];
  for (const repo of repos) {
    if (!existing.includes(repo.repo)) {
      console.log(`  ${repo.repo}: collection not found — skipping.`);
      continue;
    }
    await scanCollection(client, args.db, repo, args.from, args.to);
  }
  await client.close();

  const restChecks: Record<string, unknown>[] = [];
  const projectsOut: PublicDatasetProject[] = [];
  const verificationRepos: Record<string, unknown>[] = [];

  for (const repo of repos) {
    const targetProjects = repo.targetKeys.map((k) => repo.projects.get(k)).filter((p): p is ProjectAgg => Boolean(p));
    // Verification facts across every project in this repository.
    const all = [...repo.projects.values()];
    const numberedProjects = all.filter((p) => [...p.allVersionNames].some(isNumberedRelease)).length;
    const versionedProjects = all.filter((p) => p.allVersionNames.size > 0).length;
    const top = [...all]
      .sort((a, b) => b.bugs - a.bugs)
      .slice(0, 25)
      .map((p) => ({
        projectKey: p.key,
        projectName: p.name,
        issues: p.issues,
        bugs: p.bugs,
        fixVersionNames: p.allVersionNames.size,
        numberedFixVersions: [...p.allVersionNames].filter(isNumberedRelease).length,
        firstDay: p.firstDay,
        lastDay: p.lastDay,
        target: repo.targetKeys.includes(p.key),
      }));
    verificationRepos.push({
      repo: repo.repo,
      jiraUrl: repo.jiraUrl,
      present: repo.issues > 0 || all.length > 0,
      issues: repo.issues,
      bugIssues: repo.bugIssues,
      projectCount: all.length,
      projectsWithAnyFixVersion: versionedProjects,
      projectsWithNumberedFixVersions: numberedProjects,
      bugIssueTypes: Object.entries(repo.issueTypes).sort((a, b) => b[1] - a[1]).slice(0, 5),
      targetProjects: targetProjects.map((p) => ({
        projectKey: p.key,
        projectName: p.name,
        issues: p.issues,
        bugs: p.bugs,
        components: p.componentDays.size,
        firstDay: p.firstDay,
        lastDay: p.lastDay,
      })),
      topProjectsByBugs: top,
    });

    for (const p of targetProjects) {
      let restMap: Map<string, RestVersion> | null = null;
      let restError: string | null = null;
      const needsRest = [...p.versions.values()].some((v) => !v.releaseDate);
      if (args.useRest && needsRest) {
        try {
          restMap = await fetchRestVersions(repo.jiraUrl, p.key);
          restChecks.push({ repo: repo.repo, projectKey: p.key, ok: true, versionsReturned: new Set([...restMap.keys()].map((k) => k.split(':')[0] + ':' + (restMap!.get(k)?.id ?? ''))).size });
          console.log(`  REST ${p.key}: ${restMap.size} version keys returned.`);
        } catch (err) {
          restError = err instanceof Error ? err.message : String(err);
          restChecks.push({ repo: repo.repo, projectKey: p.key, ok: false, error: restError });
          console.log(`  REST ${p.key}: FAILED — ${restError}`);
        }
      }

      const versions: PublicDatasetVersion[] = [];
      for (const v of [...p.versions.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        let releaseDate = v.releaseDate ?? null;
        let source: PublicDatasetVersion['releaseDateSource'] = releaseDate ? 'dump' : 'none';
        let released = v.released;
        if (restMap) {
          const rv = restMap.get(`id:${v.id}`) ?? restMap.get(`name:${v.name}`);
          if (rv) {
            if (!releaseDate && rv.releaseDate) {
              releaseDate = rv.releaseDate;
              source = 'rest';
            }
            if (released === undefined && typeof rv.released === 'boolean') released = rv.released;
          }
        }
        versions.push({
          id: v.id,
          name: v.name,
          released: released ?? Boolean(releaseDate),
          releaseDate,
          releaseDateSource: source,
          components: [...v.bugComponents].sort(),
          bugCount: v.bugCount,
        });
      }
      const components: PublicDatasetComponent[] = [...p.componentDays.entries()]
        .map(([name, days]) => ({
          name,
          days: [...days.entries()].filter(([, n]) => n > 0).sort((a, b) => a[0].localeCompare(b[0])) as [string, number][],
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const bugDays = [...p.bugDays.entries()].filter(([, n]) => n > 0).sort((a, b) => a[0].localeCompare(b[0])) as [string, number][];

      const numberedReleased = versions.filter((v) => v.released && isNumberedRelease(v.name));
      const releaseModel: PublicDatasetProject['releaseModel'] =
        numberedReleased.length >= 2 ? 'numbered' : numberedReleased.length === 0 ? 'continuous-or-unversioned' : 'unknown';

      projectsOut.push({
        repo: repo.repo,
        jiraUrl: repo.jiraUrl,
        projectKey: p.key,
        projectName: p.name,
        releaseModel,
        versions,
        components,
        bugDays,
      });
      console.log(
        `  ${p.key}: ${p.issues.toLocaleString()} issues, ${p.bugs.toLocaleString()} bugs, ${components.length} components, ${bugDays.length} product bug-days, ${versions.length} versions (${numberedReleased.length} numbered released, ${versions.filter((v) => v.releaseDate).length} dated, ${versions.filter((v) => v.releaseDateSource === 'rest').length} dates from REST, ${versions.filter((v) => !v.releaseDate).length} undated)`,
      );
    }
  }

  const cutoffDay =
    [
      ...projectsOut.flatMap((p) => p.components.flatMap((c) => c.days.map(([d]) => d))),
      ...projectsOut.flatMap((p) => p.bugDays.map(([d]) => d)),
    ]
      .sort()
      .pop() ?? null;

  const dataset: PublicDatasetFile = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    cutoffDay,
    attribution: PUBLIC_DATASET_ATTRIBUTION,
    verification: {
      status: 'generated',
      generator: 'scripts/export-public-dataset.ts',
      source: 'The Public Jira Dataset v7 (Zenodo record 15719919), MongoDB dump JiraReposAnon',
      license: 'CC BY 4.0',
      range: { fromDay: args.from, toDay: args.to },
      rest: { attempted: args.useRest, checks: restChecks },
      repos: verificationRepos,
      note:
        'Target projects are restricted to Atlassian\'s own public Jira Server/Data Center projects with numbered fix versions (JRASERVER, CONFSERVER); Minecraft MC is the fallback. Release dates are taken from the dump when present, otherwise from each tracker\'s public REST API. Check targetProjects/topProjectsByBugs for the actual evidence.',
    },
    projects: projectsOut,
  };
  const outPath = resolve(args.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(dataset), 'utf8');
  console.log(`\nWrote ${outPath} (${Buffer.byteLength(JSON.stringify(dataset)).toLocaleString()} bytes).`);
  for (const p of projectsOut) console.log(`  included ${p.repo}/${p.projectKey}: model=${p.releaseModel}, components=${p.components.length}, versions=${p.versions.length}`);
}

main().catch((err) => {
  console.error(`export-public-dataset failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  process.exit(1);
});
