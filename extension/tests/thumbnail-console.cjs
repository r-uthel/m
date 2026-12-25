const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'page-bridge.js'), 'utf8');
const handlers = {};
const messages = [];
const consoleCalls = [];
const fakeWindow = {
  addEventListener(type, handler) { handlers[type] = handler; },
  postMessage(message, origin) { messages.push({ message, origin }); }
};
const fakeConsole = {
  error: (...args) => consoleCalls.push({ level: 'error', args }),
  warn: (...args) => consoleCalls.push({ level: 'warning', args }),
  info: (...args) => consoleCalls.push({ level: 'info', args })
};
const context = {
  window: fakeWindow,
  document: { querySelector: () => null },
  location: { origin: 'https://www.roblox.com' },
  console: fakeConsole,
  Object, Date, Set, WeakMap, WeakSet, Map, Array, String, Number, Math, Promise
};
vm.createContext(context);
vm.runInContext(source, context);
assert(messages.some(item => item.message.type === 'BRIDGE_READY'));
assert.strictEqual(typeof handlers.message, 'function');

const payload = {
  product: "malliebun's-accessories",
  version: '1.8.0',
  level: 'error',
  message: 'Accessory thumbnails failed at thumbnail-api-network.',
  detail: { assetIds: [123, 456], error: 'NetworkError', permissionStatus: { granted: true } }
};
handlers.message({
  source: fakeWindow,
  origin: 'https://www.roblox.com',
  data: { source: 'mallies-sliders-content', type: 'THUMBNAIL_DIAGNOSTIC', payload }
});
assert.strictEqual(consoleCalls.length, 1);
assert.strictEqual(consoleCalls[0].level, 'error');
assert.match(consoleCalls[0].args[0], /\[malliebun's-accessories\]\[THUMBNAIL ERROR\]/);
assert.deepStrictEqual(consoleCalls[0].args[1].detail.assetIds, [123, 456]);
console.log('MAIN-world thumbnail DevTools diagnostic test passed');
