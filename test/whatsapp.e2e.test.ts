/**
 * WhatsApp 端到端：真实 App/Web（外部模型端点模式）+ 假的 WhatsApp 连接和假的转写服务。
 * 扫码关联、只在「给自己发消息」里回复、别人的消息默认不理、开了开关才登记请求、语音转成文字、重新扫码、解除关联。
 * 没有连过真实的 WhatsApp，也没有调过真实的转写接口。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/app.js";
import { BOT_MARK } from "../src/channels/messenger/whatsapp.js";
import { loadConfig } from "../src/config.js";
import { refusalText } from "../src/core/access.js";
import { fakeWhatsApp, mockOpenAI, until, type FakeWaConnection } from "./helpers.js";

const ME = "5511999990000@s.whatsapp.net";
const OTHER = "5511888880000@s.whatsapp.net";
const THIRD = "5511777770000@s.whatsapp.net";
const USER = { id: "5511999990000:7@s.whatsapp.net", lid: "123456:7@lid", name: "Eu" };

let llm: Awaited<ReturnType<typeof mockOpenAI>>;
let app: App;
let base: string;
let dataDir: string;
const wa = fakeWhatsApp(USER);
/** 正在收发的那条连接 */
let live: FakeWaConnection;
let seq = 0;
/** 假的转写服务 */
const voice = { calls: [] as Array<{ url: string; auth: string; model?: string }>, fail: "" };

async function api(p: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(base + "/amb/api" + p, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "content-type": "application/json" } : {},
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const channel = () => app.channels.get("default")!.messengers!.whatsapp!;
const status = async () => (await api("/channel-accounts/default/channels")).json.whatsapp;
const authDir = () => path.join(dataDir, "whatsapp", "default");
/** 手机上发来一条：from 不给就是「给自己发消息」里自己发的 */
const say = async (message: Record<string, unknown>, from?: string) => {
  live.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: from ?? ME, fromMe: !from, id: `M${++seq}` }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: from ? "Bia" : "Eu", message }] });
  await channel().idle();
};
const lastTo = (jid: string) => live.sent.filter((s) => s.jid === jid).at(-1)?.content.text as string | undefined;
const botName = () => app.store.getBot("default")!.name;
/** 机器人在「给自己发消息」里发的话是这个样子 */
const fromBot = (text: string) => `*${botName()}*\n${BOT_MARK}${text}`;

/** 扫码走完：二维码 → 手机扫 → 平台让重连 → 连上；随后渠道用新的登录态自己连 */
async function link() {
  const n = wa.conns.length;
  const pending = api("/channel-accounts/default/whatsapp/login", { method: "POST", body: {} });
  const c = await wa.conn(n);
  c.emit("connection.update", { qr: `ref-${n},noise,identity,adv` });
  const first = await pending;
  // Baileys 配对成功后把账号写进登录态
  fs.mkdirSync(c.dir, { recursive: true });
  fs.writeFileSync(path.join(c.dir, "creds.json"), JSON.stringify({ me: { id: USER.id } }));
  c.emit("connection.update", { isNewLogin: true });
  c.emit("connection.update", { connection: "close", lastDisconnect: { error: Object.assign(new Error("restart required"), { output: { statusCode: 515 } }) } });
  (await wa.conn(n + 1)).emit("connection.update", { connection: "open" });
  live = await wa.conn(n + 2);
  live.emit("connection.update", { connection: "open" });
  return { first, login: c };
}

beforeAll(async () => {
  llm = await mockOpenAI({ key: "gw-key" });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-whatsapp-e2e-"));
  const config = loadConfig({ dataDir, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "gw-key", AMB_UI_PORT: "0", AMB_AGENT: "off" } });
  app = new App(config, {
    printQrToTerminal: false,
    whatsappOpen: wa.open,
    voiceFetch: (async (input: any, init: any = {}) => {
      const url = String(input);
      const auth = String(init.headers?.Authorization ?? "");
      const json = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
      if (url.includes("/models")) {
        voice.calls.push({ url, auth });
        return json(200, { data: [{ id: "mock-a" }, { id: "whisper-1" }] });
      }
      voice.calls.push({ url, auth, model: String((init.body as FormData).get("model")) });
      return voice.fail ? json(500, { error: { message: voice.fail } }) : json(200, { text: "me lembra de pagar o boleto amanhã" });
    }) as typeof fetch,
  });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
});

afterAll(async () => {
  await app?.stop();
  await llm?.close();
});

