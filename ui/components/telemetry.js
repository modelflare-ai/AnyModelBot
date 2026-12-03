// 匿名使用统计（src/telemetry）的界面：
// - TelemetryNote：主界面顶部的一次性说明（升级上来的老用户、还没看过说明的）。点「知道了」或关掉才算看过，之后才开始发送；
// - OnboardingTelemetryLine：登录页底下的一行（新用户在这里看到说明，显示出来就算看过）；
// - TelemetryPreviewHost：设置 › 隐私与安全「查看会发送的内容」，显示今天这一份现在的样子（就是会发出去的 JSON）；
// - trackView / trackSettingsTab：打开了哪个页面（只有 schema.ts 清单里的页面名，后台不认的丢弃）。
import { useEffect, useState } from "preact/hooks";
import { html, Button, IconButton, Notice, Sheet, Spinner } from "./ui.js";
import { api } from "../lib/api.js";
import { createStore, failed, toast, useStore } from "../lib/store.js";
import { getLang, t } from "../lib/i18n.js";
import { fmtTime } from "../lib/format.js";
import { usePresence } from "../design/motion.js";

const DOCS = "https://github.com/modelflare-ai/AnyModelBot/blob/master/docs/";

/** 隐私说明（docs/privacy*.md 的「匿名使用统计」一节），按界面语言 */
export function privacyLink() {
  const lang = getLang();
  return `${DOCS}${lang === "zh-CN" ? "privacy.md" : `privacy_${lang}.md`}#anonymous-usage-statistics`;
}

const markSeen = () => api("/telemetry/notice", { method: "POST", body: {} });

let lastView = "";
let lastTab = "";
const post = (name, value) => api("/telemetry/ui", { method: "POST", body: { name, value } }).catch(() => {});

/** 打开了哪个页面（同一个页面连着打开只算一次） */
export function trackView(view) {
  if (!view || view === lastView) return;
  lastView = view;
  if (view !== "settings") lastTab = "";
  void post("ui_view", view);
}

export function trackSettingsTab(tab) {
  if (!tab || tab === lastTab) return;
  lastTab = tab;
  void post("ui_settings", tab);
}

/**
 * 主界面顶部的一次性说明：统计开着、还没看过说明时显示。settings 是 /settings 的结果（带 telemetry），
 * onChanged 在看过 / 关掉之后重读设置；onView 打开设置里的那一行。
 */
export function TelemetryNote({ settings, onChanged, onView }) {
  const st = settings?.telemetry;
  const [busy, setBusy] = useState(false);
  if (!st || !st.enabled || st.noticeSeen) return null;
  const act = (fn) => async () => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      onChanged?.();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };
  const ok = act(markSeen);
  const off = act(async () => {
    await api("/settings", { method: "PUT", body: { telemetry: false } });
    await markSeen();
    toast(t("telemetry.turnedOff"));
  });
  const view = act(async () => {
    await markSeen();
    onView?.();
  });
  return html`<div class="key-change-note telemetry-note"><${Notice} action=${html`<span class="telemetry-note-actions">
      <button type="button" class="text" disabled=${busy} onClick=${view}>${t("telemetry.noteView")}</button>
      <button type="button" class="text" disabled=${busy} onClick=${off}>${t("telemetry.noteOff")}</button>
      <${Button} size="sm" disabled=${busy} onClick=${ok}>${t("telemetry.noteOk")}<//>
      <${IconButton} icon="close" label=${t("common.close")} disabled=${busy} onClick=${ok} />
    </span>`}>${t("telemetry.note")}<//></div>`;
}

/** 登录页底下的一行：统计开着时显示，显示出来就记成看过说明 */
export function OnboardingTelemetryLine() {
  const [st, setSt] = useState(null);
  useEffect(() => {
    api("/settings")
      .then((s) => {
        setSt(s.telemetry || null);
        if (s.telemetry?.enabled && !s.telemetry.noticeSeen) markSeen().catch(() => {});
      })
      .catch(() => {});
  }, []);
  if (!st?.enabled) return null;
  return html`<p class="hint onboard-telemetry">${t("telemetry.onboarding")} <a class="text" href=${privacyLink()} target="_blank" rel="noopener noreferrer">${t("telemetry.privacyLink")}</a></p>`;
}

/** 「查看会发送的内容」：开着的那一个（null = 没开） */
export const telemetryPreview = createStore(false);
export const openTelemetryPreview = () => telemetryPreview.set(true);

function PreviewSheet({ leaving, onClose }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    api("/telemetry").then(setData, (e) => setData({ error: e.message || t("common.error") }));
  }, []);
  const st = data?.status;
  const state = !st ? "" : !st.enabled ? t("telemetry.previewOff")
    : st.blocked === "env" ? t("telemetry.subEnv")
    : st.blocked === "dev" ? t("telemetry.subDev")
    : !st.noticeSeen ? t("telemetry.waitingNotice")
    : st.lastSentAt ? t("telemetry.lastSent", { time: fmtTime(st.lastSentAt) })
    : t("telemetry.neverSent");
  return html`<${Sheet} title=${t("telemetry.previewTitle")} wide leaving=${leaving} onClose=${onClose}>
    <div class="telemetry-preview">
      ${!data && html`<div class="wn-wait"><${Spinner} /></div>`}
      ${data?.error && html`<${Notice} tone="amber">${data.error}<//>`}
      ${data?.report && html`<p class="hint">${t("telemetry.previewIntro")} <a class="text" href=${privacyLink()} target="_blank" rel="noopener noreferrer">${t("telemetry.privacyLink")}</a></p>`}
      ${state && html`<p class="t-meta">${state}</p>`}
      ${data?.report && html`<pre class="fb-pre telemetry-json selectable" tabindex="0" aria-label=${t("telemetry.previewTitle")}>${JSON.stringify(data.report, null, 2)}</pre>`}
    </div>
    <div class="actions"><${Button} variant="primary" data-autofocus onClick=${onClose}>${t("telemetry.noteOk")}<//></div>
  <//>`;
}

/** 挂在 main.js */
export function TelemetryPreviewHost() {
  const open = useStore(telemetryPreview);
  const { mounted, leaving } = usePresence(!!open);
  if (!mounted) return null;
  return html`<${PreviewSheet} leaving=${leaving} onClose=${() => !leaving && telemetryPreview.set(false)} />`;
}
