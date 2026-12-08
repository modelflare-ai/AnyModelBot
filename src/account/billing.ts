/**
 * Modelflare 充值与订阅：应用里的「充值」（界面在 ui/components/billing.js）。
 *
 * 接口是 /api/connected-app/billing/*，就是 Modelflare 充值页自己的那一套：定价、选支付商、风控和入账都在服务端，
 * 在这里创建的订单和在网页上创建的一样，也出现在网页的订单记录里。应用不接触卡号：拿到结账链接后在浏览器里打开
 * 支付商的页面，微信支付在应用里显示二维码，然后轮询订单状态。
 *
 * 这里只做三件事：
 * - 把两种响应信封规整成一种（billingReply）；
 * - 把服务端的配置整理成界面要的样子：档位、赠送规则、支付方式的顺序和限制，规则和网页充值页一致
 *   （Modelflare 的 web/default/src/features/wallet/lib/payment-options.ts、lib/format.ts）；
 * - 校验结账目标：链接必须是 https（或和登录地址同源），二维码内容在本机画成图片。
 *
 * 留在网页上的：换套餐（升级会直接扣原订阅保存的支付方式，没有结账页）、取消或恢复自动续费、活动券、发票下载、
 * 订单记录、退款。
 */
import QRCode from "qrcode";
import { ApiError, type RawApiResponse } from "./client.js";

/** 调用方（AccountManager）要提供的：原样调用 /api/connected-app/billing/* */
export interface BillingAccount {
  billingCall(method: "GET" | "POST", path: string, body?: unknown): Promise<RawApiResponse>;
}

export interface BillingReply {
  ok: boolean;
  status: number;
  data: unknown;
  /** 失败时服务端给的说明（已按应用语言）；没给时是空串 */
  message: string;
  /** 失败的机器码：billing_denomination_changed（档位规则变了，重新读取）、subscription_change_on_web（换套餐去网页）… */
  code: string;
}

