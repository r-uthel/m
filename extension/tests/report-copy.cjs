const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

class FakeElement {
  constructor(id = '') { this.id = id; this.listeners = {}; this.children = []; this.dataset = {}; this.style = {}; this.textContent = ''; this.disabled = false; this.value = ''; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  replaceChildren(...items) { this.children = items; }
  append(...items) { this.children.push(...items); }
  setAttribute() {}
  focus() {}
  select() {}
  setSelectionRange() {}
  remove() {}
  click() { this.listeners.click?.({ currentTarget: this }); }
}

const ids = ['rows','total','errors','successes','refresh','copy','copy-status','export','clear'];
const elements = Object.fromEntries(ids.map(id => [id, new FakeElement(id)]));
const copied = [];
const events = [
  { time: '2026-12-23T20:06:08.667Z', level: 'success', source: 'avatar-page', message: 'Accessory controls mounted.', detail: { width: 352 } },
  { time: '2026-12-23T20:06:09.911Z', level: 'warning', source: 'avatar-page', message: 'Preview could not be matched.', detail: { status: 'scene-unavailable' } }
];
const document = {
  querySelector(selector) { return elements[selector.slice(1)]; },
  createElement(tag) { return new FakeElement(tag); },
  body: { append() {} },
  execCommand() { return false; }
};
const browser = {
  runtime: { getManifest: () => ({ version: '1.8.0' }), sendMessage: async message => message.type === 'GET_REPORT' ? { logs: events } : { ok: true } },
  storage: { onChanged: { addListener() {} } }
};
const navigator = { clipboard: { writeText: async text => copied.push(text) } };
const window = { setTimeout(fn) { fn(); } };
const context = { document, browser, navigator, window, Blob, URL, Date, JSON, String, Array, Error, Promise };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'report.js'), 'utf8'), context);

(async () => {
  await new Promise(resolve => setImmediate(resolve));
  await elements.copy.listeners.click({ currentTarget: elements.copy });
  assert.strictEqual(copied.length, 1, 'copy report should write to clipboard');
  const payload = JSON.parse(copied[0]);
  assert.strictEqual(payload.product, "malliebun's-accessories");
  assert.strictEqual(payload.version, "1.8.0");
  assert.strictEqual(payload.eventCount, 2);
  assert.strictEqual(payload.warnings, 1);
  assert.strictEqual(payload.events[1].detail.status, 'scene-unavailable');
  assert.match(elements['copy-status'].textContent, /Copied 2 events/);
  console.log('report clipboard smoke tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
