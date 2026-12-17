import { addDays } from './stats';

/**
 * Calibrated forecast for releases of a product with a long history.
 *
 * Expected count: the previous 16 weeks, scaled to the window. When the window covers the December
 * holidays, the previous 8 weeks are used with the holiday pattern of up to three earlier years.
 *
 * 90% range: the same forecast is made for every earlier week with no release in the window, where
 * the right answer is "no change". The size of those real errors sets the range. Only weeks that
 * ended before the release are used.
 */
export interface HistorySeries {
  id: string;
  days: readonly (readonly [string, number])[];
  releaseDays: readonly string[];
}

export interface CalibratedForecast {
  expected: number;
  observed: number;
  effect: number;
  lo: number;
  hi: number;
  baselineDays: number;
  holidayAdjusted: boolean;
  /** Number of earlier no-release weeks that set the range. */
  calibrationWeeks: number;
}

const NORMAL_BASELINE_DAYS = 112;
const HOLIDAY_BASELINE_DAYS = 56;
const SEASON_YEARS = 3;
const SEASON_SHRINK = 0.75;
const YEAR_DAYS = 364;
const ERROR_QUANTILE = 0.95;
const MIN_CALIBRATION_WEEKS = 52;
const DAY_MS = 86_400_000;

const toIndex = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const toDay = (index: number): string => new Date(index * DAY_MS).toISOString().slice(0, 10);

export function touchesHolidays(day: string, windowDays: number): boolean {
  for (let i = 0; i < windowDays; i++) {
    const mmdd = addDays(day, i).slice(5);
    if (mmdd >= '12-20' || mmdd <= '01-03') return true;
  }
  return false;
}

interface Indexed {
  id: string;
  start: number;
  end: number;
  prefix: Float64Array;
  releases: number[];
}

function indexSeries(s: HistorySeries): Indexed | null {
  if (s.days.length === 0) return null;
  const idx = s.days.map(([d]) => toIndex(d));
  const start = Math.min(...idx);
  const end = Math.max(...idx);
  const prefix = new Float64Array(end - start + 2);
  s.days.forEach(([, n], i) => (prefix[idx[i]! - start + 1]! += n));
  for (let i = 1; i < prefix.length; i++) prefix[i]! += prefix[i - 1]!;
  return { id: s.id, start, end, prefix, releases: s.releaseDays.map(toIndex) };
}

function total(s: Indexed, from: number, days: number): number {
  const a = Math.max(0, Math.min(s.prefix.length - 1, from - s.start));
  const b = Math.max(0, Math.min(s.prefix.length - 1, from + days - s.start));
  return s.prefix[b]! - s.prefix[a]!;
}

function expectedCount(target: Indexed, all: Indexed[], at: number, windowDays: number): { expected: number; baselineDays: number; holiday: boolean } | null {
  const holiday = touchesHolidays(toDay(at), windowDays);
  const baselineDays = holiday ? HOLIDAY_BASELINE_DAYS : NORMAL_BASELINE_DAYS;
  if (at - baselineDays < target.start) return null;
  const base = (total(target, at - baselineDays, baselineDays) * windowDays) / baselineDays;
  if (!holiday) return { expected: base, baselineDays, holiday };
  const logs: number[] = [];
  for (let y = 1; y <= SEASON_YEARS; y++) {
    const past = at - YEAR_DAYS * y;
    if (all.some((s) => past - baselineDays < s.start)) break;
    const window = all.reduce((sum, s) => sum + total(s, past, windowDays), 0);
    const before = (all.reduce((sum, s) => sum + total(s, past - baselineDays, baselineDays), 0) * windowDays) / baselineDays;
    if (window > 0 && before > 0) logs.push(Math.log(window / before));
  }
  if (logs.length === 0) return null;
  const season = Math.exp((SEASON_SHRINK * logs.reduce((a, b) => a + b, 0)) / logs.length);
  return { expected: base * season, baselineDays, holiday };
}

function quantileOf(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const i = p * (sorted.length - 1);
  const f = Math.floor(i);
  return sorted[f]! + (i - f) * ((sorted[f + 1] ?? sorted[f]!) - sorted[f]!);
}