/** 业务失败：服务端明确拒绝了这次操作。message 可能是空串（界面换成自己的说法），code 给界面判断怎么处理 */
export class BillingError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** 金额在不同接口里是数字或字符串（"12.34"） */
const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === "string" ? Number.parseFloat(v) : typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
/** 数组，或写成 JSON 字符串的数组（充值配置里的旧写法） */
const list = (v: unknown): unknown[] => {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string" || !v.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/**
 * 充值接口的两种信封：{ success, message, data, code }，和旧的 { message: "success" | "error", data }。
 * 失败说明优先取 data 里的字符串（旧写法把原因放在那里），再取 message。
 */
export function billingReply(r: RawApiResponse): BillingReply {
  const j = obj(r.isJson ? r.json : undefined);
  const message = str(j.message);
  const ok = r.status >= 200 && r.status < 300 && (j.success === true || (j.success === undefined && message === "success"));
  const reason = typeof j.data === "string" && j.data.trim() ? j.data.trim() : message !== "error" && message !== "success" ? message : "";
  return { ok, status: r.status, data: ok ? j.data : undefined, message: ok ? "" : reason, code: str(j.code) };
}

async function call(account: BillingAccount, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  const reply = billingReply(await account.billingCall(method, path, body));
  if (!reply.ok) throw new BillingError(reply.message, reply.status >= 400 && reply.status < 500 ? reply.status : reply.status >= 500 ? 502 : 400, reply.code);
  return reply.data;
}

// ---------- 充值配置 ----------

export type BillingProvider = "stripe" | "paddle" | "nowpayments";

export interface BillingMethod {
  /** 界面用的键 */
  id: string;
  /** 下单时回传的 stripe_payment_method；空串 = 不指定（旧配置只有一个 Stripe 入口） */
  type: string;
  /** 服务端给的名字：银行卡、支付宝这些界面有自己的译名，本地支付方式（Pix、UPI…）是品牌名，直接显示 */
  name: string;
  provider: BillingProvider;
  /** 这种方式的最低充值金额（美元） */
  min: number;
  /** 能不能开发票、用付款优惠码：只有 Stripe 收款的订单可以 */
  options: boolean;
  /** 价格不含税：结账页按所在地另加税（Paddle） */
  taxExclusive: boolean;
  /** 买订阅时：一次性付款，不自动续费（支付宝、微信支付） */
  oneTime: boolean;
  /** 买订阅时：只有美元计价的套餐能用（Cash App） */
  usdOnly: boolean;
}

export interface BillingTopup {
  /** 下单和报价时要回传的版本号：档位规则变了服务端会拒绝旧的 */
  version: number;
  min: number;
  max: number;
  presets: number[];
  /** 赠送档位 [满多少, 送多少]，按金额从小到大 */
  tiers: Array<[number, number]>;
  /** 回归赠送的百分比（0 = 没有） */
  recoveryPercent: number;
  /** 用加密货币付款时额外多送的百分比（0 = 没有）：按充值金额算，和档位赠送叠加，由服务端入账 */
  cryptoPercent: number;
  methods: BillingMethod[];
  invoice: boolean;
  coupon: boolean;
  redeem: boolean;
  /** 兑换码在维护：入口还在，但现在用不了 */
  redeemMaintenance: boolean;
}

const DEFAULT_PRESETS = [50, 100, 200, 500, 1000];
const DEFAULT_MAX = 100_000;

function methodOf(raw: unknown, min: number, cryptoByNowPayments: boolean): BillingMethod | undefined {
  const m = obj(raw);
  const type = str(m.type).toLowerCase();
  if (!type) return undefined;
  // 加密货币和别的方式共用下单接口，但由 NOWPayments 收款：没有发票，也不能用付款优惠码
  const now = type === "crypto" && cryptoByNowPayments;
  return { id: `stripe-${type}`, type, name: str(m.name) || type, provider: now ? "nowpayments" : "stripe", min, options: !now, taxExclusive: false, oneTime: false, usdOnly: false };
}

function isMethod(m: BillingMethod | undefined): m is BillingMethod {
  return !!m;
}

/** 钱包充值能选的支付方式：加密货币在最前（它多送额度），其次银行卡，本地支付方式排在「更多方式」之前 */
function walletMethods(info: Record<string, unknown>): BillingMethod[] {
  const stripeOn = info.enable_stripe_topup === true;
  const cryptoOn = info.crypto_payment_provider === "nowpayments";
  const stripeMin = Math.max(0, num(info.stripe_min_topup));
  const gateway = list(info.pay_methods).map(obj).find((m) => m.type === "stripe");
  const min = gateway && num(gateway.min_topup) > 0 ? num(gateway.min_topup) : stripeMin;
  const offered = list(info.stripe_payment_methods).map((m) => methodOf(m, min, cryptoOn)).filter(isMethod);
  // Stripe 停用时，共用的清单里只剩加密货币
  const out = stripeOn ? offered : cryptoOn ? offered.filter((m) => m.type === "crypto") : [];
  if (stripeOn && !out.length) out.push({ id: "stripe-default", type: "", name: str(gateway?.name) || "Stripe", provider: "stripe", min, options: true, taxExclusive: false, oneTime: false, usdOnly: false });
  if (Array.isArray(info.card_payment_providers)) {
    // 银行卡由服务端决定走哪家支付商：清单里原来那一项换成这一项
    const at = out.findIndex((m) => m.type === "card");
    if (at >= 0) out.splice(at, 1);
    const provider = str(info.card_payment_providers[0]).toLowerCase();
    if (provider) {
      const paddle = provider === "paddle";
      out.unshift({ id: "wallet-card", type: "card", name: "Card", provider: paddle ? "paddle" : "stripe", min: stripeMin, options: !paddle, taxExclusive: paddle, oneTime: false, usdOnly: false });
    }
  }
  const local = stripeOn ? list(info.stripe_local_payment_methods).map((m) => methodOf(m, min, cryptoOn)).filter(isMethod) : [];
  if (local.length) {
    const at = out.findIndex((m) => m.type === "more");
    out.splice(at >= 0 ? at : out.length, 0, ...local);
  }
  // 和 Modelflare 充值页一样，加密货币排第一（多送充值金额的 3%），没选过时默认选中它
  const crypto = out.findIndex((m) => m.type === "crypto");
  if (crypto > 0) out.unshift(...out.splice(crypto, 1));
  return out;
}

const AUTO_RENEW_METHODS = new Set(["card", "link", "cashapp", "more"]);
const ONE_TIME_METHODS = new Set(["alipay", "wechat_pay"]);
const SUBSCRIPTION_METHOD_ORDER = ["card", "link", "alipay", "wechat_pay", "cashapp", "more"];

/** 买订阅能选的支付方式：银行卡这类自动续费，支付宝和微信支付是一次性付款的定期订阅 */
function subscriptionMethods(info: Record<string, unknown>): BillingMethod[] {
  if (info.enable_stripe_topup !== true) return [];
  const gateway = list(info.pay_methods).map(obj).find((m) => m.type === "stripe");
  const min = gateway && num(gateway.min_topup) > 0 ? num(gateway.min_topup) : Math.max(0, num(info.stripe_min_topup));
  const by = new Map<string, BillingMethod>();
  for (const raw of list(info.stripe_subscription_payment_methods ?? info.stripe_payment_methods)) {
    const m = methodOf(raw, min, false);
    if (m && AUTO_RENEW_METHODS.has(m.type)) by.set(m.type, { ...m, usdOnly: m.type === "cashapp" });
  }
  for (const raw of list(info.stripe_fixed_term_subscription_payment_methods)) {
    const m = methodOf(raw, min, false);
    if (m && ONE_TIME_METHODS.has(m.type)) by.set(m.type, { ...m, oneTime: true });
  }
  return SUBSCRIPTION_METHOD_ORDER.flatMap((type) => by.get(type) ?? []);
}

function tiersOf(v: unknown): Array<[number, number]> {
  let raw = v;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = undefined;
    }
  }
  return Object.entries(obj(raw))
    .map(([amount, bonus]): [number, number] => [Number(amount), num(bonus, Number.NaN)])
    .filter(([amount, bonus]) => Number.isFinite(amount) && amount > 0 && Number.isFinite(bonus) && bonus > 0)
    .sort((a, b) => a[0] - b[0]);
}

