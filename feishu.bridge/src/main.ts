import { setupRuntime, type PluginHandlers } from './runtime.js'

/** Build the plugin's handler set. Exported separately from the process entry
 *  so tests can exercise the handlers without subbing the stdio loop. */
export function createPlugin(): PluginHandlers {
  return {
    activate: async () => ({ ok: true }),
    executeCommand: async () => ({ kind: 'message', title: 'Feishu Bridge not configured' }),
    deactivate: async () => ({ ok: true }),
    onSessionEvent: () => { /* wired in Task 10 */ },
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