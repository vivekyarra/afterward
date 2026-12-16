import Resolver from '@forge/resolver';
import { checkMeasurabilityForEpic, draftBet, acceptBet, rejectBet, reviseBet, type ReviseInput } from '../backend/bets';
import { startApacheImportJob } from '../backend/apache';
import { startPublicDatasetImportJob } from '../backend/public-dataset';
import { refreshGraphHealth, type GraphHealthReport } from '../backend/graph/health';
import { approveNextStep, getNextStepState } from '../backend/next-step';
import type { AppSettings, Ctx } from '../backend/ports';
import { createForgeCtx } from '../backend/runtime';
import {
  loadGraphHealthSnapshot,
  saveGraphHealthSnapshot,
  loadSettings,
  saveSettings as saveSettingsToKvs,
  setPostHogApiKey,
  getPostHogApiKey,
  toPublicSettings,
} from '../backend/settings';
import { PostHogClient } from '../backend/posthog';
import { forgeFetch } from '../backend/forge-gateways';
import {
  betOrigin,
  buildIssueContext,
  buildLedger,
  jobView,
  nextStepView,
  type JobView,
} from '../backend/views';
import type { JobRecord } from '../backend/storage/types';

interface ReqContext {
  accountId?: string;
  cloudId?: string;
  siteUrl?: string;
  extension?: {
    project?: { key?: string; id?: string };
    issue?: { key?: string; id?: string };
  };
}

interface Req<T = Record<string, unknown>> {
  payload?: T;
  context?: ReqContext;
}

const resolver = new Resolver();

async function userCtx(req: Req): Promise<Ctx> {
  return createForgeCtx({ as: 'user', actor: req.context?.accountId });
}

async function isAdmin(ctx: Ctx): Promise<boolean> {
  if (!ctx.jira.isSiteAdmin) return false;
  try {
    return await ctx.jira.isSiteAdmin();
  } catch {
    return false;
  }
}

