// 匿名使用统计（src/telemetry）：清单只发写死的键，存储、发送、开关和界面接口。
// 上报对象是本机起的 HTTP 服务（看真实发出去的请求），App 用临时数据目录真实启动。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../src/store/db.js";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { CUA_TOOLS } from "../src/tools/computer-use/cua-driver.js";
import { BUILTIN_APPS } from "../src/tools/apps/catalog.js";
import {
  APPS, CATALOG_BOTS, COMPUTER_USE_TOOLS, SETTINGS_TABS, TOOLS, UI_VIEWS,
  Telemetry, allCounterKeys, cleanState, counterKey, failureKind, modelFamily, telemetry, utcDay,
  type TelemetryBlock, type UsageReport,
} from "../src/telemetry/index.js";
import { listen, mockOpenAI, readJson } from "./helpers.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DAY = 86_400_000;
/** 服务端（modelflare model/anymodelbot_usage.go）对键和词的要求：字母数字和 . - _，键最长 64 */
const SERVER_KEY = /^[A-Za-z0-9._-]{1,64}$/;

/** 收上报的本机服务：记下每个请求；status 决定回什么 */
async function collector() {
  const got: Array<{ body: UsageReport; ua: string }> = [];
  let status = 200;
  const srv = await listen(async (req: http.IncomingMessage, res) => {
    got.push({ body: await readJson(req), ua: String(req.headers["user-agent"] ?? "") });
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ success: status === 200 }));
  });
  return { ...srv, got, reply: (s: number) => void (status = s) };
}

