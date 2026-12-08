/**
 * 应用里的充值与订阅（src/account/billing.ts、src/web/routes/billing.ts）：
 * 两种响应信封、支付方式的顺序和限制（和 Modelflare 充值页一致）、结账目标的校验，
 * 以及本机接口经账户连到模拟的 Modelflare：报价、下单（幂等、结账页由本机打开）、订单状态、关闭订单、兑换码、订阅。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listen, mockModelflare, approveInBrowser } from "./helpers.js";
import { AccountManager, type AccountHooks } from "../src/account/manager.js";
import { AccountVault } from "../src/account/vault.js";
import { ApiError, type RawApiResponse } from "../src/account/client.js";
import { billingOverview, billingReply, checkoutSession, type BillingAccount } from "../src/account/billing.js";
import { billingRoutes } from "../src/web/routes/billing.js";
import { HttpError, send, type WebContext } from "../src/web/http.js";
import { Store } from "../src/store/db.js";
import { lang } from "../src/i18n/index.js";

const raw = (json: unknown, status = 200): RawApiResponse => ({ status, isJson: true, json });
/** 只回 /topup/info 的账户：套餐、订阅读不到（按没有处理） */
const fixed = (info: Record<string, unknown>): BillingAccount => ({
  billingCall: async (_m, p) => (p === "/topup/info" ? raw({ success: true, data: info }) : raw({ success: false, message: "nope" })),
});

describe("充值接口的回执", () => {
  it("两种信封都认：success:true 或旧的 message:\"success\"；失败说明优先取 data 里的字符串，机器码原样带上", () => {
    expect(billingReply(raw({ success: true, data: { a: 1 } }))).toMatchObject({ ok: true, data: { a: 1 } });
    expect(billingReply(raw({ message: "success", data: { a: 2 } }))).toMatchObject({ ok: true, data: { a: 2 } });
    expect(billingReply(raw({ message: "error", data: "卡暂时不能用" }))).toMatchObject({ ok: false, message: "卡暂时不能用" });
    expect(billingReply(raw({ success: false, message: "规则变了", code: "billing_denomination_changed" }))).toMatchObject({ ok: false, message: "规则变了", code: "billing_denomination_changed" });
    // HTTP 失败时即使体里写了 success 也不算成功；不是 JSON 的没有说明
    expect(billingReply(raw({ success: true }, 500)).ok).toBe(false);
    expect(billingReply({ status: 502, isJson: false, json: undefined })).toMatchObject({ ok: false, message: "" });
  });
});

