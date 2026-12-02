/**
 * Excel（.xlsx / .xlsm）→ 给模型读的文字：每个工作表一段，先写表名、范围和行数，再逐行写成制表符分隔的表格，
 * 第一列是 Excel 里的行号、表头是列字母（方便说「第 37 行 C 列」）。公式给计算好的值，后面附上公式本身；
 * 日期按单元格格式写成 2026-12-01；百分比写成 12.5%。图表、图片、批注、条件格式不读。
 */
import { OfficePackage, mainPart } from "./package.js";
import { scanXml } from "./xml.js";

export interface XlsxOptions {
  /** 只读这个表（名字，或从 1 开始的序号） */
  sheet?: string;
  /** 每个表最多读多少个非空格子（之后的不读，标明截断） */
  maxCells?: number;
}

export const colName = (i: number): string => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const colIndex = (letters: string): number => {
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
};

/** 内置的日期 / 时间格式编号 */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const PERCENT_IDS = new Set([9, 10]);

function isDateFormat(code: string): boolean {
  const s = code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[(?!h\]|m\]|s\])[^\]]*\]/gi, "")
    .toLowerCase();
  if (/general/.test(s)) return false;
  return /[ymdhs]/.test(s) && !/[0#?]/.test(s.replace(/\[[hms]\]/g, "").replace(/(ss|s)\.0+/g, ""));
}

/** Excel 的日期序号 → 2026-12-01（有时间就带上） */
export function serialToDate(v: number, date1904: boolean, withTime: boolean): string {
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Math.round(v * 86400) * 1000;
  const d = new Date(base + ms);
  if (Number.isNaN(d.getTime())) return String(v);
  const iso = d.toISOString();
  const day = iso.slice(0, 10);
  const time = iso.slice(11, 19);
  if (v < 1 && v >= 0 && withTime) return time;
  return withTime && time !== "00:00:00" ? `${day} ${time.endsWith(":00") ? time.slice(0, 5) : time}` : day;
}

const num = (s: string) => {
  const n = Number(s);
  return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : s;
};

function sharedStrings(xml: string | undefined): string[] {
  const out: string[] = [];
  if (!xml) return out;
  let cur: string | undefined;
  let inT = false;
  let phonetic = 0;
  for (const t of scanXml(xml)) {
    if (t.type === "open") {
      if (t.name === "x:si") cur = "";
      else if (t.name === "x:rPh") phonetic++;
      else if (t.name === "x:t" && !t.self) inT = true;
    } else if (t.type === "close") {
      if (t.name === "x:si") out.push(cur ?? ""), (cur = undefined);
      else if (t.name === "x:rPh") phonetic--;
      else if (t.name === "x:t") inT = false;
    } else if (inT && !phonetic && cur !== undefined) cur += t.text;
  }
  return out;
}

