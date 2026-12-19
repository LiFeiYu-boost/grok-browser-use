import {
  attachCdp,
  detachCdp,
  detachAllCdp,
  cdpDeniedUrl,
  tabCdpDenied,
  listConsole as cdpListConsole,
  getConsole as cdpGetConsole,
  listNetwork as cdpListNetwork,
  getNetwork as cdpGetNetwork,
  waitNetworkIdle,
  waitConsole,
  performanceSummary,
  cssForUid,
  cdpClick,
  cdpHover,
  cdpPress,
  emulateDevice,
} from "./cdp-collector.js";
import { TabOwnership } from "./tab-ownership.js";
import {
  sessionGroupColor,
  sessionGroupTitle,
} from "./session-id.js";

const HOST_NAME = "com.boost.browser_bridge";
const LEGACY_PROBE_IDS = ["gbc-probe-main", "gbc-probe-bridge"];

const OWNED_TAB_METHODS = new Set([
  "tabs.close",
  "tabs.snapshot",
  "tabs.click",
  "tabs.domClick",
  "tabs.fill",
  "tabs.press",
  "tabs.hover",
  "tabs.scroll",
  "tabs.selectOption",
  "tabs.evaluate",
  "tabs.pageInfo",
  "tabs.fetchJson",
  "tabs.screenshot",
  "tabs.hasPointer",
  "tabs.wait",
  "tabs.performance",
  "tabs.css",
  "tabs.emulate",
  "diagnostics.console",
  "diagnostics.network",
  "diagnostics.consoleGet",
  "diagnostics.networkGet",
]);

const FORBIDDEN = [];
const agentTabIds = new Set();
const tabOwnership = new TabOwnership(chrome);
const lastSnap = new Map();

let port = null;
let reconnectTimer = null;
let connecting = false;
let reconnectDelayMs = 2000;

function audit(kind, detail) {
  FORBIDDEN.push({ ts: Date.now(), kind, detail });
}

function connect() {
  if (port || connecting) return;
  connecting = true;
  try {
    port = chrome.runtime.connectNative(HOST_NAME);
  } catch (err) {
    connecting = false;
    scheduleReconnect(String(err));
    return;
  }
  connecting = false;
  port.onMessage.addListener((msg) => {
    reconnectDelayMs = 2000;
    handleCommand(msg).catch((err) => {
      if (msg && msg.id != null) {
        send({ id: msg.id, error: String(err && err.message ? err.message : err) });
      }
    });
  });
  port.onDisconnect.addListener(() => {
    const last = chrome.runtime.lastError && chrome.runtime.lastError.message;
    port = null;
    connecting = false;
    scheduleReconnect(last || "disconnected");
  });
  send({
    type: "ready",
    extensionId: chrome.runtime.id,
    ts: Date.now(),
  });
}

function scheduleReconnect(_reason) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(Math.max(reconnectDelayMs, 2000) * 2, 60000);
}

function send(obj) {
  if (!port) return;
  try {
    port.postMessage(obj);
  } catch {
    port = null;
  }
}

async function cleanupLegacyProbes() {
  if (!chrome.scripting || typeof chrome.scripting.unregisterContentScripts !== "function") {
    return;
  }
  await chrome.scripting
    .unregisterContentScripts({ ids: LEGACY_PROBE_IDS })
    .catch(() => {});
}

async function handleCommand(msg) {
  if (!msg || msg.type === "pong") return;
  if (msg.method == null) return;
  const { id, method, params = {} } = msg;
  try {
    const result = await dispatch(method, params);
    send({ id, result });
  } catch (err) {
    send({ id, error: String(err && err.message ? err.message : err) });
  }
}

