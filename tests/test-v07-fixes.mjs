import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Broker } from "../lib/broker.mjs";
import { BrokerClient } from "../lib/broker-client.mjs";
import { startMcpServer } from "../lib/mcp-client.mjs";
import { sessionGroupTitle, isAgentGroupTitle } from "../lib/session-id.mjs";
import { HOST_NAME } from "../lib/paths.mjs";

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bb-v07-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function fakeExtension(socketPath, handler) {
  const sock = net.connect(socketPath);
  await new Promise((resolve, reject) => {
    sock.once("connect", resolve);
    sock.once("error", reject);
  });
  sock.setEncoding("utf8");
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      const res = handler(msg);
      if (res) sock.write(JSON.stringify(res) + "\n");
    }
  });
  sock.write(JSON.stringify({ type: "ready", extensionId: "test-ext" }) + "\n");
  return sock;
}

test("rebrand metadata: host name, tab group prefix, manifest permissions and removed dead probes", () => {
  assert.equal(HOST_NAME, "com.boost.browser_bridge");
  assert.equal(sessionGroupTitle("abc123456"), "Agent Browser · 123456");
  assert.equal(isAgentGroupTitle("Agent Browser · 123456"), true);
  assert.equal(isAgentGroupTitle("Grok Browser · 123456"), false);

  const manifest = JSON.parse(
    fs.readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8")
  );
  assert.equal(manifest.name, "Browser Bridge");
  assert.equal(manifest.version, "0.7.0");
  assert.ok(!manifest.permissions.includes("webRequest"), "webRequest dead permission must be removed");
  assert.equal(fs.existsSync(new URL("../extension/probe-main.js", import.meta.url)), false);
  assert.equal(fs.existsSync(new URL("../extension/probe-bridge.js", import.meta.url)), false);
});

test("multi-agent auto session isolation: two MCP processes without session env get distinct tab groups", async (t) => {
  const dir = sandbox(t);
  const socketPath = path.join(dir, "daily.sock");
  const hub = new Broker({ socketPath });
  await hub.start();
  const ext = await fakeExtension(socketPath, (msg) => ({ id: msg.id, result: [] }));

  const cleanEnv = {
    BROWSER_BRIDGE_TARGET: "daily",
    BROWSER_BRIDGE_DAILY_SOCKET: socketPath,
    BROWSER_BRIDGE_SESSION_ID: "",
    MCP_SESSION_ID: "",
    CLAUDE_SESSION_ID: "",
    CODEX_SESSION_ID: "",
    GROK_SESSION_ID: "",
  };
  const a = startMcpServer(cleanEnv);
  const b = startMcpServer(cleanEnv);
  t.after(async () => {
    await a.close();
    await b.close();
    ext.destroy();
    hub.close();
  });

  await a.request("initialize", { capabilities: {} });
  await b.request("initialize", { capabilities: {} });
  a.notify("notifications/initialized");
  b.notify("notifications/initialized");

  const sa = await a.callTool("status");
  const sb = await b.callTool("status");
  assert.equal(sa.hostName, "com.boost.browser_bridge");
  assert.notEqual(sa.sessionId, "local");
  assert.notEqual(sb.sessionId, "local");
  assert.notEqual(sa.sessionId, sb.sessionId);
  assert.notEqual(sa.tabGroup, sb.tabGroup);
  assert.match(sa.tabGroup, /^Agent Browser · [a-z0-9]{6}$/);
  assert.match(sb.tabGroup, /^Agent Browser · [a-z0-9]{6}$/);
});

