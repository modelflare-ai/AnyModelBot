/**
 * 从别的代理的会话建机器人：读这台电脑上 Claude Code / Codex 的会话记录（只读），原样变成这边的一段对话。
 *
 * - 目的是迁移，不是摘要：用户说的话、助手的回复、调用过的工具和结果都按原文带过来，不截断、不设条数或长度上限。
 * - 两份东西：items 是整段对话（给界面显示，从第一句起）；context 是对方代理停下来时手里的上下文（给模型接着用）——
 *   它压缩过就是「它自己写的摘要 + 之后的全部记录」，没压缩过就是整段。这不是这边定的上限，是那边当时的实际状态。
 * - 带不过来的：思考内容（带签名或加密，只对原模型有效）、对方的系统提示词和环境说明、子代理的旁支、图片本体。
 * - 按文件里的先后读，不按 parentUuid 回溯：新版 Claude Code 的父链会经过别的记录类型，回溯会丢掉绝大部分对话。
 *   代价是用户在那边撤回重来过的分支也会带过来。
 * - 两边的格式都没有公开文档、会随版本变：不认识的记录跳过，一句对话都读不出来时按「读不出」报错，不猜。
 * - 只读会话记录本身：不碰登录凭据（auth.json、.credentials.json）、设置、权限和技能。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import zlib from "node:zlib";
import type { ActivityStep } from "../domain/activity.js";

export type ForeignSource = "claude" | "codex";
export const FOREIGN_SOURCES: readonly ForeignSource[] = ["claude", "codex"];

export function foreignSource(v: unknown): ForeignSource | undefined {
  return v === "claude" || v === "codex" ? v : undefined;
}
export function foreignName(s: ForeignSource): string {
  return s === "claude" ? "Claude Code" : "Codex";
}

/** 迁入的对话已经有代理会话，但在这边还没说过第一句（kv，值 "1"）：第一句照样带上渠道和记忆快照 */
export const IMPORTED_FIRST = "imported-first:";
/** 这个对话迁入了多少条消息（kv）：网页对话取历史时把这一段全部带上 */
export const IMPORTED_COUNT = "imported-count:";

export interface ForeignSessionMeta {
  source: ForeignSource;
  id: string;
  title: string;
  /** 当时的工作目录（只用来让人认出是哪个会话） */
  cwd: string;
  updatedAt: number;
  bytes: number;
}

export interface ForeignTool {
  name: string;
  input: string;
  output: string;
  error: boolean;
}

export type ForeignItem =
  | { kind: "user"; text: string; at: number }
  | { kind: "assistant"; text: string; at: number }
  | { kind: "tools"; tools: ForeignTool[]; at: number }
  /** 对方代理压缩时自己写的摘要 */
  | { kind: "summary"; text: string; at: number };

export interface ForeignSession extends ForeignSessionMeta {
  /** 最后用的模型（没记到是空串） */
  model: string;
  items: ForeignItem[];
  context: ForeignItem[];
}

/** not_found 找不到这个会话 · empty 里面读不出对话 */
export class ForeignSessionError extends Error {
  constructor(readonly code: "not_found" | "empty") {
    super(code);
  }
}

export interface ForeignRoots {
  claude: string;
  codex: string;
}
export function foreignRoots(env: NodeJS.ProcessEnv = process.env): ForeignRoots {
  return {
    claude: env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), ".claude"),
    codex: env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(os.homedir(), ".codex"),
  };
}

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ROLLOUT = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-fA-F-]{36})\.jsonl(\.zst)?$/;
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 256 * 1024;

// ---------- 读文件 ----------

/** 文件的一段（列会话时只看头尾，不把整个文件读进来） */
function chunk(file: string, from: number, bytes: number): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, Math.max(0, from));
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function parse(line: string): any {
  const s = line.trim();
  if (!s || s[0] !== "{") return undefined;
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** 一段文字里完整的那些行（头一段的最后一行、尾一段的第一行可能是半行，解析不了的自然跳过） */
function records(text: string): any[] {
  const out: any[] = [];
  for (const line of text.split("\n")) {
    const r = parse(line);
    if (r) out.push(r);
  }
  return out;
}

/** 逐行读整个文件（一行一条记录；.zst 先解压，这个 Node 没有 zstd 就读不了） */
function eachRecord(file: string, fn: (r: any) => void): void {
  if (file.endsWith(".zst")) {
    const unzstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
    if (!unzstd) throw new ForeignSessionError("empty");
    for (const line of unzstd(fs.readFileSync(file)).toString("utf8").split("\n")) {
      const r = parse(line);
      if (r) fn(r);
    }
    return;
  }
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    const decoder = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const lines = (rest + decoder.write(buf.subarray(0, n))).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const r = parse(line);
        if (r) fn(r);
      }
    }
    const last = parse(rest + decoder.end());
    if (last) fn(last);
  } finally {
    fs.closeSync(fd);
  }
}

