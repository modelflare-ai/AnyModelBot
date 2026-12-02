/**
 * Office 文档里的 XML 的极简扫描（读 Word / Excel / PowerPoint 的正文用）：元素、属性、文本，按顺序逐个给出。
 * 不做 DTD、不展开任何实体（只认五个预定义实体和数字字符引用），不联网。
 *
 * 名字按命名空间归一：同一个命名空间不管文档里用的是什么前缀（w:、ns0:、默认命名空间），都写成同一个短前缀
 * （见 NS），过渡版和严格版（Strict OOXML）的命名空间也写成同一个。认不出的命名空间保留完整 URI：{uri}name。
 */

/** 认得的命名空间 → 短前缀（过渡版和严格版各一条） */
const NS: Array<[RegExp, string]> = [
  [/^http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main$|^http:\/\/purl\.oclc\.org\/ooxml\/wordprocessingml\/main$/, "w"],
  [/^http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main$|^http:\/\/purl\.oclc\.org\/ooxml\/spreadsheetml\/main$/, "x"],
  [/^http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/main$|^http:\/\/purl\.oclc\.org\/ooxml\/drawingml\/main$/, "a"],
  [/^http:\/\/schemas\.openxmlformats\.org\/presentationml\/2006\/main$|^http:\/\/purl\.oclc\.org\/ooxml\/presentationml\/main$/, "p"],
  [/^http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships$|^http:\/\/purl\.oclc\.org\/ooxml\/officeDocument\/relationships$/, "r"],
  [/^http:\/\/schemas\.openxmlformats\.org\/package\/2006\/relationships$/, "pr"],
  [/^http:\/\/schemas\.openxmlformats\.org\/markup-compatibility\/2006$/, "mc"],
];

const short = new Map<string, string>();
function nsKey(uri: string): string {
  let k = short.get(uri);
  if (k === undefined) {
    k = NS.find(([re]) => re.test(uri))?.[1] ?? `{${uri}}`;
    short.set(uri, k);
  }
  return k;
}

export type XmlToken =
  | { type: "open"; name: string; attrs: Record<string, string>; self: boolean }
  | { type: "close"; name: string }
  | { type: "text"; text: string };

const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** 五个预定义实体和数字字符引用；别的 &xxx; 原样留着 */
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENT[e] ?? m;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** 逐个给出元素和文本；结构坏了（标签没有结尾）就停在那里，已经给出的照用 */
export function* scanXml(xml: string): Generator<XmlToken> {
  // 每层元素的前缀表（只在声明了 xmlns 的那层新建）
  const scopes: Array<Map<string, string> | undefined> = [];
  let ns = new Map<string, string>([["xml", "xml"]]);
  const resolve = (qname: string, attr: boolean): string => {
    const i = qname.indexOf(":");
    if (i < 0) {
      if (attr) return qname;
      const d = ns.get("");
      return d ? `${nsKey(d)}:${qname}` : qname;
    }
    const prefix = qname.slice(0, i);
    const uri = ns.get(prefix);
    return uri === undefined ? qname : `${uri === "xml" ? "xml" : nsKey(uri)}:${qname.slice(i + 1)}`;
  };
  const n = xml.length;
  let p = 0;
  while (p < n) {
    const lt = xml.indexOf("<", p);
    if (lt < 0) {
      if (p < n) yield { type: "text", text: decodeEntities(xml.slice(p)) };
      return;
    }
    if (lt > p) yield { type: "text", text: decodeEntities(xml.slice(p, lt)) };
    if (xml.startsWith("<!--", lt)) {
      const e = xml.indexOf("-->", lt + 4);
      if (e < 0) return;
      p = e + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const e = xml.indexOf("]]>", lt + 9);
      if (e < 0) return;
      yield { type: "text", text: xml.slice(lt + 9, e) };
      p = e + 3;
      continue;
    }
    if (xml[lt + 1] === "?" || xml[lt + 1] === "!") {
      const e = xml.indexOf(">", lt + 2);
      if (e < 0) return;
      p = e + 1;
      continue;
    }
    // 标签结尾：引号里的 > 不算
    let q = lt + 1;
    let quote = "";
    for (; q < n; q++) {
      const c = xml[q];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (q >= n) return;
    const body = xml.slice(lt + 1, q);
    p = q + 1;
    if (body[0] === "/") {
      const name = resolve(body.slice(1).trim(), false);
      const scope = scopes.pop();
      if (scope) ns = scope;
      yield { type: "close", name };
      continue;
    }
    const self = body.endsWith("/");
    const inner = self ? body.slice(0, -1) : body;
    const sp = inner.search(/\s/);
    const qname = sp < 0 ? inner : inner.slice(0, sp);
    const raw: Array<[string, string]> = [];
    if (sp >= 0) {
      ATTR.lastIndex = 0;
      for (let m; (m = ATTR.exec(inner.slice(sp))); ) raw.push([m[1], decodeEntities(m[3] ?? m[4] ?? "")]);
    }
    let declared: Map<string, string> | undefined;
    for (const [k, v] of raw) {
      if (k === "xmlns" || k.startsWith("xmlns:")) {
        declared ??= new Map(ns);
        declared.set(k === "xmlns" ? "" : k.slice(6), v);
      }
    }
    const outer = ns;
    if (declared) ns = declared;
    const attrs: Record<string, string> = {};
    for (const [k, v] of raw) if (k !== "xmlns" && !k.startsWith("xmlns:")) attrs[resolve(k, true)] = v;
    const name = resolve(qname, false);
    if (self) {
      ns = outer;
      yield { type: "open", name, attrs, self: true };
      yield { type: "close", name };
    } else {
      scopes.push(declared ? outer : undefined);
      yield { type: "open", name, attrs, self: false };
    }
  }
}

/** 写 XML：文本和属性值里的特殊字符转义，去掉 XML 不允许的控制字符和落单的代理项（抓来的评论里常有） */
export function xmlEscape(s: string): string {
  return cleanXmlText(s).replace(/[&<>"]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;"));
}

export function cleanXmlText(s: string): string {
  return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
}
