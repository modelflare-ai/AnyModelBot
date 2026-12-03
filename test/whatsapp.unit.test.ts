/**
 * WhatsApp：格式转换、收到的消息怎么归一化、传输层的连接和收发、扫码关联。
 * WhatsApp 是假的（替换掉 Baileys 的连接）；没有连过真实的 WhatsApp，也没有用手机扫过码。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MessengerReply } from "../src/channels/messenger/channel.js";
import { toWhatsAppText } from "../src/channels/messenger/format.js";
import { PlatformError, type MessengerMessage } from "../src/channels/messenger/transport.js";
import {
  BOT_MARK,
  WhatsAppLogin,
  WhatsAppTransport,
  bareJid,
  closeCode,
  fileContent,
  hasWhatsAppSession,
  identityOf,
  phoneOf,
  whatsappMessage,
  type WaIdentity,
  type WaOpen,
} from "../src/channels/messenger/whatsapp.js";
import { fakeWhatsApp, until } from "./helpers.js";

const ME: WaIdentity = { jid: "5511999990000@s.whatsapp.net", lid: "123456@lid", name: "Eu" };
const OTHER = "5511888880000@s.whatsapp.net";
const USER = { id: "5511999990000:7@s.whatsapp.net", lid: "123456:7@lid", name: "Eu" };
const T0 = 1_800_000_000;

/** 关闭原因：Baileys 用 Boom 包着状态码 */
const boom = (statusCode: number, message = `closed ${statusCode}`) => Object.assign(new Error(message), { output: { statusCode } });

/** 一条假的 WhatsApp 消息：默认是「给自己发消息」里自己发的 */
function wa(message: Record<string, unknown>, key: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return { key: { remoteJid: ME.jid, fromMe: true, id: "A1", ...key }, messageTimestamp: T0, pushName: "Ana", message, ...extra };
}
const fromOther = (message: Record<string, unknown>, key: Record<string, unknown> = {}) => wa(message, { remoteJid: OTHER, fromMe: false, id: "B1", ...key });
const noDownload = async () => Buffer.alloc(0);

/** 假的 WhatsApp：账号就是 USER */
const world = () => fakeWhatsApp(USER);