/** 单元格样式序号 → date / datetime / time / percent / "" */
function styleKinds(xml: string | undefined): string[] {
  if (!xml) return [];
  const custom = new Map<number, string>();
  const kinds: string[] = [];
  let inXfs = false;
  for (const t of scanXml(xml)) {
    if (t.type === "open") {
      if (t.name === "x:numFmt") custom.set(Number(t.attrs.numFmtId), t.attrs.formatCode ?? "");
      else if (t.name === "x:cellXfs") inXfs = true;
      else if (inXfs && t.name === "x:xf") {
        const id = Number(t.attrs.numFmtId ?? 0);
        const code = custom.get(id);
        let kind = "";
        if (code !== undefined ? isDateFormat(code) : DATE_IDS.has(id)) {
          const c = (code ?? "").toLowerCase();
          const hasTime = code !== undefined ? /h|s|am\/pm/.test(c.replace(/"[^"]*"/g, "")) : [18, 19, 20, 21, 22, 45, 46, 47].includes(id);
          const hasDate = code !== undefined ? /[yd]/.test(c.replace(/"[^"]*"/g, "")) || /m{3,}/.test(c) : ![18, 19, 20, 21, 45, 46, 47].includes(id);
          kind = hasTime && hasDate ? "datetime" : hasTime ? "time" : "date";
        } else if (code !== undefined ? /%/.test(code.replace(/"[^"]*"/g, "")) : PERCENT_IDS.has(id)) kind = "percent";
        kinds.push(kind);
      }
    } else if (t.type === "close" && t.name === "x:cellXfs") inXfs = false;
  }
  return kinds;
}

const tsv = (s: string) => s.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r?\n/g, "\\n");

export async function readXlsx(pkg: OfficePackage, o: XlsxOptions = {}): Promise<{ text: string; units: number; partial: boolean; sheets: string[] }> {
  const main = await mainPart(pkg, "xl/workbook.xml");
  const wb = await pkg.text(main);
  if (wb === undefined) throw new Error("no workbook part");
  const rels = await pkg.rels(main);
  const sheets: Array<{ name: string; target: string; hidden: boolean }> = [];
  let date1904 = false;
  for (const t of scanXml(wb)) {
    if (t.type !== "open") continue;
    if (t.name === "x:workbookPr") date1904 = /^(1|true)$/i.test(t.attrs.date1904 ?? "");
    if (t.name === "x:sheet") {
      const r = rels.get(t.attrs["r:id"] ?? "");
      if (r && !r.external) sheets.push({ name: t.attrs.name ?? "", target: r.target, hidden: !!t.attrs.state && t.attrs.state !== "visible" });
    }
  }
  const byType = (suffix: string) => [...rels.values()].find((r) => r.type.endsWith(suffix) && !r.external)?.target;
  const strings = sharedStrings(await pkg.text(byType("/sharedStrings") ?? "xl/sharedStrings.xml"));
  const kinds = styleKinds(await pkg.text(byType("/styles") ?? "xl/styles.xml"));
  const maxCells = o.maxCells ?? 200_000;

  let chosen = sheets.map((s, i) => ({ ...s, index: i + 1 }));
  if (o.sheet) {
    const want = o.sheet.trim();
    const byName = chosen.filter((s) => s.name === want || s.name.toLowerCase() === want.toLowerCase());
    const byIndex = /^\d+$/.test(want) ? chosen.filter((s) => s.index === Number(want)) : [];
    chosen = byName.length ? byName : byIndex;
    if (!chosen.length) return { text: `No sheet named ${JSON.stringify(want)}. Sheets: ${sheets.map((s, i) => `${i + 1}. ${s.name}`).join(", ")}`, units: sheets.length, partial: false, sheets: sheets.map((s) => s.name) };
  }

  let partial = false;
  const parts: string[] = [];
  for (const s of chosen) {
    const xml = await pkg.text(s.target);
    if (xml === undefined) continue;
    const rows = new Map<number, Map<number, string>>();
    let maxCol = -1;
    let cells = 0;
    let cut = false;
    let rowNo = 0;
    let cell: { col: number; type: string; style: number; v: string; f: string; inline: string } | undefined;
    let field = "";
    let lastCol = -1;
    for (const t of scanXml(xml)) {
      if (t.type === "open") {
        if (t.name === "x:row") (rowNo = Number(t.attrs.r ?? rowNo + 1) || rowNo + 1), (lastCol = -1);
        else if (t.name === "x:c") {
          const ref = t.attrs.r ?? "";
          const m = /^([A-Z]+)(\d+)$/.exec(ref);
          const col = m ? colIndex(m[1]) : lastCol + 1;
          if (m) rowNo = Number(m[2]);
          lastCol = col;
          cell = { col, type: t.attrs.t ?? "n", style: Number(t.attrs.s ?? 0), v: "", f: "", inline: "" };
          if (t.self) cell = undefined;
        } else if (cell && (t.name === "x:v" || t.name === "x:f" || t.name === "x:t") && !t.self) field = t.name;
      } else if (t.type === "text") {
        if (!cell || !field) continue;
        if (field === "x:v") cell.v += t.text;
        else if (field === "x:f") cell.f += t.text;
        else cell.inline += t.text;
      } else if (t.name === "x:v" || t.name === "x:f" || t.name === "x:t") field = "";
      else if (t.name === "x:c" && cell) {
        const c = cell;
        cell = undefined;
        let value: string;
        switch (c.type) {
          case "s":
            value = strings[Number(c.v)] ?? "";
            break;
          case "inlineStr":
            value = c.inline;
            break;
          case "str":
          case "e":
            value = c.v;
            break;
          case "b":
            value = c.v === "1" ? "TRUE" : c.v === "0" ? "FALSE" : c.v;
            break;
          case "d":
            value = c.v.replace("T", " ").replace(/(:\d\d)\.\d+Z?$|Z$/, "$1");
            break;
          default: {
            if (c.v === "") value = "";
            else {
              const kind = kinds[c.style] ?? "";
              const n = Number(c.v);
              if (kind && Number.isFinite(n)) value = kind === "percent" ? `${Number((n * 100).toPrecision(12))}%` : serialToDate(n, date1904, kind !== "date");
              else value = num(c.v);
            }
          }
        }
        if (c.f.trim()) value = value ? `${value} [=${c.f.trim()}]` : `[=${c.f.trim()}]`;
        if (value === "") continue;
        if (cells >= maxCells) {
          cut = true;
          continue;
        }
        cells++;
        let r = rows.get(rowNo);
        if (!r) rows.set(rowNo, (r = new Map()));
        r.set(c.col, value);
        if (c.col > maxCol) maxCol = c.col;
      }
    }
    const nums = [...rows.keys()].sort((a, b) => a - b);
    const head = `## Sheet ${s.index}: ${JSON.stringify(s.name)}${s.hidden ? " (hidden)" : ""}`;
    if (!nums.length) {
      parts.push(`${head} — empty`);
      continue;
    }
    if (cut) partial = true;
    const lines = [
      `${head} — ${nums.length} non-empty rows, A${nums[0]}:${colName(maxCol)}${nums.at(-1)}${cut ? ` (only the first ${maxCells} cells were read)` : ""}`,
      ["row", ...Array.from({ length: maxCol + 1 }, (_, i) => colName(i))].join("\t"),
    ];
    for (const n of nums) {
      const r = rows.get(n)!;
      const vals = Array.from({ length: maxCol + 1 }, (_, i) => tsv(r.get(i) ?? ""));
      while (vals.length && vals.at(-1) === "") vals.pop();
      lines.push([String(n), ...vals].join("\t"));
    }
    parts.push(lines.join("\n"));
  }
  return { text: parts.join("\n\n"), units: sheets.length, partial, sheets: sheets.map((s) => s.name) };
}
