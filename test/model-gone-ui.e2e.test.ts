/**
 * 当前模型已不在这个服务的模型列表里（下线、改名、换了 Key）：输入框上方先说一句，给「换一个模型」（真实浏览器）。
 * 发消息时服务端会把它换掉（src/core/model-check.ts，内置网关下）；这一轮里模型变了，done 里带 modelChanged，页面重新读。
 * 没有浏览器的最小 CI 镜像上跳过浏览器用例。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { mockOpenAI, signIn, uiToken } from "./helpers.js";

const require = createRequire(import.meta.url);
let chromium: any;
try { ({ chromium } = require("playwright")); }
catch { try { ({ chromium } = require(require.resolve("playwright-core", { paths: [path.join(import.meta.dirname, "../site")] }))); } catch { /* Browser QA is optional on minimal CI images. */ } }
const chrome = process.env.AMB_TEST_CHROME || chromium?.executablePath();
const browserAvailable = !!chromium && chrome && fs.existsSync(chrome);

let app: App, llm: Awaited<ReturnType<typeof mockOpenAI>>, root: string, base: string, browser: any;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "amb-model-gone-e2e-"));
  llm = await mockOpenAI({ models: ["gpt-4o-mock", "gpt-5o-mock"], reply: () => "好的" });
  // 全局默认是一个列表里已经没有的模型
  app = new App(loadConfig({ dataDir: root, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "test-key", AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", AMB_DEFAULT_MODEL: "gpt-4-retired" } }), { printQrToTerminal: false });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
  if (browserAvailable) browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => { await browser?.close(); await app?.stop(); await llm?.close(); fs.rmSync(root, { recursive: true, force: true }); });

describe("模型变了，页面会知道", () => {
  it("这一轮里会话的模型变了：done 里带 modelChanged；没变就不带", async () => {
    const send = async (text: string) => {
      const res = await fetch(`${base}/amb/api/bots/default/chat/stream`, { method: "POST", headers: { "content-type": "application/json", "x-amb-token": uiToken(base) }, body: JSON.stringify({ text }) });
      const body = await res.text();
      return JSON.parse(/event: done\ndata: (.*)\n/.exec(body)![1]);
    };
    expect(await send("/model gpt-5o-mock")).toMatchObject({ modelChanged: true });
    expect((await send("/model gpt-5o-mock")).modelChanged).toBeUndefined();
  });
});

describe.skipIf(!browserAvailable)("当前模型不在列表里（浏览器）", () => {
  it("输入框上方说明，点「换一个模型」打开模型选择器；换了以后不再提示", async () => {
    // 上一个用例给会话选过模型：清掉，回到跟随全局默认（列表里没有的那个）
    app.store.setConversationModel("default:web:console", "");
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
    try {
      await signIn(page, base);
      await page.addInitScript(() => { try { localStorage.setItem("amb-lang", "zh-CN"); } catch { /* 私密窗口 */ } });
      await page.goto(`${base}/#/chat/default`);
      const bar = page.locator(".ref-check");
      await bar.waitFor({ timeout: 15_000 });
      expect(await bar.textContent()).toContain("当前模型「gpt-4-retired」不在这个服务的模型列表里了");
      await bar.locator(".ref-switch").click();
      const picker = page.locator(".model-picker");
      await picker.waitFor();
      await picker.getByText("gpt-4o-mock", { exact: true }).click();
      await bar.waitFor({ state: "detached" });
      expect(app.store.getConversation("default:web:console")?.model).toBe("gpt-4o-mock");
    } finally {
      await page.close();
    }
  });
});
