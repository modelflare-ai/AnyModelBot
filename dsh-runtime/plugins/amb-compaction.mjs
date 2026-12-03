// anymodel bot: the conversation compaction engine (MIT, part of anymodel bot).
//
// DSH's compaction-basic with two things changed. Everything else (which span is summarized, how the checkpoint is
// written to the session, the retry after a context-overflow error, /compact and the steward's compactNow) is the
// base engine, untouched. The host mounts this in place of the base entry (host.ts writePatch disables
// `compaction-basic` and inserts this file), so the `compaction` service the other plugins use is this one.
//
// 1. Where automatic compaction starts, per model. compaction-basic keeps a fixed 65,536 tokens free on every model:
//    it compacts at min(window × 0.8, window − max output − 65,536). On a 128k model with 32k output that is about
//    30k tokens, a quarter of the window; on a model whose window is not above output + 65,536 it never compacts
//    by itself at all. Here the free room follows the model (amb-context-lines.mjs): a quarter of
//    window − max output, between 8,192 and 65,536. 128k → compacts at 72k, 200k → 126k, 64k → 36k; models of
//    about 300k and up are unchanged. The same room caps the summary's own output, so the summary request still
//    fits the window. Set as a per-route policy the first time a route is seen, and again if its limits change.
//
// 2. What the summary is asked to keep. The base instruction is written for a coding assistant ("Files and Code",
//    "Errors and Fixes", "write concise English engineering prose"). These bots are personal assistants talking with
//    one person for weeks, in that person's language: the checkpoint has to keep who the user is, what they asked
//    for, how they want things done, what was done with its concrete results, and what is still open.
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { BlockAssembler, LlmError, contentHasImage } from '@deepseek-ai/dsh-llm'
import { headroomFor, summaryCap } from './amb-context-lines.mjs'

/**
 * Delivered as the final user message after the replayed conversation, like the base instruction, so the request is
 * a prefix of the conversation's own requests and the provider's prompt cache is reused.
 */
export const SUMMARY_INSTRUCTION = [
  'You are now acting as the compaction engine for this personal AI assistant. Condense the conversation ABOVE into a checkpoint that lets the assistant carry on with the same user with no loss of essential context. The user keeps talking in this same chat and may refer back to anything said earlier.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order, with these headings. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## The User and What They Want',
  '- [who the user is as far as the conversation shows; what they asked for and how their goals changed; quote verbatim where the exact wording matters]',
  '',
  '## Preferences, Rules and Corrections',
  '- [how the user wants things done; every standing instruction and every correction they gave, in their words]',
  '',
  '## Done So Far',
  '- [each finished piece of work with its concrete result: conclusions and answers given, files written (exact path), messages sent, things scheduled, booked or bought, with the names, numbers, dates and links]',
  '',
  '## Facts and Material',
  '- [facts, decisions and their reasons, people, places, dates, amounts, ids, file paths, URLs, commands, error strings and other details later turns may need; exact values]',
  '',
  '## Open and Promised',
  '- [what the user asked for that is not done yet, what the assistant promised, questions still waiting for an answer, background work still running]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  'Rules:',
  '- Write the bullets in the language the user writes in. Keep names, quotations, file paths, commands, identifiers, numbers and dates exactly as they appear.',
  '- Record what was established and done, not how the conversation went: no greetings, no narration of who said what unless the wording matters.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- The first message may open with blocks added by the app, in square brackets (the chat channel, a long-term memory snapshot, a handoff note from an earlier conversation). They are context the assistant still needs: keep the channel line, and carry whatever in the memory snapshot and the handoff note still applies into the sections above.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure. Finished work and user preferences in it stay unless something later replaced them.',
].join('\n')

const sameRoute = (p, t) => p.provider === t.provider && p.model === t.model

/** The provider/model the conversation's requests go to (the latest routed request, else the agent's own options). */
function targetOf(agent) {
  const routed = agent.session.requestHeader()?.config
  if (routed?.provider && routed?.model) return { provider: routed.provider, model: routed.model }
  const o = agent.options
  return o?.provider && o?.model ? { provider: o.provider, model: o.model } : undefined
}

