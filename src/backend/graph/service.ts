import { addDays, type ConfounderCandidate } from '../../../engine';
import type { Ctx, JiraIssue } from '../ports';
import { CHANGE_FOOTPRINT_DOC, CONFOUNDER_SWEEP_DOC, WHO_CARES_DOC } from './documents';
import { issueKeyOf, isProductionDeployment,
  deploymentSucceeded, parseCustomQuery, toIso, type GraphNode } from './parse';

export interface WorkItemRef {
  key: string;
  title: string;
  url?: string;
}

export interface FlagRef {
  key: string;
  name: string;
  updatedAt?: string;
  url?: string;
}

export interface VersionRef {
  name: string;
  releaseDate?: string;
  released?: boolean;
  url?: string;
}

export interface DeploymentRef {
  id: string;
  label: string;
  at: string;
  environment?: string;
  url?: string;
}

export interface ChangeFootprint {
  epicKey: string;
  projectKey: string | null;
  epicSummary: string | null;
  source: 'graph' | 'rest';
  degraded: boolean;
  degradedReason: string | null;
  workItems: WorkItemRef[];
  commits: number;
  deployments: DeploymentRef[];
  flags: FlagRef[];
  versions: VersionRef[];
  components: string[];
  goLiveAt: string | null;
  goLivePrecision: 'deployment' | 'flag_activation' | 'release_date' | null;
  goLiveSource: string | null;
  goLiveNote: string;
}

export interface GoalRef {
  name: string;
  url?: string;
  ownerAccountId?: string;
  ownerName?: string;
}

export interface WhoCares {
  source: 'graph' | 'rest';
  degraded: boolean;
  degradedReason: string | null;
  goals: GoalRef[];
  components: string[];
  teams: string[];
  mentionAccountIds: string[];
}

export interface ConfounderRead {
  source: 'graph' | 'rest';
  degraded: boolean;
  degradedReason: string | null;
  candidates: ConfounderCandidate[];
  signals: { deployments: boolean; flags: boolean; incidents: boolean };
}

function projectKeyOfIssueKey(epicKey: string): string {
  const idx = epicKey.indexOf('-');
  return idx > 0 ? epicKey.slice(0, idx) : epicKey;
}

/** Earliest release date among fixed versions. Release dates are lower-precision go-live times. */
export function pickReleaseGoLive(versions: readonly VersionRef[]): { at: string; name: string } | null {
  const dated = versions
    .filter((v) => typeof v.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.releaseDate))
    .map((v) => ({ at: toIso(v.releaseDate)!, day: v.releaseDate!.slice(0, 10), name: v.name, released: v.released }))
    .sort((a, b) => a.day.localeCompare(b.day));
  if (!dated.length) return null;
  const released = dated.filter((v) => v.released !== false);
  const pick = released[0] ?? dated[0]!;
  return { at: pick.at, name: pick.name };
}

function titleOfWorkItem(fields: JiraIssue['fields'], key: string): string {
  return fields.summary ? `${key} · ${fields.summary}` : key;
}

async function epicAndChildren(jira: Ctx['jira'], epicKey: string): Promise<{ epic: JiraIssue | undefined; children: JiraIssue[] }> {
  const epic = await jira.getIssue(epicKey);
  if (!epic) return { epic: undefined, children: [] };
  let children: JiraIssue[] = [];
  try {
    children = await jira.searchIssues(`parent = "${epicKey}" OR "Epic Link" = "${epicKey}"`, {
      fields: ['summary', 'components', 'fixVersions', 'status', 'issuetype', 'updated', 'created'],
      maxResults: 500,
    });
  } catch {
    try {
      children = await jira.searchIssues(`parent = "${epicKey}"`, {
        fields: ['summary', 'components', 'fixVersions', 'status', 'issuetype', 'updated', 'created'],
        maxResults: 500,
      });
    } catch {
      children = [];
    }
  }
  return { epic, children };
}

function versionRefs(issues: readonly JiraIssue[]): VersionRef[] {
  const seen = new Set<string>();
  const out: VersionRef[] = [];
  for (const issue of issues) {
    for (const v of issue.fields.fixVersions ?? []) {
      if (!v?.name || seen.has(v.name)) continue;
      seen.add(v.name);
      out.push({ name: v.name, releaseDate: v.releaseDate, released: v.released });
    }
  }
  return out;
}

