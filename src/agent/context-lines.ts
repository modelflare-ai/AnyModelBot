/**
 * 上下文的几条线（都按 tokens）：同一个模型上，服务端压缩、上下文管家、DSH 自动压缩各在多大时动手。三处用同一套算法，
 * 先后顺序才对得上：
 *
 *   服务端压缩（server-compaction.ts，bridge 里悄悄换掉旧历史） < 管家检查线（steward.ts，回合结束后判断换段还是原地压缩）
 *   < DSH 自动压缩（回合中间每一步之前检查，兜底） < 可用空间（窗口 − 最大输出）
 *
 * DSH 的压缩插件（compaction-basic）默认给每个模型留 65,536 tokens 的余量：压缩线 = min(窗口 × 0.8, 窗口 − 最大输出 − 余量)。
 * 窗口在 40 万以下时这条线比管家的检查线还低，管家轮不到；128k 的模型约 3 万 tokens 就开始压。所以余量按模型算
 * （dsh-runtime/plugins/amb-compaction.mjs 里是同一个算法，test/context-lines.unit.test.ts 核对两边一致）。
 */

/** DSH 自动压缩的窗口比例（compaction-basic 的 thresholdRatio 默认值，没有改） */
export const DSH_THRESHOLD_RATIO = 0.8;
/** 余量占可用空间（窗口 − 最大输出）的比例，以及上下限（上限是 compaction-basic 的默认余量） */
export const HEADROOM_SHARE = 0.25;
export const HEADROOM_MIN = 8_192;
export const HEADROOM_MAX = 65_536;

/** DSH 自动压缩给这个模型留的余量：一步里新增的工具结果要装得下；也是压缩摘要的输出上限 */
export function dshHeadroom(window: number, maxTokens: number): number {
  const usable = Math.max(0, window - Math.max(0, maxTokens || 0));
  return Math.max(HEADROOM_MIN, Math.min(HEADROOM_MAX, Math.floor(usable * HEADROOM_SHARE)));
}

/** DSH 自动压缩线；窗口太小、留完余量什么都不剩时为 0（DSH 不主动压，只在上游报上下文超限后压一次重试） */
export function dshLine(window: number, maxTokens: number): number {
  if (!(window > 0)) return 0;
  const reserve = Math.max(0, maxTokens || 0);
  const line = Math.floor(Math.min(window * DSH_THRESHOLD_RATIO, window - reserve - dshHeadroom(window, reserve)));
  return line > 0 ? line : 0;
}
