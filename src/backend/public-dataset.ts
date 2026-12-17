import { randomUUID } from 'node:crypto';
import { addDays, createCalibrator, DEFAULT_HISTORY_MARGIN, type Calibrator, type SeriesPoint } from '../../engine';
import bundledDataset from './data/public-jira-history.json';
import {
  isBackfillDetail,
  measureHistoryRelease,
  type BackfillJobDetail,
  type HistoryProvider,
  type HistoryRelease,
} from './backfill';
import { fillDays } from './metrics/fetch';
import type { Ctx } from './ports';
import type { JobRecord } from './storage/types';

/**
 * The Public Jira Dataset (Montgomery, Lüders & Maalej, MSR 2022; Zenodo v7, CC BY 4.0)
 * is the primary source of real public production history.
 *
 * We use Atlassian's own public Jira (jira.atlassian.com) only — its Server/Data Center
 * projects that ship numbered releases with fix versions (e.g. JRASERVER, CONFSERVER).
 * Minecraft `MC` from the same dataset is the fallback, used only when those checks fail.
 * No stock price or revenue is ever shown next to a release, and no company is implied
 * to endorse Afterward.
 */
export const PUBLIC_DATASET_ATTRIBUTION = {
  title: 'The Public Jira Dataset',
  authors: 'Lloyd Montgomery, Clara Lüders, Walid Maalej',
  paper: 'An Alternative Issue Tracking Dataset of Public Jira Repositories (MSR 2022)',
  paperUrl: 'https://arxiv.org/abs/2201.08368',
  url: 'https://zenodo.org/records/15719919',
  doi: '10.5281/zenodo.15719919',
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  note: 'Real public Jira history, read-only. No company endorses Afterward. No stock price or revenue is shown next to a release.',
} as const;

export const PUBLIC_DATASET_PREFIX = 'pjd:';
export const PUBLIC_DATASET_ACTOR = 'afterward:public-dataset-import';
/**
 * history releases are judged on a 28-day window against one stated guardrail:
 * "A release should not raise bug reports by more than 25%." Never Hit/Partial/Miss, because
 * the intent behind a release is unknown.
 */
export const PUBLIC_DATASET_WINDOW_DAYS = 28;
/** Minimum expected bug reports in the window for a verdict. */
export const PUBLIC_DATASET_MIN_EXPECTED_EVENTS = 30;
/** First day covered by the exported dump (scripts/export-public-dataset.ts --from). */
export const PUBLIC_DATASET_SERIES_START = '2012-01-01';
export const PUBLIC_DATASET_DELTA = DEFAULT_HISTORY_MARGIN;
export const PUBLIC_DATASET_MAX_COMPONENTS = 3;
export const PUBLIC_DATASET_MAX_RELEASES_PER_PROJECT = 200;

export interface PublicDatasetCandidate {
  repo: string;
  host: string;
  keys: readonly string[];
  /**
   * the real feature releases that hold 30–100 bugs per 28-day window:
   * Jira Server 7.3.0–8.21.0, and Confluence Server 5.10.0 plus 6.1.0–7.15.0.
   * The planner still requires that each release has a date and enough product-level volume.
   */
  releaseRanges: Readonly<Record<string, readonly { from: string; to: string }[]>>;
}

/** Candidate projects in priority order. Primary: Atlassian's own public Jira, Server/DC projects. */
export const PUBLIC_DATASET_CANDIDATES: { primary: PublicDatasetCandidate; fallback: PublicDatasetCandidate } = {
  primary: {
    repo: 'Jira',
    host: 'jira.atlassian.com',
    keys: ['JRASERVER', 'CONFSERVER'],
    releaseRanges: {
      JRASERVER: [{ from: '7.3.0', to: '8.21.0' }],
      CONFSERVER: [
        { from: '5.10.0', to: '5.10.0' },
        { from: '6.1.0', to: '7.15.0' },
      ],
    },
  },
  fallback: { repo: 'Mojang', host: 'bugs.mojang.com', keys: ['MC'], releaseRanges: {} },
};

export type PublicDatasetTier = 'primary' | 'fallback';