async function dispatch(method, params) {
  params = params || {};
  if (OWNED_TAB_METHODS.has(method) && params.tabId != null) {
    await assertOwnedTab(params.tabId, params.sessionId);
  }
  switch (method) {
    case "ping":
      return { ok: true, extensionId: chrome.runtime.id };
    case "audit.get":
      return { entries: FORBIDDEN.slice() };
    case "tabs.list":
      return await listTabs(params);
    case "tabs.create":
      return await createTab(params);
    case "tabs.close":
      await chrome.tabs.remove(params.tabId);
      await tabOwnership.forget(params.tabId).catch(() => {});
      agentTabIds.delete(params.tabId);
      lastSnap.delete(params.tabId);
      return { ok: true };
    case "tabs.snapshot":
      return await snapshot(params.tabId);
    case "tabs.click":
      return await click(params.tabId, params.uid, params);
    case "tabs.domClick":
      return await domClick(params.tabId, params.uid, params);
    case "debugger.detachAll":
      return await detachAllCdp();
    case "probes.unregister":
      await cleanupLegacyProbes();
      return { ok: true };
    case "tabs.fill":
      return await fill(params.tabId, params.uid, params.value, params);
    case "tabs.press":
      return await press(params.tabId, params.key);
    case "tabs.hover":
      return await hover(params.tabId, params.uid);
    case "tabs.scroll":
      return await scroll(params.tabId, params);
    case "tabs.selectOption":
      return await selectOption(params.tabId, params.uid, params.value || params.label);
    case "tabs.evaluate":
      return await evaluate(params.tabId, params.function);
    case "tabs.pageInfo":
      return await pageInfo(params.tabId);
    case "tabs.fetchJson":
      return await fetchJson(params.tabId, params);
    case "tabs.screenshot":
      return await screenshot(params.tabId, params);
    case "tabs.hasPointer":
      return await hasPointer(params.tabId);
    case "diagnostics.console":
      return cdpListConsole(params.tabId, params);
    case "diagnostics.network":
      return cdpListNetwork(params.tabId, params);
    case "diagnostics.consoleGet":
      return cdpGetConsole(params.tabId, params.msgid);
    case "diagnostics.networkGet":
      return await cdpGetNetwork(params.tabId, params.reqid);
    case "tabs.wait":
      return await waitFor(params);
    case "tabs.performance":
      return await performanceSummary(params.tabId);
    case "tabs.css":
      return await cssForUid(params.tabId, params.uid);
    case "tabs.emulate":
      return await emulateDevice(params.tabId, params);
    default:
      throw new Error(`unknown method: ${method}`);
  }
}

async function listTabs(params = {}) {
  return tabOwnership.list(params);
}

async function assertOwnedTab(tabId, sessionId) {
  return tabOwnership.assert(tabId, sessionId);
}

async function findSessionGroup(windowId, sessionId) {
  const want = sessionGroupTitle(sessionId);
  const groups = await chrome.tabGroups.query({ windowId });
  return groups.find((g) => g.title === want) || null;
}

async function addToSessionGroup(tab, sessionId) {
  const existing = await findSessionGroup(tab.windowId, sessionId);
  const title = sessionGroupTitle(sessionId);
  const color = sessionGroupColor(sessionId);
  let groupId;
  if (existing) {
    groupId = existing.id;
    await chrome.tabs.group({ tabIds: [tab.id], groupId });
  } else {
    groupId = await chrome.tabs.group({ tabIds: [tab.id] });
    await chrome.tabGroups.update(groupId, {
      title,
      color,
      collapsed: false,
    });
  }
  return { groupId, tabGroup: title };
}

async function createTab(params) {
  const active = params.show !== false;
  if (active) {
    audit("tabs.create.active", { url: params.url, grouped: true });
  }
  const tab = await chrome.tabs.create({
    url: "about:blank",
    active,
  });
  try {
    await tabOwnership.claim(tab.id, params.sessionId);
    agentTabIds.add(tab.id);
    const grouped = await addToSessionGroup(tab, params.sessionId);
    const groupId = grouped.groupId;
    const dest = String(params.url || "");
    const skipDebugger = cdpDeniedUrl(dest);
    if (!skipDebugger) await attachCdp(tab.id).catch(() => {});
    await chrome.tabs.update(tab.id, { url: params.url });
    if (!skipDebugger) await waitComplete(tab.id);
    const loadedUrl = (await chrome.tabs.get(tab.id).catch(() => tab)).url || dest;
    if (cdpDeniedUrl(loadedUrl)) detachCdp(tab.id);
    if (params.wait !== false && !cdpDeniedUrl(loadedUrl)) {
      await waitNetworkIdle(tab.id, {
        idleMs: Number(params.idleMs) || 300,
        timeoutMs: Number(params.timeoutMs) || 2500,
      }).catch(() => {});
    }
    await ensurePointer(tab.id);
    const loaded = await chrome.tabs.get(tab.id).catch(() => tab);
    return {
      tabId: tab.id,
      url: loaded.url || params.url,
      title: loaded.title || "",
      groupId,
      tabGroup: grouped.tabGroup,
      sessionId: params.sessionId || "local",
    };
  } catch (err) {
    // The caller never received a usable tab ID. Clean up only this new tab.
    await chrome.tabs.remove(tab.id).catch(() => {});
    await tabOwnership.forget(tab.id).catch(() => {});
    agentTabIds.delete(tab.id);
    throw err;
  }
}

function waitComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === "complete") {
          clearInterval(timer);
          resolve(tab);
        } else if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          reject(new Error(`tab ${tabId} load timeout`));
        }
      } catch (err) {
        clearInterval(timer);
        reject(err);
      }
    }, 100);
  });
}

// Single-pass atomic snapshot: clears stale data-bb-uid markers first and
// assigns final per-frame unique uids in one injection (eliminates two-pass race).
function snapshotInFrame(snapNonce) {
  const DESTRUCTIVE =
    /(log\s*out|sign\s*out|signout|退出登录|注销|delete account|删除账号|删除账户|断开连接|解除连接|解除绑定|\bdisconnect\b)/i;
  const MAX_NODES = 250;
  const sel =
    'a, button, input, textarea, select, option, summary, label, [onclick], [contenteditable="true"], [tabindex]:not([tabindex="-1"]), [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="textbox"], [role="combobox"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="searchbox"], [role="slider"]';

  for (const stale of document.querySelectorAll("[data-bb-uid], [data-bb-destructive]")) {
    stale.removeAttribute("data-bb-uid");
    stale.removeAttribute("data-bb-destructive");
  }

  let isTop = false;
  try {
    isTop = window === window.top;
  } catch {
    isTop = false;
  }
  const frameTag = isTop
    ? "0"
    : Math.random().toString(36).slice(2, 6) + String(snapNonce || "").slice(-2);
  const uidPrefix = `f${frameTag}-`;

  const implicitRole = (el) => {
    const role = el.getAttribute("role");
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "combobox";
    if (tag === "option") return "option";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = (el.type || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      return "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return tag;
  };

  const accessibleName = (el) => {
    const labelled = el.getAttribute("aria-labelledby");
    if (labelled) {
      const t = labelled
        .split(/\s+/)
        .map((id) => {
          const n = document.getElementById(id);
          return n ? (n.innerText || "").trim() : "";
        })
        .filter(Boolean)
        .join(" ");
      if (t) return t.slice(0, 80);
    }
    return (
      el.getAttribute("aria-label") ||
      (el.labels && el.labels[0] && el.labels[0].innerText) ||
      el.getAttribute("placeholder") ||
      el.getAttribute("alt") ||
      el.getAttribute("title") ||
      (el.innerText || "").trim().slice(0, 80) ||
      el.getAttribute("name") ||
      ""
    );
  };

  const visibleBox = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (st.visibility === "hidden" || st.display === "none") return null;
    if (r.width <= 0 || r.height <= 0) return null;
    return r;
  };

  const nodes = [];
  const seen = new Set();
  for (const el of document.querySelectorAll(sel)) {
    if (seen.has(el)) continue;
    if (el.closest("script, style, noscript")) continue;
    const tag = el.tagName.toLowerCase();
    const type = (el.type || "").toLowerCase();
    let boxEl = el;
    let roleEl = el;
    let r = visibleBox(el);
    if (tag === "label") {
      const input = el.querySelector('input[type="checkbox"], input[type="radio"]');
      if (!input) continue;
      seen.add(el);
      seen.add(input);
      boxEl = el;
      roleEl = input;
      r = visibleBox(el) || visibleBox(el.querySelector(".arco-checkbox-mask, span")) || visibleBox(input);
    } else if (tag === "input" && (type === "checkbox" || type === "radio")) {
      const lab = el.closest("label") || (el.labels && el.labels[0]) || el.parentElement;
      r = visibleBox(el) || visibleBox(lab);
      boxEl = visibleBox(el) ? el : lab || el;
      roleEl = el;
      if (lab) seen.add(lab);
    }
    seen.add(el);
    const isOption = tag === "option";
    if (!isOption && !r) continue;
    if (!r) r = el.getBoundingClientRect();
    if (el.getAttribute("aria-hidden") === "true") continue;
    const name = String(accessibleName(boxEl) || accessibleName(roleEl) || accessibleName(el) || "").trim();
    const href = el.href || el.getAttribute("href") || "";
    const destructive =
      DESTRUCTIVE.test(`${name} ${href}`) || /^(删除|delete)$/i.test(name);
    const uid = uidPrefix + "e" + (nodes.length + 1);
    boxEl.setAttribute("data-bb-uid", uid);
    if (destructive) boxEl.setAttribute("data-bb-destructive", "1");
    else boxEl.removeAttribute("data-bb-destructive");
    let x = r.left + r.width / 2;
    let y = r.top + r.height / 2;
    try {
      let win = window;
      while (win !== win.top) {
        const frame = win.frameElement;
        if (!frame) break;
        const fr = frame.getBoundingClientRect();
        x += fr.left;
        y += fr.top;
        win = win.parent;
      }
    } catch {
      // cross-origin parent
    }
    nodes.push({
      uid,
      tag: roleEl.tagName.toLowerCase(),
      role: implicitRole(roleEl),
      name,
      label: name,
      type: roleEl.type || undefined,
      id: roleEl.id || el.id || undefined,
      disabled: Boolean(roleEl.disabled) || roleEl.getAttribute("aria-disabled") === "true",
      destructive,
      inDialog: Boolean(
        el.closest('[role="dialog"], [aria-modal="true"], [data-testid="twc-dialog"]')
      ),
      testId: el.getAttribute("data-testid") || undefined,
      inViewport:
        r.bottom > 0 &&
        r.right > 0 &&
        r.top < (window.innerHeight || 0) &&
        r.left < (window.innerWidth || 0),
      value:
        "checked" in roleEl
          ? String(Boolean(roleEl.checked))
          : "value" in roleEl
            ? String(roleEl.value || "").slice(0, 80)
            : undefined,
      href: href ? String(href).slice(0, 200) : undefined,
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(r.width),
      h: Math.round(r.height),
    });
    if (nodes.length >= MAX_NODES * 2) break;
  }
  nodes.sort((a, b) => Number(b.inViewport) - Number(a.inViewport));
  const truncated = nodes.length > MAX_NODES;
  if (truncated) nodes.length = MAX_NODES;
  let crossOrigin = false;
  try {
    void window.top.document;
  } catch {
    crossOrigin = true;
  }
  return {
    href: location.href,
    title: document.title,
    excerpt: (document.body && document.body.innerText
      ? document.body.innerText
      : ""
    ).slice(0, 800),
    crossOrigin,
    truncated,
    nodeCount: nodes.length,
    nodes,
  };
}

