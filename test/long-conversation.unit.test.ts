/**
 * 长对话：一段对话聊上几周，机器人还接得上。
 * - 工作日志：回合后的记忆整理把做完的事带日期记下，只记在用户本人的对话和群里；
 * - 主记忆快满时把细节挪进主题、去重，不再悄悄丢新的记忆；
 * - recall 回查这段对话里更早的原话；
 * - 换段的交接便条带上更早那张便条和最后几条原文；
 * - 代理会话接不上、或排队时会话被换掉：新的一段照样拿到首条输入（记忆快照、交接）。
 * 代理进程用桩代替（不起 DSH）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/db.js";
import { AgentManager } from "../src/agent/manager.js";
import type { TurnInput } from "../src/agent/host.js";
import { CONSOLIDATE_SYSTEM, HANDOFF_SYSTEM, REVIEW_SYSTEM, STEWARD_SYSTEM } from "../src/agent/steward.js";
import { MEMORY_MAX } from "../src/agent/memory.js";
import { turnText } from "../src/core/runtime.js";

const CONV = "b:web:console";
const SWITCH = '{"action":"switch","reason":"done"}';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-long-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

type Complete = (system: string, user: string) => string | Promise<string>;

function setup(complete: Complete = () => "", o: { owns?: (conv: string) => boolean } = {}) {
  const store = new Store(":memory:");
  store.createBot({ id: "b", name: "小蓝" });
  store.ensureConversation("b", "web", "console");
  const asked: Array<{ system: string; user: string }> = [];
  const mgr = new AgentManager({
    store,
    dataDir: dir,
    runtimeDir: "/rt",
    upstream: () => ({ baseUrl: "", apiKey: "" }),
    enabled: true,
    reviewDelayMs: 1e9,
    ...(o.owns ? { ownsConversation: o.owns } : {}),
    complete: async (_bot, _model, system, user) => {
      asked.push({ system, user });
      return complete(system, user);
    },
  });
  mgr.host("b");
  const memory = (conv: string, session: string, op: string, args: Record<string, unknown>) => {
    if (!store.getAgentSession(conv)) store.setAgentSession(conv, "b", session);
    return (mgr as any).memoryOp({ botId: "b", sessionId: session, op, args }) as Promise<{ text?: string; error?: string }>;
  };
  return { store, mgr, asked, memory, bot: { kind: "bot" as const, id: "b" } };
}

describe("work log: what was done is written down with its date after the turn", () => {
  const REVIEW = '{"add":[{"text":"用户出差一般坐高铁","topic":"log-2026-12"}],"remove":["G7"],"log":["订了周五 9:00 去上海的高铁 G7 次","  ","把行程发到了用户邮箱"]}';

  it("in the owner's own chat: kept in this bot's log, shown at the start of the next conversation", async () => {
    const s = setup((system) => (system === REVIEW_SYSTEM ? REVIEW : ""));
    s.store.addMessage(CONV, "user", "帮我订周五去上海的票");
    s.store.addMessage(CONV, "assistant", "订好了：G7 次，9:00 出发，行程发你邮箱了");
    expect(await s.mgr.review("b", CONV, "m")).toEqual({ added: 1, removed: 0, logged: 2 });
    const log = s.mgr.memory.recentLog(s.bot);
    expect(log).toHaveLength(2);
    expect(log[0]).toMatch(/^\d{4}-\d{2}-\d{2}: 订了周五 9:00 去上海的高铁 G7 次$/);
    // 整理员把一条记忆塞进日志主题：放回主记忆；它要删的「G7」只在日志里，日志它删不了
    expect(s.mgr.memory.entries(s.bot).map((e) => e.text)).toEqual(["用户出差一般坐高铁"]);
    // 下一段对话的开头：快照里有最近的日志
    const prefix = s.mgr.memoryPrefix("b", CONV);
    expect(prefix).toContain("### 工作日志");
    expect(prefix).toContain("把行程发到了用户邮箱");
    // 提示词里要了 log，给整理员看的当前记忆里也有已记的日志（不重复记）
    expect(REVIEW_SYSTEM).toContain('"log"');
    s.store.addMessage(CONV, "user", "好的谢谢");
    s.store.addMessage(CONV, "assistant", "不客气");
    await s.mgr.review("b", CONV, "m");
    expect(s.asked.at(-1)!.user).toContain("订了周五 9:00 去上海的高铁 G7 次");
    expect(s.mgr.memory.recentLog(s.bot)).toHaveLength(2);
  });

  it("someone else's chat with the bot on a channel: nothing goes into the owner's log, and it is not shown or readable there", async () => {
    const s = setup((system) => (system === REVIEW_SYSTEM ? REVIEW : ""), { owns: (c) => c === CONV });
    const other = s.store.ensureConversation("b", "weixin", "wx-guest").id;
    s.mgr.memory.log(s.bot, "给主人续了域名 example.com", { source: "log" });
    s.store.addMessage(other, "user", "帮我订周五去上海的票");
    s.store.addMessage(other, "assistant", "订好了");
    expect((await s.mgr.review("b", other, "m")).logged).toBe(0);
    expect(s.mgr.memory.recentLog(s.bot)).toHaveLength(1);
    expect(s.mgr.memoryPrefix("b", other)).not.toContain("example.com");
    expect(s.asked.at(-1)!.user).not.toContain("example.com");
    const topic = s.mgr.memory.logTopics(s.bot)[0];
    expect((await s.memory(other, "G1", "recall", {})).text).not.toContain("example.com");
    expect((await s.memory(other, "G1", "recall", { query: "域名" })).text).toContain("没有找到");
    expect((await s.memory(other, "G1", "recall", { topic })).text).toMatch(/only in the user's own chats/);
    expect((await s.memory(other, "G1", "remember", { text: "x", topic })).error).toMatch(/only in the user's own chats/);
    expect((await s.memory(other, "G1", "forget", { match: "域名" })).error).toBeTruthy();
    expect(s.mgr.memory.recentLog(s.bot)).toHaveLength(1);
    // 主人自己的对话里都读得到
    expect((await s.memory(CONV, "S1", "recall", { query: "域名" })).text).toContain("example.com");
    expect((await s.memory(CONV, "S1", "recall", { topic })).text).toContain("example.com");
    expect((await s.memory(CONV, "S1", "recall", {})).text).toContain("### 工作日志");
  });

  it("a group keeps its own log", async () => {
    const s = setup((system) => (system === REVIEW_SYSTEM ? '{"add":[],"remove":[],"log":["定了周三上线 0.2 版"]}' : ""));
    const group = s.store.ensureConversation("b", "feishu", "g-1", "项目群", "group").id;
    s.store.addMessage(group, "user", "那就周三上线");
    s.store.addMessage(group, "assistant", "好，周三上线 0.2 版");
    expect((await s.mgr.review("b", group, "m")).logged).toBe(1);
    expect(s.mgr.memory.recentLog({ kind: "group", id: group })[0]).toContain("定了周三上线 0.2 版");
    expect(s.mgr.memory.recentLog(s.bot)).toEqual([]);
    expect(s.mgr.memoryPrefix("b", group)).toContain("定了周三上线 0.2 版");
  });
});

describe("memory consolidation: a nearly full main memory is tidied instead of silently dropping what comes next", () => {
  it("moves detail into topics and drops duplicates once it passes 80%, at most every 6 hours", async () => {
    let n = 0;
    const s = setup((system, user) => {
      if (system === REVIEW_SYSTEM) return '{"add":[],"remove":[]}';
      if (system !== CONSOLIDATE_SYSTEM) return "";
      if (!n++) expect(user).toContain("1. 第 0 条：");
      return '{"move":[{"n":1,"topic":"项目甲"},{"n":2,"topic":"项目甲"},{"n":3,"topic":"项目甲"}],"drop":[{"n":5,"same_as":4}]}';
    });
    const fill = "字".repeat(190);
    for (let i = 0; s.mgr.memory.main(s.bot).length < MEMORY_MAX * 0.8; i++) s.mgr.memory.remember(s.bot, `第 ${i} 条：${fill}`, { source: "t" });
    const before = s.mgr.memory.entries(s.bot).length;
    s.store.addMessage(CONV, "user", "在吗");
    s.store.addMessage(CONV, "assistant", "在");
    await s.mgr.review("b", CONV, "m");
    expect(n).toBe(1);
    expect(s.mgr.memory.entries(s.bot)).toHaveLength(before - 4);
    expect(s.mgr.memory.entries(s.bot, "项目甲").map((e) => e.text.slice(0, 5))).toEqual(["第 0 条", "第 1 条", "第 2 条"]);
    expect(s.mgr.memory.main(s.bot).length).toBeLessThan(MEMORY_MAX * 0.8);
    // 又写满了：6 小时内不再整理，过后才再整理
    for (let i = 100; s.mgr.memory.main(s.bot).length < MEMORY_MAX * 0.8; i++) s.mgr.memory.remember(s.bot, `第 ${i} 条：${fill}`, { source: "t" });
    expect(await s.mgr.consolidate("b", s.bot, "m")).toEqual({ moved: 0, dropped: 0 });
    expect(n).toBe(1);
    expect((await s.mgr.consolidate("b", s.bot, "m", { now: Date.now() + 7 * 3600_000 })).moved).toBeGreaterThan(0);
    expect(n).toBe(2);
  });

  /** 把主记忆写到一条也加不进去为止 */
  function fillUp(s: ReturnType<typeof setup>) {
    for (const fill of ["字".repeat(190), ""]) {
      try {
        for (let i = 0; i < 200; i++) s.mgr.memory.remember(s.bot, `第 ${i} 条${fill.length}：${fill}`, { source: "t" });
      } catch {
        /* 满了：先用长的填，再用短的把剩下的缝填上 */
      }
    }
  }

  it("a full main memory never costs a new memory: it is tidied at once, whatever the 6 hours say, and the memory is kept", async () => {
    let tidy = '{"move":[{"n":1,"topic":"项目甲"},{"n":2,"topic":"项目甲"}],"drop":[]}';
    let n = 0;
    const s = setup((system) => (system === REVIEW_SYSTEM ? '{"add":[{"text":"用户下周三去上海出差"}],"remove":[]}' : system === CONSOLIDATE_SYSTEM ? (n++, tidy) : ""));
    fillUp(s);
    // 刚主动整理过（6 小时之内）也照样马上整理
    s.store.setKV(`consolidated:${s.mgr.memory.key(s.bot)}`, String(Date.now()));
    s.store.addMessage(CONV, "user", "我下周三去上海出差");
    s.store.addMessage(CONV, "assistant", "好的，记下了");
    expect((await s.mgr.review("b", CONV, "m")).added).toBe(1);
    expect(n).toBe(1);
    expect(s.mgr.memory.entries(s.bot).map((e) => e.text)).toContain("用户下周三去上海出差");
    expect(s.mgr.memory.entries(s.bot, "项目甲")).toHaveLength(2);

    // 整理员一条也没挪：新的记忆存进主题「其他」，快照里列着，recall 读得到
    fillUp(s);
    tidy = '{"move":[],"drop":[]}';
    (s.mgr as any).o.complete = async (_b: string, _m: string, system: string) => (system === REVIEW_SYSTEM ? '{"add":[{"text":"用户的航班是 MU5101"}],"remove":[]}' : tidy);
    s.store.addMessage(CONV, "user", "航班是 MU5101");
    s.store.addMessage(CONV, "assistant", "好的");
    expect((await s.mgr.review("b", CONV, "m")).added).toBe(1);
    expect(s.mgr.memory.entries(s.bot, "其他").map((e) => e.text)).toEqual(["用户的航班是 MU5101"]);
    expect(s.mgr.memoryPrefix("b", CONV)).toContain("其他（1 条）");
    expect((await s.memory(CONV, "S1", "recall", { query: "MU5101" })).text).toContain("用户的航班是 MU5101");
  });

  it("the bot's own remember: tidies and tries again; if it still does not fit, the bot is told so and decides", async () => {
    let tidy = '{"move":[{"n":1,"topic":"项目甲"}],"drop":[]}';
    const s = setup((system) => (system === CONSOLIDATE_SYSTEM ? tidy : ""));
    fillUp(s);
    expect((await s.memory(CONV, "S1", "remember", { text: "用户喜欢靠窗的座位", scope: "own" })).text).toContain("已记住");
    expect(s.mgr.memory.entries(s.bot).map((e) => e.text)).toContain("用户喜欢靠窗的座位");
    fillUp(s);
    tidy = '{"move":[],"drop":[]}';
    const r = await s.memory(CONV, "S1", "remember", { text: "用户喜欢靠过道的座位", scope: "own" });
    expect(r.error).toMatch(/已满/);
    expect(s.mgr.memory.topics(s.bot)).not.toContain("其他");
  });

  it("leaves a memory with room alone", async () => {
    const s = setup(() => {
      throw new Error("should not be asked");
    });
    s.mgr.memory.remember(s.bot, "用户喜欢简短回答", { source: "t" });
    expect(await s.mgr.consolidate("b", s.bot, "m")).toEqual({ moved: 0, dropped: 0 });
  });
});

