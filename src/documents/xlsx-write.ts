/**
 * 生成 Excel（.xlsx）：代理把表格数据交来（或给一个 CSV / JSON 文件），这里写成标准的 Office Open XML，
 * Excel、WPS、Numbers、LibreOffice、Google 表格都能打开。纯 JS，不需要本机装 Office 或 Python。
 *
 * - 文字一律按文字存（以 = 开头的也不当公式，抓来的评论里常有这种文字）；公式要明确写成 { formula: "SUM(B2:B9)" }，
 *   打开时由 Excel 计算。日期写成 { date: "2026-12-01" } 或 { date: "2026-12-01 09:30" } 是真正的日期，能排序、筛选。
 *   链接写成 { link: "https://…", text: "原帖" }，点了能打开。
 * - 第一行默认是表头：加粗、冻结、带筛选按钮；列宽按内容估算，很长的文字自动换行。
 * - XML 不允许的控制字符去掉；单元格最多 32,767 个字（Excel 的上限），超出的截断并在结果里说明。
 */
import { xmlEscape } from "./xml.js";
import { zipFiles } from "./zip-write.js";
import { colName } from "./xlsx.js";

export type CellInput = string | number | boolean | null | undefined | { formula?: string; f?: string; date?: string; link?: string; text?: string };

export interface SheetInput {
  name?: string;
  rows: CellInput[][];
  /** 第一行是表头（默认是） */
  header?: boolean;
}

export const XLSX_LIMITS = { maxRows: 1_048_576, maxCols: 16_384, maxCellChars: 32_767, maxSheets: 255 };

export class SheetInputError extends Error {}

const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PR = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** 显示宽度：中日韩、全角字符算两个 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)) ? 2 : 1;
  }
  return w;
}

/** 表名：Excel 不许 []:*?/\、最长 31 个字、不能空、不能以 ' 开头结尾，不分大小写不能重名 */
export function sheetName(raw: string | undefined, i: number, taken: Set<string>): string {
  let s = String(raw ?? "").replace(/[[\]:*?/\\]/g, "_").replace(/^'+|'+$/g, "").trim();
  s = [...s].slice(0, 31).join("") || `Sheet${i + 1}`;
  let name = s;
  for (let k = 2; taken.has(name.toLowerCase()); k++) {
    const tail = ` (${k})`;
    name = [...s].slice(0, 31 - tail.length).join("") + tail;
  }
  taken.add(name.toLowerCase());
  return name;
}

/** "2026-12-01"、"2026-12-01 09:30"、"2026-12-01T09:30:15" → Excel 的日期序号；认不出返回 undefined */
export function dateSerial(s: string): { serial: number; time: boolean } | undefined {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(s).trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"].map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi, se);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) return undefined;
  return { serial: (t - Date.UTC(1899, 11, 30)) / 86_400_000, time: m[4] !== undefined };
}

const safeLink = (u: string) => /^(https?:\/\/|mailto:)[^\s]+$/i.test(u.trim());

/** 单元格样式（styles.xml 里 cellXfs 的顺序） */
const XF = { normal: 0, header: 1, date: 2, datetime: 3, link: 4, wrap: 5 } as const;
const MAX_WIDTH = 60;

