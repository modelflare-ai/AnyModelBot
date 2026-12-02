/**
 * 存下的模型已不在当前服务的模型列表里（下线、改名，或换了 Key、退出了账户）：发消息和跑规则之前换掉，
 * 不让每条消息都以"模型不存在"失败（2026-11 Modelflare 上 AnyModelBot 的错误里四成是 404 模型不存在）。
 *
 * 替代按这个顺序找，找不到就清空那一级、跟随下一级（会话选的 → 机器人默认 → 全局默认）：
 *   1. 同一个模型换了通路（自己的官方 Key 换成 Modelflare 账户，或反过来）：名字一样的那个；
 *   2. 同一通路、同一系列里版本最新的（claude-opus-5 → claude-opus-5-5，gemini-3.5-flash-lite → gemini-3.8-flash-lite）。
 * 列表读不到、是空的，或者重新读一次后它又在了：什么都不改。外部端点（列表不一定完整）不接这个核对。
 */
import type { Store } from "../store/db.js";
import { logger } from "../log.js";

const log = logger("model-check");

const MF = "modelflare/";
const norm = (m: string) => (m.startsWith(MF) ? m.slice(MF.length) : m);

/** 给人看的模型名：去掉内置网关的 modelflare/ 前缀 */
export const shownModel = norm;

/** 列表里有没有这个模型（内置网关列出的带 modelflare/ 前缀，存下的可能不带：两种写法算同一个） */
export function isListed(model: string, list: readonly string[]): boolean {
  const n = norm(model);
  return list.some((x) => norm(x) === n);
}

/** 通路前缀（official-openai/；Modelflare 的是空串）和小写的名字 */
function split(id: string): [string, string] {
  const n = norm(id).toLowerCase();
  const i = n.lastIndexOf("/");
  return i < 0 ? ["", n] : [n.slice(0, i + 1), n.slice(i + 1)];
}

/**
 * 系列：名字去掉 -preview / -latest 之类、末尾的版本号或日期，其余数字记成 #。
 * claude-opus-5 与 claude-opus-5-5、gpt-6.1-sol 与 gpt-6.2-sol、deepseek-v4-flash 与 deepseek-v4.1-flash 各是同一系列；
 * gpt-6.1-sol 与 gpt-6.1-terra、gemini-3.8-flash 与 gemini-3.8-flash-lite 不是
 */
export function lineOf(name: string): string {
  return name
    .replace(/-(preview|latest|exp|experimental)(?=-|$)/g, "")
    .replace(/(-\d+(?:\.\d+)*)+$/, "")
    .replace(/\d+(?:\.\d+)*/g, "#");
}

/** 名字里的版本号（4 位以上的是日期之类，不算）：[6, 1] > [6] > [5, 6] */
function version(name: string): number[] {
  return (name.match(/\d+/g) ?? []).filter((x) => x.length <= 3).map(Number);
}

function newerFirst(a: string, b: string): number {
  const x = version(split(a)[1]);
  const y = version(split(b)[1]);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? -1) - (x[i] ?? -1);
    if (d) return d;
  }
  // 同版本：正式版在 -preview 之前，再按名字
  return a.length - b.length || a.localeCompare(b);
}

/** 列表里能替代它的模型（照列表里的写法）；没有就是空串 */
export function successorOf(model: string, list: readonly string[]): string {
  const [route, name] = split(model);
  const same = list.find((x) => split(x)[1] === name);
  if (same) return same;
  const line = lineOf(name);
  const peers = list.filter((x) => {
    const [r, n] = split(x);
    return r === route && lineOf(n) === line;
  });
  return peers.sort(newerFirst)[0] ?? "";
}

export type ModelScope = "conversation" | "bot" | "default";

/** 换掉的那个（from）和这个会话现在会用的（to） */
export interface ModelChange {
  from: string;
  to: string;
  scope: ModelScope;
}

export interface ModelCheckDeps {
  store: Pick<Store, "getConversation" | "getBot" | "setConversationModel" | "updateBot">;
  /** 当前服务的对话模型（force = 不用缓存，重新读）；读不到就抛错 */
  list(force?: boolean): Promise<string[]>;
  defaultModel(): string;
  setDefaultModel(model: string): void;
  /** 全局默认没有替代时选哪个（首次使用的那套规则）；没有就清空，发消息时用列表里第一个（和以前一样） */
  pick?(list: string[]): Promise<string>;
  /** 不按对话模型核对的（纯图片生成型号不在对话模型列表里） */
  exempt?(model: string): Promise<boolean>;
}

export class ModelCheck {
  constructor(private d: ModelCheckDeps) {}

