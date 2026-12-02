/**
 * 生成 Word（.docx）：代理写的 Markdown → 标准的 Office Open XML，Word、WPS、Pages、LibreOffice、Google 文档都能打开。
 * 纯 JS，不需要本机装 Office 或 Python。
 *
 * 支持：# 标题（1–6 级，Word 的导航窗格里能看到）、段落、**粗体**、*斜体*、~~删除线~~、`代码`、[链接](网址) 和裸网址、
 * - / 1. 列表（可嵌套，编号每个列表重新从 1 起）、> 引用、``` 代码块、| 表格 |（第一行是表头，每页重复）、--- 分隔线、
 * <br> 换行、单独一行的 <!-- pagebreak --> 分页、![说明](图片路径)（PNG / JPEG / GIF，宽了按页面缩小）。
 * 页面 A4；中文、日文、韩文按内容选常用的东亚字体。XML 不允许的控制字符去掉。
 */
import { xmlEscape } from "./xml.js";
import { zipFiles } from "./zip-write.js";
import { displayWidth } from "./xlsx-write.js";

export interface DocImage {
  data: Buffer;
  format: "png" | "jpeg" | "gif";
  width: number;
  height: number;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PR = "http://schemas.openxmlformats.org/package/2006/relationships";
const WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** A4，上下 2.54 cm、左右 3.17 cm（中文 Word 的默认页边距） */
const PAGE = { w: 11906, h: 16838, top: 1440, bottom: 1440, left: 1800, right: 1800 };
const CONTENT_TWIPS = PAGE.w - PAGE.left - PAGE.right;
const EMU_PER_PX = 9525;
const MAX_IMAGE_EMU = Math.floor((CONTENT_TWIPS / 1440) * 914400);

// ---------- 行内 ----------

interface Run {
  text?: string;
  b?: boolean;
  i?: boolean;
  s?: boolean;
  code?: boolean;
  link?: string;
  br?: boolean;
  image?: { src: string; alt: string };
}
type Fmt = Omit<Run, "text" | "br" | "image">;

const WORD = /[A-Za-z0-9]/;
const URL_RE = /^https?:\/\/[^\s<>()[\]"'，。；！？、）】」』]+/;

function findClose(src: string, from: number, delim: string): number {
  for (let j = from; j <= src.length - delim.length; j++) {
    if (src[j] === "\\") {
      j++;
      continue;
    }
    if (src.startsWith(delim, j) && !/\s/.test(src[j - 1] ?? "")) {
      // 单个 * 或 _：不能是 ** / __ 的一半
      if (delim.length === 1 && (src[j + 1] === delim || src[j - 1] === delim)) continue;
      return j;
    }
  }
  return -1;
}

export function parseInline(src: string, fmt: Fmt = {}): Run[] {
  const out: Run[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ ...fmt, text: buf });
    buf = "";
  };
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    const rest = src.slice(i);
    if (c === "\\" && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~<>]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "\n") {
      flush();
      out.push({ ...fmt, br: true });
      i++;
      continue;
    }
    if (c === "`") {
      const n = /^`+/.exec(rest)![0].length;
      const end = src.indexOf("`".repeat(n), i + n);
      if (end > 0 && src[end + n] !== "`") {
        flush();
        let code = src.slice(i + n, end);
        if (/^ .* $/.test(code)) code = code.slice(1, -1);
        out.push({ ...fmt, code: true, text: code });
        i = end + n;
        continue;
      }
    }
    if (c === "!" && src[i + 1] === "[") {
      const m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (m) {
        flush();
        out.push({ image: { alt: m[1], src: m[2] } });
        i += m[0].length;
        continue;
      }
    }
    if (c === "[") {
      const m = /^\[((?:\\.|[^\]\\])*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest);
      if (m) {
        flush();
        out.push(...parseInline(m[1], { ...fmt, link: m[2] }));
        i += m[0].length;
        continue;
      }
    }
    if (c === "<") {
      const br = /^<br\s*\/?>/i.exec(rest);
      if (br) {
        flush();
        out.push({ ...fmt, br: true });
        i += br[0].length;
        continue;
      }
      const auto = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/i.exec(rest);
      if (auto) {
        flush();
        out.push({ ...fmt, link: auto[1], text: auto[1].replace(/^mailto:/i, "") });
        i += auto[0].length;
        continue;
      }
    }
    if ((c === "h" || c === "H") && !fmt.link && !WORD.test(src[i - 1] ?? "") && src[i - 1] !== "/") {
      const m = URL_RE.exec(rest);
      if (m) {
        const url = m[0].replace(/[.,;:!?]+$/, "");
        flush();
        out.push({ ...fmt, link: url, text: url });
        i += url.length;
        continue;
      }
    }
    let emphasis = false;
    for (const [delim, key] of [["**", "b"], ["__", "b"], ["~~", "s"], ["*", "i"], ["_", "i"]] as const) {
      if (!rest.startsWith(delim)) continue;
      // 开头后面是空白、_ 在词中间、找不到结尾：这个记号当普通字符
      if (/\s/.test(src[i + delim.length] ?? " ")) break;
      if (delim[0] === "_" && WORD.test(src[i - 1] ?? "")) break;
      const end = findClose(src, i + delim.length + 1, delim);
      if (end < 0) break;
      if (delim[0] === "_" && WORD.test(src[end + delim.length] ?? "")) break;
      flush();
      const inner: Fmt = { ...fmt };
      inner[key] = true;
      out.push(...parseInline(src.slice(i + delim.length, end), inner));
      i = end + delim.length;
      emphasis = true;
      break;
    }
    if (emphasis) continue;
    buf += c;
    i++;
  }
  flush();
  return out;
}