const tmp: string[] = [];
function dir(linked: boolean): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "amb-wa-"));
  tmp.push(d);
  if (linked) fs.writeFileSync(path.join(d, "creds.json"), JSON.stringify({ me: { id: USER.id } }));
  return d;
}
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("格式转换", () => {
  it("粗体单星号、斜体下划线、删除线单波浪号；标题变粗体；链接写成「文字 (地址)」；代码里的不动", () => {
    expect(toWhatsAppText("# Resumo\n**negrito** *itálico* ~~riscado~~ `a*b*c`")).toBe("*Resumo*\n*negrito* _itálico_ ~riscado~ `a*b*c`");
    expect(toWhatsAppText("[site](https://anymodel.bot/) e https://anymodel.bot/")).toBe("site (https://anymodel.bot/) e https://anymodel.bot/");
    expect(toWhatsAppText("* um\n+ dois\n- três")).toBe("- um\n- dois\n- três");
    expect(toWhatsAppText("```ts\nconst a = **1**;\n```\ndepois")).toBe("```\nconst a = **1**;\n```\ndepois");
    expect(toWhatsAppText("snake_case_name e 2*3*4")).toBe("snake_case_name e 2*3*4");
    expect(toWhatsAppText("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("```\n| a | b |\n|---|---|\n| 1 | 2 |\n```");
  });
});

describe("地址", () => {
  it("去掉设备号；号码显示成 +55…；匿名地址没有号码", () => {
    expect(bareJid("5511999990000:7@s.whatsapp.net")).toBe(ME.jid);
    expect(bareJid("5511999990000@c.us")).toBe(ME.jid);
    expect(bareJid("123456:7@lid")).toBe("123456@lid");
    expect(bareJid(undefined)).toBe("");
    expect(phoneOf(ME.jid)).toBe("+5511999990000");
    expect(phoneOf("123456@lid")).toBe("");
    expect(identityOf(USER)).toEqual(ME);
    expect(identityOf({ id: "123456:7@lid" })).toBeUndefined();
    expect(identityOf(undefined)).toBeUndefined();
  });

  it("关闭原因的状态码", () => {
    expect(closeCode(boom(515))).toBe(515);
    expect(closeCode(new Error("socket hang up"))).toBe(0);
    expect(closeCode(undefined)).toBe(0);
  });
});

describe("收到的消息", () => {
  it("「给自己发消息」里自己发的算；用匿名地址标的也认得出是自己", () => {
    expect(whatsappMessage(wa({ conversation: "oi" }), ME, noDownload)).toEqual({
      id: `${ME.jid}:A1`,
      chatId: ME.jid,
      dm: true,
      senderId: ME.jid,
      senderName: "Ana",
      text: "oi",
      files: [],
      at: T0,
    });
    expect(whatsappMessage(wa({ conversation: "oi" }, { remoteJid: "123456@lid" }), ME, noDownload)?.chatId).toBe(ME.jid);
    expect(whatsappMessage(wa({ conversation: "oi" }, { remoteJid: "5511999990000:7@s.whatsapp.net" }), ME, noDownload)?.chatId).toBe(ME.jid);
  });

  it("自己发给别人的消息上带着自己的另一个地址：还是发给别人的，不能当成发给机器人的", () => {
    expect(whatsappMessage(wa({ conversation: "segredo para a Bia" }, { remoteJid: OTHER, remoteJidAlt: ME.lid }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(wa({ conversation: "segredo para a Bia" }, { remoteJid: "987654@lid", remoteJidAlt: ME.jid }), ME, noDownload)).toBeUndefined();
    // 自己的匿名地址还不知道时也一样：宁可不认，也不猜
    const noLid = { ...ME, lid: "" };
    expect(whatsappMessage(wa({ conversation: "segredo para a Bia" }, { remoteJid: "987654@lid", remoteJidAlt: ME.jid }), noLid, noDownload)).toBeUndefined();
  });

  it("别人发来的单聊算；自己发给别人的、群、动态、频道都不算", () => {
    expect(whatsappMessage(fromOther({ conversation: "olá" }), ME, noDownload)).toMatchObject({ id: `${OTHER}:B1`, chatId: OTHER, senderId: OTHER, text: "olá" });
    expect(whatsappMessage(wa({ conversation: "para outra pessoa" }, { remoteJid: OTHER }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(fromOther({ conversation: "x" }, { remoteJid: "120363000000000000@g.us", participant: OTHER }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(fromOther({ conversation: "x" }, { remoteJid: "status@broadcast" }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(fromOther({ conversation: "x" }, { remoteJid: "120363000000000000@newsletter" }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(fromOther({ conversation: "x" }, { id: "" }), ME, noDownload)).toBeUndefined();
  });

  it("对方用匿名地址发来、平台同时给了号码：用号码当对话", () => {
    const m = whatsappMessage(fromOther({ conversation: "olá" }, { remoteJid: "987654@lid", remoteJidAlt: "5511888880000:2@s.whatsapp.net" }), ME, noDownload);
    expect(m).toMatchObject({ chatId: OTHER, senderId: OTHER, id: `${OTHER}:B1` });
    expect(whatsappMessage(fromOther({ conversation: "olá" }, { remoteJid: "987654@lid" }), ME, noDownload)?.chatId).toBe("987654@lid");
  });

  it("机器人自己发的（带标记，名字那行可有可无）不处理；撤回、表情回应这类不是新消息", () => {
    expect(whatsappMessage(wa({ conversation: `*Ana*\n${BOT_MARK}resposta` }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(wa({ extendedTextMessage: { text: `${BOT_MARK}resposta` } }), ME, noDownload)).toBeUndefined();
    // 别人的话里带这个字符不受影响
    expect(whatsappMessage(fromOther({ conversation: `${BOT_MARK}oi` }), ME, noDownload)?.text).toBe(`${BOT_MARK}oi`);
    expect(whatsappMessage(wa({ protocolMessage: { type: 0 } }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(wa({ reactionMessage: { text: "👍" } }), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage(wa({}), ME, noDownload)).toBeUndefined();
    expect(whatsappMessage({ key: { remoteJid: ME.jid, fromMe: true, id: "A" } }, ME, noDownload)).toBeUndefined();
  });

  it("限时消息、阅后即焚、带说明的文件：剥开外面那层", () => {
    expect(whatsappMessage(wa({ ephemeralMessage: { message: { extendedTextMessage: { text: "some em 24h" } } } }), ME, noDownload)?.text).toBe("some em 24h");
    const once = whatsappMessage(wa({ viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg", caption: "olha" } } } }), ME, noDownload)!;
    expect(once.text).toBe("olha");
    expect(once.files.map((f) => f.type)).toEqual(["image"]);
    const doc = whatsappMessage(wa({ documentWithCaptionMessage: { message: { documentMessage: { fileName: "boleto.pdf", mimetype: "application/pdf", caption: "paga isso" } } } }), ME, noDownload)!;
    expect(doc.text).toBe("paga isso");
    expect(doc.files).toMatchObject([{ type: "file", name: "boleto.pdf", mime: "application/pdf" }]);
  });

  it("按住说话的是语音（带格式，转写要用）；发来的音频文件当文件；图片、视频照收，要处理时才下载", async () => {
    const downloaded: unknown[] = [];
    const download = async (msg: unknown) => (downloaded.push(msg), Buffer.from("x"));
    const raw = wa({ audioMessage: { ptt: true, mimetype: "audio/ogg; codecs=opus", fileLength: { low: 4096, high: 0, unsigned: true } } });
    const voice = whatsappMessage(raw, ME, download)!;
    expect(voice.text).toBe("");
    expect(voice.files).toMatchObject([{ type: "voice", mime: "audio/ogg; codecs=opus" }]);
    expect(downloaded).toHaveLength(0);
    expect((await voice.files[0].download()).toString()).toBe("x");
    expect(downloaded).toEqual([raw]);
    expect(whatsappMessage(wa({ audioMessage: { mimetype: "audio/mpeg" } }), ME, download)!.files).toMatchObject([{ type: "file", name: "audio.mp3" }]);
    expect(whatsappMessage(wa({ audioMessage: { mimetype: "audio/mp4" } }), ME, download)!.files).toMatchObject([{ type: "file", name: "audio.m4a" }]);
    expect(whatsappMessage(wa({ videoMessage: { mimetype: "video/mp4", caption: "vídeo" } }), ME, download)!.files).toMatchObject([{ type: "video" }]);
    expect(whatsappMessage(wa({ ptvMessage: { mimetype: "video/mp4" } }), ME, download)!.files).toMatchObject([{ type: "video" }]);
  });

  it("声明的大小超过上限：不下载，说太大", async () => {
    let asked = 0;
    const m = whatsappMessage(wa({ documentMessage: { fileName: "filme.mkv", fileLength: 51 * 1024 * 1024 } }), ME, async () => (asked++, Buffer.alloc(0)))!;
    await expect(m.files[0].download()).rejects.toThrow(/50/);
    expect(asked).toBe(0);
  });

  it("引用带上原文（引用机器人的回复时去掉名字那行和标记）；位置写成地图链接；贴纸、名片、投票说明不支持", () => {
    const quoted = wa({ extendedTextMessage: { text: "e depois?", contextInfo: { quotedMessage: { extendedTextMessage: { text: `*Ana*\n${BOT_MARK}Relatório pronto` } } } } });
    expect(whatsappMessage(quoted, ME, noDownload)).toMatchObject({ text: "e depois?", quote: "Relatório pronto" });
    const plain = fromOther({ extendedTextMessage: { text: "sim", contextInfo: { quotedMessage: { conversation: "*Título*\ncorpo" } } } });
    expect(whatsappMessage(plain, ME, noDownload)?.quote).toBe("*Título*\ncorpo");
    expect(whatsappMessage(wa({ locationMessage: { degreesLatitude: -23.55, degreesLongitude: -46.63, name: "Praça da Sé", address: "São Paulo" } }), ME, noDownload)?.text).toBe("Praça da Sé, São Paulo\nhttps://maps.google.com/?q=-23.55,-46.63");
    expect(whatsappMessage(wa({ stickerMessage: {} }), ME, noDownload)).toMatchObject({ text: "", unsupported: "sticker" });
    expect(whatsappMessage(wa({ contactMessage: { displayName: "Zé" } }), ME, noDownload)?.unsupported).toBe("contact");
    expect(whatsappMessage(wa({ pollCreationMessageV3: { name: "?" } }), ME, noDownload)?.unsupported).toBe("poll");
  });

  it("时间戳是数字或 Long 都读得出", () => {
    expect(whatsappMessage(wa({ conversation: "a" }, {}, { messageTimestamp: { low: T0, high: 0, unsigned: true } }), ME, noDownload)?.at).toBe(T0);
    expect(whatsappMessage(wa({ conversation: "a" }, {}, { messageTimestamp: { toNumber: () => T0 + 1 } }), ME, noDownload)?.at).toBe(T0 + 1);
    expect(whatsappMessage(wa({ conversation: "a" }, {}, { messageTimestamp: undefined }), ME, noDownload)?.at).toBe(0);
  });
});

describe("发文件", () => {
  it("小的 JPG / PNG 当图片，小的 MP4 当视频，其余当文件（带文件名和格式）", () => {
    const data = Buffer.from("x");
    expect(fileContent(data, "foto.JPG")).toEqual({ image: data });
    expect(fileContent(data, "clip.mp4")).toEqual({ video: data });
    expect(fileContent(data, "relatório.pdf")).toEqual({ document: data, mimetype: "application/pdf", fileName: "relatório.pdf" });
    expect(fileContent(data, "dados.bin")).toEqual({ document: data, mimetype: "application/octet-stream", fileName: "dados.bin" });
    const big = Buffer.alloc(5 * 1024 * 1024 + 1);
    expect(fileContent(big, "grande.png")).toMatchObject({ mimetype: "image/png", fileName: "grande.png" });
  });
});

describe("传输层", () => {
  /** 连上的传输层 */
  async function online(opts: { label?: string; now?: () => number } = {}) {
    const w = world();
    const got: MessengerMessage[] = [];
    const states: Array<[string, string | undefined, boolean | undefined]> = [];
    const identities: WaIdentity[] = [];
    const t = new WhatsAppTransport({ authDir: dir(true), open: w.open, backoffMs: [5], selfLabel: () => opts.label ?? "Ana", onIdentity: (me) => identities.push(me), now: opts.now ?? (() => T0 * 1000) });
    await t.start((m) => got.push(m), (s, d, f) => states.push([s, d, f]));
    const c = await w.conn(0);
    c.emit("connection.update", { connection: "open" });
    return { ...w, t, c, got, states, identities };
  }

  it("没有扫过码：报告没关联，不去连", async () => {
    const w = world();
    const states: unknown[][] = [];
    const empty = dir(false);
    expect(hasWhatsAppSession(empty)).toBe(false);
    const t = new WhatsAppTransport({ authDir: empty, open: w.open });
    await t.start(() => {}, (...a) => states.push(a));
    expect(states).toHaveLength(1);
    expect(states[0][0]).toBe("error");
    expect(states[0][2]).toBe(true);
    expect(w.conns).toHaveLength(0);
    await expect(t.sendText(ME.jid, "x")).rejects.toThrow(PlatformError);
  });

  it("连上：报告在线和账号是谁；不靠改消息做流式", async () => {
    const { t, states, identities, c } = await online();
    expect(states.map((s) => s[0])).toEqual(["connecting", "connected"]);
    expect(identities).toEqual([ME]);
    expect(c.dir).toContain("amb-wa-");
    expect(t.noLiveEdit).toBe(true);
    await t.stop();
  });

  it("收消息：自己和别人的单聊交出去；自己发出去的回显跳过；重复的事件类型不认", async () => {
    const { t, c, got } = await online();
    c.emit("messages.upsert", { type: "notify", messages: [wa({ conversation: "oi" }), fromOther({ conversation: "olá" }), wa({ conversation: "para outro" }, { remoteJid: OTHER, id: "A2" })] });
    expect(got.map((m) => [m.chatId, m.text])).toEqual([[ME.jid, "oi"], [OTHER, "olá"]]);
    expect(got[0]).not.toHaveProperty("at");
    const id = await t.sendText(ME.jid, "resposta");
    c.emit("messages.upsert", { type: "notify", messages: [wa({ conversation: "resposta sem marca" }, { id })] });
    c.emit("messages.upsert", { type: "prepend", messages: [wa({ conversation: "histórico" }, { id: "H1" })] });
    // 读不了的那条跳过，后面的照常
    c.emit("messages.upsert", { type: "notify", messages: [null, wa({ conversation: "depois" }, { id: "A3" })] });
    expect(got.map((m) => m.text)).toEqual(["oi", "olá", "depois"]);
    await t.stop();
  });

  it("应用没开时积下的消息：24 小时内的补上，更早的不要", async () => {
    const { t, c, got } = await online();
    c.emit("messages.upsert", {
      type: "append",
      messages: [wa({ conversation: "ontem" }, { id: "O1" }, { messageTimestamp: T0 - 23 * 3600 }), wa({ conversation: "semana passada" }, { id: "O2" }, { messageTimestamp: T0 - 7 * 24 * 3600 })],
    });
    expect(got.map((m) => m.text)).toEqual(["ontem"]);
    await t.stop();
  });

  it("发消息：「给自己发消息」里带机器人的名字和标记，别人的对话原样；转成 WhatsApp 的格式", async () => {
    const { t, c } = await online({ label: "Ana *2*" });
    expect(await t.sendText(ME.jid, "**Pronto**, veja [aqui](https://x.test/a)")).toBe("OUT1");
    expect(c.sent[0]).toEqual({ jid: ME.jid, content: { text: `*Ana  2*\n${BOT_MARK}*Pronto*, veja aqui (https://x.test/a)` } });
    // 另一台关联了同一个号的 anymodel bot 收到它：不处理
    expect(whatsappMessage(wa({ conversation: c.sent[0].content.text }), ME, noDownload)).toBeUndefined();
    await t.sendText(OTHER, "**oi**");
    expect(c.sent[1]).toEqual({ jid: OTHER, content: { text: "*oi*" } });
    await t.editText(ME.jid, "OUT1", "novo");
    expect(c.sent[2].content).toEqual({ text: `*Ana  2*\n${BOT_MARK}novo`, edit: { remoteJid: ME.jid, fromMe: true, id: "OUT1" } });
    await t.typing(ME.jid);
    expect(c.presence).toEqual([{ type: "composing", jid: ME.jid }]);
    await t.stop();
  });

  it("没有机器人名字时只带标记", async () => {
    const { t, c } = await online({ label: "" });
    await t.sendText(ME.jid, "oi");
    expect(c.sent[0].content.text).toBe(`${BOT_MARK}oi`);
    await t.stop();
  });

  it("发文件：图片当图片，其余当文件", async () => {
    const { t, c } = await online();
    const d = dir(false);
    fs.writeFileSync(path.join(d, "a.png"), "png");
    fs.writeFileSync(path.join(d, "b.pdf"), "pdf");
    await t.sendFile(ME.jid, path.join(d, "a.png"), "gráfico.png");
    await t.sendFile(ME.jid, path.join(d, "b.pdf"), "relatório.pdf");
    expect(Object.keys(c.sent[0].content)).toEqual(["image"]);
    expect(c.sent[1].content).toMatchObject({ mimetype: "application/pdf", fileName: "relatório.pdf" });
    expect(c.sent[1].content.document.toString()).toBe("pdf");
    await t.stop();
  });

  it("发不出去：平台不收的不重试，连接问题算暂时的；没连着也算暂时的", async () => {
    const { t, c } = await online();
    c.failSend = boom(400, "bad request");
    await expect(t.sendText(OTHER, "x")).rejects.toMatchObject({ rejected: true });
    c.failSend = boom(428, "Connection Closed");
    await expect(t.sendText(OTHER, "x")).rejects.toMatchObject({ rejected: false });
    c.failSend = new Error("socket hang up");
    await expect(t.sendText(OTHER, "x")).rejects.toMatchObject({ rejected: false });
    await t.stop();
    await expect(t.sendText(OTHER, "x")).rejects.toMatchObject({ rejected: false, message: "whatsapp: not connected" });
    await expect(t.typing(OTHER)).rejects.toThrow(PlatformError);
  });

  it("平台让重连（515）：马上连，不算故障；断网：报错后过一会儿重连，连上恢复", async () => {
    const { t, c, conn, conns, states } = await online();
    c.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(515) } });
    const c2 = await conn(1);
    expect(c.ended).toBeGreaterThan(0);
    expect(states.filter((s) => s[0] === "error")).toHaveLength(0);
    c2.emit("connection.update", { connection: "open" });
    c2.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(428, "Connection Closed") } });
    expect(states.at(-1)).toEqual(["error", "Connection Closed", undefined]);
    const c3 = await conn(2);
    c3.emit("connection.update", { connection: "open" });
    expect(states.at(-1)![0]).toBe("connected");
    // 旧连接上迟到的事件不算数
    c2.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(401) } });
    c2.emit("messages.upsert", { type: "notify", messages: [wa({ conversation: "velho" })] });
    expect(states.at(-1)![0]).toBe("connected");
    expect(conns).toHaveLength(3);
    await t.stop();
  });

  it("手机上取消了关联（401）、账号被限制（403）、在别处打开（440）：提示一次，不再重连", async () => {
    for (const code of [401, 403, 440, 500]) {
      const { c, conns, states } = await online();
      c.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(code) } });
      expect(states.at(-1)![0]).toBe("error");
      expect(states.at(-1)![2]).toBe(true);
      expect(String(states.at(-1)![1]).length).toBeGreaterThan(4);
      await new Promise((r) => setTimeout(r, 30));
      expect(conns).toHaveLength(1);
    }
  });

  it("平台又给了二维码（登录态不认了）：当成没关联", async () => {
    const w = world();
    const states: unknown[][] = [];
    const t = new WhatsAppTransport({ authDir: dir(true), open: w.open, backoffMs: [5] });
    await t.start(() => {}, (...a) => states.push(a));
    (await w.conn(0)).emit("connection.update", { qr: "ref,key" });
    expect(states.at(-1)![0]).toBe("error");
    expect(states.at(-1)![2]).toBe(true);
    expect(w.conns[0].ended).toBeGreaterThan(0);
  });

  it("连不上（打不开连接）：过一会儿再试", async () => {
    let fail = true;
    const w = world();
    const open: WaOpen = async (d) => {
      if (fail) throw new Error("getaddrinfo ENOTFOUND web.whatsapp.com");
      return w.open(d);
    };
    const states: unknown[][] = [];
    const t = new WhatsAppTransport({ authDir: dir(true), open, backoffMs: [5] });
    await t.start(() => {}, (...a) => states.push(a));
    await until(() => states.some((s) => s[0] === "error"));
    expect(states.find((s) => s[0] === "error")![2]).toBeUndefined();
    fail = false;
    (await w.conn(0)).emit("connection.update", { connection: "open" });
    expect(states.at(-1)![0]).toBe("connected");
    await t.stop();
  });

  it("解除关联：告诉平台这台设备不用了；stop 只是断开", async () => {
    const a = await online();
    await a.t.stop();
    expect(a.c.loggedOut).toBe(0);
    expect(a.c.ended).toBeGreaterThan(0);
    const b = await online();
    await b.t.logout();
    expect(b.c.loggedOut).toBe(1);
    expect(b.c.ended).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(b.conns).toHaveLength(1);
  });

  it("回复：生成期间只显示正在输入，中间内容不发，写完发一条", async () => {
    const { t, c } = await online();
    const r = new MessengerReply(t, ME.jid, 1);
    await r.apply({ type: "typing", on: true });
    await r.apply({ type: "stream.start" });
    await r.apply({ type: "stream.update", text: "Pen" });
    await r.apply({ type: "interim", text: "Vou ver" });
    await new Promise((x) => setTimeout(x, 30));
    expect(c.sent).toHaveLength(0);
    expect(c.presence.length).toBeGreaterThan(0);
    await r.apply({ type: "stream.finish", text: "Pronto" });
    await r.apply({ type: "typing", on: false });
    expect(c.sent.map((s) => s.content.text)).toEqual([`*Ana*\n${BOT_MARK}Vou ver\n\nPronto`]);
    await t.stop();
  });
});

describe("扫码关联", () => {
  it("二维码跟着换；扫完平台让重连一次，连上才算成功；登录态写在给的目录里", async () => {
    const w = world();
    const d = path.join(dir(false), "login");
    const login = new WhatsAppLogin({ authDir: d, open: w.open, settleMs: 0, timeoutMs: 5000 });
    expect(login.snapshot.state).toBe("idle");
    const done = login.run();
    const c = await w.conn(0);
    expect(login.snapshot.state).toBe("fetching");
    c.emit("connection.update", { qr: "ref-1,noise,identity,adv" });
    await until(() => login.snapshot.state === "wait");
    const first = login.snapshot.qrDataUrl!;
    expect(first).toMatch(/^data:image\/png;base64,/);
    c.emit("connection.update", { qr: "ref-2,noise,identity,adv" });
    await until(() => login.snapshot.qrDataUrl !== first);
    c.emit("connection.update", { isNewLogin: true });
    expect(login.snapshot.state).toBe("scaned");
    c.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(515, "Stream Errored (restart required)") } });
    const c2 = await w.conn(1);
    expect(c.ended).toBeGreaterThan(0);
    expect(c.flushed).toBe(1);
    c2.emit("connection.update", { connection: "open" });
    expect(await done).toEqual(ME);
    expect(login.snapshot).toMatchObject({ state: "confirmed", qrDataUrl: undefined });
    expect(c2.flushed).toBe(1);
    expect(c2.ended).toBeGreaterThan(0);
    expect(c2.loggedOut).toBe(0);
    expect(w.conns.map((x) => x.dir)).toEqual([d, d]);
  });

  it("一轮二维码没人扫：换一轮；换了几轮还没人扫就算失败，写了一半的登录态删掉", async () => {
    const w = world();
    const d = path.join(dir(false), "login");
    const open: WaOpen = async (x) => {
      fs.mkdirSync(x, { recursive: true });
      fs.writeFileSync(path.join(x, "creds.json"), "{}");
      return w.open(x);
    };
    const login = new WhatsAppLogin({ authDir: d, open, settleMs: 0, timeoutMs: 5000 });
    const done = login.run();
    for (let i = 0; i < 4; i++) {
      const c = await w.conn(i);
      c.emit("connection.update", { qr: `ref-${i}` });
      c.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(408, "QR refs attempts ended") } });
      if (i < 3) await until(() => login.snapshot.refreshCount === i + 1);
    }
    expect(await done).toBeUndefined();
    expect(login.snapshot.state).toBe("failed");
    expect(login.snapshot.qrDataUrl).toBeUndefined();
    expect(fs.existsSync(d)).toBe(false);
    expect(w.conns).toHaveLength(4);
  });

  it("取消：断开、删掉登录态；之后迟到的事件不算数", async () => {
    const w = world();
    const d = path.join(dir(false), "login");
    const login = new WhatsAppLogin({ authDir: d, open: w.open, settleMs: 0, timeoutMs: 5000 });
    const done = login.run();
    const c = await w.conn(0);
    c.emit("connection.update", { qr: "ref" });
    await until(() => login.snapshot.state === "wait");
    login.cancel();
    expect(await done).toBeUndefined();
    expect(login.snapshot).toMatchObject({ state: "cancelled", qrDataUrl: undefined });
    expect(c.ended).toBeGreaterThan(0);
    c.emit("connection.update", { connection: "open" });
    expect(login.snapshot.state).toBe("cancelled");
    expect(fs.existsSync(d)).toBe(false);
  });

  it("还没扫就断了：算失败；扫完之后断一下：再连", async () => {
    const w = world();
    const login = new WhatsAppLogin({ authDir: path.join(dir(false), "login"), open: w.open, settleMs: 0, timeoutMs: 5000 });
    const done = login.run();
    (await w.conn(0)).emit("connection.update", { connection: "close", lastDisconnect: { error: boom(503, "Service Unavailable") } });
    expect(await done).toBeUndefined();
    expect(login.snapshot.state).toBe("failed");
    expect(login.snapshot.message).toContain("Service Unavailable");

    const w2 = world();
    const login2 = new WhatsAppLogin({ authDir: path.join(dir(false), "login"), open: w2.open, settleMs: 0, timeoutMs: 5000 });
    const done2 = login2.run();
    const c = await w2.conn(0);
    c.emit("connection.update", { isNewLogin: true });
    c.emit("connection.update", { connection: "close", lastDisconnect: { error: boom(428, "Connection Closed") } });
    (await w2.conn(1)).emit("connection.update", { connection: "open" });
    expect(await done2).toEqual(ME);
  });

  it("等太久：超时算失败", async () => {
    const w = world();
    const login = new WhatsAppLogin({ authDir: path.join(dir(false), "login"), open: w.open, settleMs: 0, timeoutMs: 60 });
    expect(await login.run()).toBeUndefined();
    expect(login.snapshot.state).toBe("failed");
    expect(w.conns[0].ended).toBeGreaterThan(0);
  });
});
