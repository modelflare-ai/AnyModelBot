import fs from "node:fs";
import path from "node:path";
import { t, tl, lang, type Lang } from "../i18n/index.js";

/**
 * 三层长期记忆（机器人 / 群 / 团队），Markdown 存储：
 *   <data>/memory/bots/<botId>/MEMORY.md + topics/<topic>.md
 *   <data>/memory/groups/<groupKey>/…
 *   <data>/memory/team/…
 *   <data>/memory/journal.jsonl   每次变更一行（谁、何时、哪个文件、增/删了哪一行）
 *
 * 工作日志：做过的事一条一句、带日期，按月存成主题 log-YYYY-MM（一个月写满了接着写 log-YYYY-MM-2…），和别的主题一样
 * 能在界面的记忆页看、删，用 recall 读。每段对话开头的快照里带最近几条；不占主题个数上限。
 *
 * 设计参考 DS Bot（Apache-2.0，Copyright 2026 Fei2411 and the DS Bot contributors）的
 * docs/plans/2026-10-09-context-and-memory.md；秘密检测的模式移植自 ds-bot/src/host/memory.js。
 * 其余为本项目自行实现。数据目录对代理的 bash/文件工具不可见，记忆只能经 remember/forget/recall 工具读写。
 */

export const ENTRY_MAX = 300;
export const MEMORY_MAX = 4000;
export const TOPIC_MAX = 16000;
export const TOPICS_MAX = 40;
/** 工作日志一条的正文上限（前面还要加日期） */
export const LOG_ENTRY_MAX = 240;
export const LOG_PREFIX = "log-";
const LOG_TOPIC_RE = /^log-\d{4}-\d{2}(?:-[2-9])?$/;

/** 是不是工作日志的主题（log-YYYY-MM、log-YYYY-MM-2…） */
export function isLogTopic(topic: string): boolean {
  return LOG_TOPIC_RE.test(topic);
}

export type ScopeKind = "bot" | "group" | "team";
export interface Scope {
  kind: ScopeKind;
  /** bot：botId；group：群键；team：空 */
  id: string;
  /** false：这次读不带工作日志（不是用户本人的对话：渠道里别人和机器人的单聊、渠道里的群读机器人自己的记忆时） */
  log?: false;
}

export interface Entry {
  text: string;
  meta: string;
  line: string;
}

export class MemoryError extends Error {
  /** 主记忆写满了，这条没记上（manager 据此先整理主记忆再记一次，见 keepMemory） */
  mainFull = false;
}

/** 记忆操作的回执与报错：回给代理（工具结果），也显示在界面的记忆页（删除），按当前语言。remember 里的局部变量 t 会遮住 t()，所以起个别名 */
const msg: typeof t = (key, params) => t(key, params);

// ---------- 秘密检测（模式移植自 DS Bot ds-bot/src/host/memory.js，Apache-2.0） ----------
const KEY_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bhf_[A-Za-z0-9]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
];
const PASSWORD_GIVEN =
  /(?:密[码碼](?!管理|策略|規則|规则)|口令|通關密語|[验驗][证證][码碼]|校[验驗][码碼]|金鑰|權杖|\bpassw(?:or)?d\b(?!\s*(?:managers?|polic(?:y|ies)|rules?|resets?|strength|less)\b)|\bpwd\b|\bpin(?: code)?\b|\bpass(?:code|phrase)\b|\b(?:otp|cvv|cvc)\b|\b(?:security|verification) code\b|\b(?:api[_ -]?key|secret|token)\b)[^\n.。;；,，]{0,40}?(?:是|(?<![因作认認成以行])[为為]|[还還]是|改成|改[为為]|[换換]成|[设設][为為]|[设設]成|叫|:|：|=|\b(?:is|are|was|becomes)\b|\b(?:set|changed) to\b)\s*\S/i;
const PASSWORD_AFTER = /用(?![户戶于於来來途])[^\n,，。;；]{1,40}?(?:[当當]作?|作[为為]?|做)\s*\S{0,6}?(?:密[码碼](?!管理)|口令|通關密語|[验驗][证證][码碼])/;
const ID_GIVEN =
  /(?:\bssn\b|\bpassport\b|\bid (?:card|number)\b|[护護]照|身[份分][证證]|社保|[税稅][号號]|[驾駕][驶駛][证證]|[驾駕]照)[^\n.。;；,，]{0,30}?(?<![A-Za-z0-9-])(?!\d{4}-\d{1,2}-\d{1,2}(?!\d))[a-z]{0,2}\d[\d -]{4,}\d/i;

