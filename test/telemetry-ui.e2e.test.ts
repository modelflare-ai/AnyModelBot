/**
 * 匿名使用统计的界面（真实浏览器）：升级上来还没看过说明时主界面顶部有一条说明，「查看内容」打开会发送的原样 JSON
 * 并记成看过；设置 › 隐私与安全里有开关，关掉后本机计数删掉；窄窗不横向滚动。没有浏览器的最小 CI 镜像上跳过。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { listen, signIn } from "./helpers.js";

const require = createRequire(import.meta.url);
let chromium: any;
try { ({ chromium } = require("playwright")); }
catch { try { ({ chromium } = require(require.resolve("playwright-core", { paths: [path.join(import.meta.dirname, "../site")] }))); } catch { /* Browser QA is optional on minimal CI images. */ } }
const chrome = process.env.AMB_TEST_CHROME || chromium?.executablePath();
const browserAvailable = !!chromium && chrome && fs.existsSync(chrome);
const shots = process.env.AMB_TEST_SHOTS || "";
let app: App, llm: Awaited<ReturnType<typeof listen>>, root: string, base: string, browser: any;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "amb-telemetry-ui-"));
  llm = await listen(async (_req, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "mock-model", object: "model" }] })));
  // 上报地址指向一个不收的端口：这里只看界面，不看发送
  app = new App(loadConfig({ dataDir: root, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "test-key", AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", AMB_TELEMETRY: "1", AMB_TELEMETRY_URL: "http://127.0.0.1:9/usage" } }), { printQrToTerminal: false });
  await app.start();
  app.setDefaultModel("mock-model");
  base = app.web!.url.replace(/\/$/, "");
  if (browserAvailable) browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
});
afterAll(async () => { await browser?.close(); await app?.stop(); await llm?.close(); fs.rmSync(root, { recursive: true, force: true }); });

describe.skipIf(!browserAvailable)("匿名使用统计界面", () => {
  it("顶部说明 → 查看内容 → 设置里关掉", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
    await signIn(page, base);
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.addInitScript(() => { try { localStorage.setItem("amb-lang", "zh-CN"); } catch { /* 私密窗口 */ } });
    try {
      await page.goto(`${base}/#/chat/default`);
      await page.waitForSelector(".telemetry-note", { timeout: 15_000 });
      expect(await page.locator(".telemetry-note").innerText()).toContain("匿名使用统计");
      if (shots) await page.screenshot({ path: path.join(shots, "telemetry-note.png") });

      await page.getByRole("button", { name: "查看内容" }).click();
      await page.waitForSelector(".telemetry-json");
      const json = JSON.parse(await page.locator(".telemetry-json").innerText());
      expect(json).toMatchObject({ schema: 1, app: { locale: "zh-CN" } });
      expect(json.counters["ui_view.chat"]).toBe(1);
      expect(await page.locator(".telemetry-preview").innerText()).toContain("还没有发送过");
      if (shots) await page.screenshot({ path: path.join(shots, "telemetry-preview.png") });
      await page.keyboard.press("Escape");
      await page.waitForSelector(".telemetry-json", { state: "detached" });
      await page.waitForSelector(".telemetry-note", { state: "detached" });
      expect(app.telemetryStatus().noticeSeen).toBe(true);

      await page.goto(`${base}/#/settings/privacy`);
      const sw = page.getByRole("switch", { name: "匿名使用统计" });
      await sw.waitFor();
      expect(await sw.getAttribute("aria-checked")).toBe("true");
      if (shots) await page.screenshot({ path: path.join(shots, "telemetry-settings.png") });
      await sw.click();
      await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="匿名使用统计"]')?.getAttribute("aria-checked") === "false");
      await expect.poll(() => app.telemetryStatus().enabled).toBe(false);
      expect(app.store.usage.days()).toEqual([]);
      expect(app.store.getKV("telemetry.install")).toBeUndefined();

      // 窄窗：说明一行和按钮换行，不出横向滚动
      await sw.click();
      await expect.poll(() => app.telemetryStatus().enabled).toBe(true);
      app.store.deleteKV("telemetry.notice");
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto(`${base}/#/chat/default`);
      await page.reload();
      await page.waitForSelector(".telemetry-note");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (shots) await page.screenshot({ path: path.join(shots, "telemetry-note-narrow.png") });
      await page.getByRole("button", { name: "知道了" }).click();
      await page.waitForSelector(".telemetry-note", { state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
