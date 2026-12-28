/**
 * 匿名使用统计能发送的全部内容。这个文件就是清单：不在这里的键发不出去，每个取值都来自下面写死的列表。
 *
 * 只有两类数据：
 * - 计数（COUNTERS）：某件事今天发生了几次，键 = 名称 + 写死的取值，如 turn.weixin.done、tool.bash.err。
 * - 现状（STATE）：这份安装现在的样子，如连了哪些渠道、有几个机器人。只有数字、是 / 否、下面列表里的词。
 *
 * 没有任何自由文本：不带对话内容、提示词、文件名、机器人名、会话或账号标识、报错原文（只带归好的类别）。
 * 列表之外的取值记成 other（那一项允许 other 时）或整条丢弃。服务端（modelflare.dev/api/anymodelbot/usage）
 * 只检查形状，认不认某个键由这里决定。加一项统计 = 在这里加一行，并更新 docs/privacy.md。
 */

export const SCHEMA_VERSION = 1;

/** 对话发生在哪里：web 是应用里的对话，其余是接入的聊天软件 */
export const CHANNELS = ["web", "weixin", "feishu", "telegram", "slack", "discord", "whatsapp"] as const;
const EXTERNAL_CHANNELS = ["weixin", "feishu", "telegram", "slack", "discord", "whatsapp"] as const;
const RESULT = ["ok", "err"] as const;

/** 一条消息处理完的结果：答完 / 出错 / 用户中止 / 长时间没进展被中止 / 超过单回合上限 / 等系统权限 */
export const TURN_OUTCOMES = ["done", "failed", "stopped", "idle", "timeout", "permission"] as const;

/**
 * 出错的类别（和界面 ui/lib/errors.js 的归类一致，另加几类只有后台看得到的）：
 * 余额不足 / 凭据失效 / 模型不存在或不可用 / 模型不支持工具 / 限流 / 网络 / 其他 403 / 本机代理连不上 / 代理进程退出 / 其他。
 */
export const FAILURE_KINDS = ["balance", "auth", "model", "tools", "rate", "network", "forbidden", "proxy", "runtime", "other"] as const;

/**
 * 代理能调用的工具：DSH 自带的和本应用插件（dsh-runtime/plugins）注册的。不在列表里的（包括用户自己接的
 * MCP 服务的工具，名字可能带私有信息）一律记成 other。test/telemetry.unit.test.ts 核对插件新增的工具都在这里。
 */
export const TOOLS = [
  // DSH 自带
  "bash", "pwsh", "read", "read_image", "write", "edit", "str_replace_editor", "glob", "grep", "web_search", "web_fetch", "present", "skill",
  "todo_write", "ask_user_question", "job_list", "job_output", "job_kill", "working_directory",
  // 本应用的插件
  "app_call", "app_connect", "app_tool_schema", "app_tools", "background_pause", "bot_request", "message_bot",
  "castaly_delete", "castaly_generate", "castaly_import", "castaly_library", "castaly_models", "castaly_share", "castaly_status", "castaly_video_tool",
  "connected_accounts", "feishu_list_chats", "feishu_read_chat", "feishu_search_messages",
  "notion_create_page", "notion_query_database", "notion_read_page", "notion_search", "notion_update_page",
  "remember", "recall", "forget", "generate_image", "generate_video", "media_docs", "media_models",
  "install_skill", "save_skill", "read_document", "write_document", "write_spreadsheet", "zip_extract", "zip_list",
  "routine_library", "rule_create", "rule_update", "task_list", "task_message", "task_report", "task_start",
  "other",
] as const;

/** 电脑操作的工具（tools/computer-use/cua-driver.ts 的 CUA_TOOLS，模型看到的是 mcp__computer-use__<名字>） */
export const COMPUTER_USE_TOOLS = [
  "list_apps", "list_windows", "get_window_state", "get_desktop_state", "get_screen_size", "get_cursor_position", "zoom", "verify_state", "check_permissions",
  "launch_app", "bring_to_front", "click", "double_click", "right_click", "type_text", "press_key", "hotkey", "scroll", "drag", "set_value",
  "invoke_menu", "move_cursor", "set_window_frame", "run_steps",
  "other",
] as const;