describe("支付方式（和 Modelflare 充值页同一套规则）", () => {
  const base = {
    enable_stripe_topup: true,
    pay_methods: [{ name: "Stripe", type: "stripe", min_topup: 5 }],
    stripe_min_topup: 5,
    stripe_payment_methods: [{ type: "card", name: "Card" }, { type: "alipay", name: "Alipay" }, { type: "more", name: "More methods" }, { type: "crypto", name: "Crypto" }],
    stripe_local_payment_methods: [{ type: "pix", name: "Pix" }, { type: "upi", name: "UPI" }],
    crypto_payment_provider: "nowpayments",
    crypto_bonus_percent: 3,
    billing_denomination_version: 2,
  };

  it("加密货币排第一；本地支付方式排在「更多方式」之前；加密货币由 NOWPayments 收款，不能开发票、用优惠码", async () => {
    const o = await billingOverview(fixed(base));
    expect(o.topup!.methods.map((m) => m.type)).toEqual(["crypto", "card", "alipay", "pix", "upi", "more"]);
    const crypto = o.topup!.methods.find((m) => m.type === "crypto")!;
    expect(crypto).toMatchObject({ provider: "nowpayments", options: false });
    // 加密货币多送的百分比照服务端给的；不是 NOWPayments 收款时不送
    expect(o.topup!.cryptoPercent).toBe(3);
    const stripeCrypto = await billingOverview(fixed({ ...base, crypto_payment_provider: "" }));
    expect(stripeCrypto.topup!.cryptoPercent).toBe(0);
    expect(o.topup!.methods.find((m) => m.type === "pix")).toMatchObject({ provider: "stripe", options: true, min: 5 });
    // 套餐、订阅读不到不影响充值
    expect(o).toMatchObject({ available: true, plans: [], subscription: null });
  });

  it("服务端指定银行卡走 Paddle 时：银行卡换成那一项、排在加密货币之后，价格不含税，也不能开发票", async () => {
    const o = await billingOverview(fixed({ ...base, card_payment_providers: ["paddle"] }));
    expect(o.topup!.methods.map((m) => m.id)).toEqual(["stripe-crypto", "wallet-card", "stripe-alipay", "stripe-pix", "stripe-upi", "stripe-more"]);
    expect(o.topup!.methods[1]).toMatchObject({ type: "card", provider: "paddle", taxExclusive: true, options: false });
    // 列了支付商清单但为空：不提供银行卡
    const none = await billingOverview(fixed({ ...base, card_payment_providers: [] }));
    expect(none.topup!.methods.some((m) => m.type === "card")).toBe(false);
  });

  it("Stripe 停用时只剩加密货币，本地支付方式也不出现", async () => {
    const o = await billingOverview(fixed({ ...base, enable_stripe_topup: false }));
    expect(o.topup!.methods.map((m) => m.type)).toEqual(["crypto"]);
  });

  it("没配档位时用默认档位里不低于最低金额的；赠送档位、最高金额、版本号都带上", async () => {
    const o = await billingOverview(fixed({ ...base, stripe_min_topup: 80, bonus_amounts: '{"100":10,"50":2.5}', max_topup: 0 }));
    expect(o.topup).toMatchObject({ min: 80, max: 100_000, presets: [100, 200, 500, 1000], tiers: [[50, 2.5], [100, 10]], version: 2 });
  });

  it("订阅：银行卡这类自动续费，支付宝、微信支付是一次性付款；Cash App 只给美元套餐；按网页的顺序排", async () => {
    const o = await billingOverview(fixed({
      ...base,
      stripe_subscription_payment_methods: [{ type: "cashapp", name: "Cash App Pay" }, { type: "card", name: "Card" }, { type: "alipay", name: "Alipay" }],
      stripe_fixed_term_subscription_payment_methods: [{ type: "wechat_pay", name: "WeChat Pay" }, { type: "alipay", name: "Alipay" }],
    }));
    expect(o.subscriptionMethods.map((m) => [m.type, m.oneTime, m.usdOnly])).toEqual([["card", false, false], ["alipay", true, false], ["wechat_pay", true, false], ["cashapp", false, true]]);
  });

  it("旧版服务端没有这组接口（404）：不可用，界面改为去网页", async () => {
    const o = await billingOverview({ billingCall: async () => ({ status: 404, isJson: false, json: undefined }) });
    expect(o.available).toBe(false);
  });
});

describe("结账目标", () => {
  const issuer = "https://modelflare.dev";
  it("结账页只认 https 链接，或和登录地址同源的页面；带账号密码的链接不认", async () => {
    expect(await checkoutSession({ order_id: "T1", pay_link: "https://checkout.stripe.com/c/pay/x" }, issuer)).toMatchObject({ tradeNo: "T1", url: "https://checkout.stripe.com/c/pay/x", status: "pending", provider: "stripe" });
    expect(await checkoutSession({ order_id: "T2", provider: "paddle", pay_link: "http://127.0.0.1:3000/paddle-checkout?_ptxn=1" }, "http://127.0.0.1:3000")).toMatchObject({ provider: "paddle", url: "http://127.0.0.1:3000/paddle-checkout?_ptxn=1" });
    for (const link of ["http://evil.example/pay", "javascript:alert(1)", "https://user:pw@checkout.stripe.com/x", ""]) {
      await expect(checkoutSession({ order_id: "T3", pay_link: link }, issuer)).rejects.toBeInstanceOf(ApiError);
    }
  });

  it("微信支付的二维码内容在本机画成图片；已到账的订单不需要结账页；没有订单号就是没有订单", async () => {
    const qr = await checkoutSession({ order_id: "T4", payment_flow: "wechat_qr", qr_code_data: "weixin://wxpay/bizpayurl?pr=abc" }, issuer);
    expect(qr?.qr).toMatch(/^data:image\/png;base64,/);
    expect(qr?.url).toBeUndefined();
    expect(await checkoutSession({ order_id: "T5", status: "success" }, issuer)).toEqual({ tradeNo: "T5", provider: "stripe", purpose: "topup", status: "success" });
    expect(await checkoutSession(null, issuer)).toBeNull();
    expect(await checkoutSession({}, issuer)).toBeNull();
  });
});

