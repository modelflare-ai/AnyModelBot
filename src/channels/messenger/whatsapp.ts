/**
 * WhatsApp。个人号没有公开的机器人接口（Business API 要企业认证和公网回调，Meta 还限制通用 AI 助手用它），
 * 所以和 WhatsApp Web 一样：扫码把这台电脑关联成账号的一台设备，协议由 Baileys（MIT）实现，登录态只存在本机
 * <dataDir>/whatsapp/<账号>/。这不是官方支持的接法，WhatsApp 可能限制这样用的账号——界面在连接前写明。
 *
 * 和谁聊：关联的是用户自己的号，所以默认只认「给自己发消息」那个对话（主人 = 扫码的账号，core/access.ts）；
 * 别人发来的消息是发给用户本人的，不回、不登记（MessengerChannel.admit，由 app.ts 设）。群、动态、频道都不处理。
 *
 * 和 Telegram 等的差别：
 * - 不靠改消息做流式（noLiveEdit）：生成期间显示"正在输入"，写完发一条。
 * - 「给自己发消息」里机器人的回复和用户自己的话都算"我发的"：回复前面加一行机器人的名字，正文开头带一个看不见的标记；
 *   收到带标记的消息不处理（同一个号关联了两台 anymodel bot 时不会互相回个没完）。
 * - 不读、不存聊天记录（只处理连上之后的消息，和应用没开时积下的 24 小时内的），不标已读，不显示在线（手机上的新消息提醒照常）。
 * - 库只在连接时加载（import("baileys")），不用 WhatsApp 的人不受影响。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import QRCode from "qrcode";
import { logger } from "../../log.js";
import { t } from "../../i18n/index.js";
import { toWhatsAppText } from "./format.js";
import { MAX_FILE_BYTES, PlatformError, readForUpload, type MessengerFile, type MessengerMessage, type MessengerTransport, type StateFn } from "./transport.js";

const log = logger("whatsapp");
/** WhatsApp 一条消息能放六万多字；太长的读起来费劲，和其他平台切得差不多 */
const MAX_TEXT = 4000;
/** 图片、视频超过这个大小就当文件发（WhatsApp 对媒体消息的上限比文件小） */
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_VIDEO = 16 * 1024 * 1024;
const BACKOFF_MS = [2000, 5000, 15_000, 30_000, 60_000];
/** 应用没开时发来的消息，多久以内的还处理（和 Telegram 一样） */
const CATCH_UP_SECONDS = 24 * 3600;
/** 记住自己发出去的消息 id（平台把它们回显过来时跳过） */
const SENT_MEMORY = 500;
/** 机器人在「给自己发消息」里发的每条文字，正文开头都带它（看不见）：收到带它的消息就知道是机器人发的 */
export const BOT_MARK = "\u2063";
/** 机器人发的文字的开头：一行加粗的机器人名字（可以没有），接着是标记。标记不放在名字前面，免得影响那一行加粗 */
const BOT_HEADER = new RegExp(`^(?:\\*[^*\\n]+\\*\\n)?${BOT_MARK}`);

const LOGIN_TIMEOUT_MS = 8 * 60_000;
/** 一轮二维码（约两分半）过期后最多再换几轮 */
const MAX_QR_ROUNDS = 3;
/** 扫码成功、连上之后等这么久再断开：库在连上后还要写几样登录态 */
const SETTLE_MS = 2000;

// WhatsApp 关闭连接时给的原因（Baileys 的 DisconnectReason）
const CODE_LOGGED_OUT = 401;
const CODE_FORBIDDEN = 403;
const CODE_TIMED_OUT = 408;
const CODE_MISMATCH = 411;
const CODE_REPLACED = 440;
const CODE_BAD_SESSION = 500;
const CODE_RESTART = 515;

// ---------- 用到的那部分 Baileys 接口（测试用假的替换） ----------

export interface WaSocket {
  user?: { id?: string; lid?: string; name?: string } | null;
  ev: { on(event: string, fn: (arg: any) => void): void };
  sendMessage(jid: string, content: Record<string, unknown>, options?: Record<string, unknown>): Promise<{ key?: { id?: string | null } } | undefined>;
  sendPresenceUpdate(type: string, jid?: string): Promise<void>;
  logout(msg?: string): Promise<void>;
  end(error: Error | undefined): void;
}

