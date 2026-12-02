/**
 * Word（.docx）→ 给模型读的文字（Markdown 风格）：标题按样式的大纲级别写成 #，列表写成 - / 1.，表格写成 Markdown 表格，
 * 超链接写成 [文字](网址)；脚注、尾注、批注附在最后。修订里删掉的文字不算，插入的算；文本框里的文字跟在所在段落后面。
 * 页眉页脚、图片、图表不读。
 */
import { OfficePackage, mainPart } from "./package.js";
import { scanXml, type XmlToken } from "./xml.js";

interface StyleInfo {
  heading: number;
  numbered: boolean;
}

/** 样式 id → 标题级别（大纲级别或「heading N」「Title」）和是否带编号 */
function readStyles(xml: string | undefined): Map<string, StyleInfo> {
  const out = new Map<string, StyleInfo>();
  if (!xml) return out;
  let cur: { id: string; name: string; outline: number; numbered: boolean; basedOn: string } | undefined;
  const raw = new Map<string, { name: string; outline: number; numbered: boolean; basedOn: string }>();
  for (const t of scanXml(xml)) {
    if (t.type === "open") {
      if (t.name === "w:style") cur = { id: t.attrs["w:styleId"] ?? "", name: "", outline: -1, numbered: false, basedOn: "" };
      else if (cur && t.name === "w:name") cur.name = (t.attrs["w:val"] ?? "").toLowerCase();
      else if (cur && t.name === "w:basedOn") cur.basedOn = t.attrs["w:val"] ?? "";
      else if (cur && t.name === "w:outlineLvl") cur.outline = Number(t.attrs["w:val"] ?? -1);
      else if (cur && t.name === "w:numId") cur.numbered = (t.attrs["w:val"] ?? "0") !== "0";
    } else if (t.type === "close" && t.name === "w:style" && cur) {
      raw.set(cur.id, cur);
      cur = undefined;
    }
  }
  const level = (id: string, depth = 0): number => {
    const s = raw.get(id);
    if (!s || depth > 10) return 0;
    const m = /^heading\s*(\d)$/.exec(s.name);
    if (m) return Math.min(6, Number(m[1]));
    if (s.name === "title") return 1;
    if (s.outline >= 0 && s.outline < 9) return Math.min(6, s.outline + 1);
    return s.basedOn ? level(s.basedOn, depth + 1) : 0;
  };
  for (const [id, s] of raw) out.set(id, { heading: level(id), numbered: s.numbered });
  return out;
}

/** 编号定义：numId → 各级是项目符号还是数字 */
function readNumbering(xml: string | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!xml) return out;
  const abstract = new Map<string, string[]>();
  let absId = "";
  let lvl = -1;
  let numId = "";
  for (const t of scanXml(xml)) {
    if (t.type === "open") {
      if (t.name === "w:abstractNum") (absId = t.attrs["w:abstractNumId"] ?? ""), abstract.set(absId, []);
      else if (t.name === "w:lvl" && absId) lvl = Number(t.attrs["w:ilvl"] ?? 0);
      else if (t.name === "w:numFmt" && absId && lvl >= 0) abstract.get(absId)![lvl] = t.attrs["w:val"] ?? "decimal";
      else if (t.name === "w:num") numId = t.attrs["w:numId"] ?? "";
      else if (t.name === "w:abstractNumId" && numId) out.set(numId, abstract.get(t.attrs["w:val"] ?? "") ?? []);
    } else if (t.type === "close") {
      if (t.name === "w:abstractNum") absId = "";
      else if (t.name === "w:lvl") lvl = -1;
      else if (t.name === "w:num") numId = "";
    }
  }
  return out;
}

interface Para {
  text: string;
  style: string;
  numId: string;
  ilvl: number;
  outline: number;
  /** 段落里文本框的文字（跟在段落后面） */
  extra: string[];
  links: Array<{ start: number; url: string }>;
}

const cellText = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, "<br>");

function renderTable(rows: string[][][]): string {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const line = (cells: string[][]) => `| ${Array.from({ length: width }, (_, i) => cellText((cells[i] ?? []).join("\n").trim())).join(" | ")} |`;
  const out = [line(rows[0] ?? [])];
  out.push(`|${" --- |".repeat(width)}`);
  for (const r of rows.slice(1)) out.push(line(r));
  return out.join("\n");
}

