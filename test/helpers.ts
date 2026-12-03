import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { HistoryDenied, type FeishuMessageEvent, type FeishuTransport } from "../src/channels/feishu/transport.js";
import { PlatformError, type MessengerMessage, type MessengerTransport, type StateFn } from "../src/channels/messenger/transport.js";
import type { WaConnection, WaOpen } from "../src/channels/messenger/whatsapp.js";
import type { MessengerId } from "../src/core/types.js";

export async function listen(handler: http.RequestListener): Promise<{ url: string; port: number; close: () => Promise<void>; server: http.Server }> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    server,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

async function body(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const s = Buffer.concat(chunks).toString("utf8");
  return s ? JSON.parse(s) : {};
}

/** Anthropic 的 content 可以是字符串或内容块数组：取出文字 */
const textOf = (c: any): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b?.type === "text" ? b.text : "")).join("") : "");

/**
 * 模拟 Modelflare 的对话接口：/v1/models、流式 /v1/chat/completions，以及 Claude 用的 /v1/messages
 * （Anthropic 格式）。回声 + 模型名；calls[].api 记下走的是哪个接口。
 */
export async function mockOpenAI(opts: { models?: string[]; key?: string | string[]; reply?: (msgs: any[], model: string) => string; kinds?: Record<string, string> } = {}) {
  const models = opts.models ?? ["mock-a", "mock-b"];
  const keys = opts.key === undefined ? undefined : ([] as string[]).concat(opts.key);
  const calls: Array<{ model: string; messages: any[]; auth?: string; skill?: string; api: "chat" | "messages" }> = [];
  const stats = { aborted: 0 };
  const srv = await listen(async (req, res) => {
    if (keys && !keys.some((k) => req.headers.authorization === `Bearer ${k}`)) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "bad key" } }));
      return;
    }
    if (req.url?.endsWith("/models") && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ object: "list", data: models.map((id) => ({ id, object: "model", ...(opts.kinds?.[id] !== undefined ? { kind: opts.kinds[id] } : {}) })) }),
      );
      return;
    }
    if (req.url?.endsWith("/chat/completions") && req.method === "POST") {
      const b = await body(req);
      calls.push({ model: b.model, messages: b.messages, auth: req.headers.authorization, skill: req.headers["x-modelflare-skill"] as string | undefined, api: "chat" });
      const last = b.messages[b.messages.length - 1]?.content ?? "";
      const text = opts.reply ? opts.reply(b.messages, b.model) : `[${b.model}] 你说：${last}`;
      if (!b.stream) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { role: "assistant", content: text } }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const pieces = text.match(/.{1,4}/gsu) ?? [];
      let gone = false;
      res.on("close", () => {
        if (!res.writableEnded) (gone = true), stats.aborted++;
      });
      for (const p of pieces) {
        if (gone) return;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 2));
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    if (req.url?.split("?")[0].endsWith("/v1/messages") && req.method === "POST") {
      const b = await body(req);
      const messages = (b.messages ?? []).map((m: any) => ({ role: m.role, content: textOf(m.content) }));
      calls.push({ model: b.model, messages, auth: req.headers.authorization, skill: req.headers["x-modelflare-skill"] as string | undefined, api: "messages" });
      const text = opts.reply ? opts.reply(messages, b.model) : `[${b.model}] 你说：${messages.at(-1)?.content ?? ""}`;
      const usage = { input_tokens: 1, output_tokens: 1 };
      if (!b.stream) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({ id: "msg_mock", type: "message", role: "assistant", model: b.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev("message_start", { message: { id: "msg_mock", type: "message", role: "assistant", model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 } } });
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      for (const p of text.match(/.{1,4}/gsu) ?? []) ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: p } });
      ev("content_block_stop", { index: 0 });
      ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      ev("message_stop", {});
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  return {
    ...srv,
    calls,
    models,
    /** 流式回复中途被客户端断开的次数 */
    get aborted() {
      return stats.aborted;
    },
  };
}

