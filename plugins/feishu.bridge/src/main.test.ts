import { describe, it, expect, vi } from 'vitest'
import { createPlugin, type FeishuPluginContext } from './main.js'
import type { BridgeMessage } from './bot.js'
import type { FeishuBot } from './bot.js'
import type { BridgeSessionEvent, SessionSubscribeResult } from './stream.js'

function makeBotStub() {
  const replies: Array<{ chatId: string; text: string }> = []
  const bot = {
    started: false,
    onMessage: undefined as ((m: BridgeMessage) => void) | undefined,
    start: vi.fn(async () => { bot.started = true }),
    stop: vi.fn(async () => { bot.started = false }),
    replyText: vi.fn(async (chatId: string, text: string) => { replies.push({ chatId, text }) }),
  }
  return { bot: bot as unknown as FeishuBot, replies, stub: bot }
}

function makeCtx(options: {
  config?: Record<string, unknown>
  send?: (sessionId: string, text: string) => Promise<void>
  subscribeFailed?: string
} = {}) {
  const store = new Map<string, unknown>()
  const handlers = new Map<string, (context: { invocationId: string }) => unknown>()
  const effects: Array<() => void | Promise<void>> = []
  const listeners = new Map<string, (event: BridgeSessionEvent) => void>()
  const callOrder: string[] = []
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = []
  const badgeSets: Array<{ badgeId: string; sessionId: string }> = []

  const send = vi.fn(async (sessionId: string, text: string) => {
    callOrder.push(`send:${sessionId}`)
    if (options.send) await options.send(sessionId, text)
  })
  const subscribe = vi.fn((sessionId: string, onEvent: (event: BridgeSessionEvent) => void): SessionSubscribeResult => {
    callOrder.push(`subscribe:${sessionId}`)
    if (options.subscribeFailed) return { ok: false, error: options.subscribeFailed }
    listeners.set(sessionId, onEvent)
    const unsubscribe = vi.fn()
    unsubscribes.push(unsubscribe)
    return { ok: true, unsubscribe }
  })

  const ctx: FeishuPluginContext = {
    config: { get: async () => options.config ?? {} },
    storage: {
      get: async (_scope, key) => (store.has(key) ? { value: store.get(key) } : { found: false }),
      set: async (_scope, key, value) => {
        store.set(key, value)
        return { ok: true }
      },
    },
    session: { send, subscribe },
    sessionBadges: {
      set: (badgeId: string, sessionId: string) => { badgeSets.push({ badgeId, sessionId }) },
      clear: () => {},
    },
    commands: { register: (id, handler) => { handlers.set(id, handler) } },
    effect: (execute) => {
      const cleanup = execute()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return () => {}
    },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    signal: new AbortController().signal,
  }

  return {
    ctx,
    handlers,
    effects,
    store,
    send,
    subscribe,
    unsubscribes,
    badgeSets,
    callOrder,
    emit(event: BridgeSessionEvent) {
      listeners.get(event.sessionId)?.(event)
    },
  }
}

function message(chatId: string, text: string): BridgeMessage {
  return {
    messageId: 'om_1',
    chatId,
    chatType: 'p2p',
    senderId: 'ou_1',
    text,
    mentionedBot: false,
  }
}

function assistant(sessionId: string, text: string): BridgeSessionEvent {
  return {
    kind: 'message',
    sessionId,
    message: { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } },
  }
}

function result(sessionId: string, extra: Record<string, unknown> = {}): BridgeSessionEvent {
  return {
    kind: 'message',
    sessionId,
    message: { type: 'result', subtype: 'success', is_error: false, ...extra },
  }
}