async function requireAdmin(ctx: Ctx): Promise<void> {
  if (!(await isAdmin(ctx))) {
    throw new Error('Only a Jira site admin can change Afterward settings or start imports.');
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function payloadOf<T extends Record<string, unknown>>(req: Req<T>): T {
  return (req.payload ?? {}) as T;
}

function assertFoundIssueKey(issueKey: string): string {
  const key = issueKey.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new Error('Enter a Jira issue key like ENG-123.');
  return key;
}

const ADMIN_SETTING_KEYS: (keyof AppSettings)[] = [
  'posthogHost',
  'posthogProjectId',
  'queryKeys',
  'autoAcceptBuiltin',
  'csatFieldId',
  'ttrFieldId',
  'apacheProjectKey',
  'publicLedgerUrl',
];

async function adminState(ctx: Ctx, actor: string) {
  const admin = await isAdmin(ctx);
  const jobs = await ctx.store.listJobs();
  const audit = await ctx.store.listAudit(30);
  const snapshot = await loadGraphHealthSnapshot<GraphHealthReport>();
  const bets = await ctx.store.listBets();
  return {
    settings: toPublicSettings(ctx.settings),
    isAdmin: admin,
    actor: admin ? actor : null,
    siteUrl: null as string | null,
    graphHealth: snapshot,
    jobs: jobs.slice(0, 20).map(jobView),
    audit: admin ? audit : [],
    counts: {
      bets: bets.length,
      importedApache: bets.filter((b) => betOrigin(b) === 'apache').length,
      importedPublicDataset: bets.filter((b) => betOrigin(b) === 'public').length,
      backfilled: bets.filter((b) => betOrigin(b) === 'backfill').length,
      site: bets.filter((b) => betOrigin(b) === 'site').length,
    },
  };
}

// ---------------------------------------------------------------------------
// Issue card (jira:issueContext)
// ---------------------------------------------------------------------------

resolver.define('getIssueContext', async (req: Req<{ issueKey?: string }>) => {
  const ctx = await userCtx(req);
  const issueKey = assertFoundIssueKey(str(payloadOf(req).issueKey) || req.context?.extension?.issue?.key || '');
  const view = await buildIssueContext(ctx, issueKey);
  return { ...view, siteUrl: req.context?.siteUrl ?? null, isAdmin: await isAdmin(ctx) };
});

resolver.define('draftBet', async (req: Req<{ epicKey?: string }>) => {
  const ctx = await userCtx(req);
  const epicKey = assertFoundIssueKey(str(payloadOf(req).epicKey));
  await draftBet(ctx, epicKey);
  const view = await buildIssueContext(ctx, epicKey, { skipFootprint: true });
  return { ...view, siteUrl: req.context?.siteUrl ?? null };
});

resolver.define('reviseBet', async (req: Req<{ betId?: string; epicKey?: string; changes?: ReviseInput }>) => {
  const ctx = await userCtx(req);
  const p = payloadOf(req);
  const betId = str(p.betId);
  if (!betId) throw new Error('Missing bet id.');
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error('Bet not found.');
  if (betOrigin(bet) !== 'site') throw new Error('Imported history bets are read-only and cannot be revised.');
  const changes = (p.changes ?? {}) as ReviseInput;
  await reviseBet(ctx, betId, changes);
  const view = await buildIssueContext(ctx, bet.epicKey, { skipFootprint: true });
  return { ...view, siteUrl: req.context?.siteUrl ?? null };
});

resolver.define('acceptBet', async (req: Req<{ betId?: string }>) => {
  const ctx = await userCtx(req);
  const betId = str(payloadOf(req).betId);
  const bet = await ctx.store.getBet(betId);
  if (!bet) throw new Error('Bet not found.');
  if (betOrigin(bet) !== 'site') throw new Error('Imported history bets are read-only.');
  await ctx.jira.getIssue(bet.epicKey).then((issue) => {
    if (!issue) throw new Error(`You do not have permission to view ${bet.epicKey}.`);
  });
  const accepted = await acceptBet(ctx, betId);
  let queued = false;
  try {
    await ctx.enqueue('afterward-measure', { betId: accepted.id });
    queued = true;
  } catch {
    queued = false; // The daily scheduled job still picks it up.
  }
  const view = await buildIssueContext(ctx, accepted.epicKey);
  return { ...view, queued, siteUrl: req.context?.siteUrl ?? null };
});

resolver.define('rejectBet', async (req: Req<{ betId?: string }>) => {
  const ctx = await userCtx(req);
  const bet = await ctx.store.getBet(str(payloadOf(req).betId));
  if (!bet) throw new Error('Bet not found.');
  if (betOrigin(bet) !== 'site') throw new Error('Imported history bets are read-only.');
  const issue = await ctx.jira.getIssue(bet.epicKey);
  if (!issue) throw new Error(`You do not have permission to view ${bet.epicKey}.`);
  await rejectBet(ctx, bet.id);
  const view = await buildIssueContext(ctx, bet.epicKey);
  return { ...view, siteUrl: req.context?.siteUrl ?? null };
});

resolver.define(
  'checkMeasurability',
  async (req: Req<{ epicKey?: string; metricId?: string; delta?: number; windowDays?: number; direction?: 'increase' | 'decrease' }>) => {
    const ctx = await userCtx(req);
    const p = payloadOf(req);
    const epicKey = assertFoundIssueKey(str(p.epicKey));
    return checkMeasurabilityForEpic(ctx, {
      epicKey,
      metricId: str(p.metricId) || undefined,
      delta: typeof p.delta === 'number' ? p.delta : undefined,
      windowDays: typeof p.windowDays === 'number' ? p.windowDays : undefined,
      direction: p.direction === 'increase' || p.direction === 'decrease' ? p.direction : undefined,
    });
  },
);

// ---------------------------------------------------------------------------
// Outcome Ledger (jira:projectPage)
// ---------------------------------------------------------------------------

resolver.define('getLedger', async (req: Req<{ projectKey?: string; months?: number; allProjects?: boolean }>) => {
  const ctx = await userCtx(req);
  const p = payloadOf(req);
  const months = typeof p.months === 'number' && p.months >= 1 && p.months <= 24 ? Math.round(p.months) : 6;
  if (p.allProjects) {
    // "All projects" is only for site admins; everyone else sees only projects they can browse.
    if (!(await isAdmin(ctx))) throw new Error('Only a Jira site admin can view outcomes across all projects.');
    const ledger = await buildLedger(ctx, { months, allProjects: true });
    return { ...ledger, siteUrl: req.context?.siteUrl ?? null, isAdmin: true };
  }
  const projectKey = str(p.projectKey) || str(req.context?.extension?.project?.key);
  if (!projectKey) throw new Error('No project key was provided for the Outcome Ledger.');
  // Permission check: the user must be able to browse the project. getProject uses their Jira permissions.
  const project = await ctx.jira.getProject(projectKey);
  if (!project) throw new Error(`You do not have permission to view project ${projectKey}, or it does not exist.`);
  const ledger = await buildLedger(ctx, { projectKey: project.key, months });
  return {
    ...ledger,
    projectName: project.name,
    siteUrl: req.context?.siteUrl ?? null,
    isAdmin: await isAdmin(ctx),
  };
});

// ---------------------------------------------------------------------------
// Verdict card actions (human confirmation)
// ---------------------------------------------------------------------------

resolver.define('getNextStep', async (req: Req<{ betId?: string }>) => {
  const ctx = await userCtx(req);
  const bet = await ctx.store.getBet(str(payloadOf(req).betId));
  if (!bet) throw new Error('Bet not found.');
  const state = await getNextStepState(ctx, bet);
  return { nextStep: nextStepView(state), readOnly: betOrigin(bet) !== 'site' };
});

resolver.define('approveNextStep', async (req: Req<{ betId?: string }>) => {
  const ctx = await userCtx(req);
  const bet = await ctx.store.getBet(str(payloadOf(req).betId));
  if (!bet) throw new Error('Bet not found.');
  if (betOrigin(bet) !== 'site') throw new Error('Next steps apply to bets on live Jira epics. Imported history is read-only.');
  const issue = await ctx.jira.getIssue(bet.epicKey);
  if (!issue) throw new Error(`You do not have permission to view ${bet.epicKey}.`);
  const state = await approveNextStep(ctx, bet.id);
  return { nextStep: nextStepView(state) };
});

// ---------------------------------------------------------------------------
// Admin page: Settings + Graph Health + imports
// ---------------------------------------------------------------------------

resolver.define('getAdminState', async (req: Req) => {
  const ctx = await userCtx(req);
  const state = await adminState(ctx, ctx.actor);
  return { ...state, siteUrl: req.context?.siteUrl ?? null };
});

resolver.define('saveSettings', async (req: Req<{ patch?: Record<string, unknown>; apiKey?: string | null }>) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  const p = payloadOf(req);
  const raw = (p.patch ?? {}) as Record<string, unknown>;
  const patch: Partial<AppSettings> = {};
  for (const key of ADMIN_SETTING_KEYS) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (key === 'autoAcceptBuiltin') patch.autoAcceptBuiltin = Boolean(value);
    else if (key === 'queryKeys') {
      const q = (value ?? {}) as Record<string, unknown>;
      patch.queryKeys = { q1: str(q.q1), q2: str(q.q2), q3: str(q.q3) };
    } else if (typeof value === 'string') {
      const clean = value.trim();
      if (key === 'posthogHost' && clean && !/^https:\/\//.test(clean)) throw new Error('PostHog host must start with https://');
      if (key === 'apacheProjectKey' && clean && !/^[A-Za-z][A-Za-z0-9_]{1,15}$/.test(clean)) throw new Error('Apache project key must look like SPARK or HADOOP.');
      (patch as Record<string, unknown>)[key] = key === 'apacheProjectKey' ? clean.toUpperCase() : clean;
    }
  }
  if (typeof raw.historyMargin === 'number' && raw.historyMargin >= 0.01 && raw.historyMargin <= 2) patch.historyMargin = raw.historyMargin;
  let saved = await saveSettingsToKvs(patch);
  if (p.apiKey !== undefined && p.apiKey !== null) {
    // An empty string clears the stored key; undefined leaves it untouched.
    const key = str(p.apiKey);
    try {
      await setPostHogApiKey(key);
      if (key && !(await getPostHogApiKey())) throw new Error('it could not be read back after saving');
    } catch (err) {
      // Only the reason is logged and shown, never the key.
      const reason = err instanceof Error ? err.message : String(err);
      console.error('PostHog key was not stored:', reason);
      throw new Error(`The other settings were saved, but the PostHog key was not: ${reason}`);
    }
    saved = await loadSettings();
  }
  await ctx.store.addAudit({ actor: ctx.actor, action: 'settings_saved', target: 'settings', at: ctx.now().toISOString(), detail: Object.keys(patch).join(', ') || (p.apiKey !== undefined ? 'posthog key' : 'no changes') });
  const state = await adminState(ctx, ctx.actor);
  return { ...state, settings: toPublicSettings(saved), siteUrl: req.context?.siteUrl ?? null };
});

resolver.define('testPostHog', async (req: Req<{ host?: string; projectId?: string; apiKey?: string }>) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  const p = payloadOf(req);
  const host = str(p.host) || ctx.settings.posthogHost;
  const projectId = str(p.projectId) || ctx.settings.posthogProjectId;
  const apiKey = str(p.apiKey) || (await getPostHogApiKey());
  if (!host || !projectId || !apiKey) return { ok: false, detail: 'Enter the PostHog host, project id and personal API key first.' };
  if (!/^https:\/\//.test(host)) return { ok: false, detail: 'PostHog host must start with https://' };
  const client = new PostHogClient({ host, projectId, apiKey }, forgeFetch());
  return client.verify();
});

resolver.define('refreshGraphHealth', async (req: Req) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  const report = await refreshGraphHealth(ctx);
  await saveGraphHealthSnapshot(report);
  return { graphHealth: report };
});

