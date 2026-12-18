import { describe, it, expect, vi } from 'vitest'
import { FeishuBot, isAllowed, normalizeMessage } from './bot.js'
import type { BridgeMessage } from './bot.js'
import type { LarkChannel, NormalizedMessage } from '@larksuiteoapi/node-sdk'

describe('normalizeMessage', () => {
  it('maps an SDK NormalizedMessage to a BridgeMessage', () => {
    const raw: NormalizedMessage = {
      messageId: 'om_1',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderId: 'ou_1',
      senderName: 'Alice',
      content: 'hello',
      rawContentType: 'text',
      resources: [],
      mentions: [],
      mentionAll: false,
      mentionedBot: false,
      createTime: 0,
    }
    expect(normalizeMessage(raw)).toMatchObject({
      messageId: 'om_1',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderId: 'ou_1',
      text: 'hello',
    })
  })

  it('sets mentionedBot from mentionAll OR mentionedBot', () => {
    const rawA: NormalizedMessage = { ...base(), mentionedBot: true, mentionAll: false }
    const rawB: NormalizedMessage = { ...base(), mentionedBot: false, mentionAll: true }
    expect(normalizeMessage(rawA).mentionedBot).toBe(true)
    expect(normalizeMessage(rawB).mentionedBot).toBe(true)
  })

  function base(): NormalizedMessage {
    return {
      messageId: 'om_1',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderId: 'ou_1',
      content: 'x',
      rawContentType: 'text',
      resources: [],
      mentions: [],
      mentionAll: false,
      mentionedBot: false,
      createTime: 0,
    }
  }
})

describe('isAllowed', () => {
  it('applies allowChats and groupOnly', () => {
    const p2p: Pick<BridgeMessage, 'chatType' | 'mentionedBot'> = { chatType: 'p2p', mentionedBot: false }
    const groupMentioned: Pick<BridgeMessage, 'chatType' | 'mentionedBot'> = { chatType: 'group', mentionedBot: true }
    expect(isAllowed('oc_a', ['oc_a'], false, p2p)).toBe(true)
    expect(isAllowed('oc_b', ['oc_a'], false, p2p)).toBe(false)
    expect(isAllowed('oc_a', [], true, p2p)).toBe(false) // p2p rejected under groupOnly
    expect(isAllowed('oc_a', [], true, { chatType: 'group', mentionedBot: false })).toBe(false) // no @bot
    expect(isAllowed('oc_a', [], true, groupMentioned)).toBe(true)
  })
})

describe('FeishuBot (injected fake channel)', () => {
  it("wires on('message') and starts the connection", async () => {
    const handlers: Record<string, (m: any) => void> = {}
    const connect = vi.fn(async () => {})
    const on = vi.fn((name: string, h: (m: any) => void) => {
      handlers[name] = h
      return () => {}
    })
    const send = vi.fn(async () => ({ messageId: 'om_x' }))
    const disconnect = vi.fn(async () => {})
    const fakeChannel = { on, connect, send, disconnect, getConnectionStatus: () => undefined } as unknown as LarkChannel
    const bot = new FeishuBot({
      appId: 'app', appSecret: 'sec', allowChats: [], groupOnly: false,
      createChannel: () => fakeChannel,
    })
    expect(bot.started).toBe(false)
    await bot.start()
    expect(connect).toHaveBeenCalled()
    expect(bot.started).toBe(true)
    expect(typeof handlers['message']).toBe('function')
    await bot.stop()
    expect(disconnect).toHaveBeenCalled()
    expect(bot.started).toBe(false)
  })

  it('routes a filtered message to onMessage and sends replies', async () => {
    const handlers: Record<string, (m: any) => void> = {}
    const fakeChannel = {
      on: (name: string, h: (m: any) => void) => { handlers[name] = h; return () => {} },
      connect: async () => {},
      send: vi.fn(async () => ({ messageId: 'om_x' })),
      disconnect: async () => {},
    } as unknown as LarkChannel
    const bot = new FeishuBot({
      appId: 'app', appSecret: 'sec', allowChats: ['oc_ok'], groupOnly: false,
      createChannel: () => fakeChannel,
    })
    const received: BridgeMessage[] = []
    bot.onMessage = (m) => received.push(m)
    await bot.start()

    // Message from an allowed chat is routed.
    handlers['message'](userTextMsg('oc_ok', 'hi'))
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ chatId: 'oc_ok', text: 'hi' })

    // Message from a non-allowed chat is dropped.
    handlers['message'](userTextMsg('oc_other', 'nope'))
    expect(received).toHaveLength(1)

    await bot.replyText('oc_ok', 'reply')
    expect(fakeChannel.send).toHaveBeenCalledWith('oc_ok', { text: 'reply' })

    await bot.stop()
  })
})

function userTextMsg(chatId: string, text: string): NormalizedMessage {
  return {
    messageId: 'om_' + chatId + Math.random().toString(36).slice(2),
    chatId,
    chatType: 'p2p',
    senderId: 'ou_1',
    content: text,
    rawContentType: 'text',
    resources: [],
    mentions: [],
    mentionAll: false,
    mentionedBot: false,
    createTime: Date.now(),
  }
}
describe('FeishuBot self-message filter', () => {
  it('drops messages sent by the bot itself', async () => {
    const handlers: Record<string, (m: any) => void> = {}
    const fakeChannel = {
      botIdentity: { openId: 'ou_bot', name: 'Bridge Bot' },
      on: (name: string, h: (m: any) => void) => { handlers[name] = h; return () => {} },
      connect: async () => {},
      send: vi.fn(async () => ({ messageId: 'om_x' })),
      disconnect: async () => {},
    } as unknown as LarkChannel
    const bot = new FeishuBot({
      appId: 'app', appSecret: 'test-only', allowChats: [], groupOnly: false,
      createChannel: () => fakeChannel,
    })
    const received: BridgeMessage[] = []
    bot.onMessage = (m) => received.push(m)
    await bot.start()
    const base = {
      messageId: 'om_1', chatId: 'oc_1', chatType: 'p2p' as const,
      content: 'hi', rawContentType: 'text', resources: [], mentions: [],
      mentionAll: false, mentionedBot: false, createTime: 0,
    }
    handlers['message']({ ...base, senderId: 'ou_bot' })
    expect(received).toHaveLength(0)
    handlers['message']({ ...base, messageId: 'om_2', senderId: 'ou_user' })
    expect(received).toHaveLength(1)
    await bot.stop()
  })
})