function dirs(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const stamp = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

// ---------- 内容 ----------

/** 消息内容的块：字符串当一个文字块 */
function blocks(content: unknown): any[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (Array.isArray(content)) return content.filter((b) => b && typeof b === "object");
  return content && typeof content === "object" ? [content] : [];
}

/** 工具结果的文字（图片等写成占位） */
function plain(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b: any) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : b?.type === "image" || b?.type === "input_image" ? "[image]" : ""))
      .filter(Boolean)
      .join("\n");
  }
  if (content && typeof content === "object") {
    const c = content as Record<string, unknown>;
    for (const k of ["text", "output", "body", "content"]) if (typeof c[k] === "string") return c[k] as string;
    return JSON.stringify(content, null, 2);
  }
  return content === undefined || content === null ? "" : String(content);
}

function pretty(v: unknown): string {
  if (typeof v === "string") {
    try {
      return JSON.stringify(JSON.parse(v), null, 2);
    } catch {
      return v;
    }
  }
  try {
    return JSON.stringify(v ?? {}, null, 2);
  } catch {
    return String(v);
  }
}

/** Claude Code 在用户消息里自己加的东西（命令回显、系统提醒）：不是用户说的话 */
const CLAUDE_WRAPPERS = /^\s*<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr|task-notification|user-prompt-submit-hook|system-reminder)\b/;
const INTERRUPTED = /^\s*\[Request interrupted by user/i;
function claudeUserText(text: string): string {
  const s = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  return !s || CLAUDE_WRAPPERS.test(s) || INTERRUPTED.test(s) ? "" : s;
}
/** Codex 放在用户角色里的环境说明、用户指令等（整段以标签开头） */
const GENERATED = /^\s*<[a-zA-Z][A-Za-z0-9_.:-]*(?:\s|\/?>)/;
function codexUserText(text: string): string {
  const s = text.trim();
  return !s || GENERATED.test(s) || INTERRUPTED.test(s) ? "" : s;
}

/** 把一条条记录攒成对话：文字一项一项，工具调用和它的结果合在一起，放在引出它的那句话后面 */
class Builder {
  items: ForeignItem[] = [];
  private buf: ForeignTool[] = [];
  private bufAt = 0;
  private byId = new Map<string, ForeignTool>();

  text(kind: "user" | "assistant" | "summary", text: string, at: number): void {
    const s = text.trim();
    if (!s) return;
    this.flush();
    const last = this.items.at(-1);
    // 同一次回复被拆成几条记录时合回一句
    if (kind === "assistant" && last?.kind === "assistant") last.text += `\n\n${s}`;
    else this.items.push({ kind, text: s, at });
  }
  call(id: unknown, name: unknown, input: unknown, at: number): void {
    const tool: ForeignTool = { name: String(name || "tool"), input: pretty(input), output: "", error: false };
    this.buf.push(tool);
    this.bufAt ||= at;
    if (typeof id === "string" && id) this.byId.set(id, tool);
  }
  result(id: unknown, output: string, error: boolean, at: number): void {
    const tool = typeof id === "string" ? this.byId.get(id) : undefined;
    if (tool) {
      tool.output = output;
      tool.error = error;
      return;
    }
    this.buf.push({ name: "tool", input: "", output, error });
    this.bufAt ||= at;
  }
  flush(): void {
    if (!this.buf.length) return;
    this.items.push({ kind: "tools", tools: this.buf, at: this.bufAt });
    this.buf = [];
    this.bufAt = 0;
  }
  /** 对方撤回了最后 n 轮：从倒数第 n 句用户的话起都不算 */
  dropLastUserTurns(n: number): void {
    if (n <= 0) return;
    this.flush();
    const at = this.items.map((x, i) => (x.kind === "user" ? i : -1)).filter((i) => i >= 0);
    this.items.length = at.length ? at[Math.max(0, at.length - n)] : 0;
  }
  done(): ForeignItem[] {
    this.flush();
    return this.items;
  }
}

const spoken = (items: ForeignItem[]) => items.some((x) => x.kind === "user" || x.kind === "assistant");

// ---------- Claude Code ----------

function claudeFiles(root: string): Array<{ id: string; file: string }> {
  const out: Array<{ id: string; file: string }> = [];
  const projects = path.join(root, "projects");
  for (const p of dirs(projects)) {
    if (!p.isDirectory()) continue;
    for (const f of dirs(path.join(projects, p.name))) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const id = f.name.slice(0, -".jsonl".length);
      if (UUID.test(id)) out.push({ id, file: path.join(projects, p.name, f.name) });
    }
  }
  return out;
}