/** 模拟 iLink：登录（wait→scaned→confirmed）、getupdates（队列）、sendmessage、getconfig、sendtyping、-14 */
export async function mockIlink() {
  const state = {
    statusSeq: ["wait", "scaned", "confirmed"] as string[],
    inbox: [] as any[],
    sent: [] as Array<{ to: string; text: string; contextToken?: string; item?: any }>,
    /** 与 sent 一一对应：每条消息的 client_id（出站队列给的是固定的） */
    clientIds: [] as string[],
    /** sendmessage 回 HTTP 500（模拟网络/服务端故障）：sendDown 一直失败，failSend 失败接下来的 N 次 */
    sendDown: false,
    failSend: 0,
    sendFailures: 0,
    /** 假 CDN：encrypt_query_param → 密文（下载）；上传的密文也存这里 */
    cdn: new Map<string, Buffer>(),
    cdnDownloads: [] as string[],
    typing: [] as number[],
    expireNext: false,
    authSeen: [] as string[],
  };
  let base = "";
  const srv = await listen(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const json = (o: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (req.headers.authorization) state.authSeen.push(String(req.headers.authorization));
    if (u.pathname === "/c2c/download") {
      const q = u.searchParams.get("encrypted_query_param") ?? "";
      state.cdnDownloads.push(q);
      const b = state.cdn.get(q);
      return b ? res.writeHead(200, { "content-type": "application/octet-stream" }).end(b) : res.writeHead(400, { "x-error-message": "invalid encrypted_param" }).end();
    }
    if (u.pathname === "/c2c/upload") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const id = `down-${state.cdn.size + 1}`;
      state.cdn.set(id, Buffer.concat(chunks));
      return res.writeHead(200, { "x-encrypted-param": id }).end();
    }
    switch (u.pathname) {
      case "/ilink/bot/get_bot_qrcode":
        return json({ qrcode: "qr-1", qrcode_img_content: "https://liteapp.weixin.qq.com/q/mock?qrcode=qr-1" });
      case "/ilink/bot/get_qrcode_status": {
        const s = state.statusSeq.shift() ?? "wait";
        if (s === "confirmed") return json({ status: s, bot_token: "tok-secret-123", ilink_bot_id: "bot@im.bot", baseurl: base, ilink_user_id: "owner@im.wechat" });
        return json({ status: s });
      }
      case "/ilink/bot/getupdates": {
        const b = await body(req);
        if (state.expireNext) {
          state.expireNext = false;
          return json({ ret: -14, errcode: -14, errmsg: "session timeout" });
        }
        // 像真实 iLink 一样按游标投递：inbox 只追加，get_updates_buf = 已经拿到第几条；
        // 客户端没处理完就停了（游标没前进），下次拉取会再拿到同样的消息
        const from = Number(/^cur-(\d+)$/.exec(String(b.get_updates_buf ?? ""))?.[1] ?? 0);
        const deadline = Date.now() + 300;
        while (state.inbox.length <= from && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
        const msgs = state.inbox.slice(from);
        return json({ ret: 0, msgs, get_updates_buf: `cur-${from + msgs.length}` });
      }
      case "/ilink/bot/sendmessage": {
        const b = await body(req);
        if (state.sendDown || state.failSend > 0) {
          if (state.failSend > 0) state.failSend--;
          state.sendFailures++;
          return res.writeHead(500).end();
        }
        const item = b.msg.item_list[0];
        state.sent.push({ to: b.msg.to_user_id, text: item.text_item?.text ?? "", contextToken: b.msg.context_token, ...(item.text_item ? {} : { item }) });
        state.clientIds.push(b.msg.client_id);
        return json({ ret: 0 });
      }
      case "/ilink/bot/getuploadurl": {
        const b = await body(req);
        return json({ ret: 0, upload_param: `up-${b.filekey}` });
      }
      case "/ilink/bot/getconfig":
        await body(req);
        return json({ ret: 0, typing_ticket: "ticket-1" });
      case "/ilink/bot/sendtyping": {
        const b = await body(req);
        state.typing.push(b.status);
        return json({ ret: 0 });
      }
    }
    res.writeHead(404).end();
  });
  base = srv.url;
  let seq = 0;
  const pushItems = (from: string, items: any[], ctx = "ctx-1") =>
    state.inbox.push({ seq: ++seq, message_id: `m${seq}`, from_user_id: from, to_user_id: "bot@im.bot", create_time_ms: Date.now(), message_type: 1, message_state: 2, context_token: ctx, item_list: items });
  const push = (from: string, text: string, ctx = "ctx-1") => pushItems(from, [{ type: 1, text_item: { text } }], ctx);
  /** 像微信那样把明文用随机密钥加密放到假 CDN，返回图片条目（密钥放在 image_item.aeskey） */
  const imageItem = (plain: Buffer) => {
    const key = crypto.randomBytes(16);
    const c = crypto.createCipheriv("aes-128-ecb", key, null);
    const q = `img+${crypto.randomBytes(4).toString("hex")}/=`;
    state.cdn.set(q, Buffer.concat([c.update(plain), c.final()]));
    return { type: 2, image_item: { aeskey: key.toString("hex"), media: { encrypt_query_param: q, aes_key: key.toString("base64"), encrypt_type: 1 } } };
  };
  /** 文件条目：aes_key 是十六进制密钥字符串的 base64（与微信一致） */
  const fileItem = (plain: Buffer, name: string) => {
    const key = crypto.randomBytes(16);
    const c = crypto.createCipheriv("aes-128-ecb", key, null);
    const q = `file+${crypto.randomBytes(4).toString("hex")}/=`;
    state.cdn.set(q, Buffer.concat([c.update(plain), c.final()]));
    return { type: 4, file_item: { file_name: name, len: String(plain.length), media: { encrypt_query_param: q, aes_key: Buffer.from(key.toString("hex")).toString("base64"), encrypt_type: 1 } } };
  };
  return { ...srv, state, push, pushItems, imageItem, fileItem, cdnBase: `${srv.url}/c2c` };
}