  /**
   * 这个会话要用的模型，哪一级存的模型不在列表里了就在那一级换掉并存下（见文件头）。
   * 机器人的后台小任务模型不在了也换掉（没有替代就跟随主模型），不另外说明。
   * 列表读不到或是空的：返回 undefined，照旧发。
   */
  async settle(botId: string, convId: string): Promise<{ model: string; change?: ModelChange } | undefined> {
    let list: string[];
    try {
      list = await this.d.list();
    } catch {
      return undefined;
    }
    if (!list.length) return undefined;
    let fresh = false;
    // 缓存的列表里没有：重新读一次再定（刚上架、刚连上的不误换）；读不到就不改
    const gone = async (m: string): Promise<boolean> => {
      if (!m || isListed(m, list)) return false;
      if (!fresh) {
        fresh = true;
        try {
          const l = await this.d.list(true);
          if (!l.length) return false;
          list = l;
        } catch {
          return false;
        }
        if (isListed(m, list)) return false;
      }
      return !(await this.d.exempt?.(m).catch(() => true));
    };
    const { store } = this.d;
    let first: { from: string } | undefined;
    let scope: ModelScope = "default";
    const replaced = (from: string, to: string, where: ModelScope) => {
      first ??= { from };
      scope = where;
      log.info("stored model is no longer listed; replaced", { scope: where, from, to: to || "(follow next level)" });
    };

    const bot = store.getBot(botId);
    const utility = bot?.settings.utilityModel ?? "";
    if (bot && (await gone(utility))) {
      const next = successorOf(utility, list);
      store.updateBot(botId, { settings: { ...bot.settings, utilityModel: next } });
      log.info("utility model is no longer listed; replaced", { from: utility, to: next || "(follow main model)" });
    }

    // 指定的备用模型不在了：同样换掉，没有替代就回到自动
    const fallback = bot?.settings.fallback?.model ?? "";
    const cur = store.getBot(botId);
    if (cur && (await gone(fallback))) {
      const next = successorOf(fallback, list);
      store.updateBot(botId, { settings: { ...cur.settings, fallback: { ...cur.settings.fallback, model: next } } });
      log.info("fallback model is no longer listed; replaced", { from: fallback, to: next || "(automatic)" });
    }

    let model = "";
    const conv = store.getConversation(convId);
    if (conv?.model) {
      if (await gone(conv.model)) {
        model = successorOf(conv.model, list);
        store.setConversationModel(convId, model);
        replaced(conv.model, model, "conversation");
      } else model = conv.model;
    }
    if (!model && bot?.defaultModel) {
      if (await gone(bot.defaultModel)) {
        model = successorOf(bot.defaultModel, list);
        store.updateBot(botId, { defaultModel: model });
        replaced(bot.defaultModel, model, "bot");
      } else model = bot.defaultModel;
    }
    const global = this.d.defaultModel();
    if (!model && global) {
      if (await gone(global)) {
        model = successorOf(global, list) || (await this.d.pick?.(list).catch(() => "")) || "";
        this.d.setDefaultModel(model);
        replaced(global, model, "default");
      } else model = global;
    }
    model ||= list[0];
    return first ? { model, change: { from: first.from, to: model, scope } } : { model };
  }
}

/**
 * 主模型重试后仍然失败时这一轮换哪个（机器人设置的备用模型，见 domain/bot-settings.ts fallback）：关掉了不换；
 * 指定了就用它；自动 = 机器人默认 → 全局默认 → 首次使用那套规则选的低价模型（cheap，用到时才算）。
 * 只用当前列表里有的（trustSetting：外部端点的列表不一定完整，指定的不查）、和出错的不是同一个（按送进网关的写法比，
 * 去掉内置网关前缀）。返回送进网关的写法（route），空串 = 不换
 */
export async function chooseFallback(o: {
  setting: { enabled: boolean; model: string } | undefined;
  botDefault: string;
  globalDefault: string;
  failed: string;
  list: readonly string[];
  trustSetting?: boolean;
  route: (model: string) => string;
  bare: (model: string) => string;
  cheap: () => Promise<string>;
}): Promise<string> {
  if (!o.setting?.enabled) return "";
  const usable = (m: string, trusted = false) => !!m && (trusted || isListed(m, o.list)) && o.bare(o.route(m)) !== o.bare(o.failed);
  if (o.setting.model) return usable(o.setting.model, !!o.trustSetting) ? o.route(o.setting.model) : "";
  for (const m of [o.botDefault, o.globalDefault]) if (usable(m)) return o.route(m);
  if (!o.list.length) return "";
  const pick = await o.cheap().catch(() => "");
  return usable(pick) ? o.route(pick) : "";
}
