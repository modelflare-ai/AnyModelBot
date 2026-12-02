/**
 * PDF → 给模型读的文字（pdf.js，经 unpdf 打包的无依赖版本）：每页一段（--- Page N ---）。
 * 扫描件、图片做的 PDF 没有文字层：那几页标明没有文字，整份都没有时 noText = true（调用方据此告诉用户）。
 * 有打开密码的给 encrypted；只限制打印、复制的照常读。逐页读，页与页之间让出事件循环；超时、中止时给出已读的部分。
 */
import { DocError } from "./errors.js";
import { parseRanges } from "./pptx.js";

export interface PdfOptions {
  /** 只读这些页（"3"、"2-5"、"1,4-6"） */
  pages?: string;
  /** 最多读多少页（超过的不读，标明截断） */
  maxPages?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const yieldNow = () => new Promise<void>((r) => setImmediate(r));

export async function readPdf(buf: Buffer, o: PdfOptions = {}): Promise<{ text: string; units: number; partial: boolean; noText: boolean }> {
  const { getDocumentProxy } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    // 复制一份：pdf.js 会转移底层的内存
    pdf = await getDocumentProxy(new Uint8Array(buf), { isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0, stopAtErrors: false } as never);
  } catch (e) {
    const name = String((e as Error)?.name ?? "");
    if (name === "PasswordException") throw new DocError("encrypted");
    throw new DocError("damaged", String((e as Error)?.message ?? e).slice(0, 200));
  }
  const started = Date.now();
  const timeout = o.timeoutMs ?? 60_000;
  const total = pdf.numPages;
  const want = parseRanges(o.pages, total) ?? Array.from({ length: total }, (_, i) => i + 1);
  const max = o.maxPages ?? 500;
  const parts: string[] = [];
  let partial = want.length > max;
  let textPages = 0;
  let read = 0;
  try {
    for (const n of want.slice(0, max)) {
      if (o.signal?.aborted) throw new DocError("cancelled");
      if (Date.now() - started > timeout) {
        if (!read) throw new DocError("timeout");
        partial = true;
        break;
      }
      let text = "";
      try {
        const page = await pdf.getPage(n);
        const tc = await page.getTextContent();
        for (const it of tc.items as Array<{ str?: string; hasEOL?: boolean }>) text += (it.str ?? "") + (it.hasEOL ? "\n" : "");
        page.cleanup();
      } catch {
        text = "";
      }
      text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      read++;
      // 只有页码这类数字、符号的页不算有文字（扫描件常只带这些）
      if (/\p{L}/u.test(text)) textPages++;
      parts.push(`--- Page ${n} ---\n${text || "(no text on this page — probably an image or a scan)"}`);
      await yieldNow();
    }
  } finally {
    void pdf.loadingTask.destroy().catch(() => {});
  }
  if (partial && read < want.length) parts.push(`(Read ${read} of ${want.length} pages${want.length > max ? `; at most ${max} pages are read at a time` : ""}.)`);
  return { text: parts.join("\n\n"), units: total, partial, noText: read > 0 && textPages === 0 };
}
