/**
 * 匿名使用统计：本机按天累加计数，每天把当天的数发到 Modelflare 一次（数变了就再发，替换之前那份）。
 * 能发什么全在 schema.ts 里；这里管累加、存、发，和三道开关：
 *
 * - 开关关着（设置 › 隐私与安全，或环境变量 AMB_TELEMETRY=0 / DO_NOT_TRACK=1）：不记录、不发送；关的时候把本机已有的
 *   计数和安装标识一起删掉，再打开是一个新的标识。
 * - 说明还没给人看过：照常记录，但不发送。界面第一次显示说明（登录页那一行，或升级后的那张说明）时才算看过。
 *   命令行 / Docker 也一样要等管理界面显示过说明；启动日志里另外说一句怎么关。
 * - 从源码检出运行（应用目录里有 .git）、没有上报地址（测试）：记录但不发送，免得开发时的数混进去；
 *   AMB_TELEMETRY=1 时源码检出也照常发送。
 *
 * 各处用 telemetry.count("turn", "weixin", "done") 计数：没绑定（应用没起来）、关着、取值不在清单里时什么都不做，
 * 调用方不用判断，也不会因为统计出错影响正常功能。
 */
import crypto from "node:crypto";
import { logger } from "../log.js";
import type { UsageStore } from "../store/usage.js";
import { SCHEMA_VERSION, allCounterKeys, cleanState, counterKey, type CounterName, type StateInput, type UsageReport } from "./schema.js";

export * from "./schema.js";

const log = logger("telemetry");

const INSTALL_KEY = "telemetry.install";
const NOTICE_KEY = "telemetry.notice";
const STATE_KEY = "telemetry.state:";

const FLUSH_MS = 30_000;
const FIRST_SEND_MS = 60_000; //        启动时不抢网络
const SEND_EVERY_MS = 6 * 3600_000; //  关窗口后留在托盘，一开可能好几天
const SEND_TIMEOUT_MS = 10_000;
const STOP_SEND_TIMEOUT_MS = 2_500; //  退出时最多等这么久
/** 没发出去的日子最多留几天（服务端也只收这么久以内的） */
const KEEP_DAYS = 7;
const DAY_MS = 86_400_000;

export type TelemetryBlock = "" | "env" | "dev" | "endpoint";

interface KV {
  getKV(key: string): string | undefined;
  setKV(key: string, value: string): void;
  deleteKV(key: string): void;
  listKV(prefix: string): Array<[string, string]>;
}

export interface TelemetryOptions {
  usage: UsageStore;
  kv: KV;
  version: string;
  /** 数据目录是不是这次启动新建的（生成安装标识时记下：新装的还是升级上来的） */
  freshData: boolean;
  /** 设置里的开关 */
  enabled: () => boolean;
  /** 开关之外不让发送的原因：env 环境变量关掉了（也不记录）；dev 源码检出；endpoint 没有上报地址（测试） */
  blocked: TelemetryBlock;
  endpoint: string;
  shape: () => UsageReport["app"]["shape"];
  locale: () => string;
  /** 现状（schema.ts 的 STATE）：发送前读一次；读不出来时这一份不带现状 */
  state: () => StateInput;
  fetch?: () => typeof fetch | undefined;
  now?: () => number;
}

export interface TelemetryStatus {
  enabled: boolean;
  blocked: TelemetryBlock;
  /** 说明给人看过没有 */
  noticeSeen: boolean;
  /** 现在会不会发送（开着、没被拦、说明看过） */
  sending: boolean;
  endpoint: string;
  lastSentAt: number;
}