/** 连接的应用（tools/apps/catalog.ts 的 BUILTIN_APPS）；用户自己添加的 MCP 服务只记成 custom，不带名字和地址 */
export const APPS = ["feishu", "tencent-docs", "dingtalk", "amap", "yuque", "notion", "github", "linear", "atlassian", "canva", "atomicmail", "custom"] as const;

/** 官方目录里的 Bot（bots/ 下的文件夹）；用户自己建的机器人只计个数 */
export const CATALOG_BOTS = ["castaly", "company-research", "ppt-master", "printfilm", "us-stock-research"] as const;

/** 界面上的页面和设置页签（ui/main.js 的 view、ui/screens/settings.js 的 TABS） */
export const UI_VIEWS = ["chat", "app", "apps", "bot-settings", "conversation", "discover", "group", "my-library", "needs", "new", "preview", "scheduled", "settings", "search", "onboarding", "templates", "template-preview"] as const;
export const SETTINGS_TABS = ["aboutMe", "general", "appearance", "modelflare", "computer", "connections", "collab", "privacy", "network", "dataImport", "data", "troubleshoot", "about"] as const;

/** 模型系列：只按公开的型号前缀归类，不发型号全名（自定义网关的型号名可能是私有的） */
export const MODEL_FAMILIES = ["gpt", "claude", "gemini", "deepseek", "grok", "glm", "kimi", "qwen", "doubao", "minimax", "other", "none"] as const;

export const GUIDE_STEPS = ["hello", "memory", "second", "hands", "weixin"] as const;

interface CounterSpec {
  /** 每一段的可选取值，按顺序拼在名称后面 */
  dims: ReadonlyArray<ReadonlyArray<string>>;
  about: string;
}

export const COUNTERS = {
  app_start: { dims: [], about: "程序启动" },
  turn: { dims: [CHANNELS, TURN_OUTCOMES], about: "一条消息处理完：在哪个渠道、结果如何" },
  turn_mode: { dims: [["agent", "plain", "fallback", "image"]], about: "这条消息由谁回答：代理 / 纯对话 / 代理不可用时退回纯对话 / 选了图片模型直接生图" },
  turn_fail: { dims: [FAILURE_KINDS], about: "出错的那些消息各是哪一类原因" },
  tool: { dims: [TOOLS, RESULT], about: "代理调用工具：哪个工具、成功还是失败" },
  computer_use: { dims: [COMPUTER_USE_TOOLS, RESULT], about: "电脑操作：哪个动作、成功还是失败" },
  app_call: { dims: [APPS, RESULT], about: "代理调用连接的应用：哪个应用、成功还是失败" },
  run: { dims: [["task", "rule"], ["done", "needs_you", "failed", "budget", "stopped", "interrupted", "skipped"]], about: "后台任务、规则的一次运行结束：结果如何" },
  task_created: { dims: [], about: "新建的后台任务" },
  rule_created: { dims: [], about: "新建的规则" },
  approval: { dims: [["allowed", "rejected", "expired", "cancelled", "answered"]], about: "审批和提问的结果" },
  attachment: { dims: [["image", "text", "zip", "document"]], about: "加到输入框里的附件：哪一类" },
  attachment_rejected: { dims: [], about: "没收下的附件（太大、类型不支持等）" },
  voice: { dims: [RESULT], about: "语音消息转文字：成功还是失败" },
  channel_connect: { dims: [EXTERNAL_CHANNELS, ["start", "ok", "err"]], about: "接入聊天软件：开始接入（出二维码、提交凭据）/ 接上了 / 没接上" },
  login: { dims: [["start", "ok", "err"]], about: "登录 Modelflare：打开授权页 / 成功 / 失败" },
  official_key: { dims: [RESULT], about: "填写官方 API Key：通过校验还是没通过" },
  feedback_sent: { dims: [["use_case", "bug", "enterprise"]], about: "在「需求与反馈」里发送了一次（只计次数，不含内容）" },
  ui_view: { dims: [UI_VIEWS], about: "打开了界面上的哪个页面" },
  ui_settings: { dims: [SETTINGS_TABS], about: "打开了设置里的哪个页签" },
} as const satisfies Record<string, CounterSpec>;

export type CounterName = keyof typeof COUNTERS;

/** 界面可以上报的计数（POST /api/telemetry/ui）：只有打开页面这两项 */
export const UI_COUNTERS: ReadonlySet<CounterName> = new Set<CounterName>(["ui_view", "ui_settings"]);

