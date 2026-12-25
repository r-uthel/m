const fs=require("fs"),path=require("path"),assert=require("assert");
const listeners=[],posted=[];
let meta={position:{X:0,Y:0,Z:0}};
let lane=Promise.resolve();
const AS={refresh:async()=>true,getServerAssets:()=>[{id:5,meta}],recordFifoEvict(){}};
global.location={origin:"https://www.roblox.com"};
global.window={__bun:{AvatarState:AS,warn(){},runInSaveLane:t=>(lane=lane.then(t))},
  addEventListener:(n,f)=>n==="message"&&listeners.push(f),postMessage:m=>posted.push(m)};
(0,eval)(fs.readFileSync(path.join(__dirname,"../src/bridge.js"),"utf8"));
const send=d=>listeners.forEach(f=>f({source:window,origin:location.origin,data:{source:"malliebun-sliders",...d}}));
const tick=()=>new Promise(r=>setTimeout(r,10));
(async()=>{
  const S=window.__bun;
  send({type:"LOCK",ticket:"a",assetId:5}); await tick();
  assert(posted.some(m=>m.type==="LOCKED"));
  let equipRan=false; S.runInSaveLane(()=>{equipRan=true;});
  await tick(); assert(!equipRan,"equip waits for slider save");
  meta={position:{X:0.1,Y:0,Z:0}}; send({type:"UNLOCK",ticket:"a"}); await tick();
  assert(equipRan);
  const stale={meta:{position:{X:0,Y:0,Z:0}}}; S.applySliderEdits("5",stale);
  assert.strictEqual(stale.meta.position.X,0.1,"old value replaced");
  const other={meta:{position:{X:0.2,Y:0,Z:0}}}; S.applySliderEdits("5",other);
  assert.strictEqual(other.meta.position.X,0.2,"new outside value kept");
  console.log("bridge checks passed"); process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
