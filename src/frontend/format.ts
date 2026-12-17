export function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'not estimated';
  const sign = v > 0 ? '+' : '';
  return `${sign}${(v * 100).toFixed(digits)}%`;
}

export function absPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'not estimated';
  return `${(v * 100).toFixed(digits)}%`;
}

export function ratio(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a';
  return v.toFixed(digits);
}

export function day(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = iso.slice(0, 10);
  const ms = Date.parse(`${d}T00:00:00Z`);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function deltaLabel(direction: 'increase' | 'decrease', delta: number): string {
  return `${direction === 'increase' ? 'up' : 'down'} ${Math.round(delta * 100)}%`;
}

export function scopeLabel(bet: { scopeType: string; scopeValues: string[] }): string {
  const vals = bet.scopeValues.filter(Boolean);
  if (vals.length === 0) return 'whole project';
  if (bet.scopeType.startsWith('posthog')) return 'all visitors';
  return `${bet.scopeType.replace(/_/g, ' ')}: ${vals.join(', ')}`;
}

export function verdictTone(verdict: string): 'good' | 'bad' | 'warn' | 'neutral' {
  if (verdict === 'Hit' || verdict === 'Partial' || verdict === 'Within guardrail') return 'good';
  if (verdict === 'Harm') return 'bad';
  if (verdict === 'Miss' || verdict === 'Raised bug reports') return 'warn';
  return 'neutral';
}

export function originLabel(origin: 'site' | 'backfill' | 'apache' | 'public'): string | null {
  if (origin === 'public') return 'Real public Jira history — The Public Jira Dataset (read-only)';
  if (origin === 'apache') return 'Real public Apache Jira data (read-only)';
  if (origin === 'backfill') return "Backfilled from this site's release history (read-only)";
  return null;
}

export function startLabel(precision: 'deployment' | 'flag_activation' | 'release_date' | null): string {
  if (precision === 'deployment') return 'production deployment';
  return precision === 'flag_activation' ? 'feature flag test started' : 'release date';
}

const PUBLIC_PRODUCTS: Record<string, string> = { JRASERVER: 'Jira Server', CONFSERVER: 'Confluence Server' };

/** `pjd:JRASERVER@8.21.0` -> `Jira Server 8.21.0`. Other keys are returned unchanged. */
export function releaseName(epicKey: string): string {
  const m = /^pjd:([A-Z]+)@(.+)$/.exec(epicKey);
  return m ? `${PUBLIC_PRODUCTS[m[1]!] ?? m[1]} ${m[2]}` : epicKey;
}

const METHODS: Record<string, string> = {
  weighted_control: 'Compared with a weighted control group',
  calibrated_forecast: 'Compared with a calibrated forecast',
  interrupted_time_series: 'Compared with its own trend before release',
  cohort: 'Flag on vs flag off',
  two_proportion_z_test: 'Flag on vs flag off',
  difference_of_means: 'Flag on vs flag off',
};

export function methodLabel(method: string): string {
  return METHODS[method] ?? method.replace(/_/g, ' ');
}