describe("recall looks back in the conversation itself", () => {
  it("history finds earlier messages of this chat word for word; message reads one in full; other chats stay out", async () => {
    const s = setup();
    const long = `订单号是 SH-88410，${"酒店在外滩，".repeat(120)}入住人写的是王小明`;
    const a = s.store.addMessage(CONV, "user", "帮我订一晚上海的酒店");
    const b = s.store.addMessage(CONV, "assistant", long);
    s.store.addMessage(CONV, "user", "好的");
    const other = s.store.ensureConversation("b", "weixin", "wx-1").id;
    s.store.addMessage(other, "user", "订单号 SH-99999 是别的对话里的");

    const found = (await s.memory(CONV, "S1", "recall", { history: "订单号 sh-88410" })).text!;
    expect(found).toContain(`#${b} `);
    expect(found).toContain("你：订单号是 SH-88410");
    expect(found).not.toContain("SH-99999");
    // 命中的只是一段；带编号读全文，前后几条一起给
    expect(found).not.toContain("入住人写的是王小明");
    const full = (await s.memory(CONV, "S1", "recall", { message: b })).text!;
    expect(full).toContain("入住人写的是王小明");
    expect(full).toContain(`#${a} `);
    expect(full).toContain("用户：\n帮我订一晚上海的酒店");
    expect(full).toContain("（要看的这条）");
    // 找不到、编号不是这个对话的：说清楚，不报错
    expect((await s.memory(CONV, "S1", "recall", { history: "火星" })).text).toContain("没有同时包含这些词的消息");
    const foreign = s.store.addMessage(other, "user", "另一条");
    expect((await s.memory(CONV, "S1", "recall", { message: foreign })).text).toContain("没有编号");
    // 不带 history 时还是读记忆
    expect((await s.memory(CONV, "S1", "recall", {})).text).toContain("关于我是空的");
  });
});