let snapCounter = 0;

async function snapshot(tabId) {
  const nonce = (++snapCounter).toString(36);
  const injections = await Promise.race([
    chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: snapshotInFrame,
      args: [nonce],
    }),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("snapshot script timeout")), 8000)
    ),
  ]);
  const frames = [];
  const nodes = [];
  let title = "";
  let url = "";
  let excerpt = "";
  let truncated = false;
  const frameBudget = 6;
  let frameUsed = 0;
  for (const inj of injections || []) {
    const res = inj.result;
    if (!res) {
      frames.push({ frameId: inj.frameId, crossOrigin: true });
      continue;
    }
    if (frameUsed >= frameBudget && inj.frameId) {
      truncated = true;
      continue;
    }
    frameUsed += 1;
    if (!url && res.href) url = res.href;
    if (!title && res.title) title = res.title;
    if (!excerpt && res.excerpt) excerpt = res.excerpt;
    frames.push({
      frameId: inj.frameId,
      href: res.href,
      crossOrigin: Boolean(res.crossOrigin),
      nodeCount: (res.nodes || []).length,
      truncated: Boolean(res.truncated),
    });
    if (res.truncated) truncated = true;
    for (const n of res.nodes || []) {
      nodes.push({ ...n, frameId: inj.frameId });
    }
  }
  const out = {
    title,
    url,
    excerpt,
    bodyText: excerpt,
    frames,
    nodes,
    truncated,
    nodeCount: nodes.length,
  };
  lastSnap.set(tabId, out);
  return out;
}