/** 假飞书传输层：记录全部调用 */
export class FakeFeishu implements FeishuTransport {
  calls: Array<{ op: string; args: unknown[] }> = [];
  cards = new Map<string, string>();
  finished = new Set<string>();
  texts: string[] = [];
  failCreate = false;
  failFinish = false;
  onMessage: ((ev: FeishuMessageEvent) => void) | undefined;
  private onState: ((s: "connecting" | "connected" | "error", d?: string) => void) | undefined;
  private n = 0;
  async start(onMessage: (ev: FeishuMessageEvent) => void, onState: (s: "connecting" | "connected" | "error", d?: string) => void) {
    this.onMessage = onMessage;
    this.onState = onState;
    onState("connected");
  }
  /** 断线重连（长连接又连上了） */
  reconnect() {
    this.onState?.("connecting", "reconnecting");
    this.onState?.("connected", "reconnected");
  }
  /** 会话历史（离线补消息）：chatId → 消息（senderType 默认 user）；denyHistory 时像没开权限一样抛 HistoryDenied */
  history = new Map<string, Array<FeishuMessageEvent & { senderType?: string }>>();
  denyHistory = false;
  listed: Array<{ chatId: string; since: number; limit: number; chatType: string }> = [];
  async listMessages(chatId: string, o: { since: number; limit: number; chatType: string }) {
    this.listed.push({ chatId, ...o });
    if (this.denyHistory) throw new HistoryDenied("im.message.list denied: code=99991672 msg=Access denied. One of the following scopes is required");
    return (this.history.get(chatId) ?? [])
      .filter((m) => (m.senderType ?? "user") === "user" && m.createTime > o.since)
      .sort((a, b) => a.createTime - b.createTime)
      .slice(-o.limit)
      .map(({ senderType: _s, ...m }) => ({ ...m, chatType: o.chatType }));
  }
  async stop() {}
  async createStreamingCard(initial: string) {
    this.calls.push({ op: "create", args: [initial] });
    if (this.failCreate) throw new Error("cardkit denied");
    const id = `card${++this.n}`;
    this.cards.set(id, initial);
    return id;
  }
  async sendCardReply(to: string, cardId: string) {
    this.calls.push({ op: "reply", args: [to, cardId] });
  }
  async updateCardText(cardId: string, el: string, text: string, seq: number) {
    this.calls.push({ op: "update", args: [cardId, el, text, seq] });
    this.cards.set(cardId, text);
  }
  async finishCard(cardId: string, seq: number) {
    this.calls.push({ op: "finish", args: [cardId, seq] });
    if (this.failFinish) throw new Error("finish failed");
    this.finished.add(cardId);
  }
  async replyText(to: string, text: string, uuid?: string) {
    this.calls.push({ op: "text", args: [to, text, uuid] });
    this.texts.push(text);
  }
  /** 主动发到会话（使用请求通知、余额提醒） */
  notices: Array<{ chatId: string; text: string; uuid?: string }> = [];
  async sendText(chatId: string, text: string, uuid?: string) {
    this.calls.push({ op: "send", args: [chatId, text, uuid] });
    this.notices.push({ chatId, text, uuid });
  }
}

export function feishuEvent(text: string, opts: Partial<FeishuMessageEvent> = {}): FeishuMessageEvent {
  return {
    messageId: opts.messageId ?? `om_${Math.random().toString(36).slice(2)}`,
    chatId: opts.chatId ?? "oc_chat1",
    chatType: opts.chatType ?? "p2p",
    messageType: opts.messageType ?? "text",
    content: opts.content ?? JSON.stringify({ text }),
    senderOpenId: opts.senderOpenId ?? "ou_user1",
    mentions: opts.mentions ?? [],
    createTime: opts.createTime ?? Date.now(),
    ...(opts.rootId ? { rootId: opts.rootId } : {}),
    ...(opts.parentId ? { parentId: opts.parentId } : {}),
  };
}

export async function until(fn: () => boolean | Promise<boolean>, ms = 5000, step = 20): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, step));
  }
  throw new Error("until: timeout");
}

// —— Modelflare 账户（OIDC + connected-app）——

async function readForm(req: http.IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const c of req) body += c;
  return new URLSearchParams(body);
}
export async function readJson(req: http.IncomingMessage): Promise<any> {
  let body = "";
  for await (const c of req) body += c;
  return body ? JSON.parse(body) : {};
}