describe('createPlugin (v2)', () => {
  it('registers the status command and reports not-configured without credentials', async () => {
    const { bot, stub } = makeBotStub()
    const { ctx, handlers } = makeCtx()
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(ctx)
    expect(typeof handlers.get('status')).toBe('function')
    const res = handlers.get('status')!({ invocationId: 'i1' }) as {
      invocationId: string
      content: { kind: string; text: string }
    }
    expect(res.invocationId).toBe('i1')
    expect(res.content.text).toMatch(/not configured/i)
    expect(stub.start).not.toHaveBeenCalled()
  })

  it('starts the bot when configured', async () => {
    const { bot, stub } = makeBotStub()
    const { ctx, handlers } = makeCtx({
      config: { 'feishu.bridge.appId': 'app', 'feishu.bridge.appSecret': 'sec' },
    })
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(ctx)
    expect(stub.start).toHaveBeenCalledTimes(1)
    const res = handlers.get('status')!({ invocationId: 'i1' }) as { content: { text: string } }
    expect(res.content.text).toMatch(/connected and listening/i)
  })

  it('subscribes before sending and replies to the originating chat on result', async () => {
    const { bot, replies, stub } = makeBotStub()
    const api = makeCtx({ config: { 'feishu.bridge.sessionId': 'ds' } })
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(api.ctx)
    expect(stub.started).toBe(false) // no credentials → long connection not started
    expect(api.badgeSets).toContainEqual({ badgeId: 'feishu', sessionId: 'ds' })

    stub.onMessage!(message('oc_a', 'hello'))
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledWith('ds', 'hello'))
    await vi.waitFor(() => expect(api.subscribe).toHaveBeenCalledWith('ds', expect.any(Function)))
    expect(api.callOrder[0]).toBe('subscribe:ds')
    expect(api.callOrder[1]).toBe('send:ds')

    api.emit(assistant('ds', 'Hello'))
    api.emit(assistant('ds', 'world'))
    api.emit(result('ds'))
    await vi.waitFor(() => expect(replies.length).toBe(1))
    expect(replies[0]).toEqual({ chatId: 'oc_a', text: 'Hello\n\nworld' })

    // A second message on the same live session reuses the subscription.
    stub.onMessage!(message('oc_a', 'again'))
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledTimes(2))
    expect(api.subscribe).toHaveBeenCalledTimes(1)
    api.emit(assistant('ds', 'second'))
    api.emit(result('ds'))
    await vi.waitFor(() => expect(replies.length).toBe(2))
    expect(replies[1]).toEqual({ chatId: 'oc_a', text: 'second' })
  })

  it('marks the bound session with the feishu session badge', async () => {
    const { bot, stub } = makeBotStub()
    const api = makeCtx({ config: { 'feishu.bridge.sessionId': 'ds' } })
    api.store.set('mapping:oc_m', 's_other')
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(api.ctx)
    expect(api.badgeSets).toContainEqual({ badgeId: 'feishu', sessionId: 'ds' })
    stub.onMessage!(message('oc_m', 'hello'))
    await vi.waitFor(() => expect(api.send).toHaveBeenCalledWith('s_other', 'hello'))
    expect(api.badgeSets).toContainEqual({ badgeId: 'feishu', sessionId: 's_other' })
  })

  it('reports an error when the bound session is not live', async () => {
    const { bot, replies, stub } = makeBotStub()
    const api = makeCtx({
      config: { 'feishu.bridge.sessionId': 'ds' },
      subscribeFailed: 'session not found or not live: ds',
    })
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(api.ctx)
    stub.onMessage!(message('oc_a', 'hello'))
    await vi.waitFor(() => expect(replies.length).toBe(1))
    expect(replies[0].text).toContain('session not found or not live: ds')
    expect(api.send).not.toHaveBeenCalled()
  })

  it('replies with an error and unwinds the queue when send fails', async () => {
    const { bot, replies, stub } = makeBotStub()
    const api = makeCtx({
      config: { 'feishu.bridge.sessionId': 'ds' },
      send: async () => { throw new Error('session is not running') },
    })
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(api.ctx)
    stub.onMessage!(message('oc_a', 'hello'))
    await vi.waitFor(() => expect(replies.length).toBe(1))
    expect(replies[0].text).toContain('Bridge error: could not forward the message: session is not running')
    // The failed send left no pending chat behind: a later result is ignored.
    api.emit(assistant('ds', 'unrelated'))
    api.emit(result('ds'))
    await Promise.resolve()
    expect(replies).toHaveLength(1)
  })

  it('replies with a binding error when no session is configured', async () => {
    const { bot, replies, stub } = makeBotStub()
    const api = makeCtx()
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(api.ctx)
    stub.onMessage!(message('oc_a', 'hello'))
    await vi.waitFor(() => expect(replies.length).toBe(1))
    expect(replies[0].text).toMatch(/no session is bound/i)
    expect(api.send).not.toHaveBeenCalled()
    expect(api.badgeSets).toEqual([])
  })

  it('deactivate stops the bot and releases subscriptions', async () => {
    const { bot, stub } = makeBotStub()
    const api = makeCtx({
      config: { 'feishu.bridge.appId': 'app', 'feishu.bridge.appSecret': 'sec', 'feishu.bridge.sessionId': 'ds' },
    })
    const plugin = createPlugin({ createBot: () => bot })
    await plugin.activate(api.ctx)
    stub.onMessage!(message('oc_a', 'hello'))
    await vi.waitFor(() => expect(api.subscribe).toHaveBeenCalled())
    await plugin.deactivate()
    expect(stub.stop).toHaveBeenCalledTimes(1)
    expect(api.unsubscribes[api.unsubscribes.length - 1]).toHaveBeenCalledTimes(1)
    // Running the effect cleanup after deactivate is a no-op.
    await api.effects[0]()
    expect(stub.stop).toHaveBeenCalledTimes(1)
  })
})