async function locateUid(tabId, uid) {
  const cached = lastSnap.get(tabId);
  const cachedNode = cached && cached.nodes && cached.nodes.find((n) => n.uid === uid);
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (targetUid) => {
      const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
      const el = document.querySelector(`[data-bb-uid="${esc}"]`);
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      let x = r.left + r.width / 2;
      let y = r.top + r.height / 2;
      let crossOrigin = false;
      try {
        let win = window;
        while (win !== win.top) {
          const frame = win.frameElement;
          if (!frame) {
            crossOrigin = true;
            break;
          }
          const fr = frame.getBoundingClientRect();
          x += fr.left;
          y += fr.top;
          win = win.parent;
        }
      } catch {
        crossOrigin = true;
      }
      const name =
        el.getAttribute("aria-label") ||
        (el.innerText || "").trim().slice(0, 80) ||
        el.getAttribute("name") ||
        "";
      return {
        ok: true,
        tag: el.tagName.toLowerCase(),
        name,
        destructive: el.getAttribute("data-bb-destructive") === "1",
        disabled: Boolean(el.disabled),
        crossOrigin,
        x,
        y,
        w: r.width,
        h: r.height,
      };
    },
    args: [uid],
  });
  const hit = (injections || []).find((inj) => inj.result && inj.result.ok);
  if (!hit) {
    return { ok: false, error: "uid not found: " + uid };
  }
  return {
    ...hit.result,
    frameId: hit.frameId,
    uid,
    destructive: Boolean(
      (hit.result && hit.result.destructive) ||
        (cachedNode && cachedNode.destructive)
    ),
    name: (hit.result && hit.result.name) || (cachedNode && cachedNode.name) || "",
  };
}

function refuseDestructive(loc, confirmDestructive) {
  if (loc.destructive && !confirmDestructive) {
    throw new Error(
      `Refusing destructive click on ${loc.uid} (${loc.name || loc.tag}). Pass confirmDestructive: true if you really mean it.`
    );
  }
}

async function movePointerTo(tabId, x, y, pulse) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (px, py, doPulse) => {
      if (!window.__bbPointer) return;
      window.__bbPointer.move(px, py);
      if (doPulse) window.__bbPointer.pulse();
    },
    args: [x, y, Boolean(pulse)],
  }).catch(() => {});
}

async function setPointerScreenshotHidden(tabId, hidden) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (hide) => {
      if (window.__bbPointer && typeof window.__bbPointer.setScreenshotHidden === "function") {
        window.__bbPointer.setScreenshotHidden(hide);
      }
    },
    args: [Boolean(hidden)],
  }).catch(() => {});
}

async function maybeWait(tabId, params) {
  if (params && params.wait === false) return;
  await waitNetworkIdle(tabId, {
    idleMs: Number(params && params.idleMs) || 300,
    timeoutMs: Number(params && params.timeoutMs) || 2500,
  }).catch(() => {});
}

async function refreshAgentTabs() {
  const tabs = await tabOwnership.list({ scope: "all" });
  agentTabIds.clear();
  for (const tab of tabs) agentTabIds.add(tab.tabId);
}

async function ensurePointer(tabId) {
  agentTabIds.add(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["pointer.js"],
  }).catch(() => {});
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => window.__bbPointer && window.__bbPointer.show(),
  }).catch(() => {});
}

async function paintAgentPointers() {
  await refreshAgentTabs();
  for (const tabId of agentTabIds) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !tab.url || !/^https?:/.test(tab.url)) continue;
    await ensurePointer(tab.id).catch(() => {});
  }
}

