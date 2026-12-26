const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
const THUMBNAIL_HOSTS = ['https://thumbnails.roblox.com/*', 'https://*.rbxcdn.com/*'];
for (const origin of THUMBNAIL_HOSTS) assert((manifest.optional_host_permissions || []).includes(origin), `manifest must allow runtime request for ${origin}`);
assert.strictEqual(manifest.version, '4.5.1');

function makeResponse(status, body, headers = {}) {
  const bytes = new Uint8Array([137,80,78,71,13,10,26,10]);
  return {
    status, ok: status >= 200 && status < 300, statusText: status === 200 ? 'OK' : 'Failure',
    headers: { get: name => headers[name.toLowerCase()] || null },
    text: async () => typeof body === 'string' ? body : JSON.stringify(body),
    arrayBuffer: async () => bytes.buffer
  };
}
async function loadContext({ granted = [], fetchImpl, xhrImpl } = {}) {
  let listener;
  const logs = [];
  const tabMessages = [];
  const browser = {
    storage: { local: { get: async () => ({ malliesSlidersDiagnosticLog: logs }), set: async value => { if (value.malliesSlidersDiagnosticLog) logs.splice(0, logs.length, ...value.malliesSlidersDiagnosticLog); } } },
    tabs: { query: async () => [{ id: 77 }], sendMessage: async (id, message) => { tabMessages.push({ id, message }); }, create: async () => ({id:1}), update: async () => ({id:1}) },
    runtime: { getURL: value => `moz-extension://test/${value}`, onMessage: { addListener: fn => { listener = fn; } } },
    permissions: { contains: async ({ origins }) => origins.every(origin => granted.includes(origin)) },
    action: { onClicked: { addListener() {} } }
  };
  const context = {
    browser, fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
    URL, URLSearchParams, Uint8Array, btoa, crypto: require('crypto').webcrypto,
    setTimeout, clearTimeout, Date, JSON, Number, String, Object, Array, Math, Promise, Error, Set,
    XMLHttpRequest: xhrImpl
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { context, browser, logs, tabMessages, get listener() { return listener; } };
}

(async () => {
  let noPermissionFetches = 0;
  const denied = await loadContext({ granted: [], fetchImpl: async () => { noPermissionFetches++; throw new Error('should not run'); } });
  const deniedResult = await denied.context.getAssetThumbnails([12345]);
  assert.strictEqual(deniedResult.ok, false);
  assert.strictEqual(deniedResult.stage, 'optional-host-permission');
  assert.strictEqual(noPermissionFetches, 0);

  const grantedOrigins = THUMBNAIL_HOSTS;
  const granted = await loadContext({
    granted: grantedOrigins,
    fetchImpl: async url => {
      if (String(url).includes('/v1/assets?')) return makeResponse(200, { data: [{ targetId: 12345, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/12345/image.png' }] });
      if (String(url).includes('tr.rbxcdn.com')) return makeResponse(200, '', { 'content-type': 'image/png' });
      throw new Error(`unexpected URL ${url}`);
    }
  });
  const grantedResult = await granted.context.getAssetThumbnails([12345]);
  assert.strictEqual(grantedResult.ok, true);
  assert(grantedResult.thumbnails[12345].startsWith('data:image/png;base64,'));
  assert.strictEqual(grantedResult.imageUrls[12345], 'https://tr.rbxcdn.com/12345/image.png');

  class ApiXHR {
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send() {
      this.status = 200;
      this.responseText = JSON.stringify({ data: [{ targetId: 54321, state: 'Completed', imageUrl: 'https://tr.rbxcdn.com/54321/image.png' }] });
      this.onload();
    }
  }
  const xhrFallback = await loadContext({
    granted: grantedOrigins,
    fetchImpl: async url => {
      if (String(url).includes('/v1/assets?')) throw new TypeError('NetworkError when attempting to fetch resource');
      if (String(url).includes('tr.rbxcdn.com')) return makeResponse(200, '', { 'content-type': 'image/png' });
      throw new Error(`unexpected URL ${url}`);
    },
    xhrImpl: ApiXHR
  });
  const xhrResult = await xhrFallback.context.getAssetThumbnails([54321]);
  assert(xhrResult.ok && xhrResult.thumbnails[54321]);

  const notification = await xhrFallback.listener({ type: 'THUMBNAIL_PERMISSIONS_UPDATED' });
  assert.strictEqual(notification.ok, true);
  assert.strictEqual(notification.notifiedTabs, 1);
  assert.strictEqual(xhrFallback.tabMessages[0].message.type, 'RETRY_ASSET_THUMBNAILS');

  const noLegacyCalls = await loadContext({
    granted: grantedOrigins,
    fetchImpl: async url => {
      assert(!String(url).includes('/asset-thumbnail/image'), 'obsolete endpoint must not be requested');
      assert(!String(url).includes('/Thumbs/Asset.ashx'), 'obsolete Thumbs endpoint must not be requested');
      if (String(url).includes('/v1/assets?')) return makeResponse(200, { data: [] });
      throw new Error(`unexpected URL ${url}`);
    }
  });
  const noLegacyResult = await noLegacyCalls.context.getAssetThumbnails([99999]);
  assert.strictEqual(noLegacyResult.ok, true);
  assert.strictEqual(noLegacyResult.thumbnails[99999], undefined);
  assert(noLegacyResult.imageErrors.some(item => item.id === 99999));

  console.log('thumbnail permissions, official API/CDN fetch, API XHR fallback, permission retry notification, and obsolete fallback-route removal passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
