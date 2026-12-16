import type { AppSettings } from './ports';

export const DEFAULT_SETTINGS: AppSettings = {
  posthogHost: 'https://us.posthog.com',
  posthogProjectId: '',
  posthogConfigured: false,
  queryKeys: { q1: '', q2: '', q3: '' },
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
    queryKeys: { ...DEFAULT_SETTINGS.queryKeys, ...(saved.queryKeys ?? {}) },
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