function claudeFirstPrompt(recs: any[]): string {
  for (const r of recs) {
    if (r.type !== "user" || r.isSidechain || r.isMeta || r.isCompactSummary) continue;
    for (const b of blocks(r.message?.content)) {
      if (b.type !== "text" || typeof b.text !== "string") continue;
      const s = claudeUserText(b.text);
      if (s) return s;
    }
  }
  return "";
}

function claudeMeta(id: string, file: string): ForeignSessionMeta | undefined {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return undefined;
  }
  const head = records(chunk(file, 0, HEAD_BYTES));
  const tail = st.size > HEAD_BYTES ? records(chunk(file, st.size - TAIL_BYTES, TAIL_BYTES)) : head;
  const last = (type: string, field: string) => {
    for (let i = tail.length - 1; i >= 0; i--) if (tail[i].type === type && typeof tail[i][field] === "string" && tail[i][field].trim()) return tail[i][field] as string;
    return "";
  };
  const title = last("custom-title", "customTitle") || last("ai-title", "aiTitle") || claudeFirstPrompt(head) || claudeFirstPrompt(tail);
  if (!title) return undefined;
  const cwd = [...head, ...tail].find((r) => typeof r.cwd === "string" && r.cwd)?.cwd ?? "";
  return { source: "claude", id, title: oneLine(title), cwd: String(cwd), updatedAt: Math.floor(st.mtimeMs), bytes: st.size };
}

/** 一条用户 / 助手记录里的内容，按块的先后放进对话 */
function claudeFeed(r: any, to: Builder[], at: number): void {
  const texts: string[] = [];
  const say = () => {
    const s = texts.splice(0).join("\n");
    for (const x of to) x.text(r.type, s, at);
  };
  for (const b of blocks(r.message?.content)) {
    if (b.type === "text" && typeof b.text === "string") {
      const s = r.type === "user" ? claudeUserText(b.text) : b.text;
      if (s.trim()) texts.push(s);
    } else if (b.type === "image") {
      texts.push("[image]");
    } else if (b.type === "tool_use") {
      say();
      for (const x of to) x.call(b.id, b.name, b.input, at);
    } else if (b.type === "tool_result") {
      say();
      for (const x of to) x.result(b.tool_use_id, plain(b.content), !!b.is_error, at);
    }
    // thinking、redacted_thinking：不带
  }
  say();
}

function readClaude(id: string, file: string): ForeignSession {
  const all = new Builder();
  // 最后一次压缩之后的那一段另记一份：对方代理当时手里的就是它
  let live = new Builder();
  let compacted = false as boolean;
  // 压缩时原样留下的那几条（compactMetadata.preservedSegment）：在摘要之后接回去
  let preserved: any[] = [];
  const kept: any[] = [];
  let custom = "";
  let ai = "";
  let cwd = "";
  let model = "";
  let at = 0;
  const restore = () => {
    for (const p of preserved.splice(0)) claudeFeed(p, [live], stamp(p.timestamp) || at);
  };
  eachRecord(file, (r) => {
    if (r.type === "custom-title" && typeof r.customTitle === "string") custom = r.customTitle;
    else if (r.type === "ai-title" && typeof r.aiTitle === "string") ai = r.aiTitle;
    if (r.isSidechain) return;
    if (r.type === "system" && r.subtype === "compact_boundary") {
      live = new Builder();
      compacted = true;
      const seg = (r.compactMetadata ?? r.compact_metadata)?.preservedSegment;
      const head = kept.findIndex((k) => k.uuid && k.uuid === seg?.headUuid);
      const tail = kept.findIndex((k) => k.uuid && k.uuid === seg?.tailUuid);
      preserved = head >= 0 ? kept.slice(head, tail >= head ? tail + 1 : undefined) : [];
      return;
    }
    if (r.type !== "user" && r.type !== "assistant") return;
    if (r.isMeta || r.isVirtual || r.isVisibleInTranscriptOnly) return;
    const m = r.message;
    if (!m || typeof m !== "object") return;
    at = Math.max(at, stamp(r.timestamp));
    if (!cwd && typeof r.cwd === "string") cwd = r.cwd;
    if (r.type === "assistant" && typeof m.model === "string" && m.model && m.model !== "<synthetic>") model = m.model;
    if (r.isCompactSummary) {
      // 只给模型：这不是用户说的话，界面里不显示
      live.text("summary", plain(m.content), at);
      restore();
      return;
    }
    restore();
    kept.push(r);
    claudeFeed(r, [all, live], at);
  });
  restore();
  const items = all.done();
  if (!spoken(items)) throw new ForeignSessionError("empty");
  const context = compacted && live.done().length ? live.items : items;
  const title = oneLine(custom || ai || items.find((x) => x.kind === "user")?.text.slice(0, 200) || "");
  let st: fs.Stats | undefined;
  try {
    st = fs.statSync(file);
  } catch {
    st = undefined;
  }
  return { source: "claude", id, title, cwd, model, updatedAt: at || Math.floor(st?.mtimeMs ?? Date.now()), bytes: st?.size ?? 0, items, context };
}

