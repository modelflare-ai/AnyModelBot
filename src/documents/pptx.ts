/**
 * PowerPoint（.pptx）→ 给模型读的文字：按放映顺序每页一段（--- Slide N ---），标题占位符写成 #，表格逐行写，
 * 演讲者备注跟在那一页后面（Notes:）。隐藏的页标明 hidden。图片、图表、动画不读。
 */
import { OfficePackage, mainPart } from "./package.js";
import { scanXml } from "./xml.js";

/** 一页（或备注页）里的文字：每个 a:p 一行，标题占位符前面加 #，表格每行用 | 连起来 */
function slideText(xml: string, skipPlaceholders: string[] = []): string[] {
  const lines: string[] = [];
  let para: string | undefined;
  let inT = false;
  let title = false;
  let skipShape = false;
  let shapeDepth = 0;
  let row: string[] | undefined;
  let cell: string[] | undefined;
  for (const t of scanXml(xml)) {
    if (t.type === "open") {
      switch (t.name) {
        case "p:sp":
          if (!t.self) shapeDepth++, (title = false), (skipShape = false);
          break;
        case "p:ph": {
          const type = t.attrs.type ?? "";
          if (type === "title" || type === "ctrTitle") title = true;
          if (skipPlaceholders.includes(type)) skipShape = true;
          break;
        }
        case "a:tr":
          row = [];
          break;
        case "a:tc":
          cell = [];
          break;
        case "a:p":
          para = "";
          break;
        case "a:t":
          if (!t.self) inT = true;
          break;
        case "a:br":
          if (para !== undefined) para += "\n";
          break;
      }
    } else if (t.type === "text") {
      if (inT && para !== undefined) para += t.text;
    } else {
      switch (t.name) {
        case "a:t":
          inT = false;
          break;
        case "a:p": {
          const s = (para ?? "").trim();
          para = undefined;
          if (!s || skipShape) break;
          if (cell) cell.push(s);
          else lines.push(title ? `# ${s}` : s);
          break;
        }
        case "a:tc":
          if (row && cell) row.push(cell.join(" ").replace(/\|/g, "\\|"));
          cell = undefined;
          break;
        case "a:tr":
          if (row?.some((c) => c)) lines.push(`| ${row.join(" | ")} |`);
          row = undefined;
          break;
        case "p:sp":
          shapeDepth = Math.max(0, shapeDepth - 1);
          if (!shapeDepth) (title = false), (skipShape = false);
          break;
      }
    }
  }
  return lines;
}

/** 页码集合（"3"、"2-5"、"1,4-6"）；不合法的部分忽略。total 之外的不算 */
export function parseRanges(spec: string | undefined, total: number): number[] | undefined {
  if (!spec || !String(spec).trim()) return undefined;
  const out = new Set<number>();
  for (const part of String(spec).split(/[,，\s]+/)) {
    const m = /^(\d+)(?:\s*[-–~]\s*(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let i = Math.max(1, Math.min(a, b)); i <= Math.min(total, Math.max(a, b)); i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

export async function readPptx(pkg: OfficePackage, o: { slides?: string } = {}): Promise<{ text: string; units: number }> {
  const main = await mainPart(pkg, "ppt/presentation.xml");
  const xml = await pkg.text(main);
  if (xml === undefined) throw new Error("no presentation part");
  const rels = await pkg.rels(main);
  const order: string[] = [];
  for (const t of scanXml(xml)) {
    if (t.type === "open" && t.name === "p:sldId") {
      const r = rels.get(t.attrs["r:id"] ?? "");
      if (r && !r.external) order.push(r.target);
    }
  }
  const want = parseRanges(o.slides, order.length);
  const parts: string[] = [];
  for (let i = 0; i < order.length; i++) {
    if (want && !want.includes(i + 1)) continue;
    const sx = await pkg.text(order[i]);
    if (sx === undefined) continue;
    const hidden = /<[\w:]*sld\b[^>]*\bshow="(0|false)"/.test(sx.slice(0, 2000));
    const lines = slideText(sx);
    const srels = await pkg.rels(order[i]);
    const notesRel = [...srels.values()].find((r) => /\/notesSlide$/.test(r.type) && !r.external);
    const nx = notesRel ? await pkg.text(notesRel.target) : undefined;
    // 备注页上还有页面缩略图、页码、日期这些占位符：只要备注正文
    const notes = nx ? slideText(nx, ["sldImg", "sldNum", "dt", "ftr", "hdr"]) : [];
    parts.push([`--- Slide ${i + 1}${hidden ? " (hidden)" : ""} ---`, ...lines, ...(notes.length ? ["Notes:", ...notes] : [])].join("\n"));
  }
  return { text: parts.join("\n\n"), units: order.length };
}
