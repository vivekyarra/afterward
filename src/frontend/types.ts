/** View-model types mirrored from the resolver layer. Only types are imported at build time. */

export type Tone = 'neutral' | 'info' | 'good' | 'bad' | 'warn';

export interface BadgeState {
  label: string;
  tone: Tone;
  detail: string;
}

export interface MeasurabilityResult {
  measurable: boolean;
  mde: number;
  targetDelta: number;
  windowDays: number;
  baselineDays: number;
  baselineMean: number;
  baselineSd: number;
  weeklyAverage: number;
  smallestWindowDays: number | null;
  explanation: string;
  suggestedAlternative: { metricId: string; metricName: string; mde: number; weeklyAverage: number } | null;
  metricId: string;
  metricName: string;
  baselineFrom: string;
  baselineTo: string;
  delta: number;
  direction: 'increase' | 'decrease';
}

export interface MeasurabilityView {
  measurable: boolean;
  mde: number | null;
  targetDelta: number;
  windowDays: number;
  baselineDays: number;
  baselineMean: number;
  baselineSd: number;
  weeklyAverage: number;
  smallestWindowDays: number | null;
  explanation: string;
  baselineFrom: string | null;
  baselineTo: string | null;
  suggestedAlternative: { metricId: string; metricName: string; mde: number; explanation: string } | null;
}

export interface BetView {
  id: string;
  epicKey: string;
  epicSummary: string;
  projectKey: string;
  status: 'draft' | 'refused' | 'accepted' | 'measuring' | 'closed' | 'rejected';
  metricId: string;
  metricName: string;
  metricKind: string;
  source: string;
  scopeType: string;
  scopeValues: string[];
  delta: number;
  direction: 'increase' | 'decrease';
  windowDays: number;
  guardrails: { id: string; name: string; worseDirection: 'increase' | 'decrease'; margin: number }[];
  createdBy: string;
  createdAt: string;
  acceptedAt: string | null;
  autoAccepted: boolean;
  draftRationale: string;
  refusal: string | null;
  measurability: MeasurabilityView | null;
  goLiveAt: string | null;
  goLivePrecision: 'deployment' | 'flag_activation' | 'release_date' | null;
  goLiveSource: string | null;
  baselineFrom: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  flagKey: string | null;
  progress: { day: number; windowDays: number; effect: number | null } | null;
  origin: 'site' | 'backfill' | 'apache' | 'public';
  publicData: boolean;
}

export interface VerdictView {
  verdict: string;
  headline: string;
  effect: number | null;
  lo: number | null;
  hi: number | null;
  benefitEffect: number | null;
  targetDelta: number;
  direction: 'increase' | 'decrease';
  method: string;
  grade: string;
  gradeReason: string;
  explanation: string;
  recordedAt: string;
  goLiveAt: string;
  goLivePrecision: 'deployment' | 'flag_activation' | 'release_date';
  baselineFrom: string;
  baselineTo: string;
  windowFrom: string;
  windowTo: string;
  baselineDays: number;
  windowDays: number;
  observedTotal: number;
  counterfactualTotal: number;
  expectedEvents: number | null;
  lowVolume: boolean;
  insufficientVolume: boolean;
  controlFit: { used: boolean; mape: number | null; controls: { id: string; name: string; weight: number }[] } | null;
  confounders: { ref: string; title: string; kind: string; at: string; overlap: number; proximity: number; score: number; blocksAttribution: boolean; url: string | null; insideWindow: boolean }[];
  blockingConfounder: { title: string; kind: string; at: string; score: number; url: string | null } | null;
  guardrails: { name: string; effect: number; margin: number; breached: boolean; tone: 'breached' | 'ok'; worseDirection?: string; worseningEffect?: number }[];
  cohort: { used: boolean; brokenSplit: boolean; detail: string; method: string | null; effect: number | null; lo: number | null; hi: number | null; exposedRate: number | null; controlRate: number | null };
}

export interface NextStepView {
  kind: string;
  title: string;
  detail: string;
  approvalLabel: string;
  executes: boolean;
  requiresHumanApproval: true;
  approved: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  resultNote: string | null;
}

export interface PrecedentView {
  betId: string;
  epicKey: string;
  epicSummary: string;
  metricName: string;
  verdict: string;
  headline: string;
  explanation: string;
  grade: string;
  effect: number | null;
  closedAt: string;
  similarity: number;
}

