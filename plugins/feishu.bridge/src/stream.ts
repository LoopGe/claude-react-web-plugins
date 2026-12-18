/** Split text into chunks no longer than `max` chars. Feishu caps a single
 *  text message; long replies must be split. Pure — exported for tests. */
export function chunkText(text: string, max = 4000): string[] {
  if (text.length <= max) return text.length ? [text] : ['']
  const out: string[] = []
  for (let i = 0; i < text.length; i += max) out.push(text.slice(i, i + max))
  return out
}

/** One live frame delivered by `ctx.session.subscribe`. Structurally matches
 *  the host's `PluginSessionEvent` without importing the host SDK. */
export interface BridgeSessionEvent {
  kind: string
  sessionId: string
  message?: unknown
}

export type SessionSubscribeResult =
  | { ok: true; unsubscribe(): void }
  | { ok: false; error: string }

const SESSION_CLOSED_REPLY = 'The bound session was closed before the assistant replied.'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

/** Readable text of one assistant frame: joins its `text` content blocks
 *  with newlines, ignoring thinking / tool_use blocks. Returns '' for frames
 *  that carry no text. Pure — exported for tests. */
export function assistantText(message: unknown): string {
  const frame = asRecord(message)
  const inner = asRecord(frame?.message)
  const content = inner?.content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const b = asRecord(block)
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n').trim()
}

function errorDetail(message: Record<string, unknown>, collected: string, resultText: string): string {
  if (resultText) return resultText
  const errors = message.errors
  if (Array.isArray(errors)) {
    const joined = errors.filter((e): e is string => typeof e === 'string').join('; ').trim()
    if (joined) return joined
  }
  const subtype = message.subtype
  if (typeof subtype === 'string' && subtype.length > 0 && subtype !== 'success') return subtype
  return collected
}

/** Final chat text for one completed turn. Pure — exported for tests. */
export function buildReply(
  message: Record<string, unknown>,
  collected: string,
  resultText: string,
): string {
  if (message.is_error === true) {
    const detail = errorDetail(message, collected, resultText)
    return detail ? `The assistant reported an error: ${detail}` : 'The assistant reported an error.'
  }
  if (collected) return collected
  if (resultText) return resultText
  return 'The assistant finished this turn without a text reply.'
}

interface SessionState {
  handle: { unsubscribe(): void } | null
  /** Assistant text accumulated for the current turn, one entry per message. */
  text: string[]
  /** Chats waiting for completed turns on this session, FIFO by send order. */
  pendingChats: string[]
}

export interface StreamRouterOptions {
  subscribe: (sessionId: string, onEvent: (event: BridgeSessionEvent) => void) => SessionSubscribeResult
  /** Send one reply to the originating chat (the host caller splits chunks). */
  onReply: (chatId: string, text: string) => void
}

/** Subscribes to bound sessions' outbound event streams (`ctx.session.subscribe`)
 *  and turns each completed assistant turn (a `result` frame) into one reply
 *  for the chat whose message triggered it.
 *
 *  Turn correlation is FIFO per session: every forwarded chat message records
 *  its chat before the send, and each non-command `result` shift()s the next
 *  chat. Results with no pending chat belong to turns this bridge did not
 *  trigger (web UI, background) and are ignored. */
export class StreamRouter {
  private readonly sessions = new Map<string, SessionState>()
  private disposed = false

  constructor(private readonly opts: StreamRouterOptions) {}

  /** Subscribe to `sessionId` once per live incarnation. The subscription is
   *  kept across inbound messages (re-subscribing every message would
   *  accumulate host EffectScope entries); a `session-ended` event clears the
   *  handle so the next message subscribes again after the session resumes. */
  attach(sessionId: string): { ok: true } | { ok: false; error: string } {
    if (this.disposed) return { ok: false, error: 'bridge is not active' }
    const existing = this.sessions.get(sessionId)
    if (existing?.handle) return { ok: true }
    const res = this.opts.subscribe(sessionId, (event) => this.handleSessionEvent(event))
    if (!res.ok) {
      this.sessions.delete(sessionId)
      return res
    }
    const state = existing ?? { handle: null, text: [], pendingChats: [] }
    state.handle = res
    this.sessions.set(sessionId, state)
    return { ok: true }
  }

  /** Record the chat waiting for the next completed turn of `sessionId`. */
  enqueue(sessionId: string, chatId: string): void {
    let state = this.sessions.get(sessionId)
    if (!state) {
      state = { handle: null, text: [], pendingChats: [] }
      this.sessions.set(sessionId, state)
    }
    state.pendingChats.push(chatId)
  }

  /** Undo the most recent `enqueue` for `chatId` (the send failed). */
  cancelEnqueue(sessionId: string, chatId: string): void {
    const state = this.sessions.get(sessionId)
    if (!state) return
    const index = state.pendingChats.lastIndexOf(chatId)
    if (index !== -1) state.pendingChats.splice(index, 1)
  }

  /** Handler for `ctx.session.subscribe` events of one session. */
  handleSessionEvent(event: BridgeSessionEvent): void {
    if (!event || typeof event.sessionId !== 'string') return
    if (event.kind === 'session-ended') {
      const state = this.sessions.get(event.sessionId)
      if (!state) return
      this.sessions.delete(event.sessionId)
      for (const chatId of state.pendingChats) {
        this.opts.onReply(chatId, SESSION_CLOSED_REPLY)
      }
      return
    }
    const state = this.sessions.get(event.sessionId)
    if (!state) return
    if (event.kind === 'transcript-rebased') {
      // The transcript projection was replaced; earlier assistant text no
      // longer describes the turn that will complete next.
      state.text = []
      return
    }
    if (event.kind !== 'message') return
    const message = asRecord(event.message)
    if (!message) return
    // Subagent frames interleave on the same stream; they are not the reply
    // to the chat message.
    if (message.parent_tool_use_id != null) return
    if (message.type === 'assistant') {
      const text = assistantText(message)
      if (text) state.text.push(text)
      return
    }
    if (message.type !== 'result') return
    // Control turns (e.g. compact) are not answers to a forwarded message.
    if (typeof message.local_command === 'string' && message.local_command.length > 0) {
      state.text = []
      return
    }
    const collected = state.text.join('\n\n').trim()
    state.text = []
    const chatId = state.pendingChats.shift()
    if (!chatId) return
    const resultText = typeof message.result === 'string' ? message.result.trim() : ''
    this.opts.onReply(chatId, buildReply(message, collected, resultText))
  }

  /** Release every subscription and drop all turn state. Idempotent. */
  dispose(): void {
    this.disposed = true
    for (const state of this.sessions.values()) {
      state.handle?.unsubscribe()
      state.handle = null
    }
    this.sessions.clear()
  }
}
