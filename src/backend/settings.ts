import type { AppSettings } from './ports';

/** Keys of the queries in graph/queries/, registered to this app. They are ids, not secrets. */
export const REGISTERED_QUERY_KEYS = {
  q1: '893a0da7-e330-4f69-b9f8-5e55980d0244',
  q2: '8c37c49e-0fdf-4686-b439-f1269e7cdde1',
  q3: 'cccd9b37-8557-4ae2-80ed-f3af0b663a57',
};

/** Earlier versions of our own queries. A site that saved one of these moves to the current version. */
const RETIRED_QUERY_KEYS = new Set(['2c30ebf1-090f-4905-8c2e-ed0505842c06', '00f30375-13ac-43f3-b6cd-a9bfe31093f9']);

export function currentQueryKey(saved: string | undefined, current: string): string {
  return saved && !RETIRED_QUERY_KEYS.has(saved) ? saved : current;
}

export const DEFAULT_SETTINGS: AppSettings = {
  posthogHost: 'https://us.posthog.com',
  posthogProjectId: '',
  posthogConfigured: false,
  queryKeys: { ...REGISTERED_QUERY_KEYS },
  connectionIds: { outcomeReports: '', posthogFlags: '' },
  autoAcceptBuiltin: true,
  csatFieldId: '',
  ttrFieldId: '',
  apacheProjectKey: 'SPARK',
  publicLedgerUrl: '',
  // §6.6 — the one stated rule for releases nobody bet on: "a release should not raise bug
  // reports by more than 25%." An admin can change the margin; it is not a per-release choice.
  historyMargin: 0.25,
};

const SETTINGS_KEY = 'afterward:settings';
const POSTHOG_KEY_SECRET = 'afterward:posthog_api_key';
const FLAG_LINKS_KEY = 'afterward:flag_links';
const GRAPH_HEALTH_KEY = 'afterward:graph_health';

export interface FlagLink {
  flagKey: string;
  issueKey: string;
  projectKey: string;
  linkedBy: 'description' | 'tag';
  connectionId?: string;
}

export interface StoredSettings extends Partial<AppSettings> {
  /** Never returned to the browser. Stored in KVS secrets. */
  hasPosthogApiKey?: boolean;
}

async function kvs() {
  const mod = await import('@forge/kvs');
  return mod.default;
}

/** Load settings from KVS (storage:app). Falls back to defaults for missing keys. */
export async function loadSettings(): Promise<AppSettings> {
  const store = await kvs();
  const saved = ((await store.get(SETTINGS_KEY)) ?? {}) as Partial<AppSettings>;
  let hasKey = false;
  try {
    hasKey = Boolean(await store.getSecret(POSTHOG_KEY_SECRET));
  } catch {
    hasKey = false;
  }
  const merged: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...saved,
    queryKeys: {
      q1: currentQueryKey(saved.queryKeys?.q1, REGISTERED_QUERY_KEYS.q1),
      q2: currentQueryKey(saved.queryKeys?.q2, REGISTERED_QUERY_KEYS.q2),
      q3: currentQueryKey(saved.queryKeys?.q3, REGISTERED_QUERY_KEYS.q3),
    },
    connectionIds: { ...DEFAULT_SETTINGS.connectionIds, ...(saved.connectionIds ?? {}) },
    posthogConfigured: Boolean((saved.posthogHost ?? DEFAULT_SETTINGS.posthogHost) && saved.posthogProjectId && hasKey),
  };
  return merged;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const store = await kvs();
  const current = await loadSettings();
  const next: AppSettings = {
    ...current,
    ...patch,
    queryKeys: { ...current.queryKeys, ...(patch.queryKeys ?? {}) },
    connectionIds: { ...current.connectionIds, ...(patch.connectionIds ?? {}) },
  };
  const toSave: Partial<AppSettings> = { ...next };
  delete toSave.posthogConfigured;
  await store.set(SETTINGS_KEY, toSave);
  return loadSettings();
}

export async function setPostHogApiKey(apiKey: string): Promise<void> {
  const store = await kvs();
  if (!apiKey) {
    await store.deleteSecret(POSTHOG_KEY_SECRET);
  } else {
    await store.setSecret(POSTHOG_KEY_SECRET, apiKey);
  }
}

export async function getPostHogApiKey(): Promise<string> {
  try {
    const store = await kvs();
    return (await store.getSecret(POSTHOG_KEY_SECRET)) ?? '';
  } catch {
    return '';
  }
}

export async function saveFlagLinks(links: FlagLink[]): Promise<void> {
  const store = await kvs();
  await store.set(FLAG_LINKS_KEY, links);
}

export async function loadFlagLinks(): Promise<FlagLink[]> {
  try {
    const store = await kvs();
    const v = await store.get(FLAG_LINKS_KEY);
    return Array.isArray(v) ? (v as FlagLink[]) : [];
  } catch {
    return [];
  }
}

export async function saveGraphHealthSnapshot(snapshot: unknown): Promise<void> {
  const store = await kvs();
  await store.set(GRAPH_HEALTH_KEY, snapshot);
}

export async function loadGraphHealthSnapshot<T>(): Promise<T | null> {
  try {
    const store = await kvs();
    const v = await store.get(GRAPH_HEALTH_KEY);
    return (v as T) ?? null;
  } catch {
    return null;
  }
}

/** Remove every Afterward key from installation storage (KVS). Used on uninstall. */
export async function deleteAllSettings(): Promise<void> {
  const store = await kvs();
  await Promise.all([
    store.delete(SETTINGS_KEY).catch(() => undefined),
    store.deleteSecret(POSTHOG_KEY_SECRET).catch(() => undefined),
    store.delete(FLAG_LINKS_KEY).catch(() => undefined),
    store.delete(GRAPH_HEALTH_KEY).catch(() => undefined),
  ]);
}

/** Shape sent to the browser: secrets stripped. */
export type PublicSettings = Omit<AppSettings, 'posthogConfigured'> & { posthogConfigured: boolean };

export function toPublicSettings(s: AppSettings): PublicSettings {
  return { ...s };
}
