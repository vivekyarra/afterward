import sql, { migrationRunner } from '@forge/sql';
import type {
  AuditRecord,
  BetRecord,
  ConfounderRecord,
  JobRecord,
  MeasurementRecord,
  Store,
  VerdictRecord,
} from './types';

let schemaReady: Promise<void> | null = null;

const MIGRATIONS: [string, string][] = [
  [
    'v001_bets',
    `CREATE TABLE IF NOT EXISTS bets (
      id VARCHAR(64) PRIMARY KEY,
      epic_key VARCHAR(64) NOT NULL,
      epic_id VARCHAR(64) NOT NULL,
      project_key VARCHAR(64) NOT NULL,
      epic_summary TEXT NOT NULL,
      metric_id VARCHAR(255) NOT NULL,
      metric_name VARCHAR(255) NOT NULL,
      metric_kind VARCHAR(16) NOT NULL,
      scope_type VARCHAR(64) NOT NULL,
      scope_values_json TEXT NOT NULL,
      source VARCHAR(32) NOT NULL,
      source_query_json TEXT NOT NULL,
      delta DOUBLE NOT NULL,
      direction VARCHAR(16) NOT NULL,
      window_days INT NOT NULL,
      guardrails_json TEXT NOT NULL,
      status VARCHAR(16) NOT NULL,
      created_by VARCHAR(128) NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      accepted_at VARCHAR(32) NULL,
      auto_accepted TINYINT(1) NOT NULL DEFAULT 0,
      draft_rationale TEXT NOT NULL,
      refusal TEXT NULL,
      measurability_json TEXT NULL,
      go_live_at VARCHAR(32) NULL,
      go_live_precision VARCHAR(16) NULL,
      go_live_source VARCHAR(64) NULL,
      baseline_from VARCHAR(16) NULL,
      window_from VARCHAR(16) NULL,
      window_to VARCHAR(16) NULL,
      flag_key VARCHAR(255) NULL,
      cohort_metric_kind VARCHAR(16) NULL,
      progress_json TEXT NULL,
      INDEX idx_bets_project (project_key, created_at),
      INDEX idx_bets_epic (epic_key),
      INDEX idx_bets_status (status)
    )`,
  ],
  [
    'v002_metrics',
    `CREATE TABLE IF NOT EXISTS metrics (
      id VARCHAR(255) PRIMARY KEY,
      kind VARCHAR(16) NOT NULL,
      source VARCHAR(32) NOT NULL,
      query_json TEXT NOT NULL,
      scope_type VARCHAR(64) NOT NULL,
      scope_values_json TEXT NOT NULL
    )`,
  ],
  [
    'v003_series',
    `CREATE TABLE IF NOT EXISTS \`series\` (
      metric_id VARCHAR(255) NOT NULL,
      day VARCHAR(16) NOT NULL,
      value DOUBLE NOT NULL,
      PRIMARY KEY (metric_id, day)
    )`,
  ],
  [
    'v004_measurements',
    `CREATE TABLE IF NOT EXISTS measurements (
      bet_id VARCHAR(64) PRIMARY KEY,
      go_live_at VARCHAR(32) NOT NULL,
      go_live_precision VARCHAR(16) NOT NULL,
      baseline_from VARCHAR(16) NOT NULL,
      window_to VARCHAR(16) NOT NULL,
      method VARCHAR(64) NOT NULL,
      updated_at VARCHAR(32) NOT NULL
    )`,
  ],
  [
    'v005_verdicts',
    `CREATE TABLE IF NOT EXISTS verdicts (
      bet_id VARCHAR(64) PRIMARY KEY,
      verdict VARCHAR(32) NOT NULL,
      effect DOUBLE NULL,
      lo DOUBLE NULL,
      hi DOUBLE NULL,
      grade VARCHAR(2) NOT NULL,
      grade_reason TEXT NOT NULL,
      headline VARCHAR(255) NOT NULL,
      explanation TEXT NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      result_json LONGTEXT NOT NULL,
      INDEX idx_verdicts_created (created_at)
    )`,
  ],
  [
    'v006_confounders',
    `CREATE TABLE IF NOT EXISTS confounders (
      bet_id VARCHAR(64) NOT NULL,
      ref VARCHAR(255) NOT NULL,
      kind VARCHAR(32) NOT NULL,
      title TEXT NOT NULL,
      url TEXT NULL,
      at VARCHAR(32) NOT NULL,
      overlap DOUBLE NOT NULL,
      proximity DOUBLE NOT NULL,
      score DOUBLE NOT NULL,
      PRIMARY KEY (bet_id, ref)
    )`,
  ],
  [
    'v007_audit',
    `CREATE TABLE IF NOT EXISTS audit (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      actor VARCHAR(128) NOT NULL,
      action VARCHAR(128) NOT NULL,
      target VARCHAR(255) NOT NULL,
      at VARCHAR(32) NOT NULL,
      detail TEXT NULL,
      INDEX idx_audit_at (at)
    )`,
  ],
  [
    'v008_jobs',
    `CREATE TABLE IF NOT EXISTS jobs (
      id VARCHAR(64) PRIMARY KEY,
      kind VARCHAR(32) NOT NULL,
      status VARCHAR(16) NOT NULL,
      total INT NOT NULL DEFAULT 0,
      done INT NOT NULL DEFAULT 0,
      \`cursor\` VARCHAR(255) NULL,
      error TEXT NULL,
      detail_json TEXT NOT NULL,
      created_at VARCHAR(32) NOT NULL,
      updated_at VARCHAR(32) NOT NULL,
      INDEX idx_jobs_kind (kind, created_at)
    )`,
  ],
];

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

