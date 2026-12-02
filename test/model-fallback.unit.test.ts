/**
 * 主模型暂时不可用时换备用模型（2026-11 Modelflare 上 AnyModelBot 的错误里有 851 条 502、53 条 503、67 条 429）：
 * DSH 自己的重试用完后（超时则立刻），amb-control 插件向宿主要一个备用模型，这一轮余下的请求用它，下一轮回到原来的；
 * 对话里说一句换了。真实 DSH 进程的整条路径见 test/agent.integration.test.ts（没有 bubblewrap 的机器上跳过）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentBridge } from "../src/agent/bridge.js";
import { fallbackWorth } from "../src/agent/host.js";
import { chooseFallback } from "../src/core/model-check.js";
import { BotRuntime } from "../src/core/runtime.js";
import { Store } from "../src/store/db.js";
import { DEFAULT_SETTINGS } from "../src/agent/settings.js";
import { normalizeSettings } from "../src/domain/bot-settings.js";
import { bareModel } from "../src/providers/modelflare.js";
import type { AgentManager } from "../src/agent/manager.js";
import type { InboundEvent, OutboundOp } from "../src/core/types.js";

describe("哪些失败值得换模型", () => {
  it("上游 5xx、限流、超时、连接中断、空回复换；余额不足、Key、请求本身、上下文太长不换", () => {
    for (const code of ["SERVER", "RATE_LIMIT", "TIMEOUT", "TRANSPORT", "EMPTY_RESPONSE"]) expect(fallbackWorth(code, "503: no available channel")).toBe(true);
    for (const code of ["AUTH", "INVALID_REQUEST", "CONTEXT_WINDOW_EXCEEDED", "ACCOUNT_QUOTA", "PI_AI_ERROR", ""]) expect(fallbackWorth(code, "")).toBe(false);
    // 用户自己的余额（402）换了也一样；上游自己的额度用尽（5xx 里说 quota）换
    expect(fallbackWorth("QUOTA", "402: insufficient balance")).toBe(false);
    expect(fallbackWorth("SERVER", "402 Payment Required")).toBe(false);
    expect(fallbackWorth("QUOTA", "502: upstream quota exceeded")).toBe(true);
  });
});

describe("换哪个", () => {
  const LIST = ["modelflare/bad", "modelflare/good", "modelflare/cheap", "modelflare/other"];
  const route = (m: string) => (m.includes("/") ? m : `modelflare/${m}`);
  const pick = (o: Partial<Parameters<typeof chooseFallback>[0]>) =>
    chooseFallback({ setting: { enabled: true, model: "" }, botDefault: "", globalDefault: "", failed: "modelflare/bad", list: LIST, route, bare: bareModel, cheap: async () => "cheap", ...o });

  it("自动：机器人默认 → 全局默认 → 低价模型，跳过出错的那个和列表里没有的", async () => {
    expect(await pick({ botDefault: "good", globalDefault: "other" })).toBe("modelflare/good");
    expect(await pick({ botDefault: "bad", globalDefault: "other" })).toBe("modelflare/other");
    expect(await pick({ botDefault: "bad", globalDefault: "retired" })).toBe("modelflare/cheap");
    expect(await pick({ botDefault: "bad", cheap: async () => "bad" })).toBe("");
    expect(await pick({ list: [] })).toBe("");
  });

  it("指定了就只用它（不在列表里、就是出错的那个则不换）；关掉了不换", async () => {
    expect(await pick({ setting: { enabled: true, model: "other" }, botDefault: "good" })).toBe("modelflare/other");
    expect(await pick({ setting: { enabled: true, model: "retired" }, botDefault: "good" })).toBe("");
    expect(await pick({ setting: { enabled: true, model: "retired" }, trustSetting: true })).toBe("modelflare/retired");
    expect(await pick({ setting: { enabled: true, model: "bad" } })).toBe("");
    expect(await pick({ setting: { enabled: false, model: "" }, botDefault: "good" })).toBe("");
    expect(await pick({ setting: undefined, botDefault: "good" })).toBe("");
  });

  it("设置默认开着、自动；旧数据没有这一项时也是", () => {
    expect(DEFAULT_SETTINGS.fallback).toEqual({ enabled: true, model: "" });
    expect(normalizeSettings({}).fallback).toEqual({ enabled: true, model: "" });
    expect(normalizeSettings({ fallback: { enabled: false, model: " good " } }).fallback).toEqual({ enabled: false, model: "good" });
  });
});

/** 假的 DSH：amb-control 插件挂在一个 agent 上的那几个钩子（system-prompt/assemble、agent/request、agent/request-error…） */
function fakeDsh() {
  const root: Record<string, Array<(...a: any[]) => any>> = {};
  const agentHooks: Record<string, (...a: any[]) => any> = {};
  const ctx = {
    on: (n: string, fn: (...a: any[]) => any) => ((root[n] ??= []).push(fn), () => {}),
    get: () => undefined,
  };
  const agentCtx = { on: (n: string, fn: (...a: any[]) => any) => ((agentHooks[n] = fn), () => {}) };
  const agent = { id: "S", ctx: agentCtx, session: { requestHeader: () => undefined } };
  const emit = (n: string, payload: any) => root[n]?.forEach((fn) => fn(payload));
  return {
    ctx,
    agent,
    emit,
    /** 这一步开始：拼系统提示词（插件在这时记下宿主选的模型） */
    assemble: () => agentHooks["system-prompt/assemble"]({}, {}, async () => ({ variables: {} })),
    /** 这次请求实际用的 provider / model */
    request: () => agentHooks["agent/request"]({}, async () => ({ provider: "init", model: "init", reasoningEffort: "high" })),
    /** 请求失败：next 是排在后面的 llm-retry（返回 retry 或 undefined = 不重试） */
    fail: (code: string, next: () => Promise<unknown> = async () => undefined) => agentHooks["agent/request-error"]({ failure: { code, message: "503: no available channel" }, signal: new AbortController().signal }, next),
  };
}

