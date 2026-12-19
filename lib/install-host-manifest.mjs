import fs from "node:fs";
import path from "node:path";
import {
  HOST_NAME,
  HOST_WRAPPER,
  EXTENSION_ID,
  cftNativeHostDirs,
  dailyChromeNativeHostDirs,
} from "./paths.mjs";

export function nativeHostManifest() {
  return {
    name: HOST_NAME,
    description: "Browser Bridge native messaging host",
    path: HOST_WRAPPER,
    type: "stdio",
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  };
}

export function installNativeHostManifest(
  userDataDir,
  { dailyChrome = true, globalCft = false, hostPath = HOST_WRAPPER } = {}
) {
  const dirs = [];
  if (globalCft) dirs.push(...cftNativeHostDirs());
  if (dailyChrome) dirs.push(...dailyChromeNativeHostDirs());
  if (userDataDir) dirs.push(path.join(userDataDir, "NativeMessagingHosts"));
  const manifest = { ...nativeHostManifest(), path: hostPath };
  const body = JSON.stringify(manifest, null, 2);
  const written = [];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${HOST_NAME}.json`);
    fs.writeFileSync(file, body);
    written.push(file);
  }
  fs.chmodSync(HOST_WRAPPER, 0o755);
  return written;
}

function dailyHostFiles() {
  return dailyChromeNativeHostDirs().map((dir) => path.join(dir, `${HOST_NAME}.json`));
}

export function pauseDailyNativeHost() {
  const paused = [];
  for (const file of dailyHostFiles()) {
    const bak = file + ".bb-test-bak";
    if (!fs.existsSync(file)) continue;
    try {
      fs.renameSync(file, bak);
      paused.push({ file, bak });
    } catch {
      // ignore
    }
  }
  return paused;
}

export function restoreDailyNativeHost(paused) {
  if (Array.isArray(paused)) {
    for (const item of paused) {
      try {
        if (item.bak && fs.existsSync(item.bak)) fs.renameSync(item.bak, item.file);
      } catch {
        // ignore
      }
    }
  }
  // Isolated CfT launches never pause the daily host. In that case shutdown
  // must not install this checkout over the user's daily Chrome manifest.
  return paused || [];
}
