const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const mkResponse = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300, statusText: status === 200 ? 'OK' : 'Forbidden',
  headers: { get: name => headers[name.toLowerCase()] || null },
  text: async () => typeof body === 'string' ? body : JSON.stringify(body),
  arrayBuffer: async () => new Uint8Array([137,80,78,71,13,10,26,10]).buffer
});

const rules = {
  accessoryRefinementLowerBounds: {}, accessoryRefinementUpperBounds: {}, accessoryRefinementTypes: [8,42,43,44,45,46]
};
const keys = ['hat','faceAccessory','neckAccessory','shoulderAccessory','frontAccessory','backAccessory'];
for (const k of keys) {
  rules.accessoryRefinementLowerBounds[k] = {
    position: {xPosition:-.25,yPosition:-.25,zPosition:-.25},
    rotation: {xRotation:(k==='frontAccessory'||k==='backAccessory')?-15:-30,yRotation:-30,zRotation:-30},
    scale: {xScale:.8,yScale:.8,zScale:.8}
  };
  rules.accessoryRefinementUpperBounds[k] = {
    position: {xPosition:.25,yPosition:.25,zPosition:.25},
    rotation: {xRotation:(k==='frontAccessory'||k==='backAccessory')?15:30,yRotation:30,zRotation:30},
    scale: {xScale:1.2,yScale:1.2,zScale:1.2}
  };
}
let current = {
  avatarModel: { assets: [
    { id: 123456, name: 'Test Hat', assetType: {id:8,name:'Hat'}, meta: {position:{X:.10,Y:.20,Z:.40},rotation:{X:.11,Y:.12,Z:.13},scale:{X:1,Y:1.1,Z:.9},otherField:'preserve'} },
    { id: 222222, name: 'Test Hair', assetType: {id:41,name:'Hair Accessory'}, meta: {color:'untouched'} },
    { id: 333333, name: 'Test Waist', assetType: {id:47,name:'Waist Accessory'}, meta: {position:{X:0,Y:0,Z:0}} },
    { id: 444444, name: 'Test Front', assetType: {id:45,name:'Front Accessory'}, meta: {position:{X:0,Y:0,Z:0},rotation:{X:0,Y:0,Z:0},scale:{X:1,Y:1,Z:1}} },
    { id: 555555, name: 'Legacy Scale Hat', assetType: {id:8,name:'Hat'}, meta: {position:{X:0,Y:0,Z:0},rotation:{X:0,Y:0,Z:0},scale:{X:1,Y:1.3,Z:1}} }
  ] }
};
let patchCalls = 0, reportTabs = 0, failThumbnailOnce = false, thumbnailFetches = 0;
const browser = {
  storage: {local:{get:async()=>({}),set:async()=>{}}},
  tabs:{query:async()=>[],update:async()=>{},create:async()=>{reportTabs++;return {id:1};}},
  runtime:{getURL:x=>'moz-extension://test/'+x,onMessage:{addListener:()=>{}}},
  permissions:{contains:async()=>true},
  action:{onClicked:{addListener:()=>{}}}
};
const fetch = async (url, options={}) => {
  if (url.includes('/v1/avatar-rules')) return mkResponse(200, rules);
  if (url.includes('tr.rbxcdn.com/')) return mkResponse(200, '', {'content-type':'image/png'});
  if (url.includes('thumbnails.roblox.com/v1/assets')) {
    thumbnailFetches++;
    if (failThumbnailOnce) { failThumbnailOnce = false; throw new Error('NetworkError'); }
    const ids = new URL(url).searchParams.get('assetIds').split(',').map(Number);
    return mkResponse(200, {data: ids.map(id => ({targetId:id,state:'Completed',imageUrl:`https://tr.rbxcdn.com/${id}/150/150/Asset.png`}))});
  }
  if (url.includes('/v4/avatar') && options.method === 'PATCH') {
    patchCalls++;
    if (patchCalls === 1) return mkResponse(403, {errors:[{message:'token'}]}, {'x-csrf-token':'csrf-test'});
    const body = JSON.parse(options.body);
    const next = body.avatarDefinition.updateAvatarModel.assets;
    for (const item of next) {
      const old = current.avatarModel.assets.find(a=>a.id===item.id);
      if (old && item.meta) old.meta = JSON.parse(JSON.stringify(item.meta));
    }
    return mkResponse(200, {success:true});
  }
  if (url.includes('/v4/avatar')) return mkResponse(200, JSON.parse(JSON.stringify(current)));
  throw new Error('unexpected fetch '+url);
};
const context = {browser, fetch, URL, URLSearchParams, Uint8Array, btoa, crypto: require('crypto').webcrypto, setTimeout, clearTimeout, Date, JSON, Number, String, Object, Array, Math, Promise, Error, Set};
vm.createContext(context);
vm.runInContext(fs.readFileSync(require("path").join(__dirname, "..", "background.js"),'utf8'), context);
(async()=>{
  const thumbnails = await context.getAssetThumbnails([123456,123456,222222,-3]);
  assert(thumbnails.ok);
  assert.strictEqual(Object.keys(thumbnails.thumbnails).length, 2, 'thumbnail IDs are deduplicated and invalid IDs are dropped');
  assert(thumbnails.thumbnails[123456].startsWith('data:image/png;base64,'), 'background must return image bytes, not a page-origin CDN URL');
  assert.strictEqual(thumbnails.urlsReturned, 2, 'the resolved CDN URLs should be fetched by the extension background');
  const beforeRetry = thumbnailFetches;
  failThumbnailOnce = true;
  const retriedThumbnails = await context.getAssetThumbnails([987654]);
  assert(retriedThumbnails.ok && retriedThumbnails.thumbnails[987654], 'a transient thumbnail network error should recover on retry');
  assert.strictEqual(thumbnailFetches - beforeRetry, 2, 'thumbnail fetch should retry once after a transient network failure');
  const loaded = await context.loadAvatar();
  assert(loaded.ok);
  assert.deepStrictEqual(Array.from(loaded.assets, a=>a.typeId), [8,45,8]);
  assert.deepStrictEqual(Array.from(context.getOfficialRefinementTypes(rules)), [8,42,43,44,45,46]);
  const narrowedRules = {...rules, accessoryRefinementTypes:[8,42,43,44,45]};
  assert.throws(() => context.getAccessoryBounds(46, narrowedRules), /does not currently list/);
  const incompleteRules = JSON.parse(JSON.stringify(rules));
  delete incompleteRules.accessoryRefinementLowerBounds.hat.position.zPosition;
  assert.throws(() => context.getAccessoryBounds(8, incompleteRules), /missing a required lower or upper bound/);
  const front = context.getAccessoryBounds(45, rules);
  assert.strictEqual(front.rotation.x.min, -0.3);
  assert.strictEqual(front.rotation.x.max, 0.3);
  assert.strictEqual(front.position.y.min, -0.25);
  assert.strictEqual(front.scale.max, 1.2);

  const saved = await context.applyAdjustment({assetId:123456, adjustment:{position:{x:-.10,y:.20,z:0},rotation:{x:.11,y:.12,z:.13},scale:1},dirtyFields:['position.x','scale']});
  assert(saved.ok, JSON.stringify(saved));
  const target = current.avatarModel.assets.find(a=>a.id===123456);
  assert.strictEqual(target.meta.position.X, -.10);
  assert.strictEqual(target.meta.position.Y, .20);
  assert.strictEqual(target.meta.position.Z, .40, 'legacy out-of-range position metadata must survive an unrelated edit');
  assert.strictEqual(target.meta.rotation.X, .11);
  assert.strictEqual(target.meta.otherField, 'preserve');
  assert.deepStrictEqual(target.meta.scale, {X:1,Y:1,Z:1});
  assert.strictEqual(current.avatarModel.assets.find(a=>a.id===222222).meta.color, 'untouched');
  assert.strictEqual(current.avatarModel.assets.find(a=>a.id===333333).meta.position.X, 0);
  assert.strictEqual(patchCalls, 2, 'CSRF must be retried exactly once');

  const bad = await context.applyAdjustment({assetId:444444, adjustment:{position:{x:0,y:0,z:0},rotation:{x:.31,y:0,z:0},scale:1},dirtyFields:['rotation.x']});
  assert(!bad.ok, 'out-of-limit rotation must fail');
  assert.strictEqual(patchCalls, 2, 'invalid value must not reach PATCH');

  const legacyScaleSave = await context.applyAdjustment({assetId:555555, adjustment:{position:{x:.1,y:0,z:0},rotation:{x:0,y:0,z:0},scale:1.1},dirtyFields:['position.x']});
  assert(legacyScaleSave.ok, JSON.stringify(legacyScaleSave));
  const legacyScale = current.avatarModel.assets.find(a=>a.id===555555).meta.scale;
  assert.deepStrictEqual(legacyScale, {X:1,Y:1.3,Z:1}, 'out-of-range scale metadata must remain untouched when another field changes');
  assert.strictEqual(patchCalls, 3);
  console.log('background smoke tests passed', {supported: loaded.assets.length, csrfRetries: 2, patchCalls, reportTabs});
})().catch(error=>{console.error(error);process.exitCode=1;});


