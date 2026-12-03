// 新建机器人（参考 Grok Bot 的创建页）：头像角色 + 名称 + 人设 + 模型，下面是从模板开始。
// 模型一组和机器人设置页的「模型」组是同一种结构（分组小标题 + 圆角卡片 + 一行默认模型，同一个下拉和面板），
// 只放默认模型这一行：后台小任务模型和预算有合理的默认值，创建后到机器人设置里改。
// 默认头像是天天。头像只管长相，选模板不会换头像：机器人做什么由人设决定。
// 最下面还有一个入口：接着 Claude Code / Codex 里的一个会话继续（SessionPicker）。选好后照常填名称、人设、模型，
// 创建时整段对话原样迁进这个机器人的对话里（POST /bots/from-session），不选模板、不走新手流程。
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { html, Icon, IconButton, Button, Notice, autoGrow } from "../components/ui.js";
import { shortModel, sameModel } from "../components/model-picker.js";
import { ModelButton } from "./bot-settings.js";
import { BotAvatar, AvatarPicker, MAIN_CHAR } from "../components/avatar.js";
import { api } from "../lib/api.js";
import { createStore, failed } from "../lib/store.js";
import { templateOf, templateRequestId } from "../lib/templates.js";
import { blankBotDraft, openTemplates } from "../lib/template-flow.js";
import { templateDraft, templateCreated, SESSION_SOURCES, sessionSourceLabel as sourceLabel } from "../lib/guide.js";
import { t } from "../lib/i18n.js";
import { fmtAgo } from "../lib/format.js";

/** 从欢迎页那一行入口过来（#/new?session=<来源>）时要先停在哪个来源上；不是从那里来就是空串 */
const sessionEntry = () => {
  const id = new URLSearchParams(location.hash.split("?")[1] || "").get("session") || "";
  return SESSION_SOURCES.some(([k]) => k === id) ? id : "";
};

/**
 * 选一个这台电脑上的会话：来源两个按钮、一个搜索框、一张列表（最近动过的在前，全部列出）。
 * 只在桌面版、本机能用（读的是本机的会话记录），别处说明原因。选中即回调，不在这里创建。
 * 它在页面最下面：打开时、列表读出来时都滚到看得见的地方。
 */