function topupOf(info: Record<string, unknown>): BillingTopup {
  const min = num(info.stripe_min_topup) > 0 ? num(info.stripe_min_topup) : num(info.min_topup) > 0 ? num(info.min_topup) : 1;
  const configured = list(info.amount_options).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
  const eligible = DEFAULT_PRESETS.filter((n) => n >= min);
  return {
    version: num(info.billing_denomination_version),
    min,
    max: num(info.max_topup) > 0 ? num(info.max_topup) : DEFAULT_MAX,
    presets: configured.length ? configured : eligible.length ? eligible : [min, min * 2, min * 5, min * 10],
    tiers: tiersOf(info.bonus_amounts),
    recoveryPercent: Math.max(0, num(info.recovery_bonus_percent)),
    cryptoPercent: info.crypto_payment_provider === "nowpayments" ? Math.max(0, num(info.crypto_bonus_percent)) : 0,
    methods: walletMethods(info),
    invoice: info.stripe_invoice_enabled === true,
    coupon: info.enable_payment_coupon === true,
    redeem: info.enable_redemption !== false,
    redeemMaintenance: info.redemption_maintenance === true,
  };
}

// ---------- 订阅 ----------

export interface BillingPlan {
  id: number;
  title: string;
  subtitle: string;
  /** 订阅价格（按 currency） */
  price: number;
  currency: string;
  /** 能拿到的额度（美元）：一次性发完的是总额，按周期发的是每期的额度；0 = 不限 */
  credits: number;
  /** 每期发放的额度（美元）；0 = 不限 */
  perPeriod: number;
  /** 额外送的 AnyModelBot 专属额度（美元） */
  botBonus: number;
  /** 分几期发；1 = 一次发完 */
  grantPeriods: number;
  /** 有效期：unit = year | month | day | hour | custom（这时 value 是秒数） */
  duration: { unit: string; value: number };
  /** 额度多久重置一次：period = never | daily | weekly | monthly | custom（这时 seconds 是间隔） */
  reset: { period: string; seconds: number };
  /** 每个用户最多买几次；0 = 不限 */
  limit: number;
  /** 当前账户买过几次 */
  bought: number;
  /** 能在结账页上买：套餐在支付商那边配好了价格（网页充值页同样以此判断） */
  checkout: boolean;
}