function componentNames(issues: readonly JiraIssue[]): string[] {
  const seen = new Set<string>();
  for (const issue of issues) {
    for (const c of issue.fields.components ?? []) {
      if (c?.name) seen.add(c.name);
    }
  }
  return [...seen];
}

/** REST fallback for Q1: epic + children + fixVersions + components (+ flag links synced from PostHog). */
export async function restFootprint(ctx: Pick<Ctx, 'jira'>, epicKey: string): Promise<ChangeFootprint> {
  const projectKey = projectKeyOfIssueKey(epicKey);
  const { epic, children } = await epicAndChildren(ctx.jira, epicKey);
  const issues = epic ? [epic, ...children] : children;
  const versions = versionRefs(issues);
  const components = componentNames(issues);
  const flags: FlagRef[] = [];
  try {
    const { loadFlagLinks } = await import('../settings');
    const links = await loadFlagLinks();
    const ourKeys = new Set([epicKey, ...children.map((c) => c.key)]);
    const seen = new Set<string>();
    for (const link of links) {
      if (!ourKeys.has(link.issueKey) || seen.has(link.flagKey)) continue;
      seen.add(link.flagKey);
      flags.push({ key: link.flagKey, name: link.flagKey });
    }
  } catch {
    // Flag links are optional in the REST fallback.
  }
  const release = pickReleaseGoLive(versions);
  return {
    epicKey,
    projectKey,
    epicSummary: epic?.fields.summary ?? null,
    source: 'rest',
    degraded: true,
    degradedReason: 'Change footprint read fell back to Jira REST data.',
    workItems: issues.map((i) => ({ key: i.key, title: titleOfWorkItem(i.fields, i.key), url: undefined })),
    commits: 0,
    deployments: [],
    flags,
    versions,
    components,
    goLiveAt: release?.at ?? null,
    goLivePrecision: release ? 'release_date' : null,
    goLiveSource: release ? `release date of ${release.name}` : null,
    goLiveNote: release
      ? 'No production deployment was found in the graph, so go-live falls back to the release date.'
      : 'No production deployment or released version was found for this epic.',
  };
}

function labelsFrom(nodes: readonly GraphNode[]): string[] {
  return nodes.map((n) => String(n.props.name ?? n.props.displayName ?? n.label)).filter(Boolean);
}