resolver.define('startBackfill', async (req: Req<{ projectKeys?: string[]; months?: number }>) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  const p = payloadOf(req);
  const projectKeys = Array.isArray(p.projectKeys) ? p.projectKeys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.trim().toUpperCase()) : [];
  const months = typeof p.months === 'number' && p.months >= 1 && p.months <= 12 ? Math.round(p.months) : 9;
  // Discovery (listing projects, versions and fix-version issues) runs in the background queue, not in the UI request.
  await ctx.enqueue('afterward-backfill', { discover: true, projectKeys, months, requestedBy: ctx.actor });
  return { queued: true };
});

resolver.define('startPublicDatasetImport', async (req: Req) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  const job = await startPublicDatasetImportJob(ctx);
  return { queued: true, job: jobView(job) };
});

resolver.define('startApacheImport', async (req: Req<{ projectKey?: string }>) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  const projectKey = (str(payloadOf(req).projectKey) || ctx.settings.apacheProjectKey || 'SPARK').toUpperCase();
  const job = await startApacheImportJob(ctx, projectKey);
  return { queued: true, job: jobView(job) };
});

resolver.define('syncFlags', async (req: Req) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  if (!ctx.settings.posthogConfigured) throw new Error('PostHog is not configured yet. Add the host, project id and API key first.');
  await ctx.enqueue('afterward-posthog-sync', { requestedBy: ctx.actor });
  return { queued: true };
});