async function hasPointer(tabId) {
  await ensurePointer(tabId);
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const shown = window.__bbPointer ? window.__bbPointer.show() : { has: false };
      const el = document.getElementById("bb-pointer-root");
      return {
        has: Boolean(el),
        left: shown.left || null,
        top: shown.top || null,
      };
    },
  });
  return result;
}

async function click(tabId, uid, params = {}) {
  await ensurePointer(tabId);
  const loc = await locateUid(tabId, uid);
  if (!loc.ok) throw new Error(loc.error || "uid not found");
  refuseDestructive(loc, params.confirmDestructive);
  await movePointerTo(tabId, loc.x, loc.y, true);
  const deny = await tabCdpDenied(tabId);
  const skipCdp =
    deny ||
    loc.crossOrigin ||
    loc.tag === "label" ||
    loc.tag === "input";
  let via = skipCdp ? "dom" : "cdp";
  try {
    if (skipCdp) throw new Error("cdp skipped");
    await cdpClick(tabId, loc.x, loc.y);
  } catch {
    via = "dom";
    const injections = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (targetUid) => {
        const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
        const el = document.querySelector(`[data-bb-uid="${esc}"]`);
        if (!el) return null;
        el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        if (typeof el.click === "function") el.click();
        else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        return { ok: true, tag: el.tagName.toLowerCase() };
      },
      args: [uid],
    });
    const hit = (injections || []).find((inj) => inj.result && inj.result.ok);
    if (!hit) throw new Error("click failed");
  }
  await maybeWait(tabId, params);
  return { ok: true, uid, tag: loc.tag, name: loc.name, via };
}

async function domClick(tabId, uid, params = {}) {
  const loc = await locateUid(tabId, uid);
  if (!loc.ok) throw new Error(loc.error || "uid not found");
  refuseDestructive(loc, params.confirmDestructive);
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (targetUid) => {
      const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
      const el = document.querySelector(`[data-bb-uid="${esc}"]`);
      if (!el) return null;
      el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      if (typeof el.click === "function") el.click();
      else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      return { ok: true, tag: el.tagName.toLowerCase() };
    },
    args: [uid],
  });
  const hit = (injections || []).find((inj) => inj.result && inj.result.ok);
  if (!hit) throw new Error("domClick failed");
  return { ok: true, uid, tag: loc.tag, name: loc.name, via: "dom" };
}

async function fill(tabId, uid, value, params = {}) {
  await ensurePointer(tabId);
  const loc = await locateUid(tabId, uid);
  if (!loc.ok) throw new Error(loc.error || "uid not found");
  refuseDestructive(loc, params.confirmDestructive);
  await movePointerTo(tabId, loc.x, loc.y, true);
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (targetUid, nextValue) => {
      const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
      const el = document.querySelector(`[data-bb-uid="${esc}"]`);
      if (!el) return null;
      el.focus();
      const editable =
        el.isContentEditable || el.getAttribute("contenteditable") === "true";
      if (editable) {
        document.execCommand("selectAll");
        document.execCommand("delete");
        const lines = String(nextValue).split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (i > 0) document.execCommand("insertLineBreak");
          if (lines[i]) document.execCommand("insertText", false, lines[i]);
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
        return { ok: true, via: "contenteditable", text: (el.innerText || "").slice(0, 500) };
      }
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value") &&
        Object.getOwnPropertyDescriptor(proto, "value").set;
      if (setter) setter.call(el, nextValue);
      else el.value = nextValue;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, via: "value", value: el.value };
    },
    args: [uid, value],
  });
  const hit = (injections || []).find((inj) => inj.result && inj.result.ok);
  if (!hit) throw new Error("fill failed");
  await maybeWait(tabId, params);
  return hit.result;
}

async function hover(tabId, uid) {
  await ensurePointer(tabId);
  const loc = await locateUid(tabId, uid);
  if (!loc.ok) throw new Error(loc.error || "uid not found");
  await movePointerTo(tabId, loc.x, loc.y, false);
  try {
    if ((await tabCdpDenied(tabId)) || loc.crossOrigin) throw new Error("cdp skipped");
    await cdpHover(tabId, loc.x, loc.y);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (targetUid) => {
        const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
        const el = document.querySelector(`[data-bb-uid="${esc}"]`);
        if (!el) return;
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      },
      args: [uid],
    });
  }
  return { ok: true, uid, x: loc.x, y: loc.y };
}

