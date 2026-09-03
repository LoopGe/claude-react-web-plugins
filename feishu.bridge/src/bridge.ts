import type { BridgeMessage } from './bot.js'

/** Maps a Feishu chat to the native Claude session serving it, and forwards
 *  inbound text into that session via the host's `sessions.send`. A chat with
 *  no explicit map falls back to `defaultSessionId` (the plugin's configured
 *  catch-all session). Pure of Feishu — only talks to the host. */
export class Bridge {
  constructor(
    private readonly callHost: (m: string, p?: any) => Promise<any>,
    private readonly defaultSessionId?: string,
  ) {}

  async getSessionId(chatId: string): Promise<string | null> {
    const r = await this.callHost('storage.get', { scope: 'workspace', key: `mapping:${chatId}` })
    return r?.value ?? null
  }

  async setMapping(chatId: string, sessionId: string): Promise<void> {
    await this.callHost('storage.set', { scope: 'workspace', key: `mapping:${chatId}`, value: sessionId })
  }

  /** Route an inbound Feishu message to its native session. Returns the
   *  resolved sessionId on success (so the caller can subscribe the stream),
   *  or `{ error }` with a human-readable reply when nothing is bound. */
  async route(m: BridgeMessage): Promise<{ sessionId: string } | { error: string }> {
    const sessionId = (await this.getSessionId(m.chatId)) ?? this.defaultSessionId ?? null
    if (!sessionId) return { error: 'No session is bound to this chat. Bind one first.' }
    await this.callHost('sessions.send', { sessionId, text: m.text })
    return { sessionId }
  }
}