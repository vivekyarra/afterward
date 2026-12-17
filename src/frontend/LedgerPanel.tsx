import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { invoke } from './api';
import type { LedgerRow, LedgerView } from './types';
import { methodLabel, day, deltaLabel, originLabel, pct, releaseName, scopeLabel, startLabel, verdictTone } from './format';

interface Props {
  projectKey: string;
  siteUrl: string | null;
}

function RowDetail({ row }: { row: LedgerRow }) {
  const v = row.verdict;
  const bet = row.bet;
  return (
    <div className="aw-ledger-detail">
      <p className="aw-muted">{bet.draftRationale}</p>
      {!v ? (
        <>
          {bet.refusal && (
            <p>
              <strong>Refused:</strong> {bet.refusal}
            </p>
          )}
          {bet.progress && bet.status === 'measuring' && (
            <p>
              Day {bet.progress.day}/{bet.progress.windowDays}
              {bet.progress.effect !== null ? `, trending ${pct(bet.progress.effect)}` : ''}.
            </p>
          )}
          {bet.windowFrom && bet.windowTo && (
            <p className="aw-muted">
              Window {day(bet.windowFrom)} – {day(bet.windowTo)}. A verdict appears only after the window closes in real time.
            </p>
          )}
        </>
      ) : (
        <>
          <p className="aw-lead">{v.explanation}</p>
          <p className="aw-why">
            <strong>Why {v.grade}:</strong> {v.gradeReason}
          </p>
          <dl className="aw-facts">
            <div>
              <dt>Effect</dt>
              <dd>{v.effect === null ? 'Not estimated' : pct(v.effect)}</dd>
            </div>
            <div>
              <dt>90% interval</dt>
              <dd>{v.lo === null || v.hi === null ? 'Not estimated' : `${pct(v.lo)} to ${pct(v.hi)}`}</dd>
            </div>
            <div>
              <dt>Method</dt>
              <dd>{methodLabel(v.method)}</dd>
            </div>
            <div>
              <dt>Go-live</dt>
              <dd>
                {day(v.goLiveAt)} ({startLabel(v.goLivePrecision)})
              </dd>
            </div>
            <div>
              <dt>Baseline → window</dt>
              <dd>
                {day(v.baselineFrom)} – {day(v.baselineTo)} → {day(v.windowFrom)} – {day(v.windowTo)}
              </dd>
            </div>
            <div>
              <dt>Observed vs counterfactual</dt>
              <dd>
                {v.observedTotal.toFixed(2)} vs {v.counterfactualTotal.toFixed(2)}
              </dd>
            </div>
          </dl>
          {v.confounders.length > 0 && (
            <div className="aw-subsection">
              <h4>Confounders ({v.confounders.length})</h4>
              <ul className="aw-list">
                {v.confounders.map((c) => (
                  <li key={c.ref}>
                    {c.url ? (
                      <a href={c.url} target="_blank" rel="noreferrer">
                        {c.title}
                      </a>
                    ) : (
                      c.title
                    )}{' '}
                    <span className="aw-muted">
                      [{c.kind}] {day(c.at)} · score {c.score.toFixed(2)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {v.cohort.used && (
            <p className="aw-muted">
              Flag cohort used: {v.cohort.detail}
              {v.cohort.effect !== null ? ` Effect ${pct(v.cohort.effect)}.` : ''}
            </p>
          )}
          {row.nextStep && (
            <p>
              <strong>Next step:</strong> {row.nextStep.title}
              {row.nextStep.approved ? ' (approved)' : ' (proposed, not executed)'}. {row.nextStep.detail}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function LedgerPanel({ projectKey, siteUrl }: Props) {
  const [months, setMonths] = useState(6);
  const [allProjects, setAllProjects] = useState(false);
  const [data, setData] = useState<LedgerView | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const view = await invoke<LedgerView>('getLedger', { projectKey, months, allProjects });
      setData(view);
      setIsAdmin(view.isAdmin);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectKey, months, allProjects]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deleteImported = async () => {
    if (!window.confirm('Delete all imported public history (The Public Jira Dataset and Apache) and backfilled bets from this site? Live bets on Jira epics are not affected.')) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await invoke<{ deleted: number }>('deleteImportedData', { confirm: true });
      setNotice(`Deleted ${res.deleted} imported bet(s).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="aw-root aw-page aw-loading" role="status">
        <span className="aw-spinner" aria-hidden="true" /> Loading the Outcome Ledger…
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="aw-root aw-page">
        <div className="aw-error" role="alert">
          <strong>Afterward could not load the Outcome Ledger.</strong> {error}
          <div>
            <button type="button" className="aw-btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const s = data.summary;
  return (
    <div className="aw-root aw-page">
      <header className="aw-page-header">
        <div>
          <p className="aw-eyebrow">Afterward · Outcome Ledger</p>
          <h1>{data.scope === 'all' ? 'All projects' : data.projectName ?? data.projectKey}</h1>
          <p className="aw-summary" aria-live="polite">
            {data.header || s.headline}
          </p>
          {s.measured > 0 && (
            <p className="aw-muted aw-small">
              Learning rate is the share of measured bets with a decisive verdict (worked or didn't). Open bets:{' '}
              {s.open} · drafts: {s.drafts} · refused: {s.refused}. Showing verdicts closed since {day(s.fromDay)}.
            </p>
          )}
        </div>
        <div className="aw-toolbar">
          <label className="aw-field aw-field-inline" htmlFor="aw-months">
            <span>Period</span>
            <select id="aw-months" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
              <option value={3}>Last 3 months</option>
              <option value={6}>Last 6 months</option>
              <option value={9}>Last 9 months</option>
              <option value={12}>Last 12 months</option>
              <option value={24}>Last 24 months</option>
            </select>
          </label>
          {isAdmin && (
            <label className="aw-check" htmlFor="aw-all-projects">
              <input
                id="aw-all-projects"
                type="checkbox"
                checked={allProjects}
                onChange={(e) => setAllProjects(e.target.checked)}
              />
              <span>All projects (site admin)</span>
            </label>
          )}
          <button type="button" className="aw-btn" onClick={() => void load()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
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

      {s.measured === 0 && data.history.total > 0 ? (
        <section className="aw-metrics" aria-label="Past releases summary">
          <div>
            <span className="aw-metric-num">{data.history.total}</span>
            <span className="aw-metric-label">past releases measured</span>
          </div>
          <div>
            <span className="aw-metric-num aw-good-text">{data.history.withinGuardrail}</span>
            <span className="aw-metric-label">within guardrail</span>
          </div>
          <div>
            <span className="aw-metric-num aw-warn-text">{data.history.raisedBugReports}</span>
            <span className="aw-metric-label">raised bug reports</span>
          </div>
          <div>
            <span className="aw-metric-num">{data.history.cantTell}</span>
            <span className="aw-metric-label">can't tell</span>
          </div>
        </section>
      ) : (
        <section className="aw-metrics" aria-label="Summary">
          <div>
            <span className="aw-metric-num">{s.measured}</span>
            <span className="aw-metric-label">measured</span>
          </div>
          <div>
            <span className="aw-metric-num aw-good-text">{s.worked}</span>
            <span className="aw-metric-label">worked</span>
          </div>
          <div>
            <span className="aw-metric-num aw-warn-text">{s.didnt}</span>
            <span className="aw-metric-label">didn't</span>
          </div>
          <div>
            <span className="aw-metric-num">{s.cantTell}</span>
            <span className="aw-metric-label">can't tell</span>
          </div>
          <div>
            <span className="aw-metric-num">{s.learningRatePct === null ? '—' : `${s.learningRatePct}%`}</span>
            <span className="aw-metric-label">learning rate</span>
          </div>
        </section>
      )}

      {data.history.average && (
        <section className="aw-card" aria-label="All past releases together">
          <div className="aw-row aw-row-between">
            <h3>All {data.history.average.releases} releases together</h3>
            <span className={`aw-badge aw-badge-${verdictTone(data.history.average.verdict)}`}>{data.history.average.verdict}</span>
          </div>
          <p className="aw-lead">
            Bug reports in the four weeks after a release averaged <strong>{pct(data.history.average.effect)}</strong> against
            the forecast (90% range {pct(data.history.average.lo)} to {pct(data.history.average.hi)}).
          </p>
          <p className="aw-muted aw-small">One release is often too small to judge alone. Together they give a clear answer.</p>
        </section>
      )}

      {data.rows.length === 0 ? (
        <section className="aw-card aw-empty">
          <h3>No results yet</h3>
          <p>
            No bets or verdicts exist for this {data.scope === 'all' ? 'site' : 'project'} in the selected period. Draft a
            bet on an epic to start measuring, or backfill past releases from Afterward admin settings.
          </p>
        </section>
      ) : (
        <section className="aw-card aw-table-wrap" aria-label="Bets and verdicts">
          <LedgerTable rows={data.rows} expanded={expanded} onToggle={toggle} firstColumn="Epic" />
        </section>
      )}

      {data.historyRows.length > 0 && (
        <section className="aw-card aw-table-wrap" aria-label="Past releases">
          <LedgerTable rows={data.historyRows} expanded={expanded} onToggle={toggle} firstColumn="Past release" />
        </section>
      )}

      {data.importedProjects.length > 0 && (
        <section className="aw-card aw-imported" aria-label="Imported public data">
          <div className="aw-row aw-row-between">
            <div>
              <h3>Real public Jira history (read-only)</h3>
              <p className="aw-muted">
                {data.history.total > 0 ? `${data.history.headline}. ` : ''}
                These releases were not bet on, so their intent is unknown and they are never scored Hit or Miss. One
                stated rule is used instead: a release should not raise bug reports by more than 25%. <strong>Within
                guardrail</strong> means the whole rise stayed below that line; <strong>Raised bug reports</strong> means
                it rose past it with the interval excluding zero; <strong>Can't tell</strong> means the data, an
                overlapping release, or a known holiday effect could not settle it. Kept separate from this site's bets
                and never included in the summary above. No stock price or revenue is shown next to a release, and no
                company endorses Afterward.
              </p>
              <p className="aw-muted aw-small">{data.attribution}</p>
            </div>
            {isAdmin && (
              <button type="button" className="aw-btn aw-btn-danger" onClick={() => void deleteImported()} disabled={busy}>
                {busy ? 'Deleting…' : 'Delete imported public data'}
              </button>
            )}
          </div>
          <ul className="aw-list">
            {data.importedProjects.map((p) => (
              <li key={p.projectKey}>
                {p.label}
                {p.source === 'public-dataset' ? ' — The Public Jira Dataset (CC BY 4.0)' : ' — Apache public Jira (legacy import)'} —{' '}
                {p.count} bet(s), {p.measured} measured
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.scope === 'project' && siteUrl && (
        <p className="aw-muted aw-small">
          Every verdict links to a real Jira epic on this site. Open the epic to see the full bet and next step.
        </p>
      )}
    </div>
  );
}

function FragmentRow({
  open,
  onToggle,
  summary,
  detail,
}: {
  open: boolean;
  onToggle: () => void;
  summary: ReactNode;
  detail: ReactNode;
}) {
  return (
    <>
      <tr className="aw-row-main" onClick={onToggle}>
        {summary}
      </tr>
      {open && (
        <tr className="aw-row-detail">
          <td colSpan={6}>{detail}</td>
        </tr>
      )}
    </>
  );
}

function LedgerTable({
  rows,
  expanded,
  onToggle,
  firstColumn,
}: {
  rows: LedgerRow[];
  expanded: Set<string>;
  onToggle: (id: string) => void;
  firstColumn: string;
}) {
  return (
    <table className="aw-table">
      <thead>
        <tr>
          <th scope="col">{firstColumn}</th>
          <th scope="col">Bet</th>
          <th scope="col">Status / verdict</th>
          <th scope="col">Effect (90% interval)</th>
          <th scope="col">Grade</th>
          <th scope="col">
            <span className="aw-sr-only">Expand</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const b = row.bet;
          const open = expanded.has(b.id);
          const isRelease = releaseName(b.epicKey) !== b.epicKey;
            const origin = isRelease ? null : originLabel(b.origin);
          const verdict = row.verdict;
          return (
            <FragmentRow
              key={b.id}
              open={open}
              onToggle={() => onToggle(b.id)}
              summary={
                <>
                  <td>
                    <div className="aw-epic-key">{releaseName(b.epicKey)}</div>
                    <div className="aw-epic-summary">{isRelease && verdict ? `Released ${day(verdict.goLiveAt)}` : b.epicSummary}</div>
                    {origin && <span className="aw-chip">{origin}</span>}
                  </td>
                  <td>
                    <div>{b.metricName}</div>
                    <div className="aw-muted aw-small">
                      {b.origin === 'site'
                        ? `${deltaLabel(b.direction, b.delta)} within ${b.windowDays} days · ${scopeLabel(b)}`
                        : isRelease
                          ? `Should rise no more than ${Math.round(b.delta * 100)}% in ${b.windowDays} days`
                          : `Guardrail: bug reports should not rise more than ${Math.round(b.delta * 100)}% within ${b.windowDays} days · ${b.scopeType === 'product' ? 'all bug reports of the product' : scopeLabel(b)}`}
                    </div>
                  </td>
                  <td>
                    <span className={`aw-badge aw-badge-${row.badge.tone}`}>{row.badge.label}</span>
                    {b.status === 'measuring' && row.daysOpen !== null && (
                      <div className="aw-muted aw-small">{row.daysOpen === 0 ? 'Window opened today' : `Window opened ${row.daysOpen} day${row.daysOpen === 1 ? '' : 's'} ago`}</div>
                    )}
                  </td>
                  <td>
                    {verdict ? (
                      <>
                        <div>{verdict.effect === null ? 'Not estimated' : pct(verdict.effect)}</div>
                        <div className="aw-muted aw-small">
                          {verdict.lo === null || verdict.hi === null ? '' : `${pct(verdict.lo)} to ${pct(verdict.hi)}`}
                        </div>
                      </>
                    ) : (
                      <span className="aw-muted">—</span>
                    )}
                  </td>
                  <td>
                    {verdict ? (
                      <span className="aw-grade" title={verdict.gradeReason}>
                        {verdict.grade}
                      </span>
                    ) : (
                      <span className="aw-muted">—</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="aw-btn aw-btn-small"
                      aria-expanded={open}
                      aria-label={open ? `Hide details for ${b.epicKey}` : `Show details for ${b.epicKey}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggle(b.id);
                      }}
                    >
                      {open ? 'Hide' : 'Details'}
                    </button>
                  </td>
                </>
              }
              detail={<RowDetail row={row} />}
            />
          );
        })}
      </tbody>
    </table>
  );
}