/** 模拟 Modelflare：发现文档、授权码 + PKCE（公共客户端）、refresh 轮换、撤销、connected-app 接口 */
export async function mockModelflare() {
  const s = {
    pending: new Map<string, { challenge: string; redirect: string }>(),
    refresh: new Set<string>(),
    access: new Set<string>(),
    revoked: [] as string[],
    tokenForms: [] as Record<string, string>[],
    keys: [] as Array<{ id: number; name: string; limit_usd: number | null; used_usd: number; created_at: number; routing_strategy?: string }>,
    /** 服务端怎么对待 Key 的 routing_strategy：echo = 支持（存下并回显，没设过的按均衡），ignore = 不认也不报错，reject = 400 */
    routing: "ignore" as "echo" | "ignore" | "reject",
    /** 收到的 Key 请求（签发、修改）和请求体 */
    keyWrites: [] as Array<{ method: string; id?: number; body: Record<string, unknown> }>,
    balance: 12.5,
    /** /account 里的 bot 字段：undefined = 不返回（旧版服务端），null = 返回 null，其他原样放进去 */
    bot: undefined as unknown,
    /** /account 返回 500（读余额失败） */
    accountFail: false,
    revokeAll: false,
    /** GET /api-keys 被请求的次数 */
    keyLists: 0,
    /** 设了就在令牌响应里带 ID Token（sub = 它） */
    subject: "" as string,
    /** 存下的需求与反馈（schema 2 的请求体，按提交 ID 幂等：同 ID 同载荷不重复建单） */
    feedback: [] as Array<Record<string, unknown>>,
    /** 收到的 POST /feedback 次数（含重放、失败） */
    feedbackPosts: 0,
    /** 工单服务版本：v2 = 有能力接口和 schema 2；v1 = 旧版（能力接口 404） */
    feedbackServer: "v2" as "v1" | "v2",
    /** 能力接口里当前身份已有的账号邮箱；空串 = 没有 */
    feedbackEmail: "ada@example.com",
    /**
     * 接下来几次 POST /feedback 怎么回（按顺序取，用完按正常处理）：
     * 429 当天次数用完 · html200 返回网页 · 500 · 202 处理中 · hang 不回（让客户端超时）·
     * store-then-hang 先入库再不回（建单后断网）· badurl 回执里的工单地址不是官方地址
     */
    feedbackNext: [] as Array<"429" | "html200" | "500" | "202" | "hang" | "store-then-hang" | "badurl">,
    /** 充值与订阅（/api/connected-app/billing/*）：false = 旧版服务端，这组接口 404 */
    billingServer: true,
    billingInfo: {
      enable_stripe_topup: true,
      pay_methods: [{ name: "Stripe", type: "stripe", min_topup: 5 }],
      stripe_min_topup: 5,
      max_topup: 10000,
      amount_options: [10, 50, 100],
      bonus_amounts: { "50": 2.5, "100": 10 },
      recovery_bonus_percent: 0,
      stripe_payment_methods: [{ type: "card", name: "Card" }, { type: "alipay", name: "Alipay" }, { type: "wechat_pay", name: "WeChat Pay" }, { type: "more", name: "More methods" }, { type: "crypto", name: "Crypto" }],
      stripe_local_payment_methods: [{ type: "pix", name: "Pix" }],
      stripe_subscription_payment_methods: [{ type: "card", name: "Card" }, { type: "cashapp", name: "Cash App Pay" }],
      stripe_fixed_term_subscription_payment_methods: [{ type: "wechat_pay", name: "WeChat Pay" }],
      crypto_payment_provider: "nowpayments",
      stripe_invoice_enabled: true,
      enable_payment_coupon: true,
      enable_redemption: true,
      billing_denomination_version: 3,
      quota_per_unit: 500000,
    } as Record<string, unknown>,
    billingPlans: [
      { plan: { id: 7, title: "Pro", price_amount: 20, currency: "USD", duration_unit: "month", duration_value: 1, quota_reset_period: "never", max_purchase_per_user: 0, stripe_price_id: "price_pro" }, quota_per_period: 12500000, entitlement_amount: 12500000, entitlement_fixed: true, bot_balance_bonus: 2500000 },
    ] as unknown[],
    /** 本人的订阅（subscriptions 是生效中的） */
    billingSelf: { subscriptions: [] as unknown[], all_subscriptions: [] as unknown[] },
    /** 订单：订单号 → 状态和下单时的请求体 */
    billingOrders: new Map<string, { status: string; body: Record<string, unknown>; key: string }>(),
    /** 下单接口返回的结账链接（测试不安全的链接时改它） */
    billingPayLink: "https://checkout.stripe.com/c/pay/cs_test_1",
    /** 收到的充值请求：方法、路径、请求体、X-Interface-Language */
    billingRequests: [] as Array<{ method: string; path: string; body: Record<string, unknown>; lang: string }>,
  };
  let base = "";
  let n = 0;
  // Key 的 id 和服务端一样只增不减：删掉一把后新签发的不会和它重号
  let keySeq = 0;
  const keyOut = ({ routing_strategy, ...k }: (typeof s.keys)[number]) => ({
    ...k,
    ...(s.routing === "echo" ? { routing_strategy: routing_strategy ?? "balanced" } : {}),
    key_tail: `sk-key-${k.id}`.slice(-4),
    status: "enabled",
    unlimited: k.limit_usd === null,
    remain_usd: k.limit_usd,
  });
  const rejectRouting = (b: Record<string, unknown>) => s.routing === "reject" && "routing_strategy" in b;
  const issue = (res: http.ServerResponse) => {
    const access = `at-${++n}`;
    const refresh = `rt-${n}`;
    s.access.add(access);
    s.refresh.add(refresh);
    // scope 含 openid：带一个 ID Token（只用到载荷里的 sub）
    const idToken = s.subject ? `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub: s.subject })).toString("base64url")}.` : undefined;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 900, scope: "account api_keys offline_access openid profile", ...(idToken ? { id_token: idToken } : {}) }));
  };
  const oauthError = (res: http.ServerResponse, code: string) => res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: code }));
  const srv = await listen(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const json = (o: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (u.pathname === "/.well-known/openid-configuration") {
      return json({ issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, revocation_endpoint: `${base}/oauth/revoke` });
    }
    if (u.pathname === "/oauth/token" && req.method === "POST") {
      const f = Object.fromEntries(await readForm(req));
      s.tokenForms.push(f);
      if (f.client_id !== "anymodel-bot" || f.client_secret) return json({ error: "invalid_client" }, 401);
      if (f.grant_type === "authorization_code") {
        const p = s.pending.get(f.code);
        s.pending.delete(f.code);
        if (!p || p.redirect !== f.redirect_uri) return oauthError(res, "invalid_grant");
        const challenge = crypto.createHash("sha256").update(f.code_verifier ?? "").digest("base64url");
        if (challenge !== p.challenge) return oauthError(res, "invalid_grant");
        return issue(res);
      }
      if (f.grant_type === "refresh_token") {
        if (s.revokeAll || !s.refresh.delete(f.refresh_token)) return oauthError(res, "invalid_grant");
        return issue(res);
      }
      return oauthError(res, "unsupported_grant_type");
    }
    if (u.pathname === "/oauth/revoke" && req.method === "POST") {
      const f = await readForm(req);
      s.revoked.push(f.get("token") ?? "");
      s.refresh.delete(f.get("token") ?? "");
      s.keys = [];
      return res.writeHead(200).end();
    }
    if (u.pathname.startsWith("/api/connected-app/")) {
      const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (s.revokeAll || !s.access.has(token)) return json({ error: "invalid_token" }, 401);
      const p = u.pathname.slice("/api/connected-app".length);
      const receipt = (b: Record<string, unknown>, replayed: boolean, url = "") => {
        const id = 40 + s.feedback.indexOf(b) + 1;
        const topic = b.ticket_type === "use_case" ? "suggestion" : b.ticket_type;
        return { schema_version: 2, stored_schema_version: 2, client_submission_id: b.client_submission_id, status: "created", ticket_id: id, topic, support_url: url || `https://modelflare.dev/support-tickets?ticket_id=${id}`, replayed };
      };
      if (p === "/feedback/capabilities" && req.method === "GET") {
        if (s.feedbackServer === "v1") return res.writeHead(404).end();
        return json({ success: true, data: {
          supported_schema_versions: [1, 2],
          features: { structured_fields: true, idempotency: true, submission_lookup: true },
          limits: { description_min: 10, input_max: 4000, body_max: 7800, daily_limit: 3 },
          contact_policy_version: "2026-11-19",
          contact_identity: { email_available: !!s.feedbackEmail, identity_revision: `rev-${s.feedbackEmail || "none"}`, ...(s.feedbackEmail ? { email: s.feedbackEmail } : {}) },
        } });
      }
      const lookup = p.match(/^\/feedback\/submissions\/([^/]+)$/);
      if (lookup && req.method === "GET") {
        const found = s.feedback.find((f) => f.client_submission_id === lookup[1]);
        return json({ success: true, data: found ? receipt(found, true) : { schema_version: 2, stored_schema_version: 2, client_submission_id: lookup[1], status: "not_found" } });
      }
      if (p === "/feedback" && req.method === "POST") {
        s.feedbackPosts++;
        const mode = s.feedbackNext.shift();
        const b = await readJson(req);
        if (mode === "429") return json({ success: false, code: "DAILY_TICKET_LIMIT", message_key: "feedback.daily_limit" }, 429);
        if (mode === "html200") return res.writeHead(200, { "content-type": "text/html" }).end("<html><body>ok</body></html>");
        if (mode === "500") return json({ success: false, message: "boom" }, 500);
        if (mode === "202") return json({ success: true, data: { status: "processing" } }, 202);
        if (mode === "hang") return void setTimeout(() => res.destroy(), 400);
        const existing = s.feedback.find((f) => f.client_submission_id === b.client_submission_id);
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(b)) return json({ success: false, code: "SUBMISSION_CONFLICT", field: "client_submission_id" }, 409);
          return json({ success: true, data: receipt(existing, true) });
        }
        const c = b.contact as { consent?: boolean; channel?: string; identity_revision?: string } | undefined;
        if (c?.consent && c.channel === "account_email" && c.identity_revision !== `rev-${s.feedbackEmail || "none"}`) return json({ success: false, code: "CONTACT_IDENTITY_CHANGED", field: "contact.identity_revision" }, 409);
        s.feedback.push(b);
        if (mode === "store-then-hang") return void setTimeout(() => res.destroy(), 400);
        return json({ success: true, data: receipt(b, false, mode === "badurl" ? "https://modelflare.dev.example.com/support-tickets?ticket_id=1" : "") }, 201);
      }
      if (p.startsWith("/billing/")) {
        if (!s.billingServer) return res.writeHead(404).end("Invalid URL");
        const b = req.method === "POST" ? await readJson(req) : {};
        const bp = p.slice("/billing".length);
        s.billingRequests.push({ method: req.method ?? "GET", path: bp + u.search, body: b, lang: String(req.headers["x-interface-language"] ?? "") });
        const fail = (message: string, code = "") => json({ success: false, message, ...(code ? { code } : {}) });
        if (bp === "/topup/info") return json({ success: true, data: s.billingInfo });
        if (bp === "/subscription/plans") return json({ success: true, data: s.billingPlans });
        if (bp === "/subscription/self") return json({ success: true, data: s.billingSelf });
        if (bp === "/payments/amount" || bp === "/payments/pay") {
          if (b.billing_denomination_version !== s.billingInfo.billing_denomination_version) return fail("充值规则已更新，请刷新后重试", "billing_denomination_changed");
          if (bp === "/payments/amount") {
            const base = Number(b.amount);
            const discount = b.coupon_code === "SAVE5" ? 5 : 0;
            const fee = b.need_invoice ? 3 : 0;
            if (b.coupon_code && !discount) return fail("优惠券无效");
            return json({ success: true, data: { amount: (base - discount + fee).toFixed(2), base_amount: base.toFixed(2), invoice_fee: fee.toFixed(2), currency: "usd", coupon_applied: discount > 0, coupon_discount_amount: discount.toFixed(2) } });
          }
          // 同一个幂等键：同一笔订单
          const existing = [...s.billingOrders].find(([, o]) => o.key === b.idempotency_key);
          const id = existing?.[0] ?? `T${s.billingOrders.size + 1}`;
          if (!existing) s.billingOrders.set(id, { status: "pending", body: b, key: String(b.idempotency_key) });
          // 微信支付走旧信封、返回二维码内容
          if (b.stripe_payment_method === "wechat_pay") return json({ message: "success", data: { order_id: id, payment_flow: "wechat_qr", qr_code_data: "weixin://wxpay/bizpayurl?pr=abc" } });
          return json({ success: true, data: { order_id: id, provider: "stripe", pay_link: s.billingPayLink, payment_flow: "checkout", status: "pending", purpose: "wallet_topup" } });
        }
        if (bp === "/payments/resume") {
          const pending = [...s.billingOrders].find(([, o]) => o.status === "pending");
          return json({ success: true, data: pending ? { order_id: pending[0], provider: "stripe", pay_link: s.billingPayLink, payment_flow: "checkout", purpose: "wallet_topup" } : null });
        }
        const st = bp.match(/^\/topup\/status\/([^/]+)$/);
        if (st) {
          const o = s.billingOrders.get(decodeURIComponent(st[1]));
          return o ? json({ success: true, data: { trade_no: st[1], status: o.status } }) : fail("订单不存在");
        }
        const cancel = bp.match(/^\/payments\/([^/]+)\/cancel$/);
        if (cancel) {
          const o = s.billingOrders.get(decodeURIComponent(cancel[1]));
          if (!o) return fail("订单不存在");
          if (o.status === "pending") o.status = "expired";
          return json({ success: true, data: { order_id: cancel[1], status: o.status } });
        }
        if (bp === "/redeem") {
          if (b.key !== "GOOD-CODE") return fail("兑换码无效");
          s.balance += 10;
          return json({ success: true, message: "", data: 5000000 });
        }
        if (bp.startsWith("/subscription/quote")) {
          const active = s.billingSelf.subscriptions.length > 0;
          return json({ success: true, data: { mode: active ? "upgrade" : "purchase", target_price: "20.00", upgrade_credit: "0.00", amount_due: u.searchParams.get("coupon_code") === "SAVE5" ? "15.00" : "20.00", currency: "USD", auto_renew: true, can_pay_with_stripe: true, can_pay_with_fixed_term: true, coupon_applied: u.searchParams.get("coupon_code") === "SAVE5", coupon_discount: "5.00" } });
        }
        if (bp === "/subscription/pay") {
          // 已有订阅：connected-app 只能买新的
          if (s.billingSelf.subscriptions.length > 0) return fail("已有生效中的订阅", "subscription_change_on_web");
          const id = `S${s.billingOrders.size + 1}`;
          s.billingOrders.set(id, { status: "pending", body: b, key: "" });
          return json({ message: "success", data: { pay_link: "https://checkout.stripe.com/c/pay/cs_sub_1", order_id: id, payment_flow: "checkout" } });
        }
        return res.writeHead(404).end();
      }
      if (p === "/account" && s.accountFail) return json({ success: false, message: "account unavailable" }, 500);
      if (p === "/account") return json({ success: true, data: { display_name: "Ada", username: "ada", group: "default", balance_usd: s.balance, used_usd: 3, billed_to_enterprise: false, quota_per_unit: 500000, ...(s.bot !== undefined ? { bot: s.bot } : {}) } });
      if (p === "/api-keys" && req.method === "POST") {
        const b = await readJson(req);
        s.keyWrites.push({ method: "POST", body: b });
        if (rejectRouting(b)) return json({ success: false, message: "unknown field: routing_strategy" }, 400);
        const k = { id: ++keySeq, name: b.name, limit_usd: b.limit_usd ?? null, used_usd: 0, created_at: Math.floor(Date.now() / 1000), ...(s.routing === "echo" && b.routing_strategy ? { routing_strategy: b.routing_strategy } : {}) };
        s.keys.push(k);
        return json({ success: true, data: { ...keyOut(k), key: `sk-key-${k.id}` } });
      }
      if (p === "/api-keys" && req.method === "GET") {
        s.keyLists++;
        return json({ success: true, data: s.keys.map(keyOut) });
      }
      const m = p.match(/^\/api-keys\/(\d+)$/);
      if (m && req.method === "PATCH") {
        const k = s.keys.find((x) => x.id === Number(m[1]));
        const b = await readJson(req);
        s.keyWrites.push({ method: "PATCH", id: Number(m[1]), body: b });
        if (!k) return json({ success: false, message: "not found" }, 404);
        if (rejectRouting(b)) return json({ success: false, message: "unknown field: routing_strategy" }, 400);
        if ("limit_usd" in b) k.limit_usd = b.limit_usd;
        if (s.routing === "echo" && b.routing_strategy) k.routing_strategy = b.routing_strategy;
        return json({ success: true, data: keyOut(k) });
      }
      if (m && req.method === "DELETE") {
        s.keys = s.keys.filter((x) => x.id !== Number(m[1]));
        return json({ success: true });
      }
    }
    res.writeHead(404).end();
  });
  base = srv.url;
  return { ...srv, s };
}

