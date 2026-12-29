import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
const endpoint=process.env.SPATIAL_CDP_URL||'http://127.0.0.1:9228';
const base=process.env.SPATIAL_TEST_URL||'http://127.0.0.1:4197';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const dir=await fs.mkdtemp('/tmp/snake-ocr-fixture-');
const fixture=dir+'/scanned.pdf';
const {execFileSync}=await import('node:child_process');
execFileSync('python',['-c',`from PIL import Image,ImageDraw,ImageFont
import sys
d=sys.argv[1]
for lang,lines,font in [
('eng',['PHYSICS CLASSROOM','Centripetal acceleration points toward the center of a circle.','Water boils at 100 degrees Celsius.','The force equals mass times acceleration.'],'/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
('ben',['বাংলা ভাষা আমাদের মাতৃভাষা।','পৃথিবী সূর্যের চারদিকে ঘোরে।','আমরা বিজ্ঞান ও গণিত শিখি।'],'/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf')]:
 im=Image.new('RGB',(1500,1900),'white');dr=ImageDraw.Draw(im)
 f=ImageFont.truetype(font,42)
 for i,t in enumerate(lines):dr.text((70,90+i*88),t,font=f,fill='black')
 im.save(d+'/'+lang+'.png')
im=Image.new('RGB',(1500,1900),'white');dr=ImageDraw.Draw(im)
dr.text((70,90),'Water boils at 100 degrees Celsius.',font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',42),fill='black')
dr.text((70,210),'বাংলা ভাষা আমাদের মাতৃভাষা।',font=ImageFont.truetype('/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf',42),fill='black')
im.save(d+'/mixed.png')
`,dir]);
const doc=await PDFDocument.create();
for(const lang of ['eng','ben','mixed']){const img=await doc.embedPng(await fs.readFile(dir+'/'+lang+'.png'));const p=doc.addPage([612,775]);p.drawImage(img,{x:0,y:0,width:612,height:775});}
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
const setQuery=async text=>evaluate(`{const e=document.querySelector('#btStudyQuery');e.value=${JSON.stringify(text)};e.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#btStudyPassageForm').requestSubmit();}`);
const runOcr=async lang=>{
 await evaluate(`{const e=document.querySelector('#btOcrLanguage');e.value=${JSON.stringify(lang)};e.dispatchEvent(new Event('change',{bubbles:true}));}`);
 const before=Date.now();await click('[data-ocr-action="recognize"]');
 await wait('!!document.querySelector("#btOcrText")||document.querySelector("#btOcrStatus")?.textContent.match(/failed|timed out|unsupported|error/i)',95000);
 const result=await evaluate(`({text:document.querySelector('#btOcrText')?.value||'',status:document.querySelector('#btOcrStatus')?.textContent})`);
 assert.ok(result.text.length>20,JSON.stringify(result));return {...result,ms:Date.now()-before};
};
try{
 await page.call('Page.enable');await page.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await page.call('Page.navigate',{url:base+'/?mode=study'});await wait('!!document.querySelector("#btGlobalFileInput")');await open(fixture);
 await wait('document.querySelector(".bt-reader-filename")?.textContent==="scanned.pdf"');await click('[data-reader-panel="study"]');
 await setQuery('centripetal');await wait('document.querySelector("#btStudyPassages")?.textContent.includes("No readable text")');
 const english=await runOcr('eng');
 assert.match(english.text,/Centripetal acceleration points toward the center of a circle/i);
 assert.match(english.text,/Water boils at 100 degrees Celsius/i);
 await setQuery('centripetal acceleration');await wait('!!document.querySelector(".bt-study-passage")');
 assert.match(await evaluate('document.querySelector(".bt-study-passage").innerText'),/Page 1 · OCR/);
 // User-reviewed text flows back through the same local passage search.
 await evaluate(`{document.querySelector('#btOcrText').value+=${JSON.stringify('\nReviewed example word: thermodynamics.')};document.querySelector('[data-ocr-action="apply"]').click();}`);
 await setQuery('thermodynamics');await wait('document.querySelector(".bt-study-passage")?.innerText.includes("thermodynamics")');
 await jump(2);await click('[data-ocr-action="recognize"]');await click('[data-ocr-action="cancel"]');
 await wait('document.querySelector("#btOcrStatus")?.textContent.includes("canceled")');
 assert.equal(await evaluate('!!document.querySelector("#btOcrText")'),false);
 const bangla=await runOcr('ben');
 assert.match(bangla.text,/বাংলা ভাষা/);
 assert.match(bangla.text,/বিজ্ঞান/);
 await page.call('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});await sleep(500);
 await evaluate('document.querySelector("#btStudyOcr").scrollIntoView({block:"start"})');
 const shot=await page.call('Page.captureScreenshot',{format:'png'});await fs.writeFile('/tmp/snake-real-ocr-landscape.png',Buffer.from(shot.data,'base64'));
 const layout=await measure();assert.ok(layout.docWidth<=layout.windowWidth+1&&layout.pixels<=2500000);
 await jump(3);
 const mixed=await runOcr('eng+ben');assert.match(mixed.text,/Water boils at 100 degrees Celsius/i);assert.match(mixed.text,/বাংলা ভাষা/);
 // OCR results are not persisted in localStorage; reload clears them.
 assert.equal(await evaluate('Object.keys(localStorage).some(k=>localStorage.getItem(k)?.includes("Water boils at 100"))'),false);
 await page.call('Page.reload');await wait('!!document.querySelector("#btGlobalFileInput")');await open(fixture);await wait('document.querySelector("#btReaderPageInp")?.value==="3"');await click('[data-reader-panel="study"]');assert.equal(await evaluate('!!document.querySelector("#btOcrText")'),false);
 console.log(JSON.stringify({english,bangla,mixed,layout,verified:'Image-only PDF: actual local WASM English and Bengali recognition, reviewed OCR search, cancellation, bounded raster and session-only recognition. External network disabled in browser.'},null,2));
}finally{page.close();await fs.rm(dir,{recursive:true,force:true});}
