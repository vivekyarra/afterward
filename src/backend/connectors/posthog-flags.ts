import { issueKeysFromFlag, type PostHogClient, type PostHogFlag, type PostHogFlagActivity } from '../posthog';
import type { ConnectorObject, Ctx } from '../ports';
import { loadFlagLinks, saveFlagLinks, type FlagLink } from '../settings';

export const FEATURE_FLAG_OBJECT_TYPE = 'atlassian:feature-flag';

export function flagExternalId(projectId: string, flagKey: string): string {
  return `posthog:${projectId}:${flagKey}`;
}

/** Link PostHog flags to Jira work items named in the flag description or tags (e.g. ENG-142). */
export function linkFlagsToIssues(flags: readonly PostHogFlag[], projectId: string): FlagLink[] {
  const links: FlagLink[] = [];
  for (const flag of flags) {
    const text = `${flag.description} ${flag.name}`;
    for (const tag of flag.tags) {
      const keys = issueKeysFromFlag({ description: '', tags: [tag], name: '' });
      for (const issueKey of keys) {
        links.push({ flagKey: flag.key, issueKey, projectKey: issueKey.split('-')[0] ?? '', linkedBy: 'tag', connectionId: projectId });
      }
    }
    for (const issueKey of issueKeysFromFlag({ description: flag.description, tags: [], name: flag.name })) {
      if (!links.some((l) => l.flagKey === flag.key && l.issueKey === issueKey)) {
        links.push({ flagKey: flag.key, issueKey, projectKey: issueKey.split('-')[0] ?? '', linkedBy: 'description', connectionId: projectId });
      }
    }
    void text;
  }
  return links;
}

/**
 * C2 PostHog flags: one `atlassian:feature-flag` per real PostHog flag with key, rollout state,
 * change history and association to the Jira work items named in its description/tags.
 * Feature flags have no Jira-project ACL, so they are scoped to the Atlassian workspace (documented).
 */
export function buildFlagObject(input: {
  flag: PostHogFlag;
  host: string;
  projectId: string;
  activity: PostHogFlagActivity[];
  now: string;
  updateSequenceNumber: number;
}): ConnectorObject {
  const { flag, projectId, now } = input;
  const url = `${input.host.replace(/\/+$/, '')}/project/${encodeURIComponent(projectId)}/feature_flags/${flag.id}`;
  const status = {
    enabled: flag.active,
    defaultValue: flag.active ? 'true' : 'false',
    ...(flag.rolloutPercentage !== null ? { rollout: { percentage: flag.rolloutPercentage, text: `${flag.rolloutPercentage}% rollout` } } : {}),
  };
  const linkedKeys = issueKeysFromFlag(flag);
  const history = input.activity.slice(-20);
  // The feature-flag object schema has no structured change-history field, so recent flag activity
  // is carried in the searchable description alongside the flag's own description.
  const historyText = history.length
    ? `Recent changes: ${history.map((h) => `${h.at.slice(0, 10)} ${h.activity}`).join('; ')}`
    : `Last changed ${flag.updatedAt || now}; created ${flag.createdAt || now}.`;
  const description = [flag.description, historyText, linkedKeys.length ? `Linked Jira work items: ${linkedKeys.join(', ')}` : ''].filter(Boolean).join('\n');
  const obj: ConnectorObject = {
    schemaVersion: '1.0',
    id: flagExternalId(projectId, flag.key),
    updateSequenceNumber: input.updateSequenceNumber,
    displayName: flag.name || flag.key,
    description,
    url,
    createdAt: flag.createdAt || now,
    lastUpdatedAt: flag.updatedAt || now,
    permissions: [
      {
        accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }],
      },
    ],
    associations: {
      updateSequenceNumber: input.updateSequenceNumber,
      lastUpdatedAt: now,
      set: [
        ...(linkedKeys.length ? [{ associationType: 'jira_work_item', values: linkedKeys }] : []),
        ...(flag.tags.length ? [{ associationType: 'tag', values: flag.tags }] : []),
      ],
    },
    'atlassian:feature-flag': {
      key: flag.key,
      updateSequenceId: input.updateSequenceNumber,
      summary: {
        url,
        status,
        lastUpdated: flag.updatedAt || now,
      },
      details: [
        {
          url,
          lastUpdated: flag.updatedAt || now,
          status,
          environment: { name: 'production', type: 'PRODUCTION' },
        },
      ],
    },
  };
  return obj;
}

