import { describe, it, expect, vi } from 'vitest'
import { StreamRouter, chunkText } from './stream.js'

describe('chunkText', () => {
  it('splits long text at the cap and preserves short input', () => {
    expect(chunkText('x'.repeat(9000), 4000).map((c) => c.length)).toEqual([4000, 4000, 1000])
    expect(chunkText('short')).toEqual(['short'])
    expect(chunkText('', 4000)).toEqual([''])
  })
})

describe('StreamRouter', () => {
  it('subscribes on attach and aggregates assistant text to a reply on result', async () => {
    const onReply = vi.fn()
    const unsubscribed: string[] = []
    const callHost = vi.fn(async (m: string, p: any) => {
      if (m === 'sessions.unsubscribe') { unsubscribed.push(p.sessionId); return { ok: true } }
      if (m === 'sessions.subscribe') return { ok: true }
    })
    const r = new StreamRouter(callHost as any, { onReply })
    await r.attach('s1')
    expect(callHost).toHaveBeenCalledWith('sessions.subscribe', { sessionId: 's1' })

    r.handleSessionEvent({ kind: 'message', sessionId: 's1', message: { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello ' }] } } })
    r.handleSessionEvent({ kind: 'message', sessionId: 's1', message: { type: 'assistant', message: { content: [{ type: 'text', text: 'world' }] } } })
    expect(onReply).not.toHaveBeenCalled()
    r.handleSessionEvent({ kind: 'message', sessionId: 's1', message: { type: 'result' } })
    expect(onReply).toHaveBeenCalledTimes(1)
    expect(onReply.mock.calls[0][0]).toBe('Hello world')
    expect(onReply.mock.calls[0][1]).toBe('s1')
  })

  it('ignores non-message frames and empty turns', () => {
    const onReply = vi.fn()
    const r = new StreamRouter((async () => ({ ok: true })) as any, { onReply })
    r.handleSessionEvent({ kind: 'other' })
    r.handleSessionEvent({ kind: 'message', sessionId: 's1', message: { type: 'result' } })
    expect(onReply).not.toHaveBeenCalled()
  })

  it('re-attaching to a new session unsubscribes the old one', async () => {
    const onReply = vi.fn()
    const unsubscribed: string[] = []
    const callHost = vi.fn(async (m: string, p: any) => {
      if (m === 'sessions.unsubscribe') { unsubscribed.push(p.sessionId); return { ok: true } }
      if (m === 'sessions.subscribe') return { ok: true }
    })
    const r = new StreamRouter(callHost as any, { onReply })
    await r.attach('s1')
    await r.attach('s2')
    expect(unsubscribed).toContain('s1')
    await r.detach()
    expect(unsubscribed).toContain('s2')
  })
})