describe("moving to a new segment keeps what the earlier ones knew", () => {
  /** 每一回合上下文都很大：管家每次都判「换段」 */
  function switching() {
    const s = setup((system) => (system === STEWARD_SYSTEM ? SWITCH : system === HANDOFF_SYSTEM ? `便条 ${s.asked.filter((a) => a.system === HANDOFF_SYSTEM).length}` : ""));
    let turns = 0;
    s.mgr.host("b").runTurn = async (input: TurnInput) => {
      turns++;
      let sid = s.store.getAgentSession(input.conversationId);
      if (!sid) s.store.setAgentSession(input.conversationId, "b", (sid = `S${turns}`));
      return { text: "ok", sessionId: sid, files: [], usage: { tokens: 190_000, window: 200_000, maxTokens: 32_000 } };
    };
    const turn = async (text: string) => {
      s.store.addMessage(CONV, "user", text);
      await s.mgr.runTurn("b", { conversationId: CONV, text, model: "m" });
      s.store.addMessage(CONV, "assistant", `回复：${text}`);
      // 判定和写便条在后台：等它做完（下一回合本来也会等这道闸门）
      await (s.mgr as any).gates.get(CONV);
    };
    return { ...s, turn };
  }

  it("the note is written from the previous note plus the recent conversation, and the seed adds the last messages word for word", async () => {
    const s = switching();
    await s.turn("第一件事");
    expect(s.store.getAgentSession(CONV)).toBeFalsy();
    const first = s.asked.filter((a) => a.system === HANDOFF_SYSTEM)[0];
    expect(first.user).toMatch(/^最近的对话（旧→新）：/);
    const seed1 = s.mgr.takeSeed(CONV);
    expect(seed1).toMatch(/^便条 1\n\n最后几条消息的原文（旧→新）：\n/);
    expect(seed1).toContain("user: 第一件事");
    // 第二次换段：上一张便条交给写便条的模型，并进新的
    await s.turn("第二件事");
    const second = s.asked.filter((a) => a.system === HANDOFF_SYSTEM)[1];
    expect(second.user).toMatch(/^更早的交接便条：\n便条 1\n\n最近的对话（旧→新）：/);
    expect(s.store.listSegments(CONV).map((x) => x.handoff)).toEqual(["便条 1", "便条 2"]);
    expect(HANDOFF_SYSTEM).toContain("更早的交接便条");
  });

  it("a note that cannot be written falls back to the last messages, without repeating them", async () => {
    const s = switching();
    (s.mgr as any).o.complete = async (_b: string, _m: string, system: string) => {
      if (system === STEWARD_SYSTEM) return SWITCH;
      throw new Error("503");
    };
    await s.turn("第一件事");
    const seed = s.mgr.takeSeed(CONV);
    expect(seed).toContain("user: 第一件事");
    expect(seed).not.toContain("最后几条消息的原文");
  });
});

