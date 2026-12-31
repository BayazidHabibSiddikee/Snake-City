import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
const endpoint=process.env.SPATIAL_CDP_URL||'http://127.0.0.1:9228';
const base=process.env.SPATIAL_TEST_URL||'http://127.0.0.1:4197';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const dir=await fs.mkdtemp('/tmp/snake-ocr-batch-');
const fixture=dir+'/chapter.pdf';
const {execFileSync}=await import('node:child_process');
execFileSync('python',['-c',`from PIL import Image,ImageDraw,ImageFont
import sys
d=sys.argv[1]
lines={1:'Centripetal acceleration points toward the center.',3:'Photosynthesis converts light energy into chemical energy.',4:'Electrical current is measured in amperes.',5:'',6:'Force equals mass times acceleration.',7:'The unit of power is the watt.',8:'Momentum equals mass times velocity.'}
for n,line in lines.items():
 im=Image.new('RGB',(1500,1900),'white');dr=ImageDraw.Draw(im)
 if line:
  f=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',42)
  dr.text((70,90),line,font=f,fill='black')
 im.save(d+'/'+str(n)+'.png')
`,dir]);
const doc=await PDFDocument.create();
for(let n=1;n<=8;n++){const p=doc.addPage([612,775]);if(n===2)p.drawText('This page already has embedded text: gravity.',{x:36,y:710,size:18});else{const img=await doc.embedPng(await fs.readFile(dir+'/'+n+'.png'));p.drawImage(img,{x:0,y:0,width:612,height:775});}}
await fs.writeFile(fixture,await doc.save());
async function connect(url){const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});let id=0;const calls=new Map();ws.onmessage=event=>{const m=JSON.parse(event.data);if(m.id){const c=calls.get(m.id);if(c){calls.delete(m.id);m.error?c.reject(Error(JSON.stringify(m.error))):c.resolve(m.result);}}};return {call:(method,params={})=>new Promise((resolve,reject)=>{calls.set(++id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));}),close:()=>ws.close()};}
const target=(await(await fetch(endpoint+'/json/list')).json()).find(t=>t.type==='page'&&(t.url==='about:blank'||t.url.startsWith(base)));assert(target);
const page=await connect(target.webSocketDebuggerUrl);
const evaluate=async expression=>{const r=await page.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
const wait=async(expression,timeout=15000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(await evaluate(expression))return;await sleep(80);}throw Error('timeout '+expression+'; '+await evaluate('document.body.innerText.slice(-1200)'));};
const click=s=>evaluate(`document.querySelector(${JSON.stringify(s)}).click()`);
const show=s=>evaluate(`!!document.querySelector(${JSON.stringify(s)})?.getClientRects().length`);
const jump=n=>evaluate(`{const e=document.querySelector('#btReaderPageInp');e.value=${n};document.querySelector('#btReaderJumpForm').requestSubmit();}`);
const measure=()=>evaluate(`(()=>{const c=document.querySelector('#btReaderCanvas'),v=document.querySelector('#btReaderViewport'),t=document.querySelector('.bt-reader-toolbar');return {pixels:c.width*c.height,width:c.width,height:c.height,viewport:v.clientHeight,toolbar:t.clientHeight,docWidth:document.documentElement.scrollWidth,windowWidth:innerWidth,thumbs:document.querySelectorAll('[data-thumb-canvas]').length}})()`);
async function open(file){const root=await page.call('DOM.getDocument');const input=await page.call('DOM.querySelector',{nodeId:root.root.nodeId,selector:'#btGlobalFileInput'});await page.call('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[file]});}
const range=async(first,last)=>{
 if(!await evaluate('document.querySelector("#btOcrBatchDetails").open'))await click('#btOcrBatchDetails summary');
 await evaluate(`{for(const [id,value] of [['#btOcrBatchStart',${first}],['#btOcrBatchEnd',${last}]]){const e=document.querySelector(id);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}));}document.querySelector('[data-ocr-action="batch"]').click();}`);
};
const pages=()=>evaluate('Array.from(document.querySelectorAll(".bt-study-ocr [data-study-page]"),b=>+b.dataset.studyPage)');
const status=()=>evaluate('document.querySelector("#btOcrBatchStatus").textContent');
try{
 await page.call('Page.enable');await page.call('Page.setDownloadBehavior',{behavior:'allow',downloadPath:dir});
 await page.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await page.call('Page.navigate',{url:base+'/?mode=study'});await wait('!!document.querySelector("#btGlobalFileInput")');await open(fixture);
 await wait('document.querySelector(".bt-reader-filename")?.textContent==="chapter.pdf"');await click('[data-reader-panel="study"]');
 await range(8,1);assert.match(await status(),/valid range/);
 const started=Date.now();await range(1,5);
 await wait('document.querySelector("#btOcrBatchStatus")?.textContent.includes("page 1")');
 // Moving between pages of the same book does not stop batch recognition.
 await jump(2);await wait('document.querySelector("#btReaderPageInp")?.value==="2"');
 await wait('document.querySelector("#btOcrBatchStatus")?.textContent.startsWith("Complete · 5/5")',95000);
 const first=await status();assert.match(first,/3 recognized, 1 skipped, 1 without readable text/);
 const engines=await evaluate('Number(document.querySelector("#btOcrBatchStatus").dataset.engineStarts)');assert.equal(engines,1);
 assert.deepEqual(await pages(),[1,3,4]);
 const ms=Date.now()-started;
 await click('.bt-study-ocr [data-study-page="3"]');await wait('document.querySelector("#btOcrText")?.value.includes("Photosynthesis")');
 // A normal edit is retained without pressing Use reviewed text first.
 await evaluate(`{const t=document.querySelector('#btOcrText');t.focus();t.value+=' Reviewed by student.';t.setSelectionRange(t.value.length,t.value.length);t.dispatchEvent(new Event('input',{bubbles:true}));}`);
 assert.equal(await evaluate('document.activeElement?.id'),'btOcrText');
 assert.match(await evaluate('document.querySelector("#btOcrStatus").textContent'),/Edits kept/);
 await jump(2);await wait('document.querySelector("#btReaderPageInp")?.value==="2"');
 await jump(3);await wait('document.querySelector("#btOcrText")?.value.includes("Reviewed by student")');
 assert.equal(await evaluate(`(()=>{const original=window.confirm;let called=false;window.confirm=()=>{called=true;return false};try{document.querySelector('[data-ocr-action="recognize"]').click();return called&&!document.querySelector('[data-ocr-action="cancel"]')&&document.querySelector('#btOcrText').value.includes('Reviewed by student')}finally{window.confirm=original}})()`),true);
 await range(2,3);await wait('document.querySelector("#btOcrBatchStatus")?.textContent.startsWith("Complete · 2/2")');
 assert.match(await status(),/0 recognized, 2 skipped/);assert.equal(await evaluate('Number(document.querySelector("#btOcrBatchStatus").dataset.engineStarts)'),0);
 assert.match(await evaluate('document.querySelector("#btOcrText").value'),/Reviewed by student/);
 await click('[data-ocr-action="export"]');for(let i=0;i<40;i++){try{if((await fs.stat(dir+'/chapter-recognized-pages.txt')).size>0)break;}catch{}await sleep(100);}
 const exported=await fs.readFile(dir+'/chapter-recognized-pages.txt','utf8');
 assert.match(exported,/Page 1 .*OCR/);assert.match(exported,/Page 3 .*OCR/);assert.match(exported,/Page 4 .*OCR/);assert.match(exported,/Reviewed by student/);assert.doesNotMatch(exported,/Page 2 .*OCR|Page 5 .*OCR/);
 // Cancel a later range after one completed page; previously reviewed text remains.
 await range(6,8);await wait('document.querySelector("#btOcrBatchStatus")?.textContent.includes("1/3 complete · page 7")',95000);
 await click('[data-ocr-action="cancel"]');await wait('document.querySelector("#btOcrBatchStatus")?.textContent.startsWith("Canceled")');
 assert.deepEqual(await pages(),[1,3,4,6]);await sleep(500);assert.deepEqual(await pages(),[1,3,4,6]);
 await page.call('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});await sleep(500);
 await evaluate('document.querySelector("#btOcrBatchDetails").scrollIntoView({block:"start"})');
 const shot=await page.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-ocr-batch-landscape.png',Buffer.from(shot.data,'base64'));
 const layout=await measure();assert.ok(layout.docWidth<=layout.windowWidth+1&&layout.pixels<=2500000&&layout.viewport>=180);
 console.log(JSON.stringify({first,engineStarts:engines,ms,afterCancel:await status(),layout,verified:'Actual five-page mixed PDF range, one warm engine, native-text skip, blank result, reviewed-page skip, autosaved edits after navigation, canceled replacement, export, same-book navigation, cancellation preserving finished pages'},null,2));
}finally{page.close();await fs.rm(dir,{recursive:true,force:true});}
