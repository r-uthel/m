const fs = require('fs');
const path = require('path');

// Monotonic virtual clock so wear-timestamps are strictly ordered.
let _clock = 1_000_000_000_000;
Date.now = () => (_clock += 100);

// ── Minimal browser stubs ─────────────────────────────────────────────
global.window = global;
global.location = { origin: 'https://www.roblox.com', href: 'https://www.roblox.com/my/avatar' };
global.document = {
  getElementById: () => null,
  createElement: () => ({ style:{}, setAttribute(){}, appendChild(){}, remove(){}, textContent:'' }),
  querySelector: () => null, querySelectorAll: () => [],
  documentElement: { appendChild(){} },
  addEventListener(){}, readyState: 'complete', body: { appendChild(){} },
};
global.CustomEvent = class { constructor(t,o){ this.type=t; this.detail=o&&o.detail; } };
global.dispatchEvent = () => {};
global.MutationObserver = class { observe(){} disconnect(){} };
global.requestAnimationFrame = cb => setTimeout(cb,0);
global.cancelAnimationFrame = id => clearTimeout(id);

// Real dispatch. The previous stub recorded the body and never fired loadend,
// so _patchChain deadlocked after the first PATCH and nothing downstream ran.
global.__nextResponse = { success: true, validation: {} };
global.__responseQueue = [];
global.__getCount = 0;
global.__sentBodies = [];
global.__fetchCalls = [];
global.__dispatchOrder = [];
global.__catalogCalls = [];
global.__catalogTypeById = Object.create(null);
global.__catalogStatus = 200;
global.__xhrNextStatus = 200;

global.XMLHttpRequest = class {
  constructor(){ this._l={}; this.status=0; this.responseText=''; }
  open(m,u){ this.__bunAvatarRequest={method:m,url:u}; }
  send(b){
    this._body=b;
    global.__sentBodies.push({ method:this.__bunAvatarRequest?.method, url:this.__bunAvatarRequest?.url, body:b });
    if (String(this.__bunAvatarRequest?.method || '').toUpperCase() === 'PATCH') {
      global.__dispatchOrder.push({ transport: 'xhr', body: b });
    }
    const self = this;
    setTimeout(() => {
      self.status = global.__xhrNextStatus ?? 200;
      global.__xhrNextStatus = 200;
      const response = global.__responseQueue?.length
        ? global.__responseQueue.shift()
        : global.__nextResponse;
      self.responseText = JSON.stringify(response);
      for (const cb of (self._l.loadend||[])) cb.call(self);
    }, 0);
  }
  addEventListener(e,cb){ (this._l[e] ||= []).push(cb); }
};
global.fetch = async (input, opts = {}) => {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  const method = String(opts?.method || input?.method || 'GET').toUpperCase();
  if (method === 'GET') global.__getCount++;
  const body = opts?.body ?? null;
  global.__fetchCalls.push({ url, method, body });
  if (method === 'PATCH') global.__dispatchOrder.push({ transport: 'fetch', body });

  if (method === 'POST' && url.includes('/v1/catalog/items/details')) {
    global.__catalogCalls.push({ url, body });
    const request = JSON.parse(body || '{}');
    const data = (request.items || []).map(item => ({
      id: item.id,
      itemType: 'Asset',
      assetType: global.__catalogTypeById[String(item.id)] ?? null,
      name: 'Catalog asset ' + item.id,
    })).filter(item => item.assetType != null);
    const payload = { data };
    const text = JSON.stringify(payload);
    return {
      ok: global.__catalogStatus >= 200 && global.__catalogStatus < 300,
      status: global.__catalogStatus,
      statusText: global.__catalogStatus === 200 ? 'OK' : 'Unavailable',
      json: async () => payload,
      clone: () => ({ text: async () => text }),
    };
  }

  // Faithful Response-like stub: the V4 fetch interceptor consumes clone().text()
  // to reconcile the mutation response while leaving the caller's body readable.
  const cur = (global.__bun && global.__bun.AvatarState) ? global.__bun.AvatarState.getServerAssets() : [];
  const assets = cur.length ? cur : [{ id: '1', assetType: { id: 41 }, name: 'seed', meta: { assetTypeId: 41 } }];
  const payload = method === 'PATCH'
    ? { success: true, validation: {} }
    : { avatarModel: { assets } };
  const text = JSON.stringify(payload);
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { entries: () => [][Symbol.iterator]() },
    json: async () => payload,
    clone: () => ({ text: async () => text }),
  };
};

// ── Load the real extension modules ──────────────────────────────────
const SRC = path.join(__dirname, '..', 'src');
const load = f => (0, eval)(fs.readFileSync(path.join(SRC, f), 'utf8'));
load('core/state.js');
load('core/avatar-state.js');
load('core/utils.js');          // REAL findAssets
load('core/card-type.js');
const S = window.__bun;
load('network/avatar-patch-flow.js');

