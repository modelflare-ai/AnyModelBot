/**
 * Office Open XML 文件（.docx / .xlsx / .pptx）的包：本身是一个 ZIP。只在内存里按名字取需要的那几个部件，
 * 单个部件、合计都有上限（防解压炸弹）；不写盘、不解出别的东西。关系（_rels）在这里解析成 id → 部件路径。
 */
import path from "node:path";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import { scanXml } from "./xml.js";
import { DocError } from "./errors.js";

const MIB = 1024 * 1024;
export const PACKAGE_LIMITS = { maxPartBytes: 64 * MIB, maxTotalBytes: 256 * MIB, maxEntries: 20_000 };

export interface Rel {
  id: string;
  type: string;
  /** 包内部件的完整路径（已按来源部件所在目录解析）；外部链接是原样的网址 */
  target: string;
  external: boolean;
}

export class OfficePackage {
  private constructor(private zip: ZipFile, private entries: Map<string, Entry>) {}
  private used = 0;

  static async open(buf: Buffer): Promise<OfficePackage> {
    const zip = await new Promise<ZipFile>((resolve, reject) =>
      fromBuffer(buf, { lazyEntries: true, autoClose: false, decodeStrings: true, validateEntrySizes: true }, (err, z) => (err || !z ? reject(new DocError("damaged", String(err?.message ?? ""))) : resolve(z))),
    );
    if (zip.entryCount > PACKAGE_LIMITS.maxEntries) throw new DocError("damaged", "too many entries");
    const entries = new Map<string, Entry>();
    await new Promise<void>((resolve, reject) => {
      zip.on("error", (e) => reject(new DocError("damaged", String(e?.message ?? e))));
      zip.on("end", () => resolve());
      zip.on("entry", (e: Entry) => {
        entries.set(String(e.fileName).replace(/^\/+/, ""), e);
        zip.readEntry();
      });
      zip.readEntry();
    });
    return new OfficePackage(zip, entries);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  /** 读一个部件（找不到返回 undefined）；名字大小写不敏感地再找一次（有的生成器写成 [content_types].xml） */
  async read(name: string): Promise<Buffer | undefined> {
    let e = this.entries.get(name);
    if (!e) {
      const low = name.toLowerCase();
      for (const [k, v] of this.entries) if (k.toLowerCase() === low) e = v;
    }
    if (!e) return undefined;
    if (e.generalPurposeBitFlag & 0x1) throw new DocError("encrypted");
    if (e.compressionMethod !== 0 && e.compressionMethod !== 8) throw new DocError("damaged", "compression method");
    if (e.uncompressedSize > PACKAGE_LIMITS.maxPartBytes || this.used + e.uncompressedSize > PACKAGE_LIMITS.maxTotalBytes) throw new DocError("tooLarge");
    this.used += e.uncompressedSize;
    const entry = e;
    return new Promise<Buffer>((resolve, reject) => {
      this.zip.openReadStream(entry, (err, rs) => {
        if (err || !rs) return reject(new DocError("damaged", String(err?.message ?? "")));
        const chunks: Buffer[] = [];
        let n = 0;
        rs.on("data", (c: Buffer) => {
          n += c.length;
          if (n > PACKAGE_LIMITS.maxPartBytes) rs.destroy(new DocError("tooLarge"));
          else chunks.push(c);
        });
        rs.on("error", (e2) => reject(e2 instanceof DocError ? e2 : new DocError("damaged", String(e2?.message ?? e2))));
        rs.on("end", () => resolve(Buffer.concat(chunks)));
      });
    });
  }

  async text(name: string): Promise<string | undefined> {
    const b = await this.read(name);
    return b ? decodeXml(b) : undefined;
  }

  /** 一个部件的关系：word/document.xml → word/_rels/document.xml.rels；包本身是 "" → _rels/.rels */
  async rels(part: string): Promise<Map<string, Rel>> {
    const dir = part ? path.posix.dirname(part) : "";
    const relsName = part ? `${dir === "." ? "" : dir + "/"}_rels/${path.posix.basename(part)}.rels` : "_rels/.rels";
    const xml = await this.text(relsName);
    const out = new Map<string, Rel>();
    if (!xml) return out;
    for (const tok of scanXml(xml)) {
      if (tok.type !== "open" || !/(^|:)Relationship$/.test(tok.name)) continue;
      const a = tok.attrs;
      const external = /^external$/i.test(a.TargetMode ?? "");
      const raw = a.Target ?? "";
      const target = external ? raw : raw.startsWith("/") ? raw.slice(1) : path.posix.normalize(`${dir === "." || !dir ? "" : dir + "/"}${raw}`);
      if (a.Id) out.set(a.Id, { id: a.Id, type: a.Type ?? "", target, external });
    }
    return out;
  }

  close(): void {
    try {
      this.zip.close();
    } catch {
      /* 已经关了 */
    }
  }
}

/** XML 部件的字节 → 文本：UTF-8（带不带 BOM），或带 BOM 的 UTF-16 */
export function decodeXml(b: Buffer): string {
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.from(b.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  const s = b.toString("utf8");
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/** 主部件：包的关系里 officeDocument 那一条（找不到就按惯例的位置） */
export async function mainPart(pkg: OfficePackage, fallback: string): Promise<string> {
  const rels = await pkg.rels("");
  for (const r of rels.values()) if (/\/officeDocument$/.test(r.type) && pkg.has(r.target)) return r.target;
  return fallback;
}
