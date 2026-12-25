"use strict";
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const flow = read("src/network/avatar-patch-flow.js");
const page = read("content.js");
const fifo = read("src/ui/fifo-panel.js");
const checks = [
  ["XHR inspection failures preserve and dispatch the original Roblox request", /_sendNativeXhrAndReconcile[\s\S]*nativeSend\.apply\(xhr, originalArgs\)/.test(flow)],
  ["XHR native fallback waits for settlement and reconciles server state", /addEventListener\("loadend"[\s\S]*refreshServerState\(submission\.actionVersion, requestId\)/.test(flow)],
  ["fetch inspection failures use native fetch rather than reject the user action", /nativeFetch\.apply\(this, arguments\)/.test(flow)],
  ["native bypass is visible in diagnostics", (flow.match(/fifoNetworkStatus = "native-bypass"/g) || []).length >= 3],
  ["slider bridge defers avatar changes while a save is busy", /if \(busy\) pendingAvatarRefresh = true/.test(page)],
  ["deferred avatar changes refresh after save completion", /const shouldRefreshAfterSave = pendingAvatarRefresh[\s\S]*if \(shouldRefreshAfterSave\) void refreshAvatar\(\{ force: true \}\)/.test(page)],
  ["accessory grid rebuilds on every authoritative refresh", /populateAccessoryGrid\(\);/.test(page)],
  ["accessory-free outfits clear stale adjustment tiles", /if \(assets\.length === 0\) \{[\s\S]*selectedId = null;\s*populateAccessoryGrid\(\);/.test(page)],
  ["FIFO panel mounts outside Roblox body/app roots", /\(document\.documentElement \|\| document\.body\)\.appendChild\(_panel\)/.test(fifo)],
  ["FIFO scrolling contains overscroll and isolates stacking", /overscroll-behavior: contain;/.test(fifo) && /isolation: isolate;/.test(fifo)]
];
let failed = 0;
for (const [name, ok] of checks) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; }
console.log((checks.length - failed) + "/" + checks.length + " runtime recovery checks passed");
process.exitCode = failed ? 1 : 0;