export interface WaConnection {
  sock: WaSocket;
  /** 下载一条媒体消息的内容 */
  download(msg: unknown): Promise<Buffer>;
  /** 等登录态都写进磁盘 */
  flush(): Promise<void>;
}

export type WaOpen = (authDir: string) => Promise<WaConnection>;

/** 这个账号是谁：号码地址和匿名地址（LID）。WhatsApp 两种都会用来标对话 */
export interface WaIdentity {
  jid: string;
  lid: string;
  name: string;
}

// ---------- 地址 ----------

/** 5511999999999:12@s.whatsapp.net → 5511999999999@s.whatsapp.net（去掉设备号） */
export function bareJid(jid: string | null | undefined): string {
  const s = String(jid ?? "");
  const at = s.indexOf("@");
  if (at <= 0) return "";
  const user = s.slice(0, at).split(":")[0].split("_")[0];
  const server = s.slice(at + 1);
  return `${user}@${server === "c.us" ? "s.whatsapp.net" : server}`;
}

const isPhoneJid = (jid: string) => jid.endsWith("@s.whatsapp.net");
const isLidJid = (jid: string) => jid.endsWith("@lid");
/** 单聊的对方（号码或匿名地址）；群、动态、频道都不是 */
const isUserJid = (jid: string) => isPhoneJid(jid) || isLidJid(jid);

/** 界面上显示的号码：+5511999999999 */
export function phoneOf(jid: string): string {
  return isPhoneJid(jid) ? `+${jid.slice(0, jid.indexOf("@"))}` : "";
}

export function identityOf(user: WaSocket["user"]): WaIdentity | undefined {
  const jid = bareJid(user?.id);
  if (!isPhoneJid(jid)) return undefined;
  return { jid, lid: bareJid(user?.lid), name: String(user?.name ?? "") };
}

// ---------- 收到的消息 ----------

