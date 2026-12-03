// Castaly：项目（一件要做完的事）→ 作品（要交付的一张图、一条视频）→ 版本（每次生成的结果）。
// 左边是工作台首页、项目列表和两个常用页（我的素材、创作偏好）；项目页有作品、方案、记录三个分页。
// 工作台是用户自己的：首页放哪些板块、常做的东西（配方）、作品上的快捷操作、默认规格，都记在 app/state.json 的 workbench 里，
// 用户在"调整工作台"里改，或者直接跟 Bot 说。
// 数据来自 app/state.json（工作台、项目索引、素材、偏好、Castaly 连接）和它指向的项目文件 app/projects/<id>.json，改数据都交给 Bot（send）。
import { Workspace, html, mount, useBot, useEffect, useRef, useState, Button, Field, Notice, Empty } from "/amb/botapp/kit/kit.js";

const TABS = ["works", "plan", "log"];
const KINDS = ["image", "video", "mixed"];
const RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9"];
const COUNTS = [1, 3, 4, 6, 9];
const HOME = ["todo", "recipes", "projects", "assets", "rules"];
const TAKES = [1, 2, 3, 4];
const SHARED = ["pending_review", "published"];
const BADGE = { planned: "off", review: "warn", final: "ok" };

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const isVideo = (file) => /\.(mp4|webm|mov)$/i.test(str(file));
const money = (n) => `$${num(n) < 0.1 ? +num(n).toFixed(3) : num(n).toFixed(2)}`;
const failText = (e) => String(e?.message || e);

/** 项目文件是 Bot 写的，没有经过宿主校验：缺的补上、形状不对的丢掉，能显示多少显示多少 */
function normProject(d) {
  if (!d || typeof d !== "object") return null;
  const works = arr(d.works)
    .filter((w) => w && str(w.id) && str(w.title))
    .map((w) => {
      const takes = arr(w.takes)
        .filter((t) => t && str(t.id) && str(t.file))
        .map((t) => ({ ...t, refs: arr(t.refs).filter((r) => typeof r === "string") }));
      // 状态以文件为准：没有版本就是还没生成，有版本的不会是"待生成"
      const status = !takes.length ? "planned" : w.status === "final" ? "final" : "review";
      return { ...w, kind: w.kind === "video" ? "video" : "image", status, takes, chosen: takes.some((t) => t.id === w.chosen) ? w.chosen : takes.at(-1)?.id || "" };
    });
  return {
    ...d,
    id: str(d.id),
    title: str(d.title),
    goal: str(d.goal),
    style: str(d.style),
    styleAssets: arr(d.styleAssets).filter((x) => typeof x === "string"),
    spentUsd: num(d.spentUsd),
    works,
    log: arr(d.log).filter((l) => l && str(l.text)),
  };
}

/** 工作台的设置也是 Bot 写的：缺的用默认值，形状不对的丢掉。没设过首页板块时全部显示 */
function normBench(d) {
  const b = d && typeof d === "object" ? d : {};
  const def = b.defaults && typeof b.defaults === "object" ? b.defaults : {};
  const ratio = (v) => (RATIOS.includes(v) ? v : "");
  return {
    name: str(b.name),
    about: str(b.about),
    start: b.start === "project" ? "project" : "home",
    home: Array.isArray(b.home) ? b.home.filter((x, i, a) => HOME.includes(x) && a.indexOf(x) === i) : HOME,
    defaults: { imageRatio: ratio(def.imageRatio), videoRatio: ratio(def.videoRatio), takes: TAKES.includes(def.takes) ? def.takes : 1, imageModel: str(def.imageModel), videoModel: str(def.videoModel) },
    recipes: arr(b.recipes)
      .filter((r) => r && str(r.id) && str(r.name))
      .map((r) => ({ id: r.id, name: r.name, kind: KINDS.includes(r.kind) ? r.kind : "image", count: num(r.count) >= 1 ? Math.round(num(r.count)) : 1, ratio: ratio(r.ratio), spec: str(r.spec), style: str(r.style), note: str(r.note), assetIds: arr(r.assetIds).filter((x) => typeof x === "string") })),
    actions: arr(b.actions)
      .filter((a) => a && str(a.id) && str(a.label) && str(a.prompt))
      .map((a) => ({ id: a.id, label: a.label, prompt: a.prompt, kind: a.kind === "image" || a.kind === "video" ? a.kind : "any" })),
    // 还没搭过：首页先问一句"你平时做什么"
    blank: !str(b.about) && !arr(b.recipes).length && !arr(b.actions).length,
  };
}

/** 读项目文件：rev 变了重读（Bot 每改一次加 1），回合开始和结束时也各读一遍（Bot 忘了加 rev 也能看到结果） */
function useProject(bot, entry, fallback) {
  const [doc, set] = useState({ key: "", data: null, error: "" });
  const path = bot.sample ? "" : str(entry?.path);
  useEffect(() => {
    if (!path) return undefined;
    let alive = true;
    bot
      .readFile(path)
      .then((f) => {
        const data = normProject(f.json ?? JSON.parse(f.text));
        if (alive) set({ key: path, data, error: data ? "" : "invalid" });
      })
      // 正好读到写了一半的文件：留着上一次读到的内容
      .catch((e) => alive && set((d) => (d.key === path && d.data ? d : { key: path, data: null, error: failText(e) })));
    return () => {
      alive = false;
    };
  }, [path, entry?.rev, bot.busy]);
  if (!path) return { data: normProject(fallback), error: "" };
  return doc.key === path ? doc : { data: null, error: "" };
}

// 读过的图片：生成的文件名不重复，按路径记住是安全的。只留最近的一些，免得占内存
const imageCache = new Map();
function keepImage(path, url) {
  imageCache.set(path, url);
  if (imageCache.size > 40) imageCache.delete(imageCache.keys().next().value);
}

/** 图片地址：示例里的图在界面包里（./samples/…），其余的从工作区读。给了 lazyRef 时滚到附近才读 */
function useImage(bot, path, lazyRef) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const p = str(path);
    setUrl("");
    if (!p) return undefined;
    if (p.startsWith("./")) {
      setUrl(p);
      return undefined;
    }
    if (bot.sample) return undefined;
    if (imageCache.has(p)) {
      setUrl(imageCache.get(p));
      return undefined;
    }
    let alive = true;
    const load = () =>
      bot
        .readImage(p)
        .then((r) => {
          keepImage(p, r.url);
          if (alive) setUrl(r.url);
        })
        .catch(() => {});
    const el = lazyRef?.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      load();
      return () => {
        alive = false;
      };
    }
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      load();
    });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [path, bot.sample]);
  return url;
}

/** 缩略图。视频没有封面时只显示一个播放记号（要看内容点进去播放） */
function Thumb({ bot, file, poster, video = isVideo(file) }) {
  const ref = useRef(null);
  const url = useImage(bot, video ? poster : file, ref);
  return html`<span class=${`cs-thumb${video ? " video" : ""}`} ref=${ref}>
    ${url && html`<img src=${url} alt="" loading="lazy" />`}
    ${video && html`<span class="cs-thumb-play" aria-hidden="true">▶</span>`}
  </span>`;
}

