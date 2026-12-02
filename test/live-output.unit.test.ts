/**
 * 模型正在返回的输出（用户反馈「等待 xx 回复，已用 6 分 48 秒」不知道是不是卡住了）：
 * amb-stream 插件把 DSH 的实时输出节流后经 bridge 报给宿主；活动记录据此说模型在想、在写还是在准备工具；
 * 网页对话里正在写的回复边写边显示，变成回合中间说的话之前先清掉草稿，别的渠道不发草稿。
 */
import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { AgentBridge } from "../src/agent/bridge.js";
import { ActivityLog, describeStep } from "../src/agent/activity.js";
import { BotRuntime } from "../src/core/runtime.js";
import { Store } from "../src/store/db.js";
import { DEFAULT_SETTINGS } from "../src/agent/settings.js";
import type { AgentManager } from "../src/agent/manager.js";
import type { InboundEvent, OutboundOp } from "../src/core/types.js";
import { until } from "./helpers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("amb-stream plugin: the model's live output reaches the host through the bridge", () => {
  let bridge: AgentBridge | undefined;
  const env = { ...process.env };
  afterEach(async () => {
    hooks.dispose?.();
    await bridge?.stop();
    bridge = undefined;
    process.env = { ...env };
  });
  let hooks: Record<string, (...a: any[]) => void> = {};
  const setup = async (slow = 0) => {
    const got: any[] = [];
    bridge = new AgentBridge({
      upstream: () => ({ baseUrl: "", apiKey: "" }),
      ask: async () => ({ id: "" }),
      wait: async () => ({}),
      cancel: async () => {},
      stream: (b) => void got.push(b),
    });
    await bridge.start();
    if (slow) {
      // 宿主那边回得慢：同一个会话同时只有一个报告在路上，后面的合并成一个
      const dsh = (bridge as any).dsh.bind(bridge);
      (bridge as any).dsh = async (req: any, res: any, url: string) => (url === "/dsh/stream" && (await sleep(slow)), dsh(req, res, url));
    }
    Object.assign(process.env, { AMB_BRIDGE_URL: bridge.url, AMB_BRIDGE_TOKEN: bridge.token, AMB_BOT_ID: "b" });
    // @ts-expect-error 插件是原生 JS，没有类型声明
    const mod: any = await import("../dsh-runtime/plugins/amb-stream.mjs");
    hooks = {};
    mod.apply({ on: (n: string, fn: (...a: any[]) => void, opts?: { global?: boolean }) => {
      // DSH 按 agent 过滤监听者：插件要收所有会话的帧，必须是 global
      if (n.startsWith("agent/")) expect(opts?.global).toBe(true);
      hooks[n] = fn;
    } });
    const frame = (sessionId: string, f: Record<string, unknown>) => hooks["agent/assistant-stream"]({ agent: { id: sessionId, session: { id: sessionId } }, frame: f });
    const chunk = (sessionId: string, attemptId: string, c: Record<string, unknown>) => frame(sessionId, { type: "chunk", attemptId, chunk: c });
    return { got, frame, chunk };
  };

  it("reports what the attempt is doing, throttled, in order, with the reply text so far; a new attempt starts again from nothing", async () => {
    const { got, frame, chunk } = await setup();
    frame("S", { type: "start", attemptId: "S:1", turn: 2, step: 3 });
    await until(() => got.length === 1);
    expect(got[0]).toEqual({ botId: "b", sessionId: "S", attempt: "S:1", turn: 2, step: 3, phase: "", text: "", chunks: 0 });
    chunk("S", "S:1", { type: "block-start", index: 0, blockType: "reasoning" });
    for (let i = 0; i < 20; i++) chunk("S", "S:1", { type: "reasoning-delta", index: 0, text: "嗯" });
    chunk("S", "S:1", { type: "block-start", index: 1, blockType: "text" });
    for (const t of ["你好", "，", "世界"]) chunk("S", "S:1", { type: "text-delta", index: 1, text: t });
    // 别的尝试（已经过去的那次）的块不算
    chunk("S", "S:0", { type: "text-delta", index: 0, text: "旧的" });
    await until(() => got.at(-1)?.text === "你好，世界");
    // 25 个块合成了很少的几次报告，块数一个不少
    expect(got.length).toBeLessThanOrEqual(3);
    expect(got.reduce((n, b) => n + b.chunks, 0)).toBe(25);
    expect(got.at(-1)).toMatchObject({ phase: "writing", attempt: "S:1" });
    // 工具调用：名字在第一块里
    chunk("S", "S:1", { type: "tool-call-delta", index: 2, id: "c1", name: "write_file", argumentsDelta: "{" });
    chunk("S", "S:1", { type: "tool-call-delta", index: 2, id: "c1", argumentsDelta: "}" });
    await until(() => got.at(-1)?.phase === "tool");
    expect(got.at(-1)).toMatchObject({ tool: "write_file", text: "你好，世界" });
    // 重试：新的尝试从空的开始
    frame("S", { type: "start", attemptId: "S:2", turn: 2, step: 3 });
    await until(() => got.at(-1)?.attempt === "S:2");
    expect(got.at(-1)).toMatchObject({ phase: "", text: "", chunks: 0 });
    expect(got.at(-1).tool).toBeUndefined();
    // 结束帧不用报：随后的会话事件会说
    const n = got.length;
    frame("S", { type: "end", attemptId: "S:2", outcome: { kind: "committed" } });
    await sleep(400);
    expect(got.length).toBe(n);
  });

  it("one report per session in flight: a slow host gets the latest state, never an older one after a newer", async () => {
    const { got, frame, chunk } = await setup(120);
    frame("S", { type: "start", attemptId: "S:1", turn: 1, step: 1 });
    frame("T", { type: "start", attemptId: "T:1", turn: 1, step: 1 });
    let text = "";
    for (let i = 0; i < 12; i++) {
      text += String(i % 10);
      chunk("S", "S:1", { type: "text-delta", index: 0, text: String(i % 10) });
      await sleep(40);
    }
    await until(() => got.filter((b) => b.sessionId === "S").at(-1)?.text === text, 5000);
    const mine = got.filter((b) => b.sessionId === "S");
    // 文字只增不减：后到的报告不会比先到的旧
    for (let i = 1; i < mine.length; i++) expect(mine[i].text.startsWith(mine[i - 1].text)).toBe(true);
    expect(mine.reduce((n, b) => n + b.chunks, 0)).toBe(12);
    expect(got.some((b) => b.sessionId === "T")).toBe(true);
  });

  it("without the bridge in its environment it does nothing", async () => {
    delete process.env.AMB_BRIDGE_URL;
    // @ts-expect-error 插件是原生 JS，没有类型声明
    const mod: any = await import("../dsh-runtime/plugins/amb-stream.mjs");
    const names: string[] = [];
    mod.apply({ on: (n: string) => void names.push(n) });
    expect(names).toEqual([]);
  });
});