async function scroll(tabId, params = {}) {
  if (params.uid) {
    const loc = await locateUid(tabId, params.uid);
    if (!loc.ok) throw new Error(loc.error || "uid not found");
    return { ok: true, uid: params.uid, x: loc.x, y: loc.y };
  }
  const dy = Number(params.dy) || 0;
  const dx = Number(params.dx) || 0;
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (x, y) => window.scrollBy(x, y),
    args: [dx, dy],
  });
  return { ok: true, dx, dy };
}

async function selectOption(tabId, uid, value) {
  if (value == null || value === "") throw new Error("select_option needs value or label");
  const loc = await locateUid(tabId, uid);
  if (!loc.ok) throw new Error(loc.error || "uid not found");
  await movePointerTo(tabId, loc.x, loc.y, true);
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (targetUid, want) => {
      const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
      let el = document.querySelector(`[data-bb-uid="${esc}"]`);
      if (!el) return null;
      if (el.tagName.toLowerCase() === "option") {
        el = el.closest("select") || el;
      }
      if (el.tagName.toLowerCase() !== "select") {
        return { ok: false, error: "not a select" };
      }
      const wantStr = String(want);
      let matched = false;
      for (const opt of el.options) {
        if (opt.value === wantStr || (opt.textContent || "").trim() === wantStr) {
          el.value = opt.value;
          matched = true;
          break;
        }
      }
      if (!matched) return { ok: false, error: "option not found: " + wantStr };
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, value: el.value };
    },
    args: [uid, value],
  });
  const hit = (injections || []).find((inj) => inj.result);
  if (!hit || !hit.result.ok) {
    throw new Error((hit && hit.result && hit.result.error) || "select_option failed");
  }
  return hit.result;
}

async function press(tabId, key) {
  if (!(await tabCdpDenied(tabId))) {
    try {
      return await cdpPress(tabId, key);
    } catch {
      // Fall back to DOM key dispatch if CDP is unavailable on this tab.
    }
  }
  const injections = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: (k) => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true }));
      if (k === "Enter" && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        const form = el.form;
        if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
      }
      return { ok: true, tag: el.tagName.toLowerCase(), via: "dom" };
    },
    args: [key],
  });
  const hit = (injections || []).find((inj) => inj.result && inj.result.ok);
  if (hit) return hit.result;
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (k) => {
      const el = document.activeElement || document.body;
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true, cancelable: true }));
      return { ok: true, via: "dom" };
    },
    args: [key],
  });
  return result;
}

async function waitFor(params) {
  const tabId = params.tabId;
  const timeoutMs = Number(params.timeoutMs) || 8000;
  if (params.networkIdle) {
    return await waitNetworkIdle(tabId, {
      idleMs: Number(params.idleMs) || 500,
      timeoutMs,
    });
  }
  if (params.consolePattern) {
    return await waitConsole(tabId, {
      pattern: params.consolePattern,
      timeoutMs,
    });
  }
  if (params.selector || params.uid) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        func: (sel, targetUid) => {
          if (sel) return Boolean(document.querySelector(sel));
          const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(targetUid)) : String(targetUid);
          return Boolean(document.querySelector(`[data-bb-uid="${esc}"]`));
        },
        args: [params.selector || null, params.uid || null],
      });
      if (result) {
        return {
          ok: true,
          waitedMs: Date.now() - start,
          selector: params.selector || `[data-bb-uid="${params.uid}"]`,
        };
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`wait_for selector timeout: ${params.selector || params.uid}`);
  }
  throw new Error("wait_for needs networkIdle, consolePattern, selector, or uid");
}