export interface PublicDatasetVersion {
  id: string;
  name: string;
  released: boolean;
  /** YYYY-MM-DD, or null when neither the dump nor the tracker's public REST API had it. */
  releaseDate: string | null;
  releaseDateSource: 'dump' | 'rest' | 'none';
  /** Components of the bug issues fixed in this version. */
  components: string[];
  /** Number of bug issues with this fixVersion. */
  bugCount: number;
}

export interface PublicDatasetComponent {
  name: string;
  /** Sparse daily counts of new Bug issues: [YYYY-MM-DD, count]. */
  days: [string, number][];
}

export interface PublicDatasetProject {
  repo: string;
  jiraUrl: string;
  projectKey: string;
  projectName: string;
  /** How the release model was verified in the dump. */
  releaseModel: 'numbered' | 'continuous-or-unversioned' | 'unknown';
  versions: PublicDatasetVersion[];
  components: PublicDatasetComponent[];
  /**
   * Sparse daily counts of *all* new Bug issues in the project (product level), independent of
   * components: [YYYY-MM-DD, count]. Measured at product level because a single
   * component only sees 2–3 bugs per 28 days, which cannot support a verdict.
   */
  bugDays: [string, number][];
}

export interface PublicDatasetFile {
  schemaVersion: 1;
  generatedAt: string | null;
  cutoffDay: string | null;
  attribution: typeof PUBLIC_DATASET_ATTRIBUTION;
  verification: Record<string, unknown>;
  projects: PublicDatasetProject[];
}

export class PublicDatasetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicDatasetError';
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Validate + normalize the normalized dataset JSON (produced by scripts/export-public-dataset.ts). */
export function parsePublicDataset(input: unknown): PublicDatasetFile {
  if (!isRecord(input)) throw new PublicDatasetError('Public Jira Dataset file is not a JSON object.');
  if (input.schemaVersion !== 1) throw new PublicDatasetError(`Unsupported Public Jira Dataset schema version: ${String(input.schemaVersion)}. Expected 1.`);
  if (!Array.isArray(input.projects)) throw new PublicDatasetError('Public Jira Dataset file is missing a projects array.');
  const projects: PublicDatasetProject[] = [];
  for (const raw of input.projects) {
    if (!isRecord(raw)) continue;
    const projectKey = String(raw.projectKey ?? '').trim().toUpperCase();
    const repo = String(raw.repo ?? '').trim();
    if (!/^[A-Z][A-Z0-9_]{0,20}$/.test(projectKey) || !repo) continue;
    const versions: PublicDatasetVersion[] = [];
    for (const rv of Array.isArray(raw.versions) ? raw.versions : []) {
      if (!isRecord(rv)) continue;
      const id = String(rv.id ?? '').trim();
      const name = String(rv.name ?? '').trim();
      if (!id || !name) continue;
      const releaseDate = typeof rv.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rv.releaseDate) ? rv.releaseDate.slice(0, 10) : null;
      const source = rv.releaseDateSource === 'dump' || rv.releaseDateSource === 'rest' ? rv.releaseDateSource : 'none';
      versions.push({
        id,
        name,
        released: Boolean(rv.released),
        releaseDate,
        releaseDateSource: releaseDate ? source : 'none',
        components: Array.isArray(rv.components) ? [...new Set(rv.components.map((c) => String(c ?? '').trim()).filter(Boolean))] : [],
        bugCount: typeof rv.bugCount === 'number' && Number.isFinite(rv.bugCount) ? rv.bugCount : 0,
      });
    }
    const components: PublicDatasetComponent[] = [];
    for (const rc of Array.isArray(raw.components) ? raw.components : []) {
      if (!isRecord(rc)) continue;
      const name = String(rc.name ?? '').trim();
      if (!name) continue;
      const days: [string, number][] = [];
      for (const pair of Array.isArray(rc.days) ? rc.days : []) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const d = String(pair[0]);
        const n = Number(pair[1]);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(n) && n > 0) days.push([d, n]);
      }
      days.sort((a, b) => a[0].localeCompare(b[0]));
      components.push({ name, days });
    }
    const bugDays: [string, number][] = [];
    for (const pair of Array.isArray(raw.bugDays) ? raw.bugDays : []) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const d = String(pair[0]);
      const n = Number(pair[1]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(n) && n > 0) bugDays.push([d, n]);
    }
    bugDays.sort((a, b) => a[0].localeCompare(b[0]));
    projects.push({
      repo,
      jiraUrl: String(raw.jiraUrl ?? ''),
      projectKey,
      projectName: String(raw.projectName ?? projectKey),
      releaseModel: raw.releaseModel === 'numbered' || raw.releaseModel === 'continuous-or-unversioned' ? raw.releaseModel : 'unknown',
      versions,
      components,
      bugDays,
    });
  }
  return {
    schemaVersion: 1,
    generatedAt: typeof input.generatedAt === 'string' ? input.generatedAt : null,
    cutoffDay: typeof input.cutoffDay === 'string' ? input.cutoffDay.slice(0, 10) : null,
    attribution: PUBLIC_DATASET_ATTRIBUTION,
    verification: isRecord(input.verification) ? input.verification : {},
    projects,
  };
}