test("screenshot returns MCP image block, sanitizes fileName, and handles null pngBase64 without crashing", async (t) => {
  const dir = sandbox(t);
  const socketPath = path.join(dir, "daily.sock");
  const shotsDir = path.join(dir, "shots");
  const hub = new Broker({ socketPath });
  await hub.start();
  const tinyPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64"
  ).toString("base64");

  const ext = await fakeExtension(socketPath, (msg) => {
    if (msg.method === "tabs.screenshot") {
      if (msg.params.tabId === 101) {
        return {
          id: msg.id,
          result: { pngBase64: null, skipped: true, cdpDenied: true, reason: "background denied tab" },
        };
      }
      return { id: msg.id, result: { pngBase64: tinyPng, via: "cdp" } };
    }
    return { id: msg.id, result: { ok: true } };
  });

  const mcp = startMcpServer({
    BROWSER_BRIDGE_TARGET: "daily",
    BROWSER_BRIDGE_DAILY_SOCKET: socketPath,
    BROWSER_BRIDGE_SCREENSHOTS_DIR: shotsDir,
  });
  t.after(async () => {
    await mcp.close();
    ext.destroy();
    hub.close();
  });

  await mcp.request("initialize", { capabilities: {} });
  mcp.notify("notifications/initialized");

  // 1. Null pngBase64 must return graceful skipped payload without TypeError crash
  const skipped = await mcp.callTool("screenshot", { tabId: 101, wait: false });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.cdpDenied, true);

  // 2. Normal screenshot returns both JSON text and MCP image block, and strips path traversal
  const raw = await mcp.request("tools/call", {
    name: "screenshot",
    arguments: { tabId: 102, fileName: "../../evil.png", wait: false },
  });
  assert.equal(raw.content.length, 2);
  assert.equal(raw.content[0].type, "text");
  assert.equal(raw.content[1].type, "image");
  assert.equal(raw.content[1].mimeType, "image/png");
  assert.equal(raw.content[1].data, tinyPng);

  const meta = JSON.parse(raw.content[0].text);
  assert.equal(path.dirname(meta.filePath), shotsDir);
  assert.equal(path.basename(meta.filePath), "evil.png");
  assert.ok(fs.existsSync(meta.filePath));
});

test("broker serializes tabs.emulate and tabs.snapshot and honors custom timeoutMs", async (t) => {
  const dir = sandbox(t);
  const socketPath = path.join(dir, "daily.sock");
  const hub = new Broker({ socketPath });
  await hub.start();

  const received = [];
  const ext = await fakeExtension(socketPath, (msg) => {
    received.push(msg);
    if (msg.method === "tabs.wait") return null; // let broker timeout trigger
    return null;
  });

  const client = new BrokerClient({ socketPath });
  t.after(() => {
    client.close();
    ext.destroy();
    hub.close();
  });

  await client.connect();
  await client.waitReady(1000);

  // tabs.emulate must block subsequent tabs.snapshot on the same tab until reply
  const p1 = client.request("tabs.emulate", { tabId: 5, viewport: "iphone" }, 5000);
  const p2 = client.request("tabs.snapshot", { tabId: 5 }, 5000);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(received.length, 1);
  assert.equal(received[0].method, "tabs.emulate");

  ext.write(JSON.stringify({ id: received[0].id, result: { ok: true } }) + "\n");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(received.length, 2);
  assert.equal(received[1].method, "tabs.snapshot");
  ext.write(JSON.stringify({ id: received[1].id, result: { nodes: [] } }) + "\n");
  await Promise.all([p1, p2]);

  // Custom broker timeout (clamped >= 1000ms) fires before default 20000ms
  const t0 = Date.now();
  await assert.rejects(client.request("tabs.wait", { tabId: 9 }, 1100), /timeout/);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 4000, `expected custom timeout around 1.1s, got ${elapsed}ms`);
});

test("cdp-collector: emulate reset clears UA override and cdpPress parses chords & sends CDP key events", async () => {
  const sent = [];
  const previous = globalThis.chrome;
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 1, url: "https://example.test/" }) },
    debugger: {
      attach: async () => {},
      sendCommand: async (_target, method, params) => {
        sent.push({ method, params });
        return {};
      },
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
    },
  };
  try {
    const mod = await import(`../extension/cdp-collector.js?v=${Date.now()}`);
    await mod.emulateDevice(1, { viewport: "reset" });
    const uaClear = sent.find((c) => c.method === "Network.setUserAgentOverride");
    assert.ok(uaClear, "emulate reset must clear Network.setUserAgentOverride");
    assert.equal(uaClear.params.userAgent, "");

    sent.length = 0;
    const res = await mod.cdpPress(1, "Meta+a");
    assert.equal(res.via, "cdp");
    assert.equal(res.key, "a");
    assert.equal(res.modifiers, 4);
    const keys = sent.filter((c) => c.method === "Input.dispatchKeyEvent");
    assert.equal(keys.length, 2);
    assert.equal(keys[0].params.type, "rawKeyDown");
    assert.equal(keys[0].params.code, "KeyA");
    assert.equal(keys[0].params.modifiers, 4);
    assert.equal(keys[1].params.type, "keyUp");

    sent.length = 0;
    await mod.cdpPress(1, "Escape");
    const esc = sent.filter((c) => c.method === "Input.dispatchKeyEvent");
    assert.equal(esc[0].params.key, "Escape");
    assert.equal(esc[0].params.windowsVirtualKeyCode, 27);
  } finally {
    globalThis.chrome = previous;
  }
});