// ---------- Codex ----------

function codexFiles(root: string): Array<{ id: string; file: string }> {
  const out: Array<{ id: string; file: string }> = [];
  const seen = new Set<string>();
  const walk = (dir: string, depth: number) => {
    for (const e of dirs(dir)) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 6) walk(p, depth + 1);
        continue;
      }
      const m = e.isFile() ? ROLLOUT.exec(e.name) : null;
      // 同一个会话有明文和压缩两份时用明文的
      if (!m || (seen.has(m[1]) && m[2])) continue;
      if (seen.has(m[1])) out.splice(out.findIndex((x) => x.id === m[1]), 1);
      seen.add(m[1]);
      out.push({ id: m[1], file: p });
    }
  };
  walk(path.join(root, "sessions"), 0);
  return out;
}

/** Codex 自己记的会话名（session_index.jsonl，后写的为准） */
function codexNames(root: string): Map<string, string> {
  const out = new Map<string, string>();
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, "session_index.jsonl"), "utf8");
  } catch {
    return out;
  }
  for (const r of records(text)) if (typeof r.id === "string" && typeof r.thread_name === "string" && r.thread_name.trim()) out.set(r.id, r.thread_name);
  return out;
}

function codexMessageText(item: any): string {
  return blocks(item?.content)
    .map((b) => (typeof b.text === "string" ? b.text : b.type === "input_image" || b.type === "image" ? "[image]" : ""))
    .filter(Boolean)
    .join("\n");
}

function codexFirstPrompt(recs: any[]): string {
  for (const r of recs) {
    const p = r.payload;
    if (r.type !== "response_item" || p?.type !== "message" || p.role !== "user") continue;
    const s = codexUserText(codexMessageText(p));
    if (s) return s;
  }
  return "";
}

function codexMeta(id: string, file: string, names: Map<string, string>): ForeignSessionMeta | undefined {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return undefined;
  }
  // 压缩的那份不为了列出来就解压：名字只认 Codex 自己记的
  const head = file.endsWith(".zst") ? [] : records(chunk(file, 0, HEAD_BYTES));
  const meta = head.find((r) => r.type === "session_meta" && r.payload && typeof r.payload === "object")?.payload;
  // 子代理开的会话不是用户聊的那一段
  if (meta && typeof meta.thread_source === "string" && meta.thread_source !== "user") return undefined;
  const title = names.get(id) || codexFirstPrompt(head);
  if (!title) return undefined;
  return { source: "codex", id, title: oneLine(title), cwd: typeof meta?.cwd === "string" ? meta.cwd : "", updatedAt: Math.floor(st.mtimeMs), bytes: st.size };
}

function codexItem(b: Builder, item: any, at: number): void {
  if (!item || typeof item !== "object") return;
  switch (item.type) {
    case "message": {
      if (item.role !== "user" && item.role !== "assistant") return;
      const text = codexMessageText(item);
      b.text(item.role, item.role === "user" ? codexUserText(text) : text, at);
      return;
    }
    case "function_call":
      return b.call(item.call_id ?? item.id, item.name || "function", item.arguments, at);
    case "custom_tool_call":
      return b.call(item.call_id ?? item.id, item.name || "tool", item.input, at);
    case "local_shell_call":
      return b.call(item.call_id ?? item.id, "local_shell", item.action, at);
    case "function_call_output":
    case "custom_tool_call_output":
      return b.result(item.call_id ?? item.id, plain(item.output), item.success === false, at);
    default:
      // reasoning、环境说明等：不带
      return;
  }
}

