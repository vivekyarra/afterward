import { Queue } from '@forge/events';
import { createForgeGraphGateway, createForgeJiraGateway, forgeFetch } from './forge-gateways';
import { PostHogClient } from './posthog';
import type { Ctx, QueueName } from './ports';
import { getPostHogApiKey, loadSettings } from './settings';
import { SqlStore } from './storage/sql-store';

export interface ForgeCtxOptions {
  /**
   * `user` — a person triggered this (UI resolver, Rovo action). Jira calls use their permissions.
   * `app` — a trigger, schedule or queue consumer. Jira calls use the app's permissions.
   */
  as: 'user' | 'app';
  /** Account id of the person, when known from the invocation context. */
  actor?: string;
  /** Fallback actor label for background work. */
  appActor?: string;
}

let schemaPromise: Promise<void> | null = null;

async function ensureSchema(store: SqlStore): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = store.ensureSchema().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

/** Build the real Forge runtime context for one invocation. */
export async function createForgeCtx(opts: ForgeCtxOptions): Promise<Ctx> {
  const store = new SqlStore();
  await ensureSchema(store);
  const settings = await loadSettings();
  const fetcher = forgeFetch();

  let posthog: PostHogClient | null = null;
  if (settings.posthogConfigured) {
    const apiKey = await getPostHogApiKey();
    if (apiKey) {
      posthog = new PostHogClient(
        { host: settings.posthogHost, projectId: settings.posthogProjectId, apiKey },
        fetcher,
      );
    }
  }

  const jira = createForgeJiraGateway({ as: opts.as });
  const graph = createForgeGraphGateway();

  let actor = opts.actor;
  if (!actor) {
    if (opts.as === 'user') {
      const me = await jira.currentUser().catch(() => undefined);
      actor = me?.accountId ?? 'atlassian-user';
    } else {
      actor = opts.appActor ?? 'afterward:app';
    }
  }

  const enqueue = async (queue: QueueName, body: Record<string, unknown>): Promise<void> => {
    const q = new Queue({ key: queue });
    await q.push({ body });
  };

  return {
    store,
    jira,
    graph,
    settings,
    posthog,
    now: () => new Date(),
    actor,
    enqueue,
  };
}