resolver.define('deleteImportedData', async (req: Req<{ confirm?: boolean }>) => {
  const ctx = await userCtx(req);
  await requireAdmin(ctx);
  if (payloadOf(req).confirm !== true) throw new Error('Deletion was not confirmed.');
  const bets = await ctx.store.listBets();
  const imported = bets.filter((b) => betOrigin(b) !== 'site');
  const closedImported = imported.filter((b) => b.status === 'closed');
  // Best-effort: remove outcome reports written to Teamwork Graph for the imported verdicts.
  const c1 = ctx.settings.connectionIds.outcomeReports;
  if (c1 && closedImported.length > 0) {
    try {
      const { outcomeReportExternalId } = await import('../backend/connectors/outcome-reports');
      await ctx.graph.deleteObjects({
        objectType: 'atlassian:document',
        externalIds: closedImported.map((b) => outcomeReportExternalId(b.id)),
        connectionId: c1,
      });
    } catch {
      // Graph cleanup is best-effort; local rows are still removed.
    }
  }
  for (const bet of imported) {
    await ctx.store.deleteBet(bet.id);
  }
  await ctx.store.addAudit({
    actor: ctx.actor,
    action: 'imported_data_deleted',
    target: 'imported',
    at: ctx.now().toISOString(),
    detail: `Deleted ${imported.length} imported bet(s) (Public Jira Dataset history, Apache public history and backfilled site history). Live bets were kept.`,
  });
  return { deleted: imported.length };
});

resolver.define('getJobs', async (req: Req) => {
  const ctx = await userCtx(req);
  const jobs = await ctx.store.listJobs();
  return { jobs: jobs.slice(0, 20).map(jobView) as JobView[] };
});

resolver.define('getAuth', async (req: Req) => {
  const ctx = await userCtx(req);
  return { isAdmin: await isAdmin(ctx), accountId: ctx.actor };
});

export const handler = resolver.getDefinitions();
export type { JobRecord };