describe("activity: what a running model step is doing", () => {
  const out = (o: Record<string, unknown>) => ({ turn: 1, step: 1, phase: "", text: "", chunks: 0, ...o });
  it("waiting → thinking → preparing a tool → writing; a finished step drops it and ignores late reports", () => {
    const changes: string[] = [];
    const log = new ActivityLog((s) => changes.push(s.live ? `${s.live.phase}${s.live.tool ? ":" + s.live.tool : ""}` : s.status), "gpt-6.2-sol");
    expect(log.stream(out({ phase: "thinking", chunks: 1 }))).toBeUndefined(); // 这一步还没开始
    log.apply("step/start", { turn: 1, step: 1 });
    expect(describeStep(log.last!)).toBe("等待 gpt-6.2-sol 回复");
    expect(log.stream(out({}))).toBe(false); // 还没有任何输出：不算进展
    expect(log.stream(out({ phase: "thinking", chunks: 4 }))).toBe(true);
    expect(describeStep(log.last!)).toBe("gpt-6.2-sol 正在思考");
    expect(log.stream(out({ phase: "thinking", chunks: 0 }))).toBe(false); // 阶段没变、没有新输出
    expect(log.stream(out({ phase: "tool", chunks: 1 }))).toBe(true); // 工具名还没出来：先不改
    expect(log.stream(out({ phase: "tool", tool: "bash", chunks: 1 }))).toBe(true);
    expect(describeStep(log.last!)).toBe("gpt-6.2-sol 正在准备调用 bash");
    log.stream(out({ phase: "writing", chunks: 2 }));
    expect(describeStep(log.last!)).toBe("gpt-6.2-sol 正在回复");
    // 重试：新的尝试还没有输出，回到在等
    log.stream(out({ phase: "", chunks: 0 }));
    expect(log.last!.live).toBeUndefined();
    log.stream(out({ phase: "writing", chunks: 2 }));
    log.apply("assistant/message", { turn: 1, step: 1, message: { content: [{ type: "text", text: "好" }] } });
    expect(log.last!.live).toBeUndefined();
    expect(log.stream(out({ phase: "writing", chunks: 1 }))).toBeUndefined();
    expect(changes).toEqual(["running", "thinking", "tool:bash", "writing", "running", "writing", "ok"]);
  });

  it("a step cut by a stop no longer says what it was doing", () => {
    const log = new ActivityLog(undefined, "m");
    log.apply("step/start", { turn: 1, step: 1 });
    log.stream(out({ phase: "writing", chunks: 1 }));
    log.end("停了");
    expect(log.steps[0]).toMatchObject({ status: "error", cut: true });
    expect(log.steps[0].live).toBeUndefined();
    expect(describeStep(log.steps[0])).toBe("等待 m 回复");
  });
});

