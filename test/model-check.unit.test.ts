/**
 * 存下的模型已不在当前服务的列表里（下线、改名、换了 Key）：发消息前换掉，回复前面说一句（src/core/model-check.ts）。
 * 2026-11 Modelflare 上 AnyModelBot 的错误里四成是 404 模型不存在（gpt-5.5、gemini-3.5-flash-lite 等）。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModelCheck, isListed, lineOf, successorOf } from "../src/core/model-check.js";
import { BotRuntime } from "../src/core/runtime.js";
import { Store } from "../src/store/db.js";
import { DEFAULT_SETTINGS } from "../src/agent/settings.js";
import type { AgentManager } from "../src/agent/manager.js";
import type { InboundEvent, OutboundOp } from "../src/core/types.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-model-check-"));
const newStore = () => {
  const store = new Store(path.join(dir, `${Math.random().toString(36).slice(2)}.db`));
  store.createBot({ id: "b1", name: "测试" });
  return store;
};

// Modelflare 2026-11 列出的对话模型（节选），内置网关带 modelflare/ 前缀
const LIST = [
  "modelflare/claude-opus-5-5", "modelflare/claude-sonnet-5-5", "modelflare/claude-haiku-5-5",
  "modelflare/gpt-5.4", "modelflare/gpt-5.6-sol", "modelflare/gpt-6.1-sol", "modelflare/gpt-6.2-sol", "modelflare/gpt-6.1-terra", "modelflare/gpt-6-luna",
  "modelflare/gemini-3.8-flash", "modelflare/gemini-3.8-flash-lite", "modelflare/gemini-3.8-flash-high", "modelflare/gemini-3.5-pro",
  "modelflare/deepseek-v4.1-flash", "modelflare/deepseek-v4-pro", "modelflare/grok-4.7", "modelflare/qwen3.8-max",
  "official-openai/gpt-6.2-sol",
];

describe("找替代", () => {
  it("modelflare/ 前缀有没有都算同一个", () => {
    expect(isListed("claude-opus-5-5", LIST)).toBe(true);
    expect(isListed("modelflare/grok-4.7", ["grok-4.7"])).toBe(true);
    expect(isListed("gpt-5.5", LIST)).toBe(false);
  });

  it("系列：去掉版本号、日期和 -preview，档位不同就不是同一系列", () => {
    expect(lineOf("claude-opus-5")).toBe(lineOf("claude-opus-5-5"));
    expect(lineOf("gpt-6.1-sol")).toBe(lineOf("gpt-6.2-sol"));
    expect(lineOf("deepseek-v4-flash")).toBe(lineOf("deepseek-v4.1-flash"));
    expect(lineOf("gemini-2.5-flash-preview-05-20")).toBe(lineOf("gemini-3.8-flash"));
    expect(lineOf("gpt-6.1-sol")).not.toBe(lineOf("gpt-6.1-terra"));
    expect(lineOf("gemini-3.8-flash")).not.toBe(lineOf("gemini-3.8-flash-lite"));
    expect(lineOf("claude-opus-5")).not.toBe(lineOf("claude-sonnet-5-5"));
  });

  it("同一系列里版本最新的，照列表里的写法；没有同系列的就是空串", () => {
    expect(successorOf("claude-opus-5", LIST)).toBe("modelflare/claude-opus-5-5");
    expect(successorOf("gemini-3.5-flash-lite", LIST)).toBe("modelflare/gemini-3.8-flash-lite");
    expect(successorOf("gpt-5.5", LIST)).toBe("modelflare/gpt-5.4");
    expect(successorOf("gpt-6-sol", LIST)).toBe("modelflare/gpt-6.2-sol");
    expect(successorOf("deepseek-v4-flash", LIST)).toBe("modelflare/deepseek-v4.1-flash");
    expect(successorOf("gemini-3.1-pro-preview", LIST)).toBe("modelflare/gemini-3.5-pro");
    expect(successorOf("kimi-k3", LIST)).toBe("");
    expect(successorOf("gemini-3.5-flash-lite", ["gemini-3.8-flash"])).toBe("");
  });

  it("同一个模型换了通路（自己的 Key ↔ 账户）就用那个；不同通路不按系列找", () => {
    expect(successorOf("official-openai/gpt-6.1-sol", LIST)).toBe("modelflare/gpt-6.1-sol");
    expect(successorOf("official-openai/gpt-5.5", LIST)).toBe("");
    expect(successorOf("official-openai/gpt-6.1-sol", ["official-openai/gpt-6.2-sol"])).toBe("official-openai/gpt-6.2-sol");
  });
});

function checker(store: Store, o: { list?: () => Promise<string[]>; fresh?: () => Promise<string[]>; global?: string; pick?: string; exempt?: (m: string) => boolean } = {}) {
  let global = o.global ?? "";
  const calls: boolean[] = [];
  const check = new ModelCheck({
    store,
    list: async (force) => {
      calls.push(!!force);
      return force && o.fresh ? o.fresh() : o.list ? o.list() : LIST;
    },
    defaultModel: () => global,
    setDefaultModel: (m) => void (global = m),
    pick: async () => o.pick ?? "",
    exempt: async (m) => !!o.exempt?.(m),
  });
  return { check, calls, global: () => global };
}

describe("ModelCheck.settle", () => {
  it("会话选的模型下线了：换成同系列最新的并存下，说明从哪个换成哪个", async () => {
    const store = newStore();
    const conv = store.ensureConversation("b1", "web", "console");
    store.setConversationModel(conv.id, "claude-opus-5");
    const { check } = checker(store);
    expect(await check.settle("b1", conv.id)).toEqual({ model: "modelflare/claude-opus-5-5", change: { from: "claude-opus-5", to: "modelflare/claude-opus-5-5", scope: "conversation" } });
    expect(store.getConversation(conv.id)!.model).toBe("modelflare/claude-opus-5-5");
    // 下一条不再提
    expect(await check.settle("b1", conv.id)).toEqual({ model: "modelflare/claude-opus-5-5" });
  });

  it("没有同系列的：清空那一级，跟随机器人的默认", async () => {
    const store = newStore();
    store.updateBot("b1", { defaultModel: "deepseek-v4.1-flash" });
    const conv = store.ensureConversation("b1", "web", "console");
    store.setConversationModel(conv.id, "kimi-k2");
    const { check } = checker(store);
    expect(await check.settle("b1", conv.id)).toEqual({ model: "deepseek-v4.1-flash", change: { from: "kimi-k2", to: "deepseek-v4.1-flash", scope: "conversation" } });
    expect(store.getConversation(conv.id)!.model).toBe("");
  });

  it("机器人默认下线了：改机器人的默认；全局默认下线又没有同系列的：用首次使用的规则另选", async () => {
    const store = newStore();
    store.updateBot("b1", { defaultModel: "gpt-6-sol" });
    const conv = store.ensureConversation("b1", "web", "console");
    const a = checker(store);
    expect(await a.check.settle("b1", conv.id)).toEqual({ model: "modelflare/gpt-6.2-sol", change: { from: "gpt-6-sol", to: "modelflare/gpt-6.2-sol", scope: "bot" } });
    expect(store.getBot("b1")!.defaultModel).toBe("modelflare/gpt-6.2-sol");

    store.updateBot("b1", { defaultModel: "" });
    const b = checker(store, { global: "mystery-1", pick: "modelflare/deepseek-v4.1-flash" });
    expect(await b.check.settle("b1", conv.id)).toEqual({ model: "modelflare/deepseek-v4.1-flash", change: { from: "mystery-1", to: "modelflare/deepseek-v4.1-flash", scope: "default" } });
    expect(b.global()).toBe("modelflare/deepseek-v4.1-flash");
  });

  it("后台小任务模型下线了也换掉（没有同系列就跟随主模型），不另外说明", async () => {
    const store = newStore();
    store.updateBot("b1", { defaultModel: "claude-sonnet-5-5", settings: { ...store.getBot("b1")!.settings, utilityModel: "gemini-3.5-flash-lite" } });
    const conv = store.ensureConversation("b1", "web", "console");
    const { check } = checker(store);
    expect(await check.settle("b1", conv.id)).toEqual({ model: "claude-sonnet-5-5" });
    expect(store.getBot("b1")!.settings.utilityModel).toBe("modelflare/gemini-3.8-flash-lite");
  });

  it("缓存里没有、重新读一次又有了（刚上架）：不换；重新读失败或读到空列表：不换", async () => {
    const store = newStore();
    const conv = store.ensureConversation("b1", "web", "console");
    store.setConversationModel(conv.id, "claude-opus-6");
    const a = checker(store, { fresh: async () => [...LIST, "claude-opus-6"] });
    expect(await a.check.settle("b1", conv.id)).toEqual({ model: "claude-opus-6" });
    expect(a.calls).toEqual([false, true]);
    const b = checker(store, { fresh: async () => { throw new Error("offline"); } });
    expect(await b.check.settle("b1", conv.id)).toEqual({ model: "claude-opus-6" });
    const c = checker(store, { fresh: async () => [] });
    expect(await c.check.settle("b1", conv.id)).toEqual({ model: "claude-opus-6" });
    expect(store.getConversation(conv.id)!.model).toBe("claude-opus-6");
  });

  it("列表读不到或是空的：什么都不改，照旧发；纯图片生成型号不当成下线了", async () => {
    const store = newStore();
    const conv = store.ensureConversation("b1", "web", "console");
    store.setConversationModel(conv.id, "gpt-image-2");
    expect(await checker(store, { list: async () => { throw new Error("offline"); } }).check.settle("b1", conv.id)).toBeUndefined();
    expect(await checker(store, { list: async () => [] }).check.settle("b1", conv.id)).toBeUndefined();
    expect(await checker(store, { exempt: (m) => m === "gpt-image-2" }).check.settle("b1", conv.id)).toEqual({ model: "gpt-image-2" });
    expect(store.getConversation(conv.id)!.model).toBe("gpt-image-2");
  });
});

const ev = (text: string, channel: InboundEvent["channel"] = "web"): InboundEvent => ({
  id: Math.random().toString(36),
  channel,
  botId: "b1",
  conversation: { kind: "dm", id: "console" },
  sender: { id: "owner" },
  parts: [{ type: "text", text }],
  replyHandle: {},
  receivedAt: Date.now(),
});

function runtime(store: Store, o: { agent?: boolean } = {}) {
  const used: string[] = [];
  const ws = fs.mkdtempSync(path.join(dir, "ws-"));
  const host = { state: "running", workspace: ws, diagnostics: () => ({}) };
  const agent = {
    available: true,
    host: () => host,
    approvals: { bindSink: () => () => {}, handleReply: () => ({ handled: false }), pending: () => [] },
    turnsInProgress: new Map(),
    settings: () => DEFAULT_SETTINGS,
    memoryPrefix: () => "",
    takeSeed: () => "",
    runTurn: async (_bot: string, input: any) => {
      used.push(input.model);
      return { sessionId: "s1", usage: { tokens: 0, window: 0, maxTokens: 0 }, files: [], text: "好的。" };
    },
    stopTurn: () => false,
  } as unknown as AgentManager;
  const models = {
    listModels: async () => LIST,
    streamChat: async (req: any) => {
      used.push(req.model);
      return "纯对话";
    },
  };
  const { check } = checker(store);
  const rt = new BotRuntime({ store, models: models as any, defaultModel: () => "", contextMessages: 20, contextChars: 20_000, modelCheck: check, ...(o.agent === false ? {} : { agent }) });
  const ops: OutboundOp[] = [];
  const out = { apply: async (op: OutboundOp) => void ops.push(op) };
  return { rt, ops, out, used };
}

const NOTICE = "模型「claude-opus-5」在当前服务里已经没有了，已改用「claude-opus-5-5」。要换别的模型，在模型选择器里选或发送 /model。";

describe("发消息时换掉", () => {
  it("网页对话：用替代模型跑这一轮，回复前面说一句（随回复存下）", async () => {
    const store = newStore();
    store.updateBot("b1", { defaultModel: "claude-opus-5" });
    const { rt, ops, out, used } = runtime(store);
    await rt.handle(ev("你好"), out);
    expect(used).toEqual(["modelflare/claude-opus-5-5"]);
    expect(ops.filter((x) => x.type === "interim" || x.type === "stream.finish" || x.type === "text").map((x) => `${x.type}:${(x as any).text}`)).toEqual([`interim:${NOTICE}`, "stream.finish:好的。"]);
    const last = store.listMessages("b1:web:console").at(-1)!;
    expect(last.content).toBe("好的。");
    expect(last.interim).toEqual([NOTICE]);
    // 第二条不再说
    ops.length = 0;
    await rt.handle(ev("再来"), out);
    expect(ops.some((x) => x.type === "interim")).toBe(false);
  });

  it("微信不显示回合中间的话：这一句单独发一条", async () => {
    const store = newStore();
    store.updateBot("b1", { defaultModel: "claude-opus-5" });
    const { rt, ops, out } = runtime(store);
    await rt.handle(ev("你好", "weixin"), out);
    expect(ops.filter((x) => x.type === "text").map((x) => (x as any).text)).toEqual([NOTICE]);
  });

  it("没有代理（纯对话）：这一句放在回复前面", async () => {
    const store = newStore();
    store.updateBot("b1", { defaultModel: "claude-opus-5" });
    const { rt, ops, out, used } = runtime(store, { agent: false });
    await rt.handle(ev("你好"), out);
    expect(used).toEqual(["modelflare/claude-opus-5-5"]);
    expect(ops.find((x) => x.type === "stream.finish")).toEqual({ type: "stream.finish", text: `${NOTICE}\n\n纯对话` });
  });
});
