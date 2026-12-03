// anymodel bot: how much room DSH's automatic compaction keeps free on a model (MIT, part of anymodel bot).
//
// Not a plugin: plain numbers shared by amb-compaction.mjs. The host computes the same thing in
// src/agent/context-lines.ts (dshHeadroom) to place its own lines before DSH's; test/context-lines.unit.test.ts
// checks that the two agree. Change both together.

export const HEADROOM_SHARE = 0.25
export const HEADROOM_MIN = 8_192
export const HEADROOM_MAX = 65_536

/**
 * Tokens kept free below the model's message budget (context window − reserved output): a quarter of that budget,
 * at least 8,192 and at most 65,536 (compaction-basic's fixed default).
 */
export function headroomFor(window, maxTokens) {
  const usable = Math.max(0, window - Math.max(0, maxTokens || 0))
  return Math.max(HEADROOM_MIN, Math.min(HEADROOM_MAX, Math.floor(usable * HEADROOM_SHARE)))
}

/** Output cap of the summary request: the headroom, and no more than the model's own output limit when it has one. */
export function summaryCap(headroom, maxTokens) {
  return maxTokens > 0 ? Math.min(headroom, maxTokens) : headroom
}