/** 阅后即焚、限时消息、带说明的文件这些外面包了一层，剥到真正的内容 */
function unwrap(message: any): any {
  let m = message;
  for (let i = 0; i < 5 && m; i++) {
    const inner =
      m.ephemeralMessage?.message ??
      m.viewOnceMessage?.message ??
      m.viewOnceMessageV2?.message ??
      m.viewOnceMessageV2Extension?.message ??
      m.documentWithCaptionMessage?.message ??
      m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

const textOf = (c: any): string => String(c?.conversation ?? c?.extendedTextMessage?.text ?? c?.imageMessage?.caption ?? c?.videoMessage?.caption ?? c?.documentMessage?.caption ?? "");

const seconds = (v: any): number => Number(typeof v === "object" && v ? (typeof v.toNumber === "function" ? v.toNumber() : v.low) : v) || 0;

/** 位置消息：写成地图链接（模型和人都看得懂） */
function locationText(loc: any): string {
  const lat = Number(loc?.degreesLatitude);
  const lng = Number(loc?.degreesLongitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return "";
  const place = [loc.name, loc.address].filter(Boolean).join(", ");
  return `${place ? place + "\n" : ""}https://maps.google.com/?q=${lat},${lng}`;
}

/**
 * messages.upsert 里的一条 → 归一化。只留单聊里别人发来的，和「给自己发消息」里自己发的；
 * 自己发给别人的、群、动态、频道、撤回 / 改写 / 表情回应这类不是新消息的都返回 undefined。
 */
export function whatsappMessage(msg: any, me: WaIdentity, download: (msg: unknown) => Promise<Buffer>): (MessengerMessage & { at: number }) | undefined {
  const key = msg?.key;
  const remote = bareJid(key?.remoteJid);
  if (!key?.id || !isUserJid(remote) || msg.broadcast) return undefined;
  // 「给自己发消息」：对话地址就是自己（号码或匿名地址）。只看对话地址，不看 remoteJidAlt——那是发送者的另一个地址，
  // 自己发给别人的消息上它可能就是自己，拿它判断会把发给别人的话当成发给机器人的
  const self = remote === me.jid || (!!me.lid && remote === me.lid);
  // 自己发的只认「给自己发消息」；别人的对话里对方发的才算
  if (!!key.fromMe !== self) return undefined;
  const c = unwrap(msg.message);
  if (!c || c.protocolMessage || c.reactionMessage || c.pollUpdateMessage || c.keepInChatMessage) return undefined;

  const files: MessengerFile[] = [];
  const media = (type: MessengerFile["type"], m: any, name?: string) => {
    files.push({
      type,
      ...(name ? { name } : {}),
      ...(m?.mimetype ? { mime: String(m.mimetype) } : {}),
      download: async () => {
        const size = seconds(m?.fileLength);
        if (size > MAX_FILE_BYTES) throw new Error(t("channel.too_large", { size: (size / 1048576).toFixed(1), max: Math.round(MAX_FILE_BYTES / 1048576) }));
        return download(msg);
      },
    });
  };
  if (c.imageMessage) media("image", c.imageMessage);
  if (c.videoMessage) media("video", c.videoMessage);
  if (c.ptvMessage) media("video", c.ptvMessage);
  if (c.documentMessage) media("file", c.documentMessage, String(c.documentMessage.fileName || c.documentMessage.title || "file"));
  // 按住说话的是语音（转成文字）；发来的音频文件当文件
  if (c.audioMessage) c.audioMessage.ptt ? media("voice", c.audioMessage) : media("file", c.audioMessage, `audio.${/mpeg|mp3/.test(String(c.audioMessage.mimetype)) ? "mp3" : /mp4|m4a|aac/.test(String(c.audioMessage.mimetype)) ? "m4a" : "ogg"}`);

  const location = locationText(c.locationMessage ?? c.liveLocationMessage);
  const text = [textOf(c), location].filter(Boolean).join("\n");
  const unsupported = c.stickerMessage ? "sticker" : c.contactMessage || c.contactsArrayMessage ? "contact" : c.pollCreationMessage || c.pollCreationMessageV2 || c.pollCreationMessageV3 ? "poll" : undefined;
  if (!text && !files.length && !unsupported) return undefined;
  // 机器人自己发的（另一台关联了同一个号的 anymodel bot）
  if (self && BOT_HEADER.test(text)) return undefined;

  const ctx = c.extendedTextMessage?.contextInfo ?? c.imageMessage?.contextInfo ?? c.videoMessage?.contextInfo ?? c.documentMessage?.contextInfo ?? c.audioMessage?.contextInfo;
  // 引用的是机器人的回复：去掉名字那一行和标记，剩下的才是它当时说的话（任务结果靠引用的原文来认）
  const quote = textOf(unwrap(ctx?.quotedMessage)).replace(BOT_HEADER, "");
  // 对方用匿名地址（LID）发来、平台同时给了号码时，用号码当对话 id：同一个人不会因为地址换了变成两个对话
  // （到这里要么是自己的对话，要么是对方发来的：对方发来的消息上，发送者的另一个地址就是这个对话的）
  const alt = bareJid(key.remoteJidAlt);
  const chatId = self ? me.jid : isLidJid(remote) && isPhoneJid(alt) ? alt : remote;
  const name = String(msg.pushName ?? "");
  return {
    id: `${chatId}:${key.id}`,
    chatId,
    dm: true,
    senderId: chatId,
    ...(name ? { senderName: name } : {}),
    text,
    files,
    ...(quote ? { quote } : {}),
    ...(unsupported ? { unsupported } : {}),
    at: seconds(msg.messageTimestamp),
  };
}

// ---------- 发文件 ----------

const DOC_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".zip": "application/zip",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

/** 一个本地文件 → 发消息用的内容：小的 JPG / PNG 当图片，小的 MP4 当视频，其余当文件（带文件名） */
export function fileContent(data: Buffer, name: string): Record<string, unknown> {
  const ext = path.extname(name).toLowerCase();
  if ((ext === ".jpg" || ext === ".jpeg" || ext === ".png") && data.length <= MAX_IMAGE) return { image: data };
  if (ext === ".mp4" && data.length <= MAX_VIDEO) return { video: data };
  return { document: data, mimetype: DOC_MIME[ext] ?? "application/octet-stream", fileName: name };
}

// ---------- 连接 ----------

/** 关闭原因的状态码（Baileys 用 Boom 包着：error.output.statusCode） */
export function closeCode(error: unknown): number {
  const e = error as { output?: { statusCode?: number }; statusCode?: number } | undefined;
  return Number(e?.output?.statusCode ?? e?.statusCode ?? 0) || 0;
}

/** 关了就不会自己好的原因：给用户的一句话；其余（断网、超时、服务端重启）返回 undefined，接着重连 */
function fatalReason(code: number): string | undefined {
  if (code === CODE_LOGGED_OUT) return t("channel.wa_logged_out");
  if (code === CODE_FORBIDDEN) return t("channel.wa_restricted");
  if (code === CODE_REPLACED) return t("channel.wa_replaced");
  if (code === CODE_BAD_SESSION || code === CODE_MISMATCH) return t("channel.wa_bad_session");
  return undefined;
}

/** 这个目录里有没有扫过码的登录态 */
export function hasWhatsAppSession(authDir: string): boolean {
  try {
    return !!JSON.parse(fs.readFileSync(path.join(authDir, "creds.json"), "utf8"))?.me?.id;
  } catch {
    return false;
  }
}

/** Baileys 要一个 pino 那样的日志器：它的 info 很啰嗦，只留警告以上的，写进应用日志 */
function baileysLogger(): any {
  const l = logger("whatsapp.lib");
  const text = (obj: unknown, msg?: string) => (typeof obj === "string" ? obj : msg || "");
  const meta = (obj: unknown) => {
    const e = (obj as { err?: Error; error?: Error; trace?: string } | undefined) ?? {};
    const m = e.err?.message ?? e.error?.message ?? e.trace;
    return m ? { message: String(m).slice(0, 200) } : undefined;
  };
  const self: any = {
    level: "warn",
    child: () => self,
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: (obj: unknown, msg?: string) => l.warn(text(obj, msg) || "warning", meta(obj)),
    error: (obj: unknown, msg?: string) => l.warn(text(obj, msg) || "error", meta(obj)),
  };
  return self;
}

/** 真的连 WhatsApp：这时才加载 Baileys */
export const openBaileys: WaOpen = async (authDir) => {
  const b = await import("baileys");
  const { state, saveCreds } = await b.useMultiFileAuthState(authDir);
  // WhatsApp 会拒绝太旧的客户端版本号：取网页版当前的，取不到用库里带的
  const latest = await b.fetchLatestWaWebVersion({}).catch(() => undefined);
  const lib = baileysLogger();
  const sock = b.makeWASocket({
    auth: { creds: state.creds, keys: b.makeCacheableSignalKeyStore(state.keys, lib) },
    ...(latest?.isLatest ? { version: latest.version } : {}),
    logger: lib,
    browser: b.Browsers.appropriate("Chrome"),
    // 显示在线的话手机就不再提醒新消息了
    markOnlineOnConnect: false,
    // 完整的聊天记录不要。刚关联时平台给的那份近期记录照库的默认收下：库靠它对上号码和匿名地址（LID），
    // 全关掉会话会不稳定（库自己的警告）。那份记录走另一个事件（messaging-history.set），我们不读也不存
    syncFullHistory: false,
    // 自己发出去的消息不用再回显给自己
    emitOwnEvents: false,
    generateHighQualityLinkPreview: false,
  });
  let saving: Promise<void> = Promise.resolve();
  sock.ev.on("creds.update", () => {
    saving = saving.then(() => saveCreds()).catch((e) => log.warn("saving the login state failed", { message: (e as Error).message }));
  });
  return {
    sock: sock as unknown as WaSocket,
    download: (msg) => b.downloadMediaMessage(msg as never, "buffer", {}, { logger: lib, reuploadRequest: sock.updateMediaMessage }) as Promise<Buffer>,
    flush: () => saving,
  };
};

export interface WhatsAppOptions {
  /** 登录态目录（扫码时写好的） */
  authDir: string;
  /** 「给自己发消息」里，回复前面那一行写谁的名字（这个对话现在归哪个机器人）；不给就不加 */
  selfLabel?: () => string;
  /** 连上后知道了账号是谁（号码、匿名地址）：App 存下来，判断主人用 */
  onIdentity?: (me: WaIdentity) => void;
  /** 测试用：替换真实连接 */
  open?: WaOpen;
  backoffMs?: readonly number[];
  now?: () => number;
}

export class WhatsAppTransport implements MessengerTransport {
  readonly id = "whatsapp" as const;
  readonly maxText = MAX_TEXT;
  readonly noLiveEdit = true;
  private running = false;
  private conn: WaConnection | undefined;
  private me: WaIdentity | undefined;
  private online = false;
  private failures = 0;
  private timer: NodeJS.Timeout | undefined;
  private onMessage: ((m: MessengerMessage) => void) | undefined;
  private onState: StateFn = () => {};
  private sent: string[] = [];
  /** 这次启动的时间（秒）：更早的消息只在 24 小时内的才补 */
  private since = 0;

  constructor(private o: WhatsAppOptions) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  async start(onMessage: (m: MessengerMessage) => void, onState: StateFn): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.onMessage = onMessage;
    this.onState = onState;
    this.since = Math.floor(this.now() / 1000);
    if (!hasWhatsAppSession(this.o.authDir)) return this.fail(t("channel.wa_not_linked"));
    void this.connect();
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    this.drop();
  }

  /** 解除关联（手机上「已关联的设备」里这一台会消失）；没连着就只是断开 */
  async logout(): Promise<void> {
    const sock = this.online ? this.conn?.sock : undefined;
    this.running = false;
    clearTimeout(this.timer);
    await sock?.logout().catch((e) => log.warn("logout failed", { message: (e as Error).message.slice(0, 200) }));
    this.drop();
  }

  private drop(): void {
    const conn = this.conn;
    this.conn = undefined;
    this.online = false;
    try {
      conn?.sock.end(undefined);
    } catch {
      /* 已经关了 */
    }
  }

  /** 不会自己好：报告一次，不再重连，等用户重新扫码 */
  private fail(detail: string): void {
    this.running = false;
    clearTimeout(this.timer);
    this.drop();
    this.onState("error", detail, true);
  }

  private retry(message: string): void {
    this.drop();
    if (!this.running) return;
    this.onState("error", message);
    const backoff = this.o.backoffMs ?? BACKOFF_MS;
    const wait = backoff[Math.min(this.failures++, backoff.length - 1)];
    log.warn("connection lost, will reconnect", { inMs: wait, message: message.slice(0, 200) });
    this.timer = setTimeout(() => void this.connect(), wait);
    this.timer.unref?.();
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    this.onState("connecting");
    let conn: WaConnection;
    try {
      conn = await (this.o.open ?? openBaileys)(this.o.authDir);
    } catch (e) {
      return this.retry((e as Error).message);
    }
    if (!this.running) {
      conn.sock.end(undefined);
      return;
    }
    this.conn = conn;
    conn.sock.ev.on("connection.update", (u) => this.onConnection(conn, u));
    conn.sock.ev.on("messages.upsert", (u) => this.onUpsert(conn, u));
  }

  private onConnection(conn: WaConnection, u: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } }): void {
    if (conn !== this.conn || !this.running) return;
    // 平台给了二维码：这份登录态不认了（没扫过码，或者被清掉了）
    if (u.qr) return this.fail(t("channel.wa_not_linked"));
    if (u.connection === "open") {
      const me = identityOf(conn.sock.user);
      if (!me) return this.fail(t("channel.wa_bad_session"));
      this.me = me;
      this.online = true;
      this.failures = 0;
      this.o.onIdentity?.(me);
      this.onState("connected");
      return;
    }
    if (u.connection !== "close") return;
    const code = closeCode(u.lastDisconnect?.error);
    const fatal = fatalReason(code);
    if (fatal) return this.fail(fatal);
    // 平台让重连（刚配对完、服务端换机器）：马上连，不算故障
    if (code === CODE_RESTART) {
      this.drop();
      void this.connect();
      return;
    }
    this.retry(String((u.lastDisconnect?.error as Error | undefined)?.message ?? `closed (${code})`));
  }

  private onUpsert(conn: WaConnection, u: { messages?: unknown[]; type?: string }): void {
    if (conn !== this.conn || !this.me) return;
    // notify = 刚收到的；append = 离线时积下的。更早的聊天记录不走这个事件
    if (u.type !== "notify" && u.type !== "append") return;
    const oldest = this.since - CATCH_UP_SECONDS;
    for (const raw of u.messages ?? []) {
      const id = (raw as { key?: { id?: string } })?.key?.id;
      if (id && this.sent.includes(id)) continue;
      let m: ReturnType<typeof whatsappMessage>;
      try {
        m = whatsappMessage(raw, this.me, (x) => conn.download(x));
      } catch (e) {
        log.warn("couldn't read a message", { message: (e as Error).message.slice(0, 200) });
        continue;
      }
      if (!m || (m.at && m.at < oldest)) continue;
      const { at: _at, ...message } = m;
      this.onMessage?.(message);
    }
  }

  private live(): WaSocket {
    const sock = this.online ? this.conn?.sock : undefined;
    // 没连着：过一会儿可能就好了，出站队列会重试
    if (!sock) throw new PlatformError("whatsapp: not connected");
    return sock;
  }

  private async send(chatId: string, content: Record<string, unknown>): Promise<string> {
    const sock = this.live();
    let r: Awaited<ReturnType<WaSocket["sendMessage"]>>;
    try {
      r = await sock.sendMessage(chatId, content);
    } catch (e) {
      const code = closeCode(e);
      // 4xx：平台不收（号码不存在、内容不对），重试也没用；其余当成暂时的
      throw new PlatformError(`whatsapp send: ${(e as Error).message}`, code >= 400 && code < 500 && code !== 408 && code !== 428 && code !== 429);
    }
    const id = String(r?.key?.id ?? "");
    if (id) {
      this.sent.push(id);
      if (this.sent.length > SENT_MEMORY) this.sent.splice(0, this.sent.length - SENT_MEMORY);
    }
    return id;
  }

  /** 「给自己发消息」里：开头加机器人的名字和标记；别人的对话里对方本来就知道是谁发的，原样 */
  private decorate(chatId: string, body: string): string {
    if (chatId !== this.me?.jid) return body;
    const label = this.o.selfLabel?.().replace(/[*\n]/g, " ").trim();
    return `${label ? `*${label}*\n` : ""}${BOT_MARK}${body}`;
  }

  async sendText(chatId: string, text: string): Promise<string> {
    return this.send(chatId, { text: this.decorate(chatId, toWhatsAppText(text)) });
  }

  /** 流式不改消息（noLiveEdit），这里只在别处要改一条已发的消息时用 */
  async editText(chatId: string, messageId: string, text: string): Promise<void> {
    await this.send(chatId, { text: this.decorate(chatId, toWhatsAppText(text)), edit: { remoteJid: chatId, fromMe: true, id: messageId } });
  }

  async sendFile(chatId: string, filePath: string, name: string): Promise<void> {
    await this.send(chatId, fileContent(await readForUpload(filePath), name));
  }

  async typing(chatId: string): Promise<void> {
    await this.live().sendPresenceUpdate("composing", chatId);
  }
}

