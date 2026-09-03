/** Human-readable bot status for the `feishu.bridge.status` command. */
export function statusText(state: { connected: boolean; appConfigured: boolean }): string {
  if (!state.appConfigured) return 'Feishu Bridge is not configured. Set appId/appSecret in plugin config.'
  if (state.connected) return 'Feishu Bridge is connected and listening.'
  return 'Feishu Bridge is configured but the bot is stopped.'
}