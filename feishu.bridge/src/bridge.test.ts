import { describe, it, expect, vi } from 'vitest'
import { Bridge } from './bridge.js'
import type { BridgeMessage } from './bot.js'

function msg(chatId: string, text: string): BridgeMessage {
  return { messageId: 'om_1', chatId, chatType: 'p2p', senderId: 'ou_1', text, mentionedBot: false }
}

describe('Bridge.route', () => {
  it('sends a mapped message and returns the session id', async () => {
    const callHost = vi.fn(async (m: string, p: any) => {
      if (m === 'storage.get') return { value: 's1' }
      if (m === 'sessions.send') return null
    })
    const b = new Bridge(callHost as any)
    const res = await b.route(msg('oc_1', 'hi'))
    expect(res).toEqual({ sessionId: 's1' })
    expect(callHost).toHaveBeenCalledWith('sessions.send', { sessionId: 's1', text: 'hi' })
  })

  it('falls back to the default session when unmapped', async () => {
    const callHost = vi.fn(async (m: string) => {
      if (m === 'storage.get') return { value: null }
      if (m === 'sessions.send') return null
    })
    const b = new Bridge(callHost as any, 'default-session')
    const res = await b.route(msg('oc_new', 'hi'))
    expect(res).toEqual({ sessionId: 'default-session' })
    expect(callHost).toHaveBeenCalledWith('sessions.send', { sessionId: 'default-session', text: 'hi' })
  })

  it('returns an error when nothing is bound', async () => {
    const callHost = vi.fn(async () => ({ value: null }))
    const b = new Bridge(callHost as any)
    const res = await b.route(msg('oc_x', 'hi'))
    expect('error' in res && res.error).toMatch(/no session/i)
    expect(callHost).not.toHaveBeenCalledWith('sessions.send', expect.anything())
  })

  it('round-trips the mapping through storage', async () => {
    const store = new Map<string, string>()
    const callHost = vi.fn(async (m: string, p: any) => {
      if (m === 'storage.set') { store.set(p.key, p.value); return null }
      if (m === 'storage.get') return { value: store.get(p.key) ?? null }
    })
    const b = new Bridge(callHost as any)
    await b.setMapping('oc_1', 's1')
    expect(await b.getSessionId('oc_1')).toBe('s1')
    expect(await b.getSessionId('oc_missing')).toBeNull()
  })
})