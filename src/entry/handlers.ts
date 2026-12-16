import { flagExternalId, FEATURE_FLAG_OBJECT_TYPE, validatePostHogConnection, syncPostHogFlags } from '../backend/connectors/posthog-flags';
import { outcomeReportExternalId } from '../backend/connectors/outcome-reports';
import { ApacheJiraClient, runApacheImport } from '../backend/apache';
import { runPublicDatasetImport } from '../backend/public-dataset';
import {
  actionCheckMeasurability,
  actionDraftBet,
  actionFindPrecedents,
  actionGetVerdict,
  actionProposeNextStep,
} from '../backend/actions';
import { runBackfillChunk, startBackfillJob } from '../backend/backfill';
import { draftBet } from '../backend/bets';
import { forgeFetch } from '../backend/forge-gateways';
import { measureBet } from '../backend/measure';
import type { Ctx } from '../backend/ports';
import { createForgeCtx } from '../backend/runtime';
import { deleteAllSettings, loadFlagLinks, loadSettings, saveSettings, setPostHogApiKey } from '../backend/settings';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

type AnyRecord = Record<string, unknown>;

function isRecord(v: unknown): v is AnyRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Product-event triggers may deliver the payload directly or under `body` / `event`. */
function unwrapEvent(event: unknown): AnyRecord {
  if (!isRecord(event)) return {};
  if (isRecord(event.body)) return event.body;
  if (isRecord(event.event)) return event.event;
  return event;
}

async function appCtx(actor: string): Promise<Ctx> {
  return createForgeCtx({ as: 'app', actor });
}

async function audit(ctx: Ctx, action: string, target: string, detail: string): Promise<void> {
  try {
    await ctx.store.addAudit({ actor: ctx.actor, action, target, at: ctx.now().toISOString(), detail });
  } catch {
    // Auditing must never break the job.
  }
}

// ---------------------------------------------------------------------------
// Rovo agent actions (modules.action)
// The handler receives (payload, context); payload holds the action inputs plus an optional
// `context.jira` block when invoked from a Jira issue. context.accountId identifies the user.
// ---------------------------------------------------------------------------

interface RovoPayload extends AnyRecord {
  context?: { jira?: { issueKey?: string | number; projectKey?: string; url?: string } };
}

function rovoActor(context: AnyRecord | undefined, payload: RovoPayload): string {
  const fromContext = asString(context?.accountId);
  if (fromContext) return fromContext;
  const fromPayload = asString((payload.context as AnyRecord | undefined)?.accountId);
  return fromPayload || 'rovo-agent';
}

function rovoEpicKey(payload: RovoPayload): string {
  const explicit = asString(payload.epicKey) || asString(payload.issueKey);
  if (explicit) return explicit.toUpperCase();
  const jira = payload.context?.jira;
  const key = jira?.issueKey;
  if (typeof key === 'string' && key.trim()) return key.trim().toUpperCase();
  if (typeof jira?.url === 'string') {
    const m = jira.url.match(/\/browse\/([A-Z][A-Z0-9_]*-\d+)/i);
    if (m?.[1]) return m[1].toUpperCase();
  }
  return '';
}

