/**
 * 测试用的文档：手写的 PDF（Type0 / Identity-H 字体加 ToUnicode，中文 PDF 最常见的结构；可加打开密码）和最小的 .pptx。
 * 不嵌字体文件：读文字只靠 ToUnicode，和真实文件里读文字的路径一样。
 */
import crypto from "node:crypto";
import { zipFiles } from "../src/documents/zip-write.js";

const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}
const md5 = (...b: Buffer[]) => crypto.createHash("md5").update(Buffer.concat(b)).digest();
const padded = (pw: string) => Buffer.concat([Buffer.from(pw, "latin1"), PAD]).subarray(0, 32);

/** 每页一段文字（换行分行，"" 是没有文字的页，像扫描件）；password：加打开密码（标准安全处理 R2） */
export function makePdf(pages: string[], o: { password?: string } = {}): Buffer {
  const chars = [...new Set(pages.join(""))].filter((c) => c !== "\n");
  const cid = new Map(chars.map((c, i) => [c, i + 1]));
  const hex = (n: number) => n.toString(16).padStart(4, "0").toUpperCase();
  const utf16 = (c: string) => {
    const b = Buffer.from(c, "utf16le");
    let s = "";
    for (let i = 0; i < b.length; i += 2) s += hex(b[i] | (b[i + 1] << 8));
    return s;
  };
  const objs: string[] = [];
  const add = (s: string) => (objs.push(s), objs.length);
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange ${chars.length} beginbfchar ${chars.map((c) => `<${hex(cid.get(c)!)}> <${utf16(c)}>`).join(" ")} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  const catalog = add("<< /Type /Catalog /Pages 2 0 R >>");
  const pagesObj = add("");
  const tu = add(`<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`);
  const desc = add("<< /Type /FontDescriptor /FontName /AmbTest /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>");
  const cidf = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AmbTest /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /DW 1000 /CIDToGIDMap /Identity >>`);
  const font = add(`<< /Type /Font /Subtype /Type0 /BaseFont /AmbTest /Encoding /Identity-H /DescendantFonts [${cidf} 0 R] /ToUnicode ${tu} 0 R >>`);
  const kids: number[] = [];
  for (const p of pages) {
    const ops = (p ? p.split("\n") : []).map((l, i) => `BT /F1 12 Tf 72 ${760 - i * 20} Td <${[...l].map((c) => hex(cid.get(c)!)).join("")}> Tj ET`).join("\n");
    const content = add(`<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  const id = crypto.createHash("md5").update(pages.join("\f")).digest();
  let enc = "";
  if (o.password !== undefined) {
    // 打不开就先要密码：pdf.js 先用空密码试，对不上就要密码（内容流不必真的加密）
    const O = rc4(md5(padded("owner-" + o.password)).subarray(0, 5), padded(o.password));
    const p = Buffer.alloc(4);
    p.writeInt32LE(-44);
    const key = md5(padded(o.password), O, p, id).subarray(0, 5);
    const U = rc4(key, PAD);
    enc = ` /Encrypt ${add(`<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${O.toString("hex")}> /U <${U.toString("hex")}> /P -44 >>`)} 0 R`;
  }
  let out = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offs: number[] = [];
  objs.forEach((obj, i) => {
    offs.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>]${enc} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 最小的 .pptx：每页一个标题、几段正文，可带备注、可隐藏；放映顺序按 order（默认按给的顺序） */
export function makePptx(slides: Array<{ title: string; body?: string[]; notes?: string; hidden?: boolean }>, order?: number[]): Buffer {
  const P = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const files: Array<{ name: string; data: string }> = [];
  const shape = (ph: string, paras: string[]) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr><p:ph type="${ph}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras.map((t) => `<a:p><a:r><a:t>${esc(t)}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;
  slides.forEach((s, i) => {
    const n = i + 1;
    files.push({ name: `ppt/slides/slide${n}.xml`, data: `<?xml version="1.0" encoding="UTF-8"?><p:sld ${P}${s.hidden ? ' show="0"' : ""}><p:cSld><p:spTree>${shape("title", [s.title])}${shape("body", s.body ?? [])}</p:spTree></p:cSld></p:sld>` });
    const rels = s.notes ? `<Relationship Id="rId1" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>` : "";
    files.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>` });
    if (s.notes) files.push({ name: `ppt/notesSlides/notesSlide${n}.xml`, data: `<?xml version="1.0" encoding="UTF-8"?><p:notes ${P}><p:cSld><p:spTree>${shape("sldImg", [])}${shape("body", [s.notes])}${shape("sldNum", ["7"])}</p:spTree></p:cSld></p:notes>` });
  });
  const seq = order ?? slides.map((_, i) => i);
  files.push({ name: "ppt/presentation.xml", data: `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${P}><p:sldIdLst>${seq.map((i, k) => `<p:sldId id="${256 + k}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst></p:presentation>` });
  files.push({ name: "ppt/_rels/presentation.xml.rels", data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}</Relationships>` });
  files.push({ name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>` });
  files.unshift({ name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>` });
  return zipFiles(files);
}

/** 加了密码的 Office 文件的样子：复合文件头 + 里面的 EncryptedPackage 流名（只给按内容认格式用） */
export function encryptedOffice(): Buffer {
  const b = Buffer.alloc(2048);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(b);
  Buffer.from("EncryptedPackage", "utf16le").copy(b, 1100);
  return b;
}

/** 旧版 .doc 的样子：复合文件头 + WordDocument 流名 */
export function legacyDoc(): Buffer {
  const b = Buffer.alloc(2048);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(b);
  Buffer.from("WordDocument", "utf16le").copy(b, 1100);
  return b;
}
