// 应用里的充值与订阅（全局一个，main.js 挂 BillingHost；余额卡片、设置、对话里的余额不足都从 TopUpButton 打开）。
// 结构和 Modelflare 充值页一样，用本应用的设计语言画：
// - 额度：① 充值金额（档位卡片 + 自定义金额）② 支付方式 → 订单摘要（你支付、到账额度、赠送、优惠、发票）→ 继续支付；
//   下面是兑换码。
// - 订阅：适用范围、当前套餐、套餐卡片；买新套餐在叠着的确认框里选支付方式。换套餐、自动续费去网页。
// - 付款：在浏览器里打开支付商的结账页（微信支付在这里扫码），这里每 3 秒查一次订单，到账后刷新余额。
// 打开时先找有没有没付完的订单，有就先给出那一笔（和网页一样）。
// 不能在应用里充值时（没登录、企业托管成员）TopUpButton 是去网页的链接，和以前一样。
import { useEffect, useRef, useState } from "preact/hooks";
import { html, Button, CopyButton, Icon, Notice, Sheet, Skeleton, Spinner } from "./ui.js";
import { usePresence } from "../design/motion.js";
import { api } from "../lib/api.js";
import { billingAccount, billingDialog, bonusOf, closeBilling, dateTime, durationText, idempotencyKey, inAppBilling, methodName, money, openBilling, percent, refreshAccount, resetText } from "../lib/billing.js";
import { MF_TOPUP, mfLink } from "../lib/links.js";
import { confirmSheet, failed, toast, useStore } from "../lib/store.js";
import { locale, t, useLang } from "../lib/i18n.js";

const POLL_MS = 3000;
/** 档位多时先给前几个，其余点「更多金额」 */
const PRESETS_SHOWN = 6;
const POLICY_URL = mfLink("/topup-refund-policy", "amb_topup");
const cls = (...a) => a.filter(Boolean).join(" ");
/** 句首大写（英文等；中日韩文字不变）：重置周期单独作为一行的值时用 */
const upperFirst = (s) => s.charAt(0).toLocaleUpperCase(locale()) + s.slice(1);
const outLink = (href, text) => html`<a class="text" href=${href} target="_blank" rel="noopener noreferrer">${text} ↗</a>`;

/** 充值按钮：能在应用里充值时打开充值弹窗，否则是去 Modelflare 充值页的链接（href，缺省用账户状态里的充值页）。没传 account 时用当前账户 */
export function TopUpButton({ account, ...rest }) {
  const shared = useStore(billingAccount);
  return topUpControl(account ?? shared, rest);
}

/**
 * 充值按钮本身，不订阅状态：手上已经有账户状态的地方（余额卡片、设置）直接用。
 * children 是去网页时的文字（各处原来的「充值 ↗」）；在应用里打开时统一叫「充值」，不带外链箭头。
 */
export function topUpControl(account, { variant, size, href, children } = {}) {
  if (inAppBilling(account)) return html`<${Button} variant=${variant} size=${size} onClick=${() => openBilling()}>${t("billing.topUp")}<//>`;
  return html`<a class=${cls("btn", variant, size)} href=${href || account?.topupUrl || MF_TOPUP} target="_blank" rel="noopener noreferrer">${children || t("billing.topUp")}</a>`;
}

export function BillingHost({ account }) {
  const cur = useStore(billingDialog);
  useEffect(() => billingAccount.set(account), [account]);
  // 开着的时候退出了登录（或成了企业托管成员）：收起
  const allowed = inAppBilling(account);
  useEffect(() => void (cur && !allowed && closeBilling()), [cur, allowed]);
  const [last, setLast] = useState(cur);
  useEffect(() => void (cur && setLast(cur)), [cur]);
  // 每次从关着到打开算一次（重新读取配置、找未付完的订单）
  const session = useRef(0);
  const wasOpen = useRef(false);
  if (cur && !wasOpen.current) session.current += 1;
  wasOpen.current = !!cur;
  const { mounted, leaving } = usePresence(!!cur);
  const shown = cur || last;
  if (!mounted || !shown || !account) return null;
  return html`<${BillingSheet} key=${session.current} tab=${shown.tab} account=${account} leaving=${leaving} onClose=${() => !leaving && closeBilling()} />`;
}

