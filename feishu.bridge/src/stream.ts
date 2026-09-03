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
 *  (`result` frame). The reply is emitted once per turn via `onReply`; the
 *  caller delivers it to whichever Feishu chat triggered the turn (`chatId`
 *  is settable so a single router can follow a re-bound chat). */
export class StreamRouter {
  /** The Feishu chat a completed reply should be delivered to. Set by the
   *  orchestrator when a chat's message is routed. */
  chatId = ''

  private claudeLine = ''
  private attachedSession: string | null = null

  constructor(
    private readonly callHost: (m: string, p?: any) => Promise<any>,
    private readonly opts: { onReply: (text: string) => void },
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
    const e = ev as { kind?: string; message?: { type?: string; message?: { content?: unknown } } }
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
      if (this.claudeLine) {
        this.opts.onReply(this.claudeLine.trim())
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