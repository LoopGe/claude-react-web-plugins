import { describe, it, expect, vi } from 'vitest'
import {
  StreamRouter,
  assistantText,
  buildReply,
  chunkText,
  type BridgeSessionEvent,
  type SessionSubscribeResult,
} from './stream.js'

describe('chunkText', () => {
  it('splits long text at the cap and preserves short input', () => {
    expect(chunkText('x'.repeat(9000), 4000).map((c) => c.length)).toEqual([4000, 4000, 1000])
    expect(chunkText('short')).toEqual(['short'])
    expect(chunkText('', 4000)).toEqual([''])
  })
})

describe('assistantText', () => {
  it('joins text blocks and ignores thinking / tool_use blocks', () => {
    expect(
      assistantText({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'first' },
            { type: 'tool_use', id: 't1', name: 'Read', input: {} },
            { type: 'text', text: 'second' },
          ],
        },
      }),
    ).toBe('first\nsecond')
  })

  it('returns an empty string for frames without text', () => {
    expect(assistantText({ type: 'assistant', message: { content: [{ type: 'tool_use' }] } })).toBe('')
    expect(assistantText(null)).toBe('')
    expect(assistantText({})).toBe('')
  })
})

describe('buildReply', () => {
  it('prefers collected text, then the result string, then a generic notice', () => {
    expect(buildReply({ is_error: false }, 'collected', 'result')).toBe('collected')
    expect(buildReply({ is_error: false }, '', 'result')).toBe('result')
    expect(buildReply({ is_error: false }, '', '')).toMatch(/without a text reply/i)
  })

  it('surfaces an error result with its most specific detail', () => {
    expect(buildReply({ is_error: true }, '', 'rate limited')).toBe(
      'The assistant reported an error: rate limited',
    )
    expect(buildReply({ is_error: true, errors: ['boom', 'bang'] }, '', '')).toBe(
      'The assistant reported an error: boom; bang',
    )
    expect(buildReply({ is_error: true, subtype: 'error_max_turns' }, 'partial', '')).toBe(
      'The assistant reported an error: error_max_turns',
    )
    expect(buildReply({ is_error: true, errors: ['boom'], subtype: 'x' }, 'partial', '')).toBe(
      'The assistant reported an error: boom',
    )
    expect(buildReply({ is_error: true }, 'partial', '')).toBe(
      'The assistant reported an error: partial',
    )
    expect(buildReply({ is_error: true }, '', '')).toBe('The assistant reported an error.')
  })
})

function assistant(text: string, extra: Record<string, unknown> = {}): BridgeSessionEvent {
  return {
    kind: 'message',
    sessionId: 's1',
    message: {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'text', text }] },
      ...extra,
    },
  }
}

function result(extra: Record<string, unknown> = {}): BridgeSessionEvent {
  return {
    kind: 'message',
    sessionId: 's1',
    message: { type: 'result', subtype: 'success', is_error: false, ...extra },
  }
}

function makeRouter() {
  const replies: Array<{ chatId: string; text: string }> = []
  const handlers = new Map<string, (event: BridgeSessionEvent) => void>()
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = []
  const subscribe = vi.fn((sessionId: string, onEvent: (event: BridgeSessionEvent) => void): SessionSubscribeResult => {
    handlers.set(sessionId, onEvent)
    const unsubscribe = vi.fn()
    unsubscribes.push(unsubscribe)
    return { ok: true, unsubscribe }
  })
  const router = new StreamRouter({
    subscribe,
    onReply: (chatId, text) => replies.push({ chatId, text }),
  })
  return {
    router,
    replies,
    subscribe,
    unsubscribes,
    emit(event: BridgeSessionEvent) {
      handlers.get(event.sessionId)?.(event)
    },
  }
}

