import { useCallback, useEffect, useState } from 'react';
import { invoke } from './api';
import type { IssueContextView, MeasurabilityResult, NextStepView } from './types';
import { absPct, day, deltaLabel, originLabel, pct, ratio, scopeLabel, verdictTone } from './format';

interface Props {
  issueKey: string;
  siteUrl: string | null;
}

type Busy = null | 'draft' | 'accept' | 'reject' | 'revise' | 'measure' | 'approve';

function toneClass(tone: string): string {
  return `aw-badge aw-badge-${tone}`;
}

function MetricSelect({
  metrics,
  value,
  onChange,
  id,
}: {
  metrics: { id: string; name: string }[];
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  return (
    <label className="aw-field" htmlFor={id}>
      <span>Metric</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose from the epic (auto)</option>
        {metrics.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function MeasurabilityCard({ result }: { result: MeasurabilityResult }) {
  return (
    <div className={`aw-card aw-measure ${result.measurable ? 'aw-ok' : 'aw-warn'}`}>
      <h4>{result.measurable ? 'Measurable' : 'Not measurable yet'}</h4>
      <p>{result.explanation}</p>
      <dl className="aw-facts">
        <div>
          <dt>Metric</dt>
          <dd>{result.metricName}</dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>
            {deltaLabel(result.direction, result.delta)} within {result.windowDays} days
          </dd>
        </div>
        <div>
          <dt>Minimum detectable effect</dt>
          <dd>{absPct(result.mde)} (80% power)</dd>
        </div>
        <div>
          <dt>Baseline</dt>
          <dd>
            {result.baselineDays > 0 ? <>{result.baselineDays} days, {day(result.baselineFrom)} – {day(result.baselineTo)}</> : 'Planned visitors (no history needed)'}
          </dd>
        </div>
        <div>
          <dt>Volume</dt>
          <dd>{ratio(result.weeklyAverage)} per week</dd>
        </div>
        {result.smallestWindowDays !== null && (
          <div>
            <dt>Smallest window that works</dt>
            <dd>{result.smallestWindowDays} days</dd>
          </div>
        )}
      </dl>
      {result.suggestedAlternative && (
        <p className="aw-suggest">
          Alternative: <strong>{result.suggestedAlternative.metricName}</strong> (minimum detectable effect{' '}
          {absPct(result.suggestedAlternative.mde)}, about {ratio(result.suggestedAlternative.weeklyAverage)} per week).
        </p>
      )}
    </div>
  );
}

function VerdictCard({
  data,
  onApprove,
  busy,
}: {
  data: IssueContextView;
  onApprove: () => void;
  busy: Busy;
}) {
  const v = data.verdict;
  const bet = data.bet;
  if (!v || !bet) return null;
  const readOnly = bet.origin !== 'site';
  return (
    <section className="aw-card aw-verdict" aria-label="Verdict">
      <div className="aw-row aw-row-between">
        <h3>
          <span className={`aw-badge aw-badge-${verdictTone(v.verdict)}`}>{v.verdict}</span> {v.headline}
        </h3>
        <span className="aw-grade" title={v.gradeReason}>
          Confidence {v.grade}
        </span>
      </div>
      <p className="aw-lead">{v.explanation}</p>
      <p className="aw-why">
        <strong>Why {v.grade}:</strong> {v.gradeReason}
      </p>
      <dl className="aw-facts">
        <div>
          <dt>Effect over the window</dt>
          <dd>{v.effect === null ? 'Not estimated' : pct(v.effect)}</dd>
        </div>
        <div>
          <dt>90% interval</dt>
          <dd>
            {v.lo === null || v.hi === null ? 'Not estimated' : `${pct(v.lo)} to ${pct(v.hi)}`}
          </dd>
        </div>
        <div>
          <dt>Method</dt>
          <dd>{v.method}</dd>
        </div>
        <div>
          <dt>Go-live</dt>
          <dd>
            {day(v.goLiveAt)} ({v.goLivePrecision === 'deployment' ? 'production deployment' : 'release date'})
          </dd>
        </div>
        <div>
          <dt>Window</dt>
          <dd>
            {day(v.windowFrom)} – {day(v.windowTo)} ({v.windowDays} days)
          </dd>
        </div>
        <div>
          <dt>Baseline</dt>
          <dd>
            {day(v.baselineFrom)} – {day(v.baselineTo)} ({v.baselineDays} days)
          </dd>
        </div>
        <div>
          <dt>Observed vs counterfactual</dt>
          <dd>
            {ratio(v.observedTotal, 2)} vs {ratio(v.counterfactualTotal, 2)} over the window
          </dd>
        </div>
        {v.expectedEvents !== null && (
          <div>
            <dt>Expected events</dt>
            <dd>
              {ratio(v.expectedEvents, 1)}
              {v.lowVolume ? ' (low volume: confidence capped at C)' : ''}
            </dd>
          </div>
        )}
      </dl>

      {v.controlFit && v.controlFit.used && (
        <details className="aw-details">
          <summary>Synthetic control fit</summary>
          <p>
            Baseline fit error (MAPE): {v.controlFit.mape === null ? 'n/a' : absPct(v.controlFit.mape, 1)}.
          </p>
          <ul>
            {v.controlFit.controls.map((c) => (
              <li key={c.id}>
                {c.name}: weight {c.weight.toFixed(2)}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="aw-subsection">
        <h4>What else changed in the same area ({v.confounders.length})</h4>
        {v.confounders.length === 0 ? (
          <p className="aw-muted">The confounder sweep found no overlapping change, flag flip, or incident in the window.</p>
        ) : (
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
                  [{c.kind.replace(/_/g, ' ')}] {day(c.at)} · overlap {c.overlap.toFixed(2)} × proximity{' '}
                  {c.proximity.toFixed(2)} = score {c.score.toFixed(2)}
                  {c.blocksAttribution ? ' · blocks attribution' : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {v.guardrails.length > 0 && (
        <div className="aw-subsection">
          <h4>Guardrails</h4>
          <ul className="aw-list">
            {v.guardrails.map((g) => (
              <li key={g.name} className={g.breached ? 'aw-harm' : undefined}>
                {g.name}: {g.breached ? 'BREACHED' : 'held'} — effect {pct(g.effect)} against margin {Math.round(g.margin * 100)}%
                {g.worseningEffect !== undefined ? ` (worse by ${absPct(g.worseningEffect)})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="aw-subsection">
        <h4>Flag cohort</h4>
        {v.cohort.used ? (
          <p>
            Flag-on vs flag-off comparison used ({v.cohort.method ?? 'cohort test'})
            {v.cohort.effect !== null ? `: effect ${pct(v.cohort.effect)}` : ''}
            {v.cohort.lo !== null && v.cohort.hi !== null ? `, 90% interval ${pct(v.cohort.lo)} to ${pct(v.cohort.hi)}` : ''}.{' '}
            {v.cohort.detail}
          </p>
        ) : v.cohort.brokenSplit ? (
          <p>
            <strong>Flag split check failed.</strong> {v.cohort.detail}
          </p>
        ) : (
          <p className="aw-muted">{v.cohort.detail || 'No flag cohort was used for this verdict.'}</p>
        )}
      </div>

      {data.nextStep && (
        <div className="aw-nextstep">
          <h4>Next step</h4>
          <p>
            <strong>{data.nextStep.title}</strong>
          </p>
          <p>{data.nextStep.detail}</p>
          {data.nextStep.approved ? (
            <p className="aw-ok-text">
              Approved{data.nextStep.approvedBy ? ` by ${data.nextStep.approvedBy}` : ''}
              {data.nextStep.approvedAt ? ` on ${day(data.nextStep.approvedAt)}` : ''}.
              {data.nextStep.resultNote ? ` ${data.nextStep.resultNote}` : ''}
            </p>
          ) : readOnly ? (
            <p className="aw-muted">Next steps apply to bets on live Jira epics. Imported history is read-only.</p>
          ) : (
            <>
              <button type="button" className="aw-btn aw-btn-primary" onClick={onApprove} disabled={busy !== null}>
                {busy === 'approve' ? 'Approving…' : data.nextStep.approvalLabel}
              </button>
              <p className="aw-muted aw-small">
                Nothing changes until you approve. Afterward records the decision on the epic and, if a PostHog flag is
                linked, turns the flag off only after this approval.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function IssuePanel({ issueKey, siteUrl }: Props) {
  const [data, setData] = useState<IssueContextView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [measuring, setMeasuring] = useState(false);
  const [measureResult, setMeasureResult] = useState<MeasurabilityResult | null>(null);
  const [metricId, setMetricId] = useState('');
  const [direction, setDirection] = useState<'increase' | 'decrease'>('decrease');
  const [deltaPct, setDeltaPct] = useState('10');
  const [windowDays, setWindowDays] = useState('21');
  const [revising, setRevising] = useState(false);
  const [revMetric, setRevMetric] = useState('');
  const [revDirection, setRevDirection] = useState<'increase' | 'decrease'>('decrease');
  const [revDelta, setRevDelta] = useState('10');
  const [revWindow, setRevWindow] = useState('21');

  const load = useCallback(async () => {
    setError(null);
    try {
      const view = await invoke<IssueContextView>('getIssueContext', { issueKey });
      setData(view);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [issueKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (kind: Busy, fn: () => Promise<void>) => {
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

  const onDraft = () =>
    run('draft', async () => {
      const view = await invoke<IssueContextView>('draftBet', { epicKey: issueKey });
      setData(view);
      setNotice('Afterward drafted a bet from the epic text, components and real baseline data.');
    });

  const onAccept = () =>
    run('accept', async () => {
      if (!data?.bet) return;
      const view = await invoke<IssueContextView & { queued?: boolean }>('acceptBet', { betId: data.bet.id });
      setData(view);
      setNotice(
        view.queued
          ? 'Bet accepted. Measurement is queued and starts as soon as go-live is found.'
          : 'Bet accepted. The daily check starts measurement as soon as go-live is found.',
      );
    });

  const onReject = () =>
    run('reject', async () => {
      if (!data?.bet) return;
      const view = await invoke<IssueContextView>('rejectBet', { betId: data.bet.id });
      setData(view);
      setNotice('Bet rejected. You can revise and accept it later if you change your mind.');
    });

  const openRevise = () => {
    if (!data?.bet) return;
    setRevMetric(data.bet.source === 'builtin' ? data.bet.metricId : '');
    setRevDirection(data.bet.direction);
    setRevDelta(String(Math.round(data.bet.delta * 1000) / 10));
    setRevWindow(String(data.bet.windowDays));
    setRevising(true);
  };

  const onRevise = () =>
    run('revise', async () => {
      if (!data?.bet) return;
      const delta = Number(revDelta) / 100;
      const win = Math.round(Number(revWindow));
      if (!(delta > 0)) throw new Error('Enter a target effect above 0%.');
      if (!Number.isFinite(win) || win < 1 || win > 180) throw new Error('Enter a window between 1 and 180 days.');
      const changes: Record<string, unknown> = { delta, windowDays: win, direction: revDirection };
      if (revMetric) changes.metricId = revMetric;
      const view = await invoke<IssueContextView>('reviseBet', { betId: data.bet.id, changes });
      setData(view);
      setRevising(false);
      setNotice('Bet revised and re-checked against real baseline variance.');
    });

  const onMeasure = async () => {
    setMeasuring(true);
    setError(null);
    try {
      const delta = Number(deltaPct) / 100;
      const win = Math.round(Number(windowDays));
      if (!(delta > 0)) throw new Error('Enter a target effect above 0%.');
      if (!Number.isFinite(win) || win < 1 || win > 180) throw new Error('Enter a window between 1 and 180 days.');
      const payload: Record<string, unknown> = { epicKey: issueKey, delta, windowDays: win, direction };
      if (metricId) payload.metricId = metricId;
      const result = await invoke<MeasurabilityResult>('checkMeasurability', payload);
      setMeasureResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMeasuring(false);
    }
  };

  const onApprove = () =>
    run('approve', async () => {
      if (!data?.bet) return;
      const res = await invoke<{ nextStep: NextStepView }>('approveNextStep', { betId: data.bet.id });
      setData({ ...data, nextStep: res.nextStep });
      setNotice('Next step approved and recorded.');
    });

  if (error && !data) {
    return (
      <div className="aw-root">
        <div className="aw-error" role="alert">
          <strong>Afterward could not load this epic.</strong> {error}
          <div>
            <button type="button" className="aw-btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="aw-root aw-loading" role="status" aria-live="polite">
        <span className="aw-spinner" aria-hidden="true" /> Loading Afterward…
      </div>
    );
  }

  const bet = data.bet;
  const badge = data.badge;
  const origin = bet ? originLabel(bet.origin) : null;
  const readOnly = Boolean(bet && bet.origin !== 'site');
  const showControls = !bet && data.canDraft;
  const epicHref = siteUrl && data.epicKey ? `${siteUrl.replace(/\/$/, '')}/browse/${data.epicKey}` : null;

  return (
    <div className="aw-root">
      <header className="aw-header">
        <div className="aw-title">
          <span className="aw-logo" aria-hidden="true">
            ✓
          </span>
          <div>
            <h2>Afterward</h2>
            <p className="aw-muted aw-small">
              {data.issueKey}
              {data.isParentBet && data.epicKey ? ` · bet on parent epic ${data.epicKey}` : ''} · {data.issueType || 'issue'}
            </p>
          </div>
        </div>
        {badge ? (
          <span className={toneClass(badge.tone)} title={badge.detail}>
            {badge.label}
          </span>
        ) : (
          <span className="aw-badge aw-badge-neutral">No bet yet</span>
        )}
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

      {origin && (
        <div className="aw-origin" role="note">
          {origin}
          {bet?.origin === 'public' && bet.scopeValues.length > 0 ? ' · Public Jira Dataset (CC BY 4.0), read-only' : ''}
          {bet?.origin === 'apache' && bet.scopeValues.length > 0 ? ' · public open-source history' : ''}
        </div>
      )}

      {!bet && (
        <section className="aw-card">
          <h3>No bet yet for {data.issueKey}</h3>
          {data.isParentBet ? (
            <p className="aw-muted">This issue is linked to a parent epic bet.</p>
          ) : showControls ? (
            <>
              <p>
                A bet says what this epic should move, by how much, and in what window. Afterward drafts it from the
                epic and refuses it when the effect cannot be detected with real baseline volume.
              </p>
              <div className="aw-actions">
                <button type="button" className="aw-btn aw-btn-primary" onClick={onDraft} disabled={busy !== null}>
                  {busy === 'draft' ? 'Checking real baseline data…' : 'Draft a bet'}
                </button>
              </div>
            </>
          ) : (
            <p className="aw-muted">
              Bets are drafted on epics (or standalone issues), not on individual stories. Open the parent epic to see
              or draft its bet.
            </p>
          )}
        </section>
      )}

      {bet && (
        <section className="aw-card aw-bet" aria-label="Bet card">
          <div className="aw-row aw-row-between">
            <h3>{bet.epicSummary || bet.epicKey}</h3>
            {bet.measurability && (
              <span className={`aw-badge ${bet.measurability.measurable ? 'aw-badge-info' : 'aw-badge-warn'}`}>
                {bet.measurability.measurable ? 'Measurable' : 'Not measurable yet'}
              </span>
            )}
          </div>
          <p className="aw-lead">
            Ship this and <strong>{bet.metricName}</strong> should go {deltaLabel(bet.direction, bet.delta)} within{' '}
            {bet.windowDays} days.
          </p>
          <dl className="aw-facts">
            <div>
              <dt>Scope</dt>
              <dd>{scopeLabel(bet)}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{bet.source === 'posthog' ? 'PostHog' : 'Jira (built-in metric)'}</dd>
            </div>
            <div>
              <dt>Guardrails</dt>
              <dd>
                {bet.guardrails.length === 0
                  ? 'None'
                  : bet.guardrails.map((g) => `${g.name} not worse than ${Math.round(g.margin * 100)}%`).join('; ')}
              </dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>
                {day(bet.createdAt)} by {bet.autoAccepted ? 'auto-accept (built-in metric)' : bet.createdBy === 'afterward:public-dataset-import' ? 'Afterward Public Jira Dataset import' : bet.createdBy === 'afterward:apache-import' ? 'Afterward public-data import' : bet.createdBy === 'afterward:backfill' ? 'Afterward backfill' : 'a Jira user'}
              </dd>
            </div>
            {bet.flagKey && (
              <div>
                <dt>Linked PostHog flag</dt>
                <dd>{bet.flagKey}</dd>
              </div>
            )}
            {bet.goLiveAt && (
              <div>
                <dt>Go-live</dt>
                <dd>
                  {day(bet.goLiveAt)} ({bet.goLivePrecision === 'deployment' ? 'production deployment' : 'release date'})
                </dd>
              </div>
            )}
            {bet.windowFrom && bet.windowTo && (
              <div>
                <dt>Window</dt>
                <dd>
                  {day(bet.windowFrom)} – {day(bet.windowTo)}
                </dd>
              </div>
            )}
          </dl>
          <p className="aw-muted">{bet.draftRationale}</p>
          {bet.measurability && (
            <details className="aw-details">
              <summary>
                Measurability: minimum detectable effect {bet.measurability.mde === null ? 'unknown' : absPct(bet.measurability.mde)} {bet.measurability.baselineDays > 0 ? `from ${bet.measurability.baselineDays} baseline days` : 'from planned visitors'}
              </summary>
              <p>{bet.measurability.explanation}</p>
              {bet.measurability.suggestedAlternative && (
                <p className="aw-suggest">
                  Alternative: <strong>{bet.measurability.suggestedAlternative.metricName}</strong> —{' '}
                  {bet.measurability.suggestedAlternative.explanation}
                </p>
              )}
            </details>
          )}
          {bet.refusal && (
            <div className="aw-warnbox" role="note">
              <strong>Refused as unmeasurable.</strong> {bet.refusal}
            </div>
          )}
          {bet.progress && bet.status === 'measuring' && (
            <p className="aw-progress">
              Measuring: day {bet.progress.day}/{bet.progress.windowDays}
              {bet.progress.effect !== null ? ` · trending ${pct(bet.progress.effect)}` : ''}. A verdict appears only after the
              window closes in real time.
            </p>
          )}
          {data.goLive && (bet.status === 'accepted' || bet.status === 'measuring') && (
            <div className="aw-golive">
              <strong>Go-live check:</strong> {data.goLive.note}
              {data.goLive.at ? ` Found ${day(data.goLive.at)} (${data.goLive.precision === 'deployment' ? 'production deployment' : 'release date'}).` : ''}
            </div>
          )}
          {data.isParentBet && (
            <p className="aw-muted">
              This bet lives on parent epic{' '}
              {epicHref ? (
                <a href={epicHref} target="_blank" rel="noreferrer">
                  {data.epicKey}
                </a>
              ) : (
                data.epicKey
              )}
              . Open the epic to accept or revise it.
            </p>
          )}
          {!data.isParentBet && !readOnly && (bet.status === 'draft' || bet.status === 'refused' || bet.status === 'rejected') && (
            <div className="aw-actions">
              {bet.status !== 'refused' && (
                <button type="button" className="aw-btn aw-btn-primary" onClick={onAccept} disabled={busy !== null}>
                  {busy === 'accept' ? 'Accepting…' : 'Accept bet'}
                </button>
              )}
              {(bet.status === 'draft' || bet.status === 'rejected') && (
                <button type="button" className="aw-btn" onClick={onReject} disabled={busy !== null}>
                  {busy === 'reject' ? 'Rejecting…' : 'Reject'}
                </button>
              )}
              <button type="button" className="aw-btn" onClick={openRevise} disabled={busy !== null}>
                Revise
              </button>
            </div>
          )}
          {revising && !readOnly && (
            <div className="aw-form" aria-label="Revise bet">
              <h4>Revise the bet (re-checks measurability)</h4>
              <div className="aw-form-grid">
                <MetricSelect metrics={data.metrics} value={revMetric} onChange={setRevMetric} id="aw-rev-metric" />
                <label className="aw-field" htmlFor="aw-rev-dir">
                  <span>Direction</span>
                  <select id="aw-rev-dir" value={revDirection} onChange={(e) => setRevDirection(e.target.value as 'increase' | 'decrease')}>
                    <option value="increase">Increase</option>
                    <option value="decrease">Decrease</option>
                  </select>
                </label>
                <label className="aw-field" htmlFor="aw-rev-delta">
                  <span>Target effect (%)</span>
                  <input id="aw-rev-delta" type="number" min="1" max="500" step="1" value={revDelta} onChange={(e) => setRevDelta(e.target.value)} />
                </label>
                <label className="aw-field" htmlFor="aw-rev-window">
                  <span>Window (days)</span>
                  <input id="aw-rev-window" type="number" min="1" max="180" step="1" value={revWindow} onChange={(e) => setRevWindow(e.target.value)} />
                </label>
              </div>
              <div className="aw-actions">
                <button type="button" className="aw-btn aw-btn-primary" onClick={onRevise} disabled={busy !== null}>
                  {busy === 'revise' ? 'Re-checking…' : 'Save changes and re-check'}
                </button>
                <button type="button" className="aw-btn" onClick={() => setRevising(false)} disabled={busy !== null}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {bet && data.verdict && <VerdictCard data={data} onApprove={onApprove} busy={busy} />}

      {(!bet || bet.status === 'draft' || bet.status === 'refused') && (
        <details className="aw-card aw-details" open={!bet}>
          <summary>Check measurability before betting</summary>
          <p className="aw-muted">
            Uses real daily counts from the baseline for this epic's scope. No numbers are simulated.
          </p>
          <div className="aw-form-grid">
            <MetricSelect metrics={data.metrics} value={metricId} onChange={setMetricId} id="aw-chk-metric" />
            <label className="aw-field" htmlFor="aw-chk-dir">
              <span>Direction</span>
              <select id="aw-chk-dir" value={direction} onChange={(e) => setDirection(e.target.value as 'increase' | 'decrease')}>
                <option value="increase">Increase</option>
                <option value="decrease">Decrease</option>
              </select>
            </label>
            <label className="aw-field" htmlFor="aw-chk-delta">
              <span>Target effect (%)</span>
              <input id="aw-chk-delta" type="number" min="1" max="500" step="1" value={deltaPct} onChange={(e) => setDeltaPct(e.target.value)} />
            </label>
            <label className="aw-field" htmlFor="aw-chk-window">
              <span>Window (days)</span>
              <input id="aw-chk-window" type="number" min="1" max="180" step="1" value={windowDays} onChange={(e) => setWindowDays(e.target.value)} />
            </label>
          </div>
          <div className="aw-actions">
            <button type="button" className="aw-btn" onClick={() => void onMeasure()} disabled={measuring}>
              {measuring ? 'Reading real baseline…' : 'Check measurability'}
            </button>
          </div>
          {measureResult && <MeasurabilityCard result={measureResult} />}
        </details>
      )}

      {bet && data.precedents.length > 0 && (
        <section className="aw-card" aria-label="What happened last time">
          <h3>What happened last time</h3>
          <ul className="aw-precedents">
            {data.precedents.map((p) => (
              <li key={p.betId}>
                <div className="aw-row aw-row-between">
                  <strong>
                    {p.epicKey}: {p.epicSummary}
                  </strong>
                  <span className={`aw-badge aw-badge-${verdictTone(p.verdict)}`}>{p.headline}</span>
                </div>
                <p className="aw-muted">
                  {p.metricName} · Grade {p.grade} · closed {day(p.closedAt)}
                </p>
                <p>{p.explanation}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
