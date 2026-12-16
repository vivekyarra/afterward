import type { ConfounderCandidate, OverlapReason, ScoredConfounder } from './types';
import { DAY_MS, parseDay } from './stats';

export const OVERLAP_WEIGHTS: Record<OverlapReason, number> = {
  same_component: 1.0,
  same_request_type: 1.0,
  same_metric_scope: 1.0,
  linked_incident: 0.8,
  same_team_other_component: 0.3,
};

export const HIGH_CONFOUNDER_THRESHOLD = 0.8;
export const CONFOUNDER_EDGE_DAYS = 3;

export function parseTimestamp(at: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return parseDay(at);
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) throw new Error(`Invalid timestamp: ${at}`);
  return ms;
}

export function overlapScore(candidate: Pick<ConfounderCandidate, 'overlapReasons' | 'overlap'>): number {
  if (typeof candidate.overlap === 'number') return Math.min(1, Math.max(0, candidate.overlap));
  let best = 0;
  for (const reason of candidate.overlapReasons) {
    best = Math.max(best, OVERLAP_WEIGHTS[reason] ?? 0);
  }
  return best;
}

export interface ConfounderWindow {
  goLiveDay: string;
  windowDays: number;
}

/**
 * §6.5 — score = overlap × time proximity.
 * Inside [goLive, goLive + window) => 1.0; within 3 days of either edge => 0.5.
 */
export function scoreConfounder(candidate: ConfounderCandidate, window: ConfounderWindow): ScoredConfounder | null {
  const start = parseDay(window.goLiveDay);
  const end = start + window.windowDays * DAY_MS;
  const at = parseTimestamp(candidate.at);
  let proximity = 0;
  let insideWindow = false;
  if (at >= start && at < end) {
    proximity = 1;
    insideWindow = true;
  } else if (at >= start - CONFOUNDER_EDGE_DAYS * DAY_MS && at <= end + CONFOUNDER_EDGE_DAYS * DAY_MS) {
    proximity = 0.5;
  }
  if (proximity === 0) return null;
  const overlap = overlapScore(candidate);
  return {
    ...candidate,
    overlap,
    proximity,
    score: Math.round(overlap * proximity * 1000) / 1000,
    insideWindow,
  };
}

export function rankConfounders(candidates: readonly ConfounderCandidate[], window: ConfounderWindow): ScoredConfounder[] {
  const scored: ScoredConfounder[] = [];
  for (const candidate of candidates) {
    const s = scoreConfounder(candidate, window);
    if (s) scored.push(s);
  }
  return scored.sort((a, b) => b.score - a.score || parseTimestamp(b.at) - parseTimestamp(a.at) || a.ref.localeCompare(b.ref));
}

export function isHighConfounder(c: ScoredConfounder): boolean {
  return c.score >= HIGH_CONFOUNDER_THRESHOLD;
}