export interface BillingSubscription {
  id: number;
  planId: number;
  /** 秒级时间戳；nextReset 为 0 = 不重置 */
  start: number;
  end: number;
  nextReset: number;
  /** auto 自动续费 · ending 当期结束后不再续 · none 不自动续费 · past_due 续费扣款失败 */
  renewal: "auto" | "ending" | "none" | "past_due";
  /** 已经约好下次续费时换成别的套餐 */
  changeScheduled: boolean;
}

function planOf(raw: unknown, quotaPerUnit: number, bought: Map<number, number>): BillingPlan | undefined {
  const record = obj(raw);
  const plan = obj(record.plan);
  const id = num(plan.id);
  if (!id) return undefined;
  const usdOf = (quota: number) => (quotaPerUnit > 0 ? quota / quotaPerUnit : 0);
  const period = str(plan.quota_reset_period) || "never";
  const perPeriodQuota = num(record.quota_per_period ?? plan.total_amount);
  const fixed = typeof record.entitlement_fixed === "boolean" ? record.entitlement_fixed : period === "never";
  const totalQuota = fixed ? num(record.entitlement_amount ?? perPeriodQuota) : perPeriodQuota;
  // 总额分几期发：服务端配了期数就用它，否则按总额除以每期算
  const scheduled = fixed && perPeriodQuota > 0 && totalQuota > perPeriodQuota && period !== "never";
  const configured = Math.floor(num(record.quota_grant_periods));
  const unit = str(plan.duration_unit) || "month";
  return {
    id,
    title: str(plan.title),
    subtitle: str(plan.subtitle),
    price: num(plan.price_amount),
    currency: (str(plan.currency) || "USD").toUpperCase(),
    credits: usdOf(totalQuota),
    perPeriod: usdOf(perPeriodQuota),
    botBonus: usdOf(Math.max(0, num(record.bot_balance_bonus))),
    grantPeriods: scheduled ? (configured > 1 ? configured : Math.ceil(totalQuota / perPeriodQuota)) : 1,
    duration: unit === "custom" ? { unit, value: num(plan.custom_seconds) } : { unit, value: num(plan.duration_value) || 1 },
    reset: { period, seconds: num(plan.quota_reset_custom_seconds) },
    limit: Math.max(0, num(plan.max_purchase_per_user)),
    bought: bought.get(id) ?? 0,
    checkout: !!str(plan.stripe_price_id),
  };
}

function subscriptionOf(raw: unknown): (BillingSubscription & { status: string }) | undefined {
  const s = obj(obj(raw).subscription);
  const id = num(s.id);
  if (!id) return undefined;
  // 只有 Stripe 的自动续费订阅能管理续费；定期订阅（一次性付款）到期就结束
  const manageable = s.payment_provider === "stripe" && s.renewal_status !== "fixed_term";
  const renewal = s.renewal_status === "past_due" ? "past_due" : manageable && s.auto_renew === true && s.cancel_at_period_end !== true ? "auto" : manageable && s.cancel_at_period_end === true ? "ending" : "none";
  return { id, planId: num(s.plan_id), status: str(s.status), start: num(s.start_time), end: num(s.end_time), nextReset: num(s.next_reset_time), renewal, changeScheduled: num(s.scheduled_plan_id) > 0 };
}