describe("本机接口：应用里的充值与订阅", () => {
  let mf: Awaited<ReturnType<typeof mockModelflare>>;
  let dir: string;
  let manager: AccountManager;
  let web: Awaited<ReturnType<typeof listen>>;
  let opened: string[];
  const hooks = (): AccountHooks => ({
    connectKey: async () => {},
    disconnect: async () => {},
    setBotKey: async () => {},
    removeBotKey: async () => {},
    sharedKeyTail: () => "",
    sharedKeyRejected: async () => false,
    alert: () => {},
  });
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${web.url}/amb/api/account/billing${p}`, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json()) as any };
  };

  beforeEach(async () => {
    mf = await mockModelflare();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-billing-"));
    manager = new AccountManager({ issuer: mf.url, vault: AccountVault.at(dir), store: new Store(":memory:"), hooks: hooks(), alerts: () => ({ lowBalanceUsd: 5, push: false }), hostname: "test-pc" });
    manager.init();
    const url = await manager.startLogin();
    await approveInBrowser(mf, url);
    for (let i = 0; i < 200 && manager.status().state !== "signed_in"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(manager.status().state).toBe("signed_in");
    opened = [];
    // 和 server.ts 一样的外壳：只挂充值路由，HttpError 回 { error }
    const ctx = { app: { magpie: {}, account: manager, desktop: { openExternal: (u: string) => void opened.push(u) } } } as unknown as WebContext;
    const route = billingRoutes(ctx);
    web = await listen((req, res) => {
      const url = new URL(req.url!, "http://x");
      const p = url.pathname.slice("/amb/api".length);
      const seg = p.split("/").filter(Boolean);
      route(req, res, url, seg, p, req.method || "GET")
        .then((r) => r === false && send(res, 404, { error: "not found" }))
        .catch((e) => send(res, e instanceof HttpError ? e.status : 500, { error: (e as Error).message }));
    });
  });
  afterEach(async () => {
    await web.close();
    await mf.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("读取配置：档位、支付方式、套餐（额度按美元）、充值页地址；请求带上应用语言", async () => {
    const r = await call("GET", "");
    expect(r.status).toBe(200);
    expect(r.body.available).toBe(true);
    expect(r.body.topup).toMatchObject({ version: 3, min: 5, max: 10000, presets: [10, 50, 100], invoice: true, coupon: true, redeem: true });
    expect(r.body.topup.methods.map((m: { type: string }) => m.type)).toEqual(["crypto", "card", "alipay", "wechat_pay", "pix", "more"]);
    expect(r.body.plans).toEqual([expect.objectContaining({ id: 7, title: "Pro", price: 20, credits: 25, botBonus: 5, checkout: true, bought: 0 })]);
    expect(r.body.subscription).toBeNull();
    expect(r.body.webUrl).toContain("utm_campaign=amb_topup");
    expect(mf.s.billingRequests.every((q) => q.lang === lang())).toBe(true);
  });

  it("报价：发票、优惠码按服务端算；档位规则变了回 billing_denomination_changed，界面据此重新读取", async () => {
    const q = await call("POST", "/quote", { amount: 100, method: "card", version: 3, invoice: true, coupon: "SAVE5", recoveryPercent: 0 });
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ pay: 98, base: 100, invoiceFee: 3, currency: "USD", couponApplied: true, couponDiscount: 5 });
    expect(mf.s.billingRequests.at(-1)!.body).toMatchObject({ amount: 100, payment_method: "stripe", stripe_payment_method: "card", need_invoice: true, coupon_code: "SAVE5", billing_denomination_version: 3 });

    const stale = await call("POST", "/quote", { amount: 100, method: "card", version: 2 });
    expect(stale.status).toBe(400);
    expect(stale.body).toMatchObject({ error: "充值规则已更新，请刷新后重试", code: "billing_denomination_changed" });
    const bad = await call("POST", "/quote", { amount: 12.5, method: "card", version: 3 });
    expect(bad.status).toBe(400);
  });

  it("下单：本机打开结账页；同一个幂等键不会建两笔；查到到账后余额跟着刷新", async () => {
    const order = { amount: 50, method: "card", version: 3, invoice: false, coupon: "", recoveryPercent: 0, idempotencyKey: "k-0123456789abcdef" };
    const first = await call("POST", "/pay", order);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ tradeNo: "T1", provider: "stripe", purpose: "topup", status: "pending", url: "https://checkout.stripe.com/c/pay/cs_test_1", opened: true });
    expect(opened).toEqual(["https://checkout.stripe.com/c/pay/cs_test_1"]);
    expect(mf.s.billingRequests.at(-1)!.body).toMatchObject({ idempotency_key: "k-0123456789abcdef", amount: 50 });
    const again = await call("POST", "/pay", order);
    expect(again.body.tradeNo).toBe("T1");
    expect(mf.s.billingOrders.size).toBe(1);
    // 没有幂等键（或太短）不下单
    expect((await call("POST", "/pay", { ...order, idempotencyKey: "short" })).status).toBe(400);

    // 打开充值弹窗时找回这笔未付完的订单（不自动打开结账页）
    const resumed = await call("POST", "/resume", {});
    expect(resumed.body.order).toMatchObject({ tradeNo: "T1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    expect(opened).toHaveLength(2);

    expect((await call("GET", "/orders/T1")).body).toEqual({ status: "pending" });
    mf.s.billingOrders.get("T1")!.status = "success";
    mf.s.balance = 62.5;
    expect((await call("GET", "/orders/T1")).body).toEqual({ status: "success" });
    expect(manager.status().balanceUsd).toBe(62.5);
    expect((await call("POST", "/resume", {})).body).toEqual({ order: null });
  });

  it("微信支付：回二维码图片，不打开浏览器", async () => {
    const r = await call("POST", "/pay", { amount: 10, method: "wechat_pay", version: 3, idempotencyKey: "k-wechat-0123456789" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ tradeNo: "T1", status: "pending", opened: false });
    expect(r.body.qr).toMatch(/^data:image\/png;base64,/);
    expect(opened).toEqual([]);
  });

  it("结账链接不是 https（也不是 Modelflare 自己的页面）：不打开，回 502", async () => {
    mf.s.billingPayLink = "http://evil.example/pay";
    const r = await call("POST", "/pay", { amount: 10, method: "card", version: 3, idempotencyKey: "k-unsafe-0123456789" });
    expect(r.status).toBe(502);
    expect(opened).toEqual([]);
  });

  it("关闭未支付的订单；不存在的订单回服务端的说明", async () => {
    await call("POST", "/pay", { amount: 10, method: "card", version: 3, idempotencyKey: "k-cancel-0123456789" });
    expect((await call("POST", "/orders/T1/cancel", {})).body).toEqual({ status: "expired" });
    const missing = await call("POST", "/orders/NOPE/cancel", {});
    expect(missing).toMatchObject({ status: 400, body: { error: "订单不存在" } });
  });

  it("兑换码：无效的回服务端的说明；成功后余额刷新", async () => {
    expect(await call("POST", "/redeem", { code: "BAD" })).toMatchObject({ status: 400, body: { error: "兑换码无效" } });
    expect((await call("POST", "/redeem", { code: "  " })).status).toBe(400);
    const before = mf.s.balance;
    expect((await call("POST", "/redeem", { code: "GOOD-CODE" })).body).toEqual({ ok: true });
    expect(manager.status().balanceUsd).toBe(before + 10);
  });

  it("订阅：报价带优惠码；买新套餐去结账页；已有订阅时回 subscription_change_on_web，不在应用里换套餐", async () => {
    const q = await call("GET", "/subscription/quote?planId=7&coupon=SAVE5");
    expect(q.body).toMatchObject({ mode: "purchase", price: 20, due: 15, couponApplied: true, autoRenew: true, oneTime: true });
    expect(mf.s.billingRequests.at(-1)!.path).toBe("/subscription/quote?plan_id=7&coupon_code=SAVE5");

    const pay = await call("POST", "/subscription/pay", { planId: 7, method: "card", coupon: "" });
    expect(pay.body).toMatchObject({ tradeNo: "S1", purpose: "subscription", url: "https://checkout.stripe.com/c/pay/cs_sub_1", opened: true });
    expect(mf.s.billingRequests.at(-1)!.body).toEqual({ plan_id: 7, stripe_payment_method: "card" });

    const now = Math.floor(Date.now() / 1000);
    mf.s.billingSelf.subscriptions = [{ subscription: { id: 3, plan_id: 7, status: "active", start_time: now - 60, end_time: now + 86400, next_reset_time: 0, payment_provider: "stripe", auto_renew: true, cancel_at_period_end: false } }];
    mf.s.billingSelf.all_subscriptions = mf.s.billingSelf.subscriptions;
    const overview = await call("GET", "");
    expect(overview.body.subscription).toMatchObject({ id: 3, planId: 7, renewal: "auto", changeScheduled: false });
    expect(overview.body.plans[0].bought).toBe(1);
    const change = await call("POST", "/subscription/pay", { planId: 7, method: "card" });
    expect(change).toMatchObject({ status: 400, body: { code: "subscription_change_on_web" } });
  });

  it("旧版 Modelflare 没有这组接口：读取配置回 available:false", async () => {
    mf.s.billingServer = false;
    expect((await call("GET", "")).body).toMatchObject({ available: false });
  });
});