export interface Calibrator {
  forecast(seriesId: string, day: string): CalibratedForecast | null;
  /** Forward-only check on no-release weeks from `fromDay`: how often the range covers "no change". */
  check(fromDay: string, margin: number): { weeks: number; coverage: number; falseAlarms: number };
}

export function createCalibrator(series: readonly HistorySeries[], windowDays: number): Calibrator {
  const all = series.map(indexSeries).filter((s): s is Indexed => s !== null);
  const errors: { at: number; error: number }[] = [];
  for (const s of all) {
    const firstMonday = s.start + ((8 - new Date(s.start * DAY_MS).getUTCDay()) % 7);
    for (let at = firstMonday; at + windowDays - 1 <= s.end; at += 7) {
      if (s.releases.some((r) => r >= at && r < at + windowDays)) continue;
      const e = expectedCount(s, all, at, windowDays);
      const observed = total(s, at, windowDays);
      if (e && e.expected > 0 && observed > 0) errors.push({ at, error: Math.log(observed / e.expected) });
    }
  }
  const rangeBefore = (at: number): { half: number; weeks: number } | null => {
    const past = errors.filter((e) => e.at + windowDays <= at).map((e) => Math.abs(e.error));
    return past.length < MIN_CALIBRATION_WEEKS ? null : { half: quantileOf(past, ERROR_QUANTILE), weeks: past.length };
  };
  return {
    forecast(seriesId, day) {
      const target = all.find((s) => s.id === seriesId);
      const at = toIndex(day);
      if (!target || at + windowDays - 1 > target.end) return null;
      const e = expectedCount(target, all, at, windowDays);
      const range = rangeBefore(at);
      const observed = total(target, at, windowDays);
      if (!e || !range || !(e.expected > 0) || !(observed > 0)) return null;
      const error = Math.log(observed / e.expected);
      return {
        expected: e.expected,
        observed,
        effect: Math.exp(error) - 1,
        lo: Math.exp(error - range.half) - 1,
        hi: Math.exp(error + range.half) - 1,
        baselineDays: e.baselineDays,
        holidayAdjusted: e.holiday,
        calibrationWeeks: range.weeks,
      };
    },
    check(fromDay, margin) {
      let weeks = 0;
      let covered = 0;
      let alarms = 0;
      for (const { at, error } of errors) {
        if (at < toIndex(fromDay)) continue;
        const range = rangeBefore(at);
        if (!range) continue;
        weeks += 1;
        if (Math.abs(error) <= range.half) covered += 1;
        if (error - range.half > 0 && Math.exp(error) - 1 >= margin) alarms += 1;
      }
      return { weeks, coverage: weeks ? covered / weeks : 0, falseAlarms: weeks ? alarms / weeks : 0 };
    },
  };
}

export interface PooledEffect {
  effect: number;
  lo: number;
  hi: number;
  releases: number;
}

/** Average change over many releases with a 90% range. Releases in the same month count as one cluster. */
export function pooledEffect(items: readonly { day: string; effect: number }[]): PooledEffect | null {
  const usable = items.filter((i) => i.effect > -1 && Number.isFinite(i.effect)).map((i) => ({ month: i.day.slice(0, 7), y: Math.log(1 + i.effect) }));
  const clusters = new Map<string, number>();
  if (usable.length < 10) return null;
  const mean = usable.reduce((a, b) => a + b.y, 0) / usable.length;
  for (const u of usable) clusters.set(u.month, (clusters.get(u.month) ?? 0) + u.y - mean);
  const g = clusters.size;
  if (g < 10) return null;
  const se = Math.sqrt(([...clusters.values()].reduce((a, b) => a + b * b, 0) * g) / (g - 1)) / usable.length;
  const z = 1.645;
  const t = z + (z ** 3 + z) / (4 * (g - 1));
  return { effect: Math.exp(mean) - 1, lo: Math.exp(mean - t * se) - 1, hi: Math.exp(mean + t * se) - 1, releases: usable.length };
}
