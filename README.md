# browser-bridge

**[English](README.md)** · **[简体中文](README.zh-CN.md)**

**Drive the Chrome you already logged into** — from any MCP agent (Antigravity, Claude Code, Codex CLI, Cursor, etc.), without `--remote-debugging-port` and without Chrome's repeated *"Allow remote debugging?"* popup.

![macOS](https://img.shields.io/badge/macOS-Chrome-4285F4?logo=googlechrome&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-20+-339933?logo=nodedotjs&logoColor=white)
![MV3](https://img.shields.io/badge/Extension-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-stdio-000000)
![License](https://img.shields.io/badge/License-MIT-yellow)

Chrome 136+ blocks `--remote-debugging-port` on the default user-data-dir, and Chrome 144+'s `chrome://inspect/#remote-debugging` prompts **"Allow remote debugging?"** on reconnects. `browser-bridge` connects through an **MV3 extension + native messaging host (`com.boost.browser_bridge`)**, reusing your daily Chrome profile with zero Allow popups.

## Highlights

- **Daily Chrome, zero Allow popups** — reuse existing logins without enabling remote debugging
- **Per-session `Agent Browser` tab groups** — each MCP session automatically gets an isolated `Agent Browser · <id>` group and owns only its own tabs
- **Spring + Bézier pointer** — minimal monochrome pointer with cubic-Bézier glide, click ripple, Shadow DOM isolation, and automatic hide during screenshots
- **Background CDP diagnostics** — `Runtime` + `Network` on agent tabs (console with stacks, request list, headers + truncated body, TTFB/FCP/LCP, computed styles) without opening DevTools
- **True CDP input & safe clicks** — `click`, `hover`, and `press` (including chords like `Meta+a`, `Escape`, `Tab`) use real CDP events with DOM fallback; `snapshot` flags logout/delete actions as `destructive`
- **Anti-bot origin guard** — skips `chrome.debugger` on `tiktok.com` / `tiktokshop.com` / `bytedance.com` and falls back to DOM-safe `page_info` / `fetch_json` / `captureVisibleTab`
- **Direct MCP image screenshots** — `screenshot` returns both file metadata and an MCP `image` content block

## Architecture

```mermaid
flowchart LR
  A1[Agent session A] -->|stdio| M1[mcp/server.mjs]
  A2[Agent session B] -->|stdio| M2[mcp/server.mjs]
  M1 -->|client| HUB[shared daily broker]
  M2 -->|client| HUB
  HUB -->|unix socket| H[native host]
  H -->|native messaging| E[MV3 extension]
  E --> T[per-session Agent Browser group]
  T --> C[Your daily Chrome]
  E -->|chrome.debugger| D[CDP Runtime + Network]
```

Daily Chrome runs **one shared broker per machine** (`run/daily.sock`). Multiple MCP clients (Antigravity, Claude Code, Codex CLI, etc.) multiplex through the same hub while keeping per-session tab ownership and per-tab write serialization.

## Install

```bash
chmod +x host/native-host.sh scripts/*.sh
node scripts/install-host.mjs
```

Then in Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → choose the `extension/` folder (or click **Reload** if upgrading from an older unpacked build)

The extension ID is pinned to `eljkchjmlpfpbobncnnimgfijfcehdja` via `extension/key.pem`, bound to native host `com.boost.browser_bridge`.

### Configure in any MCP client

Point your MCP client (Antigravity, Claude Code, Codex CLI, Cursor, etc.) at `scripts/run-mcp.sh`:

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "/absolute/path/to/repo/scripts/run-mcp.sh",
      "env": {
        "BROWSER_BRIDGE_TARGET": "daily"
      }
    }
  }
}
```

Each MCP process automatically receives a unique session ID unless `BROWSER_BRIDGE_SESSION_ID` (or `MCP_SESSION_ID` / `CLAUDE_SESSION_ID` / `CODEX_SESSION_ID`) is explicitly provided.

## Tools

| Category | Tools |
|------|------|
| Tabs & control | `status` `list_tabs` `new_tab` `close_tab` `snapshot` `click` `fill` `hover` `scroll` `select_option` `press` `evaluate` `run_parallel` |
| Wait & viewport | `wait_for` (`networkIdle` / `consolePattern` / `selector` / `uid`) `emulate` (`iphone` / `pixel` / `390x844x3,mobile,touch` / `reset`) `screenshot` |
| Diagnostics | `console` `get_console_message` `network` `get_network_request` `performance` `css_styles` |
| Safe / anti-bot helpers | `page_info` `fetch_json` `debugger_detach_all` `probes_unregister` `audit_log` |

## Tests

```bash
node --test tests/test-*.mjs            # isolated unit/regression tests; does not touch daily Chrome
node tests/test-framing.mjs
node tests/prove-singleton-broker.mjs
node tests/prove-session-groups.mjs
node tests/prove-daily-socket.mjs
```

## License

MIT. `extension/key.pem` pins the unpacked extension ID for local native messaging and is not a cloud credential.