type Row = Record<string, unknown>;

async function rows<T = Row>(query: string, params: unknown[] = []): Promise<T[]> {
  const res = await sql.prepare(query).bindParams(...params).execute();
  return (res.rows as unknown as T[]) ?? [];
}

function rowToBet(r: Row): BetRecord {
  return {
    id: String(r.id),
    epicKey: String(r.epic_key),
    epicId: String(r.epic_id),
    projectKey: String(r.project_key),
    epicSummary: String(r.epic_summary),
    metricId: String(r.metric_id),
    metricName: String(r.metric_name),
    metricKind: r.metric_kind as BetRecord['metricKind'],
    scopeType: String(r.scope_type),
    scopeValues: parseJson<string[]>(r.scope_values_json, []),
    source: String(r.source),
    sourceQuery: parseJson<Record<string, unknown>>(r.source_query_json, {}),
    delta: Number(r.delta),
    direction: r.direction as BetRecord['direction'],
    windowDays: Number(r.window_days),
    guardrails: parseJson<BetRecord['guardrails']>(r.guardrails_json, []),
    status: r.status as BetRecord['status'],
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    acceptedAt: r.accepted_at === null ? null : String(r.accepted_at),
    autoAccepted: Boolean(Number(r.auto_accepted)),
    draftRationale: String(r.draft_rationale),
    refusal: r.refusal === null ? null : String(r.refusal),
    measurability: parseJson<Record<string, unknown> | null>(r.measurability_json, null),
    goLiveAt: r.go_live_at === null ? null : String(r.go_live_at),
    goLivePrecision: r.go_live_precision === null ? null : (String(r.go_live_precision) as BetRecord['goLivePrecision']),
    goLiveSource: r.go_live_source === null ? null : String(r.go_live_source),
    baselineFrom: r.baseline_from === null ? null : String(r.baseline_from),
    windowFrom: r.window_from === null ? null : String(r.window_from),
    windowTo: r.window_to === null ? null : String(r.window_to),
    flagKey: r.flag_key === null ? null : String(r.flag_key),
    cohortMetricKind: r.cohort_metric_kind === null ? null : (String(r.cohort_metric_kind) as BetRecord['cohortMetricKind']),
    progress: parseJson<BetRecord['progress']>(r.progress_json, null),
  };
}

