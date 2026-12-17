/**
 * Afterward outcome engine — shared types.
 * Pure, deterministic, no I/O. Every number a user sees comes from these functions.
 */

export type Direction = 'increase' | 'decrease';
export type MetricKind = 'count' | 'continuous';
/**
 * Bet verdicts (intent known) plus history guardrail verdicts (intent unknown).
 * History releases never receive Hit/Partial/Miss.
 */
export type HistoryVerdict = 'Within guardrail' | 'Raised bug reports' | "Can't tell";
export type Verdict = 'Hit' | 'Partial' | 'Miss' | 'Harm' | "Can't tell" | 'Within guardrail' | 'Raised bug reports';
export type Grade = 'A' | 'B' | 'C' | 'D';
export type GoLivePrecision = 'deployment' | 'flag_activation' | 'release_date';

export interface SeriesPoint {
  /** UTC calendar day, YYYY-MM-DD */
  day: string;
  value: number;
}

export interface GuardrailInput {
  id: string;
  name: string;
  /** Which direction is worse for the business. */
  worseDirection: Direction;
  /** Allowed relative worsening before it counts as Harm (e.g. 0.05 = 5%). */
  margin: number;
  kind: MetricKind;
  points: SeriesPoint[];
  /** Comparable series not touched in the window. */
  controls?: ControlSeries[];
}

export interface ControlSeries {
  id: string;
  name?: string;
  points: SeriesPoint[];
}

export interface BetDefinition {
  id?: string;
  metricId: string;
  metricName?: string;
  kind: MetricKind;
  /** Target relative effect, positive magnitude. Direction comes from `direction`. */
  delta: number;
  direction: Direction;
  windowDays: number;
  /** First day the change was live. UTC calendar day. */
  goLiveDay: string;
}

export type OverlapReason =
  | 'same_component'
  | 'same_request_type'
  | 'same_metric_scope'
  | 'linked_incident'
  | 'same_team_other_component';

export interface ConfounderCandidate {
  ref: string;
  title: string;
  kind: 'work_item' | 'version' | 'flag' | 'incident';
  url?: string;
  /** When the other change/incident happened (ISO timestamp or YYYY-MM-DD). */
  at: string;
  overlapReasons: OverlapReason[];
  /** Optional explicit override of the overlap component (0..1). */
  overlap?: number;
}

export interface ScoredConfounder extends ConfounderCandidate {
  overlap: number;
  proximity: number;
  score: number;
  insideWindow: boolean;
}

export interface CohortArm {
  users: number;
  /** For proportion metrics. */
  conversions?: number;
  /** For mean metrics. */
  mean?: number;
  variance?: number;
}

export interface FlagCohortInput {
  flagKey?: string;
  metricKind: 'proportion' | 'mean';
  exposed: CohortArm;
  control: CohortArm;
  /** Expected share of users in the exposed arm. Defaults to 0.5. */
  expectedSplit?: number;
  /** Significance level for the sample-ratio check. Defaults to 0.001. */
  ratioAlpha?: number;
}

export type GuardrailSeriesInput = GuardrailInput;

export interface MeasurementInput {
  bet: BetDefinition;
  /** Daily series for the bet metric, covering [goLive - baseline, goLive + window - 1]. */
  points: SeriesPoint[];
  /** Comparable series the graph says were not touched in the window. */
  controls?: ControlSeries[];
  guardrails?: GuardrailSeriesInput[];
  confounders?: ConfounderCandidate[];
  cohort?: FlagCohortInput;
  /** deployment = exact production go-live; release_date = lower precision fallback. */
  goLivePrecision: GoLivePrecision;
  /** Override baseline length; must be >= max(28, 2 * windowDays). */
  baselineDays?: number;
}

export interface GuardrailResult {
  id: string;
  name: string;
  effect: number;
  lo: number;
  hi: number;
  margin: number;
  worseDirection: Direction;
  /** Positive means worse than expected. */
  worseningEffect: number;
  breached: boolean;
}

export interface CohortResult {
  used: boolean;
  brokenSplit: boolean;
  splitPValue?: number;
  effect?: number;
  lo?: number;
  hi?: number;
  pValue?: number;
  method?: string;
  exposedRate?: number;
  controlRate?: number;
  detail?: string;
}

export interface CounterfactualSummary {
  method: 'weighted_control' | 'interrupted_time_series' | 'calibrated_forecast';
  controlsUsed: { id: string; name?: string; weight: number }[];
  baselineMaPE: number | null;
  baselineDays: number;
  windowDays: number;
}

export interface VerdictResult {
  verdict: Verdict;
  /** Relative effect over the window (e.g. 0.11 = +11%). Null when no estimate is possible. */
  effect: number | null;
  lo: number | null;
  hi: number | null;
  /** Effect expressed in the intended direction (benefit space). */
  benefitEffect: number | null;
  benefitLo: number | null;
  benefitHi: number | null;
  targetDelta: number;
  alpha: number;
  observedTotal: number;
  counterfactualTotal: number;
  expectedEvents: number | null;
  lowVolume: boolean;
  insufficientVolume: boolean;
  method: string;
  counterfactual: CounterfactualSummary;
  grade: Grade;
  gradeReason: string;
  gradeScore: number;
  explanation: string;
  headline: string;
  goLivePrecision: GoLivePrecision;
  confounders: ScoredConfounder[];
  highConfounders: ScoredConfounder[];
  blockingConfounder: ScoredConfounder | null;
  guardrails: GuardrailResult[];
  cohort: CohortResult;
  baselineFrom: string;
  baselineTo: string;
  windowFrom: string;
  windowTo: string;
}