describe("清单", () => {
  it("每个键都是服务端认的形状，数量在上限内", () => {
    const keys = allCounterKeys();
    expect(keys.size).toBeGreaterThan(100);
    expect(keys.size).toBeLessThanOrEqual(600);
    for (const k of keys) expect(k, k).toMatch(SERVER_KEY);
  });

  it("取值不在清单里：允许 other 的记成 other，不允许的丢弃", () => {
    expect(counterKey("turn", "weixin", "done")).toBe("turn.weixin.done");
    expect(counterKey("tool", "acme_private_crm_lookup", "ok")).toBe("tool.other.ok");
    expect(counterKey("computer_use", "click", "err")).toBe("computer_use.click.err");
    expect(counterKey("turn", "fax", "done")).toBeUndefined();
    expect(counterKey("turn", "web")).toBeUndefined();
    expect(counterKey("ui_view", "/etc/passwd")).toBeUndefined();
    expect(counterKey("toString" as never)).toBeUndefined();
  });

  it("现状只留清单里的项：数字取整，词和列表只留认识的", () => {
    expect(
      cleanState({
        bots: 3.7, groups: -1, signed_in: "yes", guide_hidden: true, gateway: "my-company-gateway", model_family: "mistral",
        channels: ["weixin", "weixin", "irc", "My Phone"], apps: ["notion", "custom", "acme"],
        ...({ bot_names: ["写周报的"], email: "a@b.c" } as object),
      }),
    ).toEqual({ bots: 3, signed_in: false, guide_hidden: true, model_family: "other", channels: ["weixin"], apps: ["custom", "notion"] });
  });

  it("模型只按公开前缀归系列，报错只归类", () => {
    expect(modelFamily("")).toBe("none");
    expect(modelFamily("openai/gpt-5.1")).toBe("gpt");
    expect(modelFamily("claude-sonnet-5-5")).toBe("claude");
    expect(modelFamily("moonshot-v1-8k")).toBe("kimi");
    expect(modelFamily("our-internal-llm")).toBe("other");
    expect(failureKind("insufficient_user_quota: 余额不足")).toBe("balance");
    expect(failureKind("Incorrect API key provided")).toBe("auth");
    expect(failureKind("boom", 429)).toBe("rate");
    expect(failureKind("fetch failed: ECONNREFUSED 127.0.0.1:7890")).toBe("network");
    expect(failureKind("proxyconnect tcp: dial tcp 127.0.0.1:7890")).toBe("proxy");
    expect(failureKind("The model `foo` does not exist")).toBe("model");
    expect(failureKind("something odd")).toBe("other");
  });

  it("插件注册的工具都在清单里（不在的会被记成 other）", () => {
    const dir = path.join(ROOT, "dsh-runtime/plugins");
    const names = new Set<string>();
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"))) {
      for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/defineTool\(\{\s*name:\s*['"]([a-z0-9_]+)['"]/g)) names.add(m[1]!);
    }
    expect(names.size).toBeGreaterThan(30);
    for (const n of names) expect(TOOLS, n).toContain(n);
  });

  it("电脑操作、内置应用、目录 Bot、界面页面和设置页签与代码一致", () => {
    expect([...COMPUTER_USE_TOOLS].filter((x) => x !== "other").sort()).toEqual([...CUA_TOOLS].sort());
    expect([...APPS].filter((x) => x !== "custom").sort()).toEqual(BUILTIN_APPS.map((a) => a.id).sort());
    const bots = fs.readdirSync(path.join(ROOT, "bots"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect([...CATALOG_BOTS].sort()).toEqual(bots.sort());
    const main = fs.readFileSync(path.join(ROOT, "ui/main.js"), "utf8");
    const parse = main.slice(main.indexOf("function parseHash()"), main.indexOf("\n}\n", main.indexOf("function parseHash()")));
    const views = [...parse.matchAll(/view: (?:a \? )?"([a-z-]+)"(?: : "([a-z-]+)")?/g)].flatMap((m) => [m[1]!, m[2]].filter(Boolean) as string[]);
    expect(views).toContain("template-preview");
    for (const v of views) expect(UI_VIEWS, v).toContain(v);
    const settings = fs.readFileSync(path.join(ROOT, "ui/screens/settings.js"), "utf8");
    const tabs = [...settings.matchAll(/\["([A-Za-z]+)", "settings\.tabs\./g)].map((m) => m[1]!);
    expect(tabs.length).toBeGreaterThan(8);
    expect([...SETTINGS_TABS].sort()).toEqual([...new Set(tabs)].sort());
  });
});

describe("本机存储", () => {
  let dir = "";
  let store: Store;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-usage-"));
    store = new Store(path.join(dir, "anymodel.db"));
  });
  afterAll(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("按天累加、记下发到哪一版、删旧的", () => {
    const u = store.usage;
    u.add("2026-12-01", [["turn.web.done", 2], ["tool.bash.ok", 1]]);
    u.add("2026-12-01", new Map([["turn.web.done", 3]]));
    u.add("2026-12-02", [["app_start", 1], ["tool.bash.err", 0]]);
    expect(u.counters("2026-12-01")).toEqual({ "tool.bash.ok": 1, "turn.web.done": 5 });
    expect(u.days()).toEqual(["2026-12-01", "2026-12-02"]);
    expect(u.day("2026-12-01")).toEqual({ day: "2026-12-01", seq: 0, digest: "", sentAt: 0 });
    u.markSent("2026-12-01", 2, "abc", 1234);
    expect(u.day("2026-12-01")).toMatchObject({ seq: 2, digest: "abc", sentAt: 1234 });
    expect(u.lastSentAt()).toBe(1234);
    u.dropBefore("2026-12-02");
    expect(u.days()).toEqual(["2026-12-02"]);
    expect(u.day("2026-12-01").seq).toBe(0);
    u.clear();
    expect(u.days()).toEqual([]);
  });

  it("后台运行、审批、新建的任务和规则直接从库里数，不读内容", () => {
    const t0 = Date.parse("2026-12-02T00:00:00Z");
    const run = store.db.prepare("INSERT INTO runs(id, bot_id, task_id, rule_id, session_id, cause, state, outcome, report, queued_at, ended_at) VALUES(?, 'b', ?, ?, 's', 'x', ?, ?, 'secret report', ?, ?)");
    run.run("r1", "t1", "", "ended", "done", t0, t0 + 10);
    run.run("r2", "", "rule1", "ended", "failed", t0, t0 + 20);
    run.run("r3", "", "rule1", "ended", "done", t0, t0 + 30);
    run.run("r4", "", "rule1", "running", "", t0, 0);
    run.run("r5", "", "rule1", "ended", "done", t0 - DAY, t0 - 1);
    const ap = store.db.prepare("INSERT INTO approvals(id, code, bot_id, status, created_at, expires_at, decided_at) VALUES(?, 'c', 'b', ?, ?, ?, ?)");
    ap.run("a1", "allowed", t0, t0 + DAY * 2, t0 + 5);
    ap.run("a2", "expired", t0, t0 + 50, 0);
    ap.run("a3", "pending", t0, t0 + 60, 0);
    store.db.prepare("INSERT INTO tasks(id, bot_id, conversation_id, title, brief, session_id, folder, permission, budget_usd, created_at, updated_at) VALUES('t1', 'b', 'c', 'x', 'x', 's', 'f', 'p', 1, ?, ?)").run(t0 + 1, t0 + 1);
    store.db.prepare("INSERT INTO rules(id, bot_id, conversation_id, title, instruction, trigger_spec, mode, folder, created_at, updated_at) VALUES('rule1', 'b', 'c', 'x', 'x', '{}', 'off', 'f', ?, ?)").run(t0 + 2, t0 + 2);
    const d = store.usage.derived(t0, t0 + DAY);
    expect(d.runs.sort((a, b) => (a.kind + a.outcome).localeCompare(b.kind + b.outcome))).toEqual([
      { kind: "rule", outcome: "done", n: 1 }, { kind: "rule", outcome: "failed", n: 1 }, { kind: "task", outcome: "done", n: 1 },
    ]);
    expect(d.approvals.sort((a, b) => a.status.localeCompare(b.status))).toEqual([{ status: "allowed", n: 1 }, { status: "expired", n: 1 }]);
    expect(d).toMatchObject({ tasksCreated: 1, rulesCreated: 1 });
    expect(store.usage.totals()).toMatchObject({ rules: 1, rulesOn: 0, tasksOpen: 1 });
  });
});

describe("发送", () => {
  let dir = "";
  let store: Store;
  let srv: Awaited<ReturnType<typeof collector>>;
  let clock = Date.parse("2026-12-03T08:00:00Z");
  let on = true;
  const state = { bots: 2, gateway: "modelflare", channels: ["weixin"], model_family: "claude" };
  const make = (blocked: TelemetryBlock = "", endpoint = srv.url) => {
    const t = new Telemetry();
    t.bind({
      usage: store.usage, kv: store, version: "0.1.53", freshData: true, enabled: () => on, blocked, endpoint,
      shape: () => "cli", locale: () => "zh-CN", state: () => state, now: () => clock,
    });
    return t;
  };
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-telemetry-"));
    store = new Store(path.join(dir, "anymodel.db"));
    srv = await collector();
  });
  afterAll(async () => {
    store.close();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("说明看过之前只记录不发；看过之后发出的只有清单里的键", async () => {
    const t = make();
    t.count("turn", "web", "done");
    t.count("turn", "web", "done");
    t.count("tool", "acme_private_crm_lookup", "ok");
    t.count("turn", "irc", "done");
    await t.send();
    expect(srv.got).toHaveLength(0);
    expect(t.status()).toMatchObject({ enabled: true, noticeSeen: false, sending: false });
    t.markNotice();
    expect(t.status().sending).toBe(true);
    await t.send();
    expect(srv.got).toHaveLength(1);
    const { body, ua } = srv.got[0]!;
    expect(ua).toBe("anymodel-bot/0.1.53");
    expect(body).toMatchObject({
      schema: 1, day: "2026-12-03", seq: 1, first_day: "2026-12-03", fresh: true,
      app: { version: "0.1.53", shape: "cli", locale: "zh-CN", platform: process.platform, arch: process.arch },
      state: { bots: 2, gateway: "modelflare", channels: ["weixin"], model_family: "claude" },
      counters: { "turn.web.done": 2, "tool.other.ok": 1 },
    });
    expect(body.install_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(Object.keys(body.counters)).toEqual(["turn.web.done", "tool.other.ok"].sort());
    expect(JSON.stringify(body)).not.toContain("acme");
    for (const k of Object.keys(body.counters)) expect(k).toMatch(SERVER_KEY);
    t.unbind();
  });

  it("内容没变不重发；变了 seq 加一，替换之前那份", async () => {
    const t = make();
    await t.send();
    expect(srv.got).toHaveLength(1);
    t.count("app_start");
    await t.send();
    expect(srv.got).toHaveLength(2);
    expect(srv.got[1]!.body).toMatchObject({ seq: 2, install_id: srv.got[0]!.body.install_id, counters: { app_start: 1, "turn.web.done": 2 } });
    t.unbind();
  });

  it("接口没上线、限流时下次再试；内容不被接受时不再重发", async () => {
    const t = make();
    t.count("app_start");
    srv.reply(404);
    await t.send();
    await t.send();
    expect(srv.got).toHaveLength(4);
    expect(store.usage.day("2026-12-03").seq).toBe(2);
    srv.reply(400);
    await t.send();
    expect(srv.got).toHaveLength(5);
    await t.send();
    expect(srv.got).toHaveLength(5);
    expect(store.usage.day("2026-12-03")).toMatchObject({ seq: 3, sentAt: 0 });
    srv.reply(200);
    t.unbind();
  });

  it("隔天补发前一天（带那天记下的现状），超过 7 天的不发", async () => {
    const t = make();
    t.count("voice", "ok");
    t.report();
    clock += DAY;
    state.bots = 5;
    t.count("voice", "err");
    store.usage.add("2026-11-20", [["app_start", 1]]);
    const before = srv.got.length;
    await t.send();
    const sent = srv.got.slice(before).map((g) => g.body);
    expect(sent.map((b) => b.day)).toEqual(["2026-12-03", "2026-12-04"]);
    expect(sent[0]).toMatchObject({ state: { bots: 2 }, counters: { "voice.ok": 1 } });
    expect(sent[1]).toMatchObject({ state: { bots: 5 }, counters: { "voice.err": 1 }, first_day: "2026-12-03" });
    expect(store.usage.days()).not.toContain("2026-11-20");
    t.unbind();
  });

  it("关掉：删掉本机的计数和标识，不再记录；再打开是新的标识", async () => {
    const t = make();
    const id = JSON.parse(store.getKV("telemetry.install")!).id;
    on = false;
    t.enabledChanged();
    expect(store.usage.days()).toEqual([]);
    expect(store.getKV("telemetry.install")).toBeUndefined();
    expect(store.listKV("telemetry.state:")).toEqual([]);
    t.count("app_start");
    t.flush();
    expect(store.usage.days()).toEqual([]);
    expect(t.status()).toMatchObject({ enabled: false, sending: false });
    const before = srv.got.length;
    await t.send();
    expect(srv.got.length).toBe(before);
    on = true;
    t.enabledChanged();
    const id2 = JSON.parse(store.getKV("telemetry.install")!).id;
    expect(id2).not.toBe(id);
    t.unbind();
  });

  it("环境变量关掉：不记录、不发送，启动时清掉已有的；源码检出、没有地址时只记录不发", async () => {
    let t = make();
    t.count("app_start");
    t.flush();
    expect(store.usage.days().length).toBe(1);
    t.unbind();
    t = make("env");
    expect(store.usage.days()).toEqual([]);
    expect(store.getKV("telemetry.install")).toBeUndefined();
    t.count("app_start");
    t.flush();
    expect(store.usage.days()).toEqual([]);
    expect(t.status()).toMatchObject({ enabled: false, blocked: "env" });
    t.unbind();
    const before = srv.got.length;
    for (const [blocked, endpoint] of [["dev", srv.url], ["endpoint", ""]] as const) {
      t = make(blocked, endpoint);
      t.count("app_start");
      await t.send();
      expect(t.status()).toMatchObject({ enabled: true, blocked, sending: false });
      t.unbind();
    }
    expect(store.usage.counters(utcDay(clock))).toEqual({ app_start: 2 });
    expect(srv.got.length).toBe(before);
  });
});

describe("应用里的统计", () => {
  const TOKEN = "ui-token-telemetry-0123456789";
  let app: App;
  let base = "";
  let dataDir = "";
  let llm: Awaited<ReturnType<typeof mockOpenAI>>;
  let srv: Awaited<ReturnType<typeof collector>>;
  const api = async (p: string, method = "GET", body?: unknown) => {
    const res = await fetch(`${base}/amb/api${p}`, { method, headers: { "x-amb-token": TOKEN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  beforeAll(async () => {
    llm = await mockOpenAI();
    srv = await collector();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-telemetry-app-"));
    const env = { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "gw-key", AMB_UI_PORT: "0", AMB_UI_TOKEN: TOKEN, AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", AMB_TELEMETRY: "1", AMB_TELEMETRY_URL: srv.url };
    app = new App(loadConfig({ dataDir, env }), { printQrToTerminal: false });
    await app.start();
    base = app.web!.url.replace(/\/$/, "");
    app.setDefaultModel("mock-a");
  });
  afterAll(async () => {
    await app?.stop();
    await srv?.close();
    await llm?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("设置里有开关；对话按渠道和结果计数，发出的内容不含对话和名字", async () => {
    expect((await api("/settings")).json.telemetry).toMatchObject({ enabled: true, blocked: "", noticeSeen: false, sending: false });
    const bot = app.store.createBot({ name: "写周报的私人助手", defaultModel: "mock-a" });
    const chat = await api(`/bots/${bot.id}/chat`, "POST", { text: "我的银行卡号是 6222 0000" });
    expect(chat.json.reply).toContain("6222");
    expect((await api("/telemetry/ui", "POST", { name: "ui_view", value: "settings" })).status).toBe(200);
    await api("/telemetry/ui", "POST", { name: "ui_view", value: "/etc/passwd" });
    await api("/telemetry/ui", "POST", { name: "turn", value: "web" });
    const { json } = await api("/telemetry");
    const report = json.report as UsageReport;
    expect(report.counters).toMatchObject({ app_start: 1, "turn.web.done": 1, "turn_mode.plain": 1, "ui_view.settings": 1 });
    expect(Object.keys(report.counters).filter((k) => k.startsWith("ui_view") || k.startsWith("turn."))).toEqual(["turn.web.done", "ui_view.settings"]);
    expect(report.state).toMatchObject({ gateway: "external", model_family: "other", signed_in: false, agent: "off" });
    expect(report.state.bots).toBeGreaterThanOrEqual(1);
    const text = JSON.stringify(report);
    for (const secret of ["6222", "写周报", bot.id, dataDir, "gw-key"]) expect(text).not.toContain(secret);
    expect(srv.got).toHaveLength(0);
  });

  it("界面显示过说明之后才发送", async () => {
    expect((await api("/telemetry/notice", "POST", {})).json.status).toMatchObject({ noticeSeen: true, sending: true });
    await telemetry.send();
    expect(srv.got).toHaveLength(1);
    expect(srv.got[0]!.body.counters["turn.web.done"]).toBe(1);
  });

  it("在设置里关掉：本机的计数和标识删掉，预览为空", async () => {
    expect((await api("/settings", "PUT", { telemetry: "no" })).status).toBe(400);
    const r = await api("/settings", "PUT", { telemetry: false });
    expect(r.json.telemetry).toMatchObject({ enabled: false, sending: false });
    expect(loadConfig({ dataDir, env: {} }).telemetry.enabled).toBe(false);
    expect((await api("/telemetry")).json.report).toBeNull();
    expect(app.store.usage.days()).toEqual([]);
    expect(app.store.getKV("telemetry.install")).toBeUndefined();
    await api(`/bots/default/chat`, "POST", { text: "hi" });
    expect(app.store.usage.days()).toEqual([]);
    expect((await api("/settings", "PUT", { telemetry: true })).json.telemetry.enabled).toBe(true);
  });
});

describe("环境变量关掉时", () => {
  const TOKEN = "ui-token-telemetry-env-0123456789";
  let app: App;
  let dataDir = "";
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-telemetry-env-"));
    app = new App(loadConfig({ dataDir, env: { AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_UI_PORT: "0", AMB_UI_TOKEN: TOKEN, AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", DO_NOT_TRACK: "1", AMB_TELEMETRY_URL: "http://127.0.0.1:9" } }), { printQrToTerminal: false });
    await app.start();
  });
  afterAll(async () => {
    await app?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("界面上打不开，什么都不记", async () => {
    const base = app.web!.url.replace(/\/$/, "");
    const put = await fetch(`${base}/amb/api/settings`, { method: "PUT", headers: { "x-amb-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ telemetry: true }) });
    expect(put.status).toBe(409);
    expect(app.telemetryStatus()).toMatchObject({ enabled: false, blocked: "env", sending: false });
    expect(app.telemetryPreview()).toBeNull();
    expect(app.store.usage.days()).toEqual([]);
    expect(app.store.getKV("telemetry.install")).toBeUndefined();
  });
});