function stylesXml(): string {
  return `${XML_HEAD}<styleSheet xmlns="${S}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

export interface BuiltXlsx {
  data: Buffer;
  sheets: Array<{ name: string; rows: number; cols: number }>;
  /** 超过 32,767 字被截断的格子数 */
  truncated: number;
}

export function buildXlsx(input: SheetInput[]): BuiltXlsx {
  if (!input.length) throw new SheetInputError("No sheets to write.");
  if (input.length > XLSX_LIMITS.maxSheets) throw new SheetInputError(`At most ${XLSX_LIMITS.maxSheets} sheets.`);
  const strings: string[] = [];
  const index = new Map<string, number>();
  let refs = 0;
  const sst = (s: string) => {
    refs++;
    let i = index.get(s);
    if (i === undefined) index.set(s, (i = strings.length)), strings.push(s);
    return i;
  };
  const taken = new Set<string>();
  const files: Array<{ name: string; data: string | Buffer }> = [];
  const meta: BuiltXlsx["sheets"] = [];
  let truncated = 0;
  const sheetEntries: string[] = [];
  const wbRels: string[] = [];
  const defined: string[] = [];
  const overrides: string[] = [];

  input.forEach((sheet, si) => {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    if (rows.length > XLSX_LIMITS.maxRows) throw new SheetInputError(`Sheet ${si + 1} has ${rows.length} rows; Excel allows at most ${XLSX_LIMITS.maxRows}.`);
    const name = sheetName(sheet.name, si, taken);
    const header = sheet.header !== false && rows.length > 0;
    const cols = Math.max(0, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)));
    if (cols > XLSX_LIMITS.maxCols) throw new SheetInputError(`Sheet ${si + 1} has ${cols} columns; Excel allows at most ${XLSX_LIMITS.maxCols}.`);
    const widths = new Array<number>(cols).fill(0);
    const links: Array<{ ref: string; url: string }> = [];
    const body: string[] = [];
    rows.forEach((row, ri) => {
      if (!Array.isArray(row)) row = [row as CellInput];
      const r = ri + 1;
      const cells: string[] = [];
      row.forEach((v, ci) => {
        const ref = `${colName(ci)}${r}`;
        const isHead = header && ri === 0;
        const text = (s: string, style: number) => {
          let t = s;
          if (t.length > XLSX_LIMITS.maxCellChars) (t = t.slice(0, XLSX_LIMITS.maxCellChars)), truncated++;
          const w = Math.max(...t.split("\n").map(displayWidth));
          if (ri < 2000) widths[ci] = Math.max(widths[ci], Math.min(w, MAX_WIDTH + 1));
          const st = isHead ? XF.header : style === XF.normal && w > MAX_WIDTH ? XF.wrap : style;
          cells.push(`<c r="${ref}" t="s"${st ? ` s="${st}"` : ""}><v>${sst(t)}</v></c>`);
        };
        if (v === null || v === undefined || v === "") return;
        if (typeof v === "string") return text(v, XF.normal);
        if (typeof v === "number") {
          if (!Number.isFinite(v)) return text(String(v), XF.normal);
          if (ri < 2000) widths[ci] = Math.max(widths[ci], String(v).length);
          return void cells.push(`<c r="${ref}"${isHead ? ` s="${XF.header}"` : ""}><v>${v}</v></c>`);
        }
        if (typeof v === "boolean") return void cells.push(`<c r="${ref}" t="b"${isHead ? ` s="${XF.header}"` : ""}><v>${v ? 1 : 0}</v></c>`);
        if (typeof v === "object") {
          const f = typeof v.formula === "string" ? v.formula : typeof v.f === "string" ? v.f : undefined;
          if (f !== undefined) {
            if (ri < 2000) widths[ci] = Math.max(widths[ci], 10);
            return void cells.push(`<c r="${ref}"${isHead ? ` s="${XF.header}"` : ""}><f>${xmlEscape(f.replace(/^=/, ""))}</f></c>`);
          }
          if (typeof v.date === "string") {
            const d = dateSerial(v.date);
            if (!d) return text(v.date, XF.normal);
            if (ri < 2000) widths[ci] = Math.max(widths[ci], d.time ? 16 : 10);
            return void cells.push(`<c r="${ref}" s="${isHead ? XF.header : d.time ? XF.datetime : XF.date}"><v>${Number(d.serial.toFixed(10))}</v></c>`);
          }
          if (typeof v.link === "string") {
            const label = typeof v.text === "string" && v.text ? v.text : v.link;
            if (!safeLink(v.link)) return text(label === v.link ? v.link : `${label} (${v.link})`, XF.normal);
            links.push({ ref, url: v.link.trim() });
            return text(label, XF.link);
          }
          if (typeof v.text === "string") return text(v.text, XF.normal);
        }
        return text(JSON.stringify(v), XF.normal);
      });
      if (cells.length) body.push(`<row r="${r}">${cells.join("")}</row>`);
    });
    const last = `${colName(Math.max(0, cols - 1))}${Math.max(1, rows.length)}`;
    const views = header && rows.length > 1 ? `<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ""}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` : `<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ""}/></sheetViews>`;
    const colsXml = cols ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(MAX_WIDTH, Math.max(8, w + 2))}" customWidth="1"/>`).join("")}</cols>` : "";
    const filter = header && rows.length > 1 && cols ? `<autoFilter ref="A1:${last}"/>` : "";
    const hyper = links.length ? `<hyperlinks>${links.map((l, i) => `<hyperlink ref="${l.ref}" r:id="rId${i + 1}"/>`).join("")}</hyperlinks>` : "";
    const sheetXml = `${XML_HEAD}<worksheet xmlns="${S}" xmlns:r="${R}"><dimension ref="A1:${last}"/>${views}<sheetFormatPr defaultRowHeight="15"/>${colsXml}<sheetData>${body.join("")}</sheetData>${filter}${hyper}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
    files.push({ name: `xl/worksheets/sheet${si + 1}.xml`, data: sheetXml });
    if (links.length) {
      files.push({
        name: `xl/worksheets/_rels/sheet${si + 1}.xml.rels`,
        data: `${XML_HEAD}<Relationships xmlns="${PR}">${links.map((l, i) => `<Relationship Id="rId${i + 1}" Type="${R}/hyperlink" Target="${xmlEscape(l.url)}" TargetMode="External"/>`).join("")}</Relationships>`,
      });
    }
    overrides.push(`<Override PartName="/xl/worksheets/sheet${si + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    sheetEntries.push(`<sheet name="${xmlEscape(name)}" sheetId="${si + 1}" r:id="rId${si + 1}"/>`);
    wbRels.push(`<Relationship Id="rId${si + 1}" Type="${R}/worksheet" Target="worksheets/sheet${si + 1}.xml"/>`);
    if (filter) defined.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${si}" hidden="1">'${xmlEscape(name.replace(/'/g, "''"))}'!$A$1:$${colName(Math.max(0, cols - 1))}$${rows.length}</definedName>`);
    meta.push({ name, rows: rows.length, cols });
  });

  const n = input.length;
  wbRels.push(`<Relationship Id="rId${n + 1}" Type="${R}/styles" Target="styles.xml"/>`, `<Relationship Id="rId${n + 2}" Type="${R}/sharedStrings" Target="sharedStrings.xml"/>`);
  const workbook = `${XML_HEAD}<workbook xmlns="${S}" xmlns:r="${R}"><workbookPr/><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheetEntries.join("")}</sheets>${defined.length ? `<definedNames>${defined.join("")}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  const shared = `${XML_HEAD}<sst xmlns="${S}" count="${refs}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`).join("")}</sst>`;
  const types = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides.join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`;
  const data = zipFiles([
    { name: "[Content_Types].xml", data: types },
    { name: "_rels/.rels", data: `${XML_HEAD}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: workbook },
    { name: "xl/_rels/workbook.xml.rels", data: `${XML_HEAD}<Relationships xmlns="${PR}">${wbRels.join("")}</Relationships>` },
    { name: "xl/styles.xml", data: stylesXml() },
    { name: "xl/sharedStrings.xml", data: shared },
    ...files,
  ]);
  return { data, sheets: meta, truncated };
}

/** CSV / TSV 文本 → 行（RFC 4180：引号里的逗号、换行、两个引号）；数字样子的照原样当文字（不丢前导 0、长编号） */
export function parseDelimited(text: string, sep: "," | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') (cell += '"'), i++;
        else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) row.push(cell), rows.push(row);
  return rows;
}

/**
 * 文字形式的数字转成数字（CSV 里的「123」「-4.5」能求和、排序），但前导 0、超过 15 位的编号（手机号、订单号、身份证号）
 * 和带千分位、百分号的保持文字，不让 Excel 改掉它们
 */
export function numberLike(s: string): CellInput {
  const t = s.trim();
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(t) && t.replace(/[-.]/g, "").length <= 15) return Number(t);
  return s;
}
