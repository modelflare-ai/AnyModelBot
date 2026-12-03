import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/db.js";
import { MemoryStore, MemoryError, looksSecret, MEMORY_MAX, ENTRY_MAX, TOPICS_MAX, TOPIC_MAX, isLogTopic } from "../src/agent/memory.js";
import { linesFor, shouldJudge, parseDecision, parseReview, recentTranscript, parseConsolidation, consolidateRequest, handoffRequest, seedText } from "../src/agent/steward.js";
import { dshHeadroom, dshLine } from "../src/agent/context-lines.js";
import { compactLine } from "../src/agent/server-compaction.js";
import { DEFAULT_SETTINGS, normalizeSettings, permissionMode } from "../src/agent/settings.js";
import {
  adaptSkill,
  bundledRoots,
  clientPath,
  CU_UNAVAILABLE,
  detectComputerUse,
  macAtLeast144,
  mcpPatchLines,
  type CuProbe,
} from "../src/tools/computer-use/index.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-p3-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("MemoryStore", () => {
  const bot = { kind: "bot" as const, id: "b1" };
  it("remember / dedupe / topic index / forget / journal", () => {
    const m = new MemoryStore(dir);
    expect(m.remember(bot, "用户喜欢简短回答", { source: "test" })).toContain("已记住");
    expect(m.remember(bot, "用户喜欢简短回答 ", { source: "test" })).toBe("这条已经记过了");
    m.remember(bot, "项目用 TypeScript", { source: "test", topic: "project" });
    expect(m.topics(bot)).toEqual(["project"]);
    expect(m.main(bot)).toContain("[[project]]");
    expect(m.search([bot], "typescript")).toHaveLength(1);
    expect(m.snapshot([bot])).toContain("用户喜欢简短回答");
    expect(m.forget(bot, "简短", { by: "test" })).toContain("已删除 1 条");
    expect(m.entries(bot)).toHaveLength(0);
    m.forget(bot, "TypeScript", { by: "test" });
    expect(m.topics(bot)).toEqual([]);
    const j = m.journalTail(10);
    expect(j.map((x) => x.op)).toEqual(["add", "add", "remove", "remove"]);
  });
  it("rejects secrets, oversize entries and a full MEMORY.md", () => {
    const m = new MemoryStore(dir);
    expect(looksSecret("我的密码是 hunter2")).toBe(true);
    expect(looksSecret("sk-abcdefghijklmnopqrstuvwxyz0123456789")).toBe(true);
    expect(looksSecret("用户喜欢猫")).toBe(false);
    expect(() => m.remember(bot, "api key: sk-abcdefghijklmnopqrstuvwxyz0123", { source: "t" })).toThrow(MemoryError);
    expect(() => m.remember(bot, "长".repeat(ENTRY_MAX + 1), { source: "t" })).toThrow(/最多/);
    let n = 0;
    expect(() => {
      for (; n < 100; n++) m.remember(bot, `第 ${n} 条：` + "字".repeat(200), { source: "t" });
    }).toThrow(/已满/);
    expect(m.main(bot).length).toBeLessThanOrEqual(MEMORY_MAX);
  });
  it("snapshot lists topics with their counts; fullText reads the sentences inside topics (fix 4 R10)", () => {
    const m = new MemoryStore(dir);
    m.remember(bot, "用户喜欢简短回答", { source: "t" });
    m.remember(bot, "周一先整理周报，再发给团队", { source: "t", topic: "工作流程" });
    m.remember(bot, "周报用表格", { source: "t", topic: "工作流程" });
    const snap = m.snapshot([bot]);
    expect(snap).toContain("工作流程（2 条）");
    expect(snap).not.toContain("周一先整理周报");
    const full = m.fullText([bot]);
    expect(full).toContain("用户喜欢简短回答");
    expect(full).toContain("### 主题：工作流程");
    expect(full).toContain("- 周一先整理周报，再发给团队");
    expect(full).toContain("- 周报用表格");
    // 放不下的主题只列名字和条数
    const tight = m.fullText([bot], 20);
    expect(tight).not.toContain("周报用表格");
    expect(tight).toContain("工作流程（2 条）");
  });
  it("ambiguous forget lists candidates", () => {
    const m = new MemoryStore(dir);
    m.remember(bot, "喜欢猫", { source: "t" });
    m.remember(bot, "喜欢狗", { source: "t" });
    expect(() => m.forget(bot, "喜欢", { by: "t" })).toThrow(/2 条匹配/);
    expect(m.forget(bot, "喜欢", { by: "t", all: true })).toContain("2 条");
  });

  it("work log: dated lines kept by month in log- topics, shown in the snapshot, found by recall", () => {
    const m = new MemoryStore(dir);
    m.remember(bot, "用户喜欢简短回答", { source: "t" });
    expect(m.log(bot, "订了周五 9:00 去上海的高铁 G7 次，二等座", { source: "log", at: new Date(2026, 10, 28) })).toBe("log-2026-11");
    expect(m.log(bot, "把 Q3 报表整理成 report-q3.xlsx，发给了财务", { source: "log", at: new Date(2026, 11, 2) })).toBe("log-2026-12");
    // 同一天记过的一样的话、空的、像密钥的：不记，也不抛错
    expect(m.log(bot, "把 Q3 报表整理成 report-q3.xlsx，发给了财务", { source: "log", at: new Date(2026, 11, 2) })).toBeUndefined();
    expect(m.log(bot, "   ", { source: "log" })).toBeUndefined();
    expect(m.log(bot, "把密码改成了 hunter2", { source: "log" })).toBeUndefined();
    // 模型自己带了日期：去掉，用应用的
    expect(m.log(bot, "2026-12-01：续了域名 example.com 一年", { source: "log", at: new Date(2026, 11, 3) })).toBe("log-2026-12");
    expect(m.logTopics(bot)).toEqual(["log-2026-11", "log-2026-12"]);
    expect(m.plainTopics(bot)).toEqual([]);
    expect(isLogTopic("log-2026-12")).toBe(true);
    expect(isLogTopic("log-2026-12-2")).toBe(true);
    expect(isLogTopic("logbook")).toBe(false);
    expect(m.recentLog(bot)).toEqual(["2026-11-28: 订了周五 9:00 去上海的高铁 G7 次，二等座", "2026-12-02: 把 Q3 报表整理成 report-q3.xlsx，发给了财务", "2026-12-03: 续了域名 example.com 一年"]);
    expect(m.recentLog(bot, 1)).toEqual(["2026-12-03: 续了域名 example.com 一年"]);
    // 快照：最近几条带日期（别的记忆不带日期），并说明更早的在哪些主题里；不当成普通主题再列一遍
    const snap = m.snapshot([bot]);
    expect(snap).toContain("### 工作日志");
    expect(snap).toContain("- 2026-11-28: 订了周五 9:00 去上海的高铁 G7 次，二等座");
    expect(snap).toContain("log-2026-11、log-2026-12");
    expect(snap).not.toContain("另有主题");
    // 这次读不带日志（不是用户本人的对话）
    const hidden = { ...bot, log: false as const };
    expect(m.snapshot([hidden])).not.toContain("高铁");
    expect(m.snapshot([hidden])).toContain("用户喜欢简短回答");
    expect(m.search([hidden], "高铁")).toEqual([]);
    expect(m.fullText([hidden])).not.toContain("高铁");
    // recall：带词找得到（新的在前），带主题读整月，全文里有最近的
    expect(m.search([bot], "report-q3")[0]).toContain("2026-12-02");
    expect(m.topicText(bot, "log-2026-11")).toContain("G7");
    expect(m.fullText([bot])).toContain("- 2026-12-03: 续了域名 example.com 一年");
    // 主记忆的索引里日志只占一行
    expect(m.main(bot)).toContain("[[log-2026-11]] … [[log-2026-12]] — 工作日志，2 个主题");
    // 回合后的记忆整理不能顺手删日志；用户和机器人自己可以
    expect(() => m.forget(bot, "高铁", { by: "review", logs: false })).toThrow(MemoryError);
    expect(m.forget(bot, "高铁", { by: "agent" })).toContain("已删除 1 条");
    expect(m.logTopics(bot)).toEqual(["log-2026-12"]);
  });

  it("work log: does not count toward the topic limit, and a full month rolls over to the next file", () => {
    const m = new MemoryStore(dir);
    for (let i = 0; i < TOPICS_MAX; i++) m.remember(bot, `第 ${i} 件事`, { source: "t", topic: `t${i}` });
    expect(() => m.remember(bot, "再来一个主题", { source: "t", topic: "extra" })).toThrow(MemoryError);
    const at = new Date(2026, 11, 3);
    expect(m.log(bot, "主题满了也照记", { source: "log", at })).toBe("log-2026-12");
    let last = "";
    for (let i = 0; i < 80; i++) last = m.log(bot, `第 ${i} 件：` + "做".repeat(230), { source: "log", at }) ?? last;
    expect(last).toBe("log-2026-12-2");
    expect(m.topicText(bot, "log-2026-12").length).toBeLessThanOrEqual(TOPIC_MAX);
    expect(m.recentLog(bot, 1)[0]).toContain("第 79 件");
    // 主记忆的索引没有被日志撑大：40 个主题各一行，日志一行
    expect(m.main(bot).match(/\[\[log-/g)).toHaveLength(2);
  });

  it("consolidation: moves entries into topics word for word and drops duplicates, nothing else", () => {
    const m = new MemoryStore(dir);
    m.remember(bot, "用户喜欢简短回答", { source: "chat:web" });
    m.remember(bot, "官网部署在 Vercel，域名 example.com", { source: "t" });
    m.remember(bot, "回答要简短", { source: "t" });
    m.remember(bot, "周报每周一发给团队", { source: "t" });
    const entries = m.entries(bot).map((e) => e.text);
    expect(consolidateRequest(entries, ["官网"])).toContain("2. 官网部署在 Vercel，域名 example.com");
    const ops = parseConsolidation('好的 {"move":[{"n":2,"topic":"官网"},{"n":4,"topic":"log-2026-12"},{"n":9,"topic":"x"}],"drop":[{"n":3,"same_as":1},{"n":1,"same_as":3},{"n":4,"same_as":4}]}', entries);
    // 3 是 1 的重复：删 3；反过来再删 1 就两条都没了，忽略；自己和自己重复、编号不存在的忽略
    expect(ops.drop).toEqual(["回答要简短"]);
    expect(ops.move).toEqual([{ text: "官网部署在 Vercel，域名 example.com", topic: "官网" }, { text: "周报每周一发给团队", topic: "log-2026-12" }]);
    expect(m.consolidate(bot, ops)).toEqual({ moved: 1, dropped: 1 });
    // 挪进日志主题的不挪（日志只由应用记），那条留在主记忆
    expect(m.entries(bot).map((e) => e.text)).toEqual(["用户喜欢简短回答", "周报每周一发给团队"]);
    expect(m.entries(bot, "官网").map((e) => e.text)).toEqual(["官网部署在 Vercel，域名 example.com"]);
    // 来源标注原样带过去
    expect(m.entries(bot)[0].meta).toContain("chat:web");
    expect(m.journalTail(10).filter((j) => j.by === "consolidate").map((j) => `${j.op} ${j.file}`)).toEqual(["add 官网", "remove MEMORY", "remove MEMORY"]);
    expect(parseConsolidation("没有 JSON", entries)).toEqual({ move: [], drop: [] });
  });
});