/** 大图 / 播放器。视频点了才读（同时最多读 4 个，换版本和离开时释放） */
function Stage({ bot, take }) {
  const video = isVideo(take.file);
  const image = useImage(bot, video ? take.poster : take.file);
  const [media, setMedia] = useState("");
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setPlaying(false);
    setError("");
  }, [take.file]);
  useEffect(() => {
    if (!video || !playing || bot.sample) return undefined;
    let alive = true;
    let held = "";
    bot
      .readMedia(take.file)
      .then((r) => {
        held = r.url;
        if (alive) setMedia(r.url);
        else bot.releaseMedia(r.url).catch(() => {});
      })
      .catch(() => {
        if (!alive) return;
        setError(bot.t("previewError"));
        setPlaying(false);
      });
    return () => {
      alive = false;
      setMedia("");
      if (held) bot.releaseMedia(held).catch(() => {});
    };
  }, [take.file, playing, video, bot.sample]);
  return html`<div class="cs-stage">
    ${video && media ? html`<video src=${media} controls autoplay playsinline />` : image ? html`<img src=${image} alt=${bot.t("preview")} />` : html`<div class="cs-stage-none" aria-hidden="true">${video ? "▶" : ""}</div>`}
    ${video && !media && !bot.sample && html`<${Button} class="cs-stage-play" disabled=${playing} onClick=${() => setPlaying(true)}>${bot.t(playing ? "loading" : "play")}<//>`}
    ${error && html`<p class="cs-error">${error}</p>`}
  </div>`;
}

/** "更多"菜单：点外面、按 Esc 或选了一项就收起 */
function Menu({ label, items, disabled }) {
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => {
      if (ref.current && !ref.current.contains(e.target)) ref.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return html`<details class="cs-menu" ref=${ref} onKeyDown=${(e) => {
    if (e.key !== "Escape" || !ref.current.open) return;
    e.preventDefault();
    e.stopPropagation();
    ref.current.open = false;
    ref.current.querySelector("summary")?.focus();
  }}>
    <summary class=${`btn${disabled ? " is-disabled" : ""}`}>${label}</summary>
    <div class="cs-menu-list" role="menu">
      ${shown.map((it) => html`<button type="button" role="menuitem" key=${it.label} disabled=${it.disabled} onClick=${() => {
        ref.current.open = false;
        it.run();
      }}>${it.label}</button>`)}
    </div>
  </details>`;
}

function Area({ label, value, onChange, rows = 3, placeholder }) {
  return html`<label class="kit-field"><span class="t-label">${label}</span><textarea class="field" rows=${rows} value=${value} placeholder=${placeholder} onInput=${(e) => onChange(e.target.value)} /></label>`;
}

function Pick({ label, value, options, onChange }) {
  return html`<div class="kit-field"><span class="t-label">${label}</span>
    <div class="kit-tabs" role="tablist" aria-label=${label}>${options.map(([id, title]) => html`<button type="button" role="tab" key=${id} aria-selected=${value === id} onClick=${() => onChange(id)}>${title}</button>`)}</div>
  </div>`;
}

/** 新建项目：点选几项，界面把要求写成一句话给用户看，再发给 Bot */
function NewProject({ bot, bench, recipeId, assets, send, close }) {
  const from = (r) => {
    const kind = r?.kind || "image";
    const ratio = r?.ratio || (kind === "video" ? bench.defaults.videoRatio : bench.defaults.imageRatio) || "3:4";
    return { recipeId: r?.id || "", kind, count: r?.count || 4, ratio, style: r?.style || "", assetIds: r ? r.assetIds.filter((id) => assets.some((a) => a.id === id)) : [] };
  };
  const [f, set] = useState(() => ({ title: "", goal: "", ...from(bench.recipes.find((r) => r.id === recipeId)) }));
  const edit = (k, v) => set((x) => ({ ...x, [k]: v }));
  const recipe = bench.recipes.find((r) => r.id === f.recipeId);
  const counts = COUNTS.includes(f.count) ? COUNTS : [...COUNTS, f.count].sort((a, b) => a - b);
  const toggle = (id) => edit("assetIds", f.assetIds.includes(id) ? f.assetIds.filter((x) => x !== id) : [...f.assetIds, id]);
  const title = f.title.trim();
  const names = assets.filter((a) => f.assetIds.includes(a.id)).map((a) => a.name);
  const sentence = [
    bot.t(`new.say.${f.kind}`, { title: title || bot.t("new.untitled"), count: f.count, ratio: f.ratio }),
    recipe && bot.t("new.say.recipe", { name: recipe.name }),
    f.goal.trim() && bot.t("new.say.goal", { goal: f.goal.trim() }),
    f.style.trim() && bot.t("new.say.style", { style: f.style.trim() }),
    names.length > 0 && bot.t("new.say.assets", { names: names.join(bot.t("listSep")) }),
    bot.t("new.say.planFirst"),
  ]
    .filter(Boolean)
    .join(" ");
  const create = () => {
    send(sentence, { type: "new-project", title, kind: f.kind, count: f.count, ratio: f.ratio, goal: f.goal.trim(), style: f.style.trim(), assetIds: f.assetIds, ...(recipe ? { recipeId: recipe.id } : {}) });
    close?.();
  };
  return html`<section class="cs-form cs-narrow">
    <${Field} label=${bot.t("new.title")} value=${f.title} placeholder=${bot.t("new.titleHint")} onInput=${(e) => edit("title", e.target.value)} />
    ${bench.recipes.length > 0 && html`<${Pick} label=${bot.t("new.recipe")} value=${f.recipeId} options=${[["", bot.t("new.noRecipe")], ...bench.recipes.map((r) => [r.id, r.name])]} onChange=${(id) => set((x) => ({ ...x, ...from(bench.recipes.find((r) => r.id === id)) }))} />`}
    <${Pick} label=${bot.t("new.kind")} value=${f.kind} options=${KINDS.map((k) => [k, bot.t(`kind.${k}`)])} onChange=${(v) => edit("kind", v)} />
    <${Pick} label=${bot.t("new.count")} value=${f.count} options=${counts.map((n) => [n, String(n)])} onChange=${(v) => edit("count", v)} />
    <${Pick} label=${bot.t("new.ratio")} value=${f.ratio} options=${RATIOS.map((r) => [r, r])} onChange=${(v) => edit("ratio", v)} />
    <${Area} label=${bot.t("goal")} value=${f.goal} placeholder=${bot.t("goalHint")} onChange=${(v) => edit("goal", v)} />
    <${Area} label=${bot.t("style")} value=${f.style} placeholder=${bot.t("styleHint")} onChange=${(v) => edit("style", v)} />
    ${assets.length > 0 && html`<fieldset class="cs-checks"><legend class="t-label">${bot.t("new.assets")}</legend>
      ${assets.map((a) => html`<label key=${a.id}><input type="checkbox" checked=${f.assetIds.includes(a.id)} onChange=${() => toggle(a.id)} /><span>${a.name}</span></label>`)}
    </fieldset>`}
    <div class="cs-say"><span class="t-label">${bot.t("new.willSend")}</span><p class="cs-text">${sentence}</p></div>
    <div class="cs-row">
      <${Button} primary disabled=${bot.busy || !title} onClick=${create}>${bot.t("new.create")}<//>
      ${close && html`<${Button} class="ghost" onClick=${close}>${bot.t("cancel")}<//>`}
    </div>
  </section>`;
}

/** 一个作品：左边看当前版本和各版本，右边是这一版的生成参数和下一步 */
function WorkDetail({ bot, project: p, work: w, assets, actions, act, locked, back }) {
  const [viewId, setView] = useState(w.chosen);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  // 还没生成时的提示词草稿：Bot 写的（w.prompt），用户可以改了再生成
  const [draft, setDraft] = useState(str(w.prompt));
  useEffect(() => setDraft(str(w.prompt)), [w.prompt]);
  const [share, setShare] = useState(null);
  const take = w.takes.find((t) => t.id === viewId) || w.takes.find((t) => t.id === w.chosen) || w.takes.at(-1);
  // 新版本来了（版本数变多）：看最新的那个
  const count = useRef(w.takes.length);
  useEffect(() => {
    if (w.takes.length > count.current) setView(w.takes.at(-1)?.id || "");
    count.current = w.takes.length;
  }, [w.takes.length]);
  const off = locked || bot.busy;
  const target = { projectId: p.id, workId: w.id };
  const refName = (r) => (r.startsWith("asset:") ? assets.find((a) => a.id === r.slice(6))?.name || r.slice(6) : r.split("/").pop());
  const known = ["draft", "pending_review", "published", "unpublished", "rejected"];
  const shareStatus = known.includes(take?.share?.status) ? take.share.status : "";
  const facts = take
    ? [
        ["model", take.model],
        ["params", take.params],
        ["refs", take.refs.map(refName).join(bot.t("listSep"))],
        ["cost", typeof take.costUsd === "number" ? money(take.costUsd) : ""],
        ["at", take.at],
        ["via", take.via ? bot.t(`via.${take.via}`) : ""],
        ["task", take.taskId],
        ["share", shareStatus ? bot.t(`share.${shareStatus}`) : ""],
      ].filter(([, v]) => v)
    : [];
  const withTake = { ...target, takeId: take?.id };
  const video = take ? isVideo(take.file) : false;
  const quick = actions.filter((a) => a.kind === "any" || a.kind === w.kind);
  const prompt = draft.trim();
  const publish = () => {
    const title = share.title.trim();
    act("share", { ...withTake, title, description: share.description.trim(), mode: share.full ? "full_request" : "output_only" }, { work: w.title, title }, share.full ? "share-full" : "share");
    setShare(null);
  };
  return html`<section class="cs-detail">
    <div class="cs-row">
      <${Button} class="sm ghost" onClick=${back}>${bot.t("backToWorks")}<//>
      <h2 class="cs-detail-title">${w.title}</h2>
      <span class=${`badge ${BADGE[w.status]}`}>${bot.t(`status.${w.status}`)}</span>
    </div>
    <div class="cs-split">
      <div class="cs-stack">
        ${take ? html`<${Stage} bot=${bot} take=${take} />` : html`<div class="cs-stage"><div class="cs-stage-none">${bot.t("notGenerated")}</div></div>`}
        ${w.takes.length > 1 && html`<div class="cs-takes" role="listbox" aria-label=${bot.t("takes")}>
          ${w.takes.map((t, i) => html`<button type="button" role="option" key=${t.id} class=${`cs-take${t.id === take.id ? " on" : ""}`} aria-selected=${t.id === take.id} onClick=${() => setView(t.id)}>
            <${Thumb} bot=${bot} file=${t.file} poster=${t.poster} />
            <span class="cs-take-name">${bot.t("takeN", { n: i + 1 })}${t.id === w.chosen ? ` · ${bot.t("chosen")}` : ""}</span>
          </button>`)}
        </div>`}
      </div>
      <div class="cs-stack">
        <p class="cs-meta">${[bot.t(`kind.${w.kind}`), w.spec].filter(Boolean).join(" · ")}</p>
        ${w.brief && html`<p class="cs-text">${w.brief}</p>`}
        ${facts.length > 0 && html`<dl class="cs-facts">${facts.map(([k, v]) => html`<div key=${k}><dt>${bot.t(`fact.${k}`)}</dt><dd>${v}</dd></div>`)}</dl>`}
        ${take?.note && html`<p class="cs-meta">${take.note}</p>`}
        ${take?.prompt && html`<details class="cs-fold"><summary>${bot.t("prompt")}</summary><p class="cs-text cs-prompt">${take.prompt}</p></details>`}
        ${!take && html`<div class="cs-form">
          <${Area} label=${bot.t("promptDraft")} value=${draft} placeholder=${bot.t("promptDraftHint")} onChange=${setDraft} rows=${4} />
          <div class="cs-row">
            <${Button} primary disabled=${off} onClick=${() => act("generate", { ...target, ...(prompt && prompt !== str(w.prompt).trim() ? { prompt } : {}) }, { work: w.title })}>${bot.t("generateOne")}<//>
            <${Button} disabled=${off} onClick=${() => act(prompt ? "optimize-prompt" : "draft-prompt", { ...target, ...(prompt ? { prompt } : {}) }, { work: w.title })}>${bot.t(prompt ? "optimizePrompt" : "draftPrompt")}<//>
            ${prompt && prompt !== str(w.prompt).trim() && html`<${Button} class="ghost" disabled=${off} onClick=${() => act("set-prompt", { ...target, prompt }, { work: w.title })}>${bot.t("savePrompt")}<//>`}
          </div>
        </div>`}
        ${take && html`<div class="cs-row">
          ${w.status !== "final" && html`<${Button} primary disabled=${off} onClick=${() => act("finalize", withTake, { work: w.title })}>${bot.t("finalize")}<//>`}
          ${take.id !== w.chosen && html`<${Button} disabled=${off} onClick=${() => act("choose", withTake, { work: w.title, n: w.takes.indexOf(take) + 1 })}>${bot.t("choose")}<//>`}
          <${Menu} label=${bot.t("more")} items=${[
            w.status === "final" && { label: bot.t("reopen"), disabled: off, run: () => act("reopen", target, { work: w.title }) },
            !video && { label: bot.t("animate"), disabled: off, run: () => act("animate", withTake, { work: w.title }) },
            video && { label: bot.t("upscale"), disabled: off, run: () => act("video-tool", { ...withTake, tool: "upscale" }, { work: w.title }, "video-upscale") },
            video && { label: bot.t("smooth"), disabled: off, run: () => act("video-tool", { ...withTake, tool: "frame-interpolation" }, { work: w.title }, "video-smooth") },
            { label: bot.t("saveAsset"), disabled: off, run: () => act("save-asset", withTake, { work: w.title }) },
            take.outputId && !SHARED.includes(shareStatus) && { label: bot.t("share"), disabled: off, run: () => setShare({ title: w.title, description: "", full: false }) },
            SHARED.includes(shareStatus) && { label: bot.t("unshare"), disabled: off, run: () => act("unshare", { ...withTake, shareId: str(take.share.id) }, { work: w.title }) },
            !bot.sample && { label: bot.t("openFile"), run: () => bot.openFile(take.file).catch((e) => setError(failText(e))) },
            { label: bot.t("deleteTake"), disabled: off, run: () => act("delete-take", withTake, { work: w.title, n: w.takes.indexOf(take) + 1 }) },
            { label: bot.t("removeWork"), disabled: off, run: () => act("remove-work", target, { work: w.title }) },
          ]} />
        </div>`}
        ${take && share && html`<div class="cs-form cs-panel">
          <h2 class="t-label">${bot.t("share")}</h2>
          <${Field} label=${bot.t("share.title")} value=${share.title} onInput=${(e) => setShare((x) => ({ ...x, title: e.target.value }))} />
          <${Area} label=${bot.t("share.description")} value=${share.description} onChange=${(v) => setShare((x) => ({ ...x, description: v }))} rows=${2} />
          <div class="cs-checks"><label><input type="checkbox" checked=${share.full} onChange=${() => setShare((x) => ({ ...x, full: !x.full }))} /><span>${bot.t("share.full")}</span></label></div>
          <p class="cs-meta">${bot.t("share.note")}</p>
          <div class="cs-row">
            <${Button} primary disabled=${off || !share.title.trim()} onClick=${publish}>${bot.t("share.submit")}<//>
            <${Button} class="ghost" onClick=${() => setShare(null)}>${bot.t("cancel")}<//>
          </div>
        </div>`}
        ${take && w.status !== "final" && html`<div class="cs-form">
          <${Area} label=${bot.t("feedback")} value=${feedback} placeholder=${bot.t("feedbackHint")} onChange=${setFeedback} rows=${2} />
          <div class="cs-row">
            <${Button} disabled=${off || !feedback.trim()} onClick=${() => {
              act("retake", { ...withTake, feedback: feedback.trim() }, { work: w.title, feedback: feedback.trim() });
              setFeedback("");
            }}>${bot.t("retake")}<//>
            <${Button} class="ghost" disabled=${off} onClick=${() => act("retake", { ...withTake, feedback: "" }, { work: w.title }, "variation")}>${bot.t("variation")}<//>
          </div>
          ${quick.length > 0 && html`<div class="kit-field"><span class="t-label">${bot.t("quick")}</span>
            <div class="cs-quick">${quick.map((a) => html`<${Button} key=${a.id} class="sm" disabled=${off} onClick=${() => act("retake", { ...withTake, feedback: a.prompt, actionId: a.id }, { work: w.title, feedback: a.prompt })}>${a.label}<//>`)}</div>
          </div>`}
        </div>`}
        ${error && html`<p class="cs-error">${error}</p>`}
      </div>
    </div>
  </section>`;
}

/** 作品墙：每个作品一张卡，显示选定的那一版 */
function Works({ bot, project: p, assets, actions, act, locked }) {
  const [openId, setOpen] = useState("");
  const work = p.works.find((w) => w.id === openId);
  if (work) return html`<${WorkDetail} key=${work.id} bot=${bot} project=${p} work=${work} assets=${assets} actions=${actions} act=${act} locked=${locked} back=${() => setOpen("")} />`;
  if (!p.works.length) return html`<${Empty}>${bot.t("noWorks")}<//>`;
  return html`<div class="cs-wall">
    ${p.works.map((w) => {
      const take = w.takes.find((t) => t.id === w.chosen);
      return html`<button type="button" class="cs-work" key=${w.id} onClick=${() => setOpen(w.id)}>
        <${Thumb} bot=${bot} file=${take?.file} poster=${take?.poster} video=${take ? isVideo(take.file) : w.kind === "video"} />
        <span class="cs-work-title">${w.title}</span>
        <span class="cs-work-meta">
          <span class=${`badge ${BADGE[w.status]}`}>${bot.t(`status.${w.status}`)}</span>
          <span>${[w.spec, w.takes.length > 1 ? bot.t("takesCount", { count: w.takes.length }) : ""].filter(Boolean).join(" · ")}</span>
        </span>
      </button>`;
    })}
  </div>`;
}

