import { addDays } from '../../../engine';
import type { AppSettings, Ctx } from '../ports';
import { readConfounders, readFootprint, readWhoCares, type ChangeFootprint, type ConfounderRead, type WhoCares } from './service';

export type EdgeKey = 'commits' | 'deployments' | 'versions' | 'flags' | 'components' | 'goals' | 'teams' | 'incidents';

export interface EdgeHealth {
  key: EdgeKey;
  label: string;
  present: boolean;
  count: number;
  scopes: string[];
  /** What is lost when this edge is missing. */
  impact: string;
}

export interface TopAction {
  title: string;
  detail: string;
}

export interface GraphHealthReport {
  checkedAt: string;
  probedEpics: { epicKey: string; footprintSource: 'graph' | 'rest'; degraded: boolean }[];
  edges: EdgeHealth[];
  missingScopes: string[];
  topAction: TopAction;
  overall: 'live' | 'partial' | 'empty' | 'unprobed';
  queriesConfigured: { q1: boolean; q2: boolean; q3: boolean };
  connectors: { outcomeReports: boolean; posthogFlags: boolean };
  posthogConfigured: boolean;
  notes: string[];
}

export interface HealthProbe {
  footprint: ChangeFootprint;
  confounders: ConfounderRead;
  whoCares: WhoCares;
}

const EDGE_META: Record<EdgeKey, { label: string; scopes: string[]; impact: string; action: TopAction }> = {
  deployments: {
    label: 'Production deployments',
    scopes: ['read:graph:deployment:external', 'read:graph:commit:external', 'read:graph:issue:jira'],
    impact: 'Go-live uses the feature flag start or the release date.',
    action: {
      title: 'Connect GitHub for Jira deployments',
      detail: 'Verdict precision goes from release-date to exact production go-live, and confidence can reach A.',
    },
  },
  commits: {
    label: 'Commits linked to work items',
    scopes: ['read:graph:commit:external', 'read:graph:issue:jira'],
    impact: 'Commits cannot be traced to work items, so deployments cannot be traced to epics.',
    action: {
      title: 'Link commits to Jira work items',
      detail: 'Install GitHub for Jira (or link Bitbucket) so smart commits attach to issue keys; Afterward can then find real production deployments.',
    },
  },
  flags: {
    label: 'Feature flags',
    scopes: ['read:graph:feature-flag:external', 'read:graph:version:jira'],
    impact: 'Flag cohorts and flag-change confounders are unavailable; overlapping flag flips are missed.',
    action: {
      title: 'Connect PostHog feature flags',
      detail: 'Install the Afterward PostHog flags connector and name Jira issue keys in flag descriptions or tags; this unlocks flag cohorts.',
    },
  },
  versions: {
    label: 'Jira versions linked to work items',
    scopes: ['read:graph:version:jira', 'read:graph:issue:jira'],
    impact: 'Release-date fallback cannot use graph versions and flag links through versions are missed.',
    action: {
      title: 'Use fix versions on epics and their issues',
      detail: 'Set fix versions so release dates and version-linked flags are available in the graph.',
    },
  },
  components: {
    label: 'Components (Compass or Jira)',
    scopes: ['read:graph:component:compass'],
    impact: 'Confounder sweep and owning-team routing fall back to Jira components.',
    action: {
      title: 'Link Compass components to Jira work items',
      detail: 'Connect Compass components so Afterward can find overlapping changes and the team that owns the area.',
    },
  },
  goals: {
    label: 'Goals and goal owners',
    scopes: ['read:graph:goal:atlassian', 'read:graph:user:atlassian'],
    impact: 'Verdicts are not routed to a goal owner.',
    action: {
      title: 'Link epics to Atlassian Goals',
      detail: 'Connect work items to goals so verdicts reach the goal owner automatically.',
    },
  },
  teams: {
    label: 'Owning teams',
    scopes: ['read:graph:team:atlassian', 'read:graph:component:compass'],
    impact: 'The team that owns the component is not notified directly.',
    action: {
      title: 'Map Compass components to Atlassian Teams',
      detail: 'Assign an owning team to each component so verdicts reach the team that can act on them.',
    },
  },
  incidents: {
    label: 'Incidents linked to work items',
    scopes: ['read:graph:issue:jira'],
    impact: 'Incidents during the window are not counted as confounders.',
    action: {
      title: 'Link JSM incidents to Jira work items',
      detail: 'Use JSM incident linking so incidents in the same area are caught by the confounder sweep.',
    },
  },
};

export const EDGE_ORDER: EdgeKey[] = ['commits', 'deployments', 'versions', 'flags', 'components', 'goals', 'teams', 'incidents'];