export interface GoLiveView {
  at: string | null;
  precision: 'deployment' | 'flag_activation' | 'release_date' | null;
  source: string | null;
  note: string;
  degraded: boolean;
  degradedReason: string | null;
}

export interface IssueContextView {
  issueKey: string;
  epicKey: string | null;
  isParentBet: boolean;
  isEpic: boolean;
  epicSummary: string;
  issueType: string;
  bet: BetView | null;
  badge: BadgeState | null;
  verdict: VerdictView | null;
  nextStep: NextStepView | null;
  goLive: GoLiveView | null;
  precedents: PrecedentView[];
  metrics: { id: string; name: string }[];
  today: string;
  canDraft: boolean;
  siteUrl: string | null;
  isAdmin: boolean;
}

export interface LedgerRow {
  bet: BetView;
  badge: BadgeState;
  verdict: VerdictView | null;
  nextStep: NextStepView | null;
  daysOpen: number | null;
}

export interface LedgerSummary {
  months: number;
  fromDay: string;
  measured: number;
  hit: number;
  partial: number;
  miss: number;
  harm: number;
  worked: number;
  didnt: number;
  cantTell: number;
  learningRatePct: number | null;
  open: number;
  drafts: number;
  refused: number;
  headline: string;
}

/** separate group for real public/backfilled releases in guardrail mode. */
export interface LedgerHistoryGroup {
  total: number;
  withinGuardrail: number;
  raisedBugReports: number;
  cantTell: number;
  headline: string;
  /** Average change across all measured past releases, with a 90% range. */
  average: { effect: number; lo: number; hi: number; releases: number; verdict: 'Within guardrail' | 'Raised bug reports' | "Can't tell" } | null;
}

export interface LedgerView {
  scope: 'project' | 'all';
  projectKey: string | null;
  projectName?: string;
  today: string;
  /** Combined header: bets group · past-releases guardrail group. */
  header: string;
  summary: LedgerSummary;
  history: LedgerHistoryGroup;
  historyRows: LedgerRow[];
  rows: LedgerRow[];
  importedProjects: { projectKey: string; label: string; source: 'public-dataset' | 'apache'; count: number; measured: number }[];
  attribution: string;
  siteUrl: string | null;
  isAdmin: boolean;
}

export interface Settings {
  posthogHost: string;
  posthogProjectId: string;
  posthogConfigured: boolean;
  queryKeys: { q1: string; q2: string; q3: string };
  connectionIds: { outcomeReports: string; posthogFlags: string };
  autoAcceptBuiltin: boolean;
  csatFieldId: string;
  ttrFieldId: string;
  apacheProjectKey: string;
  publicLedgerUrl: string;
  historyMargin: number;
}

export interface EdgeHealth {
  key: string;
  label: string;
  present: boolean;
  count: number;
  scopes: string[];
  impact: string;
}

export interface GraphHealthReport {
  checkedAt: string;
  probedEpics: { epicKey: string; footprintSource: 'graph' | 'rest'; degraded: boolean }[];
  edges: EdgeHealth[];
  missingScopes: string[];
  topAction: { title: string; detail: string };
  overall: 'live' | 'partial' | 'empty' | 'unprobed';
  queriesConfigured: { q1: boolean; q2: boolean; q3: boolean };
  connectors: { outcomeReports: boolean; posthogFlags: boolean };
  posthogConfigured: boolean;
  notes: string[];
}

export interface JobView {
  id: string;
  kind: 'backfill' | 'measure';
  status: 'queued' | 'running' | 'done' | 'failed';
  total: number;
  done: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  mode: 'jira' | 'apache' | 'public-dataset';
  label: string;
  measured: number;
  skipped: number;
  byVerdict: Record<string, number>;
  errors: string[];
  note: string | null;
}

export interface AuditRecord {
  id?: number;
  actor: string;
  action: string;
  target: string;
  at: string;
  detail?: string;
}

export interface AdminState {
  settings: Settings;
  isAdmin: boolean;
  actor: string | null;
  siteUrl: string | null;
  graphHealth: GraphHealthReport | null;
  jobs: JobView[];
  audit: AuditRecord[];
  counts: { bets: number; importedApache: number; importedPublicDataset: number; backfilled: number; site: number };
}
