# Feishu Bridge

App Plugin for [claude-react-web](https://github.com/your-org/claude-react-web) that bridges a
Feishu/Lark chat to a native Claude session. You message the bot in Feishu; your text is
forwarded into a native Claude session; Claude's reply is sent back to the Feishu chat.

This is **v1**: bidirectional plain text only. It requires the host's `sessions.subscribe`
framework ability (the "session outbound subscription" feature), so it needs a claude-react-web
host that ships it.

## What it does

```
Feishu chat ─ text ─▶ bot.onMessage → Bridge.route (chat→session map) → sessions.send
                                                            │
Feishu chat ◀─ reply ─ bot.replyText ── StreamRouter aggregator ◀─ sessions.event ◀──┘
```

- One configured **default session** serves every chat (or a per-chat mapping stored in the
  plugin's workspace storage).
- Inbound Feishu text is sent into that session; the session's outbound events are aggregated
  into a final reply and returned to the originating chat.
- Long replies are split into ≤4000-char messages.

## Feishu Open Platform setup

1. Create an app at [Feishu Open Platform](https://open.feishu.cn/app) (or Lark .
2. Under **应用能力 / 机器人**, enable the bot capability.
3. Under **事件与回调 > 事件订阅**, select **长连接 (WebSocket)** mode and subscribe to the
   `im.message.receive_v1` event. (Long connection means no public webhook URL needed.)
4. Copy the app's **App ID** and **App Secret**.

## Configuration

In the claude-react-web plugin UI, set:

| Key | Meaning |
|---|---|
| `feishu.bridge.appId` | Your Feishu app ID |
| `feishu.bridge.appSecret` | Your Feishu app secret |
| `feishu.bridge.sessionId` | (optional) the native session to serve; defaults for every chat |
| `feishu.bridge.allowChats` | (optional) allow-list of chat IDs; empty = all |
| `feishu.bridge.groupOnly` | (optional) only respond in groups, and only when the bot is @mentioned |

## Install

Because this is a marketplace plugin (not an official claude-react-web plugin), install it via
the App Plugin Marketplace:

1. In claude-react-web, open **App Plugins → Marketplace** and add this repository as a
   marketplace source (its root has an `app-plugins-marketplace.json` catalog).
2. Install `feishu.bridge`.
3. Configure `appId` / `appSecret` and enable the plugin.
4. Run the `Feishu Bridge: Status` command to confirm it's connected.

Development install (no publish yet): clone this repo locally, then
`POST /api/app-plugins/install` with `{ source: { type: 'local', path: '<repo>/feishu.bridge' } }`
(or `npm test`).

## Permissions / security

- The plugin requests `sessions.read`, `sessions.send`, `storage`, `secrets.read`,
  `secrets.write`. Credentials are read from the declared config (not stored in secrets in v1).
- v1 does **not** gate tool-permission approvals (Bash / file writes) back through Feishu. Bridge
  to a session whose permission mode matches what you want Feishu to be able to trigger. Card-based
  approval is planned for v2.

## Scope (v1) / roadmap (v2)

- **v1 (this):** bidirectional text; one default session (or per-chat mapping); allow-list +
  group-only filters; status command; long-reply splitting.
- **v2 (planned):** Feishu card-based tool-permission approval; image/file send+receive;
  streaming progress cards; slash commands; multi-user group identity; webhook (public) transport.

## Development

```bash
cd feishu.bridge
npm install
npm test       # vitest — no network, SDK stubbed
npm run build  # produces dist/service.mjs (self-contained ESM)
```

Tests live under `src/*.test.ts`; Feishu network interaction is replaced with injected fakes.