function deploymentsFrom(nodes: readonly GraphNode[]): DeploymentRef[] {
  const out: DeploymentRef[] = [];
  for (const n of nodes) {
    const at = n.at;
    if (!at) continue;
    const named = n.props.environment as { displayName?: unknown } | null | undefined;
    const env = named && typeof named === 'object' && typeof named.displayName === 'string' ? named.displayName : typeof n.props.environment === 'string' ? n.props.environment : typeof n.props.env === 'string' ? n.props.env : n.sublabel;
    out.push({ id: n.id, label: n.label, at, environment: env, url: n.url });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

function flagsFrom(nodes: readonly GraphNode[]): FlagRef[] {
  return nodes.map((n) => ({
    key: String(n.props.key ?? n.props.name ?? n.label),
    name: String(n.props.displayName ?? n.props.name ?? n.label),
    updatedAt: n.at,
    url: n.url,
  })).filter((f) => f.key);
}

function versionsFrom(nodes: readonly GraphNode[]): VersionRef[] {
  return nodes.map((n) => ({
    name: String(n.props.name ?? n.label),
    releaseDate: typeof n.props.releaseDate === 'string' ? n.props.releaseDate : typeof n.props.releasedDate === 'string' ? n.props.releasedDate : typeof n.props.releasedAt === 'string' ? n.props.releasedAt : n.at?.slice(0, 10),
    released: typeof n.props.released === 'boolean' ? n.props.released : undefined,
    url: n.url,
  })).filter((v) => v.name);
}

/**
 * The graph identifies an epic by ARI, not by key. Through Forge, Jira's `self` links carry the cloud
 * id: https://api.atlassian.com/ex/jira/<cloudId>/rest/api/3/issue/<id>.
 */
export async function epicAriOf(ctx: Pick<Ctx, 'jira'>, epicKey: string): Promise<string> {
  const issue = await ctx.jira.getIssue(epicKey);
  const cloudId = issue?.self?.match(/\/ex\/jira\/([0-9a-f-]{36})\//i)?.[1];
  if (!issue || !cloudId) throw new Error(`could not work out the graph id of ${epicKey}`);
  return `ari:cloud:jira:${cloudId}:issue/${issue.id}`;
}

/** Q1 change_footprint with REST fallback. */
export async function readFootprint(ctx: Pick<Ctx, 'graph' | 'jira' | 'settings'>, epicKey: string): Promise<ChangeFootprint> {
  const queryKey = ctx.settings.queryKeys.q1;
  if (!queryKey) {
    const rest = await restFootprint(ctx, epicKey);
    rest.degradedReason = 'Q1 change_footprint query key is not configured, so the footprint comes from Jira REST data.';
    return rest;
  }
  let columns: Record<string, GraphNode[]>;
  let partialErrors: string[] = [];
  try {
    const res = await ctx.graph.customQuery(CHANGE_FOOTPRINT_DOC, { queryKey, queryParams: { epicAri: await epicAriOf(ctx, epicKey) } });
    const parsed = parseCustomQuery(res);
    if (parsed.errors.length && !Object.keys(parsed.columns).length) {
      throw new Error(parsed.errors.join('; '));
    }
    partialErrors = [...new Set(parsed.errors)];
    columns = parsed.columns;
  } catch (err) {
    const rest = await restFootprint(ctx, epicKey);
    rest.degradedReason = `Teamwork Graph Q1 read failed (${err instanceof Error ? err.message : String(err)}); fell back to Jira REST data.`;
    return rest;
  }
  const workItems = columns.workItems ?? [];
  if (!workItems.length) {
    const rest = await restFootprint(ctx, epicKey);
    const found = Object.entries(columns).map(([key, nodes]) => `${key} ${nodes.length}`).join(', ') || 'no columns';
    const why = partialErrors.length ? partialErrors.slice(0, 3).join('; ') : 'the read scope may be missing or the graph is not linked yet';
    rest.degradedReason = `Teamwork Graph Q1 returned no work items (${why}; received: ${found}); fell back to Jira REST data.`;
    return rest;
  }

  const projectKey = projectKeyOfIssueKey(epicKey);
  const restInfo = await restFootprint(ctx, epicKey).catch(() => null);
  const nodes = {
    commits: columns.commits ?? [],
    deployments: columns.deployments ?? [],
    flags: columns.flags ?? [],
    versions: columns.versions ?? [],
    components: columns.components ?? [],
  };
  const deployments = deploymentsFrom(nodes.deployments);
  const production = deploymentsFrom(nodes.deployments.filter((n) => isProductionDeployment(n) && deploymentSucceeded(n)));
  const versions = versionsFrom(nodes.versions);
  const mergedVersions = versions.length ? versions : (restInfo?.versions ?? []);
  let goLiveAt: string | null = null;
  let goLivePrecision: 'deployment' | 'flag_activation' | 'release_date' | null = null;
  let goLiveSource: string | null = null;
  let goLiveNote = '';
  let degradedReason: string | null = null;

  if (production.length) {
    goLiveAt = production[0]!.at;
    goLivePrecision = 'deployment';
    goLiveSource = 'production deployment';
    goLiveNote = `Go-live is the earliest production deployment linked to this epic's commits (${production[0]!.label}).`;
  } else {
    const release = pickReleaseGoLive(mergedVersions);
    if (release) {
      goLiveAt = release.at;
      goLivePrecision = 'release_date';
      goLiveSource = `release date of ${release.name}`;
      goLiveNote = 'No production deployment was linked in the graph, so go-live falls back to the release date (lower precision).';
    } else {
      goLiveNote = 'No production deployment or release date was found for this epic.';
    }
  }

  const epicNode = workItems.find((n) => issueKeyOf(n) === epicKey);
  const epicSummary = epicNode ? (typeof epicNode.props.summary === 'string' ? epicNode.props.summary : restInfo?.epicSummary ?? null) : restInfo?.epicSummary ?? null;
  const components = [...new Set([...labelsFrom(nodes.components), ...(restInfo?.components ?? [])])];

  return {
    epicKey,
    projectKey: restInfo?.projectKey ?? projectKey,
    epicSummary,
    source: 'graph',
    degraded: false,
    degradedReason: null,
    workItems: workItems.map((n) => ({
      key: issueKeyOf(n) ?? n.id,
      title: n.label,
      url: n.url,
    })),
    commits: nodes.commits.length,
    deployments,
    flags: flagsFrom(nodes.flags),
    versions: mergedVersions,
    components,
    goLiveAt,
    goLivePrecision,
    goLiveSource,
    goLiveNote,
  };
}

function candidateFromNode(node: GraphNode, kind: ConfounderCandidate['kind'], overlapReasons: ConfounderCandidate['overlapReasons']): ConfounderCandidate | null {
  if (!node.at) return null;
  return {
    ref: kind === 'work_item' ? issueKeyOf(node) ?? node.id : `${kind}:${node.id || node.label}`,
    title: kind === 'work_item' ? node.label : `${node.label} (${kind.replace('_', ' ')})`,
    kind,
    url: node.url,
    at: node.at,
    overlapReasons,
  };
}

async function restConfounders(
  ctx: Pick<Ctx, 'jira'>,
  footprint: ChangeFootprint,
  goLiveDay: string,
  windowDays: number,
): Promise<ConfounderCandidate[]> {
  const projectKey = footprint.projectKey ?? projectKeyOfIssueKey(footprint.epicKey);
  const fromDay = addDays(goLiveDay, -3);
  const toDay = addDays(goLiveDay, windowDays + 3);
  const ourKeys = footprint.workItems.map((w) => w.key);
  const clauses = [`project = "${projectKey.replace(/"/g, '\\"')}"`, `updated >= "${fromDay}"`, `updated <= "${toDay} 23:59"`];
  if (footprint.components.length) {
    clauses.push(`component IN (${footprint.components.map((c) => `"${c.replace(/"/g, '\\"')}"`).join(', ')})`);
  }
  if (ourKeys.length) {
    clauses.push(`key not IN (${ourKeys.map((k) => `"${k.replace(/"/g, '\\"')}"`).join(', ')})`);
  }
  let issues: JiraIssue[] = [];
  try {
    issues = await ctx.jira.searchIssues(clauses.join(' AND ') + ' ORDER BY updated DESC', {
      fields: ['summary', 'components', 'updated', 'created', 'status', 'issuetype'],
      maxResults: 50,
    });
  } catch {
    return [];
  }
  const mapped: (ConfounderCandidate | null)[] = issues
    .filter((i) => i.key !== footprint.epicKey)
    .map((i): ConfounderCandidate | null => {
      const at = toIso(i.fields.updated ?? i.fields.created);
      if (!at) return null;
      const sharesComponent = footprint.components.length > 0 && (i.fields.components ?? []).some((c) => footprint.components.includes(c.name));
      const reasons: ConfounderCandidate['overlapReasons'] = footprint.components.length
        ? sharesComponent
          ? ['same_component']
          : ['same_team_other_component']
        : ['same_metric_scope'];
      return {
        ref: i.key,
        title: titleOfWorkItem(i.fields, i.key),
        kind: 'work_item',
        at,
        overlapReasons: reasons,
      };
    });
  return mapped.filter((c): c is ConfounderCandidate => c !== null);
}

/** Q2 confounder_sweep with REST fallback. Candidates are scored by engine/confounders.ts. */
export async function readConfounders(
  ctx: Pick<Ctx, 'graph' | 'jira' | 'settings'>,
  footprint: ChangeFootprint,
  goLiveDay: string,
  windowDays: number,
): Promise<ConfounderRead> {
  const fallback = async (reason: string): Promise<ConfounderRead> => ({
    source: 'rest',
    degraded: true,
    degradedReason: reason,
    candidates: await restConfounders(ctx, footprint, goLiveDay, windowDays),
    signals: { deployments: false, flags: false, incidents: false },
  });
  const queryKey = ctx.settings.queryKeys.q2;
  if (!queryKey) {
    return fallback('Q2 confounder_sweep query key is not configured, so nearby changes come from Jira issue updates.');
  }
  let columns: Record<string, GraphNode[]>;
  try {
    const res = await ctx.graph.customQuery(CONFOUNDER_SWEEP_DOC, { queryKey, queryParams: { epicAri: await epicAriOf(ctx, footprint.epicKey) } });
    const parsed = parseCustomQuery(res);
    if (parsed.errors.length && !Object.keys(parsed.columns).length) throw new Error(parsed.errors.join('; '));
    columns = parsed.columns;
  } catch (err) {
    return fallback(`Teamwork Graph Q2 read failed (${err instanceof Error ? err.message : String(err)}); fell back to Jira issue updates.`);
  }
  const knownColumns = ['others', 'components', 'deployments', 'flags', 'versions', 'incidents'];
  if (!knownColumns.some((k) => columns[k] !== undefined)) {
    return fallback('Teamwork Graph Q2 returned no columns (the read scopes may be missing); fell back to Jira issue updates.');
  }
  const ours = new Set(footprint.workItems.map((w) => w.key));
  const candidates: ConfounderCandidate[] = [];
  const add = (c: ConfounderCandidate | null) => {
    if (c && !candidates.some((x) => x.ref === c.ref)) candidates.push(c);
  };
  for (const n of columns.others ?? []) {
    const key = issueKeyOf(n);
    if (key && ours.has(key)) continue;
    add(candidateFromNode(n, 'work_item', ['same_component']));
  }
  for (const n of columns.flags ?? []) add(candidateFromNode(n, 'flag', ['same_component']));
  for (const n of columns.versions ?? []) add(candidateFromNode(n, 'version', ['same_component']));
  for (const n of columns.incidents ?? []) add(candidateFromNode(n, 'incident', ['linked_incident']));
  return {
    source: 'graph',
    degraded: false,
    degradedReason: null,
    candidates,
    signals: {
      deployments: (columns.deployments ?? []).length > 0,
      flags: (columns.flags ?? []).length > 0,
      incidents: (columns.incidents ?? []).length > 0,
    },
  };
}

/** Q3 who_cares with REST fallback (components + watchers). */
export async function readWhoCares(ctx: Pick<Ctx, 'graph' | 'jira' | 'settings'>, footprint: ChangeFootprint): Promise<WhoCares> {
  const epicKey = footprint.epicKey;
  const fallback = async (reason: string): Promise<WhoCares> => {
    let watchers: string[] = [];
    try {
      watchers = await ctx.jira.getIssueWatchers(epicKey);
    } catch {
      watchers = [];
    }
    return {
      source: 'rest',
      degraded: true,
      degradedReason: reason,
      goals: [],
      components: footprint.components,
      teams: [],
      mentionAccountIds: watchers,
    };
  };
  const queryKey = ctx.settings.queryKeys.q3;
  if (!queryKey) return fallback('Q3 who_cares query key is not configured, so routing falls back to epic watchers and Jira components.');
  let columns: Record<string, GraphNode[]>;
  try {
    const res = await ctx.graph.customQuery(WHO_CARES_DOC, { queryKey, queryParams: { epicAri: await epicAriOf(ctx, epicKey) } });
    const parsed = parseCustomQuery(res);
    if (parsed.errors.length && !Object.keys(parsed.columns).length) throw new Error(parsed.errors.join('; '));
    columns = parsed.columns;
  } catch (err) {
    return fallback(`Teamwork Graph Q3 read failed (${err instanceof Error ? err.message : String(err)}); routing fell back to epic watchers.`);
  }
  if (!['goals', 'goalOwners', 'components', 'teams'].some((k) => columns[k] !== undefined)) {
    return fallback('Teamwork Graph Q3 returned no columns (the read scopes may be missing); routing fell back to epic watchers.');
  }
  const owners = columns.goalOwners ?? [];
  const primaryOwner = owners[0];
  const ownerAccountId = primaryOwner ? (typeof primaryOwner.props.accountId === 'string' ? primaryOwner.props.accountId : undefined) : undefined;
  const ownerName = primaryOwner ? (typeof primaryOwner.props.displayName === 'string' ? primaryOwner.props.displayName : primaryOwner.label) : undefined;
  const goals: GoalRef[] = (columns.goals ?? []).map((g) => ({
    name: String(g.props.name ?? g.props.displayName ?? g.label),
    url: g.url,
    ownerAccountId: ownerAccountId ?? (typeof g.props.ownerAccountId === 'string' ? g.props.ownerAccountId : undefined),
    ownerName,
  }));
  const teams = labelsFrom(columns.teams ?? []);
  const components = [...new Set([...labelsFrom(columns.components ?? []), ...footprint.components])];
  const mentionAccountIds = [...new Set([...owners.map((o) => o.props.accountId).filter((x): x is string => typeof x === 'string'), ...(ownerAccountId ? [ownerAccountId] : [])])];
  return { source: 'graph', degraded: false, degradedReason: null, goals, components, teams, mentionAccountIds };
}
