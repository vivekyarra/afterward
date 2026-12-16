import type {
  AuditRecord,
  BetRecord,
  ConfounderRecord,
  JobRecord,
  MeasurementRecord,
  Store,
  VerdictRecord,
} from './types';

/**
 * In-memory Store used ONLY by unit tests and local scripts.
 * Never wired into the Forge functions: production always uses Forge SQL.
 */
export class MemoryStore implements Store {
  bets = new Map<string, BetRecord>();
  series = new Map<string, Map<string, number>>();
  metrics = new Map<string, { id: string; kind: string; source: string; query: Record<string, unknown>; scopeType: string; scopeValues: string[] }>();
  measurements = new Map<string, MeasurementRecord>();
  verdicts = new Map<string, VerdictRecord>();
  confounders = new Map<string, ConfounderRecord[]>();
  jobs = new Map<string, JobRecord>();
  audits: AuditRecord[] = [];

  async ensureSchema(): Promise<void> {}

  async insertBet(bet: BetRecord): Promise<void> {
    if (this.bets.has(bet.id)) throw new Error(`Bet ${bet.id} already exists`);
    this.bets.set(bet.id, structuredClone(bet));
  }

  async updateBet(id: string, patch: Partial<BetRecord>): Promise<void> {
    const cur = this.bets.get(id);
    if (!cur) throw new Error(`Bet ${id} not found`);
    this.bets.set(id, { ...cur, ...patch });
  }

  async getBet(id: string): Promise<BetRecord | undefined> {
    const b = this.bets.get(id);
    return b ? structuredClone(b) : undefined;
  }

  async findBetByEpic(epicKey: string): Promise<BetRecord | undefined> {
    const all = [...this.bets.values()].filter((b) => b.epicKey === epicKey).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return all[0] ? structuredClone(all[0]) : undefined;
  }

  async listBets(filter?: { status?: BetRecord['status']; projectKey?: string }): Promise<BetRecord[]> {
    return [...this.bets.values()]
      .filter((b) => (!filter?.status || b.status === filter.status) && (!filter?.projectKey || b.projectKey === filter.projectKey))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((b) => structuredClone(b));
  }

  async deleteBet(id: string): Promise<void> {
    this.bets.delete(id);
    this.measurements.delete(id);
    this.verdicts.delete(id);
    this.confounders.delete(id);
  }

  async deleteAllData(): Promise<void> {
    this.bets.clear();
    this.series.clear();
    this.metrics.clear();
    this.measurements.clear();
    this.verdicts.clear();
    this.confounders.clear();
    this.jobs.clear();
    this.audits = [];
  }

  async upsertSeries(metricId: string, points: { day: string; value: number }[]): Promise<void> {
    let s = this.series.get(metricId);
    if (!s) {
      s = new Map();
      this.series.set(metricId, s);
    }
    for (const p of points) s.set(p.day, p.value);
  }

  async getSeries(metricId: string, fromDay: string, toDay: string): Promise<{ day: string; value: number }[]> {
    const s = this.series.get(metricId);
    if (!s) return [];
    return [...s.entries()]
      .filter(([day]) => day >= fromDay && day <= toDay)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, value]) => ({ day, value }));
  }

  async setMetric(metric: { id: string; kind: string; source: string; query: Record<string, unknown>; scopeType: string; scopeValues: string[] }): Promise<void> {
    this.metrics.set(metric.id, structuredClone(metric));
  }

  async getMetric(id: string) {
    const m = this.metrics.get(id);
    return m ? structuredClone(m) : undefined;
  }

  async saveMeasurement(m: MeasurementRecord): Promise<void> {
    this.measurements.set(m.betId, structuredClone(m));
  }

  async getMeasurement(betId: string): Promise<MeasurementRecord | undefined> {
    const m = this.measurements.get(betId);
    return m ? structuredClone(m) : undefined;
  }

  async saveVerdict(v: VerdictRecord): Promise<void> {
    this.verdicts.set(v.betId, structuredClone(v));
  }

  async getVerdict(betId: string): Promise<VerdictRecord | undefined> {
    const v = this.verdicts.get(betId);
    return v ? structuredClone(v) : undefined;
  }

  async listVerdicts(filter?: { projectKey?: string }): Promise<VerdictRecord[]> {
    const out: VerdictRecord[] = [];
    for (const v of this.verdicts.values()) {
      if (filter?.projectKey) {
        const bet = this.bets.get(v.betId);
        if (!bet || bet.projectKey !== filter.projectKey) continue;
      }
      out.push(structuredClone(v));
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async replaceConfounders(betId: string, confounders: ConfounderRecord[]): Promise<void> {
    this.confounders.set(betId, structuredClone(confounders));
  }

  async listConfounders(betId: string): Promise<ConfounderRecord[]> {
    return structuredClone(this.confounders.get(betId) ?? []);
  }

  async saveJob(job: JobRecord): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
  }

  async getJob(id: string): Promise<JobRecord | undefined> {
    const j = this.jobs.get(id);
    return j ? structuredClone(j) : undefined;
  }

  async listJobs(kind?: string): Promise<JobRecord[]> {
    return [...this.jobs.values()].filter((j) => !kind || j.kind === kind).map((j) => structuredClone(j));
  }

  async addAudit(entry: Omit<AuditRecord, 'id'>): Promise<void> {
    this.audits.push({ ...entry, id: this.audits.length + 1 });
  }

  async listAudit(limit = 100): Promise<AuditRecord[]> {
    return this.audits.slice(-limit).reverse().map((a) => ({ ...a }));
  }
}
