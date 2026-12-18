# Feishu Bridge

App Plugin for [claude-react-web](https://github.com/your-org/claude-react-web) that bridges a
Feishu/Lark chat to a native Claude session. You message the bot in Feishu; your text is
forwarded into a native Claude session; the assistant's reply is sent back to the Feishu chat.

This is manifest v2 (in-process server half, plugin API `^2.7.0`). It needs the host's
`ctx.session.subscribe` outbound event stream (added in plugin API 2.6) and sidebar session
badges via `ctx.sessionBadges` (added in plugin API 2.7), so older hosts reject it as
`incompatible`.

## What it does

```
Feishu chat ─ text ─▶ bot.onMessage → Bridge (chat→session map) → sessions.send
                                                            │
Feishu chat ◀─ reply ─ bot.replyText ◀─ StreamRouter ◀─ ctx.session.subscribe events ──┘
```

- One configured **default session** serves every chat (or a per-chat mapping stored in the
  plugin's workspace storage).
- Inbound Feishu text is forwarded into that session; the session's outbound events are
  aggregated per turn into one reply and sent back to the originating chat.
- Replies are paired with pending chat messages **FIFO per session** (the host stream does not
  tag which send a result answers). Use a dedicated session for the bridge; results from turns
  the bridge did not trigger (for example web-UI messages in the same session) are ignored only
  when no pending bridge message exists, so a shared session can misattribute replies.
- Long replies are split into ≤4000-char messages.
- Bound sessions carry a **Feishu badge** on their sidebar session row (the
  configured default session on activation, plus every session a routed chat
  resolves to). Badges are ephemeral view state; per-chat mappings persisted in
  storage but never routed since the last reload are not marked until a chat
  hits them.
- The bound session must be **live** (not dormant). When the session is unloaded the
  subscription ends; the bridge re-subscribes on the next inbound message. If the session is not
  live at that moment the chat receives an error reply.

## Feishu Open Platform setup

1. Create an app at [Feishu Open Platform](https://open.feishu.cn/app) (or Lark).
2. Under **应用能力 / 机器人**, enable the bot capability.
3. Under **事件与回调 > 事件订阅**, select **长连接 (WebSocket)** mode and subscribe to the
   `im.message.receive_v1` event. (Long connection means no public webhook URL needed.)
4. Copy the app's **App ID** and **App Secret**.

## Configuration

In the claude-react-web plugin UI, set:

| Key | Meaning |
|---|---|
| `feishu.bridge.appId` | Your Feishu app ID |
| `feishu.bridge.appSecret` | Your Feishu app secret (stored in the plugin config file, plaintext) |
| `feishu.bridge.sessionId` | (optional) the native session to serve; defaults for every chat |
| `feishu.bridge.allowChats` | (optional) allow-list of chat IDs; empty = all |
| `feishu.bridge.groupOnly` | (optional) only respond in groups, and only when the bot is @mentioned |

## Install

This is a marketplace plugin (not an official claude-react-web bundled plugin). Install it via
the App Plugin Marketplace:

1. In claude-react-web, open **Plugins → Marketplace** and add this repository as a marketplace
   source (its `plugins/` subfolder holds the catalog).
2. Install `feishu.bridge`.
3. Configure `appId` / `appSecret` (and optionally a session id) and enable the plugin.
4. Run the `Feishu Bridge: Status` command to confirm it's connected.

Development install (no publish yet): clone this repo locally, then
`POST /api/app-plugins/install` with `{ source: { type: 'local', path: '<repo>/plugins/feishu.bridge' } }`
(or `npm test`).

## Permissions / security

- The plugin requests `sessions.read`, `sessions.send`, and `storage`. `sessions.read` covers
  reading coarse session metadata and subscribing to the session's outbound event stream.
- Credentials are read from the declared config (plaintext in the plugin's `config.json`); the
  plugin does not request `secrets.*`.
- This plugin does **not** gate tool-permission approvals (Bash / file writes) back through Feishu yet. Bridge
  to a session whose permission mode matches what you want Feishu to be able to trigger. Card-based
  approval is planned for v2.

## Scope / roadmap

- **Current:** bidirectional text; one default session (or per-chat mapping); allow-list +
  group-only filters; status command; long-reply splitting; FIFO reply pairing; error results
  surfaced to the chat.
- **Planned:** Feishu card-based tool-permission approval; image/file send+receive; streaming
  progress cards; slash commands; multi-user group identity; webhook (public) transport.

## Development

```bash
cd plugins/feishu.bridge
npm install
npm test       # vitest — no network, SDK stubbed
npm run build  # produces dist/service.mjs (self-contained ESM)
```

Tests live under `src/*.test.ts`; Feishu network interaction is replaced with injected fakes.