describe("a session that cannot be resumed does not leave the bot with nothing", () => {
  it("the next segment gets the note this one started with and the recent conversation", () => {
    const s = setup();
    s.store.setAgentSession(CONV, "b", "S0");
    s.store.archiveSegment(CONV, "S0", "switch", "用户在筹备上海出差。");
    s.store.setAgentSession(CONV, "b", "S1");
    s.store.addMessage(CONV, "user", "酒店订哪家");
    s.store.addMessage(CONV, "assistant", "订了外滩那家，订单号 SH-88410");
    (s.mgr as any).onSessionLost("b", CONV, "S1");
    const seed = s.mgr.takeSeed(CONV);
    expect(seed).toMatch(/^更早的交接便条：\n用户在筹备上海出差。\n\n最近的对话原文（旧→新）：\n/);
    expect(seed).toContain("assistant: 订了外滩那家，订单号 SH-88410");
    expect(s.store.listSegments(CONV).map((x) => x.reason)).toEqual(["switch", "lost"]);
    // 归档里留的是那张便条：下次换段还能接着往下带
    expect(s.store.listSegments(CONV).at(-1)!.handoff).toBe("用户在筹备上海出差。");
    expect(s.mgr.stewardLog.at(-1)).toMatchObject({ action: "switch", detail: "lost" });
  });

  it("a note that was never picked up is kept as it is; an empty conversation leaves nothing", () => {
    const s = setup();
    s.store.addMessage(CONV, "user", "在吗");
    s.store.setKV(`seed:${CONV}`, "上一次换段的便条");
    (s.mgr as any).onSessionLost("b", CONV, "S1");
    expect(s.mgr.takeSeed(CONV)).toBe("上一次换段的便条");
    expect(s.store.listSegments(CONV)).toEqual([]);
    const empty = s.store.ensureConversation("b", "web", "second").id;
    (s.mgr as any).onSessionLost("b", empty, "S2");
    expect(s.mgr.takeSeed(empty)).toBe("");
    expect(s.store.listSegments(empty)).toEqual([]);
  });
});

