import { describe, it, expect, vi } from 'vitest'
import { createPlugin } from './main.js'
import type { BridgeMessage } from './bot.js'
import type { FeishuBot } from './bot.js'

function makeBotStub(): { bot: FeishuBot; replies: { chatId: string; text: string }[] } {
  const replies: { chatId: string; text: string }[] = []
  const bot = {
    started: false,
    onMessage: undefined as ((m: BridgeMessage) => void) | undefined,
    start: vi.fn(async () => { (bot as any).started = true }),
    stop: vi.fn(async () => { (bot as any).started = false }),
    replyText: vi.fn(async (chatId: string, text: string) => { replies.push({ chatId, text }) }),
  }
  return { bot: bot as unknown as FeishuBot, replies }
}

function callHostMock(store: Map<string, string>) {
  return vi.fn(async (m: string, p: any) => {
    if (m === 'storage.set') { store.set(p.key, p.value); return null }
    if (m === 'storage.get') return { value: store.get(p.key) ?? null }
    if (m === 'sessions.send' || m === 'sessions.subscribe' || m === 'sessions.unsubscribe') return { ok: true }
    if (m === 'sessions.read') return { provider: 'claude', cwd: '/' }
  })
}

describe('createPlugin wiring', () => {
  it('exposes the host lifecycle handlers', () => {
    const h = createPlugin({ callHost: callHostMock(new Map()), createBot: () => makeBotStub().bot })
    expect(typeof h.activate).toBe('function')
    expect(typeof h.executeCommand).toBe('function')
    expect(typeof h.deactivate).toBe('function')
    expect(typeof h.onSessionEvent).toBe('function')
  })

  it('reports not-configured status when no credentials are set', async () => {
    const h = createPlugin({ callHost: callHostMock(new Map()), createBot: () => makeBotStub().bot })
    await h.activate!({ configuration: {} })
    const res = (await h.executeCommand!({ invocationId: 'i1', commandId: 'feishu.bridge.status' })) as {
      content?: { kind: string; text: string }
    }
    expect(res.content?.text).toMatch(/not configured/i)
  })

  it('routes a Feishu message to the default session and replies when the turn completes', async () => {
    const { bot, replies } = makeBotStub()
    const callHost = callHostMock(new Map())
    const h = createPlugin({ callHost, createBot: () => bot })
    await h.activate!({ configuration: { 'feishu.bridge.sessionId': 'ds' } })
    expect(bot.started).toBe(false) // no credentials → long connection not started

    // An inbound Feishu message flows: bot.onMessage → bridge.route (fallback
    // to the default session) → sessions.send + stream.attach + set chatId.
    bot.onMessage!({ messageId: 'om1', chatId: 'oc_a', chatType: 'p2p', senderId: 'ou1', text: 'hello', mentionedBot: false })
    await vi.waitFor(() => expect(callHost).toHaveBeenCalledWith('sessions.send', { sessionId: 'ds', text: 'hello' }))
    await vi.waitFor(() => expect(callHost).toHaveBeenCalledWith('sessions.subscribe', { sessionId: 'ds' }))
    expect(callHost).not.toHaveBeenCalledWith('sessions.send', { sessionId: 'none', text: expect.anything() })

    // The session's outbound events come back, aggregated into a reply.
    h.onSessionEvent({ kind: 'message', sessionId: 'ds', message: { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello ' }] } } })
    h.onSessionEvent({ kind: 'message', sessionId: 'ds', message: { type: 'assistant', message: { content: [{ type: 'text', text: 'world' }] } } })
    h.onSessionEvent({ kind: 'message', sessionId: 'ds', message: { type: 'result' } })

    await vi.waitFor(() => expect(replies.length).toBe(1))
    expect(replies[0]).toEqual({ chatId: 'oc_a', text: 'Hello world' })
  })

  it('deactivate stops the bot and detaches the stream', async () => {
    const { bot } = makeBotStub()
    const h = createPlugin({ callHost: callHostMock(new Map()), createBot: () => bot })
    await h.activate!({ configuration: {} })
    expect(bot.stop).not.toHaveBeenCalled()
    await h.deactivate!({})
    expect(bot.stop).toHaveBeenCalledTimes(1)
  })
})