/** The compact dataset that ships with the app (real data, generated from the Zenodo dump). */
export function loadBundledPublicDataset(): PublicDatasetFile {
  return parsePublicDataset(bundledDataset as unknown);
}

/** True when the bundled file has real generated data (not the empty scaffold). */
export function bundledPublicDatasetReady(file: PublicDatasetFile = loadBundledPublicDataset()): boolean {
  return file.projects.length > 0 && file.projects.some((p) => p.versions.length > 0 && p.bugDays.length > 0);
}

/** Numbered releases ("8.20.0", "1.16.5", "3.0") — Cloud projects ship continuously and lack these. */
export function isNumberedRelease(versionName: string): boolean {
  return /\d+(?:\.\d+)+/.test(versionName) && !/snapshot|beta|alpha|rc|preview|nightly/i.test(versionName);
}

/** `1000.x.0` names are Atlassian's internal build numbers, not releases. */
export function isInternalBuildRelease(versionName: string): boolean {
  return /^1000(?:\.|$)/.test(versionName.trim());
}

/** Feature releases are `x.y.0`; patch releases (`x.y.z`, z > 0) are not in the measured ranges. */
export function isFeatureRelease(versionName: string): boolean {
  return /^\d+\.\d+\.0$/.test(versionName.trim()) && !isInternalBuildRelease(versionName);
}

/** Parse "8.21.0" into [8, 21, 0]; null when the name is not purely numeric. */
export function parseVersionNumbers(versionName: string): number[] | null {
  const parts = versionName.trim().split('.');
  if (parts.length < 2 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    nums.push(Number(part));
  }
  return nums;
}