/** 模拟浏览器：用户在授权页同意后，Modelflare 把授权码带回本机回调地址 */
export function callbackLink(mf: Awaited<ReturnType<typeof mockModelflare>>, loginUrl: string): string {
  const u = new URL(loginUrl);
  const code = `code-${crypto.randomUUID()}`;
  const redirect = u.searchParams.get("redirect_uri")!;
  mf.s.pending.set(code, { challenge: u.searchParams.get("code_challenge")!, redirect });
  return `${redirect}?code=${code}&state=${encodeURIComponent(u.searchParams.get("state")!)}`;
}

export async function approveInBrowser(mf: Awaited<ReturnType<typeof mockModelflare>>, loginUrl: string): Promise<Response> {
  return fetch(callbackLink(mf, loginUrl));
}

/** 假的 Telegram / Slack / Discord 传输层：记下发出去的和改过的消息，按需让某一步失败 */
export class FakeMessenger implements MessengerTransport {
  readonly maxText: number;
  sent: Array<{ chatId: string; text: string; id: string }> = [];
  edits: Array<{ chatId: string; id: string; text: string }> = [];
  files: Array<{ chatId: string; name: string }> = [];
  typed = 0;
  started = 0;
  stopped = 0;
  /** verify 时抛这个（凭据被拒） */
  rejectVerify: string | undefined;
  failEdit: Error | undefined;
  onMessage: ((m: MessengerMessage) => void) | undefined;
  onState: StateFn | undefined;
  private n = 0;
  constructor(
    readonly id: MessengerId = "telegram",
    maxText = 4000,
  ) {
    this.maxText = maxText;
  }
  async verify() {
    if (this.rejectVerify) throw new PlatformError(this.rejectVerify, true);
    return { name: "@fake_bot" };
  }
  async start(onMessage: (m: MessengerMessage) => void, onState: StateFn) {
    this.started++;
    this.onMessage = onMessage;
    this.onState = onState;
    onState("connected");
  }
  async stop() {
    this.stopped++;
  }
  async sendText(chatId: string, text: string) {
    const id = String(++this.n);
    this.sent.push({ chatId, text, id });
    return id;
  }
  async editText(chatId: string, id: string, text: string) {
    if (this.failEdit) throw this.failEdit;
    this.edits.push({ chatId, id, text });
  }
  async sendFile(chatId: string, _path: string, name: string) {
    this.files.push({ chatId, name });
  }
  async typing() {
    this.typed++;
  }
  /** 对方看到的最后一句：发出去的那条，或它改写后的样子 */
  lastShown(chatId: string): string | undefined {
    const last = this.sent.filter((s) => s.chatId === chatId).at(-1);
    return last && (this.edits.filter((e) => e.id === last.id).at(-1)?.text ?? last.text);
  }
}

