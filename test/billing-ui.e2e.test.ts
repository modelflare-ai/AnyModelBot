/**
 * 应用里的充值窗口：加密货币排第一、默认选中，标着多送的比例，订单摘要列出这笔加赠（真实浏览器）。
 * 支付方式和比例按 Modelflare 充值页的规则从 /topup/info 整理（src/account/billing.ts 的真实代码）；
 * 页面上只换掉账户状态和充值接口的网络回复。没有浏览器的最小 CI 镜像上跳过。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { billingOverview, type BillingAccount } from "../src/account/billing.js";
import { mockOpenAI, signIn } from "./helpers.js";

const require = createRequire(import.meta.url);
let chromium: any;
try { ({ chromium } = require("playwright")); }
catch { try { ({ chromium } = require(require.resolve("playwright-core", { paths: [path.join(import.meta.dirname, "../site")] }))); } catch { /* Browser QA is optional on minimal CI images. */ } }
const chrome = process.env.AMB_TEST_CHROME || chromium?.executablePath();
const browserAvailable = !!chromium && chrome && fs.existsSync(chrome);

/** Modelflare /api/user/topup/info 现在的样子：加密货币在清单最前，多送 3% */
const TOPUP_INFO = {
  enable_stripe_topup: true,
  pay_methods: [{ name: "Stripe", type: "stripe", min_topup: 5 }],
  stripe_min_topup: 5,
  max_topup: 10000,
  amount_options: [10, 50, 100],
  bonus_amounts: { 100: 10 },
  stripe_payment_methods: [{ type: "crypto", name: "Crypto" }, { type: "card", name: "Card" }, { type: "alipay", name: "Alipay" }, { type: "more", name: "More methods" }],
  stripe_local_payment_methods: [{ type: "pix", name: "Pix" }],
  card_payment_providers: ["stripe"],
  crypto_payment_provider: "nowpayments",
  crypto_bonus_percent: 3,
  billing_denomination_version: 3,
};

const ACCOUNT = {
  state: "signed_in",
  profileState: "ready",
  balanceUsd: 12.34,
  bot: { balanceUsd: 0.5, remainingPercent: 50 },
  lowBalance: false,
  alerts: { lowBalanceUsd: 1, push: false },
  topupUrl: "https://modelflare.dev/billing",
  error: "",
};

let app: App, llm: Awaited<ReturnType<typeof mockOpenAI>>, root: string, base: string, browser: any, overview: unknown;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "amb-billing-ui-e2e-"));
  llm = await mockOpenAI({ models: ["gpt-4o-mock"], reply: () => "好的" });
  app = new App(loadConfig({ dataDir: root, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "test-key", AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", AMB_DEFAULT_MODEL: "gpt-4o-mock" } }), { printQrToTerminal: false });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
  const account: BillingAccount = {
    billingCall: async (_m, p) => (p === "/topup/info"
      ? { status: 200, isJson: true, json: { success: true, data: TOPUP_INFO } }
      : { status: 200, isJson: true, json: { success: false, message: "nope" } }),
  };
  overview = { ...(await billingOverview(account)), webUrl: "https://modelflare.dev/billing" };
  if (browserAvailable) browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => { await browser?.close(); await app?.stop(); await llm?.close(); fs.rmSync(root, { recursive: true, force: true }); });

async function openTopup() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  // 当成用内置网关、已登录 Modelflare 的应用
  await page.route("**/amb/api/modelflare", async (route: any) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), mode: "managed", connected: true } });
  });
  await page.route(/\/amb\/api\/account(\?.*)?$/, (route: any) => route.fulfill({ json: ACCOUNT }));
  await page.route(/\/amb\/api\/account\/billing(\?.*)?$/, (route: any) => route.fulfill({ json: overview }));
  await page.route("**/amb/api/account/billing/resume", (route: any) => route.fulfill({ json: { order: null } }));
  await page.route("**/amb/api/account/billing/quote", async (route: any) => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: { pay: body.amount, base: body.amount, invoiceFee: 0, currency: "USD", couponApplied: false, couponDiscount: 0, couponMin: 0, taxExclusive: false } });
  });
  await signIn(page, base);
  await page.addInitScript(() => { try { localStorage.setItem("amb-lang", "zh-CN"); } catch { /* 私密窗口 */ } });
  await page.goto(`${base}/#/settings/modelflare`);
  await page.getByRole("button", { name: "充值" }).first().click();
  await page.locator(".bill-methods").waitFor({ timeout: 15_000 });
  return page;
}

describe.skipIf(!browserAvailable)("应用里的充值：加密货币（浏览器）", () => {
  it("排第一并默认选中，标着 +3%；摘要里按金额另加 3%，换成银行卡就没有", async () => {
    const page = await openTopup();
    try {
      const names = await page.locator(".bill-method .bill-method-name").allTextContents();
      expect(names).toEqual(["加密货币", "银行卡", "支付宝", "Pix", "更多支付方式"]);
      const crypto = page.locator(".bill-method").first();
      expect(await crypto.getAttribute("aria-checked")).toBe("true");
      expect((await crypto.locator(".bill-method-rate").textContent())?.trim()).toBe("+3%");
      // 只有加密货币那一项有比例
      expect(await page.locator(".bill-method-rate").count()).toBe(1);
      expect(await page.locator(".bill-step p.hint", { hasText: "USDT" }).textContent()).toContain("3%");

      // 默认第一档 $10：没有档位赠送，加密货币多送 $0.30
      const summary = page.locator(".bill-summary");
      await expect.poll(() => summary.locator(".bill-row", { hasText: "加密货币加赠" }).textContent()).toContain("+$0.30");
      expect(await summary.locator(".bill-row", { hasText: "到账额度" }).textContent()).toContain("$10.30");

      // $100：档位送 10%，加密货币另送 3%
      await page.locator(".bill-preset", { hasText: "$100" }).first().click();
      await expect.poll(() => summary.locator(".bill-row", { hasText: "到账额度" }).textContent()).toContain("$113");
      expect(await summary.locator(".bill-row", { hasText: "加密货币加赠" }).textContent()).toContain("+$3");

      // 换成银行卡：不再有加密货币加赠
      await page.locator(".bill-method", { hasText: "银行卡" }).click();
      await expect.poll(() => summary.locator(".bill-row", { hasText: "加密货币加赠" }).count()).toBe(0);
      expect(await summary.locator(".bill-row", { hasText: "到账额度" }).textContent()).toContain("$110");
      await page.locator(".bill-sheet").screenshot({ path: path.join(root, "card.png") }).catch(() => {});
    } finally {
      await page.close();
    }
  }, 60_000);
});