// ---------- 扫码关联 ----------

export type WaLoginState = "idle" | "fetching" | "wait" | "scaned" | "confirmed" | "failed" | "cancelled";

export interface WaLoginSnapshot {
  state: WaLoginState;
  message: string;
  qrDataUrl?: string;
  refreshCount: number;
}

type RoundEnd = { kind: "open"; me: WaIdentity } | { kind: "restart" } | { kind: "expired" } | { kind: "closed"; code: number; message: string };

/**
 * 扫码把这台电脑关联成一台设备。二维码每隔几十秒换一张（界面跟着换），一轮用完再开一轮；
 * 手机扫完后平台会断开让重连一次，重连上了才算成功。成功返回账号是谁，登录态已经写在 authDir 里。
 */
export class WhatsAppLogin {
  snapshot: WaLoginSnapshot = { state: "idle", message: "", refreshCount: 0 };
  private aborted = false;
  private conn: WaConnection | undefined;
  private wake: (() => void) | undefined;

  constructor(
    private o: {
      /** 全新的目录：开始时清空，失败或取消时删掉 */
      authDir: string;
      open?: WaOpen;
      printTerminal?: boolean;
      timeoutMs?: number;
      settleMs?: number;
    },
  ) {}

  private set(patch: Partial<WaLoginSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
  }