/** 假的 WhatsApp 连接（替换 Baileys）：记下发出去的，连接事件和收到的消息由测试自己触发 */
export class FakeWaConnection {
  handlers = new Map<string, Array<(arg: any) => void>>();
  sent: Array<{ jid: string; content: any }> = [];
  presence: Array<{ type: string; jid?: string }> = [];
  loggedOut = 0;
  ended = 0;
  flushed = 0;
  downloads: unknown[] = [];
  /** 发消息时抛这个 */
  failSend: Error | undefined;
  /** 下载媒体时返回这个 */
  media = Buffer.from("media");
  user: { id?: string; lid?: string; name?: string } | undefined;
  readonly conn: WaConnection;
  private n = 0;
  constructor(
    /** 这条连接用的登录态目录 */
    readonly dir: string,
    user?: { id?: string; lid?: string; name?: string },
  ) {
    this.user = user;
    const me = this;
    this.conn = {
      sock: {
        get user() {
          return me.user;
        },
        ev: { on: (event, fn) => void me.handlers.set(event, [...(me.handlers.get(event) ?? []), fn]) },
        sendMessage: async (jid, content) => {
          if (me.failSend) throw me.failSend;
          me.sent.push({ jid, content });
          return { key: { id: `OUT${++me.n}` } };
        },
        sendPresenceUpdate: async (type, jid) => void me.presence.push({ type, jid }),
        logout: async () => void me.loggedOut++,
        end: () => void me.ended++,
      },
      download: async (msg) => {
        me.downloads.push(msg);
        return me.media;
      },
      flush: async () => void me.flushed++,
    };
  }
  emit(event: string, arg: unknown): void {
    for (const fn of this.handlers.get(event) ?? []) fn(arg);
  }
  /** 使用方已经挂好了连接事件 */
  ready(): boolean {
    return this.handlers.has("connection.update");
  }
}