describe("steward", () => {
  it("handoff: the note the segment started with is rolled into the next one, and the last messages go along word for word", () => {
    const lines = [
      { role: "user" as const, text: "帮我订周五去上海的票" },
      { role: "assistant" as const, text: "订好了：G7 次，9:00 出发" },
      { role: "user" as const, text: "再订一晚酒店" },
      { role: "assistant" as const, text: "订了外滩的那家，订单号 8841" },
      { role: "user" as const, text: "好" },
    ];
    expect(handoffRequest("", lines)).toMatch(/^最近的对话（旧→新）：\nuser: 帮我订周五去上海的票/);
    const rolled = handoffRequest("用户在筹备下周的上海出差。", lines);
    expect(rolled).toMatch(/^更早的交接便条：\n用户在筹备下周的上海出差。\n\n最近的对话（旧→新）：/);
    const seed = seedText("便条正文", lines);
    expect(seed).toMatch(/^便条正文\n\n最后几条消息的原文（旧→新）：\n/);
    expect(seed).toContain("assistant: 订了外滩的那家，订单号 8841");
    expect(seed).not.toContain("帮我订周五去上海的票");
    expect(seedText("便条正文", [])).toBe("便条正文");
  });
  it("lines and judge cadence", () => {
    // 检查线在 DSH 自动压缩线（min(80k, 100k − 10k − 22.5k) = 67.5k）的九成，不再是可用空间的八成（72k）：
    // 不然每次都是 DSH 先压，管家轮不到
    const l = linesFor(100_000, 10_000);
    expect(l.usable).toBe(90_000);
    expect(l.check).toBe(60_750);
    expect(shouldJudge(50_000, l, undefined)).toBe(false);
    expect(shouldJudge(60_750, l, undefined)).toBe(true);
    expect(shouldJudge(65_000, l, 60_750)).toBe(false);
    expect(shouldJudge(76_000, l, 60_750)).toBe(true);
  });
  it("every model: server compaction < steward check < DSH's own compaction < what fits", () => {
    for (const [window, max] of [[64_000, 16_000], [128_000, 32_000], [200_000, 32_000], [256_000, 32_000], [400_000, 32_000], [1_050_000, 32_000]] as const) {
      const dsh = dshLine(window, max);
      const check = linesFor(window, max).check;
      expect(compactLine(window, max), `${window}`).toBeLessThan(check);
      expect(check, `${window}`).toBeLessThan(dsh);
      expect(dsh, `${window}`).toBeLessThanOrEqual(window - max - dshHeadroom(window, max));
    }
    // 128k、最大输出 32k：以前 DSH 在 30,464 就压（固定留 65,536），现在 72,000；管家 64,800
    expect(dshLine(128_000, 32_000)).toBe(72_000);
    expect(linesFor(128_000, 32_000).check).toBe(64_800);
    expect(dshLine(200_000, 32_000)).toBe(126_000);
    // 40 万以上的窗口余量封顶在 65,536，和 DSH 原来的一样
    expect(dshLine(400_000, 32_000)).toBe(302_464);
    expect(dshLine(1_050_000, 32_000)).toBe(840_000);
    // 窗口装不下「最大输出 + 最小余量」：DSH 不主动压，管家按可用空间的八成来
    expect(dshLine(20_000, 16_000)).toBe(0);
    expect(linesFor(20_000, 16_000).check).toBe(8_000);
  });
  it("the plugin in the DSH process computes the same headroom as the host", async () => {
    // @ts-expect-error 插件是原生 JS，没有类型声明
    const mod: any = await import("../dsh-runtime/plugins/amb-context-lines.mjs");
    for (const [window, max] of [[8_000, 2_000], [20_000, 16_000], [64_000, 16_000], [128_000, 32_000], [200_000, 0], [256_000, 32_000], [400_000, 32_000], [1_050_000, 32_000]]) {
      expect(mod.headroomFor(window, max), `${window}/${max}`).toBe(dshHeadroom(window, max));
    }
    expect(mod.summaryCap(24_000, 32_000)).toBe(24_000);
    expect(mod.summaryCap(65_536, 32_000)).toBe(32_000);
    expect(mod.summaryCap(8_192, 0)).toBe(8_192);
  });
  it("parses decisions and reviews", () => {
    expect(parseDecision('think… {"action":"compact","reason":"x"}')).toBe("compact");
    expect(parseDecision('{"action":"switch"}')).toBe("switch");
    expect(parseDecision("nonsense")).toBeUndefined();
    const r = parseReview('{"add":[{"text":"喜欢简短","topic":"style"},"另一条"],"remove":["旧的"]}');
    expect(r.add).toEqual([{ text: "喜欢简短", topic: "style" }, { text: "另一条", topic: undefined }]);
    expect(r.remove).toEqual(["旧的"]);
    expect(parseReview("bad")).toEqual({ add: [], remove: [], log: [] });
    // 工作日志：最多 3 条，空的、不是字符串的丢掉
    expect(parseReview('{"add":[],"remove":[],"log":["订了周五去上海的高铁 G7 次"," ",3,"b","c","d"]}').log).toEqual(["订了周五去上海的高铁 G7 次", "b", "c"]);
    expect(recentTranscript([{ role: "user", text: "hi" }, { role: "assistant", text: "yo" }])).toBe("user: hi\n\nassistant: yo");
  });
});

