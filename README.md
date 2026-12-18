# claude-react-web-plugins

Marketplace source of App Plugins for [claude-react-web](https://github.com/LoopGe/claude-react-web).

Plugin catalog lives under **`plugins/`** — to add it as a marketplace in claude-react-web,
just add this repository URL in the App Plugin Marketplace. The `plugins/` content subfolder
is auto-detected server-side, so no `subdir` is needed.

## Plugins

| Plugin | Description |
|---|---|
| [`feishu.bridge`](plugins/feishu.bridge/README.md) | Bridge a Feishu/Lark chat to a native Claude session (manifest v2, plugin API 2.7). |

## Layout

- `plugins/app-plugins-marketplace.json` — the marketplace catalog.
- `plugins/<plugin-id>/` — each plugin's directory, containing `crw-plugin.json` + a
  prebuilt `dist/service.mjs` (self-contained, no install/build on the host).

## Adding a plugin

Every plugin ships a `crw-plugin.json` (manifest) + prebuilt ESM `dist/service.mjs` in its
own subdirectory under `plugins/`. The catalog lists each one; install from the claude-react-web
App Plugin Marketplace UI.

New plugins are built against the host App Plugin API. `feishu.bridge` requires the host `ctx.session.subscribe` outbound session event stream and `ctx.sessionBadges` sidebar badges (plugin API 2.7).