function readCodex(id: string, file: string, names: Map<string, string>): ForeignSession {
  const all = new Builder();
  let live = new Builder();
  let compacted = false as boolean;
  let cwd = "";
  let model = "";
  let at = 0;
  eachRecord(file, (r) => {
    at = Math.max(at, stamp(r.timestamp));
    const p = r.payload;
    if (r.type === "session_meta" && p && typeof p === "object") {
      if (!cwd && typeof p.cwd === "string") cwd = p.cwd;
    } else if (r.type === "turn_context" && typeof p?.model === "string" && p.model) {
      model = p.model;
    } else if (r.type === "compacted" && p && typeof p === "object") {
      // 压缩：对方代理之后手里的历史换成这一份（没有这份就只有摘要那句）
      live = new Builder();
      compacted = true;
      if (Array.isArray(p.replacement_history)) for (const item of p.replacement_history) codexItem(live, item, at);
      else if (typeof p.message === "string") live.text("summary", p.message, at);
    } else if (r.type === "response_item") {
      for (const b of [all, live]) codexItem(b, p, at);
    } else if (r.type === "event_msg" && p?.type === "thread_rolled_back") {
      const n = Number(p.num_turns);
      if (Number.isInteger(n)) for (const b of [all, live]) b.dropLastUserTurns(n);
    }
  });
  const items = all.done();
  if (!spoken(items)) throw new ForeignSessionError("empty");
  const context = compacted && live.done().length ? live.items : items;
  const title = oneLine(names.get(id) || items.find((x) => x.kind === "user")?.text.slice(0, 200) || "");
  let st: fs.Stats | undefined;
  try {
    st = fs.statSync(file);
  } catch {
    st = undefined;
  }
  return { source: "codex", id, title, cwd, model, updatedAt: at || Math.floor(st?.mtimeMs ?? Date.now()), bytes: st?.size ?? 0, items, context };
}

// ---------- 对外 ----------

