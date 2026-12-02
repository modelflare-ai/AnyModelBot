/**
 * 切换 Key 后的提示（第 19 项）在主区最上面：窗口角上的东西不能盖住它（真实浏览器）。
 * Windows 桌面版右上角是系统画的最小化 / 最大化 / 关闭（点击归系统），提示自己的关闭钮落到它们底下就点不到，
 * 点下去反而把应用关了（用户反馈 2026-12）；侧栏收起时左上角浮着顶部三个按钮。没有浏览器的最小 CI 镜像上跳过。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { mockOpenAI, signIn } from "./helpers.js";

const require = createRequire(import.meta.url);
let chromium: any;
try { ({ chromium } = require("playwright")); }
catch { try { ({ chromium } = require(require.resolve("playwright-core", { paths: [path.join(import.meta.dirname, "../site")] }))); } catch { /* Browser QA is optional on minimal CI images. */ } }
const chrome = process.env.AMB_TEST_CHROME || chromium?.executablePath();
const browserAvailable = !!chromium && chrome && fs.existsSync(chrome);

/** 桌面版 Windows 的界面（index.html 按 UA 加 win-app）；普通浏览器里没有 env(titlebar-area-*)，窗口按钮按回退宽度 138 × 64 算 */
const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) AnyModelBot/0.1.50 Chrome/140.0.0.0 Electron/38.0.0 Safari/537.36";
const CAPTION = { w: 138, h: 64 };

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

let app: App, llm: Awaited<ReturnType<typeof mockOpenAI>>, root: string, base: string, browser: any;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "amb-key-notice-e2e-"));
  llm = await mockOpenAI({ models: ["gpt-4o-mock"], reply: () => "好的" });
  app = new App(loadConfig({ dataDir: root, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "test-key", AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", AMB_DEFAULT_MODEL: "gpt-4o-mock" } }), { printQrToTerminal: false });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
  if (browserAvailable) browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => { await browser?.close(); await app?.stop(); await llm?.close(); fs.rmSync(root, { recursive: true, force: true }); });

/**
 * 提示只在内置网关（managed）下给：测试的应用接的是外部端点，这里在页面上给 /modelflare 的结果加上提示，
 * 关闭（DELETE /account/key-notice）之后不再加
 */
async function open(userAgent?: string) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: "zh-CN", ...(userAgent ? { userAgent } : {}) });
  let notice = true;
  await page.route("**/amb/api/modelflare", async (route: any) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), ...(notice ? { keyChangeNotice: "e2e" } : {}) } });
  });
  await page.route("**/amb/api/account/key-notice", async (route: any) => {
    notice = false;
    await route.fulfill({ json: { ok: true } });
  });
  (page as any).noticeOn = () => notice;
  await signIn(page, base);
  await page.addInitScript(() => { try { localStorage.setItem("amb-lang", "zh-CN"); } catch { /* 私密窗口 */ } });
  await page.goto(`${base}/#/chat/default`);
  await page.locator(".key-change-note .icon-btn").waitFor({ timeout: 15_000 });
  await page.locator(".chat > .chat-head").waitFor();
  return page;
}

describe.skipIf(!browserAvailable)("切换 Key 的提示不被窗口角上的按钮盖住（浏览器）", () => {
  it("Windows 桌面版：关闭钮在窗口按钮左边，下面的顶栏不再伸进角里；关掉后顶栏回到角上", async () => {
    const page = await open(WIN_UA);
    try {
      expect(await page.evaluate(() => document.documentElement.classList.contains("win-app"))).toBe(true);
      const vw = page.viewportSize()!.width;
      const caption = { x: vw - CAPTION.w, y: 0, width: CAPTION.w, height: CAPTION.h };
      const close = (await page.locator(".key-change-note .icon-btn").boundingBox())!;
      expect(overlaps(close, caption)).toBe(false);
      expect(close.x + close.width).toBeLessThanOrEqual(caption.x);
      // 提示占着窗口按钮那一行：对话顶栏在它下面，不压住它，右边也不再空出窗口按钮的宽度
      const note = (await page.locator(".key-change-note .notice").boundingBox())!;
      const head = (await page.locator(".chat > .chat-head").boundingBox())!;
      expect(head.y).toBeGreaterThanOrEqual(note.y + note.height - 0.5);
      const headPad = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".chat > .chat-head")!).paddingRight));
      expect(headPad).toBeLessThan(CAPTION.w);
      // 关掉：提示没了，顶栏回到窗口按钮那一行，最右的按钮让出窗口按钮
      await page.locator(".key-change-note .icon-btn").click();
      await page.locator(".key-change-note").waitFor({ state: "detached" });
      expect((page as any).noticeOn()).toBe(false);
      // 顶栏的外边距、内边距跟着主区一起滑（--dur-slow），滑完再量
      await page.waitForTimeout(800);
      expect((await page.locator(".chat > .chat-head").boundingBox())!.y).toBeLessThan(1);
      const buttons = await page.locator(".chat > .chat-head .icon-btn").evaluateAll((els: Element[]) => els.map((e) => e.getBoundingClientRect().right));
      expect(Math.max(...buttons)).toBeLessThanOrEqual(caption.x);
    } finally {
      await page.close();
    }
  });

  it("侧栏收起：提示从左上角浮动按钮的右边开始", async () => {
    const page = await open();
    try {
      await page.locator(".side-top .icon-btn").first().click();
      const rail = page.locator(".side-rail");
      await rail.waitFor();
      await page.waitForFunction(() => document.querySelector(".app")?.classList.contains("side-off"));
      // 侧栏滑出、主区左边让位的过渡结束后再量
      await page.waitForTimeout(800);
      const r = (await rail.boundingBox())!;
      const note = (await page.locator(".key-change-note .notice").boundingBox())!;
      expect(overlaps(r, note)).toBe(false);
      expect(note.x).toBeGreaterThanOrEqual(r.x + r.width);
    } finally {
      await page.close();
    }
  });
});