type StateSpec =
  | { type: "count"; about: string }
  | { type: "flag"; about: string }
  | { type: "word"; values: ReadonlyArray<string>; about: string }
  | { type: "list"; values: ReadonlyArray<string>; about: string };

export const STATE = {
  gateway: { type: "word", values: ["modelflare", "official", "both", "external", "none"], about: "模型从哪里来：Modelflare / 自己的官方 Key / 两者都有 / 外部网关 / 还没接上" },
  signed_in: { type: "flag", about: "有没有登录 Modelflare（不带账号）" },
  agent: { type: "word", values: ["dsh", "off", "unavailable"], about: "代理模式：开着 / 关了 / 开着但起不来" },
  model_family: { type: "word", values: MODEL_FAMILIES, about: "默认模型属于哪个系列" },
  bots: { type: "count", about: "机器人总数" },
  catalog_bots: { type: "list", values: CATALOG_BOTS, about: "装了官方目录里的哪些 Bot" },
  groups: { type: "count", about: "机器人群组数" },
  channels: { type: "list", values: EXTERNAL_CHANNELS, about: "接入了哪些聊天软件" },
  channel_accounts: { type: "count", about: "渠道账号数" },
  apps: { type: "list", values: APPS, about: "连接了哪些应用" },
  custom_apps: { type: "count", about: "自己添加的 MCP 服务数" },
  my_skills: { type: "count", about: "「我的技能」里的技能数" },
  rules: { type: "count", about: "规则总数" },
  rules_on: { type: "count", about: "开着的规则数" },
  tasks_open: { type: "count", about: "还没结束的后台任务数" },
  conversations: { type: "count", about: "会话数" },
  guide_done: { type: "list", values: GUIDE_STEPS, about: "上手清单做完了哪几步" },
  guide_hidden: { type: "flag", about: "上手清单是不是收起来了" },
  auto_update: { type: "flag", about: "是不是自动下载更新" },
} as const satisfies Record<string, StateSpec>;

export type StateName = keyof typeof STATE;
export type StateValue = number | boolean | string | string[];
export type StateInput = Partial<Record<StateName, unknown>>;

/** 发出去的一份：一个安装一天一份，当天的数变了就再发一次（seq 更大的替换之前的） */
export interface UsageReport {
  schema: number;
  /** 随机生成的安装标识，存在数据目录里；不关联 Modelflare 账号 */
  install_id: string;
  /** 这些计数属于哪一天（UTC） */
  day: string;
  seq: number;
  /** 安装标识是哪天生成的 */
  first_day: string;
  /** 生成安装标识时数据目录是不是新的（true = 新装的，false = 老用户升级上来的） */
  fresh: boolean;
  app: { version: string; shape: "desktop" | "docker" | "cli"; platform: string; arch: string; locale: string };
  state: Partial<Record<StateName, StateValue>>;
  counters: Record<string, number>;
}

const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/**
 * 计数的键：每一段取值都在列表里才有键；不在列表里、而列表允许 other 的记成 other，否则没有键（这次计数丢弃）。
 */
export function counterKey(name: CounterName, ...values: string[]): string | undefined {
  const spec: CounterSpec | undefined = Object.hasOwn(COUNTERS, name) ? COUNTERS[name] : undefined;
  if (!spec || values.length !== spec.dims.length) return undefined;
  const parts: string[] = [name];
  for (let i = 0; i < spec.dims.length; i++) {
    const allowed = spec.dims[i]!;
    const v = allowed.includes(values[i]!) ? values[i]! : allowed.includes("other") ? "other" : undefined;
    if (v === undefined) return undefined;
    parts.push(v);
  }
  return parts.join(".");
}

/** 全部合法的键（把每一项的取值展开）：存下的计数发出去之前再按它筛一遍，旧版本留下的、现在不认的键不发 */
export function allCounterKeys(): Set<string> {
  const out = new Set<string>();
  for (const [name, spec] of Object.entries(COUNTERS) as Array<[string, CounterSpec]>) {
    let keys = [name];
    for (const dim of spec.dims) keys = keys.flatMap((k) => dim.map((v) => `${k}.${v}`));
    for (const k of keys) out.add(k);
  }
  return out;
}

