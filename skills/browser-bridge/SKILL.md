---
name: browser-bridge
description: >
  Drive the user's daily Google Chrome through browser-bridge
  (MV3 extension + native messaging, no --remote-debugging-port, no Allow popups).
  Primary UI acceptance path; chrome-devtools MCP is fallback only.
  Never drag windows or steal focus.
  Triggers: browser-bridge, daily Chrome, native messaging browser,
  multi-tab verify, Agent Browser tab group.
---

# browser-bridge

Use MCP tools on server `browser-bridge`. This attaches to **daily Google Chrome** via the unpacked MV3 extension and native host `com.boost.browser_bridge` without triggering Chrome's *"Allow remote debugging?"* popup.

## Rules

- Each MCP session automatically gets an isolated `Agent Browser · <short-id>` tab group. Never touch the user's existing tabs or another session's group.
- Phone UX: `emulate({ tabId, viewport: "iphone" })`. `emulate({ tabId, viewport: "reset" })` restores desktop metrics, touch emulation, and User-Agent. Never drag or resize OS windows.
- `snapshot` runs in a single atomic pass, clears stale uids, and caps at ~250 interactive nodes (in-viewport first).
- The monochrome spring/Bézier pointer is automatically hidden during `screenshot`, and `screenshot` returns both file metadata and an MCP image block.
- Never click `destructive` controls (logout / 退出登录 / delete / 解除连接) unless the user asked and `confirmDestructive: true` is passed.
- On `tiktok.com` / `tiktokshop.com` / `bytedance.com`, `chrome.debugger` is never attached; use `page_info` and `fetch_json` instead of `evaluate`.

## Standard Flow

1. `status` — verify `connected`, `mode=daily`, and this session's `tabGroup`.
2. `new_tab` — open target URL (waits for network idle by default).
3. `snapshot` — get current interactive `uid`s.
4. `click` / `fill` / `hover` / `scroll` / `select_option` / `press` / `evaluate`.
5. `screenshot` — capture visual evidence (pointer auto-hidden, returns image directly).
6. `console` / `network` — silently inspect errors and failed requests without opening DevTools.
7. `close_tab` — clean up scratch tabs when finished.