// Page-world live preview bridge regression tests.
(()=> {
const fs = require('fs'); const vm = require('vm'); const assert = require('assert');
const listeners = {};
const origin = 'https://www.roblox.com';
const scene = { isScene:true, children:[], traverse(fn){ const walk=o=>{fn(o);for(const c of (o.children||[]))walk(c)};walk(this); }, add(o){this.children.push(o);o.parent=this;}, remove(o){this.children=this.children.filter(x=>x!==o);o.parent=null;} };
function vec(x,y,z){return {x,y,z,set(a,b,c){this.x=a;this.y=b;this.z=c;}}}
const accessory = {name:'Accessory_123456',userData:{assetId:123456},position:vec(2,3,4),rotation:{x:0,y:0,z:0,order:'XYZ',set(x,y,z,order){this.x=x;this.y=y;this.z=z;this.order=order;}},scale:vec(1,1,1),children:[],updateMatrixWorld(){}};
scene.children.push(accessory); accessory.parent=scene;
class BoxHelper { constructor(o,c){this.object=o;this.color=c;this.geometry={dispose(){}};this.material={dispose(){}};this.parent=null;this.updated=0;} update(){this.updated++;} }
const canvas = {}; canvas['__reactFiber$mock']={memoizedProps:{scene},return:null};
const document={querySelector:()=>canvas};
const sent=[];
const window={THREE:{BoxHelper},addEventListener:(name,fn)=>{(listeners[name]??=[]).push(fn);},postMessage:(data)=>{sent.push(data);},};
const location={origin,href:origin+'/my/avatar'};
const context={window,document,location,Date,WeakMap,WeakSet,Object,Array,String,Number,Math,JSON,Set,Promise}; vm.createContext(context);
vm.runInContext(fs.readFileSync(require("path").join(__dirname, "..", "page-bridge.js"),'utf8'),context);
const handler=listeners.message[0];
handler({source:window,origin,data:{source:'mallies-sliders-content',type:'PREVIEW_ADJUSTMENT',requestId:'one',payload:{assetId:123456,assetName:'Test',original:{position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0},scale:1,scaleVector:{x:1,y:1,z:1}},adjustment:{position:{x:.1,y:0,z:0},rotation:{x:0,y:.3,z:0},scale:1.1},normalizeScale:true,highlight:true}}});
const response=sent.find(x=>x.type==='PREVIEW_RESULT');
assert(response && response.result.ok, JSON.stringify(sent));
assert(Math.abs(accessory.position.x-2.1)<1e-9);
assert(Math.abs(accessory.rotation.y-(.3*Math.PI/180))<1e-9);
assert(Math.abs(accessory.scale.x-1.1)<1e-9);
assert.strictEqual(scene.children.length,2,'highlight box should be added');
// Reset to baseline when scale normalization is not required.
handler({source:window,origin,data:{source:'mallies-sliders-content',type:'PREVIEW_ADJUSTMENT',requestId:'two',payload:{assetId:123456,original:{position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0},scale:1,scaleVector:{x:1,y:1,z:1}},adjustment:{position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0},scale:1},normalizeScale:false,highlight:false}}});
assert(Math.abs(accessory.position.x-2)<1e-9);
assert(Math.abs(accessory.scale.x-1)<1e-9);
assert.strictEqual(scene.children.length,1,'highlight box should be removed');
handler({source:window,origin,data:{source:'mallies-sliders-content',type:'CLEAR_PREVIEW',requestId:'clear'}});
assert(Math.abs(accessory.position.x-2)<1e-9,'clear preview restores original scene transform');
assert.strictEqual(scene.children.length,1,'clear preview leaves no helper object');
console.log('page bridge smoke tests passed', response.result);

})();
