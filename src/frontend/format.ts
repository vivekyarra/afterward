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
