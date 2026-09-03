import { describe, it, expect, vi } from 'vitest'
import { dispatchInbound } from './runtime.js'
import { createPlugin } from './main.js'

describe('runtime inbound dispatch', () => {
  it('routes sessions.event notification to the registered handler', () => {
    const onSessionEvent = vi.fn()
    dispatchInbound({ method: 'sessions.event', params: { kind: 'message' } }, { onSessionEvent })
    expect(onSessionEvent).toHaveBeenCalledWith({ kind: 'message' })
  })

  it('ignores notifications with no handler', () => {
    expect(() => dispatchInbound({ method: 'nope', params: {} }, { onSessionEvent: () => {} })).not.toThrow()
  })

  it('createPlugin exposes the host lifecycle handlers', () => {
    const p = createPlugin()
    expect(typeof p.activate).toBe('function')
    expect(typeof p.executeCommand).toBe('function')
    expect(typeof p.deactivate).toBe('function')
    expect(typeof p.onSessionEvent).toBe('function')
  })
})