export interface BillingOverview {
  /** false = Modelflare 还没有这组接口（旧版服务端）：界面改为去网页充值 */
  available: boolean;
  topup?: BillingTopup;
  plans: BillingPlan[];
  /** 当前生效的订阅；没有时 null */
  subscription: BillingSubscription | null;
  subscriptionMethods: BillingMethod[];
}

/**
 * 充值页要的全部配置：档位和支付方式、在售套餐、本人的订阅。套餐和订阅读不到时按没有处理（充值不受影响）。
 * 404 / 405 / 501 = 服务端还没有这组接口；其余失败抛出。
 */
export async function billingOverview(account: BillingAccount, now = Date.now()): Promise<BillingOverview> {
  const first = await account.billingCall("GET", "/topup/info");
  if ([404, 405, 501].includes(first.status)) return { available: false, plans: [], subscription: null, subscriptionMethods: [] };
  const reply = billingReply(first);
  if (!reply.ok) throw new BillingError(reply.message, reply.status >= 400 && reply.status < 500 ? reply.status : 502, reply.code);
  const info = obj(reply.data);
  const [plansData, selfData] = await Promise.all([
    call(account, "GET", "/subscription/plans").catch((e: unknown) => rethrowUnlessBusiness(e, [])),
    call(account, "GET", "/subscription/self").catch((e: unknown) => rethrowUnlessBusiness(e, {})),
  ]);
  const self = obj(selfData);
  const bought = new Map<number, number>();
  for (const s of list(self.all_subscriptions).map(subscriptionOf)) if (s?.planId) bought.set(s.planId, (bought.get(s.planId) ?? 0) + 1);
  // 生效中的订阅里最先到期的那个（和网页「当前套餐」同一个）
  const active = list(self.subscriptions).map(subscriptionOf)
    .filter((s): s is NonNullable<ReturnType<typeof subscriptionOf>> => !!s && s.status === "active" && s.end > now / 1000)
    .sort((a, b) => a.end - b.end || a.id - b.id)[0];
  const quotaPerUnit = num(info.quota_per_unit);
  return {
    available: true,
    topup: topupOf(info),
    plans: list(plansData).map((p) => planOf(p, quotaPerUnit, bought)).filter((p): p is BillingPlan => !!p),
    subscription: active ? { id: active.id, planId: active.planId, start: active.start, end: active.end, nextReset: active.nextReset, renewal: active.renewal, changeScheduled: active.changeScheduled } : null,
    subscriptionMethods: subscriptionMethods(info),
  };
}

/** 套餐、订阅读不到（业务失败）时用缺省值；登录失效、连不上这类错误照常抛出 */
function rethrowUnlessBusiness<T>(e: unknown, fallback: T): T {
  if (e instanceof BillingError) return fallback;
  throw e;
}

// ---------- 报价 ----------

export interface TopupOrderInput {
  /** 充值金额（美元，整数） */
  amount: number;
  /** BillingMethod.type */
  method: string;
  version: number;
  invoice: boolean;
  coupon: string;
  recoveryPercent: number;
}

export interface TopupQuote {
  /** 实付金额（按 currency） */
  pay: number;
  /** 不含发票费、优惠前的金额 */
  base: number;
  invoiceFee: number;
  currency: string;
  couponApplied: boolean;
  couponDiscount: number;
  /** 优惠码要求的最低充值金额；0 = 没有要求 */
  couponMin: number;
  taxExclusive: boolean;
}

