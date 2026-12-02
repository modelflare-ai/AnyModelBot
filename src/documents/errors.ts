/**
 * 读写文档失败的原因（工具和附件按它给一句说明）：
 * encrypted 有密码 · legacy 旧格式（.doc / .xls / .ppt，Office 97–2003）· unsupported 不是认得的文档 ·
 * damaged 文件坏了 · tooLarge 超过上限 · timeout 太久 · cancelled 中止
 */
export type DocErrorCode = "encrypted" | "legacy" | "unsupported" | "damaged" | "tooLarge" | "timeout" | "cancelled";

export class DocError extends Error {
  constructor(readonly code: DocErrorCode, readonly detail = "") {
    super(detail ? `${code}: ${detail}` : code);
  }
}