function SessionPicker({ onPick, initial }) {
  const [source, setSource] = useState(initial || "claude");
  const [state, setState] = useState({ loading: true });
  const [query, setQuery] = useState("");
  const box = useRef(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "nearest" }); }, [state]);
  useEffect(() => {
    const stop = new AbortController();
    setState({ loading: true });
    api(`/bots/from-session/sessions?source=${source}`, { signal: stop.signal })
      .then((r) => setState(r.available ? { sessions: r.sessions || [] } : { unavailable: true }))
      .catch((e) => { if (!stop.signal.aborted) setState({ error: e.message || "" }); });
    return () => stop.abort();
  }, [source]);
  const q = query.trim().toLowerCase();
  const shown = (state.sessions || []).filter((s) => !q || s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q));
  return html`<div class="session-pick" ref=${box}>
    <div class="session-tabs" role="tablist">
      ${SESSION_SOURCES.map(([id, label]) => html`<${Button} key=${id} size="sm" variant=${source === id ? "primary" : "ghost"} role="tab" aria-selected=${source === id} onClick=${() => setSource(id)}>${label}<//>`)}
    </div>
    ${state.unavailable && html`<${Notice}>${t("newBot.session.desktopOnly")}<//>`}
    ${state.error !== undefined && html`<${Notice} tone="red">${t("newBot.session.failed")}<//>`}
    ${state.loading && html`<p class="hint">${t("newBot.session.loading")}</p>`}
    ${state.sessions && !state.sessions.length && html`<p class="hint">${t("newBot.session.empty", { source: sourceLabel(source) })}</p>`}
    ${state.sessions && state.sessions.length > 0 && html`
      <input class="field" type="search" placeholder=${t("newBot.session.search")} aria-label=${t("newBot.session.search")} value=${query} onInput=${(e) => setQuery(e.target.value)} />
      ${!shown.length && html`<p class="hint">${t("newBot.session.noMatch")}</p>`}
      <div class="list session-list">
        ${shown.map((s) => html`<button type="button" class="row session-row" key=${s.id} onClick=${() => onPick({ source, id: s.id, title: s.title })}>
          <div class="who"><div class="name">${s.title || t("newBot.session.untitled")}</div><div class="sub">${[fmtAgo(s.updatedAt), s.cwd].filter(Boolean).join(" · ")}</div></div>
        </button>`)}
      </div>`}
  </div>`;
}

/** 正在填的新机器人：侧栏那一行占位跟着显示头像和名字，建好后原地换成真的那一行 */
export const newBotDraft = createStore(null);

export function NewBotScreen({ first, onCreated, onCancel, models, modelsError, reloadModels, defaultModel, account, onAccount }) {
  const [previous] = useState(() => blankBotDraft.get());
  const [onboarding] = useState(() => templateDraft.get() || previous?.onboarding);
  const initial = onboarding ? templateOf(onboarding.key) : null;
  const [name, setName] = useState(previous?.name ?? initial?.name ?? "");
  const [prompt, setPrompt] = useState(previous?.prompt ?? initial?.persona ?? "");
  useEffect(() => () => templateDraft.set(null), []);
  const [avatar, setAvatar] = useState(previous?.avatar ?? initial?.avatar ?? MAIN_CHAR);
  const [hi, setHi] = useState(null);
  const [busy, setBusy] = useState(false);
  // 模型设置（第 16 项）：默认跟随全局默认模型；全局默认没设、或者已经下架时不悄悄换成列表里的第一个，请用户自己选
  const [model, setModel] = useState(previous?.model || "");
  const [requestId] = useState(() => previous?.requestId || templateRequestId());
  // 从别的代理的会话建：picking 列表开着；session 选中的那个（{ source, id, title }）
  const [entry] = useState(sessionEntry);
  const [picking, setPicking] = useState(!!entry);
  const [session, setSession] = useState(null);
  useLayoutEffect(() => blankBotDraft.set({ name, prompt, avatar, model, onboarding, requestId }), [name, prompt, avatar, model]);
  const listed = (m) => !!m && !!models?.some((x) => sameModel(x, m));
  const inherited = listed(defaultModel) ? defaultModel : "";
  const effectiveModel = model || inherited;
  // 列表读不到时：跟随默认还能建（之后在对话里出错会提示换模型）；手选的模型核对不了，先重试
  const modelAvailable = listed(effectiveModel) || (!!modelsError && !model && !!defaultModel);
  const needsPick = !!models && !modelsError && !modelAvailable;
  const nameRef = useRef(null);
  const promptRef = useRef(null);
  useEffect(() => {
    // 从欢迎页来选会话的：先不把焦点放到名称上（会把页面滚回顶部），选好会话再放
    if (!entry) requestAnimationFrame(() => nameRef.current?.focus());
  }, []);
  useEffect(() => autoGrow(promptRef.current, 240), [prompt]);
  useEffect(() => {
    newBotDraft.set({ name: name.trim(), avatar });
  }, [name, avatar]);
  useEffect(() => () => {
    newBotDraft.set(null);
  }, []);

  const choose = (k) => {
    setAvatar(k);
    setHi({ kind: "hello", at: Date.now() });
  };
  const create = async (e) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || busy || !modelAvailable) return;
    setBusy(true);
    try {
      const body = { name: n, systemPrompt: prompt.trim(), avatar, defaultModel: model };
      const r = session
        ? await api("/bots/from-session", { method: "POST", body: { ...body, source: session.source, sessionId: session.id } })
        : await api(onboarding ? "/bots/from-template" : "/bots", { method: "POST", body: { ...body, ...(onboarding ? { templateId: initial.id, requestId, onboarding: true } : {}) } });
      blankBotDraft.set(null);
      if (onboarding && !session) templateCreated(r.bot, initial.id, r.sample);
      await onCreated(r.bot);
    } catch (err) {
      // 会话读不出、找不到了：按界面语言说明，并让用户重新选
      const code = session && err?.data?.code;
      if (code === "empty" || code === "not_found" || code === "local") {
        failed(new Error(t(code === "empty" ? "newBot.session.unreadable" : code === "not_found" ? "newBot.session.gone" : "newBot.session.desktopOnly")));
        if (code !== "local") setSession(null);
      } else failed(err);
      setBusy(false);
    }
  };
  const pick = (s) => {
    setSession(s);
    setPicking(false);
    // 名称还空着就先用会话的标题（最多 60 字，和名称框一样）
    if (!name.trim() && s.title) setName(s.title.slice(0, 60));
    requestAnimationFrame(() => nameRef.current?.focus());
  };

  return html`<section class="new-bot view" data-screen="new-bot">
    <header class="chat-head">
      <span class="head-bot static"><${BotAvatar} char=${avatar} size=${22} /><span class="name">${t("newBot.headName")}</span></span>
      <span class="grow"></span>
      ${onCancel && html`<${IconButton} icon="close" iconSize="md" label=${t("newBot.cancel")} onClick=${onCancel} />`}
    </header>
    <div class="new-body">
      <form class="new-form" onSubmit=${create}>
        <${BotAvatar} char=${avatar} size=${96} lively pokeable greet cue=${hi} state=${busy ? "thinking" : name.trim() ? "listening" : "idle"} />
        <h1 class="new-title">${first ? t("newBot.firstTitle") : t("newBot.title")}</h1>
        <p class="new-lead">${t("newBot.lead")}</p>
        <${AvatarPicker} value=${avatar} onChange=${choose} size=${40} />
        <label class="set-field">
          <span class="k">${t("newBot.name")}</span>
          <input class="field" ref=${nameRef} maxlength="60" placeholder=${t("newBot.namePlaceholder")} value=${name} onInput=${(e) => setName(e.target.value)}
            onKeyDown=${(e) => e.key === "Escape" && name && (e.stopPropagation(), setName(""))} />
        </label>
        <label class="set-field">
          <span class="k">${t("newBot.persona")}<span class="hint">${t("newBot.personaHint")}</span></span>
          <textarea class="field" ref=${promptRef} rows="3" placeholder=${t("newBot.personaPlaceholder")} value=${prompt}
            onInput=${(e) => { setPrompt(e.target.value); }} />
        </label>
        <div class="new-model">
          <div class="list-head">${t("botSettings.model.head")}</div>
          <div class="list">
            <div class="row" id="new-bot-model">
              <div class="who"><div class="name">${t("botSettings.model.default")}</div><div class="sub">${t("botSettings.model.defaultSub")}</div></div>
              <div class="ctl"><${ModelButton} value=${model} models=${models} modelsError=${modelsError} reloadModels=${reloadModels} onChange=${setModel}
                resetLabel=${inherited ? t("botSettings.model.followGlobalWith", { model: shortModel(inherited) }) : t("botSettings.model.followGlobal")}
                tiers=${{ account, onAccount: onAccount || (() => {}), effective: inherited || (models && models[0]) || "" }} /></div>
            </div>
          </div>
        </div>
        ${modelsError && html`<${Notice} tone="red" action=${html`<button type="button" class="btn" onClick=${reloadModels}>${t("common.retry")}</button>`}>${t("firstUse.modelFailed")}<//>`}
        ${needsPick && html`<${Notice} tone="amber">${t(model || defaultModel ? "firstUse.modelUnavailable" : "firstUse.modelPickFirst")}<//>`}
        <p class="hint new-note">${t("firstUse.moreCapabilities")}</p>
        ${session && html`<${Notice} action=${html`<button type="button" class="btn" disabled=${busy} onClick=${() => setSession(null)}>${t("newBot.session.clear")}</button>`}>${t("newBot.session.picked", { source: sourceLabel(session.source), title: session.title || t("newBot.session.untitled") })}<//>`}
        <${Button} type="submit" variant="primary" size="lg" block loading=${busy} disabled=${!name.trim() || !modelAvailable}>${session ? t("newBot.session.create") : t("newBot.create")}<//>
      </form>
      <div class="new-entries">
      <button type="button" class="template-entry" onClick=${() => openTemplates("new")}><span><b>${t("templates.newEntry")}</b><small>${t("templates.entryHint")}</small></span><span>${t("templates.browse")}</span></button>
      <button type="button" class="template-entry" aria-expanded=${picking} disabled=${busy} onClick=${() => setPicking((v) => !v)}><span><b>${t("newBot.session.entry")}</b><small>${t("newBot.session.entryHint")}</small></span><span>${t("newBot.session.choose")}</span></button>
      ${picking && html`<${SessionPicker} onPick=${pick} initial=${entry} />`}
      </div>
    </div>
  </section>`;
}
