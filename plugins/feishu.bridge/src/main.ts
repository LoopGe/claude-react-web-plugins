import { FeishuBot, type BridgeMessage } from './bot.js'
import { Bridge } from './bridge.js'
import { StreamRouter, chunkText, type BridgeSessionEvent, type SessionSubscribeResult } from './stream.js'
import { statusText } from './status.js'

/** Subset of the host's App Plugin `ctx` this plugin uses. Declared locally so
 *  the plugin repo stays independent of the host's type package. */
export interface FeishuPluginContext {
  config: { get(): Promise<Record<string, unknown>> }
  storage: {
    get(scope: 'workspace', key: string): Promise<{ value: unknown } | { found: false }>
    set(scope: 'workspace', key: string, value: unknown): Promise<unknown>
  }
  session: {
    send(sessionId: string, text: string): Promise<void>
    subscribe(
      sessionId: string,
      onEvent: (event: BridgeSessionEvent) => void,
    ): SessionSubscribeResult
  }
  sessionBadges: {
    set(badgeId: string, sessionId: string): void
    clear(badgeId: string, sessionId?: string): void
  }
  commands: {
    register(commandId: string, handler: (context: { invocationId: string }) => unknown): void
  }
  effect(execute: () => () => void | Promise<void>, label?: string): () => void
  log: {
    info(message: string): void
    warn(message: string): void
    error(message: string): void
    debug(message: string): void
  }
  signal: AbortSignal
}

interface PluginConfig {
  appId?: string
  appSecret?: string
  allowChats?: string[]
  groupOnly?: boolean
  sessionId?: string
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}
function asStrArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}
function readConfig(configuration: Record<string, unknown>): PluginConfig {
  return {
    appId: asString(configuration['feishu.bridge.appId']),
    appSecret: asString(configuration['feishu.bridge.appSecret']),
    allowChats: asStrArray(configuration['feishu.bridge.allowChats']),
    groupOnly: configuration['feishu.bridge.groupOnly'] === true,
    sessionId: asString(configuration['feishu.bridge.sessionId']),
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

interface BotOpts {
  appId: string
  appSecret: string
  allowChats: string[]
  groupOnly: boolean
}
type BotFactory = (opts: BotOpts) => FeishuBot

export interface FeishuPluginOptions {
  /** Injectable for tests; defaults to a real FeishuBot. */
  createBot?: BotFactory
}

export interface FeishuPluginModule {
  activate(ctx: FeishuPluginContext): Promise<void>
  deactivate(): Promise<void> | void
}

/** Build the plugin module. `activate(ctx)` reads the declared config, wires
 *  bot → bridge → stream, registers the status command, and starts the Feishu
 *  long connection when appId/appSecret are present. */
export function createPlugin(options: FeishuPluginOptions = {}): FeishuPluginModule {
  const makeBot: BotFactory = options.createBot ?? ((opts: BotOpts) => new FeishuBot(opts))
  let active: { dispose: () => Promise<void> } | null = null

  return {
    activate: async (ctx) => {
      const config = readConfig(await ctx.config.get())
      const appConfigured = Boolean(config.appId && config.appSecret)

      const bot = makeBot({
        appId: config.appId ?? '',
        appSecret: config.appSecret ?? '',
        allowChats: config.allowChats ?? [],
        groupOnly: config.groupOnly ?? false,
      })
      const bridge = new Bridge({ storage: ctx.storage, session: ctx.session }, config.sessionId)

      const replySafe = (chatId: string, text: string): void => {
        for (const chunk of chunkText(text)) {
          void bot.replyText(chatId, chunk).catch(() => { /* chat unreachable; nothing else to do */ })
        }
      }
      const stream = new StreamRouter({
        subscribe: (sessionId, onEvent) => ctx.session.subscribe(sessionId, onEvent),
        onReply: replySafe,
      })
      // Mark the configured default session as Feishu-bound (the badge follows
      // every chat falling back to it; routed per-chat mappings mark theirs below).
      if (config.sessionId) ctx.sessionBadges.set('feishu', config.sessionId)

      let disposed = false
      const dispose = async (): Promise<void> => {
        if (disposed) return
        disposed = true
        stream.dispose()
        await bot.stop().catch(() => { /* best-effort teardown */ })
      }

      const forwardFailed = (err: unknown): string =>
        `Bridge error: could not forward the message: ${errorMessage(err)}`

      // Inbound messages are handled one at a time so the per-session reply
      // queue stays in the same order as the session's own turn queue.
      const handleInbound = async (m: BridgeMessage): Promise<void> => {
        const resolved = await bridge.resolveSession(m.chatId)
        if ('error' in resolved) {
          replySafe(m.chatId, resolved.error)
          return
        }
        ctx.sessionBadges.set('feishu', resolved.sessionId)
        const attached = stream.attach(resolved.sessionId)
        if (!attached.ok) {
          replySafe(m.chatId, `Bridge error: ${attached.error}`)
          return
        }
        stream.enqueue(resolved.sessionId, m.chatId)
        try {
          await bridge.send(resolved.sessionId, m.text)
        } catch (err) {
          stream.cancelEnqueue(resolved.sessionId, m.chatId)
          replySafe(m.chatId, forwardFailed(err))
        }
      }
      let inbound: Promise<void> = Promise.resolve()
      bot.onMessage = (m): void => {
        inbound = inbound.then(async () => {
          try {
            await handleInbound(m)
          } catch (err) {
            replySafe(m.chatId, forwardFailed(err))
          }
        })
      }

      active = { dispose }
      ctx.effect(() => () => dispose(), 'feishu-bridge')

      ctx.commands.register('status', (context) => ({
        type: 'notification',
        invocationId: context.invocationId,
        level: 'info',
        title: 'Feishu Bridge',
        content: { kind: 'text', text: statusText({ connected: bot.started, appConfigured }) },
      }))

      if (appConfigured) {
        await bot.start().catch((err) => {
          ctx.log.warn(`Feishu bot failed to start: ${errorMessage(err)}`)
        })
      }
    },

    deactivate: async () => {
      const current = active
      active = null
      await current?.dispose()
    },
  }
}

export default createPlugin()