/** 现状：只留清单里的项，数字取整、非负；词不在列表里的记成 other（没有 other 就丢掉）；列表只留认识的词 */
export function cleanState(input: StateInput): Partial<Record<StateName, StateValue>> {
  const out: Partial<Record<StateName, StateValue>> = {};
  for (const [name, spec] of Object.entries(STATE) as Array<[StateName, StateSpec]>) {
    const v = input[name];
    if (v === undefined || v === null) continue;
    if (spec.type === "count") {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n >= 0) out[name] = Math.min(n, 1_000_000);
    } else if (spec.type === "flag") out[name] = v === true;
    else if (spec.type === "word") {
      const word = spec.values.includes(String(v)) ? String(v) : spec.values.includes("other") ? "other" : undefined;
      if (word !== undefined) out[name] = word;
    } else if (Array.isArray(v)) {
      out[name] = [...new Set(v.map(String).filter((x) => spec.values.includes(x) && WORD.test(x)))].sort();
    }
  }
  return out;
}

/** 型号归到公开的系列（只看前缀）；空 = none */
export function modelFamily(model: string): (typeof MODEL_FAMILIES)[number] {
  const m = model.trim().toLowerCase().replace(/^[a-z0-9-]+\//, "");
  if (!m) return "none";
  if (/^(gpt|o\d|chatgpt|codex)/.test(m)) return "gpt";
  for (const f of ["claude", "gemini", "deepseek", "grok", "glm", "kimi", "qwen", "doubao", "minimax"] as const) if (m.startsWith(f)) return f;
  if (m.startsWith("moonshot")) return "kimi";
  return "other";
}

// 各类报错的特征：和 ui/lib/errors.js 一致（服务商和 Modelflare 的英文、中文报错都认）
const BALANCE = /insufficient[_ ]?(user[_ ])?(quota|balance|credit|funds)|余额不足|额度不足|quota (is )?(exceeded|not enough|insufficient)|not enough (quota|balance|credit)|unable to reserve quota|pre[- ]?consum|预扣费?(额度)?失败|credit balance is too low|exceeded your current quota/i;
const AUTH = /invalid[_ ]api[_ ]key|incorrect api key|\bunauthori[sz]ed\b|invalid[_ ]token|token (is )?(invalid|expired|revoked)|无效的令牌|令牌.{0,6}(无效|过期)|api key.{0,20}(invalid|expired|revoked|not valid)/i;
const MODEL = /model[_ ]not[_ ]found|model\b.{0,60}\b(does not exist|not found|not available|not supported|is not enabled)|no such model|unknown model|模型不存在|无可用渠道|no available channel|model_not_available/i;
const TOOLS_UNSUPPORTED = /unsupported.{0,60}(?:tools?|function)|(?:tools?|function.?calling).{0,70}(?:not supported|unsupported|not available)|(?:does not|doesn.t|cannot|can.t) support.{0,40}(?:tools?|function)|不支持.{0,12}(?:工具|函数)|(?:工具|函数)调用.{0,12}不支持/i;
const RATE = /rate[_ ]?limit|too many requests|请求过于频繁|overloaded/i;
const NETWORK = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|fetch failed|socket hang up|network (error|is unreachable)|连不上|网络(错误|不可用|连接)/i;
const PROXY = /\bproxyconnect\s+tcp:/i;
const RUNTIME = /runtime (closed|exited)/i;

function statusOf(s: string): number {
  const m =
    /\b(?:HTTP|status(?:[ _]code)?|code)["'\s:=]*([45]\d\d)\b/i.exec(s) ||
    /\b([45]\d\d)\s+(?:Bad Request|Unauthorized|Payment Required|Forbidden|Not Found|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b/i.exec(s);
  return m ? Number(m[1]) : 0;
}

/** 报错归类：只读报错文字来判断属于哪一类，文字本身不保存、不发送 */
export function failureKind(message: string, status = 0): (typeof FAILURE_KINDS)[number] {
  const s = String(message || "");
  const code = status || statusOf(s);
  if (PROXY.test(s)) return "proxy";
  if (RUNTIME.test(s)) return "runtime";
  if (code === 402 || BALANCE.test(s)) return "balance";
  if (code === 401 || AUTH.test(s)) return "auth";
  if (TOOLS_UNSUPPORTED.test(s)) return "tools";
  if (MODEL.test(s) || (code === 404 && /model/i.test(s))) return "model";
  if (code === 429 || RATE.test(s)) return "rate";
  if (NETWORK.test(s)) return "network";
  if (code === 403) return "forbidden";
  return "other";
}
