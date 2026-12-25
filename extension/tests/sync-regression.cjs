const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const start = source.indexOf('  async function refreshAvatar(options = {}) {');
const end = source.indexOf('  // Slider saves wait their turn in the same queue as equips.', start);
assert(start >= 0 && end > start, 'single-flight refresh wrapper must exist');
const wrapper = source.slice(start, end) + '\nthis.refreshAvatar = refreshAvatar;';

(async () => {
  let calls = 0;
  let resolveFirst;
  const context = {
    Promise,
    refreshAvatarInternal: options => {
      calls++;
      if (calls === 1) return new Promise(resolve => { resolveFirst = resolve; });
      return Promise.resolve({ ok: true, force: Boolean(options?.force) });
    }
  };
  vm.createContext(context);
  vm.runInContext(`let avatarRefreshPromise = null;\n${wrapper}`, context);

  const first = context.refreshAvatar({ force: true });
  const duplicate = context.refreshAvatar({ force: false });
  assert.strictEqual(calls, 1, 'concurrent UI and outfit-sync triggers must share one avatar request');
  resolveFirst({ ok: true, force: true });
  const [a, b] = await Promise.all([first, duplicate]);
  assert(a.ok && b.ok, 'both callers should receive the in-flight result');
  assert.strictEqual(calls, 1);

  const next = await context.refreshAvatar({ force: false });
  assert(next.ok);
  assert.strictEqual(calls, 2, 'a new refresh should be allowed after the prior request settles');

  console.log('single-flight avatar synchronization tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
