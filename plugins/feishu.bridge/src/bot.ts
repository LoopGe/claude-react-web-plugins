import { createLarkChannel, type LarkChannel, type NormalizedMessage } from '@larksuiteoapi/node-sdk'

/** Bridge-relevant subset of a received Feishu message, decoupled from the
 *  SDK's NormalizedMessage so the rest of the plugin doesn't depend on it. */
export interface BridgeMessage {
  messageId: string
  chatId: string
  chatType: 'p2p' | 'group' | 'topic' | string
  senderId: string
  senderName?: string
  text: string
  mentionedBot: boolean
}

/** Translate an SDK NormalizedMessage (already normalized by the Channel)
 *  into our BridgeMessage shape. Pure — exported for tests. */
export function normalizeMessage(raw: NormalizedMessage): BridgeMessage {
  return {
    messageId: raw.messageId,
    chatId: raw.chatId,
    chatType: raw.chatType,
    senderId: raw.senderId,
    senderName: raw.senderName,
    text: raw.content ?? '',
    mentionedBot: raw.mentionAll || raw.mentionedBot,
  }
}

/** Scope filter: allow-list of chat ids + group-only gate. groupOnly rejects
 *  p2p chats and requires the bot to be mentioned. Pure — exported for tests. */
export function isAllowed(
  chatId: string,
  allowChats: string[],
  groupOnly: boolean,
  m: Pick<BridgeMessage, 'chatType' | 'mentionedBot'>,
): boolean {
  if (allowChats.length > 0 && !allowChats.includes(chatId)) return false
  if (groupOnly && (m.chatType === 'p2p' || !m.mentionedBot)) return false
  return true
}

/** Feishu long-connection bot built on the SDK's high-level Channel API. The
 *  Channel handles transport (WebSocket), message normalization, and outbound
 *  send. `createChannel` is injectable so tests never touch the network. */
export class FeishuBot {
  onMessage?: (m: BridgeMessage) => void
  private channel: LarkChannel | null = null

  constructor(
    private readonly opts: {
      appId: string
      appSecret: string
      allowChats: string[]
      groupOnly: boolean
      createChannel?: (o: { appId: string; appSecret: string }) => LarkChannel
    },
  ) {}

  get started(): boolean {
    return this.channel !== null
  }

  async start(): Promise<void> {
    const create = this.opts.createChannel ?? createLarkChannel
    const channel = create({ appId: this.opts.appId, appSecret: this.opts.appSecret })
    channel.on('message', (raw) => {
      // Never answer the bot's own messages (some tenants echo them back).
      const botOpenId = channel.botIdentity?.openId
      if (botOpenId !== undefined && raw.senderId === botOpenId) return
      const m = normalizeMessage(raw)
      if (!isAllowed(m.chatId, this.opts.allowChats, this.opts.groupOnly, m)) return
      this.onMessage?.(m)
    })
    await channel.connect()
    this.channel = channel
  }

  async stop(): Promise<void> {
    if (this.channel) {
      try {
        await this.channel.disconnect()
      } catch {
        /* best-effort teardown */
      }
      this.channel = null
    }
  }

  /** Reply plain text into a chat. Throws if not started. */
  async replyText(chatId: string, text: string): Promise<void> {
    if (!this.channel) throw new Error('Feishu bot is not started')
    await this.channel.send(chatId, { text })
  }
}