function BillingSheet({ tab: firstTab, account, leaving, onClose }) {
  useLang();
  const [tab, setTab] = useState(firstTab === "plans" ? "plans" : "credits");
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [order, setOrder] = useState(null);
  const [buying, setBuying] = useState(null);
  const load = async () => {
    setLoadError("");
    try {
      setData(await api("/account/billing"));
    } catch (e) {
      setLoadError(e.message || t("billing.loadFailed"));
    }
  };
  useEffect(() => {
    load();
    // 有没付完的订单：先给出那一笔，不让用户再下一笔
    api("/account/billing/resume", { method: "POST", body: {} })
      .then((r) => r.order?.status === "pending" && setOrder((o) => o || { ...r.order, resumed: true }))
      .catch(() => {});
  }, []);
  const webUrl = data?.webUrl || account.topupUrl || MF_TOPUP;
  const topup = useTopup(data?.available ? data.topup : null, load);
  /** 下单成功：本机没替你打开结账页时（远程打开的界面）在这里打开；打开失败也有「打开付款页面」按钮 */
  const started = (s) => {
    if (s.url && !s.opened) window.open(s.url, "_blank", "noopener");
    setBuying(null);
    setOrder(s);
  };
  const ready = data?.available;
  const footer = ready && tab === "credits" ? html`<${CreditsFooter} f=${topup} webUrl=${webUrl} onPay=${() => topup.pay(started)} />`
    : ready ? html`<div class="bill-foot"><span class="bill-foot-note">${outLink(webUrl, t("billing.manageOnWeb"))}</span></div>` : null;
  // 买套餐、付款的确认框叠在充值弹窗上面，和它并排渲染（放进去会被对话框的毛玻璃截成局部定位）
  return html`<${Sheet} title=${t("billing.title")} class="bill-sheet" wide framed leaving=${leaving} sticky=${topup.paying} onClose=${onClose} footer=${footer} bodyLabel=${t("billing.title")}>
    ${!data && !loadError && html`<div class="bill-skel" aria-busy="true"><${Skeleton} w="40%" /><${Skeleton} w="100%" /><${Skeleton} w="90%" /><${Skeleton} w="70%" /></div>`}
    ${loadError && html`<${Notice} tone="red" action=${html`<${Button} size="sm" onClick=${load}>${t("billing.retry")}<//>`}>${loadError}<//>`}
    ${data && !data.available && html`<div class="bill-stack">
      <${Notice}>${t("billing.unavailable")}<//>
      <div><a class="btn primary" href=${webUrl} target="_blank" rel="noopener noreferrer">${t("billing.openWeb")}</a></div>
    </div>`}
    ${ready && html`<div class="bill-stack">
      <div class="tabs bill-tabs" role="tablist" aria-label=${t("billing.title")}>
        ${[["credits", t("billing.tabs.credits")], ["plans", t("billing.tabs.plans")]].map(([id, label]) => html`<button type="button" role="tab" key=${id} aria-selected=${tab === id} onClick=${() => setTab(id)}>${label}</button>`)}
      </div>
      ${tab === "credits" ? html`<${CreditsPanel} f=${topup} webUrl=${webUrl} />` : html`<${PlansPanel} data=${data} webUrl=${webUrl} onBuy=${setBuying} />`}
    </div>`}
  <//>
  ${buying && html`<${PlanPurchase} plan=${buying} data=${data} webUrl=${webUrl} onClose=${() => setBuying(null)} onStarted=${started} />`}
  ${order && html`<${PaymentStatus} key=${order.tradeNo} order=${order} onClose=${() => setOrder(null)} onDone=${() => { refreshAccount(); load(); }} />`}`;
}

// —— 额度 ——

/** 额度充值的表单状态：金额、支付方式、发票、优惠码，以及服务端的报价 */
function useTopup(topup, reload) {
  const presets = topup?.presets || [];
  const [amount, setAmount] = useState(0);
  const [custom, setCustom] = useState("");
  const [methodId, setMethodId] = useState("");
  const [invoice, setInvoice] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState("");
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [paying, setPaying] = useState(false);
  const order = useRef(null);
  // 配置读到了：默认选第一个档位
  useEffect(() => void (topup && !amount && setAmount(presets[0] || topup.min)), [topup]);
  const methods = topup?.methods || [];
  const method = methods.find((m) => m.id === methodId) || methods.find((m) => m.min <= amount) || null;
  const customBad = custom !== "" && (!/^\d+$/.test(custom.trim()) || amount < (topup?.min ?? 1) || amount > (topup?.max ?? Infinity));
  const amountOk = !!topup && Number.isInteger(amount) && amount >= topup.min && amount <= topup.max;
  const methodOk = !!method && method.min <= amount;
  const options = !!method?.options;
  const input = topup && method ? {
    amount,
    method: method.type,
    version: topup.version,
    invoice: invoice && options && topup.invoice,
    coupon: options && topup.coupon ? coupon : "",
    recoveryPercent: topup.recoveryPercent,
  } : null;
  const sig = amountOk && methodOk && input ? JSON.stringify(input) : "";
  useEffect(() => {
    setQuote(null);
    setQuoteError("");
    if (!sig) return;
    let off = false;
    setQuoting(true);
    const timer = setTimeout(() => {
      api("/account/billing/quote", { method: "POST", body: input })
        .then((q) => !off && setQuote(q))
        .catch((e) => {
          if (off) return;
          setQuoteError(e.message || t("billing.quoteFailed"));
          if (e.data?.code === "billing_denomination_changed") reload();
        })
        .finally(() => !off && setQuoting(false));
    }, 250);
    return () => {
      off = true;
      clearTimeout(timer);
      setQuoting(false);
    };
  }, [sig]);
  const pay = async (onStarted) => {
    if (!sig || paying) return;
    // 同一笔订单（金额、方式、选项都没变）重复点用同一个幂等键：服务端不会建两笔
    if (order.current?.sig !== sig) order.current = { sig, key: idempotencyKey() };
    setPaying(true);
    try {
      const s = await api("/account/billing/pay", { method: "POST", body: { ...input, idempotencyKey: order.current.key } });
      order.current = null;
      onStarted(s);
    } catch (e) {
      if (e.data?.code === "billing_denomination_changed") reload();
      failed(e);
    } finally {
      setPaying(false);
    }
  };
  return {
    topup, presets, amount, custom, method, methods, invoice, couponInput, coupon, quote, quoting, quoteError, paying, customBad, ready: !!sig && !!quote && !quoting,
    /** 选的是加密货币时多送的百分比，否则 0 */
    cryptoPercent: method?.provider === "nowpayments" ? topup?.cryptoPercent || 0 : 0,
    pick(n) {
      setCustom("");
      setAmount(n);
    },
    typeCustom(text) {
      setCustom(text);
      const n = Number(text.trim());
      setAmount(/^\d+$/.test(text.trim()) ? n : 0);
    },
    setMethod: (m) => setMethodId(m.id),
    setInvoice,
    setCouponInput,
    applyCoupon: () => setCoupon(couponInput.trim()),
    pay,
  };
}

function CreditsPanel({ f, webUrl }) {
  const [more, setMore] = useState(false);
  const topup = f.topup;
  const shown = more ? f.presets : f.presets.slice(0, PRESETS_SHOWN);
  const below = f.methods.filter((m) => m.min > f.amount);
  return html`<div class="bill-credits">
    <section class="bill-step" aria-labelledby="bill-step-amount">
      <h3 class="bill-step-head" id="bill-step-amount"><span class="bill-step-n num" aria-hidden="true">1</span>${t("billing.credits.amount")}</h3>
      <div class="bill-presets" role="radiogroup" aria-labelledby="bill-step-amount">
        ${shown.map((n) => {
          const b = bonusOf(n, topup.tiers, topup.recoveryPercent, f.cryptoPercent);
          const on = f.custom === "" && f.amount === n;
          return html`<button type="button" key=${n} role="radio" aria-checked=${on} class=${cls("bill-opt bill-preset", on && "on")} onClick=${() => f.pick(n)}>
            <span class="bill-preset-amount num">${money(n)}</span>
            <span class="bill-preset-sub">${t("billing.credits.credited", { amount: money(b.credited) })}</span>
            ${b.rate > 0 && html`<span class="bill-preset-rate">${t("billing.credits.rate", { rate: percent(b.rate) })}</span>`}
          </button>`;
        })}
      </div>
      ${f.presets.length > PRESETS_SHOWN && !more && html`<button type="button" class="text bill-more" onClick=${() => setMore(true)}>${t("billing.credits.moreAmounts")}</button>`}
      <label class="bill-custom">
        <span class="bill-label">${t("billing.credits.custom")}</span>
        <input class=${cls("field", f.customBad && "err")} type="number" inputmode="numeric" min=${topup.min} max=${topup.max} step="1" placeholder=${t("billing.credits.customPlaceholder")}
          aria-invalid=${f.customBad} value=${f.custom} onInput=${(e) => f.typeCustom(e.target.value)} />
        <span class=${cls("hint", f.customBad && "tone-danger")}>${t("billing.credits.range", { min: money(topup.min), max: money(topup.max) })}</span>
      </label>
    </section>

    <section class="bill-step" aria-labelledby="bill-step-method">
      <h3 class="bill-step-head" id="bill-step-method"><span class="bill-step-n num" aria-hidden="true">2</span>${t("billing.credits.method")}</h3>
      ${f.methods.length === 0 ? html`<${Notice}>${t("billing.credits.noMethods")}<//>` : html`<div class="bill-methods" role="radiogroup" aria-labelledby="bill-step-method">
        ${f.methods.map((m) => {
          const on = f.method?.id === m.id;
          const off = m.min > f.amount;
          return html`<button type="button" key=${m.id} role="radio" aria-checked=${on} disabled=${off} class=${cls("bill-opt bill-method", (m.type === "card" || m.type === "crypto") && "wide", on && "on")} onClick=${() => f.setMethod(m)}>
            <span class="bill-method-mark" aria-hidden="true"><${Icon} name=${m.type === "card" ? "card" : m.type === "crypto" ? "banknotes" : "wallet"} size="sm" /></span>
            <span class="bill-method-name">${methodName(m)}</span>
            ${m.provider === "nowpayments" && topup.cryptoPercent > 0 && html`<span class="bill-method-rate num">+${percent(topup.cryptoPercent)}</span>`}
          </button>`;
        })}
      </div>`}
      ${topup.cryptoPercent > 0 && f.methods.some((m) => m.provider === "nowpayments") && html`<p class="hint">${t("billing.credits.cryptoBonus", { rate: percent(topup.cryptoPercent) })}</p>`}
      ${below.length > 0 && html`<p class="hint">${t("billing.credits.minimum", { amount: money(Math.min(...below.map((m) => m.min))) })}</p>`}
      <p class="bill-trust"><${Icon} name="lock" size="sm" /><span>${t("billing.credits.secure")}</span></p>
    </section>

    <${OrderSummary} f=${f} />

    ${(topup.redeem || topup.redeemMaintenance) && html`<${Redeem} maintenance=${topup.redeemMaintenance} />`}
    <p class="bill-web hint">${t("billing.webHint")} ${outLink(webUrl, t("billing.openWeb"))}</p>
  </div>`;
}

function SummaryRow({ label, value, sub, strong }) {
  return html`<div class=${cls("bill-row", sub && "sub", strong && "strong")}><dt>${label}</dt><dd class="num">${value}</dd></div>`;
}

function OrderSummary({ f }) {
  const topup = f.topup;
  const m = f.method;
  const b = bonusOf(f.amount, topup.tiers, topup.recoveryPercent, f.cryptoPercent);
  const q = f.quote;
  const options = !!m?.options;
  const pay = q ? money(q.pay, q.currency || "USD") : f.quoting ? null : "—";
  return html`<section class="bill-summary" aria-labelledby="bill-summary-head">
    <h3 class="bill-summary-head" id="bill-summary-head">${t("billing.summary.title")}</h3>
    <dl class="bill-rows">
      <${SummaryRow} strong label=${t("billing.summary.youPay")} value=${pay ?? html`<${Spinner} />`} />
      <${SummaryRow} label=${t("billing.summary.credited")} value=${money(b.credited)} />
      ${b.bonus > 0 && html`<${SummaryRow} sub label=${t("billing.summary.base")} value=${money(f.amount)} />`}
      ${b.pkg > 0 && html`<${SummaryRow} sub label=${t("billing.summary.packageBonus", { rate: percent(b.rate) })} value=${`+${money(b.pkg)}`} />`}
      ${b.recovery > 0 && html`<${SummaryRow} sub label=${t("billing.summary.recoveryBonus", { rate: percent(topup.recoveryPercent) })} value=${`+${money(b.recovery)}`} />`}
      ${b.crypto > 0 && html`<${SummaryRow} sub label=${t("billing.summary.cryptoBonus", { rate: percent(f.cryptoPercent) })} value=${`+${money(b.crypto)}`} />`}
      ${q?.couponApplied && q.couponDiscount > 0 && html`<${SummaryRow} sub label=${t("billing.summary.coupon")} value=${`-${money(q.couponDiscount, q.currency || "USD")}`} />`}
      ${q?.invoiceFee > 0 && html`<${SummaryRow} sub label=${t("billing.summary.invoiceFee")} value=${`+${money(q.invoiceFee, q.currency || "USD")}`} />`}
      <${SummaryRow} label=${t("billing.summary.method")} value=${m ? methodName(m) : t("billing.summary.pickMethod")} />
    </dl>
    ${f.quoteError && html`<p class="hint tone-danger" role="alert">${f.quoteError}</p>`}
    ${m?.provider === "nowpayments" && html`<p class="hint">${t("billing.summary.cryptoNote")}</p>`}
    ${(m?.taxExclusive || q?.taxExclusive) && html`<p class="hint">${t("billing.summary.taxNote")}</p>`}
    ${options && topup.invoice && html`<label class="sheet-check bill-check"><input type="checkbox" checked=${f.invoice} onChange=${(e) => f.setInvoice(e.target.checked)} />
      <span>${t("billing.summary.invoice")}<span class="hint bill-check-sub">${t("billing.summary.invoiceHint")}</span></span></label>`}
    ${options && topup.coupon && html`<form class="bill-coupon" onSubmit=${(e) => (e.preventDefault(), f.applyCoupon())}>
      <span class="bill-label">${t("billing.summary.couponLabel")}</span>
      <span class="bill-inline">
        <input class="field" autocomplete="off" spellcheck="false" placeholder=${t("billing.summary.couponPlaceholder")} value=${f.couponInput} onInput=${(e) => f.setCouponInput(e.target.value)} />
        <${Button} type="submit" disabled=${f.couponInput.trim() === f.coupon}>${f.coupon && f.couponInput.trim() === f.coupon ? t("billing.summary.applied") : t("billing.summary.apply")}<//>
      </span>
      ${q?.couponMin > 0 && html`<span class="hint">${t("billing.summary.couponMin", { amount: money(q.couponMin) })}</span>`}
    </form>`}
  </section>`;
}

function CreditsFooter({ f, onPay }) {
  const q = f.quote;
  const label = !f.method || f.method.min > f.amount ? t("billing.summary.pickMethod")
    : q ? t("billing.summary.continue", { amount: money(q.pay, q.currency || "USD") }) : t("billing.summary.continuePlain");
  return html`<div class="bill-foot">
    <span class="bill-foot-note hint">${t("billing.summary.checkoutNote")}</span>
    <${Button} variant="primary" loading=${f.paying} disabled=${!f.ready} onClick=${onPay}>${label}<//>
  </div>`;
}

function Redeem({ maintenance }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/account/billing/redeem", { method: "POST", body: { code: code.trim() } });
      setCode("");
      toast(t("billing.redeem.done"));
      refreshAccount();
    } catch (err) {
      setError(err.message || t("billing.redeem.failed"));
    } finally {
      setBusy(false);
    }
  };
  return html`<section class="bill-other" aria-labelledby="bill-redeem-head">
    <h3 class="bill-summary-head" id="bill-redeem-head">${t("billing.redeem.title")}</h3>
    ${maintenance ? html`<p class="hint">${t("billing.redeem.maintenance")}</p>` : html`<form class="bill-inline" onSubmit=${submit}>
      <input class=${cls("field mono", error && "err")} autocomplete="off" spellcheck="false" aria-label=${t("billing.redeem.title")} aria-invalid=${!!error} placeholder=${t("billing.redeem.placeholder")} value=${code} onInput=${(e) => setCode(e.target.value)} />
      <${Button} type="submit" loading=${busy} disabled=${!code.trim()}>${t("billing.redeem.submit")}<//>
    </form>`}
    ${error && html`<p class="hint tone-danger" role="alert">${error}</p>`}
  </section>`;
}

// —— 订阅 ——

/** 订阅价比到手额度多出来的部分（美元计价的套餐才算）：{ amount, percent }，没有时 null */
function planExtra(plan) {
  if (plan.currency !== "USD" || !(plan.price > 0) || !(plan.credits > 0)) return null;
  const extra = plan.credits - plan.price;
  const pct = Math.floor((extra / plan.price) * 100 + 1e-6);
  if (extra <= 0 || pct <= 0) return null;
  const shown = extra >= 1 ? Math.floor(extra + 1e-6) : Math.floor((extra + 1e-6) * 100) / 100;
  return shown > 0 ? { amount: shown, percent: pct } : null;
}

function PlansPanel({ data, webUrl, onBuy }) {
  const sub = data.subscription;
  const current = sub && data.plans.find((p) => p.id === sub.planId);
  return html`<div class="bill-plans">
    <${Notice}>${t("billing.plans.scope")}<//>
    ${sub && html`<section class="bill-current" aria-labelledby="bill-current-head">
      <div class="bill-current-top">
        <h3 class="bill-summary-head" id="bill-current-head">${t("billing.plans.current")}${current?.title ? html` · <span class="bill-current-name">${current.title}</span>` : ""}</h3>
        ${outLink(webUrl, t("billing.plans.manage"))}
      </div>
      <dl class="bill-facts">
        <div><dt>${t("billing.plans.nextRefresh")}</dt><dd>${sub.nextReset > 0 ? dateTime(sub.nextReset) : t("billing.plans.noReset")}</dd></div>
        <div><dt>${t("billing.plans.validity")}</dt><dd>${dateTime(sub.start)} – ${dateTime(sub.end)}</dd></div>
        <div><dt>${t("billing.plans.renewal")}</dt><dd>${t(`billing.plans.renewals.${sub.renewal}`)}</dd></div>
      </dl>
      ${sub.changeScheduled && html`<p class="hint">${t("billing.plans.changeScheduled")}</p>`}
    </section>`}
    ${data.plans.length === 0 ? html`<div class="page-empty bill-empty"><p>${t("billing.plans.empty")}</p></div>` : html`<div class="bill-plan-grid">
      ${data.plans.map((p) => html`<${PlanCard} key=${p.id} plan=${p} sub=${sub} webUrl=${webUrl} onBuy=${onBuy} />`)}
    </div>`}
  </div>`;
}

function PlanCard({ plan, sub, webUrl, onBuy }) {
  const extra = planExtra(plan);
  const isCurrent = sub?.planId === plan.id;
  const reached = !sub && plan.limit > 0 && plan.bought >= plan.limit;
  const credits = plan.credits > 0 ? money(plan.credits) : t("billing.plans.unlimited");
  const reset = resetText(plan.reset);
  let action;
  if (isCurrent) action = html`<${Button} block disabled>${t("billing.plans.currentPlan")}<//>`;
  // 已经有订阅：换套餐会直接扣原订阅保存的支付方式，在网页上做
  else if (sub) action = html`<a class="btn block" href=${webUrl} target="_blank" rel="noopener noreferrer">${t("billing.plans.changeOnWeb")} ↗</a>`;
  else if (reached) action = html`<${Button} block disabled>${t("billing.plans.limitReached")}<//><p class="hint bill-plan-note">${t("billing.plans.limitNote", { count: plan.bought, limit: plan.limit })}</p>`;
  else action = html`<${Button} block onClick=${() => onBuy(plan)}>${t("billing.plans.subscribe")}<//>`;
  return html`<article class=${cls("bill-plan", isCurrent && "on")} aria-label=${plan.title || money(plan.price, plan.currency)}>
    <div class="bill-plan-head">
      <span class="bill-plan-title">${plan.title}</span>
      ${extra && html`<span class="bill-plan-extra">${t("billing.plans.extra", { percent: extra.percent })}</span>`}
    </div>
    ${plan.subtitle && html`<p class="bill-plan-subtitle">${plan.subtitle}</p>`}
    <div class="bill-plan-block">
      <span class="bill-label">${t("billing.plans.price")}</span>
      <span class="bill-plan-price num">${money(plan.price, plan.currency)}</span>
      <span class="hint">${durationText(plan.duration)}</span>
    </div>
    <div class="bill-plan-block">
      <span class="bill-label">${t("billing.plans.credits")}</span>
      <span class="bill-plan-credits num">${credits}</span>
      ${extra && html`<span class="hint">${t("billing.plans.bonusIncluded", { amount: money(extra.amount) })}</span>`}
      ${plan.botBonus > 0 && html`<span class="hint">${t("billing.plans.botBonus", { amount: money(plan.botBonus) })}</span>`}
      ${plan.grantPeriods > 1 && html`<span class="hint">${t("billing.plans.installments", { count: plan.grantPeriods })} · ${t("billing.plans.perPeriod", { period: reset, amount: plan.perPeriod > 0 ? money(plan.perPeriod) : t("billing.plans.unlimited") })}</span>`}
      ${plan.grantPeriods <= 1 && reset && html`<span class="hint">${t("billing.plans.resets", { period: reset })}</span>`}
    </div>
    <div class="bill-plan-action">${action}</div>
  </article>`;
}

