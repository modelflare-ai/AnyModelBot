/** 应用设置（设置页的常规、模型、搜索等）和侧栏分组。 */
import { REASONING_EFFORTS, ZOOMS, saveConfigFile } from "../../config.js";
import { SEARCH_PROVIDERS, normalizeSearxUrl, type SearchProvider } from "../../tools/search.js";
import { normalizeLang, setLangPref, t, type LangPref } from "../../i18n/index.js";
import { SIDEBAR_LAYOUT_KEY, sanitizeSidebarLayout, withoutRemovedCatalog } from "../../domain/sidebar-layout.js";
import { HttpError, readJson, send, type Route, type WebContext } from "../http.js";
import { UI_COUNTERS, telemetry, type CounterName } from "../../telemetry/index.js";

export function settingsRoutes(ctx: WebContext): Route {
  const { app, host, token } = ctx;
  const cfg = app.config;
  return async (req, res, url, seg, p, m) => {
    if (p === "/settings") {
      if (m === "PUT") {
        const b = await readJson(req);
        if (b.keepAwakeForRules !== undefined) {
          if (typeof b.keepAwakeForRules !== "boolean") throw new HttpError(400, "keepAwakeForRules must be boolean");
          app.store.setKV("rules.keepAwake", String(b.keepAwakeForRules));
        }
        if (b.defaultModel !== undefined) app.setDefaultModel(String(b.defaultModel));
        if (b.reasoningEffort !== undefined) {
          const effort = REASONING_EFFORTS.find((x) => x === b.reasoningEffort);
          if (!effort) throw new HttpError(400, t("web.badReasoningEffort"));
          app.setReasoningEffort(effort);
        }
        if (b.imageModel !== undefined || b.videoModel !== undefined) {
          app.setMediaModels({
            ...(b.imageModel !== undefined ? { imageModel: String(b.imageModel) } : {}),
            ...(b.videoModel !== undefined ? { videoModel: String(b.videoModel) } : {}),
          });
        }
        if (b.closeToTray !== undefined) {
          cfg.ui.closeToTray = !!b.closeToTray;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), closeToTray: cfg.ui.closeToTray }));
        }
        if (b.autoDownloadUpdates !== undefined) {
          if (typeof b.autoDownloadUpdates !== "boolean") throw new HttpError(400, "autoDownloadUpdates must be boolean");
          cfg.ui.autoDownloadUpdates = b.autoDownloadUpdates;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), autoDownloadUpdates: cfg.ui.autoDownloadUpdates }));
          app.desktop?.updates?.setAutoDownload(cfg.ui.autoDownloadUpdates);
        }
        if (b.zoom !== undefined) {
          const z = Number(b.zoom);
          if (!ZOOMS.includes(z)) throw new HttpError(400, t("web.badZoom"));
          cfg.ui.zoom = z;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), zoom: z }));
          app.desktop?.applyZoom(z);
        }
        if (b.lang !== undefined) {
          const l = b.lang === "system" ? "system" : normalizeLang(b.lang);
          if (!l) throw new HttpError(400, t("web.badLang"));
          cfg.ui.lang = l as LangPref;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), lang: l }));
          setLangPref(cfg.ui.lang);
        }
        if (b.telemetry !== undefined) {
          if (typeof b.telemetry !== "boolean") throw new HttpError(400, "telemetry must be boolean");
          try {
            app.setTelemetry(b.telemetry);
          } catch (e) {
            throw new HttpError(409, (e as Error).message);
          }
        }
        if (b.autostart !== undefined) {
          if (!app.desktop?.autostart().supported) throw new HttpError(400, t("web.noAutostart"));
          app.desktop.setAutostart(!!b.autostart);
        }
        if (b.webSearch && typeof b.webSearch === "object") {
          const w = b.webSearch as Record<string, unknown>;
          if (w.provider !== undefined && !SEARCH_PROVIDERS.includes(w.provider as SearchProvider)) throw new HttpError(400, t("web.badSearchProvider"));
          const url = w.url === undefined ? undefined : normalizeSearxUrl(String(w.url));
          if (url === undefined && w.url !== undefined) throw new HttpError(400, t("web.badSearchUrl"));
          app.setWebSearch({
            ...(w.provider !== undefined ? { provider: w.provider as SearchProvider } : {}),
            ...(w.key !== undefined ? { key: String(w.key).trim() } : {}),
            ...(url !== undefined ? { url } : {}),
          });
        }
      } else if (m !== "GET") throw new HttpError(405, "method not allowed");
      return send(res, 200, {
        defaultModel: cfg.llm.defaultModel,
        reasoningEffort: cfg.llm.reasoningEffort,
        imageModel: cfg.media.imageModel,
        videoModel: cfg.media.videoModel,
        closeToTray: cfg.ui.closeToTray,
        keepAwakeForRules: app.store.getKV("rules.keepAwake") === "true",
        autoDownloadUpdates: cfg.ui.autoDownloadUpdates,
        autoUpdateSupported: !!app.desktop?.updates,
        zoom: cfg.ui.zoom,
        lang: cfg.ui.lang,
        autostart: app.desktop ? app.desktop.autostart() : { supported: false, on: false },
        desktop: !!app.desktop,
        listen: { host, port: ctx.boundPort, tokenRequired: !!token },
        dataDir: cfg.dataDir,
        webSearch: app.webSearchView(),
        telemetry: app.telemetryStatus(),
      });
    }
    // 匿名使用统计：现在会发送的那一份（设置 › 隐私与安全「查看会发送的内容」）；关着时 report 是 null
    if (p === "/telemetry" && m === "GET") return send(res, 200, { status: app.telemetryStatus(), report: app.telemetryPreview() });
    // 界面显示了统计的说明（登录页那一行、升级后的说明）：之后才开始发送
    if (p === "/telemetry/notice" && m === "POST") {
      telemetry.markNotice();
      return send(res, 200, { status: app.telemetryStatus() });
    }
    // 界面打开了哪个页面：只收 schema.ts 里 UI_COUNTERS 的两项，取值不在清单里的丢弃
    if (p === "/telemetry/ui" && m === "POST") {
      const b = await readJson(req);
      const name = String(b.name ?? "") as CounterName;
      if (UI_COUNTERS.has(name)) telemetry.count(name, String(b.value ?? ""));
      return send(res, 200, { ok: true });
    }
    // 侧栏分组（domain/sidebar-layout.ts）：还没存过时 layout 为 null，界面用默认的两个分组
    if (p === "/sidebar-layout") {
      if (m === "PUT") {
        const layout = withoutRemovedCatalog(sanitizeSidebarLayout((await readJson(req)).layout), (id) => app.botInstaller.isRemoved(id));
        if (!layout) throw new HttpError(400, "bad sidebar layout");
        app.store.setKV(SIDEBAR_LAYOUT_KEY, JSON.stringify(layout));
        return send(res, 200, { layout });
      }
      if (m !== "GET") throw new HttpError(405, "method not allowed");
      let layout = null;
      try {
        layout = withoutRemovedCatalog(sanitizeSidebarLayout(JSON.parse(app.store.getKV(SIDEBAR_LAYOUT_KEY) ?? "null")), (id) => app.botInstaller.isRemoved(id));
      } catch {
        /* 存坏了：当作没存过 */
      }
      return send(res, 200, { layout });
    }
    return false;
  };
}
