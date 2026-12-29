import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const endpoint=process.env.SPATIAL_CDP_URL||'http://127.0.0.1:9228';
const base=process.env.SPATIAL_TEST_URL||'http://127.0.0.1:4197';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const target=(await(await fetch(endpoint+'/json/list')).json()).find(t=>t.type==='page');assert(target);
const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
let id=0;const calls=new Map();ws.onmessage=event=>{const m=JSON.parse(event.data);if(m.id){const c=calls.get(m.id);if(c){calls.delete(m.id);m.error?c.reject(Error(JSON.stringify(m.error))):c.resolve(m.result);}}};
const call=(method,params={})=>new Promise((resolve,reject)=>{calls.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
const wait=async(expression,timeout=45000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await evaluate(expression))return;await sleep(100);}throw Error('timeout '+expression+'; '+await evaluate('document.body.innerText.slice(-1200)'));};
const click=s=>evaluate(`document.querySelector(${JSON.stringify(s)}).click()`);
const metrics=[];
try{
 await call('Page.enable');
 await call('Emulation.setDeviceMetricsOverride',{width:960,height:640,deviceScaleFactor:1,mobile:false});
 await call('Page.navigate',{url:base+'/?mode=arena'});
 await wait('!!document.querySelector("#arenaSoloPracticeBtn")');
 assert.equal(await evaluate('document.querySelectorAll(".arena-webgl-host canvas").length'),0);
 for(const map of ['crimson_graveyard','soul_foundry','frost_grave_ridge','bloodstone_ruins']){
  if(!await evaluate('document.querySelector("[data-lobby-section=fighters]").open'))await click('[data-lobby-section="fighters"] summary');
  await click('[data-map-pick="'+map+'"]');
  await click('#arenaSoloPracticeBtn');
  await wait(`document.querySelector('.arena-webgl-host').dataset.renderedPbrMap===${JSON.stringify(map)}`);
  const diagnostic=await evaluate(`(()=>{const d=document.querySelector('.arena-webgl-host').dataset;return {map:d.arenaMap,pbr:d.pbrStatus,before:+d.staticMeshesBefore,after:+d.staticMeshesAfter,drawCalls:+d.renderDrawCalls,triangles:+d.renderTriangles}})()`);
  assert.equal(diagnostic.pbr,'ready');assert.equal(diagnostic.map,map);
  assert.ok(diagnostic.before>diagnostic.after&&diagnostic.after<=5);
  assert.ok(diagnostic.drawCalls>0&&diagnostic.triangles>0);
  const requests=await evaluate(`performance.getEntriesByType('resource').filter(e=>e.name.includes('/assets/arena-pbr/')).map(e=>e.name)`);
  assert.ok(requests.some(url=>url.includes(map+'-normal.png')));
  metrics.push(diagnostic);
  const shot=await call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-pbr-'+map+'.png',Buffer.from(shot.data,'base64'));
  await click('#arenaLeaveCombatBtn');await wait('!!document.querySelector("#arenaSoloPracticeBtn")');
 }
 console.log(JSON.stringify({metrics,notes:'Actual local Chromium software WebGL rendering. Static mesh counts are before/after batching; draw calls include fighters and scene effects. Not a physical GPU FPS benchmark.'},null,2));
}finally{ws.close();}
