import type { Direction, Grade, GuardrailInput, MetricKind, Verdict, VerdictResult } from '../../../engine';

export type BetStatus = 'draft' | 'accepted' | 'rejected' | 'refused' | 'measuring' | 'closed';
/** Bet verdicts plus guardrail-mode history verdicts (§6.6). History releases never get Hit/Partial/Miss. */
export type VerdictName = Verdict;

export interface BetRecord {
  id: string;
  epicKey: string;
  epicId: string;
  projectKey: string;
  epicSummary: string;
  metricId: string;
  metricName: string;
  metricKind: MetricKind;
  scopeType: string;
  scopeValues: string[];
  /** Metric source: 'builtin' | 'posthog'. */
  source: string;
  sourceQuery: Record<string, unknown>;
  delta: number;
  direction: Direction;
  windowDays: number;
  guardrails: GuardrailInput[];
  status: BetStatus;
  createdBy: string;
  createdAt: string;
  acceptedAt: string | null;
  autoAccepted: boolean;
  draftRationale: string;
  refusal: string | null;
  measurability: Record<string, unknown> | null;
  goLiveAt: string | null;
  goLivePrecision: 'deployment' | 'flag_activation' | 'release_date' | null;
  goLiveSource: string | null;
  baselineFrom: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  flagKey: string | null;
  cohortMetricKind: 'proportion' | 'mean' | null;
  /** Latest in-window progress snapshot for the badge ("Measuring · day 9/21 · trending +6%"). */
  progress: { day: number; windowDays: number; effect: number | null } | null;
}

export interface VerdictRecord {
  betId: string;
  verdict: VerdictName;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  grade: Grade;
  gradeReason: string;
  headline: string;
  explanation: string;
  createdAt: string;
  /** Full VerdictResult for the card and report. */
  result: VerdictResult;
}

export interface MeasurementRecord {
  betId: string;
  goLiveAt: string;
  goLivePrecision: 'deployment' | 'flag_activation' | 'release_date';
  baselineFrom: string;
  windowTo: string;
  method: string;
  updatedAt: string;
}

export interface ConfounderRecord {
  betId: string;
  ref: string;
  kind: string;
  title: string;
  url: string | null;
  at: string;
  overlap: number;
  proximity: number;
  score: number;
}

export interface JobRecord {
  id: string;
  kind: 'backfill' | 'measure';
  status: 'queued' | 'running' | 'done' | 'failed';
  total: number;
  done: number;
  cursor: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  detail: Record<string, unknown>;
}

export interface AuditRecord {
  id?: number;
  actor: string;
  action: string;
  target: string;
  at: string;
  detail?: string;
}

export interface NewBetInput extends Omit<BetRecord, 'id' | 'createdAt' | 'acceptedAt'> {
  id?: string;
}

export interface Store {
  ensureSchema(): Promise<void>;
  insertBet(bet: BetRecord): Promise<void>;
  updateBet(id: string, patch: Partial<BetRecord>): Promise<void>;
  getBet(id: string): Promise<BetRecord | undefined>;
  findBetByEpic(epicKey: string): Promise<BetRecord | undefined>;
  listBets(filter?: { status?: BetStatus; projectKey?: string }): Promise<BetRecord[]>;
  /** Delete one bet and its measurements, verdict and confounders. Used to remove imported history. */
  deleteBet(id: string): Promise<void>;
  deleteAllData(): Promise<void>;

  upsertSeries(metricId: string, points: { day: string; value: number }[]): Promise<void>;
  getSeries(metricId: string, fromDay: string, toDay: string): Promise<{ day: string; value: number }[]>;
  setMetric(metric: { id: string; kind: string; source: string; query: Record<string, unknown>; scopeType: string; scopeValues: string[] }): Promise<void>;
  getMetric(id: string): Promise<{ id: string; kind: string; source: string; query: Record<string, unknown>; scopeType: string; scopeValues: string[] } | undefined>;

  saveMeasurement(m: MeasurementRecord): Promise<void>;
  getMeasurement(betId: string): Promise<MeasurementRecord | undefined>;

  saveVerdict(v: VerdictRecord): Promise<void>;
  getVerdict(betId: string): Promise<VerdictRecord | undefined>;
  listVerdicts(filter?: { projectKey?: string }): Promise<VerdictRecord[]>;

  replaceConfounders(betId: string, confounders: ConfounderRecord[]): Promise<void>;
  listConfounders(betId: string): Promise<ConfounderRecord[]>;

  saveJob(job: JobRecord): Promise<void>;
  getJob(id: string): Promise<JobRecord | undefined>;
  listJobs(kind?: string): Promise<JobRecord[]>;

  addAudit(entry: Omit<AuditRecord, 'id'>): Promise<void>;
  listAudit(limit?: number): Promise<AuditRecord[]>;
}