export interface FlagSyncResult {
  synced: boolean;
  reason: string | null;
  flags: number;
  linkedIssues: number;
  links: FlagLink[];
}

/**
 * Push every PostHog flag (and its Jira work-item links) into Teamwork Graph through connector C2.
 * Full ingestion each run; deleted flags are removed from the graph by Atlassian when the object is absent?
 * No: we explicitly delete objects that disappeared since the last sync.
 */
export async function syncPostHogFlags(ctx: Pick<Ctx, 'graph' | 'settings' | 'posthog'> & { store?: Ctx['store'] }): Promise<FlagSyncResult> {
  const connectionId = ctx.settings.connectionIds.posthogFlags;
  if (!ctx.posthog || !ctx.settings.posthogConfigured) {
    return { synced: false, reason: 'PostHog is not configured in Settings.', flags: 0, linkedIssues: 0, links: [] };
  }
  if (!connectionId) {
    return { synced: false, reason: 'Connector C2 PostHog flags has no active connection id (connect it in Teamwork Graph connected apps).', flags: 0, linkedIssues: 0, links: [] };
  }
  const flags = await ctx.posthog.listFlags();
  const previous = await loadFlagLinks();
  const projectId = ctx.settings.posthogProjectId;
  const now = new Date().toISOString();
  const objects: ConnectorObject[] = [];
  const links = linkFlagsToIssues(flags, projectId);
  let seq = Date.now();
  for (const flag of flags) {
    let activity: PostHogFlagActivity[] = [];
    try {
      activity = await ctx.posthog.flagActivity(flag.id);
    } catch {
      activity = [];
    }
    objects.push(buildFlagObject({ flag, host: ctx.settings.posthogHost, projectId, activity, now, updateSequenceNumber: seq++ }));
  }
  // Batch in chunks of 100 to stay within payload limits.
  for (let i = 0; i < objects.length; i += 100) {
    const res = await ctx.graph.setObjects({ objects: objects.slice(i, i + 100), connectionId });
    if (!res.success) throw new Error(res.error ?? 'Teamwork Graph rejected the PostHog flag batch.');
  }
  // Remove flags that were deleted in PostHog since the last sync.
  const currentKeys = new Set(flags.map((f) => f.key));
  const staleKeys = [...new Set(previous.filter((l) => (l.connectionId ?? projectId) === projectId).map((l) => l.flagKey))].filter((k) => !currentKeys.has(k));
  if (staleKeys.length) {
    await ctx.graph.deleteObjects({
      objectType: FEATURE_FLAG_OBJECT_TYPE,
      externalIds: staleKeys.map((k) => flagExternalId(projectId, k)),
      connectionId,
    });
  }
  await saveFlagLinks(links);
  await ctx.store?.addAudit({
    actor: 'afterward:posthog-connector',
    action: 'sync_posthog_flags',
    target: `connection:${connectionId}`,
    at: now,
    detail: JSON.stringify({ flags: flags.length, links: links.length, removed: staleKeys.length }),
  });
  return { synced: true, reason: null, flags: flags.length, linkedIssues: new Set(links.map((l) => l.issueKey)).size, links };
}

/** Validate connection credentials entered in the PostHog connector admin form. */
export async function validatePostHogConnection(
  config: { host?: string; projectId?: string; apiKey?: string },
  fetcher?: typeof fetch,
): Promise<{ ok: boolean; detail: string }> {
  const host = (config.host ?? 'https://us.posthog.com').trim();
  const projectId = (config.projectId ?? '').trim();
  const apiKey = (config.apiKey ?? '').trim();
  if (!projectId || !apiKey) return { ok: false, detail: 'Host, project id and personal API key are all required.' };
  if (!/^https:\/\//.test(host)) return { ok: false, detail: 'PostHog host must be an https:// URL (for example https://us.posthog.com).' };
  const { PostHogClient } = await import('../posthog');
  const client = new PostHogClient({ host, projectId, apiKey }, fetcher);
  return client.verify();
}

export type { PostHogClient };