describe("the first message of a segment is decided when it is handed over, not when it was queued", () => {
  /** 真的 AgentHost，DSH 换成桩：session() 开新会话，resumeSession 按 lost 决定接不接得上，run 记下收到的文字 */
  function hosted() {
    const s = setup();
    const host = s.mgr.host("b") as any;
    const prompts: Array<{ session: string; text: string }> = [];
    const lost = new Set<string>();
    let n = 0;
    const make = (id: string) => ({
      id,
      run: async (prompt: unknown) => {
        prompts.push({ session: id, text: String(prompt) });
        return { sessionId: id, finalResponse: "ok", events: [] };
      },
      setWorkingDirectory: async () => undefined,
    });
    const harness = {
      client: {},
      start: async () => undefined,
      session: (id?: string) => make(id ?? `N${++n}`),
      resumeSession: async (id: string) => {
        if (lost.has(id)) throw new Error("session not found");
        return make(id);
      },
      close: async () => undefined,
    };
    const route = { model: "m", provider: "magpie", api: "openai-completions", limits: { window: 128_000, maxTokens: 16_000 } };
    Object.assign(host, { harness, model: "m", sig: host.settingsSig(), state: "running", initRoute: route, childRoutes: new Map([["magpie|m", route]]) });
    s.mgr.memory.remember(s.bot, "用户叫小王", { source: "t" });
    const say = async (text: string) => {
      s.store.addMessage(CONV, "user", text);
      const input = turnText(s.mgr, s.store, "b", CONV, text, { channel: "web", kind: "dm" });
      await s.mgr.runTurn("b", { conversationId: CONV, text: input.text, freshText: input.freshText, model: "m" });
      s.store.addMessage(CONV, "assistant", `回复：${text}`);
    };
    return { ...s, host, prompts, lost, say };
  }

  it("a new conversation opens with the memory snapshot; later messages are sent as they are", async () => {
    const s = hosted();
    await s.say("你好");
    await s.say("继续");
    expect(s.prompts.map((p) => p.session)).toEqual(["N1", "N1"]);
    expect(s.prompts[0].text).toContain("[长期记忆快照]");
    expect(s.prompts[0].text).toContain("用户叫小王");
    expect(s.prompts[0].text).toMatch(/\[用户消息\]\n你好$/);
    expect(s.prompts[1].text).toBe("继续");
  });

  it("the session cannot be resumed after a restart: the new one starts with the snapshot and a handoff of the conversation so far", async () => {
    const s = hosted();
    await s.say("帮我订周五去上海的票");
    // 进程重启：之前开着的会话要重新接；接不上
    s.host.opened.clear();
    s.lost.add("N1");
    await s.say("订好了吗");
    expect(s.prompts[1].session).toBe("N2");
    expect(s.store.getAgentSession(CONV)).toBe("N2");
    expect(s.prompts[1].text).toContain("[长期记忆快照]");
    expect(s.prompts[1].text).toContain("[交接]");
    expect(s.prompts[1].text).toContain("assistant: 回复：帮我订周五去上海的票");
    expect(s.prompts[1].text).toMatch(/\[用户消息\]\n订好了吗$/);
    expect(s.store.listSegments(CONV).map((x) => x.reason)).toEqual(["lost"]);
    // 之后照常
    await s.say("好");
    expect(s.prompts[2]).toEqual({ session: "N2", text: "好" });
  });

  it("the steward moved the conversation to a new segment while this message was waiting: it still opens with the handoff note", async () => {
    const s = hosted();
    await s.say("第一件事");
    // 这条消息排队时对话还挂在 N1 上（按「接着聊」来写）；轮到它之前，管家换了段
    s.store.addMessage(CONV, "user", "第二件事");
    const input = turnText(s.mgr, s.store, "b", CONV, "第二件事", { channel: "web", kind: "dm" });
    expect(input.text).toBe("第二件事");
    await (s.mgr as any).switchSegment("b", CONV, "N1", "m", "switch");
    await s.mgr.runTurn("b", { conversationId: CONV, text: input.text, freshText: input.freshText, model: "m" });
    expect(s.prompts[1].session).toBe("N2");
    expect(s.prompts[1].text).toContain("[长期记忆快照]");
    expect(s.prompts[1].text).toContain("[交接]");
    expect(s.prompts[1].text).toMatch(/\[用户消息\]\n第二件事$/);
    // 便条只用一次
    expect(s.mgr.takeSeed(CONV)).toBe("");
  });

  it("a session that was opened but never spoken to is not reported as lost", async () => {
    const s = hosted();
    const h = s.host.harness;
    const first = await s.host.sessionFor(h, CONV);
    expect(first.id).toBe("N1");
    s.host.opened.clear();
    s.lost.add("N1");
    await s.say("你好");
    expect(s.prompts[0].session).toBe("N2");
    expect(s.prompts[0].text).toContain("[长期记忆快照]");
    expect(s.prompts[0].text).not.toContain("[交接]");
    expect(s.store.listSegments(CONV)).toEqual([]);
  });
});

