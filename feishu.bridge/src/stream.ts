/** Split text into chunks no longer than `max` chars. Feishu caps a single
 *  text message; long replies must be split. Pure — exported for tests. */
export function chunkText(text: string, max = 4000): string[] {
  if (text.length <= max) return text.length ? [text] : ['']
  const out: string[] = []
  for (let i = 0; i < text.length; i += max) out.push(text.slice(i, i + max))
  return out
}

/** Subscribes to a native session's outbound event stream (`sessions.event`)
 *  and aggregates assistant text into a final reply, emitted on turn end
 *  (`result` frame). Each result is emitted once per turn via
 *  `onReply(text, sessionId)`; the caller correlates the reply back to the
 *  Feishu chat that sourced that session's turn. */
export class StreamRouter {
  private claudeLine = ''
  private attachedSession: string | null = null

  constructor(
    private readonly callHost: (m: string, p?: any) => Promise<any>,
    private readonly opts: { onReply: (text: string, sessionId: string) => void },
  ) {}

  async attach(sessionId: string): Promise<void> {
    if (this.attachedSession === sessionId) return
    if (this.attachedSession) await this.unsubscribe(this.attachedSession)
    const r = await this.callHost('sessions.subscribe', { sessionId })
    if (r?.ok) this.attachedSession = sessionId
  }

  async detach(): Promise<void> {
    if (this.attachedSession) await this.unsubscribe(this.attachedSession)
    this.attachedSession = null
    this.claudeLine = ''
  }

  /** Handler for the host's `sessions.event` inbound notification (a
   *  `{ kind:'message', sessionId, message }` frame). Appends assistant text
   *  blocks; on a `result` frame, emits the accumulated reply and resets. */
  handleSessionEvent(ev: unknown): void {
    if (!ev || typeof ev !== 'object') return
    const e = ev as { kind?: string; sessionId?: string; message?: { type?: string; message?: { content?: unknown } } }
    if (e.kind !== 'message') return
    const message = e.message
    if (!message) return
    if (message.type === 'assistant') {
      const content = message.message?.content
      if (Array.isArray(content)) {
        for (const block of content) {
          const b = block as { type?: string; text?: unknown }
          if (b?.type === 'text' && typeof b.text === 'string') this.claudeLine += b.text
        }
      }
    } else if (message.type === 'result') {
      if (this.claudeLine && typeof e.sessionId === 'string') {
        this.opts.onReply(this.claudeLine.trim(), e.sessionId)
        this.claudeLine = ''
      }
    }
  }

  private async unsubscribe(sessionId: string): Promise<void> {
    try {
      await this.callHost('sessions.unsubscribe', { sessionId })
    } catch {
      /* best-effort */
    }
  }
}