// 应用里的充值与订阅（components/billing.js）：打开 / 关闭、能不能在应用里充值、金额和赠送的算法、支付方式的名字。
// 赠送的算法和 Modelflare 充值页一致（web/default/src/features/wallet/lib/format.ts）：到账金额以服务端结账为准，这里只是展示。
import { createStore } from "./store.js";
import { locale, t } from "./i18n.js";

/** 开着的充值弹窗：{ tab: "credits" | "plans" }；关着是 null */
export const billingDialog = createStore(null);
/** 当前的账户状态（main.js 的 BillingHost 写入）：充值按钮据此决定在应用里打开还是去网页 */
export const billingAccount = createStore(null);

/** 能在应用里充值：登录了 Modelflare，且不是企业托管成员（他们的用量记在企业钱包上，充值由企业管理员在网页上做） */
export const inAppBilling = (account) => account?.state === "signed_in" && !account.billedToEnterprise;

export function openBilling(tab = "credits") {
  billingDialog.set({ tab });
}
export const closeBilling = () => billingDialog.set(null);

/** 让主界面马上重新读余额（main.js 监听这个事件） */
export const refreshAccount = () => window.dispatchEvent(new Event("amb-account-refresh"));

/** 金额：按币种（缺省美元），整数不带小数，其余两位；很小的数四位 */
export function money(n, currency = "USD") {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  const code = String(currency || "USD").toUpperCase();
  const digits = Number.isInteger(v) ? 0 : Math.abs(v) > 0 && Math.abs(v) < 0.01 ? 4 : 2;
  try {
    return new Intl.NumberFormat(locale(), { style: "currency", currency: code, currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
  } catch {
    return `${code} ${v.toFixed(digits)}`;
  }
}

/** 百分比（5 → "5%"，6.67 → "6.67%"） */
export const percent = (p) => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 2 }).format(p / 100);

/**
 * 一笔充值的赠送：按金额落在哪一档（不超过金额的最高一档），整笔按这一档的比例送（舍到分）；回归赠送另按百分比算。
 * tiers 是 [[满多少, 送多少], …]，从小到大。
 */
export function bonusOf(amount, tiers = [], recoveryPercent = 0, cryptoPercent = 0) {
  const a = Number.isFinite(amount) && amount > 0 ? amount : 0;
  const tier = [...tiers].reverse().find(([base]) => base <= a);
  const pkg = tier ? Math.floor((a * tier[1] * 100) / tier[0]) / 100 : 0;
  const recovery = recoveryPercent > 0 ? Number(((a * recoveryPercent) / 100).toFixed(2)) : 0;
  // 加密货币加赠：只在用加密货币付款时传进来，按充值金额算，和 Modelflare 充值页一样
  const crypto = cryptoPercent > 0 ? Number(((a * cryptoPercent) / 100).toFixed(2)) : 0;
  const bonus = Number((pkg + recovery + crypto).toFixed(2));
  return {
    /** 这一档的比例（百分数，两位小数），没有档位时 0 */
    rate: tier ? Math.round((tier[1] * 10000) / tier[0]) / 100 : 0,
    pkg,
    recovery,
    crypto,
    bonus,
    credited: Number((a + bonus).toFixed(2)),
  };
}

const METHOD_NAMES = ["card", "link", "alipay", "wechat_pay", "cashapp", "more", "crypto"];
/** 支付方式的名字：常见的几种用界面的译名，其余（Pix、UPI 这些本地支付方式）是品牌名，用服务端给的 */
export function methodName(m) {
  return m && METHOD_NAMES.includes(m.type) ? t(`billing.method.${m.type}`) : m?.name || "";
}

/** 订阅有效期：{ unit, value } → "1 个月" */
export function durationText(d) {
  if (!d) return "";
  if (d.unit === "custom") return secondsText(d.value);
  const unit = ["year", "month", "day", "hour"].includes(d.unit) ? d.unit : "month";
  return t(`billing.plans.unit.${unit}`, { count: d.value || 1 });
}

/** 额度重置周期：{ period, seconds } → "每天"；never 时空串 */
export function resetText(r) {
  if (!r || r.period === "never") return "";
  if (["daily", "weekly", "monthly"].includes(r.period)) return t(`billing.plans.reset.${r.period}`);
  return t("billing.plans.reset.every", { span: secondsText(r.seconds) });
}

function secondsText(s) {
  const n = Number(s) || 0;
  if (n >= 86400) return t("billing.plans.unit.day", { count: Math.floor(n / 86400) });
  if (n >= 3600) return t("billing.plans.unit.hour", { count: Math.floor(n / 3600) });
  return t("billing.plans.unit.minute", { count: Math.max(1, Math.floor(n / 60)) });
}

/** 秒级时间戳 → 本地日期和时间 */
export function dateTime(ts) {
  if (!ts) return "—";
  return new Intl.DateTimeFormat(locale(), { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(ts * 1000));
}

/** 下单用的幂等键：同一笔订单（金额、方式、选项都没变）重复点「继续支付」用同一个键，服务端不会建两笔 */
export function idempotencyKey() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
