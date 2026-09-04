import readline from 'node:readline'

/** Inbound handlers the host drives on the plugin subprocess. `executeCommand`
 *  receives `{ invocationId, commandId, context }`; `sessions.event` is an
 *  inbound NOTIFICATION (the host pushes outbound session events). */
export interface PluginHandlers {
  activate?: (params: any) => Promise<any>
  executeCommand?: (params: any) => Promise<any>
  deactivate?: (params: any) => Promise<any>
  onSessionEvent: (params: any) => void
}

/** Pure dispatch: route one inbound JSON-RPC message. Kept separate from the
 *  stdio loop so tests exercise the same notification path the real child
 *  uses. */
export function dispatchInbound(msg: any, handlers: PluginHandlers): void {
  if (!msg || typeof msg !== 'object') return
  if ('method' in msg && msg.method === 'sessions.event') {
    handlers.onSessionEvent(msg.params)
  }
}

/** Host-facing call surface returned by the runtime. */
export interface RpcPlug {
  callHost: (method: string, params?: any) => Promise<any>
}

/** Wire the stdio JSON-RPC loop (pattern from claude-react-web's
 *  fixtures/app-plugins/_lib/runtime.mjs): read newline-delimited JSON-RPC
 *  from stdin, respond to requests, dispatch notifications via
 *  dispatchInbound, and expose callHost for plugin→host calls. */
export function setupRuntime(handlers: PluginHandlers): RpcPlug {
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  let nextId = 1
  const rl = readline.createInterface({ input: process.stdin })
  const send = (msg: unknown): void => { process.stdout.write(JSON.stringify(msg) + '\n') }
  const callHost = (method: string, params?: any): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      send({ jsonrpc: '2.0', id, method, params })
    })
  rl.on('line', (line) => {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    // Response to one of our host calls.
    if ('id' in msg && ('result' in msg || 'error' in msg)) {
      const p = pending.get(msg.id)
      if (!p) return
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
      return
    }
    // Inbound request/notification from the host.
    if ('method' in msg) {
      // Notification (no id): dispatch, never respond.
      if (!('id' in msg)) {
        dispatchInbound(msg, handlers)
        return
      }
      const handler = (handlers as any)[msg.method]
      Promise.resolve(handler ? handler(msg.params) : undefined).then(
        (result) => send({ jsonrpc: '2.0', id: msg.id, result: result ?? null }),
        (err: Error) =>
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err.message } }),
      )
    }
  })
  ;(globalThis as unknown as { __callHost?: RpcPlug['callHost'] }).__callHost = callHost
  return { callHost }
}