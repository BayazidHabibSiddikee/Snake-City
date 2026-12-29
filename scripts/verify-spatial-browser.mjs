import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
// Start a clean local Chromium with remote debugging and serve the production dist.
const endpoint = process.env.SPATIAL_CDP_URL || 'http://127.0.0.1:9228';
const base = process.env.SPATIAL_TEST_URL || 'http://127.0.0.1:4197';
const tabs = await (await fetch(endpoint + '/json/list')).json();
const page = tabs.find(t=>t.type==='page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
let id=0; const calls=new Map();
ws.onmessage=event=>{const msg=JSON.parse(event.data); if(msg.id){const req=calls.get(msg.id);if(req){calls.delete(msg.id);msg.error?req.reject(Error(JSON.stringify(msg.error))):req.resolve(msg.result);}}};
const cdp=(method,params={})=>new Promise((resolve,reject)=>{calls.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async (expression,timeout=10000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await evaluate(expression))return;await sleep(100);}throw Error('timeout '+expression);};
const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const count=()=>evaluate(`document.querySelectorAll('#sbsSpatialCards .spatial-screen').length`);
await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Performance.enable');
await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
await cdp('Page.navigate',{url:base+'/?mode=browser'});
await wait(`!!document.querySelector('#sbsSpatialBtn')`);
if(await evaluate(`document.querySelector('#sbsSpatialRoom').classList.contains('hidden')`)) await click('#sbsSpatialBtn'); await wait(`!document.querySelector('#sbsSpatialRoom').classList.contains('hidden')`);
assert.equal(await evaluate(`document.querySelectorAll('#sbsViewport,#sbsNativeViewport,#sbsAssistantViewport').length`),0);
// Close defaults to one, then add tabs to the exact target sizes in overview.
while(await count()>1) await click('.spatial-close');
await cdp('Page.reload'); await wait(`document.querySelectorAll('#sbsSpatialCards .spatial-screen').length===1`);
assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
const results=[];
for(const target of [1,4,12,24]){
 while(await count()<target)await click('#sbsNewTabBtn');
 assert.equal(await count(),target);
 assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
 const m=await cdp('Performance.getMetrics');
 results.push({tabs:target,guestViews:0,rendererJsHeapMiB:Math.round(m.metrics.find(x=>x.name==='JSHeapUsedSize').value/1048576*100)/100});
 if(target===12){const shot=await cdp('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-spatial-room.png',Buffer.from(shot.data,'base64'));}
}
// Select last tab (previously hidden beyond eight); create a real single-page browsing context.
await evaluate(`document.querySelectorAll('.spatial-screen')[23].click()`);
await wait(`document.querySelectorAll('#sbsViewport').length===1`);
assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),1);
// Open an actual local fixture only; disable proxy for local test.
if(await evaluate(`document.querySelector('#sbsProxyBtn').textContent.includes('Shield')`))await click('#sbsProxyBtn');
await evaluate(`{const o=document.querySelector('#sbsOmnibox');o.value=${JSON.stringify(base+'/spatial-fixture.html?tab=24')};document.querySelector('#sbsOmniForm').requestSubmit();}`);
await wait(`document.querySelector('#sbsViewport')?.src.includes('spatial-fixture.html?tab=24')`);
const tree=await cdp('Page.getFrameTree');assert(tree.frameTree.childFrames?.some(x=>x.frame.url.includes('spatial-fixture.html')) || await evaluate(`document.querySelector('#sbsViewport').src.includes('spatial-fixture.html')`));
await evaluate(`window.oldSpatialFrame=document.querySelector('#sbsViewport')`);
await click('#sbsSpatialBtn');
assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
assert.equal(await evaluate(`window.oldSpatialFrame.isConnected`),false);
await click('#sbsSpatialResume');
await wait(`document.querySelector('#sbsViewport')?.src.includes('spatial-fixture.html?tab=24')`);
assert.equal(await evaluate(`document.querySelector('#sbsViewport')!==window.oldSpatialFrame`),true);
await click('#sbsSpatialBtn');
await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(250);
assert.equal(await count(),24);
const mobile=await evaluate(`({width:innerWidth,bodyWidth:document.documentElement.scrollWidth,roomScroll:document.querySelector('#sbsSpatialRoom').scrollHeight,roomHeight:document.querySelector('#sbsSpatialRoom').clientHeight})`);
assert(mobile.bodyWidth<=mobile.width+1);assert(mobile.roomScroll>mobile.roomHeight);
const shot=await cdp('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-spatial-mobile.png',Buffer.from(shot.data,'base64'));
await cdp('Page.reload'); await wait(`document.querySelectorAll('#sbsSpatialCards .spatial-screen').length===24`); assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
console.log(JSON.stringify({results,mobile,fixtureRestored:true,oldContextRemoved:true,reloadPreservedTabCount:true},null,2));ws.close();