/** 一段 WordprocessingML（正文、脚注、批注）的块：段落、表格 */
function blocksOf(tokens: Iterable<XmlToken>, ctx: { styles: Map<string, StyleInfo>; numbering: Map<string, string[]>; links: Map<string, string>; notes?: (kind: string, id: string) => string }, stopAt?: string): string[] {
  const blocks: string[] = [];
  const paras: Para[] = [];
  // 表格嵌套：每层是行的列表，行是格子的列表，格子是段落文字的列表
  const tables: string[][][][] = [];
  const counters = new Map<string, number>();
  let skip = 0; // 删掉的、移走的、兼容内容的备用部分、域代码
  let skipName = "";
  let inText = false;
  let inInstr = 0;

  const emit = (s: string) => {
    if (!s) return;
    const t = tables.at(-1);
    if (t) {
      const row = t.at(-1);
      const cell = row?.at(-1);
      if (cell) return void cell.push(s);
    }
    const p = paras.at(-1);
    if (p) return void p.extra.push(s);
    blocks.push(s);
  };

  for (const tok of tokens) {
    if (skip) {
      if (tok.type === "open" && tok.name === skipName && !tok.self) skip++;
      else if (tok.type === "close" && tok.name === skipName) skip--;
      continue;
    }
    if (tok.type === "open") {
      switch (tok.name) {
        case "w:del":
        case "w:moveFrom":
        case "mc:Fallback":
        case "w:sdtPr":
        case "w:rPr":
          if (!tok.self) (skip = 1), (skipName = tok.name);
          break;
        case "w:p":
          paras.push({ text: "", style: "", numId: "", ilvl: 0, outline: -1, extra: [], links: [] });
          break;
        case "w:pStyle":
          if (paras.length) paras.at(-1)!.style = tok.attrs["w:val"] ?? "";
          break;
        case "w:numId":
          if (paras.length) paras.at(-1)!.numId = tok.attrs["w:val"] ?? "";
          break;
        case "w:ilvl":
          if (paras.length) paras.at(-1)!.ilvl = Number(tok.attrs["w:val"] ?? 0) || 0;
          break;
        case "w:outlineLvl":
          if (paras.length) paras.at(-1)!.outline = Number(tok.attrs["w:val"] ?? -1);
          break;
        case "w:t":
          inText = true;
          break;
        case "w:instrText":
          inInstr++;
          break;
        case "w:tab":
          if (paras.length && !tok.attrs["w:val"]) paras.at(-1)!.text += "\t";
          break;
        case "w:br":
        case "w:cr":
          if (paras.length) paras.at(-1)!.text += "\n";
          break;
        case "w:noBreakHyphen":
          if (paras.length) paras.at(-1)!.text += "-";
          break;
        case "w:hyperlink": {
          const url = ctx.links.get(tok.attrs["r:id"] ?? "") ?? "";
          if (paras.length && url) paras.at(-1)!.links.push({ start: paras.at(-1)!.text.length, url });
          break;
        }
        case "w:footnoteReference":
        case "w:endnoteReference":
          if (paras.length) paras.at(-1)!.text += ctx.notes ? ctx.notes(tok.name === "w:footnoteReference" ? "fn" : "en", tok.attrs["w:id"] ?? "") : "";
          break;
        case "w:commentReference":
          if (paras.length) paras.at(-1)!.text += `[comment ${tok.attrs["w:id"] ?? ""}]`;
          break;
        case "w:tbl":
          tables.push([]);
          break;
        case "w:tr":
          tables.at(-1)?.push([]);
          break;
        case "w:tc":
          tables.at(-1)?.at(-1)?.push([]);
          break;
      }
      continue;
    }
    if (tok.type === "text") {
      if (inText && !inInstr && paras.length) paras.at(-1)!.text += tok.text;
      continue;
    }
    // close
    if (stopAt && tok.name === stopAt) break;
    switch (tok.name) {
      case "w:t":
        inText = false;
        break;
      case "w:instrText":
        inInstr = Math.max(0, inInstr - 1);
        break;
      case "w:hyperlink": {
        const p = paras.at(-1);
        const l = p?.links.pop();
        if (p && l) {
          const label = p.text.slice(l.start);
          if (label.trim() && label.trim() !== l.url) p.text = `${p.text.slice(0, l.start)}[${label}](${l.url})`;
          else if (!label.trim()) p.text += l.url;
        }
        break;
      }
      case "w:p": {
        const p = paras.pop();
        if (!p) break;
        const st = ctx.styles.get(p.style);
        const heading = p.outline >= 0 && p.outline < 9 ? Math.min(6, p.outline + 1) : st?.heading ?? 0;
        let line = p.text.replace(/[ \t]+$/g, "");
        if (line.trim()) {
          if (heading) line = `${"#".repeat(heading)} ${line.trim()}`;
          else if (p.numId && p.numId !== "0") {
            const fmt = ctx.numbering.get(p.numId)?.[p.ilvl] ?? "bullet";
            const indent = "  ".repeat(p.ilvl);
            if (fmt === "bullet" || fmt === "none") line = `${indent}- ${line.trim()}`;
            else {
              const key = `${p.numId}:${p.ilvl}`;
              const n = (counters.get(key) ?? 0) + 1;
              counters.set(key, n);
              // 上一级换了一项：下面各级重新数
              for (const k of [...counters.keys()]) if (k.startsWith(`${p.numId}:`) && Number(k.split(":")[1]) > p.ilvl) counters.delete(k);
              line = `${indent}${n}. ${line.trim()}`;
            }
          }
          emit(line);
        }
        for (const x of p.extra) emit(x);
        break;
      }
      case "w:tbl": {
        const t = tables.pop();
        if (!t || !t.length) break;
        if (tables.length) {
          // 表格里的表格：压成几行文字放进外层的格子
          emit(t.map((r) => r.map((c) => c.join(" ")).join(" | ")).join("\n"));
        } else emit(renderTable(t));
        break;
      }
    }
  }
  // 结构不完整（截断的文件）：还没关上的段落照样给出
  for (const p of paras) if (p.text.trim()) blocks.push(p.text.trim());
  return blocks;
}