/** 方案：目标和风格（可改），交付清单（每个作品的规格、状态、版本数、花费），再加一个作品 */
function Plan({ bot, project: p, assets, act, locked }) {
  const [goal, setGoal] = useState(p.goal);
  const [style, setStyle] = useState(p.style);
  const [add, setAdd] = useState({ title: "", kind: "image", brief: "" });
  useEffect(() => setGoal(p.goal), [p.goal]);
  useEffect(() => setStyle(p.style), [p.style]);
  const off = locked || bot.busy;
  const looks = p.styleAssets.map((id) => assets.find((a) => a.id === id)).filter(Boolean);
  const cost = (w) => w.takes.reduce((n, t) => n + num(t.costUsd), 0);
  return html`<div class="cs-stack">
    <section class="cs-form">
      <${Area} label=${bot.t("goal")} value=${goal} placeholder=${bot.t("goalHint")} onChange=${setGoal} />
      <${Area} label=${bot.t("style")} value=${style} placeholder=${bot.t("styleHint")} onChange=${setStyle} />
      ${looks.length > 0 && html`<div class="kit-field"><span class="t-label">${bot.t("styleAssets")}</span>
        <div class="cs-chips">${looks.map((a) => html`<span class="cs-chip" key=${a.id}><${Thumb} bot=${bot} file=${a.file} /><span>${a.name}</span></span>`)}</div>
      </div>`}
      <div class="cs-row"><${Button} disabled=${off || (goal === p.goal && style === p.style)} onClick=${() => act("update-brief", { projectId: p.id, goal: goal.trim(), style: style.trim() }, { project: p.title })}>${bot.t("savePlan")}<//></div>
    </section>
    <section class="cs-stack">
      <h2 class="t-label">${bot.t("deliverables")}</h2>
      ${p.works.length
        ? html`<div class="cs-scroll"><table class="kit-table cs-table">
            <thead><tr><th class="num">#</th><th>${bot.t("col.work")}</th><th>${bot.t("col.spec")}</th><th>${bot.t("col.status")}</th><th class="num">${bot.t("col.takes")}</th><th class="num">${bot.t("col.cost")}</th></tr></thead>
            <tbody>${p.works.map((w, i) => html`<tr key=${w.id}>
              <td class="num">${i + 1}</td>
              <td><strong>${w.title}</strong>${w.brief && html`<span class="cs-cell-sub">${w.brief}</span>`}</td>
              <td>${[bot.t(`kind.${w.kind}`), w.spec].filter(Boolean).join(" · ")}</td>
              <td><span class=${`badge ${BADGE[w.status]}`}>${bot.t(`status.${w.status}`)}</span></td>
              <td class="num">${w.takes.length || "–"}</td>
              <td class="num">${cost(w) ? money(cost(w)) : "–"}</td>
            </tr>`)}</tbody>
          </table></div>`
        : html`<${Empty}>${bot.t("noWorks")}<//>`}
    </section>
    <details class="cs-fold">
      <summary>${bot.t("addWork")}</summary>
      <div class="cs-form cs-narrow">
        <${Field} label=${bot.t("add.title")} value=${add.title} onInput=${(e) => setAdd((x) => ({ ...x, title: e.target.value }))} />
        <${Pick} label=${bot.t("new.kind")} value=${add.kind} options=${["image", "video"].map((k) => [k, bot.t(`kind.${k}`)])} onChange=${(v) => setAdd((x) => ({ ...x, kind: v }))} />
        <${Area} label=${bot.t("add.brief")} value=${add.brief} placeholder=${bot.t("add.briefHint")} onChange=${(v) => setAdd((x) => ({ ...x, brief: v }))} rows=${2} />
        <div class="cs-row"><${Button} disabled=${off || !add.title.trim()} onClick=${() => {
          act("add-work", { projectId: p.id, title: add.title.trim(), kind: add.kind, brief: add.brief.trim() }, { project: p.title, work: add.title.trim() });
          setAdd({ title: "", kind: "image", brief: "" });
        }}>${bot.t("add.submit")}<//></div>
      </div>
    </details>
  </div>`;
}

/** 记录：这个项目里做过什么、花了多少 */
function Log({ bot, project: p }) {
  if (!p.log.length) return html`<${Empty}>${bot.t("noLog")}<//>`;
  return html`<div class="cs-stack">
    ${p.spentUsd > 0 && html`<p class="cs-meta">${bot.t("spentTotal", { amount: money(p.spentUsd) })}</p>`}
    <ol class="cs-log">${p.log.slice().reverse().map((l, i) => html`<li key=${i}><span class="cs-log-at">${str(l.at)}</span><span>${l.text}</span></li>`)}</ol>
  </div>`;
}

