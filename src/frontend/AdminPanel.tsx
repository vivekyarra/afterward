import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from './api';
import type { AdminState, GraphHealthReport, Settings } from './types';
import { dateTime } from './format';

function HealthBadge({ overall }: { overall: GraphHealthReport['overall'] }) {
  const tone = overall === 'live' ? 'good' : overall === 'partial' ? 'warn' : 'neutral';
  const label =
    overall === 'live'
      ? 'Every edge live'
      : overall === 'partial'
        ? 'Partially live'
        : overall === 'empty'
          ? 'No graph links found yet'
          : 'Not probed yet';
  return <span className={`aw-badge aw-badge-${tone}`}>{label}</span>;
}

function GraphHealth({
  report,
  queries,
  onRefresh,
  refreshing,
}: {
  report: GraphHealthReport | null;
  queries: Settings['queryKeys'];
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return (
    <section className="aw-card" aria-label="Graph Health">
      <div className="aw-row aw-row-between">
        <div>
          <h2>Graph Health</h2>
          <p className="aw-muted">
            Which Teamwork Graph links exist on this site, which scopes are missing, and what would raise verdict
            confidence.
          </p>
        </div>
        <div className="aw-actions aw-actions-tight">
          {report && <HealthBadge overall={report.overall} />}
          <button type="button" className="aw-btn" onClick={onRefresh} disabled={refreshing}>
            {refreshing ? 'Probing…' : 'Refresh Graph Health'}
          </button>
        </div>
      </div>

      {!report ? (
        <p className="aw-muted">
          Graph Health has not been checked yet. Select <strong>Refresh Graph Health</strong> to probe the graph with
          real queries. Missing scopes return empty results, not errors, so this page is the honest check.
        </p>
      ) : (
        <>
          <p className="aw-muted aw-small">
            Checked {dateTime(report.checkedAt)}. Queries registered: Q1 {report.queriesConfigured.q1 ? 'yes' : 'no'} ·
            Q2 {report.queriesConfigured.q2 ? 'yes' : 'no'} · Q3 {report.queriesConfigured.q3 ? 'yes' : 'no'}. Connectors:
            Outcome Reports {report.connectors.outcomeReports ? 'connected' : 'not connected'} · PostHog flags{' '}
            {report.connectors.posthogFlags ? 'connected' : 'not connected'}.
          </p>
          <div className="aw-topaction">
            <strong>Top action: {report.topAction.title}.</strong> {report.topAction.detail}
          </div>
          <table className="aw-table aw-health-table">
            <thead>
              <tr>
                <th scope="col">Edge</th>
                <th scope="col">Status</th>
                <th scope="col">Count</th>
                <th scope="col">Scopes read</th>
                <th scope="col">What is lost without it</th>
              </tr>
            </thead>
            <tbody>
              {report.edges.map((e) => (
                <tr key={e.key}>
                  <td>{e.label}</td>
                  <td>
                    <span className={`aw-badge ${e.present ? 'aw-badge-good' : 'aw-badge-warn'}`}>
                      {e.present ? 'Live' : 'Missing'}
                    </span>
                  </td>
                  <td>{e.count}</td>
                  <td>
                    <code className="aw-code">{e.scopes.join(', ')}</code>
                  </td>
                  <td>{e.present ? '—' : e.impact}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report.missingScopes.length > 0 && (
            <div className="aw-warnbox">
              <strong>Missing or unauthorized scopes:</strong> <code>{report.missingScopes.join(', ')}</code>. Add them
              in the Developer Console, deploy, and re-check. Until then the affected reads fall back to Jira REST and
              verdict confidence is lowered, with the reason on the card.
            </div>
          )}
          {report.probedEpics.length > 0 && (
            <p className="aw-muted aw-small">
              Probed epics:{' '}
              {report.probedEpics
                .map((p) => `${p.epicKey} (${p.footprintSource === 'graph' ? 'graph' : 'REST fallback'})`)
                .join(', ')}
              .
            </p>
          )}
          {report.notes.length > 0 && (
            <ul className="aw-list aw-small aw-muted">
              {report.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {(!queries.q1 || !queries.q2 || !queries.q3) && (
            <p className="aw-muted aw-small">
              Query keys missing: register <code>graph/queries/*.cypher</code> in the Teamwork Graph Labs Query Builder
              and paste the returned keys below. Graph reads fall back to Jira REST until then.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** "connector_connected" -> "Connector connected". */
function plainAction(action: string): string {
  const words = action.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function AdminPanel({ siteUrl: _siteUrl }: { siteUrl: string | null }) {
  const [state, setState] = useState<AdminState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [form, setForm] = useState<Settings | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const pollRef = useRef<number | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const s = await invoke<AdminState>('getAdminState');
      setState(s);
      setError(null);
      if (!silent) setForm(s.settings);
      return s;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll job progress while an import/backfill is queued or running.
  useEffect(() => {
    const active = state?.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!active) return;
    const id = window.setInterval(() => {
      void invoke<{ jobs: AdminState['jobs'] }>('getJobs')
        .then((res) => setState((prev) => (prev ? { ...prev, jobs: res.jobs } : prev)))
        .catch(() => undefined);
    }, 5000);
    pollRef.current = id;
    return () => window.clearInterval(id);
  }, [state?.jobs]);

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setForm((f) => (f ? { ...f, [key]: value } : f));
  };

  const run = async (kind: string, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const onSave = () =>
    run('save', async () => {
      if (!form) return;
      const patch = {
        posthogHost: form.posthogHost,
        posthogProjectId: form.posthogProjectId,
        queryKeys: form.queryKeys,
        autoAcceptBuiltin: form.autoAcceptBuiltin,
        csatFieldId: form.csatFieldId,
        ttrFieldId: form.ttrFieldId,
        apacheProjectKey: form.apacheProjectKey,
        publicLedgerUrl: form.publicLedgerUrl,
        historyMargin: form.historyMargin,
      };
      const payload: Record<string, unknown> = { patch };
      if (apiKey.trim()) payload.apiKey = apiKey.trim();
      const next = await invoke<AdminState>('saveSettings', payload);
      setState(next);
      setForm(next.settings);
      setApiKey('');
      setNotice('Settings saved.');
    });

  const onClearKey = () =>
    run('clearKey', async () => {
      const next = await invoke<AdminState>('saveSettings', { apiKey: '' });
      setState(next);
      setForm(next.settings);
      setApiKey('');
      setNotice('Stored PostHog API key removed.');
    });

  const onTest = () =>
    run('test', async () => {
      if (!form) return;
      setTestResult(null);
      const res = await invoke<{ ok: boolean; detail: string }>('testPostHog', {
        host: form.posthogHost,
        projectId: form.posthogProjectId,
        apiKey: apiKey.trim() || undefined,
      });
      setTestResult(res);
    });

  const onRefreshHealth = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await invoke<{ graphHealth: GraphHealthReport }>('refreshGraphHealth');
      setState((prev) => (prev ? { ...prev, graphHealth: res.graphHealth } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const onBackfill = () =>
    run('backfill', async () => {
      await invoke('startBackfill', { projectKeys: [], months: 9 });
      setNotice('Release-history backfill queued. Progress appears below and continues in the background.');
      await load(true);
    });

  const onPublicDataset = () =>
    run('public-dataset', async () => {
      await invoke('startPublicDatasetImport');
      setNotice('Public Jira Dataset import queued (real public Jira history, read-only). It runs in the background; progress appears below.');
      await load(true);
    });

  const onApache = () =>
    run('apache', async () => {
      const projectKey = (form?.apacheProjectKey || state?.settings.apacheProjectKey || 'SPARK').toUpperCase();
      await invoke('startApacheImport', { projectKey });
      setNotice(`Apache public Jira import queued for ${projectKey} (live public REST, legacy option). It runs in the background; progress appears below.`);
      await load(true);
    });

  const onSyncFlags = () =>
    run('sync', async () => {
      await invoke('syncFlags');
      setNotice('PostHog flag sync queued. Progress appears below.');
      await load(true);
    });

  const onDeleteImported = () => {
    if (!window.confirm('Delete all imported public history (The Public Jira Dataset and Apache) and backfilled bets from this site? Live bets on Jira epics are not affected.')) return;
    void run('deleteImported', async () => {
      const res = await invoke<{ deleted: number }>('deleteImportedData', { confirm: true });
      setNotice(`Deleted ${res.deleted} imported bet(s).`);
      await load(true);
    });
  };

  if (loading && !state) {
    return (
      <div className="aw-root aw-page aw-loading" role="status">
        <span className="aw-spinner" aria-hidden="true" /> Loading Afterward settings…
      </div>
    );
  }
  if (!state) {
    return (
      <div className="aw-root aw-page">
        <div className="aw-error" role="alert">
          <strong>Afterward settings could not be loaded.</strong> {error ?? 'Unknown error.'}
          <div>
            <button type="button" className="aw-btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  const admin = state.isAdmin;
  const f = form ?? state.settings;
  const s = state.settings;
  return (
    <div className="aw-root aw-page">
      <header className="aw-page-header">
        <div>
          <p className="aw-eyebrow">Afterward · Settings</p>
          <h1>Settings &amp; Graph Health</h1>
          <p className="aw-muted">
            {admin
              ? 'Changes here affect this whole Jira site. Graph reads, connectors and imports use only real site data.'
              : 'You can view this page, but only a Jira site admin can change settings, start imports or probe the graph.'}
          </p>
        </div>
        <button type="button" className="aw-btn" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Reload'}
        </button>
      </header>

      {notice && (
        <div className="aw-notice" role="status">
          {notice}
        </div>
      )}
      {error && (
        <div className="aw-error" role="alert">
          {error}
        </div>
      )}

      {!admin && (
        <div className="aw-warnbox" role="note">
          Signed in as {state.actor ?? 'a Jira user'} without site-admin permission. Settings are read-only.
        </div>
      )}

      <section className="aw-card" aria-label="Connectors and graph">
        <h2>What is connected</h2>
        <dl className="aw-facts">
          <div>
            <dt>PostHog</dt>
            <dd>{s.posthogConfigured ? 'Configured' : 'Not configured (built-in Jira metrics still work)'}</dd>
          </div>
          <div>
            <dt>Outcome Reports connector</dt>
            <dd>{s.connectionIds.outcomeReports ? 'Connected' : 'Not connected'}</dd>
          </div>
          <div>
            <dt>PostHog flags connector</dt>
            <dd>{s.connectionIds.posthogFlags ? 'Connected' : 'Not connected'}</dd>
          </div>
          <div>
            <dt>Bets on this site</dt>
            <dd>
              {state.counts.site} live · {state.counts.backfilled} backfilled from this site ·{' '}
              {state.counts.importedPublicDataset} Public Jira Dataset (read-only) · {state.counts.importedApache} Apache
              public (read-only)
            </dd>
          </div>
        </dl>
      </section>

      <form
        className="aw-card aw-settings"
        aria-label="Settings"
        onSubmit={(e) => {
          e.preventDefault();
          void onSave();
        }}
      >
        <h2>Settings</h2>

        <fieldset disabled={!admin || busy !== null}>
          <legend>PostHog (the only external metric source)</legend>
          <p className="aw-muted aw-small">
            Optional. Built-in Jira metrics need no keys and make no external requests. The host must be{' '}
            <code>https://us.posthog.com</code> or <code>https://eu.posthog.com</code> in this build.
          </p>
          <div className="aw-form-grid">
            <label className="aw-field" htmlFor="aw-ph-host">
              <span>PostHog host</span>
              <input id="aw-ph-host" type="url" value={f.posthogHost} onChange={(e) => update('posthogHost', e.target.value)} placeholder="https://us.posthog.com" />
            </label>
            <label className="aw-field" htmlFor="aw-ph-project">
              <span>Project id</span>
              <input id="aw-ph-project" type="text" value={f.posthogProjectId} onChange={(e) => update('posthogProjectId', e.target.value)} />
            </label>
            <label className="aw-field" htmlFor="aw-ph-key">
              <span>Personal API key {s.posthogConfigured ? '(stored — leave blank to keep)' : ''}</span>
              <input
                id="aw-ph-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={s.posthogConfigured ? '•••••••••••• (write-only)' : 'phx_…'}
              />
            </label>
          </div>
          <div className="aw-actions">
            <button type="button" className="aw-btn" onClick={() => void onTest()} disabled={busy !== null}>
              {busy === 'test' ? 'Testing…' : 'Test PostHog connection'}
            </button>
            {s.posthogConfigured && (
              <button type="button" className="aw-btn" onClick={() => void onClearKey()} disabled={busy !== null}>
                Remove stored key
              </button>
            )}
            {testResult && (
              <span className={testResult.ok ? 'aw-ok-text' : 'aw-error-text'} role="status">
                {testResult.detail}
              </span>
            )}
          </div>
        </fieldset>

        <fieldset disabled={!admin || busy !== null}>
          <legend>Teamwork Graph query keys</legend>
          <p className="aw-muted aw-small">
            These are filled in for you. Change them only if you run your own copy of Afterward with its own registered
            queries.
          </p>
          <div className="aw-form-grid aw-form-grid-3">
            <label className="aw-field" htmlFor="aw-q1">
              <span>Q1 · Change footprint key</span>
              <input id="aw-q1" type="text" value={f.queryKeys.q1} onChange={(e) => update('queryKeys', { ...f.queryKeys, q1: e.target.value })} />
            </label>
            <label className="aw-field" htmlFor="aw-q2">
              <span>Q2 · Confounder sweep key</span>
              <input id="aw-q2" type="text" value={f.queryKeys.q2} onChange={(e) => update('queryKeys', { ...f.queryKeys, q2: e.target.value })} />
            </label>
            <label className="aw-field" htmlFor="aw-q3">
              <span>Q3 · Who cares key</span>
              <input id="aw-q3" type="text" value={f.queryKeys.q3} onChange={(e) => update('queryKeys', { ...f.queryKeys, q3: e.target.value })} />
            </label>
          </div>
          <p className="aw-muted aw-small">
            Connection ids (managed by the connector install flows): Outcome Reports{' '}
            <code>{s.connectionIds.outcomeReports || 'not connected'}</code> · PostHog flags{' '}
            <code>{s.connectionIds.posthogFlags || 'not connected'}</code>.
          </p>
        </fieldset>

        <fieldset disabled={!admin || busy !== null}>
          <legend>Measurement defaults</legend>
          <label className="aw-check" htmlFor="aw-auto-accept">
            <input
              id="aw-auto-accept"
              type="checkbox"
              checked={f.autoAcceptBuiltin}
              onChange={(e) => update('autoAcceptBuiltin', e.target.checked)}
            />
            <span>Auto-accept drafts that use a built-in Jira metric and pass the measurability check</span>
          </label>
          <p className="aw-muted aw-small">
            PostHog-metric bets always wait for a human to accept. Refused bets are never auto-accepted.
          </p>
          <div className="aw-form-grid">
            <label className="aw-field" htmlFor="aw-csat">
              <span>CSAT custom field id (optional)</span>
              <input id="aw-csat" type="text" value={f.csatFieldId} onChange={(e) => update('csatFieldId', e.target.value)} placeholder="customfield_10042" />
            </label>
            <label className="aw-field" htmlFor="aw-ttr">
              <span>Time-to-resolution field id (optional)</span>
              <input id="aw-ttr" type="text" value={f.ttrFieldId} onChange={(e) => update('ttrFieldId', e.target.value)} placeholder="customfield_10043" />
            </label>
            <label className="aw-field" htmlFor="aw-apache">
              <span>Apache project key (legacy live-REST history option)</span>
              <input id="aw-apache" type="text" value={f.apacheProjectKey} onChange={(e) => update('apacheProjectKey', e.target.value)} placeholder="SPARK" />
            </label>
            <label className="aw-field" htmlFor="aw-public-ledger">
              <span>Public Ledger URL (optional)</span>
              <input id="aw-public-ledger" type="url" value={f.publicLedgerUrl} onChange={(e) => update('publicLedgerUrl', e.target.value)} placeholder="https://…" />
            </label>
            <label className="aw-field" htmlFor="aw-history-margin">
              <span>Guardrail margin for past releases (%)</span>
              <input
                id="aw-history-margin"
                type="number"
                min={1}
                max={200}
                step={1}
                value={Math.round(f.historyMargin * 100)}
                onChange={(e) => update('historyMargin', Math.max(0.01, Math.min(2, Number(e.target.value) / 100)))}
              />
            </label>
          </div>
          <p className="aw-muted aw-small">
            The one stated rule for releases nobody bet on: “A release should not raise bug reports by more
            than {Math.round(f.historyMargin * 100)}%.” This is an admin setting, not a per-release choice.
          </p>
        </fieldset>

        <div className="aw-actions">
          <button type="submit" className="aw-btn aw-btn-primary" disabled={!admin || busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save settings'}
          </button>
          {error && (
            <span className="aw-error" role="alert">
              {error}
            </span>
          )}
          {notice && <span role="status">{notice}</span>}
        </div>
      </form>

      <GraphHealth report={state.graphHealth} queries={s.queryKeys} onRefresh={() => void onRefreshHealth()} refreshing={refreshing} />

      <section className="aw-card" aria-label="Imports and jobs">
        <h2>Backfill &amp; data</h2>
        <p className="aw-muted">
          Imports run in the background queue and use real data only: this site's released Jira versions, or real public
          Jira history from <strong>The Public Jira Dataset</strong> (Montgomery, Lüders &amp; Maalej, MSR 2022;{' '}
          <a href="https://zenodo.org/records/15719919" target="_blank" rel="noreferrer">
            Zenodo record 15719919
          </a>
          ; CC BY 4.0). The dataset import uses Atlassian's own public Jira Server/Data Center projects (JRASERVER,
          CONFSERVER) with numbered releases, falling back to Minecraft MC only if those checks fail. It shows the full
          honest Ledger (misses included), never shows stock price or revenue next to a release, and never implies any
          company endorses Afterward. No simulated data is ever generated.
        </p>
        <div className="aw-actions">
          <button type="button" className="aw-btn aw-btn-primary" onClick={() => void onPublicDataset()} disabled={!admin || busy !== null}>
            {busy === 'public-dataset' ? 'Queueing…' : 'Attach real public history (The Public Jira Dataset)'}
          </button>
          <button type="button" className="aw-btn" onClick={() => void onBackfill()} disabled={!admin || busy !== null}>
            {busy === 'backfill' ? 'Queueing…' : 'Backfill this site’s release history (9 months)'}
          </button>
          <button type="button" className="aw-btn" onClick={() => void onApache()} disabled={!admin || busy !== null}>
            {busy === 'apache' ? 'Queueing…' : `Import legacy Apache history (${(f.apacheProjectKey || 'SPARK').toUpperCase()})`}
          </button>
          <button type="button" className="aw-btn" onClick={() => void onSyncFlags()} disabled={!admin || busy !== null || !s.posthogConfigured}>
            {busy === 'sync' ? 'Queueing…' : 'Sync PostHog flags to the graph'}
          </button>
          {state.counts.importedPublicDataset + state.counts.importedApache + state.counts.backfilled > 0 && (
            <button type="button" className="aw-btn aw-btn-danger" onClick={onDeleteImported} disabled={!admin || busy !== null}>
              {busy === 'deleteImported' ? 'Deleting…' : 'Delete imported history'}
            </button>
          )}
        </div>

        {state.jobs.length === 0 ? (
          <p className="aw-muted">No import or measurement jobs have run yet.</p>
        ) : (
          <table className="aw-table aw-jobs-table">
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Status</th>
                <th scope="col">Progress</th>
                <th scope="col">Results</th>
                <th scope="col">Updated</th>
              </tr>
            </thead>
            <tbody>
              {state.jobs.map((j) => (
                <tr key={j.id}>
                  <td>
                    <div>{j.label}</div>
                    <code className="aw-code aw-small">{j.id}</code>
                    {j.note && <div className="aw-muted aw-small">{j.note}</div>}
                  </td>
                  <td>
                    <span className={`aw-badge ${j.status === 'done' ? 'aw-badge-good' : j.status === 'failed' ? 'aw-badge-bad' : 'aw-badge-info'}`}>
                      {j.status}
                    </span>
                  </td>
                  <td>
                    {j.done}/{j.total}
                    <div className="aw-progressbar" aria-hidden="true">
                      <span style={{ width: `${j.total > 0 ? Math.min(100, Math.round((j.done / j.total) * 100)) : 0}%` }} />
                    </div>
                  </td>
                  <td>
                    {j.measured} measured · {j.skipped} skipped
                    {Object.keys(j.byVerdict).length > 0 && (
                      <div className="aw-muted aw-small">
                        {Object.entries(j.byVerdict)
                          .map(([k, v]) => `${k}: ${v}`)
                          .join(' · ')}
                      </div>
                    )}
                    {j.error && <div className="aw-error-text aw-small">{j.error}</div>}
                    {j.errors.slice(0, 3).map((e) => (
                      <div key={e} className="aw-muted aw-small">
                        {e}
                      </div>
                    ))}
                  </td>
                  <td className="aw-small">{dateTime(j.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="aw-card" aria-label="Audit log">
        <h2>Audit log</h2>
        {state.audit.length === 0 ? (
          <p className="aw-muted">No audit entries yet.</p>
        ) : (
          <div className="aw-table-wrap">
            <table className="aw-table aw-audit">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">What happened</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {state.audit.map((a, i) => (
                  <tr key={`${a.at}-${i}`}>
                    <td className="aw-small aw-nowrap">{dateTime(a.at)}</td>
                    <td className="aw-small aw-nowrap">{a.actor.startsWith('afterward') ? 'Afterward' : 'A Jira user'}</td>
                    <td className="aw-small" title={a.target}>
                      {plainAction(a.action)}
                    </td>
                    <td className="aw-small aw-break">{a.detail ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