  cancel(): void {
    if (this.aborted) return;
    this.aborted = true;
    if (!["confirmed", "failed"].includes(this.snapshot.state)) this.set({ state: "cancelled", message: t("channel.login_cancelled"), qrDataUrl: undefined });
    this.close();
    this.wake?.();
  }

  private close(): void {
    const conn = this.conn;
    this.conn = undefined;
    try {
      conn?.sock.end(undefined);
    } catch {
      /* 已经关了 */
    }
  }

  private async showQr(content: string): Promise<void> {
    const qrDataUrl = await QRCode.toDataURL(content, { margin: 1, width: 320 });
    // 画好的时候可能已经扫了，或者这次关联已经结束（成功、失败、取消）：不能把状态改回"等扫码"
    if (this.aborted || !["fetching", "wait"].includes(this.snapshot.state)) return;
    if (this.o.printTerminal) {
      const qt = (await import("qrcode-terminal")).default;
      qt.generate(content, { small: true }, (s: string) => process.stdout.write(`\n${t("channel.wa_login_terminal_scan")}\n${s}\n`));
    }
    this.set({ state: "wait", message: t("channel.wa_login_wait"), qrDataUrl });
  }

  /** 一次连接：等到连上、平台让重连、二维码用完或连接断开 */
  private round(conn: WaConnection, deadline: number): Promise<RoundEnd | undefined> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (r: RoundEnd | undefined) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.wake = undefined;
        resolve(r);
      };
      const timer = setTimeout(() => finish(undefined), Math.max(0, deadline - Date.now()));
      this.wake = () => finish(undefined);
      conn.sock.ev.on("connection.update", (u: { connection?: string; qr?: string; isNewLogin?: boolean; lastDisconnect?: { error?: unknown } }) => {
        if (done || this.aborted) return;
        if (u.qr) void this.showQr(u.qr).catch((e) => log.warn("couldn't draw the QR code", { message: (e as Error).message }));
        if (u.isNewLogin) this.set({ state: "scaned", message: t("channel.wa_login_scanned") });
        if (u.connection === "open") {
          const me = identityOf(conn.sock.user);
          return finish(me ? { kind: "open", me } : { kind: "closed", code: CODE_BAD_SESSION, message: "no account id" });
        }
        if (u.connection !== "close") return;
        const code = closeCode(u.lastDisconnect?.error);
        if (code === CODE_RESTART) return finish({ kind: "restart" });
        // 还没扫就超时：这一轮二维码用完了
        if (code === CODE_TIMED_OUT && this.snapshot.state !== "scaned") return finish({ kind: "expired" });
        finish({ kind: "closed", code, message: String((u.lastDisconnect?.error as Error | undefined)?.message ?? `closed (${code})`) });
      });
    });
  }

  async run(): Promise<WaIdentity | undefined> {
    const deadline = Date.now() + (this.o.timeoutMs ?? LOGIN_TIMEOUT_MS);
    let rounds = 0;
    let retries = 0;
    try {
      await fsp.rm(this.o.authDir, { recursive: true, force: true });
      this.set({ state: "fetching", message: t("channel.login_fetching"), refreshCount: 0 });
      while (!this.aborted && Date.now() < deadline) {
        const conn = await (this.o.open ?? openBaileys)(this.o.authDir);
        if (this.aborted) {
          conn.sock.end(undefined);
          break;
        }
        this.conn = conn;
        const end = await this.round(conn, deadline);
        if (!end) break; // 取消或超时
        if (end.kind === "open") {
          // 连上后库还要写几样登录态；等它写完再断开，渠道随后用这份登录态自己连
          await new Promise((r) => setTimeout(r, this.o.settleMs ?? SETTLE_MS));
          await conn.flush();
          this.close();
          if (this.aborted) break;
          this.set({ state: "confirmed", message: t("channel.wa_login_confirmed"), qrDataUrl: undefined });
          log.info("whatsapp linked", { phone: phoneOf(end.me.jid).slice(0, 5) + "…" });
          return end.me;
        }
        await conn.flush();
        this.close();
        if (end.kind === "restart") continue;
        if (end.kind === "expired") {
          if (++rounds > MAX_QR_ROUNDS) {
            this.set({ state: "failed", message: t("channel.login_qr_expired_too_often"), qrDataUrl: undefined });
            return await this.cleanup();
          }
          this.set({ refreshCount: rounds, message: t("channel.login_qr_refreshing", { n: rounds, max: MAX_QR_ROUNDS }) });
          continue;
        }
        // 扫完之后断了一下（网络抖动）：再连两次；没扫就断、或平台明确拒绝：算失败
        const fatal = fatalReason(end.code);
        if (!fatal && this.snapshot.state === "scaned" && retries++ < 2) continue;
        this.set({ state: "failed", message: fatal ?? t("channel.login_failed", { message: end.message }), qrDataUrl: undefined });
        return await this.cleanup();
      }
      if (!this.aborted) this.set({ state: "failed", message: t("channel.login_timeout"), qrDataUrl: undefined });
      return await this.cleanup();
    } catch (e) {
      if (!this.aborted) this.set({ state: "failed", message: t("channel.login_failed", { message: (e as Error).message }), qrDataUrl: undefined });
      return await this.cleanup();
    }
  }

  /** 没成功：断开，删掉写了一半的登录态 */
  private async cleanup(): Promise<undefined> {
    this.close();
    await fsp.rm(this.o.authDir, { recursive: true, force: true }).catch(() => {});
    return undefined;
  }
}