/** 脚注、尾注、批注：id → 文字 */
async function readNotes(pkg: OfficePackage, part: string | undefined, element: string, ctx: Parameters<typeof blocksOf>[1]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const xml = part ? await pkg.text(part) : undefined;
  if (!xml) return out;
  const tokens = scanXml(xml);
  for (const tok of tokens) {
    if (tok.type !== "open" || tok.name !== element || tok.self) continue;
    const id = tok.attrs["w:id"] ?? "";
    const author = tok.attrs["w:author"] ?? "";
    // 分隔线之类的特殊脚注（type=separator）不算
    if (tok.attrs["w:type"] && tok.attrs["w:type"] !== "normal") continue;
    const text = blocksOf(tokens, ctx, element).join(" ").trim();
    if (text) out.set(id, author ? `${author}: ${text}` : text);
  }
  return out;
}

export async function readDocx(pkg: OfficePackage): Promise<{ text: string; units: number }> {
  const main = await mainPart(pkg, "word/document.xml");
  const xml = await pkg.text(main);
  if (xml === undefined) throw new Error("no document part");
  const rels = await pkg.rels(main);
  const byType = (suffix: string) => [...rels.values()].find((r) => r.type.endsWith(suffix) && !r.external)?.target;
  const links = new Map<string, string>();
  for (const r of rels.values()) if (r.external && /\/hyperlink$/.test(r.type)) links.set(r.id, r.target);
  const ctx = { styles: readStyles(await pkg.text(byType("/styles") ?? "word/styles.xml")), numbering: readNumbering(await pkg.text(byType("/numbering") ?? "word/numbering.xml")), links };
  const footnotes = await readNotes(pkg, byType("/footnotes"), "w:footnote", ctx);
  const endnotes = await readNotes(pkg, byType("/endnotes"), "w:endnote", ctx);
  const comments = await readNotes(pkg, byType("/comments"), "w:comment", ctx);
  const used: string[] = [];
  const blocks = blocksOf(scanXml(xml), {
    ...ctx,
    notes: (kind, id) => {
      const text = (kind === "fn" ? footnotes : endnotes).get(id);
      if (!text) return "";
      const mark = `${kind === "fn" ? "^" : "^e"}${id}`;
      used.push(`[${mark}]: ${text}`);
      return `[${mark}]`;
    },
  });
  const tail: string[] = [];
  if (used.length) tail.push("Notes:", ...used);
  if (comments.size) tail.push("Comments:", ...[...comments].map(([id, text]) => `[comment ${id}] ${text}`));
  return { text: [...blocks, ...(tail.length ? ["", ...tail] : [])].join("\n"), units: 1 };
}
