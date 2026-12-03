/**
 * Castaly 的媒体契约：每个图片 / 视频模型一份，写明这次请求（intent）能带哪些字段、各字段能取哪些值、能带哪些参考素材。
 * 来源是公开价格目录 GET {issuer}/api/pricing 里每个模型的 contract；Castaly 工作台用的是同一份。
 * 创建任务时要原样带上 contract_id 和 fingerprint：后台的契约变了，旧的那份会被拒绝（contract_mismatch），重新读目录即可。
 *
 * 这里只做读取和提交前的粗查（字段名、取值、参考素材的数量和角色），真正的校验和计价在后台。
 */

export type CastalyKind = "image" | "video";

export interface ContractField {
  name: string;
  /** string | number | integer | boolean */
  type: string;
  required: boolean;
  /** 契约写明的可选值；没有 = 不限 */
  values?: Array<string | number>;
}

export interface CastalyContract {
  model: string;
  kind: CastalyKind;
  contractId: string;
  fingerprint: string;
  /** 除 prompt、参考素材以外的字段（尺寸、比例、分辨率、时长……） */
  fields: ContractField[];
  /** 有参考素材时可以不写提示词 */
  promptOptionalWithReference: boolean;
  /** 至少要带一个参考素材（图生视频之类） */
  requiresReference: boolean;
  /** 最多带几个参考素材；0 = 不接受参考素材 */
  maxReferences: number;
  /** 视频：能用的参考角色（first_frame、reference_image…）；图片模型为空（一律是 reference_image） */
  roles: string[];
  /** 视频：每种角色最多几个 */
  roleLimits: Record<string, number>;
  /** 视频：互斥的角色组（一次请求里只能用其中一组） */
  exclusiveGroups: string[][];
  /** 视频：只接受这几种角色组合（一次请求用到的角色必须正好是其中一种）；空 = 不限组合 */
  combinations: string[][];
  /** 视频：带参考素材时至少要有其中一种角色；空 = 不限 */
  requiresOneOf: string[];
  /** 目录里的 media_options.image / media_options.video（估价和展示用） */
  options: Record<string, unknown>;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** 目录里的一行 → 契约；这一行没有契约、或契约说不清（缺标识、类型不认识）时返回 undefined */
export function parseContract(row: unknown): CastalyContract | undefined {
  const c = obj(obj(row).contract);
  const model = str(c.model);
  const kind = str(c.type);
  const contractId = str(c.contract_id);
  const fingerprint = str(c.fingerprint);
  if (!model || (kind !== "image" && kind !== "video") || !contractId || !fingerprint) return undefined;
  const rules = list(c.semantic_rules).map(obj);
  const allowed = new Map<string, Array<string | number>>();
  let maxAssets: number | undefined;
  let requiresReference = false;
  let promptOptionalWithReference = false;
  for (const r of rules) {
    const path = str(r.path);
    if (r.kind === "allowed_values" && path) allowed.set(path, list(r.values).filter((v): v is string | number => typeof v === "string" || typeof v === "number"));
    else if (r.kind === "max_assets" && Number(r.value) > 0) maxAssets = Number(r.value);
    else if (r.kind === "required_assets") requiresReference = true;
    else if (r.kind === "prompt_optional_with_reference") promptOptionalWithReference = true;
  }
  const options = obj(obj(c.media_options)[kind]);
  const fields: ContractField[] = [];
  let acceptsReferences = false;
  for (const f of list(obj(c.intent_schema).fields).map(obj)) {
    const name = str(f.name);
    if (!name || name === "prompt") continue;
    if (name === "reference_asset_ids" || name === "references") {
      acceptsReferences = true;
      continue;
    }
    const values = allowed.get(name);
    fields.push({ name, type: str(f.type) || "string", required: f.required === true, ...(values?.length ? { values } : {}) });
  }
  const optionMax = Number(options.reference_total_limit) > 0 ? Number(options.reference_total_limit) : Number(options.max_references) > 0 ? Number(options.max_references) : undefined;
  const maxReferences = acceptsReferences ? (maxAssets ?? optionMax ?? 0) : 0;
  const roles = kind === "video" ? list(options.reference_media).map(str).filter(Boolean) : [];
  const roleLimits: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj(options.reference_role_limits))) if (Number(v) > 0) roleLimits[k] = Number(v);
  const groups = (v: unknown): string[][] => (kind === "video" ? list(v).map((g) => list(g).map(str).filter(Boolean)).filter((g) => g.length) : []);
  const exclusiveGroups = groups(options.reference_exclusive_groups);
  const combinations = groups(options.reference_combinations);
  const requiresOneOf = kind === "video" ? list(options.reference_requires_one_of).map(str).filter(Boolean) : [];
  return {
    model,
    kind,
    contractId,
    fingerprint,
    fields,
    promptOptionalWithReference,
    requiresReference: requiresReference || options.requires_reference === true,
    maxReferences,
    roles,
    roleLimits,
    exclusiveGroups,
    combinations,
    requiresOneOf,
    options,
  };
}

/** 一个参考素材默认的角色：按文件类型推（和后台的推法一致） */
export function defaultRole(mime: string): string {
  if (mime.startsWith("video/")) return "reference_video";
  if (mime.startsWith("audio/")) return "reference_audio";
  return "reference_image";
}