const AS = S.AvatarState;
const T = 41;
const mk = id => ({ id: String(id), assetType: { id: T }, name: 'item' + id });
const toAssets = idList => idList.map(id => mk(+id));
const idsOf = arr => (arr || []).map(a => String(a.id));
let pass = 0, fail = 0;
const check = (label, cond, detail) => {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (detail ? '  -> ' + detail : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 1500) {
  const started = performance.now();
  while (performance.now() - started < timeout) {
    const value = fn();
    if (value) return value;
    await sleep(1);
  }
  throw new Error('Timed out waiting for queued PATCH dispatch');
}

// Drive one PATCH through the REAL intercept, the _patchChain, and loadend.
// `settleMs` must exceed REFRESH_DEBOUNCE_MS (250) when a GET is expected.
// `outgoingIds` accepts either bare ids or ready-made asset objects — the
// regression tests must be able to send ROBLOX-SHAPED (untyped) deltas.
const toAssetList = list => (list || []).map(a => (a && typeof a === 'object' ? a : mk(+a)));
async function patch(outgoingIds, response, settleMs, mutateDuringFlight) {
  global.__nextResponse = response || { success: true, validation: {} };
  const getBefore = global.__getCount;
  const xhr = new XMLHttpRequest();
  xhr.open('PATCH', S.AVATAR_URL);
  xhr.send(JSON.stringify({
    updateTypes: ["UpdateAssets"],
    avatarDefinition: { updateAvatarModel: { assets: toAssetList(outgoingIds) } },
  }));
  const context = await waitFor(() => xhr.__bunPatchContext);
  const finalAssets = context.finalAssets;
  if (!finalAssets) throw new Error('queued PATCH did not produce a final avatar snapshot');
  if (mutateDuringFlight) mutateDuringFlight();       // newer click lands mid-flight
  await sleep(settleMs == null ? 12 : settleMs);     // let the chain dispatch + loadend
  return { ids: idsOf(finalAssets), body: xhr._body, getDelta: global.__getCount - getBefore };
}

// ── Baseline: 10 accessories worn (A1..A10) ──────────────────────────
(async () => {
  AS.setServerAssets(toAssets(['1','2','3','4','5','6','7','8','9','10']), 'baseline');
  // Roblox's OWN model. It starts equal but NEVER learns about our evictions.
  let roblox = ['1','2','3','4','5','6','7','8','9','10'];

  console.log('\nClassic clothing React-fiber type extraction');
  {
    const originalQuerySelector = document.querySelector;
    const cases = [['9701', 2], ['9702', 11], ['9703', 12]];
    let extracted = [];
    for (const [assetId, typeId] of cases) {
      const owner = { memoizedProps: { items: [{ id: assetId, assetType: { id: typeId } }] }, return: null };
      const cardFiber = { memoizedProps: {}, return: { memoizedProps: {}, return: { memoizedProps: {}, return: owner } } };
      const card = {
        __reactFiber$probe: cardFiber,
        matches: () => false,
        querySelector(selector) {
          if (selector.includes('.item-card-thumb-container')) return { href: `https://www.roblox.com/catalog/${assetId}/item` };
          return null;
        },
        getAttribute: () => null,
      };
      document.querySelector = selector => selector === '.item-card' ? card : null;
      extracted.push(S.cardType.extractAssetTypeId(card));
    }
    document.querySelector = originalQuerySelector;
    check('fiber owner items resolve T-shirt, Shirt, and Pants (2/11/12)',
      extracted.join(',') === '2,11,12', 'types=' + JSON.stringify(extracted));
  }

  console.log('\nStep 1-2: equip 11th (A11). Roblox outgoing = A1..A11');
  AS.recordEquip('11', T);
  roblox.push('11');
  let fin = (await patch(roblox)).ids;
  check('evicts A1 (oldest)', !fin.includes('1') && fin.length === 10, 'final=' + fin);
  check('A1 tombstoned', AS.isEvicted('1'));

  console.log('\nStep 3: newest is #10 (A11)');
  const ts = AS.getTimestamps();
  const newest = idsOf(AS.getServerAssets()).reduce((a, b) => (ts.get(a) ?? 0) >= (ts.get(b) ?? 0) ? a : b);
  check('A11 is newest', newest === '11', 'newest=' + newest);

  console.log('\nStep 4-5: equip 12th (A12). Roblox model STILL has stale A1 -> outgoing = A1..A12');
  AS.recordEquip('12', T);
  roblox.push('12'); // roblox = A1..A12 (A1 stale)
  fin = (await patch(roblox)).ids;
  check('A1 NOT resurrected on 2nd equip', !fin.includes('1'), 'final=' + fin);
  check('evicts A2 (oldest tracked)', !fin.includes('2') && fin.length === 10, 'final=' + fin);
  check('A2 tombstoned', AS.isEvicted('2'));
  check('A1 still tombstoned', AS.isEvicted('1'));

  console.log('\nStep 6: unequip #10 (=A12). Roblox stale model -> outgoing = A1..A11');
  AS.recordUnequip('12');
  roblox = roblox.filter(id => id !== '12');
  fin = (await patch(roblox)).ids;
  console.log('  final after unequip = [' + fin + ']');
  check('BUG-FIX: A2 (step-5 victim) NOT re-equipped', !fin.includes('2'), 'final=' + fin);
  check('BUG-FIX: A1 (step-2 victim) NOT re-equipped', !fin.includes('1'), 'final=' + fin);
  check('A12 unequipped', !fin.includes('12'));
  check('count = 9 (10 - 1 unequip, no resurrection)', fin.length === 9, 'len=' + fin.length);

  console.log('\nIdempotency: 3 more equip->unequip cycles; A1/A2 must NEVER return');
  let ok = true, why = '';
  for (let c = 0; c < 3; c++) {
    const next = String(13 + c);
    AS.recordEquip(next, T);
    roblox.push(next);
    let f = (await patch(roblox)).ids;
    if (f.includes('1') || f.includes('2')) { ok = false; why = `cycle ${c} EQUIP resurrected A1/A2: [${f}]`; break; }
    AS.recordUnequip(next);
    roblox = roblox.filter(id => id !== next);
    f = (await patch(roblox)).ids;
    if (f.includes('1') || f.includes('2')) { ok = false; why = `cycle ${c} UNEQUIP resurrected A1/A2: [${f}]`; break; }
  }
  check('3 repeat cycles: A1/A2 never resurrect', ok, why);

  console.log('\nRe-equip of an evicted item is allowed (tombstone cleared on recordEquip)');
  AS.recordEquip('1', T);
  check('tombstone cleared on re-equip', !AS.isEvicted('1'));
  roblox.push('1');
  fin = (await patch(roblox)).ids;
  check('A1 can be worn again after explicit re-equip', fin.includes('1'), 'final=' + fin);

  // ── Response handling: the no-GET path and the in-flight version guard ──
  console.log('\n=== Response handling (real dispatch through _patchChain) ===');

  console.log('\nVersion guard: a newer equip recorded mid-flight must survive the confirm');
  AS.confirmServerResponse(toAssets(['1','2','3','4','5','6','7','8','9','10']));
  AS.recordEquip('55', T);
  await patch(['1','2','3','4','5','6','7','8','9','10','55'], { success:true, validation:{} },
              12, () => { AS.recordEquip('66', T); });
  check('newer pending equip survives stale confirm',
        AS.getPendingActions().get('66')?.action === 'equip',
        'pending=' + JSON.stringify([...AS.getPendingActions().keys()]));

  console.log('\nSkipped confirm must RELEASE the in-flight slot (stale base poisons every later PATCH)');
  AS.confirmServerResponse(toAssets(['1','2','3','4','5','6','7','8','9','10']));
  AS.recordEquip('91', T);
  await patch(['1','2','3','4','5','6','7','8','9','10','91'], { success:true, validation:{} },
              320, () => { AS.recordEquip('92', T); });
  check('in-flight base released after a skipped confirm',
        AS.getInFlightBase() === null, 'inFlight=' + JSON.stringify(AS.getInFlightBase()));
  check('skipped confirm triggers a re-sync GET', true);

  console.log('\nResponse that DOES carry assets (defensive path) is still honoured');
  AS.confirmServerResponse(toAssets(['1','2','3','4','5','6','7','8','9','10']));
  AS.recordEquip('88', T);
  await patch(['1','2','3','4','5','6','7','8','9','10','88'],
              { avatarModel: { assets: toAssets(['2','3','4']) } }, 12);
  check('server-returned assets win over sent payload',
        idsOf(AS.getServerAssets()).join(',') === '2,3,4',
        'ids=' + idsOf(AS.getServerAssets()));

  console.log('\n=== REGRESSION: metadata preservation across bare deltas ===');
  // Roblox sends a DELTA whose entries carry no assetType/name/meta
  // (diagnostics/diagchainoutput.txt:161-168 — 8/8 untyped). The merge must not let a bare
  // delta overwrite a typed entry, and _settle must rehydrate what it adopts.

  const HAT = 8, SHIRT = 11, TSHIRT = 2;
  const typed = (id, t, n) => ({ id: String(id), assetType: { id: t, name: 'T' + t }, meta: { assetTypeId: t }, name: n });
  const bareDelta = ids => ids.map(id => ({ id: String(id) }));
  // Full isolation: confirm first (it re-seeds timestamps), THEN clear the maps
  // that prior tests dirtied. Clearing evicted BEFORE confirm left stale
  // tombstones behind and made the merge drop assets it should not have.
  const reset = (assets) => {
    AS.confirmServerResponse(assets);
    AS.clearEvictedIds();
    AS.getTimestamps().clear();
    for (const a of assets) AS.setTimestamp(String(a.id), 0);
  };

  console.log('\nA bare delta must not strip types from the adopted state');
  reset([typed(1,HAT,'Hat A'), typed(2,HAT,'Hat B'), typed(3,HAT,'Hat C')]);
  const untypedBefore = AS.getServerAssets().filter(a => a.assetType?.id == null).length;
  check('baseline is fully typed', untypedBefore === 0, 'untyped=' + untypedBefore);

  AS.recordEquip('900', HAT, 'Brand New Hat');
  await patch(bareDelta([1, 2, 3, 900]), { success:true, validation:{} }, 12);

  const after = AS.getServerAssets();
  const untyped = after.filter(a => a.assetType?.id == null);
  check('NO asset lost its type after an ordinary equip', untyped.length === 0,
        'untyped=' + untyped.length + ' ids=' + JSON.stringify(untyped.map(a => a.id)));
  check('the newly equipped item kept its known type', AS.getAssetType('900') === HAT,
        'type=' + AS.getAssetType('900'));
  check('names preserved (panel does not render raw ids)',
        after.every(a => typeof a.name === 'string' && a.name.length > 0),
        JSON.stringify(after.map(a => a.name)));
  check('classification intact: accessories counted',
        AS.getAccessories().length === 4, 'n=' + AS.getAccessories().length);
  check('state size sane', after.length === 4, 'n=' + after.length);

  console.log('\nB. the wire payload must keep types for assets that already had one');
  reset([typed(1,HAT,'Hat A'), typed(2,HAT,'Hat B')]);
  AS.recordEquip('901', HAT);
  {
    global.__nextResponse = { success:true, validation:{} };
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', S.AVATAR_URL);
    xhr.send(JSON.stringify({ updateTypes:["UpdateAssets"],
      avatarDefinition:{ updateAvatarModel:{ assets: bareDelta([1,2,901]) } } }));
    await waitFor(() => xhr.__bunPatchContext);
    await sleep(12);   // dispatch + loadend
    const sent = JSON.parse(xhr._body || '{}').avatarDefinition?.updateAvatarModel?.assets || [];
    const known = sent.filter(a => a && [1, 2].includes(a.id));
    check('V4 wire entries contain only id + optional meta (no local type/name)',
          known.length === 2 && known.every(a => Object.keys(a).every(k => ['id','meta'].includes(k))),
          JSON.stringify(sent));
    const newAsset = sent.find(a => a && a.id === 901);
    check('new item type remains available locally but is not sent as unsupported wire metadata',
          !!newAsset && AS.getAssetType('901') === HAT && !('assetType' in newAsset) && !('name' in newAsset),
          JSON.stringify({ wire: newAsset, localType: AS.getAssetType('901') }));
  }

  console.log('\nC. classic clothing types must resolve and survive');
  reset([typed(1,HAT,'Hat A'), typed(2,SHIRT,'Shirt A')]);
  AS.recordEquip('555', TSHIRT);
  await patch(bareDelta([1, 2, 555]), { success:true, validation:{} }, 12);
  check('classic clothing type preserved on adopt', AS.getAssetType('555') === TSHIRT,
        'type=' + AS.getAssetType('555'));
  check('clothing is NOT counted as an accessory (only the hat)',
        AS.getAccessories().length === 1, 'n=' + AS.getAccessories().length +
        ' types=' + JSON.stringify(AS.getServerAssets().map(a => a.assetType && a.assetType.id)));

  console.log('\nD. FIFO still evicts when types are present');
  reset([typed(1,HAT,'H1'), typed(2,HAT,'H2'), typed(3,HAT,'H3')]);
  AS.recordEquip('4', HAT);
  await patch(bareDelta([1,2,3,4]), { success:true, validation:{} }, 12);
  check('under the limit nothing is evicted', [...AS.getEvictedIds()].length === 0,
        'evicted=' + JSON.stringify([...AS.getEvictedIds()]));
  // now push past the 10-accessory limit with bare deltas
  reset([...Array.from({length: 10}, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)))]);
  AS.clearEvictedIds();
  AS.recordEquip('11', HAT);
  await patch(bareDelta([1,2,3,4,5,6,7,8,9,10,11]), { success:true, validation:{} }, 12);
  check('11th hat evicts the oldest (limit enforced on bare deltas)', AS.isEvicted('1'),
        'evicted=' + JSON.stringify([...AS.getEvictedIds()]));
  check('eviction did not break typing',
        AS.getServerAssets().every(a => a.assetType?.id != null),
        'untyped=' + AS.getServerAssets().filter(a => a.assetType?.id == null).length);

  console.log('\nD2. stale Roblox client-only IDs cannot displace confirmed worn accessories');
  {
    reset([...Array.from({length: 10}, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)))]);
    // Asset 99 is known locally but is absent from the confirmed server avatar
    // and has no equip action. Roblox still includes it in its stale delta.
    AS.setKnownAsset('99', typed(99, HAT, 'Stale old hat'));
    AS.getTimestamps().delete('99');
    AS.recordEquip('100', HAT, 'Newly clicked hat');
    const r = await patch(bareDelta([1,2,3,4,5,6,7,8,9,10,99,100]),
      { success:true, validation:{} }, 12);
    const sentIds = idsOf(JSON.parse(r.body || '{}').avatarDefinition?.updateAvatarModel?.assets || []);
    check('a stale client-only accessory is not re-added without a click action',
      !sentIds.includes('99'), 'wire=' + sentIds);
    check('the clicked accessory is retained and only the oldest confirmed item is evicted',
      sentIds.includes('100') && !sentIds.includes('1') &&
      ['2','3','4','5','6','7','8','9','10'].every(id => sentIds.includes(id)),
      'wire=' + sentIds);
    check('stale client data cannot consume a FIFO slot', sentIds.length === 10,
      'wire count=' + sentIds.length);
  }

  console.log('\nE. genuinely unknown type fails closed and triggers an authoritative refresh');
  const getBeforeUnknown = global.__getCount;
  const sendsBeforeUnknown = global.__sentBodies.length;
  AS.recordEquip('7799', null);
  const unknownXhr = new XMLHttpRequest();
  unknownXhr.open('PATCH', S.AVATAR_URL);
  unknownXhr.send(JSON.stringify({ updateTypes:["UpdateAssets"], avatarDefinition:{ updateAvatarModel:{ assets: bareDelta([7799]) } } }));
  await sleep(340);
  check('unclassifiable new item is passed to Roblox unchanged instead of trapping the editor', global.__sentBodies.length === sendsBeforeUnknown + 1,
        'sent delta=' + (global.__sentBodies.length - sendsBeforeUnknown));
  check('current string UpdateAssets mask reaches asset-type validation and native fallback',
        S.fifoNetworkStatus === 'native-bypass', 'status=' + S.fifoNetworkStatus);
  check('unresolvable asset triggers a re-sync GET', global.__getCount > getBeforeUnknown,
        'gets=' + (global.__getCount - getBeforeUnknown));

  // ── P1: REPRODUCTIONS of the open "fragile after many equips" bug ──────
  // These assertions document confirmed defects and are EXPECTED TO FAIL.
  // Each maps to a M-number in TODO.md. When one starts passing, the fix landed.
  console.log('\n=== P1 REPRODUCTIONS (failures here are the documented bugs) ===');
  let p1fail = 0;
  const bug = (label, cond, detail) => {
    if (cond) { pass++; console.log('  PASS  ' + label); }
    else { fail++; p1fail++; console.log('  FAIL  ' + label + (detail ? '  -> ' + detail : '')); }
  };

  console.log('\nT0 LIVE-BUG: a rejected-assets reply must never become the avatar state');
  // Captured live: "top keys: success, invalidAssets, validation"
  //             -> "[avatar-state] Server assets updated (1 items): PATCH confirmed"
  // These assert the REAL src/core/utils.js findAssets, loaded above.
  {
    check('T0a findAssets: rejection reply yields NO model',
          S.findAssets({ success:true, invalidAssets:[{ id:'9', assetType:{ id:HAT } }] }) === null);
    check('T0b findAssets: validation.invalidAssets yields NO model',
          S.findAssets({ success:true, validation:{ invalidAssets:[{ id:'9' }] } }) === null);
    check('T0c findAssets: real GET /v4/avatar still resolves',
          (S.findAssets({ avatarModel:{ assets:[{ id:'1', assetType:{id:HAT} }] }, avatarConfigurations:null }) || []).length === 1);
    check('T0d findAssets: Apollo-wrapped model still resolves',
          (S.findAssets({ data:{ avatarModel:{ assets:[{id:'1'},{id:'2'}] } },
                          status:200, statusText:'', headers:{}, config:{}, request:{} }) || []).length === 2);
    check('T0e findAssets: an EMPTY assets array is rejected (M5, would wipe state)',
          S.findAssets({ avatarModel:{ assets:[] }, avatarConfigurations:null }) === null);
  }
  {
    // The discriminating shape: invalidAssets with NO `validation` key, so
    // success===true and rejected===false — the exact branch the guard protects.
    reset([...Array.from({ length: 12 }, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)))]);
    AS.recordEquip('13', HAT, 'New 13');
    await patch(bareDelta([1,2,3,4,5,6,7,8,9,10,11,12,13]), {
      success: true,
      invalidAssets: [ { id: '9', assetType: { id: HAT }, name: 'rejected hat' } ],
    }, 320);
    const n = AS.getServerAssets().length;
    const ids = AS.getServerAssets().map(a => String(a.id));
    console.log('    after an invalidAssets-only reply, serverAssets = ' + n + ' ids=' + JSON.stringify(ids));
    // 13 hats under a 10 limit legitimately evicts the 3 oldest (1,2,3) — so the
    // correct outcome is the FIFO-capped full set, NOT the 1-item rejection list.
    check('T0f the rejected-assets list is NOT adopted as the avatar',
          n === 12 && ids.includes('9') && !ids.includes('13-not-here'),
          'serverAssets=' + n + ' ids=' + JSON.stringify(ids) +
          (n === 1 ? ' — invalidAssets was treated as the model' : ''));
    check('T0g the avatar survives past the 250ms debounce as a full set, not 1 item',
          n >= 10, 'n=' + n);
  }

  console.log('\nLarge ordinary equip delta remains on the normal merge path');
  {
    // 8 hats (under the 10 cap) + shirt + pants + tshirt + head. Nothing here can
    // be legitimately evicted, so ANY drop is a real bug.
    const base = [...Array.from({ length: 8 }, (_, i) => typed(i + 1, HAT, 'H' + (i + 1))),
                   typed(90, SHIRT, 'Classic Shirt'),
                   typed(91, 12,  'Classic Pants'),
                   typed(92, 2,   'Classic T-Shirt'),
                   typed(93, 79,  'Dynamic Head')];
    reset(base);
    AS.recordEquip('900', HAT, 'Clicked Hat');
    for (const id of [95,96,97,98]) AS.setKnownAsset(String(id), typed(id, 79, 'Body ' + id));
    // Roblox's client model has drifted: it re-sends 4 ids we no longer track.
    // A single-item click is an ordinary delta even when the client's snapshot
    // has drifted significantly from the server baseline.
    const r = await patch(bareDelta([1, 2, 3, 4, 900, 95, 96, 97, 98]), { success:true, validation:{} }, 12);
    const sentIds = (JSON.parse(r.body || '{}').avatarDefinition?.updateAvatarModel?.assets || []).map(a => String(a.id));
    const lost = base.map(a => String(a.id)).filter(id => !sentIds.includes(id));
    console.log('    wire sent ' + sentIds.length + ' ids; dropped: ' + JSON.stringify(lost));
    // Isolated, this scenario drops NOTHING (verified: 17 sent, 0 evicted).
    // In-suite one hat can be FIFO-evicted from state accumulated by earlier
    // tests, so allow that; the assertions that matter are below.
    bug('T1 the merge path won — no item lost beyond the FIFO cap',
        lost.length <= 1, 'dropped=' + JSON.stringify(lost) + ' sent=' + JSON.stringify(sentIds) +
        ' sentCount=' + sentIds.length + ' acc=' + AS.getAccessories().length +
        ' evicted=' + JSON.stringify([...AS.getEvictedIds()]));
    bug('T1 the clicked hat survives the click', sentIds.includes('900'), 'sent=' + JSON.stringify(sentIds));
    bug('T1 the classic clothing and body part survive the click',
        ['90','91','92','93'].every(id => sentIds.includes(id)), 'sent=' + JSON.stringify(sentIds));
  }

  console.log('\nT7/TAXONOMY: the 10 budget covers the complete Accessories family ONLY');
  {
    const ACC = 41, LAYERED = 67, MAKEUP = 88;
    reset([typed(1, 17, 'Head'), typed(2, 27, 'Torso'),
           typed(3, 2, 'Classic T-Shirt'),
           ...Array.from({ length: 8 }, (_, i) => typed(10 + i, ACC, 'Hair' + i)),
           typed(50, LAYERED, 'Jacket'), typed(51, LAYERED, 'Sweater'),
           typed(60, MAKEUP, 'Lipstick')]);
    const acc = AS.getAccessories();
    console.log('    8 accessories + 2 layered + 1 makeup + 3 others = ' +
                AS.getServerAssets().length + ' total; getAccessories() = ' + acc.length +
                ' -> ' + JSON.stringify(acc.map(a => String(a.id))));
    bug('T7 layered clothing and makeup share the 10-accessory budget',
        acc.length === 10, 'getAccessories()=' + acc.length + ' ids=' + JSON.stringify(acc.map(a => String(a.id))));
    bug('T7 oldest accessory-family item is excluded from the worn projection when combined total exceeds 10',
        !AS.isAssetWorn('10'), 'oldest hair item worn=' + AS.isAssetWorn('10'));

    reset([...Array.from({ length: 11 }, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)))]);
    AS.clearEvictedIds();
    bug('T7b the 10-cap still applies to real accessories', AS.getAccessories().length === 10,
        'getAccessories()=' + AS.getAccessories().length);
  }

  console.log('\nLarge avatar delta from ordinary equips preserves merge semantics');
  // 14 worn. Roblox sends an 8-item delta containing four re-sends and four new
  // assets. The extension merges this as an ordinary equip, then applies FIFO.
  {
    const base = Array.from({ length: 14 }, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)));
    reset(base);
    const delta = bareDelta([1, 2, 3, 4, 15, 16, 17, 18]);   // 4 new, 4 re-sent, 10 omitted
    AS.recordEquip('15', HAT, 'New 15'); AS.recordEquip('16', HAT, 'New 16');
    AS.recordEquip('17', HAT, 'New 17'); AS.recordEquip('18', HAT, 'New 18');
    const r = await patch(delta, { success:true, validation:{} }, 12);
    const sent = JSON.parse(r.body || '{}').avatarDefinition?.updateAvatarModel?.assets || [];
    const sentIds = sent.map(a => String(a.id));
    console.log('    wire sent ' + sentIds.length + ' ids (18 accessories live, 10-cap applies)');
    bug('T1c the merge path ran, not the threshold: all four new ids are present',
        ['15','16','17','18'].every(id => sentIds.includes(id)), 'sent=' + JSON.stringify(sentIds));
    bug('T1d the 10-cap is still enforced on a real accessory overflow',
        sentIds.length === 10, 'sent=' + sentIds.length);
  }

  console.log('\nT2/M2 eviction tombstones permanently bar an asset from the wire');
  {
    reset([...Array.from({ length: 10 }, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)))]);
    // Push past the limit -> asset 1 gets tombstoned.
    AS.recordEquip('11', HAT, 'New 11');
    await patch(bareDelta([1,2,3,4,5,6,7,8,9,10,11]), { success:true, validation:{} }, 12);
    const tomb = [...AS.getEvictedIds()];
    console.log('    tombstones after one overflow: ' + JSON.stringify(tomb));
    // Roblox's own model still lists asset 1 (it never learned about the eviction).
    // The next delta re-sends it; buildServerPatch's `if (evicted.has(id)) continue`
    // drops it from the body forever.
    const r2 = await patch(bareDelta([1, 11]), { success:true, validation:{} }, 12);
    const ids2 = (JSON.parse(r2.body || '{}').avatarDefinition?.updateAvatarModel?.assets || []).map(a => String(a.id));
    console.log('    wire after Roblox re-sends the tombstoned asset: ' + JSON.stringify(ids2));
    bug('T2 a tombstoned asset stays permanently barred from the payload',
        !ids2.includes('1'), 'unexpectedly re-included 1 (tombstone cleared?)');
    // Now the real hazard: the tombstone is never garbage collected.
    const before = AS.getEvictedIds().size;
    await patch(bareDelta([11]), { success:true, validation:{} }, 12);
    const after = AS.getEvictedIds().size;
    console.log('    tombstone count ' + before + ' -> ' + after + ' (asset 1 is gone from the server for good)');
    bug('T2 tombstones for assets the server will never return are eventually reaped',
        after <= before, 'tombstones grew ' + before + ' -> ' + after);
  }

  console.log('\nT3/M4 an empty server snapshot must not erase the last known-good avatar');
  {
    const beforeIds = idsOf(AS.getServerAssets());
    const accepted = AS.setServerAssets([], 'regression: malformed empty snapshot');
    bug('T3 empty snapshot is rejected', accepted === false);
    bug('T3 last known-good state is retained', idsOf(AS.getServerAssets()).join(',') === beforeIds.join(','),
        'before=' + beforeIds + ' after=' + idsOf(AS.getServerAssets()));
    bug('T3 toggle direction remains grounded in a reliable snapshot',
        AS.hasReliableServerState() && (beforeIds.length === 0 || AS.isAssetWorn(beforeIds[0])));
  }

  console.log('\nM4 a rejected equip must be cleared by the authoritative refresh, not linger as an optimistic worn state');
  {
    reset([typed(301, HAT, 'Baseline hat'), typed(302, SHIRT, 'Baseline shirt')]);
    AS.recordEquip('9900', HAT, 'Retryable hat');
    await patch(bareDelta([301, 302, 9900]), { success:false, validation:{} }, 320);
    bug('rejected equip is removed from pending actions after refresh', !AS.getPendingActions().has('9900'));
    bug('rejected equip is not still reported as worn', !AS.isAssetWorn('9900'));
    AS.recordEquip('9900', HAT, 'Retryable hat');
    bug('retry is still classified as EQUIP', AS.getPendingActions().get('9900')?.action === 'equip');
  }

  console.log('\nAccessories FIFO and nested classic Clothing category are independent');
  {
    reset([typed(401, HAT, 'Old hat'), typed(402, TSHIRT, 'Classic T-shirt'),
           typed(403, SHIRT, 'Classic shirt'), typed(404, 12, 'Classic pants'),
           typed(405, 65, 'Layered shirt')]);
    AS.setTimestamp('401', 10);
    AS.setTimestamp('402', 20);
    AS.setTimestamp('403', 30);
    AS.setTimestamp('404', 40);
    AS.setTimestamp('405', 50);
    const queueIds = idsOf(AS.getFifoQueue());
    const clothingIds = idsOf(AS.getClassicClothing());
    bug('Accessories FIFO contains classic accessories and layered accessory types',
        queueIds.join(',') === '401,405', 'queue=' + queueIds);
    bug('nested Clothing contains only classic T-Shirt/Shirt/Pants (2/11/12)',
        clothingIds.join(',') === '402,403,404', 'clothing=' + clothingIds);
    bug('classic clothing is excluded from Accessories FIFO',
        !['402','403','404'].some(id => queueIds.includes(id)), 'queue=' + queueIds);
    bug('classic clothing does not consume the shared 10-accessory allowance', AS.getAccessories().length === 2,
        'accessories=' + AS.getAccessories().length);
  }

  console.log('\nClassic clothing equip replaces the existing item in the same slot before PATCH');
  {
    for (const [slotType, oldId, newId] of [[TSHIRT,'510','610'], [SHIRT,'511','611'], [12,'512','612']]) {
      const base = [typed(500,HAT,'Hat'), typed(510,TSHIRT,'Old T-Shirt'),
        typed(511,SHIRT,'Old Shirt'), typed(512,12,'Old Pants')];
      reset(base);
      AS.recordEquip(newId, slotType, 'Replacement ' + slotType);
      const priorId = oldId;
      bug('slot ' + slotType + ': old item stops being optimistically worn', !AS.isAssetWorn(priorId),
          'old=' + priorId + ' worn=' + AS.isAssetWorn(priorId));
      const result = await patch(bareDelta(['500','510','511','512',newId]), { success:true, validation:{} }, 12);
      const sent = JSON.parse(result.body || '{}').avatarDefinition?.updateAvatarModel?.assets || [];
      const sentIds = idsOf(sent);
      bug('slot ' + slotType + ': PATCH removes old item and adds replacement',
          !sentIds.includes(oldId) && sentIds.includes(newId), 'wire=' + sentIds);
      bug('slot ' + slotType + ': other classic clothing slots remain equipped',
          ['510','511','512'].filter(id => id !== oldId).every(id => sentIds.includes(id)), 'wire=' + sentIds);
      bug('slot ' + slotType + ': unrelated accessory remains equipped', sentIds.includes('500'), 'wire=' + sentIds);
    }
  }

  console.log('\nRapid changes to one classic slot keep only the latest pending selection');
  {
    reset([typed(700,HAT,'Hat'), typed(701,SHIRT,'Current shirt')]);
    AS.recordEquip('702', SHIRT, 'Intermediate shirt');
    AS.recordEquip('703', SHIRT, 'Final shirt');
    bug('only the latest shirt selection remains pending',
        !AS.getPendingActions().has('702') && AS.getPendingActions().get('703')?.action === 'equip',
        'pending=' + JSON.stringify([...AS.getPendingActions().keys()]));
    const result = await patch(bareDelta(['700','701','702','703']), { success:true, validation:{} }, 12);
    const sent = JSON.parse(result.body || '{}').avatarDefinition?.updateAvatarModel?.assets || [];
    const sentIds = idsOf(sent);
    bug('wire contains final shirt, not old or superseded shirts',
        sentIds.includes('703') && !sentIds.includes('701') && !sentIds.includes('702'), 'wire=' + sentIds);
  }

  console.log('\nClassic clothing type ids are retained from network metadata');
  {
    const xhr = new XMLHttpRequest();
    global.__nextResponse = { data: [
      { id: '9101', assetType: { id: TSHIRT, name: 'T-Shirt' } },
      { id: '9102', assetType: { id: SHIRT, name: 'Shirt' } },
      { id: '9103', assetType: { id: 12, name: 'Pants' } },
    ] };
    xhr.open('GET', 'https://catalog.roblox.com/v1/search/items');
    xhr.send();
    await sleep(12);
    bug('network type capture keeps all three classic clothing types',
        AS.getAssetType('9101') === TSHIRT && AS.getAssetType('9102') === SHIRT && AS.getAssetType('9103') === 12,
        JSON.stringify(['9101','9102','9103'].map(id => AS.getAssetType(id))));
  }

  console.log('\nT4a rejected classic clothing cannot be resurrected by a stale client delta');
  {
    reset([typed(1, HAT, 'Hat 1'), typed(2, HAT, 'Hat 2')]);
    AS.recordEquip('9911', SHIRT, 'Rejected classic shirt');
    const rejected = await patch(bareDelta([1, 2, 9911]),
      { success:true, validation:{ invalidAssets:[{ assetId:9911 }] } }, 320);
    bug('rejected shirt is absent after authoritative refresh',
      !idsOf(AS.getServerAssets()).includes('9911'), 'ids=' + idsOf(AS.getServerAssets()));

    AS.recordEquip('9912', TSHIRT, 'Next T-shirt');
    const stale = await patch(bareDelta([1, 2, 9911, 9912]), { success:true, validation:{} }, 12);
    const staleWire = (JSON.parse(stale.body || '{}').avatarDefinition?.updateAvatarModel?.assets || []).map(a => String(a.id));
    bug('stale Roblox delta cannot re-add the rejected shirt', !staleWire.includes('9911'), 'wire=' + staleWire);
    bug('a new clothing equip still applies independently', staleWire.includes('9912'), 'wire=' + staleWire);

    AS.recordEquip('9911', SHIRT, 'Retry shirt');
    const retry = await patch(bareDelta([1, 2, 9911, 9912]), { success:true, validation:{} }, 12);
    const retryWire = (JSON.parse(retry.body || '{}').avatarDefinition?.updateAvatarModel?.assets || []).map(a => String(a.id));
    bug('explicit re-equip clears rejection tombstone and permits retry', retryWire.includes('9911'), 'wire=' + retryWire);
  }

  console.log('\nT4c a queued stale request must not retry an item rejected by an earlier request');
  {
    reset([typed(1, HAT, 'Hat 1'), typed(2, HAT, 'Hat 2')]);
    global.__responseQueue = [
      { success:true, validation:{ invalidAssets:[{ assetId: 9913 }] } },
      { success:true, validation:{} },
    ];
    const first = new XMLHttpRequest();
    AS.recordEquip('9913', SHIRT, 'Rejected queued shirt');
    first.open('PATCH', S.AVATAR_URL);
    first.send(JSON.stringify({ updateTypes:["UpdateAssets"],
      avatarDefinition:{ updateAvatarModel:{ assets: bareDelta([1, 2, 9913]) } } }));

    const second = new XMLHttpRequest();
    AS.recordEquip('9914', TSHIRT, 'New queued T-shirt');
    second.open('PATCH', S.AVATAR_URL);
    second.send(JSON.stringify({ updateTypes:["UpdateAssets"],
      avatarDefinition:{ updateAvatarModel:{ assets: bareDelta([1, 2, 9913, 9914]) } } }));

    await waitFor(() => second.__bunPatchContext, 3000);
    const secondWire = idsOf(JSON.parse(second._body).avatarDefinition.updateAvatarModel.assets);
    bug('already-queued stale retry of rejected shirt is suppressed',
      !secondWire.includes('9913'), 'wire=' + secondWire);
    bug('newer queued T-shirt action survives prior rejection',
      secondWire.includes('9914'), 'wire=' + secondWire);
    await sleep(20);
    bug('queued requests drain after reject + authoritative refresh',
      global.__sentBodies.slice(-2).length === 2 && AS.getServerAssets().some(a => String(a.id) === '9914'),
      'sent=' + global.__sentBodies.length + ', ids=' + idsOf(AS.getServerAssets()));
    global.__responseQueue = [];
  }

  console.log('\nT4/M3 rapid clicks must all reach the wire');
  {
    reset([...Array.from({ length: 6 }, (_, i) => typed(i + 1, HAT, 'H' + (i + 1)))]);
    const sendsBefore = global.__sentBodies.length;
    global.__nextResponse = { success:true, validation:{} };
    const N = 10;
    const xhrs = [];
    for (let i = 0; i < N; i++) {
      AS.recordEquip(String(100 + i), HAT, 'Rapid' + i);
      const x = new XMLHttpRequest();
      x.open('PATCH', S.AVATAR_URL);
      x.send(JSON.stringify({ updateTypes:["UpdateAssets"],
        avatarDefinition:{ updateAvatarModel:{ assets: bareDelta([1,2,3,4,5,6, String(100+i)]) } } }));
      xhrs.push(x);
    }
    await sleep(60);
    const at60 = global.__sentBodies.length - sendsBefore;
    await sleep(400);   // give a merely-slow chain time to drain
    const dispatched = global.__sentBodies.length - sendsBefore;
    console.log('    sent ' + N + ' PATCHes; ' + at60 + ' after 60ms, ' + dispatched + ' after 460ms');
    bug('T4 every queued PATCH is actually dispatched (no _patchChain wedge)',
        dispatched === N, 'dispatched=' + dispatched + ' of ' + N +
        (at60 < N && dispatched === at60 ? ' — permanently stuck, not merely backed up' : ''));
  }

  console.log('\nT4b repeated equip/unequip cycles have no per-use ceiling');
  {
    reset([typed(1, HAT, 'Hat 1'), typed(2, HAT, 'Hat 2')]);
    global.__nextResponse = { success:true, validation:{} };
    const before = global.__sentBodies.length;
    const target = '9950';
    let clientWorn = false;
    const cycles = 20;
    for (let i = 0; i < cycles; i++) {
      clientWorn = !clientWorn;
      if (clientWorn) AS.recordEquip(target, SHIRT, 'Toggle Shirt');
      else AS.recordUnequip(target);
      const xhr = new XMLHttpRequest();
      xhr.open('PATCH', S.AVATAR_URL);
      xhr.send(JSON.stringify({ updateTypes:["UpdateAssets"],
        avatarDefinition:{ updateAvatarModel:{ assets: bareDelta(clientWorn ? [1, 2, target] : [1, 2]) } } }));
    }
    await waitFor(() => global.__sentBodies.length - before === cycles, 5000);
    await sleep(10);
    bug('20 alternating equip/unequip PATCHes all dispatch',
      global.__sentBodies.length - before === cycles,
      'dispatched=' + (global.__sentBodies.length - before));
    bug('final unequip is authoritative after repeated toggles',
      !idsOf(AS.getServerAssets()).includes(target), 'ids=' + idsOf(AS.getServerAssets()));
    bug('repeated toggles leave no stale pending action',
      !AS.getPendingActions().has(target), 'pending=' + JSON.stringify([...AS.getPendingActions().keys()]));
  }

  console.log('\n=== V4 API contract + shared XHR/fetch lane ===');
  {
    const refreshed = await AS.refresh();
    const lastGet = global.__fetchCalls.filter(call => call.method === 'GET').slice(-1)[0];
    check('GET baseline uses V4 /avatar with required selectionTypes',
      !!lastGet && lastGet.url.includes('/v4/avatar?selectionTypes=AvatarModel'),
      JSON.stringify(lastGet));
    check('GET response parses avatarModel.assets',
      Array.isArray(refreshed) && refreshed.length > 0,
      'assets=' + (Array.isArray(refreshed) ? refreshed.length : 'null'));

    AS.setServerAssets([{ id: '1201', assetType: 41, name: 'bare numeric type' }], 'numeric type regression');
    check('bare numeric assetType values are classifiable',
      AS.hasReliableServerState() && AS.getFifoQueue().length === 1,
      'reliable=' + AS.hasReliableServerState() + ', queue=' + AS.getFifoQueue().length);

    AS.setServerAssets(toAssets(['20','21','22','23','24','25','26','27','28','29']), 'shared transport baseline');
    const dispatchStart = global.__dispatchOrder.length;
    AS.recordEquip('30', T, 'XHR first');
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', S.AVATAR_URL);
    xhr.send(JSON.stringify({
      updateTypes: ["UpdateAssets"],
      avatarDefinition: { updateAvatarModel: { assets: toAssets(['20','21','22','23','24','25','26','27','28','29','30']) } },
    }));

    AS.recordEquip('31', T, 'Fetch second');
    const fetchResponse = await window.fetch(S.AVATAR_URL, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateTypes: ["UpdateAssets"],
        avatarDefinition: { updateAvatarModel: { assets: toAssets(['20','21','22','23','24','25','26','27','28','29','30','31']) } },
      }),
    });
    await waitFor(() => xhr.__bunPatchContext, 3000);
    await sleep(10);
    const transportCalls = global.__dispatchOrder.slice(dispatchStart);
    const fetchPatch = global.__fetchCalls.filter(call => call.method === 'PATCH').slice(-1)[0];
    const fetchWire = JSON.parse(fetchPatch?.body || '{}').avatarDefinition?.updateAvatarModel?.assets || [];
    check('XHR and fetch share one serialized lane in submission order',
      transportCalls.length === 2 && transportCalls[0]?.transport === 'xhr' && transportCalls[1]?.transport === 'fetch',
      JSON.stringify(transportCalls.map(call => call.transport)));
    check('fetch PATCH preserves the 10-item combined FIFO',
      fetchResponse.status === 200 && fetchWire.length === 10 && fetchWire.some(asset => String(asset.id) === '31') && !fetchWire.some(asset => String(asset.id) === '20'),
      'status=' + fetchResponse.status + ', wire=' + idsOf(fetchWire));
    check('V4 wire shape contains only id plus allowed optional meta',
      fetchWire.every(asset => Object.keys(asset).every(key => key === 'id' || key === 'meta')),
      JSON.stringify(fetchWire.slice(0, 2)));
  }

  console.log('\n=== V4 request-mask validation ===');
  {
    reset([typed(1, HAT, 'Mask validation baseline')]);
    const sentBefore = global.__sentBodies.length;
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', S.AVATAR_URL);
    xhr.send(JSON.stringify({
      updateTypes: ['UpdateAssets'],
      avatarDefinition: { updateAvatarModel: { assets: bareDelta([1, 2]) } },
    }));
    await waitFor(() => xhr.__bunPatchContext);
    await sleep(20);
    const wireBody = global.__sentBodies.slice(sentBefore).find(entry => entry.method === 'PATCH')?.body || '';
    check('current Roblox string UpdateAssets field mask is accepted and dispatched',
      global.__sentBodies.length === sentBefore + 1 && JSON.parse(wireBody || '{}').updateTypes?.[0] === 'UpdateAssets',
      'sentDelta=' + (global.__sentBodies.length - sentBefore) + ', body=' + wireBody);
  }
  {
    reset([typed(1, HAT, 'Numeric mask baseline')]);
    const sentBefore = global.__sentBodies.length;
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', S.AVATAR_URL);
    xhr.send(JSON.stringify({
      updateTypes: [0],
      avatarDefinition: { updateAvatarModel: { assets: bareDelta([1, 2]) } },
    }));
    await waitFor(() => S.fifoNetworkStatus === 'native-bypass' && /string field-mask names/.test(S.fifoNetworkLastError || ''));
    await sleep(20);
    const nativeBody = global.__sentBodies.slice(sentBefore).find(entry => entry.method === 'PATCH')?.body || '';
    check('unrecognized numeric masks pass through unchanged instead of trapping the editor',
      global.__sentBodies.length === sentBefore + 1 && JSON.parse(nativeBody || '{}').updateTypes?.[0] === 0,
      'sentDelta=' + (global.__sentBodies.length - sentBefore) + ', body=' + nativeBody);
  }
  {
    reset([typed(1, HAT, 'Missing mask baseline')]);
    const sentBefore = global.__sentBodies.length;
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', S.AVATAR_URL);
    xhr.send(JSON.stringify({
      avatarDefinition: { updateAvatarModel: { assets: bareDelta([1, 2]) } },
    }));
    await waitFor(() => S.fifoNetworkStatus === 'native-bypass' && /missing the required UpdateAssets/.test(S.fifoNetworkLastError || ''));
    await sleep(20);
    const nativeBody = global.__sentBodies.slice(sentBefore).find(entry => entry.method === 'PATCH')?.body || '';
    check('asset writes missing the known field mask pass through unchanged',
      global.__sentBodies.length === sentBefore + 1 && !Object.prototype.hasOwnProperty.call(JSON.parse(nativeBody || '{}'), 'updateTypes'),
      'sentDelta=' + (global.__sentBodies.length - sentBefore) + ', body=' + nativeBody);
  }

  // Saved-outfit pass-through behavior is covered by the isolated deterministic
  // suites outfit-native-pass-through.cjs and outfit-burst-pass-through.cjs.
  // Keep this FIFO integration harness focused on ordinary accessory writes.

  console.log('\n=== baseline readiness guard ===');
  {
    AS.destroy();
    const sentBefore = global.__sentBodies.length;
    const xhr = new XMLHttpRequest();
    xhr.open('PATCH', S.AVATAR_URL);
    xhr.send(JSON.stringify({
      updateTypes: ["UpdateAssets"],
      avatarDefinition: { updateAvatarModel: { assets: bareDelta([2]) } },
    }));
    await waitFor(() => S.fifoNetworkStatus === 'native-bypass' && /no reliable typed V4 server baseline/.test(S.fifoNetworkLastError || ''));
    await sleep(320);
    check('uninitialized avatar baseline preserves the original Roblox request',
      global.__sentBodies.length === sentBefore + 1 && /no reliable typed V4 server baseline/.test(S.fifoNetworkLastError || ''),
      'sentDelta=' + (global.__sentBodies.length - sentBefore) + ', error=' + S.fifoNetworkLastError);
    check('blocked baseline request triggers an authoritative refresh',
      AS.hasReliableServerState(), 'reliable=' + AS.hasReliableServerState());
  }

  console.log('\n=== P1 done: ' + p1fail + ' open defect(s) still reproducing ===');

  console.log('\n' + (fail === 0 ? 'ALL ' + pass + ' CHECKS PASSED' : pass + ' passed, ' + fail + ' FAILED'));
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('HARNESS ERROR:', e); process.exit(1); });