/** Pure aggregation of probe results into the Graph Health view. */
export function computeGraphHealth(
  checkedAt: string,
  probes: HealthProbe[],
  config: Pick<AppSettings, 'queryKeys' | 'connectionIds' | 'posthogConfigured'>,
): GraphHealthReport {
  const counts: Record<EdgeKey, number> = {
    commits: 0,
    deployments: 0,
    versions: 0,
    flags: 0,
    components: 0,
    goals: 0,
    teams: 0,
    incidents: 0,
  };
  for (const p of probes) {
    counts.commits += p.footprint.commits;
    counts.deployments += p.footprint.deployments.length;
    counts.versions += p.footprint.versions.length;
    counts.flags += p.footprint.flags.length;
    counts.components += p.footprint.components.length;
    counts.goals += p.whoCares.goals.length;
    counts.teams += p.whoCares.teams.length;
    if (p.confounders.source === 'graph') {
      counts.incidents += p.confounders.candidates.filter((c) => c.kind === 'incident').length;
      // Flags reported only by the sweep also count as flag evidence.
      if (counts.flags === 0) counts.flags += p.confounders.candidates.filter((c) => c.kind === 'flag').length;
    }
  }
  const unprobed = probes.length === 0;
  const edges: EdgeHealth[] = EDGE_ORDER.map((key) => ({
    key,
    label: EDGE_META[key].label,
    present: counts[key] > 0,
    count: counts[key],
    scopes: EDGE_META[key].scopes,
    impact: EDGE_META[key].impact,
  }));
  // No links is normal on a new site. Scopes are reported only when the graph refused a read.
  const refused = probes
    .flatMap((p) => [p.footprint, p.confounders, p.whoCares])
    .some((r) => r.degraded && /scope|permission|unauthori[sz]ed|forbidden|\b40[13]\b/i.test(r.degradedReason ?? ''));
  const liveScopes = new Set(edges.filter((e) => e.present).flatMap((e) => e.scopes));
  const missingScopes = refused ? [...new Set(edges.filter((e) => !e.present).flatMap((e) => e.scopes))].filter((s) => !liveScopes.has(s)) : [];

  // A linked flag already gives an exact start, so deployments matter less once flags are live.
  const priority: EdgeKey[] = counts.flags > 0
    ? ['commits', 'components', 'versions', 'goals', 'teams', 'deployments', 'incidents']
    : ['deployments', 'commits', 'flags', 'components', 'versions', 'goals', 'teams', 'incidents'];
  let topAction: TopAction;
  if (unprobed) {
    topAction = {
      title: 'Accept a bet on an epic to probe the graph',
      detail: 'Graph Health checks the three persisted queries against real epics. As soon as an epic has a bet, Afterward reports which links exist on this site and which single action raises confidence most.',
    };
  } else {
    const firstMissing = priority.find((k) => counts[k] === 0);
    if (firstMissing) {
      const action = EDGE_META[firstMissing].action;
      const detail = firstMissing === 'flags' && !config.posthogConfigured
        ? 'Add your PostHog host, project id and API key in Settings, then install the PostHog flags connector.'
        : action.detail;
      topAction = { title: action.title, detail };
    } else {
      topAction = {
        title: 'Every graph link is live',
        detail: 'Deployments, commits, flags, components, goals, teams and incidents are all present. Nothing to do; keep accepting bets before go-live.',
      };
    }
  }

  const presentCount = edges.filter((e) => e.present).length;
  const overall: GraphHealthReport['overall'] = unprobed ? 'unprobed' : presentCount === 0 ? 'empty' : presentCount === edges.length ? 'live' : 'partial';
  const notes: string[] = [];
  const queryCount = [config.queryKeys.q1, config.queryKeys.q2, config.queryKeys.q3].filter(Boolean).length;
  if (queryCount < 3) {
    notes.push(`${3 - queryCount} of the 3 persisted graph queries are not configured in Settings. Missing queries use Jira REST fallbacks and lower the verdict grade.`);
  }
  if (!config.connectionIds.outcomeReports) notes.push('The Outcome Reports connector has no active connection id, so verdicts are not written to Teamwork Graph yet.');
  if (!config.connectionIds.posthogFlags && config.posthogConfigured) notes.push('The PostHog flags connector has no active connection id, so flags are not synced to Teamwork Graph yet.');
  if (!config.posthogConfigured) notes.push('PostHog is not configured: only built-in Jira metrics are available (no external keys, no egress).');
  const reasons = [...new Set(probes.flatMap((p) => [p.footprint, p.confounders, p.whoCares]).filter((r) => r.degraded).map((r) => r.degradedReason))];
  for (const reason of reasons) if (reason) notes.push(reason);
  const degraded = probes.filter((p) => p.footprint.source === 'rest').length;
  if (degraded > 0) notes.push(`${degraded} of ${probes.length} probed epics used the REST fallback because the graph read returned no data.`);

  return {
    checkedAt,
    probedEpics: probes.map((p) => ({ epicKey: p.footprint.epicKey, footprintSource: p.footprint.source, degraded: p.footprint.source === 'rest' })),
    edges,
    missingScopes,
    topAction,
    overall,
    queriesConfigured: { q1: Boolean(config.queryKeys.q1), q2: Boolean(config.queryKeys.q2), q3: Boolean(config.queryKeys.q3) },
    connectors: { outcomeReports: Boolean(config.connectionIds.outcomeReports), posthogFlags: Boolean(config.connectionIds.posthogFlags) },
    posthogConfigured: config.posthogConfigured,
    notes,
  };
}

/** Probe the graph for the most recent epics that have bets and return a fresh Graph Health report. */
export async function refreshGraphHealth(ctx: Ctx): Promise<GraphHealthReport> {
  // Imported public releases have no Jira issue on this site, so there is nothing to probe.
  const bets = (await ctx.store.listBets()).filter((b) => /^[A-Z][A-Z0-9_]*-\d+$/.test(b.epicKey)).slice(0, 5);
  const probes: HealthProbe[] = [];
  const today = ctx.now().toISOString().slice(0, 10);
  for (const bet of bets) {
    const footprint = await readFootprint(ctx, bet.epicKey);
    const goLiveDay = bet.windowFrom ?? (footprint.goLiveAt ? footprint.goLiveAt.slice(0, 10) : addDays(today, -21));
    const windowDays = bet.windowDays || 21;
    const confounders = await readConfounders(ctx, footprint, goLiveDay, windowDays);
    const whoCares = await readWhoCares(ctx, footprint);
    probes.push({ footprint, confounders, whoCares });
  }
  return computeGraphHealth(ctx.now().toISOString(), probes, ctx.settings);
}
