const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

let clickHandler = null;
let passThroughCalls = 0;
const logs = [];
const card = { closest: () => null };
const S = {
  AvatarState: {},
  cardType: {
    findCardFromTarget: () => card,
    isOutfitCard: value => value === card,
    extractAssetId: () => { throw new Error('outfit click must not run asset extraction'); },
  },
  passNextAvatarPatchThrough: () => { passThroughCalls++; },
  log: (...args) => logs.push(args.join(' ')),
  warn: (...args) => logs.push(args.join(' ')),
};
const document = {
  addEventListener(type, callback, capture) {
    if (type === 'click' && capture === true) clickHandler = callback;
  },
  removeEventListener() {},
};
const window = { __bun: S };
const context = { window, document, console, requestAnimationFrame: fn => fn() };
vm.createContext(context);
const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'input', 'click-track.js'), 'utf8');
vm.runInContext(source, context);
assert.strictEqual(typeof clickHandler, 'function', 'capture-phase click listener should install');
clickHandler({ target: {} });
assert.strictEqual(passThroughCalls, 1, 'outfit click arms the native outfit request window');
assert(logs.some(line => line.includes('Roblox') && line.includes('unchanged')),
  'outfit click should state that Roblox owns the request');
assert.strictEqual(S.recordOutfitSwitch, undefined, 'no outfit metadata/state action is created');
console.log('native outfit click tracking tests passed: marker only, no outfit extraction or state mutation');