async function withRovoCtx<T>(payload: RovoPayload, context: AnyRecord | undefined, fn: (ctx: Ctx) => Promise<T>): Promise<T | { ok: false; summary: string }> {
  try {
    const ctx = await createForgeCtx({ as: 'user', actor: rovoActor(context, payload) });
    return await fn(ctx);
  } catch (err) {
    return { ok: false, summary: `Afterward could not run this action: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** `draft_bet` — proposes metric, scope, baseline, Δ, window and guardrails for an epic. */
export async function rovoDraftBet(payload: RovoPayload = {}, context?: AnyRecord) {
  return withRovoCtx(payload, context, (ctx) => actionDraftBet(ctx, { epicKey: rovoEpicKey(payload) }));
}

/** `check_measurability` — power check from real baseline variance. Read-only. */
export async function rovoCheckMeasurability(payload: RovoPayload = {}, context?: AnyRecord) {
  return withRovoCtx(payload, context, (ctx) =>
    actionCheckMeasurability(ctx, {
      epicKey: rovoEpicKey(payload),
      metricId: asString(payload.metricId) || undefined,
      delta: typeof payload.delta === 'number' ? payload.delta : undefined,
      windowDays: typeof payload.windowDays === 'number' ? payload.windowDays : undefined,
      direction: payload.direction === 'increase' || payload.direction === 'decrease' ? payload.direction : undefined,
    }),
  );
}

/** `get_verdict` — structured verdict from storage: effect, interval, method, grade, confounders. */
export async function rovoGetVerdict(payload: RovoPayload = {}, context?: AnyRecord) {
  return withRovoCtx(payload, context, (ctx) => actionGetVerdict(ctx, { epicKey: rovoEpicKey(payload) || undefined, betId: asString(payload.betId) || undefined }));
}

/** `find_precedents` — past outcomes for similar epics/components. */
export async function rovoFindPrecedents(payload: RovoPayload = {}, context?: AnyRecord) {
  return withRovoCtx(payload, context, (ctx) =>
    actionFindPrecedents(ctx, {
      epicKey: rovoEpicKey(payload) || undefined,
      components: Array.isArray(payload.components) ? payload.components.map((c) => asString(c)).filter(Boolean) : undefined,
      metricId: asString(payload.metricId) || undefined,
      limit: typeof payload.limit === 'number' ? payload.limit : undefined,
    }),
  );
}

/** `propose_next_step` — read-only proposal. Never executes anything; a human approves on the verdict card. */
export async function rovoProposeNextStep(payload: RovoPayload = {}, context?: AnyRecord) {
  return withRovoCtx(payload, context, (ctx) => actionProposeNextStep(ctx, { epicKey: rovoEpicKey(payload) || undefined, betId: asString(payload.betId) || undefined }));
}

// ---------------------------------------------------------------------------
// Product event: version released  (avi:jira:released:version)
// ---------------------------------------------------------------------------

/**
 * When a version is released:
 *  - every accepted/measuring bet on epics fixed in that version gets a measurement job (go-live is
 *    resolved by Q1: production deployment first, release date as the lower-precision fallback);
 *  - epics fixed in that version that have no bet yet get a draft (F2).
 * Auto-acceptance of built-in drafts is controlled by the site setting `autoAcceptBuiltin`.
 */
export async function onVersionReleased(event: unknown, context?: AnyRecord) {
  const ctx = await appCtx('afterward:trigger:version-released');
  const data = unwrapEvent(event);
  const version = isRecord(data.version) ? data.version : data;
  const versionName = asString(version.name);
  if (!versionName) {
    await audit(ctx, 'trigger_version_released_skipped', 'jira:version', 'The event did not include a version name.');
    return;
  }
  let projectKey = asString(data.projectKey) || asString((isRecord(data.project) ? data.project.key : '') as string) || asString(version.projectKey);
  if (!projectKey) {
    const projectId = version.projectId ?? data.projectId;
    if (projectId !== undefined && projectId !== null) {
      const project = await ctx.jira.getProject(String(projectId)).catch(() => undefined);
      projectKey = project?.key ?? '';
    }
  }
  if (!projectKey) {
    await audit(ctx, 'trigger_version_released_skipped', `jira:version:${versionName}`, 'Could not resolve the project of the released version.');
    return;
  }
  await audit(ctx, 'trigger_version_released', `jira:${projectKey}:${versionName}`, `Version released event received (account ${asString(context?.accountId) || 'system'}).`);

  const jql = `project = "${projectKey.replace(/"/g, '\\"')}" AND fixVersion = "${versionName.replace(/"/g, '\\"')}"`;
  let issues: Awaited<ReturnType<Ctx['jira']['searchIssues']>> = [];
  try {
    issues = await ctx.jira.searchIssues(`${jql} ORDER BY created ASC`, {
      fields: ['summary', 'issuetype', 'parent', 'components', 'labels', 'status'],
      maxResults: 300,
    });
  } catch (err) {
    await audit(ctx, 'trigger_version_released_failed', `jira:${projectKey}:${versionName}`, err instanceof Error ? err.message : String(err));
    return;
  }

  // Candidate keys: the issues themselves plus their parent epics.
  const candidateKeys = new Set<string>();
  for (const issue of issues) {
    candidateKeys.add(issue.key);
    if (issue.fields.parent?.key) candidateKeys.add(issue.fields.parent.key);
  }
  const enqueued = new Set<string>();
  for (const key of candidateKeys) {
    const bet = await ctx.store.findBetByEpic(key);
    if (bet && (bet.status === 'accepted' || bet.status === 'measuring')) {
      if (!enqueued.has(bet.id)) {
        enqueued.add(bet.id);
        try {
          await ctx.enqueue('afterward-measure', { betId: bet.id });
        } catch (err) {
          await audit(ctx, 'trigger_enqueue_failed', `bet:${bet.id}`, err instanceof Error ? err.message : String(err));
        }
      }
    }
  }

  // Draft bets for epics in this version that have none yet (bounded so the invocation stays short).
  let drafted = 0;
  for (const issue of issues) {
    if (drafted >= 10) break;
    const typeName = (issue.fields.issuetype?.name ?? '').toLowerCase();
    if (typeName !== 'epic') continue;
    const existing = await ctx.store.findBetByEpic(issue.key);
    if (existing) continue;
    try {
      await draftBet(ctx, issue.key);
      drafted += 1;
    } catch (err) {
      await audit(ctx, 'trigger_draft_failed', `issue:${issue.key}`, err instanceof Error ? err.message : String(err));
    }
  }
}

// ---------------------------------------------------------------------------
// Product event: issue updated  (avi:jira:updated:issue)
// ---------------------------------------------------------------------------

function issueKeyFromEvent(data: AnyRecord): string {
  const issue = isRecord(data.issue) ? data.issue : data;
  const key = asString(issue.key) || asString(data.issueKey);
  return key.toUpperCase();
}

/**
 * When an epic is created (or first seen without a bet), draft a bet. When an issue moves to Done,
 * start measurement for the bet on it or its parent epic. `measureBet` re-checks real go-live, so
 * this trigger is only a nudge; the scheduled job is the safety net.
 */
export async function onIssueUpdated(event: unknown, context?: AnyRecord) {
  const data = unwrapEvent(event);
  const issueKey = issueKeyFromEvent(data);
  if (!issueKey) return;
  const ctx = await appCtx('afterward:trigger:issue-updated');
  void context;

  let bet = await ctx.store.findBetByEpic(issueKey);
  const eventIssue = isRecord(data.issue) ? data.issue : data;
  const eventFields = isRecord(eventIssue.fields) ? eventIssue.fields : {};
  const parentKey = asString((isRecord(eventFields.parent) ? eventFields.parent.key : '') as string) || asString((isRecord(eventIssue.parent) ? eventIssue.parent.key : '') as string);
  if (!bet && parentKey) bet = await ctx.store.findBetByEpic(parentKey);

  if (bet) {
    if (bet.status !== 'accepted' && bet.status !== 'measuring') return;
    // Only nudge measurement when the issue is Done (statusCategory key "done").
    let done = false;
    const statusFromEvent = isRecord(eventFields.status) ? eventFields.status : isRecord(eventIssue.status) ? eventIssue.status : null;
    const catKey = statusFromEvent && isRecord(statusFromEvent.statusCategory) ? asString(statusFromEvent.statusCategory.key) : '';
    if (catKey) done = catKey.toLowerCase() === 'done';
    let issue = null as Awaited<ReturnType<Ctx['jira']['getIssue']>> | null;
    try {
      issue = await ctx.jira.getIssue(issueKey);
    } catch {
      issue = null;
    }
    if (issue?.fields.status?.statusCategory?.key) done = issue.fields.status.statusCategory.key.toLowerCase() === 'done';
    if (!done) return;
    try {
      await ctx.enqueue('afterward-measure', { betId: bet.id });
      await audit(ctx, 'trigger_issue_done', `issue:${issueKey}`, `Measurement enqueued for bet ${bet.id}.`);
    } catch (err) {
      await audit(ctx, 'trigger_enqueue_failed', `bet:${bet.id}`, err instanceof Error ? err.message : String(err));
    }
    return;
  }

  // No bet yet: draft one for epics (never for sub-tasks or ordinary stories).
  let issueType = asString((isRecord(eventFields.issuetype) ? eventFields.issuetype.name : '') as string);
  if (!issueType) {
    try {
      const issue = await ctx.jira.getIssue(issueKey);
      issueType = issue?.fields.issuetype?.name ?? '';
    } catch {
      issueType = '';
    }
  }
  if (issueType.toLowerCase() !== 'epic') return;
  try {
    await draftBet(ctx, issueKey);
  } catch (err) {
    await audit(ctx, 'trigger_draft_failed', `issue:${issueKey}`, err instanceof Error ? err.message : String(err));
  }
}

// ---------------------------------------------------------------------------
// Scheduled triggers
// ---------------------------------------------------------------------------

/** Daily: enqueue measurement for every accepted or measuring bet. */
export async function dailyScheduled() {
  const ctx = await appCtx('afterward:scheduler:daily');
  const now = ctx.now().toISOString();
  const bets = await ctx.store.listBets();
  const due = bets.filter((b) => b.status === 'accepted' || b.status === 'measuring').slice(0, 80);
  let enqueued = 0;
  for (const bet of due) {
    try {
      await ctx.enqueue('afterward-measure', { betId: bet.id });
      enqueued += 1;
    } catch (err) {
      await audit(ctx, 'scheduler_enqueue_failed', `bet:${bet.id}`, err instanceof Error ? err.message : String(err));
    }
  }
  if (ctx.settings.posthogConfigured && ctx.settings.connectionIds.posthogFlags) {
    try {
      await ctx.enqueue('afterward-posthog-sync', { requestedBy: 'afterward:scheduler:daily' });
    } catch (err) {
      await audit(ctx, 'scheduler_enqueue_failed', 'posthog-sync', err instanceof Error ? err.message : String(err));
    }
  }
  await audit(ctx, 'scheduler_daily', 'afterward-measure', `Queued ${enqueued} measurement job(s) at ${now}; ${due.length - enqueued} failed to enqueue.`);
}

/**
 * Hourly: resume unfinished backfill/import jobs (F1 progress without user action) and, on a brand-new
 * install with no bets and no jobs, start the release-history backfill automatically.
 */
export async function hourlyScheduled() {
  const ctx = await appCtx('afterward:scheduler:hourly');
  const jobs = await ctx.store.listJobs();
  for (const job of jobs) {
    if ((job.status === 'queued' || job.status === 'running') && job.done < job.total) {
      try {
        await ctx.enqueue('afterward-backfill', { jobId: job.id });
      } catch (err) {
        await audit(ctx, 'scheduler_enqueue_failed', `job:${job.id}`, err instanceof Error ? err.message : String(err));
      }
    }
  }
  if (jobs.length === 0) {
    const bets = await ctx.store.listBets();
    if (bets.length === 0) {
      try {
        // Discovery runs in the queue: list the site's projects and their released versions, then measure in chunks.
        await ctx.enqueue('afterward-backfill', { discover: true, projectKeys: [], months: 9, requestedBy: 'afterward:auto-install-backfill' });
        await audit(ctx, 'auto_backfill_started', 'backfill', 'No bets or jobs existed yet, so the install backfill was queued automatically.');
      } catch (err) {
        await audit(ctx, 'auto_backfill_failed', 'backfill', err instanceof Error ? err.message : String(err));
      }
    }
  }
  await audit(ctx, 'scheduler_hourly', 'backfill', `Checked ${jobs.length} job(s).`);
}

// ---------------------------------------------------------------------------
// Queue consumers (@forge/events)
// ---------------------------------------------------------------------------

interface QueueEvent {
  body?: AnyRecord;
  jobId?: string;
}

/** Queue `afterward-backfill`: discovery of site releases, chunked site backfill, and public Apache imports. */
export async function queueBackfill(event: QueueEvent) {
  const body = (event?.body ?? {}) as AnyRecord;
  const ctx = await appCtx('afterward:backfill-worker');
  if (body.discover) {
    const projectKeys = Array.isArray(body.projectKeys) ? body.projectKeys.map((k) => asString(k)).filter(Boolean) : [];
    const months = typeof body.months === 'number' ? body.months : 9;
    try {
      const job = await startBackfillJob(ctx, { projectKeys, months });
      await audit(ctx, 'backfill_discovery_done', `job:${job.id}`, `Found ${job.total} released version(s) with components and a closed 21-day window.`);
    } catch (err) {
      await audit(ctx, 'backfill_discovery_failed', 'backfill', err instanceof Error ? err.message : String(err));
      throw err;
    }
    return;
  }
  const jobId = asString(body.jobId);
  if (!jobId) return;
  const job = await ctx.store.getJob(jobId);
  if (!job) {
    await audit(ctx, 'queue_job_missing', `job:${jobId}`, 'The queued backfill job no longer exists.');
    return;
  }
  if (job.detail?.mode === 'apache') {
    await runApacheImport(ctx, jobId, new ApacheJiraClient(forgeFetch()));
    return;
  }
  if (job.detail?.mode === 'public-dataset') {
    await runPublicDatasetImport(ctx, jobId);
    return;
  }
  await runBackfillChunk(ctx, jobId);
}

/** Queue `afterward-measure`: measure one accepted bet (progress while the window is open, verdict once it closes). */
export async function queueMeasure(event: QueueEvent) {
  const body = (event?.body ?? {}) as AnyRecord;
  const betId = asString(body.betId);
  if (!betId) return;
  const ctx = await appCtx('afterward:measure-worker');
  try {
    const outcome = await measureBet(ctx, betId);
    if (outcome.state === 'closed') {
      for (const note of outcome.notes) {
        await audit(ctx, 'measure_note', `bet:${betId}`, note);
      }
    }
  } catch (err) {
    await audit(ctx, 'measure_failed', `bet:${betId}`, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/** Queue `afterward-posthog-sync`: ingest PostHog flags into Teamwork Graph via connector C2. */
export async function queueSync() {
  const ctx = await appCtx('afterward:posthog-connector');
  try {
    const result = await syncPostHogFlags(ctx);
    await audit(ctx, result.synced ? 'posthog_sync_done' : 'posthog_sync_skipped', 'posthog-flags', result.synced ? `Synced ${result.flags} flag(s); ${result.linkedIssues} linked work item(s).` : (result.reason ?? 'Skipped'));
  } catch (err) {
    await audit(ctx, 'posthog_sync_failed', 'posthog-flags', err instanceof Error ? err.message : String(err));
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Connector C1 — Outcome Reports (atlassian:document)
// ---------------------------------------------------------------------------

function connectorBody(event: unknown): AnyRecord {
  if (!isRecord(event)) return {};
  if (isRecord(event.body)) return event.body;
  return event;
}

/**
 * C1 has no admin form: the connection id arrives here. We store it so verdict write-backs can use it.
 * On DELETED we clear it; Teamwork Graph itself removes the documents associated with the connection.
 */
export async function onOutcomeReportsConnectionChange(event: unknown) {
  const body = connectorBody(event);
  const action = asString(body.action).toUpperCase();
  const connectionId = asString(body.connectionId);
  if (!connectionId) throw new Error('onConnectionChange payload is missing connectionId.');
  const current = await loadSettings();
  if (action === 'DELETED') {
    if (current.connectionIds.outcomeReports === connectionId) {
      await saveSettings({ connectionIds: { ...current.connectionIds, outcomeReports: '' } });
    }
    return { statusCode: 200 };
  }
  await saveSettings({ connectionIds: { ...current.connectionIds, outcomeReports: connectionId } });
  try {
    const ctx = await appCtx('afterward:connector');
    await audit(ctx, 'connector_connected', `connector:outcome-reports:${connectionId}`, `Connection "${asString(body.name) || 'Outcome Reports'}" is ${action || 'CREATED'}. Outcome reports will be written for closed verdicts that have at least one Jira reader.`);
  } catch {
    // The connection id is saved; audit is best-effort.
  }
  return { statusCode: 200 };
}

// ---------------------------------------------------------------------------
// Connector C2 — PostHog flags (atlassian:feature-flag)
// ---------------------------------------------------------------------------

/** Called by the connector admin form before the connection is created. Throws Error(message) when invalid. */
export async function validatePostHogConnectionHandler(event: unknown) {
  const body = connectorBody(event);
  const config = (isRecord(body.configProperties) ? body.configProperties : body) as Record<string, unknown>;
  const host = asString(config.host) || 'https://us.posthog.com';
  const projectId = asString(config.projectId);
  const apiKey = asString(config.apiKey);
  const result = await validatePostHogConnection({ host, projectId, apiKey }, forgeFetch());
  if (!result.ok) throw new Error(result.detail || 'PostHog connection could not be validated.');
  return { statusCode: 200 };
}

/** Store the PostHog connection details from the connector form and start a flag sync. */
export async function onPostHogFlagsConnectionChange(event: unknown) {
  const body = connectorBody(event);
  const action = asString(body.action).toUpperCase();
  const connectionId = asString(body.connectionId);
  if (!connectionId) throw new Error('onConnectionChange payload is missing connectionId.');
  const current = await loadSettings();
  if (action === 'DELETED') {
    if (current.connectionIds.posthogFlags === connectionId) {
      await saveSettings({ connectionIds: { ...current.connectionIds, posthogFlags: '' } });
    }
    return { statusCode: 200 };
  }
  const config = isRecord(body.configProperties) ? body.configProperties : {};
  const host = asString(config.host);
  const projectId = asString(config.projectId);
  const apiKey = asString(config.apiKey);
  const patch: Record<string, unknown> = { connectionIds: { ...current.connectionIds, posthogFlags: connectionId } };
  if (host) patch.posthogHost = host.replace(/\/+$/, '');
  if (projectId) patch.posthogProjectId = projectId;
  if (apiKey) await setPostHogApiKey(apiKey);
  const saved = await saveSettings(patch);
  try {
    const ctx = await appCtx('afterward:connector');
    await audit(ctx, 'connector_connected', `connector:posthog-flags:${connectionId}`, `Connection "${asString(body.name) || 'PostHog flags'}" is ${action || 'CREATED'}.`);
    if (saved.posthogConfigured) {
      await ctx.enqueue('afterward-posthog-sync', { requestedBy: 'afterward:connector' });
    }
  } catch {
    // Sync can also be started from the admin page.
  }
  return { statusCode: 200 };
}

// ---------------------------------------------------------------------------
// Pre-uninstall: delete everything Afterward stored or wrote.
// ---------------------------------------------------------------------------

export async function preUninstall() {
  const ctx = await appCtx('afterward:pre-uninstall');
  const settings = await loadSettings().catch(() => null);
  // 1. Teamwork Graph objects written through our connectors (best-effort; Graph may already be detached).
  if (settings) {
    try {
      const c1 = settings.connectionIds.outcomeReports;
      if (c1) {
        const closed = (await ctx.store.listBets({ status: 'closed' })).map((b) => outcomeReportExternalId(b.id));
        if (closed.length) {
          await ctx.graph.deleteObjects({ objectType: 'atlassian:document', externalIds: closed, connectionId: c1 }).catch(() => undefined);
        }
      }
      const c2 = settings.connectionIds.posthogFlags;
      if (c2) {
        const links = await loadFlagLinks().catch(() => []);
        const ids = [...new Set(links.map((l) => flagExternalId(settings.posthogProjectId, l.flagKey)))];
        if (ids.length) {
          await ctx.graph.deleteObjects({ objectType: FEATURE_FLAG_OBJECT_TYPE, externalIds: ids, connectionId: c2 }).catch(() => undefined);
        }
      }
    } catch {
      // Continue to delete local data no matter what the graph says.
    }
  }
  // 2. Forge SQL rows (bets, series, verdicts, confounders, audit, jobs, metrics, measurements).
  try {
    await ctx.store.deleteAllData();
  } catch {
    // Best-effort: Forge removes installation storage on uninstall as well.
  }
  // 3. KVS settings, secrets, flag links, graph health snapshot.
  await deleteAllSettings();
}

export type { Ctx };
