/**
 * 读文档（PDF、Word、Excel、PowerPoint）成给模型看的文字，全在本机、纯 JS：不需要 Office、WPS、LibreOffice 或 Python。
 * 按文件内容认格式（扩展名写错的照读）；旧的二进制格式（.doc / .xls / .ppt）和有密码的文件给明确的原因，不猜。
 */
import { DocError } from "./errors.js";
import { OfficePackage, decodeXml } from "./package.js";
import { readDocx } from "./docx.js";
import { readXlsx } from "./xlsx.js";
import { readPptx } from "./pptx.js";
import { readPdf } from "./pdf.js";
import { scanXml } from "./xml.js";

export type DocType = "pdf" | "docx" | "xlsx" | "pptx";

/** 认得的扩展名（带宏、模板的变体按同一种读） */
export const DOC_EXTS: Readonly<Record<string, DocType>> = {
  pdf: "pdf",
  docx: "docx", docm: "docx", dotx: "docx", dotm: "docx",
  xlsx: "xlsx", xlsm: "xlsx", xltx: "xlsx", xltm: "xlsx",
  pptx: "pptx", pptm: "pptx", potx: "pptx", ppsx: "pptx",
};
/** 读不了、要先另存的：Office 97–2003、WPS 自有格式、RTF、OpenDocument、苹果 iWork */
export const LEGACY_EXTS: readonly string[] = ["doc", "dot", "xls", "xlt", "ppt", "pot", "pps", "wps", "et", "dps", "rtf", "odt", "ods", "odp", "pages", "numbers", "key"];

/** 给人看的格式名 */
export const DOC_LABEL: Readonly<Record<DocType, string>> = { pdf: "PDF", docx: "Word", xlsx: "Excel", pptx: "PowerPoint" };

const CFB = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** 按内容认格式；认不出、旧格式、加密的抛 DocError */
export async function sniffDocument(buf: Buffer): Promise<DocType> {
  if (buf.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(CFB)) {
    // 加了密码的 .docx / .xlsx / .pptx 也是这种复合文件，里面是 EncryptedPackage
    throw new DocError(buf.includes(Buffer.from("EncryptedPackage", "utf16le")) ? "encrypted" : "legacy");
  }
  if (!(buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b)) throw new DocError("unsupported");
  const pkg = await OfficePackage.open(buf);
  try {
    return await packageType(pkg);
  } finally {
    pkg.close();
  }
}

async function packageType(pkg: OfficePackage): Promise<DocType> {
  const ct = await pkg.read("[Content_Types].xml");
  if (!ct) throw new DocError("unsupported");
  const types: string[] = [];
  for (const t of scanXml(decodeXml(ct))) if (t.type === "open" && /(^|:|})Override$/.test(t.name)) types.push(`${t.attrs.PartName ?? ""} ${t.attrs.ContentType ?? ""}`);
  const all = types.join("\n");
  if (/wordprocessingml\.(document|template)\.main|ms-word\.(document|template)\.macroEnabled/i.test(all)) return "docx";
  if (/spreadsheetml\.(sheet|template)\.main|ms-excel\.(sheet|template)\.macroEnabled/i.test(all)) return "xlsx";
  if (/presentationml\.(presentation|slideshow|template)\.main|ms-powerpoint\.(presentation|slideshow|template)\.macroEnabled/i.test(all)) return "pptx";
  if (pkg.has("word/document.xml")) return "docx";
  if (pkg.has("xl/workbook.xml")) return "xlsx";
  if (pkg.has("ppt/presentation.xml")) return "pptx";
  throw new DocError("unsupported");
}

export interface ReadOptions {
  /** PDF：页；PowerPoint：页（幻灯片） */
  pages?: string;
  /** Excel：表名或从 1 开始的序号 */
  sheet?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DocText {
  type: DocType;
  text: string;
  /** PDF 的页数、PowerPoint 的页数、Excel 的表数；Word 是 1 */
  units: number;
  /** 没读完（页数、格子数、时间到了） */
  partial: boolean;
  /** 一点文字都没有（扫描件、图片做的 PDF） */
  noText: boolean;
  /** Excel 的表名 */
  sheets?: string[];
}

export async function readDocument(buf: Buffer, o: ReadOptions = {}): Promise<DocText> {
  const type = await sniffDocument(buf);
  if (type === "pdf") {
    const r = await readPdf(buf, { pages: o.pages, signal: o.signal, timeoutMs: o.timeoutMs });
    return { type, ...r };
  }
  const pkg = await OfficePackage.open(buf);
  try {
    if (type === "docx") {
      const r = await readDocx(pkg);
      return { type, text: r.text, units: r.units, partial: false, noText: !r.text.trim() };
    }
    if (type === "xlsx") {
      const r = await readXlsx(pkg, { sheet: o.sheet });
      return { type, text: r.text, units: r.units, partial: r.partial, noText: !/\n\d+\t/.test(r.text), sheets: r.sheets };
    }
    const r = await readPptx(pkg, { slides: o.pages });
    return { type, text: r.text, units: r.units, partial: false, noText: !r.text.replace(/--- Slide \d+( \(hidden\))? ---/g, "").trim() };
  } catch (e) {
    if (e instanceof DocError) throw e;
    throw new DocError("damaged", String((e as Error)?.message ?? e).slice(0, 200));
  } finally {
    pkg.close();
  }
}
