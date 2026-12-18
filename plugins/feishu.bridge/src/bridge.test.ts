import { describe, it, expect, vi } from 'vitest'
import { Bridge } from './bridge.js'

function makeHost() {
  const store = new Map<string, unknown>()
  const send = vi.fn(async () => {})
  const host = {
    storage: {
      get: vi.fn(async (_scope: 'workspace', key: string) =>
        store.has(key) ? { value: store.get(key) } : ({ found: false as const })),
      set: vi.fn(async (_scope: 'workspace', key: string, value: unknown) => {
        store.set(key, value)
        return { ok: true as const }
      }),
    },
    session: { send },
  }
  return { host, store, send }
}

describe('Bridge', () => {
  it('resolves a mapped chat and forwards its text into that session', async () => {
    const { host, store, send } = makeHost()
    store.set('mapping:oc_1', 's1')
    const b = new Bridge(host)
    const res = await b.resolveSession('oc_1')
    expect(res).toEqual({ sessionId: 's1' })
    await b.send('s1', 'hi')
    expect(send).toHaveBeenCalledWith('s1', 'hi')
  })

  it('falls back to the default session when unmapped', async () => {
    const { host } = makeHost()
    const b = new Bridge(host, 'default-session')
    expect(await b.resolveSession('oc_new')).toEqual({ sessionId: 'default-session' })
  })

  it('returns an error when nothing is bound', async () => {
    const { host, send } = makeHost()
    const b = new Bridge(host)
    const res = await b.resolveSession('oc_x')
    expect('error' in res && res.error).toMatch(/no session/i)
    expect(send).not.toHaveBeenCalled()
  })

  it('round-trips the mapping through workspace storage', async () => {
    const { host } = makeHost()
    const b = new Bridge(host)
    await b.setMapping('oc_1', 's1')
    expect(await b.getSessionId('oc_1')).toBe('s1')
    expect(await b.getSessionId('oc_missing')).toBeNull()
  })
})
