/**
 * 应用里的充值与订阅（界面在 ui/components/billing.js，接口说明在 src/account/billing.ts）：
 * GET  account/billing                          充值档位、支付方式、在售套餐、当前订阅
 * POST account/billing/quote                    一笔充值要付多少（不下单）
 * POST account/billing/pay                      创建充值订单 → 结账链接或微信二维码
 * POST account/billing/resume                   取回未支付的订单（给了 tradeNo 取那一笔）
 * GET  account/billing/orders/:tradeNo          订单状态；到账时顺带刷新余额
 * POST account/billing/orders/:tradeNo/cancel   关闭一笔未支付的订单
 * POST account/billing/redeem                   兑换码
 * GET  account/billing/subscription/quote       买一个套餐的报价
 * POST account/billing/subscription/pay         买一个新订阅
 *
 * 失败时回 { error, code }：code 是 Modelflare 给的机器码（billing_denomination_changed、subscription_change_on_web…），
 * 界面据此决定重新读取配置还是去网页。
 * 桌面版在这台电脑上打开界面时，由这里用系统浏览器打开结账页（和登录一样）；别的情况界面自己打开。
 */
import { AccountRevokedError, ApiError } from "../../account/client.js";
import { OAuthError } from "../../account/oauth.js";
import {
  BillingError, billingOverview, cancelOrder, orderStatus, redeemCode, resumeOrder, subscriptionPay, subscriptionQuote, topupPay, topupQuote,
  type CheckoutSession, type TopupOrderInput,
} from "../../account/billing.js";
import { t } from "../../i18n/index.js";
import { HttpError, localReason, readJson, send, type Route, type WebContext } from "../http.js";

const KEY = /^[\w-]{16,80}$/;

function orderInput(b: Record<string, unknown>): TopupOrderInput {
  const amount = Number(b.amount);
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, t("account.billing_amount_invalid"));
  return {
    amount,
    method: typeof b.method === "string" ? b.method.trim().toLowerCase() : "",
    version: Number(b.version) || 0,
    invoice: b.invoice === true,
    coupon: typeof b.coupon === "string" ? b.coupon.slice(0, 64) : "",
    recoveryPercent: Math.max(0, Number(b.recoveryPercent) || 0),
  };
}

export function billingRoutes(ctx: WebContext): Route {
  const { app } = ctx;
  return async (req, res, url, seg, _p, m) => {
    if (seg[0] !== "account" || seg[1] !== "billing") return false;
    const sub = seg.slice(2).join("/");
    if (!app.magpie) throw new HttpError(409, t("web.externalNoAccount"));
    const account = app.account;
    const issuer = account.issuer;
    /** 结账页：桌面版在本机打开界面时由这里打开，返回 opened 告诉界面不用再开 */
    const started = (s: CheckoutSession) => {
      const opened = !!s.url && s.status === "pending" && localReason(app, req) === undefined;
      if (opened) app.desktop?.openExternal(s.url!);
      return { ...s, opened };
    };
    const reply = async (fn: () => Promise<unknown>) => {
      try {
        return send(res, 200, await fn());
      } catch (e) {
        if (e instanceof HttpError) throw e;
        if (e instanceof BillingError) return send(res, e.status, { error: e.message || t("account.billing_failed"), code: e.code });
        if (e instanceof AccountRevokedError) throw new HttpError(401, e.message);
        if (e instanceof ApiError) throw new HttpError(e.status >= 400 && e.status < 500 ? e.status : 502, e.message || t("account.billing_bad_reply"));
        if (e instanceof OAuthError) throw new HttpError(502, e.message);
        throw e;
      }
    };

    if (sub === "" && m === "GET") return reply(async () => ({ ...(await billingOverview(account)), webUrl: account.billingWebUrl }));
    if (sub === "quote" && m === "POST") {
      const b = await readJson(req);
      return reply(() => topupQuote(account, orderInput(b)));
    }
    if (sub === "pay" && m === "POST") {
      const b = await readJson(req);
      const key = String(b.idempotencyKey ?? "");
      if (!KEY.test(key)) throw new HttpError(400, t("account.billing_failed"));
      return reply(async () => started(await topupPay(account, issuer, orderInput(b), key)));
    }
    if (sub === "resume" && m === "POST") {
      const b = await readJson(req).catch(() => ({}));
      const tradeNo = typeof b?.tradeNo === "string" ? b.tradeNo.trim() : "";
      // 打开充值页时找回的未支付订单不自动打开结账页：界面先问用户
      return reply(async () => ({ order: await resumeOrder(account, issuer, tradeNo || undefined) }));
    }
    const order = sub.match(/^orders\/([^/]+)(\/cancel)?$/);
    if (order) {
      const tradeNo = decodeURIComponent(order[1]);
      if (!order[2] && m === "GET") {
        return reply(async () => {
          const status = await orderStatus(account, tradeNo);
          // 到账了：余额马上更新，额度卡片和侧栏不用等下一次定时刷新
          if (status === "success") await account.refresh().catch(() => undefined);
          return { status };
        });
      }
      if (order[2] && m === "POST") return reply(async () => ({ status: await cancelOrder(account, tradeNo) }));
    }
    if (sub === "redeem" && m === "POST") {
      const b = await readJson(req);
      const code = typeof b.code === "string" ? b.code.trim() : "";
      if (!code) throw new HttpError(400, t("account.billing_code_empty"));
      return reply(async () => {
        await redeemCode(account, code);
        await account.refresh().catch(() => undefined);
        return { ok: true };
      });
    }
    if (sub === "subscription/quote" && m === "GET") {
      const planId = Number(url.searchParams.get("planId"));
      if (!Number.isInteger(planId) || planId <= 0) throw new HttpError(400, t("account.billing_failed"));
      return reply(() => subscriptionQuote(account, planId, url.searchParams.get("coupon") ?? ""));
    }
    if (sub === "subscription/pay" && m === "POST") {
      const b = await readJson(req);
      const planId = Number(b.planId);
      if (!Number.isInteger(planId) || planId <= 0) throw new HttpError(400, t("account.billing_failed"));
      const method = typeof b.method === "string" ? b.method.trim().toLowerCase() : "";
      const coupon = typeof b.coupon === "string" ? b.coupon.slice(0, 64) : "";
      return reply(async () => started(await subscriptionPay(account, issuer, planId, method, coupon)));
    }
    return false;
  };
}
