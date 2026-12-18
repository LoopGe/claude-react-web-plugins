/** Host services the bridge needs: plugin workspace storage (chat→session
 *  map) and the session send call. Pure of Feishu — only talks to the host. */
export interface BridgeHost {
  storage: {
    get(scope: 'workspace', key: string): Promise<{ value: unknown } | { found: false }>
    set(scope: 'workspace', key: string, value: unknown): Promise<unknown>
  }
  session: {
    send(sessionId: string, text: string): Promise<void>
  }
}

/** Maps a Feishu chat to the native Claude session serving it. A chat with no
 *  explicit map falls back to `defaultSessionId` (the plugin's configured
 *  catch-all session). */
export class Bridge {
  constructor(
    private readonly host: BridgeHost,
    private readonly defaultSessionId?: string,
  ) {}

  async getSessionId(chatId: string): Promise<string | null> {
    const r = await this.host.storage.get('workspace', `mapping:${chatId}`)
    return 'value' in r && typeof r.value === 'string' && r.value.length > 0 ? r.value : null
  }

  async setMapping(chatId: string, sessionId: string): Promise<void> {
    await this.host.storage.set('workspace', `mapping:${chatId}`, sessionId)
  }

  /** Resolve the native session serving `chatId` (stored mapping, else the
   *  configured default). Returns `{ error }` with a human-readable reply when
   *  nothing is bound. */
  async resolveSession(chatId: string): Promise<{ sessionId: string } | { error: string }> {
    const sessionId = (await this.getSessionId(chatId)) ?? this.defaultSessionId ?? null
    if (!sessionId) {
      return {
        error: 'No session is bound to this chat. Set a default session id in the Feishu Bridge plugin settings.',
      }
    }
    return { sessionId }
  }

  /** Forward one inbound chat message into `sessionId`. Throws when the host
   *  rejects the send (session not live, permission denied, …). */
  async send(sessionId: string, text: string): Promise<void> {
    await this.host.session.send(sessionId, text)
  }
}