describe('StreamRouter', () => {
  it('subscribes on attach and aggregates assistant text into a reply on result', () => {
    const { router, replies, subscribe } = makeRouter()
    expect(router.attach('s1')).toEqual({ ok: true })
    expect(subscribe).toHaveBeenCalledWith('s1', expect.any(Function))
    router.enqueue('s1', 'oc_a')

    router.handleSessionEvent(assistant('Hello'))
    router.handleSessionEvent(assistant('world'))
    expect(replies).toHaveLength(0)
    router.handleSessionEvent(result())
    expect(replies).toEqual([{ chatId: 'oc_a', text: 'Hello\n\nworld' }])
  })

  it('pairs replies FIFO per session and ignores results with no pending chat', () => {
    const { router, replies } = makeRouter()
    router.attach('s1')
    router.attach('s2')
    router.enqueue('s1', 'oc_a')
    router.enqueue('s1', 'oc_b')
    router.enqueue('s2', 'oc_c')

    router.handleSessionEvent(assistant('for a'))
    router.handleSessionEvent(result())
    router.handleSessionEvent(assistant('for b'))
    router.handleSessionEvent(result())
    router.handleSessionEvent(result()) // no pending chat → ignored
    router.handleSessionEvent({
      ...assistant('for c'),
      sessionId: 's2',
    })
    router.handleSessionEvent({ ...result(), sessionId: 's2' })

    expect(replies).toEqual([
      { chatId: 'oc_a', text: 'for a' },
      { chatId: 'oc_b', text: 'for b' },
      { chatId: 'oc_c', text: 'for c' },
    ])
  })

  it('cancelEnqueue removes the failed send from the pending queue', () => {
    const { router, replies } = makeRouter()
    router.attach('s1')
    router.enqueue('s1', 'oc_a')
    router.enqueue('s1', 'oc_b')
    router.cancelEnqueue('s1', 'oc_b')
    router.handleSessionEvent(assistant('answer'))
    router.handleSessionEvent(result())
    router.handleSessionEvent(result())
    expect(replies).toEqual([{ chatId: 'oc_a', text: 'answer' }])
  })

  it('clears buffered text on transcript-rebased', () => {
    const { router, replies } = makeRouter()
    router.attach('s1')
    router.enqueue('s1', 'oc_a')
    router.handleSessionEvent(assistant('stale'))
    router.handleSessionEvent({ kind: 'transcript-rebased', sessionId: 's1' })
    router.handleSessionEvent(assistant('fresh'))
    router.handleSessionEvent(result())
    expect(replies).toEqual([{ chatId: 'oc_a', text: 'fresh' }])
  })

  it('ignores subagent frames, local-command results, and other event kinds', () => {
    const { router, replies } = makeRouter()
    router.attach('s1')
    router.enqueue('s1', 'oc_a')
    router.handleSessionEvent({ kind: 'other', sessionId: 's1' })
    router.handleSessionEvent(assistant('subagent text', { parent_tool_use_id: 'tu_1' }))
    router.handleSessionEvent(result({ local_command: 'compact' }))
    expect(replies).toHaveLength(0)
    router.handleSessionEvent(assistant('real'))
    router.handleSessionEvent(result())
    expect(replies).toEqual([{ chatId: 'oc_a', text: 'real' }])
  })

  it('reports an error result instead of silence', () => {
    const { router, replies } = makeRouter()
    router.attach('s1')
    router.enqueue('s1', 'oc_a')
    router.handleSessionEvent(result({ is_error: true, subtype: 'error_during_execution', result: 'boom' }))
    expect(replies).toEqual([{ chatId: 'oc_a', text: 'The assistant reported an error: boom' }])
  })

  it('attaches once per live incarnation instead of re-subscribing on every message', () => {
    const { router, subscribe } = makeRouter()
    expect(router.attach('s1')).toEqual({ ok: true })
    router.enqueue('s1', 'oc_a')
    expect(router.attach('s1')).toEqual({ ok: true })
    expect(subscribe).toHaveBeenCalledTimes(1)
  })

  it('clears the handle and notifies pending chats on session-ended, then re-subscribes', () => {
    const { router, replies, subscribe } = makeRouter()
    expect(router.attach('s1')).toEqual({ ok: true })
    router.enqueue('s1', 'oc_a')
    router.handleSessionEvent(assistant('partial'))
    router.handleSessionEvent({ kind: 'session-ended', sessionId: 's1' })
    expect(replies).toEqual([
      { chatId: 'oc_a', text: 'The bound session was closed before the assistant replied.' },
    ])
    expect(router.attach('s1')).toEqual({ ok: true })
    expect(subscribe).toHaveBeenCalledTimes(2)
    router.enqueue('s1', 'oc_b')
    router.handleSessionEvent(assistant('fresh'))
    router.handleSessionEvent(result())
    expect(replies[1]).toEqual({ chatId: 'oc_b', text: 'fresh' })
  })

  it('surfaces a subscribe failure and drops stale state', () => {
    const subscribe = vi.fn(
      (): SessionSubscribeResult => ({ ok: false, error: 'session not found or not live: s1' }),
    )
    const router = new StreamRouter({ subscribe, onReply: () => {} })
    expect(router.attach('s1')).toEqual({ ok: false, error: 'session not found or not live: s1' })
    router.enqueue('s1', 'oc_a')
    router.handleSessionEvent(assistant('ignored'))
    router.handleSessionEvent(result())
  })

  it('dispose unsubscribes everything and refuses further attaches', () => {
    const { router, unsubscribes } = makeRouter()
    router.attach('s1')
    router.attach('s2')
    router.dispose()
    router.dispose()
    expect(unsubscribes[0]).toHaveBeenCalled()
    expect(unsubscribes[1]).toHaveBeenCalled()
    expect(router.attach('s1')).toEqual({ ok: false, error: 'bridge is not active' })
  })
})