async function pageInfo(tabId) {
  const injections = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      href: location.href,
      title: document.title,
      text: (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 2000),
      cookieNames: document.cookie.split(";").map((c) => c.trim().split("=")[0]).filter(Boolean),
      apiResources: (() => {
        const names = performance.getEntriesByType("resource").map((e) => e.name);
        const apis = names.filter((u) => u.includes("/api/"));
        const paths = [...new Set(apis.map((u) => u.split("?")[0]))];
        return { names: apis.slice(-40), paths };
      })(),
      scripts: Array.from(document.scripts)
        .map((s) => s.src)
        .filter(Boolean)
        .slice(0, 40),
    }),
  });
  return {
    value: injections && injections[0] ? injections[0].result : null,
    via: "scripting",
  };
}

async function fetchJson(tabId, params = {}) {
  const injections = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (url, method, headers, body) => {
      const res = await fetch(url, {
        method: method || "GET",
        credentials: "include",
        headers: headers || {},
        body: body == null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      });
      let json = null;
      try {
        json = await res.json();
      } catch (err) {
        json = { parseError: String(err && err.message ? err.message : err) };
      }
      return { status: res.status, url: res.url, json };
    },
    args: [
      params.url,
      params.method || "GET",
      params.headers || { "content-type": "application/json" },
      params.body == null ? null : params.body,
    ],
  });
  if (injections && injections[0] && injections[0].error) {
    throw new Error(String(injections[0].error.message || injections[0].error));
  }
  return {
    value: injections && injections[0] ? injections[0].result : null,
    via: "scripting",
  };
}

async function evaluate(tabId, fnSource) {
  if (await tabCdpDenied(tabId)) {
    throw new Error(
      "evaluate cannot compile arbitrary JS on this origin (extension CSP blocks new Function, and MAIN-world eval trips anti-bot). Use page_info or fetch_json."
    );
  }
  const target = await attachCdp(tabId);
  const expression = `(${fnSource})()`;
  const out = await chrome.debugger.sendCommand(target, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (out.exceptionDetails) {
    const text =
      (out.exceptionDetails.exception && out.exceptionDetails.exception.description) ||
      out.exceptionDetails.text ||
      "evaluate failed";
    throw new Error(text);
  }
  return { value: out.result ? out.result.value : null };
}

async function screenshot(tabId, params = {}) {
  if (await tabCdpDenied(tabId)) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.active) {
      await setPointerScreenshotHidden(tabId, true);
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        return {
          pngBase64: String(dataUrl || "").replace(/^data:image\/png;base64,/, ""),
          via: "captureVisibleTab",
          cdpDenied: true,
        };
      } finally {
        await setPointerScreenshotHidden(tabId, false);
      }
    }
    return {
      pngBase64: null,
      skipped: true,
      cdpDenied: true,
      reason: "cdp denied on this origin; tab is not visible so no screenshot",
    };
  }
  await maybeWait(tabId, params);
  const target = await attachCdp(tabId);
  await setPointerScreenshotHidden(tabId, true);
  try {
    const out = await chrome.debugger.sendCommand(target, "Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    return { pngBase64: out.data, via: "cdp" };
  } finally {
    await setPointerScreenshotHidden(tabId, false);
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabOwnership.forget(tabId).catch(() => {});
  agentTabIds.delete(tabId);
  lastSnap.delete(tabId);
  try {
    detachCdp(tabId);
  } catch {
    // ignore
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "bb-should-paint") {
    const tabId = sender.tab && sender.tab.id;
    refreshAgentTabs()
      .then(() => sendResponse({ paint: Boolean(tabId && agentTabIds.has(tabId)) }))
      .catch(() => sendResponse({ paint: false }));
    return true;
  }
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== "complete") return;
  if (!tab.url || !/^https?:/.test(tab.url)) return;
  refreshAgentTabs()
    .then(() => {
      if (agentTabIds.has(tabId)) return ensurePointer(tabId);
    })
    .catch(() => {});
});
chrome.tabGroups.onUpdated.addListener(() => {
  paintAgentPointers().catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => {
  connect();
  cleanupLegacyProbes().catch(() => {});
  paintAgentPointers().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  connect();
  cleanupLegacyProbes().catch(() => {});
  paintAgentPointers().catch(() => {});
});
chrome.alarms.create("bb-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "bb-keepalive") connect();
});
connect();
cleanupLegacyProbes().catch(() => {});
paintAgentPointers().catch(() => {});