describe("扫码关联", () => {
  it("没关联时：没有凭据可填，状态是未连接", async () => {
    expect((await status()).state).toBe("disabled");
    const r = await api("/channel-accounts/default/whatsapp", { method: "PUT", body: { token: "x" } });
    expect(r.status).toBe(404);
    expect((await api("/channel-accounts/default/whatsapp/login")).json).toEqual({ state: "idle" });
  });

  it("取二维码、扫码、连上：账号显示号码，主人就是扫码的这个号；登录态只在本机目录里", async () => {
    const { first, login } = await link();
    expect(first.status).toBe(200);
    expect(first.json.state).toBe("wait");
    expect(first.json.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    // 扫码用临时目录，成功后才换成正式的
    expect(login.dir).toBe(`${authDir()}.login`);
    expect(live.dir).toBe(authDir());
    expect(fs.existsSync(path.join(authDir(), "creds.json"))).toBe(true);
    expect(fs.existsSync(`${authDir()}.login`)).toBe(false);
    await until(async () => (await status()).state === "connected");
    const st = await status();
    expect(st.account).toEqual({ name: "+5511999990000", saved: {}, others: false });
    expect(st.login.state).toBe("confirmed");
    expect(app.store.getMessengerAccount("default", "whatsapp")?.credentials).toEqual({ jid: ME, lid: "123456@lid" });
    expect((await api("/channel-accounts/default/access")).json.owners.whatsapp).toMatchObject({ via: "login" });
    expect((await api("/channel-accounts")).json.accounts.some((a: any) => a.channel === "whatsapp" && a.label === "WhatsApp")).toBe(true);
    // 主人是扫码定的，不能在界面上"更换"
    expect((await api("/channel-accounts/default/access/owner/whatsapp", { method: "DELETE" })).status).toBe(409);
  });
});

describe("对话", () => {
  it("「给自己发消息」：照常回答；回复前面带机器人的名字和标记，生成期间不发半截的话", async () => {
    await say({ conversation: "oi" });
    expect(live.sent).toEqual([{ jid: ME, content: { text: fromBot("[mock-a] 你说：oi") } }]);
    expect(live.presence.some((p) => p.type === "composing" && p.jid === ME)).toBe(true);
    expect(app.store.getConversation(`default:whatsapp:${ME}`)?.channel).toBe("whatsapp");
  });

  it("别人发来的消息：是发给用户本人的——不回、不登记成使用请求、不碰模型", async () => {
    const asked = llm.calls.length;
    const sent = live.sent.length;
    await say({ conversation: "oi, tudo bem?" }, OTHER);
    expect(live.sent.length).toBe(sent);
    expect(llm.calls.length).toBe(asked);
    expect((await api("/channel-accounts/default/access")).json.requests).toEqual([]);
    expect(app.store.getConversation(`default:whatsapp:${OTHER}`)).toBeUndefined();
  });

  it("自己发给别人的、群里的：不处理", async () => {
    const asked = llm.calls.length;
    live.emit("messages.upsert", {
      type: "notify",
      messages: [
        { key: { remoteJid: OTHER, fromMe: true, id: "X1" }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: "resposta minha" } },
        { key: { remoteJid: "120363000000000000@g.us", fromMe: false, id: "X2", participant: OTHER }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: "no grupo" } },
      ],
    });
    await channel().idle();
    expect(llm.calls.length).toBe(asked);
  });

  it("语音：转成文字交给机器人；转写用的是模型端点和它的 Key", async () => {
    voice.calls.length = 0;
    await say({ audioMessage: { ptt: true, mimetype: "audio/ogg; codecs=opus", seconds: 4 } });
    expect(live.downloads).toHaveLength(1);
    expect(voice.calls.at(-1)).toEqual({ url: `${llm.url}/v1/audio/transcriptions`, auth: "Bearer gw-key", model: "whisper-1" });
    expect(String(llm.calls.at(-1)!.messages.at(-1)?.content)).toBe("me lembra de pagar o boleto amanhã");
    expect(lastTo(ME)).toBe(fromBot("[mock-a] 你说：me lembra de pagar o boleto amanhã"));
  });

  it("语音没转成：消息照常处理，写明原因", async () => {
    voice.fail = "upstream busy";
    await say({ audioMessage: { ptt: true, mimetype: "audio/ogg; codecs=opus" } });
    voice.fail = "";
    const last = String(llm.calls.at(-1)!.messages.at(-1)?.content);
    expect(last).toContain("upstream busy");
    expect(last).not.toContain("me lembra");
  });

  it("图片带说明：下载好交给运行时", async () => {
    live.media = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    await say({ imageMessage: { mimetype: "image/png", caption: "o que é isso?" } });
    const last = JSON.stringify(llm.calls.at(-1)!.messages.at(-1)?.content);
    expect(last).toContain("o que é isso?");
  });
});

