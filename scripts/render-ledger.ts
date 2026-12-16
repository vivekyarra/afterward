/**
 * Render a Ledger export as a standalone HTML page for preview or publishing.
 *
 * The input is the JSON written by `npm run backtest` (docs/backtest/ledger.json) or the same
 * shape exported from the live app's Outcome Ledger. Nothing is invented here: an empty or
 * malformed export fails loudly instead of rendering an empty-looking "proof" page.
 *
 * Usage: npm run preview:ledger -- [--in docs/backtest/ledger.json] [--out docs/backtest/ledger.html]
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderLedgerHtml, type LedgerModel } from './ledger-html';

interface Args {
  input: string;
  output: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { input: path.join('docs', 'backtest', 'ledger.json'), output: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--in' && argv[i + 1]) args.input = argv[++i]!;
    else if (argv[i] === '--out' && argv[i + 1]) args.output = argv[++i]!;
    else if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('Usage: npm run preview:ledger -- [--in LEDGER.json] [--out LEDGER.html]');
      process.exit(0);
    }
  }
  return args;
}

function isLedgerModel(value: unknown): value is LedgerModel {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<LedgerModel>;
  return (
    typeof m.title === 'string' &&
    typeof m.generatedAt === 'string' &&
    typeof m.attribution === 'string' &&
    Array.isArray(m.rows) &&
    Boolean(m.summary) &&
    typeof m.summary === 'object'
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let raw: string;
  try {
    raw = await readFile(args.input, 'utf8');
  } catch {
    throw new Error(`No Ledger export at ${args.input}. Run \`npm run backtest\` first (it needs the real dataset export), or pass --in.`);
  }
  const parsed = JSON.parse(raw) as unknown;
  const model = isLedgerModel(parsed) ? parsed : isLedgerModel((parsed as { model?: unknown })?.model) ? (parsed as { model: LedgerModel }).model : null;
  if (!model) throw new Error(`${args.input} is not a Ledger export (expected title, generatedAt, attribution, summary and rows).`);
  if (!Array.isArray(model.rows) || model.rows.length === 0) {
    throw new Error(`${args.input} has no Ledger rows. An empty Ledger is not proof of anything, so nothing was rendered.`);
  }
  const html = renderLedgerHtml(model);
  const out = args.output ?? args.input.replace(/\.json$/i, '.html');
  await writeFile(out, html, 'utf8');
  console.log(`Rendered ${model.rows.length} row(s) to ${out}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
