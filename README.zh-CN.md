# browser-bridge

**[English](README.md)** · **[简体中文](README.zh-CN.md)**

**免弹窗直连你已登录的日常 Chrome** —— 适用于任意支持 MCP 的 Agent（Antigravity、Claude Code、Codex CLI、Cursor 等），无需 `--remote-debugging-port`，彻底告别 Chrome 的 *"Allow remote debugging?"* 弹窗。

![macOS](https://img.shields.io/badge/macOS-Chrome-4285F4?logo=googlechrome&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-20+-339933?logo=nodedotjs&logoColor=white)
![MV3](https://img.shields.io/badge/Extension-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-stdio-000000)
![License](https://img.shields.io/badge/License-MIT-yellow)

Chrome 136+ 默认配置目录屏蔽了 `--remote-debugging-port`，Chrome 144+ 的 `chrome://inspect/#remote-debugging` 每次重连都会弹出 **"Allow remote debugging?"**。`browser-bridge` 采用 **MV3 扩展 + Native Messaging Host (`com.boost.browser_bridge`)** 架构，直接复用日常 Chrome 登录态且不触发任何远程调试授权弹窗。

## 核心特性

- **复用日常 Chrome，零 Allow 弹窗**：直接使用已登录的内部后台、邮箱与业务站点
- **多 Agent 自动会话隔离**：每个 MCP 会话自动生成独立 ID 并归入专属 `Agent Browser · <id>` 标签组，互不干扰、不碰用户其他标签页
- **物理弹簧 + 贝塞尔弧线指针**：极简黑白/银灰现代矢量指针 + 点击涟漪，封装在 Shadow DOM 内防样式污染，截图时自动隐藏
- **后台 CDP 诊断**：静默采集 `console`（含调用栈）、`network`（含请求头与响应体）、`performance`（TTFB/FCP/LCP）、`css_styles`，不弹出 DevTools 面板
- **真 CDP 键鼠与防误点护栏**：`click`、`hover`、`press`（支持 `Escape`/`Tab`/`Meta+a` 等组合键）优先走真 CDP 输入并支持 DOM 降级；`snapshot` 自动标记登出/删除类按钮为 `destructive`
- **反爬站点避让**：对 `tiktok.com` / `tiktokshop.com` / `bytedance.com` 自动跳过 `chrome.debugger`，改用无 debugger 的 `page_info` / `fetch_json` / `captureVisibleTab`
- **截图直返图片**：`screenshot` 落盘同时在 MCP 结果中直接返回 `image/png` 图像块

## 安装与配置

```bash
chmod +x host/native-host.sh scripts/*.sh
node scripts/install-host.mjs
```

在 Chrome 中加载扩展：

1. 打开 `chrome://extensions`
2. 开启 **开发者模式**
3. 点击 **加载已解压的扩展程序** → 选择仓库内的 `extension/` 目录（如果已装过旧版，直接点 **重新加载** 即可）

### 接入任意 MCP 客户端

在 Antigravity / Claude Code / Codex CLI / Cursor 的 MCP 配置中指向 `scripts/run-mcp.sh`：

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "/绝对路径/scripts/run-mcp.sh",
      "env": {
        "BROWSER_BRIDGE_TARGET": "daily"
      }
    }
  }
}
```

## 运行测试

```bash
node --test tests/test-*.mjs
node tests/test-framing.mjs
node tests/prove-singleton-broker.mjs
node tests/prove-session-groups.mjs
node tests/prove-daily-socket.mjs
```

## 开源协议

MIT。`extension/key.pem` 仅用于在本地固定未打包扩展 ID（供 Native Messaging 白名单匹配），并非任何云端凭据。