describe("其他人可以申请使用", () => {
  it("打开后：别人的消息变成使用请求，主人在自己的对话里收到配对码，同意后对方能用", async () => {
    const r = await api("/channel-accounts/default/whatsapp", { method: "PUT", body: { others: true } });
    expect(r.status).toBe(200);
    expect(r.json.whatsapp.account.others).toBe(true);
    const asked = llm.calls.length;
    await say({ conversation: "posso usar?" }, OTHER);
    // 发给别人的话不带机器人的名字和标记
    expect(lastTo(OTHER)).toBe(refusalText());
    expect(llm.calls.length).toBe(asked);
    const requests = (await api("/channel-accounts/default/access")).json.requests;
    expect(requests).toHaveLength(1);
    expect(requests[0].channel).toBe("whatsapp");
    await until(() => /\d{4}/.test(lastTo(ME) ?? "") && (lastTo(ME) ?? "").includes(requests[0].code));
    await say({ conversation: `同意 ${requests[0].code}` });
    await until(() => live.sent.some((s) => s.jid === OTHER && s.content.text !== refusalText()));
    await say({ conversation: "e agora?" }, OTHER);
    expect(lastTo(OTHER)).toBe("[mock-a] 你说：e agora?");
  });

  it("关掉后：已经允许的人照常，新的陌生人又当没看见", async () => {
    const r = await api("/channel-accounts/default/whatsapp", { method: "PUT", body: { others: false } });
    expect(r.json.whatsapp.account.others).toBe(false);
    expect(app.store.getMessengerAccount("default", "whatsapp")?.credentials).toEqual({ jid: ME, lid: "123456@lid" });
    await say({ conversation: "ainda posso?" }, OTHER);
    expect(lastTo(OTHER)).toBe("[mock-a] 你说：ainda posso?");
    const sent = live.sent.length;
    await say({ conversation: "e eu?" }, THIRD);
    expect(live.sent.length).toBe(sent);
    expect((await api("/channel-accounts/default/access")).json.requests).toEqual([]);
  });
});

describe("断开和重连", () => {
  it("重启后用本机的登录态接着连，不用再扫码", async () => {
    const before = live;
    await app.restartBot("default");
    expect(before.ended).toBeGreaterThan(0);
    expect(before.loggedOut).toBe(0);
    live = await wa.conn(wa.conns.length - 1);
    expect(live).not.toBe(before);
    expect(live.dir).toBe(authDir());
    live.emit("connection.update", { connection: "open" });
    await until(async () => (await status()).state === "connected");
    await say({ conversation: "voltei" });
    expect(lastTo(ME)).toBe(fromBot("[mock-a] 你说：voltei"));
  });

  it("主动通知发到「给自己发消息」", async () => {
    expect(await app.pushToOwner("余额不足")).toBe(true);
    await channel().idle();
    expect(lastTo(ME)).toContain("余额不足");
    expect(lastTo(ME)!.startsWith(`*${botName()}*\n${BOT_MARK}`)).toBe(true);
  });

  it("手机上取消了关联：显示原因，不再重连；重新扫码时取消，原来的登录态还在", async () => {
    const n = wa.conns.length;
    live.emit("connection.update", { connection: "close", lastDisconnect: { error: Object.assign(new Error("logged out"), { output: { statusCode: 401 } }) } });
    const st = await status();
    expect(st.state).toBe("error");
    expect(String(st.detail).length).toBeGreaterThan(4);
    await new Promise((r) => setTimeout(r, 50));
    expect(wa.conns).toHaveLength(n);
    const pending = api("/channel-accounts/default/whatsapp/login", { method: "POST", body: {} });
    const c = await wa.conn(n);
    c.emit("connection.update", { qr: "ref-again" });
    expect((await pending).json.state).toBe("wait");
    expect((await api("/channel-accounts/default/whatsapp/cancel", { method: "POST", body: {} })).status).toBe(200);
    await until(async () => (await api("/channel-accounts/default/whatsapp/login")).json.state === "cancelled");
    expect(c.ended).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(authDir(), "creds.json"))).toBe(true);
    await until(() => !fs.existsSync(`${authDir()}.login`));
  });

  it("重新扫码：换上新的登录态，恢复在线；名单和开关都还在", async () => {
    await link();
    await until(async () => (await status()).state === "connected");
    expect(live.dir).toBe(authDir());
    await say({ conversation: "de novo" });
    expect(lastTo(ME)).toBe(fromBot("[mock-a] 你说：de novo"));
    await say({ conversation: "sou eu" }, OTHER);
    expect(lastTo(OTHER)).toBe("[mock-a] 你说：sou eu");
  });

  it("移除账号：手机上这台设备解除关联，本机的登录态、名单都删掉", async () => {
    const c = live;
    expect((await api("/channel-accounts/default/whatsapp", { method: "DELETE" })).status).toBe(200);
    expect(c.loggedOut).toBe(1);
    expect(fs.existsSync(authDir())).toBe(false);
    expect(app.store.getMessengerAccount("default", "whatsapp")).toBeUndefined();
    const st = await status();
    expect(st.state).toBe("disabled");
    expect(st.account).toBeUndefined();
    const access = (await api("/channel-accounts/default/access")).json;
    expect(access.owners.whatsapp).toBeNull();
    expect(access.entries.filter((e: any) => e.channel === "whatsapp")).toEqual([]);
  });
});