interface Install {
  id: string;
  firstDay: string;
  fresh: boolean;
}

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export class Telemetry {
  private o: TelemetryOptions | undefined;
  /** 还没写进库的计数：天 → 键 → 数 */
  private pending = new Map<string, Map<string, number>>();
  private flushTimer: NodeJS.Timeout | undefined;
  private sendTimer: NodeJS.Timeout | undefined;
  private sending: Promise<void> | undefined;
  private valid = allCounterKeys();

  private now(): number {
    return this.o?.now?.() ?? Date.now();
  }

  /** 应用起来时绑定（App 构造时），退出时解绑。重复绑定以最后一次为准（测试里一个进程会起多个 App） */
  bind(o: TelemetryOptions): void {
    this.unbind();
    this.o = o;
    // 环境变量关掉的：和在设置里关掉一样，本机不留计数和标识。开着的：这时就生成安装标识，它的日期才是开始统计的那天
    try {
      if (o.blocked === "env" || !o.enabled()) this.erase();
      else this.install();
    } catch (e) {
      log.warn("telemetry setup failed", { message: (e as Error).message.slice(0, 200) });
    }
  }

  /** 绑定的是不是这个库（一个进程里起过多个 App 时，先起的那个退出不能解掉后起的绑定） */
  owns(usage: UsageStore): boolean {
    return this.o?.usage === usage;
  }

  /** 解绑：还没写进库的先写进去（库已经关了就算了） */
  unbind(): void {
    this.flush();
    clearInterval(this.flushTimer);
    clearTimeout(this.sendTimer);
    this.flushTimer = this.sendTimer = undefined;
    this.pending.clear();
    this.o = undefined;
  }

  /** 开始定时写库和发送（App.start）；发送只在允许时发生 */
  start(): void {
    if (!this.o || this.flushTimer) return;
    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
    this.flushTimer.unref();
    this.schedule(FIRST_SEND_MS);
  }

  /** 退出：把没写的计数写进库，能发就把今天的发一次（最多等一小会儿），然后解绑 */
  async stop(): Promise<void> {
    if (!this.o) return;
    clearInterval(this.flushTimer);
    clearTimeout(this.sendTimer);
    this.flushTimer = this.sendTimer = undefined;
    try {
      this.flush();
      // 记下今天最后的现状：今天没发出去的，之后补发时带的是它
      if (this.recording()) this.report();
      if (this.canSend()) await this.send(STOP_SEND_TIMEOUT_MS);
    } catch (e) {
      log.warn("telemetry stop failed", { message: (e as Error).message.slice(0, 200) });
    }
    this.unbind();
  }

  private recording(): boolean {
    return !!this.o && this.o.blocked !== "env" && this.o.enabled();
  }

  private canSend(): boolean {
    const o = this.o;
    return !!o && this.recording() && !o.blocked && !!o.endpoint && this.notice();
  }

  /** 计一次。取值不在清单里的记成 other 或丢弃（schema.ts 的 counterKey） */
  count(name: CounterName, ...values: string[]): void {
    this.add(1, name, ...values);
  }

  add(n: number, name: CounterName, ...values: string[]): void {
    try {
      if (!this.recording() || !(n > 0)) return;
      const key = counterKey(name, ...values);
      if (!key) return;
      const day = utcDay(this.now());
      const m = this.pending.get(day) ?? new Map<string, number>();
      this.pending.set(day, m);
      m.set(key, (m.get(key) ?? 0) + Math.floor(n));
    } catch {
      /* 统计不能影响正常功能 */
    }
  }

  /** 把内存里的计数写进库 */
  flush(): void {
    const o = this.o;
    if (!o || !this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();
    for (const [day, m] of batch) {
      try {
        o.usage.add(day, m);
      } catch (e) {
        log.warn("writing usage counters failed", { message: (e as Error).message.slice(0, 200) });
      }
    }
  }

  // ---------- 开关与说明 ----------

  status(): TelemetryStatus {
    const o = this.o;
    return {
      enabled: !!o && o.blocked !== "env" && o.enabled(),
      blocked: o?.blocked ?? "",
      noticeSeen: this.notice(),
      sending: this.canSend(),
      endpoint: o?.endpoint ?? "",
      lastSentAt: o ? o.usage.lastSentAt() : 0,
    };
  }

  /** 说明给人看过没有（界面显示过登录页那一行，或升级后的那张说明） */
  notice(): boolean {
    return !!this.o?.kv.getKV(NOTICE_KEY);
  }

  /** 界面显示了说明。看过之后才开始发送 */
  markNotice(): void {
    const o = this.o;
    if (!o || this.notice()) return;
    o.kv.setKV(NOTICE_KEY, String(this.now()));
    this.schedule(FIRST_SEND_MS);
  }

  /** 设置里的开关变了之后调用（值已经存好）：关掉就删掉本机的计数和安装标识 */
  enabledChanged(): void {
    if (!this.o) return;
    if (!this.recording()) return this.erase();
    this.install();
    this.schedule(FIRST_SEND_MS);
  }

  private erase(): void {
    const o = this.o;
    if (!o) return;
    this.pending.clear();
    try {
      o.usage.clear();
      o.kv.deleteKV(INSTALL_KEY);
      for (const [key] of o.kv.listKV(STATE_KEY)) o.kv.deleteKV(key);
    } catch (e) {
      log.warn("clearing usage counters failed", { message: (e as Error).message.slice(0, 200) });
    }
  }

  // ---------- 汇总与发送 ----------

  private install(): Install {
    const o = this.o!;
    try {
      const v = JSON.parse(o.kv.getKV(INSTALL_KEY) ?? "null");
      if (typeof v?.id === "string" && /^[0-9a-f-]{36}$/.test(v.id) && typeof v.firstDay === "string") return { id: v.id, firstDay: v.firstDay, fresh: v.fresh === true };
    } catch {
      /* 存坏了：重新生成 */
    }
    // 标识是随机的 UUID，只存在这个数据目录里；和 Modelflare 账号、机器、网卡都没有关系
    const install: Install = { id: crypto.randomUUID(), firstDay: utcDay(this.now()), fresh: o.freshData };
    o.kv.setKV(INSTALL_KEY, JSON.stringify(install));
    return install;
  }

  /** 某一天的那一份。今天的现状现读（并记下），过去的日子用当天最后记下的 */
  report(day = utcDay(this.now())): UsageReport {
    const o = this.o;
    if (!o) throw new Error("telemetry is not bound");
    this.flush();
    const install = this.install();
    const today = utcDay(this.now());
    let state: UsageReport["state"] = {};
    const saved = o.kv.getKV(STATE_KEY + day);
    if (day === today) {
      try {
        state = cleanState(o.state());
        o.kv.setKV(STATE_KEY + day, JSON.stringify(state));
      } catch (e) {
        log.warn("reading usage state failed", { message: (e as Error).message.slice(0, 200) });
      }
    } else if (saved) {
      try {
        state = cleanState(JSON.parse(saved));
      } catch {
        /* 存坏了：不带现状 */
      }
    }
    const counters: Record<string, number> = {};
    for (const [key, n] of Object.entries(this.derived(day))) if (this.valid.has(key) && n > 0) counters[key] = n;
    for (const [key, n] of Object.entries(o.usage.counters(day))) if (this.valid.has(key) && n > 0) counters[key] = n;
    return {
      schema: SCHEMA_VERSION,
      install_id: install.id,
      day,
      seq: o.usage.day(day).seq + 1,
      first_day: install.firstDay <= day ? install.firstDay : day,
      fresh: install.fresh,
      app: { version: o.version, shape: o.shape(), platform: process.platform, arch: process.arch, locale: o.locale() },
      state,
      counters,
    };
  }

  /** 不用埋点、直接从库里数出来的：那一天结束的后台运行、新建的任务和规则、有了结果的审批 */
  private derived(day: string): Record<string, number> {
    const o = this.o!;
    const out: Record<string, number> = {};
    const put = (n: number, name: CounterName, ...values: string[]) => {
      const key = counterKey(name, ...values);
      if (key && n > 0) out[key] = (out[key] ?? 0) + n;
    };
    try {
      const d = o.usage.derived(dayStart(day), dayStart(day) + DAY_MS);
      for (const r of d.runs) put(r.n, "run", r.kind, r.outcome);
      for (const a of d.approvals) put(a.n, "approval", a.status);
      put(d.tasksCreated, "task_created");
      put(d.rulesCreated, "rule_created");
    } catch (e) {
      log.warn("reading usage from the database failed", { message: (e as Error).message.slice(0, 200) });
    }
    return out;
  }

  private schedule(ms: number): void {
    if (!this.o || !this.flushTimer) return;
    clearTimeout(this.sendTimer);
    this.sendTimer = setTimeout(() => {
      void this.send()
        .catch(() => undefined)
        .finally(() => this.schedule(SEND_EVERY_MS));
    }, ms);
    this.sendTimer.unref();
  }

  /** 把该发的发出去：没发过或发过之后又变了的日子，从早到晚。失败就停，下次再试；一次只跑一个 */
  send(timeoutMs = SEND_TIMEOUT_MS): Promise<void> {
    this.sending ??= this.sendDue(timeoutMs).finally(() => (this.sending = undefined));
    return this.sending;
  }

  private async sendDue(timeoutMs: number): Promise<void> {
    const o = this.o;
    if (!o || !this.canSend()) return;
    this.flush();
    const today = utcDay(this.now());
    const oldest = utcDay(dayStart(today) - KEEP_DAYS * DAY_MS);
    o.usage.dropBefore(oldest);
    const days = [...new Set([...o.usage.days(), today])].filter((d) => d >= oldest && d <= today).sort();
    for (const day of days) {
      if (this.o !== o || !this.canSend()) return;
      const report = this.report(day);
      const { seq: _seq, ...body } = report;
      const digest = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
      if (digest === o.usage.day(day).digest) continue;
      try {
        const res = await (o.fetch?.() ?? fetch)(o.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": `anymodel-bot/${o.version}` },
          body: JSON.stringify(report),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          log.info("usage report was not accepted", { day, status: res.status });
          // 内容服务端不认（太旧、格式不对）：记成处理过，内容不变就不再发。其余（接口还没上线、限流、网关出错）下次再试
          if (![400, 413, 422].includes(res.status)) return;
          if (this.o === o) o.usage.markSent(day, report.seq, digest, 0);
          continue;
        }
      } catch (e) {
        log.info("usage report was not sent", { day, message: (e as Error).message.slice(0, 120) });
        return;
      }
      // 等回应的时候应用可能已经退出（库关了）
      if (this.o !== o) return;
      o.usage.markSent(day, report.seq, digest, this.now());
    }
    for (const [key] of o.kv.listKV(STATE_KEY)) if (key.slice(STATE_KEY.length) < oldest) o.kv.deleteKV(key);
  }
}

/** 全应用一个：各处直接 import 它来计数（和 log 一样），由 App 绑定到自己的库 */
export const telemetry = new Telemetry();

const COMPUTER_USE = /^mcp__computer-use__(.+)$/;
const LEGACY_APP_TOOL = /^(notion|feishu)_[a-z_]+$/;

/**
 * 代理的一次工具调用（成功还是失败）。电脑操作单独计；应用工具另在 countAppCall 里按应用计（那里知道是哪个应用）。
 * 工具名不在清单里的（用户自己接的 MCP 服务的工具）记成 other，不带名字。
 */
export function countTool(name: string, failed: boolean): void {
  const result = failed ? "err" : "ok";
  const cu = COMPUTER_USE.exec(name);
  if (cu) return telemetry.count("computer_use", cu[1]!, result);
  telemetry.count("tool", name, result);
  const legacy = LEGACY_APP_TOOL.exec(name);
  if (legacy) telemetry.count("app_call", legacy[1]!, result);
}

/** 应用工具调用（app_call）：key 是内置应用的 id，或 custom:<连接 id>（只记成 custom） */
export function countAppCall(key: string, failed: boolean): void {
  telemetry.count("app_call", key.startsWith("custom:") ? "custom" : key, failed ? "err" : "ok");
}