export function looksSecret(text: string): boolean {
  if (KEY_PATTERNS.some((p) => p.test(text))) return true;
  const bare = text.replace(/\bhttps?:\/\/\S+/g, " ");
  if ((bare.match(/[A-Za-z0-9+=]{32,}/g) ?? []).some((r) => /[a-z]/.test(r) && /[A-Z]/.test(r) && /\d/.test(r))) return true;
  if (PASSWORD_GIVEN.test(text) || PASSWORD_AFTER.test(text) || ID_GIVEN.test(text)) return true;
  return /\d{15,}/.test(bare.replace(/(?<=\d) (?=\d)/g, "").replace(/(?<=\d{3})-(?=\d{3})/g, ""));
}

// ---------- 格式 ----------
const META_RE = /\s*\[(source:[^\]]*)\]\s*$/;
const INDEX_RE = /^##\s+index\s*$/i;

export function parseEntries(md: string): Entry[] {
  const out: Entry[] = [];
  for (const line of md.split("\n")) {
    if (INDEX_RE.test(line.trim())) break;
    const m = /^\s*[-*]\s+(.*)$/.exec(line);
    if (!m) continue;
    const meta = META_RE.exec(m[1]);
    out.push({ text: (meta ? m[1].slice(0, meta.index) : m[1]).trim(), meta: meta ? meta[1] : "", line });
  }
  return out;
}

/** İ 的默认小写是 i 加组合符，主题名和去重都认不出。先换成 I，再做不随区域变化的小写。 */
const foldLetters = (s: string) => s.replace(/İ/g, "I").toLowerCase();

export function validTopic(topic: string): string {
  const s = foldLetters(topic.trim()).replace(/\s+/g, "-");
  if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(s)) throw new MemoryError(msg("agent.memTopicInvalid", { topic }));
  if (s === "memory" || s === "index") throw new MemoryError(msg("agent.memTopicReserved", { topic }));
  return s;
}

function squash(s: string): string {
  return foldLetters(s).replace(/\s+/g, "");
}