/** 买一个新订阅：报价、优惠码、支付方式（自动续费 / 一次性付款），确认后去结账页 */
function PlanPurchase({ plan, data, webUrl, onClose, onStarted }) {
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState("");
  const [methodType, setMethodType] = useState("");
  const [paying, setPaying] = useState(false);
  const [changeOnWeb, setChangeOnWeb] = useState(false);
  useEffect(() => {
    let off = false;
    setError("");
    const q = new URLSearchParams({ planId: String(plan.id) });
    if (coupon) q.set("coupon", coupon);
    api(`/account/billing/subscription/quote?${q}`).then((r) => !off && setQuote(r)).catch((e) => !off && setError(e.message || t("billing.quoteFailed")));
    return () => (off = true);
  }, [coupon]);
  const mode = quote?.mode;
  const purchase = mode === "purchase";
  const methods = purchase && plan.checkout ? (data.subscriptionMethods || []).filter((m) => (!m.usdOnly || plan.currency === "USD") && (m.oneTime ? quote.oneTime : quote.autoRenew)) : [];
  const method = methods.find((m) => m.type === methodType) || methods[0] || null;
  const pay = async () => {
    if (!method || paying) return;
    setPaying(true);
    try {
      onStarted(await api("/account/billing/subscription/pay", { method: "POST", body: { planId: plan.id, method: method.type, coupon } }));
    } catch (e) {
      if (e.data?.code === "subscription_change_on_web") setChangeOnWeb(true);
      else failed(e);
    } finally {
      setPaying(false);
    }
  };
  const due = quote ? money(quote.due, quote.currency) : null;
  const reset = resetText(plan.reset);
  const footer = html`<div class="bill-foot">
    <${Button} onClick=${onClose}>${t("common.cancel")}<//>
    <${Button} variant="primary" loading=${paying} disabled=${!method || !purchase || changeOnWeb} onClick=${pay}>${due ? t("billing.summary.continue", { amount: due }) : t("billing.summary.continuePlain")}<//>
  </div>`;
  return html`<${Sheet} title=${t("billing.buy.title", { plan: plan.title || money(plan.price, plan.currency) })} framed sticky=${paying} onClose=${onClose} footer=${footer}>
    <div class="bill-stack">
      <dl class="bill-rows">
        <${SummaryRow} label=${t("billing.plans.validity")} value=${durationText(plan.duration)} />
        ${reset && html`<${SummaryRow} label=${t("billing.buy.reset")} value=${upperFirst(reset)} />`}
        <${SummaryRow} label=${t("billing.plans.credits")} value=${plan.credits > 0 ? money(plan.credits) : t("billing.plans.unlimited")} />
        ${plan.botBonus > 0 && html`<${SummaryRow} sub label=${t("billing.buy.botBonus")} value=${`+${money(plan.botBonus)}`} />`}
        <${SummaryRow} label=${t("billing.plans.price")} value=${quote ? money(quote.price, quote.currency) : html`<${Spinner} />`} />
        ${quote?.couponApplied && quote.couponDiscount > 0 && html`<${SummaryRow} sub label=${t("billing.summary.coupon")} value=${`-${money(quote.couponDiscount, quote.currency)}`} />`}
        <${SummaryRow} strong label=${t("billing.buy.due")} value=${due ?? html`<${Spinner} />`} />
      </dl>
      ${error && html`<p class="hint tone-danger" role="alert">${error}</p>`}
      ${quote?.promoBonus > 0 && html`<${Notice}>${t("billing.buy.promo", { amount: money(quote.promoBonus) })}<//>`}
      ${(changeOnWeb || mode === "upgrade" || mode === "downgrade") && html`<${Notice} action=${html`<a class="btn sm" href=${webUrl} target="_blank" rel="noopener noreferrer">${t("billing.openWeb")}</a>`}>${t("billing.buy.changeOnWeb")}<//>`}
      ${mode === "current" && html`<${Notice}>${t("billing.buy.current")}<//>`}
      ${mode === "unavailable" && html`<${Notice}>${t("billing.buy.unavailable")}<//>`}
      ${purchase && data.topup?.coupon && html`<form class="bill-coupon" onSubmit=${(e) => (e.preventDefault(), setCoupon(couponInput.trim()))}>
        <span class="bill-label">${t("billing.buy.couponLabel")}</span>
        <span class="bill-inline">
          <input class="field" autocomplete="off" spellcheck="false" placeholder=${t("billing.summary.couponPlaceholder")} value=${couponInput} onInput=${(e) => setCouponInput(e.target.value)} />
          <${Button} type="submit" disabled=${couponInput.trim() === coupon}>${coupon && couponInput.trim() === coupon ? t("billing.summary.applied") : t("billing.summary.apply")}<//>
        </span>
        <span class="hint">${t("billing.buy.couponHint")}</span>
      </form>`}
      ${purchase && html`<fieldset class="bill-pay-methods">
        <legend class="bill-label">${t("billing.credits.method")}</legend>
        ${methods.length === 0 ? html`<p class="hint">${t("billing.credits.noMethods")}</p>` : methods.map((m) => html`<label key=${m.type} class=${cls("bill-opt bill-pay-method", method?.type === m.type && "on")}>
          <input type="radio" name="bill-sub-method" checked=${method?.type === m.type} onChange=${() => setMethodType(m.type)} />
          <span><span class="bill-method-name">${methodName(m)}</span><span class="hint">${m.oneTime ? t("billing.buy.oneTime") : t("billing.buy.autoRenew")}</span></span>
        </label>`)}
      </fieldset>`}
      ${purchase && method && html`<p class="hint">${method.oneTime ? t("billing.buy.oneTimeNote") : t("billing.buy.autoRenewNote")}</p>`}
      ${purchase && html`<p class="hint">${t("billing.buy.policy", { policy: html`<a class="text" href=${POLICY_URL} target="_blank" rel="noopener noreferrer">${t("billing.buy.policyName")}</a>` })}</p>`}
    </div>
  <//>`;
}