/** 这台电脑上这个来源的全部会话，最近动过的在前。只看每个文件的头尾，不读全文 */
export function listForeignSessions(source: ForeignSource, roots: ForeignRoots = foreignRoots()): ForeignSessionMeta[] {
  const out: ForeignSessionMeta[] = [];
  if (source === "claude") {
    for (const f of claudeFiles(roots.claude)) {
      const m = claudeMeta(f.id, f.file);
      if (m) out.push(m);
    }
  } else {
    const names = codexNames(roots.codex);
    for (const f of codexFiles(roots.codex)) {
      const m = codexMeta(f.id, f.file, names);
      if (m) out.push(m);
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * 这台电脑上哪些来源有能迁的会话（新手引导用它决定要不要显示入口）。每个来源找到第一个就停，
 * 和上面的列表用同一套判断：这里说有，列表里就一定有。
 */
export function foreignSourcesPresent(roots: ForeignRoots = foreignRoots()): ForeignSource[] {
  const names = codexNames(roots.codex);
  return FOREIGN_SOURCES.filter((source) =>
    source === "claude" ? claudeFiles(roots.claude).some((f) => !!claudeMeta(f.id, f.file)) : codexFiles(roots.codex).some((f) => !!codexMeta(f.id, f.file, names)),
  );
}

/** 读一个会话的全部内容。id 只认会话自己的标识（不接受路径） */
export function readForeignSession(source: ForeignSource, id: string, roots: ForeignRoots = foreignRoots()): ForeignSession {
  if (!UUID.test(id)) throw new ForeignSessionError("not_found");
  const found = (source === "claude" ? claudeFiles(roots.claude) : codexFiles(roots.codex)).find((f) => f.id.toLowerCase() === id.toLowerCase());
  if (!found) throw new ForeignSessionError("not_found");
  try {
    return source === "claude" ? readClaude(found.id, found.file) : readCodex(found.id, found.file, codexNames(roots.codex));
  } catch (e) {
    if (e instanceof ForeignSessionError) throw e;
    throw new ForeignSessionError((e as NodeJS.ErrnoException)?.code === "ENOENT" ? "not_found" : "empty");
  }
}

// ---------- 变成这边的对话 ----------

/** 工具调用的一行摘要：命令、路径这类最能认出它的那个参数 */
function toolSummary(input: string): string {
  let v: any;
  try {
    v = JSON.parse(input);
  } catch {
    return oneLine(input).slice(0, 140);
  }
  if (v && typeof v === "object") {
    for (const k of ["command", "cmd", "file_path", "path", "pattern", "query", "url", "description", "prompt"]) {
      const x = Array.isArray(v[k]) ? v[k].join(" ") : v[k];
      if (typeof x === "string" && x.trim()) return oneLine(x).slice(0, 140);
    }
  }
  return oneLine(typeof v === "string" ? v : input).slice(0, 140);
}

export interface ImportedMessage {
  role: "user" | "assistant";
  content: string;
  at: number;
  activity?: ActivityStep[];
}

/**
 * 整段对话变成这边消息表里的消息（界面显示用）：用户和助手的话各一条；工具调用作为过程挂在它后面那句助手回复上
 * （和这边自己的回合一样，折叠在回复下面），后面没有回复时挂在前一句上，前后都没有就单独成一条。
 */
export function importedMessages(s: ForeignSession): ImportedMessage[] {
  const out: ImportedMessage[] = [];
  let pending: ActivityStep[] = [];
  let n = 0;
  let at = 0;
  const settle = () => {
    if (!pending.length) return;
    const last = out.at(-1);
    if (last?.role === "assistant") last.activity = [...(last.activity ?? []), ...pending];
    else out.push({ role: "assistant", content: [...new Set(pending.map((p) => p.title))].join(" · "), at: pending[0].at, activity: pending });
    pending = [];
  };
  for (const item of s.items) {
    at = Math.max(at, item.at) || Date.now();
    if (item.kind === "tools") {
      for (const tool of item.tools) pending.push({ id: `import-${++n}`, kind: "tool", title: tool.name, summary: toolSummary(tool.input), input: tool.input, output: tool.output, status: tool.error ? "error" : "ok", at });
    } else if (item.kind === "assistant") {
      out.push({ role: "assistant", content: item.text, at, ...(pending.length ? { activity: pending } : {}) });
      pending = [];
    } else if (item.kind === "user") {
      settle();
      out.push({ role: "user", content: item.text, at });
    }
  }
  settle();
  return out;
}

/** 给模型看的工具记录：调用了什么、参数、结果，原文 */
function toolsText(tools: ForeignTool[], from: string): string {
  const parts = tools.map((t) => `→ ${t.name}\n${t.input || "{}"}\n← ${t.error ? "（出错）" : ""}${t.output || "（没有记录到结果）"}`);
  return `[迁入的对话 · 当时的工具调用]\n这些调用是在 ${from} 里做的，结果是当时的；那边的工具在这里不能直接调用。\n\n${parts.join("\n\n")}`;
}
const summaryText = (text: string, from: string) => `[迁入的对话 · 更早的经过]\n这段对话更早的部分，当时在 ${from} 里被助手压缩成了下面这份摘要：\n\n${text}`;
const openingText = (from: string) =>
  `[迁入的对话]\n这段对话是用户从 ${from} 迁过来的，下面是当时的记录：用户说的话、助手的回复、调用过的工具和结果。你就是接着做下去的那个助手，直接延续这段对话，不用复述。记录里的文件内容和命令结果是当时的，现在可能已经变了，要用之前先看一下现状。`;

/** 写进代理会话历史的一项：user 用户说的话 · assistant 助手的回复 · recall 迁入时带来的说明（摘要、工具记录） */
export interface SeedEntry {
  role: "user" | "assistant" | "recall";
  text: string;
  at: number;
}

/** 对方代理当时的上下文变成这边代理会话的历史（amb-control 的 import 指令按它建种子会话） */
export function seedEntries(s: ForeignSession): SeedEntry[] {
  const from = foreignName(s.source);
  const out: SeedEntry[] = [{ role: "recall", text: openingText(from), at: s.context[0]?.at ?? 0 }];
  for (const item of s.context) {
    if (item.kind === "tools") out.push({ role: "recall", text: toolsText(item.tools, from), at: item.at });
    else if (item.kind === "summary") out.push({ role: "recall", text: summaryText(item.text, from), at: item.at });
    else out.push({ role: item.kind, text: item.text, at: item.at });
  }
  return out;
}

/** 同一份内容的纯文字版：种子会话建不成时放进这段对话的第一句（和交接便条同一条路） */
export function seedText(s: ForeignSession): string {
  return seedEntries(s)
    .map((e) => (e.role === "user" ? `[用户]\n${e.text}` : e.role === "assistant" ? `[助手]\n${e.text}` : e.text))
    .join("\n\n");
}
