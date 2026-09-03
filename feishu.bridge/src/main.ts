import { FeishuBot } from './bot.js'
import { Bridge } from './bridge.js'
import { StreamRouter, chunkText } from './stream.js'
import { statusText } from './status.js'
import { setupRuntime, type PluginHandlers } from './runtime.js'

/** Plugin-originated config (the host's config.get result, keyed by the
 *  manifest property keys). */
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

type HostCall = (method: string, params?: any) => Promise<any>

interface BotOpts {
  appId: string
  appSecret: string
  allowChats: string[]
  groupOnly: boolean
}
type BotFactory = (opts: BotOpts) => FeishuBot

function globalCallHost(): HostCall {
  const g = globalThis as unknown as { __callHost?: HostCall }
  if (!g.__callHost) return async () => { throw new Error('host not connected') }
  return g.__callHost
}

export interface FeishuPluginOptions {
  /** Injectable for tests; defaults to the child runtime's global __callHost. */
  callHost?: HostCall
  /** Injectable for tests; defaults to a real FeishuBot. */
  createBot?: (opts: { appId: string; appSecret: string; allowChats: string[]; groupOnly: boolean }) => FeishuBot
}

/** Build the plugin's handler set. `activate' reads the declared config,
 *  wires bot → bridge → stream, and starts the Feishu long connection when
 *  appId/appSecret are present. */
export function createPlugin(options: FeishuPluginOptions = {}): PluginHandlers {
  const callHost = options.callHost ?? globalCallHost()
  const makeBot: BotFactory = options.createBot ?? ((opts: BotOpts) => new FeishuBot(opts))
  let state: { bot: FeishuBot; bridge: Bridge; stream: StreamRouter } | null = null
  let appConfigured = false

  return {
    activate: async (params) => {
      const raw = (params && typeof params === 'object' && (params as { configuration?: unknown }).configuration) ??
        {}
      const config = readConfig(raw as Record<string, unknown>)
      appConfigured = Boolean(config.appId && config.appSecret)

      const bot = makeBot({
        appId: config.appId ?? '',
        appSecret: config.appSecret ?? '',
        allowChats: config.allowChats ?? [],
        groupOnly: config.groupOnly ?? false,
      })
      const bridge = new Bridge(callHost, config.sessionId)
      const stream = new StreamRouter(callHost, {
        onReply: (text) => {
          const chatId = stream.chatId
          if (!chatId) return
          for (const chunk of chunkText(text)) {
            void bot.replyText(chatId, chunk).catch(() => {})
          }
        },
      })
      bot.onMessage = (m): void => {
        void bridge.route(m).then((res) => {
          if ('error' in res) {
            void bot.replyText(m.chatId, res.error).catch(() => {})
            return
          }
          stream.chatId = m.chatId
          void stream.attach(res.sessionId)
        })
      }
      state = { bot, bridge, stream }

      if (appConfigured) {
        await bot.start().catch(() => { /* keep plugin active; surfaced via status */ })
      }
      return { ok: true }
    },

    executeCommand: async (params) => {
      const { invocationId, commandId } = (params ?? {}) as { invocationId?: string; commandId?: string }
      if (commandId === 'feishu.bridge.status') {
        return {
          type: 'notification',
          invocationId: invocationId ?? '',
          level: 'info',
          title: 'Feishu Bridge',
          content: { kind: 'text', text: statusText({ connected: !!state?.bot?.started, appConfigured }) },
        }
      }
      return {
        type: 'notification',
        invocationId: invocationId ?? '',
        level: 'warn',
        content: { kind: 'text', text: `Unknown command: ${commandId}` },
      }
    },

    deactivate: async () => {
      if (state?.bot) await state.bot.stop().catch(() => {})
      if (state?.stream) await state.stream.detach().catch(() => {})
      state = null
      return { ok: true }
    },

    onSessionEvent: (params) => {
      state?.stream.handleSessionEvent(params)
    },
  }
}

/** Process entry: start the stdio JSON-RPC loop when spawned by the host (not
 *  when imported under vitest, which sets NODE_ENV=test). */
export function main(): void {
  if (process.env.NODE_ENV !== 'test') {
    setupRuntime(createPlugin())
  }
}

main()