// —— 付款 ——

/**
 * 一笔订单的付款：结账页（在浏览器里）或微信二维码，等到账。开着时每 3 秒查一次，切回窗口时立刻查一次。
 * resumed：打开充值弹窗时找回的未付完的订单。
 */
function PaymentStatus({ order, onClose, onDone }) {
  const [status, setStatus] = useState(order.status || "pending");
  const [checking, setChecking] = useState(false);
  const [closing, setClosing] = useState(false);
  const live = useRef(true);
  const check = async (manual) => {
    if (manual) setChecking(true);
    try {
      const r = await api(`/account/billing/orders/${encodeURIComponent(order.tradeNo)}`);
      if (!live.current) return;
      setStatus(r.status);
      if (r.status === "success") onDone();
    } catch (e) {
      if (manual) failed(e);
    } finally {
      if (manual) setChecking(false);
    }
  };
  useEffect(() => {
    // 下单时服务端说这笔已经到账（没有结账页）：直接算完成，刷新余额
    if (order.status === "success") onDone();
    return () => void (live.current = false);
  }, []);
  useEffect(() => {
    if (status !== "pending") return;
    const timer = setInterval(() => check(false), POLL_MS);
    const onFocus = () => document.visibilityState === "visible" && check(false);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [status]);
  const cancel = async () => {
    const ok = await confirmSheet({ title: t("billing.pay.cancelTitle"), body: t("billing.pay.cancelBody"), confirmLabel: t("billing.pay.cancel"), danger: true });
    if (!ok) return;
    setClosing(true);
    try {
      const r = await api(`/account/billing/orders/${encodeURIComponent(order.tradeNo)}/cancel`, { method: "POST", body: {} });
      if (r.status === "success") {
        setStatus("success");
        onDone();
      } else if (r.status === "pending") toast(t("billing.pay.cancelPending"), "err");
      else {
        toast(t("billing.pay.cancelled"));
        onClose();
      }
    } catch (e) {
      failed(e);
    } finally {
      setClosing(false);
    }
  };
  const pending = status === "pending";
  const title = status === "success" ? t("billing.pay.success") : status === "expired" ? t("billing.pay.expired") : status === "failed" ? t("billing.pay.failed")
    : order.resumed ? t("billing.pay.resumed") : order.qr ? t("billing.pay.scan") : t("billing.pay.title");
  const footer = html`<div class="bill-foot">
    ${pending ? html`<${Button} variant="ghost" loading=${closing} onClick=${cancel}>${t("billing.pay.cancel")}<//>
      <span class="bill-foot-gap"></span>
      <${Button} loading=${checking} onClick=${() => check(true)}>${t("billing.pay.check")}<//>
      ${order.url && html`<${Button} variant="primary" icon="ext" onClick=${() => window.open(order.url, "_blank", "noopener")}>${t("billing.pay.open")}<//>`}`
    : html`<${Button} variant="primary" data-autofocus onClick=${onClose}>${t("billing.pay.done")}<//>`}
  </div>`;
  return html`<${Sheet} title=${title} framed sticky=${pending} onClose=${onClose} footer=${footer}>
    <div class="bill-stack bill-pay" aria-live="polite">
      ${pending && order.qr && html`<div class="qr-flow"><img class="qr-img" src=${order.qr} alt=${t("billing.pay.scan")} /><p class="hint">${t("billing.pay.scanHint")}</p></div>`}
      ${pending && !order.qr && html`<p class="body">${order.resumed ? t("billing.pay.resumedBody") : order.opened ? t("billing.pay.openedBody") : t("billing.pay.openBody")}</p>`}
      ${pending && order.provider === "paddle" && html`<p class="hint">${t("billing.pay.paddleNote")}</p>`}
      ${pending && html`<p class="qr-wait"><${Spinner} />${t("billing.pay.waiting")}</p>`}
      ${status === "success" && html`<p class="bill-pay-done"><span class="bill-done-mark" aria-hidden="true"><${Icon} name="check" size="sm" strong /></span>${order.purpose === "subscription" ? t("billing.pay.successSubscription") : t("billing.pay.successTopup")}</p>`}
      ${status === "expired" && html`<p class="body">${t("billing.pay.expiredBody")}</p>`}
      ${status === "failed" && html`<p class="body">${t("billing.pay.failedBody")}</p>`}
      <p class="bill-order hint"><span>${t("billing.pay.orderNo")}</span><code>${order.tradeNo}</code><${CopyButton} text=${order.tradeNo} label=${t("billing.pay.copyOrder")} /></p>
    </div>
  <//>`;
}