function orderBody(input: TopupOrderInput): Record<string, unknown> {
  const coupon = input.coupon.trim();
  return {
    amount: Math.floor(input.amount),
    payment_method: "stripe",
    ...(input.method ? { stripe_payment_method: input.method } : {}),
    need_invoice: input.invoice,
    billing_denomination_version: input.version,
    recovery_bonus_percent: input.recoveryPercent,
    ...(coupon ? { coupon_code: coupon } : {}),
  };
}

/** 这笔充值要付多少：不创建订单 */
export async function topupQuote(account: BillingAccount, input: TopupOrderInput): Promise<TopupQuote> {
  const data = await call(account, "POST", "/payments/amount", orderBody(input));
  // 旧写法只回一个金额字符串
  if (typeof data === "string") return { pay: num(data), base: num(data), invoiceFee: 0, currency: "", couponApplied: false, couponDiscount: 0, couponMin: 0, taxExclusive: false };
  const d = obj(data);
  return {
    pay: num(d.amount),
    base: num(d.base_amount ?? d.amount),
    invoiceFee: num(d.invoice_fee),
    currency: str(d.currency).toUpperCase(),
    couponApplied: d.coupon_applied === true,
    couponDiscount: num(d.coupon_discount_amount),
    couponMin: num(d.coupon_min_topup_amount),
    taxExclusive: d.tax_exclusive === true,
  };
}

export interface SubscriptionQuote {
  /** purchase 可以买 · current 就是当前套餐 · upgrade / downgrade 换套餐（去网页）· unavailable 现在买不了 */
  mode: string;
  price: number;
  due: number;
  currency: string;
  /** 能用自动续费的方式付（银行卡等）/ 能用一次性付款的方式付（支付宝、微信支付） */
  autoRenew: boolean;
  oneTime: boolean;
  couponApplied: boolean;
  couponDiscount: number;
  /** 活动期间买这个套餐额外送的额度（美元）；0 = 没有 */
  promoBonus: number;
}

export async function subscriptionQuote(account: BillingAccount, planId: number, coupon: string): Promise<SubscriptionQuote> {
  const q = new URLSearchParams({ plan_id: String(planId) });
  if (coupon.trim()) q.set("coupon_code", coupon.trim());
  const d = obj(await call(account, "GET", `/subscription/quote?${q}`));
  return {
    mode: str(d.mode) || "unavailable",
    price: num(d.target_price),
    due: num(d.amount_due),
    currency: (str(d.currency) || "USD").toUpperCase(),
    autoRenew: d.can_pay_with_stripe === true,
    oneTime: d.can_pay_with_fixed_term === true,
    couponApplied: d.coupon_applied === true,
    couponDiscount: num(d.coupon_discount),
    promoBonus: num(obj(d.promotion).bonus_amount),
  };
}

// ---------- 下单、订单 ----------

export type OrderStatus = "pending" | "success" | "failed" | "expired";

export interface CheckoutSession {
  tradeNo: string;
  provider: BillingProvider;
  /** topup 钱包充值 · subscription 订阅 */
  purpose: "topup" | "subscription";
  status: OrderStatus;
  /** 在浏览器里打开的结账页；微信扫码付款时没有 */
  url?: string;
  /** 微信支付二维码（data URL） */
  qr?: string;
}

const ORDER_STATUSES: readonly OrderStatus[] = ["pending", "success", "failed", "expired"];

/** 结账页必须是 https 链接；和登录地址同源的也放行（Paddle 的结账页在 Modelflare 自己的域名上，本地联调时是 http） */
export function safeCheckoutUrl(link: unknown, issuer: string): string | undefined {
  try {
    const u = new URL(str(link));
    if (u.username || u.password) return undefined;
    if (u.protocol === "https:" || u.origin === new URL(issuer).origin) return u.toString();
  } catch {
    /* 不是链接 */
  }
  return undefined;
}

