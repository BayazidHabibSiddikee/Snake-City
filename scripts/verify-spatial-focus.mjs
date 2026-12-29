import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
const endpoint = process.env.SPATIAL_CDP_URL || 'http://127.0.0.1:9228';
const base = process.env.SPATIAL_TEST_URL || 'http://127.0.0.1:4197';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
  let id=0;const calls=new Map();
  ws.onmessage=event=>{const m=JSON.parse(event.data);if(m.id){const req=calls.get(m.id);if(req){calls.delete(m.id);m.error?req.reject(Error(JSON.stringify(m.error))):req.resolve(m.result);}}};
  return { call:(method,params={})=>new Promise((resolve,reject)=>{calls.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));}), close:()=>ws.close() };
}
const browser = await connect((await (await fetch(endpoint+'/json/version')).json()).webSocketDebuggerUrl);
const targets = await (await fetch(endpoint+'/json/list')).json();
const target = targets.find(t=>t.type==='page' && (t.url=== 'about:blank' || t.url.startsWith(base)));
assert(target);
const page=await connect(target.webSocketDebuggerUrl);
const evaluate=async expression=>{const r=await page.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
const wait=async (expression,timeout=10000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await evaluate(expression))return;await sleep(80);}throw Error('timeout '+expression);};
const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const navigate=url=>evaluate(`{const o=document.querySelector('#sbsOmnibox');o.value=${JSON.stringify(url)};document.querySelector('#sbsOmniForm').requestSubmit();}`);
const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
async function measure(label) {
  const results=[];
  for(let i=0;i<3;i++) {
    await sleep(300);
    const {processInfo}=await browser.call('SystemInfo.getProcessInfo');
    const ids=[...new Set(processInfo.map(p=>p.id))];
    let pss=0,rss=0,pssRead=0,rssRead=0;
    for(const id of ids){
      try{const text=await fs.readFile(`/proc/${id}/smaps_rollup`,'utf8');const p=text.match(/^Pss:\s+(\d+) kB/m);if(p){pss+=Number(p[1]);pssRead++;}}catch{}
      try{const text=await fs.readFile(`/proc/${id}/status`,'utf8');const r=text.match(/^VmRSS:\s+(\d+) kB/m);if(r){rss+=Number(r[1]);rssRead++;}}catch{}
    }
    results.push({processes:ids.length, pss:pssRead===ids.length?pss/1024:null,rss:rssRead===ids.length?rss/1024:null});
  }
  const complete = key=>results.every(r=>r[key]!==null)?Math.round(median(results.map(r=>r[key]))*10)/10:null;
  return {label, processes:median(results.map(r=>r.processes)), totalPssMiB:complete('pss'), summedRssMiB:complete('rss')};
}
await page.call('Page.enable');await page.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
await page.call('Page.navigate',{url:base+'/?mode=browser'});await wait('!!document.querySelector("#sbsSpatialBtn")');
if(await evaluate(`document.querySelector('#sbsSpatialRoom').classList.contains('hidden')`)) await click('#sbsSpatialBtn');
while(await evaluate(`document.querySelectorAll('.spatial-screen').length`)>1)await click('.spatial-close');
const metrics=[];metrics.push(await measure('1 sleeping record, overview'));
for(const quantity of [4,12,24]){
 while(await evaluate(`document.querySelectorAll('.spatial-screen').length`)<quantity)await click('#sbsNewTabBtn');
 assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
 metrics.push(await measure(`${quantity} sleeping records, overview`));
}
await click('#sbsSpatialResume');await wait(`document.querySelectorAll('#sbsSpatialDockList button').length===24`);
assert.equal(await evaluate(`document.querySelectorAll('#sbsViewport').length`),1);
// Direct, controlled local content. Never target real video platforms or third-party pages.
if(await evaluate(`document.querySelector('#sbsProxyBtn').textContent.includes('Shield')`))await click('#sbsProxyBtn');
const fixture=base+'/spatial-memory-fixture.html?id=24';
const began=performance.now();await navigate(fixture);await wait(`document.querySelector('#sbsViewport')?.src===${JSON.stringify(fixture)}`);
const frameLoaded=await page.call('Page.getFrameTree');assert(frameLoaded.frameTree.childFrames?.length===1);
const fixtureMountMs=Math.round(performance.now()-began);
await sleep(450);
metrics.push(await measure('24 records, one rich local fixture live'));
const shot=await page.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-spatial-focus-desktop.png',Buffer.from(shot.data,'base64'));
await evaluate(`window.priorDeckFrame=document.querySelector('#sbsViewport'); document.querySelectorAll('#sbsSpatialDockList button')[0].click()`);
await wait(`document.querySelector('#sbsViewport')!==window.priorDeckFrame && !window.priorDeckFrame.isConnected`);
assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),1);
await evaluate(`document.querySelectorAll('#sbsSpatialDockList button')[23].click()`);await wait(`document.querySelector('#sbsViewport')?.src===${JSON.stringify(fixture)}`);
// Compare a controlled ordinary multi-tab baseline. The pages are locally generated test documents, not remote engagement.
await click('#sbsSpatialDockOverview');assert.equal(await evaluate(`document.querySelectorAll('iframe,webview').length`),0);
metrics.push(await measure('24-record overview immediately before control tabs'));
const ordinary=[];try{
 for(let i=0;i<4;i++){const r=await browser.call('Target.createTarget',{url:base+'/spatial-memory-fixture.html?id='+i,background:true});ordinary.push(r.targetId);}
 await sleep(600);metrics.push(await measure('same overview plus 4 ordinary live local fixture tabs'));
}finally{for(const targetId of ordinary)await browser.call('Target.closeTarget',{targetId});}
metrics.push(await measure('24-record overview after closing control tabs'));
await click('#sbsSpatialResume');await wait(`document.querySelector('#sbsViewport')?.src===${JSON.stringify(fixture)}`);
await page.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await sleep(250);
const layout=await evaluate(`(()=>{const v=document.querySelector('#sbsViewport').getBoundingClientRect(),d=document.querySelector('#sbsSpatialDock').getBoundingClientRect();return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,viewTop:v.top,viewBottom:v.bottom,viewWidth:v.width,viewHeight:v.height,dockTop:d.top,dockBottom:d.bottom}})()`);
assert(layout.scrollWidth<=layout.width+1);assert(layout.viewBottom<=layout.dockTop+1);assert(layout.viewWidth>300&&layout.viewHeight>150);
assert(await evaluate(`(()=>{const a=document.querySelector('#sbsSpatialDockList [aria-current=page]').getBoundingClientRect(),b=document.querySelector('#sbsSpatialDockList').getBoundingClientRect();return a.left>=b.left-2&&a.right<=b.right+2;})()`));
const mobileShot=await page.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-spatial-focus-mobile.png',Buffer.from(mobileShot.data,'base64'));
console.log(JSON.stringify({metrics,layout,fixtureMountMs,warning:'PSS sums proportional process memory, RSS double counts shared mappings. Local synthetic pages and headless browser; not real website/device RAM.'},null,2));page.close();browser.close();