/** 假的 WhatsApp：每次打开连接得到一条 FakeWaConnection，按打开的顺序放在 conns 里 */
export function fakeWhatsApp(user?: { id?: string; lid?: string; name?: string }) {
  const conns: FakeWaConnection[] = [];
  const open: WaOpen = async (dir) => {
    const c = new FakeWaConnection(dir, user);
    conns.push(c);
    return c.conn;
  };
  /** 等第 n 条连接挂好事件 */
  const conn = async (n: number) => {
    await until(() => !!conns[n]?.ready());
    return conns[n];
  };
  return { conns, open, conn };
}

/** 一条假的单聊消息 */
export function messengerEvent(text: string, opts: Partial<MessengerMessage> = {}): MessengerMessage {
  return { id: crypto.randomUUID(), chatId: "chat_1", dm: true, senderId: "user_1", senderName: "Ann", text, files: [], ...opts };
}

/** 用例里起的、没配令牌的管理界面启动时生成的令牌（test/setup.ts 记下的）；没有时是空串 */
export function uiToken(base: string): string {
  return (globalThis as { __ambTestUiTokens?: Map<string, string> }).__ambTestUiTokens?.get(new URL(base).origin) ?? "";
}

/**
 * 浏览器用例：管理界面要带访问令牌。像真实用户打开过一次 /?token=<令牌> 之后那样，先给这个页面的浏览器种下 Cookie。
 * page 是 Playwright 的 Page（这里不引 playwright 的类型：没装浏览器的环境也要能加载这个文件）。
 */
export async function signIn(page: { context(): { addCookies(cookies: Array<{ name: string; value: string; url: string }>): Promise<void> } }, base: string): Promise<void> {
  const token = uiToken(base);
  if (token) await page.context().addCookies([{ name: "amb_token", value: token, url: new URL(base).origin }]);
}