/** 我的素材：所有项目共用的人物、产品、风格图。上传，或者从 Castaly 取 */
function Assets({ bot, assets, act }) {
  const [error, setError] = useState("");
  const upload = async () => {
    setError("");
    try {
      const files = await bot.pickFile({ accept: "image/*,video/mp4,video/webm,video/quicktime", multiple: true });
      if (files?.length) act("add-assets", { files: files.map((f) => f.path) }, { names: files.map((f) => f.name).join(bot.t("listSep")) });
    } catch (e) {
      setError(failText(e));
    }
  };
  return html`<div class="cs-stack">
    <div class="cs-row">
      <${Button} primary disabled=${bot.busy} onClick=${upload}>${bot.t("assets.upload")}<//>
      <${Button} disabled=${bot.busy} onClick=${() => act("import-castaly", { what: "assets" }, {}, "importAssets")}>${bot.t("assets.fromCastaly")}<//>
    </div>
    ${error && html`<${Notice}>${error}<//>`}
    ${assets.length
      ? html`<div class="cs-wall">${assets.map((a) => html`<article class="cs-asset" key=${a.id}>
          <${Thumb} bot=${bot} file=${a.file} />
          <span class="cs-work-title">${a.name}</span>
          <span class="cs-work-meta"><span class="badge off">${bot.t(`assetKind.${a.kind}`)}</span>${a.source === "castaly" && html`<span>Castaly</span>`}</span>
          ${a.note && html`<p class="cs-meta">${a.note}</p>`}
          <div class="cs-row"><${Button} class="sm ghost" disabled=${bot.busy || bot.sample} onClick=${() => act("remove-asset", { assetId: a.id }, { name: a.name })}>${bot.t("remove")}<//></div>
        </article>`)}</div>`
      : html`<${Empty}>${bot.t("assets.empty")}<//>`}
    <p class="kit-foot">${bot.t("assets.foot")}</p>
  </div>`;
}

/** 创作偏好：Bot 记住的长期要求（用户能看、能删、能加），和 Castaly 的连接情况 */
function Memory({ bot, prefs, castaly, act }) {
  const [text, setText] = useState("");
  const status = ["ready", "signed_out", "unavailable"].includes(castaly?.status) ? castaly.status : "unknown";
  const add = () => {
    act("remember", { text: text.trim() }, { text: text.trim() });
    setText("");
  };
  return html`<div class="cs-stack cs-narrow">
    <section class="cs-panel">
      <div class="cs-row"><h2 class="t-label">Castaly</h2><span class=${`badge ${status === "ready" ? "ok" : status === "unknown" ? "off" : "warn"}`}>${bot.t(`castaly.${status}`)}</span></div>
      <p class="cs-meta">${[status === "ready" && typeof castaly.balanceUsd === "number" ? bot.t("castaly.balance", { amount: money(castaly.balanceUsd) }) : "", castaly?.checkedAt ? bot.t("castaly.checkedAt", { at: castaly.checkedAt }) : ""].filter(Boolean).join(" · ") || bot.t("castaly.hint")}</p>
      <p class="cs-meta">${bot.t(`castaly.note.${status}`)}</p>
      <div class="cs-row">
        <${Button} class="sm" disabled=${bot.busy} onClick=${() => act("check-castaly")}>${bot.t("castaly.check")}<//>
        <${Button} class="sm ghost" disabled=${bot.busy} onClick=${() => act("import-castaly", { what: "creations" })}>${bot.t("castaly.import")}<//>
      </div>
    </section>
    <section class="cs-stack">
      <h2 class="t-label">${bot.t("prefs.title")}</h2>
      ${prefs.length
        ? html`<ul class="cs-prefs">${prefs.map((x) => html`<li key=${x.id}><span class="cs-text">${x.text}</span><${Button} class="sm ghost" disabled=${bot.busy || bot.sample} onClick=${() => act("forget", { preferenceId: x.id }, { text: x.text })}>${bot.t("prefs.forget")}<//></li>`)}</ul>`
        : html`<${Empty}>${bot.t("prefs.empty")}<//>`}
      <div class="cs-form">
        <${Field} label=${bot.t("prefs.add")} value=${text} placeholder=${bot.t("prefs.addHint")} onInput=${(e) => setText(e.target.value)} />
        <div class="cs-row"><${Button} disabled=${bot.busy || !text.trim()} onClick=${add}>${bot.t("prefs.remember")}<//></div>
      </div>
    </section>
    <p class="kit-foot">${bot.t("prefs.foot")}</p>
  </div>`;
}

/** 工作台首页：用户自己排的几块（待处理、配方、项目、素材、长期要求）。还没搭过时先问一句平时做什么 */
function Home({ bot, bench, projects, assets, prefs, open, act }) {
  const [about, setAbout] = useState("");
  const live = projects.filter((x) => !x.archived);
  const waiting = live
    .map((x) => {
      const review = Math.min(num(x.review), Math.max(num(x.works) - num(x.finals), 0));
      return { x, review, planned: Math.max(num(x.works) - num(x.finals) - review, 0) };
    })
    .filter((w) => w.review + w.planned > 0);
  const head = (id, more) => html`<div class="cs-block-head"><h2 class="t-label">${bot.t(`home.${id}`)}</h2>${more}</div>`;
  const blocks = {
    todo: () => html`<section class="cs-block" key="todo">
      ${head("todo")}
      ${waiting.length
        ? html`<div class="cs-rows">${waiting.map(({ x, review, planned }) => html`<button type="button" class="cs-rowbtn" key=${x.id} onClick=${() => open({ type: "project", id: x.id })}>
            <span class="cs-work-title">${x.title}</span>
            <span class="cs-meta">${[review ? bot.t("home.review", { count: review }) : "", planned ? bot.t("home.planned", { count: planned }) : ""].filter(Boolean).join(" · ")}</span>
          </button>`)}</div>`
        : html`<${Empty}>${bot.t("home.todoEmpty")}<//>`}
    </section>`,
    recipes: () => html`<section class="cs-block" key="recipes">
      ${head("recipes", html`<${Button} class="sm ghost" onClick=${() => open({ type: "customize" })}>${bot.t("home.manage")}<//>`)}
      ${bench.recipes.length
        ? html`<div class="cs-cards">${bench.recipes.map((r) => html`<article class="cs-card" key=${r.id}>
            <span class="cs-work-title">${r.name}</span>
            <span class="cs-meta">${[bot.t(`kind.${r.kind}`), bot.t("recipe.count", { count: r.count }), r.spec || r.ratio].filter(Boolean).join(" · ")}</span>
            ${(r.note || r.style) && html`<p class="cs-meta">${r.note || r.style}</p>`}
            <div class="cs-row"><${Button} class="sm" onClick=${() => open({ type: "new", recipe: r.id })}>${bot.t("recipe.use")}<//></div>
          </article>`)}</div>`
        : html`<${Empty}>${bot.t("home.recipesEmpty")}<//>`}
    </section>`,
    projects: () => html`<section class="cs-block" key="projects">
      ${head("projects", html`<${Button} class="sm ghost" onClick=${() => open({ type: "new" })}>${bot.t("new.heading")}<//>`)}
      ${live.length
        ? html`<div class="cs-wall">${live.slice(0, 8).map((x) => html`<button type="button" class="cs-work" key=${x.id} onClick=${() => open({ type: "project", id: x.id })}>
            <${Thumb} bot=${bot} file=${str(x.cover)} video=${false} />
            <span class="cs-work-title">${x.title}</span>
            <span class="cs-work-meta"><span>${[x.kind ? bot.t(`kind.${x.kind}`) : "", num(x.works) ? bot.t("progress", { done: num(x.finals), total: num(x.works) }) : ""].filter(Boolean).join(" · ")}</span></span>
          </button>`)}</div>`
        : html`<${Empty}>${bot.t("noProjects")}<//>`}
    </section>`,
    assets: () => html`<section class="cs-block" key="assets">
      ${head("assets", html`<${Button} class="sm ghost" onClick=${() => open({ type: "assets" })}>${bot.t("home.all")}<//>`)}
      ${assets.length
        ? html`<div class="cs-strip">${assets.slice(0, 10).map((a) => html`<span key=${a.id}><${Thumb} bot=${bot} file=${a.file} /><span class="cs-take-name">${a.name}</span></span>`)}</div>`
        : html`<${Empty}>${bot.t("assets.empty")}<//>`}
    </section>`,
    rules: () => html`<section class="cs-block" key="rules">
      ${head("rules", html`<${Button} class="sm ghost" onClick=${() => open({ type: "memory" })}>${bot.t("home.all")}<//>`)}
      ${prefs.length
        ? html`<ul class="cs-prefs">${prefs.slice(0, 5).map((x) => html`<li key=${x.id}><span class="cs-text">${x.text}</span></li>`)}</ul>`
        : html`<${Empty}>${bot.t("prefs.empty")}<//>`}
    </section>`,
  };
  return html`<div class="cs-stack">
    ${bench.blank && !bot.sample && html`<section class="cs-form cs-panel">
      <h2 class="t-label">${bot.t("setup.title")}</h2>
      <${Area} label=${bot.t("setup.about")} value=${about} placeholder=${bot.t("setup.aboutHint")} onChange=${setAbout} rows=${2} />
      <div class="cs-row"><${Button} primary disabled=${bot.busy || !about.trim()} onClick=${() => act("setup-workbench", { about: about.trim() }, { about: about.trim() })}>${bot.t("setup.submit")}<//></div>
    </section>`}
    ${bench.home.map((id) => blocks[id]())}
    ${!bench.home.length && html`<${Empty}>${bot.t("home.empty")}<//>`}
  </div>`;
}

/** 调整工作台：一句话告诉 Bot 想怎么改，或者在下面逐项改（名称、首页板块、默认规格、配方、快捷操作） */
function Customize({ bot, bench, assets, act, send }) {
  const [say, setSay] = useState("");
  const [name, setName] = useState(bench.name);
  const [about, setAbout] = useState(bench.about);
  const [home, setHome] = useState(bench.home);
  const [start, setStart] = useState(bench.start);
  const [def, setDef] = useState(bench.defaults);
  const [recipe, setRecipe] = useState({ name: "", kind: "image", count: 4, ratio: "3:4", style: "", assetIds: [] });
  const [action, setAction] = useState({ label: "", prompt: "" });
  // Bot 改完（或者别处改了）之后，表单跟着换成新的值
  useEffect(() => setName(bench.name), [bench.name]);
  useEffect(() => setAbout(bench.about), [bench.about]);
  useEffect(() => setHome(bench.home), [bench.home.join()]);
  useEffect(() => setStart(bench.start), [bench.start]);
  useEffect(() => setDef(bench.defaults), [bench.defaults.imageRatio, bench.defaults.videoRatio, bench.defaults.takes]);
  const off = bot.busy || bot.sample;
  const hidden = HOME.filter((id) => !home.includes(id));
  const move = (i, d) => setHome((h) => h.map((id, k) => (k === i ? h[i + d] : k === i + d ? h[i] : id)));
  const toggle = (id) => setHome((h) => (h.includes(id) ? h.filter((x) => x !== id) : [...h, id]));
  const ratios = [["", bot.t("custom.auto")], ...RATIOS.map((r) => [r, r])];
  const sameDef = def.imageRatio === bench.defaults.imageRatio && def.videoRatio === bench.defaults.videoRatio && def.takes === bench.defaults.takes;
  const pickAsset = (id) => setRecipe((x) => ({ ...x, assetIds: x.assetIds.includes(id) ? x.assetIds.filter((a) => a !== id) : [...x.assetIds, id] }));
  const models = [bench.defaults.imageModel && bot.t("custom.imageModel", { model: bench.defaults.imageModel }), bench.defaults.videoModel && bot.t("custom.videoModel", { model: bench.defaults.videoModel })].filter(Boolean);
  return html`<div class="cs-stack cs-narrow">
    <section class="cs-form cs-panel">
      <${Area} label=${bot.t("custom.say")} value=${say} placeholder=${bot.t("custom.sayHint")} onChange=${setSay} rows=${2} />
      <div class="cs-row"><${Button} primary disabled=${bot.busy || !say.trim()} onClick=${() => {
        send(say.trim());
        setSay("");
      }}>${bot.t("custom.saySubmit")}<//></div>
    </section>
    <section class="cs-form">
      <h2 class="t-label">${bot.t("custom.identity")}</h2>
      <${Field} label=${bot.t("custom.name")} value=${name} placeholder=${bot.t("home.title")} onInput=${(e) => setName(e.target.value)} />
      <${Area} label=${bot.t("setup.about")} value=${about} placeholder=${bot.t("setup.aboutHint")} onChange=${setAbout} rows=${2} />
      <div class="cs-row"><${Button} disabled=${off || (name === bench.name && about === bench.about)} onClick=${() => act("set-workbench", { name: name.trim(), about: about.trim() }, { name: name.trim() || bot.t("home.title") })}>${bot.t("savePlan")}<//></div>
    </section>
    <section class="cs-form">
      <h2 class="t-label">${bot.t("custom.home")}</h2>
      <ul class="cs-rows">
        ${[...home, ...hidden].map((id, i) => html`<li key=${id}>
          <label class="cs-check"><input type="checkbox" checked=${home.includes(id)} onChange=${() => toggle(id)} /><span>${bot.t(`home.${id}`)}</span></label>
          ${home.includes(id) && html`<span class="cs-row">
            <${Button} class="sm ghost" disabled=${i === 0} onClick=${() => move(i, -1)}>${bot.t("custom.up")}<//>
            <${Button} class="sm ghost" disabled=${i === home.length - 1} onClick=${() => move(i, 1)}>${bot.t("custom.down")}<//>
          </span>`}
        </li>`)}
      </ul>
      <${Pick} label=${bot.t("custom.start")} value=${start} options=${[["home", bot.t("custom.start.home")], ["project", bot.t("custom.start.project")]]} onChange=${setStart} />
      <div class="cs-row"><${Button} disabled=${off || (home.join() === bench.home.join() && start === bench.start)} onClick=${() => act("set-home", { home, start }, { blocks: home.map((id) => bot.t(`home.${id}`)).join(bot.t("listSep")) || bot.t("custom.none") })}>${bot.t("savePlan")}<//></div>
    </section>
    <section class="cs-form">
      <h2 class="t-label">${bot.t("custom.defaults")}</h2>
      <${Pick} label=${bot.t("custom.imageRatio")} value=${def.imageRatio} options=${ratios} onChange=${(v) => setDef((x) => ({ ...x, imageRatio: v }))} />
      <${Pick} label=${bot.t("custom.videoRatio")} value=${def.videoRatio} options=${ratios} onChange=${(v) => setDef((x) => ({ ...x, videoRatio: v }))} />
      <${Pick} label=${bot.t("custom.takes")} value=${def.takes} options=${TAKES.map((n) => [n, String(n)])} onChange=${(v) => setDef((x) => ({ ...x, takes: v }))} />
      <p class="cs-meta">${[...models, bot.t("custom.modelHint")].join(" · ")}</p>
      <div class="cs-row"><${Button} disabled=${off || sameDef} onClick=${() => act("set-defaults", { imageRatio: def.imageRatio, videoRatio: def.videoRatio, takes: def.takes }, { image: def.imageRatio || bot.t("custom.auto"), video: def.videoRatio || bot.t("custom.auto"), takes: def.takes })}>${bot.t("savePlan")}<//></div>
    </section>
    <section class="cs-form">
      <h2 class="t-label">${bot.t("home.recipes")}</h2>
      <p class="cs-meta">${bot.t("custom.recipesHint")}</p>
      ${bench.recipes.length > 0 && html`<ul class="cs-prefs">${bench.recipes.map((r) => html`<li key=${r.id}>
        <span class="cs-text">${r.name}<span class="cs-cell-sub">${[bot.t(`kind.${r.kind}`), bot.t("recipe.count", { count: r.count }), r.spec || r.ratio].filter(Boolean).join(" · ")}</span></span>
        <${Button} class="sm ghost" disabled=${off} onClick=${() => act("remove-recipe", { recipeId: r.id }, { name: r.name })}>${bot.t("remove")}<//>
      </li>`)}</ul>`}
      <details class="cs-fold">
        <summary>${bot.t("custom.addRecipe")}</summary>
        <div class="cs-form">
          <${Field} label=${bot.t("custom.recipeName")} value=${recipe.name} placeholder=${bot.t("custom.recipeNameHint")} onInput=${(e) => setRecipe((x) => ({ ...x, name: e.target.value }))} />
          <${Pick} label=${bot.t("new.kind")} value=${recipe.kind} options=${KINDS.map((k) => [k, bot.t(`kind.${k}`)])} onChange=${(v) => setRecipe((x) => ({ ...x, kind: v }))} />
          <${Pick} label=${bot.t("new.count")} value=${recipe.count} options=${COUNTS.map((n) => [n, String(n)])} onChange=${(v) => setRecipe((x) => ({ ...x, count: v }))} />
          <${Pick} label=${bot.t("new.ratio")} value=${recipe.ratio} options=${RATIOS.map((r) => [r, r])} onChange=${(v) => setRecipe((x) => ({ ...x, ratio: v }))} />
          <${Area} label=${bot.t("style")} value=${recipe.style} placeholder=${bot.t("styleHint")} onChange=${(v) => setRecipe((x) => ({ ...x, style: v }))} rows=${2} />
          ${assets.length > 0 && html`<fieldset class="cs-checks"><legend class="t-label">${bot.t("new.assets")}</legend>
            ${assets.map((a) => html`<label key=${a.id}><input type="checkbox" checked=${recipe.assetIds.includes(a.id)} onChange=${() => pickAsset(a.id)} /><span>${a.name}</span></label>`)}
          </fieldset>`}
          <div class="cs-row"><${Button} disabled=${off || !recipe.name.trim()} onClick=${() => {
            act("add-recipe", { ...recipe, name: recipe.name.trim(), style: recipe.style.trim() }, { name: recipe.name.trim() });
            setRecipe((x) => ({ ...x, name: "", style: "", assetIds: [] }));
          }}>${bot.t("custom.addRecipe")}<//></div>
        </div>
      </details>
    </section>
    <section class="cs-form">
      <h2 class="t-label">${bot.t("quick")}</h2>
      <p class="cs-meta">${bot.t("custom.actionsHint")}</p>
      ${bench.actions.length > 0 && html`<ul class="cs-prefs">${bench.actions.map((a) => html`<li key=${a.id}>
        <span class="cs-text">${a.label}<span class="cs-cell-sub">${a.prompt}</span></span>
        <${Button} class="sm ghost" disabled=${off} onClick=${() => act("remove-action", { actionId: a.id }, { label: a.label })}>${bot.t("remove")}<//>
      </li>`)}</ul>`}
      <details class="cs-fold">
        <summary>${bot.t("custom.addAction")}</summary>
        <div class="cs-form">
          <${Field} label=${bot.t("custom.actionLabel")} value=${action.label} placeholder=${bot.t("custom.actionLabelHint")} onInput=${(e) => setAction((x) => ({ ...x, label: e.target.value }))} />
          <${Area} label=${bot.t("custom.actionPrompt")} value=${action.prompt} placeholder=${bot.t("feedbackHint")} onChange=${(v) => setAction((x) => ({ ...x, prompt: v }))} rows=${2} />
          <div class="cs-row"><${Button} disabled=${off || !action.label.trim() || !action.prompt.trim()} onClick=${() => {
            act("add-action", { label: action.label.trim(), prompt: action.prompt.trim() }, { label: action.label.trim(), prompt: action.prompt.trim() });
            setAction({ label: "", prompt: "" });
          }}>${bot.t("custom.addAction")}<//></div>
        </div>
      </details>
    </section>
    <p class="kit-foot">${bot.t("custom.foot")}</p>
  </div>`;
}

function App() {
  const live = useBot();
  const bot = { ...live, sample: live.sample || !!live.state?.sample };
  const state = bot.state || {};
  const projects = arr(state.projects);
  const assets = arr(state.assets);
  const prefs = arr(state.preferences);
  const bench = normBench(state.workbench);
  const [page, setPage] = useState({ type: "auto" });
  const [tab, setTab] = useState("works");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState("");
  // Bot 新建或切换了项目（selectedProjectId 变了）：界面跟过去
  const seen = useRef(null);
  // 新建项目取消时回到来的地方
  const from = useRef({ type: "home" });
  const selected = str(state.selectedProjectId);
  useEffect(() => {
    if (!bot.ready || bot.state === null) return;
    if (seen.current !== null && selected && selected !== seen.current) setPage({ type: "project", id: selected });
    seen.current = selected;
  }, [bot.ready, bot.state === null, selected]);
  // 刚打开时去哪：默认是工作台首页，用户可以改成直接回到上次的项目
  const fixed = ["home", "customize", "new", "assets", "memory"].includes(page.type) || (page.type === "auto" && bench.start !== "project");
  const entry = fixed ? undefined : projects.find((x) => x.id === page.id) || projects.find((x) => x.id === selected) || projects.find((x) => !x.archived) || projects[0];
  const doc = useProject(bot, entry, state.sampleProject);
  if (!bot.ready) return null;
  const view = entry ? "project" : fixed && page.type !== "auto" ? page.type : "home";
  const p = doc.data;
  const send = (text, action) => {
    setError("");
    return bot.send(text, action).catch((e) => setError(failText(e)));
  };
  /** 界面操作：消息文字是 say.<操作> 这句话（给人看的），后面带着操作本身 */
  const act = (type, data = {}, params = {}, say = type) => send(bot.t(`say.${say}`, params), { type, ...data });
  const shown = projects.filter((x) => archived || !x.archived || x.id === entry?.id);
  const realAssets = assets.filter((a) => !str(a.file).startsWith("./"));
  const planned = p ? p.works.filter((w) => w.status === "planned").length : 0;
  const finals = p ? p.works.filter((w) => w.status === "final").length : 0;
  const benchName = bench.name || bot.t("home.title");
  const title = view === "home" ? benchName : view === "customize" ? bot.t("custom.title") : view === "new" ? bot.t("new.heading") : view === "assets" ? bot.t("assets.title") : view === "memory" ? bot.t("memory.title") : p?.title || entry.title;
  const spare = p ? p.works.some((w) => w.status === "final" && w.takes.length > 1) : false;
  const warn = state.castaly?.status === "signed_out" || state.castaly?.status === "unavailable" ? state.castaly.status : "";
  const open = (next) => {
    if (next.type === "new" && page.type !== "new") from.current = view === "project" ? { type: "project", id: entry.id } : { type: view };
    setPage(next);
    setError("");
    if (next.type === "project") setTab("works");
  };
  return html`<${Workspace} label=${bot.t("projects")} current=${title}>
    <nav class="kit-ws-list" aria-label=${bot.t("projects")}>
      <button type="button" class=${`kit-item${view === "home" || view === "customize" ? " on" : ""}`} aria-current=${view === "home" ? "true" : undefined} onClick=${() => open({ type: "home" })}>
        <span class="kit-item-title">${benchName}</span>
        <span class="kit-item-meta"><span>${bot.t("home.nav")}</span></span>
      </button>
      <div class="kit-list-head cs-nav-more"><h2 class="t-label">${bot.t("projects")}</h2><${Button} class="sm" onClick=${() => open({ type: "new" })}>${bot.t("new")}<//></div>
      ${shown.map((x) => html`<button type="button" key=${x.id} class=${`kit-item${view === "project" && x.id === entry?.id ? " on" : ""}`} aria-current=${view === "project" && x.id === entry?.id ? "true" : undefined} onClick=${() => open({ type: "project", id: x.id })}>
        <span class="kit-item-title">${x.title}</span>
        <span class="kit-item-meta"><span>${[x.kind ? bot.t(`kind.${x.kind}`) : "", num(x.works) ? bot.t("progress", { done: num(x.finals), total: num(x.works) }) : "", x.archived ? bot.t("archived") : ""].filter(Boolean).join(" · ")}</span></span>
      </button>`)}
      ${!projects.length && html`<p class="kit-foot">${bot.t("noProjects")}</p>`}
      ${projects.some((x) => x.archived) && html`<button type="button" class="btn ghost sm cs-archived" aria-pressed=${archived} onClick=${() => setArchived(!archived)}>${bot.t(archived ? "hideArchived" : "showArchived")}</button>`}
      <div class="kit-list-head cs-nav-more"><h2 class="t-label">${bot.t("library")}</h2></div>
      <button type="button" class=${`kit-item${view === "assets" ? " on" : ""}`} aria-current=${view === "assets" ? "true" : undefined} onClick=${() => open({ type: "assets" })}>
        <span class="kit-item-title">${bot.t("assets.title")}</span>
        <span class="kit-item-meta"><span>${bot.t("assets.count", { count: assets.length })}</span></span>
      </button>
      <button type="button" class=${`kit-item${view === "memory" ? " on" : ""}`} aria-current=${view === "memory" ? "true" : undefined} onClick=${() => open({ type: "memory" })}>
        <span class="kit-item-title">${bot.t("memory.title")}</span>
        <span class="kit-item-meta"><span>${bot.t("prefs.count", { count: prefs.length })}</span></span>
      </button>
      ${bot.sample && html`<p class="kit-foot">${bot.t("sample")}</p>`}
    </nav>
    <main class="kit-ws-main">
      <header class="kit-bar">
        <div class="kit-bar-text"><h1>${title}</h1><p>${
          view === "home" ? [bench.about || bot.t("home.sub"), bot.sample ? bot.t("sampleShort") : ""].filter(Boolean).join(" · ")
          : view === "customize" ? bot.t("custom.sub")
          : view === "new" ? bot.t("new.sub")
          : view === "assets" ? bot.t("assets.sub")
          : view === "memory" ? bot.t("memory.sub")
          : p ? [bot.t(`kind.${KINDS.includes(p.kind) ? p.kind : "image"}`), p.works.length ? bot.t("progress", { done: finals, total: p.works.length }) : "", p.spentUsd > 0 ? bot.t("spent", { amount: money(p.spentUsd) }) : "", bot.sample ? bot.t("sampleShort") : ""].filter(Boolean).join(" · ")
          : ""
        }</p></div>
        <div class="kit-bar-actions">
          ${bot.busy && html`<${Button} onClick=${() => bot.stop().catch((e) => setError(failText(e)))}>${bot.t("stop")}<//>`}
          ${view === "project" && p && !bot.busy && bot.sample && html`<${Button} primary onClick=${() => open({ type: "new" })}>${bot.t("new.heading")}<//>`}
          ${view === "project" && p && !bot.busy && !bot.sample && planned > 0 && html`<${Button} primary onClick=${() => act("generate-all", { projectId: p.id }, { project: p.title, count: planned })}>${bot.t("generateAll", { count: planned })}<//>`}
          ${view === "home" && html`<${Button} onClick=${() => open({ type: "customize" })}>${bot.t("custom.title")}<//>`}
          ${view === "home" && !bot.busy && html`<${Button} primary onClick=${() => open({ type: "new" })}>${bot.t("new.heading")}<//>`}
          ${view === "customize" && html`<${Button} onClick=${() => open({ type: "home" })}>${bot.t("custom.done")}<//>`}
          ${view === "project" && p && !bot.sample && html`<${Menu} label=${bot.t("more")} items=${[
            { label: bot.t("saveRecipe"), disabled: bot.busy, run: () => act("save-recipe", { projectId: p.id }, { project: p.title }) },
            spare && { label: bot.t("cleanTakes"), disabled: bot.busy, run: () => act("clean-takes", { projectId: p.id }, { project: p.title }) },
            { label: bot.t(entry.archived ? "unarchive" : "archive"), disabled: bot.busy, run: () => act("archive", { projectId: p.id, archived: !entry.archived }, { project: p.title }, entry.archived ? "unarchive" : "archive") },
          ]} />`}
        </div>
      </header>
      <div class="kit-ws-body">
        ${error && html`<${Notice}>${error}<//>`}
        ${warn && view !== "memory" && html`<${Notice}>${bot.t(`castaly.note.${warn}`)}<//>`}
        ${view === "home" && html`<${Home} bot=${bot} bench=${bench} projects=${projects} assets=${assets} prefs=${prefs} open=${open} act=${act} />`}
        ${view === "customize" && html`<${Customize} bot=${bot} bench=${bench} assets=${realAssets} act=${act} send=${send} />`}
        ${view === "new" && html`<${NewProject} key=${page.recipe || ""} bot=${bot} bench=${bench} recipeId=${page.recipe} assets=${realAssets} send=${send} close=${() => open(from.current)} />`}
        ${view === "assets" && html`<${Assets} bot=${bot} assets=${assets} act=${act} />`}
        ${view === "memory" && html`<${Memory} bot=${bot} prefs=${prefs} castaly=${state.castaly} act=${act} />`}
        ${view === "project" && (p
          ? html`<div class="kit-tabs" role="tablist">${TABS.map((id) => html`<button type="button" key=${id} role="tab" aria-selected=${tab === id} onClick=${() => setTab(id)}>${bot.t(`tab.${id}`)}</button>`)}</div>
            <section role="tabpanel" class="cs-stack">
              ${tab === "works" && html`<${Works} key=${p.id} bot=${bot} project=${p} assets=${assets} actions=${bench.actions} act=${act} locked=${bot.sample} />`}
              ${tab === "plan" && html`<${Plan} key=${p.id} bot=${bot} project=${p} assets=${assets} act=${act} locked=${bot.sample} />`}
              ${tab === "log" && html`<${Log} bot=${bot} project=${p} />`}
            </section>`
          : html`<${Empty}>${doc.error ? bot.t("loadError") : bot.t("loading")}<//>`)}
      </div>
    </main>
  <//>`;
}

mount(App);