// 插件要用 DSH 的包：没装 dsh-runtime 的依赖时（CI 的单元测试任务）跳过
const dshPackages = fs.existsSync(path.join(import.meta.dirname, "../dsh-runtime/node_modules/@deepseek-ai/dsh-llm/package.json"));

describe.skipIf(!dshPackages)("amb-control 插件：重试后仍然失败时向宿主要备用模型", () => {
  let bridge: AgentBridge | undefined;
  const env = { ...process.env };
  afterEach(async () => {
    await bridge?.stop();
    bridge = undefined;
    process.env = { ...env };
  });

  const setup = async (answer: (b: any) => any) => {
    const asked: any[] = [];
    bridge = new AgentBridge({
      upstream: () => ({ baseUrl: "", apiKey: "" }),
      ask: async () => ({ id: "" }),
      wait: async () => ({}),
      cancel: async () => {},
      fallback: async (b) => (asked.push(b), answer(b)),
    });
    await bridge.start();
    // 没有 AMB_CONTROL_TOKEN：插件不去长轮询指令，只装钩子
    Object.assign(process.env, { AMB_BRIDGE_URL: bridge.url, AMB_BRIDGE_TOKEN: bridge.token, AMB_BOT_ID: "b" });
    delete process.env.AMB_CONTROL_TOKEN;
    // @ts-expect-error 插件是原生 JS，没有类型声明
    const mod: any = await import("../dsh-runtime/plugins/amb-control.mjs");
    const dsh = fakeDsh();
    mod.apply(dsh.ctx);
    dsh.emit("agent/created", { agent: dsh.agent });
    return { asked, dsh };
  };

  it("llm-retry 重试完了才问；给了就重跑这一步、这一轮余下都用它；一轮只换一次；下一轮回到原来的", async () => {
    const { asked, dsh } = await setup(() => ({ provider: "magpie", model: "modelflare/good" }));
    await dsh.assemble();
    expect(await dsh.request()).toMatchObject({ provider: "init", model: "init" });
    // llm-retry 还在重试：不问宿主，照它的
    expect(await dsh.fail("SERVER", async () => ({ kind: "retry" }))).toEqual({ kind: "retry" });
    expect(asked).toEqual([]);
    // 重试用完：问宿主，换了就让这一步重跑
    expect(await dsh.fail("SERVER")).toEqual({ kind: "retry" });
    expect(asked).toEqual([{ botId: "b", sessionId: "S", failed: "", code: "SERVER", message: "503: no available channel" }]);
    // 这一步、下一步都用备用模型（推理强度不沿用原来的）
    expect(await dsh.request()).toEqual({ provider: "magpie", model: "modelflare/good" });
    await dsh.assemble();
    expect(await dsh.request()).toEqual({ provider: "magpie", model: "modelflare/good" });
    // 备用的也失败：不再问，照常失败
    expect(await dsh.fail("SERVER")).toBeUndefined();
    expect(asked.length).toBe(1);
    // 这一轮结束：下一轮回到原来的
    dsh.emit("agent/status", { agent: dsh.agent, status: "idle" });
    await dsh.assemble();
    expect(await dsh.request()).toMatchObject({ provider: "init", model: "init" });
  });

  it("超时（几分钟没有返回）不先在原模型上重试；宿主不给就交回 llm-retry", async () => {
    const a = await setup(() => ({ provider: "magpie", model: "modelflare/good" }));
    let retried = 0;
    expect(await a.dsh.fail("TIMEOUT", async () => (retried++, { kind: "retry" }))).toEqual({ kind: "retry" });
    expect(retried).toBe(0);
    expect(a.asked.length).toBe(1);
    await bridge?.stop();

    const b = await setup(() => ({}));
    expect(await b.dsh.fail("TIMEOUT", async () => (retried++, { kind: "retry" }))).toEqual({ kind: "retry" });
    expect(retried).toBe(1);
    // 不是超时、宿主也不给：照常失败
    expect(await b.dsh.fail("SERVER")).toBeUndefined();
    await b.dsh.assemble();
    expect(await b.dsh.request()).toMatchObject({ model: "init" });
  });
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-model-fallback-"));
const ev = (channel: InboundEvent["channel"]): InboundEvent => ({
  id: Math.random().toString(36),
  channel,
  botId: "b1",
  conversation: { kind: "dm", id: "console" },
  sender: { id: "owner" },
  parts: [{ type: "text", text: "写一份周报" }],
  replyHandle: {},
  receivedAt: Date.now(),
});

describe("对话里说一句换了", () => {
  const run = async (channel: InboundEvent["channel"]) => {
    const store = new Store(path.join(dir, `${Math.random().toString(36).slice(2)}.db`));
    store.createBot({ id: "b1", name: "测试", defaultModel: "modelflare/bad" });
    const host = { state: "running", workspace: dir, diagnostics: () => ({}) };
    const agent = {
      available: true,
      host: () => host,
      approvals: { bindSink: () => () => {}, handleReply: () => ({ handled: false }), pending: () => [] },
      turnsInProgress: new Map(),
      settings: () => DEFAULT_SETTINGS,
      memoryPrefix: () => "",
      takeSeed: () => "",
      runTurn: async (_bot: string, input: any) => {
        input.observer?.onFallback?.("modelflare/bad", "modelflare/good", "SERVER");
        return { sessionId: "s1", usage: { tokens: 0, window: 0, maxTokens: 0 }, files: [], text: "周报写好了。" };
      },
      stopTurn: () => false,
    } as unknown as AgentManager;
    const rt = new BotRuntime({ store, models: { listModels: async () => ["modelflare/bad", "modelflare/good"], streamChat: async () => "" } as any, defaultModel: () => "", contextMessages: 20, contextChars: 20_000, agent });
    const ops: OutboundOp[] = [];
    await rt.handle(ev(channel), { apply: async (op) => void ops.push(op) });
    return { ops, last: store.listMessages(`b1:${channel}:console`).at(-1)! };
  };
  const NOTE = "「bad」暂时出错，重试后仍然失败，这一轮改用「good」接着做；下一条消息仍先用「bad」。";

  it("网页、飞书等：和回合中间说的话一样显示在回复前面，随回复存下", async () => {
    const { ops, last } = await run("web");
    expect(ops.filter((o) => o.type === "interim").map((o) => (o as any).text)).toEqual([NOTE]);
    expect(ops.find((o) => o.type === "stream.finish")).toEqual({ type: "stream.finish", text: "周报写好了。" });
    expect(last.interim).toEqual([NOTE]);
  });

  it("微信不显示回合中间的话：写在回复后面", async () => {
    const { ops } = await run("weixin");
    expect((ops.find((o) => o.type === "stream.finish") as any).text).toBe(`周报写好了。\n\n${NOTE}`);
  });
});