/** Forge SQL implementation. All state lives inside the installation's Atlassian-hosted SQL. */
export class SqlStore implements Store {
  async ensureSchema(): Promise<void> {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const [name, statement] of MIGRATIONS) migrationRunner.enqueue(name, statement);
        await migrationRunner.run();
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async insertBet(bet: BetRecord): Promise<void> {
    await sql
      .prepare(
        `INSERT INTO bets (id, epic_key, epic_id, project_key, epic_summary, metric_id, metric_name, metric_kind, scope_type, scope_values_json,
          source, source_query_json, delta, direction, window_days, guardrails_json, status, created_by, created_at, accepted_at, auto_accepted,
          draft_rationale, refusal, measurability_json, go_live_at, go_live_precision, go_live_source, baseline_from, window_from, window_to, flag_key, cohort_metric_kind, progress_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .bindParams(
        bet.id,
        bet.epicKey,
        bet.epicId,
        bet.projectKey,
        bet.epicSummary,
        bet.metricId,
        bet.metricName,
        bet.metricKind,
        bet.scopeType,
        JSON.stringify(bet.scopeValues),
        bet.source,
        JSON.stringify(bet.sourceQuery),
        bet.delta,
        bet.direction,
        bet.windowDays,
        JSON.stringify(bet.guardrails),
        bet.status,
        bet.createdBy,
        bet.createdAt,
        bet.acceptedAt,
        bet.autoAccepted ? 1 : 0,
        bet.draftRationale,
        bet.refusal,
        bet.measurability ? JSON.stringify(bet.measurability) : null,
        bet.goLiveAt,
        bet.goLivePrecision,
        bet.goLiveSource,
        bet.baselineFrom,
        bet.windowFrom,
        bet.windowTo,
        bet.flagKey,
        bet.cohortMetricKind,
        bet.progress ? JSON.stringify(bet.progress) : null,
      )
      .execute();
  }

  async updateBet(id: string, patch: Partial<BetRecord>): Promise<void> {
    const columns: Record<string, { col: string; encode?: (v: unknown) => unknown }> = {
      epicKey: { col: 'epic_key' },
      epicId: { col: 'epic_id' },
      projectKey: { col: 'project_key' },
      epicSummary: { col: 'epic_summary' },
      metricId: { col: 'metric_id' },
      metricName: { col: 'metric_name' },
      metricKind: { col: 'metric_kind' },
      scopeType: { col: 'scope_type' },
      scopeValues: { col: 'scope_values_json', encode: JSON.stringify },
      source: { col: 'source' },
      sourceQuery: { col: 'source_query_json', encode: JSON.stringify },
      delta: { col: 'delta' },
      direction: { col: 'direction' },
      windowDays: { col: 'window_days' },
      guardrails: { col: 'guardrails_json', encode: JSON.stringify },
      status: { col: 'status' },
      acceptedAt: { col: 'accepted_at' },
      autoAccepted: { col: 'auto_accepted', encode: (v) => (v ? 1 : 0) },
      draftRationale: { col: 'draft_rationale' },
      refusal: { col: 'refusal' },
      measurability: { col: 'measurability_json', encode: (v) => (v === null ? null : JSON.stringify(v)) },
      goLiveAt: { col: 'go_live_at' },
      goLivePrecision: { col: 'go_live_precision' },
      goLiveSource: { col: 'go_live_source' },
      baselineFrom: { col: 'baseline_from' },
      windowFrom: { col: 'window_from' },
      windowTo: { col: 'window_to' },
      flagKey: { col: 'flag_key' },
      cohortMetricKind: { col: 'cohort_metric_kind' },
      progress: { col: 'progress_json', encode: (v) => (v === null || v === undefined ? null : JSON.stringify(v)) },
    };
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of Object.entries(patch)) {
      const def = columns[key];
      if (!def) continue;
      sets.push(`${def.col} = ?`);
      params.push(def.encode ? def.encode(value) : value);
    }
    if (!sets.length) return;
    params.push(id);
    await sql.prepare(`UPDATE bets SET ${sets.join(', ')} WHERE id = ?`).bindParams(...params).execute();
  }

  async getBet(id: string): Promise<BetRecord | undefined> {
    const r = await rows('SELECT * FROM bets WHERE id = ? LIMIT 1', [id]);
    return r[0] ? rowToBet(r[0]) : undefined;
  }

  async findBetByEpic(epicKey: string): Promise<BetRecord | undefined> {
    const r = await rows('SELECT * FROM bets WHERE epic_key = ? ORDER BY created_at DESC LIMIT 1', [epicKey]);
    return r[0] ? rowToBet(r[0]) : undefined;
  }

  async listBets(filter?: { status?: BetRecord['status']; projectKey?: string }): Promise<BetRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter?.status) {
      where.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.projectKey) {
      where.push('project_key = ?');
      params.push(filter.projectKey);
    }
    const r = await rows(`SELECT * FROM bets ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`, params);
    return r.map(rowToBet);
  }

  async deleteBet(id: string): Promise<void> {
    for (const [table, column] of [
      ['confounders', 'bet_id'],
      ['verdicts', 'bet_id'],
      ['measurements', 'bet_id'],
    ] as const) {
      await sql.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).bindParams(id).execute();
    }
    await sql.prepare('DELETE FROM bets WHERE id = ?').bindParams(id).execute();
  }

  async deleteAllData(): Promise<void> {
    for (const t of ['confounders', 'verdicts', 'measurements', '`series`', 'metrics', 'jobs', 'audit', 'bets']) {
      await sql.prepare(`DELETE FROM ${t}`).execute();
    }
  }

  async upsertSeries(metricId: string, points: { day: string; value: number }[]): Promise<void> {
    // One statement per 200 days: a request per day is too slow for history imports.
    for (let i = 0; i < points.length; i += 200) {
      const chunk = points.slice(i, i + 200);
      await sql
        .prepare(`INSERT INTO \`series\` (metric_id, day, value) VALUES ${chunk.map(() => '(?, ?, ?)').join(', ')} ON DUPLICATE KEY UPDATE value = VALUES(value)`)
        .bindParams(...chunk.flatMap((p) => [metricId, p.day, p.value]))
        .execute();
    }
  }

  async getSeries(metricId: string, fromDay: string, toDay: string): Promise<{ day: string; value: number }[]> {
    const r = await rows<{ day: string; value: number }>(
      'SELECT day, value FROM `series` WHERE metric_id = ? AND day >= ? AND day <= ? ORDER BY day ASC',
      [metricId, fromDay, toDay],
    );
    return r.map((x) => ({ day: String(x.day), value: Number(x.value) }));
  }

  async setMetric(metric: { id: string; kind: string; source: string; query: Record<string, unknown>; scopeType: string; scopeValues: string[] }): Promise<void> {
    await sql
      .prepare(
        `INSERT INTO metrics (id, kind, source, query_json, scope_type, scope_values_json) VALUES (?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE kind=VALUES(kind), source=VALUES(source), query_json=VALUES(query_json), scope_type=VALUES(scope_type), scope_values_json=VALUES(scope_values_json)`,
      )
      .bindParams(metric.id, metric.kind, metric.source, JSON.stringify(metric.query), metric.scopeType, JSON.stringify(metric.scopeValues))
      .execute();
  }

  async getMetric(id: string) {
    const r = await rows('SELECT * FROM metrics WHERE id = ? LIMIT 1', [id]);
    const row = r[0];
    if (!row) return undefined;
    return {
      id: String(row.id),
      kind: String(row.kind),
      source: String(row.source),
      query: parseJson<Record<string, unknown>>(row.query_json, {}),
      scopeType: String(row.scope_type),
      scopeValues: parseJson<string[]>(row.scope_values_json, []),
    };
  }

  async saveMeasurement(m: MeasurementRecord): Promise<void> {
    await sql
      .prepare(
        `INSERT INTO measurements (bet_id, go_live_at, go_live_precision, baseline_from, window_to, method, updated_at) VALUES (?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE go_live_at=VALUES(go_live_at), go_live_precision=VALUES(go_live_precision), baseline_from=VALUES(baseline_from), window_to=VALUES(window_to), method=VALUES(method), updated_at=VALUES(updated_at)`,
      )
      .bindParams(m.betId, m.goLiveAt, m.goLivePrecision, m.baselineFrom, m.windowTo, m.method, m.updatedAt)
      .execute();
  }

  async getMeasurement(betId: string): Promise<MeasurementRecord | undefined> {
    const r = await rows('SELECT * FROM measurements WHERE bet_id = ? LIMIT 1', [betId]);
    const row = r[0];
    if (!row) return undefined;
    return {
      betId: String(row.bet_id),
      goLiveAt: String(row.go_live_at),
      goLivePrecision: row.go_live_precision as MeasurementRecord['goLivePrecision'],
      baselineFrom: String(row.baseline_from),
      windowTo: String(row.window_to),
      method: String(row.method),
      updatedAt: String(row.updated_at),
    };
  }

  async saveVerdict(v: VerdictRecord): Promise<void> {
    await sql
      .prepare(
        `INSERT INTO verdicts (bet_id, verdict, effect, lo, hi, grade, grade_reason, headline, explanation, created_at, result_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE verdict=VALUES(verdict), effect=VALUES(effect), lo=VALUES(lo), hi=VALUES(hi), grade=VALUES(grade), grade_reason=VALUES(grade_reason), headline=VALUES(headline), explanation=VALUES(explanation), created_at=VALUES(created_at), result_json=VALUES(result_json)`,
      )
      .bindParams(v.betId, v.verdict, v.effect, v.lo, v.hi, v.grade, v.gradeReason, v.headline, v.explanation, v.createdAt, JSON.stringify(v.result))
      .execute();
  }

  private rowToVerdict(row: Row): VerdictRecord {
    return {
      betId: String(row.bet_id),
      verdict: row.verdict as VerdictRecord['verdict'],
      effect: row.effect === null ? null : Number(row.effect),
      lo: row.lo === null ? null : Number(row.lo),
      hi: row.hi === null ? null : Number(row.hi),
      grade: row.grade as VerdictRecord['grade'],
      gradeReason: String(row.grade_reason),
      headline: String(row.headline),
      explanation: String(row.explanation),
      createdAt: String(row.created_at),
      result: parseJson<VerdictRecord['result']>(row.result_json, {} as VerdictRecord['result']),
    };
  }

  async getVerdict(betId: string): Promise<VerdictRecord | undefined> {
    const r = await rows('SELECT * FROM verdicts WHERE bet_id = ? LIMIT 1', [betId]);
    return r[0] ? this.rowToVerdict(r[0]) : undefined;
  }

  async listVerdicts(filter?: { projectKey?: string }): Promise<VerdictRecord[]> {
    if (filter?.projectKey) {
      const r = await rows(
        'SELECT v.* FROM verdicts v INNER JOIN bets b ON b.id = v.bet_id WHERE b.project_key = ? ORDER BY v.created_at DESC',
        [filter.projectKey],
      );
      return r.map((x) => this.rowToVerdict(x));
    }
    const r = await rows('SELECT * FROM verdicts ORDER BY created_at DESC');
    return r.map((x) => this.rowToVerdict(x));
  }

  async replaceConfounders(betId: string, confounders: ConfounderRecord[]): Promise<void> {
    await sql.prepare('DELETE FROM confounders WHERE bet_id = ?').bindParams(betId).execute();
    const stmt = sql.prepare('INSERT INTO confounders (bet_id, ref, kind, title, url, at, overlap, proximity, score) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const c of confounders) {
      await stmt.bindParams(betId, c.ref, c.kind, c.title, c.url, c.at, c.overlap, c.proximity, c.score).execute();
    }
  }

  async listConfounders(betId: string): Promise<ConfounderRecord[]> {
    const r = await rows('SELECT * FROM confounders WHERE bet_id = ? ORDER BY score DESC', [betId]);
    return r.map((row) => ({
      betId: String(row.bet_id),
      ref: String(row.ref),
      kind: String(row.kind),
      title: String(row.title),
      url: row.url === null ? null : String(row.url),
      at: String(row.at),
      overlap: Number(row.overlap),
      proximity: Number(row.proximity),
      score: Number(row.score),
    }));
  }

  async saveJob(job: JobRecord): Promise<void> {
    await sql
      .prepare(
        `INSERT INTO jobs (id, kind, status, total, done, \`cursor\`, error, detail_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE status=VALUES(status), total=VALUES(total), done=VALUES(done), \`cursor\`=VALUES(\`cursor\`), error=VALUES(error), detail_json=VALUES(detail_json), updated_at=VALUES(updated_at)`,
      )
      .bindParams(job.id, job.kind, job.status, job.total, job.done, job.cursor, job.error, JSON.stringify(job.detail), job.createdAt, job.updatedAt)
      .execute();
  }

  private rowToJob(row: Row): JobRecord {
    return {
      id: String(row.id),
      kind: row.kind as JobRecord['kind'],
      status: row.status as JobRecord['status'],
      total: Number(row.total),
      done: Number(row.done),
      cursor: row.cursor === null ? null : String(row.cursor),
      error: row.error === null ? null : String(row.error),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      detail: parseJson<Record<string, unknown>>(row.detail_json, {}),
    };
  }

  async getJob(id: string): Promise<JobRecord | undefined> {
    const r = await rows('SELECT * FROM jobs WHERE id = ? LIMIT 1', [id]);
    return r[0] ? this.rowToJob(r[0]) : undefined;
  }

  async listJobs(kind?: string): Promise<JobRecord[]> {
    const r = kind
      ? await rows('SELECT * FROM jobs WHERE kind = ? ORDER BY created_at DESC LIMIT 25', [kind])
      : await rows('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 25');
    return r.map((x) => this.rowToJob(x));
  }

  async addAudit(entry: Omit<AuditRecord, 'id'>): Promise<void> {
    await sql
      .prepare('INSERT INTO audit (actor, action, target, at, detail) VALUES (?,?,?,?,?)')
      .bindParams(entry.actor, entry.action, entry.target, entry.at, entry.detail ?? null)
      .execute();
  }

  async listAudit(limit = 100): Promise<AuditRecord[]> {
    // Forge SQL rejects a bound LIMIT, so it is inlined as a checked integer.
    const n = Math.min(500, Math.max(1, Math.trunc(limit) || 100));
    const r = await rows(`SELECT * FROM audit ORDER BY id DESC LIMIT ${n}`);
    return r.map((row) => ({
      id: Number(row.id),
      actor: String(row.actor),
      action: String(row.action),
      target: String(row.target),
      at: String(row.at),
      detail: row.detail === null ? undefined : String(row.detail),
    }));
  }
}
