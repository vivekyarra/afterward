/**
 * Shared rendering for the public backtest Ledger.
 *
 * The Ledger is the honest artefact: it shows every verdict type, aggregate counts first,
 * misses included, and the dataset attribution. It never shows stock price or revenue next to
 * a release, and it never implies a company endorses Afterward.
 *
 * AFTERWARD.md §6.6/§7.2: public history is product-level and judged on a 28-day guardrail
 * (`Within guardrail` / `Raised bug reports` / `Can't tell`), never Hit/Partial/Miss, because the
 * intent behind someone else's release is unknown. Hit/Partial/Miss stay for bets people recorded.
 */

export type LedgerVerdict =
  | 'Hit'
  | 'Partial'
  | 'Miss'
  | "Can't tell"
  | 'Harm'
  | 'Within guardrail'
  | 'Raised bug reports';

export interface LedgerRow {
  id: string;
  /** Human project label, e.g. "Atlassian Jira Server (JRASERVER)". */
  project: string;
  release: string;
  releaseDate: string;
  /** Product-level rows use `product` and have no component list. */
  scope: 'product' | 'components';
  components: string[];
  /** Null when the release was skipped before measurement. */
  verdict: LedgerVerdict | null;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  grade: string | null;
  gradeReason: string | null;
  /** The engine's plain-language explanation of the verdict, when there is one. */
  explanation: string | null;
  /** Why a release was skipped, or why a row has no verdict. */
  note: string | null;
}

export interface LedgerSummary {
  releasesFound: number;
  measured: number;
  hit: number;
  partial: number;
  miss: number;
  cantTell: number;
  harm: number;
  /** Guardrail-mode history verdicts (§6.6). */
  withinGuardrail: number;
  raisedBugReports: number;
  skipped: number;
  errors: number;
  /** Share of measured releases that produced a directional bet verdict (Hit/Partial/Miss/Harm). */
  learningRate: number | null;
}

export interface LedgerModel {
  title: string;
  generatedAt: string;
  sourceLabel: string;
  sourceUrl: string | null;
  attribution: string;
  summary: LedgerSummary;
  rows: LedgerRow[];
  notes: string[];
  /** Extra aggregate lines rendered before the table, e.g. per-project counts. */
  breakdown: { label: string; value: string }[];
}

export function summarize(rows: LedgerRow[], releasesFound: number, errors: number): LedgerSummary {
  const count = (v: LedgerVerdict) => rows.filter((r) => r.verdict === v).length;
  const measured = rows.filter((r) => r.verdict !== null).length;
  const skipped = rows.length - measured;
  const directional = count('Hit') + count('Partial') + count('Miss') + count('Harm');
  return {
    releasesFound,
    measured,
    hit: count('Hit'),
    partial: count('Partial'),
    miss: count('Miss'),
    cantTell: count("Can't tell"),
    harm: count('Harm'),
    withinGuardrail: count('Within guardrail'),
    raisedBugReports: count('Raised bug reports'),
    skipped,
    errors,
    learningRate: measured > 0 ? directional / measured : null,
  };
}

function pct(n: number | null, digits = 1): string {
  if (n === null || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${(n * 100).toFixed(digits)}%`;
}

function ci(row: LedgerRow): string {
  if (row.lo === null || row.hi === null) return '—';
  return `${pct(row.lo)} to ${pct(row.hi)}`;
}

/** Aggregate sentence: guardrail groups when the set is public history, bet groups otherwise. */
export function headlineSummary(s: LedgerSummary): string {
  const guardrail = s.withinGuardrail + s.raisedBugReports;
  if (guardrail > 0) {
    return `${s.measured} past release${s.measured === 1 ? '' : 's'}: ${s.withinGuardrail} within guardrail · ${s.raisedBugReports} raised bug reports · ${s.cantTell} can't tell`;
  }
  return `${s.measured} measured · ${s.hit} worked · ${s.miss + s.partial} did not · ${s.cantTell} can't tell${s.harm ? ` · ${s.harm} harm` : ''}`;
}