describe("settings", () => {
  it("normalizes with defaults and clamps unknown values", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    const s = normalizeSettings({ permission: "root", memory: { review: false }, computerUse: { approval: "never" } });
    expect(s.permission).toBe("workspace");
    expect(s.memory).toEqual({ enabled: true, review: false });
    expect(s.computerUse).toEqual({ enabled: true, backend: "cua", approval: "auto" });
    // 旧的审批设置迁移为自动执行
    expect(normalizeSettings({ computerUse: { approval: "always" } }).computerUse.approval).toBe("auto");
    expect(normalizeSettings({ computerUse: { approval: "readonly-free" } }).computerUse.approval).toBe("auto");
    expect(normalizeSettings({ computerUse: { approval: "ask-input", backend: "codex" } }).computerUse).toEqual({ enabled: true, backend: "codex", approval: "ask-input" });
    // 生图确认：默认只在需要时问；没有这一项的旧设置也是
    expect(DEFAULT_SETTINGS.media.confirm).toBe("auto");
    expect(normalizeSettings({ media: { confirm: "always" } }).media).toEqual({ confirm: "always" });
    expect(normalizeSettings({ media: { confirm: "sometimes" } }).media).toEqual({ confirm: "auto" });
    // 头像角色：只接受内置的 6 个，其他值回到"由 id 决定"
    expect(normalizeSettings({ avatar: "red" }).avatar).toBe("red");
    expect(normalizeSettings({ avatar: "pink" }).avatar).toBe("");
    expect(normalizeSettings({ avatar: 3 }).avatar).toBe("");
    expect(permissionMode("readonly")).toBe("read-only");
    expect(permissionMode("workspace")).toBe("workspace-write");
  });
  it("permission presets: full is kept, anything unknown falls back to the workspace default", () => {
    expect(normalizeSettings({ permission: "full" }).permission).toBe("full");
    expect(normalizeSettings({ permission: "readonly" }).permission).toBe("readonly");
    expect(normalizeSettings({ permission: "workspace" }).permission).toBe("workspace");
    for (const v of [undefined, null, "", "FULL", "danger-full-access", "bypass", 1, true, {}]) expect(normalizeSettings({ permission: v }).permission).toBe("workspace");
    expect(normalizeSettings({}).permission).toBe(DEFAULT_SETTINGS.permission);
    expect(DEFAULT_SETTINGS.permission).toBe("workspace");
    expect(permissionMode("full")).toBe("danger-full-access");
  });
  it("store persists settings and migrates", () => {
    const store = new Store(path.join(dir, "t.db"));
    const b = store.createBot({ name: "x" } as any);
    expect(b.settings).toEqual(DEFAULT_SETTINGS);
    const u = store.updateBot(b.id, { settings: normalizeSettings({ permission: "readonly" }) })!;
    expect(u.settings.permission).toBe("readonly");
    const c = store.ensureConversation(b.id, "web", "p1", "t");
    expect(c.kind).toBe("dm");
    expect(store.ensureConversation(b.id, "web", "p1", "t", "group").kind).toBe("group");
    store.close();
    const again = new Store(path.join(dir, "t.db"));
    expect(again.getBot(b.id)!.settings.permission).toBe("readonly");
    again.close();
  });
});

