"use strict";
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const path = require("path");

let now = 1000;
let timerId = 0;
const timers = new Map();
function fakeSetTimeout(callback, delay = 0) {
  const id = ++timerId;
  timers.set(id, { callback, due: now + Number(delay || 0) });
  return id;
}
function fakeClearTimeout(id) { timers.delete(id); }
function runDueTimers() {
  let iterations = 0;
  while (true) {
    const due = [...timers.entries()].filter(([, timer]) => timer.due <= now).sort((a, b) => a[1].due - b[1].due)[0];
    if (!due) break;
    timers.delete(due[0]);
    due[1].callback();
    if (++iterations > 50) throw new Error("timer loop did not settle");
  }
}
class FakeDate extends Date { static now() { return now; } }

class FakeXHR {
  constructor(hold = false) { this.listeners = new Map(); this.status = 200; this.readyState = 1; this.hold = hold; }
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
  }
  open(method, url) { this.method = method; this.url = url; }
  send(body) { this.body = body; if (!this.hold) this.finish(); }
  finish() { for (const callback of this.listeners.get("loadend") || []) callback.call(this); this.hold = false; }
  abort() { this.readyState = 0; }
}

const nativeCalls = [];
const logs = [];
let refreshCalls = 0;
const AS = {
  refresh: async () => { refreshCalls++; return []; },
  getServerAssets: () => [],
  clearEvictedIds() {}
};
const S = {
  AvatarState: AS,
  AVATAR_URL: "https://avatar.roblox.com/v4/avatar",
  log: (...args) => logs.push(args.join(" ")),
  warn: (...args) => logs.push(args.join(" ")),
};
const window = {
  __bun: S,
  fetch(...args) {
    nativeCalls.push(args);
    return Promise.resolve({ status: 200, statusText: "OK" });
  },
  dispatchEvent() {}
};
const context = {
  window,
  location: { origin: "https://www.roblox.com" },
  XMLHttpRequest: FakeXHR,
  URL,
  Promise,
  Date: FakeDate,
  setTimeout: fakeSetTimeout,
  clearTimeout: fakeClearTimeout,
  JSON, Number, String, Object, Array, Map, Set, Error, Math,
  CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init?.detail; }
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/network/avatar-patch-flow.js"), "utf8"), context);

(async () => {
  S.passNextAvatarPatchThrough();
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), true, "outfit click arms native pass-through window");

  const firstBody = '{"first":"outfit model"}';
  const firstInit = { method: "PATCH", body: firstBody, credentials: "include" };
  const firstInput = "https://avatar.roblox.com/v4/avatar";
  await window.fetch(firstInput, firstInit);
  assert.strictEqual(nativeCalls.length, 1, "first outfit PATCH is sent natively");
  assert.strictEqual(nativeCalls[0][0], firstInput, "first request input is unchanged");
  assert.strictEqual(nativeCalls[0][1], firstInit, "first request init and body are unchanged");
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), true, "first response does not consume outfit window");

  // Reproduce Roblox's delayed follow-up PATCH: it arrives after the old
  // five-second quiet window but within the bounded native transition window.
  now += 7000;
  const secondBody = '{"second":"delayed follow-up outfit assets"}';
  const secondInit = { method: "PATCH", body: secondBody, credentials: "include" };
  await window.fetch(firstInput, secondInit);
  assert.strictEqual(nativeCalls.length, 2, "delayed follow-up PATCH is still sent natively");
  assert.strictEqual(nativeCalls[1][1], secondInit, "delayed follow-up request input/init are untouched");
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), true, "delayed follow-up remains inside fixed window");
  assert.strictEqual(refreshCalls, 0, "no state refresh runs during Roblox's native outfit transition");

  now += 22000;
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), true, "window remains active until the full transition window expires");
  now += 1000;
  runDueTimers();
  await Promise.resolve();
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), false, "pass-through closes after the fixed transition window");
  assert.strictEqual(refreshCalls, 1, "one read-only refresh follows the native transition");

  // If a request is still in flight at the deadline, finish waits for it rather
  // than refreshing state while Roblox's write is unresolved.
  S.passNextAvatarPatchThrough();
  const xhr = new FakeXHR(true);
  xhr.open("PATCH", firstInput);
  xhr.send('{"transport":"xhr pending"}');
  now += 30000;
  runDueTimers();
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), true, "deadline waits while a native request is still in flight");
  const refreshBeforeXhr = refreshCalls;
  xhr.finish();
  now += 250;
  runDueTimers();
  await Promise.resolve();
  assert.strictEqual(xhr.body, '{"transport":"xhr pending"}', "XHR body is not parsed or rewritten");
  assert.strictEqual(refreshCalls, refreshBeforeXhr + 1, "read-only refresh starts after the in-flight native request settles");
  assert.strictEqual(S.isNativeOutfitPassThroughActive(), false, "pass-through closes after in-flight request settles");

  // A failed native request must not cause extension rollback or state refresh.
  S.passNextAvatarPatchThrough();
  const failed = new FakeXHR();
  failed.status = 403;
  failed.open("PATCH", firstInput);
  failed.send('{"transport":"xhr failure"}');
  const beforeFailureFinish = refreshCalls;
  now += 30000;
  runDueTimers();
  await Promise.resolve();
  assert.strictEqual(refreshCalls, beforeFailureFinish, "failed native outfit request does not initiate extension reconciliation");

  console.log("native outfit burst tests passed: first and delayed PATCHes pass through unchanged; no refresh until bounded window ends; in-flight and failed requests handled safely");
})().catch(error => { console.error(error); process.exitCode = 1; });