/** 这个角色能不能用这种文件（和后台一致）；不认识的角色、不知道类型的文件不拦 */
export function roleAcceptsMime(role: string, mime: string): boolean {
  if (!mime) return true;
  if (role === "driving_audio" || role === "reference_audio") return mime.startsWith("audio/");
  if (role === "first_clip" || role === "reference_video") return mime.startsWith("video/");
  if (role === "first_frame" || role === "last_frame" || role === "reference_image") return mime.startsWith("image/");
  return true;
}

const sameRoles = (a: string[], b: string[]): boolean => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
const combos = (c: CastalyContract): string => c.combinations.map((g) => g.join(" + ")).join("；");

/**
 * 提交前的粗查：返回一句问题（给代理看，告诉它怎么改），没问题返回空串。
 * 只查肯定会被后台拒绝的：不认识的字段、不在可选值里的取值、缺提示词、参考素材的数量和角色。
 */
export function checkIntent(c: CastalyContract, prompt: string, params: Record<string, unknown>, roles: string[]): string {
  const known = new Map(c.fields.map((f) => [f.name, f]));
  for (const [k, v] of Object.entries(params)) {
    const f = known.get(k);
    if (!f) return `${c.model} 没有 ${k} 这个参数。可用的参数：${c.fields.map((x) => x.name).join("、") || "无"}`;
    if (v === undefined || v === null || v === "") continue;
    if (f.values && !f.values.some((x) => String(x).toLowerCase() === String(v).toLowerCase())) return `${c.model} 的 ${k} 只能是：${f.values.join("、")}`;
    if ((f.type === "number" || f.type === "integer") && typeof v !== "number") return `${k} 要写成数字`;
    if (f.type === "integer" && !Number.isInteger(v)) return `${k} 要写成整数`;
    if (f.type === "boolean" && typeof v !== "boolean") return `${k} 要写成 true 或 false`;
    if (f.type === "string" && typeof v !== "string") return `${k} 要写成文字`;
  }
  for (const f of c.fields) if (f.required && (params[f.name] === undefined || params[f.name] === "")) return `${c.model} 必须写 ${f.name}`;
  if (!prompt && !(c.promptOptionalWithReference && roles.length)) return "缺少 prompt";
  if (!roles.length) return c.requiresReference ? `${c.model} 必须带参考素材（${c.roles.join("、") || "参考图"}）` : "";
  if (!c.maxReferences) return `${c.model} 不接受参考素材`;
  if (roles.length > c.maxReferences) return `${c.model} 最多带 ${c.maxReferences} 个参考素材`;
  if (c.kind === "video") {
    const counts = new Map<string, number>();
    for (const r of roles) {
      if (!c.roles.includes(r)) return `${c.model} 没有 ${r} 这种参考角色。可用：${c.roles.join("、")}`;
      counts.set(r, (counts.get(r) ?? 0) + 1);
    }
    // 写明了组合的模型只看组合；没写的看每种角色的上限、必须有的角色和互斥的组（和后台的顺序一致）
    if (c.combinations.length) {
      if (!c.combinations.some((g) => sameRoles(g, roles))) return `${c.model} 的参考素材只接受这几种角色组合：${combos(c)}。给每个参考素材写上 role。`;
      return "";
    }
    for (const [r, n] of counts) if (c.roleLimits[r] && n > c.roleLimits[r]) return `${c.model} 的 ${r} 最多 ${c.roleLimits[r]} 个`;
    if (c.requiresOneOf.length && !c.requiresOneOf.some((r) => counts.has(r))) return `${c.model} 的参考素材里至少要有一个：${c.requiresOneOf.join("、")}`;
    const used = c.exclusiveGroups.filter((g) => g.some((r) => counts.has(r)));
    if (used.length > 1) return `${c.model} 的这几组参考角色不能混用：${c.exclusiveGroups.map((g) => g.join(" / ")).join("；")}`;
  }
  return "";
}

/** 一个模型的参数说明（给代理看）：每个参数一行，再加参考素材的规则 */
export function describeContract(c: CastalyContract): string {
  const lines = c.fields.map((f) => `  - ${f.name}（${f.type}${f.required ? "，必填" : ""}）${f.values ? `：${f.values.join(" / ")}` : ""}`);
  if (c.maxReferences) {
    const roles = c.kind === "video" && c.roles.length ? `，角色 ${c.roles.map((r) => (c.roleLimits[r] ? `${r}×${c.roleLimits[r]}` : r)).join(" / ")}` : "";
    const exclusive = c.exclusiveGroups.length > 1 ? `；不能混用：${c.exclusiveGroups.map((g) => g.join("+")).join(" 与 ")}` : "";
    const only = c.combinations.length ? `；只接受这几种组合：${combos(c)}` : "";
    const oneOf = c.requiresOneOf.length ? `；至少要有一个 ${c.requiresOneOf.join(" / ")}` : "";
    lines.push(`  - 参考素材：最多 ${c.maxReferences} 个${roles}${only}${oneOf}${exclusive}${c.requiresReference ? "；必须带" : ""}`);
  } else lines.push("  - 不接受参考素材");
  return lines.join("\n");
}