export function compareVersionNumbers(a: readonly number[], b: readonly number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/** True when a version name falls inside one of the configured real release ranges. */
export function isInReleaseRanges(versionName: string, ranges: readonly { from: string; to: string }[] | undefined): boolean {
  if (!ranges || ranges.length === 0) return false;
  const v = parseVersionNumbers(versionName);
  if (!v) return false;
  for (const range of ranges) {
    const from = parseVersionNumbers(range.from);
    const to = parseVersionNumbers(range.to);
    if (!from || !to) continue;
    if (compareVersionNumbers(v, from) >= 0 && compareVersionNumbers(v, to) <= 0) return true;
  }
  return false;
}

function projectMatches(project: PublicDatasetProject, cand: { repo: string; host: string; keys: readonly string[] }): boolean {
  const keyOk = (cand.keys as readonly string[]).includes(project.projectKey);
  const repoOk = project.repo.toLowerCase() === cand.repo.toLowerCase();
  const hostOk = project.jiraUrl ? project.jiraUrl.toLowerCase().includes(cand.host) : false;
  return keyOk && (repoOk || hostOk);
}

export interface EligibleRelease extends HistoryRelease {
  projectKey: string;
  projectName: string;
  repo: string;
  tier: PublicDatasetTier;
  /** Expected product-level bug reports in the window from the 28-day baseline. */
  expectedEvents: number;
}

export interface PublicImportPlan {
  tier: PublicDatasetTier;
  projects: { projectKey: string; projectName: string; repo: string; componentCount: number; releaseCount: number }[];
  releases: EligibleRelease[];
  note: string;
  /** Why the primary candidates were rejected, when the fallback is used. */
  primaryChecks: string[];
}

/** Product-level baseline: mean new bug reports per day in the `windowDays` before the release. */
export function productBaselineMean(project: PublicDatasetProject, releaseDate: string, windowDays = PUBLIC_DATASET_WINDOW_DAYS): number {
  const from = addDays(releaseDate, -windowDays);
  const to = addDays(releaseDate, -1);
  let total = 0;
  for (const [day, count] of project.bugDays) if (day >= from && day <= to) total += count;
  return total / windowDays;
}

function seasonalNoteFor(releaseDate: string, windowDays: number): string | null {
  let day = releaseDate;
  for (let i = 0; i < windowDays; i++) {
    const mmdd = day.slice(5);
    // Known seasonal effect: bug reporting drops during the December holidays, which would make
    // any release in that window look better than it is.
    if (mmdd >= '12-20' || mmdd <= '01-03') return 'the window overlaps the December holidays, when bug reporting is known to drop';
    day = addDays(day, 1);
  }
  return null;
}

/**
 * plan product-level guardrail measurements for the real feature releases.
 *
 * Eligibility: a released, dated feature release inside the configured range (`1000.x.0` internal
 * build numbers excluded), whose 28-day window has closed both in real time and inside the dump,
 * and whose product-level baseline clears the 30-event minimum. The outcome series is *all* new
 * bug reports of the product, never a hand-picked component.
 */
export function planProjectReleases(
  project: PublicDatasetProject,
  tier: PublicDatasetTier,
  todayDay: string,
  ranges: readonly { from: string; to: string }[] | undefined,
  opts: { maxReleases?: number; minExpected?: number; windowDays?: number } = {},
): EligibleRelease[] {
  const maxReleases = opts.maxReleases ?? PUBLIC_DATASET_MAX_RELEASES_PER_PROJECT;
  const minExpected = opts.minExpected ?? PUBLIC_DATASET_MIN_EXPECTED_EVENTS;
  const windowDays = opts.windowDays ?? PUBLIC_DATASET_WINDOW_DAYS;
  const baselineDays = Math.max(28, 2 * windowDays);
  const lastDataDay = project.bugDays.length ? project.bugDays[project.bugDays.length - 1]![0] : null;
  if (!lastDataDay) return [];

  // Another *feature* release of the same product can contaminate a window. Same-day maintenance
  // patches for older supported branches are part of the normal backdrop and are not counted as a
  // separate release event.
  const allDated = project.versions
    .filter((v) => v.released && Boolean(v.releaseDate) && isFeatureRelease(v.name) && !isInternalBuildRelease(v.name))
    .filter((v, i, arr) => arr.findIndex((o) => o.name === v.name && o.releaseDate === v.releaseDate) === i)
    .map((v) => ({ id: v.id, name: v.name, day: v.releaseDate! }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.name.localeCompare(b.name));

  // One row per real release: a version can appear twice in the dump (duplicate Jira ids), and a
  // second identical row would double-count without adding information.
  const seenReleases = new Set<string>();
  const candidates = project.versions
    .filter((v) => v.released && Boolean(v.releaseDate))
    .filter((v) => (ranges && ranges.length ? isFeatureRelease(v.name) && isInReleaseRanges(v.name, ranges) : isNumberedRelease(v.name) && !isInternalBuildRelease(v.name)))
    .filter((v) => {
      const day = v.releaseDate!;
      const baselineFrom = addDays(day, -baselineDays);
      const windowTo = addDays(day, windowDays - 1);
      if (baselineFrom < PUBLIC_DATASET_SERIES_START) return false;
      if (windowTo > lastDataDay) return false;
      if (todayDay <= windowTo) return false; // real calendar days: the window must be closed
      if (seenReleases.has(`${v.name}|${day}`)) return false;
      seenReleases.add(`${v.name}|${day}`);
      return productBaselineMean(project, day, windowDays) * windowDays >= minExpected;
    })
    .sort((a, b) => b.releaseDate!.localeCompare(a.releaseDate!) || b.name.localeCompare(a.name));

  const out: EligibleRelease[] = [];
  for (const v of candidates) {
    if (out.length >= maxReleases) break;
    const releaseDate = v.releaseDate!;
    const windowTo = addDays(releaseDate, windowDays - 1);
    const overlap = allDated.find((other) => other.id !== v.id && other.day >= releaseDate && other.day <= windowTo) ?? null;
    out.push({
      storeProjectKey: `${PUBLIC_DATASET_PREFIX}${project.projectKey}`,
      jiraProjectKey: project.projectKey,
      versionId: v.id,
      versionName: v.name,
      releaseDate,
      scope: 'product',
      components: [],
      overlappingRelease: overlap ? { name: overlap.name, day: overlap.day } : null,
      seasonalNote: seasonalNoteFor(releaseDate, windowDays),
      projectKey: project.projectKey,
      projectName: project.projectName,
      repo: project.repo,
      tier,
      expectedEvents: Math.round(productBaselineMean(project, releaseDate, windowDays) * windowDays),
    });
  }
  return out;
}

/** Backwards-compatible alias used by the import job (product level). */
export function planProject(
  project: PublicDatasetProject,
  tier: PublicDatasetTier,
  todayDay: string,
  opts: { maxReleases?: number; minExpected?: number; releaseRanges?: readonly { from: string; to: string }[] } = {},
): EligibleRelease[] {
  return planProjectReleases(project, tier, todayDay, opts.releaseRanges, opts);
}

function checkProject(
  project: PublicDatasetProject,
  todayDay: string,
  ranges: readonly { from: string; to: string }[] | undefined,
): { ok: boolean; reason: string } {
  const numberedReleased = project.versions.filter((v) => v.released && isNumberedRelease(v.name) && !isInternalBuildRelease(v.name));
  if (numberedReleased.length === 0) return { ok: false, reason: `${project.projectKey}: no numbered released fix versions in the dump` };
  if (project.bugDays.length === 0) return { ok: false, reason: `${project.projectKey}: no product-level bug-inflow series in the dump` };
  const planned = planProjectReleases(project, 'primary', todayDay, ranges);
  if (planned.length === 0) {
    const inRange = numberedReleased.filter((v) => v.releaseDate && (ranges ? isInReleaseRanges(v.name, ranges) : true));
    return {
      ok: false,
      reason: `${project.projectKey}: ${inRange.length} dated release(s) in the configured range, but none had a closed ${PUBLIC_DATASET_WINDOW_DAYS}-day window with at least ${PUBLIC_DATASET_MIN_EXPECTED_EVENTS} expected product-level bug reports`,
    };
  }
  return { ok: true, reason: `${project.projectKey}: ${planned.length} eligible product-level release(s)` };
}

/**
 * Pick the releases to import: primary = Atlassian's own public Jira Server/DC projects
 * (JRASERVER, CONFSERVER); fallback = Minecraft MC, used only if the primary checks fail.
 */
export function planPublicDatasetImport(
  file: PublicDatasetFile,
  todayDay: string,
  opts: { maxReleases?: number; maxComponents?: number; minExpected?: number } = {},
): PublicImportPlan {
  const primaryProjects = file.projects.filter((p) => projectMatches(p, PUBLIC_DATASET_CANDIDATES.primary));
  const primaryChecks: string[] = [];
  let primaryReleases: EligibleRelease[] = [];
  const acceptedPrimary: PublicDatasetProject[] = [];
  for (const key of PUBLIC_DATASET_CANDIDATES.primary.keys) {
    const project = primaryProjects.find((p) => p.projectKey === key);
    if (!project) {
      primaryChecks.push(`${key}: not found in the Jira collection of the dump`);
      continue;
    }
    const check = checkProject(project, todayDay, PUBLIC_DATASET_CANDIDATES.primary.releaseRanges[key]);
    if (!check.ok) {
      primaryChecks.push(check.reason);
      continue;
    }
    const releases = planProject(project, 'primary', todayDay, {
      ...opts,
      releaseRanges: PUBLIC_DATASET_CANDIDATES.primary.releaseRanges[key],
    });
    if (releases.length === 0) {
      primaryChecks.push(`${key}: no release in the configured range had enough product-level bug volume`);
      continue;
    }
    check.reason = `${key}: ${releases.length} eligible product-level release(s)`;
    primaryChecks.push(check.reason);
    acceptedPrimary.push(project);
    primaryReleases = primaryReleases.concat(releases);
  }
  if (acceptedPrimary.length > 0 && primaryReleases.length > 0) {
    primaryReleases.sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || a.projectKey.localeCompare(b.projectKey));
    const limited = opts.maxReleases ? primaryReleases.slice(0, opts.maxReleases) : primaryReleases;
    return {
      tier: 'primary',
      projects: acceptedPrimary.map((p) => ({
        projectKey: p.projectKey,
        projectName: p.projectName,
        repo: p.repo,
        componentCount: p.components.length,
        releaseCount: limited.filter((r) => r.projectKey === p.projectKey).length,
      })),
      releases: limited,
      note: `Atlassian's own public Jira Server/Data Center projects from The Public Jira Dataset: ${limited.length} release(s) across ${acceptedPrimary.map((p) => p.projectKey).join(', ')}.`,
      primaryChecks,
    };
  }

  // Fallback: Minecraft MC from the same dataset, used only because the primary checks failed.
  const fallbackProject = file.projects.find((p) => projectMatches(p, PUBLIC_DATASET_CANDIDATES.fallback));
  if (!fallbackProject) {
    throw new PublicDatasetError(
      `No eligible Atlassian Server/Data Center project (JRASERVER, CONFSERVER) was found, and the fallback MC is not in the dataset. Checks: ${primaryChecks.join('; ') || 'bundled dataset is empty'}.`,
    );
  }
  const fallbackCheck = checkProject(fallbackProject, todayDay, PUBLIC_DATASET_CANDIDATES.fallback.releaseRanges.MC);
  if (!fallbackCheck.ok) {
    throw new PublicDatasetError(
      `No eligible Atlassian Server/Data Center project was found (${primaryChecks.join('; ') || 'none in dataset'}), and the fallback MC also failed: ${fallbackCheck.reason}.`,
    );
  }
  const fallbackReleases = planProject(fallbackProject, 'fallback', todayDay, {
    ...opts,
    releaseRanges: PUBLIC_DATASET_CANDIDATES.fallback.releaseRanges.MC,
  });
  if (fallbackReleases.length === 0) throw new PublicDatasetError(`Fallback MC has no eligible releases: ${fallbackCheck.reason}.`);
  return {
    tier: 'fallback',
    projects: [
      {
        projectKey: fallbackProject.projectKey,
        projectName: fallbackProject.projectName,
        repo: fallbackProject.repo,
        componentCount: fallbackProject.components.length,
        releaseCount: fallbackReleases.length,
      },
    ],
    releases: fallbackReleases,
    note: `Primary checks failed (${primaryChecks.join('; ') || 'JRASERVER/CONFSERVER not in dataset'}); using the specified fallback Minecraft MC from The Public Jira Dataset: ${fallbackReleases.length} release(s).`,
    primaryChecks,
  };
}

/** One calibrator for all products in the dataset, so each can learn from the other's quiet weeks. */
export function publicDatasetCalibrator(dataset: PublicDatasetFile, projectKeys: readonly string[]): Calibrator {
  return createCalibrator(
    dataset.projects
      .filter((p) => projectKeys.includes(p.projectKey))
      .map((p) => ({
        id: p.projectKey,
        days: p.bugDays,
        releaseDays: p.versions.filter((v) => v.released && v.releaseDate && isFeatureRelease(v.name)).map((v) => v.releaseDate!),
      })),
    PUBLIC_DATASET_WINDOW_DAYS,
  );
}

/** Daily bug-inflow series for one project, zero-filled over [fromDay, toDay].
 *  `scope: 'product'` returns all new bug reports of the product; `'components'` sums the named components. */
export function publicDatasetProvider(project: PublicDatasetProject, calibrator?: Calibrator): HistoryProvider {
  const byComponent = new Map(project.components.map((c) => [c.name, c.days]));
  const volume = (name: string) => (byComponent.get(name) ?? []).reduce((s, [, n]) => s + n, 0);
  const allComponents = [...project.components].map((c) => c.name).sort((a, b) => volume(b) - volume(a) || a.localeCompare(b));
  return {
    async allComponents() {
      return allComponents;
    },
    forecast: (day) => calibrator?.forecast(project.projectKey, day) ?? null,
    async seriesFor(components, from, to, scope = 'components') {
      const counts = new Map<string, number>();
      const add = (day: string, count: number) => {
        if (day < from || day > to) return;
        counts.set(day, (counts.get(day) ?? 0) + count);
      };
      if (scope === 'product') {
        for (const [day, count] of project.bugDays) add(day, count);
      } else {
        for (const comp of components) {
          for (const [day, count] of byComponent.get(comp) ?? []) add(day, count);
        }
      }
      const points: SeriesPoint[] = [];
      const idx = new Map<string, number>();
      let day = from;
      let guard = 0;
      while (day <= to && guard++ < 5000) {
        idx.set(day, points.length);
        points.push({ day, value: 0 });
        day = addDays(day, 1);
      }
      for (const [d, value] of counts) {
        const i = idx.get(d);
        if (i !== undefined) points[i]!.value += value;
      }
      return fillDays(points, from, to, 'count');
    },
  };
}

export interface PublicDatasetImportDetail extends BackfillJobDetail {
  mode: 'public-dataset';
  publicDataset?: {
    tier: PublicDatasetTier;
    projects: PublicImportPlan['projects'];
    primaryChecks: string[];
    note: string;
    cutoffDay: string | null;
    attribution: typeof PUBLIC_DATASET_ATTRIBUTION;
  };
}

/** Queue "Attach real public history" — real public Jira history from The Public Jira Dataset (read-only). */
export async function startPublicDatasetImportJob(ctx: Ctx): Promise<JobRecord> {
  if (!bundledPublicDatasetReady()) {
    throw new PublicDatasetError(
      'The Public Jira Dataset summary has not been generated in this build. Run `npm run dataset:export` against the Zenodo dump (see docs/DATA-HANDLING.md), or use the Apache history option.',
    );
  }
  const now = ctx.now().toISOString();
  const detail: PublicDatasetImportDetail = {
    mode: 'public-dataset',
    releases: [],
    index: 0,
    months: 12,
    summary: { measured: 0, skipped: 0, byVerdict: {}, errors: [] },
  };
  const job: JobRecord = {
    id: `public-dataset-${randomUUID()}`,
    kind: 'backfill',
    status: 'queued',
    total: 0,
    done: 0,
    cursor: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    detail: detail as unknown as Record<string, unknown>,
  };
  await ctx.store.saveJob(job);
  await ctx.enqueue('afterward-backfill', { jobId: job.id });
  return job;
}

/**
 * Process a Public Jira Dataset import job: measure real historical releases with the deterministic
 * engine and store labelled, read-only verdicts. Nothing is written back to Jira or Teamwork Graph.
 */
export async function runPublicDatasetImport(
  ctx: Ctx,
  jobId: string,
  dataset: PublicDatasetFile = loadBundledPublicDataset(),
  opts: { maxReleases?: number; maxComponents?: number } = {},
): Promise<JobRecord> {
  const job = await ctx.store.getJob(jobId);
  if (!job) throw new Error(`Public dataset import job ${jobId} not found.`);
  if (job.status === 'done' || job.status === 'failed') return job;
  if (!isBackfillDetail(job.detail) || job.detail.mode !== 'public-dataset') return job;
  const detail = job.detail as PublicDatasetImportDetail;
  const running: JobRecord = { ...job, status: 'running', updatedAt: ctx.now().toISOString() };
  await ctx.store.saveJob(running);
  try {
    const todayDay = ctx.now().toISOString().slice(0, 10);
    const plan = planPublicDatasetImport(dataset, todayDay, opts);
    if (plan.releases.length === 0) throw new PublicDatasetError('No eligible releases were found in the Public Jira Dataset summary.');

    // Group releases by project, measure each one with its own project's provider.
    const projectByKey = new Map(dataset.projects.map((p) => [p.projectKey, p]));
    const calibrator = publicDatasetCalibrator(dataset, plan.projects.map((p) => p.projectKey));
    const summary = detail.summary;
    let done = 0;
    const measuredReleases: HistoryRelease[] = [];
    for (const release of plan.releases) {
      const project = projectByKey.get(release.projectKey);
      if (!project) {
        summary.skipped += 1;
        done += 1;
        continue;
      }
      const provider = publicDatasetProvider(project, calibrator);
      const sourceName = project.repo === 'Mojang' ? 'Minecraft' : project.repo === 'Jira' ? "Atlassian's public Jira" : project.repo;
      const publicRelease: HistoryRelease = {
        storeProjectKey: release.storeProjectKey,
        jiraProjectKey: release.jiraProjectKey,
        versionId: release.versionId,
        versionName: release.versionName,
        releaseDate: release.releaseDate,
        scope: release.scope,
        components: release.components,
        overlappingRelease: release.overlappingRelease,
        seasonalNote: release.seasonalNote,
      };
      measuredReleases.push(publicRelease);
      try {
        const outcome = await measureHistoryRelease(ctx, {
          betId: `${PUBLIC_DATASET_PREFIX}${release.projectKey}:${release.versionId}`,
          release: publicRelease,
          epicKey: `${PUBLIC_DATASET_PREFIX}${release.projectKey}@${release.versionName}`,
          epicSummary: `${sourceName} ${release.projectKey} ${release.versionName} (public release ${release.releaseDate})`,
          provider,
          actor: PUBLIC_DATASET_ACTOR,
          margin: ctx.settings.historyMargin,
          replace: true,
          degradeReason:
            'Imported from The Public Jira Dataset (real public Jira history, read-only): go-live is the release date and no graph confounder sweep was available',
          rationale: `Real public history from The Public Jira Dataset (Montgomery, Lüders & Maalej, MSR 2022; CC BY 4.0; zenodo.org/records/15719919), read-only. Version "${release.versionName}" of ${sourceName} ${release.projectKey} was released ${release.releaseDate}. Product-level guardrail: a release should not raise bug reports by more than ${Math.round((ctx.settings.historyMargin ?? DEFAULT_HISTORY_MARGIN) * 100)}% within ${PUBLIC_DATASET_WINDOW_DAYS} days, measured across all new bug reports of the product. No target or intent is invented. No stock price or revenue is shown; no company endorses Afterward.`,
        });
        if (outcome.measured) {
          summary.measured += 1;
          const v = outcome.verdict.verdict;
          summary.byVerdict[v] = (summary.byVerdict[v] ?? 0) + 1;
        } else {
          summary.skipped += 1;
        }
      } catch (err) {
        summary.errors.push(`${release.projectKey} ${release.versionName}: ${err instanceof Error ? err.message : String(err)}`);
      }
      done += 1;
    }
    const updatedDetail: PublicDatasetImportDetail = {
      ...detail,
      releases: measuredReleases,
      index: measuredReleases.length,
      summary,
      publicDataset: {
        tier: plan.tier,
        projects: plan.projects,
        primaryChecks: plan.primaryChecks,
        note: plan.note,
        cutoffDay: dataset.cutoffDay,
        attribution: PUBLIC_DATASET_ATTRIBUTION,
      },
    };
    const finished: JobRecord = {
      ...running,
      status: 'done',
      total: plan.releases.length,
      done,
      cursor: null,
      detail: updatedDetail as unknown as Record<string, unknown>,
      updatedAt: ctx.now().toISOString(),
    };
    await ctx.store.saveJob(finished);
    await ctx.store.addAudit({
      actor: PUBLIC_DATASET_ACTOR,
      action: 'public_dataset_import_done',
      target: `project:${PUBLIC_DATASET_PREFIX}${plan.projects.map((p) => p.projectKey).join(',')}`,
      at: ctx.now().toISOString(),
      detail: JSON.stringify({ tier: plan.tier, measured: summary.measured, skipped: summary.skipped, byVerdict: summary.byVerdict, attribution: 'The Public Jira Dataset (CC BY 4.0)' }),
    });
    return finished;
  } catch (err) {
    const failed: JobRecord = {
      ...running,
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
      updatedAt: ctx.now().toISOString(),
    };
    await ctx.store.saveJob(failed);
    return failed;
  }
}

/** Human label for an imported public dataset project key (used in the Ledger). */
export function publicDatasetProjectLabel(storeProjectKey: string): string {
  if (storeProjectKey.startsWith(PUBLIC_DATASET_PREFIX)) {
    const key = storeProjectKey.slice(PUBLIC_DATASET_PREFIX.length);
    if (key === 'JRASERVER') return 'Atlassian Jira Server (JRASERVER)';
    if (key === 'CONFSERVER') return 'Atlassian Confluence Server (CONFSERVER)';
    if (key === 'MC') return 'Minecraft (MC) — fallback';
    return key;
  }
  if (storeProjectKey.startsWith('apache:')) return `Apache ${storeProjectKey.slice('apache:'.length)}`;
  return storeProjectKey;
}