// ---------- 块 ----------

type Block =
  | { t: "heading"; level: number; text: string }
  | { t: "para"; text: string }
  | { t: "quote"; text: string }
  | { t: "code"; lines: string[] }
  | { t: "item"; ordered: boolean; start: number; level: number; text: string }
  | { t: "table"; rows: string[][]; align: Array<"left" | "center" | "right" | ""> }
  | { t: "hr" }
  | { t: "pagebreak" }
  | { t: "image"; src: string; alt: string };

const splitRow = (line: string): string[] => {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") (cur += "|"), i++;
    else if (s[i] === "|") cells.push(cur.trim()), (cur = "");
    else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
};
const SEP_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const LIST_RE = /^(\s*)([-*+]|(\d{1,9})[.)])\s+(.*)$/;
const indentOf = (s: string) => s.replace(/\t/g, "    ").length;

export function parseBlocks(md: string): Block[] {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const endPara = () => {
    if (para.length) out.push({ t: "para", text: para.join("\n") });
    para = [];
  };
  // 列表缩进栈：每层的缩进宽度
  let listIndents: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      endPara();
      listIndents = [];
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) code.push(lines[i]);
      out.push({ t: "code", lines: code });
      continue;
    }
    if (!line.trim()) {
      endPara();
      // 列表里的空行不结束列表（下一行若还是列表项就接着）
      if (!LIST_RE.test(lines[i + 1] ?? "")) listIndents = [];
      continue;
    }
    if (/^\s*(<!--\s*page\s*-?break\s*-->|\\pagebreak|\\newpage)\s*$/i.test(line)) {
      endPara();
      out.push({ t: "pagebreak" });
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      endPara();
      listIndents = [];
      out.push({ t: "heading", level: h[1].length, text: h[2] });
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line) && !para.length) {
      listIndents = [];
      out.push({ t: "hr" });
      continue;
    }
    if (line.includes("|") && SEP_ROW.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-")) {
      endPara();
      listIndents = [];
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : /^:-+/.test(c) ? "left" : "") as "left" | "center" | "right" | "");
      const rows = [head];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(splitRow(lines[i]));
      i--;
      out.push({ t: "table", rows, align });
      continue;
    }
    const q = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (q) {
      endPara();
      listIndents = [];
      const text = [q[1]];
      while (i + 1 < lines.length && /^\s{0,3}>/.test(lines[i + 1])) text.push(lines[++i].replace(/^\s{0,3}>\s?/, ""));
      for (const p of text.join("\n").split(/\n\s*\n/)) if (p.trim()) out.push({ t: "quote", text: p.trim() });
      continue;
    }
    const li = LIST_RE.exec(line);
    if (li) {
      endPara();
      const ind = indentOf(li[1]);
      while (listIndents.length && ind < listIndents.at(-1)!) listIndents.pop();
      if (!listIndents.length || ind > listIndents.at(-1)! + 1) listIndents.push(ind);
      const level = Math.min(8, listIndents.length - 1);
      const text = [li[4]];
      // 续行：缩进的、不是新列表项的
      while (i + 1 < lines.length && lines[i + 1].trim() && !LIST_RE.test(lines[i + 1]) && indentOf(/^\s*/.exec(lines[i + 1])![0]) > ind && !/^\s*(`{3,}|~{3,})/.test(lines[i + 1])) text.push(lines[++i].trim());
      out.push({ t: "item", ordered: !!li[3], start: li[3] ? Number(li[3]) : 1, level, text: text.join("\n") });
      continue;
    }
    const img = /^\s*!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)\s*$/.exec(line);
    if (img && !para.length) {
      listIndents = [];
      out.push({ t: "image", alt: img[1], src: img[2] });
      continue;
    }
    listIndents = [];
    para.push(line.replace(/^\s+/, ""));
  }
  endPara();
  return out;
}

/** Markdown 里引用的图片路径（调用方先按权限读好，交给 buildDocx） */
export function imageRefs(md: string): string[] {
  const out = new Set<string>();
  for (const m of String(md).matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.add(m[1]);
  return [...out];
}

// ---------- 写 XML ----------

function scriptOf(md: string): { font: string; lang: string } {
  if (/[぀-ヿ]/.test(md)) return { font: "Yu Gothic", lang: "ja-JP" };
  if (/[가-힣]/.test(md)) return { font: "Malgun Gothic", lang: "ko-KR" };
  return { font: "Microsoft YaHei", lang: "zh-CN" };
}

function stylesXml(font: string, lang: string): string {
  const heading = (n: number, size: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${n <= 2 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:color w:val="${n <= 2 ? "1F3864" : "262626"}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`;
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`;
  return (
    `${XML_HEAD}<w:styles xmlns:w="${W}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="${font}" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="${lang}" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>` +
    `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="10"/><w:qFormat/><w:pPr><w:spacing w:after="240"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>` +
    heading(1, 36) + heading(2, 30) + heading(3, 26) + heading(4, 24) + heading(5, 22) + heading(6, 22) +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:ind w:left="360" w:right="360"/></w:pPr><w:rPr><w:color w:val="595959"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>` +
    `<w:style w:type="character" w:customStyle="1" w:styleId="CodeChar"><w:name w:val="Inline Code"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:color w:val="C7254E"/><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>${border("top")}${border("left")}${border("bottom")}${border("right")}${border("insideH")}${border("insideV")}</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `</w:styles>`
  );
}

const BULLETS = ["•", "◦", "▪"];
const ORDER_FMT = ["decimal", "lowerLetter", "lowerRoman"];

function numberingXml(ordered: Array<{ id: number; level: number; start: number }>): string {
  const lvls = (bullet: boolean) =>
    Array.from({ length: 9 }, (_, l) => {
      const fmt = bullet ? "bullet" : ORDER_FMT[l % 3];
      const text = bullet ? BULLETS[l % 3] : `%${l + 1}.`;
      return `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${420 * (l + 1)}" w:hanging="420"/></w:pPr></w:lvl>`;
    }).join("");
  return (
    `${XML_HEAD}<w:numbering xmlns:w="${W}">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls(true)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls(false)}</w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>` +
    ordered.map((o) => `<w:num w:numId="${o.id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${o.level}"><w:startOverride w:val="${o.start}"/></w:lvlOverride></w:num>`).join("") +
    `</w:numbering>`
  );
}

export interface BuiltDocx {
  data: Buffer;
  stats: { headings: number; paragraphs: number; tables: number; images: number; missingImages: string[] };
}

export function buildDocx(md: string, o: { title?: string; images?: Map<string, DocImage> } = {}): BuiltDocx {
  const blocks = parseBlocks(md);
  const rels: string[] = [];
  let relN = 3; // rId1 styles、rId2 numbering、rId3 settings
  const linkIds = new Map<string, string>();
  const media: Array<{ name: string; data: Buffer }> = [];
  const mediaIds = new Map<string, { rid: string; img: DocImage }>();
  const missing: string[] = [];
  let docPr = 0;
  const stats = { headings: 0, paragraphs: 0, tables: 0, images: 0, missingImages: missing };

  const linkRel = (url: string): string | undefined => {
    const u = url.trim();
    if (!/^(https?:\/\/|mailto:)/i.test(u)) return undefined;
    let id = linkIds.get(u);
    if (!id) {
      id = `rId${++relN}`;
      linkIds.set(u, id);
      rels.push(`<Relationship Id="${id}" Type="${R}/hyperlink" Target="${xmlEscape(u)}" TargetMode="External"/>`);
    }
    return id;
  };

  const drawing = (src: string, alt: string): string => {
    const img = o.images?.get(src);
    if (!img) {
      missing.push(src);
      return `<w:r><w:t xml:space="preserve">${xmlEscape(`[${alt || "image"}: ${src}]`)}</w:t></w:r>`;
    }
    let m = mediaIds.get(src);
    if (!m) {
      const rid = `rId${++relN}`;
      const name = `image${media.length + 1}.${img.format === "jpeg" ? "jpeg" : img.format}`;
      media.push({ name, data: img.data });
      rels.push(`<Relationship Id="${rid}" Type="${R}/image" Target="media/${name}"/>`);
      mediaIds.set(src, (m = { rid, img }));
    }
    stats.images++;
    let cx = m.img.width * EMU_PER_PX;
    let cy = m.img.height * EMU_PER_PX;
    if (cx > MAX_IMAGE_EMU) (cy = Math.round((cy * MAX_IMAGE_EMU) / cx)), (cx = MAX_IMAGE_EMU);
    const id = ++docPr;
    const label = xmlEscape(alt);
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="Picture ${id}" descr="${label}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${A}" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}" descr="${label}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${m.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };

  const runsXml = (text: string, base: Fmt = {}): string =>
    parseInline(text, base)
      .map((r) => {
        if (r.image) return drawing(r.image.src, r.image.alt);
        const props =
          (r.code ? `<w:rStyle w:val="CodeChar"/>` : r.link ? `<w:rStyle w:val="Hyperlink"/>` : "") +
          (r.b ? "<w:b/><w:bCs/>" : "") +
          (r.i ? "<w:i/><w:iCs/>" : "") +
          (r.s ? "<w:strike/>" : "");
        const rpr = props ? `<w:rPr>${props}</w:rPr>` : "";
        const body = r.br ? "<w:br/>" : String(r.text ?? "").split("\t").map((part) => `<w:t xml:space="preserve">${xmlEscape(part)}</w:t>`).join("<w:tab/>");
        const run = `<w:r>${rpr}${body}</w:r>`;
        const rid = r.link ? linkRel(r.link) : undefined;
        return rid ? `<w:hyperlink r:id="${rid}" w:history="1">${run}</w:hyperlink>` : run;
      })
      .join("");

  const p = (inner: string, ppr = "") => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${inner}</w:p>`;

  // 有序列表：每个列表（每一层的一段连续编号）一个 numId，从它写的那个数起
  const ordered: Array<{ id: number; level: number; start: number }> = [];
  let nextNum = 2;
  let current: Array<number | undefined> = [];

  const body: string[] = [];
  let prevItem = false;
  for (const b of blocks) {
    if (b.t !== "item") {
      current = [];
      prevItem = false;
    }
    switch (b.t) {
      case "heading":
        stats.headings++;
        body.push(p(runsXml(b.text), `<w:pStyle w:val="Heading${b.level}"/>`));
        break;
      case "para":
        stats.paragraphs++;
        body.push(p(runsXml(b.text)));
        break;
      case "quote":
        stats.paragraphs++;
        body.push(p(runsXml(b.text), `<w:pStyle w:val="Quote"/>`));
        break;
      case "code":
        for (const [k, line] of (b.lines.length ? b.lines : [""]).entries()) {
          const spacing = k === b.lines.length - 1 ? `<w:spacing w:after="120"/>` : "";
          body.push(p(line ? `<w:r><w:t xml:space="preserve">${xmlEscape(line.replace(/\t/g, "    "))}</w:t></w:r>` : "", `<w:pStyle w:val="CodeBlock"/>${spacing}`));
        }
        break;
      case "item": {
        if (!prevItem) current = [];
        prevItem = true;
        // 更深的层次结束了：下次再出现时重新编号
        current.length = Math.min(current.length, b.level + 1);
        let numId = 1;
        if (b.ordered) {
          let id = current[b.level];
          if (id === undefined) {
            id = nextNum++;
            ordered.push({ id, level: b.level, start: b.start });
            current[b.level] = id;
          }
          numId = id;
        } else current[b.level] = undefined;
        stats.paragraphs++;
        body.push(p(runsXml(b.text), `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${b.level}"/><w:numId w:val="${numId}"/></w:numPr><w:ind w:left="${420 * (b.level + 1)}" w:hanging="420"/>`));
        break;
      }
      case "table": {
        stats.tables++;
        const cols = Math.max(...b.rows.map((r) => r.length));
        const weight = Array.from({ length: cols }, (_, c) => Math.min(40, Math.max(4, ...b.rows.map((r) => displayWidth((r[c] ?? "").replace(/<br\s*\/?>/gi, "\n").split("\n").reduce((a, s) => (s.length > a.length ? s : a), ""))))));
        const sum = weight.reduce((a, x) => a + x, 0);
        const widths = weight.map((x) => Math.max(400, Math.floor((CONTENT_TWIPS * x) / sum)));
        const rows = b.rows.map((r, ri) => {
          const cells = Array.from({ length: cols }, (_, c) => {
            const jc = b.align[c] ? `<w:jc w:val="${b.align[c] === "left" ? "left" : b.align[c]}"/>` : "";
            const shade = ri === 0 ? `<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>` : "";
            const text = r[c] ?? "";
            return `<w:tc><w:tcPr><w:tcW w:w="${widths[c]}" w:type="dxa"/>${shade}</w:tcPr>${p(runsXml(text, ri === 0 ? { b: true } : {}), `<w:spacing w:after="0"/>${jc}`)}</w:tc>`;
          }).join("");
          return `<w:tr>${ri === 0 ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells}</w:tr>`;
        });
        body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${rows.join("")}</w:tbl>`);
        // 表格后面紧跟表格或文末时 Word 会把它们粘在一起：隔一个空段
        body.push(p("", `<w:spacing w:after="0"/>`));
        break;
      }
      case "hr":
        body.push(p("", `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>`));
        break;
      case "pagebreak":
        body.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`);
        break;
      case "image":
        body.push(p(drawing(b.src, b.alt), `<w:jc w:val="center"/>`));
        break;
    }
  }
  if (!body.length) body.push(p(""));

  const { font, lang } = scriptOf(md);
  const document =
    `${XML_HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${body.join("")}` +
    `<w:sectPr><w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.top}" w:right="${PAGE.right}" w:bottom="${PAGE.bottom}" w:left="${PAGE.left}" w:header="851" w:footer="992" w:gutter="0"/><w:cols w:space="425"/><w:docGrid w:linePitch="312"/></w:sectPr></w:body></w:document>`;
  const docRels = `${XML_HEAD}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${R}/settings" Target="settings.xml"/>${rels.join("")}</Relationships>`;
  const settings = `${XML_HEAD}<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
  const title = o.title?.trim();
  const core = `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${title ? `<dc:title>${xmlEscape(title)}</dc:title>` : ""}</cp:coreProperties>`;
  const imageTypes = [...new Set(media.map((m) => m.name.split(".").pop()!))]
    .map((ext) => `<Default Extension="${ext}" ContentType="image/${ext === "jpeg" ? "jpeg" : ext}"/>`)
    .join("");
  const types = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${imageTypes}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const data = zipFiles([
    { name: "[Content_Types].xml", data: types },
    { name: "_rels/.rels", data: `${XML_HEAD}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: "word/document.xml", data: document },
    { name: "word/_rels/document.xml.rels", data: docRels },
    { name: "word/styles.xml", data: stylesXml(font, lang) },
    { name: "word/numbering.xml", data: numberingXml(ordered) },
    { name: "word/settings.xml", data: settings },
    { name: "docProps/core.xml", data: core },
    ...media.map((m) => ({ name: `word/media/${m.name}`, data: m.data })),
  ]);
  return { data, stats };
}
