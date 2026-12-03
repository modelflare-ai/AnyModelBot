/**
 * 匿名使用统计的本机存储：每天每个键一个数（usage_counters），和每天发到哪一版了（usage_days）。
 * 只由 telemetry/index.ts 读写；键是 telemetry/schema.ts 里写死的那些，不含对话内容。
 */
import type { DatabaseSync } from "node:sqlite";

type Row = Record<string, unknown>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usage_counters (
  day TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, key));
CREATE TABLE IF NOT EXISTS usage_days (
  day TEXT PRIMARY KEY, seq INTEGER NOT NULL DEFAULT 0, digest TEXT NOT NULL DEFAULT '', sent_at INTEGER NOT NULL DEFAULT 0);
`;

export interface UsageDay {
  day: string;
  /** 这一天已经发过几次（下一次发 seq + 1） */
  seq: number;
  /** 上次发出去的内容的摘要：内容没变就不再发 */
  digest: string;
  sentAt: number;
}

export interface UsageDerived {
  runs: Array<{ kind: string; outcome: string; n: number }>;
  approvals: Array<{ status: string; n: number }>;
  tasksCreated: number;
  rulesCreated: number;
}

export class UsageStore {
  constructor(private db: DatabaseSync) {
    db.exec(SCHEMA);
  }

  /** 把一批计数加到某一天上 */
  add(day: string, counts: Iterable<[string, number]>): void {
    const stmt = this.db.prepare("INSERT INTO usage_counters(day, key, n) VALUES(?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET n = n + excluded.n");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [key, n] of counts) if (n > 0) stmt.run(day, key, Math.floor(n));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  counters(day: string): Record<string, number> {
    const rows = this.db.prepare("SELECT key, n FROM usage_counters WHERE day = ? ORDER BY key").all(day) as Row[];
    return Object.fromEntries(rows.map((r) => [String(r.key), Number(r.n)]));
  }

  /** 有计数的日子，从早到晚 */
  days(): string[] {
    return (this.db.prepare("SELECT DISTINCT day FROM usage_counters ORDER BY day").all() as Row[]).map((r) => String(r.day));
  }

  day(day: string): UsageDay {
    const r = this.db.prepare("SELECT seq, digest, sent_at FROM usage_days WHERE day = ?").get(day) as Row | undefined;
    return { day, seq: Number(r?.seq ?? 0), digest: String(r?.digest ?? ""), sentAt: Number(r?.sent_at ?? 0) };
  }

  markSent(day: string, seq: number, digest: string, at: number): void {
    this.db
      .prepare("INSERT INTO usage_days(day, seq, digest, sent_at) VALUES(?, ?, ?, ?) ON CONFLICT(day) DO UPDATE SET seq = excluded.seq, digest = excluded.digest, sent_at = excluded.sent_at")
      .run(day, seq, digest, at);
  }

  lastSentAt(): number {
    const r = this.db.prepare("SELECT MAX(sent_at) AS at FROM usage_days").get() as Row | undefined;
    return Number(r?.at ?? 0);
  }

  /** 删掉这一天之前的计数和发送记录 */
  dropBefore(day: string): void {
    this.db.prepare("DELETE FROM usage_counters WHERE day < ?").run(day);
    this.db.prepare("DELETE FROM usage_days WHERE day < ?").run(day);
  }

  clear(): void {
    this.db.exec("DELETE FROM usage_counters; DELETE FROM usage_days;");
  }

  /** 现状里的几个总数：规则（开着的）、没结束的后台任务、会话 */
  totals(): { rules: number; rulesOn: number; tasksOpen: number; conversations: number } {
    const one = (sql: string) => Number((this.db.prepare(sql).get() as Row | undefined)?.n ?? 0);
    return {
      rules: one("SELECT COUNT(*) AS n FROM rules"),
      rulesOn: one("SELECT COUNT(*) AS n FROM rules WHERE mode != 'off'"),
      tasksOpen: one("SELECT COUNT(*) AS n FROM tasks WHERE ended_at = 0"),
      conversations: one("SELECT COUNT(*) AS n FROM conversations"),
    };
  }

  /**
   * 不用埋点、直接数得出来的（时间是毫秒，含 from 不含 to）：这段时间里结束的后台运行（任务 / 规则 × 结果）、
   * 有了结果的审批和提问（按状态）、新建的任务和规则。只数个数，不读内容。
   */
  derived(from: number, to: number): UsageDerived {
    const runs = this.db
      .prepare("SELECT CASE WHEN rule_id != '' THEN 'rule' ELSE 'task' END AS kind, outcome, COUNT(*) AS n FROM runs WHERE state = 'ended' AND ended_at >= ? AND ended_at < ? GROUP BY 1, 2")
      .all(from, to) as Row[];
    const approvals = this.db
      .prepare(
        "SELECT status, COUNT(*) AS n FROM approvals WHERE status != 'pending' AND (CASE WHEN decided_at > 0 THEN decided_at ELSE expires_at END) >= ? AND (CASE WHEN decided_at > 0 THEN decided_at ELSE expires_at END) < ? GROUP BY status",
      )
      .all(from, to) as Row[];
    const one = (sql: string) => Number((this.db.prepare(sql).get(from, to) as Row | undefined)?.n ?? 0);
    return {
      runs: runs.map((r) => ({ kind: String(r.kind), outcome: String(r.outcome), n: Number(r.n) })),
      approvals: approvals.map((r) => ({ status: String(r.status), n: Number(r.n) })),
      tasksCreated: one("SELECT COUNT(*) AS n FROM tasks WHERE created_at >= ? AND created_at < ?"),
      rulesCreated: one("SELECT COUNT(*) AS n FROM rules WHERE created_at >= ? AND created_at < ?"),
    };
  }
}