export default class AmbCompactionEngine extends BasicCompactionEngine {
  /**
   * Give this conversation's route its own headroom (see the top of the file). The base engine reads the policy from
   * `this.config.modelPolicies` every time, so it is enough to keep that table right. Leaves the table alone when
   * the route or its window is not known yet (the base engine reports that itself).
   */
  async tuneRoute(agent, signal) {
    const target = targetOf(agent)
    if (!target) return
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    const window = info?.context?.contextWindow
    if (!Number.isInteger(window) || window <= 0) return
    const reserved = agent.session.requestHeader()?.config.maxTokens ?? info.defaultMaxTokens ?? 0
    const headroomTokens = headroomFor(window, reserved)
    const maxTokens = summaryCap(headroomTokens, reserved)
    const current = this.config.modelPolicies.find((p) => sameRoute(p, target))
    if (current && current.headroomTokens === headroomTokens && current.maxTokens === maxTokens) return
    const policy = Object.freeze({ ...current, ...target, headroomTokens, maxTokens })
    this.config = Object.freeze({ ...this.config, modelPolicies: Object.freeze([...this.config.modelPolicies.filter((p) => !sameRoute(p, target)), policy]) })
  }

  /** Never lets a failure here stop compaction: the base engine then runs with whatever policy the table holds. */
  async tuned(agent, signal) {
    try {
      await this.tuneRoute(agent, signal)
    } catch (e) {
      if (!signal?.aborted) this.ctx.logger.warn(`amb-compaction: could not set the compaction line for this model: ${e?.message ?? e}`)
    }
  }

  async compactIfNeeded(agent, trigger, signal) {
    await this.tuned(agent, signal)
    return super.compactIfNeeded(agent, trigger, signal)
  }

  /**
   * The base engine's one-shot summary call with SUMMARY_INSTRUCTION in place of its coding-assistant instruction.
   * Same request shape (the conversation's own system prompt, tools and messages in front, purpose "compaction"),
   * same result shape, same fail-closed handling of an errored or truncated summary.
   */
  async summarize(input, agent, signal) {
    await this.tuned(agent, signal)
    const target = targetOf(agent)
    const policy = target ? this.config.modelPolicies.find((p) => sameRoute(p, target)) : undefined
    const configured = (policy?.summarizationProvider ?? this.config.summarizationProvider) ? { provider: policy?.summarizationProvider ?? this.config.summarizationProvider, model: policy?.summarizationModel ?? this.config.summarizationModel } : undefined
    const to = configured ?? target
    if (!to) throw new Error('no provider/model available for summarization')
    const maxTokens = policy?.maxTokens ?? this.config.maxTokens
    const assembler = new BlockAssembler()
    const options = {
      provider: to.provider,
      model: to.model,
      messages: [...input.messages, Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: SUMMARY_INSTRUCTION })]) })],
      toolHistory: agent.session.toolHistory(),
      ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
      maxTokens,
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...(signal === undefined ? {} : { signal }),
    }
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)
    const finish = assembler.finish
    if (finish.kind === 'error' || finish.kind === 'aborted') throw new LlmError(finish.failure.message, finish.failure.code, finish.failure)
    if (finish.kind === 'max-tokens') throw Object.assign(new Error('summarization truncated at the token cap (incomplete checkpoint)'), { code: 'MAX_TOKENS' })
    const rawOutput = assembler.blocks()
    if (contentHasImage(rawOutput)) throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
    const summary = rawOutput.filter((block) => block.type === 'text')
    if (!summary.some((block) => block.text.trim().length > 0)) throw new Error('summarization produced no text summary content')
    return { summary, rawOutput, llmStreamCall: true, provider: options.provider, model: options.model, maxTokens, ...(assembler.usage === undefined ? {} : { usage: assembler.usage }) }
  }
}