function dayOf(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const today = (): string => dayOf();

/**
 * 作用域名称：默认按当前语言（界面的记忆页、记忆操作的回执）。
 * 写进 MEMORY.md 的标题和给模型的快照 / 检索结果固定用中文（FILE_LANG）：文件内容与提示前缀不随界面语言变。
 */
export function scopeLabel(s: Scope, l: Lang = lang()): string {
  return tl(l, s.kind === "team" ? "agent.scopeTeam" : s.kind === "group" ? "agent.scopeGroup" : "agent.scopeBot");
}
const FILE_LANG: Lang = "zh-CN";

function safeKey(s: string): string {
  return s.replace(/[^A-Za-z0-9@._-]/g, "_").slice(0, 120) || "_";
}

export interface JournalLine {
  at: number;
  scope: string;
  file: string;
  op: "add" | "remove";
  text: string;
  by: string;
}

export class MemoryStore {
  constructor(readonly root: string) {}

  dir(s: Scope): string {
    if (s.kind === "team") return path.join(this.root, "team");
    return path.join(this.root, s.kind === "bot" ? "bots" : "groups", safeKey(s.id));
  }

  private file(s: Scope, topic?: string): string {
    return topic ? path.join(this.dir(s), "topics", `${topic}.md`) : path.join(this.dir(s), "MEMORY.md");
  }

  private read(f: string): string {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return "";
    }
  }

  private write(f: string, text: string): void {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  private journal(j: Omit<JournalLine, "at">): void {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(this.root, "journal.jsonl"), JSON.stringify({ at: Date.now(), ...j }) + "\n", { mode: 0o600 });
  }

  topics(s: Scope): string[] {
    try {
      return fs
        .readdirSync(path.join(this.dir(s), "topics"))
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.slice(0, -3))
        .sort();
    } catch {
      return [];
    }
  }

  /** 工作日志的主题，旧→新（log-2026-11、log-2026-12、log-2026-12-2…） */
  logTopics(s: Scope): string[] {
    return this.topics(s).filter(isLogTopic);
  }

  /** 工作日志以外的主题 */
  plainTopics(s: Scope): string[] {
    return this.topics(s).filter((t) => !isLogTopic(t));
  }

  entries(s: Scope, topic?: string): Entry[] {
    return parseEntries(this.read(this.file(s, topic)));
  }

  /** MEMORY.md 全文（含索引）；没有则空串。 */
  main(s: Scope): string {
    return this.read(this.file(s));
  }

  topicText(s: Scope, topic: string): string {
    return this.read(this.file(s, validTopic(topic)));
  }

  private render(s: Scope, entries: Entry[], topic?: string): string {
    const lines = entries.map((e) => `- ${e.text}${e.meta ? ` [${e.meta}]` : ""}`);
    if (topic) return [`# ${topic}`, "", ...lines, ""].join("\n");
    const topics = this.plainTopics(s);
    // 工作日志一个月一个主题，越用越多：索引里只占一行（主记忆有字数上限，索引也算在里面）
    const logs = this.logTopics(s);
    const logLine = logs.length ? [`- [[${logs[0]}]]${logs.length > 1 ? ` … [[${logs[logs.length - 1]}]]` : ""} — 工作日志，${logs.length} 个主题`] : [];
    const idx = topics.length || logs.length ? ["", "## Index", "", ...topics.map((t) => `- [[${t}]] — ${this.entries(s, t).length} 条`), ...logLine] : [];
    return [`# ${scopeLabel(s, FILE_LANG)}`, "", ...lines, ...idx, ""].join("\n");
  }

  remember(s: Scope, text: string, opts: { topic?: string; source: string; by?: string }): string {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t) throw new MemoryError(msg("agent.memEmpty"));
    if (t.length > ENTRY_MAX) throw new MemoryError(msg("agent.memTooLong", { max: ENTRY_MAX, n: t.length }));
    if (looksSecret(t)) throw new MemoryError(msg("agent.memSecret"));
    const topic = opts.topic ? validTopic(opts.topic) : undefined;
    // 工作日志的主题不占个数上限（一个月一个，由应用自己开）
    if (topic && !isLogTopic(topic) && !this.topics(s).includes(topic) && this.plainTopics(s).length >= TOPICS_MAX) throw new MemoryError(msg("agent.memTopicsFull", { max: TOPICS_MAX }));
    const list = this.entries(s, topic);
    if (list.some((e) => squash(e.text) === squash(t))) return msg("agent.memDuplicate");
    const entry: Entry = { text: t, meta: `source: ${opts.source.replace(/[\];]/g, "")}; added: ${today()}`, line: "" };
    const next = this.render(s, [...list, entry], topic);
    const cap = topic ? TOPIC_MAX : MEMORY_MAX;
    if (next.length > cap) {
      const full = new MemoryError(topic ? msg("agent.memTopicFull", { topic, cap }) : msg("agent.memMainFull", { cap }));
      full.mainFull = !topic;
      throw full;
    }
    this.write(this.file(s, topic), next);
    if (topic) this.write(this.file(s), this.render(s, this.entries(s)));
    this.journal({ scope: this.key(s), file: topic ?? "MEMORY", op: "add", text: t, by: opts.by ?? opts.source });
    return msg("agent.memRemembered", { where: `${scopeLabel(s)}${topic ? ` · ${topic}` : ""}` });
  }

  /**
   * 工作日志里记一条：「YYYY-MM-DD: 做了什么」，存进这个月的主题 log-YYYY-MM；写满了接着写 log-YYYY-MM-2…-9。
   * 返回写进的主题；空的、同一天记过一样的、像密钥、这个月的主题都写满时 undefined（不抛错：日志是顺手记的，记不上不该打断别的事）。
   */
  log(s: Scope, text: string, opts: { source: string; by?: string; at?: Date }): string | undefined {
    const t = text.replace(/\s+/g, " ").trim().replace(/^\d{4}-\d{1,2}-\d{1,2}\s*[:：]?\s*/, "").slice(0, LOG_ENTRY_MAX).trim();
    if (!t) return undefined;
    const day = dayOf(opts.at);
    const line = `${day}: ${t}`;
    const base = `${LOG_PREFIX}${day.slice(0, 7)}`;
    const names = [base, ...[2, 3, 4, 5, 6, 7, 8, 9].map((i) => `${base}-${i}`)];
    if (names.some((n) => this.entries(s, n).some((e) => squash(e.text) === squash(line)))) return undefined;
    for (const topic of names) {
      // 一条连同来源、日期的标注：写不下就换下一个主题
      if (this.read(this.file(s, topic)).length + line.length + 80 > TOPIC_MAX) continue;
      try {
        this.remember(s, line, { topic, source: opts.source, by: opts.by });
        return topic;
      } catch (e) {
        if (e instanceof MemoryError) return undefined;
        throw e;
      }
    }
    return undefined;
  }

  /** 工作日志最近的几条（旧→新）：最多 n 条、合计 max 字 */
  recentLog(s: Scope, n = 10, max = 1500): string[] {
    const out: string[] = [];
    let size = 0;
    for (const t of this.logTopics(s).reverse()) {
      const es = this.entries(s, t);
      for (let i = es.length - 1; i >= 0; i--) {
        if (out.length >= n || (out.length && size + es[i].text.length > max)) return out.reverse();
        out.push(es[i].text);
        size += es[i].text.length;
      }
    }
    return out.reverse();
  }

  /**
   * 记忆整理（主记忆快满时，见 manager.consolidate）：把主记忆里的条目原样挪进主题（保留来源和日期）、删掉和别的条目重复的。
   * 条目按原文找，找不到的、主题名不合法或写不下的跳过，主记忆里那条就留着。每一步都记进 journal。
   */
  consolidate(s: Scope, ops: { move: Array<{ text: string; topic: string }>; drop: string[] }, by = "consolidate"): { moved: number; dropped: number } {
    const left = this.entries(s);
    const res = { moved: 0, dropped: 0 };
    for (const m of ops.move) {
      const i = left.findIndex((e) => e.text === m.text);
      if (i < 0) continue;
      let topic: string;
      try {
        topic = validTopic(m.topic);
      } catch {
        continue;
      }
      if (isLogTopic(topic) || (!this.topics(s).includes(topic) && this.plainTopics(s).length >= TOPICS_MAX)) continue;
      const list = this.entries(s, topic);
      if (!list.some((e) => squash(e.text) === squash(left[i].text))) {
        const next = this.render(s, [...list, left[i]], topic);
        if (next.length > TOPIC_MAX) continue;
        this.write(this.file(s, topic), next);
        this.journal({ scope: this.key(s), file: topic, op: "add", text: left[i].text, by });
      }
      this.journal({ scope: this.key(s), file: "MEMORY", op: "remove", text: left[i].text, by });
      left.splice(i, 1);
      res.moved++;
    }
    for (const d of ops.drop) {
      const i = left.findIndex((e) => e.text === d);
      if (i < 0) continue;
      this.journal({ scope: this.key(s), file: "MEMORY", op: "remove", text: left[i].text, by });
      left.splice(i, 1);
      res.dropped++;
    }
    if (res.moved || res.dropped) this.write(this.file(s), this.render(s, left));
    return res;
  }

  /** 按内容片段删除；多条匹配且未指定 all 时报错并列出候选。logs: false 不动工作日志（回合后的记忆整理用）。 */
  forget(s: Scope, match: string, opts: { topic?: string; all?: boolean; by: string; logs?: boolean }): string {
    const key = squash(match);
    if (!key) throw new MemoryError(msg("agent.memForgetEmpty"));
    const topics = opts.topic ? [validTopic(opts.topic)] : [undefined, ...(opts.logs === false ? this.plainTopics(s) : this.topics(s))];
    const hits: Array<{ topic?: string; e: Entry }> = [];
    for (const t of topics) for (const e of this.entries(s, t)) if (squash(e.text).includes(key)) hits.push({ topic: t, e });
    if (!hits.length) throw new MemoryError(msg("agent.memForgetNone", { scope: scopeLabel(s), match }));
    const exact = hits.filter((h) => squash(h.e.text) === key);
    const chosen = exact.length === 1 ? exact : hits;
    if (chosen.length > 1 && !opts.all)
      throw new MemoryError(
        msg("agent.memForgetMany", { count: chosen.length, list: chosen.map((h) => `- ${h.e.text}${h.topic ? msg("agent.memInTopic", { topic: h.topic }) : ""}`).join("\n") }),
      );
    const byTopic = new Map<string | undefined, Entry[]>();
    for (const h of chosen) byTopic.set(h.topic, [...(byTopic.get(h.topic) ?? []), h.e]);
    for (const [t, gone] of byTopic) {
      const keep = this.entries(s, t).filter((e) => !gone.some((g) => g.text === e.text));
      if (t && keep.length === 0) fs.rmSync(this.file(s, t), { force: true });
      else this.write(this.file(s, t), this.render(s, keep, t));
      for (const g of gone) this.journal({ scope: this.key(s), file: t ?? "MEMORY", op: "remove", text: g.text, by: opts.by });
    }
    this.write(this.file(s), this.render(s, this.entries(s)));
    return msg("agent.memForgotten", { count: chosen.length, scope: scopeLabel(s) });
  }

  /** 检索：所有关键词都出现的条目（不区分大小写）；中文无空格时按整串匹配。 */
  search(scopes: Scope[], query: string, limit = 30): string[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const out: string[] = [];
    for (const s of scopes) {
      // 主记忆、主题，再是工作日志（新的在前：日志越用越多，超过 limit 时留下最近的）
      const logs = s.log === false ? [] : this.logTopics(s).reverse();
      for (const t of [undefined, ...this.plainTopics(s), ...logs]) {
        const es = this.entries(s, t);
        for (const e of t && isLogTopic(t) ? es.reverse() : es) {
          const hay = e.text.toLowerCase();
          if (terms.every((w) => hay.includes(w))) out.push(`[${scopeLabel(s, FILE_LANG)}${t ? ` · ${t}` : ""}] ${e.text}`);
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  }

  /** 删除一个群的记忆（群聊被删除时，成员在这个群的记忆跟着删） */
  dropGroup(groupKey: string): void {
    fs.rmSync(this.dir({ kind: "group", id: groupKey }), { recursive: true, force: true });
  }

  /**
   * 冻结快照：会话（段）开始时注入一次，之后整段不变以复用提示缓存。团队 → 机器人 → 群（群放最后）。
   * 主题只列名字和条数（主题里是完整的句子，不是空的），要用时 recall 带 topic 读全文
   */
  snapshot(scopes: Scope[]): string {
    const parts: string[] = [];
    for (const s of scopes) {
      const es = this.entries(s);
      const ts = this.plainTopics(s).map((t) => ({ t, n: this.entries(s, t).length })).filter((x) => x.n > 0);
      const log = this.logSection(s, 10, 1500);
      if (!es.length && !ts.length && !log.length) continue;
      parts.push(`## ${scopeLabel(s, FILE_LANG)}`, ...es.map((e) => `- ${e.text}`));
      if (ts.length) parts.push(`（另有主题，里面是记下的完整句子；用到或被问到时用 recall 带 topic 读全文：${ts.map((x) => `${x.t}（${x.n} 条）`).join("、")}）`);
      parts.push(...log, "");
    }
    return parts.join("\n").trim();
  }

  /**
   * 快照和 recall 全文里的工作日志一段：最近几条（旧→新），加上更早的在哪些主题里。没有日志、这次读不带日志（s.log === false）时为空。
   */
  private logSection(s: Scope, n: number, max: number): string[] {
    if (s.log === false) return [];
    const recent = this.recentLog(s, n, max);
    if (!recent.length) return [];
    const topics = this.logTopics(s);
    const where = topics.length > 6 ? `${topics[0]} … ${topics[topics.length - 1]}，共 ${topics.length} 个` : topics.join("、");
    return [`### 工作日志（做过的事，最近 ${recent.length} 条，旧→新；全部按月存在主题里，用 recall 带 topic 读，或带 query 找：${where}）`, ...recent.map((l) => `- ${l}`)];
  }

  /**
   * recall 不带关键词、不带主题时给的全文：主记忆的句子，加上每个主题里的句子（不只主题名）。
   * 超过 max 字时后面的主题只列名字和条数，说明要带 topic 再读
   */
  fullText(scopes: Scope[], max = 12_000): string {
    const parts: string[] = [];
    let size = 0;
    const later: string[] = [];
    for (const s of scopes) {
      const es = this.entries(s);
      const ts = this.plainTopics(s).map((t) => ({ t, es: this.entries(s, t) })).filter((x) => x.es.length > 0);
      // 工作日志只放最近的（全部的按月在主题里，那一行写了怎么读）
      const log = this.logSection(s, 20, 3000);
      if (!es.length && !ts.length && !log.length) continue;
      const head = [`## ${scopeLabel(s, FILE_LANG)}`, ...es.map((e) => `- ${e.text}`), ...log];
      parts.push(...head);
      size += head.join("\n").length;
      for (const x of ts) {
        const block = [`### 主题：${x.t}`, ...x.es.map((e) => `- ${e.text}`)];
        const n = block.join("\n").length;
        if (size + n > max) {
          later.push(`${x.t}（${x.es.length} 条）`);
          continue;
        }
        parts.push(...block);
        size += n;
      }
      parts.push("");
    }
    if (later.length) parts.push(`（还有这些主题没放下，用 recall 带 topic 读：${later.join("、")}）`);
    return parts.join("\n").trim();
  }

  journalTail(n = 50): JournalLine[] {
    const text = this.read(path.join(this.root, "journal.jsonl"));
    return text
      .split("\n")
      .filter(Boolean)
      .slice(-n)
      .map((l) => {
        try {
          return JSON.parse(l) as JournalLine;
        } catch {
          return undefined;
        }
      })
      .filter((x): x is JournalLine => !!x);
  }

  key(s: Scope): string {
    return s.kind === "team" ? "team" : `${s.kind}:${s.id}`;
  }
}