/** Guardrail history has no "learning rate"; it is only meaningful for recorded bets. */
function learningRateSentence(s: LedgerSummary): string {
  if (s.withinGuardrail + s.raisedBugReports > 0) return '';
  return s.learningRate !== null ? ` Learning rate ${(s.learningRate * 100).toFixed(0)}% (share of measured releases that produced a directional bet verdict).` : '';
}

const VERDICT_SENTENCE: Record<LedgerVerdict, string> = {
  Hit: 'The release met its target in these components.',
  Partial: 'The release moved in the right direction but short of the target.',
  Miss: 'This release did not reduce new bug reports in these components. That is a finding, not a failure of the process.',
  "Can't tell": 'The data could not separate this release from everything else that changed.',
  Harm: 'A guardrail got worse after this release. Human review is required before anything is turned off.',
  'Within guardrail':
    'All new bug reports of the product stayed inside the stated guardrail: the 90% interval of the change is below +25%.',
  'Raised bug reports':
    'All new bug reports of the product rose past the stated +25% guardrail, and the interval excludes zero. Intent is unknown, so this is not a Miss.',
};

export function renderLedgerMarkdown(model: LedgerModel): string {
  const s = model.summary;
  const lines: string[] = [];
  lines.push(`# ${model.title}`, '');
  lines.push(`Generated ${model.generatedAt}. Source: ${model.sourceLabel}${model.sourceUrl ? ` (${model.sourceUrl})` : ''}.`, '');
  lines.push(
    `**${headlineSummary(s)}.** ` +
      `${s.skipped} release(s) skipped before measurement, ${s.errors} error(s).` +
      learningRateSentence(s),
    '',
  );
  if (model.breakdown.length) {
    for (const b of model.breakdown) lines.push(`- ${b.label}: ${b.value}`);
    lines.push('');
  }
  if (model.notes.length) {
    for (const n of model.notes) lines.push(`> ${n}`);
    lines.push('');
  }
  lines.push('| Release | Date | Scope | Verdict | Effect (90% CI) | Grade | Why |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const row of model.rows) {
    const verdict = row.verdict ?? `Skipped`;
    const effect = row.verdict ? `${pct(row.effect)} (${ci(row)})` : '—';
    const why = row.verdict ? row.explanation ?? VERDICT_SENTENCE[row.verdict] : row.note ?? '';
    const scope = row.scope === 'product' ? 'all bug reports' : row.components.join(', ') || '—';
    lines.push(
      `| ${row.project} ${row.release} | ${row.releaseDate} | ${scope} | ${verdict} | ${effect} | ${row.grade ?? '—'} | ${why.replace(/\|/g, '\\|')} |`,
    );
  }
  lines.push('', `---`, '', model.attribution, '');
  lines.push('No stock price or revenue is shown next to a release. No company endorses Afterward.', '');
  return lines.join('\n');
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderLedgerHtml(model: LedgerModel): string {
  const s = model.summary;
  const verdictClass = (v: LedgerVerdict | null) =>
    v === 'Hit'
      ? 'v-hit'
      : v === 'Partial'
        ? 'v-partial'
        : v === 'Miss'
          ? 'v-miss'
          : v === 'Harm'
            ? 'v-harm'
            : v === 'Within guardrail'
              ? 'v-within'
              : v === 'Raised bug reports'
                ? 'v-raised'
                : v === "Can't tell"
                  ? 'v-cant'
                  : 'v-skip';

  const rows = model.rows
    .map(
      (row) => `<tr>
      <th scope="row">${esc(row.project)}<br><span class="rel">${esc(row.release)}</span></th>
      <td>${esc(row.releaseDate)}</td>
      <td>${esc(row.scope === 'product' ? 'all bug reports' : row.components.join(', ') || '—')}</td>
      <td><span class="badge ${verdictClass(row.verdict)}">${esc(row.verdict ?? 'Skipped')}</span></td>
      <td class="num">${row.verdict ? esc(pct(row.effect)) : '—'}<br><span class="ci">${esc(ci(row))}</span></td>
      <td class="num">${esc(row.grade ?? '—')}</td>
      <td class="why">${esc(row.verdict ? row.explanation ?? VERDICT_SENTENCE[row.verdict] : row.note ?? '')}</td>
    </tr>`,
    )
    .join('\n');

  const breakdown = model.breakdown.map((b) => `<li><strong>${esc(b.label)}</strong> ${esc(b.value)}</li>`).join('');
  const notes = model.notes.map((n) => `<p class="note">${esc(n)}</p>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(model.title)}</title>
<style>
  :root { color-scheme: light dark; --fg:#172b4d; --muted:#5e6c84; --line:#dfe1e6; --bg:#fff; --card:#f4f5f7; }
  @media (prefers-color-scheme: dark) { :root { --fg:#deebff; --muted:#a5adba; --line:#3b4152; --bg:#161a25; --card:#1f2433; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px 20px 64px; background:var(--bg); color:var(--fg); font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; }
  main { max-width: 1100px; margin: 0 auto; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  .meta { color:var(--muted); margin: 0 0 20px; }
  .headline { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px 18px; font-size:17px; }
  .headline strong { font-size:20px; }
  ul.breakdown { margin:12px 0 0; padding-left:20px; color:var(--muted); }
  .note { border-left:3px solid var(--line); margin:12px 0; padding:2px 0 2px 12px; color:var(--muted); }
  table { border-collapse: collapse; width:100%; margin-top:24px; }
  caption { text-align:left; font-weight:600; padding: 8px 0; }
  th, td { text-align:left; vertical-align:top; padding:10px 8px; border-bottom:1px solid var(--line); }
  thead th { font-size:12px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); border-bottom:2px solid var(--line); }
  .num { white-space:nowrap; font-variant-numeric: tabular-nums; }
  .ci { color:var(--muted); font-size:12px; }
  .rel { color:var(--muted); font-weight:400; }
  .why { color:var(--muted); max-width:340px; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:600; border:1px solid; }
  .v-hit { color:#006644; border-color:#57d9a3; background:rgba(87,217,163,.15); }
  .v-partial { color:#0052cc; border-color:#4c9aff; background:rgba(76,154,255,.15); }
  .v-miss { color:#a54800; border-color:#ff8b00; background:rgba(255,139,0,.15); }
  .v-cant { color:#5e6c84; border-color:#a5adba; background:rgba(165,173,186,.15); }
  .v-harm { color:#bf2600; border-color:#ff5630; background:rgba(255,86,48,.15); }
  .v-within { color:#006644; border-color:#57d9a3; background:rgba(87,217,163,.15); }
  .v-raised { color:#a54800; border-color:#ff8b00; background:rgba(255,139,0,.15); }
  .v-skip { color:#5e6c84; border-color:#a5adba; background:transparent; }
  footer { margin-top:28px; padding-top:16px; border-top:1px solid var(--line); color:var(--muted); font-size:13px; }
  @media (max-width: 760px) { .why { display:none; } thead th:nth-child(7) { display:none; } }
</style>
</head>
<body>
<main>
  <h1>${esc(model.title)}</h1>
  <p class="meta">Generated ${esc(model.generatedAt)} · Source: ${esc(model.sourceLabel)}${model.sourceUrl ? ` · <a href="${esc(model.sourceUrl)}">${esc(model.sourceUrl)}</a>` : ''}</p>
  <section class="headline" aria-label="Aggregate counts">
    <strong>${esc(headlineSummary(s))}.</strong>
    ${s.skipped} release(s) skipped before measurement, ${s.errors} error(s).${learningRateSentence(s)}
    ${breakdown ? `<ul class="breakdown">${breakdown}</ul>` : ''}
  </section>
  ${notes}
  <table>
    <caption>Every release, every verdict — aggregate counts first, misses included, never cherry-picked.</caption>
    <thead>
      <tr><th scope="col">Release</th><th scope="col">Date</th><th scope="col">Scope</th><th scope="col">Verdict</th><th scope="col">Effect (90% CI)</th><th scope="col">Grade</th><th scope="col">Why</th></tr>
    </thead>
    <tbody>
${rows}
    </tbody>
  </table>
  <footer>
    <p>${esc(model.attribution)}</p>
    <p>No stock price or revenue is shown next to a release. No company endorses Afterward. A history release is never scored Hit/Partial/Miss: the intent behind someone else's release is unknown. One stated rule is used instead: a release should not raise bug reports by more than 25%.</p>
  </footer>
</main>
</body>
</html>
`;
}
