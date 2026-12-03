/**
 * WhatsApp 的连接界面（真实浏览器，假的 WhatsApp 连接）：设置 › 聊天渠道里添加 → 二维码和风险提示 → 手机扫码 →
 * 已连接（提示去「给自己发消息」的对话）→ 管理里打开「其他人可以申请使用」。
 * 没有浏览器的最小 CI 镜像上跳过。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { fakeWhatsApp, mockOpenAI, signIn, until } from "./helpers.js";

const require = createRequire(import.meta.url);
let chromium: any;
try { ({ chromium } = require("playwright")); }
catch { try { ({ chromium } = require(require.resolve("playwright-core", { paths: [path.join(import.meta.dirname, "../site")] }))); } catch { /* Browser QA is optional on minimal CI images. */ } }
const chrome = process.env.AMB_TEST_CHROME || chromium?.executablePath();
const browserAvailable = !!chromium && chrome && fs.existsSync(chrome);
const USER = { id: "5511999990000:7@s.whatsapp.net", lid: "123456:7@lid", name: "Eu" };
const wa = fakeWhatsApp(USER);
let app: App, llm: Awaited<ReturnType<typeof mockOpenAI>>, root: string, base: string, browser: any;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "amb-whatsapp-ui-"));
  llm = await mockOpenAI({ key: "gw-key" });
  app = new App(loadConfig({ dataDir: root, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "gw-key", AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9" } }), { printQrToTerminal: false, whatsappOpen: wa.open });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
  if (browserAvailable) browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
});
afterAll(async () => { await browser?.close(); await app?.stop(); await llm?.close(); fs.rmSync(root, { recursive: true, force: true }); });

describe.skipIf(!browserAvailable)("WhatsApp 连接界面", () => {
  it("添加、扫码、连上，再打开「其他人可以申请使用」", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    await signIn(page, base);
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.addInitScript(() => { try { localStorage.setItem("amb-lang", "zh-CN"); } catch { /* 私密窗口 */ } });
    try {
      await page.goto(`${base}/#/settings/connections`);
      const row = page.locator("#set-add-channel-whatsapp");
      await row.waitFor({ timeout: 15_000 });
      expect(await row.textContent()).toContain("用手机 WhatsApp 扫码");
      await row.getByRole("button", { name: "连接" }).click();

      // 弹窗一打开就取二维码；二维码下面写明这不是官方接口
      const login = await wa.conn(0);
      login.emit("connection.update", { qr: "ref-0,noise,identity,adv" });
      // 弹窗的标题跟着进度变（连接 WhatsApp → 正在连接… → 已连接），都带渠道名
      const sheet = page.getByRole("dialog", { name: /WhatsApp/ });
      await sheet.locator("img.qr-img").waitFor({ timeout: 15_000 });
      const before = await sheet.textContent();
      expect(before).toContain("连接WhatsApp");
      expect(before).toContain("已关联的设备");
      expect(before).toContain("不是官方的机器人接口");
      if (process.env.AMB_UI_SHOTS) await page.screenshot({ path: path.join(process.env.AMB_UI_SHOTS, "whatsapp-qr.png") });

      // 手机扫了：二维码变淡打勾；平台让重连一次，连上后渠道用新的登录态自己连
      fs.mkdirSync(login.dir, { recursive: true });
      fs.writeFileSync(path.join(login.dir, "creds.json"), JSON.stringify({ me: { id: USER.id } }));
      login.emit("connection.update", { isNewLogin: true });
      await sheet.locator(".qr-box.scanned").waitFor({ timeout: 10_000 });
      login.emit("connection.update", { connection: "close", lastDisconnect: { error: Object.assign(new Error("restart required"), { output: { statusCode: 515 } }) } });
      (await wa.conn(1)).emit("connection.update", { connection: "open" });
      (await wa.conn(2)).emit("connection.update", { connection: "open" });

      // 已连接：告诉用户去哪里发第一句话，能直接打开那个对话
      await sheet.getByText("在 WhatsApp 里打开和自己的对话").waitFor({ timeout: 15_000 });
      const done = await sheet.textContent();
      expect(done).toContain("WhatsApp已连接");
      expect(done).toContain("你的WhatsApp已经是主人");
      expect(done).toContain("只在你「给自己发消息」的对话里回复");
      await until(async () => (await sheet.locator("a.btn").getAttribute("href").catch(() => "")) === "https://wa.me/5511999990000");
      if (process.env.AMB_UI_SHOTS) await page.screenshot({ path: path.join(process.env.AMB_UI_SHOTS, "whatsapp-connected.png") });
      await sheet.getByRole("button", { name: "完成" }).click();

      // 列表里是一个已连接的账号；管理里能打开「其他人可以申请使用」
      const account = page.locator('[id^="set-channel-whatsapp-"]');
      await account.waitFor({ timeout: 10_000 });
      expect(await page.locator("#set-add-channel-whatsapp").count()).toBe(0);
      const key = (await account.getAttribute("id"))!.replace("set-channel-whatsapp-", "");
      await account.getByRole("button", { name: "管理" }).click();
      const manage = page.getByRole("dialog", { name: /WhatsApp/ });
      const others = manage.getByRole("switch", { name: "其他人可以申请使用" });
      await others.waitFor({ timeout: 10_000 });
      expect(await others.getAttribute("aria-checked")).toBe("false");
      expect(await manage.textContent()).toContain("+5511999990000");
      await others.click();
      await until(async () => (await others.getAttribute("aria-checked")) === "true");
      expect(app.store.getMessengerAccount(key, "whatsapp")?.credentials.others).toBe("request");
      if (process.env.AMB_UI_SHOTS) await page.screenshot({ path: path.join(process.env.AMB_UI_SHOTS, "whatsapp-manage.png") });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 90_000);
});