describe("computer use detection", () => {
  const home = "/Users/u";
  const client = `${home}/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient`;
  const probe = (o: Partial<CuProbe> & { files?: string[] } = {}): CuProbe => {
    const files = new Set(o.files ?? []);
    return {
      platform: "darwin",
      release: "24.1.0",
      env: {},
      homedir: home,
      isExecutable: (p) => files.has(p),
      isFile: (p) => files.has(p),
      ...o,
    };
  };
  const root = "/app/vendor/kimi-computer-use";
  const bridge = `${root}/bin/computer-use-mcp-bridge.mjs`;
  const launcher = "/Applications/ChatGPT.app/Contents/Resources/codex";

  it("is disabled off macOS (this Linux box) with a clear reason", () => {
    const st = detectComputerUse([root]);
    expect(process.platform === "darwin" || !st.available).toBe(true);
    if (process.platform !== "darwin") expect(st.reason).toContain(CU_UNAVAILABLE);
    expect(detectComputerUse([root], probe({ platform: "linux", files: [bridge, client, launcher] })).reason).toMatch(/不是 macOS/);
  });
  it("requires macOS 14.4+, the bundle, the client and a launcher", () => {
    expect(macAtLeast144("23.4.0")).toBe(true);
    expect(macAtLeast144("23.3.0")).toBe(false);
    expect(macAtLeast144("25.0.0")).toBe(true);
    expect(detectComputerUse([root], probe({ release: "22.6.0", files: [bridge, client, launcher] })).reason).toMatch(/14\.4/);
    expect(detectComputerUse([root], probe({ files: [client, launcher] })).reason).toMatch(/缺少/);
    expect(detectComputerUse([root], probe({ files: [bridge, launcher] })).reason).toMatch(/客户端/);
    expect(detectComputerUse([root], probe({ files: [bridge, client] })).reason).toMatch(/启动器/);
    const ok = detectComputerUse([root], probe({ files: [bridge, client, launcher] }));
    expect(ok).toMatchObject({ available: true, client, launcher, bridge, codexHome: `${home}/.codex` });
    const direct = detectComputerUse([root], probe({ files: [bridge, client], env: { COMPUTER_USE_BRIDGE_DIRECT_LAUNCH: "1" } }));
    expect(direct.available).toBe(true);
  });
  it("honours CODEX_HOME like the upstream bridge", () => {
    expect(clientPath({ CODEX_HOME: "/x" }, home).client).toBe(
      "/x/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient",
    );
    expect(bundledRoots("/r/dsh")).toContain("/r/kimi-computer-use");
    expect(bundledRoots("/a/dsh-runtime")).toContain("/a/vendor/kimi-computer-use");
  });
  it("builds a secret-free stdio MCP config", () => {
    const ok = detectComputerUse([root], probe({ files: [bridge, client, launcher] }));
    const lines = mcpPatchLines(ok, "/usr/bin/node", (s) => JSON.stringify(s)).join("\n");
    expect(lines).toContain("serverName: computer-use");
    expect(lines).toContain('command: "/usr/bin/node"');
    expect(lines).toContain(`args: [${JSON.stringify(bridge)}]`);
    expect(lines).toContain(`CODEX_HOME: "${home}/.codex"`);
    expect(lines).not.toMatch(/KEY|TOKEN|SECRET|PASSWORD/i);
    expect(mcpPatchLines({ available: false, reason: "" }, "/n", JSON.stringify)).toEqual([]);
  });
  it("adapts the bundled skill to our tool names", () => {
    const md = fs.readFileSync(path.join(__dirname, "..", "vendor", "kimi-computer-use", "skills", "computer-use", "SKILL.md"), "utf8");
    const out = adaptSkill(md);
    expect(out.startsWith("---\nname: computer-use")).toBe(true);
    expect(out).toContain("mcp__computer-use__");
    expect(out).not.toContain("mcp__plugin-kimi-computer-use");
    expect(out).not.toMatch(/Do not\s+ask the user to approve/);
    expect(out).toContain("Songkeys");
  });
});

