import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const endpoint=process.env.SPATIAL_CDP_URL||'http://127.0.0.1:9228';const base=process.env.SPATIAL_TEST_URL||'http://127.0.0.1:4197';
const root=(await(await fetch(endpoint+'/json/list')).json()).find(t=>t.type==='page');const ws=new WebSocket(root.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}};
const cdp=(method,params={})=>new Promise((resolve,reject)=>{pending.set(++seq,{resolve,reject});ws.send(JSON.stringify({id:seq,method,params}));});
const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};const sleep=ms=>new Promise(r=>setTimeout(r,ms));const wait=async e=>{for(let i=0;i<120;i++){if(await evaluate(e))return;await sleep(100);}throw Error('timeout '+e);};const click=s=>evaluate(`document.querySelector(${JSON.stringify(s)}).click()`);
await cdp('Page.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:950,deviceScaleFactor:1,mobile:false});await cdp('Page.navigate',{url:base+'/?mode=browser'});await wait('!!document.querySelector("#sbsSpatialBtn")');await click('#sbsSpatialBtn');
while(await evaluate(`document.querySelectorAll('#sbsSpatialCards .spatial-screen').length`)<24)await click('#sbsNewTabBtn');
await click('#sbsSpatialGalleryToggle');
if(process.env.SPATIAL_EXPECT_WEBGL==='0'){
 await wait(`document.querySelector('#sbsSpatialGalleryToggle').getAttribute('aria-pressed')==='false'`);assert.equal(await evaluate(`document.querySelectorAll('canvas.spatial-gallery-canvas,iframe,webview').length`),0);console.log('No-WebGL fallback verified');ws.close();process.exit(0);
}
await wait(`!!document.querySelector('canvas.spatial-gallery-canvas')`);
assert.equal(await evaluate(`document.querySelector('#sbsGalleryWing').textContent`),'Wing 3 / 3');
assert.equal(await evaluate(`document.querySelectorAll('#sbsGalleryScreenList button').length`),8);assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
await click('#sbsGalleryPrevious');assert.equal(await evaluate(`document.querySelector('#sbsGalleryWing').textContent`),'Wing 2 / 3');await click('#sbsGalleryLookLeft');await click('#sbsGalleryCenter');
await sleep(350);const screenshot=await cdp('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-gallery-3d.png',Buffer.from(screenshot.data,'base64'));
// Project station 0's center from the tested centered camera, then use an actual pointer click.
const bounds=await evaluate(`(()=>{const r=document.querySelector('canvas.spatial-gallery-canvas').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
const aspect=bounds.w/bounds.h,distance=Math.max(7.8,10.9/(2*Math.tan(44*Math.PI/360)*Math.max(.55,aspect))),lookDy=2.7-4.3,lookDz=-distance,norm=Math.hypot(lookDy,lookDz),forwardY=lookDy/norm,forwardZ=lookDz/norm,dy=3.65-4.3,dz=-2.81-(distance-2.9),depth=dy*forwardY+dz*forwardZ,upY=-forwardZ,upZ=forwardY,tan=Math.tan(44*Math.PI/360),ndcX=-3.975/(depth*tan*aspect),ndcY=(dy*upY+dz*upZ)/(depth*tan),x=bounds.x+(ndcX+1)*bounds.w/2,y=bounds.y+(1-ndcY)*bounds.h/2;
const expected=await evaluate(`document.querySelector('#sbsGalleryScreenList button').dataset.focusTab`);
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
await wait(`document.querySelector('#sbsSpatialDockList [aria-current=page]')?.dataset.focusTab===${JSON.stringify(expected)} && document.querySelectorAll('iframe,webview').length===1`);
assert.equal(await evaluate(`document.querySelectorAll('canvas.spatial-gallery-canvas').length`),0);
await click('#sbsSpatialDockOverview');await wait(`!!document.querySelector('canvas.spatial-gallery-canvas')`);
await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(400);
assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector('#sbsGalleryScreenList').children.length===8`));
await click('#sbsSpatialGalleryToggle');
assert.equal(await evaluate(`document.querySelectorAll('canvas.spatial-gallery-canvas,iframe,webview').length`),0);assert.equal(await evaluate(`document.querySelectorAll('#sbsSpatialCards .spatial-screen').length`),24);
console.log(JSON.stringify({wings:3,screensPerWing:8,realRaycastOpenedScreen:true,rendererReleasedOnWake:true,metadataFallbackPreserved:true,mobileLayoutVerified:true}));ws.close();