// 插件要用 DSH 的包：没装 dsh-runtime 的依赖时（CI 的单元测试任务）跳过
const dshPackages = fs.existsSync(path.join(import.meta.dirname, "../dsh-runtime/node_modules/@deepseek-ai/dsh-compaction-basic/package.json"));

describe.skipIf(!dshPackages)("amb-compaction plugin: DSH's compaction engine with a per-model line and a personal-assistant summary", () => {
  /** 不起 DSH：拿引擎原型上的方法，在一个只有 config 和 llm 的对象上跑 */
  async function engine(models: Record<string, { window?: number; max?: number }>) {
    // @ts-expect-error 插件是原生 JS，没有类型声明
    const mod: any = await import("../dsh-runtime/plugins/amb-compaction.mjs");
    const proto = mod.default.prototype;
    const warned: string[] = [];
    const self: any = {
      config: Object.freeze({ headroomTokens: 65_536, maxTokens: 65_536, summarizationProvider: "", summarizationModel: "", modelPolicies: Object.freeze([]) }),
      ctx: {
        logger: { warn: (m: string) => warned.push(m) },
        llm: {
          resolveModelInfo: async (_p: string, model: string) => {
            const m = models[model];
            if (!m) throw new Error("unknown model");
            return { ...(m.window ? { context: { contextWindow: m.window } } : {}), defaultMaxTokens: m.max };
          },
        },
      },
      tuneRoute: proto.tuneRoute,
      tuned: proto.tuned,
    };
    const agent = (model: string, maxTokens?: number) => ({ session: { requestHeader: () => ({ config: { provider: "magpie", model, ...(maxTokens ? { maxTokens } : {}) } }) }, options: {} });
    return { mod, self, warned, agent };
  }

  it("sets each route's headroom from its own window and output limit, and keeps it current", async () => {
    const { self, agent, warned } = await engine({ small: { window: 128_000, max: 32_000 }, big: { window: 1_050_000, max: 32_000 }, unknown: {} });
    await self.tuned(agent("small"));
    expect(self.config.modelPolicies).toEqual([{ provider: "magpie", model: "small", headroomTokens: 24_000, maxTokens: 24_000 }]);
    await self.tuned(agent("big"));
    expect(self.config.modelPolicies[1]).toEqual({ provider: "magpie", model: "big", headroomTokens: 65_536, maxTokens: 32_000 });
    // 同一条路线再来：不动；这次请求的最大输出变了：跟着改，表里还是一条
    const same = self.config;
    await self.tuned(agent("small"));
    expect(self.config).toBe(same);
    await self.tuned(agent("small", 8_000));
    expect(self.config.modelPolicies.filter((p: any) => p.model === "small")).toEqual([{ provider: "magpie", model: "small", headroomTokens: 30_000, maxTokens: 8_000 }]);
    // 不知道窗口：不动（基础引擎自己会报）；查不到这个模型：记一句，不挡压缩
    await self.tuned(agent("unknown"));
    expect(self.config.modelPolicies).toHaveLength(2);
    await self.tuned(agent("gone"));
    expect(warned).toHaveLength(1);
    expect(Object.isFrozen(self.config) && Object.isFrozen(self.config.modelPolicies)).toBe(true);
  });

  it("the summary instruction is for a personal assistant, in the user's language, and keeps the base engine's safety rules", async () => {
    const { mod } = await engine({});
    const text: string = mod.SUMMARY_INSTRUCTION;
    expect(text).toContain("personal AI assistant");
    expect(text).not.toMatch(/coding assistant|English engineering prose|Files and Code/);
    for (const section of ["## The User and What They Want", "## Preferences, Rules and Corrections", "## Done So Far", "## Facts and Material", "## Open and Promised", "## Current Work", "## Next Step"]) expect(text).toContain(section);
    expect(text).toContain("in the language the user writes in");
    expect(text).toContain("Do NOT mention this summarization request");
    expect(text).toContain("do not call any tool");
    expect(text).toContain("<compacted-summary>");
    expect(text).toContain("memory snapshot");
  });
});
