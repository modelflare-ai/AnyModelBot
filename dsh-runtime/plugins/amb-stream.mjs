// anymodel bot ⇄ DSH live model output (MIT, part of anymodel bot).
//
// DSH puts a model response into the session only when it is complete (assistant/message), so until then the host
// saw nothing: a reply that took minutes to write looked exactly like a request the server never answered, and the
// host's watchdog stopped a long but healthy response as "no progress". DSH does publish each response as it streams,
// in process ('agent/assistant-stream': start, chunk…, end per attempt). This plugin sends a digest of it to the host
// over the loopback bridge (POST /dsh/stream), at most every FLUSH_MS per session and only when something changed:
//
//   {botId, sessionId, attempt, turn, step, phase, tool?, text, chunks}
//
//   phase   '' (no output yet) | 'thinking' (reasoning) | 'writing' (reply text) | 'tool' (a tool call's arguments)
//   tool    the tool whose call is being written (phase 'tool'), once the stream has named it
//   text    the reply text of this attempt so far (capped at MAX_TEXT), so the chat can show it as it is written
//   chunks  chunks received since the previous report: the host counts them as progress
//
// A retry is a new attempt: its first report starts again with no output. One report per session is in flight at a
// time, so they arrive in order; each carries the whole state, so a failed one is simply dropped.
export const name = 'amb-stream'

const FLUSH_MS = 250
const MAX_TEXT = 200_000

const PHASE = { reasoning: 'thinking', text: 'writing', 'tool-call': 'tool' }

export function apply(ctx) {
  const url = process.env.AMB_BRIDGE_URL
  const token = process.env.AMB_BRIDGE_TOKEN
  if (!url || !token) return
  const botId = process.env.AMB_BOT_ID ?? ''
  /** sessionId → its current attempt */
  const live = new Map()
  let disposed = false

  const post = async (body) => {
    try {
      const res = await fetch(url + '/dsh/stream', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      await res.body?.cancel?.()
    } catch {}
  }

  const flush = async (s) => {
    s.timer = undefined
    if (!s.dirty || disposed) return
    s.dirty = false
    s.sending = true
    s.last = Date.now()
    const body = { botId, sessionId: s.sessionId, attempt: s.attempt, turn: s.turn, step: s.step, phase: s.phase, ...(s.tool ? { tool: s.tool } : {}), text: s.text, chunks: s.chunks }
    s.chunks = 0
    try {
      await post(body)
    } finally {
      s.sending = false
      if (s.dirty) schedule(s)
    }
  }

  const schedule = (s) => {
    s.dirty = true
    if (s.timer || s.sending || disposed) return
    s.timer = setTimeout(() => void flush(s), Math.max(0, s.last + FLUSH_MS - Date.now()))
    s.timer.unref?.()
  }

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    if (!sessionId || !frame) return
    if (frame.type === 'start') {
      const s = live.get(sessionId) ?? { sessionId, last: 0 }
      Object.assign(s, { attempt: String(frame.attemptId ?? ''), turn: frame.turn, step: frame.step, phase: '', tool: '', text: '', chunks: 0 })
      live.set(sessionId, s)
      schedule(s)
      return
    }
    const s = live.get(sessionId)
    // the attempt's end is told by the session event that follows it (assistant/message, or the turn's error)
    if (!s || frame.type !== 'chunk' || String(frame.attemptId ?? '') !== s.attempt) return
    const c = frame.chunk ?? {}
    s.chunks++
    if (c.type === 'block-start' && PHASE[c.blockType]) s.phase = PHASE[c.blockType]
    else if (c.type === 'reasoning-delta') s.phase = 'thinking'
    else if (c.type === 'text-delta') {
      s.phase = 'writing'
      if (s.text.length < MAX_TEXT) s.text = (s.text + String(c.text ?? '')).slice(0, MAX_TEXT)
    } else if (c.type === 'tool-call-delta') {
      s.phase = 'tool'
      if (c.name) s.tool = String(c.name)
    }
    schedule(s)
  }, { global: true })

  ctx.on('agent/disposed', ({ agent }) => {
    const s = live.get(String(agent?.session?.id ?? agent?.id ?? ''))
    if (s?.timer) clearTimeout(s.timer)
    if (s) live.delete(s.sessionId)
  }, { global: true })

  try {
    ctx.on('dispose', () => {
      disposed = true
      for (const s of live.values()) if (s.timer) clearTimeout(s.timer)
      live.clear()
    })
  } catch {}
}