/**
 * 下单、恢复订单接口的回执 → 界面要的结账信息。没有订单号 = 没有订单（恢复时表示当前没有未支付的订单）；
 * 有订单号却既没有可用的链接也没有二维码、也不是已到账，说明回执不完整，抛 ApiError(502)。
 */
export async function checkoutSession(data: unknown, issuer: string, purpose?: CheckoutSession["purpose"]): Promise<CheckoutSession | null> {
  const d = obj(data);
  const tradeNo = str(d.order_id);
  if (!tradeNo) return null;
  const provider: BillingProvider = d.provider === "paddle" || d.provider === "nowpayments" ? d.provider : "stripe";
  const status = ORDER_STATUSES.find((s) => s === d.status) ?? "pending";
  const base = { tradeNo, provider, purpose: purpose ?? (d.purpose === "subscription" ? "subscription" : "topup"), status } as const;
  if (status !== "pending") return base;
  const qr = str(d.qr_code_data);
  if (d.payment_flow === "wechat_qr" && qr) return { ...base, qr: await QRCode.toDataURL(qr, { margin: 1, width: 320 }) };
  const url = safeCheckoutUrl(d.pay_link, issuer);
  if (url) return { ...base, url };
  throw new ApiError("", 502);
}

/** 创建钱包充值订单。已有一笔未支付的订单时服务端返回那一笔，不新建 */
export async function topupPay(account: BillingAccount, issuer: string, input: TopupOrderInput, idempotencyKey: string): Promise<CheckoutSession> {
  const data = await call(account, "POST", "/payments/pay", { ...orderBody(input), idempotency_key: idempotencyKey });
  const session = await checkoutSession(data, issuer, "topup");
  if (!session) throw new ApiError("", 502);
  return session;
}

/** 买一个新订阅。已有生效中的订阅时服务端回 subscription_change_on_web：换套餐去网页 */
export async function subscriptionPay(account: BillingAccount, issuer: string, planId: number, method: string, coupon: string): Promise<CheckoutSession> {
  const data = await call(account, "POST", "/subscription/pay", { plan_id: planId, ...(method ? { stripe_payment_method: method } : {}), ...(coupon.trim() ? { coupon_code: coupon.trim() } : {}) });
  const session = await checkoutSession(data, issuer, "subscription");
  if (!session) throw new ApiError("", 502);
  return session;
}

const tradePath = (tradeNo: string) => encodeURIComponent(tradeNo);

/** 取回未支付订单的结账链接或二维码：给了订单号取那一笔，没给取当前未支付的那一笔（没有时 null） */
export async function resumeOrder(account: BillingAccount, issuer: string, tradeNo?: string): Promise<CheckoutSession | null> {
  return checkoutSession(await call(account, "POST", tradeNo ? `/payments/${tradePath(tradeNo)}/resume` : "/payments/resume"), issuer);
}

/** 本人一笔订单的状态 */
export async function orderStatus(account: BillingAccount, tradeNo: string): Promise<OrderStatus> {
  const d = obj(await call(account, "GET", `/topup/status/${tradePath(tradeNo)}`));
  const status = ORDER_STATUSES.find((s) => s === d.status);
  if (!status) throw new ApiError("", 502);
  return status;
}

/**
 * 关闭一笔未支付的订单。返回关闭后的状态：关之前刚好付完的是 success；还是 pending 说明没关掉
 * （支付商那边正在处理），界面让用户先查一下支付状态。
 */
export async function cancelOrder(account: BillingAccount, tradeNo: string): Promise<OrderStatus | "closed"> {
  const d = obj(await call(account, "POST", `/payments/${tradePath(tradeNo)}/cancel`));
  return ORDER_STATUSES.find((s) => s === d.status) ?? "closed";
}

/** 兑换码：成功后额度直接进钱包 */
export async function redeemCode(account: BillingAccount, code: string): Promise<void> {
  await call(account, "POST", "/redeem", { key: code.trim() });
}