describe("runtime: the reply as it is written (web conversations only)", () => {
  const ev = (channel: "web" | "weixin"): InboundEvent => ({ id: Math.random().toString(36), channel, botId: "b1", conversation: { kind: "dm", id: "console" }, sender: { id: "owner" }, parts: [{ type: "text", text: "问" }], replyHandle: {}, receivedAt: Date.now() });
  function setup(script: (o: any) => Promise<void>) {
    const store = new Store(":memory:");
    store.createBot({ id: "b1", name: "测试" });
    const agent = {
      available: true,
      host: () => ({ state: "running", workspace: os.tmpdir(), diagnostics: () => ({}) }),
      approvals: { bindSink: () => () => {}, handleReply: () => ({ handled: false }), pending: () => [] },
      turnsInProgress: new Map(),
      settings: () => ({ ...DEFAULT_SETTINGS, memory: { ...DEFAULT_SETTINGS.memory, enabled: false } }),
      memoryPrefix: () => "",
      takeSeed: () => "",
      canSteer: () => false,
      runTurn: async (_bot: string, input: any) => {
        input.observer?.onStart?.();
        await script(input.observer);
        return { text: "最后的回答", sessionId: "S", files: [], usage: { tokens: 1, window: 10, maxTokens: 1 } };
      },
      stopTurn: () => false,
    } as unknown as AgentManager;
    const models = { listModels: async () => ["m1"], streamChat: async () => "纯对话" };
    const rt = new BotRuntime({ store, models: models as any, defaultModel: () => "m1", contextMessages: 20, contextChars: 20_000, agent });
    return async (channel: "web" | "weixin") => {
      const ops: OutboundOp[] = [];
      await rt.handle(ev(channel), { apply: async (op) => void ops.push(op) });
      return ops.filter((o) => o.type === "stream.update" || o.type === "interim" || o.type === "stream.finish").map((o) => `${o.type}:${(o as { text: string }).text}`);
    };
  }
  const script = async (o: any) => {
    o.onDraft("我先");
    o.onDraft("我先看看。");
    // 这一步带了工具调用：写的话变成中间说的话
    o.onInterim("我先看看。");
    o.onDraft("");
    o.onDraft("最后");
    o.onDraft("最后的回答");
  };

  it("web: drafts stream in, are cleared before they become interim, and the final reply replaces the last one", async () => {
    expect(await setup(script)("web")).toEqual([
      "stream.update:我先",
      "stream.update:我先看看。",
      "stream.update:",
      "interim:我先看看。",
      "stream.update:最后",
      "stream.update:最后的回答",
      "stream.finish:最后的回答",
    ]);
  });

  it("a retry clears what the failed attempt had written", async () => {
    expect(await setup(async (o) => (o.onDraft("写了一半"), o.onDraft(""), o.onDraft("最后的回答")))("web")).toEqual([
      "stream.update:写了一半",
      "stream.update:",
      "stream.update:最后的回答",
      "stream.finish:最后的回答",
    ]);
  });

  it("other channels get no drafts (a card's stream.update would replace what was said mid-turn)", async () => {
    expect(await setup(script)("weixin")).toEqual(["interim:我先看看。", "stream.finish:最后的回答"]);
  });
});