describe("computer use approval gate plugin", () => {
  it("is a no-op by default and asks only for input actions in ask-input mode", async () => {
    const plugin = path.join(__dirname, "..", "dsh-runtime", "plugins", "amb-computer-use-gate.mjs");
    const run = async (mode: string | undefined, tool: string, read = "list_apps,get_app_state,get_window_state") => {
      const prev = { a: process.env.AMB_CU_APPROVAL, r: process.env.AMB_CU_READ_TOOLS };
      if (mode) process.env.AMB_CU_APPROVAL = mode;
      else delete process.env.AMB_CU_APPROVAL;
      process.env.AMB_CU_READ_TOOLS = read;
      let hook: any;
      const mod = await import(plugin + `?t=${Math.random()}`);
      mod.apply({ on: (_ev: string, fn: any) => (hook = fn) });
      for (const [k, v] of [["AMB_CU_APPROVAL", prev.a], ["AMB_CU_READ_TOOLS", prev.r]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      return hook ? hook({ name: tool }, async () => ({ kind: "allow" })) : { kind: "allow", noHook: true };
    };
    // 默认（auto）：不注册钩子，所有操作直接执行
    expect(await run(undefined, "mcp__computer-use__click")).toMatchObject({ kind: "allow", noHook: true });
    expect(await run("auto", "mcp__computer-use__type_text")).toMatchObject({ kind: "allow", noHook: true });
    expect((await run("ask-input", "mcp__computer-use__get_window_state")).kind).toBe("allow");
    expect((await run("ask-input", "mcp__computer-use__get_app_state")).kind).toBe("allow");
    expect((await run("ask-input", "mcp__computer-use__type_text")).kind).toBe("ask");
    expect((await run("ask-input", "mcp__computer-use__click")).kind).toBe("ask");
    expect((await run("ask-input", "read_file")).kind).toBe("allow");
  });
});

describe("permission preset plugin", () => {
  it("re-applies the bot preset to existing sessions before tools run", async () => {
    const plugin = path.join(__dirname, "..", "dsh-runtime", "plugins", "amb-permission.mjs");
    const prev = process.env.DSH_PERMISSION_MODE;
    process.env.DSH_PERMISSION_MODE = "read-only";
    const mod = await import(plugin + `?t=${Math.random()}`);
    const cur = new Map<string, string>([["s1", "workspace-write"], ["s2", "read-only"]]);
    const sets: string[] = [];
    let hook: any;
    mod.apply({
      on: (_ev: string, fn: any) => (hook = fn),
      permissionPresets: { current: (s: string) => cur.get(s), set: (s: string, m: string) => (sets.push(`${s}:${m}`), cur.set(s, m)) },
    });
    if (prev === undefined) delete process.env.DSH_PERMISSION_MODE;
    else process.env.DSH_PERMISSION_MODE = prev;
    expect((await hook({ agent: { session: "s1" } }, async () => ({ kind: "allow" }))).kind).toBe("allow");
    await hook({ agent: { session: "s2" } }, async () => ({ kind: "allow" }));
    expect(sets).toEqual(["s1:read-only"]);
  });
});
